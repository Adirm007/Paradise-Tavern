import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { adoptTask, backgroundTask, createTask, finishTask, taskList } from '../src/core/backstage';
import { SessionDB } from '../src/core/db';
import { ParadiseEngine, type Handed } from '../src/core/engine';
import { getTurnOp, readRevision } from '../src/core/evolution';
import { configureMemory, memoryProviders } from '../src/core/memory-providers';
import { DIRECTOR, Perspective } from '../src/core/perspective';
import { inspectView } from '../src/core/sync';
import { WorldSim } from '../src/core/world-sim';
import { chat } from '../src/mods/chat';
import type { Snapshot } from '../src/mods/chat/panel';
import { director } from '../src/mods/director';
import { build, buildFrom, engineWith, newStory, play, pluggedWith, tempDir } from './kit';
import { opened, serve } from './serve';

test('世界时标跨越多年，只按事件推进，抉择时让渡，回交仅排一次后继', async () => {
  const engine = await engineWith('letters');
  const story = await newStory(engine, 'letters');
  const head = story.head;
  const sim = new WorldSim(story);
  const interval = 365 * 24 * 60;
  const until = 120 * interval;
  sim.schedule(head, { key: 'annual', due: interval, payload: { every: interval, until,
    ops: [{ op: 'inc', path: ['次数'], value: 1 }] } });
  sim.schedule(head, { key: 'choose', due: until + 1, perspective: '甲', payload: { decision: 'choice' } });
  const initial = { ...story.state(head), 次数: 0 };
  story.putState(head, initial, '初值', []);
  const report = await sim.advance(head, until + 100);
  assert.deepEqual((await sim.advance(head, until + 100)).events, report.events);
  assert.equal(report.events.length, 121);
  assert.deepEqual(report.events.slice(0, 120).map(e => e.schedule.due), Array.from({ length: 120 }, (_, i) => (i + 1) * interval));
  assert.equal(report.tree.次数, 120);
  assert.deepEqual(report.decisions.map(d => d.schedule.key), ['choose']);
  assert.deepEqual(taskList(story), []);
  assert.equal(story.state(head).次数, 0);
  const passage = await play(engine, story, '回到旧地。', { worldTime: until + 100, prose: '刻度已经走完。' });
  assert.equal(story.state(passage.turn).次数, 120);
  const tasks = taskList(story, passage.turn).filter(t => t.phase === 'world');
  assert.equal(tasks.length, 1);
  const id = tasks[0]!.id;
  assert.equal(tasks[0]!.perspective, '甲');
  assert.equal(sim.list().find(s => s.key === 'choose')!.status, 'waiting');
  const answer = JSON.stringify({ beliefs: [{ character: '甲', kind: 'fact', text: '决定留下' }],
    schedules: [{ key: 'later', due: until + 101, payload: { ops: [{ op: 'set', path: ['在场'], value: true }] } }] });
  assert.match((await engine.task(id, answer, undefined, story.id)).text, /已结算/);
  await assert.rejects(engine.task(id, answer, undefined, story.id), /已经交过/);
  assert.equal(sim.list().find(s => s.key === 'choose')!.status, 'done');
  assert.deepEqual(new Perspective(story, passage.turn, '甲').beliefs().map(b => b.text), ['决定留下']);
  assert.equal((await sim.advance(story.head, until + 100)).events.length, 0);
  const next = await sim.advance(story.head, until + 101);
  assert.deepEqual(next.events.map(e => e.schedule.key), ['later']);
  assert.equal(next.tree.在场, true);
  assert.equal(story.state(head).在场, undefined);
  assert.equal(sim.list(head).find(s => s.key === 'choose')!.status, 'pending');
  await assert.rejects(sim.advance(story.head, 1, { schedules: [{ key: 'stuck', due: 1, payload: { every: 0 } }] }), /时标未推进/);
});

test('误信以当事人的事实呈现，行动受误信影响，新证据只更正其后继线', async () => {
  const engine = await engineWith('letters');
  const story = await newStory(engine, 'letters');
  const head = story.head;
  const [memId] = story.memory.remember(head, [{ kind: 'secret', text: '暗道在西井', known_by: ['乙'] }]).stored;
  const first = new Perspective(story, head, '甲');
  assert.throws(() => first.record({ character: '甲', kind: 'fact', text: '暗道在西井', memId }), /尚不知晓/);
  const wrong = first.record({ character: '甲', kind: 'false_belief', text: '东井', memId });
  first.record({ character: '甲', kind: 'inference', text: '有人来过' });
  first.record({ character: '甲', kind: 'hearsay', text: '听见脚步' });
  new Perspective(story, head, '乙').record({ character: '乙', kind: 'fact', text: '暗道在西井', memId });
  const walk = (turn: number) => new WorldSim(story).advance(turn, 100, {
    schedules: [{ key: 'walk', due: 100, perspective: '甲' }],
    run: (_event, tree, context) => ({ tree: { ...tree, 去向: context.beliefs.find(b => b.kind === 'fact')!.text } }),
  });
  assert.equal((await walk(head)).tree.去向, '东井');
  const { id } = engine.delegate(story, { perspective: '甲' });
  const brief = (await engine.task(id, undefined, undefined, story.id)).text;
  assert.match(brief, /东井/);
  assert.match(brief, /inference/);
  assert.match(brief, /hearsay/);
  assert.doesNotMatch(brief, /false_belief|西井/);
  assert.match(engine.recall(story, { query: '暗道' }), /暗道在西井/);
  assert.doesNotMatch(engine.recall(story, { query: '暗道', perspective: '甲' }), /西井/);
  assert.doesNotMatch(JSON.stringify(new Perspective(story, head, DIRECTOR).materials()), /东井|西井/);
  const { turn } = await play(engine, story, '核实。', { prose: '甲拿到了旧图。' });
  new Perspective(story, turn, '甲').record({ character: '甲', kind: 'fact', text: '西井', source: '旧图', supersedes: wrong.id });
  assert.equal((await walk(turn)).tree.去向, '西井');
  assert.equal((await walk(head)).tree.去向, '东井');
  assert.deepEqual(first.beliefs().map(b => b.kind), ['false_belief', 'inference', 'hearsay']);
});

test('独立通讯按人重领，撤回后拒收旧回答，导演单独取材', async () => {
  const engine = await pluggedWith([chat, director], 'phone');
  const story = await newStory(engine, 'phone');
  engine.mods.set(story, { chat: { on: true, settings: { life: 'quiet' } }, director: { on: true } });
  const panel = (op: string, input?: unknown) => engine.mods.panel(story, 'chat', op, input);
  const backstage = engine.mods.backstage;
  const open = async (id: string, order: string) => (await engine.modTool(id, { op: 'open' }, order) as Handed).text;
  const pov = new Perspective(story, story.head);
  for (const [character, text] of [['甲方', '琥珀暗号'], ['乙方', '松石暗号'], [DIRECTOR, '场记专用记号']]) {
    pov.record({ character, text, kind: 'fact' });
  }
  await panel('add', ['甲方', '乙方']);
  await panel('send', { id: '甲方', parts: ['甲方独有来信'] });
  const first = backstage.order(story, 'chat', 'one')!;
  const one = await open('chat', first.order);
  assert.match(one, /琥珀暗号/);
  assert.doesNotMatch(one, /松石暗号|场记专用记号/);
  await engine.modTool('chat', { op: 'say', text: '消息 甲方｜已读' }, first.order);
  await panel('send', { id: '乙方', parts: ['乙方独有来信'] });
  assert.ok(backstage.tired(story, 'chat'));
  const second = backstage.order(story, 'chat', '')!;
  assert.notEqual(second.order, first.order);
  const two = await open('chat', second.order);
  assert.match(two, /松石暗号/);
  assert.match(two, /乙方独有来信/);
  assert.doesNotMatch(two, /琥珀暗号|甲方独有来信|场记专用记号/);
  const last = (await panel('open') as Snapshot).rooms.find(r => r.id === '乙方')!.last!;
  await panel('recall', { id: last.id });
  await assert.rejects(engine.modTool('chat', { op: 'say', text: '消息 乙方｜过期回应' }, second.order), /依赖|撤回|交代/);
  assert.doesNotMatch(JSON.stringify(await panel('open')), /过期回应/);
  await engine.mods.panel(story, 'director', 'open', {});
  const order = backstage.order(story, 'director', '')!;
  const contents = await open('director', order.order);
  assert.match(contents, /场记专用记号/);
  assert.doesNotMatch(contents, /琥珀暗号|松石暗号/);
});

test('按派发时读集复核，无关改动合并、相关变更留存、分支显式采纳一次、撤回不能复活', async () => {
  const engine = await engineWith('letters');
  const story = await newStory(engine, 'letters');
  const base = story.head;
  const dispatch = (key: string, turnToken?: string) => createTask(story, { key, phase: 'agent', turn: story.head, title: key,
    deps: { reads: ['state:水位'], writes: ['state:记录'] }, turnToken });
  const a = dispatch('a'), b = dispatch('b'), c = dispatch('c');
  const merged: string[] = [];
  await play(engine, story, '记录。', { prose: '风停。', state: '风力 = 0' });
  assert.equal(story.state(story.head).风力, 0);
  assert.ok(finishTask(story, a, '甲', t => merged.push(String(t.result))).ok);
  await play(engine, story, '开闸。', { prose: '水涨。', state: '水位 = 5' });
  const changed = finishTask(story, b, '乙', () => assert.fail('过时结果不应合并'));
  assert.ok(changed.conflicts.includes('state:水位'));
  assert.equal(backgroundTask(story, b).status, 'retained');
  assert.equal(adoptTask(story, b, story.head, () => assert.fail()).ok, false);
  const branch = await play(engine, story, '等待。', { prose: '水面不动。' }, { base });
  engine.switchBranch(story, branch.turn);
  assert.equal(finishTask(story, c, '丙', () => assert.fail()).task.status, 'retained');
  for (const id of [b, c, c]) assert.ok(adoptTask(story, id, branch.turn, t => merged.push(String(t.result))).ok);
  assert.deepEqual(merged, ['甲', '乙', '丙']);
  const { token } = engine.stage(story, { action: '试探。' });
  const d = dispatch('withdrawn', token);
  engine.abort(story, token);
  const stopped = finishTask(story, d, '不得恢复', () => assert.fail());
  assert.match(stopped.reason!, /撤回/);
  assert.equal(adoptTask(story, d, story.head, () => assert.fail()).ok, false);
});

test('MCP 考据分层、冲突、版本与分支隔离，任务回查不能擅换视角', async () => {
  const { wire } = await serve();
  const { story, pack, version } = await opened(wire, (await build('letters')).dir);
  const base = (await wire.app('tree', { story })).head;
  const { turn } = await wire.app('page.append', { story, by: '试验', text: '第二天。' });
  const key = '刻度沿革';
  const save = async (kind: string, summary: string, v = version) => {
    const reply = await wire.tool('rp_save_research', { story, key, summary, kind, version: v,
      checked_at: 112233, sources: ['https://example.invalid/history'], conflicts: ['计量方式有异'] });
    assert.equal(reply.error, false, reply.text);
  };
  await save('public', '公示版本');
  await save('adaptation', '卡内改写');
  await save('session', '本线新增');
  await save('public', '未来版本', 'next');
  const search = async (args: Record<string, unknown>) => (await wire.tool('rp_search_lore', { story, query: key, ...args })).text;
  const full = await search({});
  assert.doesNotMatch(full, /未来版本/);
  const rows = JSON.parse(full.split('\n').at(-1)!);
  assert.deepEqual(rows.map((r: any) => r.kind).sort(), ['adaptation', 'public', 'session']);
  for (const record of rows) {
    assert.deepEqual(record.sources, ['https://example.invalid/history']);
    assert.equal(record.checkedAt, 112233);
    assert.ok(record.savedAt > record.checkedAt);
    assert.equal(record.verified, true);
    assert.deepEqual(record.conflicts, ['计量方式有异']);
    assert.equal(record.version, version);
    if (record.kind === 'session') assert.deepEqual([record.storyId, record.bornTurn], [story, turn]);
  }
  assert.doesNotMatch(await search({ head: base }), /本线新增/);
  const other = await wire.app('story.create', { packId: pack, user: '另一个人' });
  const separate = await search({ story: other.id });
  assert.match(separate, /卡内改写/);
  assert.doesNotMatch(separate, /本线新增/);
  assert.equal((await wire.app('memory.add', { story, text: '秘密（知情 乙方）：紫檀藏在水缸里' })).stored, 1);
  const { id } = JSON.parse((await wire.tool('rp_task', { op: 'create', story, perspective: '甲方', title: '查证' })).text);
  const scoped = await search({ task: id });
  assert.match(scoped, /公示版本/);
  assert.doesNotMatch(scoped, /卡内改写|本线新增/);
  const recall = async (task?: number) => (await wire.tool('rp_recall', { story, query: '紫檀', perspective: '乙方', task })).text;
  assert.match(await recall(), /水缸/);
  assert.doesNotMatch(await recall(id), /水缸/);
});

test('本地召回与回环 HTTP 对照，先向量融合再精排，凭据隔离、实返账单和失败诊断', async t => {
  const engine = await engineWith('letters');
  const story = await newStory(engine, 'letters');
  const head = story.head;
  const { memory, db } = story;
  const query = '归航';
  const [exact, latent, privateId, sealed] = memory.remember(head, [
    { kind: 'fact', text: '归航那天是晴天', src: 'user' },
    { kind: 'event', text: '桅杆挂着银铃', src: 'user' },
    { kind: 'secret', text: '暗记藏于锁孔', known_by: ['乙'] },
    { kind: 'secret', text: '封条内部编号', known_by: [] },
  ]).stored;
  const probe = (perspective = '甲') => memory.probe({ head, query, perspective, compare: true }, engine.library);
  const local = await probe();
  assert.ok(local.hits.some(h => h.item.id === exact));
  assert.ok(!local.diagnostics.fused!.includes(latent));
  assert.deepEqual(local.comparisons!.map(c => c.mode), ['local']);
  assert.deepEqual(engine.library.usage(story.id), []);

  const secret = randomUUID();
  const keyEnv = 'PT_TEST_' + randomUUID().replaceAll('-', '');
  process.env[keyEnv] = secret;
  const requests: { path: string; data: any; auth: boolean; method: string }[] = [];
  let fault: 'rate' | 'invalid' | 'ok' = 'ok';
  // Implements this adapter's HTTP contract locally. No provider key or remote service is used.
  const http = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const data = JSON.parse(body);
    requests.push({ path: req.url!, data, auth: req.headers.authorization === 'Bearer ' + secret, method: req.method! });
    res.setHeader('Content-Type', 'application/json');
    if (fault === 'rate') { res.writeHead(429); res.end(JSON.stringify({ error: secret })); return; }
    if (fault === 'invalid') { res.end(JSON.stringify({ data: [], results: [], message: secret })); return; }
    if (req.url === '/vector') {
      const rows = data.input.map((s: string, index: number) => ({ index, embedding: index === 0 || s.includes('银铃') ? [1, 0] : [0, 1] }));
      res.end(JSON.stringify({ data: rows.reverse(), usage: { prompt_tokens: 17, total_tokens: 17, cost: 0, currency: 'USD' } }));
    } else {
      const results = data.documents.map((s: string, index: number) => ({ index, relevance_score: s.includes('银铃') ? 1 : 0 }));
      res.end(JSON.stringify({ results: results.reverse(), usage: { input_tokens: 9 } }));
    }
  });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  t.after(async () => { delete process.env[keyEnv]; await new Promise<void>(resolve => http.close(() => resolve())); });
  const address = http.address();
  assert.ok(address && typeof address !== 'string');
  const endpoint = 'http://127.0.0.1:' + address.port;
  const configure = (version: string) => configureMemory(engine.library, {
    embedding: { endpoint: endpoint + '/vector', enabled: true, model: 'vector', keyEnv, version },
    rerank: { endpoint: endpoint + '/score', enabled: true, model: 'ranking', keyEnv },
  });
  configure('1');
  const result = await probe();
  assert.deepEqual(requests.map(r => [r.method, r.path, r.data.model, r.auth]), [['POST', '/vector', 'vector', true], ['POST', '/score', 'ranking', true]]);
  assert.deepEqual(result.comparisons!.map(d => d.mode), ['local', 'embedding', 'embedding+rerank']);
  const [first, vector, ranked] = result.comparisons!;
  assert.ok(!first.fused!.includes(latent));
  assert.ok(vector.trace.some(trace => trace.channel === 'embedding' && trace.ids.includes(latent)));
  assert.ok(vector.fused!.includes(latent));
  assert.deepEqual(ranked.external!.find(e => e.kind === 'rerank')!.ids, vector.fused);
  assert.equal(ranked.reranked![0], latent);
  assert.equal(result.hits[0]!.item.id, latent);
  assert.deepEqual(ranked.selected, ranked.delivered);
  assert.ok(!ranked.fused!.includes(privateId) && !ranked.fused!.includes(sealed));
  const [usage, rerank] = ranked.usage!;
  assert.ok(usage.estimatedTokens! > 0 && rerank.estimatedTokens! > 0);
  assert.deepEqual([usage.inputTokens, usage.totalTokens, usage.cost, usage.currency], [17, 17, 0, 'USD']);
  assert.deepEqual([rerank.inputTokens, rerank.totalTokens, rerank.cost], [9, undefined, undefined]);
  assert.deepEqual(engine.library.usage(story.id).map(u => u.cost), [0, undefined]);
  const skipped = await memory.recallAsync({ head, action: query, context: '', present: [], perspective: '甲', skip: new Set([latent]) }, engine.library);
  assert.ok(skipped.diagnostics.reranked!.includes(latent));
  assert.ok(skipped.diagnostics.deduplicated!.includes(latent));
  assert.ok(!skipped.diagnostics.delivered!.includes(latent));
  assert.deepEqual(requests[2]!.data.input, [query]);
  assert.ok(skipped.diagnostics.external![0]!.cached! >= 2);
  const cached = () => Number(db.one('SELECT COUNT(*) n FROM mem_embeddings WHERE mem_id=?', latent)!.n);
  assert.equal(cached(), 1);
  configure('2');
  await probe();
  assert.equal(cached(), 2);
  memory.override(head, latent, 'hide');
  assert.equal(cached(), 0);
  const afterHide = requests.length;
  await probe();
  assert.doesNotMatch(JSON.stringify(requests.slice(afterHide)), /银铃/);
  memory.override(head, latent, 'show');
  await probe();
  assert.equal(cached(), 1);
  memory.override(head, latent, 'edit', { text: '桅顶换成木牌' });
  assert.equal(cached(), 0);
  const afterEdit = requests.length;
  await probe();
  assert.match(JSON.stringify(requests.slice(afterEdit)), /木牌/);
  assert.doesNotMatch(JSON.stringify(requests.slice(afterEdit)), /银铃/);
  memory.override(head, latent, 'vis', { vis: 'limited', knowers: ['乙'] });
  assert.equal(cached(), 0);
  const restricted = requests.length;
  await probe();
  await memory.probe({ head, query }, engine.library);
  assert.doesNotMatch(JSON.stringify(requests.slice(restricted)), /木牌/);
  assert.doesNotMatch(JSON.stringify(requests), /锁孔|封条内部编号/);
  assert.ok(!JSON.stringify(requests).includes(secret));
  await probe('乙');
  assert.match(JSON.stringify(requests.slice(restricted)), /锁孔/);
  assert.doesNotMatch(JSON.stringify(requests), /封条内部编号/);
  for (const failure of ['rate', 'invalid'] as const) {
    fault = failure;
    const fallback = await probe();
    assert.ok(fallback.hits.some(h => h.item.id === exact));
    assert.equal(fallback.diagnostics.errors!.length, 2);
    assert.match(fallback.diagnostics.errors!.join(' '), fault === 'rate' ? /HTTP 429/ : /数量与请求不一致/);
    assert.ok(!JSON.stringify([fallback, memoryProviders(engine.library), engine.library.usage(story.id)]).includes(secret));
  }
});

test('卷宗只登记读到的记忆，后页重读不重记，追查、同对话去重、更正和划掉各有凭证', async () => {
  const engine = await engineWith('letters');
  const story = await newStory(engine, 'letters');
  engine.library.setPref('engine.settings', { pageChars: 180 });
  const [id] = story.memory.remember(story.head, [{ kind: 'fact', src: 'user', text: '封蜡印着蓝风筝' }]).stored;
  const action = '回想封蜡';
  const { token } = engine.stage(story, { action });
  const first = await engine.begin({ token });
  const trace = () => inspectView(engine, story)!.diagnostics!;
  assert.ok(first.pages > 1);
  assert.ok(trace().selected!.includes(id));
  assert.ok(!trace().delivered!.includes(id));
  assert.deepEqual(trace().investigated, []);
  const memoryPage = inspectView(engine, story)!.pages.findIndex(page => page.includes('蓝风筝')) + 1;
  assert.ok(memoryPage > 1);
  for (let page = 2; page <= first.pages; page++) {
    engine.more(token, page);
    if (page === memoryPage) engine.more(token, page);
  }
  assert.equal(trace().delivered!.filter(v => v === id).length, 1);
  assert.match((await engine.recallAsync(story, { query: '封蜡' })).text, /蓝风筝/);
  assert.ok(trace().investigated!.includes(id));
  await engine.commit({ token, ctx: first.ctx, prose: '取出信封。' });
  assert.ok(trace().investigated!.includes(id));
  const again = await play(engine, story, action, { prose: '翻过信封。' });
  assert.ok(trace().deduplicated!.includes(id));
  assert.ok(!trace().delivered!.includes(id));
  assert.doesNotMatch(again.packet, /蓝风筝/);
  story.memory.override(story.head, id, 'edit', { text: '封蜡印着红风筝' });
  const fixed = await play(engine, story, action, { prose: '对照旧图。' });
  assert.match(fixed.packet, /玩家改过[\s\S]*红风筝/);
  assert.ok(trace().corrected!.includes(id) && trace().delivered!.includes(id));
  story.memory.override(story.head, id, 'hide');
  const removed = await play(engine, story, action, { prose: '划去这条。' });
  assert.match(removed.packet, /玩家划掉了/);
  assert.ok(trace().corrected!.includes(id));
  assert.ok(!trace().selected!.includes(id) && !trace().delivered!.includes(id));
});

test('来源被划掉或改写时，同步失效全文、向量、篇章、引语与人物认知', async () => {
  const engine = await engineWith('letters');
  const story = await newStory(engine, 'letters');
  const quote = '玄铜印藏在窗下。';
  const { turn } = await play(engine, story, '核对。', { prose: quote + '另有一封密函。', scene: { present: ['甲'] }, memory: [{ kind: 'event', text: quote, quote }] });
  const { db, memory } = story;
  const { id } = memory.items(turn).find(m => m.text.includes('玄铜印'))!;
  const [arc] = memory.remember(turn, [{ kind: 'arc', text: '玄铜印交接记录', src: 'user', parts: [id] }]).stored;
  const reader = new Perspective(story, turn, '甲');
  reader.record({ character: '甲', kind: 'fact', text: quote, memId: id });
  const index = () => ['SELECT 1 FROM mem_index WHERE rowid=?', 'SELECT 1 FROM vectors WHERE mem_id=?'].map(sql => !!db.one(sql, id));
  assert.ok(reader.memories().some(m => m.id === arc));
  assert.equal(reader.memories().find(m => m.id === id)!.status, 'archived');
  assert.ok(reader.passages('玄铜印').length > 0);
  memory.override(turn, id, 'hide');
  assert.deepEqual(index(), [false, false]);
  assert.deepEqual(reader.passages('玄铜印'), []);
  assert.deepEqual(reader.beliefs(), []);
  assert.ok(!reader.memories().some(m => m.id === arc));
  memory.override(turn, id, 'show');
  assert.deepEqual(index(), [true, true]);
  assert.ok(reader.memories().some(m => m.id === arc));
  memory.override(turn, id, 'edit', { text: '印记已转交库房' });
  assert.deepEqual(index(), [true, true]);
  assert.equal(reader.memories().find(m => m.id === id)!.quote, '');
  assert.ok(!reader.memories().some(m => m.id === arc));
  assert.deepEqual(reader.passages('玄铜印'), []);
  assert.deepEqual(reader.beliefs(), []);
  assert.doesNotMatch(engine.recall(story, { query: '玄铜印' }), /藏在窗下/);
  assert.match(engine.recall(story, { query: '库房' }), /转交库房/);
  assert.ok(story.turn(turn)!.prose.includes(quote));
});

test('v4 未检查点 WAL 进入一致快照，升级钩子抛错回滚，重开再升级', () => {
  const file = path.join(tempDir('upgrade'), 'source.db');
  const seeded = new SessionDB(file);
  seeded.create({ session_id: 'isolated', pack_id: 'test', pack_version: '1', title: '初稿' });
  const { db } = seeded;
  try {
    db.exec(`DROP INDEX idx_tasks_branch;
      DROP TABLE tasks;
      CREATE TABLE tasks(id INTEGER PRIMARY KEY, key TEXT, program TEXT, phase TEXT, turn_id INTEGER,
        title TEXT, prompts TEXT, schema TEXT, input TEXT, status TEXT, answer TEXT, created_at INTEGER);
      DROP TABLE mem_embeddings;
      PRAGMA user_version=4; PRAGMA wal_autocheckpoint=0; PRAGMA wal_checkpoint(TRUNCATE);
      BEGIN; UPDATE meta SET title='仅在日志';
      INSERT INTO tasks(id,key,phase,turn_id,created_at) VALUES(1,'p','page',7,19); COMMIT;`);
    assert.ok(statSync(file + '-wal').size > 0);
    const files: string[] = [];
    const beforeUpgrade = (snapshot: { file: string; schemaVersion: number; bytes: number }) => {
      files.push(snapshot.file);
      assert.equal(snapshot.schemaVersion, 4);
      assert.equal(statSync(snapshot.file).size, snapshot.bytes);
      const copy = new DatabaseSync(snapshot.file, { readOnly: true });
      try {
        assert.equal(copy.prepare('PRAGMA integrity_check').get()!.integrity_check, 'ok');
        assert.equal(copy.prepare('SELECT title FROM meta').get()!.title, '仅在日志');
        assert.equal(copy.prepare('SELECT turn_id FROM tasks').get()!.turn_id, 7);
      } finally { copy.close(); }
    };
    assert.throws(() => new SessionDB(file, { beforeUpgrade(s) { beforeUpgrade(s); throw new Error('中断升级'); } }), /中断升级/);
    assert.equal(db.prepare('PRAGMA user_version').get()!.user_version, 4);
    assert.equal(db.prepare("SELECT 1 FROM pragma_table_info('tasks') WHERE name='story_id'").get(), undefined);
    assert.equal(db.prepare('SELECT title FROM meta').get()!.title, '仅在日志');
    const upgraded = new SessionDB(file, { beforeUpgrade });
    try {
      assert.equal(new Set(files).size, 2);
      assert.equal(upgraded.upgradeSnapshot!.file, files[1]);
      assert.equal(upgraded.one('PRAGMA user_version')!.user_version, 5);
      const row = upgraded.one('SELECT * FROM tasks')!;
      assert.deepEqual([row.story_id, row.base_turn, row.target_branch, row.updated_at], ['isolated', 7, 7, 19]);
    } finally { upgraded.close(); }
    const reopened = new SessionDB(file);
    try {
      assert.equal(reopened.upgradeSnapshot?.file, files[1]);
      assert.equal(reopened.upgraded, false);
    } finally { reopened.close(); }
    const replica = new SessionDB(path.join(path.dirname(file), 'replica.db'));
    try {
      replica.setPref('engine:upgradeSnapshot', seeded.pref('engine:upgradeSnapshot'));
      const isolated = new SessionDB(replica.file);
      try { assert.equal(isolated.upgradeSnapshot, undefined); } finally { isolated.close(); }
    } finally { replica.close(); }
  } finally { seeded.close(); }
});

test('整卷备份带齐卡包、修订、附件、考据和未完成行动，在独立书库恢复并继续且不触碰原档', async () => {
  const engine = await engineWith('letters');
  const story = await newStory(engine, 'letters');
  assert.ok(engine.setLiveEvolution({ story: story.id, value: 'on' }).effective);
  const token = engine.stage(story, { action: '建表。' }).token;
  await engine.begin({ token });
  const installed = await engine.evolve({ turnToken: token, definition: { id: 'counter', initial: { 件数: 0 },
    actions: [{ id: 'move', title: '搬运', set: { 件数: 'state.件数 + 1' } }] } });
  assert.ok(installed.ok && installed.revisionId, JSON.stringify(installed.errors));
  await engine.commit({ token, prose: '开始登记。' });
  const head = story.head;
  const note = '仅随本卷的勘误';
  engine.saveResearch({ story: story.id, kind: 'session', key: '勘误', summary: note });
  const task = engine.ask(story, { title: '清点', prompts: [{ role: 'user', content: '甲' }] });
  const attachment = story.exchange.put({ name: '清单.txt', data: Buffer.from('三号箱') });
  const pending = engine.stage(story, { action: '搬箱。', files: [attachment.id] }).token;
  await engine.begin({ token: pending });
  await engine.check({ token: pending, opId: 'one', action: 'move' });
  const { ticket } = engine.prepareRelay(story);
  const backup = await engine.backupStory(story);
  assert.match(backup.file, /\.ptbackup$/);
  assert.equal(statSync(backup.file).size, backup.bytes);
  const target = new ParadiseEngine(tempDir('independent'));
  try {
    const { id } = target.restoreStory(backup.file, '副本');
    const copy = target.story(id);
    assert.notEqual(copy.id, story.id);
    assert.equal(copy.db.meta().title, '副本');
    assert.equal(readRevision(copy, installed.revisionId).storyId, copy.id);
    assert.equal(copy.head, head);
    assert.equal(target.packOf(copy).pack!.manifest.version, story.db.meta().pack_version);
    assert.match(target.searchLore(copy, { query: '勘误' }).text, new RegExp(note));
    const newToken = copy.waiting()!.token;
    const newTicket = copy.db.one('SELECT ticket FROM relay_tickets')!.ticket;
    assert.notEqual(newToken, pending);
    assert.notEqual(newTicket, ticket);
    assert.notEqual(copy.turn(head)!.token, token);
    assert.equal(getTurnOp(copy, newToken, 'one')!.storyId, copy.id);
    assert.equal(target.library.sessionOf(pending), null);
    assert.match(await target.resume(newTicket), new RegExp(newToken));
    assert.equal(copy.waiting()!.draft.pages, undefined);
    await assert.rejects(target.commit({ token: newToken, prose: '搬了一件。' }), /先调用 rp_begin_turn/);
    const begun = await target.begin({ token: newToken });
    assert.ok(!begun.text.includes(pending));
    assert.equal(copy.waiting()!.draft.tree.件数, 1);
    const other = copy.exchange.get(attachment.id)!;
    assert.notEqual(other.path, attachment.path);
    assert.ok(readFileSync(other.path).equals(readFileSync(attachment.path)));
    writeFileSync(other.path, '副本修订');
    assert.equal(readFileSync(attachment.path, 'utf8'), '三号箱');
    const copiedTask = taskList(copy).find(t => t.title === '清点')!;
    assert.notEqual(copiedTask.id, task);
    await target.task(copiedTask.id, '已清点', undefined, id);
    assert.equal(target.answerOf(copy, copiedTask.id).done, true);
    assert.equal(engine.answerOf(story, task).done, false);
    await target.check({ token: newToken, opId: 'one', action: 'move' });
    await target.commit({ token: newToken, ctx: begun.ctx });
    assert.equal(copy.state(copy.head).件数, 1);
    assert.equal(story.head, head);
    assert.equal(story.state(head).件数, 0);
    assert.equal(story.waiting()!.token, pending);
    assert.equal(engine.library.sessionOf(ticket), story.id);
  } finally { target.close(); }
});

test('先取时标或提交才补时标都按 due 冻结真实任务，后补保稿返差，重启领取无未来消息', async () => {
  for (const late of [false, true]) {
    const engine = await engineWith('letters');
    const story = await newStory(engine, 'letters');
    const id = story.id, head = story.head;
    story.putState(head, { ...story.state(head), 气候: '晴', 次数: 0 }, '初态', []);
    const sim = new WorldSim(story);
    // Deliberately insert in reverse causal order.
    for (const due of [13, 1]) sim.schedule(head, { key: 'judge' + due, due, perspective: '甲',
      payload: { decision: 'choice', resultSchema: { type: 'object', required: ['beliefs'], properties: { beliefs: { type: 'array' } } } } });
    sim.schedule(head, { key: 'weather', due: 10, payload: {
      ops: [{ op: 'set', path: ['气候'], value: 'RAIN_10' }, { op: 'inc', path: ['次数'], value: 1 }],
      beliefs: [{ character: '甲', kind: 'fact', text: 'NOTICE_10' }],
    } });
    const { token } = engine.stage(story, { action: '回来时天气怎样？' });
    let packet = await engine.begin({ token, worldTime: late ? undefined : 21 });
    let deltaText = '';
    if (late) {
      assert.doesNotMatch(packet.text, /RAIN_10/);
      await assert.rejects(engine.commit({ token, worldTime: 21, prose: '沿河回来。' }), error => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /正文与草稿已保留/);
        deltaText = error.message.split('\n').at(-1)!;
        return true;
      });
      assert.equal(story.head, head);
      assert.equal(story.waiting()!.draft.submission.prose, '沿河回来。');
      packet = await engine.begin({ token, worldTime: 21 });
    }
    assert.match(packet.text, /RAIN_10/);
    assert.equal(story.waiting()!.draft.tree.气候, 'RAIN_10');
    assert.deepEqual(taskList(story), []);
    await engine.commit({ token, ctx: packet.ctx, prose: late ? undefined : '沿河回来。' });
    assert.equal(story.turn(story.head)!.prose, '沿河回来。');
    assert.equal(story.state(story.head).次数, 1);
    await engine.shutdown();
    const again = new ParadiseEngine(engine.dataDir);
    try {
      const reopened = again.story(id);
      const world = new WorldSim(reopened);
      const tasks = taskList(reopened).filter(t => t.phase === 'world').sort((a, b) => a.due! - b.due!);
      // Learning the news also schedules an information decision at the moment it arrives.
      assert.deepEqual(tasks.map(t => t.due), [1, 10, 13]);
      assert.equal(new Set(tasks.map(t => t.snapshotId)).size, 3);
      for (const item of tasks) {
        const material = (await again.task(item.id, undefined, undefined, id)).text;
        const header = JSON.parse(material.split('\n')[0]);
        assert.ok(header.snapshotId && header.snapshotId === item.snapshotId);
        assert.equal(header.due, item.due);
        assert.equal(material.includes('NOTICE_10'), item.due! >= 10);
      }
      again.cancel(reopened, tasks[0].id);
      assert.equal(world.list().find(s => s.key === 'judge1')!.status, 'cancelled');
      await again.task(tasks[1].id, '{}', undefined, id);
      const later = tasks[2].id;
      await assert.rejects(again.task(later, '{"beliefs":2}', undefined, id), /结构|校验|schema/i);
      assert.notEqual(again.taskAt(reopened, later).status, 'done');
      assert.equal(world.list().find(s => s.key === 'judge13')!.status, 'waiting');
      await again.task(later, '{"beliefs":[]}', undefined, id);
      assert.equal(world.list().find(s => s.key === 'judge13')!.status, 'done');
      assert.equal(reopened.state(reopened.head).次数, 1);
      if (late) {
        const feedback = JSON.parse(deltaText);
        assert.equal(feedback.resume, token);
        assert.match(JSON.stringify(feedback.delta.changes), /RAIN_10/);
        assert.ok(feedback.delta.events.some((event: { schedule: { key: string } }) => event.schedule.key === 'weather'));
      }
    } finally { await again.shutdown(); }
  }
});

test('公开和秘密来源顺逆序合并，真实领取与按任务追查均不跨视角，来源失效不遗留等待', async () => {
  for (const reverse of [false, true]) {
    const engine = await engineWith('letters');
    const story = await newStory(engine, 'letters');
    const { stored } = story.memory.remember(story.head, [
      { kind: 'event', text: '白昼钟声' }, { kind: 'secret', known_by: ['青'], text: '青签暗扣' },
    ]);
    assert.equal(stored.length, 2);
    story.memory.remember(story.head, [{ kind: 'event', text: '白昼钟声 青签暗扣', replaces: reverse ? [...stored].reverse() : stored }]);
    const id = story.id;
    await engine.shutdown();
    const { wire } = await serve(engine.dataDir);
    for (const perspective of ['白', '青']) {
      const task = JSON.parse((await wire.tool('rp_task', { story: id, op: 'create', perspective })).text).id;
      const brief = await wire.tool('rp_task', { story: id, id: task });
      assert.equal(brief.error, false, brief.text);
      assert.match(brief.text, /白昼钟声/);
      assert.equal(brief.text.includes('青签暗扣'), perspective === '青');
      for (const query of ['青签暗扣', '白昼钟声']) {
        const result = await wire.tool('rp_recall', { story: id, query, task, perspective: '青' });
        assert.equal(result.error, false, result.text);
        if (query === '白昼钟声' || perspective === '青') assert.ok(result.text.includes(query), result.text);
        if (perspective === '白') assert.doesNotMatch(result.text, /青签暗扣/);
      }
    }
    await wire.stop();
    const e = new ParadiseEngine(engine.dataDir);
    try {
      const saved = e.story(id);
      const [basis] = saved.memory.remember(saved.head, [{ kind: 'event', text: '凭据原本' }]).stored;
      const sim = new WorldSim(saved);
      sim.schedule(saved.head, { key: 'dependent', due: 1, perspective: '青', payload: { decision: 'choice' },
        deps: { reads: ['mem:' + basis], writes: [] } });
      const { token } = e.stage(saved, { action: '核实。' });
      await e.begin({ token, worldTime: 3 });
      await e.commit({ token, prose: '等候回应。' });
      const initial = taskList(saved).find(t => t.title === 'dependent')!;
      assert.match((await e.task(initial.id, undefined, undefined, id)).text, /凭据原本/);
      saved.memory.override(saved.head, basis, 'hide');
      const late = JSON.stringify({ beliefs: [{ character: '青', kind: 'fact', text: '错误旧结果' }] });
      await e.task(initial.id, late, undefined, id).catch(error => assert.match(error.message, /依赖|过期|取消|失效|变化|已经交过/));
      assert.notEqual(e.taskAt(saved, initial.id).status, 'done');
      assert.doesNotMatch(JSON.stringify(new Perspective(saved, saved.head, '青').beliefs()), /错误旧结果/);
      const status = () => sim.list().find(s => s.key === 'dependent')!.status;
      const replacement = () => taskList(saved).find(t => t.id !== initial.id && t.title === 'dependent' && t.status === 'open');
      if (status() === 'waiting') assert.ok(replacement(), '等待中的排程必须有接替任务');
      if (!replacement()) await e.task(initial.id, undefined, undefined, { story: id, op: 'resume' });
      const next = replacement()!;
      assert.ok(next);
      assert.equal(e.taskAt(saved, initial.id).supersededBy, next.id);
      assert.doesNotMatch((await e.task(next.id, undefined, undefined, id)).text, /凭据原本|错误旧结果/);
      await e.task(next.id, '{}', undefined, id);
      assert.equal(status(), 'done');
    } finally { await e.shutdown(); }
  }
});

test('同阶段脚本按程序归属领取，连续两步和三步生成每步重启只重放已答链', async () => {
  const file = path.join(tempDir('calls'), 'card.json');
  writeFileSync(file, JSON.stringify({ name: '响板', first_mes: '听声。' }));
  for (const [i, answers] of [[], [2, 2], [3, 5, 9]].entries()) {
    const programs = i ? ['serial'] : ['south', 'north'];
    const packId = 'calls' + i;
    const { dir } = await buildFrom([file], packId, { spec: 'paradise-overlay/v1', mechanisms: [{
      id: 'bells', initial: { sum: 0 },
      scripts: programs.map(id => {
        const body = i ? answers.map((_, k) => "const a" + k + "=await generateRaw({generation_id:'step" + k + "',user_input:'SIGNAL_" + k + "'});").join('') +
          "await replaceVariables({sum:" + answers.map((_, k) => 'Number(a' + k + ')').join('+') + "},{type:'chat'});"
          : "void generateRaw({user_input:'CALL_" + id + "'});";
        return { id, phases: ['commit'], code: 'eventOn(tavern_events.MESSAGE_RECEIVED, async () => {' + body + '});' };
      }),
      tasks: [...programs].reverse().map(program => ({ id: 'owner-' + program, title: '归属-' + program, phases: ['commit'], note: '',
        program, perspective: program === 'north' ? '北' : '南' })),
    }] });
    const engine = await engineWith();
    engine.packs.install(dir);
    const story = await newStory(engine, packId);
    const id = story.id;
    await play(engine, story, '击掌。', { prose: '响声传开。' });
    await engine.shutdown();
    const instances = new Set<number>();
    for (let k = 0; k <= answers.length; k++) {
      const e = new ParadiseEngine(engine.dataDir);
      try {
        const restored = e.story(id);
        const tasks = taskList(restored).filter(t => t.phase === 'commit');
        const open = tasks.filter(t => t.status === 'open');
        if (!i) {
          assert.equal(open.length, 2);
          for (const program of programs) {
            const task = open.find(t => t.title === '归属-' + program)!;
            assert.equal(task.perspective, program === 'north' ? '北' : '南');
            const brief = (await e.task(task.id, undefined, undefined, id)).text;
            assert.equal(JSON.parse(brief.split('\n')[0]).invocation.program, program);
            assert.deepEqual(brief.match(/CALL_\w+/g), ['CALL_' + program]);
          }
          continue;
        }
        assert.equal(tasks.filter(t => t.status === 'done').length, k);
        assert.equal(open.length, k === answers.length ? 0 : 1);
        if (k === answers.length) {
          assert.equal(restored.state(restored.head).sum, answers.reduce((sum, v) => sum + v));
          assert.equal(instances.size, k);
        } else {
          const task = open[0];
          instances.add(task.id);
          const brief = (await e.task(task.id, undefined, undefined, id)).text;
          const invocation = JSON.parse(brief.split('\n')[0]).invocation;
          assert.equal(invocation.answered, k);
          assert.ok(invocation.instance && invocation.callSite);
          assert.deepEqual(brief.match(/SIGNAL_\d+/g), ['SIGNAL_' + k]);
          await e.task(task.id, String(answers[k]), undefined, id);
        }
      } finally { await e.shutdown(); }
    }
  }
});

test('独立任务结果结构拒错后原问题可查，服务重启后同一任务修正', async () => {
  const { wire, data, home } = await serve();
  const { story } = await opened(wire, (await build('letters')).dir);
  const { id } = JSON.parse((await wire.tool('rp_task', { story, op: 'create', schema: { type: 'integer' } })).text);
  const bad = await wire.tool('rp_task', { story, id, answer: '"bad"' });
  assert.equal(bad.error, true);
  assert.match(bad.text, /结构|校验|integer/i);
  const status = JSON.parse((await wire.tool('rp_task', { story, id, op: 'status' })).text);
  assert.notEqual(status.status, 'done');
  assert.deepEqual(status.resultSchema, { type: 'integer' });
  await wire.stop();
  const { wire: other } = await serve(data, home);
  const correction = await other.tool('rp_task', { story, id, answer: '2' });
  assert.equal(correction.error, false, correction.text);
  const saved = JSON.parse((await other.tool('rp_task', { story, id, op: 'status' })).text);
  assert.deepEqual([saved.status, saved.result], ['done', '2']);
});

test('考据入库只记录实际核实时间，单有链接或单有时间都不冒充已核实', async () => {
  const { wire } = await serve();
  const { story } = await opened(wire, (await build('letters')).dir);
  const sources = ['https://example.invalid/chronicle'];
  const items = [{ sources }, { checked_at: 77 }, { sources, checked_at: 77 }];
  for (const [n, args] of items.entries()) {
    const result = await wire.tool('rp_save_research', { story, key: '纪年' + n, kind: 'public', summary: '记录' + n, ...args });
    assert.equal(result.error, false, result.text);
  }
  const read = await wire.tool('rp_search_lore', { story, query: '纪年' });
  assert.equal(read.error, false, read.text);
  const rows = JSON.parse(read.text.split('\n').at(-1)!);
  for (const n of items.keys()) {
    const row = rows.find((r: { key: string }) => r.key === '纪年' + n);
    assert.ok(row.savedAt > 77);
    assert.equal(row.verified, n === 2);
    assert.equal(row.checkedAt, n === 2 ? 77 : undefined);
  }
});
