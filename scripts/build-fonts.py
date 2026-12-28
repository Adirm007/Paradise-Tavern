"""Joins the sliced web fonts of @fontsource packages into one file per face, trimmed to the characters the panel needs.

Usage: python -I scripts/build-fonts.py <folder with fontsource-* packages> <output folder> [folder holding fonttools and brotli] [one face name]
The results live in src/ui/public/fonts; run this only to change faces or coverage.
"""
import io, os, re, sys, tempfile
from concurrent.futures import ProcessPoolExecutor

SOURCE, OUT = sys.argv[1], sys.argv[2]
if len(sys.argv) > 3:
    sys.path.insert(0, sys.argv[3])

from fontTools import subset
from fontTools.merge import Merger
from fontTools.ttLib import TTFont

def gb2312(first, last):
    out = []
    for high in range(first, last + 1):
        for low in range(0xA1, 0xFF):
            try:
                out.append(bytes([high, low]).decode('gb2312'))
            except UnicodeDecodeError:
                pass
    return ''.join(out)

LATIN = ''.join(chr(c) for c in range(0x20, 0x7F)) + ''.join(chr(c) for c in range(0xA0, 0x180))
SIGNS = gb2312(0xA1, 0xA9) + '—…‘’“”·「」『』〔〕【】《》〈〉、。！？；：，（）～￥％＋－＝×÷←↑→↓★☆●○◆◇■□▲△▼▽※〇〡〢〣〤〥'
COMMON = gb2312(0xB0, 0xD7)
RARE = gb2312(0xD8, 0xF7) + '囧猋犇骉燚焱淼掱叕氪髙喆玥珺堃'

FACES = [
    ('noto-serif-sc', '700', 'pt-serif-bold', LATIN + SIGNS + COMMON + RARE),
    ('noto-serif-sc', '500', 'pt-serif', LATIN + SIGNS + COMMON + RARE),
    ('zcool-xiaowei', '400', 'pt-xiaowei', LATIN + SIGNS + COMMON),
    ('zcool-qingke-huangyou', '400', 'pt-poster', LATIN + SIGNS + COMMON),
    ('ma-shan-zheng', '400', 'pt-brush', LATIN + SIGNS + COMMON),
    ('cinzel', '700', 'pt-cinzel', LATIN),
    ('cormorant-garamond', '600', 'pt-cormorant', LATIN),
    ('rajdhani', '600', 'pt-rajdhani', LATIN),
]

def even_digits(font):
    """Points the digits at the face's lining figures: numbers on gauges must not bob up and down."""
    if 'GSUB' not in font:
        return
    table = font['GSUB'].table
    lookups = {index for record in table.FeatureList.FeatureRecord if record.FeatureTag == 'lnum' for index in record.Feature.LookupListIndex}
    swap = {}
    for index in lookups:
        for sub in table.LookupList.Lookup[index].SubTable:
            swap.update(getattr(getattr(sub, 'ExtSubTable', sub), 'mapping', {}))
    for cmap in font['cmap'].tables:
        for digit in map(ord, '0123456789'):
            if cmap.cmap.get(digit) in swap:
                cmap.cmap[digit] = swap[cmap.cmap[digit]]

def open_holes(font):
    """Turns inner outlines the other way round where a face drew them like the outer one, which would fill the hole with ink."""
    if 'glyf' not in font:
        return
    area = lambda points: sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(points, points[1:] + points[:1])) / 2
    def inside(point, shape):
        (x, y), hit = point, False
        for (x1, y1), (x2, y2) in zip(shape, shape[1:] + shape[:1]):
            if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
                hit = not hit
        return hit
    table = font['glyf']
    for name in font.getGlyphOrder():
        glyph = table[name]
        if glyph.numberOfContours < 2:
            continue
        ends = [-1, *glyph.endPtsOfContours]
        spans = [(a + 1, b + 1) for a, b in zip(ends, ends[1:])]
        shapes = [[tuple(point) for point in glyph.coordinates[a:b]] for a, b in spans]
        areas = [area(shape) for shape in shapes]
        for index, (first, last) in enumerate(spans):
            around = [other for other, shape in enumerate(shapes) if other != index and abs(areas[other]) > abs(areas[index]) and all(inside(point, shape) for point in shapes[index])]
            if sum(1 if areas[other] > 0 else -1 for other in around) * (1 if areas[index] > 0 else -1) <= 0:
                continue
            for values in (glyph.coordinates, glyph.flags):
                values[first + 1:last] = values[first + 1:last][::-1]

def build(face):
    package, weight, name, wanted = face
    folder = next(os.path.join(SOURCE, item, 'package', 'files') for item in os.listdir(SOURCE) if item.startswith(f'fontsource-{package}-') and os.path.isdir(os.path.join(SOURCE, item)))
    slices = [item for item in sorted(os.listdir(folder)) if re.search(rf'-{weight}-normal(?:-\d+)?\.woff2$', item)]
    # Later slices win nothing: a character is taken from the first file that has it.
    left, parts = set(map(ord, wanted)), []
    for item in sorted(slices, key=lambda file: ('latin' not in file, file)):
        font = TTFont(os.path.join(folder, item))
        even_digits(font)
        here = left & set(font.getBestCmap())
        if not here:
            continue
        options = subset.Options(layout_features=['kern', 'liga'] if 'latin' in item else [], notdef_outline=True, hinting=False, desubroutinize=True, name_IDs=[], drop_tables=['DSIG', 'GDEF', 'GPOS', 'GSUB', 'BASE', 'VORG', 'vhea', 'vmtx', 'STAT', 'MVAR', 'HVAR'])
        worker = subset.Subsetter(options)
        worker.populate(unicodes=here)
        worker.subset(font)
        open_holes(font)
        font.flavor = None
        data = io.BytesIO()
        font.save(data)
        parts.append(data.getvalue())
        left -= here
    with tempfile.TemporaryDirectory() as temp:
        files = []
        for index, data in enumerate(parts):
            path = os.path.join(temp, f'{index}.ttf')
            with open(path, 'wb') as handle:
                handle.write(data)
            files.append(path)
        joined = TTFont(files[0]) if len(files) == 1 else Merger().merge(files)
        joined.flavor = 'woff2'
        target = os.path.join(OUT, f'{name}.woff2')
        joined.save(target)
    return f'{name}: {len(slices)} slices, {len(set(map(ord, wanted))) - len(left)} characters, {os.path.getsize(target) // 1024} KB, {len(left)} not in the face'

if __name__ == '__main__':
    os.makedirs(OUT, exist_ok=True)
    with ProcessPoolExecutor(4) as pool:
        for line in pool.map(build, [face for face in FACES if len(sys.argv) < 5 or face[2] == sys.argv[4]]):
            print(line, flush=True)
