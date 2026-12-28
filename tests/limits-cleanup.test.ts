import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { activateLore, effectiveLore } from '../src/core/lore';
import { RuleRunner } from '../src/core/rules';
import { readChoices } from '../src/core/reply';
import { describeFields } from '../src/core/state';
import { safeMatcher, takeMatchDiagnostics } from '../src/core/safe-match';
import { TemplateHost, type TemplateInput } from '../src/core/template-env';
import { emptyWorld, runSandbox, startSandbox } from '../src/sandbox/host';
import { readPlan } from '../src/mods/director/draft';
import { apply, BEGIN, readArchive, readJudgement, readStanding } from '../src/mods/director/keep';
import { AppDesk } from '../src/server/app-api';
import { CompileDesk } from '../src/server/jobs';
import { evaluate, execute, LogicError, renderTo, type Json } from '../src/shared/logic';
import { compilePhrase } from '../src/shared/phrases';
import { findAffordances } from '../src/transpiler/harness';
import { compileMechanism } from '../src/transpiler/incremental';
import { cover, pngCard } from './cards';
import { readCard } from '../src/transpiler/card-reader';
import { buildSourceIndex } from '../src/transpiler/source-index';
import { buildDependencyGraph } from '../src/transpiler/dependency';
import { mergeReview } from '../src/transpiler/review';
import { build, buildFrom, engineWith, files, newStory, play, pluggedWith, tempDir } from './kit';
import { compiled, dist, opened, serve } from './serve';

const segments = Array.from({ length: 120 }, (_, i) => ({ role: 'user', content: `分段[${i}]` }));
const title = '明细'.repeat(60) + '终';

test('导演收齐长卷各阶段、事实和钩子，归档摘要可追溯全文', () => {
  const items = segments.map((item) => title + item.content);
  const plan = readPlan({ title, phases: items }, '');
  assert.deepEqual(plan.phases.map(p => p.title), items);
  const report = readJudgement({ drift_level: 1, phase_cursor: items.length, facts_add: items, next_brief: title, local_patch: items.join('') });
  assert.equal(report.error, '');
  const { state } = apply(BEGIN, report.value!, plan, { turn: 2, rest: 0 });
  assert.deepEqual(state.facts, items);
  assert.equal(state.phase, items.length);
  assert.equal(state.patches[0]?.text, items.join(''));
  assert.deepEqual(readStanding(state), state);
  const archive = readArchive(JSON.stringify({ title, summary: items.join(''), hooks: items }));
  assert.equal(archive.value?.fullSummary, items.join(''));
  assert.deepEqual(archive.value?.hooks, items);
});

test('长字段说明、枚举值、末尾附注与行动选项完整保留', () => {
  const values = segments.map(s => s.content);
  const fields = values.map((_, index) => ({ path: ['字段' + index], type: 'string' as const, origin: 'schema' as const, values, note: title }));
  const notes = Object.fromEntries(values.map((value, i) => ['附注' + i, value]));
  const text = describeFields({ fields, open: [], strict: false, jsonSchema: null },
    { initial: {}, system: 'none', framework: false, locals: {}, globals: {}, templates: [], notes });
  assert.ok(text.includes('字段119：取值 ' + values.join('/') + '，' + title));
  assert.ok(text.endsWith('附注119：分段[119]'));
  assert.deepEqual(readChoices(JSON.stringify(values)), values.map(label => ({ label })));
});

test('页面、入库、领取和回交保留全部分段，积压、跨故事同号和乱序重交', async () => {
  const { wire } = await serve();
  const { story, pack } = await opened(wire, (await build('letters')).dir);
  const tasks: number[] = [];
  for (let i = 0; i < 11; i++) tasks.push((await wire.app('page.ask', { story, title: title + i, prompts: segments })).task);
  const listed = await wire.app('task.list', { story });
  assert.deepEqual(listed.map(t => t.id).sort((a, b) => a - b), tasks);
  assert.deepEqual(listed.map(t => t.title).sort(), tasks.map((_, i) => title + i).sort());
  const { token } = await wire.app('act', { story, action: '点名。' });
  const packet = await wire.tool('rp_begin_turn', { turn_token: token });
  assert.equal(packet.error, false, packet.text);
  for (const item of listed) assert.ok(packet.text.includes(`任务 ${item.id}「${item.title}」`), item.title);
  await wire.app('abort', { story, token });
  const other = (await wire.app('story.create', { packId: pack, user: '乙' })).id;
  const same = (await wire.app('page.ask', { story: other, title: '另一卷', prompts: [{ role: 'user', content: '乙卷独有' }] })).task;
  assert.equal(same, tasks[0]);
  assert.match((await wire.tool('rp_task', { id: same })).text, /指定 story/);
  const first = await wire.tool('rp_task', { story, id: same });
  assert.equal(first.error, false, first.text);
  assert.doesNotMatch(first.text, /乙卷独有/);
  assert.deepEqual(first.text.match(/分段\[\d+\]/g), segments.map(p => p.content));
  for (const id of tasks.slice().reverse()) {
    const answer = `定稿-${id}`;
    const reply = await wire.tool('rp_task', { story, id, answer });
    assert.equal(reply.error, false, reply.text);
    assert.equal((await wire.app('page.answer', { story, task: id })).text, answer);
  }
  const duplicate = await wire.tool('rp_task', { story, id: same, answer: '重复回交' });
  assert.ok(duplicate.error);
  assert.match(duplicate.text, /已经交过/);
  assert.equal((await wire.app('page.answer', { story, task: same })).text, '定稿-' + same);
  assert.deepEqual(await wire.app('page.answer', { story: other, task: same }), { done: false, text: '', files: [] });
  assert.match((await wire.tool('rp_task', { story: other, id: same })).text, /乙卷独有/);
});

test('插件 at.ask 保留长标题并绑定当前故事，旧偏好不能恢复已移除的上限', async () => {
  const engine = await pluggedWith([{
    id: 'notes', title: '笔记', line: '分段', defaults: {},
    panel: at => at.ask({ title, prompts: segments, input: {} }),
  }], 'letters');
  engine.mods.set(null, { notes: { on: true } });
  const story = await newStory(engine, 'letters');
  const id = Number(await engine.mods.panel(story, 'notes', 'open', undefined));
  const row = story.db.one('SELECT story_id,title,prompts FROM tasks WHERE id=?', id)!;
  assert.equal(row.story_id, story.id);
  assert.equal(row.title, title);
  assert.deepEqual(JSON.parse(row.prompts), segments);
  engine.library.setPref('engine.settings', { loreChars: 1, pageChars: 240000, scanDepth: 55, fullStateEvery: 300, epochTokens: 3200000 });
  assert.deepEqual(engine.settings(), { loreChars: Infinity, pageChars: 240000, scanDepth: 55, fullStateEvery: 300, epochTokens: 3200000 });
  const chunks: string[] = [];
  const limits = { steps: 1, output: 1, depth: 1 };
  renderTo(segments.map(p => p.content), { state: {}, limits }, chunk => chunks.push(chunk));
  assert.equal(chunks.join(''), segments.map(p => p.content).join(''));
  let deep: Json = true;
  for (let i = 0; i < 2048; i++) deep = { '!': [deep] };
  assert.equal(evaluate(deep, { state: {}, limits }), true);
});

test('八张图含大载荷与九个链接完整送达，行动和任务均能逐字节续读，逐项交回', async () => {
  const { wire } = await serve();
  const { story } = await opened(wire, (await build('letters')).dir);
  const image = cover([10, 30, 100], [20, 20, 40], 1, 16, 16);
  const large = pngCard({ data: { name: '图', description: '色'.repeat(740000) } }, image);
  assert.ok(large.length > 2600000);
  const add = async (bytes: Buffer, name: string) =>
    (await wire.app('file.add', { story, name, upload: await wire.upload(bytes, name) })).id;
  const ids = await Promise.all(Array.from({ length: 8 }, (_, i) => add(i === 7 ? large : image, `图${i}.png`)));
  const links = Array.from({ length: 9 }, (_, i) => 'https://example.invalid/doc/' + i);
  const { token } = await wire.app('act', { story, files: ids, action: links.join('\n') });
  const packet = await wire.tool('rp_begin_turn', { turn_token: token });
  assert.equal(packet.error, false, packet.text);
  const images = packet.content.filter(c => c.type === 'image');
  assert.equal(images.length, 8);
  assert.ok(images.some(c => c.data === large.toString('base64')));
  const receipt = JSON.parse(packet.text.trim().split('\n').at(-1)!).files;
  assert.deepEqual(receipt.filter((f: any) => f.url).map((f: any) => f.url), links);
  assert.deepEqual(receipt.filter((f: any) => f.delivery.direct).map((f: any) => f.id).sort((a: number, b: number) => a - b), ids.slice().sort((a, b) => a - b));
  const read = async (name: string, params: Record<string, unknown>, file: number) => {
    const parts: Buffer[] = [];
    let offset = 0;
    while (offset < large.length) {
      const reply = await wire.tool(name, { ...params, file, offset, limit: 157913 });
      assert.equal(reply.error, false, reply.text);
      const chunk = JSON.parse(reply.text);
      assert.deepEqual([chunk.id, chunk.offset, chunk.size], [file, offset, large.length]);
      const bytes = Buffer.from(chunk.data, 'base64');
      assert.equal(bytes.length, Math.min(157913, large.length - offset));
      parts.push(bytes);
      offset += bytes.length;
      assert.equal(chunk.next, offset === large.length ? null : offset);
    }
    assert.ok(Buffer.concat(parts).equals(large));
  };
  await read('rp_more', { turn_token: token }, ids[7]!);
  const returned = Array.from({ length: 15 }, (_, i) => ({ name: `交件-${i}.txt`, url: `https://example.invalid/back/${i}` }));
  const landed = await wire.tool('rp_commit_turn', { turn_token: token, prose: '已收到。', files: [...returned, { name: '坏链接', url: 'invalid' }] });
  assert.equal(landed.error, false, landed.text);
  for (const item of returned) assert.ok(landed.text.includes(item.name));
  assert.match(landed.text, /坏链接.*http/);
  const back = (await wire.app('files', { story })).filter(f => f.giver);
  assert.deepEqual(back.map(f => f.name).sort(), returned.map(f => f.name).sort());
  const file = await add(large, '再读.png');
  const { task } = await wire.app('page.ask', { story, title, prompts: segments, files: [file] });
  const result = await wire.tool('rp_task', { id: task, story });
  assert.ok(result.content.some(c => c.type === 'image' && c.data === large.toString('base64')));
  await read('rp_task', { story, id: task }, file);
  assert.ok((await wire.tool('rp_task', { story, id: task, file: ids[7] })).error);
  await wire.tool('rp_task', { story, id: task, files: returned });
  assert.equal((await wire.app('page.answer', { story, task })).files.length, returned.length);
});

const base: TemplateInput = {
  tree: {}, symbols: {}, globals: {}, user: '甲', char: '乙', card: {}, chat: [], lore: [], book: '', framework: false, seed: 'fixed', now: 1,
};

test('嵌套函数、合法空值、缺失实现、深派生与真实停滞或振荡', async () => {
  const nested = '增('.repeat(9) + '0' + ')'.repeat(9);
  const artifact = await compileMechanism({
    id: 'deep', functions: { 增: 'n => n + 1', 空: '() => null' },
    actions: [{ id: 'test', title: '计算', set: { n: nested, nil: '空()' } }],
    rules: [
      ...Array.from({ length: 21 }, (_, i) => ({ kind: 'derive' as const, title: '传播' + i, when: `state.p${20-i} === 1`, set: { ['p' + (21-i)]: '1' } })),
      { kind: 'trigger', title: '终点', when: 'state.p21 === 1', set: { arrived: 'true' } },
    ],
  });
  const action = artifact.actions[0]!;
  const runner = new RuleRunner(base, artifact.functions);
  const outcome = await runner.act(action, {}, {});
  assert.deepEqual(outcome.tree, { n: 9, nil: null });
  const source = {};
  await assert.rejects(new RuleRunner(base, {}).act(action, {}, source), /增.*缺少实现/);
  assert.deepEqual(source, {});
  const report = await runner.run(artifact.rules, 'commit', { p0: 1 }, {});
  assert.deepEqual(report.errors, []);
  assert.equal(report.tree.arrived, true);
  assert.deepEqual(report.fired, ['终点']);
  for (const [values, pattern] of [[['!state.x'], /循环振荡/], [['true', 'false'], /停滞/]] as const) {
    const loop = await compileMechanism({ id: 'feedback', rules: values.map(x => ({ kind: 'derive', title: '反馈', set: { x } })) });
    const bad = await runner.run(loop.rules, 'commit', { x: false }, {});
    assert.match(bad.errors.join('\n'), pattern);
    assert.match(bad.errors.join('\n'), /反馈/);
  }
  assert.throws(() => execute([{ loop: { test: true, body: [] } }], { state: {} }),
    (e: unknown) => e instanceof LogicError && e.code === 'stalled');
});

test('世界书关键词跨十层，模板跨二十层，真循环给出引用链，坏编辑保留上一有效条件', async () => {
  const engine = await engineWith('letters');
  const story = await newStory(engine, 'letters');
  const pack = engine.packOf(story).pack!;
  const original = pack.lore[0]!;
  const lore = Array.from({ length: 24 }, (_, i) => ({
    ...original, id: 'ref' + i, uid: i, title: '段' + i, text: `[键${i+1}]`, body: null, keys: [`[键${i}]`],
    enabled: true, locked: undefined, constant: false, flags: [], when: [], probability: 100, group: [],
    preventRecursion: false, excludeRecursion: false, delayUntilRecursion: 0,
  }));
  const result = activateLore({ lore, host: new TemplateHost({ ...base, lore }), messages: ['[键0]'], history: [],
    scan: [], scanDepth: 1, depth: 1, seed: 'a', user: '甲', char: '乙' });
  assert.deepEqual(result.errors, []);
  assert.equal(result.active.length, lore.length);
  assert.equal(result.active.filter(a => a.why === 'recursion').length, lore.length - 1);
  const include = (i: number) => ({ out: { host: ['include', '段' + i] } });
  const chain = lore.map((r, i) => ({ ...r, body: i < lore.length - 1 ? [include(i + 1)] : ['尽头'] }));
  assert.equal(new TemplateHost({ ...base, lore: chain }).text(chain[0]!), '尽头');
  chain.at(-1)!.body = [include(0)];
  assert.throws(() => new TemplateHost({ ...base, lore: chain }).text(chain[0]!), /模板包含循环.*段1.*段23/);
  const prior = { uid: original.uid, patch: { content: '@@if false\n旧条件下才出现' } };
  const broken = { uid: original.uid, patch: { content: '第二版\n<% if ( %>坏候选' } };
  const good = effectiveLore([original], [prior], pack.traits)[0]!;
  assert.ok(good.when.length);
  const rejected = effectiveLore([original], [prior, broken], pack.traits)[0]!;
  assert.deepEqual(rejected.candidate, broken.patch);
  assert.deepEqual(rejected.when, good.when);
  assert.equal(rejected.text, good.text);
  assert.equal(new TemplateHost(base).when(rejected), false);
  assert.ok(rejected.diagnostics!.some(d => d.line >= 1 && d.column >= 1 && d.message.length));
  const fixed = effectiveLore([original], [prior, broken, { uid: original.uid, patch: { content: '@@if true\n修正' } }], pack.traits)[0]!;
  assert.equal(fixed.candidate, undefined);
  assert.equal(new TemplateHost(base).when(fixed), true);
});

test('长材料只在尾部出现绑定，低风险匹配扫完全篇，高风险失败有可取诊断', () => {
  const text = '纸'.repeat(400000) + '{{isodate}}';
  assert.deepEqual(findAffordances([{ title: '末页', text }], []).map(v => [v.id, v.source]), [['clock', ['末页']]]);
  takeMatchDiagnostics();
  assert.equal(safeMatcher(text, /isodate/g)[0]!.index, 400002);
  assert.deepEqual(takeMatchDiagnostics(), []);
  const risky = /^(a+)+$/;
  assert.deepEqual(safeMatcher('a'.repeat(50) + '!', risky), []);
  const [diagnostic] = takeMatchDiagnostics();
  assert.equal(diagnostic?.pattern, risky.source);
  assert.match(diagnostic!.message, /timed out|timeout/i);
});

test('导入连续两次完整状态快照，末幕全部差异和最后一项被保存', async () => {
  const engine = await engineWith('atelier');
  const snapshot = (n: number) => ({ name: '甲', is_user: false, mes: '登记第' + n + '次。',
    variables: [{ stat_data: Object.fromEntries(segments.map((_, i) => ['格' + i, n + i])), display_data: {}, schema: {} }] });
  const log = [{ user_name: '乙', character_name: '甲', chat_metadata: {} }, snapshot(0),
    { name: '乙', is_user: true, mes: '清点。' }, snapshot(1)].map(row => JSON.stringify(row)).join('\n');
  const { id } = await engine.importStory({ packId: 'atelier', text: log });
  const story = engine.story(id);
  const changed = story.turn(story.head)!.changes.map(c => c.path.join('.')).filter(p => p.startsWith('格'));
  assert.deepEqual(changed.sort(), segments.map((_, i) => '格' + i).sort());
  assert.equal(story.state(story.head).格119, 120);
});

const gone = (pid: number) => assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });

test('长计算报告进度、忽略旧 budgetMs，用户取消返回断点并回收执行进程', async () => {
  const progress: number[] = [];
  const request = (code: string) => ({ world: emptyWorld(), modules: [{ id: 'count', name: '计数', code }], events: [], budgetMs: 1 });
  const complete = await runSandbox(request(`
    let total = 0;
    for (let i = 0; i < 16000000; ++i) {
      total += i % 2;
      if (i % 65536 === 0) await insertOrAssignVariables({ total }, { type: 'chat' });
    }
    await insertOrAssignVariables({ total }, { type: 'chat' });`), { onProgress: event => progress.push(event.steps) });
  assert.equal(complete.ok, true, JSON.stringify(complete.errors));
  assert.equal(complete.vars.chat.total ?? complete.state.total, 8000000);
  assert.ok(new Set(progress).size > 1);
  const task = startSandbox(request('let x = 0; for (;;) { ++x; if (x % 65536 === 0) await insertOrAssignVariables({ x }, { type: "chat" }); }'), {
    onProgress: event => { if (event.steps > 4096 && event.type === 'progress') task.cancel(); },
  });
  const ended = await task.result;
  assert.ok(ended.cancelled && ended.checkpoint);
  gone(task.pid!);
});

test('job.cancel 回收编译器与它生成的子进程，先等到子进程真实就绪', async () => {
  const engine = await engineWith();
  const cli = path.join(tempDir('cancel'), 'compiler.cjs');
  writeFileSync(cli, `
    const {spawn} = require('node:child_process');
    const child = spawn(process.execPath, ['-e', 'process.stdout.write("ok"); process.stdin.resume()'], {windowsHide:true});
    child.stdout.once('data', () => console.error(JSON.stringify([process.pid,child.pid])));
    child.once('exit', () => process.exit());
  `);
  const desk = new CompileDesk(engine, cli);
  const app = new AppDesk(engine, desk, () => ({ build: '', outdated: false, courier: false }), {} as never, {} as never);
  const id = desk.start(files.letters);
  try {
    const job = desk.job(id);
    while (!job.log.length && job.state === 'running') await setImmediate();
    assert.equal(job.state, 'running', job.error);
    const pids: number[] = JSON.parse(job.log[0]!);
    assert.equal(pids.length, 2);
    const reply = await app.call('job.cancel', { id });
    assert.equal(reply.ok, true);
    assert.equal(desk.job(id).state, 'cancelled');
    for (const pid of pids) gone(pid);
  } finally { await desk.close(); }
});

test('补编译 job 口令使用完整交接，主卡与独立预设始终按原始顺序续编', async () => {
  const { wire } = await serve();
  const inputs = [files.letters, files.preset];
  const { job } = await wire.app('pack.compile', { inputs });
  const ready = await compiled(wire, job);
  assert.equal(ready.state, 'ready', ready.error);
  assert.deepEqual(ready.handoff!.inputs, inputs);
  const key = 'job:' + job;
  await wire.app('writer.send', { phrase: compilePhrase(key) });
  await assert.rejects(wire.app('writer.send', { phrase: compilePhrase('job:missing') }), /找不到/);
  const read = async (args: Record<string, unknown>) => {
    const reply = await wire.tool('rp_compile_card', args);
    assert.equal(reply.error, false, reply.text);
    return JSON.parse(reply.text.split('\n').at(-1)!);
  };
  const existing = await read({ path: key });
  assert.deepEqual(existing.handoff, ready.handoff);
  const again = await read({ job: key, resume: true });
  assert.notEqual(again.id, job);
  const next = await compiled(wire, again.id);
  assert.equal(next.state, 'ready', next.error);
  assert.deepEqual(next.handoff!.inputs, inputs);
  assert.equal(next.handoff!.review, ready.handoff!.review);
  assert.equal(next.handoff!.overlay, ready.handoff!.overlay);
});

test('紧凑审读与来源游标逐页无损复原，元数据不挤占首幕，末尾能力可按视角发现', async () => {
  const root = tempDir('pages');
  const file = path.join(root, 'folio.json');
  const ledger = path.join(root, 'read.json');
  const metadata = Object.fromEntries(Array.from({ length: 1200 }, (_, n) => ['meta_' + n, '无关资料' + n]));
  writeFileSync(file, JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: {
    name: '长页', first_mes: '翻到扉页。', extensions: metadata, creator_notes: '藏在末尾的独立线索',
  } }));
  const refs = buildSourceIndex(readCard(file));
  assert.ok(refs.length >= 1200);
  const cli = (...args: string[]) => JSON.parse(execFileSync(process.execPath,
    [path.join(dist, 'tools/transpile.mjs'), ...args], { cwd: root, windowsHide: true, encoding: 'utf8' }));
  const first = cli('review', file, '--ledger', ledger, '--offset', '0', '--limit', '1');
  assert.equal(first.total, refs.length);
  assert.equal(first.next, 1);
  assert.equal(first.queue.length, 1);
  assert.deepEqual(Object.keys(first.coverage), [first.queue[0].id]);
  assert.equal(first.context, undefined);
  assert.equal(first.links, undefined);
  const all: string[] = [];
  let offset: number | null = 0;
  do {
    const page = cli('sources', file, '--offset', String(offset), '--limit', '137');
    assert.equal(page.offset, all.length);
    assert.equal(page.total, refs.length);
    assert.ok(page.sources.length > 0 && page.sources.length <= 137);
    all.push(...page.sources.map((row: { id: string }) => row.id));
    if (page.next != null) assert.equal(page.next, all.length);
    offset = page.next;
  } while (offset != null);
  assert.deepEqual(all, refs.map(r => r.id));
  const tail = cli('sources', file, '--query', '独立线索');
  assert.ok(tail.sources.some((ref: { kind: string }) => ref.kind === 'notes'));
  const { dir, gate } = await buildFrom([file], 'folio', { spec: 'paradise-overlay/v1', mechanisms: [{
    id: 'hinge', initial: { opened: false },
    actions: [{ id: 'unfold', title: '展开夹页', set: { opened: 'true' } }],
    bindings: { 'private-note': 'action:unfold' },
    capabilities: [{ id: 'private-note', kind: 'binding', title: '暗记原文', perspectives: ['甲'],
      objects: ['封套'], relations: ['见证'], effects: ['辨认'] }],
  }] });
  assert.ok(gate.ok, JSON.stringify(gate.pending));
  const { wire } = await serve();
  const { story } = await opened(wire, dir, '甲');
  const { token: turn_token } = await wire.app('act', { story, action: '翻开夹页。' });
  const packet = await wire.tool('rp_begin_turn', { turn_token });
  assert.equal(packet.error, false, packet.text);
  assert.match(packet.text, /展开夹页/);
  assert.doesNotMatch(packet.text, /meta_1199|meta_117|无关资料|character:folio\.json#\/extensions/);
  const inspect = await wire.app('inspect', { story });
  assert.equal(inspect!.pages.length, 1);
  for (const perspective of ['甲', '乙']) {
    const result = await wire.tool('rp_search_lore', { story, turn_token, perspective,
      capabilities: { object: '封套', relation: '见证', effect: '辨认' } });
    assert.equal(result.error, false, result.text);
    const found = JSON.parse(result.text);
    assert.equal(found.perspective, perspective);
    assert.equal(found.entries.some((v: { id: string }) => v.id === 'private-note'), perspective === '甲');
    if (perspective === '乙') assert.doesNotMatch(result.text, /暗记原文/);
  }
  const check = await wire.tool('rp_check', { turn_token, action: 'unfold', op_id: 'open' });
  assert.match(check.text, /展开夹页：成立/);
  const done = await wire.tool('rp_commit_turn', { turn_token, prose: '夹页已经展开。' });
  assert.equal(done.error, false, done.text);
  assert.equal((await wire.app('sync', { story })).story!.state.opened, true);
});

test('千条同词记忆按需召回一条，卷宗可追查，实际响应字节与本地用量一致', async () => {
  const engine = await engineWith('letters');
  const story = await newStory(engine, 'letters');
  const id = story.id;
  const notes = Array.from({ length: 1000 }, (_, n) => ({ kind: 'event' as const, text: '蓝铜箱登记号' + n }));
  assert.equal(story.memory.remember(story.head, notes).stored.length, notes.length);
  await engine.shutdown();
  const { wire } = await serve(engine.dataDir);
  const answer = await wire.tool('rp_recall', { story: id, query: '蓝铜箱', limit: 1 });
  assert.equal(answer.error, false, answer.text);
  assert.equal(answer.text.match(/蓝铜箱登记号\d+/g)?.length, 1);
  assert.doesNotMatch(answer.text, /diagnostics|candidates|comparisons|"trace"|estimatedTokens/);
  const { story: view } = await wire.app('sync', { story: id });
  const usage = view!.usage!.find(row => row.requestId?.startsWith('recall:'))!;
  assert.equal(usage.category, 'normal_turn');
  assert.equal(usage.bytes, Buffer.byteLength(answer.text));
  assert.equal(usage.cost, undefined);
  assert.equal(usage.local, true);
  assert.equal((await wire.app('memory', { story: id })).items.filter(m => m.text.startsWith('蓝铜箱')).length, notes.length);
});

test('伪造成功、空预测、无效来源和悬空用例均不计实跑，准备阶段取值与安装后相同', async () => {
  const file = path.join(tempDir('evidence'), 'glyph.json');
  writeFileSync(file, JSON.stringify({ name: '字印', first_mes: '原稿' }));
  const card = readCard(file);
  const refs = buildSourceIndex(card);
  const graph = buildDependencyGraph(card, refs);
  const read = refs.map(({ id, hash }) => ({ id, hash }));
  for (const mode of ['declare', 'no-source', 'no-case', 'empty']) {
    const sources = [mode === 'no-source' ? 'missing' : refs[0].id];
    const review = mergeReview(refs, graph, undefined, { read,
      annotations: [{ id: 'd', kind: 'design', text: '字印校对', sources, cases: [mode === 'no-case' ? 'absent' : 'test'] }],
      cases: [{ id: 'test', sources, expected: mode === 'empty' ? {} : { imprint: 7 }, result: { status: 'equal' } }],
    });
    assert.equal(review.progress.verified, 0, mode);
    assert.equal(review.progress.engineVerified, 0, mode);
    assert.notEqual(review.progress.status, 'complete');
  }
  const { pack, dir } = await buildFrom([file], 'glyph', { spec: 'paradise-overlay/v1', mechanisms: [{
    id: 'plate', initial: { stamp: 0, imprint: 0 },
    rules: [{ kind: 'trigger', phase: 'prepare', title: '备印', set: { stamp: '7' } }],
    actions: [{ id: 'copy', title: '印下', set: { imprint: 'state.stamp' } }],
    cases: [{ id: 'blank', expected: {} }, { id: 'wrong', action: 'copy', expected: { imprint: 0 } },
      { id: 'right', action: 'copy', expected: { imprint: 7 } }],
  }] });
  const cases = new Map(pack.review.cases.map(c => [c.id, c]));
  assert.notEqual(cases.get('blank')!.result!.status, 'equal');
  assert.equal(cases.get('wrong')!.result!.status, 'different');
  const valid = cases.get('right')!;
  assert.equal(valid.result!.origin, 'engine');
  assert.equal(valid.result!.status, 'equal');
  assert.equal((valid.result!.actual as { imprint: number }).imprint, 7);
  assert.deepEqual([...new Set(valid.runs!.map(run => run.baseline))].sort(),
    ['installed', 'overlaid', 'rawOriginal', 'slicedOrNative']);
  assert.match(valid.runs!.find(run => run.baseline === 'installed')!.environment, /PackStore\.install\/load/);
  assert.ok(valid.runs!.some(run => run.id === valid.result!.runId));
  const engine = await engineWith();
  engine.packs.install(dir);
  const story = await newStory(engine, 'glyph');
  const { token } = engine.stage(story, { action: '落印。' });
  await engine.begin({ token });
  assert.equal(story.waiting()!.draft.tree.stamp, 7);
  await engine.check({ token, action: 'copy', opId: 'one' });
  await engine.commit({ token, prose: '印痕留下。' });
  assert.equal(story.state(story.head).imprint, 7);
});

test('改标题、重排页面观察器与规则监听、补编替换，安装后的确定性写入与原件差异分别留证', async () => {
  const file = path.join(tempDir('fragments'), 'mixed.json');
  const assignment = (n: number) => "eventOn(tavern_events.MESSAGE_RECEIVED, () => replaceVariables({ dial: " + n + " }, {type:'chat'}));";
  const observer = "eventOn(tavern_events.MESSAGE_RECEIVED, () => { new MutationObserver(() => {document.body.dataset.changed='1'}).observe(document.body, {childList:true}); });";
  const summary = "eventOn(getButtonEvent('summary'), async () => { const result = await generateRaw({user_input:'summary'}); if (result) await setChatMessages([]); });";
  for (const [n, title] of ['拨盘', 'summary', '自检', '独立拨盘'].entries()) {
    const content = n === 3 ? assignment(5) : (n === 1 ? [summary, assignment(5), observer] : [observer, assignment(5), summary]).join('\n');
    writeFileSync(file, JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: {
      name: '试件', first_mes: '转动。', extensions: { tavern_helper: {
        scripts: [{ type: 'script', name: title, id: 'mixed', enabled: true, content }],
      } },
    } }));
    const id = 'mixed' + n;
    const { gate, pack, dir } = await buildFrom([file], id, n >= 2 ? {
      spec: 'paradise-overlay/v1', scripts: { mixed: { code: content.replace(assignment(5), assignment(8)) } },
    } : undefined);
    assert.ok(gate.ok, JSON.stringify(gate.problems));
    assert.equal(pack.pending.length, 0);
    // The two unsliced sides need the browser. Preserve each side's failure and the independent state diff.
    const commits = pack.coverage.filter(c => c.phase === 'commit' && c.source === 'rawOriginal' && c.target === 'overlaid');
    if (n === 2) {
      const mixed = commits.find(c => c.status === 'both_error')!;
      assert.deepEqual(mixed.errors!.map(error => error.side).sort(), ['overlaid', 'rawOriginal']);
      assert.ok(mixed.errors!.every(error => error.message.includes('MutationObserver')));
      assert.ok(mixed.differences!.includes('state'));
    }
    if (n === 3) assert.ok(commits.some(c => c.status === 'different'), JSON.stringify(commits));
    const engine = await engineWith();
    engine.packs.install(dir);
    const story = await newStory(engine, id);
    await play(engine, story, '转动。', { prose: '刻度变了。' });
    assert.equal(story.state(story.head).dial, n >= 2 ? 8 : 5);
  }
});
