// Standalone before/after probe. No changes to dist, player data or test discovery.
// JSONL: a mismatch is a finding, an unexpected exception is a probe error.
// Use --strict after repairs to also exit nonzero on any remaining mismatch.
import { spawnSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (import.meta.main) {
  const { build } = await import('esbuild');
  const { inlineForNode } = await import('./inline.mjs');
  const project = fileURLToPath(new URL('../', import.meta.url));
  const version = JSON.parse(readFileSync(join(project, 'package.json'))).version;
  const root = mkdtempSync(join(tmpdir(), 'pt-counter-'));
  try {
    // Same source, runner and CLI in one isolated build even when dist is stale.
    const imports = {
      'core/engine': 'ParadiseEngine', 'server/app-api': 'AppDesk', 'core/world-sim': 'WorldSim',
      'core/backstage': 'taskList', 'server/jobs': 'CompileDesk',
      'transpiler/card-reader': 'readCard', 'transpiler/compile': 'compileCard, writePack',
      'transpiler/dependency': 'buildDependencyGraph', 'transpiler/source-index': 'buildSourceIndex',
      'transpiler/review': 'mergeReview, writeReview, readReview',
    };
    const entry = Object.entries(imports).map(([file, names]) => 'import {' + names + '} from "./src/' + file + '";');
    entry.push('import { run } from ' + JSON.stringify(import.meta.url) + ';',
      'await run({' + Object.values(imports).join(',') + '});');
    const options = {
      absWorkingDir: project, bundle: true, platform: 'node', format: 'esm', target: 'node24',
      plugins: [inlineForNode], loader: { '.md': 'text' }, define: { __VERSION__: JSON.stringify(version) },
      banner: { js: "import { createRequire as create } from 'node:module'; const require = create(import.meta.url);" },
      outExtension: { '.js': '.mjs' }, outdir: root,
    };
    // Resolve this script as a separate module so its launcher is never bundled into itself.
    await build({ ...options, external: [import.meta.url],
      entryPoints: { 'program-runner': 'src/sandbox/runner.ts', 'transpile': 'src/transpiler/cli.ts' },
      stdin: { contents: entry.join('\n'), resolveDir: project, sourcefile: 'probe.mjs' } });
    const env = Object.fromEntries(Object.keys(process.env).filter(k => /^(SystemRoot|WINDIR|PATH|ComSpec|PATHEXT)$/i.test(k))
      .map(k => [k, process.env[k]]));
    const data = join(root, 'data');
    Object.assign(env, { HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root, TMP: root, TEMP: root, TMPDIR: root,
      PARADISE_DATA_DIR: data, PLUGIN_DATA: data, PARADISE_DOWNLOADS: join(root, 'downloads') });
    const child = spawnSync(process.execPath, [join(root, 'stdin.mjs'), ...process.argv.slice(2)], {
      env, cwd: root, windowsHide: true, stdio: ['ignore', 'inherit', 'inherit'],
    });
    if (child.error) throw child.error;
    process.exitCode = child.status ?? 1;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export async function run({ ParadiseEngine, AppDesk, WorldSim, taskList, CompileDesk, readCard, compileCard,
  writePack, buildDependencyGraph, buildSourceIndex, mergeReview, writeReview, readReview }) {
  const totals = { matched: 0, mismatch: 0, error: 0 };
  const log = data => console.log(JSON.stringify(data));
  const selected = process.argv.slice(2).filter(arg => !arg.startsWith('--'));
  const groups = new Set();
  let engine;
  const check = (id, actual, expected, evidence) => {
    const status = isDeepStrictEqual(actual, expected) ? 'matched' : 'mismatch';
    totals[status]++;
    log({ id, status, actual, expected, evidence });
  };
  async function probe(id, fn) {
    const group = id.split('.')[0];
    if (selected.length && !selected.includes(group)) return;
    groups.add(group);
    const data = resolve(id);
    engine = new ParadiseEngine(data);
    const restart = async story => {
      const id = story.id;
      await engine.shutdown();
      engine = new ParadiseEngine(data);
      return engine.story(id);
    };
    try { await fn(restart); }
    catch (error) {
      totals.error++;
      log({ id, status: 'error', message: error.message.replaceAll(process.cwd(), '<tmp>') });
    } finally { await engine.shutdown(); }
  }
  const source = (id, patch = {}) => {
    const file = resolve(id + '.json');
    writeFileSync(file, JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0',
      data: { name: 'P', description: 'D', first_mes: 'A', ...patch } }));
    return file;
  };
  const overlay = (...mechanisms) => ({ spec: 'paradise-overlay/v1', mechanisms });
  const action = (id, set, extra) => ({ id, title: id, set, ...extra });
  const rule = (title, set, phase = 'commit', when) => ({ kind: 'trigger', title, phase, when, set });
  const compile = async (id, patch, options) => compileCard(readCard(source(id, patch)), { id, ...options });
  const install = pack => {
    const { report } = engine.packs.install(writePack(pack, resolve('packs')));
    if (!report.ok) throw Error(JSON.stringify(report.problems));
    return pack.manifest;
  };
  const open = async (packId, version) => engine.story((await engine.createStory({ packId, version, user: 'U' })).id);
  const start = async (id, initial, definition = {}, patch = {}) => {
    const pack = await compile(id, patch, { overlay: overlay({ id, initial, ...definition }) });
    install(pack);
    return { story: await open(id), pack };
  };
  const state = story => story.state(story.head);
  async function begin(story, worldTime) {
    const { token } = engine.stage(story, { action: 'B' });
    const { ctx, text, pages } = await engine.begin({ token, worldTime });
    let packet = text;
    for (let i = 2; i <= pages; i++) packet += engine.more(token, i).text;
    return { token, ctx, packet };
  }
  const commit = ({ token, ctx }) => engine.commit({ token, ctx, prose: 'C' });
  const act = (story, action, opId, params) => engine.check({ story: story.id, action, opId, params });
  // These AppApi operations only depend on the engine; no host or transport is attached.
  const app = async (op, args) => {
    const result = await new AppDesk(engine, new CompileDesk(engine, resolve('transpile.mjs'))).call(op, args);
    if (!result.ok) throw Error(result.error);
    if (result.parts) throw Error('Unexpected segmented fixture: ' + op);
    return result.data;
  };
  let policy;
  const enable = async (story, on) => {
    try {
      const value = await app('liveEvolution.set', { story: story.id, value: on ? 'on' : 'off' });
      if (value.effective !== on) throw Error('liveEvolution.set effective mismatch');
      policy = 'liveEvolution.set';
    } catch (error) {
      if (!error.message.includes('没有 liveEvolution.set 这项操作')) throw error;
      if (!policy) log({ id: 'policy', status: 'unavailable', detail: 'liveEvolution.set' });
      policy = 'unavailable';
    }
  };
  const evolve = async (turn, definition, opId) => {
    const result = await engine.evolve({ turnToken: turn.token, definition, opId });
    if (!result.ok) throw Error(JSON.stringify(result.errors ?? result));
    return result;
  };

  await probe('publish.jobs', async restart => {
    const file = source('publish');
    const desk = new CompileDesk(engine, resolve('transpile.mjs'));
    const job = async key => {
      const result = await desk.finished(key);
      if (!result.pack) throw Error(result.error || JSON.stringify(result.pending));
      return result;
    };
    try {
      const first = await job(desk.start(file, { id: 'publish' }));
      const before = first.review.read;
      const card = readCard(file);
      const refs = buildSourceIndex(card);
      const ledger = first.handoff.review;
      writeReview(ledger, mergeReview(refs, buildDependencyGraph(card, refs), readReview(ledger),
        { read: refs.map(({ id, hash }) => ({ id, hash })) }));
      writeFileSync(first.handoff.overlay, JSON.stringify(overlay({ id: 'next', initial: { y: 0 }, actions: [action('added', { y: '1' })] })));
      const next = await job(desk.start('job:' + first.id));
      const old = engine.story((await app('story.create', { packId: first.pack.id, version: first.pack.version, user: 'U' })).id);
      const current = await open(next.pack.id);
      const has = s => engine.packOf(s).pack.actions.some(a => a.id === 'added');
      check('publish.snapshots', [before, desk.job(first.id).review.read, next.review.read, has(old), has(current)],
        [0, 0, refs.length, false, true], { total: refs.length, sameVersion: first.pack.version === next.pack.version });
      const oldPack = desk.job(first.id).pack;
      const stale = engine.story((await app('story.create', { packId: oldPack.id, version: oldPack.version, user: 'U' })).id);
      const latest = engine.story((await app('story.create', { packId: next.pack.id, user: 'U' })).id);
      check('publish.version', [has(stale), has(latest), has(current)], [false, true, true],
        { oldJobClaimsAllRead: desk.job(first.id).review.read === refs.length });
      if (has(current)) {
        const turn = await begin(current);
        await act(current, 'added', 'one');
        await commit(turn);
        check('publish.firstAction', state(await restart(current)).y, 1);
      }
    } finally { await desk.close(); }
  });

  for (const x of [55, 0]) await probe('variables.x' + x, async restart => {
    const { story } = await start('mixed' + x, {}, {}, {
      character_book: { name: 'L', entries: [{ id: 0, comment: '[InitVar]', content: JSON.stringify({ x }),
        enabled: false, keys: [], constant: true, insertion_order: 1, extensions: {} }] },
      extensions: { 'lwb-state3': { definition: { format: 1, initial: { x: 0 }, actions: [
        { id: 'inc', effects: [{ path: 'x', value: 1 }] },
        { id: 'sample', effects: [{ path: 'xb', value: { get: 'x' } }] },
      ] } } },
    });
    const xbOf = s => s.scriptSnapshot(s.head).store.stores?.xiaobaix?.state?.xb ?? null;
    const before = state(story).x;
    await act(story, 'sample', 'read');
    const xb = xbOf(story);
    await act(story, 'inc', 'write');
    const again = await restart(story);
    await act(again, 'sample', 'read2');
    check('variables.x' + x, [before, xb, state(again).x, xbOf(again), state(again).xb ?? null], [x, 0, x, 1, null]);
  });
  await probe('variables.alias', async restart => {
    const { story } = await start('alias', { x: 55 }, {
      mappings: [{ from: ['linked'], to: ['x'] }], actions: [action('change', { linked: 'state.x + 1' })],
    });
    const turn = await begin(story);
    await act(story, 'change', 'map');
    await commit(turn);
    const saved = state(await restart(story));
    check('variables.alias', [saved.x, saved.linked], [56, 56]);
  });


  await probe('audit.evidence', async () => {
    const card = readCard(source('audit'));
    const refs = buildSourceIndex(card);
    const graph = buildDependencyGraph(card, refs);
    const read = refs.map(({ id, hash }) => ({ id, hash }));
    for (const [name, link, test] of [
      ['self', { sources: [refs[0].id], cases: ['c'] }, { id: 'c', result: { status: 'equal' } }],
      ['missingSource', { sources: ['unknown'], cases: ['c'] }, { id: 'c', sources: ['unknown'], result: { status: 'equal' } }],
      ['missingCase', { sources: [refs[0].id], cases: ['absent'] }, { id: 'c', result: { status: 'equal' } }],
    ]) {
      const patch = { read, annotations: [{ id: 'd', kind: 'design', text: 'D', ...link }], cases: [test] };
      try {
        const { progress } = mergeReview(refs, graph, undefined, patch);
        check('audit.' + name, [progress.verified, progress.status === 'complete'], [0, false], progress.phase);
      } catch (e) {
        if (!/unknown|absent|result|来源|用例|自报/.test(e.message)) throw e;
        check('audit.' + name, true, true, 'rejected');
      }
    }
  });
  await probe('audit.prepare', async () => {
    const { pack, story } = await start('prepare', { x: 0, y: 0 }, {
      rules: [rule('prepare', { x: '7' }, 'prepare')], actions: [action('copy', { y: 'state.x' })],
      cases: [{ id: 'empty', expected: {} }, { id: 'skip', action: 'copy', expected: { y: 0 } },
        { id: 'real', action: 'copy', expected: { y: 7 } }],
    });
    const results = Object.fromEntries(pack.review.cases.map(c => [c.id, c.result]));
    check('audit.empty', results.empty?.status === 'equal', false);
    const turn = await begin(story);
    const prepared = story.waiting().draft.tree.x;
    await act(story, 'copy', 'c');
    await commit(turn);
    check('audit.prepare', [prepared, state(story).y, results.skip?.status === 'equal', results.real?.status, results.real?.actual?.y],
      [7, 7, false, 'equal', 7], { skip: results.skip?.actual?.y });
  });

  const assignment = value => "eventOn(tavern_events.MESSAGE_RECEIVED, () => replaceVariables({ x: " + value + " }, {type:'chat'}));";
  function helper(name, content) {
    return { extensions: { tavern_helper: { scripts: [{ type: 'script', name, id: 's1', enabled: true, content }] } } };
  }
  await probe('audit.script', async () => {
    const raw = helper('write', assignment(5));
    const run = async pack => {
      install(pack);
      const story = await open(pack.manifest.id);
      await commit(await begin(story));
      return state(story).x;
    };
    const original = await run(await compile('raw', raw));
    const changed = await compile('patched', raw, { overlay: { ...overlay(), scripts: { s1: { code: assignment(8) } } } });
    const actual = await run(changed);
    const commits = changed.coverage.filter(c => c.phase === 'commit');
    check('audit.script', [original, actual, commits.some(c => c.status === 'different')], [5, 8, true],
      { equalCommits: commits.filter(c => c.status === 'equal').length });
  });
  await probe('audit.title', async () => {
    const mixed = assignment(5) + "eventOn(getButtonEvent('summary'), async () => { const summary = await generateRaw({user_input:'summary'}); if (summary) await setChatMessages([]); });";
    const values = [];
    for (const title of ['control', 'summary']) {
      const pack = await compile(title, helper(title, mixed));
      install(pack);
      const story = await open(title);
      await commit(await begin(story));
      values.push(state(story).x);
    }
    check('audit.title', values, [5, 5]);
  });
  await probe('audit.observer', async () => {
    const mixed = assignment(5) + "eventOn(tavern_events.MESSAGE_RECEIVED, () => { new MutationObserver(() => {document.body.dataset.changed='1'}).observe(document.body, {childList:true}); });";
    const pack = await compile('observer', helper('watch', mixed));
    if (pack.pending.length) {
      check('audit.observer', 'pending', 'committed', pack.pending.map(p => p.code));
      return;
    }
    install(pack);
    const story = await open('observer');
    try {
      await commit(await begin(story));
      check('audit.observer', state(story).x, 5, 'commit');
    } catch (error) {
      if (!/MutationObserver|document/.test(error.message)) throw error;
      check('audit.observer', 'commit-error', 'committed', { pending: pack.pending.length, observer: /MutationObserver/.test(error.message) });
    }
  });

  for (const [name, reference] of Object.entries({
    view: { views: [{ id: 'v', title: 'v', actions: ['absent'] }] },
    task: { tasks: [{ id: 't', title: 't', program: 'absent', note: '', phases: ['commit'] }] },
    schedule: { schedules: [{ key: 'k', due: 1, action: 'absent' }] },
  })) await probe('members.' + name, async () => {
    const definition = { id: 'broken', ...reference };
    const pack = await compile('broken-' + name, {}, { overlay: overlay(definition) });
    const { story } = await start('runtime-' + name, {});
    await enable(story, true);
    const turn = await begin(story);
    const trial = await engine.evolve({ turnToken: turn.token, opId: name, definition, dryRun: true });
    const hasRef = rows => rows?.some(v => v.code === 'reference' || /absent/.test(v.message));
    check('members.' + name, [hasRef(pack.pending), !trial.ok && hasRef(trial.errors)], [true, true],
      { full: pack.pending.map(v => v.resolve), trial: trial.errors?.map(v => v.where) ?? [] });
  });

  await probe('members.button', async () => {
    const { story, pack } = await start('button', { n: 0 }, {
      scripts: [{ id: 'click', buttons: ['go'], phases: ['button'],
        code: "eventOn(getButtonEvent('go'), () => updateVariablesWith(v => {v.n += 1; return v}, {type:'chat'}));" }],
      rules: [rule('double', { n: 'state.n * 2' }, 'button')],
      cases: [{ id: 'button', phase: 'button', event: 'go', expected: { n: 2 } }],
    });
    const result = pack.review.cases[0].result;
    await engine.press(story, 'go');
    check('members.button', [result?.actual?.n, state(story).n], [2, 2], result?.status);
  });
  await probe('members.anonymous', async restart => {
    const { story } = await start('anonymous', { a: 0, b: 0 });
    await enable(story, true);
    for (const key of ['a', 'b']) {
      const turn = await begin(story);
      await evolve(turn, { id: 'rules', rules: [rule(key, { [key]: 'state.' + key + ' + 1' })] }, key);
      await commit(turn);
    }
    const again = await restart(story);
    const saved = state(again);
    check('members.anonymous', [saved.a, saved.b], [2, 1], engine.packOf(again).pack.rules.map(r => r.title));
  });
  await probe('members.collision', async () => {
    const { story } = await start('collision', { a: 0, b: 0 });
    await enable(story, true);
    const turn = await begin(story);
    await evolve(turn, { id: 'one', actions: [action('same', { a: '1' })] }, 'one');
    const second = await engine.evolve({ turnToken: turn.token, opId: 'two',
      definition: { id: 'two', actions: [action('same', { b: '1' })] } });
    const actions = engine.packOf(story, story.head, story.waiting()).pack.actions;
    check('members.collision', actions.some(a => a.mechanismId === 'one') &&
      (!second.ok || actions.some(a => a.mechanismId === 'two')), true, { secondAccepted: second.ok, owners: actions.map(a => a.mechanismId) });
  });

  const payment = action('pay', { balance: 'state.balance - params.n' }, {
    parameters: { type: 'object', required: ['n'], properties: { n: { type: 'integer', minimum: 1, maximum: 3 } } },
  });
  await probe('operations.replay', async restart => {
    let { story } = await start('replay', { balance: 5 }, { actions: [payment] });
    const values = [], receipts = [];
    for (const key of ['p', 'p', 'q']) {
      receipts.push((await act(story, 'pay', key, { n: 2 })).text);
      values.push(state(story).balance);
      story = await restart(story);
    }
    check('operations.replay', values, [3, 3, 1], { sameReceipt: receipts[0] === receipts[1] });
  });
  for (const kind of ['native', 'overlay']) await probe('operations.' + kind, async () => {
    const { story } = kind === 'native' ? await start('native', {}, {}, {
      extensions: { 'lwb-state3': { definition: { format: 1, initial: { balance: 5 }, actions: [
        { id: 'pay', parameters: payment.parameters, effects: [
          { path: 'balance', value: { op: 'subtract', args: [{ get: 'balance' }, { param: 'n' }] } },
        ] },
      ] } } },
    }) : await start('bounds', { balance: 5 }, { actions: [payment] });
    const turn = await begin(story);
    let accepted;
    try { accepted = (await act(story, 'pay', 'bad', { n: 7 })).record.ok; }
    catch (error) {
      if (!/maximum|too_big/.test(error.message)) throw error;
      accepted = false;
    }
    engine.abort(story, turn.token);
    const sim = new WorldSim(story);
    sim.schedule(story.head, { key: 'payment', due: 1, action: 'pay', perspective: 'A', params: { n: 7 } });
    await commit(await begin(story, 1));
    check('operations.' + kind, [accepted, state(story).balance], [false, 5]);
  });
  for (const path of ['page', 'schedule']) await probe('operations.' + path, async () => {
    const { story } = await start('once-' + path, { x: 1, fired: 0 }, {
      rules: [rule('edge', { fired: 'state.fired + 1' }, 'commit', 'before.x > 0 && state.x === 0')],
    });
    if (path === 'schedule') new WorldSim(story).schedule(story.head, {
      key: 'cross', due: 1, payload: { ops: [{ op: 'set', path: ['x'], value: 0 }] },
    });
    const turn = await begin(story, 1);
    if (path === 'page') {
      const page = await app('page.boot', { story: story.id });
      await app('page.state', { story: story.id, tree: { ...page.state, x: 0 }, by: 'page', rev: page.story.rev });
    }
    const preview = story.waiting().draft.tree.fired;
    await commit(turn);
    check('operations.' + path, [state(story).x, state(story).fired], [0, 1], { preview });
  });
  await probe('writes.page', async restart => {
    const { story } = await start('late', { balance: 5, nickname: 'A' }, { actions: [payment] });
    const original = story.head;
    await commit(await begin(story));
    const old = await app('page.boot', { story: story.id });
    await act(story, 'pay', 'p', { n: 2 });
    await engine.patchState(story, 'added = 1', 'agent', 'new');
    const next = await app('page.boot', { story: story.id });
    await app('page.state', { story: story.id, tree: { ...old.state, nickname: 'B' }, by: 'page', rev: old.story.rev });
    const again = await restart(story);
    const after = state(again);
    check('writes.page', [after.nickname, after.balance, after.added], ['B', 3, 1], { beforeLate: next.state });
    const edited = again.head;
    engine.switchBranch(again, original);
    await commit(await begin(again));
    const alternate = state(again);
    engine.switchBranch(again, edited);
    check('writes.branches', [alternate.nickname, alternate.balance, state(again).nickname], ['A', 5, 'B']);
  });
  await probe('writes.global', async restart => {
    const { story } = await start('globals', {});
    const other = await open('globals');
    const a = await begin(story);
    engine.activate(other.id);
    await app('page.keep', { story: other.id, globals: { ...engine.library.globals(), fresh: 42 } });
    const before = engine.library.globals().fresh;
    engine.activate(story.id);
    await commit(a);
    await restart(story);
    check('writes.global', [before, engine.library.globals().fresh], [42, 42]);
  });


  const claim = async (story, id) => (await engine.task(id, undefined, undefined, story.id)).text;
  const answer = (story, id, text) => engine.task(id, text, undefined, story.id);
  await probe('world.time', async restart => {
    const { story } = await start('weather', { weather: 'DRY' });
    const sim = new WorldSim(story);
    sim.schedule(story.head, { key: 'early', due: 1, perspective: 'A', payload: { decision: 'choice' } });
    sim.schedule(story.head, { key: 'late', due: 10, payload: {
      ops: [{ op: 'set', path: ['weather'], value: 'RAIN_10' }],
      beliefs: [{ character: 'A', kind: 'fact', text: 'NOTICE_10' }],
    } });
    const turn = await begin(story, 21);
    const draft = story.waiting().draft.tree.weather;
    await commit(turn);
    const again = await restart(story);
    const early = taskList(again).find(t => t.phase === 'world' && t.title === 'early');
    if (!early) throw Error('missing early decision');
    const brief = await claim(again, early.id);
    check('world.time', [turn.packet.includes('RAIN_10'), draft, state(again).weather, brief.includes('NOTICE_10')],
      [true, 'RAIN_10', 'RAIN_10', false]);
    engine.cancel(again, early.id);
    const status = new WorldSim(again).list().find(s => s.key === 'early')?.status;
    check('world.cancel', status === 'waiting', false, { schedule: status, task: engine.taskAt(again, early.id).status });
  });
  for (const order of ['public', 'private']) await probe('world.' + order, async restart => {
    const { story } = await start('merge-' + order, {});
    const { stored } = story.memory.remember(story.head, [
      { kind: 'event', text: 'PUBLIC_21' }, { kind: 'secret', known_by: ['A'], text: 'SECRET_21' },
    ]);
    if (stored.length !== 2) throw Error('missing source memory');
    const replaces = order === 'public' ? stored : stored.reverse();
    story.memory.remember(story.head, [{ kind: 'event', text: 'PUBLIC_21 SECRET_21', replaces }]);
    const again = await restart(story);
    const materials = async perspective => {
      const { id } = engine.delegate(again, { perspective });
      const brief = await claim(again, id);
      const scope = engine.taskScope(id, again.id);
      const recall = engine.recall(scope.story, { query: 'SECRET_21', perspective: scope.perspective, head: scope.head });
      return [brief.includes('SECRET_21'), recall.includes('SECRET_21'), brief.includes('PUBLIC_21')];
    };
    check('world.' + order, [await materials('A'), await materials('B')], [[true, true, true], [false, false, true]]);
  });
  await probe('world.stale', async () => {
    const { story } = await start('stale', {});
    const [mem] = story.memory.remember(story.head, [{ kind: 'event', text: 'OLD_1' }]).stored;
    const sim = new WorldSim(story);
    sim.schedule(story.head, { key: 'dependent', due: 1, perspective: 'A', payload: { decision: 'choice' },
      deps: { reads: ['mem:' + mem], writes: [] } });
    await commit(await begin(story, 2));
    const task = taskList(story).find(t => t.title === 'dependent');
    const received = (await claim(story, task.id)).includes('OLD_1');
    story.memory.override(story.head, mem, 'hide');
    try { await answer(story, task.id, '{}'); }
    catch (error) { if (!/依赖|过期|取消|失效|变化/.test(error.message)) throw error; }
    const status = engine.taskAt(story, task.id).status;
    const schedule = sim.list().find(s => s.key === 'dependent')?.status;
    const replacement = taskList(story).some(t => t.id !== task.id && t.title === 'dependent' && t.status === 'open');
    check('world.stale', [received, status === 'done', schedule === 'waiting' && !replacement],
      [true, false, false], { task: status, schedule, replacement });
  });

  // The sandbox suspends its real generation requests. Only synthetic numeric answers are supplied here.
  const script = (id, body) => ({ id, phases: ['commit'],
    code: 'eventOn(tavern_events.MESSAGE_RECEIVED, async () => {' + body + '});' });
  const generation = key => "await generateRaw({generation_id:'" + key + "', user_input:'" + key + "'})";
  const task = (program, perspective) => ({ id: 'task-' + program, title: 'task-' + program, program, phases: ['commit'], note: '', perspective });
  const pending = story => taskList(story).filter(t => t.phase === 'commit' && t.status === 'open');
  await probe('tasks.owners', async restart => {
    const { story } = await start('owners', {}, {
      // Independent non-blocking calls. Awaiting the first inside a serial event bus would prevent B from firing.
      scripts: ['A', 'B'].map(id => script(id.toLowerCase(), "void generateRaw({user_input:'CALL_" + id + "'});")),
      tasks: [task('a', 'A'), task('b', 'B')],
    });
    await commit(await begin(story));
    const again = await restart(story);
    const calls = [];
    for (const t of pending(again)) {
      const brief = await claim(again, t.id);
      calls.push([brief.match(/CALL_[AB]/)?.[0], t.perspective, t.title]);
    }
    check('tasks.owners', calls.sort(), [['CALL_A', 'A', 'task-a'], ['CALL_B', 'B', 'task-b']]);
  });
  await probe('tasks.chain', async restart => {
    let { story } = await start('chain', { sum: 0 }, {
      scripts: [script('chain', 'const a=' + generation('STEP_A') + '; const b=' + generation('STEP_B') +
        "; await replaceVariables({sum:Number(a)+Number(b)}, {type:'chat'});")],
      tasks: [task('chain', 'A')],
    });
    await commit(await begin(story));
    const calls = [];
    for (const step of ['STEP_A', 'STEP_B']) {
      const [t] = pending(story);
      if (!t) break;
      const brief = await claim(story, t.id);
      calls.push(brief.match(/STEP_[AB]/)?.[0]);
      if (calls.at(-1) !== step) break;
      await answer(story, t.id, '2');
      story = await restart(story);
    }
    check('tasks.chain', [calls, state(story).sum, pending(story).length], [['STEP_A', 'STEP_B'], 4, 0],
      taskList(story).map(t => t.status));
  });
  await probe('tasks.schema', async () => {
    const { story } = await start('schema', {});
    const { id } = engine.delegate(story, { schema: { type: 'integer' } });
    try { await answer(story, id, '"bad"'); }
    catch (e) { if (!/类型|结构|integer|schema|校验/i.test(e.message)) throw e; }
    const rejected = engine.taskAt(story, id).status !== 'done';
    if (rejected) await answer(story, id, '2');
    const final = engine.taskAt(story, id);
    check('tasks.schema', [rejected, final.result], [true, '2']);
  });

  const binding = (e, story, head = story.head) => {
    const pack = e.packOf(story, head).pack;
    return pack && [pack.manifest.id, pack.manifest.version];
  };
  await probe('upgrade.revisions', async restart => {
    const { story, pack } = await start('base', { x: 1 });
    await enable(story, true);
    const turn = await begin(story);
    await evolve(turn, { id: 'local', initial: { y: 2 }, actions: [action('local', { y: 'state.y + 1' })] }, 'local');
    await act(story, 'local', 'first');
    await commit(turn);
    const oldHead = story.head;
    await enable(story, false);
    const current = install(await compile('base', {}, {
      overlay: overlay({ id: 'base', initial: { x: 1, z: 7 }, actions: [action('new', { z: '8' })] }),
    }));
    let blocked = false;
    try { await engine.rebind(story, current.id, current.version); }
    catch (e) {
      if (!/与基础版本|修订.*不匹配/.test(e.message)) throw e;
      blocked = true;
    }
    const again = await restart(story);
    const actions = engine.packOf(again).pack.actions.map(a => a.id);
    check('upgrade.revisions', [blocked, state(again).y, state(again).z, actions.includes('local'), actions.includes('new'),
      binding(engine, again, oldHead)?.[1] === pack.manifest.version], [false, 3, 7, true, true, true], { policy });
    const copy = new ParadiseEngine(resolve('restore-local'));
    try {
      const backup = await engine.backupStory(again);
      const restored = copy.story((await copy.restoreStory(backup.file)).id);
      check('upgrade.localBackup', [state(restored).y, binding(copy, restored)?.[1] === current.version], [3, true]);
    } finally { await copy.shutdown(); }
  });
  await probe('upgrade.rebind', async () => {
    const { pack, story } = await start('old', { x: 1 });
    const old = [pack.manifest.id, pack.manifest.version];
    const first = story.head;
    await commit(await begin(story));
    const current = install(await compile('other', {}, { overlay: overlay({ id: 'other', initial: { y: 8 } }) }));
    await engine.rebind(story, current.id, current.version);
    const expected = [old, [current.id, current.version]];
    check('upgrade.history', [binding(engine, story, first), binding(engine, story)], expected);
    const copy = new ParadiseEngine(resolve('restore-other'));
    try {
      const backup = await engine.backupStory(story);
      const restored = copy.story((await copy.restoreStory(backup.file)).id);
      check('upgrade.restore', [binding(copy, restored, first), binding(copy, restored)], expected);
    } catch (e) {
      if (!/缺少有效的基础卡包/.test(e.message)) throw e;
      check('upgrade.restore', 'missing-pack', expected, 'backup');
    } finally { await copy.shutdown(); }
  });
  for (const name of selected) if (!groups.has(name)) throw Error('Unknown group: ' + name);
  log({ groups: [...groups], ...totals, policy });
  if (totals.error || !groups.size) process.exitCode = 1;
  else if (process.argv.includes('--strict') && (totals.mismatch || policy === 'unavailable')) process.exitCode = 2;
}
