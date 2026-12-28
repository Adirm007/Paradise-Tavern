/** Plugins the way a player meets them: switched on once on their page, at work in every story, gone without a trace when they are off. And the director from its first volume to its archive. */
import assert from 'node:assert/strict';
import { after, before, test as one } from 'node:test';
import { brief, delivery, OUTLINE, said, TRUTH } from '../director-script.ts';
import { Ground, wait } from './ground.mjs';

/** Every step stands on the one before: once one has failed, the rest could only say so again. */
let broken = false;
const test = (name, work) => one(name, async (t) => { if (broken) { t.skip('前一步没有走通'); return; } broken = true; try { await work(); broken = false; } finally { if (broken) await room?.shot('broken').catch(() => undefined); } });
let room;
let app;
before(async () => {
  room = await Ground.open('mods', { cards: ['harbor'], global: true, courier: true });
  ({ app } = room);
  await room.ui(`pt.desk.pref('ui.writer', { way: 'new', model: 'pro' })`);
  await room.story('harbor');
  await room.ui(`(async () => { await pt.desk.pref('ui.mode', 'book'); pt.desk.setView('stage'); })()`);
});
after(() => room?.close());

/** The conversation the story is written in, and the director's own. */
const main = () => [...app.talks.values()].find((item) => !item.title.endsWith('导演'));
const aide = () => [...app.talks.values()].find((item) => item.title.endsWith('导演'));
const go = (name) => room.tap('nav[aria-label="主导航"] button', { text: name });
const drawer = `document.querySelector('.pt-drawer[data-drawer="mod:director"]')`;
const words = (inside = drawer) => room.ui(`${inside}?.innerText ?? ''`);
const view = () => room.ui(`JSON.stringify(pt.desk.get().story.mods?.director?.view ?? null)`).then(JSON.parse);
/** Waits for the next line in a conversation. */
async function told(where, count) { for (let tries = 0; tries < 200; tries += 1) { const lines = where()?.said ?? []; if (lines.length >= count) return lines[count - 1]; await wait(50); } throw new Error(`「${where()?.title}」一直没有收到第 ${count} 句`); }
/** The director's own agent has been called and is at work until its order is over. */
async function called(count) { const line = await told(aide, count); aide().state = 'RUN_STATE_RUNNING'; return line; }
const hand = async (line, op, text) => { const order = /^后台 director · (.+)$/.exec(line.text)[1]; const done = await room.wire.tool('rp_mod', { mod: 'director', story: order, op, text }); assert.equal(done.error, false, done.text); if (/办完了/.test(done.text)) { aide().state = 'RUN_STATE_IDLE'; assert.equal(app.next(aide().id).over, true, '交完就收场，不再问一次模型'); } await room.ui('pt.desk.sync()'); return done.text; };
const verdict = (more) => { const { next_brief, ...rest } = said(more); return `${JSON.stringify(rest)}\n<next_brief>\n${next_brief}\n</next_brief>`; };
/** One scene: the player says something, the writer reads its packet and files it. */
async function scene(line, count) { await room.write('#send_textarea', line); await room.enterKey(); const heard = await told(main, count); return room.agent(heard.text, { prose: `${line}\n\n雨声把话都盖住了。阿舟把缆绳又绕了一圈。` }); }
async function everywhere(name, sizes = [[1280, 820], [560, 900], [400, 820]]) { for (const [width, height] of sizes) { await room.size(width, height); await room.until(`document.querySelector('.pt-app').dataset.wide === '${width >= 980}'`, `换成 ${width} 宽`); await room.fits(`${name}-${width}`); } await room.size(1280, 820); await room.until(`document.querySelector('.pt-app').dataset.wide === 'true'`, '换回来'); }

test('插件页上点一下就开，当前故事马上带着；关掉就一点痕迹都没有', async () => {
  assert.equal(await room.ui(`document.querySelectorAll('.pt-marks button').length`), 10);
  await go('插件');
  await room.until(`document.querySelectorAll('.pt-mod').length > 0`, '插件列在这里');
  assert.equal(await room.ui(`Boolean(document.querySelector('.pt-modset'))`), false, '关着的时候只有一行说明');
  await room.tap('.pt-mod[data-mod="director"] .pt-switch');
  await room.until(`pt.desk.get().library.mods.find((mod) => mod.id === 'director').on && pt.desk.get().story.mods.director.on`, '开了');
  await room.until(`document.querySelectorAll('.pt-modset .pt-record').length === 2`, '两份规矩');
  await everywhere('page');
  assert.deepEqual(await room.faint(), [], '字看得清');
  await go('舞台');
  assert.equal(await room.ui(`document.querySelectorAll('.pt-marks button').length`), 11, '案头多了一个抽屉');
  await go('插件');
  await room.tap('.pt-mod[data-mod="director"] .pt-ability button', { text: '关' });
  await room.until(`pt.desk.get().story.mods.director.on === false`, '这段故事单独关了');
  await go('舞台');
  assert.equal(await room.ui(`document.querySelectorAll('.pt-marks button').length`), 10, '关了就没有抽屉');
  await go('插件');
  await room.tap('.pt-mod[data-mod="director"] .pt-ability button', { text: '跟随默认' });
  await room.until(`pt.desk.get().story.mods.director.on`, '又跟着默认');
});

test('规矩能改、能恢复；全局偏好记得住', async () => {
  await room.tap('.pt-modset .pt-record summary', { text: '场记的规矩' });
  await room.until(`document.querySelector('.pt-modset .pt-record[open] textarea').value.length > 1000`, '看得到原文');
  await room.fits('rules');
  await room.tap('.pt-modset .pt-record[open] textarea');
  await room.chrome.key('End', 'End', 35, { ctrl: true });
  await room.chrome.type('\n\n- 每份简报都要留一处玩家可以不接的话。');
  await room.tap('.pt-modset .pt-record[open] .pt-btn', { text: '存下' });
  await room.until(`/你改过的/.test(document.querySelector('.pt-modset .pt-record[open] summary').innerText)`, '记得是改过的');
  await room.tap('.pt-modset .pt-record[open] .pt-btn', { text: '用回自带的' });
  await room.tap('.pt-modal .pt-btn', { text: '用回自带的' });
  await room.until(`/自带的/.test(document.querySelector('.pt-modset .pt-record[open] summary').innerText) && !document.querySelector('.pt-modset .pt-record[open] textarea').value.includes('不接的话')`, '回到自带的');
  await room.write('.pt-modset > .pt-field textarea', '日常戏多一些。');
  await room.tap('.pt-modset > .pt-row .pt-btn', { text: '存下' });
  await room.until(`!document.querySelector('.pt-modset > .pt-row')`, '存好了');
});

test('开卷：导演自己开一段对话去编，进度看得见，稿子遮着，中途能插话', async () => {
  await go('舞台');
  await scene('我沿着栈桥走过去。', 1);
  await room.tap('.pt-marks button', { text: '分卷' });
  await room.until(`${drawer}`, '抽屉开了');
  await everywhere('empty');
  await room.write('.pt-volume textarea', '多写码头上的人情');
  await room.tap('.pt-volume .pt-btn', { text: '开卷' });
  const first = await called(1);
  for (const part of ['编第 1 卷的大纲', '多写码头上的人情', '日常戏多一些']) assert.ok(first.told.includes(part), part);
  await room.until(`/在编大纲/.test(${drawer}.innerText)`, '说它在编');
  assert.equal(main().said.length, 1, '写故事的那段一句也没有听见');

  await hand(first, 'draft', `<volume_outline>\n${OUTLINE.slice(0, OUTLINE.indexOf('#### Phase 2'))}\n</volume_outline>`);
  await room.until(`/本卷动态大纲[\\s\\S]*板块 A–D/.test(${drawer}.innerText)`, '看得见写到哪里');
  assert.equal(await room.ui(`document.body.innerText.includes(${JSON.stringify(TRUTH.slice(0, 12))}) || document.body.textContent.includes(${JSON.stringify(TRUTH.slice(0, 12))})`), false, '没翻开之前页面里没有');
  await room.write('.pt-volume .pt-field textarea', '姜婶要早点出场');
  await room.tap('.pt-volume .pt-btn', { text: '告诉它' });
  await room.until(`/姜婶要早点出场[\\s\\S]*它下一步会看到/.test(${drawer}.innerText)`, '插的话记下了');
  await everywhere('drafting');
  assert.match(await hand(first, 'hand', delivery()), /先别交[\s\S]*姜婶要早点出场/);
  await room.until(`/它看到了/.test(${drawer}.innerText)`, '它看到了');
  assert.match(await hand(first, 'hand', '交稿'), /定稿/);
  await room.until(`document.querySelector('.pt-slate')`, '这一卷开始执导');
  await room.until(`/《退潮账》编好了/.test(document.querySelector('.pt-toasts').innerText)`, '说了一声');
});

test('大纲遮着，照着打一遍才翻开；翻开之后能看、能改简报', async () => {
  assert.match(await words(), /第一卷[\s\S]*退潮账[\s\S]*1\n？\n2\n？\n3\n？/);
  assert.equal(await room.ui(`document.body.textContent.includes('反锁的第三层')`), false);
  await everywhere('veiled');
  await room.tap('.pt-masked');
  await room.until(`document.querySelector('.pt-oath')`, '问一声');
  assert.equal(await room.ui(`document.querySelector('.pt-modal footer .pt-btn[data-kind="main"]').disabled`), true);
  await room.fits('oath');
  await room.write('.pt-modal input', await room.ui(`document.querySelector('.pt-oath').innerText`));
  await room.enterKey();
  await room.until(`!document.querySelector('.pt-modal') && /反锁的第三层/.test(${drawer}.innerText)`, '翻开了');
  await everywhere('brief');
  await room.tap('.pt-volume .pt-segment button', { text: '大纲' });
  await room.until(`document.querySelector('.pt-outline')?.innerText.includes(${JSON.stringify(TRUTH.slice(0, 12))})`, '看得到大纲');
  await everywhere('outline');
  assert.deepEqual(await room.faint(), [], '字看得清');
  await room.tap('.pt-volume .pt-segment button', { text: '简报' });
  await room.write('.pt-volume textarea[aria-label="下一幕的简报"]', brief('Phase 1 · 雨还没停').replaceAll('{{user}}', '林越').replaceAll('<user>', '林越'));
  await room.tap('.pt-volume .pt-btn', { text: '存下' });
  await room.until(`!document.querySelector('.pt-volume .pt-btn[data-kind="main"]')`, '存好了');
});

test('主笔拿到简报，场记在自己的对话里看过这一幕，进度跟着走', async () => {
  const { packet } = await scene('我把票根拿给他看。', 2);
  assert.match(packet, /导演简报（第 1 卷，只给你看）[\s\S]*雨还没停/);
  assert.doesNotMatch(packet, new RegExp(TRUTH.slice(0, 12)));
  const line = await called(2);
  assert.match(line.told, /看最新一幕[\s\S]*我把票根拿给他看/);
  await room.until(`/在看最近的走向/.test(${drawer}.innerText)`, '说它在看');
  await hand(line, 'verdict', verdict({ phase_cursor: 2, state_delta: '阿舟认出了票根', facts_add: ['票根背面是灯塔的编号'], next_brief: brief('Phase 2 · 反锁的第三层') }));
  await room.until(`pt.desk.get().story.mods.director.view.volume.phase === 2 && /阿舟认出了票根/.test(${drawer}.innerText)`, '走到第二个阶段');
  await room.tap('.pt-volume .pt-segment button', { text: '记下的事' });
  await room.until(`/票根背面是灯塔的编号/.test(${drawer}.innerText)`, '记下的事');
  await everywhere('running');
});

test('重写后续要它照现在的局面来，换上之后还能撤回', async () => {
  await room.write('.pt-volume textarea', '他们已经和好了');
  await room.tap('.pt-volume .pt-btn', { text: '重写后续' });
  const line = await called(3);
  assert.match(line.told, /重写第 1 卷的后续[\s\S]*他们已经和好了/);
  await room.until(`/在重写后续/.test(${drawer}.innerText)`, '看得见在重写');
  await hand(line, 'hand', delivery(OUTLINE.replace('熄灯之后', '和好之后'), { title: '退潮账', phases: [{ n: 1, title: '和好之后' }, { n: 2, title: '反锁的第三层' }, { n: 3, title: '退潮' }] }, brief('Phase 1 · 和好之后')).replace('</self_check>', '</self_check>\n<restructure_note>\n玩家让他们先和好了\n</restructure_note>'));
  await room.until(`/后续的大纲重写过一次[\\s\\S]*先和好了/.test(${drawer}.innerText)`, '换上新的');
  await room.fits('turned');
  await room.tap('.pt-volume .pt-notice .pt-btn', { text: '撤回' });
  await room.tap('.pt-modal .pt-btn', { text: '用回原来的' });
  await room.until(`pt.desk.get().story.mods.director.view.volume.phases[0] === '熄灯之后'`, '换回来了');
});

test('收卷留下档案和钩子；放下的、收好的都能接回来', async () => {
  await room.tap('.pt-volume .pt-btn', { text: '收卷' });
  await room.tap('.pt-modal .pt-btn', { text: '收卷' });
  await room.until(`!pt.desk.get().story.mods.director.view.volume`, '收好了');
  const line = await called(4);
  await hand(line, 'hand', JSON.stringify({ title: '退潮账', summary: '灯灭之后的三天，阿舟把票根的来历说了一半。', hooks: ['罗老板蒙着的左眼', '没人认领的船钥匙'], entries: [] }));
  await room.until(`/演完的卷[\\s\\S]*第一卷《退潮账》/.test(${drawer}.innerText)`, '在架上');
  await room.tap('.pt-volume .pt-record summary', { text: '退潮账' });
  await room.until(`/没人认领的船钥匙/.test(${drawer}.innerText)`, '钩子留着');
  await everywhere('filed');
  await room.tap('.pt-volume .pt-btn', { text: '接回' });
  await room.until(`pt.desk.get().story.mods.director.view.volume?.title === '退潮账'`, '接回来了');
});

test('信使不在岗：抽屉里给出要自己发的那一句', async () => {
  await app.sleep();
  await room.until(`!pt.desk.get().library.courier`, '信使下岗', 20_000);
  await room.write('.pt-volume textarea', '换个写法');
  await room.tap('.pt-volume .pt-btn', { text: '重写后续' });
  await room.until(`/后台 director · /.test(document.querySelector('.pt-aide code')?.innerText)`, '那一句');
  await everywhere('byhand', [[1280, 820], [360, 640]]);
  await go('插件');
  await room.tap('.pt-mod[data-mod="director"] .pt-switch');
  await room.until(`!pt.desk.get().story.mods`, '关了');
  await go('舞台');
  assert.equal(await room.ui(`document.querySelectorAll('.pt-marks button').length`), 10);
});

test('走下来，浏览器一句抱怨也没有', () => { assert.deepEqual(room.complaints(), []); });
