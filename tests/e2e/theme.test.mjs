/** The dressing room end to end: six dresses, one's own code live and kept, somebody else's theme, and no way to lock oneself out. */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { LOOKS } from '../../src/shared/looks.ts';
import { CARDS, Ground, wait } from './ground.mjs';

let room;
before(async () => {
  room = await Ground.open('theme', { cards: ['letters'] });
  await room.story('letters');
  await room.ui(`pt.desk.pref('ui.mode', 'book')`);
});
after(() => room?.close());

const token = (name) => room.ui(`getComputedStyle(document.documentElement).getPropertyValue(${JSON.stringify(name)}).trim()`);
const styleOf = (selector, key) => room.ui(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); return node ? getComputedStyle(node)[${JSON.stringify(key)}] : null; })()`);
const place = (label) => room.tap('nav[aria-label="主导航"] button', { text: label });
const tab = (label) => room.tap('.pt-cutting [role=tab]', { text: label });
const kept = () => room.wire.app('sync', {}).then(({ library }) => library);
/** Types into the code editor the way a player pastes. */
async function code(css) { await tab('代码'); await room.write('.cm-content', css); await room.until(`pt.desk.get().fitting?.css.includes(${JSON.stringify(css.slice(0, 40))})`, '代码写进了主题'); }
/** What a pointer in the corner, or on the edge of a narrow panel, would touch. */
const guarded = (narrow) => room.ui(`(() => { const hit = document.elementFromPoint(${narrow ? '6, innerHeight * .42 + 20' : '25, innerHeight - 25'}); return Boolean(hit && hit.parentNode === document.documentElement && hit.tagName === 'DIV'); })()`);

test('六套装帧点一下就换，底色、字体、边角各是各的', async () => {
  const seen = [];
  await room.until(`document.querySelector('.pt-turn')`, '书页');
  for (const [look, { name }] of Object.entries(LOOKS)) {
    await room.tap('.pt-top .pt-tap', { text: '快捷' });
    await room.tap('.pt-swatches button', { text: name });
    await room.until(`document.documentElement.dataset.look === ${JSON.stringify(look)}`, `换上${name}`);
    await room.chrome.key('Escape', 'Escape', 27);
    await room.fits(`look-${look}`);
    seen.push([await token('--pt-accent'), await token('--pt-font-display'), await token('--pt-bg'), await token('--pt-frame-paint')].join(' | '));
  }
  assert.equal(new Set(seen).size, 6);
  const { prefs } = await kept();
  assert.ok(prefs[`ui.theme:${room.packs.letters}`], '在舞台上换的，只给这张卡');
  assert.equal(prefs['ui.theme'], undefined);
});

test('写一行变一行，存下来，关掉面板再打开还是这样', async () => {
  await place('工坊');
  await code('.pt-narr { letter-spacing: 3px; }\n:root { --pt-accent: #18a999; }');
  await room.until(`getComputedStyle(document.querySelector('.pt-specimen .pt-narr')).letterSpacing === '3px'`, '样片当场变了');
  assert.equal(await token('--pt-accent'), '#18a999');
  assert.equal((await kept()).themes.length, 0, '没按存下就不写进书库');
  await room.fits('code');
  await room.write('.pt-theme-name', '松绿信笺');
  await room.tap('.pt-fitbar button', { text: '存下并穿上' });
  await room.until(`!pt.desk.get().fitting && pt.desk.get().library.themes.length === 1`, '存进书库');
  await room.enter();
  await room.until(`document.querySelector('.pt-turn .pt-narr')`, '回到舞台');
  assert.equal(await styleOf('.pt-turn .pt-narr', 'letterSpacing'), '3px');
  assert.equal(await token('--pt-accent'), '#18a999');
  assert.equal((await kept()).themes[0].name, '松绿信笺');
});

test('改一个变量、挂一张背景、放一种字体，都马上看得见', async () => {
  await place('工坊');
  await tab('变量');
  await room.write('.pt-cutting .pt-search input', '--pt-accent-2');
  await room.write('.pt-token .pt-token-text', '#cc7755');
  await room.until(`getComputedStyle(document.documentElement).getPropertyValue('--pt-accent-2').trim() === '#cc7755'`, '辅色变了');
  await tab('布景');
  await room.chrome.files(`document.querySelector('.pt-cutting input[type=file]')`, 'panel', [CARDS.harbor.file]);
  await room.until(`/^url\\("blob:/.test(document.querySelector('.pt-backdrop') && getComputedStyle(document.querySelector('.pt-backdrop')).backgroundImage)`, '背景挂上了');
  await tab('字体');
  await room.chrome.files(`document.querySelector('.pt-cutting input[type=file]')`, 'panel', [path.resolve(CARDS.harbor.file, '../../../ui/fonts/pt-cinzel.woff2')]);
  await room.until(`[...document.fonts].some((font) => font.family.replace(/"/g, '') === 'pt-cinzel' && font.status === 'loaded')`, '字体装上了');
  await room.fits('own-things');
  await room.tap('.pt-fitbar button', { text: '存下并穿上' });
  await room.until(`!pt.desk.get().fitting`, '存下');
  assert.deepEqual((await kept()).assets.filter((item) => item.owner.startsWith('theme:')).map((item) => item.name).sort(), ['harbor.png', 'pt-cinzel.woff2'], '背景图和字体都存在本机');
});

test('主题包导出成文件，再导回来，什么都没丢', async () => {
  const shelf = path.join(room.data, 'downloads');
  await room.tap('.pt-cutting-head button', { text: '导出主题包' });
  let file = '';
  for (let turn = 0; turn < 60 && !file; turn += 1) { await wait(100); file = existsSync(shelf) ? readdirSync(shelf).find((name) => name.endsWith('.json')) ?? '' : ''; }
  assert.match(file, /松绿信笺.*\.paradise-theme\.json$/);
  const bundle = JSON.parse(readFileSync(path.join(shelf, file), 'utf8'));
  assert.ok(JSON.stringify(bundle).includes('letter-spacing: 3px'));
  await room.tap('.pt-wardrobe button', { text: '导入' });
  await room.chrome.files(`document.querySelector('.pt-modal input[type=file]')`, 'panel', [path.join(shelf, file)]);
  await room.until(`pt.desk.get().fitting && !document.querySelector('.pt-modal')`, '导回来试穿');
  const back = await room.ui(`(({ css, vars, backdrop, fonts }) => ({ css, second: vars['--pt-accent-2'], picture: Boolean(backdrop.asset), fonts: fonts.map((item) => item.family) }))(pt.desk.get().fitting)`);
  assert.match(back.css, /letter-spacing: 3px/);
  assert.deepEqual([back.second, back.picture, back.fonts], ['#cc7755', true, ['pt-cinzel']]);
});

test('酒馆的主题文件直接认得，颜色和自定义 CSS 都照样生效', async () => {
  const file = path.join(room.data, '夜航.json');
  writeFileSync(file, JSON.stringify({ name: '夜航', main_text_color: 'rgba(220, 230, 240, 1)', italics_text_color: 'rgba(150, 170, 190, 1)', quote_text_color: 'rgba(255, 180, 90, 1)', blur_tint_color: 'rgba(16, 24, 40, 0.9)', chat_tint_color: 'rgba(12, 18, 30, 0.8)', border_color: 'rgba(80, 100, 130, 1)', font_scale: 1.1, custom_css: '#chat .mes .mes_text { border-left: 7px solid rgb(1, 2, 3); }\n.name_text { color: var(--SmartThemeQuoteColor); }' }));
  await room.tap('.pt-wardrobe button', { text: '导入' });
  await room.chrome.files(`document.querySelector('.pt-modal input[type=file]')`, 'panel', [file]);
  await room.until(`pt.desk.get().fitting?.name === '夜航'`, '试穿酒馆主题');
  await place('舞台');
  await room.until(`document.querySelector('.pt-turn .mes_text')`, '舞台');
  assert.equal(await styleOf('#chat .mes .mes_text', 'borderLeftColor'), 'rgb(1, 2, 3)');
  assert.equal(await styleOf('#chat .mes .mes_text', 'borderLeftWidth'), '7px');
  assert.match(await token('--SmartThemeQuoteColor'), /255,\s*180,\s*90|#ffb45a/i);
  await room.fits('tavern-theme');
  await room.tap('.pt-toast.is-ask .pt-tap', { text: '脱下' });
  await room.tap('.pt-modal footer button', { text: '不要了' });
  await room.until(`!pt.desk.get().fitting`, '脱下');
});

test('把整个界面写没了，盾牌还在；修好之前写的一个字也不丢', async () => {
  await place('工坊');
  const broken = '* { display: none !important; }\nhtml, body { visibility: hidden !important; transform: scale(0) !important; }';
  await code(broken);
  await room.until(`getComputedStyle(document.querySelector('.pt-app')).display === 'none'`, '界面真的没了');
  await wait(1100);
  assert.equal(await guarded(), true, '角落里的盾牌谁也盖不住');
  await room.shot('broken');
  await room.chrome.click(25, 795);
  await room.until(`pt.desk.get().safe && getComputedStyle(document.querySelector('.pt-app')).display !== 'none'`, '点一下盾牌，界面回来');
  await room.fits('safe');
  assert.ok((await room.ui(`document.querySelector('.cm-content').innerText`)).includes('display: none !important'), '写到一半的代码还在案上');
  await room.write('.cm-content', '.pt-narr { letter-spacing: 1px; }');
  assert.notEqual(await styleOf('.pt-specimen .pt-narr', 'letterSpacing'), '1px', '安全模式里先不穿');
  await room.tap('.pt-notice.is-safe button', { text: '恢复样式' });
  await room.until(`getComputedStyle(document.querySelector('.pt-specimen .pt-narr')).letterSpacing === '1px'`, '改好就恢复');
});

test('Ctrl+Alt+0 随时能停、能恢复；没确认的新样式到点自己换回去，关掉面板也不会留下', async () => {
  await room.chrome.key('0', 'Digit0', 48, { ctrl: true, alt: true });
  await room.until(`pt.desk.get().safe`, '快捷键停用');
  await room.chrome.key('0', 'Digit0', 48, { ctrl: true, alt: true });
  await room.until(`!pt.desk.get().safe`, '快捷键恢复');
  await room.ui(`pt.desk.saveTheme({ ...pt.desk.findTheme('library'), id: 'th-trouble', name: '看不清', css: '.pt-app { opacity: 0 !important; }' })`);
  await room.tap('.pt-top .pt-tap', { text: '快捷' });
  await room.tap('.pt-swatches button', { text: '看不清' });
  await room.tap('.pt-modal footer button', { text: '不要了' });
  await room.until(`pt.desk.get().trial && getComputedStyle(document.querySelector('.pt-app')).opacity === '0'`, '试穿看不清的一套');
  const left = await room.ui(`pt.desk.get().trial.until - Date.now()`);
  assert.ok(left > 9000 && left <= 15_000, `给 15 秒看，还剩 ${left}`);
  assert.ok(!Object.values((await kept()).prefs).includes('th-trouble'), '没确认就不写进设置');
  await room.ui(`pt.desk.set({ trial: { ...pt.desk.get().trial, until: Date.now() + 900 } })`);
  await room.until(`!pt.desk.get().trial && getComputedStyle(document.querySelector('.pt-app')).opacity === '1'`, '到点换回');
});

test('窄栏里盾牌贴着边，不挡任何按钮', async () => {
  await room.size(420, 860);
  await room.until(`document.querySelector('.pt-app').dataset.wide === 'false'`, '换成窄栏');
  await wait(1100);
  assert.equal(await guarded(true), true);
  for (const label of ['书库', '规矩', '设置', '工坊', '舞台']) await place(label);
  await room.write('#send_textarea', '灯还亮着。');
  await room.fits('narrow');
});

test('折腾一圈，浏览器一句抱怨也没有', () => { assert.deepEqual(room.complaints(), []); });
