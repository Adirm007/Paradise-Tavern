/** Turns as they really run: a player acts, an agent reads the packet and commits, the engine settles. */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { ParadiseEngine, Refusal } from '../src/core/engine';
import { WorldSim } from '../src/core/world-sim';
import { hashFile } from '../src/shared/gate';
import { PACK_FILES, type MechanismDefinition } from '../src/shared/pack';
import type { Tree } from '../src/core/state';
import type { Story } from '../src/core/story';
import type { Json } from '../src/shared/logic';
import { build, buildFrom, engineWith, newStory, play, tempDir } from './kit';

const at = (tree: Tree, key: string): Json | undefined => key.split('.').reduce<Json | undefined>((node, part) => (node !== null && typeof node === 'object' ? (node as Tree)[part] : undefined), tree);
const now = (story: Story, key: string) => at(story.state(story.head), key);
const refused = (pattern: RegExp) => (error: unknown) => { assert.ok(error instanceof Refusal, String(error)); assert.match((error as Error).message, pattern); return true; };

describe('一幕的完整流程', () => {
  test('守护、规则模块、章节开关和条件事件在一次提交里全部结算', async () => {
    const engine = await engineWith('harbor');
    const story = await newStory(engine, 'harbor');
    assert.equal(now(story, '主角.体力'), 80);
    const head = story.head;
    const { token } = engine.stage(story, { action: '我提着灯去问阿舟灯塔的事。' });
    const begun = await engine.begin({ token });
    const first = { packet: begun.text, receipt: '' };
    for (let page = 2; page <= begun.pages; page++) first.packet += '\n' + engine.more(token, page).text;
    const attempt = {
      prose: '阿舟（压低声音）：「沈砚走的那晚，我见过他。」', memory: ['事件：阿舟承认见过沈砚'], choices: ['追问', '离开'], scene: { place: '旧港三号码头', time: '深夜', present: ['阿舟'] },
      state: '人物.阿舟.好感 += 32 // 愿意开口\n主角.体力 -= 500\n剧情.编号 = "X"\n剧情.天数 = 2\n剧情.章节 = 不存在的章节\n主角.背包 << "旧船票"',
    };
    await assert.rejects(engine.commit({ token, ctx: begun.ctx, ...attempt }), (error: Error) => {
      first.receipt = error.message;
      return refused(/剧情\.编号.*只读/)(error);
    });
    assert.equal(story.head, head);
    assert.equal(story.waiting()?.token, token);
    assert.deepEqual(story.waiting()?.draft.submission, attempt);
    assert.match(first.receipt, /剧情\.章节.*只能是/);
    assert.equal(story.waiting()?.draft.partial.tree.主角.体力, 0);
    assert.equal(now(story, '主角.体力'), 80);
    assert.match(first.packet, /我提着灯去问阿舟灯塔的事/);
    assert.match(first.packet, /守塔人沈砚三天前失踪/);
    assert.match(first.packet, /序章写法/);
    assert.doesNotMatch(first.packet, /灯塔写法|地窖写法|<state>|varevent|xbgetvar/);
    assert.match(first.receipt, /剧情\.编号.*只读/);
    const corrected = attempt.state.split('\n').filter(line => !/^剧情\.(编号|章节) /.test(line)).join('\n');
    const landed = await engine.commit({ token, ctx: begun.ctx, state: corrected });
    assert.equal(story.turn(landed.turn)!.prose, attempt.prose);
    first.receipt = landed.text;
    assert.match(first.receipt, /超出范围 0~100/);
    // Clamped to zero by the field rule, then the card's own task wakes the player with one point left.
    assert.deepEqual([now(story, '主角.体力'), now(story, '主角.状态'), now(story, '剧情.编号')], [1, '昏迷', 'H-07']);
    assert.equal(now(story, '剧情.章节'), '灯塔');
    assert.deepEqual(now(story, '主角.背包'), ['湿火柴', '旧船票']);

    const second = await play(engine, story, '去灯塔看看。', { prose: '门没有锁。' });
    assert.match(second.packet, /灯塔写法/);
    assert.match(second.packet, /已失效.*章节：序章/);
    assert.match(second.packet, /阿舟会主动说出沈砚离开那晚的事/);
    assert.doesNotMatch(second.packet, /守塔人沈砚三天前失踪|序章写法/);
    // The script attached to that event ran after the reply, with the state the turn was written from.
    assert.deepEqual([now(story, '剧情.阿舟坦白'), now(story, '坦白次数')], [true, 1]);
    assert.deepEqual(story.turn(story.head)!.info.rejected ?? [], []);
  });

  test('主笔照着旧卡习惯写在正文里的更新块会被收走，不丢数值也不露在正文里', async () => {
    const engine = await engineWith('atelier');
    const story = await newStory(engine, 'atelier');
    const before = now(story, '工坊.资金') as number;
    await play(engine, story, '卖掉三瓶药水。', { prose: '露米把药水码进木箱。\n\n<UpdateVariable>\n<Analyze>卖货</Analyze>\n<JSONPatch>[{"op":"delta","path":"/工坊/资金","value":30}]</JSONPatch>\n</UpdateVariable>\n<StatusPlaceHolderImpl/>' });
    assert.equal(now(story, '工坊.资金'), before + 30);
    const turn = story.turn(story.head)!;
    assert.doesNotMatch(turn.prose, /UpdateVariable|JSONPatch|StatusPlaceHolder/);
    assert.match(turn.prose, /码进木箱/);
  });

  test('卡里的规矩说成「replace /路径」，主笔照着一行行写也认得', async () => {
    const engine = await engineWith('atelier');
    const story = await newStory(engine, 'atelier');
    const { receipt } = await play(engine, story, '进了一批货。', { prose: '露米把新到的货记在账上。', state: 'replace /世界/天气 "小雨"\ndelta /工坊/资金 -30 // 付货款\ninsert /库存/银砂 4\nremove /库存/铜粉\nset 世界.日期 = 2\ninsert /配方/- "退烧药"' });
    assert.doesNotMatch(receipt, /看不懂|被拒|未生效/);
    assert.deepEqual([now(story, '世界.天气'), now(story, '工坊.资金'), now(story, '库存'), now(story, '世界.日期'), now(story, '配方')], ['小雨', 70, { 月光草: 3, 银砂: 4 }, 2, ['基础药剂', '退烧药']]);
    // Half a line is no change, and it says so.
    const head = story.head;
    const half = { receipt: '' };
    await assert.rejects(play(engine, story, '再等等。', { prose: '雨没有停。', state: 'replace /世界/天气' }), (error: Error) => {
      half.receipt = error.message;
      return refused(/看不懂的状态行：replace \/世界\/天气/)(error);
    });
    assert.match(half.receipt, /看不懂的状态行：replace \/世界\/天气/);
    assert.equal(now(story, '世界.天气'), '小雨');
    assert.equal(story.head, head);
    const pending = story.waiting()!;
    assert.equal(pending.status, 'begun');
    assert.deepEqual(pending.draft.submission, { prose: '雨没有停。', state: 'replace /世界/天气' });
    const done = await engine.commit({ token: pending.token, ctx: pending.draft.ctx, state: '' });
    assert.equal(story.turn(done.turn)!.prose, '雨没有停。');
    assert.equal(now(story, '世界.天气'), '小雨');
    assert.equal(story.waiting(), null);
  });

  test('自定义标签的变量体系照样按状态行更新', async () => {
    const engine = await engineWith('arena');
    const story = await newStory(engine, 'arena');
    const state = structuredClone(story.state(story.head));
    const numeric = (function find(node: Json, trail: string[]): string | null { if (typeof node === 'number') return trail.join('.'); if (node && typeof node === 'object') for (const [key, value] of Object.entries(node)) { const found = find(value as Json, [...trail, key]); if (found) return found; } return null; })(state, []);
    assert.ok(numeric, JSON.stringify(state));
    await play(engine, story, '上场。', { prose: '沙尘扬起。', state: `${numeric} += 1` });
    assert.equal(now(story, numeric!), (at(state, numeric!) as number) + 1);
  });
});

describe('令牌与流程约束', () => {
  test('没取回合包、没读完、撤回、重复与空正文都给出能照着做的说明', async () => {
    const engine = await engineWith('letters');
    const story = await newStory(engine, 'letters');
    await assert.rejects(engine.begin({ token: 'TK-00000000' }), refused(/找不到令牌/));
    await assert.rejects(engine.begin({}), refused(/没有等待书写的行动/));

    const one = engine.stage(story, { action: '拆开最上面那封信。' }).token;
    await assert.rejects(engine.commit({ token: one, prose: '信纸已经脆了。' }), refused(/先调用 rp_begin_turn/));
    const begun = await engine.begin({ token: one });
    // The text handed over too early was kept, so nothing has to be written twice.
    const done = await engine.commit({ token: one, ctx: begun.ctx });
    assert.equal(story.turn(done.turn)!.prose, '信纸已经脆了。');
    const again = await engine.commit({ token: one, prose: '另一份正文' });
    assert.equal(again.turn, done.turn);
    assert.equal(story.turn(done.turn)!.prose, '信纸已经脆了。');
    await assert.rejects(engine.begin({ token: one }), refused(/已经落盘/));

    const two = engine.stage(story, { action: '烧掉它。' }).token;
    engine.abort(story, two);
    await assert.rejects(engine.begin({ token: two }), refused(/撤回/));
    const three = engine.stage(story, { action: '收进抽屉。' }).token;
    await engine.begin({ token: three });
    await assert.rejects(engine.commit({ token: three, prose: '   ' }), refused(/prose 是空的/));
  });

  test('玩家直接在对话里说的行动也能开一幕', async () => {
    const engine = await engineWith('letters');
    const story = await newStory(engine, 'letters');
    const begun = await engine.begin({ action: '我去敲隔壁的门。' });
    assert.match(begun.text, /我去敲隔壁的门/);
    await engine.commit({ token: begun.token, prose: '门开了一条缝。' });
    assert.equal(story.turn(story.head)!.action, '我去敲隔壁的门。');
  });

  test('回合包分页：没读完不能提交，读完后原样落盘', async () => {
    const engine = await engineWith('atelier');
    engine.library.setPref('engine.settings', { pageChars: 6000 });
    const story = await newStory(engine, 'atelier');
    engine.editLore(story, [{ name: '很长的工艺手册', content: Array.from({ length: 260 }, (_item, index) => `第 ${index + 1} 条：蒸馏温度与颜色的对应关系需要逐瓶记录，换锅必须重新校准。`).join('\n'), enabled: true, strategy: { type: 'constant', keys: [] } }], { src: 'user' });
    const { token } = engine.stage(story, { action: '开炉。' });
    const begun = await engine.begin({ token });
    assert.ok(begun.pages > 1, `只有 ${begun.pages} 页`);
    await assert.rejects(engine.commit({ token, prose: '炉火亮了。' }), refused(/页没有读/));
    let whole = begun.text;
    for (let page = 2; page <= begun.pages; page += 1) whole += engine.more(token, page).text;
    assert.match(whole, /第 1 条：/);
    assert.match(whole, /第 260 条：/);
    const done = await engine.commit({ token });
    assert.equal(story.turn(done.turn)!.prose, '炉火亮了。');
  });
});

describe('同一段对话里只送变化', () => {
  test('第二幕起不重复设定；换了对话则全部重送', async () => {
    const engine = await engineWith('atelier');
    const story = await newStory(engine, 'atelier');
    const first = await play(engine, story, '清点库存。', { prose: '架子上少了两瓶。' });
    const second = await play(engine, story, '补货。', { prose: '露米去了集市。' });
    assert.ok(second.packet.length < first.packet.length * 0.5, `${second.packet.length} / ${first.packet.length}`);
    const { token } = engine.stage(story, { action: '等她回来。' });
    const fresh = await engine.begin({ token, ctx: 'c1-dead' });
    assert.notEqual(fresh.ctx, second.ctx);
    assert.ok(fresh.text.length > first.packet.length * 0.8);
    assert.match(fresh.text, /露米去了集市/);
  });

  test('接力票据：新对话拿到完整设定与等待中的行动', async () => {
    const engine = await engineWith('harbor', 'letters');
    const story = await newStory(engine, 'harbor');
    await play(engine, story, '去问阿舟。', { prose: '他没有回头。', scene: { place: '旧港' } });
    const { token } = engine.stage(story, { action: '再问一次。' });
    const { ticket } = engine.prepareRelay(story);
    await newStory(engine, 'letters');
    const text = await engine.resume(ticket);
    assert.match(text, new RegExp(token));
    assert.equal(engine.activeId(), story.id);
    const begun = await engine.begin({ token });
    assert.match(begun.text, /守塔人沈砚三天前失踪/);
    assert.match(begun.text, /他没有回头/);
    await assert.rejects(engine.resume('RLY-FFFFFF'), refused(/找不到接力票据/));
  });
});

describe('分支互不沾染', () => {
  test('重写与改道：状态、记忆、设定开关都跟着各自的时间线', async () => {
    const engine = await engineWith('harbor');
    const story = await newStory(engine, 'harbor');
    const base = await play(engine, story, '在码头过夜。', { prose: '天亮了。', state: '主角.体力 += 5' });
    const left = await play(engine, story, '上灯塔。', { prose: '塔里有人。', state: '剧情.天数 = 7\n主角.体力 -= 30', memory: ['事件：林越在塔顶找到发报机'] });
    assert.equal(now(story, '剧情.章节'), '地窖');
    const right = await play(engine, story, '上灯塔。', { prose: '塔里空着。', state: '主角.体力 -= 10', memory: ['事件：林越在塔底捡到铜哨'] }, { swipeOf: left.turn });
    assert.deepEqual(story.siblings(right.turn), [left.turn, right.turn]);
    assert.deepEqual([now(story, '主角.体力'), now(story, '剧情.章节')], [75, '序章']);
    const texts = () => story.memory.items(story.head).map((item) => item.text).join('|');
    assert.match(texts(), /铜哨/);
    assert.doesNotMatch(texts(), /发报机/);
    assert.match(right.packet, /带回了第 2 幕[^\n]*没有发生/);
    assert.match(right.packet, /想换一版/);
    assert.doesNotMatch(right.packet, /发报机/);

    engine.switchBranch(story, left.turn);
    assert.deepEqual([now(story, '主角.体力'), now(story, '剧情.章节')], [55, '地窖']);
    assert.match(texts(), /发报机/);
    assert.doesNotMatch(texts(), /铜哨/);
    const down = await play(engine, story, '下地窖。', { prose: '潮气扑上来。' });
    assert.match(down.packet, /地窖写法/);
    assert.match(down.packet, /带回了第 3 幕/);

    engine.switchBranch(story, base.turn);
    const { removed } = engine.removeBranch(story, left.turn);
    assert.equal(removed, 2);
    assert.equal(story.turn(left.turn), null);
    assert.ok(story.turn(right.turn));
  });

  test('写到一半玩家切走时间线，这一幕仍收在原来的分支', async () => {
    const engine = await engineWith('letters');
    const story = await newStory(engine, 'letters');
    const one = await play(engine, story, '读第一封信。', { prose: '落款是空的。' });
    const { token } = engine.stage(story, { action: '读第二封信。' });
    await engine.begin({ token });
    story.db.set({ head_turn: story.history(one.turn)[0]!.id });
    const done = await engine.commit({ token, prose: '第二封信写于战前。' });
    assert.equal(story.head, story.history(one.turn)[0]!.id);
    assert.equal(story.turn(done.turn)!.parent, one.turn);
  });
});

describe('玩家的手', () => {
  test('玩家能改只读字段；改设定、改正文都会送到主笔手里', async () => {
    const engine = await engineWith('harbor');
    const story = await newStory(engine, 'harbor');
    await play(engine, story, '等船。', { prose: '船没有来。' });
    const forced = await engine.patchState(story, '剧情.编号 = "Z-1"\n主角.体力 = 66', 'user', '玩家修改');
    assert.equal(forced.changes.length, 2);
    engine.editTurn(story, story.head, { prose: '船来了，没有灯。' });
    const lore = engine.worldbook(story) as { uid: number; name: string; content: string }[];
    const boss = lore.find((item) => item.name === '码头老板')!;
    engine.editLore(story, [{ ...boss, content: '码头老板其实是两个人。' }, { name: '雾钟', content: '雾钟响三下代表有船沉了。', enabled: true, strategy: { type: 'constant', keys: [] } }], { src: 'user' });
    const next = await play(engine, story, '去见老板。', { prose: '灯下坐着两个人。' });
    assert.match(next.packet, /剧情\.编号.*Z-1|编号: Z-1/);
    assert.match(next.packet, /船来了，没有灯/);
    assert.match(next.packet, /码头老板其实是两个人/);
    assert.match(next.packet, /雾钟响三下/);
  });

  test('界面整树写回只落差异，过期的底稿不会冲掉引擎后来的结算', async () => {
    const engine = await engineWith('radio');
    const story = await newStory(engine, 'radio');
    const tree = structuredClone(story.state(story.head));
    const rev = story.db.meta().rev;
    story.db.setPref('page:base', { rev, tree });
    await play(engine, story, '进广播室。', { prose: '红灯亮着。', state: '好感_千夏 += 4' });
    const kept = now(story, '好感_千夏');
    await engine.replaceState(story, { ...tree, 主角背景: '转学生' }, '界面', rev);
    assert.deepEqual([now(story, '主角背景'), now(story, '好感_千夏')], ['转学生', kept]);
  });

  test('检定由引擎掷出并写进回合；卡内动作先验条件再改数值', async () => {
    const engine = await engineWith('observatory');
    const story = await newStory(engine, 'observatory');
    const { token } = engine.stage(story, { action: '去加油。' });
    await engine.begin({ token });
    const dice = await engine.check({ token, dice: '2d6+1', title: '寒风', target: 1 });
    assert.ok(dice.record.total! >= 3 && dice.record.total! <= 13);
    const before = structuredClone(story.staged(token)!.draft.tree as Tree);
    const act = await engine.check({ token, action: 'refuel', params: { amount: 1, 数量: 1 } });
    const after = story.staged(token)!.draft.tree as Tree;
    assert.equal(JSON.stringify(before) !== JSON.stringify(after), act.record.ok === true);
    const done = await engine.commit({ token, prose: '油桶空了一半。' });
    assert.equal(story.turn(done.turn)!.info.checks!.length, 2);
    await assert.rejects(engine.check({ action: '不存在' }), refused(/可用：refuel/));
  });
});

describe('后台推演与封存', () => {
  test('原卡的另起一次生成变成任务，交回答案后由规则模块结算', async () => {
    const engine = await engineWith('atelier');
    const story = await newStory(engine, 'atelier');
    let open: { id: number; title: string }[] = [];
    for (let round = 0; round < 8 && !open.length; round += 1) { await play(engine, story, `第 ${round + 1} 天，照常开店。`, { prose: '门铃响了几次。', state: '世界.日期 += 1' }); open = engine.openTasks(story, story.head); }
    assert.ok(open.length, '没有登记任何推演任务');
    const asked = await engine.task(open[0]!.id);
    assert.match(asked.text, /answer 传结果全文/);
    const before = JSON.stringify(story.state(story.head));
    const text = await engine.task(open[0]!.id, '城里传开了：行会要查封三家没有执照的工坊。');
    assert.match(text.text, /已结算/);
    assert.equal(engine.openTasks(story, story.head).some((item) => item.id === open[0]!.id), false);
    assert.ok(JSON.stringify(story.state(story.head)) !== before || /状态没有变化/.test(text.text));
    await assert.rejects(engine.task(open[0]!.id, '再交一次'), refused(/已经交过/));
  });

  test('封存的私记只给主笔看态度，切回之前的时间线就不存在', async () => {
    const engine = await engineWith('letters');
    const story = await newStory(engine, 'letters');
    const root = story.head;
    await play(engine, story, '合上信。', { prose: '窗外在下雨。' });
    engine.seal({ author: '寄信人', line: '不愿意被找到', body: '其实就住在对街。' });
    const next = await play(engine, story, '出门。', { prose: '雨停了。' });
    assert.match(next.packet, /不愿意被找到/);
    assert.doesNotMatch(next.packet, /住在对街/);
    engine.switchBranch(story, root);
    assert.equal(story.sealed(story.head).length, 0);
  });

  test('考据按卡入库，所有存档可查', async () => {
    const engine = await engineWith('letters');
    const story = await newStory(engine, 'letters');
    engine.saveResearch({ key: '战地邮政', summary: '战时信件要过审查，常见整行涂黑。', sources: ['https://example.org/post', 'javascript:alert(1)'] });
    const found = engine.searchLore(story, { query: '战地邮政' });
    assert.match(found.text, /整行涂黑/);
    assert.deepEqual(found.research[0]!.sources, ['https://example.org/post']);
  });
});

describe('存档与书库', () => {
  test('编号不能跳出目录；缺卡、坏档都有说法而不是空白', async () => {
    const engine = await engineWith('letters');
    const story = await newStory(engine, 'letters');
    const id = story.id;
    for (const bad of ['../library', '..\\library', 'a/b', '', 'x'.repeat(200)]) assert.throws(() => engine.deleteStory(bad), refused(/编号无效/));
    writeFileSync(path.join(engine.sessionsDir, 's_broken.db'), 'not a database');
    engine.packs.remove('letters');
    assert.match(engine.packOf(story).problem, /letters|卡包|版本/);
    await assert.rejects(engine.begin({ action: '看信。' }), (error: unknown) => error instanceof Refusal);
    const list = engine.sessions();
    assert.match(list.find((item) => item.id === 's_broken')!.problem, /读不出来/);
    assert.equal(list.find((item) => item.id === id)!.turns, 1);
    engine.deleteStory(id);
    assert.equal(engine.activeId(), null);
    assert.equal(existsSync(path.join(engine.sessionsDir, `${id}.db`)), false);
  });

  test('重新打开后一切还在', async () => {
    const engine = await engineWith('harbor');
    const story = await newStory(engine, 'harbor');
    await play(engine, story, '点灯。', { prose: '灯亮了。', state: '剧情.灯塔已亮 = true', memory: ['事件：灯塔重新点亮'] });
    const { dataDir } = engine;
    engine.close();
    const again = new ParadiseEngine(dataDir);
    try {
      const same = again.current();
      assert.equal(now(same, '剧情.灯塔已亮'), true);
      assert.equal(same.turn(same.head)!.prose, '灯亮了。');
      assert.equal(same.memory.items(same.head).length, 1);
    } finally { again.close(); }
  });

  test('同一版本装两次不重复；换版本后旧存档仍用旧版，可手动迁到新版', async () => {
    const engine = await engineWith('harbor');
    const story = await newStory(engine, 'harbor');
    const old = story.db.meta().pack_version;
    assert.equal(engine.packs.install((await build('harbor')).dir).already, true);
    const [versionDir] = readdirSync(path.join(engine.packsDir, 'harbor'));
    assert.equal(versionDir, old);
    const manifestFile = path.join((await build('harbor')).dir, 'pack.json');
    assert.ok(JSON.parse(readFileSync(manifestFile, 'utf8')).version === old);
    assert.deepEqual(engine.rebind(story, 'harbor'), { added: 0 });
    rmSync(path.join(engine.packsDir, 'harbor'), { recursive: true, force: true });
    assert.throws(() => engine.rebind(story, 'harbor'), refused(/没有这张卡/));
  });

  test('绑定的版本不在了：还没开场的故事自己换到书架上的版本，能照常选开场；写过的等玩家点头', async () => {
    const engine = await engineWith('radio');
    const shelf = engine.packs.latest('radio')!;
    const [form] = engine.packs.load('radio', shelf).openings;
    const blank = await newStory(engine, 'radio');
    blank.db.run('DELETE FROM turns');
    blank.db.set({ head_turn: 0, pack_version: '0.9-gone' });
    assert.equal(engine.packOf(blank).problem, '');
    assert.equal(blank.db.meta().pack_version, shelf);
    await engine.chooseOpening(blank, form!.id);
    assert.equal(blank.turn(blank.head)!.info.panel, true);
    await play(engine, blank, '我叫阿澈。', { prose: '「你好。」', scene: { player: '阿澈' } });
    assert.equal(blank.db.meta().cfg.user, '阿澈', '面板开场里报的名字算数');

    const written = await newStory(engine, 'radio');
    written.db.set({ pack_version: '0.9-gone' });
    assert.equal(engine.packOf(written).pack?.manifest.version, shelf);
    written.setInfo(written.head, { basePackVersion: undefined });
    assert.match(engine.packOf(written).problem, /0\.9-gone/);
    written.db.set({ pack_version: shelf });
    assert.equal(engine.packOf(written).pack?.manifest.version, shelf);
    written.setInfo(written.head, { basePackVersion: '0.9-gone' });
    assert.match(engine.packOf(written).problem, /0\.9-gone/);
    written.db.set({ pack_version: '0.9-gone' });
    assert.match(engine.packOf(written).problem, /0\.9-gone/);
    assert.equal(written.db.meta().pack_version, '0.9-gone');
    engine.rebind(written, 'radio');
    assert.equal(written.turn(written.head)!.info.basePackVersion, shelf);
    assert.equal(engine.packOf(written).problem, '');
  });
});

async function stageFixture(id: string, mechanism: MechanismDefinition, data: Record<string, unknown> = {}) {
  const source = path.join(tempDir('stages'), 'card.json');
  writeFileSync(source, JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0',
    data: { name: '刻度', first_mes: '起点', ...data } }));
  return buildFrom([source], id, { spec: 'paradise-overlay/v1', mechanisms: [mechanism] });
}

for (const [index, initial] of [55, 0, 18].entries()) {
  test('MVU、小白X、自定义多作用域同名键各自持久化，显式映射与字面路径 ' + initial, async () => {
    const key = index === 2 ? '计量' : 'x';
    const actions = [
      { id: 'inc', effects: [{ path: key, value: 1 }] },
      { id: 'sample', effects: [{ path: 'xb', value: { get: key } }] },
    ];
    const literal = 'rack.2/格';
    const custom = { state: { [key]: initial, [literal]: 4, rack: { '2/格': 40 } }, actor: { [key]: -1, [literal]: 30 } };
    const id = 'systems-' + index;
    const { dir, gate } = await stageFixture(id, {
      id: 'bridge', stores: { archive: custom }, mappings: [{ from: ['linked'], to: [key] }],
      actions: [{ id: 'map', title: '经映射写', set: { linked: 'state.linked + 3' } }],
    }, {
      character_book: { name: '计量', entries: [{ id: 1, comment: '[InitVar]', content: JSON.stringify({ [key]: initial }),
        enabled: false, keys: [], constant: true, insertion_order: 1, extensions: {} }] },
      extensions: { 'lwb-state3': { definition: { format: 1, initial: { [key]: 0 }, actions: index ? actions.reverse() : actions } } },
    });
    assert.ok(gate.ok, JSON.stringify(gate.problems));
    const engine = await engineWith();
    engine.packs.install(dir);
    const story = await newStory(engine, id);
    const original = story.head, storyId = story.id;
    const stores = (s: Story) => s.scriptSnapshot(s.head).store.stores!;
    const sample = async (e: ParadiseEngine, s: Story, opId: string) => {
      await e.check({ story: s.id, action: 'sample', opId });
      assert.ok(!Object.hasOwn(s.state(s.head), 'xb'));
      return stores(s).xiaobaix.state.xb;
    };
    assert.equal(await sample(engine, story, 'first'), 0);
    assert.equal(story.state(original)[key], initial);
    await engine.check({ story: storyId, action: 'inc', opId: 'increment' });
    assert.equal(await sample(engine, story, 'second'), 1);
    assert.equal(story.state(original)[key], initial);
    assert.equal(stores(story).archive.state[literal], 4);
    const { token } = engine.stage(story, { action: '登记三份读数。' });
    await engine.begin({ token });
    assert.ok((await engine.check({ token, action: 'map', opId: 'alias' })).record.ok);
    await engine.commit({ token, prose: '分别记录。', state: [
      { op: 'inc', system: 'archive', scope: 'state', path: [literal], value: 2 },
      { op: 'inc', system: 'archive', scope: 'actor', path: [key], value: 8 },
    ] });
    await engine.shutdown();
    const again = new ParadiseEngine(engine.dataDir);
    try {
      const saved = again.story(storyId);
      assert.equal(await sample(again, saved, 'third'), 1);
      const primary = saved.state(saved.head);
      assert.deepEqual([primary[key], primary.linked, primary[literal]], [initial + 3, initial + 3, undefined]);
      assert.deepEqual(stores(saved).archive, {
        state: { ...custom.state, [literal]: 6 }, actor: { ...custom.actor, [key]: 7 },
      });
      assert.equal(saved.state(original)[key], initial);
      assert.equal(saved.scriptSnapshot(original).store.stores!.archive.state[literal], 4);
    } finally { await again.shutdown(); }
  });
}

test('原按钮监听后执行声明规则，审读、正式、同号并发和重启重投保持顺序与次数', async () => {
  const { pack, dir } = await stageFixture('clicks', {
    id: 'dial', initial: { n: 1 },
    scripts: [{ id: 'listen', phases: ['button'], buttons: ['拨动'],
      code: "eventOn(getButtonEvent('拨动'), () => updateVariablesWith(v => {v.n += 2; return v}, {type:'chat'}));" }],
    rules: [{ title: '倍率', kind: 'trigger', phase: 'button', set: { n: 'state.n * 3' } }],
    cases: [{ id: 'order', phase: 'button', event: '拨动', expected: { n: 9 } }],
  });
  assert.equal(pack.review.cases[0]!.result!.status, 'equal');
  const engine = await engineWith();
  engine.packs.install(dir);
  const story = await newStory(engine, 'clicks');
  const id = story.id;
  const press = (e: ParadiseEngine, opId: string) => e.press(e.story(id), '拨动', { opId });
  const [first, again] = await Promise.all([press(engine, 'one'), press(engine, 'one')]);
  assert.deepEqual(first, again);
  assert.equal(now(story, 'n'), 9);
  await engine.shutdown();
  const reboot = new ParadiseEngine(engine.dataDir);
  try {
    assert.deepEqual(await press(reboot, 'one'), first);
    assert.equal(now(reboot.story(id), 'n'), 9);
    await press(reboot, 'two');
    assert.equal(now(reboot.story(id), 'n'), 33);
  } finally { await reboot.shutdown(); }
});

const bounds = { type: 'object', required: ['n'], properties: { n: { type: 'integer', minimum: 1, maximum: 3 } } };
for (const native of [true, false]) test((native ? '原卡' : '增强') + '动作回合外幂等，排程与普通判定同样拒绝越界', async () => {
  const id = native ? 'native-debit' : 'overlay-debit';
  const { dir } = await stageFixture(id, native ? { id: 'base' } : {
    id: 'payment', initial: { balance: 5 }, actions: [{ id: 'debit', title: '扣', parameters: bounds, set: { balance: 'state.balance - params.n' } }],
  }, native ? { extensions: { 'lwb-state3': { definition: { format: 1, initial: { balance: 5 },
    actions: [{ id: 'debit', parameters: bounds, effects: [{ path: 'balance', value: { op: 'subtract', args: [{ get: 'balance' }, { param: 'n' }] } }] }],
  } } } } : {});
  const engine = await engineWith();
  engine.packs.install(dir);
  const story = await newStory(engine, id);
  const input = { story: story.id, action: 'debit', params: { n: 2 }, opId: 'first' };
  for (const n of [7, -1, 1.5]) {
    const invalid = await engine.check({ ...input, opId: 'bad' + n, params: { n } }).then(r => r.record.ok, error => {
      assert.match(error.message, /minimum|maximum|integer|too_big|too_small|invalid_type|整数/);
      return false;
    });
    assert.equal(invalid, false);
    new WorldSim(story).schedule(story.head, { key: 'invalid' + n, action: 'debit', perspective: '周', due: 1, params: { n } });
  }
  const { token } = engine.stage(story, { action: '核对超额指令。' });
  await engine.begin({ token, worldTime: 3 });
  assert.equal(story.waiting()!.draft.tree.balance, 5);
  await engine.commit({ token, prose: '没有扣款。' });
  assert.equal(now(story, 'balance'), 5);
  const [one, two] = await Promise.all([engine.check(input), engine.check(input)]);
  assert.ok(one.record.ok);
  assert.deepEqual(two, one);
  assert.equal(now(story, 'balance'), 3);
  await engine.shutdown();
  const e = new ParadiseEngine(engine.dataDir);
  try {
    assert.deepEqual(await e.check(input), one);
    assert.equal(now(e.story(input.story), 'balance'), 3);
    await e.check({ ...input, opId: 'intentional' });
    assert.equal(now(e.story(input.story), 'balance'), 1);
  } finally { await e.shutdown(); }
});

test('页面预览和排程跨阈后再次取包、提交，事件各记一次', async () => {
  const engine = await engineWith();
  const { dir } = await stageFixture('threshold', { id: 'meter', initial: { fuel: 2, empty: 0 },
    rules: [{ kind: 'trigger', phase: 'commit', title: '耗尽', when: 'before.fuel > 0 && state.fuel === 0', set: { empty: 'state.empty + 1' } }] });
  engine.packs.install(dir);
  for (const path of ['schedule', 'page']) {
    const story = await newStory(engine, 'threshold');
    if (path === 'schedule') new WorldSim(story).schedule(story.head, { key: 'last', due: 7,
      payload: { ops: [{ op: 'set', path: ['fuel'], value: 0 }] } });
    const { token } = engine.stage(story, { action: '最后一次。' });
    await engine.begin({ token, worldTime: 9 });
    if (path === 'page') await engine.replaceState(story, { fuel: 0, empty: 0 }, '原页面', story.db.meta().rev);
    assert.equal(story.waiting()!.draft.tree.empty, 1, path);
    await engine.begin({ token });
    await engine.commit({ token, prose: '耗尽。' });
    assert.deepEqual([now(story, 'fuel'), now(story, 'empty')], [0, 1], path);
  }
});

test('旧 v2 无分离版本与存储字段的包和缺开关 v4 故事保留本局规则，连换两包后异库复原各幕与费用', async () => {
  const old = await stageFixture('coast', { id: 'route', initial: { x: 1 },
    actions: [{ id: 'walk', title: '迈步', set: { x: 'state.x + 1' } }] });
  // Reconstruct the legacy single-version layout in a disposable fixture, including its real integrity manifest.
  const location = (name: string) => path.join(old.dir, name);
  const integrity = JSON.parse(readFileSync(location(PACK_FILES.integrity), 'utf8'));
  for (const name of [PACK_FILES.manifest, PACK_FILES.state, PACK_FILES.openings]) {
    const record = JSON.parse(readFileSync(location(name), 'utf8'));
    if (name === PACK_FILES.manifest) {
      assert.equal(record.spec, 'paradise-pack/v2');
      delete record.reviewVersion;
      delete record.capabilityIndex;
    } else for (const row of Array.isArray(record) ? record : [record]) {
      delete row.stores;
      delete row.storeMode;
      delete row.mappings;
    }
    writeFileSync(location(name), JSON.stringify(record));
    integrity.files[name] = hashFile(location(name));
  }
  writeFileSync(location(PACK_FILES.integrity), JSON.stringify(integrity));
  const engine = await engineWith();
  const { report } = engine.packs.install(old.dir);
  assert.ok(report.ok, JSON.stringify(report.problems));
  const story = await newStory(engine, 'coast');
  const storyId = story.id, start = story.head;
  engine.setLiveEvolution({ story: storyId, value: 'on' });
  const { token } = engine.stage(story, { action: '沿岸刻下步数。' });
  await engine.begin({ token });
  const local = await engine.evolve({ turnToken: token, definition: {
    id: 'local', initial: { y: 2 }, actions: [{ id: 'tick', title: '留痕', set: { y: 'state.y + 1' } }],
  } });
  assert.ok(local.ok, JSON.stringify(local.errors));
  await engine.check({ token, opId: 'once', action: 'tick' });
  await engine.commit({ token, prose: '刻完了。' });
  const localTurn = story.head;
  const cfg = story.db.meta().cfg;
  delete cfg.liveEvolution;
  story.db.set({ cfg });
  story.db.db.exec('PRAGMA user_version=4');
  await engine.shutdown();
  const e = new ParadiseEngine(engine.dataDir);
  const other = new ParadiseEngine(tempDir('no-shared-packs'));
  try {
    const reopened = e.story(storyId);
    assert.equal(reopened.db.upgradeSnapshot!.schemaVersion, 4);
    assert.ok(existsSync(reopened.db.upgradeSnapshot!.file));
    assert.equal(e.library.liveEvolution(reopened.db.meta().cfg.liveEvolution).effective, false);
    assert.equal(now(reopened, 'y'), 3);
    const route: MechanismDefinition = { id: 'route', initial: { x: 1, z: 7 }, actions: [
      { id: 'walk', title: '迈步', set: { x: 'state.x + 1' } }, { id: 'mark', title: '记号', set: { z: 'state.z + 1' } },
    ] };
    const next = await stageFixture('coast', route);
    const incompatible = await stageFixture('detour', { id: 'town', initial: { mile: 12 } });
    const foreign = await stageFixture('inland', { ...route, initial: { ...route.initial, mile: 12 } });
    for (const pack of [next, incompatible, foreign]) assert.ok(e.packs.install(pack.dir).report.ok);
    const migrate = async (pack: typeof next) => {
      const m = await e.rebind(reopened, pack.pack.manifest.id, pack.pack.manifest.version);
      assert.ok(m.backup && existsSync(m.backup.file));
      assert.deepEqual(m.migration!.conflicts, []);
      assert.equal(m.migration!.successorTurn, reopened.head);
      assert.equal(e.library.liveEvolution(reopened.db.meta().cfg.liveEvolution).effective, false);
      return reopened.head;
    };
    const upgraded = await migrate(next);
    assert.deepEqual([now(reopened, 'x'), now(reopened, 'y'), now(reopened, 'z')], [1, 3, 7]);
    for (const action of ['walk', 'mark', 'tick']) assert.ok((await e.check({ story: storyId, action, opId: action })).record.ok);
    const conflict = await e.rebind(reopened, 'detour', incompatible.pack.manifest.version);
    assert.deepEqual(conflict.migration!.conflicts.map(item => item.where).sort(), ['operations/mark', 'operations/walk']);
    assert.ok(conflict.migration!.conflicts.every(item => item.resume));
    assert.equal(reopened.head, upgraded);
    assert.equal(e.packOf(reopened).pack!.manifest.id, 'coast');
    assert.equal(now(reopened, 'mile'), undefined);
    const after = await migrate(foreign);
    assert.deepEqual([now(reopened, 'x'), now(reopened, 'y'), now(reopened, 'z'), now(reopened, 'mile')], [2, 4, 8, 12]);
    const bills = e.library.usage(storyId).map(u => u.requestId);
    assert.ok(bills.length > 0);
    const backup = await e.backupStory(reopened);
    assert.match(backup.file, /\.ptbackup$/);
    const copy = other.story((await other.restoreStory(backup.file)).id);
    for (const [head, pack] of [[start, old], [localTurn, old], [upgraded, next], [after, foreign]] as const) {
      other.switchBranch(copy, head);
      const active = other.packOf(copy).pack!;
      assert.deepEqual([active.manifest.id, active.manifest.version], [pack.pack.manifest.id, pack.pack.manifest.version]);
      assert.equal(active.actions.some(a => a.id === 'tick'), head !== start);
      assert.deepEqual(copy.state(head), reopened.state(head));
      assert.deepEqual(other.library.usage(copy.id).map(u => u.requestId), bills);
    }
    assert.equal((await other.check({ story: copy.id, action: 'tick', opId: 'after' })).record.ok, true);
    assert.equal(now(copy, 'y'), 5);
    assert.equal(now(reopened, 'y'), 4);
  } finally { await other.shutdown(); await e.shutdown(); }
});

test('双脚本同名按钮指定 scriptId 触发后台任务时，回合外与草稿提交后的回交重放都仅执行目标脚本', async () => {
  const shared = { name: '同名', visible: true };
  const { dir } = await stageFixture('button-task-target', {
    id: 'pair',
    initial: { left: 0, right: 0, note: '' },
  }, {
    extensions: {
      tavern_helper: {
        scripts: [
          {
            type: 'script', name: '甲', enabled: true, button: { enabled: true, buttons: [shared] },
            content: "eventOn(getButtonEvent('同名'), async () => { updateVariablesWith(v => { v.left = (v.left ?? 0) + 1; return v; }, { type: 'chat' }); const reply = await generate({ prompt: '甲续写' }); updateVariablesWith(v => { v.note = '甲:' + reply; return v; }, { type: 'chat' }); });",
          },
          {
            type: 'script', name: '乙', enabled: true, button: { enabled: true, buttons: [shared] },
            content: "eventOn(getButtonEvent('同名'), async () => { updateVariablesWith(v => { v.right = (v.right ?? 0) + 1; return v; }, { type: 'chat' }); const reply = await generate({ prompt: '乙续写' }); updateVariablesWith(v => { v.note = '乙:' + reply; return v; }, { type: 'chat' }); });",
          },
        ],
      },
    },
  });
  const engine = await engineWith();
  engine.packs.install(dir);
  const story = await newStory(engine, 'button-task-target');
  try {
    const pack = engine.packOf(story).pack!;
    const [first, second] = pack.programs.map(item => item.id);
    assert.ok(first && second && first !== second);
    await engine.press(story, '同名', { scriptId: second, opId: 'outside-s2' });
    assert.deepEqual([now(story, 'left'), now(story, 'right'), now(story, 'note')], [0, 1, '']);
    const firstBatch = engine.openTasks(story, story.head);
    assert.equal(firstBatch.length, 1);
    const settled = await engine.task(firstBatch[0]!.id, '收到');
    assert.match(settled.text, /已结算/);
    assert.deepEqual([now(story, 'left'), now(story, 'right'), now(story, 'note')], [0, 1, '乙:收到']);

    const { token } = engine.stage(story, { action: '在草稿中触发甲按钮。' });
    await engine.begin({ token });
    await engine.press(story, '同名', { scriptId: first, opId: 'draft-s1', turnToken: token });
    await engine.commit({ token, prose: '记下结果。' });
    assert.deepEqual([now(story, 'left'), now(story, 'right')], [1, 1]);
    const secondBatch = engine.openTasks(story, story.head);
    assert.equal(secondBatch.length, 1);
    const settledDraft = await engine.task(secondBatch[0]!.id, '回执');
    assert.match(settledDraft.text, /已结算/);
    assert.deepEqual([now(story, 'left'), now(story, 'right'), now(story, 'note')], [1, 1, '甲:回执']);
  } finally { await engine.shutdown(); }
});
