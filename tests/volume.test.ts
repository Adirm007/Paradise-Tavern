/** A volume from its first plan to its archive, the way the story, the writer and the director's own conversation live through it. */
import assert from 'node:assert/strict';
import path from 'node:path';
import { before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { aideKey } from '../src/core/aides';
import type { Handed, ParadiseEngine } from '../src/core/engine';
import type { Story } from '../src/core/story';
import { storyView } from '../src/core/sync';
import { director } from '../src/mods/director';
import type { DirectorBook, DirectorView } from '../src/mods/director/view';
import { Errands } from '../src/server/errands';
import { Post } from '../src/server/post';
import { brief, delivery, INDEX, OUTLINE, said, TRUTH } from './director-script';
import { FakeHost, type FakeTalk } from './host';
import { holding, newStory, play, pluggedWith, tempDir } from './kit';

const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('导演插话和两层偏好在落盘后完整读回', async () => {
  const engine = await pluggedWith([director], 'harbor');
  const story = await newStory(engine, 'harbor');
  engine.mods.set(null, { director: { on: true } });
  const on = stage(engine, story);
  const text = '0123456789'.repeat(1200);
  await engine.mods.panel(null, 'director', 'wishes', { text });
  await on.ask('wishes', { name: 'card', text });
  assert.deepEqual((await on.look()).wishes, { all: text, card: text });
  await on.ask('open');
  await on.ask('say', { text });
  assert.equal(on.view().works[0]!.notes.at(-1)?.text, text);
});
const verdict = (more: Record<string, unknown> = {}): string => { const { next_brief, ...rest } = said(more); return `${JSON.stringify(rest)}\n<next_brief>\n${next_brief as string}\n</next_brief>`; };
const later = (check: () => boolean, what: string): Promise<void> => new Promise((resolve, reject) => { let tries = 0; const look = () => { if (check()) resolve(); else if ((tries += 1) > 200) reject(new Error(what)); else setTimeout(look, 25); }; look(); });

/** One story with the director on, and everything the player and both agents do with it. */
function stage(engine: ParadiseEngine, story: Story) {
  const view = (): DirectorView => storyView(engine, story).mods!.director!.view as unknown as DirectorView;
  const ask = (op: string, input: object = {}) => engine.mods.panel(story, 'director', op, input);
  const look = async (): Promise<DirectorBook> => await ask('look') as DirectorBook;
  const act = (action: string, given?: unknown, options: object = {}) => play(engine, story, action, { prose: `${action}\n\n雾从栈桥那头漫过来，灯还是没有亮。`, ...(given === undefined ? {} : { mods: { director: given } }) }, options);
  const lore = (title: string) => engine.searchLore(story, { query: title, all: true }).hits.find((item) => item.title === title);
  return { view, ask, look, act, lore };
}

describe('分卷导演：信使在岗，场记单独做', () => {
  let engine: ParadiseEngine;
  let host: FakeHost;
  let story: Story;
  let main: FakeTalk;
  let on: ReturnType<typeof stage>;
  const row = () => engine.library.aides.of(aideKey(story.id, 'director'));
  const talk = () => host.talks.get(engine.library.writers.of(aideKey(story.id, 'director'))!.conversation)!;
  const which = () => `${story.id}#${row()!.serial}`;
  const tool = async (op: string, text?: string, order = which()) => { const got = await engine.modTool('director', { op, text }, order); if (row()!.state === 'idle') talk().state = 'RUN_STATE_IDLE'; return typeof got === 'string' ? got : (got as Handed).text; };
  /** Somebody has come and is at work from now on; what it was told. */
  const called = async (about: RegExp) => { await later(() => row()?.state === 'taken' && about.test(row()!.pages[0] ?? ''), `没有人来办 ${about}`); talk().state = 'RUN_STATE_RUNNING'; return talk().said.at(-1)!; };
  const quiet = () => new Promise((resolve) => { setTimeout(resolve, 120); });

  before(async () => {
    engine = await pluggedWith([director], 'harbor');
    host = new FakeHost({ data: engine.dataDir, dist, folder: tempDir('sidecar') });
    holding.push(() => host.stop());
    await host.start();
    // eslint-disable-next-line no-new
    new Errands(engine, new Post(engine.dataDir));
    engine.mods.set(null, { director: { on: true } });
    story = await newStory(engine, 'harbor');
    main = host.add('写故事的那段', { project: 'proj-1' });
    engine.library.writers.hear(story.id, { conversation: main.id, model: main.model, phrase: 'TK-00000000' });
    on = stage(engine, story);
  });

  test('没开卷之前，主笔那边什么都没有，也没有人被叫起来', async () => {
    await on.act('我在缆桩上坐了一会儿。');
    const { packet, receipt } = await on.act('我沿着栈桥走过去。');
    assert.doesNotMatch(packet + receipt, /导演简报|场记|director/);
    await quiet();
    assert.equal(host.talks.size, 1);
    assert.deepEqual([on.view().volume, on.view().works.length, on.view().last], [null, 0, null]);
  });

  test('开卷：自己开一段对话，用写故事的那个模型；该看的都在面前，写故事的对话一句没听见', async () => {
    await on.ask('open', { text: '这一卷多写码头上的人情' });
    const { told, model } = await called(/编第 1 卷/);
    assert.equal(model, main.model);
    assert.match(talk().title, /导演$/);
    for (const part of ['单卷群像导演 · 总导演编纲与重构方法论', '主角实名：「林越」', '编第 1 卷的大纲', '这一卷多写码头上的人情', '第 3 幕', '我沿着栈桥走过去', 'op "hand"']) assert.ok(told.includes(part), part);
    assert.match(told, /## 世界书目录\n[^\n]*沈砚/);
    assert.doesNotMatch(told, /TK-|\{\{user\}\}|主角（`{2,}/);
    assert.equal(main.said.length, 0);
    assert.deepEqual([on.view().works[0]!.kind, on.view().volume], ['plan', null]);
    await assert.rejects(on.ask('open'), /已经在编纲/);
  });

  test('写到一半插话：不打断，下一次回话就带到；没照办之前交不了稿', async () => {
    assert.match(await tool('lore', '沈砚、码头老板'), /写一手好字[\s\S]*姓罗/);
    assert.match(await tool('draft', delivery().split('<volume_index>')[0]!), /存好了。[\s\S]*板块 A–E · Phase 1–3/);
    await on.ask('say', { text: '别让姜婶太早知情' });
    assert.equal(on.view().works[0]!.notes.at(-1)!.told, false);
    const held = await tool('hand', `<volume_index>${delivery().split('<volume_index>')[1]!}`);
    assert.match(held, /先别交[\s\S]*玩家刚刚插话[\s\S]*别让姜婶太早知情/);
    assert.deepEqual(on.view().works[0]!.notes.map((item) => item.told), [true, true]);
    assert.equal(on.view().volume, null);
    assert.match(await tool('edit', '<volume_outline><old>记账从不用纸，和阿舟</old><new>记账从不用纸，也还不知情，和阿舟</new></volume_outline>'), /存好了/);
    assert.match(await tool('hand', '交稿'), /大纲定稿，这一卷开始执导。\n办完了，对话里不用再说什么。/);
    assert.deepEqual([host.next(talk().id, 5).over, talk().said.length, main.said.length], [true, 1, 0]);
  });

  test('定稿之后：卷立起来了，新角色进了世界书而后台实情没有；主笔只拿到简报', async () => {
    const { volume, works } = on.view();
    assert.deepEqual([volume!.no, volume!.title, volume!.status, volume!.phase, volume!.phases, volume!.behind, volume!.keeper, works.length], [1, '退潮账', 'running', 1, ['熄灯之后', '反锁的第三层', '退潮'], 0, 'apart', 0]);
    assert.ok((await on.look()).outline.includes('也还不知情'));
    assert.match(on.lore('姜婶')!.text, /嗓门能盖过汽笛/);
    const { packet, receipt } = await on.act('我问阿舟那晚的事。');
    assert.match(packet, /导演简报（第 1 卷，只给你看）：\n【当前阶段与承接】Phase 1 · 熄灯之后。林越还站在棚子底下/);
    assert.match(packet, /〔插件〕导演简报怎么用/);
    for (const hidden of ['板块', TRUTH, '反锁的第三层', '场记', 'drift_level']) assert.ok(!packet.includes(hidden), hidden);
    assert.doesNotMatch(receipt, /导演/);
  });

  test('落盘之后场记自己来：便宜的那档，只看这一幕；一问一答就结束，下一幕的简报换新', async () => {
    const { told, model } = await called(/我问阿舟那晚的事/);
    assert.equal(model, 'gemini-helium-medium');
    for (const part of ['场记巡检与简报协议', '## 这次要做的：看最新一幕', '游标：Phase 1 / 3（熄灯之后）', '我问阿舟那晚的事。', TRUTH, 'op "verdict"']) assert.ok(told.includes(part), part);
    assert.match(await tool('verdict', '我觉得挺好'), /判定没有收：判定不是 JSON/);
    assert.match(await tool('verdict', verdict({ facts_add: ['阿舟承认见过沈砚'], next_brief: brief('第二份') })), /记下了：Phase 1 \/ 3（熄灯之后），顺轨。\n办完了/);
    assert.equal(host.next(talk().id, 3).over, true);
    assert.deepEqual([on.view().volume!.behind, on.view().volume!.progress, (await on.look()).facts], [0, '阿舟松了口', ['阿舟承认见过沈砚']]);
    const { packet } = await on.act('我去灯塔。');
    assert.match(packet, /导演简报（第 1 卷，只给你看）：\n【当前阶段与承接】第二份/);
    assert.doesNotMatch(packet, /导演简报怎么用/);
    const again = (await called(/我去灯塔/)).told;
    assert.ok(again.length < 700, `只该带新的一幕：${again.length}`);
    assert.match(again, /### 第 5 幕\n玩家：我去灯塔。/);
  });

  test('场记还没看完，玩家已经接着演：沿用上一份并说明；落后两幕就请主笔兼一次', async () => {
    const { packet } = await on.act('我推开塔底的门。');
    assert.match(packet, /导演简报：仍是上一份（写在上一幕落幕之前，与刚发生的事对不上的地方以正文为准）/);
    assert.doesNotMatch(packet, /第二份|场记/);
    assert.deepEqual([on.view().volume!.behind, on.view().volume!.keeper], [2, 'writer']);
    const next = await on.act('我往上走。', said({ phase_cursor: 2, next_brief: brief('主笔写的') }));
    assert.match(next.packet, /〔插件〕兼做场记[\s\S]*场记：这一幕写完，把判定一并交在 mods\.director 里[\s\S]*当前阶段的大纲：\n#### Phase 1：熄灯之后/);
    assert.ok(!next.packet.includes(TRUTH) && !next.packet.includes('#### Phase 2'));
    assert.deepEqual([on.view().volume!.behind, on.view().volume!.phase, (await on.look()).brief.includes('主笔写的')], [0, 2, true]);
    // The keeper comes in with an older scene after all: that has been settled.
    assert.match(await tool('verdict', verdict({ phase_cursor: 1 })), /已经有判定了[\s\S]*办完了/);
    assert.equal(on.view().volume!.phase, 2);
    const then = await on.act('我敲第三层的门。');
    assert.match(then.packet, /导演简报：就是你随上一幕交的那一份，照它写。/);
    assert.doesNotMatch(then.packet, /以下设定已失效/);
  });

  test('玩家把剧情带去了别处：场记喊破局，总导演接手重写，既成事实都留着', async () => {
    await called(/我敲第三层的门/);
    assert.match(await tool('verdict', verdict({ drift_level: 2, reason: '林越把第三层的门砸开，直接叫出了沈砚的名字', facts_add: ['第三层的门被砸开了'], next_brief: '' })), /结构破局/);
    const { told, model } = await called(/重写第 1 卷的后续/);
    assert.equal(model, main.model);
    for (const part of ['重写第 1 卷的后续', '林越把第三层的门砸开', '第三层的门被砸开了', '阿舟承认见过沈砚', 'restructure_note']) assert.ok(told.includes(part), part);
    const during = await on.act('我把灯点亮。');
    assert.match(during.packet, /后面的安排正在重排/);
    const turned = OUTLINE.replace('《退潮账》', '《亮灯之后》').replace('熄灯之后', '灯又亮了').replace('#### Phase 3：退潮', '#### Phase 3：离港');
    const index = { title: '亮灯之后', phases: [{ n: 1, title: '灯又亮了' }, { n: 2, title: '反锁的第三层' }, { n: 3, title: '离港' }], new_characters: INDEX.new_characters };
    assert.match(await tool('hand', `${delivery(turned, index, brief('重写后的'))}<restructure_note>门已经砸开，改从亮灯写起</restructure_note>`), /后续换上新的大纲了/);
    const { volume } = on.view();
    assert.deepEqual([volume!.title, volume!.phase, volume!.phases[0], volume!.turned, volume!.note, volume!.no], ['亮灯之后', 1, '灯又亮了', true, '门已经砸开，改从亮灯写起', 1]);
    const { facts, patches, people } = await on.look();
    assert.deepEqual([facts, patches, people.map((item) => [item.name, item.state])], [['阿舟承认见过沈砚', '第三层的门被砸开了'], [], [['姜婶', 'in'], ['验货书记', 'in']]]);
    // The scene told in the meantime has not been judged yet.
    assert.equal(volume!.behind, 1);
    await called(/看最新一幕[\s\S]*我把灯点亮/);
    await tool('verdict', verdict({ drift_level: 2, reason: '又变了', next_brief: brief('冷却') }));
    assert.deepEqual([on.view().works.length, (await on.look()).patches.length], [0, 1], '刚重写过，不再重写一遍');
  });

  test('撤回重写：大纲、阶段与补丁回到之前，发生过的事不抹掉；重掷与切分支时三样一起换', async () => {
    const after = story.head;
    await on.ask('undo');
    const back = on.view().volume!;
    assert.deepEqual([back.title, back.phase, back.turned], ['退潮账', 2, false]);
    assert.ok((await on.look()).facts.includes('第三层的门被砸开了'));
    assert.match((await on.look()).brief, /主笔写的/);
    await assert.rejects(on.ask('undo'), /没有可以撤回/);
    // Another version of the last scene: what was decided at it is gone with it, and the rework, one scene older, holds.
    const { turn } = await on.act('我把灯点亮。', undefined, { base: story.turn(after)!.parent, swipeOf: after });
    const swiped = on.view().volume!;
    assert.deepEqual([swiped.title, swiped.phase, swiped.behind], ['亮灯之后', 1, 1]);
    engine.switchBranch(story, after);
    assert.deepEqual([on.view().volume!.title, on.view().volume!.phase], ['退潮账', 2]);
    engine.switchBranch(story, turn);
    assert.equal(on.view().volume!.title, '亮灯之后');
    // Back before the volume was opened, there is none.
    const early = story.db.chain(turn)[0]!;
    engine.switchBranch(story, early);
    const other = await on.act('我转身回家。', undefined, { base: early });
    assert.doesNotMatch(other.packet, /导演简报（|【当前阶段/);
    assert.equal(on.view().volume, null);
    engine.switchBranch(story, turn);
  });

  test('玩家亲手改：大纲只送改动的行，写好的简报不被后来的判定盖掉，阶段可以拨', async () => {
    // Somebody was called for the scene that was told anew; the branch has been left and entered again since.
    await on.ask('again');
    await called(/看最新一幕[\s\S]*我把灯点亮/);
    await tool('verdict', verdict({ next_brief: brief('照旧') }));
    await assert.rejects(on.ask('outline', { text: '# 新的一卷\n没有阶段' }), /没有存/);
    const { outline } = await on.look();
    await on.ask('outline', { text: outline.replace('让发报机响完', '让发报机响到天亮') });
    await on.ask('phase', { id: 2 });
    assert.deepEqual([on.view().volume!.phase, on.view().volume!.turned], [2, false]);
    await on.act('我听着发报机的声音。');
    const { told } = await called(/我听着发报机的声音/);
    assert.match(told, /本卷大纲（[^\n]*）（改动的行：- 旧，\+ 新）\n- [^\n]*让发报机响完[^\n]*\n\+ [^\n]*让发报机响到天亮|\+ [^\n]*让发报机响到天亮/);
    assert.match(told, /游标：Phase 2 \/ 3/);
    assert.ok(told.length < 2600, `不该重送整份大纲：${told.length}`);
    await on.ask('brief', { text: '下一幕只写{{user}}和阿舟修船。' });
    await tool('verdict', verdict({ phase_cursor: 2, facts_add: ['发报机响了'], next_brief: brief('场记的') }));
    const now = await on.look();
    assert.deepEqual([now.brief, now.facts.at(-1)], ['下一幕只写林越和阿舟修船。', '发报机响了']);
  });

  test('连着两幕判定落幕：先停下来等玩家定；接着写就继续，归档就收起来，钩子留给下一卷', async () => {
    const step = async (action: string, more: object) => { await on.act(action); await called(new RegExp(action)); return tool('verdict', verdict({ phase_cursor: 3, ...more })); };
    await step('潮水退下去了。', { volume_completed: true });
    assert.equal(on.view().volume!.status, 'running');
    assert.match(await step('我们坐在灯塔下面。', { volume_completed: true }), /这一卷落幕了/);
    assert.equal(on.view().volume!.status, 'landed');
    assert.doesNotMatch((await on.act('天亮了。')).packet, /导演简报（/);
    await on.ask('go on');
    assert.deepEqual([on.view().volume!.status, on.view().volume!.behind], ['running', 1]);
    await called(/看最新一幕[\s\S]*天亮了/);
    await tool('verdict', verdict({ phase_cursor: 3, state_delta: '灯又亮了' }));
    await on.ask('finish');
    assert.deepEqual([on.view().volume, on.view().filed, on.view().last], [null, 1, { no: 1, title: '亮灯之后', dropped: false }]);
    let { filed, people } = await on.look();
    assert.deepEqual([filed[0]!.rough, filed[0]!.summary.startsWith('灯又亮了；阿舟承认见过沈砚')], [true, true]);
    assert.deepEqual(people.map((item) => [item.name, item.state]), [['姜婶', 'in'], ['验货书记', 'out']], '龙套歇下，留得住的人还在');
    assert.deepEqual([on.lore('姜婶')?.open, on.lore('验货书记')?.open], [true, false]);
    const { told, model } = await called(/归档/);
    assert.equal(model, 'gemini-helium-medium');
    assert.match(told, /给刚刚落幕的第 1 卷《亮灯之后》归档[\s\S]*本卷新出现的人：姜婶、验货书记/);
    assert.match(await tool('hand', '归档完成'), /档案没有收/);
    for (const invalid of ['{}', '{"title":"A"}', '{"summary":""}']) {
      assert.match(await tool('hand', invalid), /档案没有收/);
      assert.ok(on.view().works.some((work) => work.kind === 'archive'));
    }
    assert.match(await tool('hand', JSON.stringify({ title: '亮灯之后', summary: '沈砚走出了地窖，灯重新亮起。', hooks: ['罗老板蒙着的左眼', '没人认领的船钥匙'] })), /档案收好了/);
    ({ filed, people } = await on.look());
    assert.deepEqual([filed.length, filed[0]!.rough, filed[0]!.hooks], [1, false, ['罗老板蒙着的左眼', '没人认领的船钥匙']]);
    assert.doesNotMatch((await on.act('我收拾行李。')).packet, /导演简报（|归档/);
  });

  test('下一卷：接着上一卷的钩子编；交不出合格的稿子就停下来等人，草稿还在，看着能用就用', async () => {
    await on.ask('open', { text: '' });
    const { told } = await called(/编第 2 卷/);
    assert.match(told, /## 已完结的卷\n### 第 1 卷《亮灯之后》\n沈砚走出了地窖，灯重新亮起。\n留下的钩子：罗老板蒙着的左眼；没人认领的船钥匙/);
    for (let part = 1; part <= 6; part++) {
      assert.match(await tool('hand', `<volume_outline>\n${OUTLINE.slice(0, part * 50)}\n</volume_outline>`), /还不能收/);
      assert.equal(on.view().works[0]!.trouble, '');
    }
    await tool('draft', `<volume_outline>\n${OUTLINE}\n</volume_outline>`);
    for (let tries = 1; tries < 4; tries += 1) assert.match(await tool('hand', '交稿'), /还不能收。\n要改好才能交：\n1\. 还没有 <volume_index>。\n2\. 还没有 <first_brief>/);
    assert.match(await tool('hand', '交稿'), /先停在这里[\s\S]*办完了/);
    const [work] = on.view().works;
    assert.deepEqual([work!.trouble.includes('volume_index'), work!.usable, work!.slots.map((item) => item.id)], [true, false, ['volume_outline']]);
    await assert.rejects(on.ask('use', { id: work!.id }), /还不能用/);
    assert.match(JSON.stringify(await on.ask('draft', { id: work!.id })), /退潮账/);
    await on.ask('again');
    assert.match((await called(/编第 2 卷/)).told, /## 草稿里已经有的\n[\s\S]*volume_outline（[^\n]*）：[\d,]+ 字；板块 A–E · Phase 1–3[\s\S]*写好的不用重写/);
    await tool('draft', delivery().split('</volume_outline>')[1]);
    assert.equal(on.view().works[0]!.usable, true);
    await on.ask('use', { id: work!.id });
    assert.deepEqual([on.view().volume!.no, on.view().works.length], [2, 0]);
    assert.match(await tool('hand', '交稿'), /这份活已经作罢/);
    assert.deepEqual((await on.look()).people.map((item) => [item.volume, item.name, item.state]).slice(-1), [[2, '验货书记', 'in']], '上一卷见过的人不重复建档，歇着的叫回来');
  });

  test('放弃与取回：放弃的卷不算数，编号不往后跳；取回时停在原处', async () => {
    await on.ask('drop');
    assert.deepEqual([on.view().volume, on.view().filed, on.view().last], [null, 1, { no: 2, title: '退潮账', dropped: true }]);
    await on.ask('restore');
    assert.deepEqual([on.view().volume!.no, on.view().volume!.title, on.view().volume!.phase], [2, '退潮账', 1]);
    await on.ask('pause');
    assert.doesNotMatch((await on.act('我什么也没做。')).packet, /导演简报（/);
    assert.equal(on.view().paused!.by, 'user');
    await on.ask('resume');
    await called(/我什么也没做/);
    await tool('verdict', verdict());
    assert.equal(on.view().volume!.behind, 0);
  });

  test('关掉：派出去的事作罢，回合包里只剩一句失效；再打开，一卷停在原处', async () => {
    await on.act('我数了数船。');
    await called(/我数了数船/);
    engine.mods.set(story, { director: { on: false } });
    assert.equal(row()!.state, 'idle');
    const { packet } = await on.act('我又数了一遍。');
    assert.doesNotMatch(packet, /导演简报（|场记：/);
    assert.equal(storyView(engine, story).mods!.director!.view, undefined);
    engine.mods.set(story, { director: { on: null } });
    assert.deepEqual([on.view().volume!.no, on.view().volume!.behind], [2, 2]);
    talk().state = 'RUN_STATE_IDLE';
    await quiet();
  });
});

describe('分卷导演：没有信使，主笔兼做场记', () => {
  let engine: ParadiseEngine;
  let story: Story;
  let on: ReturnType<typeof stage>;
  before(async () => {
    engine = await pluggedWith([director], 'harbor');
    engine.mods.set(null, { director: { on: true } });
    story = await newStory(engine, 'harbor');
    on = stage(engine, story);
    await on.act('我沿着栈桥走过去。');
    // The line was carried by hand, and whoever read it handed the plan in.
    await on.ask('open');
    engine.mods.backstage.order(story, 'director', '');
    await engine.modTool('director', { op: 'open' }, `${story.id}#1`);
    await engine.modTool('director', { op: 'hand', text: delivery() }, `${story.id}#1`);
  });

  test('判定随正文一起交：阶段大纲一段只送一次，自己写的简报不再念给自己听', async () => {
    const first = await on.act('我问阿舟那晚的事。', said({ phase_cursor: 1, facts_add: ['阿舟承认见过沈砚'], next_brief: brief('下一份').replaceAll('{{user}}', '林越').replaceAll('<user>', '林越') }));
    assert.match(first.packet, /〔插件〕兼做场记[\s\S]*导演简报（第 1 卷，只给你看）[\s\S]*当前阶段的大纲：\n#### Phase 1/);
    assert.doesNotMatch(first.packet, new RegExp(`${TRUTH}|#### Phase 2`));
    assert.doesNotMatch(first.receipt, /导演/);
    const second = await on.act('我去灯塔。', JSON.stringify(said({ phase_cursor: 2, drift_level: 1, local_patch: '阿舟留在码头' })));
    assert.match(second.packet, /导演简报：就是你随上一幕交的那一份/);
    assert.doesNotMatch(second.packet, /兼做场记|当前阶段的大纲/);
    const third = await on.act('我往上走。', said({ phase_cursor: 2 }));
    assert.match(third.packet, /局部补丁[\s\S]*阿舟留在码头[\s\S]*当前阶段的大纲：\n#### Phase 2/);
    assert.deepEqual([on.view().volume!.phase, on.view().volume!.behind, on.view().volume!.keeper], [2, 0, 'writer']);
    assert.ok(second.packet.length < 3200, String(second.packet.length));
  });

  test('没交或交错：说得清怎么补；连着三次就停下来告诉玩家，不再占主笔的地方', async () => {
    const none = await on.act('我敲了敲墙。');
    assert.match(none.receipt, /导演：这一幕的判定没有交。用 rp_mod 补上/);
    assert.match(String(await engine.modTool('director', { op: 'verdict', text: verdict({ phase_cursor: 2 }) })), /补上了/);
    assert.equal(on.view().volume!.behind, 0);
    const wrong = await on.act('我又敲了敲。', '挺好的');
    assert.match(wrong.receipt, /判定没有收（判定不是 JSON/);
    await on.act('没有回音。');
    const third = await on.act('还是没有。');
    assert.doesNotMatch(third.receipt, /导演/);
    assert.deepEqual(on.view().paused, { by: 'failures', why: '主笔没有交判定' });
    assert.doesNotMatch((await on.act('我下楼。')).packet, /导演简报（|场记：/);
    await on.ask('resume');
    assert.match((await on.act('我又上楼。', said({ phase_cursor: 2 }))).packet, /场记：这一幕写完/);
    assert.deepEqual([on.view().paused, on.view().volume!.behind], [null, 0]);
  });

  test('破局：要重写的那句口令摆在界面上等人贴，正文照样往下写', async () => {
    const { receipt } = await on.act('我离开了港口。', said({ drift_level: 2, reason: '林越走了', next_brief: '' }));
    assert.doesNotMatch(receipt, /导演/);
    assert.deepEqual(on.view().works.map((item) => [item.kind, item.reason]), [['rework', '林越走了']]);
    const { packet } = await on.act('船开了。');
    assert.match(packet, /后面的安排正在重排/);
    assert.doesNotMatch(packet, /场记：/);
  });

  test('新角色先问过再建档；写作偏好分两层，单卡的说了算；规则可以改写，也可以恢复', async () => {
    const other = await newStory(engine, 'harbor');
    engine.mods.set(other, { director: { settings: { people: 'ask' } } });
    const there = stage(engine, other);
    await there.act('我走过去。');
    engine.mods.panel(null, 'director', 'wishes', { text: '少一点苦大仇深' });
    await there.ask('wishes', { name: 'card', text: '这张卡多写海' });
    engine.mods.panel(null, 'director', 'rules.save', { name: 'planner', text: `# 我的方法\n${'写得像人一点。'.repeat(40)}` });
    await there.ask('open', { text: '' });
    engine.mods.backstage.order(other, 'director', '');
    const told = (await engine.modTool('director', { op: 'open' }, `${other.id}#1`) as Handed).text;
    assert.match(told, /# 我的方法[\s\S]*【全局偏好】\n少一点苦大仇深\n\n【这张卡的偏好（与全局冲突时以这里为准）】\n这张卡多写海/);
    assert.doesNotMatch(told, /总导演编纲与重构方法论/);
    await engine.modTool('director', { op: 'hand', text: delivery() }, `${other.id}#1`);
    assert.deepEqual([(await there.look()).people.map((item) => item.state), there.lore('姜婶')], [['asked', 'asked'], undefined]);
    await there.ask('person', { volume: 1, name: '姜婶', state: 'in' });
    await there.ask('person', { volume: 1, name: '验货书记', state: 'declined' });
    assert.deepEqual([(await there.look()).people.map((item) => item.state), there.lore('姜婶')?.open], [['in', 'declined'], true]);
    const rules = await engine.mods.panel(null, 'director', 'rules', null) as { planner: { own: boolean }; patrol: { own: boolean } };
    assert.deepEqual([rules.planner.own, rules.patrol.own], [true, false]);
    await engine.mods.panel(null, 'director', 'rules.save', { name: 'planner', text: '' });
    assert.equal((await engine.mods.panel(null, 'director', 'rules', null) as { planner: { own: boolean } }).planner.own, false);
  });
});
