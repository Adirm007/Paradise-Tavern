import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { PACK_FILES, type FunctionManifest, type LoreRecord } from '../src/shared/pack';
import type { MechanismDefinition } from '../src/shared/evolution';
import { readPromptFile } from '../src/shared/prompts';
import { readCard } from '../src/transpiler/card-reader';
import { compileCard, writePack } from '../src/transpiler/compile';
import { checkPack, hashFile } from '../src/shared/gate';
import { readTraces, TraceReader } from '../src/transpiler/trace-store';
import { buildDependencyGraph, traceDependency } from '../src/transpiler/dependency';
import { compileMechanism } from '../src/transpiler/incremental';
import { buildReferenceScenarios, compareWithReference, type ReferenceCaseInput } from '../src/transpiler/reference';
import { mergeReview, readReview } from '../src/transpiler/review';
import { buildSourceIndex, readSource } from '../src/transpiler/source-index';
import { buildFrom, engineWith, newStory, play, tempDir } from './kit';
import { dist, serve } from './serve';

const json = (dir: string, name: string, data: unknown) => {
  const file = path.join(dir, name + '.json');
  writeFileSync(file, JSON.stringify(data));
  return file;
};
const card = (patch: Record<string, unknown>, dir = tempDir('source')) => json(dir, 'card', {
  spec: 'chara_card_v2', spec_version: '2.0',
  data: { name: '刻度', description: '架上几只瓶子。', first_mes: '瓶塞松动了。', ...patch },
});
const book = (...entries: [string, string, boolean?][]) => ({
  name: '登记', entries: entries.map(([comment, content, enabled = true], id) => ({
    id, comment, content, enabled, keys: [], constant: true, insertion_order: id + 1, extensions: {},
  })),
});
const cli = async (...args: string[]) => {
  const { stdout } = await promisify(execFile)(process.execPath, [path.join(dist, 'tools/transpile.mjs'), ...args],
    { windowsHide: true, maxBuffer: Infinity });
  return JSON.parse(stdout);
};

test('MVU、小白X、混合与原生路径复现相同的条件、动作、交互与后继效果', async () => {
  const initial = { 剩余: 2, 已取: 0 };
  const stock: MechanismDefinition = {
    id: 'sample', actions: [{ id: 'take', title: '取样', requires: [{ test: 'state.剩余 > 0', message: '已空' }],
      set: { 剩余: 'state.剩余 - 1', 已取: 'state.已取 + 1' } }],
    views: [{ id: 'bottles', title: '瓶架', paths: ['剩余'], actions: ['take'] }],
    cases: [{ id: 'one', action: 'take', expected: { 剩余: 1, 已取: 1 } }],
  };
  const results = [];
  const vars = JSON.stringify(initial);
  for (const system of ['mvu', 'xb', 'mixed', 'native']) {
    const mvu = system === 'mvu' || system === 'mixed';
    const xb = system === 'xb' || system === 'mixed';
    const source = card({
      character_book: book(
        ...([mvu ? ['[InitVar]起点', vars, false] : system === 'native' ? ['变量', '@@initial_variables\n' + vars] : undefined]
          .filter(Boolean) as [string, string, boolean?][]),
        ['瓶底', `@@if getvar('${mvu ? 'stat_data.' : ''}剩余') === 0\n看见瓶底刻痕`]),
      extensions: xb ? { 'lwb-state3': { definition: { format: 1, initial: system === 'mixed' ? { 已取: 0 } : initial } } } : {},
    });
    const built = await buildFrom([source], system, { spec: 'paradise-overlay/v1', mechanisms: [stock] });
    assert.ok(built.gate.ok, JSON.stringify(built.gate.problems));
    assert.equal(built.pack.review.cases.find(c => c.id === 'one')!.result!.status, 'equal');
    const engine = await engineWith();
    engine.packs.install(built.dir);
    const story = await newStory(engine, system);
    const pack = engine.packOf(story).pack!;
    assert.equal(pack.state.framework, mvu);
    const observed = [];
    for (let i = 0; i < 3; i++) {
      const { token } = engine.stage(story, { action: '取一份。' });
      const packet = await engine.begin({ token });
      const check = await engine.check({ token, action: 'take' });
      await engine.commit({ token, ctx: packet.ctx, prose: check.record.ok ? '拿走一份。' : '没有了。' });
      const state = story.state(story.head);
      observed.push([check.record.ok, state.剩余, state.已取, packet.text.includes('看见瓶底刻痕')]);
    }
    results.push({ observed, buttons: pack.views.find(v => v.id === 'bottles')!.actions });
  }
  for (const result of results) assert.deepEqual(result, {
    observed: [[true, 1, 1, false], [true, 0, 2, false], [false, 0, 2, true]], buttons: ['take'],
  });
});

test('分开场状态、动态开场先应用 bundleOps 再执行渲染结果，中文函数名分别持久化并调用', async () => {
  const source = card({
    alternate_greetings: ['第二架。\n<%= 1+1 %>\n<UpdateVariable><JSONPatch>[{"op":"delta","path":"/数","value":4}]</JSONPatch></UpdateVariable>'],
    extensions: { 'lwb-state3': { definition: {
      format: 1, initial: { 数: 1, 行: 0, 列: 0, 同: 5 },
      openings: [{ initial: { 数: 2 }, ops: ['数 += 1'] }, { initial: { 数: 10 }, ops: ['数 += 3'] }],
      actions: [{ id: 'place', effects: [
        { path: '行', value: { call: '前移', args: [{ get: '数' }] } },
        { path: '列', value: { call: '后移', args: [{ get: '数' }] } },
      ] }],
    }, functions: { 前移: 'v => v + 1', 后移: 'v => v - 1' } } },
  });
  const { pack, dir, gate } = await buildFrom([source], 'routes');
  assert.ok(gate.ok, JSON.stringify(gate.problems));
  const manifest: FunctionManifest[] = JSON.parse(String(pack.files.get(PACK_FILES.functions)));
  assert.deepEqual(manifest.map(f => f.name).sort(), ['前移', '后移'].sort());
  assert.equal(new Set(manifest.map(f => f.file)).size, 2);
  const engine = await engineWith();
  engine.packs.install(dir);
  const loaded = engine.packs.load('routes', pack.manifest.version);
  assert.equal(loaded.openings[1]!.bundleOps!.length, 1);
  for (const [index, n] of [3, 17].entries()) {
    const story = await newStory(engine, 'routes', loaded.openings[index]!.id);
    assert.equal(story.state(story.head).数, n);
    assert.equal(story.state(story.head).同, 5);
    assert.doesNotMatch(story.turn(story.head)!.prose, /<%|JSONPatch/);
    const result = await engine.check({ story: story.id, action: 'place' });
    assert.equal(result.record.ok, true);
    const state = story.state(story.head);
    assert.deepEqual([state.行, state.列], [n + 1, n - 1]);
  }
});

test('两条导入路径选择同一个活跃排序，独立预设经面板保存与重启保留正则', async () => {
  const raw = {
    character_id: 8, prompts: [
      { identifier: 'A', content: '甲段' }, { identifier: 'B', content: '乙段' },
      { identifier: 'C', content: '丙段', role: 'assistant' }, { identifier: 'chatHistory', marker: true },
    ],
    prompt_order: [{ character_id: 8, order: ['B', 'chatHistory', 'A', 'C'].map(identifier => ({ identifier, enabled: true })) },
      { character_id: 9, order: [{ identifier: 'A', enabled: false }] }],
    extensions: { regex_scripts: [{ scriptName: '分隔', findRegex: '/AA/g', replaceString: '分隔符', placement: [2], disabled: false }] },
  };
  const file = json(tempDir('preset'), 'order', raw);
  const read = readCard([card({}), file]);
  const { preset } = readPromptFile(file, JSON.stringify(raw));
  assert.deepEqual(read.prompts.map(p => [p.id, p.place, p.enabled]), [['B', 'base', true], ['A', 'turn', true], ['C', 'turn', false]]);
  assert.deepEqual(preset.blocks.map(b => [b.identifier, b.text, b.on, b.role, b.place, b.slot]),
    read.prompts.map(p => [p.id, p.content, p.enabled, p.role, p.place, p.slot]));
  assert.equal(preset.regexes!.length, 1);
  assert.equal(read.regexes[0]!.find, preset.regexes![0]!.find);
  const { wire, data } = await serve();
  await wire.app('prompt.save', { preset });
  await wire.stop();
  const again = await serve(data);
  const saved = (await again.wire.app('sync', {})).library!.prompts.find(p => p.id === preset.id)!;
  assert.deepEqual(saved.regexes, preset.regexes);
  assert.deepEqual(saved.blocks.map(b => b.identifier), ['B', 'A', 'C']);
});

test('混合状态转述和宿主配置只剥离协议，短业务条款可进回合包，原始证据仍在', async () => {
  const relay = '{{format_message_variable::stat_data}}';
  const file = card({ character_book: book(['[InitVar]起点', '{"数": 3}', false],
    ['状态栏', '<data>' + relay + '</data>\n逢三停发。'],
    ['[config_override] 备注', '{"value":"}","host_only":3}\n雨天停运。'], ['状态转述', relay]) });
  const { dir, pack } = await buildFrom([file], 'mixed-notes');
  const engine = await engineWith();
  engine.packs.install(dir);
  const story = await newStory(engine, 'mixed-notes');
  const { packet } = await play(engine, story, '打开册子。', { prose: '纸有点湿。' });
  assert.match(packet, /逢三停发/);
  assert.match(packet, /雨天停运/);
  assert.doesNotMatch(packet, /host_only|format_message_variable/);
  assert.match(String(pack.files.get(PACK_FILES.sources)), /host_only/);
  assert.doesNotMatch(String(pack.files.get(PACK_FILES.lore)), /host_only|format_message_variable/);
});

test('改写为常量仍对照原稿，原件、目标、双方报错和未覆盖各自计数', async () => {
  const file = card({ character_book: book(['观察', '<%= 2+3 %>']) });
  const compiled = await compileCard(readCard(file), { overlay: { spec: 'paradise-overlay/v1', entries: { 观察: { text: '6' } } } });
  assert.equal(compiled.reference!.differences[0]!.expected, '5');
  assert.equal(compiled.reference!.differences[0]!.actual, '6');
  assert.ok(compiled.pending.some(p => p.code === 'reference-mismatch'));
  const [template] = String(compiled.files.get(PACK_FILES.lore)).split('\n').filter(Boolean).map(line => JSON.parse(line) as LoreRecord);
  assert.ok(template);
  const failed = '<% throw new Error("bad") %>';
  const entry = (id: string, original: string, text = '5', invalid = false): ReferenceCaseInput => ({
    original, source: text, includes: [],
    record: { ...template, id, text, body: invalid ? [{ out: { host: ['missing'] } }] : null },
  });
  const cases = [entry('a', '5'), entry('b', '6'), entry('c', failed), entry('d', '5', '', true),
    entry('e', failed, '', true), entry('f', '{{unresolved}}')];
  const input = { framework: false, book: '', lore: cases.map(c => c.record),
    scenarios: buildReferenceScenarios({ trees: [{}], globals: {}, symbols: [{}], framework: false, bodies: [] }) };
  const all = new Map(cases.map(c => [c.record.id, c]));
  const report = await compareWithReference(cases, all, input);
  assert.equal(report.error, null);
  const byId = new Map(report.results.map(r => [r.id, r.status]));
  assert.deepEqual(cases.map(c => byId.get(c.record.id)), ['equal', 'different', 'source_error', 'target_error', 'both_error', 'uncovered']);
  assert.deepEqual([report.same, report.differences.length, report.originalFailed, report.targetFailed, report.bothFailed, report.untested], [1, 1, 1, 1, 1, 1]);
  const none = await compareWithReference(cases, all, { ...input, scenarios: [] });
  assert.deepEqual([none.same, none.compared, none.noSample], [0, 0, cases.length]);
});

test('同名路径按体系和作用域追踪，关闭条目、原文区间与来自按钮的实际读写可查', async () => {
  const file = card({
    description: '{{getvar::值}} {{getglobalvar::值}} {{xbgetvar::值}} {{get_message_variable::stat_data.值}}',
    creator_notes: '仅在备注可见', alternate_greetings: ['架子上多了一只杯子。'],
    character_book: book(['备用', '停用的暗号', false]),
    first_mes: '门开了。<button id="browser">翻面</button>',
    extensions: { tavern_helper: { scripts: [{ type: 'script', name: '开关', id: 'flip', enabled: true,
      content: `const name = ['点','亮'].join(''); eventOn(getButtonEvent(name), async () => {
        await insertOrAssignVariables({ 灯: 1 }, {type:'chat'});
      });` }] } },
  });
  const read = readCard(file);
  const sources = buildSourceIndex(read);
  const closed = sources.find(s => s.kind === 'lore' && s.title === '备用')!;
  assert.equal(closed.enabled, false);
  assert.equal(readSource(sources, closed.id).text, '停用的暗号');
  assert.ok(sources.some(s => s.kind === 'notes' && s.text === '仅在备注可见'));
  const graph = buildDependencyGraph(read, sources);
  const nodes = graph.nodes.filter(n => n.path?.join('.') === '值');
  const expected = ['native:chat', 'native:global', 'xiaobaix:state', 'mvu:state'];
  for (const key of expected) assert.ok(nodes.some(n => n.system + ':' + n.scope === key), key);
  assert.equal(new Set(nodes.map(n => n.id)).size, nodes.length);
  const traced = traceDependency(graph, 'opening:o1');
  assert.ok(traced.nodes.some(n => n.kind === 'button'));
  const pack = await compileCard(read);
  for (const opening of ['o1', 'o2']) {
    const button = pack.coverage.find(p => p.opening === opening && p.button === '点亮');
    assert.equal(button?.status, 'equal', JSON.stringify(pack.coverage));
    assert.ok(pack.traces.some(t => t.opening === opening && t.phase === 'button' && t.trace.some(e => e.kind === 'write')));
  }
  assert.ok(pack.coverage.some(p => p.button === 'browser' && p.phase === 'page' && p.status === 'uncovered'));
  const observed = buildDependencyGraph(read, sources, pack.traces);
  assert.ok(observed.edges.some(e => e.kind === 'write' && e.evidence === 'observation' && e.caseId?.includes('点亮')));
});

test('CLI 全来源检索、跨进程续读、依赖、改稿定位复查与增量产物一致', async () => {
  const dir = tempDir('review');
  const notes = '甲'.repeat(260050) + '尾部独有线索';
  const fixture = { first_mes: '{{setvar::counter::7}}' };
  const file = card({ ...fixture, creator_notes: notes }, dir);
  const list = await cli('sources', file, '--query', '尾部独有线索');
  const hit = list.hits.find((v: any) => list.sources.some((s: any) => s.id === v.id && s.kind === 'notes'));
  assert.equal(hit.start, 260050);
  const ledger = path.join(dir, 'work.json');
  const first = await cli('source', file, '--id', hit.id, '--ledger', ledger, '--limit', '260001');
  const second = await cli('show', file, '--id', hit.id, '--ledger', ledger, '--offset', String(first.next));
  assert.ok(first.text + second.text === notes);
  assert.equal(second.next, null);
  assert.equal((await cli('trace', file, '--id', hit.id)).nodes.some((n: any) => n.id === hit.id), true);
  const update = json(dir, 'change', { read: [{ id: 'opening:o1' }], questions: ['版本待核'],
    annotations: [{ id: 'claim', kind: 'fact', sources: [hit.id], text: '末尾有记录' }],
    cases: [{ id: 'predict', sources: [hit.id], phase: 'open', expected: { counter: 7 } },
      { id: 'empty', sources: [hit.id], expected: {} }] });
  const prior = await cli('review', file, '--ledger', ledger, '--update', update, '--verify');
  assert.equal(prior.coverage[hit.id].complete, true);
  assert.equal(prior.cases[0].result.status, 'equal');
  assert.equal(prior.cases[1].result.status, 'uncovered');
  assert.equal(prior.progress.engineVerified, 1);
  card({ ...fixture, creator_notes: notes.replace('独有', '变更') }, dir);
  const revised = await cli('review', file, '--ledger', ledger);
  assert.equal(revised.coverage[hit.id].stale, true);
  assert.equal(revised.annotations[0].stale, true);
  assert.ok(revised.staleCases.includes('predict'));
  assert.equal(revised.coverage['opening:o1'].complete, true);
  assert.deepEqual(revised.questions, ['版本待核']);
  const definition = { id: 'new', initial: { x: 2 }, actions: [{ id: 'step', title: '前进', set: { x: 'state.x + 1' } }] };
  const artifact = await compileMechanism(definition);
  const res = await cli('increment', json(dir, 'new', definition), '--out', path.join(dir, 'out'));
  assert.deepEqual(res.artifact, JSON.parse(JSON.stringify(artifact)));
  assert.deepEqual(JSON.parse(readFileSync(res.file, 'utf8')), res.artifact);
  const sourceFile = json(dir, 'mechanism', definition);
  const compiled = await cli('evolve', sourceFile, '--out', dir);
  assert.notEqual(compiled.file, sourceFile);
  assert.deepEqual(JSON.parse(readFileSync(sourceFile, 'utf8')), definition);
  assert.deepEqual(JSON.parse(readFileSync(compiled.file, 'utf8')), res.artifact);
});

test('四基准分别执行同一提交，完整原件、补编、切片、隔离入库及轨迹均可复核', async () => {
  const write = (n: number) => "eventOn(tavern_events.MESSAGE_RECEIVED, () => replaceVariables({ meter: " + n + " }, {type:'chat'}));";
  const source = readCard(card({ extensions: { tavern_helper: { scripts: [
    { type: 'script', id: 's1', name: 'summary', enabled: true, content: write(5) },
  ] } } }));
  const refs = buildSourceIndex(source);
  const ledger = mergeReview(refs, buildDependencyGraph(source, refs), undefined,
    { cases: [{ id: 'observe', phase: 'commit', expected: { meter: 8 }, seed: 'same', now: 340 }] });
  const pack = await compileCard(source, { ledger, overlay: { spec: 'paradise-overlay/v1', scripts: { s1: { code: write(8) } } } });
  const dir = writePack(pack, tempDir('compare'));
  const gate = checkPack(dir);
  assert.deepEqual(gate.problems, []);
  assert.equal(source.scripts[0]!.content, write(5));
  const test = readReview(path.join(dir, PACK_FILES.review))!.cases[0]!;
  assert.deepEqual(test.runs!.map(v => v.baseline), ['rawOriginal', 'overlaid', 'slicedOrNative', 'installed']);
  assert.deepEqual(test.runs!.map(v => (v.observations.at(-1)!.value as { state: { meter: number } }).state.meter), [5, 8, 8, 8]);
  assert.deepEqual(test.comparisons!.map(c => c.status), ['different', 'equal', 'equal']);
  assert.equal(test.result!.runId, test.runs!.at(-1)!.id);
  assert.equal(test.runs!.every(v => v.sourceHashes?.['script:s1'] === refs.find(r => r.id === 'script:s1')!.hash), true);
  assert.equal(test.runs!.every(v => !!v.sourceHashes?.['opening:o1']), true);
  assert.equal(gate.review!.engineVerified, 1);
  const reader = new TraceReader(pack.tracePath!);
  let n = 0, count = 0;
  for (const row of readTraces(pack.tracePath!)) {
    assert.deepEqual(reader.read({ record: n++ }), row);
    count += row.trace.length;
  }
  assert.ok(count > 0);
  assert.deepEqual(gate.traceFile, { file: PACK_FILES.traces, records: n, events: count });
  assert.equal(hashFile(pack.tracePath!), JSON.parse(String(pack.files.get(PACK_FILES.integrity))).files[PACK_FILES.traces]);
});

test('声明不能授予执行身份，失效按来源传播，改审读不改玩法，同目录保留两份可重开快照', async () => {
  const source = readCard(card({ creator_notes: 'N', first_mes: '{{setvar::v::1}}' }));
  const refs = buildSourceIndex(source);
  const graph = buildDependencyGraph(source, refs);
  const notes = refs.find(r => r.kind === 'notes')!.id;
  const one = 'opening:o1';
  const initial = mergeReview(refs, graph, undefined, {
    annotations: [{ id: 'a', kind: 'fact', text: 'N', sources: [notes] },
      { id: 'b', kind: 'design', text: 'M', sources: ['a'], cases: ['u'], mechanisms: ['m'] }],
    cases: [{ id: 'u', sources: [notes], phase: 'open', expected: { v: 1 }, result: { status: 'equal' } },
      { id: 'v', sources: [one], phase: 'open', expected: { v: 1 } }],
  });
  assert.equal(initial.progress.verified, 0);
  assert.equal(initial.cases[0]!.declared?.origin, 'declared');
  assert.throws(() => mergeReview(refs, graph, undefined, { cases: [{ id: 'f', result: { status: 'equal', origin: 'engine' } }] }));
  const overlay = { spec: 'paradise-overlay/v1' as const, mechanisms: [{ id: 'm', initial: { x: 3 } }] };
  const a = await compileCard(source, { id: 'snapshots', overlay, ledger: initial });
  const dir = tempDir('snapshots');
  const first = writePack(a, dir);
  const secondLedger = mergeReview(refs, graph, a.review, { read: [{ id: one }],
    subjective: [{ by: 'reviewer', caseId: 'v', text: '1' }] });
  const b = await compileCard(source, { id: 'snapshots', overlay, ledger: secondLedger });
  const second = writePack(b, dir);
  assert.equal(a.manifest.version, b.manifest.version);
  assert.notEqual(a.manifest.reviewVersion, b.manifest.reviewVersion);
  assert.notEqual(first, second);
  assert.equal(checkPack(first).review!.read, 0);
  assert.equal(checkPack(second).review!.read, 1);
  assert.equal(checkPack(second).review!.subjective, 1);
  assert.equal(b.manifest.capabilityIndex!.sourceCount, refs.length);
  assert.equal(b.manifest.capabilityIndex!.sources, undefined);
  const revised = mergeReview(refs.map(row => row.id === notes ? { ...row, hash: 'changed' } : row), graph, b.review);
  assert.deepEqual(revised.staleCases, ['u']);
  assert.equal(revised.progress.engineVerified, 1);
  assert.equal(revised.annotations[1]!.stale, true);
  assert.ok(revised.cases[0]!.runs!.every(v => v.stale));
  assert.equal(revised.cases[1]!.result!.status, 'equal');
  const edited = structuredClone(b.review);
  edited.cases[1]!.expected = { v: 9 };
  assert.deepEqual(mergeReview(refs, graph, edited).staleCases, ['v']);
  const tampered = structuredClone(b.review);
  tampered.cases[0]!.runs!.at(-1)!.observations.at(-1)!.value = { state: { v: 4 } };
  assert.equal(mergeReview(refs, graph, tampered).progress.engineVerified, 1);
});

test('初值相同和不同的跨体系读写，四个环境都保留作用域与每次判定的状态', async () => {
  for (const x of [55, 0]) {
    const source = readCard(card({
      character_book: book(['[InitVar]', JSON.stringify({ x }), false]),
      extensions: { 'lwb-state3': { definition: { format: 1, initial: { x: 0 }, actions: [
        { id: 'increment', effects: [{ path: 'x', value: 1 }] },
        { id: 'take', effects: [{ path: 'sample', value: { get: 'x' } }] },
      ] } } },
    }));
    const refs = buildSourceIndex(source);
    const ledger = mergeReview(refs, buildDependencyGraph(source, refs), undefined, { cases: [{
      id: 'scope', expected: { x }, steps: ['take', 'increment', 'take'].map(action => ({ phase: 'check', action })),
    }] });
    const pack = await compileCard(source, { ledger });
    try {
      assert.deepEqual(pack.pending, []);
      assert.equal(pack.review.progress.engineVerified, 1);
      const runs = pack.review.cases[0]!.runs!;
      assert.equal(runs.length, 4);
      for (const run of runs) {
        const checks = run.observations.filter(v => v.phase === 'check').map(v => {
          const row = v.value as { state: { x: number }; stores: { xiaobaix: { state: { x: number; sample: number } } } };
          return [row.state.x, row.stores.xiaobaix.state.x, row.stores.xiaobaix.state.sample];
        });
        assert.deepEqual(checks, [[x, 0, 0], [x, 1, 0], [x, 1, 1]], run.baseline);
      }
    } finally { pack.dispose?.(); }
  }
});

test('原件观察不继承补编后的世界书、角色段和开场', async () => {
  const source = readCard(card({ first_mes: 'source-start', description: 'source-section', character_book: book(['T', 'source-entry']) }));
  const refs = buildSourceIndex(source);
  const ledger = mergeReview(refs, buildDependencyGraph(source, refs), undefined, { cases: [{ id: 'words', phase: 'prepare' }] });
  const pack = await compileCard(source, { ledger, overlay: {
    spec: 'paradise-overlay/v1', entries: { T: { text: 'patch-entry' } },
    sections: { description: { text: 'patch-section' } }, openings: { o1: { text: 'patch-start' } },
  } });
  try {
    const test = pack.review.cases[0]!;
    assert.deepEqual(test.comparisons?.map(row => row.status), ['different', 'equal', 'equal']);
    const values = test.runs!.map(run => JSON.stringify(run.observations));
    for (const part of ['entry', 'section', 'start']) {
      assert.ok(values[0]!.includes('source-' + part), part);
      for (const text of values.slice(1)) assert.ok(text.includes('patch-' + part), part);
    }
    assert.equal(test.result?.status, 'uncovered');
    assert.equal(pack.review.progress.engineVerified, 0);
  } finally { pack.dispose?.(); }
});

test('跨机制前向引用不受顺序影响，编译失败的目标不能兑现预登记引用', async () => {
  const owner: MechanismDefinition = {
    id: 'owner', actions: [{ id: 'go', title: 'G', memberId: 'move', set: { v: '1' } }],
    scripts: [{ id: 'worker', memberId: 'work', code: 'const run = 1;', phases: ['commit'] }],
  };
  const consumer: MechanismDefinition = {
    id: 'consumer', views: [{ id: 'view', title: 'V', actions: ['go'] }],
    schedules: [{ key: 'schedule', action: 'go', due: 0 }],
    tasks: [{ id: 'task', title: 'T', program: 'worker', action: 'go', phases: ['commit'], note: '' }],
  };
  for (const mechanisms of [[owner, consumer], [consumer, owner]]) {
    const { pack, gate } = await buildFrom([card({})], 'forward', { spec: 'paradise-overlay/v1', mechanisms });
    assert.deepEqual(pack.pending, []);
    assert.deepEqual(gate.problems, []);
    for (const [file, member] of [[PACK_FILES.actions, 'move'], [PACK_FILES.programs, 'work']] as const) {
      const [item] = JSON.parse(String(pack.files.get(file)));
      assert.deepEqual([item.mechanismId, item.memberId], ['owner', member]);
    }
  }
  const bad = await compileCard(readCard(card({})), { overlay: { spec: 'paradise-overlay/v1', mechanisms: [
    consumer, { ...owner, dependsOn: ['action:missing'] },
  ] } });
  for (const where of ['views.view.actions[0]', 'tasks.task.program', 'tasks.task.action', 'schedules.schedule.action'])
    assert.ok(bad.pending.some(p => p.code === 'reference' && p.resolve === 'mechanisms[0].' + where), where);
  bad.dispose?.();
});

test('准备、判定、提交与重复操作同轨，拒绝越界参数、空预测及缺失引用', async () => {
  const mechanism: MechanismDefinition = {
    id: 'ledger', initial: { a: 2, b: 0 },
    rules: [{ title: 'pre', kind: 'trigger', phase: 'prepare', set: { a: 'state.a + 5' } }],
    actions: [{ id: 'copy', title: 'C', parameters: { type: 'object', properties: { n: { type: 'number', maximum: 2 } } },
      set: { b: 'state.b + prepared.a + before.a' } }],
    cases: [{ id: 'copy-once', expected: { b: 9 }, steps: [
      { phase: 'check', action: 'copy', opId: '1' }, { phase: 'check', action: 'copy', opId: '1' }, { phase: 'commit' },
    ] }, { id: 'bad', action: 'copy', params: { n: 3 }, expected: { b: 9 } }, { id: 'void', expected: {} }],
  };
  const { pack, gate } = await buildFrom([card({})], 'review-check', { spec: 'paradise-overlay/v1', mechanisms: [mechanism] });
  assert.deepEqual(gate.problems, []);
  assert.deepEqual(pack.review.cases.map(c => c.result?.status), ['equal', 'target_error', 'uncovered']);
  assert.equal(pack.review.progress.engineVerified, 1);
  assert.doesNotMatch(String(pack.files.get(PACK_FILES.mechanisms)), /copy-once|observations|runId/);
  const broken = await compileCard(readCard(card({})), { overlay: { spec: 'paradise-overlay/v1', mechanisms: [{
    id: 'broken', views: [{ id: 'v', title: 'V', actions: ['missing'] }], schedules: [{ key: 's', due: 3, action: 'missing' }],
    tasks: [{ id: 't', title: 'T', phases: ['commit'], action: 'missing', program: 'absent', note: '' }],
  }] } });
  for (const where of ['views.v.actions[0]', 'tasks.t.program', 'tasks.t.action', 'schedules.s.action'])
    assert.ok(broken.pending.some(p => p.code === 'reference' && p.resolve === 'mechanisms[0].' + where), where);
  broken.dispose?.();
});

// A scripted reader provides the evidence and designs here. The oracle only sees the
// resulting behavior. This exercises the review protocol, not a real model's judgment.
async function reviewAnonymous(file: string) {
  const source = readCard(file);
  const refs = buildSourceIndex(source);
  const episode = refs.find(r => r.kind === 'description')!;
  const text = readSource(refs, episode.id).text;
  const examples = [...text.matchAll(/「([^」]+)」\s*→\s*「([^」]+)」/g)];
  assert.equal(examples.length, 2);
  // Infer from outcomes after a second observation, independent of nouns and filenames.
  const counts = examples.map(m => m[2]!.split('、').length);
  assert.ok(counts.every(n => n === counts[0]));
  const unique = counts[0] === 1;
  const mechanism: MechanismDefinition = unique ? {
    id: 'reconstruct', initial: { possible: 2, checked: false },
    actions: [{ id: 'read', title: '交叉核对', set: { possible: 'params.agree ? 1 : state.possible', checked: 'params.agree' } }],
  } : {
    id: 'voices', initial: { possible: 2, readings: 0 },
    actions: [{ id: 'read', title: '重读', set: { readings: 'state.readings + 1' } }],
  };
  const evidence = [episode.id];
  mechanism.cases = [{ id: 'reread', sources: evidence, action: 'read', params: { agree: true }, variant: { agree: false },
    expected: unique ? { possible: 1, checked: true } : { possible: 2, readings: 1 },
    ...(unique ? { changed: ['possible', 'checked'] } : { unchanged: ['possible'] }) }];
  const ledger = mergeReview(refs, buildDependencyGraph(source, refs), undefined, {
    read: [{ id: episode.id }], annotations: [
      { id: 'examples', kind: 'fact', text, sources: evidence },
      { id: 'intent', kind: 'inference', text: unique ? '能排除一方' : '两种读法并存', sources: ['examples'] },
      { id: 'addition', kind: 'design', text: mechanism.actions![0]!.title, sources: ['intent'], cases: ['reread'] },
    ],
  });
  const pack = await compileCard(source, { ledger, overlay: { spec: 'paradise-overlay/v1', mechanisms: [mechanism] } });
  assert.deepEqual(pack.pending, []);
  const result = pack.review.cases.find(c => c.id === 'reread')!.result!;
  assert.equal(result.status, 'equal', JSON.stringify(result.errors));
  const runs = pack.review.cases.find(c => c.id === 'reread')!.runs!;
  assert.equal(runs.length, 6);
  assert.deepEqual(pack.review.progress.baselines, { rawOriginal: 1, overlaid: 1, slicedOrNative: 1, installed: 1 });
  assert.match(runs[4]!.environment, /variant/);
  assert.match(runs[5]!.environment, /withdraw/);
  assert.deepEqual((runs[5]!.observations.at(-1)!.value as { state: unknown }).state, {});
  pack.dispose?.();
  return { actual: result.actual, baseline: result.baseline, notes: pack.review.annotations.slice(1).map(n => n.text) };
}

test('纯文字盲对照，同题材同用词，交换顺序和改名后仍分别排除解释或保留歧义', async () => {
  const pairs = [];
  for (const [name, object, one, two] of [['未寄出的信', '信封', '代笔', '亲笔'], ['卷', '纸片', '甲', '乙']]) {
    const observe = (both: boolean) => card({ name, first_mes: '又见到了它。',
      description: `同样的${object}，换过两次拿法。初看与再看，先后记下：
        「${one}、${two}」→「${one}${both ? '、' + two : ''}」
        「${two}、${one}」→「${two}${both ? '、' + one : ''}」` });
    const inputs = [observe(false), observe(true)];
    if (pairs.length) inputs.reverse();
    const observations = [];
    for (const anonymous of inputs) observations.push(await reviewAnonymous(anonymous));
    if (pairs.length) observations.reverse();
    const [closed, open] = observations;
    assert.deepEqual(closed.actual, { possible: 1, checked: true });
    assert.deepEqual(closed.baseline, { possible: 2, checked: false });
    assert.deepEqual(open.actual, { possible: 2, readings: 1 });
    assert.deepEqual(open.baseline, { possible: 2, readings: 1 });
    assert.notDeepEqual(closed.notes, open.notes);
    pairs.push(observations);
  }
  assert.deepEqual(pairs[0], pairs[1]);
});
