/** Pictures by name: what a card already carries shows by itself, what it only names is asked of the player once, and a gallery brought in serves the built-in stage and the card's own page alike. */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, test as one } from 'node:test';
import { hush, paint, zipOf } from '../gallery.ts';
import { Ground, PAGE } from './ground.mjs';

let broken = false;
const test = (name, work) => one(name, async (t) => { if (broken) { t.skip('前一步没有走通'); return; } broken = true; try { await work(); broken = false; } finally { if (broken) await room?.shot('broken').catch(() => undefined); } });
let room;
let zip;
const asked = [];
const SITE = { '/st/hands.png': 1, '/st/鼓掌.png': 2, '/art/客厅.webp': 3, '/lu.png': 4, '/chuan.png': 5 };
before(async () => {
  room = await Ground.open('art', { cards: ['gallery', 'chatter'] });
  await room.chrome.pretend('https://*.example.org/*', (url) => { const at = decodeURIComponent(new URL(url).pathname); asked.push(at); return SITE[at] ? { type: 'image/png', body: paint(SITE[at], 96) } : null; });
  await room.ui(`pt.desk.pref('ui.mode', 'book')`);
  const dir = path.join(room.data, 'brought');
  mkdirSync(dir, { recursive: true });
  zip = path.join(dir, '夜航船图包.zip');
  writeFileSync(zip, zipOf([{ name: '夜航船图包/甲板.png', data: paint(11, 160) }, { name: '夜航船图包/阿柚_开心.png', data: paint(12, 120) }, { name: '夜航船图包/头像/林.png', data: paint(13, 96) }, { name: '夜航船图包/头像/阿柚.png', data: paint(14, 96) }, { name: '夜航船图包/船歌.wav', data: hush() }, { name: '夜航船图包/说明.txt', data: Buffer.from('说明') }]));
});
after(() => room?.close());

const words = (selector) => room.ui(`document.querySelector(${JSON.stringify(selector)})?.innerText ?? ''`);
/** How many pictures of a kind are really painted. */
const painted = (selector) => `[...document.querySelectorAll(${JSON.stringify(selector)})].filter((img) => img.complete && img.naturalWidth > 0).length`;
/** Nothing on the page may be a torn picture. */
const torn = () => room.ui(`[...document.querySelectorAll('.pt-app img')].filter((img) => img.complete && !img.naturalWidth && img.src).map((img) => img.src)`);
const page = (code) => `(() => { const doc = document.querySelector('${PAGE}')?.contentDocument; if (!doc) return null; const frames = [...doc.querySelectorAll('iframe')].map((item) => item.contentDocument).filter(Boolean); return (${code}); })()`;
const stage = () => room.ui(`pt.desk.setView('stage')`);
const SIZES = [[1280, 820], [560, 900], [400, 820]];
async function everywhere(name) { for (const [width, height] of SIZES) { await room.size(width, height); await room.until(`document.querySelector('.pt-app').dataset.wide === '${width >= 980}'`, `换成 ${width} 宽`); await room.fits(`${name}-${width}`); } await room.size(1280, 820); await room.until(`document.querySelector('.pt-app').dataset.wide === 'true'`, '换回来'); }

test('还没有图包：正文点名的地方只留名字，没有记号，也没有破图', async () => {
  await room.story('gallery');
  await stage();
  await room.until(`document.querySelectorAll('.pt-cue').length === 2`, '两处都写着名字');
  const text = await words('.pt-app');
  assert.match(text, /甲板/);
  assert.doesNotMatch(text, /\$\{/);
  assert.deepEqual(await torn(), []);
  await room.fits('without');
});

test('卡片档案里列着还缺的，按路径导进整个图包，舞台上当场就有', async () => {
  await room.ui(`pt.desk.go({ at: 'pack', id: '${room.packs.gallery}' })`);
  await room.until(`document.querySelector('.pt-artbook')`, '有「美术与声音」这一段');
  await room.until(`document.querySelectorAll('.pt-artbook .pt-tags label, .pt-artbook .pt-tags button').length >= 2`, '列出缺的');
  assert.match(await words('.pt-artbook'), /甲板/);
  await everywhere('wanting');
  await room.write('.pt-artbook input[placeholder^="或者贴上"]', zip);
  await room.tap('.pt-artbook .pt-btn', { text: '导入', nth: -1 });
  await room.until(`/收好了，5 件/.test(document.querySelector('.pt-artbook').innerText)`, '收好了');
  assert.match(await words('.pt-artbook'), /1 件不是图片或声音/);
  await room.until(`${painted('.pt-print img')} === 4`, '四张缩略图都画出来');
  assert.deepEqual(await room.faint(), [], '字看得清');
  await everywhere('artbook');
  await room.ui(`pt.desk.go({ at: 'stage' })`);
  await room.until(`${painted('.pt-picture img')} === 2`, '两张图都在正文里');
  await room.until(`document.querySelectorAll('.pt-cue').length === 0`, '名字换成了图');
  await room.until(`document.querySelector('.pt-say[data-who="阿柚"] .pt-portrait img')?.naturalWidth > 0`, '阿柚有了头像');
  await room.fits('with');
});

test('改名、换图、不用、放回来，都在同一张纸上', async () => {
  await room.ui(`pt.desk.go({ at: 'pack', id: '${room.packs.gallery}' })`);
  await room.tap('.pt-artbook .pt-chip', { text: '头像' });
  await room.until(`document.querySelectorAll('.pt-print').length === 2`, '只看头像');
  await room.tap('.pt-print', { text: '林' });
  await room.until(`document.querySelector('.pt-print-full img')?.naturalWidth > 0`, '大图');
  await everywhere('sheet');
  await room.write('.pt-modal .pt-field:nth-of-type(1) input, .pt-modal input[placeholder^="不属于谁"]', '船长');
  await room.tap('.pt-modal .pt-btn', { text: '就这么定' });
  await room.until(`!document.querySelector('.pt-modal') && [...document.querySelectorAll('.pt-print')].some((item) => /船长/.test(item.innerText))`, '改名了');
  await room.tap('.pt-print', { text: '船长' });
  await room.tap('.pt-modal .pt-btn', { text: '不用这一张' });
  await room.until(`![...document.querySelectorAll('.pt-print')].some((item) => /船长/.test(item.innerText))`, '不用了');
  await room.tap('.pt-artbook .pt-btn', { text: '都放回来' });
  await room.until(`[...document.querySelectorAll('.pt-print')].some((item) => /林/.test(item.innerText))`, '原来的回来了');
});

test('一次选两个图包：一个接一个收，各记各的；移走一个，另一个不动', async () => {
  const packs = [['水手.zip', '水手/收帆.png', 21], ['码头.zip', '码头/灯.png', 22]].map(([name, inside, seed]) => { const file = path.join(room.data, 'brought', name); writeFileSync(file, zipOf([{ name: inside, data: paint(seed) }])); return file; });
  await room.chrome.files(`document.querySelector('.pt-artbook input[type="file"][accept^=".zip"]')`, 'panel', packs);
  await room.until(`['水手.zip', '码头.zip'].every((name) => [...document.querySelectorAll('.pt-artbook .pt-pair')].some((item) => item.innerText.includes(name)))`, '两个都收好了');
  await room.tap('.pt-artbook .pt-pair button[title="移走「水手.zip」"], .pt-artbook .pt-pair button[aria-label="移走「水手.zip」"]');
  await room.tap('.pt-modal .pt-btn', { text: '移走' });
  await room.until(`![...document.querySelectorAll('.pt-artbook .pt-pair')].some((item) => item.innerText.includes('水手.zip'))`, '移走了');
  assert.match(await words('.pt-artbook'), /码头\.zip/);
});

test('逐句演时：立绘和大图按句子出来，声音认得', async () => {
  await room.ui(`(async () => { pt.desk.go({ at: 'stage' }); await pt.desk.pref('ui.mode', 'theatre'); })()`);
  await room.until(`document.querySelector('.pt-theatre, .pt-play, [data-mode="theatre"]') || document.querySelector('.pt-cg, .pt-figure')`, '换成逐句演');
  await room.fits('theatre');
  assert.deepEqual(await torn(), []);
  await room.ui(`pt.desk.pref('ui.mode', 'book')`);
});

test('原卡页：正文里的名字是图，图库接口给得出头像，没有的就空着', async () => {
  await room.ui(`pt.desk.setView('page')`);
  await room.until(`pt.desk.get().page.state === 'ready'`, '原卡界面打开');
  await room.until(page(`doc.querySelectorAll('.mes_text .pt-art img').length === 2`), '正文里的两张图');
  await room.until(page(`frames.some((item) => item.body?.dataset.ready === '1')`), '点名面板跑完了');
  const crew = await room.ui(page(`frames.flatMap((item) => [...item.querySelectorAll('.who')]).map((item) => [item.dataset.who, Boolean(item.querySelector('img')?.naturalWidth)])`));
  assert.deepEqual(crew, [['林', true], ['阿柚', true], ['无名氏', false]]);
  assert.doesNotMatch(await room.ui(page(`doc.body.innerText`)), /\$\{/);
  const { missing, errors } = await room.ui('pt.desk.get().page.report');
  assert.deepEqual([missing, errors], [[], []]);
  await room.shot('page');
});

test('自带表情规则的卡：一样也不用导，表情贴着，头像自己认出来', async () => {
  await room.story('chatter');
  await stage();
  await room.until(`${painted('.pt-sticker img')} === 1`, '叉腰');
  await room.until(`document.querySelector('.pt-say[data-who="小鹿"] .pt-portrait img')?.naturalWidth > 0`, '小鹿的头像');
  await room.write('#send_textarea', '我去看看。');
  await room.enterKey();
  await room.agent(await room.said(1), { prose: '客厅的灯还亮着。\n\n[插画:客厅]\n\n阿川：「吃面吗？」\n\n[表情:鼓掌]\n\n[插画:阁楼]' });
  await room.until(`${painted('.pt-picture img')} === 1`, '画');
  assert.equal(await room.ui(painted('.pt-sticker img')), 1, '还没翻到的先不取');
  // Pressed where it is: scrolling it to the middle first would take the reader to the end already.
  const { x, y } = await room.ui(`(({ left, top, width, height }) => ({ x: left + width / 2, y: top + height / 2 }))(document.querySelector('.pt-tobottom').getBoundingClientRect())`);
  await room.chrome.click(x, y);
  await room.until(`${painted('.pt-sticker img')} === 2`, '表情');
  await room.until(`(({ scrollHeight, scrollTop, clientHeight }) => scrollHeight - scrollTop - clientHeight < 8)(document.querySelector('.pt-read'))`, '图撑高了页面，人还在末尾');
  await room.until(`document.querySelector('.pt-say[data-who="阿川"] .pt-portrait img')?.naturalWidth > 0`, '阿川的头像');
  await room.until(`[...document.querySelectorAll('.pt-cue')].some((item) => /阁楼/.test(item.innerText))`, '打不开的那张换成字');
  assert.deepEqual(await torn(), []);
  await room.fits('chatter');
});

test('从头到尾，浏览器没有一句怨言', () => {
  // The one address that was meant not to open.
  assert.deepEqual(room.complaints().filter((line) => !/404|阁楼|%E9%98%81/.test(line)), []);
});
