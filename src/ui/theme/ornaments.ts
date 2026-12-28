/** Line work drawn as masks: the shapes live here, the colour always comes from the theme. */
import type { LookId } from '../../shared/looks';

const svg = (width: number, height: number, body: string) => `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body}</svg>`)}")`;

/** One corner (48×48, drawn for the top left) and one edge (48×48, drawn for the top) become a nine-slice frame. */
function frame(corner: string, edge: string): string {
  const cornerAt = ['', 'translate(144 0) scale(-1 1)', 'translate(144 144) scale(-1 -1)', 'translate(0 144) scale(1 -1)'];
  const edgeAt = ['translate(48 0)', 'translate(144 48) rotate(90)', 'translate(96 144) rotate(180)', 'translate(0 96) rotate(-90)'];
  return svg(144, 144, `<g fill="none" stroke="#000" stroke-width="1.5">${cornerAt.map((at) => `<g transform="${at}">${corner}</g>`).join('')}${edgeAt.map((at) => `<g transform="${at}">${edge}</g>`).join('')}</g>`);
}

const rough = (seed: number, from: number, to: number, y: number, wobble: number) => { let out = ''; let value = seed; for (let x = from; x <= to; x += 6) { value = (value * 73 + 41) % 101; out += `${x === from ? 'M' : 'L'}${x} ${(y + (value / 101 - 0.5) * wobble).toFixed(1)}`; } return out; };

const FRAMES: Record<LookId, string> = {
  library: frame(
    '<path d="M4 48V18a14 14 0 0 1 14-14h30"/><path d="M9 48V22a13 13 0 0 1 13-13h26" stroke-width=".8" opacity=".7"/><path d="M4 30c8 0 12-3 14-8s1-10-3-10-5 6 0 7 13-3 13-15" stroke-width="1.2"/><circle cx="13" cy="13" r="2.4" fill="#000"/><path d="M20 20l5 5m-8-1 4 4m-1-11 4 4" stroke-width=".9"/>',
    '<path d="M0 4h48"/><path d="M0 9h48" stroke-width=".8" opacity=".7"/>'),
  theatre: frame(
    '<path d="M0 0h48v5H12L5 12v36H0z" fill="#000" stroke="none"/><path d="M16 11h32M11 16v32" stroke-width="1"/><path d="M8 8l12 3-9 9z" fill="#000" stroke="none"/>',
    '<path d="M0 0h48v5H0z" fill="#000" stroke="none"/><path d="M0 11h48" stroke-width="1"/>'),
  greenhouse: frame(
    '<path d="M5 48V24C5 13 13 5 24 5h24" stroke-width="1.2"/><path d="M6 40c5-1 9-5 9-11-5 1-9 5-9 11zM40 6c-1 5-5 9-11 9 1-5 5-9 11-9zM9 24c6 1 11-1 13-7-6-2-11 1-13 7zM24 9c1 6-1 11-7 13-2-6 1-11 7-13z" fill="#000" stroke="none" opacity=".85"/><path d="M6 44C8 30 16 18 44 6" stroke-width=".9"/>',
    '<path d="M0 5h48" stroke-width="1.2"/>'),
  neon: frame(
    '<path d="M3 48V20L20 3h28"/><path d="M3 34V20L20 3h14" stroke-width="3.4"/><path d="M9 48V23L23 9h25" stroke-width=".7" opacity=".55"/><path d="M3 10l7-7M3 5l2-2" stroke-width="1.6"/>',
    '<path d="M0 3h48"/><path d="M0 9h48" stroke-width=".7" opacity=".55"/><path d="M20 3h8" stroke-width="3.2"/>'),
  ink: frame(
    `<path d="M5 48C4 34 6 20 5 7c12-2 28 0 43-2" stroke-width="2.6" stroke-linecap="round"/><path d="${rough(17, 9, 48, 10, 1.8)}" stroke-width=".8" opacity=".6"/><path d="M9 48C10 36 8 22 10 11" stroke-width=".8" opacity=".6"/><path d="M2 14c4-3 7-7 9-12M1 22C9 16 16 9 20 1" stroke-width="1.1" opacity=".5"/>`,
    `<path d="M0 5c16-1.6 32 1.4 48 0" stroke-width="2.4"/><path d="M0 10c16 1.2 30-1 48 0" stroke-width=".8" opacity=".6"/>`),
  atlas: frame(
    '<path d="M4 48V26a22 22 0 0 1 22-22h22"/><path d="M4 26H0M26 4V0" stroke-width="1"/><circle cx="14" cy="14" r="8" stroke-width=".9"/><path d="M14 2l2.4 9.6L26 14l-9.6 2.4L14 26l-2.4-9.6L2 14l9.6-2.4z" fill="#000" stroke="none"/><path d="M9 48V28a19 19 0 0 1 19-19h20" stroke-width=".7" stroke-dasharray="1.5 3"/>',
    '<path d="M0 4h48"/><path d="M0 9h48" stroke-width=".7" stroke-dasharray="1.5 3"/>'),
};

const MARKS: Record<LookId, string> = {
  library: svg(64, 24, '<g fill="none" stroke="#000" stroke-width="1.4"><path d="M32 3l7 9-7 9-7-9z"/><path d="M32 8l3 4-3 4-3-4z" fill="#000"/><path d="M22 12c-6 0-7-6-12-6-4 0-4 6 0 6s5-3 5-3M42 12c6 0 7-6 12-6 4 0 4 6 0 6s-5-3-5-3M0 12h8M56 12h8"/></g>'),
  theatre: svg(64, 24, '<g fill="#000"><path d="M32 0l3.6 8.2L44 6l-4.6 7.4L46 19l-8.800-.6L32 24l-3.600-6L20 19l5.600-6L20 5l8.600 3z"/><path d="M0 11l16-1.500v4L0 12.500zM64 11l-16-1.500v4l16-1z"/></g>'),
  greenhouse: svg(64, 24, '<g fill="#000"><path d="M32 22C30 14 24 9 16 8c1 8 7 13 16 14zM32 22c2-8 8-13 16-14-1 8-7 13-16 14z"/><path d="M32 16c-4-5-4-10 0-15 4 5 4 10 0 15z"/><circle cx="8" cy="12" r="1.500"/><circle cx="56" cy="12" r="1.500"/></g>'),
  neon: svg(64, 24, '<g fill="#000"><path d="M24 6h16l6 6-6 6H24l-6-6zM27 9l-3 3 3 3h10l3-3-3-3z" fill-rule="evenodd"/><path d="M2 11h10v2H2zM52 11h10v2H52zM29 11h6v2h-6z"/></g>'),
  ink: svg(64, 24, '<path d="M4 13c8-4 14 3 22-1 5-3 9-3 13 0 7 4 13-2 21 1-8 1-13 5-21 1-5-2-8-1-13 1-8 3-14-3-22-2z" fill="#000"/>'),
  atlas: svg(64, 24, '<g fill="#000"><path d="M32 0l2.600 9.400L44 12l-9.400 2.600L32 24l-2.600-9.400L20 12l9.400-2.600z"/><circle cx="12" cy="12" r="2"/><circle cx="52" cy="12" r="2"/><circle cx="3" cy="12" r="1"/><circle cx="61" cy="12" r="1"/></g>'),
};

const noise = (frequency: string, octaves: number, matrix: string) => svg(240, 240, `<filter id="n" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency="${frequency}" numOctaves="${octaves}" stitchTiles="stitch"/><feColorMatrix values="${matrix}"/></filter><rect width="240" height="240" filter="url(#n)"/>`);
const TEXTURES: Record<LookId, string> = {
  library: noise('.34 .42', 4, '0 0 0 0 .94 0 0 0 0 .84 0 0 0 0 .62 0 0 0 1.1 -.42'),
  theatre: svg(12, 12, '<circle cx="3" cy="3" r="1.300" fill="#fff"/><circle cx="9" cy="9" r="1.300" fill="#fff"/>'),
  greenhouse: noise('.8 .8', 3, '0 0 0 0 .32 0 0 0 0 .36 0 0 0 0 .22 0 0 0 .55 -.2'),
  neon: svg(4, 4, '<path d="M0 0h4v1H0z" fill="#fff"/>'),
  ink: noise('.04 .3', 4, '0 0 0 0 .3 0 0 0 0 .27 0 0 0 0 .2 0 0 0 .7 -.24'),
  atlas: svg(80, 80, '<g fill="none" stroke="#fff" stroke-width=".5"><path d="M0 40h80M40 0v80" stroke-dasharray="1 5"/><circle cx="40" cy="40" r="26" stroke-dasharray="2 6"/></g>'),
};

export const ornaments = (look: LookId): Record<string, string> => ({ '--pt-frame': FRAMES[look], '--pt-mark': MARKS[look], '--pt-texture': TEXTURES[look] });
