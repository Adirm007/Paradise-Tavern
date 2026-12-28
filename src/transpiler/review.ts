/** The workshop owns the mutable ledger. Packs carry an immutable snapshot of it. */
import { randomUUID, createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { layerPack, mappedOps, originalPack, syncMappings } from '../core/effective-pack';
import { fillTree, prepareWorld, renderResolved, seedNumber, templateBase } from '../core/compose';
import type { LoadedPack } from '../core/packs';
import { emptyStore, type PhaseWorld } from '../core/programs';
import { runStage, stageErrors, type StageOutcome, type StageRequest } from '../core/stage-runner';
import { projectPrimary, rootOf, sameStore, storeRef, type ScopedOp } from '../core/state';
import { primaryStore, type SandboxOptions } from '../sandbox/protocol';
import { BEHAVIOR_BASELINES, verifiedRun, type BehaviorBaseline, type BehaviorCase, type BehaviorComparison, type BehaviorRun, type BehaviorStep,
  type CardMechanism, type DependencyGraph, type EvolutionIssue, type PackRef, type ReviewAnnotation, type ReviewLedger, type ReviewProgress,
  type SourceRef, type SubjectiveFeedback } from '../shared/evolution';
import { formatPath, isPlainObject, parsePath, readPath, type Json } from '../shared/logic';
import { equalJson, mergeTrees, parseTree } from '../shared/values';
import { applyOp } from '../shared/state-ops';
import { fillNames } from '../shared/rewrite';
import { openingStores, readOpening } from './variables';
import { jsonChunks, writeJsonFile } from './trace-store';
import { behaviorSchema } from './incremental';
import type { OpeningSample } from './scripts';

type Tree = Record<string, Json>;
type Range = [number, number];
type Coverage = ReviewLedger['coverage'][string];
export interface Reading {
  id: string; title: string; kind: string; hash: string; offset: number; end: number; total: number;
  stale: boolean; enabled: boolean; related: string[];
}
export interface ReviewSession extends ReviewLedger {
  queue: Reading[];
  /** Save prior edges too, otherwise removing a writer erases the evidence for rechecking its readers. */
  links: [string, string][];
  context: Record<string, string>;
  staleCases: string[];
  resolved?: string[];
  pack?: PackRef;
  implementations?: Record<string, string>;
  owners?: Record<string, string>;
  unresolved?: string[];
}
export interface ReviewUpdate {
  coverage?: Record<string, Partial<Coverage>>;
  read?: { id: string; hash?: string; start?: number; end?: number }[];
  annotations?: ReviewAnnotation[];
  cases?: BehaviorCase[];
  questions?: string[];
  conflicts?: string[];
  resolved?: string[];
  focus?: string[];
  subjective?: SubjectiveFeedback[];
}

const strings = z.array(z.string());
const annotation = z.strictObject({
  id: z.string().nonempty(), kind: z.enum(['fact', 'observation', 'inference', 'design']), text: z.string().nonempty(),
  sources: strings, dependsOn: strings.optional(), conflicts: strings.optional(), cases: strings.optional(), stale: z.boolean().optional(),
  openings: strings.optional(), scenes: strings.optional(), original: z.string().optional(), preserve: strings.optional(),
  enhancement: z.string().optional(), counterEvidence: strings.optional(), unresolved: strings.optional(), mechanisms: strings.optional(),
});
const feedback = z.strictObject({ by: z.enum(['writer', 'player', 'reviewer']), text: z.string().trim().nonempty(),
  excerpt: z.string().optional(), comparison: z.string().optional(), caseId: z.string().optional(), runIds: strings.optional(), at: z.number().optional() });
const caseInput = behaviorSchema.extend({ subjective: z.array(feedback).optional(), declared: behaviorSchema.shape.result });
const offset = z.number().int().nonnegative();
const updateSchema = z.object({
  coverage: z.record(z.string(), z.object({
    hash: z.string().optional(), complete: z.boolean().optional(), stale: z.boolean().optional(),
    ranges: z.array(z.tuple([offset, offset])).optional(),
  })).optional(),
  read: z.array(z.object({ id: z.string(), hash: z.string().optional(), start: offset.optional(), end: offset.optional() })).optional(),
  annotations: z.array(annotation).optional(), cases: z.array(caseInput).optional(), subjective: z.array(feedback).optional(),
  questions: strings.optional(), conflicts: strings.optional(), resolved: strings.optional(), focus: strings.optional(),
});
const lengthOf = (item: SourceRef) => item.text?.length ?? ((item.end ?? item.bytes ?? 0) - (item.start ?? 0));
const version = (ref: SourceRef) => createHash('sha256').update(JSON.stringify([ref.enabled, ref.title, ref.systems,
  ref.parent, ref.overrides, 'activation' in ref ? ref.activation : null])).digest('hex');

export function readReview(file: string): ReviewSession | undefined {
  if (!existsSync(file)) return;
  const raw = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  if (!raw?.coverage || !raw.progress || !raw.annotations || !raw.cases) throw new Error('审读台账结构无效 ' + file);
  updateSchema.omit({ cases: true, coverage: true }).parse(raw);
  for (const item of raw.cases) caseInput.omit({ declared: true, result: true }).strip().parse(item);
  return raw as ReviewSession;
}

export function writeReview(file: string, ledger: ReviewLedger): void {
  const dir = path.dirname(path.resolve(file));
  if (path.basename(dir) === 'review' && existsSync(path.join(dir, '..', 'integrity.json'))) {
    throw new Error('成品包内是只读快照，请使用工作区中的审读台账');
  }
  mkdirSync(dir, { recursive: true });
  const temp = path.join(dir, '.' + randomUUID() + '.tmp');
  try {
    writeJsonFile(temp, ledger);
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

/** Only an explicit read marks coverage. Empty text also has to be acknowledged. */
function intervals(id: string, total: number, input: Range[]): Range[] {
  const merged: Range[] = [];
  for (const [start, end] of input.sort((a, b) => a[0] - b[0])) {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || end > total) {
      throw new Error(id + ' 阅读范围无效 [' + start + ',' + end + ')，总长 ' + total);
    }
    if (start === end && total) continue;
    const last = merged.at(-1);
    if (!last || start > last[1]) merged.push([start, end]);
    else last[1] = Math.max(last[1], end);
  }
  return merged;
}

function dependencies(graph: DependencyGraph, sources: readonly SourceRef[]): [string, string][] {
  const parents = new Map(sources.map(v => [v.id, v.parent]));
  const links = new Map<string, [string, string]>();
  for (const edge of graph.edges) {
    if (edge.kind === 'order') continue;
    // A call site depends on the callee. A read edge already points from data to reader.
    const reverse = edge.kind === 'call' && edge.source === edge.from ||
      edge.kind === 'reference' && edge.source === edge.from && parents.has(edge.to);
    if (parents.get(edge.to) === edge.from && edge.kind === 'reference') continue;
    const pair: [string, string] = reverse ? [edge.to, edge.from] : [edge.from, edge.to];
    links.set(JSON.stringify(pair), pair);
  }
  return [...links.values()];
}

function indexLinks(links: [string, string][]) {
  const outgoing = new Map<string, Set<string>>();
  for (const [from, to] of links) {
    let next = outgoing.get(from);
    if (!next) outgoing.set(from, next = new Set());
    next.add(to);
  }
  return outgoing;
}

function reachable(roots: Iterable<string>, links: Map<string, Set<string>>): Set<string> {
  const visited = new Set(roots);
  for (const item of visited) for (const to of links.get(item) ?? []) visited.add(to);
  return visited;
}

// Only results returned by this runner can enter a new ledger as execution receipts.
// Existing disk snapshots are checked against their own pack, inputs and source versions.
const receipts = new WeakSet<BehaviorCase>();
function digest(value: unknown) {
  const hash = createHash('sha256');
  for (const chunk of jsonChunks(value)) hash.update(chunk);
  return hash.digest('hex');
}
const mechanismHash = ({ cases: _cases, ...runtime }: CardMechanism) => digest(runtime);
interface ReviewContext { pack: PackRef; mechanisms: CardMechanism[] }
function predictionOf({ result: _result, declared: _declared, runs: _runs, comparisons: _comparisons, subjective: _feedback, ...input }: BehaviorCase) {
  return input;
}

function intact(test: BehaviorCase, run: BehaviorRun) {
  if (run.stale || run.caseId !== test.id || !run.pack || !run.sourceHashes || !Array.isArray(run.observations) ||
      run.id !== digest({ ...run, id: '' })) return false;
  if (run.environment?.endsWith(' · counterfactual')) return true;
  return run.inputFingerprint === digest([predictionOf(test), run.sourceHashes, run.opening, run.seed, run.now]);
}

function supportsResult(test: BehaviorCase, run: BehaviorRun) {
  if (run.environment?.endsWith(' · counterfactual') || !intact(test, run)) return false;
  if (test.result?.status !== 'equal') return true;
  const value = run.observations.at(-1)?.value;
  return isPlainObject(value) && equalJson(value.state, test.result.actual) &&
    (!hasExpectation(test.expected) || matches(value.state, test.expected!));
}

export function reviewProgress(ledger: ReviewLedger, queue: Reading[] = []): ReviewProgress {
  const { pack, implementations, owners, unresolved } = ledger as ReviewSession;
  const rows = Object.values(ledger.coverage);
  const read = rows.filter(v => v.complete && !v.stale).length;
  const stale = rows.filter(v => v.stale).length;
  const invalid = ledger.annotations.filter(v => v.stale).length;
  const interpreted = ledger.annotations.filter(v => !v.stale && v.kind !== 'design').length;
  const designs = ledger.annotations.filter(v => v.kind === 'design' && !v.stale);
  const implemented = designs.filter(v => {
    const ids = [...(v.mechanisms ?? []), ...(v.cases ?? []).flatMap(id => owners?.[id] ?? [])];
    return ids.length && ids.every(id => Object.hasOwn(implementations ?? {}, id));
  }).length;
  const baselines: ReviewProgress['baselines'] = { rawOriginal: 0, overlaid: 0, slicedOrNative: 0, installed: 0 };
  const valid = new Set<string>();
  const sourceHash = (id: string) => ledger.coverage[id]?.hash;
  let executed = 0, uncovered = 0;
  for (const test of ledger.cases) {
    const current = (test.runs ?? []).filter(v => !v.environment?.endsWith(' · counterfactual') && intact(test, v) && pack && v.pack.id === pack.id &&
      v.pack.version === pack.version && v.observations.length && Object.entries(v.sourceHashes ?? {}).every(([id, hash]) => sourceHash(id) === hash));
    if (current.length) executed++;
    for (const run of current) baselines[run.baseline] = (baselines[run.baseline] ?? 0) + 1;
    const verified = pack && verifiedRun(test, pack, sourceHash);
    if (verified && supportsResult(test, verified)) valid.add(test.id);
    else if (!current.length || !test.result || test.result.status === 'uncovered') uncovered++;
  }
  const verified = valid.size;
  const failed = ledger.cases.length - verified - uncovered;
  const open = ledger.questions.length + ledger.conflicts.length + (unresolved?.length ?? 0);
  const phase = stale ? '复查来源' : read < rows.length ? '审读来源' : invalid || open ? '核对依据'
    : !designs.length ? '玩法设计' : implemented < designs.length ? '实现设计'
    : !verified || uncovered || failed ? '预测对照' : '审读与对照完成';
  const cursor = queue[0]?.id ?? ledger.annotations.find(v => v.stale)?.id ?? unresolved?.[0] ?? ledger.cases.find(v => !valid.has(v.id))?.id;
  return {
    phase, total: rows.length, read, stale, verified, uncovered, interpreted, implemented, executed,
    declared: ledger.cases.length, engineVerified: verified, baselines,
    subjective: (ledger.subjective?.length ?? 0) + ledger.cases.reduce((n, c) => n + (c.subjective?.length ?? 0), 0),
    ...(cursor && { cursor }),
    status: phase === '审读与对照完成' ? 'complete' : read || stale || ledger.annotations.length || rows.some(v => v.ranges.length) ? 'paused' : 'pending',
    detail: '结论 ' + ledger.annotations.length + '，待复核 ' + invalid + '，问题与分歧 ' + open + '，差异或错误 ' + failed,
  };
}

export function mergeReview(sources: readonly SourceRef[], graph: DependencyGraph, saved?: ReviewLedger, update: ReviewUpdate = {}, contextPack?: ReviewContext): ReviewSession {
  const patch: ReviewUpdate = updateSchema.parse({ ...update, cases: undefined });
  patch.cases = update.cases?.map(test => receipts.has(test) ? test : caseInput.parse(test));
  const prior = saved as Partial<ReviewSession> | undefined;
  const refs = new Map(sources.map(v => [v.id, v]));
  const links = dependencies(graph, sources);
  const context = Object.fromEntries(sources.map(v => [v.id, version(v)]));
  const affected = new Set<string>();
  if (prior) {
    for (const [id, old] of Object.entries(prior.coverage ?? {})) {
      if (refs.get(id)?.hash !== old.hash || (prior.context?.[id] && prior.context[id] !== context[id])) affected.add(id);
    }
    for (const ref of sources) if (!prior.coverage?.[ref.id]) affected.add(ref.id);
  }
  const dirty = reachable(affected, indexLinks([...links, ...(prior?.links ?? [])]));
  // Reading one page performs no probe. Retain previously observed relations until a relevant input changes.
  if (prior?.links && !graph.edges.some(v => v.evidence === 'observation')) {
    const existing = new Set(links.map(pair => JSON.stringify(pair)));
    for (const pair of prior.links) {
      if (!dirty.has(pair[0]) && !dirty.has(pair[1]) && !existing.has(JSON.stringify(pair))) links.push(pair);
    }
  }
  const coverage: ReviewLedger['coverage'] = Object.create(null);
  for (const ref of sources) {
    const old = prior?.coverage?.[ref.id];
    const stale = !!old && dirty.has(ref.id);
    coverage[ref.id] = old && !stale ? structuredClone(old) : { hash: ref.hash, ranges: [], complete: false, ...(stale && { stale: true }) };
  }
  function record(id: string, change: Partial<Coverage>) {
    const ref = refs.get(id);
    if (!ref) throw new Error('阅读记录没有对应来源 ' + id);
    if (change.hash !== undefined && ref.hash !== change.hash) throw new Error('来源版本已经变化 ' + id);
    const row = coverage[id]!, total = lengthOf(ref);
    const incoming = change.ranges ?? [];
    if (change.complete && !incoming.length) incoming.push([0, total]);
    row.ranges = intervals(id, total, [...row.ranges, ...incoming]);
    row.complete = row.ranges.length === 1 && row.ranges[0]![0] === 0 && row.ranges[0]![1] === total;
    if (change.complete && !row.complete) throw new Error(id + ' 阅读记录仍有空档');
    if (row.complete) delete row.stale;
  }
  for (const [id, change] of Object.entries(patch.coverage ?? {})) record(id, change);
  for (const read of patch.read ?? []) {
    const total = refs.has(read.id) ? lengthOf(refs.get(read.id)!) : 0;
    record(read.id, { hash: read.hash, ranges: [[read.start ?? 0, read.end ?? total]] });
  }

  const notes = new Map((prior?.annotations ?? []).map(v => [v.id, structuredClone(v)]));
  const cases = new Map((prior?.cases ?? []).map(v => [v.id, structuredClone(v)]));
  const refreshed = new Set<string>();
  const staleCases = new Set(prior?.staleCases ?? []);
  const resolved = new Set([...(prior?.resolved ?? []), ...(patch.resolved ?? [])]);
  for (const key of [...(patch.questions ?? []), ...(patch.conflicts ?? [])]) resolved.delete(key);
  const conflicts = new Set(prior?.conflicts ?? []);
  const explicit = new Set(patch.annotations?.map(v => v.id));
  for (const item of patch.annotations ?? []) {
    const old = notes.get(item.id);
    if (old && !equalJson(old, item)) dirty.add(item.id);
    notes.set(item.id, item);
  }
  const pack = contextPack?.pack ?? prior?.pack;
  const implementations = contextPack ? Object.fromEntries(contextPack.mechanisms.map(m => [m.id, mechanismHash(m)])) : prior?.implementations;
  const owners = contextPack ? Object.fromEntries(contextPack.mechanisms.flatMap(m => (m.cases ?? []).map(c => [c.id, m.id]))) : prior?.owners;
  const changedMechanisms = new Set<string>();
  for (const [id, hash] of Object.entries(prior?.implementations ?? {})) if (implementations?.[id] !== hash) changedMechanisms.add(id);
  for (const test of patch.cases ?? []) {
    const old = cases.get(test.id);
    if (receipts.has(test)) {
      refreshed.add(test.id);
      staleCases.delete(test.id);
      cases.set(test.id, structuredClone(test));
      continue;
    }
    const input = predictionOf(test);
    const declaration = test.result ?? test.declared;
    const partial = Object.keys(input).every(k => k === 'id');
    const changed = old && !partial && !equalJson(predictionOf(old), input);
    if (changed) dirty.add(test.id);
    cases.set(test.id, {
      ...old, ...(partial && old ? {} : input), id: test.id,
      ...(declaration && { declared: { ...declaration, origin: 'declared' as const } }),
      ...(test.subjective && { subjective: test.subjective }),
    });
  }
  const references: [string, string][] = [];
  const missing = new Set<string>();
  const absent = (id: string, dependency: string) => { missing.add(id + ' → ' + dependency); dirty.add(id); };
  for (const note of notes.values()) {
    for (const id of [...note.sources, ...(note.dependsOn ?? [])]) {
      references.push([id, note.id]);
      if (!refs.has(id) && !notes.has(id) && !cases.has(id)) absent(note.id, id);
    }
    for (const id of note.cases ?? []) {
      references.push([id, note.id]);
      if (!cases.has(id)) absent(note.id, id);
    }
    for (const id of note.mechanisms ?? []) {
      if (changedMechanisms.has(id)) dirty.add(note.id);
      if (!implementations?.[id]) absent(note.id, id);
    }
    for (const other of note.conflicts ?? []) conflicts.add([note.id, other].sort().join(' ↔ '));
  }
  for (const test of cases.values()) {
    for (const id of test.sources ?? []) {
      references.push([id, test.id]);
      if (!refs.has(id)) absent(test.id, id);
    }
    if (test.result && (test.result.origin !== 'engine' ||
        test.result.status !== 'uncovered' && !test.runs?.some(v => v.id === test.result!.runId && supportsResult(test, v)))) {
      if (test.result.origin === 'engine') dirty.add(test.id);
      test.declared = { ...test.result, origin: 'declared' };
      delete test.result;
    }
    if (refreshed.has(test.id)) continue;
    const priorOwner = prior?.owners?.[test.id];
    if (priorOwner && (priorOwner !== owners?.[test.id] || changedMechanisms.has(priorOwner))) dirty.add(test.id);
    for (const run of test.runs ?? []) {
      if (run.stale) continue;
      if (Object.entries(run.sourceHashes ?? {}).some(([id, hash]) => dirty.has(id) || refs.get(id)?.hash !== hash) ||
          Object.keys(run.mechanismVersions ?? {}).some(id => changedMechanisms.has(id))) dirty.add(test.id);
    }
  }
  const invalid = reachable(dirty, indexLinks(references));
  for (const note of notes.values()) if (invalid.has(note.id) && !explicit.has(note.id)) note.stale = true;
  for (const test of cases.values()) {
    if (refreshed.has(test.id)) continue;
    const run = test.runs?.find(v => v.id === test.result?.runId);
    const outdated = run && (run.stale || pack?.id !== run.pack.id || pack?.version !== run.pack.version);
    if (!invalid.has(test.id) && !outdated) continue;
    if (invalid.has(test.id)) {
      for (const entry of test.runs ?? []) entry.stale = true;
      staleCases.add(test.id);
    }
    delete test.result;
  }
  const annotations = [...notes.values()];
  const questions = new Set([...(prior?.questions ?? []), ...(patch.questions ?? [])]);
  for (const item of patch.conflicts ?? []) conflicts.add(item);
  for (const item of resolved) { questions.delete(item); conflicts.delete(item); }
  const adjacent = indexLinks([...links, ...links.map(([a, b]): [string, string] => [b, a])]);
  const focus = new Set(patch.focus ?? []);
  const last = patch.read?.at(-1)?.id ?? prior?.progress?.cursor;
  if (last) focus.add(last);
  const near = new Set<string>();
  for (const id of focus) for (const to of adjacent.get(id) ?? []) near.add(to);
  const queue: Reading[] = [];
  for (const ref of sources) {
    const row = coverage[ref.id]!;
    if (row.complete && !row.stale) continue;
    const total = lengthOf(ref);
    const offset = row.ranges[0]?.[0] === 0 ? row.ranges[0][1] : 0;
    const end = row.ranges.find(([start]) => start > offset)?.[0] ?? total;
    queue.push({ id: ref.id, kind: ref.kind, title: ref.title, hash: ref.hash, offset, end, total, stale: !!row.stale,
      enabled: ref.enabled, related: [...(adjacent.get(ref.id) ?? [])] });
  }
  const rank = (v: Reading) => [
    v.stale, !!coverage[v.id]?.ranges.length, focus.has(v.id), near.has(v.id), v.enabled,
    !['metadata', 'asset'].includes(refs.get(v.id)!.kind), v.related.length,
  ].map(Number);
  queue.sort((a, b) => {
    const x = rank(a), y = rank(b);
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return y[i]! - x[i]!;
    return 0;
  });
  const result: ReviewSession = {
    coverage, annotations, cases: [...cases.values()], questions: [...questions], conflicts: [...conflicts],
    pack, implementations, owners, unresolved: [...missing],
    subjective: [...new Map([...(prior?.subjective ?? []), ...(patch.subjective ?? [])].map(v => [digest(v), v])).values()],
    progress: { phase: '', total: 0, read: 0 }, links, context, queue, staleCases: [...staleCases], resolved: [...resolved],
  };
  result.progress = reviewProgress(result, queue);
  if (patch.read?.length || patch.coverage || patch.annotations?.length || patch.questions?.length || patch.conflicts?.length || patch.resolved?.length || patch.subjective?.length) {
    result.updatedAt = Date.now();
  } else if (prior?.updatedAt) result.updatedAt = prior.updatedAt;
  return result;
}

function matches(value: unknown, expected: Json): boolean {
  if (!isPlainObject(expected)) return equalJson(value, expected);
  return isPlainObject(value) && Object.entries(expected).every(([key, item]) => Object.hasOwn(value, key) && matches(value[key], item));
}

export interface CaseOptions extends SandboxOptions {
  samples: OpeningSample[];
  rawOriginal?: LoadedPack;
  overlaid?: LoadedPack;
  installed?: LoadedPack;
  sourceIds?: ReadonlyMap<string, readonly string[]>;
  sourceHash?: (id: string) => string | undefined;
  onCase?: (item: BehaviorCase) => void;
}

const hasExpectation = (v: Json | undefined): boolean =>
  v !== undefined && (!isPlainObject(v) || Object.values(v).some(item => hasExpectation(item as Json)));

function stepsOf(input: BehaviorCase): BehaviorStep[] {
  if (input.steps?.length) return input.steps;
  const phase = input.phase ?? 'commit';
  return [{ phase, action: input.action, event: input.event, params: input.params, perspective: input.perspective }];
}

async function initialWorld(input: BehaviorCase, pack: LoadedPack, run: BehaviorRun, options: CaseOptions): Promise<PhaseWorld> {
  const opening = pack.openings.find(o => o.id === run.opening);
  const sample = options.samples.find(o => o.id === run.opening);
  if (!opening && (!sample || pack.openings.length)) throw new Error('开场不存在 ' + run.opening);
  const cast = { user: '玩家', char: pack.manifest.title, persona: '' };
  const { user, char } = cast;
  const primary = primaryStore(pack.state);
  const stores = openingStores(pack.state.stores ?? {}, opening);
  const globals = structuredClone(stores.native?.global ?? pack.state.globals);
  const sessionId = 'review';
  const seed = String(run.seed), now = run.now;
  const render = (tree: Tree, record: Parameters<import('../core/template-env').TemplateHost['text']>[0]) =>
    renderResolved({ ...templateBase(pack, { id: sessionId }, cast, [], { globals, stores, symbols: {}, lore: pack.lore, seed, now, turn: 0 }), tree },
      pack.functions, host => host.text(record), { signal: options.signal, onProgress: options.onProgress, dryRun: true });
  let tree = fillTree(structuredClone(opening ? pack.state.initial : sample!.tree), cast) as Tree;
  for (const template of pack.state.templates) {
    const parsed = parseTree(await render(tree, { text: '', body: template.body }));
    if (!parsed) throw new Error('初始变量模板无法解析 ' + template.source);
    mergeTrees(tree, parsed.value);
  }
  const raw = fillNames(opening?.body ? await render(tree, { text: opening.raw, body: opening.body }) : opening?.raw ?? sample!.prose, cast);
  const read = opening?.body ? readOpening(raw, { state: pack.state, bundle: null }) : undefined;
  if (read?.errors.length) throw new Error(read.errors.join('，'));
  const initial = read?.init ? mergeTrees(structuredClone(opening?.init ?? {}), read.init) : opening?.init;
  if (initial) tree = fillTree(initial, cast) as Tree;
  if (pack.state.framework && stores.native?.chat && Object.keys(stores.native.chat).length) tree.$vars = structuredClone(stores.native.chat);
  else if (!pack.state.stores) tree = mergeTrees(structuredClone(pack.state.locals), tree);
  const space = { primary, stores };
  const ops = (read ? [...(opening?.bundleOps ?? []), ...read.ops] : opening?.ops ?? []) as unknown as ScopedOp[];
  const mappings = pack.mappings ?? pack.state.mappings ?? [];
  syncMappings(tree, mappings, undefined, space);
  for (const op of mappedOps(ops, mappings, primary)) {
    applyOp(rootOf(tree, space, op, true), fillTree(op as unknown as Json, cast) as unknown as ScopedOp,
      { create: !pack.schema.strict || !sameStore(storeRef(op, primary), primary) });
  }
  mergeTrees(tree, structuredClone(input.before ?? {}));
  projectPrimary(tree, space);
  run.before = structuredClone(tree);
  return { tree, globals: stores.native?.global ?? globals, user, char, chat: [{ role: 'assistant', name: char, text: raw }],
    lore: pack.lore, store: { ...emptyStore(), stores }, sessionId, seed: typeof run.seed === 'number' ? run.seed : seedNumber(seed), now, answers: {} };
}

type Trial = { run: BehaviorRun; actual?: Tree };
async function replay(input: BehaviorCase, pack: LoadedPack, side: BehaviorBaseline, options: CaseOptions, control?: string): Promise<Trial> {
  const { id, version } = pack.manifest;
  const steps = stepsOf(input);
  const seed = input.seed ?? 1;
  const sourceHashes = Object.fromEntries((input.sources ?? []).map(key => [key, options.sourceHash?.(key) ?? '']));
  const opening = input.opening?.replace(/^opening:/, '') ?? pack.openings[0]?.id ?? options.samples[0]?.id ?? '';
  const remember = (key: string) => {
    for (const id of options.sourceIds?.get(key) ?? [key]) {
      const hash = options.sourceHash?.(id);
      if (hash) sourceHashes[id] = hash;
    }
  };
  remember('opening:' + opening);
  const mechanismVersions: Record<string, string> = {};
  const run: BehaviorRun = {
    id: '', caseId: input.id, pack: { id, version }, baseline: side, opening, before: {},
    seed, now: input.now ?? 0, steps, perspective: input.perspective, sourceHashes, mechanismVersions,
    inputFingerprint: '',
    environment: (side === 'installed' ? 'PackStore.install/load' : side === 'slicedOrNative' ? 'compiled rules' : 'unsliced source') +
      ' · isolated stage runner + sandbox' + (control ? ' · ' + control + ' · counterfactual' : ''), observations: [],
  };
  const errors: EvolutionIssue[] = [];
  let phase = 'open';
  const fail = (message: string) => errors.push({ where: input.id + '/' + side + '/' + phase, message, source: input.sources?.[0],
    phase, side, caseId: input.id, resume: input.id });
  let actual: Tree | undefined;
  try {
    const signal = options.signal;
    const shared = { signal, onProgress: options.onProgress, dryRun: true, trace: true };
    const world = await initialWorld(input, pack, run, options);
    let before = structuredClone(world.tree), prepared = structuredClone(before);
    let beforeStores = structuredClone(world.store.stores), preparedStores = structuredClone(beforeStores);
    let triggered: string[] = [], symbols: Tree = {};
    let turn = 0, active = false;
    const journal = new Map<string, StageOutcome>();
    const applied = new Set<string>();
    const touched = new Set<string>();
    function observe(value: unknown, step?: BehaviorStep) {
      // Only JSON crosses the snapshot boundary. Keep intent, not a live callback or clock measurement.
      run.observations.push({ phase, value: JSON.parse(JSON.stringify({ state: world.tree, stores: world.store.stores, globals: world.globals, ...value as Tree })),
        perspective: step?.perspective ?? input.perspective, worldTime: step?.worldTime });
    }
    async function stage(kind: StageRequest['phase'], step: BehaviorStep = { phase: 'open' }) {
      phase = kind!;
      if (kind !== 'check' && kind !== 'settle') {
        for (const module of pack.programs) if (module.phases.some(p => p === kind || kind === 'schedule' && p === 'commit'))
          remember('script:' + module.id);
      }
      const args = Array.isArray(step.params) ? step.params : step.params === undefined ? [] : [step.params];
      const events = step.event && kind !== 'button' && kind !== 'check' ? [{ kind: 'emit' as const, name: step.event, args }] : undefined;
      const turnToken = 'review-' + turn;
      const key = step.opId && JSON.stringify([turnToken, step.opId]);
      const out = await runStage({ ...shared, pack, stage: 'review-verify', phase: kind, world, turn, seed: String(seed),
        before, prepared, beforeStores, preparedStores, symbols, triggered, journal, turnToken, opId: step.opId,
        action: step.action, params: step.params, events, input: { button: step.event, message: '', lastIndex: world.chat.length - 1 },
        onRead: k => { if (k.startsWith('revision:')) touched.add(k.slice(9)); },
      });
      const issues = stageErrors(out);
      if (issues.length) throw new Error(issues.join('，'));
      if (key && applied.has(key)) { observe({ replayed: step.opId }, step); return; }
      if (key) applied.add(key);
      Object.assign(world, { tree: out.tree, store: out.store, globals: out.globals });
      triggered = out.triggered;
      symbols = out.symbols;
      const result = out.phase;
      observe({ ...(kind === 'open' && { greeting: world.chat[0]?.text }), fired: out.fired, triggered,
        notices: out.notices, messages: result?.messages ?? [], prose: result?.prose,
        lore: result?.lore ?? [], notes: result?.notes ?? [], effects: result?.effects ?? [], tasks: result?.generations ?? [] }, step);
      if (kind === 'open' || kind === 'commit') {
        before = structuredClone(world.tree);
        beforeStores = structuredClone(world.store.stores);
        prepared = structuredClone(before);
        preparedStores = structuredClone(beforeStores);
        triggered = [];
        active = false;
        turn++;
      }
    }
    async function prepare(step: BehaviorStep) {
      phase = 'prepare';
      for (const module of pack.programs) if (module.phases.includes('prepare')) remember('script:' + module.id);
      const action = step.action ?? '';
      world.chat = [...world.chat, { role: 'user', name: world.user, text: action }];
      const out = await prepareWorld({ ...shared, pack, world, seed: String(seed), depth: turn, action, symbols, triggered, tree: before });
      if (out.problems.length) throw new Error(out.problems.join('，'));
      const served = out.active.map(v => v.record.id);
      for (const id of served) remember('lore:' + id);
      for (const { record } of out.sections) {
        const name = record.id === 'examples' ? 'example' : record.id === 'depth' ? 'instruction' : record.id;
        remember(record.preset ? 'preset:' + record.preset.identifier : 'section:' + name);
      }
      if (served.length) for (const rule of pack.regexes) if (rule.enabled && (rule.scope === 'prompt' || rule.scope === 'both')) {
        remember('regex:' + rule.id + '/find');
        remember('regex:' + rule.id);
      }
      Object.assign(world, { tree: out.tree, store: out.store, globals: out.globals, lore: out.lore, served });
      prepared = structuredClone(out.prepared ?? out.tree);
      preparedStores = structuredClone(world.store.stores);
      triggered = out.ruleTriggers ?? [];
      symbols = out.symbols;
      active = true;
      observe({ served, lore: out.active.map(v => v.text), sections: out.sections.map(v => v.text), notes: out.notes,
        notices: out.notices, triggered, tasks: out.generations, loreEdits: out.loreEdits }, step);
    }
    await stage('open');
    for (const step of steps) {
      signal?.throwIfAborted();
      if (!['open', 'prepare', 'commit', 'button', 'check', 'schedule', 'settle'].includes(step.phase))
        throw new Error('无法执行阶段 ' + step.phase);
      if (step.phase === 'open') {
        if (step.event) await stage('open', step);
        else if (step.action) await stage('check', step);
        continue;
      }
      if (!active && ['check', 'prepare', 'commit'].includes(step.phase)) await prepare(step);
      if (step.action && step.phase !== 'schedule') await stage('check', step);
      if (step.phase === 'check' || step.phase === 'prepare' && !step.event) continue;
      if (step.phase === 'commit') world.chat = [...world.chat, { role: 'assistant', name: world.char, text: '' }];
      await stage(step.phase as StageRequest['phase'], step.phase === 'schedule' ? step :
        { ...step, action: undefined, opId: step.action ? undefined : step.opId });
    }
    for (const m of pack.mechanisms ?? []) {
      if (!(touched.has(m.id) || m.cases?.some(c => c.id === input.id) || m.programs.length || m.rules.length ||
          m.mappings?.length || m.stores || m.initial && Object.keys(m.initial).length)) continue;
      mechanismVersions[m.id] = mechanismHash(m);
      m.sources?.forEach(remember);
    }
    actual = world.tree;
  } catch (error) {
    options.signal?.throwIfAborted();
    fail((error as Error).message);
  }
  if (errors.length) run.errors = errors;
  run.inputFingerprint = digest([predictionOf(input), sourceHashes, opening, seed, run.now]);
  run.id = digest(run);
  return { run, actual };
}

function compare(left: Trial | undefined, right: Trial | undefined, source: BehaviorBaseline, target: BehaviorBaseline): BehaviorComparison {
  const errors = [...(left?.run.errors ?? []), ...(right?.run.errors ?? [])];
  const a = left?.run.observations ?? [], b = right?.run.observations ?? [];
  const differences: Json[] = [];
  if (left && right) for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (!equalJson(a[i], b[i])) differences.push({ index: i, source: a[i]?.phase ?? null, target: b[i]?.phase ?? null });
  }
  const status = !left || !right ? 'uncovered' : !left.actual ? !right.actual ? 'both_error' : 'source_error' :
    !right.actual ? 'target_error' : differences.length ? 'different' : 'equal';
  return { source, target, status, sourceRunId: left?.run.id, targetRunId: right?.run.id,
    ...(differences.length && { differences }), ...(errors.length && { errors }) };
}

/** Same inputs, independent worlds. Only a real, gate-checked PackStore installation can supply the last side. */
export async function verifyCases(base: LoadedPack, cases: BehaviorCase[], options: CaseOptions): Promise<BehaviorCase[]> {
  const full = layerPack(base, []);
  const results: BehaviorCase[] = [];
  const { installed } = options;
  if (installed && (installed.manifest.id !== base.manifest.id || installed.manifest.version !== base.manifest.version))
    throw new Error('实装版本与本次试跑不符');
  for (const test of cases) {
    options.signal?.throwIfAborted();
    const errors: EvolutionIssue[] = [];
    const fail = (where: string, message: string) => errors.push({ where: test.id + '/' + where, caseId: test.id,
      source: test.sources?.[0], message, resume: test.id });
    const owner = base.mechanisms?.find(m => m.cases?.some(c => c.id === test.id));
    const comparePaths = [...(test.changed ?? []), ...(test.unchanged ?? [])];
    const predicted = hasExpectation(test.expected) || comparePaths.some(key => key.trim().length);
    const absent = test.sources?.filter(id => !options.sourceHash?.(id)) ?? [];
    const trials: Partial<Record<BehaviorBaseline, Trial>> = {};
    let control: Trial | undefined, withdrawal: Trial | undefined;
    const variant = test.variant;
    if (absent.length) fail('sources', '来源不存在 ' + absent.join('、'));
    else if (predicted || test.action || test.phase || test.steps?.length || test.event) {
      const sides = { rawOriginal: options.rawOriginal, overlaid: options.overlaid, slicedOrNative: full, installed };
      for (const side of BEHAVIOR_BASELINES) {
        const pack = sides[side];
        if (pack) trials[side] = await replay(test, pack, side, options);
      }
      if (variant !== undefined) {
        const changes = isPlainObject(variant) && ['before', 'opening', 'event', 'action', 'params', 'phase', 'steps'].some(k => k in variant);
        const alternate: BehaviorCase = changes ?
          { ...test, ...variant as Tree, ...(isPlainObject((variant as Tree).before) &&
            { before: mergeTrees(structuredClone(test.before ?? {}), (variant as Tree).before as Tree) }) } as BehaviorCase : { ...test, params: variant };
        if (test.steps && (!changes || !('steps' in (variant as Tree)) && 'params' in (variant as Tree))) {
          alternate.steps = test.steps.map(step => step.action || step.event ? { ...step, params: alternate.params } : step);
        }
        control = await replay(alternate, full, 'slicedOrNative', options, 'variant');
      }
      if (owner || !control && comparePaths.length) {
        const root = originalPack(base);
        const reference = owner ? layerPack({ ...root, mechanisms: root.mechanisms?.filter(m => m.id !== owner.id) }, []) : full;
        const absentAction = (id?: string) => id && (!owner || !reference.actions.some(a => a.id === id || a.title === id));
        const remove = <T extends { action?: string; event?: string }>(step: T) => ({
          ...step, ...(absentAction(step.action) && { action: undefined }), ...(!owner && step.event && { event: undefined }),
        });
        const alternate = { ...remove(test), steps: test.steps?.map(remove) };
        if (!owner && equalJson(stepsOf(alternate), stepsOf(test))) fail('variant', '应变与不变项缺少可对照的选择或机制');
        else withdrawal = await replay(alternate, reference, 'slicedOrNative', options, 'withdraw ' + (owner?.id ?? 'choice'));
        control ??= withdrawal;
      }
    }
    const comparisons = BEHAVIOR_BASELINES.slice(1).map((target, i) => {
      const source = BEHAVIOR_BASELINES[i]!;
      return compare(trials[source], trials[target], source, target);
    });
    const chosen = trials.installed ?? trials.slicedOrNative;
    const actual = chosen?.actual, baseline = control?.actual;
    if (chosen?.run.errors) errors.push(...chosen.run.errors);
    if (control?.run.errors) errors.push(...control.run.errors);
    if (withdrawal !== control && withdrawal?.run.errors) errors.push(...withdrawal.run.errors);
    if (installed && chosen && comparisons.at(-1)?.status !== 'equal') fail('installed', '实装与编译产物的逐阶段观察不一致');
    if (actual && hasExpectation(test.expected) && !matches(actual, test.expected!)) fail('expected', '实际值与预测不符');
    if (baseline && actual) for (const flag of ['changed', 'unchanged'] as const) for (const key of test[flag] ?? []) {
      const parts = parsePath(key);
      const left = readPath(baseline, parts), right = readPath(actual, parts);
      if (!key.trim() || left === undefined && right === undefined) fail(flag, '缺少可比较路径 ' + formatPath(parts));
      else if (equalJson(left, right) === (flag === 'changed')) fail(flag, formatPath(parts) + (flag === 'changed' ? ' 应改变' : ' 应保持'));
    }
    const sourceFailed = !!control && !baseline;
    const status = !chosen ? 'uncovered' : !actual ? sourceFailed ? 'both_error' : 'target_error' : sourceFailed ? 'source_error'
      : errors.length ? 'different' : predicted ? 'equal' : 'uncovered';
    const runs = Object.values(trials).map(v => v.run);
    if (control) runs.push(control.run);
    if (withdrawal && withdrawal !== control) runs.push(withdrawal.run);
    const result: BehaviorCase = { ...test, runs, comparisons,
      result: { status, origin: 'engine', runId: chosen?.run.id, ...(baseline && { baseline }), ...(actual && { actual }), ...(errors.length && { errors }) } };
    receipts.add(result);
    results.push(result);
    options.onCase?.(result);
  }
  return results;
}
