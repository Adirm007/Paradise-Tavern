/** Story-owned mechanism artifacts, snapshot trials and the per-action operation journal. */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { primaryStore } from '../sandbox/protocol';
import { stateAddressKey } from '../shared/pack';
import { resolveLiveEvolution, type LiveEvolutionPolicy, type UsageLedger } from '../shared/evolution';
import type { LibraryDB } from './library';
import { redact } from '../sandbox/diagnostics';
import type { SandboxResult } from '../sandbox/protocol';
import { formatPath, isPlainObject, parsePath, readPath, type Json } from '../shared/logic';
import type {
  BehaviorCase, CardMechanism, DryRunReport, EvolutionChange, EvolutionIssue, EvolveInput, EvolveResult,
  IncrementalCompiler, MechanismDefinition, MechanismRevision, ReadWriteDeps, TaskProgress, TurnOpRecord,
} from '../shared/evolution';
import { equalJson, mergeTrees, toJson } from '../shared/values';
import { castOf, chatOf, prepareWorld, seedNumber, withData } from './compose';
import { once, live, startOp, finishOp, getTurnOp, runStage, stageErrors, fieldErrors, type StageOutcome, type Stage } from './stage-runner';
export { getTurnOp, turnOps } from './stage-runner';
import { activeRevisions, digest, draftRevisions, effectivePack, layerPack, migrateState, readRevision, revisionFile, type EffectivePack } from './effective-pack';
import { effectiveLore, type LorePatch } from './lore';
import type { LoadedPack } from './packs';
import { phaseSpace, exportSpace, sandboxEffects, type PhaseWorld } from './programs';
import { Refusal } from './refusal';
import type { RunOptions } from './rules';
import { SettlementError } from './settle';
import { describeChange, diffTrees, diffState, type StateSpace, type Tree } from './state';
import type { CheckRecord, Staged, Story } from './story';
import { rollDice, seededRandom } from './template-env';

export { activeRevisions, draftRevisions, readRevision };

export interface EvolutionOptions {
  signal?: AbortSignal;
  onProgress?: (progress: TaskProgress) => void;
  globals?: Tree;
  library?: LibraryDB;
  saveGlobals?: (globals: Tree) => void;
}
export interface CheckInput {
  opId?: string; action?: string; params?: Json;
  dice?: string; title?: string; target?: number; under?: boolean;
}
export interface CheckReceipt { text: string; record: CheckRecord; opId: string }

function issue(error: unknown, where: string, revisionId?: string): EvolutionIssue {
  const e = error as Partial<EvolutionIssue> | undefined;
  return { code: e?.code ?? 'execution', message: redact(e?.message ?? String(error)), where: e?.where ?? where,
    source: e?.source, line: e?.line, column: e?.column, revisionId, resume: e?.resume ?? where };
}

function issues(error: unknown, where: string, revisionId?: string): EvolutionIssue[] {
  const e = error as { issues?: unknown[]; errors?: unknown[]; diagnostics?: unknown[] };
  const list = e?.issues ?? e?.errors ?? e?.diagnostics;
  return (Array.isArray(list) && list.length ? list : [error]).map((item) => issue(item, where, revisionId));
}

/** Publish a complete file before SQLite can point at it. All names are relative to the story's .files. */
export function writeArtifact(story: Story, artifact: CardMechanism): string {
  const sha = digest(artifact);
  const file = revisionFile(story, sha);
  if (!existsSync(file)) {
    mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(tmp, JSON.stringify(artifact), { flag: 'wx', flush: true });
      renameSync(tmp, file);
    } finally { rmSync(tmp, { force: true }); }
  }
  if (createHash('sha256').update(readFileSync(file)).digest('hex') !== sha) throw new Error(`修订文件校验失败：${sha}`);
  return JSON.stringify({ file: `revisions/${sha}.json`, sha });
}

export function insertRevision(story: Story, revision: MechanismRevision, artifact: string): void {
  const r = revision;
  story.db.run(`INSERT INTO mechanism_revisions
    (id,mechanism_id,parent_revision,story_id,base_turn,base_pack_version,sources,deps,input,artifact,mappings,report,status,created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET parent_revision=excluded.parent_revision, deps=excluded.deps,
      artifact=excluded.artifact,mappings=excluded.mappings,report=excluded.report,status=excluded.status`,
    r.id, r.mechanismId, r.parentRevision ?? null, story.id, r.baseTurn, r.basePackVersion, JSON.stringify(r.sources),
    JSON.stringify(r.deps), JSON.stringify(r.input), artifact, JSON.stringify(r.mappings), JSON.stringify(r.report), r.status ?? 'compiled', r.createdAt);
  if (r.basePackId && story.db.all('PRAGMA table_info(mechanism_revisions)').some(v => v.name === 'base_pack_id'))
    story.db.run('UPDATE mechanism_revisions SET base_pack_id=? WHERE id=?', r.basePackId, r.id);
}

interface Snapshot {
  before: Tree; prepared: Tree; state: Tree; beforeStores?: StateSpace['stores']; preparedStores?: StateSpace['stores'];
  world: PhaseWorld; turn: number; seed: string;
}

function snapshot(story: Story, pack: LoadedPack, staged: Staged, op: TurnOpRecord, options: EvolutionOptions): Snapshot {
  const { draft, base } = staged;
  const cast = castOf(story, pack);
  const turns = story.history(base);
  const scripts = story.scriptSnapshot(base);
  const before = draft.before ?? story.state(base);
  const prepared = draft.prepared ?? draft.tree ?? before;
  const state = draft.tree ?? prepared;
  const seed = digest([staged.token, op.opId, op.at]);
  const edits = [...story.loreEdits(base), ...(draft.loreEdits ?? [])] as { uid: number; patch: LorePatch }[];
  return {
    before, prepared, state, beforeStores: draft.beforeStores ?? scripts.store.stores, preparedStores: draft.preparedStores ?? draft.store?.stores, turn: (turns.at(-1)?.depth ?? 0) + 1, seed,
    world: {
      tree: state, globals: structuredClone(draft.globals ?? options.globals ?? {}), store: draft.store ?? scripts.store,
      chat: chatOf(pack, story, turns, cast, staged.action), user: cast.user, char: cast.char, sessionId: story.id,
      lore: effectiveLore(pack.lore, edits, pack.traits), served: draft.served, seed: seedNumber(seed), now: draft.now ?? staged.at, answers: draft.answers ?? {},
    },
  };
}

function fingerprint(staged: Staged) {
  const d = staged.draft;
  return digest([staged.base, d.basePackId, d.beforeStores, d.preparedStores, d.triggered, d.basePackVersion, d.revisions, d.before, d.prepared, d.tree, d.globals, d.store, d.symbols, d.loreEdits]);
}

function assertCurrent(story: Story, staged: Staged): Staged {
  const current = live(story, staged.token);
  if (fingerprint(current) !== fingerprint(staged)) throw new Refusal('试算所依赖的工作状态发生变化，已保留原操作，可从当前快照继续');
  return current;
}

function traceOf(options: EvolutionOptions, pack: EffectivePack, op: TurnOpRecord, sample: Snapshot, report?: DryRunReport) {
  const reads = new Set<string>(report?.deps?.reads), writes = new Set<string>(report?.deps?.writes);
  const onRead = (key: string) => { reads.add(key); };
  const onRandom = (n: number) => { op.random.push(n); };
  const onSandbox = (result: SandboxResult) => {
    for (const item of result.trace ?? []) {
      const key = item.system ? 'store:' + stateAddressKey({system:item.system,scope:item.scope,path:item.path}) : item.scope === 'chat' ? `state:${formatPath(pack.manifest.state.framework ? ['$vars', ...item.path] : item.path)}` :
        ['script', 'storage', 'character'].includes(item.scope) ? `script:${formatPath([item.scope, ...item.path])}` : `${item.scope}:${formatPath(item.path)}`;
      if (item.kind === 'read') reads.add(key);
      if (item.kind === 'write' || item.kind === 'lore') writes.add(key);
      if (item.kind === 'emit' || item.kind === 'button') report?.fired?.push(item.name ?? item.event);
    }
    if (report) {
      for (const effect of sandboxEffects(result)) report.effects!.push(effect);
      if (result.cancelled) report.cancelled = true;
      if (result.checkpoint && (result.cancelled || !result.ok)) {
        const { modules, events, steps } = result.checkpoint;
        report.resume = JSON.stringify({ opId: op.opId, modules, events, steps, seed: sample.seed });
        options.onProgress?.({ phase: 'sandbox', steps, checkpoint: toJson(result.checkpoint) });
      }
    }
  };
  const control: RunOptions = { onSandbox, signal: options.signal, dryRun: !!report, trace: true, onProgress: (p) => options.onProgress?.({ ...p, detail: p.moduleName }) };
  const dependencies = (changes: EvolutionChange[]): ReadWriteDeps => {
    for (const c of changes) writes.add(c.system && c.scope ? 'store:' + stateAddressKey({ system: c.system, scope: c.scope, path: c.path }) : `state:${formatPath(c.path)}`);
    const versions: Record<string, string> = { effective: pack.effective.stamp };
    const roots: Record<string, unknown> = { state: sample.state, prepared: sample.prepared, before: sample.before,
      global: sample.world.globals, script: sample.world.store };
    for (const read of new Set([...reads, ...writes])) {
      if (read.startsWith('store:')) {
        const [system, scope, path] = JSON.parse(read.slice(6));
        versions[read] = digest({ value: readPath(sample.world.store.stores?.[system]?.[scope], path) });
        continue;
      }
      const at = read.indexOf(':');
      const root = roots[read.slice(0, at)];
      const path = parsePath(read.slice(at + 1));
      if (root) versions[read] = digest({ value: readPath(root, path) });
    }
    return { reads: [...reads], writes: [...writes], versions };
  };
  return { onRead, onRandom, control, dependencies };
}

type Trace = ReturnType<typeof traceOf>;

function symbolsOf(story: Story, staged: Staged): Tree {
  return staged.draft.symbols ?? story.scriptSnapshot(staged.base).symbols;
}

function packRef(pack: LoadedPack) {
  const { id, version, reviewVersion } = pack.manifest;
  return { id, version, reviewVersion };
}

async function resolveCheck(story: Story, pack: EffectivePack, snap: Snapshot, symbols: Tree, trace: Trace, input: CheckInput, op: TurnOpRecord) {
  op.pack = packRef(pack);
  op.trigger = input.action ?? input.dice ?? '1d100';
  let record: CheckRecord;
  let tree = snap.state;
  if (input.action) {
    const result = await runStage({ ...trace.control, stage: 'check', pack, world: snap.world, symbols,
      before: snap.before, prepared: snap.prepared, beforeStores: snap.beforeStores, preparedStores: snap.preparedStores,
      turn: snap.turn, seed: snap.seed, action: input.action, params: input.params, turnToken: op.turnToken, opId: op.opId,
      onRead: trace.onRead, onRandom: trace.onRandom });
    const failures = stageErrors({ ...result, refused: null });
    if (failures.length || !result.action) throw new Refusal(failures.join('；') || '动作未执行');
    op.mechanismId = result.action.mechanismId;
    if (!result.refused) {
      tree = result.tree;
      snap.world.globals = result.globals;
      snap.world.store = result.store;
      op.changes = result.changes;
    }
    record = { kind: 'action', title: result.action.title, ok: !result.refused, result: result.refused ? '不成立' : '成立',
      detail: result.refused ?? result.changes.map(describeChange).join('；') };
  } else {
    const spec = (input.dice ?? '1d100').trim();
    const random = seededRandom(snap.seed);
    const total = rollDice(spec, () => { const n = random(); trace.onRandom(n); return n; });
    const ok = input.target === undefined ? undefined : input.under ? total <= input.target : total >= input.target;
    record = { kind: 'dice', title: input.title?.trim() || spec, result: `${spec} = ${total}`,
      detail: input.target === undefined ? '' : `${input.under ? '≤' : '≥'} ${input.target}，${ok ? '成功' : '失败'}`,
      total, ...(ok === undefined ? {} : { ok }) };
  }
  op.deps = trace.dependencies(op.changes);
  const receipt = { opId: op.opId, text: `${record.title}：${record.result}${record.detail ? `（${record.detail}）` : ''}`, record };
  return { receipt, tree, record };
}

/** Out-of-turn requests share the same evaluator and transaction journal. Each head has its own operation space. */
export async function checkOutside(story: Story, pack: EffectivePack, input: CheckInput, options: EvolutionOptions = {}): Promise<CheckReceipt> {
  const base = story.head;
  const token = 'HEAD/' + base;
  const opId = input.opId || randomUUID();
  return once(story, token, opId, 'check', async () => {
    const op = startOp(story, { base, token }, opId, 'check', input, true);
    if (op.status === 'done') return op.receipt as unknown as CheckReceipt;
    if (op.status === 'failed') throw new Refusal(String((op.receipt as Tree).error));
    const tree = story.state(base);
    const script = story.scriptSnapshot(base);
    const cast = castOf(story, pack);
    const seed = digest([story.id, base, opId, op.at]);
    const snap: Snapshot = { before: tree, prepared: tree, state: tree, seed, turn: story.turn(base)?.depth ?? 0,
      world: { tree, globals: structuredClone(options.globals ?? {}), store: script.store, answers: {}, user: cast.user, char: cast.char,
        seed: seedNumber(seed), sessionId: story.id, now: op.at, chat: chatOf(pack, story, story.history(base), cast),
        lore: effectiveLore(pack.lore, story.loreEdits(base) as { uid: number; patch: LorePatch }[], pack.traits) } };
    const trace = traceOf(options, pack, op, snap);
    try {
      const result = await resolveCheck(story, pack, snap, script.symbols, trace, op.input as unknown as CheckInput, op);
      options.signal?.throwIfAborted();
      story.db.tx(() => {
        if (story.head !== base || !equalJson(story.state(base), tree)) throw new Refusal('判定期间故事已变更');
        if (result.record.ok !== false && input.action) {
          const changes = diffTrees(tree, result.tree, 'rule');
          if (changes.length) story.putState(base, result.tree, result.record.title, changes);
          story.saveScripts(base, snap.world.store, script.symbols);
          if (!equalJson(snap.world.globals, options.globals ?? {})) options.saveGlobals?.(snap.world.globals);
        }
        if (base) story.setInfo(base, { checks: [...(story.turn(base)?.info.checks ?? []), result.record] });
        finishOp(story, op, result.receipt, 'done', base);
      });
      return result.receipt;
    } catch (error) {
      const saved = getTurnOp(story, token, opId);
      if (saved?.status === 'done') return saved.receipt as unknown as CheckReceipt;
      if (saved?.status === 'pending') finishOp(story, op, { error: issue(error, 'check').message }, 'failed', base);
      throw error;
    }
  });
}

/** The caller may hold Story.exclusive. No network calls or writes outside this draft are made. */
export async function checkTurn(story: Story, base: LoadedPack, staged: Staged, input: CheckInput, options: EvolutionOptions = {}): Promise<CheckReceipt> {
  const opId = input.opId || randomUUID();
  return once(story, staged.token, opId, 'check', async () => {
    const op = startOp(story, staged, opId, 'check', input);
    if (op.status === 'done') return op.receipt as unknown as CheckReceipt;
    if (op.status === 'failed') throw new Refusal(String((op.receipt as Tree).error));
    input = op.input as unknown as CheckInput;
    const pending = live(story, staged.token);
    const pack = effectivePack(base, story, pending.base, pending);
    const snap = snapshot(story, pack, pending, op, options);
    const trace = traceOf(options, pack, op, snap);
    try {
      const { tree, receipt, record } = await resolveCheck(story, pack, snap, symbolsOf(story, pending), trace, input, op);
      options.signal?.throwIfAborted();
      story.db.tx(() => {
        const current = assertCurrent(story, pending);
        story.setStaged(current.token, { draft: {
          before: snap.before, prepared: snap.prepared, tree, ...(record.ok === false ? {} : { globals: snap.world.globals, store: snap.world.store }),
          checks: [...(current.draft.checks ?? []), record],
        } });
        finishOp(story, op, receipt);
      });
      return getTurnOp(story, staged.token, opId)!.receipt as unknown as CheckReceipt;
    } catch (error) {
      const saved = getTurnOp(story, staged.token, opId);
      if (saved?.status === 'done') return saved.receipt as unknown as CheckReceipt;
      if (saved?.status === 'pending' && saved.bornTurn == null) {
        op.deps = trace.dependencies(op.changes);
        const diagnosis = issue(error, 'check');
        finishOp(story, op, { error: diagnosis.message, errors: [diagnosis], resume: diagnosis.resume }, 'failed');
      }
      throw error;
    }
  });
}

function covers(actual: unknown, expected: Json): boolean {
  if (isPlainObject(expected)) return isPlainObject(actual) && Object.entries(expected).every(([k, v]) =>
    covers(Object.hasOwn(actual, k) ? actual[k] : readPath(actual, parsePath(k)), v as Json));
  return equalJson(actual, expected);
}

/** Each case starts on its own copy, even when a previous case emitted a task or changed globals. */
async function exercise(story: Story, pack: EffectivePack, sample: Snapshot, staged: Staged, test: BehaviorCase, trace: Trace, report: DryRunReport) {
  let tree = sample.state;
  let prepared = sample.prepared;
  let preparedStores = sample.preparedStores;
  let symbols = symbolsOf(story, staged);
  let world = { ...sample.world, store: structuredClone(sample.world.store), globals: structuredClone(sample.world.globals) };
  let triggered: string[] = staged.draft.triggered ?? [];
  const journal = new Map<string, StageOutcome>();
  const steps = test.steps?.length ? test.steps : [{ phase: test.phase ?? 'commit', event: test.event, action: test.action, params: test.params }];
  const seed = test.seed === undefined ? sample.seed : String(test.seed);
  world.seed = seedNumber(seed);
  world.now = test.now ?? world.now;
  const visited = new Set<string>();
  for (const step of steps) {
    const { phase, event, params, action } = step;
    if (!['open','prepare','check','commit','button','settle','schedule','task-callback'].includes(phase)) throw new Refusal('未知试算阶段 ' + phase);
    if (step.opId && visited.has(step.opId)) continue;
    if (phase === 'prepare' && !event && !action) {
      const pre = await prepareWorld({ ...trace.control, pack, world, seed, depth: sample.turn, action: staged.action,
        symbols, tree: sample.before, history: story.history(staged.base).map(turn => ({ depth: turn.depth, ids: turn.info.lore ?? [] })) });
      if (pre.problems.length) throw new Refusal(pre.problems.join('；'));
      if (step.opId) visited.add(step.opId);
      tree = prepared = pre.tree;
      preparedStores = pre.store.stores;
      symbols = pre.symbols;
      world = { ...world, tree, store: pre.store, stores: pre.store.stores, globals: pre.globals, lore: pre.lore, served: pre.active.map(v => v.record.id) };
      continue;
    }
    const message = staged.draft.submission?.prose ?? '';
    const args = Array.isArray(params) ? params : params === undefined ? [] : [params];
    const chat = phase === 'commit'
      ? withData([...world.chat, { role: 'assistant', name: world.char, text: message }], tree, sample.before, pack.manifest.state.framework)
      : world.chat;
    const result = await runStage({
      ...trace.control, stage: phase as Stage, pack, world: { ...world, tree, chat }, seed, turn: sample.turn,
      before: sample.before, beforeStores: sample.beforeStores, preparedStores,
      prepared, action, params, symbols, triggered, opId: step.opId, turnToken: staged.token, journal,
      input: { message, button: event, lastIndex: world.chat.length - 1, messages: [{ role: 'user', content: staged.action }] },
      extra: { perspective: step.perspective ?? test.perspective, due: step.worldTime },
      events: event && phase !== 'button' ? [{ kind: 'emit', name: event, args }] : undefined,
      onRead: trace.onRead, onRandom: trace.onRandom,
    });
    const errors = stageErrors(result);
    if (errors.length) throw new Refusal(errors.join('；'));
    if (step.opId) visited.add(step.opId);
    if (action) report.fired!.push(action);
    report.fired!.push(...result.fired);
    tree = result.tree;
    symbols = result.symbols;
    triggered = result.triggered;
    prepared = result.prepared;
    world = { ...world, tree, store: result.store, globals: result.globals, stores: result.store.stores };
  }
  sample.world = world;
  return tree;
}

function emptyReport(): DryRunReport {
  return { ok: false, errors: [], changes: [], completed: [], effects: [], fired: [], cases: [] };
}

interface TrialCursor {
  fingerprint: string; seed: string; next: number; effects: number; fired: number; random: number[]; location?: string;
}

/** Run the exact rule and script paths used for a real action and commit. Never dispatch intents. */
async function trial(story: Story, staged: Staged, previous: EffectivePack, pack: EffectivePack, revision: MechanismRevision,
  snap: Snapshot, op: TurnOpRecord, options: EvolutionOptions, prior?: MechanismRevision): Promise<PhaseWorld | undefined> {
  const report = revision.report;
  const artifact = revision.artifact;
  const allChanges: EvolutionChange[] = [];
  // Resume only a completed prefix on an identical branch, script environment and compiled artifact.
  // The interrupted VM itself is rebuilt from its seeded input, never from serialized closures.
  const { seed: _seed, ...context } = snap.world;
  const signature = digest([previous.effective.stamp, artifact, snap.before, snap.prepared, context, staged.draft.symbols, staged.draft.submission?.prose]);
  const checkpoint: TrialCursor = { fingerprint: signature, seed: snap.seed, next: 0, effects: 0, fired: 0, random: [] };
  const saved: TrialCursor | undefined = prior?.report.resume?.startsWith('{"fingerprint":') ? JSON.parse(prior.report.resume) : undefined;
  if (prior && saved?.fingerprint === signature) {
    Object.assign(checkpoint, saved);
    snap.seed = saved.seed;
    snap.world.seed = seedNumber(saved.seed);
    op.random = [...saved.random];
    report.deps = prior.report.deps;
    report.cases = prior.report.cases!.slice(0, saved.next);
    report.effects = prior.report.effects!.slice(0, saved.effects);
    report.fired = prior.report.fired!.slice(0, saved.fired);
    for (const [i, item] of report.cases.entries()) report.completed!.push(`cases[${i}]/${item.id}`);
    const ids = new Set(report.cases.map((item) => item.id));
    for (const change of prior.report.changes) if (ids.has((change as EvolutionChange & { caseId: string }).caseId)) allChanges.push(change);
  }
  const actionTrace = traceOf(options, pack, op, snap, report);
  let initial: Tree | undefined;
  const priorSpace = phaseSpace(previous, snap.world);
  const space = phaseSpace(pack, snap.world);
  let cursor = 'migrate';
  const fail = (error: unknown) => {
    const errors = issues(error, cursor, revision.id);
    for (const item of errors) {
      item.source ??= revision.sources[0];
      if (options.signal?.aborted) item.code = 'cancelled';
      report.errors.push(item);
    }
    report.cancelled ||= !!options.signal?.aborted;
    report.resume ??= cursor;
    if (error instanceof SettlementError) {
      for (const done of error.partial.completed ?? []) report.completed!.push(`${cursor}/${done}`);
      for (const change of error.partial.changes) report.changes.push(change);
    }
    return errors;
  };
  try {
    options.signal?.throwIfAborted();
    initial = migrateState(snap.state, artifact, pack.mappings, space);
    const invalid = fieldErrors(pack, snap.state, initial, priorSpace, space);
    if (invalid.length) throw new Error(invalid.join('；'));
    report.changes = diffState(snap.state, initial, priorSpace, space);
    report.completed!.push(cursor);
    if (!checkpoint.next) {
      for (const item of artifact.schedules ?? []) report.effects!.push({ kind: 'schedule', key: item.key, due: item.due });
      for (const item of artifact.beliefs ?? []) report.effects!.push({ kind: 'belief', character: item.character, mode: item.kind });
      for (const item of artifact.tasks ?? []) report.effects!.push({ kind: 'task', id: item.id, phases: item.phases });
    }
    // The natural turn and user-supplied examples are independent, not a chain of real operations.
    const cases = new Map((artifact.cases ?? []).map((v) => [v.id, v]));
    for (const action of artifact.actions) {
      if ([...cases.values()].some((item) => item.action === action.id)) continue;
      const schema = action.parameters;
      const needsData = isPlainObject(schema) && (Object.keys((schema.properties ?? {}) as object).length || (Array.isArray(schema.required) && schema.required.length));
      if (needsData || action.requires.length) continue;
      const id = 'action/' + action.id;
      if (!cases.has(id)) cases.set(id, { id, action: action.id });
    }
    for (const script of artifact.programs) {
      for (const phase of script.phases) if (phase !== 'button' && phase !== 'commit' && ![...cases.values()].some((v) => v.phase === phase)) {
        const id = 'phase/' + phase;
        cases.set(id, { id, phase });
      }
      for (const event of script.buttons) if (![...cases.values()].some((v) => v.phase === 'button' && v.event === event)) {
        const id = 'button/' + event;
        cases.set(id, { id, phase: 'button', event });
      }
    }
    const tests: BehaviorCase[] = [{ id: 'turn', phase: 'commit' }, ...cases.values()];
    for (const [i, test] of tests.entries()) {
      if (i < checkpoint.next) continue;
      cursor = `cases[${i}]/${test.id}`;
      options.signal?.throwIfAborted();
      options.onProgress?.({ phase: 'dryRun', detail: test.id, completed: i, total: tests.length });
      options.signal?.throwIfAborted();
      let actual: Tree | undefined;
      let baseline = initial;
      let baselineError: EvolutionIssue | undefined;
      let compared = false;
      try {
        const base = test.before ? mergeTrees(structuredClone(snap.state), test.before) : snap.state;
        const testSpace = test.before ? phaseSpace(pack, snap.world) : structuredClone(space);
        baseline = test.before ? migrateState(base, artifact, pack.mappings, testSpace) : initial;
        const testSnap: Snapshot = {
          ...snap, state: structuredClone(baseline), before: test.before ? structuredClone(base) : snap.before,
          prepared: test.before ? structuredClone(base) : snap.prepared,
          world: { ...snap.world, stores: testSpace?.stores, tree: baseline, globals: structuredClone(snap.world.globals), store: structuredClone(snap.world.store) },
        };
        if (test.variant === undefined && (!test.action || previous.actions.some((action) => action.id === test.action || action.title === test.action))) {
          // Counterfactual replay without the candidate uses its own sandbox, trace and random tape.
          const reference = emptyReport();
          const old = { ...testSnap, state: structuredClone(base), world: { ...snap.world, tree: base, stores: priorSpace?.stores, globals: structuredClone(snap.world.globals) } };
          try {
            baseline = await exercise(story, previous, old, staged, test,
              traceOf(options, previous, { ...op, random: [] }, old, reference), reference);
            compared = true;
          } catch (error) {
            options.signal?.throwIfAborted();
            baselineError = issue(error, cursor + '/baseline');
          }
        } else if (test.variant === undefined && test.action && !test.steps?.length && (test.changed?.length || test.unchanged?.length)) {
          // A newly declared action has no old implementation. Isolate its effect by running the same
          // phase without that action, including settlement still owed by earlier checks on this turn.
          const control = { ...testSnap, world: structuredClone(testSnap.world) };
          const reference = emptyReport();
          baseline = await exercise(story, pack, control, staged, { ...test, action: undefined, params: undefined },
            traceOf(options, pack, { ...op, random: [] }, control, reference), reference);
          compared = true;
        }
        actual = await exercise(story, pack, testSnap, staged, test, actionTrace, report);
        if (test.variant !== undefined) {
          const variant = test.variant;
          const variantInput = isPlainObject(variant) && ['before', 'params', 'action', 'event', 'phase'].some((key) => key in variant)
            ? { ...test, ...variant } as BehaviorCase : { ...test, params: variant };
          const variantSpace = variantInput.before ? phaseSpace(pack, snap.world) : structuredClone(space);
          const tree = variantInput.before ? migrateState(mergeTrees(structuredClone(base), variantInput.before), artifact, pack.mappings, variantSpace) : baseline;
          const origin = variantInput.before ? mergeTrees(structuredClone(base), variantInput.before) : testSnap.before;
          baseline = await exercise(story, pack, { ...testSnap, state: structuredClone(tree), before: origin,
            prepared: variantInput.before ? origin : testSnap.prepared, world: { ...snap.world, tree, stores: variantSpace?.stores, globals: structuredClone(snap.world.globals) } },
            staged, variantInput, actionTrace, report);
          compared = true;
        }
        const mismatch: string[] = [];
        if (test.expected !== undefined && !covers(actual, test.expected)) mismatch.push('实际结果与预期值不同');
        for (const key of test.changed ?? []) if (equalJson(readPath(actual, parsePath(key)), readPath(baseline, parsePath(key)))) mismatch.push(`${key} 应改变`);
        for (const key of test.unchanged ?? []) if (!equalJson(readPath(actual, parsePath(key)), readPath(baseline, parsePath(key)))) mismatch.push(`${key} 应不变`);
        for (const change of diffState(i ? testSnap.state : snap.state, actual, i ? testSpace : priorSpace, phaseSpace(pack, testSnap.world))) {
          const tagged = { ...change, caseId: test.id };
          allChanges.push(tagged);
        }
        if (mismatch.length) throw new Error(mismatch.join('；'));
        const asserted = test.expected !== undefined || test.changed?.length || test.unchanged?.length;
        const status = baselineError ? 'source_error' : asserted ? 'equal' : !compared ? 'uncovered' : equalJson(baseline, actual) ? 'equal' : 'different';
        report.cases!.push({ ...test, result: { status, baseline, actual, ...(baselineError ? { errors: [baselineError] } : {}) } });
        report.completed!.push(cursor);
        if (checkpoint.next === i) {
          checkpoint.next++;
          checkpoint.effects = report.effects!.length;
          checkpoint.fired = report.fired!.length;
          checkpoint.random = [...op.random];
        }
      } catch (error) {
        const errors = fail(error);
        if (baselineError) errors.unshift(baselineError);
        report.cases!.push({ ...test, result: { status: actual ? 'different' : baselineError ? 'both_error' : 'target_error', baseline, actual, errors } });
        if (report.cancelled) break;
      }
    }
    report.ok = !report.errors.length && !report.cancelled;
  } catch (error) { fail(error); }
  if (report.ok) report.changes = allChanges;
  else {
    for (const change of allChanges) report.changes.push(change);
    checkpoint.location = report.resume ?? cursor;
    report.resume = JSON.stringify(checkpoint);
  }
  report.deps = actionTrace.dependencies(report.changes);
  revision.deps = report.deps;
  op.deps = report.deps;
  if (!initial) return;
  const result = { ...snap.world, tree: initial, store: structuredClone(snap.world.store), stores: space?.stores };
  exportSpace(result, space);
  return result;
}

/** Policy is read from live storage at every irreversible boundary, never copied from a turn packet. */
const activeJobs = new WeakMap<Story, Set<AbortController>>();
export function evolutionPolicy(story: Story, library?: LibraryDB): LiveEvolutionPolicy {
  return resolveLiveEvolution(library?.pref('liveEvolution'), story.db.meta().cfg.liveEvolution);
}

const pausedResult = (policy: LiveEvolutionPolicy, opId: string, resume = opId): EvolveResult => ({
  ok: false, opId, liveEvolution: policy, resume, errors: [{ code: 'paused', where: 'liveEvolution', resume, message: '本局扩展已暂停，原操作可接续' }],
});

/** Shared by dispatch, late completion, adoption and explicit resume. A finished receipt always wins. */
export function evolutionGate(story: Story, input: Pick<EvolveInput, 'turnToken' | 'opId'>, library?: LibraryDB): EvolveResult | undefined {
  const opId = input.opId ?? '';
  const prior = opId && getTurnOp(story, input.turnToken, opId);
  if (prior && prior.kind !== 'evolve') throw new Refusal('该操作号已经用于另一项判定');
  if (prior && prior.receipt) return prior.receipt as unknown as EvolveResult;
  const policy = evolutionPolicy(story, library);
  if (!policy.effective) return pausedResult(policy, opId);
  const staged = live(story, input.turnToken);
  if (story.waiting()?.token !== staged.token || staged.base !== story.head && staged.draft.follow !== story.head ||
      prior && prior.baseTurn !== staged.base) throw new Refusal('扩展操作已脱离当前故事分支');
}

/** Called on preference changes and on story reopen. Return only tasks whose original request is still live. */
export function reconcileEvolution(story: Story, library?: LibraryDB): number[] {
  const policy = evolutionPolicy(story, library);
  if (!policy.effective) for (const active of activeJobs.get(story) ?? []) active.abort(new Error('liveEvolution paused'));
  return story.db.tx(() => {
    const resume: number[] = [];
    const rows = story.db.all("SELECT * FROM tasks WHERE story_id=? AND phase='evolve' AND cancelled=0 AND status IN ('working','open','paused')", story.id);
    let changed = false;
    for (const task of rows) {
      const request = JSON.parse(task.input) as EvolveInput;
      const prior = task.progress ? JSON.parse(task.progress) : {};
      const op = request.opId && getTurnOp(story, request.turnToken, request.opId);
      if (op && op.kind === 'evolve' && op.receipt) {
        // A restart can fall between the atomic attachment and the background acknowledgement.
        const receipt = op.receipt as unknown as EvolveResult;
        const status = receipt.ok ? 'done' : receipt.errors?.some(e => e.code === 'detached') ||
          story.staged(request.turnToken)?.status === 'committed' ? 'retained' : 'failed';
        story.db.run("UPDATE tasks SET status=?,answer=?,progress=?,updated_at=? WHERE id=? AND cancelled=0",
          status, JSON.stringify(receipt), JSON.stringify({ ...prior, phase: status, reason: receipt.errors?.[0]?.message }), Date.now(), task.id);
        changed = true;
        continue;
      }
      if (!policy.effective) {
        if (task.status === 'paused') continue;
        story.db.run("UPDATE tasks SET status='paused',progress=?,updated_at=? WHERE id=?",
          JSON.stringify({ ...prior, phase: 'paused', checkpoint: { cause: 'liveEvolution', previous: prior } }), Date.now(), task.id);
        changed = true;
      } else {
        if (task.status === 'paused' && prior.checkpoint?.cause !== 'liveEvolution') continue;
        const current = story.waiting();
        if (!current || current.token !== request.turnToken || current.base !== task.base_turn ||
            current.base !== story.head && current.draft.follow !== story.head) continue;
        if (task.status === 'paused') {
          story.db.run("UPDATE tasks SET status='open',progress=?,updated_at=? WHERE id=?", JSON.stringify(prior.checkpoint.previous), Date.now(), task.id);
          changed = true;
        }
        resume.push(Number(task.id));
      }
    }
    if (changed) story.db.touch();
    return resume;
  });
}

export function incrementalContext(pack: EffectivePack, state: Tree, stores?: StateSpace['stores'], options: EvolutionOptions = {}) {
  return {
    basePackVersion: pack.manifest.version, primary: primaryStore(pack.state), schema: structuredClone(pack.schema.fields),
    mappings: structuredClone(pack.mappings), stores: structuredClone(stores ?? pack.state.stores),
    functions: { ...pack.functions }, actions: structuredClone(pack.actions),
    rules: structuredClone(pack.rules), tasks: structuredClone(pack.tasks), views: structuredClone(pack.views),
    programs: pack.programs.map(({ id, mechanismId, memberId }) => ({ id, mechanismId, memberId })),
    resources: pack.ui.bundles.map(v => v.key), mechanisms: structuredClone(pack.mechanisms),
    state: structuredClone(state), get sources() { return pack.sources; },
    signal: options.signal, onProgress: options.onProgress,
  };
}

/** Parts may arrive out of order. Keep them across reconnects; do not bind the first fragment. */
function receive(story: Story, staged: Staged, input: EvolveInput, opId: string): EvolveResult | MechanismDefinition {
  const part = input.part!;
  if (!Number.isSafeInteger(part.index) || part.index < 0 || (part.total !== undefined && (!Number.isSafeInteger(part.total) || part.total < 1)))
    throw new Refusal('分段 index 或 total 无效');
  return story.db.tx(() => {
    const key = `evolution:upload:${staged.token}:${digest(part.id)}`;
    const upload = story.db.pref<{ parts: Record<string, string>; total?: number; final?: number }>(key) ?? { parts: {} };
    if (Object.hasOwn(upload.parts, part.index) && upload.parts[part.index] !== part.data) throw new Refusal(`分段 ${part.index} 与已收内容冲突`);
    if (part.total !== undefined && upload.total !== undefined && part.total !== upload.total) throw new Refusal('分段总数冲突');
    upload.parts[part.index] = part.data;
    upload.total ??= part.total;
    if (part.final) upload.final = part.index;
    story.db.setPref(key, upload);
    const indexes = Object.keys(upload.parts).map(Number).sort((a, b) => a - b);
    const start = indexes[0] === 0 ? 0 : 1;
    const count = upload.total ?? (upload.final === undefined ? undefined : upload.final + 1 - start);
    let next = start;
    for (const index of indexes) { if (index !== next) break; next++; }
    if (!count || indexes.length < count || next - start < count)
      return { ok: true, opId, received: indexes.length, resume: `${part.id}:${next}` };
    if (indexes.length > count) throw new Refusal('分段数量大于声明的总数');
    const definition = JSON.parse(indexes.map((i) => upload.parts[i]).join('')) as MechanismDefinition;
    return definition;
  });
}

function readDefinition(story: Story, staged: Staged, input: EvolveInput, opId: string): EvolveResult | MechanismDefinition {
  if (input.definition) return input.definition;
  if (input.file) return JSON.parse(readFileSync(input.file, 'utf8').replace(/^\uFEFF/, '')) as MechanismDefinition;
  if (input.part) return receive(story, staged, input, opId);
  if (input.parentRevision) return readRevision(story, input.parentRevision).input;
  throw new Refusal('缺少机制定义、文件或分段');
}

/**
 * Compilation runs outside the story write queue. The short transaction rechecks its origin,
 * publishes the receipt and attaches only the revision id. No global state is mutated.
 */
export async function evolve(story: Story, base: LoadedPack, input: EvolveInput, compiler: IncrementalCompiler, options: EvolutionOptions = {}): Promise<EvolveResult> {
  const token = input.turnToken.trim().toUpperCase();
  const opId = input.opId || input.part?.id || randomUUID();
  const gate = evolutionGate(story, { turnToken: token, opId }, options.library);
  if (gate) return gate;
  const prior = getTurnOp(story, token, opId);
  if (prior && prior.kind !== 'evolve') throw new Refusal('该操作号已经用于另一项判定');
  if (prior?.receipt) return prior.receipt as unknown as EvolveResult;
  const staged = live(story, token);
  let cursor = 'input';
  let definition: MechanismDefinition;
  try {
    const resumed = prior?.input as unknown as EvolveInput | undefined;
    if (resumed?.definition) input = { ...input, ...resumed };
    const gate = evolutionGate(story, { turnToken: token, opId }, options.library);
    if (gate) return gate;
    const value = readDefinition(story, staged, input, opId);
    if ('received' in value) return { ...value, liveEvolution: evolutionPolicy(story, options.library) };
    definition = value as MechanismDefinition;
    if (!definition?.id) throw new Refusal('机制定义没有 id');
    if (input.sources || input.cases) definition = {
      ...definition, sources: [...new Set([...(definition.sources ?? []), ...(input.sources ?? [])])],
      cases: [...new Map([...(definition.cases ?? []), ...(input.cases ?? [])].map((test) => [test.id, test])).values()],
    };
  } catch (error) { return { ok: false, opId, errors: issues(error, cursor), resume: cursor }; }

  return once(story, token, opId, 'evolve', async () => {
    const gate = evolutionGate(story, { turnToken: token, opId }, options.library);
    if (gate) return gate;
    const op = startOp(story, staged, opId, 'evolve', { definition, dryRun: input.dryRun, parentRevision: input.parentRevision });
    if (op.receipt) return op.receipt as unknown as EvolveResult;
    op.pack = packRef(base);
    op.trigger = 'evolve';
    op.mechanismId = definition.id;
    const control = new AbortController();
    const jobs = activeJobs.get(story) ?? new Set<AbortController>();
    activeJobs.set(story, jobs);
    jobs.add(control);
    const progress = options.onProgress;
    const checkPolicy = () => {
      if (!evolutionPolicy(story, options.library).effective) control.abort(new Error('liveEvolution paused'));
      control.signal.throwIfAborted();
    };
    options = { ...options, signal: options.signal ? AbortSignal.any([options.signal, control.signal]) : control.signal,
      onProgress: p => { progress?.(p); checkPolicy(); } };
    const cursorKey = 'evolution:cursor:' + digest([token, opId]);
    const resume = story.db.pref<{ id: string; stamp: string }>(cursorKey);
    const id = resume?.id ?? randomUUID();
    const started = performance.now();
    let measured: UsageLedger | undefined;
    const measure = (ok: boolean): UsageLedger[] => {
      if (!measured) {
        measured = { category: 'live_evolution', service: 'task', model: 'local', local: true, reusable: true, ok,
          storyId: story.id, turn: staged.base, opId, requestId: digest([token, opId, started]), revisionId: id,
          bytes: Buffer.byteLength(JSON.stringify(definition)), at: Date.now(), ms: Math.round(performance.now() - started) };
        options.library?.recordUsage(measured);
      }
      return [measured];
    };
    let report = emptyReport();
    let artifact: CardMechanism | undefined;
    let file: string | undefined;
    try {
      const visited = new Set<string>();
      let compiledFor: string | undefined;
      for (;;) {
        checkPolicy();
        const current = live(story, token);
        if (current.draft.basePackVersion && current.draft.basePackVersion !== base.manifest.version ||
            current.draft.basePackId && current.draft.basePackId !== base.manifest.id) throw new Refusal('基础包版本变化，需从当前草稿接续');
        const origin = fingerprint(current);
        if (visited.has(origin)) throw new Refusal('草稿在试算中反复切回同一状态，已保留接续位置');
        visited.add(origin);
        const active = activeRevisions(story, current.base);
        const pending = draftRevisions(story, current);
        const chain = [...active, ...pending];
        const pack = layerPack(base, chain, pending.map((r) => r.id));
        const snap = snapshot(story, pack, current, op, options);
        const savedRevision = resume?.stamp === pack.effective.stamp ? readRevision(story, resume.id) : undefined;
        if (savedRevision && !artifact) {
          artifact = savedRevision.artifact;
          compiledFor = resume!.stamp;
          file = writeArtifact(story, artifact);
        }
        const previous = chain.findLast((v) => v.mechanismId === definition.id);
        const parentRevision = input.parentRevision ?? previous?.id;
        const parent = parentRevision ? readRevision(story, parentRevision) : undefined;
        if (parent && (parent.mechanismId !== definition.id || parent.basePackVersion !== pack.manifest.version))
          throw new Refusal('父修订与当前机制或基础版本不匹配');
        if (parent && parent.status === 'active' && parent.id !== previous?.id) throw new Refusal('父修订不在当前分支的有效版本上');
        if (parent && !chain.some((v) => v.id === parent.id) && parent.baseTurn !== current.base)
          throw new Refusal('候选修订与当前幕起点不同');
        cursor = 'compile';
        options.signal?.throwIfAborted();
        if (!artifact || compiledFor !== pack.effective.stamp) {
          options.onProgress?.({ phase: 'compile', detail: definition.id });
          artifact = parent && !input.definition && !input.part && !input.file && !input.cases && !input.sources
            ? parent.artifact
            : await compiler(structuredClone(definition), incrementalContext(pack, snap.state, snap.world.store.stores, options));
          if (artifact.id !== definition.id) throw new Error('编译产物与输入机制编号不符');
          compiledFor = pack.effective.stamp;
          file = writeArtifact(story, artifact);
        }
        cursor = 'dryRun';
        report = emptyReport();
        report.completed!.push('compile');
        const revision: MechanismRevision = {
          id, mechanismId: definition.id, parentRevision, storyId: story.id, baseTurn: current.base,
          basePackId: pack.manifest.id, basePackVersion: pack.manifest.version, sources: definition.sources ?? [], deps: { reads: [], writes: [] },
          input: definition, artifact, mappings: artifact.mappings ?? [], report, createdAt: op.at,
        };
        const draft = [...pending.map((r) => r.id), id];
        const candidate = layerPack(base, [...chain, revision], draft);
        // A change of action during a long trial must not discard an already compiled artifact.
        // The candidate remains inert until the final transaction attaches it to the current token.
        story.db.tx(() => {
          if (!getTurnOp(story, token, opId)) throw new Refusal('原操作已随分支移除');
          if (!savedRevision) insertRevision(story, revision, file!);
          story.db.setPref(cursorKey, { id, stamp: pack.effective.stamp });
        });
        checkPolicy();
        op.random = [];
        const migrated = await trial(story, current, pack, candidate, revision, snap, op, options, savedRevision ?? parent);
        checkPolicy();
        const updated = story.staged(token);
        if (!updated || !['staged', 'begun'].includes(updated.status)) {
          report.ok = false;
          report.resume = 'draft';
          report.errors.push({ code: 'detached', message: '原行动已结束，产物未绑定到其他行动', revisionId: id, resume: 'draft' });
        } else if (!report.cancelled && fingerprint(updated) !== origin) continue;
        const bind = report.ok && !input.dryRun && !!migrated;
        revision.status = report.cancelled ? 'cancelled' : !report.ok ? 'failed' : bind ? 'staged' : 'trial';
        op.changes = bind && migrated ? diffState(snap.state, migrated.tree, phaseSpace(pack, snap.world), phaseSpace(candidate, migrated)) : [];
        const receipt: EvolveResult = {
          liveEvolution: evolutionPolicy(story, options.library), ok: report.ok, opId, mechanismId: definition.id, revisionId: id, report, effective: bind ? candidate.effective : pack.effective,
          actions: artifact.actions.map(({ id, title, parameters, description, result }) => ({ id, title, parameters, description, result })),
          fields: artifact.fields ?? [], views: candidate.views.filter((v) => v.revisionId === id),
          ...(report.errors.length ? { errors: report.errors, resume: report.resume } : {}),
        };
        story.db.tx(() => {
          checkPolicy();
          if (bind) {
            const gate = evolutionGate(story, { turnToken: token, opId }, options.library);
            if (gate) throw new Refusal('挂入时操作已经结束');
            assertCurrent(story, current);
          }
          receipt.usage = measure(report.ok);
          insertRevision(story, revision, file!);
          if (bind && migrated) story.setStaged(token, { draft: { revisions: draft, before: snap.before, prepared: snap.prepared,
            store: migrated.store, globals: migrated.globals, tree: migrated.tree, basePackId: pack.manifest.id, basePackVersion: pack.manifest.version } });
          story.db.setPref(cursorKey, undefined);
          if (input.part) story.db.setPref(`evolution:upload:${token}:${digest(input.part.id)}`, undefined);
          finishOp(story, op, receipt, report.ok ? 'done' : revision.status);
        });
        return getTurnOp(story, token, opId)!.receipt as unknown as EvolveResult;
      }
    } catch (error) {
      const saved = getTurnOp(story, token, opId);
      if (saved?.receipt) return saved.receipt as unknown as EvolveResult;
      if (control.signal.aborted || !evolutionPolicy(story, options.library).effective) {
        const paused = pausedResult(evolutionPolicy(story, options.library), opId, report.resume ?? cursor);
        const persisted = story.db.one('SELECT id FROM mechanism_revisions WHERE id=?', id);
        if (persisted) {
          paused.revisionId = id;
          if (report.completed?.length) story.db.run("UPDATE mechanism_revisions SET status='paused',report=?,deps=? WHERE id=?",
            JSON.stringify(report), JSON.stringify(report.deps ?? op.deps), id);
        }
        return { ...paused, report, usage: measure(false) };
      }
      const diagnostics = issues(error, cursor);
      for (const item of diagnostics) item.source ??= definition.sources?.[0];
      report.ok = false;
      report.errors.push(...diagnostics);
      report.cancelled = !!options.signal?.aborted;
      report.resume ??= diagnostics[0]?.resume ?? cursor;
      const persisted = story.db.one('SELECT id FROM mechanism_revisions WHERE id=?', id);
      const result: EvolveResult = { ok: false, usage: measure(false), liveEvolution: evolutionPolicy(story, options.library), opId, mechanismId: definition.id, ...(persisted ? { revisionId: id } : {}), errors: report.errors, report, resume: report.resume };
      if (saved?.status === 'pending' && saved.bornTurn == null) finishOp(story, op, result, report.cancelled ? 'cancelled' : 'failed');
      return result;
    } finally {
      jobs.delete(control);
    }
  });
}
