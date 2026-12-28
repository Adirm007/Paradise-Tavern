/** A panel opened from the sidebar belongs to no conversation. Its lines get there all the same: asked once, carried from then on, by hand only when nobody is there to carry them. */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { LOOKS } from '../../src/shared/looks.ts';
import { Ground, PAGE, wait } from './ground.mjs';

let room;
let app;
before(async () => {
  room = await Ground.open('carry', { cards: ['harbor'], global: true, courier: true });
  ({ app } = room);
  app.useModelCatalog();
  const hours = (count) => Date.now() - count * 3_600_000;
  app.add('随便聊聊', { at: hours(3), project: 'proj-1', environment: 'env-1' });
  app.add('把旧仓库的构建脚本整理一下，再看看依赖为什么这么大，能不能换成别的', { at: hours(26), model: 'gemini-helium-medium', state: 'RUN_STATE_RUNNING' });
  for (const age of [50, 80, 90, 100]) app.add('', { at: hours(age) });
});
after(() => room?.close());

const talk = (title) => [...app.talks.values()].find((item) => item.title.includes(title));
const strip = () => room.ui(`document.querySelector('.pt-waiting')?.innerText ?? ''`);
const asking = `document.querySelector('.pt-placing')`;
const modal = `document.querySelector('.pt-modal')`;
const picker = `document.querySelector('.pt-placing .pt-model-picker select')`;
const choose = async (where, family) => {
  await room.until(`document.querySelector('${where} .pt-model-picker select')`, '已读取模型清单');
  await room.ui(`(() => { const pick = document.querySelector('${where} .pt-model-picker select'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(pick, '${family}'); pick.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await room.until(`document.querySelector('${where} .pt-model-picker select')?.value === '${family}'`, '选中 ' + family);
};
/** Says a line the way a player does, on the built-in stage or in the card's own page. */
async function say(line, within = []) { await room.write('#send_textarea', line, { within }); await room.enterKey(); }
/** Waits until a conversation has been told something new and gives the line back. */
async function told(where, count) { for (let tries = 0; tries < 160; tries += 1) { const lines = where().said; if (lines.length >= count) return lines[count - 1]; await wait(50); } throw new Error(`「${where()?.title}」一直没有收到第 ${count} 句`); }
/** The writer in that conversation files the scene. */
const write = (line, prose = '雨声把话都盖住了。\n\n阿舟：「那条船没有灯。」') => room.agent(line.text, { prose });

test('第一句话问一次交给谁，选定之后每一幕都自己送到', async () => {
  await room.story('harbor');
  // From the card's own page: the question has to come over it.
  await room.until(`pt.desk.get().page.state === 'ready'`, '原卡界面');
  await say('我去问问那条夜里开出去的船。', [PAGE]);
  await room.until(asking, '问交给哪段对话');
  await room.until(picker, '模型列表');
  assert.match(await room.ui(`${modal}.innerText`), /新开一段对话[\s\S]*思考强度[\s\S]*超高[\s\S]*新开对话[\s\S]*接到已有的对话[\s\S]*随便聊聊[\s\S]*正忙着[\s\S]*没有名字的对话[\s\S]*自己发一次[\s\S]*继续 T2 · TK-/);
  assert.deepEqual(await room.ui(`[...${picker}.options].map(option => option.text)`), ['Gemini Neon', 'Gemini Carbon', 'Gemini Helium', 'Gemini Hydrogen', 'Orchestrator (Neon)', 'Orchestrator (Carbon)', 'Claude Opus 5.5', 'Claude Sonnet 5.5']);
  assert.equal(await room.ui(`${picker}.value`), 'gemini-4-neon');
  assert.equal(await room.ui(`document.activeElement.closest('.pt-modal button') === null`), true, '紧跟着的回车不会替玩家选');
  await room.fits('choose');
  await room.size(420, 860); await room.fits('choose-narrow'); await room.size(1280, 820);

  app.modelFailure = { status: 401, data: { code: 'unauthenticated', message: 'unauthenticated: missing CSRF token' } };
  await room.tap('.pt-placing .pt-btn', { text: '刷新模型' });
  await room.until(`/unauthenticated/.test(${modal}.innerText)`, '认证失败给出原因');
  assert.equal(await room.ui(`${picker} === null`), true, '失败时不展示旧的可用清单');
  assert.match(await room.ui(`${modal}.innerText`), /随便聊聊[\s\S]*自己发一次/);
  app.modelFailure = null;
  await room.tap('.pt-placing .pt-btn', { text: '刷新模型' });
  await room.until(picker, '刷新后恢复可选');

  await room.tap('.pt-placing .pt-mate', { text: '随便聊聊' });
  const first = await told(() => talk('随便聊聊'), 1);
  assert.match(first.text, /^继续 T2 · TK-[0-9A-F]{8}$/);
  assert.match(first.told, /rp_begin_turn/);
  await room.until(`!${modal} && /主笔收到了/.test(document.querySelector('.pt-waiting')?.innerText)`, '等候条说收到了');
  assert.equal(await room.ui(`pt.desk.get().library.prefs['ui.writer'] ?? null`), null, '接到已有的对话，不改以后的习惯');
  await write(first);

  await room.tap('.pt-views [role=tab]', { text: '自带舞台' });
  await say('我跟着他往码头走。');
  const second = await told(() => talk('随便聊聊'), 2);
  assert.match(second.text, /^继续 T3 · /);
  assert.equal(await room.ui(`Boolean(${modal})`), false, '第二句起什么也不弹');
  assert.equal(second.model, 'gemini-4-carbon-high', '沿用那段对话的模型');
  await room.until(`/Gemini 4 Carbon High · 我跟着他/.test(document.querySelector('.pt-waiting')?.innerText)`, '说出是谁在写');
  await write(second);
});

test('「故事」里看得见谁在写，能换模型、换对话', async () => {
  await room.tap('.pt-marks button', { text: '故事' });
  await room.until(`/随便聊聊[\\s\\S]*Gemini 4 Carbon High/.test(document.querySelector('.pt-talk')?.innerText)`, '谁在写');
  await choose('.pt-storyinfo', 'gemini-helium');
  await room.until(`pt.desk.get().story.writer.want === 'gemini-helium-high'`, '换模型时保留支持的强度');
  await room.tap('.pt-storyinfo .pt-efforts button', { text: '中' });
  await room.until(`pt.desk.get().story.writer.want === 'gemini-helium-medium'`, '记下想要的模型和强度');
  assert.equal(await room.ui('pt.desk.get().story.writer.missed'), '', '刚选的下一幕模型不能误报成已被宿主替换');
  await room.tap('.pt-storyinfo .pt-btn', { text: '换一段对话' });
  await room.until(asking, '换一段对话');
  assert.match(await room.ui(`${modal}.innerText`), /这段故事现在就在这里/);
  assert.equal(await room.ui(`/自己发一次|不再问/.test(${modal}.innerText)`), false, '没有话在等，就不提口令');
  await room.tap('.pt-modal .pt-tap', { text: '关上' });
  await room.chrome.key('Escape', 'Escape', 27);
  await say('我问他船名。');
  const line = await told(() => talk('随便聊聊'), 3);
  assert.equal(line.model, 'gemini-helium-medium');
  await write(line);
});

test('新开一段对话：选定具体模型与强度，说好以后都这样，下一段故事就不再问', async () => {
  await room.story('harbor');
  await say('我在岸边等。');
  await room.until(asking, '新故事问一次');
  const { size } = app.talks;
  await room.until(picker, '已读取上次主笔');
  assert.match(await room.ui(`document.querySelector('.pt-placing .pt-model-info').innerText`), /沿用上次 · gemini-helium-medium/);
  await choose('.pt-placing', 'gemini-pro-orchestrator');
  assert.match(await room.ui(`${modal}.innerText`), /此模型由宿主控制/);
  assert.equal(await room.ui(`document.querySelectorAll('.pt-placing .pt-efforts button').length`), 0);
  const staged = await room.ui('pt.desk.get().story.staged.token');
  app.modelCatalog.models['gemini-pro-orchestrator'].disabled = true;
  await room.tap('.pt-placing .pt-btn', { text: '新开对话' });
  await room.until(`/当前清单中没有 gemini-pro-orchestrator/.test(${modal}?.innerText)`, '确认时型号失效，重取当前清单');
  assert.equal(app.talks.size, size);
  assert.equal(await room.ui('pt.desk.get().story.staged.token'), staged);
  assert.equal(await room.ui(`document.querySelector('.pt-placing .pt-model-picker .pt-btn:disabled')?.textContent`), '新开对话');
  app.modelCatalog.models['gemini-pro-orchestrator'].disabled = false;
  await choose('.pt-placing', 'gemini-4-neon');
  await room.tap('.pt-placing .pt-efforts button', { text: '超高' });
  assert.equal(app.talks.size, size, '试选不花额度');
  assert.equal(await room.ui(`document.querySelector('.pt-placing .pt-model-info code').textContent`), 'gemini-4-neon-xhigh');
  app.refuse = 'quota exhausted for this model';
  await room.tap('.pt-placing .pt-btn', { text: '新开对话' });
  await room.until(`/quota exhausted/.test(${modal}?.innerText)`, '首次创建被拒绝');
  assert.equal(app.talks.size, size, '被拒绝不算已开');
  app.refuse = '';
  await room.tap('.pt-modal .pt-btn', { text: '再试一次' });
  await room.until(`!${modal} && pt.desk.get().story.writer?.heard`, '新对话收到了');
  assert.equal(app.talks.size, size + 1);
  const made = [...app.talks.values()].at(-1);
  assert.deepEqual([made.title.startsWith('乐园书库 · '), made.project, made.environment, made.model, made.said.length], [true, 'proj-1', 'env-1', 'gemini-4-neon-xhigh', 1]);
  assert.deepEqual(await room.ui(`pt.desk.get().library.prefs['ui.writer']`), { way: 'new', model: 'gemini-4-neon-xhigh' });
  await write(made.said[0]);

  await room.story('harbor');
  await say('我把灯举高。');
  await room.until(`pt.desk.get().story.writer?.heard`, '这一段自己开好了');
  assert.equal(app.talks.size, size + 2);
  assert.equal([...app.talks.values()].at(-1).model, 'gemini-4-neon-xhigh');
  assert.equal(await room.ui(`Boolean(${modal})`), false);
  await write([...app.talks.values()].at(-1).said[0]);

  // In the settings it can be taken back.
  await room.ui(`pt.desk.go({ at: 'settings' })`);
  await room.until(`document.querySelector('.pt-model-picker code')?.textContent === 'gemini-4-neon-xhigh'`, '设置回显完整模型');
  await room.ui(`pt.desk.pref('ui.writer', { way: 'new', model: 'flash' })`);
  await room.until(`/旧设置/.test(document.querySelector('.pt-model-picker').innerText)`, '识别旧档位');
  await choose('.pt-board', '');
  assert.equal(await room.ui(`pt.desk.get().library.prefs['ui.writer'].model`), '', '旧档位可以直接切回沿用上次主笔');
  await choose('.pt-board', 'claude-sonnet-5-5');
  assert.deepEqual(await room.ui(`[...document.querySelectorAll('.pt-efforts button')].map(item => item.textContent)`), ['低', '中', '高']);
  await room.tap('.pt-efforts button', { text: '中' });
  await room.until(`pt.desk.get().library.prefs['ui.writer'].model === 'claude-sonnet-5-5-medium'`, '保存另一种模型和思考强度');
  await room.fits('settings-model');
  await room.tap('.pt-modes button', { text: '第一句话时问我' });
  await room.until(`pt.desk.get().library.prefs['ui.writer'].way === 'ask'`, '改回问我');
  await room.fits('settings');
});

test('「在新对话里续接」自己开好，故事从此归它', async () => {
  await room.ui(`pt.desk.go({ at: 'stage' })`);
  await room.tap('.pt-marks button', { text: '故事' });
  const { size } = app.talks;
  await room.tap('.pt-storyinfo .pt-btn', { text: '在新对话里续接' });
  await room.until(`pt.desk.get().toasts.some((item) => /已经在「乐园书库 · .*」里续上/.test(item.text))`, '续上了');
  assert.equal(app.talks.size, size + 1);
  const made = [...app.talks.values()].at(-1);
  assert.match(made.said[0].text, /^续接 RLY-/);
  assert.equal(await room.ui(`pt.desk.get().story.writer.conversation`), made.id);
  await room.chrome.key('Escape', 'Escape', 27);
});

test('对话被删掉了：说清楚，换一段接着写，这句话不丢', async () => {
  app.talks.delete(await room.ui(`pt.desk.get().story.writer.conversation`));
  await say('我敲了敲船舷。');
  await room.until(`/已经删掉或归档/.test(${modal}?.innerText)`, '说原来那段没了');
  // Put aside, the line stays where it can be handed over later.
  await room.tap('.pt-modal .pt-tap', { text: '关上' });
  await room.until(`!${modal}`, '先放着');
  assert.match(await strip(), /还没有送出去/);
  assert.match(await room.ui(`document.querySelector('.pt-lampline').innerText`), /还没送出/);
  await room.fits('held');
  await room.size(420, 860); await room.fits('held-narrow'); await room.size(1280, 820);
  await room.tap('.pt-waiting .pt-btn', { text: '交给主笔' });
  await room.until(asking, '再问一次');
  const { length } = talk('随便聊聊').said;
  await room.tap('.pt-placing .pt-mate', { text: '随便聊聊' });
  const line = await told(() => talk('随便聊聊'), length + 1);
  await room.until(`!${modal}`, '收下了');
  await write(line);
});

test('信使不在：给口令，自己发过一次就认得；它回来之后接着自己送', async () => {
  await app.sleep();
  await say('我数了数桅杆。');
  await room.until(`/信使不在岗/.test(${modal}?.innerText)`, '口令卡');
  await room.fits('by-hand');
  const phrase = await room.ui(`document.querySelector('.pt-phrase').innerText`);
  const by = app.add('自己粘贴的那段');
  assert.match(app.hear(by.id, phrase).told, /rp_begin_turn/);
  await room.until(`!${modal} && /主笔收到了/.test(document.querySelector('.pt-waiting')?.innerText)`, '发过了，卡片自己收起来');
  await write(by.said[0]);

  await say('我又数了一遍。');
  await room.until(`/信使不在岗/.test(${modal}?.innerText)`, '还是不在');
  app.wake();
  const line = await told(() => by, 2);
  await room.until(`!${modal}`, '信使回来，自己送到了');
  await write(line);
});

test('宿主不肯收：把缘由说出来，能再试，也能自己发', async () => {
  app.refuse = 'quota exhausted for this model';
  await say('我熄了灯。');
  await room.until(`/quota exhausted/.test(${modal}?.innerText)`, '说出缘由');
  assert.match(await room.ui(`${modal}.innerText`), /再试一次[\s\S]*复制口令/);
  const phrase = await room.ui(`document.querySelector('.pt-phrase').innerText`);
  await room.fits('refused');
  app.refuse = '';
  await room.tap('.pt-modal .pt-btn', { text: '再试一次' });
  await room.until(`!${modal} && pt.desk.get().story.writer?.heard`, '这回收下了');
  await room.ui(`pt.desk.set({ trusting: true })`);
  await room.until(`/paradise-tavern_paradise-tavern\\/\\*/.test(${modal}?.innerText)`, '怎么不再问');
  await room.fits('trust');
  await room.tap('.pt-modal .pt-tap', { text: '关上' });
  // Finish the accepted turn. Otherwise a writer sync can dismiss the next test's dialogue.
  await write({ text: phrase });
  assert.equal(await room.ui('!!pt.desk.get().story.staged'), false);
});

test('六套装帧里这几张卡片都看得清', async () => {
  await room.ui(`(() => { const sheet = document.createElement('style'); sheet.textContent = '.pt-app *, .pt-app *::before, .pt-app *::after { transition: none !important; animation-duration: 1ms !important; animation-delay: 0s !important }'; document.head.append(sheet); })()`);
  const faint = [];
  const cards = { 选对话: `(async () => { pt.desk.set({ phrase: { text: '继续 T9 · TK-00000000', story: pt.desk.get().story.id, why: 'choose', note: '' } }); })()`, 口令: `pt.desk.set({ phrase: { text: '继续 T9 · TK-00000000', why: 'refused', note: '信使没能送到：一段缘由' } })`, 不再问: `pt.desk.set({ phrase: null, trusting: true })` };
  for (const [look, { name }] of Object.entries(LOOKS)) {
    await room.ui(`pt.desk.wear(${JSON.stringify(look)}, 'all', false)`);
    await room.until(`document.documentElement.dataset.look === ${JSON.stringify(look)}`, name);
    for (const [card, open] of Object.entries(cards)) {
      await room.ui(`pt.desk.set({ phrase: null, trusting: false })`);
      await room.ui(open);
      await room.until(card === '选对话' ? picker : modal, card);
      faint.push(...(await room.faint()).map((item) => `${name} · ${card} ${item}`));
      if (card === '选对话') await room.shot(`choose-${look}`);
    }
    await room.ui(`pt.desk.set({ phrase: null, trusting: false })`);
  }
  assert.deepEqual(faint, []);
});

test('浏览器一句抱怨也没有', () => assert.deepEqual(room.complaints(), []));
