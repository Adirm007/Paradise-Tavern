import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { At, Mod } from '../src/core/mods';
import { storyView, syncAnswer } from '../src/core/sync';
import { AppDesk } from '../src/server/app-api';
import { choiceIn, readMod, wishMod } from '../src/shared/mods';
import { engineWith, newStory, play, pluggedWith } from './kit';

/** A plugin that does a little of everything: it counts, listens, asks, and breaks when told to. */
function counter(id = 'counter', title = '计数器') {
  const calls: string[] = [];
  const broken = new Set<string>();
  const step = (name: string) => { calls.push(name); if (broken.has(name)) throw new Error(`${name} 坏了`); };
  const rows = (at: At) => { at.story.db.useBranch(at.head); return at.story.db.all(`SELECT n.text FROM ${id}_notes n JOIN chain c ON c.id = n.born_turn ORDER BY n.id`).map((row) => String(row.text)); };
  const mod: Mod = {
    id, title, line: '数一数写了几幕。', defaults: { loud: false, word: '一' },
    tables: `CREATE TABLE IF NOT EXISTS ${id}_notes (id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL, born_turn INTEGER NOT NULL)`,
    docs: (at) => { step('docs'); return [{ id: `doc:mod:${id}:how`, title: `${title}怎么写`, text: `把数到几写进 mods.${id}，用${at.settings.word}开头。` }]; },
    scene: (at) => { step('scene'); const text = `${title}：已经记了 ${rows(at).length} 条。`; const doc = { id: `mod:${id}:said`, title, text }; return at.courier.knows(doc.id, doc.text) ? { text: `${title}：同上。` } : { text, docs: [doc] }; },
    mute: () => { step('mute'); return new Set(); },
    land: (at, given, turn) => { step('land'); if (given !== undefined) at.story.db.run(`INSERT INTO ${id}_notes (text, born_turn) VALUES (?, ?)`, String(given), turn); step('late'); return given === undefined ? [] : [`${title}记下了「${given}」。`]; },
    task: (at, task, answer) => { step('task'); at.story.db.run(`INSERT INTO ${id}_notes (text, born_turn) VALUES (?, ?)`, `${task.input.why}：${answer}`, task.turn); return [`${title}收到了。`]; },
    tool: (at, call) => { step('tool'); return `${call.op}：${rows(at).join('、') || '还没有'}`; },
    panel: (at, op, input) => { step('panel'); if (op === 'ask') return at.ask({ title: '帮我数', prompts: [{ role: 'user', content: '数到三。' }], input: { why: '数数' } }); if (op === 'nudge') at.touch(); return { op, input: input ?? null, rows: rows(at) }; },
    view: (at) => { step('view'); return { count: rows(at).length }; },
  };
  return { mod, calls, broken };
}
const on = { on: true } as const;
const off = { on: false } as const;
/** Tokens are drawn by lot; everything else has to match to the letter. */
const plain = (text: string) => text.replace(/TK-[0-9A-F]{8}/g, 'TK').replace(/c\d+-[0-9a-f]{4}/g, 'ctx');

test('三层开关：内置关着，全局说了算，单段故事可以另定，认不得的设置丢掉', () => {
  const defaults = { loud: false, word: '一', list: [] };
  assert.deepEqual(readMod('a', defaults), { on: false, settings: defaults });
  assert.deepEqual(readMod('a', defaults, { a: { on: true, settings: { loud: true, word: 3, list: {}, other: 1 } } }), { on: true, settings: { loud: true, word: '一', list: [] } });
  assert.equal(readMod('a', defaults, { a: on }, { a: off }).on, false);
  assert.equal(readMod('a', defaults, { a: off }, { a: { settings: { loud: true } } }).on, false);
  assert.deepEqual(readMod('a', defaults, 'x', null, [], { a: 1 }), { on: false, settings: defaults });
  assert.deepEqual(wishMod(undefined, { a: on }), { a: { on: true } });
  assert.deepEqual(wishMod({ a: { on: true, settings: { word: '二' } } }, { a: { on: null } }), { a: { settings: { word: '二' } } });
  assert.deepEqual(wishMod({ a: { on: true, settings: { word: '二' } } }, { a: { settings: { loud: true } } }), { a: { on: true, settings: { word: '二', loud: true } } });
  assert.equal(wishMod({ a: on }, { a: { on: null, settings: null } }), null);
  assert.deepEqual(choiceIn({ a: { on: 'yes', settings: [] } }, 'a'), {});
});

test('插件关着和没装这个插件，回合包、回执、界面和存档都逐字相同', async () => {
  const { mod, calls } = counter();
  const bare = await engineWith('harbor');
  const engine = await pluggedWith([mod], 'harbor');
  const runs = await Promise.all([bare, engine].map(async (one) => {
    const story = await newStory(one, 'harbor');
    const out: string[] = [];
    for (const action of ['我沿着栈桥走过去。', '我把灯提高一点。']) { const { packet, receipt } = await play(one, story, action, { prose: '雾很厚。\n\n阿舟：「慢点。」', state: '主角.体力 -= 1', memory: '事件：林越提着灯走上栈桥' }); out.push(plain(packet), plain(receipt)); }
    const { id: _id, title: _title, ...view } = storyView(one, story);
    return { out, keys: Object.keys(view), stamp: syncAnswer(one, { build: '', outdated: false, courier: false }, { story: story.id }).storyStamp.split('|')[1], tables: story.db.all("SELECT name, sql FROM sqlite_master ORDER BY name"), prefs: story.db.all('SELECT key FROM prefs ORDER BY key') };
  }));
  assert.deepEqual(runs[1], runs[0]);
  assert.deepEqual(calls, []);
});

test('全局开一次，说明每段对话只送一次，内容随落盘交，数据跟着分支走', async () => {
  const { mod } = counter();
  const engine = await pluggedWith([mod], 'harbor');
  engine.mods.set(null, { counter: on });
  const story = await newStory(engine, 'harbor');
  const one = await play(engine, story, '我沿着栈桥走过去。', { prose: '雾很厚。', mods: { counter: '一' } });
  assert.match(one.packet, /### 〔插件〕计数器怎么写\n把数到几写进 mods\.counter，用一开头。/);
  assert.match(one.packet, /计数器：已经记了 0 条。\n\n写完调用 rp_commit_turn/);
  assert.match(one.receipt, /计数器记下了「一」。/);
  // The whole thing written out as text is the same thing.
  const two = await play(engine, story, '我把灯提高一点。', { prose: '灯晃了一下。', mods: '{ "counter": "二" }' });
  assert.doesNotMatch(two.packet, /怎么写/);
  assert.match(two.packet, /已经记了 1 条/);
  assert.deepEqual(storyView(engine, story).mods, { counter: { on: true, own: null, settings: { loud: false, word: '一' }, view: { count: 2 } } });
  const swipe = await play(engine, story, '我把灯提高一点。', { prose: '灯灭了。', mods: { counter: '另一个二' } }, { swipeOf: two.turn });
  assert.match(swipe.packet, /计数器：同上。/, '同一段对话里已经看过的那句不重送');
  assert.equal(await engine.modTool('counter', { op: '念' }), '念：一、另一个二');
  engine.switchBranch(story, two.turn);
  assert.equal(await engine.modTool('计数器', { op: '念' }), '念：一、二');
  // A removed branch takes its rows along, even while the plugin is off.
  engine.mods.set(story, { counter: off });
  engine.removeBranch(story, swipe.turn);
  assert.deepEqual(story.db.all('SELECT text FROM counter_notes ORDER BY id').map((row) => row.text), ['一', '二']);
});

test('单段故事可以关掉，数据留着，再开接着用；关掉之后只交代一次', async () => {
  const { mod, calls } = counter();
  const engine = await pluggedWith([mod], 'harbor');
  engine.mods.set(null, { counter: on });
  const [story, other] = [await newStory(engine, 'harbor'), await newStory(engine, 'harbor')];
  await play(engine, story, '我沿着栈桥走过去。', { prose: '雾很厚。', mods: { counter: '一' } });
  engine.mods.set(story, { counter: off });
  calls.length = 0;
  const first = await play(engine, story, '我把灯提高一点。', { prose: '灯晃了一下。' });
  assert.match(first.packet, /以下设定已失效，不要再依据它们写：计数器怎么写/);
  const second = await play(engine, story, '我继续走。', { prose: '栈桥到头了。' });
  assert.doesNotMatch(first.receipt + second.packet + second.receipt, /计数器/);
  assert.deepEqual(calls, []);
  assert.deepEqual(storyView(engine, story).mods, { counter: { on: false, own: false, settings: { loud: false, word: '一' } } });
  assert.equal(engine.mods.on(other).counter?.word, '一');
  await assert.rejects(engine.modTool('counter', { op: '念' }, story.id), /插件「计数器」没有开/);
  engine.mods.set(story, { counter: { on: null } });
  assert.equal(await engine.modTool('counter', { op: '念' }, story.id), '念：一');
  assert.match((await play(engine, story, '我回头看。', { prose: '灯塔亮了。', mods: { counter: '四' } })).packet, /已经记了 1 条/);
});

test('取包之后才关，这一幕交来的照收；取包之后才开，下一幕才生效', async () => {
  const { mod } = counter();
  const engine = await pluggedWith([mod], 'harbor');
  const story = await newStory(engine, 'harbor');
  engine.mods.set(story, { counter: on });
  const held = engine.stage(story, { action: '我沿着栈桥走过去。' });
  const begun = await engine.begin({ token: held.token });
  engine.mods.set(story, { counter: off });
  const kept = await engine.commit({ token: held.token, ctx: begun.ctx, prose: '雾很厚。', mods: { counter: '一' } });
  assert.match(kept.text, /计数器记下了「一」/);
  const late = engine.stage(story, { action: '我把灯提高一点。' });
  const packet = await engine.begin({ token: late.token, ctx: begun.ctx });
  engine.mods.set(story, { counter: on });
  assert.equal((await engine.begin({ token: late.token, ctx: begun.ctx })).text, packet.text, '同一幕再取一次还是那份');
  const refused = await engine.commit({ token: late.token, ctx: begun.ctx, prose: '灯晃了一下。', mods: { counter: '二', nobody: '？' } });
  assert.match(refused.text, /插件「计数器」没有开，交给它的内容没有收。/);
  assert.match(refused.text, /插件「nobody」没有开/);
  assert.match((await play(engine, story, '我继续走。', { prose: '栈桥到头了。', mods: { counter: '三' } })).receipt, /计数器记下了「三」/);
});

test('插件故意报错：正文、状态和别的插件都不受影响，它自己写了一半的退掉', async () => {
  const [bad, good] = [counter('bad', '坏的'), counter('good', '好的')];
  const engine = await pluggedWith([bad.mod, good.mod], 'harbor');
  engine.mods.set(null, { bad: on, good: on });
  const story = await newStory(engine, 'harbor');
  const before = story.state(story.head) as Record<string, any>;
  bad.broken.add('late');
  const one = await play(engine, story, '我沿着栈桥走过去。', { prose: '雾很厚。', state: '主角.体力 -= 1', mods: { bad: '一', good: '一' } });
  assert.match(one.receipt, /第 2 幕已落盘/);
  assert.match(one.receipt, /插件「坏的」没有记上这一幕：late 坏了。正文与状态不受影响。\n好的记下了「一」。/);
  assert.equal(story.turn(one.turn)?.prose, '雾很厚。');
  assert.equal((story.state(story.head) as Record<string, any>).主角.体力, before.主角.体力 - 1);
  assert.deepEqual(['bad', 'good'].map((id) => Number(story.db.one(`SELECT COUNT(*) AS n FROM ${id}_notes`)!.n)), [0, 1]);
  for (const part of ['docs', 'mute', 'view']) bad.broken.add(part);
  const two = await play(engine, story, '我把灯提高一点。', { prose: '灯晃了一下。' });
  assert.match(two.packet, /## 注意\n- 插件「坏的」这一幕没有跑成：mute 坏了\n- 插件「坏的」这一幕没有跑成：docs 坏了/);
  assert.match(two.packet, /好的：已经记了 1 条/);
  assert.equal(storyView(engine, story).mods!.bad!.problem, 'view 坏了');
  assert.deepEqual(storyView(engine, story).mods!.good!.view, { count: 1 });
  // What cannot be read at all is said, and nothing else is held up by it.
  assert.match((await play(engine, story, '我继续走。', { prose: '栈桥到头了。', mods: '好的：二' })).receipt, /插件的内容没有收：mods 要写成/);
});

test('插件留下的任务：开着时列出来，关着时藏起来，答不对可以再交', async () => {
  const { mod, broken } = counter();
  const engine = await pluggedWith([mod], 'harbor');
  engine.mods.set(null, { counter: on });
  const story = await newStory(engine, 'harbor');
  const id = Number(await engine.mods.panel(story, 'counter', 'ask', undefined));
  assert.deepEqual(engine.openTasks(story, story.head), [{ id, title: '帮我数', note: '插件「计数器」在等这份结果' }]);
  engine.mods.set(story, { counter: off });
  assert.deepEqual(engine.openTasks(story, story.head), []);
  await assert.rejects(engine.task(id, '一二三'), /没有开/);
  engine.mods.set(story, { counter: { on: null } });
  assert.match((await engine.task(id)).text, /数到三。/);
  broken.add('task');
  await assert.rejects(engine.task(id, '一二'), /task 坏了/);
  broken.clear();
  const { rev } = story.db.meta();
  assert.match((await engine.task(id, '一二三')).text, /已收下。\n计数器收到了。\n对玩家只回一句/);
  assert.equal(story.db.meta().rev, rev, '故事本身没有变，原卡页不用重来');
  assert.deepEqual(engine.openTasks(story, story.head), []);
  assert.equal(await engine.modTool('counter', { op: '念' }), '念：数数：一二三');
});

test('静音的条目不进回合包、查设定时算没有启用，关掉插件就回来', async () => {
  const { mod } = counter();
  const engine = await pluggedWith([mod], 'harbor');
  const story = await newStory(engine, 'harbor');
  const { pack } = engine.packOf(story);
  const first = await play(engine, story, '我沿着栈桥走过去。', { prose: '雾很厚。' });
  const entry = pack!.lore.find((item) => item.enabled && item.constant && first.packet.includes(item.title))!;
  assert.ok(entry, '这张卡要有一条常驻设定');
  mod.mute = () => new Set([`lore:${entry.id}`]);
  engine.mods.set(story, { counter: on });
  const second = await play(engine, story, '我把灯提高一点。', { prose: '灯晃了一下。' });
  assert.match(second.packet, new RegExp(`以下设定已失效[^\\n]*${entry.title}`));
  assert.equal(engine.searchLore(story, { ids: [entry.id] }).hits[0]?.open, false);
  engine.mods.set(story, { counter: off });
  assert.match((await play(engine, story, '我继续走。', { prose: '栈桥到头了。' })).packet, new RegExp(`前文已给出的设定：[^\\n]*${entry.title}`));
  assert.equal(engine.searchLore(story, { ids: [entry.id] }).hits[0]?.open, true);
});

test('面板通道：开关、设置、插件自己的操作；只有竖线后面的印记会变', async () => {
  const { mod } = counter();
  const engine = await pluggedWith([mod], 'harbor');
  const story = await newStory(engine, 'harbor');
  const state = () => ({ build: '', outdated: false, courier: false });
  const desk = new AppDesk(engine, {} as never, state, {} as never, { tend: () => undefined } as never);
  const call = async (op: string, args: unknown) => { const answer = await desk.call(op, args); if (!answer.ok) throw new Error(answer.error); return (answer as { data: any }).data; };
  const stamp = async () => (await call('sync', {})).storyStamp.split('|') as [string, string];
  const start = await stamp();
  assert.deepEqual((await call('sync', {})).library.mods, [{ id: 'counter', title: '计数器', line: '数一数写了几幕。', on: false, settings: { loud: false, word: '一' } }]);
  await assert.rejects(call('mod.call', { story: story.id, mod: 'counter', op: '念' }), /没有开/);
  await call('mod.set', { mods: { counter: { on: true, settings: { word: '壹' } } } });
  const turned = await stamp();
  assert.equal(turned[0], start[0]);
  assert.notEqual(turned[1], start[1]);
  assert.equal((await call('sync', {})).story.mods.counter.settings.word, '壹');
  assert.deepEqual(await call('mod.call', { story: story.id, mod: 'counter', op: 'nudge', input: { a: 1 } }), { op: 'nudge', input: { a: 1 }, rows: [] });
  const nudged = await stamp();
  assert.deepEqual([nudged[0] === start[0], nudged[1] === turned[1]], [true, false]);
  await call('mod.set', { story: story.id, mods: { counter: { settings: { word: '贰' } } } });
  assert.deepEqual((await call('sync', {})).story.mods.counter.settings, { loud: false, word: '贰' });
  await call('mod.set', { story: story.id, mods: { counter: { on: null, settings: null } } });
  assert.equal(story.db.meta().cfg.mods, undefined, '收回决定之后，存档里不留东西');
  await assert.rejects(call('mod.set', { mods: { other: { on: true } } }), /没有插件 other，有的是 counter（计数器）/);
  await assert.rejects(call('mod.set', { mods: { counter: { on: 'yes' } } }), /请求不完整/);
  await call('mod.set', { mods: { counter: { on: false } } });
  assert.deepEqual(await stamp(), start);
});
