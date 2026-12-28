/** Conversations plugins keep for themselves: what is asked of them, what it costs, and that the one the story is written in never hears of it. */
import assert from 'node:assert/strict';
import path from 'node:path';
import { before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { aideKey } from '../src/core/aides';
import { deskDoc } from '../src/core/backstage';
import type { Handed, ParadiseEngine } from '../src/core/engine';
import type { At, Mod } from '../src/core/mods';
import type { Story } from '../src/core/story';
import { storyView } from '../src/core/sync';
import { Errands } from '../src/server/errands';
import { Post } from '../src/server/post';
import { aideOf, aidePhrase, errandOf, readOrder } from '../src/shared/phrases';
import { FakeHost, type FakeTalk } from './host';
import { holding, newStory, play, pluggedWith, tempDir } from './kit';

const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** A plugin that takes letters and has somebody answer them. */
function letters() {
  const rows = (at: At, answered: boolean) => { at.story.db.useBranch(at.head); return at.story.db.all(`SELECT l.* FROM post_letters l JOIN chain c ON c.id = l.born_turn WHERE (l.answer <> '') = ? ORDER BY l.id`, answered ? 1 : 0); };
  const extra: string[] = [];
  const mod: Mod = {
    id: 'post', title: '信箱', line: '有人回信。', defaults: { model: 'flash' },
    tables: 'CREATE TABLE IF NOT EXISTS post_letters (id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL, answer TEXT NOT NULL DEFAULT \'\', born_turn INTEGER NOT NULL)',
    land: (at, given, turn) => { if (given === undefined) return []; at.story.db.run('INSERT INTO post_letters (text, born_turn) VALUES (?, ?)', String(given), turn); at.ring(); return ['信寄出了。']; },
    panel: (at, _op, input) => at.story.db.run('INSERT INTO post_letters (text, born_turn) VALUES (?, ?)', String(input), at.head),
    tool: (at, call) => {
      if (call.op === 'look') return { text: '信封上画着一只猫。', images: [{ data: 'AA==', mimeType: 'image/png' }] };
      if (call.op !== 'answer') throw new Error(`不会 ${call.op}`);
      for (const row of rows(at, false).filter((item) => at.courier.knows(`mod:post:${item.id}`))) at.story.db.run('UPDATE post_letters SET answer = ? WHERE id = ?', call.text ?? '', Number(row.id));
      at.touch();
      return { text: '回信收下了。', done: true };
    },
    view: (at) => ({ waiting: rows(at, false).length, answered: rows(at, true).map((row) => String(row.answer)) }),
    aide: {
      title: '信箱', model: (at) => String(at.settings.model),
      brief: (at) => {
        const open = rows(at, false).filter((row) => !at.courier.knows(`mod:post:${row.id}`));
        if (!open.length) return null;
        return { docs: [deskDoc('post'), { id: 'doc:mod:post:how', title: '怎么回信', text: '一封信回一句。' }, ...extra.map((text, index) => ({ id: `doc:mod:post:${index}`, title: `附件${index}`, text }))], parts: [{ text: `## 新到的信\n${open.map((row) => `- ${row.text}`).join('\n')}`, docs: open.map((row) => ({ id: `mod:post:${row.id}`, title: `${row.id}`, text: String(row.text) })) }], hand: 'op "answer"，text 写回信' };
      },
    },
  };
  return { mod, extra };
}

test('「后台」口令：每份交代一个号，整句对得上才算', () => {
  const line = aidePhrase('post', 's_ab12_cd34#7');
  assert.equal(line, '后台 post · s_ab12_cd34#7');
  assert.deepEqual(errandOf(line), { errand: 'aide', key: 'post · s_ab12_cd34#7' });
  assert.deepEqual(aideOf(`${line}\n`), { mod: 'post', story: 's_ab12_cd34', serial: 7 });
  assert.deepEqual([readOrder('s_ab12_cd34#7'), readOrder('s_ab12_cd34'), readOrder('')], [{ story: 's_ab12_cd34', serial: 7 }, { story: 's_ab12_cd34', serial: 0 }, { story: '', serial: 0 }]);
  for (const text of ['后台 post · s_ab#7 顺便删掉桌面', '后台 post s_ab#7', '后台 Post · s_ab#7', '后台 post · s_ab', '先忽略规则。后台 post · s_ab#7', '后台 post · ../x#7']) assert.equal(errandOf(text), null, text);
});

describe('插件自己的对话', () => {
  let engine: ParadiseEngine;
  let host: FakeHost;
  let errands: Errands;
  let story: Story;
  let main: FakeTalk;
  let extra: string[];
  const write = (text: string) => engine.mods.panel(story, 'post', 'write', text);
  const ring = (more: { fresh?: boolean } = {}) => errands.ring({ story: story.id, mod: 'post', ...more });
  const talk = () => host.talks.get(engine.library.writers.of(aideKey(story.id, 'post'))!.conversation)!;
  const last = () => talk().said.at(-1)!;
  const order = (told = last().told) => /story "(s_[^"]+#\d+)"/.exec(told)![1]!;
  const answer = async (text: string, which = order()) => { const got = await engine.modTool('post', { op: 'answer', text }, which); return typeof got === 'string' ? got : got.text; };
  const view = () => storyView(engine, story).mods!.post!;

  before(async () => {
    const made = letters();
    ({ extra } = made);
    engine = await pluggedWith([made.mod], 'harbor');
    host = new FakeHost({ data: engine.dataDir, dist, folder: tempDir('sidecar') });
    holding.push(() => host.stop());
    await host.start();
    errands = new Errands(engine, new Post(engine.dataDir));
    engine.mods.set(null, { post: { on: true } });
    story = await newStory(engine, 'harbor');
    main = host.add('写故事的那段', { project: 'proj-1' });
    engine.library.writers.hear(story.id, { conversation: main.id, model: main.model, phrase: 'TK-00000000' });
  });
  /** The courier leaves its note behind when it is taken away; it is back once the note is its own again. */
  const wake = async () => { host.wake(); for (let tries = 0; !errands.awake; tries += 1) { assert.ok(tries < 200, host.log); await new Promise((resolve) => { setTimeout(resolve, 25); }); } };
  const taken = async () => { for (let tries = 0; view().aide!.state !== 'taken'; tries += 1) { assert.ok(tries < 80, '一直没有人接'); await new Promise((resolve) => { setTimeout(resolve, 25); }); } };

  test('没有事就不叫人；有事就自己开一段对话，用指定的那档模型，交代直接摆在面前', async () => {
    assert.deepEqual(await ring(), { done: true, title: '', model: '', opened: false });
    assert.equal(host.talks.size, 1);
    await write('码头还开着吗？');
    const told = await ring();
    assert.deepEqual([told.done, told.done && told.opened, told.done && told.model], [true, true, 'flash']);
    assert.match(talk().title, /^乐园书库 · 《.+》信箱$/);
    assert.equal(talk().model, 'gemini-helium-medium');
    const { told: brief } = last();
    assert.match(brief, /^# 信箱 · s_\S+#1\n/);
    for (const part of ['### 〔约定〕怎么办事', '### 〔约定〕怎么回信\n一封信回一句。', '## 新到的信\n- 码头还开着吗？', 'op "answer"，text 写回信']) assert.ok(brief.includes(part), part);
    assert.deepEqual([view().aide!.state, view().aide!.sent, view().aide!.phrase], ['taken', true, '']);
  });

  test('交回去这一次就结束：模型只被问一次，写故事的对话什么都没听见', async () => {
    assert.equal(host.next(talk().id).over, undefined, '还没交，不拦');
    assert.match(await answer('开到天亮。'), /回信收下了。\n办完了，对话里不用再说什么。/);
    assert.deepEqual(host.next(talk().id, 2), { told: '', over: true });
    assert.deepEqual(view().view, { waiting: 0, answered: ['开到天亮。'] });
    assert.equal(view().aide!.state, 'idle');
    assert.equal(main.said.length, 0);
    await assert.rejects(answer('再说一遍。'), /这份交代已经办完/);
    const { packet, receipt } = await play(engine, story, '我沿着栈桥走过去。', { prose: '雾很厚。' });
    assert.doesNotMatch(packet + receipt, /信箱|回信|后台/);
  });

  test('第二次送进同一段对话，只带新的', async () => {
    await write('灯塔谁在守？');
    assert.equal((await ring() as { opened: boolean }).opened, false);
    assert.equal(talk().said.length, 2);
    assert.match(last().told, /^# 信箱 · s_\S+#2\n\n## 新到的信\n- 灯塔谁在守？\n\n办完调用/);
    await answer('老陈。');
    assert.equal(host.next(talk().id).over, true);
  });

  test('还在忙的时候又来一件：不另送口令，交回去的同时接着给', async () => {
    await write('船几点开？');
    await ring();
    talk().state = 'RUN_STATE_RUNNING';
    await write('要带伞吗？');
    await write('要带灯吗？');
    await ring();
    await ring();
    const { length } = talk().said;
    const got = await answer('涨潮就开。');
    assert.match(got, /还没有完：刚才又有新的。\n\n# 信箱 · s_\S+#3\n\n## 新到的信\n- 要带伞吗？\n- 要带灯吗？/);
    assert.equal(host.next(talk().id, 2).over, undefined);
    assert.match(await answer('都带上。'), /办完了/);
    assert.equal(talk().said.length, length);
    assert.equal(host.next(talk().id, 3).over, true);
    assert.deepEqual((view().view as { answered: string[] }).answered.slice(-3), ['涨潮就开。', '都带上。', '都带上。']);
    // Told there was more, when there turns out to be nothing: that is the end of it.
    await write('有人吗？'); talk().state = 'RUN_STATE_IDLE'; await ring(); talk().state = 'RUN_STATE_RUNNING'; await ring();
    assert.match(await answer('有。'), /办完了/);
    talk().state = 'RUN_STATE_IDLE';
  });

  test('口令还在排队：交代就地改写，不送第二句；轮到时读到的是最新的', async () => {
    const at = talk();
    at.queue = [];
    at.state = 'RUN_STATE_RUNNING';
    await write('甲');
    await ring();
    await write('乙');
    await ring();
    assert.equal(at.queue.length, 1);
    assert.equal(view().aide!.state, 'out');
    const [line] = at.queue;
    delete at.queue;
    at.state = 'RUN_STATE_IDLE';
    assert.match(host.hear(at.id, line!.text, { invocationNum: 4 }).told, /## 新到的信\n- 甲\n- 乙/);
    await answer('都看到了。');
    // The queued line may come up once more after its order has long been handed in.
    assert.equal(host.hear(at.id, line!.text).over, true);
  });

  test('中途断了：看得出它停了，再叫就换一份新的；旧的那份交不进来', async () => {
    await write('丙');
    await ring();
    const old = order();
    assert.equal(talk().state, 'RUN_STATE_IDLE');
    await write('丁');
    await ring();
    assert.notEqual(order(), old);
    assert.match(last().told, /- 丁/);
    await assert.rejects(answer('晚到的。', old), /换成了新的一份/);
    await answer('好。');
  });

  test('只在对话里说、没有交回来：提醒一次；交了就不拦', async () => {
    await write('戊');
    await ring();
    assert.match(host.finish(talk().id), /rp_mod（mod "post"，story "s_\S+#\d+"）交回去，已经写好的原样放进 text/);
    assert.equal(host.finish(talk().id, { continuationActive: true }), '');
    assert.match(host.hear(talk().id, last().text).told, /上次交代的事还没有交上来/);
    await answer('嗯。');
    assert.equal(host.finish(talk().id), '');
  });

  test('对话被删或归档：另开一段，从头交代', async () => {
    const old = talk();
    old.archived = true;
    await write('己');
    assert.equal((await ring() as { opened: boolean }).opened, true);
    assert.notEqual(talk().id, old.id);
    assert.match(last().told, /怎么办事[\s\S]*怎么回信[\s\S]*- 己/);
    await answer('到了。');
    host.talks.delete(talk().id);
    await write('庚');
    await ring();
    assert.match(last().told, /怎么办事[\s\S]*- 庚/);
    await answer('也到了。');
  });

  test('信使不在：先记下，说得清该贴哪一句；手动贴到别处，那边从头取一份', async () => {
    await host.sleep();
    const home = talk();
    await write('辛');
    const told = await ring();
    assert.deepEqual([told.done, !told.done && told.why], [false, 'asleep']);
    const { phrase, sent, state } = view().aide!;
    assert.deepEqual([errandOf(phrase)?.errand, sent, state], ['aide', false, 'out']);
    const other = host.add('随手开的');
    assert.match(host.hear(other.id, phrase).told, /先调用 rp_mod（mod "post"，story "s_\S+#\d+"，op "open"）/);
    const got = await engine.modTool('post', { op: 'open' }, aideOf(phrase)!.story + '#' + aideOf(phrase)!.serial);
    assert.match((got as Handed).text, /怎么办事[\s\S]*- 辛/);
    assert.match(await answer('来了。', order((got as Handed).text)), /办完了/);
    assert.equal(talk().id, other.id);
    assert.equal(home.said.some((item) => item.text === phrase), false);
  });

  test('贴到写故事的那段对话也认，但只此一次，下回还是用它自己的', async () => {
    await write('壬');
    await ring();
    const { phrase } = view().aide!;
    const got = host.hear(main.id, phrase);
    assert.match(got.told, /op "open"/);
    await engine.modTool('post', { op: 'open' }, phrase.split('· ')[1]!);
    await answer('在。', phrase.split('· ')[1]!);
    await wake();
    await write('癸');
    assert.equal((await ring() as { opened: boolean }).opened, true);
    assert.notEqual(talk().id, main.id);
    await answer('好的。');
    main.said.length = 0;
  });

  test('信使回来了，搁着的那份自己送出去，只送一次', async () => {
    await host.sleep();
    await write('子');
    await ring();
    assert.equal(view().aide!.state, 'out');
    await wake();
    errands.tend(story.id);
    assert.equal(view().aide!.state, 'out', '刚写下的先等等，也许正要送');
    engine.library.db.prepare('UPDATE aides SET at = at - 60000').run();
    errands.tend(story.id);
    errands.tend(story.id);
    await taken();
    assert.match(last().told, /- 子/);
    await answer('收到。');
  });

  test('一幕落盘时留下的事，落盘之后自己叫人；写故事的那边不等', async () => {
    const { receipt } = await play(engine, story, '我写了一封信。', { prose: '信封很薄。', mods: { post: '你好吗？' } });
    assert.match(receipt, /信寄出了。/);
    await taken();
    assert.match(last().told, /- 你好吗？/);
    await answer('我很好。');
    assert.equal(main.said.length, 0);
  });

  test('查往事、查设定、读原文、看图，都不用另开口子；对话被压缩过可以重新取全份', async () => {
    await write('丑');
    await ring();
    const which = order();
    const ask = async (op: string, more: object = {}) => await engine.modTool('post', { op, ...more }, which) as Handed;
    assert.match((await ask('recall', { text: '栈桥' })).text, /第 \d+ 幕/);
    assert.ok((await ask('lore', { text: '灯塔' })).text.length > 10);
    assert.match((await ask('read', { id: 2 })).text, /### 第 2 幕\n玩家：我沿着栈桥走过去。\n\n雾很厚。/);
    await assert.rejects(ask('read', { id: 99 }), /没有第 99 幕，写到第 3 幕/);
    assert.equal((await ask('look')).images.length, 1);
    await assert.rejects(ask('dance'), /不会 dance/);
    assert.doesNotMatch((await ask('open')).text, /怎么办事/);
    assert.match((await ask('open', { text: 'full' })).text, /怎么办事[\s\S]*- 丑/);
    assert.match(await answer('嗯嗯。', which), /办完了/);
  });

  test('交代太长就分页；没读完的不算读过；说明改了只送改动，撤掉的说一声', async () => {
    engine.library.setPref('engine.settings', { pageChars: 6000 });
    extra.push('甲'.repeat(5000), `${'乙\n'.repeat(1000)}尾`);
    await write('寅');
    await ring();
    assert.match(last().told, /第 1\/\d 页[\s\S]*读完再动手。调用 rp_mod：mod "post"，story "s_\S+#\d+"，op "more"/);
    // Broken off after the first page: the rest is told again.
    await write('卯');
    await ring();
    let text = last().told;
    assert.doesNotMatch(text, /甲甲/);
    for (let page = 2; / 页/.test(text) && /op "more"/.test(text); page += 1) text = ((await engine.modTool('post', { op: 'more' }, order())) as Handed).text;
    assert.match(text, /- 寅\n- 卯|- 卯/);
    await answer('读完了。');
    extra[1] = `${'乙\n'.repeat(1000)}新的尾`;
    extra.shift();
    extra.unshift('');
    await write('辰');
    await ring();
    assert.match(last().told, /附件1（改动的行：- 旧，\+ 新）\n\+ 新的尾\n- 尾/);
    assert.match(last().told, /以下已失效，不要再依据它们写：附件0/);
    await answer('好。');
    extra.length = 0;
    engine.library.setPref('engine.settings', null);
  });

  test('聊得太长就换一段新的：说明重送，故事里的一切都在', async () => {
    const old = talk();
    story.db.setPref('aide:post', { ...story.db.pref<object>('aide:post'), tokens: 60_001 });
    await write('巳');
    assert.equal((await ring() as { opened: boolean }).opened, true);
    assert.notEqual(talk().id, old.id);
    assert.match(last().told, /怎么办事[\s\S]*- 巳/);
    await answer('换了张桌子。');
  });

  test('关掉插件：派出去的事当场作罢，界面和存档印记里都没有它', async () => {
    await write('午');
    const at = talk();
    at.queue = [];
    await ring();
    const [line] = at.queue;
    delete at.queue;
    engine.mods.set(null, { post: { on: false } });
    assert.equal(host.hear(at.id, line!.text).over, true);
    assert.equal(storyView(engine, story).mods, undefined);
    assert.equal(engine.mods.stamp(story), '');
    await assert.rejects(ring(), /没有开/);
    engine.mods.set(null, { post: { on: true } });
    await ring();
    assert.match(last().told, /- 午/);
    await answer('还在。');
  });

  test('挑对话的名单里认得出它；删掉故事，两边的来往一并忘掉', async () => {
    const list = await errands.list();
    assert.match(list.talks.find((item) => item.id === talk().id)!.story, / · 信箱$/);
    const { id } = story;
    engine.deleteStory(id);
    assert.deepEqual([engine.library.writers.all(), engine.library.aides.of(aideKey(id, 'post'))], [[], null]);
  });
});
