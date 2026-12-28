/** Themes as data: what goes in and out of the workshop, what a broken one falls back to, and whether text stays readable. */
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { LOOK_IDS, type CardLook, type LookId } from '../src/shared/looks';
import { readOverlay, type Overlay } from '../src/transpiler/overlay';
import { fromLch } from '../src/ui/theme/colour';
import { bundleOf, cssOf, outsideOf, readThemeFile } from '../src/ui/theme/exchange';
import { blankTheme, dressFor, hostVars, readTheme, themeData, type Theme } from '../src/ui/theme/model';
import { PRESETS } from '../src/ui/theme/presets';
import { HOOKS, TOKEN_NAMES } from '../src/ui/theme/tokens';
import { build, buildFrom, files, tempDir } from './kit';

type Rgb = [number, number, number];
const parts = (text: string): string[] => { const out: string[] = []; let depth = 0; let from = 0; [...text].forEach((mark, at) => { if (mark === '(') depth += 1; else if (mark === ')') depth -= 1; else if (mark === ',' && !depth) { out.push(text.slice(from, at)); from = at + 1; } }); out.push(text.slice(from)); return out.map((item) => item.trim()); };
/** Reads the colour notations the built-in dresses use, each laid over what is behind it. */
function paint(value: string, vars: Record<string, string>, under: Rgb): Rgb[] {
  const text = value.trim();
  if (/^#[0-9a-f]{3}$/i.test(text)) return paint(`#${[...text.slice(1)].map((digit) => digit + digit).join('')}`, vars, under);
  if (/^#[0-9a-f]{6}$/i.test(text)) return [[1, 3, 5].map((at) => parseInt(text.slice(at, at + 2), 16)) as Rgb];
  const call = /^([\w-]+)\((.*)\)$/s.exec(text);
  assert.ok(call, `看不懂的颜色：${text}`);
  const args = parts(call[2]!);
  if (call[1] === 'var') return paint(vars[args[0]!]!, vars, under);
  if (/^rgba?$/.test(call[1]!)) { const alpha = Number(args[3] ?? 1); return [args.slice(0, 3).map((item, at) => Number(item) * alpha + under[at]! * (1 - alpha)) as Rgb]; }
  if (call[1] === 'color-mix') {
    const [, first, share] = /^(.*?)\s+([\d.]+)%$/s.exec(args[1]!)!;
    if (args[2] === 'transparent') { const own = paint(first!, vars, under)[0]!; return [own.map((item, at) => item * (Number(share) / 100) + under[at]! * (1 - Number(share) / 100)) as Rgb]; }
    const [a, b] = [paint(first!, vars, under)[0]!, paint(args[2]!, vars, under)[0]!];
    return [a.map((item, at) => item * (Number(share) / 100) + b[at]! * (1 - Number(share) / 100)) as Rgb];
  }
  assert.match(call[1]!, /gradient$/, `看不懂的颜色：${text}`);
  return args.filter((item) => !/^(?:to |-?[\d.]+deg|circle|ellipse|from )/.test(item)).flatMap((item) => paint(item.replace(/\s+-?[\d.]+(?:%|px)(?:\s+-?[\d.]+(?:%|px))?$/, ''), vars, under));
}
const bright = (colour: Rgb) => { const [r, g, b] = colour.map((item) => { const part = item / 255; return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4; }) as Rgb; return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
/** The worst contrast between a text colour and everything the ground may show behind it. */
function contrast(vars: Record<string, string>, ink: string, ground: string): number {
  const base = paint(vars['--pt-bg']!, vars, [0, 0, 0])[0]!;
  return Math.min(...paint(vars[`--pt-${ground}`]!, vars, base).flatMap((behind) => paint(vars[`--pt-${ink}`]!, vars, behind).map((colour) => { const [a, b] = [bright(colour), bright(behind)]; return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05); })));
}
const own = (patch: Partial<Theme> = {}): Theme => blankTheme('neon', { id: 'th-1', name: '雨夜', note: '第一行\n第二行', author: '某人', vars: { '--pt-accent': '#33ccff', '--pt-frame': 'url("data:image/svg+xml;utf8,<svg xmlns=\'x\'>;</svg>")' }, css: '.pt-stage { outline: 1px solid red; }\n@media (max-width: 500px) { .pt-stage { outline: 0; } }', backdrop: { asset: 'as-1', url: '', fit: 'contain', dim: 0.5, blur: 3, scenery: true }, particles: 2, parallax: 0, fonts: [{ family: '我的字体', asset: 'as-2' }], dialogue: 'script', tint: true, ...patch });

describe('主题文件', () => {
  test('主题包带着图片与字体，导出再导入分毫不差', () => {
    const theme = own();
    const assets = [{ id: 'as-1', name: '雨.png', mime: 'image/png', data: 'AAAA' }, { id: 'as-2', name: 'f.woff2', mime: 'font/woff2', data: 'BBBB' }];
    const back = readThemeFile('任意.json', bundleOf(theme, [...assets, { id: 'as-3', name: 'x.html', mime: 'text/html', data: 'PGI+' }]));
    assert.deepEqual(themeData(back.theme), themeData(theme));
    assert.equal(back.theme.name, '雨夜');
    assert.notEqual(back.theme.id, theme.id, '导入的总是新的一套，不会盖掉已有的');
    assert.deepEqual(back.assets, assets, '只收图片与字体');
  });

  test('CSS 导出再导入：样式变量仍可逐项调整，其余原样', () => {
    const theme = own();
    const back = readThemeFile('rain.css', cssOf(theme)).theme;
    assert.deepEqual([back.name, back.base, back.vars, back.css], ['雨夜', 'neon', theme.vars, theme.css]);
    const plain = readThemeFile('纸.css', '\uFEFF.pt-prose { color: red }').theme;
    assert.deepEqual([plain.name, plain.base, plain.vars, plain.css], ['纸', 'library', {}, '.pt-prose { color: red }']);
    // A root block that also carries names of its author's own is left whole.
    const mixed = readThemeFile('m.css', ':root { --pt-ink: #111; --mine: 3px }\n.pt-stage { margin: var(--mine) }').theme;
    assert.deepEqual(mixed.vars, {});
    assert.match(mixed.css, /--mine: 3px/);
  });

  test('酒馆用户手里的主题也读得进来，颜色落到对应的地方', () => {
    const dark = readThemeFile('Moon.json', JSON.stringify({ name: 'Moon', main_text_color: 'rgba(220, 220, 210, 1)', quote_text_color: 'rgba(225, 138, 36, 1)', blur_tint_color: 'rgba(23, 23, 23, .9)', chat_tint_color: '#101018', border_color: 'rgba(0,0,0,.4)', blur_strength: 8, font_scale: 1.1, chat_width: 55, chat_display: 1, custom_css: '#chat .mes { border: 1px solid }' }));
    assert.deepEqual([dark.theme.name, dark.theme.base, dark.theme.dialogue, dark.theme.css], ['Moon', 'library', 'bubble', '#chat .mes { border: 1px solid }']);
    assert.deepEqual(['--pt-narr', '--pt-say', '--pt-surface', '--pt-bg', '--pt-line', '--pt-blur'].map((key) => dark.theme.vars[key]), ['rgba(220, 220, 210, 1)', 'rgba(225, 138, 36, 1)', 'rgba(23, 23, 23, .9)', '#101018', 'rgba(0,0,0,.4)', '8px']);
    assert.ok(Object.keys(dark.theme.vars).every((key) => TOKEN_NAMES.includes(key)));
    assert.equal(dark.notes.length, 2);
    assert.equal(readThemeFile('Day.json', JSON.stringify({ main_text_color: 'rgba(20,20,20,1)', chat_tint_color: 'rgba(250,250,245,1)' })).theme.base, 'greenhouse', '浅底深字的主题从浅色装帧起步');
  });

  test('读不了的文件说清为什么', () => {
    for (const [name, text, why] of [['a.json', '{"spec":', /没有读通/], ['b.json', '{"theme":1}', /不是主题/], ['c.css', '只是一句话', /没有样式规则/]] as const) assert.throws(() => readThemeFile(name, text), why);
  });
});

describe('存着的主题', () => {
  test('坏掉的数据退回默认值，不会让面板打不开', () => {
    const odd = readTheme({ id: 'x', name: '', data: { base: 'nowhere', vars: { '--pt-ink': '#111', '--pt-bg': 'red; } body { display: none', color: 'red', '--pt-line': 7, '--pt-mark': 'url("data:image/svg+xml;utf8,<svg/>")' }, css: 5, backdrop: { url: 'javascript:alert(1)', fit: 'squash', dim: 9, blur: 'x' }, particles: -4, fonts: [{ family: 'a' }, null, { family: 'b', asset: 'as' }], dialogue: 'shout', tint: 'yes' } as never });
    assert.deepEqual([odd.base, odd.css, odd.dialogue, odd.tint, odd.particles, odd.fonts], ['library', '', 'plate', false, 0, [{ family: 'b', asset: 'as' }]]);
    assert.deepEqual(odd.vars, { '--pt-ink': '#111', '--pt-mark': 'url("data:image/svg+xml;utf8,<svg/>")' });
    assert.deepEqual([odd.backdrop.url, odd.backdrop.fit, odd.backdrop.dim, odd.backdrop.blur], ['', 'cover', 0.95, 0]);
    for (const data of [null, undefined, [], 'x'] as never[]) assert.equal(readTheme({ id: 'y', name: 'y', data }).base, 'library');
    assert.deepEqual(themeData(readTheme({ id: 'z', name: 'z', data: themeData(own()) })), themeData(own()), '好的数据一个字不动');
  });

  test('要连到外面的地方都数得出来', () => {
    const theme = own({ css: '@import url(https://fonts.example.org/a.css); .x { background: url("https://IMG.example.org:8443/a.png?b=1") } .y { background: url(//no.example.org/x) }', backdrop: { asset: '', url: 'https://bg.example.org/1.jpg', fit: 'cover', dim: 0, blur: 0, scenery: false }, vars: { '--pt-texture': 'url(https://img.example.org:8443/t.png)' } });
    assert.deepEqual(outsideOf(theme).sort(), ['https://bg.example.org', 'https://fonts.example.org', 'https://img.example.org:8443']);
    assert.deepEqual(outsideOf(own()), []);
  });
});

describe('穿在身上', () => {
  const look: CardLook = { base: 'ink', accent: '#aa2233', accent2: '', emblem: '山', tagline: '', motif: [], hud: [], css: '.pt-stage { --from: card }', why: '' };

  test('没选主题就随卡；选了主题以玩家的为准，卡片的颜色只在允许时借用', () => {
    const byCard = dressFor(null, look, { accent: '#00ff00', accent2: '#0000ff', dim: '#000000', tones: [] });
    assert.deepEqual([byCard.base, byCard.tone, byCard.cardCss, byCard.css], ['ink', 'light', look.css, '']);
    assert.notEqual(byCard.vars['--pt-accent'], PRESETS.ink.vars['--pt-accent']);
    const chosen = dressFor(blankTheme('neon', { vars: { '--pt-ink': '#fafafa' }, css: '.mine {}' }), look, null);
    assert.deepEqual([chosen.base, chosen.vars['--pt-accent'], chosen.vars['--pt-ink'], chosen.cardCss, chosen.css], ['neon', PRESETS.neon.vars['--pt-accent'], '#fafafa', look.css, '.mine {}']);
    const borrowed = dressFor(blankTheme('neon', { tint: true, vars: { '--pt-glow': 'red' } }), look, null);
    assert.notEqual(borrowed.vars['--pt-accent'], PRESETS.neon.vars['--pt-accent']);
    assert.equal(borrowed.vars['--pt-glow'], 'red', '玩家写明的值压过卡片的颜色');
    assert.equal(dressFor(null, null, null).base, 'library');
  });

  test('六套装帧都给全了工坊里列出的样式变量，也给旧样式留了抓手', () => {
    for (const id of LOOK_IDS) {
      const missing = TOKEN_NAMES.filter((name) => !PRESETS[id].vars[name]?.trim());
      assert.deepEqual(missing, [], PRESETS[id].name);
      assert.ok(Object.values(hostVars(PRESETS[id].vars)).every(Boolean), PRESETS[id].name);
    }
    assert.ok(HOOKS.flatMap((item) => item.rows).every(([hook, words]) => hook && words));
  });

  test('每一套里的字都看得清', () => {
    const faint: string[] = [];
    for (const id of LOOK_IDS) {
      const { vars, name } = PRESETS[id];
      for (const [ink, ground, need] of [['ink', 'surface', 7], ['narr', 'surface', 7], ['say', 'surface', 4.5], ['think', 'surface', 4.5], ['user', 'surface', 4.5], ['ink-2', 'surface', 5.5], ['ink-2', 'bg', 5.5], ['ink-3', 'surface', 4.5], ['scene', 'surface', 4.5], ['accent-text', 'surface', 4.5], ['accent-text', 'bg', 4.5], ['good', 'surface', 4.5], ['warn', 'surface', 4.5], ['bad', 'surface', 4.5], ['accent', 'surface', 3], ['box-ink', 'box-bg', 7], ['plate-ink', 'plate-bg', 4.5], ['accent-ink', 'accent', 4.5]] as const) { const found = contrast(vars, ink, ground); if (found < need) faint.push(`${name} ${ink}/${ground} ${found.toFixed(2)} < ${need}`); }
    }
    assert.deepEqual(faint, []);
  });

  test('卡片给出什么颜色，主色、按钮和名牌上的字都还看得清', () => {
    const faint: string[] = [];
    for (const id of LOOK_IDS) for (let hue = 0; hue < 360; hue += 15) for (const l of [0.12, 0.35, 0.55, 0.75, 0.95]) for (const c of [0.01, 0.12, 0.28]) {
      const accent = fromLch({ l, c, h: hue });
      const { vars } = dressFor(null, { ...look, base: id as LookId, accent, accent2: fromLch({ l: 1 - l, c, h: (hue + 150) % 360 }) }, null);
      for (const [ink, ground, need] of [['accent', 'surface', 3], ['accent-text', 'surface', 4.5], ['scene', 'surface', 4.5], ['accent-ink', 'accent', 4.5], ['plate-ink', 'plate-bg', 4.5]] as const) { const found = contrast(vars, ink, ground); if (found < need) faint.push(`${PRESETS[id].name} ${accent} ${ink}/${ground} ${found.toFixed(2)}`); }
    }
    assert.deepEqual(faint.slice(0, 12), [], `共 ${faint.length} 处`);
  });
});

describe('每张卡自己的装帧', () => {
  test('纯文字卡也有自己的底子、徽记、题词与状态栏', async () => {
    const packs = await Promise.all((['letters', 'harbor', 'atelier', 'arena', 'observatory'] as const).map((name) => build(name)));
    const looks = packs.map(({ pack }) => JSON.parse(String(pack.files.get('ui/look.json'))) as CardLook);
    for (const item of looks) { assert.ok(LOOK_IDS.includes(item.base)); assert.ok(item.emblem && item.motif.length && item.why, JSON.stringify(item)); }
    assert.ok(new Set(looks.map((item) => item.emblem)).size >= 4, '徽记取自卡名，各不相同');
    assert.ok(looks[0]!.tagline, '题词取自卡的说明或开场');
    assert.ok(looks[2]!.hud.length >= 2, '有状态的卡按作者写的顺序分栏');
  });

  test('补充说明可以替一张卡设计装帧；写错会当场指出', async () => {
    const overlay: Overlay = { spec: 'paradise-overlay/v1', look: { base: 'theatre', accent: '#336699', emblem: '信', tagline: '今夜不寄信。', hud: [{ title: '炉边', paths: ['炉温'] }], css: '.pt-stage { letter-spacing: .04em }' } };
    const { pack, gate } = await buildFrom([files.letters], 'letters-dressed', overlay);
    assert.equal(gate.ok, true, JSON.stringify(gate.problems));
    const made = JSON.parse(String(pack.files.get('ui/look.json'))) as CardLook;
    assert.deepEqual([made.base, made.accent, made.emblem, made.tagline, made.hud, made.css], ['theatre', '#336699', '信', '今夜不寄信。', [{ title: '炉边', paths: ['炉温'] }], '.pt-stage { letter-spacing: .04em }']);
    const wrong = (value: object) => { const file = path.join(tempDir('look'), 'overlay.json'); writeFileSync(file, JSON.stringify({ spec: 'paradise-overlay/v1', look: value })); return () => readOverlay(file); };
    assert.throws(wrong({ base: 'castle' }), /base 只能是/);
    assert.throws(wrong({ accent: 'red' }), /#rrggbb/);
    assert.throws(wrong({ colour: '#112233' }), /未知字段/);
    assert.throws(wrong({ hud: [{ title: 'x' }] }), /title 和 paths/);
  });
});
