/** Who the player is: made once, worn in any story, changed in the middle of one. */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { Ground, wait } from './ground.mjs';
import { drawPng } from './png.mjs';

let room;
let folder;
before(async () => { room = await Ground.open('people', { cards: ['harbor', 'phone'] }); folder = path.join(room.data, 'pictures'); mkdirSync(folder); });
after(() => room?.close());
const text = (selector) => room.ui(`document.querySelector(${JSON.stringify(selector)})?.innerText ?? ''`);
const place = (label) => room.tap('nav[aria-label="主导航"] button', { text: label });
const story = () => room.ui(`(({ user, who, own, persona, before }) => ({ user, who, own, persona, before }))(pt.desk.get().story)`);
/** A tall picture whose upper half is somebody and whose lower half is not. */
const portrait = (name, colour) => { const file = path.join(folder, name); writeFileSync(file, drawPng(90, 180, (_x, y) => (y < 90 ? colour : [18, 18, 26]))); return file; };
const RED = [222, 62, 44];
const BLUE = [40, 90, 226];
/** Which of the two a picture on screen is, and whether anything dark got in at its foot. */
const seen = (code) => room.ui(`(async () => { const image = ${code}; await image.decode(); const pen = Object.assign(document.createElement('canvas'), { width: 10, height: 10 }).getContext('2d'); pen.drawImage(image, 0, 0, 10, 10); const at = (y) => [...pen.getImageData(5, y, 1, 1).data]; const name = ([r, , b]) => (r > 150 ? 'red' : b > 150 ? 'blue' : 'dark'); return { top: name(at(1)), foot: name(at(8)), square: image.naturalWidth === image.naturalHeight }; })()`);

test('新建一位，传张照片裁出脸来，存下就成了默认的那位', async () => {
  await place('身份');
  await room.until(`document.querySelector('.pt-me')?.innerText.includes('书架上还没有你的身份')`, '空的身份页说得清下一步');
  await room.fits('empty');
  await room.tap('.pt-bar button', { text: '新建' });
  await room.write('.pt-sheet input[placeholder="故事里怎么叫你"]', '阿岚');
  await room.write('.pt-sheet textarea', '短发，背一只旧帆布包。说话直，不爱解释。');
  await room.chrome.files(`document.querySelector('.pt-sheet input[type=file]')`, 'panel', [portrait('IMG_0231.png', RED)]);
  await room.until(`document.querySelector('.pt-trim img')?.style.visibility === 'visible'`, '裁剪框打开');
  await room.fits('trim');
  await room.tap('.pt-modal button', { text: '就用这一块' });
  await room.until(`!document.querySelector('.pt-trim') && document.querySelector('.pt-sheet-face img')`, '头像先放上去给人看');
  await room.fits('sheet');
  await room.tap('.pt-modal button', { text: '存下' });
  await room.until(`!document.querySelector('.pt-modal') && document.querySelector('.pt-persona img')`, '书架上有了这一位');
  assert.deepEqual(await seen(`document.querySelector('.pt-persona img')`), { top: 'red', foot: 'red', square: true }, '裁下来的是脸那一块');
  const [person, usual] = await room.ui(`[pt.desk.get().library.personas[0], pt.desk.get().library.prefs['persona.default']]`);
  assert.equal(person.name, '阿岚');
  assert.equal(usual, person.id, '第一位自然是默认');
});

test('从酒馆搬来：备份和头像一起放下就对上号，再放一次不会变成两份', async () => {
  const backup = path.join(folder, 'personas_20260101.json');
  writeFileSync(backup, JSON.stringify({ personas: { '1717171717.png': '顾迟', 'user-default.png': '旅人' }, persona_descriptions: { '1717171717.png': { description: '退役的领航员，左手戴手套。', position: 0, title: '海上篇' }, 'user-default.png': { description: '', position: 0 } }, default_persona: '1717171717.png' }));
  const input = `document.querySelector('.pt-me .pt-bar input[type=file]')`;
  await room.chrome.files(input, 'panel', [backup]);
  await room.until(`pt.desk.get().library.personas.length === 3`, '两位都搬来了');
  assert.equal(await room.ui(`pt.desk.get().library.personas.find((item) => item.name === '顾迟').face`), '', '这次没有一起选头像');
  await room.chrome.files(input, 'panel', [backup, portrait('1717171717.png', BLUE)]);
  await room.until(`pt.desk.get().library.personas.find((item) => item.name === '顾迟').face`, '头像补上了');
  const people = await room.ui(`pt.desk.get().library.personas.map(({ name, note, text }) => ({ name, note, text }))`);
  assert.deepEqual(people, [{ name: '阿岚', note: '', text: '短发，背一只旧帆布包。说话直，不爱解释。' }, { name: '顾迟', note: '海上篇', text: '退役的领航员，左手戴手套。' }, { name: '旅人', note: '', text: '' }]);
  assert.equal(await room.ui(`pt.desk.usualPerson().name`), '阿岚', '已经有默认的，就不抢');
  await room.until(`document.querySelectorAll('.pt-persona img').length === 2`, '两张脸都挂上了');
  await room.fits('wall');
});

test('开局时点一下头像，名字和设定都带过去', async () => {
  await room.ui(`pt.desk.go({ at: 'start', id: ${JSON.stringify(room.packs.harbor)} })`);
  await room.until(`document.querySelector('.pt-start-form .pt-who button.is-on')?.innerText.includes('阿岚')`, '默认的那位已经选好');
  await room.tap('.pt-start-form .pt-who button', { text: '旅人' });
  assert.equal(await room.ui(`document.querySelector('.pt-start-form input[placeholder="故事里怎么叫你"]').value`), '旅人');
  await room.tap('.pt-start-form .pt-who button', { text: '阿岚' });
  await room.fits('start');
  await room.tap('.pt-start-form button', { text: '开始' });
  await room.until(`pt.desk.get().route.at === 'stage' && pt.desk.get().story?.turns.length === 1`, '进了舞台');
  const { user, own, persona } = await story();
  assert.deepEqual([user, own, persona], ['阿岚', false, '短发，背一只旧帆布包。说话直，不爱解释。']);
});

test('开局时改几句：不说存就只算这一段；说了存回，书架上跟着变；新写的一位当场也能存下', async () => {
  const first = await room.ui(`pt.desk.get().story.id`);
  const shelf = (name) => room.ui(`pt.desk.get().library.personas.find((item) => item.name === ${JSON.stringify(name)})?.text ?? null`);
  const open = async (who) => { await room.ui(`pt.desk.go({ at: 'start', id: ${JSON.stringify(room.packs.harbor)} })`); await room.tap('.pt-start-form .pt-who button', { text: who }); };
  const begin = async () => { const last = await room.ui(`pt.desk.get().story?.id ?? ''`); await room.tap('.pt-start-form button', { text: '开始' }); await room.until(`pt.desk.get().route.at === 'stage' && pt.desk.get().story?.id !== ${JSON.stringify(last)}`, '进了舞台'); return story(); };
  await open('旅人');
  const plain = await shelf('旅人');
  assert.equal(await room.ui(`Boolean(document.querySelector('.pt-start-form .pt-switch'))`), false, '没改就没有可存的');
  await room.write('.pt-start-form textarea', '这一回，他是来还债的。');
  assert.match(await text('.pt-start-form .pt-switch'), /把改动也存回「旅人」\s*不开的话，只改这段故事里的你/);
  const once = await begin();
  assert.deepEqual([once.user, once.own, once.persona, await shelf('旅人')], ['旅人', true, '这一回，他是来还债的。', plain]);
  await open('旅人');
  await room.write('.pt-start-form textarea', '灯塔守的远亲，来还一笔旧债。');
  await room.tap('.pt-start-form .pt-switch');
  await room.fits('keep-change');
  const back = await begin();
  assert.deepEqual([back.own, back.persona, await shelf('旅人')], [false, '灯塔守的远亲，来还一笔旧债。', '灯塔守的远亲，来还一笔旧债。']);
  await open('新的一位');
  await room.write('.pt-start-form input[placeholder="故事里怎么叫你"]', '程野');
  await room.write('.pt-start-form textarea', '记账的，过目不忘。');
  assert.match(await text('.pt-start-form .pt-switch'), /把「程野」存成身份/);
  await room.tap('.pt-start-form .pt-switch');
  const fresh = await begin();
  assert.deepEqual([fresh.user, fresh.own, fresh.persona, await shelf('程野')], ['程野', false, '记账的，过目不忘。', '记账的，过目不忘。']);
  await open('新的一位');
  await room.write('.pt-start-form input[placeholder="故事里怎么叫你"]', '过客');
  const passing = await begin();
  assert.deepEqual([passing.user, passing.who, await shelf('过客')], ['过客', '', null]);
  // The tests after this one find the shelf and the story as they were.
  const { library } = await room.wire.app('sync', {});
  const known = (name) => library.personas.find((item) => item.name === name);
  await room.wire.app('persona.save', { persona: { ...known('旅人'), text: plain } });
  await room.wire.app('persona.remove', { id: known('程野').id });
  await room.ui(`pt.desk.open(${JSON.stringify(first)})`);
  await room.until(`pt.desk.get().story?.id === ${JSON.stringify(first)} && pt.desk.get().library.personas.length === 3`, '回到原来那一段');
});

test('演到一半换个人：旧话还是旧人说的，主笔也听得懂', async () => {
  await room.ui(`(async () => { await pt.desk.pref('ui.mode', 'book'); pt.desk.setView('stage'); })()`);
  await room.write('#send_textarea', '我把票根递过去。');
  await room.enterKey();
  const { ctx } = await room.agent(await room.said(1), { prose: '阿舟：「先收好。」', state: '主角.体力 -= 1', scene: { title: '票根', present: ['阿舟'] } });
  await room.tap('.pt-whoami');
  await room.fits('whobar');
  await room.tap('.pt-whobar .pt-who button', { text: '顾迟' });
  await room.until(`pt.desk.get().story.user === '顾迟'`, '换成了顾迟');
  assert.deepEqual((await story()).before.map((item) => item.name), ['阿岚']);
  const plate = `[...document.querySelectorAll('.pt-act')].map((item) => item.querySelector('.pt-plate').innerText.trim())`;
  assert.deepEqual(await room.ui(plate), ['阿岚'], '说过的话还是阿岚说的');
  assert.equal((await seen(`document.querySelector('.pt-act .pt-portrait img')`)).top, 'red', '头像也还是阿岚的');
  await room.write('#send_textarea', '我从雨里走进来，问船还开不开。');
  await room.enterKey();
  const { packet } = await room.agent(await room.said(2), { prose: '阿舟抬头看了看新来的人。', state: '', scene: { title: '新来的人', present: ['阿舟'] } }, ctx);
  assert.match(packet, /玩家此前扮演阿岚，现在扮演顾迟。阿岚仍是故事里的人/);
  assert.match(packet, /主角 顾迟[\s\S]*退役的领航员/, '新的设定送到了');
  assert.deepEqual(await room.ui(plate), ['阿岚', '顾迟']);
  await room.until(`document.querySelectorAll('.pt-act .pt-portrait img').length === 2`, '两张脸都在');
  assert.equal((await seen(`document.querySelectorAll('.pt-act .pt-portrait img')[1]`)).top, 'blue');
});

test('书架上改了，故事跟着变；故事里单独改的，只算这一段', async () => {
  await place('身份');
  await room.tap('.pt-persona button[title="编辑"]', { nth: 1 });
  await room.write('.pt-sheet textarea', '退役的领航员，左手戴手套，怕黑。');
  await room.tap('.pt-modal button', { text: '存下' });
  await room.until(`pt.desk.get().story.persona.endsWith('怕黑。')`, '正在演的故事跟着变');
  await place('舞台');
  await room.tap('.pt-top .pt-title');
  await room.until(`document.querySelector('.pt-storyinfo')`, '故事抽屉');
  await room.write('.pt-storyinfo textarea', '在这段故事里，他谁也不信。');
  await room.tap('.pt-storyinfo button', { text: '存下' });
  await room.until(`pt.desk.get().story.own === true`, '单独改过');
  await room.fits('drawer');
  assert.equal(await room.ui(`pt.desk.get().library.personas.find((item) => item.name === '顾迟').text`), '退役的领航员，左手戴手套，怕黑。', '书架上那位没被改');
  await room.tap('.pt-storyinfo button', { text: '换回书架上的' });
  await room.until(`pt.desk.get().story.own === false && pt.desk.get().story.persona.endsWith('怕黑。')`, '又一样了');
  await room.ui('pt.desk.drawer(null)');
});

test('原卡界面里：头像是自己的，菜单里就能换人，卡片脚本问得到有哪些身份', async () => {
  const { id } = await room.wire.app('story.create', { packId: room.packs.phone });
  await room.ui(`pt.desk.open(${JSON.stringify(id)})`);
  await room.until(`pt.desk.get().story?.id === ${JSON.stringify(id)} && pt.desk.get().page.state === 'ready'`, '原卡界面打开', 30_000);
  assert.equal((await story()).user, '阿岚', '没有特别指定，就是默认的那位');
  const phrases = (await room.stand.messages()).length;
  const made = await room.wire.app('act', { story: id, action: '我敲了敲桌面。' });
  await room.ui('pt.desk.sync()');
  await room.agent(`继续 T2 · ${made.token}`, { prose: '屏幕亮了一下。', state: '', scene: { title: '亮屏' } });
  assert.equal((await room.stand.messages()).length, phrases);
  const mine = `[...document.querySelectorAll('#chat .mes[is_user="true"]')]`;
  const page = (code) => room.stand.card(code);
  await room.stand.untilCard(`${mine}.length === 1`);
  const face = `(async () => { const image = ${mine}.at(-1).querySelector('.avatar img'); await image.decode(); const pen = Object.assign(document.createElement('canvas'), { width: 4, height: 4 }).getContext('2d'); pen.drawImage(image, 0, 0, 4, 4); const [r, , b] = pen.getImageData(2, 1, 1, 1).data; return [${mine}.at(-1).getAttribute('ch_name'), r > 150 ? 'red' : b > 150 ? 'blue' : 'other']; })()`;
  assert.deepEqual(await page(face), ['阿岚', 'red']);
  await page(`document.getElementById('options_button').click()`);
  await page(`document.getElementById('pt-who').click()`);
  await room.until(`document.querySelector('.pt-quick-panel .pt-who')`, '面板上的一排头像');
  await room.fits('quick');
  await room.tap('.pt-quick-panel .pt-who button', { text: '顾迟' });
  await room.until(`pt.desk.get().story.user === '顾迟'`, '换过来了');
  await room.stand.untilCard(`SillyTavern.getContext().name1 === '顾迟'`);
  await wait(300);
  assert.deepEqual(await page(face), ['阿岚', 'red'], '那句话还是阿岚说的');
  assert.deepEqual(await page(`(({ name1, powerUserSettings }) => [name1, powerUserSettings.persona_description, Object.values(powerUserSettings.personas)])(SillyTavern.getContext())`), ['顾迟', '退役的领航员，左手戴手套，怕黑。', ['阿岚', '顾迟', '旅人']]);
  assert.deepEqual(await page(`[TavernHelper.getPersonaNames(), TavernHelper.getPersona('阿岚').description, TavernHelper.getPersona().name]`), [['阿岚', '顾迟', '旅人'], '短发，背一只旧帆布包。说话直，不爱解释。', '顾迟']);
  await page(`(async () => { await TavernHelper.triggerSlash('/persona-set 旅人'); })()`);
  await room.until(`pt.desk.get().story.user === '旅人'`, '卡片脚本也能换');
});

test('窄边栏里也放得下', async () => {
  await room.size(420, 860);
  await place('身份');
  await room.until(`document.querySelectorAll('.pt-persona').length === 3`, '三位都在');
  await room.fits('narrow');
  await room.tap('.pt-persona button[title="编辑"]');
  await room.fits('narrow-sheet');
  await room.chrome.key('Escape', 'Escape', 27);
  await room.until(`!document.querySelector('.pt-modal')`, '没改过就直接关上');
  await room.ui(`pt.desk.go({ at: 'start', id: ${JSON.stringify(room.packs.harbor)} })`);
  await room.until(`document.querySelector('.pt-start-form .pt-who')`, '开局页');
  await room.fits('narrow-start');
  assert.deepEqual(room.complaints(), []);
});
