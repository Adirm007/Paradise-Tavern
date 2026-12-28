/**
 * Decides what each card script is for and turns the ones that carry game logic into program modules.
 *
 * Evidence comes from two sides: static analysis (which engine events it handles, what it writes, whether it
 * builds page elements) and an observed run in the sandbox. A script can be several things at once; its logic
 * part becomes a module the engine runs per phase, its page part stays with the card's front end.
 */
import { createHash } from 'node:crypto';
import { availableParallelism, freemem } from 'node:os';
import { emptyResult, emptyWorld, runSandbox } from '../sandbox/host';
import { phaseEvents, type PhaseInput } from '../sandbox/phases';
import type { SandboxOptions, SandboxRequest, SandboxResult, SandboxTraceEntry, SandboxWorld, SchemaFacts } from '../sandbox/protocol';
import { phaseOf, type Phase } from '../shared/host-events';
import { isPlainObject, readPath, type Json } from '../shared/logic';
import type { FunctionManifest, LedgerRecord, ProgramRecord, VerificationStatus } from '../shared/pack';
import { applyOp, type StateOp } from '../shared/state-ops';
import { equalJson, mergeTrees } from '../shared/values';
import type { SourceCard } from './card-reader';
import { sliceScript, partitionScript, type ScriptLayers, type SliceResult } from './slice';
import { planVariables, openingStores, type VariablePlan } from './variables';
import { currentCache } from './cache';
import { primaryStore } from '../sandbox/protocol';
import { sameStore, storeTree, storeRef, type StoreRef, type ScopedOp } from '../core/state';
import { stateAddressKey, type BehaviorBaseline, type StateStores, type EvolutionIssue } from '../shared/pack';
import { readEventScripts, readTasks } from './xiaobaix';

export type ScriptRole = 'framework' | 'schema' | 'logic' | 'page' | 'memory' | 'stream-patch';

export interface ScriptUnit {
  id: string;
  title: string;
  code: string;
  enabled: boolean;
  buttons: { name: string; visible: boolean }[];
  data: Record<string, Json>;
  origin: 'script' | 'task' | 'bundle';
}

export interface ScriptIssue { side?: BehaviorBaseline; phase?: string; category?: string; cases?: string[]; code: string; unit: ScriptUnit; line: number; message: string; snippet: string; symbol: string | null }

export interface CompiledScript {
  unit: ScriptUnit;
  roles: Set<ScriptRole>;
  phases: Phase[];
  slice: SliceResult | null;
  probe: SandboxResult;
  program: (ProgramRecord & { code: string }) | null;
  page: boolean;
  layers?: ScriptLayers;
  pageOnlyCode: boolean;
  nativeButtons: string[];
  status: LedgerRecord['status'];
  reason: string;
  target: string | null;
}

export interface ScriptPlan {
  traces: ProbeTrace[];
  coverage: ProbeCoverage[];
  scripts: CompiledScript[];
  /** Symbols the programs hand to templates, with the program that provides each. */
  symbols: Map<string, string>;
  /** Symbol values seen in each scenario; template checks start from them. */
  symbolSamples: Record<string, Json>[];
  schema: SchemaFacts | null;
  issues: ScriptIssue[];
  runs: { phase: Phase; elapsedMs: number }[];
}

const VARIABLE_WRITERS = ['replaceMvuData', 'replaceCurrentMvuData', 'setMvuVariable', 'updateVariablesWith', 'insertOrAssignVariables', 'insertVariables', 'replaceVariables', 'deleteVariable'];
const STATE_WRITERS = [...VARIABLE_WRITERS, 'setChatMessages', 'setChatMessage', 'createChatMessages'];
const PROMPT_WRITERS = ['injectPrompts', 'setExtensionPrompt', 'uninjectPrompts'];
const LORE_WRITERS = ['updateWorldbookWith', 'replaceWorldbook', 'createWorldbookEntries', 'deleteWorldbookEntries', 'setLorebookEntries', 'updateLorebookEntriesWith', 'createLorebookEntries', 'replaceLorebookEntries'];
const GENERATORS = ['generate', 'generateRaw', 'generateQuietPrompt'];
/** Command text and event helpers that write state, lore, notes or ask the model. */
const SLASH_WRITES = /\/(?:(?:set|add|inc|dec|flush)(?:global|chat)?var|xb(?:set|add|del|push)var|setentryfield|inject|flushinjects?|gen(?:raw)?|send(?:as)?|sys)\b|\b__local\.set\b/;
/** Whether a module holds variables at all, as opposed to only touching prompts or lore. */
export const keepsState = (code: string): boolean => word(VARIABLE_WRITERS).test(code) || SLASH_WRITES.test(code);
const word = (names: string[]) => new RegExp(`\\b(?:${names.join('|')})\\b`);
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

export interface OpeningSample { id: string; stores?: StateStores; tree: Record<string, Json>; prose: string }
export interface Scenario { name: string; opening: string; phase: Phase; input: PhaseInput; world: SandboxWorld; variant?: string; gap?: string }
export interface ProbeTrace { caseId: string; opening: string; phase: string; trace: SandboxTraceEntry[] }
export interface ProbeCoverage {
  caseId: string; opening: string; phase: string; button?: string;
  source?: BehaviorBaseline; target?: BehaviorBaseline; environment?: string; differences?: string[]; errors?: EvolutionIssue[];
  status: VerificationStatus; reason?: string; moduleId?: string;
}

export function functionManifest(functions: Record<string, string>): FunctionManifest[] {
  // Hash the unnormalized spelling, never the code or the slug. Even case-folding filesystems are safe.
  return Object.entries(functions).map(([name, code]) => ({ name, file: 'rules/functions/' + sha(JSON.stringify(name)) + '.js', sha: sha(code) }));
}

function openingSamples(plan: VariablePlan, trees: Record<string, Json>[], prose: string): (OpeningSample & { gap?: string })[] {
  const out: (OpeningSample & { gap?: string })[] = Object.entries(plan.openings).map(([key, opening]) => {
    const index = Number(key);
    const tree = structuredClone(opening.init ?? plan.state.initial);
    const primary = primaryStore(plan.state);
    const stores = openingStores(plan.state.stores ?? {}, opening);
    const errors = [...opening.errors];
    for (const op of opening.ops) {
      try { applyOp(sameStore(storeRef(op, primary), primary) ? tree : storeTree(stores, storeRef(op, primary), true), op, { create: !plan.strict }); }
      catch (error) { errors.push((error as Error).message); }
    }
    return { id: 'o' + (index + 1), tree, stores, prose: opening.prose, gap: errors.join('；') };
  });
  for (const [index, tree] of trees.entries()) {
    if (!out.some((item) => equalJson(item.tree, tree))) out.push({ id: 'sample-' + index, tree, prose });
  }
  return out.length ? out : [{ id: 'o1', tree: plan.state.initial, prose }];
}

/** Each phase has its own snapshot. A button must never observe another button's hypothetical writes. */
export function buildScenarios(card: SourceCard, plan: VariablePlan, trees: Record<string, Json>[], prose: string, openings?: OpeningSample[], buttons?: Iterable<string>): Scenario[] {
  const entries = card.books.flatMap((book) => book.entries);
  const stateSamples = openings?.length ? openings : openingSamples(plan, trees, prose);
  const names = new Set(buttons ?? card.scripts.filter((script) => script.enabled).flatMap((script) => script.buttons.map((button) => button.name)));
  const out: Scenario[] = [];
  const book = { name: card.books[0]?.name ?? '', entries: entries.map((entry) => ({
    uid: entry.uid, name: entry.title, content: entry.content, enabled: entry.enabled, constant: entry.constant, keys: entry.keys, keys2: entry.keys2,
    logic: entry.logic, order: entry.order, depth: entry.depth, role: entry.role, position: entry.slot, probability: entry.probability,
  })) };
  const scripts = Object.fromEntries(card.scripts.map((script, index) => ['s' + (index + 1), script.data]));
  for (const sample of stateSamples) {
    const { id: opening, tree, prose: message } = sample;
    const { $vars, ...state } = tree;
    const primary = primaryStore(plan.state);
    const stores = sample.stores ? structuredClone(sample.stores) : openingStores(plan.state.stores ?? {}, plan.openings[Number(opening.slice(1)) - 1]);
    const root = plan.framework ? state : tree;
    applyOp(storeTree(stores, primary, true), { op: 'set', path: [], value: structuredClone(root) });
    if (plan.framework && isPlainObject($vars)) applyOp(storeTree(stores, {system:'native',scope:'chat'}, true), { op: 'set', path: [], value: structuredClone($vars) });
    const base = emptyWorld({
      framework: plan.framework, state: root, primary, stores, mappings: plan.state.mappings,
      cardName: card.name, char: card.name, user: '玩家', chatId: 'probe',
      vars: { chat: plan.framework ? isPlainObject($vars) ? $vars as Record<string, Json> : plan.state.locals : {}, global: plan.state.globals, character: {}, script: scripts, storage: {} },
      card: { name: card.name, description: card.description, personality: card.personality, scenario: card.scenario },
      chat: [{ role: 'assistant', name: card.name, text: message }], book,
    });
    const prepare = { ...base, chat: base.chat.concat({ role: 'user', name: '玩家', text: '我推开门，走进去看看里面有什么。' }) };
    const reply = { ...prepare, chat: prepare.chat.concat({ role: 'assistant', name: card.name, text: message }) };
    const add = (phase: Phase, world: SandboxWorld, input: PhaseInput, variant?: string) => {
      out.push({ name: [opening, phase, variant ?? input.button].filter(Boolean).join('·'), opening, phase, input, world, variant,
        gap: 'gap' in sample && typeof sample.gap === 'string' ? sample.gap : undefined });
    };
    add('open', base, {});
    add('prepare', prepare, { messages: prepare.chat.map(({ role, text }) => ({ role, content: text })), lastIndex: prepare.chat.length - 1 });
    add('commit', reply, { ops: [], message });
    const changes: ScopedOp[] = [];
    const extremes: ScopedOp[] = [];
    const fields = new Map(plan.fields.map(field => [stateAddressKey({ ...storeRef(field, primary), path: field.path }), field]));
    const stack: [StoreRef, string[], Json][] = [];
    for (const [system, scopes] of Object.entries(stores)) for (const [scope, tree] of Object.entries(scopes))
      stack.push([{ system, scope }, [], tree]);
    while (stack.length) {
      const [ref, path, value] = stack.pop()!;
      const field = fields.get(stateAddressKey({ ...ref, path }));
      const position = sameStore(primary, ref) ? { path } : { ...ref, path };
      if (typeof value === 'number') {
        changes.push({ op: 'inc', ...position, value: field?.step ?? 1 });
        extremes.push({ op: 'set', ...position, value: (field?.max ?? Math.abs(value)) + (field?.step ?? 1) });
      } else if (typeof value === 'boolean') changes.push({ op: 'set', ...position, value: !value });
      else if (typeof value === 'string') {
        const other = field?.values?.find(item => item !== value);
        if (other !== undefined) changes.push({ op: 'set', ...position, value: other });
      } else if (value && typeof value === 'object') {
        for (const [name, child] of Object.entries(value)) stack.push([ref, [...path, name], child as Json]);
      }
    }
    if (changes.length) add('commit', reply, { ops: changes, message }, 'changed');
    if (extremes.length && !equalJson(changes, extremes)) add('commit', reply, { ops: extremes, message }, 'boundary');
    for (const button of names) add('button', base, { button });
  }
  return out;
}

/** Re-evaluate scheduling against available CPU and memory whenever a runner exits. Never discard work. */
async function pool<T, R>(items: T[], options: SandboxOptions, work: (item: T) => Promise<R>, consume?: (item: T, result: R, index: number) => void): Promise<R[]> {
  const out: R[] = [];
  const active = new Map<number, Promise<{ index: number; result: R }>>();
  let next = 0;
  try {
    while (next < items.length || active.size) {
      if (!active.size) options.signal?.throwIfAborted();
      const capacity = Math.max(1, Math.floor(Math.min(availableParallelism(), freemem() / process.memoryUsage.rss())));
      while (!options.signal?.aborted && next < items.length && active.size < capacity) {
        const index = next++;
        active.set(index, work(items[index]!).then((result) => ({ index, result })));
      }
      // Consume in source order for reproducible JSONL and release each result immediately.
      const completed = consume ? await active.values().next().value! : await Promise.race(active.values());
      active.delete(completed.index);
      if (consume) consume(items[completed.index]!, completed.result, completed.index);
      else out[completed.index] = completed.result;
    }
  } finally { await Promise.allSettled(active.values()); }
  options.signal?.throwIfAborted();
  return out;
}

async function probeSandbox(request: SandboxRequest, options: SandboxOptions, bypassCache = false) {
  options.signal?.throwIfAborted();
  const run = async () => {
    const result = await runSandbox({ ...request, dryRun: true, trace: true }, { signal: options.signal, onProgress: options.onProgress });
    if (result.cancelled) throw Object.assign(new Error(result.error ?? '已取消'), { name: 'AbortError', checkpoint: result.checkpoint, progress: result.progress });
    return result;
  };
  const cache = bypassCache ? undefined : currentCache();
  const result = cache && Number.isFinite(request.world.seed) && Number.isFinite(request.world.now)
    ? await cache.run('probe', ['rule-sandbox', request], run) : await run();
  if (result.cancelled) throw Object.assign(new Error(result.error ?? '已取消'), { name: 'AbortError', checkpoint: result.checkpoint, progress: result.progress });
  return result;
}

const COMPARED = ['stores', 'state', 'vars', 'symbols', 'symbolFunctions', 'notes', 'lore', 'turnLore', 'loreAdded', 'messages', 'editedMessages', 'generations', 'slash', 'rejected', 'accepted', 'network', 'notices', 'missing'] as const;
export function sameOutcome(a: SandboxResult, b: SandboxResult): string | null {
  if (!a.ok || !b.ok) return `执行结果不同：${a.error ?? '成功'} / ${b.error ?? '成功'}`;
  if (a.errors.length || b.errors.length) return [a, b].map((run) => run.errors.map((item) => item.message).join('；') || '成功').join(' / ');
  for (const key of COMPARED) if (!equalJson(a[key], b[key])) return key;
  const writes = (run: SandboxResult) => run.trace?.filter((item) => item.kind === 'write' || item.kind === 'lore' || item.kind === 'effect' || item.kind === 'button');
  if (!equalJson(writes(a), writes(b))) return 'effects';
  return null;
}

const moduleOf = (unit: ScriptUnit, code: string) => ({ id: unit.id, name: unit.title, code, buttons: unit.buttons.map((button) => button.name) });

export function collectScripts(card: SourceCard, plan: VariablePlan): ScriptUnit[] {
  const units: ScriptUnit[] = card.scripts.map((script, index) => ({ id: `s${index + 1}`, title: script.name || `脚本 ${index + 1}`, code: script.content, enabled: script.enabled, buttons: script.buttons, data: script.data, origin: 'script' }));
  readTasks(card).forEach((task, index) => units.push({ id: `t${index + 1}`, title: `${task.title}（${task.note}）`, code: task.code, enabled: true, buttons: [], data: {}, origin: 'task' }));
  readEventScripts(card).forEach((task, index) => units.push({ id: `e${index + 1}`, title: `${task.title}（${task.note}）`, code: task.code, enabled: true, buttons: [], data: {}, origin: 'task' }));
  let sequence = 0;
  for (const bundle of plan.bundles) for (const [name,code] of Object.entries(bundle.scripts))
    units.push({ id: 'b' + ++sequence, title: bundle.name + '·' + name, code, enabled: true, buttons: [], data: {}, origin: 'bundle' });
  return units;
}

/** Which of these trees the card's own validator accepts; null when the card registers none. */
export async function acceptedBySchema(card: SourceCard, plan: VariablePlan, samples: Record<string, Json>[], options: SandboxOptions = {}): Promise<boolean[] | null> {
  const units = collectScripts(card, plan).filter((unit) => unit.enabled && /registerMvuSchema/.test(unit.code));
  if (!units.length) return null;
  const run = await probeSandbox({ phase: 'register', modules: units.map(unit => moduleOf(unit, partitionScript(unit.code).ruleCode)), world: emptyWorld({ framework: plan.framework, state: samples[0] ?? {} }), events: [{ kind: 'schema', samples }], silentPage: true }, options);
  if (!run.ok || run.errors.length) throw new Error(run.error ?? run.errors.map((error) => error.where + ' ' + error.message).join('；'));
  return run.schema?.registered ? samples.map((_, index) => run.schema!.samples[index]?.ok ?? false) : null;
}

export interface ScriptOptions extends SandboxOptions {
  wanted: Set<string>; trees: Record<string, Json>[]; prose: string; frontText: string;
  /** Compatibility only. Resources and the work queue determine parallelism. */
  concurrency?: number;
  openings?: OpeningSample[];
  scenarios?: Scenario[];
  rawOriginal?: SourceCard;
  onTrace?: (row: ProbeTrace) => void;
  onCase?: (result: ProbeCoverage) => void;
}

export async function compileScripts(card: SourceCard, plan: VariablePlan, options: ScriptOptions): Promise<ScriptPlan> {
  options.signal?.throwIfAborted();
  const units = collectScripts(card, plan);
  const traces: ProbeTrace[] = [];
  const saveTrace = options.onTrace ?? ((row: ProbeTrace) => { traces.push(row); });
  const coverage: ProbeCoverage[] = [];
  const cover = (item: ProbeCoverage) => { coverage.push(item); options.onCase?.(item); };
  const issues: ScriptIssue[] = [];
  for (const ref of card.sources ?? []) {
    if (ref.kind !== 'button') continue;
    cover({ caseId: ref.id, opening: ref.parent?.startsWith('opening:') ? ref.parent.slice('opening:'.length) : '',
      phase: 'page', button: ref.title, status: 'uncovered', reason: '需要页面事件环境，未在规则沙箱执行' });
  }
  const rawPlan = options.rawOriginal && planVariables(options.rawOriginal);
  const raw = rawPlan && options.rawOriginal && collectScripts(options.rawOriginal, rawPlan)
    .filter(unit => unit.enabled).map(unit => moduleOf(unit, unit.code));
  if (!units.length && !raw?.length) return { scripts: [], symbols: new Map(), symbolSamples: [], schema: null, issues, runs: [], traces, coverage };
  const scenarios = buildScenarios(card, plan, options.trees, options.prose, options.openings);
  for (const scenario of options.scenarios ?? []) scenarios.push(scenario);
  const openings = scenarios.filter((scenario) => scenario.phase === 'open');
  const probeWorld = scenarios.find((item) => item.phase === 'prepare')?.world ?? emptyWorld();
  const layers = new Map<ScriptUnit, ScriptLayers>();
  for (const unit of units) {
    try { layers.set(unit, partitionScript(unit.code)); }
    catch (error) {
      const loc = (error as {loc?:{line:number}}).loc;
      if (unit.enabled) issues.push({code:'script-syntax',unit,line:loc?.line ?? 1,message:(error as Error).message,snippet:unit.code,symbol:null});
    }
  }
  const jobs = units.flatMap((unit) => openings.map((scenario) => ({ unit, scenario })));
  // Only the selected probe is part of CompiledScript. Aggregate facts from every
  // other opening instead of retaining one complete world per (script, opening).
  interface UnitFacts {
    probe: SandboxResult; listeners: Set<string>; symbols: Set<string>; active: boolean; schema: boolean;
  }
  const byUnit = new Map<ScriptUnit, UnitFacts>();
  const buttons = new Map(openings.map((item) => [item.opening, new Set<string>()]));
  await pool(jobs, options, async ({ unit, scenario }) => {
    if (!unit.enabled || scenario.gap) return emptyResult(scenario.gap || '脚本未启用');
    const events = [...phaseEvents('open'), ...phaseEvents('prepare'), ...phaseEvents('commit', { ops: [], message: scenario.world.chat[0]?.text ?? '' })];
    if (/registerMvuSchema/.test(unit.code)) events.push({ kind: 'schema', samples: [scenario.world.state] });
    return probeSandbox({ modules: [moduleOf(unit, layers.get(unit)?.ruleCode ?? unit.code)], world: scenario.world, events }, options);
  }, ({ unit, scenario },run) => {
    const caseId = 'probe:' + unit.id + ':' + scenario.opening;
    const group = byUnit.get(unit) ?? {
      probe:run, listeners:new Set<string>(), symbols:new Set<string>(), active:false, schema:false,
    };
    if ((!group.probe.ok || group.probe.errors.length) && run.ok && !run.errors.length) group.probe = run;
    run.listeners.forEach(event => group.listeners.add(event));
    for (const name of [...Object.keys(run.symbols), ...run.symbolFunctions]) group.symbols.add(name);
    group.schema ||= Boolean(run.schema?.registered);
    group.active ||= Boolean(group.schema || group.symbols.size || run.notes.length || run.lore.length || run.turnLore.length ||
      run.generations.length || run.messages.length || run.errors.length || run.slash.length || run.network.length ||
      run.trace?.some(t => t.moduleId === unit.id && t.kind === 'write'));
    byUnit.set(unit, group);
    if (run.trace) saveTrace({ caseId, opening: scenario.opening, phase: 'probe', trace: run.trace });
    if (!run.ok || run.errors.length) cover({ caseId, opening: scenario.opening, phase: 'probe', moduleId: unit.id, status: 'uncovered', reason: run.error ?? run.errors.map((item) => item.message).join('；') });
    if (options.onTrace) delete run.trace;
    for (const event of run.listeners) if (event.startsWith('button:')) buttons.get(scenario.opening)!.add(event.slice(7));
  });
  for (const scenario of openings) for (const button of buttons.get(scenario.opening)!) {
    if (!scenarios.some((item) => item.opening === scenario.opening && item.input.button === button)) {
      scenarios.push({ ...scenario, name: scenario.opening + '·button·' + button, phase: 'button', input: { button } });
    }
  }

  const compiled: CompiledScript[] = units.map((unit) => {
    const observations = byUnit.get(unit)!;
    const { probe, active } = observations;
    const roles = new Set<ScriptRole>();
    let slice: SliceResult | null = null;
    const layer = layers.get(unit);
    const source = layer?.ruleCode ?? unit.code;
    const wanted = new Set(options.wanted);
    try {
      const first = sliceScript(source);
      for (const name of first.provides) if (options.frontText.includes(name) || units.some(other => other !== unit && other.code.includes(name))) wanted.add(name);
      slice = wanted.size ? sliceScript(source, { wanted }) : first;
    } catch (error) {
      if (unit.enabled && layer) {
        // Keep the full rule body and validate it even if the optimizer cannot produce a slice.
        issues.push({ code:'slice-mismatch', unit, line:1, message:'切片无法解析，交付完整规则并重新校验：' + (error as Error).message, snippet:'',symbol:null });
        slice = { code:source, before:source.length,after:source.length,events:[],provides:[],hosts:[],removed:{statements:0,characters:0} };
      }
    }
    const listeners = new Set([...observations.listeners, ...(slice?.events ?? []).map(event => event.name)]);
    const phases = [...new Set([...listeners].map(phaseOf).filter((phase): phase is Phase => phase !== null && phase !== 'page'))];
    for (const item of layer?.native ?? []) roles.add(item.via);
    if (observations.schema || slice?.hosts.includes('registerMvuSchema')) roles.add('schema');
    const hasLogic = Boolean(slice && (active || phases.length || listeners.size || layer?.fragments.some(f => f.layer !== 'page') ||
      slice.provides.some(name => wanted.has(name)) || slice.hosts.some(name => !['$', 'jQuery'].includes(name))));
    if (hasLogic && !roles.has('schema')) roles.add('logic');
    if (hasLogic && !phases.length) phases.push(roles.has('schema') ? 'commit' : 'open');
    const page = !!unit.enabled && Boolean(layer?.pageCode || unit.buttons.length || slice?.provides.some(name => options.frontText.includes(name)) ||
      (!hasLogic && !roles.size && unit.origin === 'script'));
    if (page) {
      roles.add('page');
      cover({ caseId: 'page:' + unit.id, opening: '', phase:'page', moduleId:unit.id, status:'uncovered', environment:'browser',
        reason:'浏览器层脚本，需实际页面事件验证' });
    }
    const pageOnlyCode = page && !!layer && (hasLogic || !!layer.native.length);
    const needsPageExports = slice?.provides.some(name => options.frontText.includes(name));
    if (pageOnlyCode && !layer.pageCode && needsPageExports) layer.pageCode = partitionScript(unit.code, true).pageCode;
    const nativeButtons = [...listeners].filter(name => name.startsWith('button:') && name !== 'button:*').map(name => name.slice(7));
    return { unit, roles, phases, slice, layers:layer, probe, program: null, page, pageOnlyCode, nativeButtons, status: 'reused', reason: '', target: null };
  });

  const logic = compiled.filter(item => item.unit.enabled && item.slice && (item.roles.has('logic') || item.roles.has('schema')));
  const runs: ScriptPlan['runs'] = [];
  const symbols = new Map<string, string>();
  const symbolSamples: Record<string, Json>[] = [];
  let schema: SchemaFacts | null = null;
  if (logic.length || compiled.some(item => item.unit.enabled) || raw?.length) {
    const compileModules = (optimized: boolean) => logic.map(item => ({
      ...moduleOf(item.unit, optimized ? item.slice!.code : item.layers!.ruleCode), phases: item.phases,
    }));
    const original = compileModules(false);
    const sliced = compileModules(true);
    const overlaid = units.filter(unit => unit.enabled).map(unit => moduleOf(unit, unit.code));
    const rawCases = new Map<string, Scenario>();
    if (options.rawOriginal && rawPlan) {
      for (const scenario of buildScenarios(options.rawOriginal, rawPlan, [], options.prose, undefined,
        scenarios.flatMap(s => s.input.button ? [s.input.button] : []))) rawCases.set(scenario.name, scenario);
      for (const scenario of options.scenarios ?? []) rawCases.set(scenario.name,scenario);
    }
    const pending: Scenario[] = [];
    const environment = 'isolated-node-vm (host facades, no browser or external delivery)';
    const owner = (id?: string) => logic.find(item => item.unit.id === id)?.unit ?? logic[0]?.unit ?? units[0]!;
    const grouped = new Map<string, ScriptIssue>();
    const errorsFor = (result: SandboxResult, side: BehaviorBaseline, phase: string, caseId: string): EvolutionIssue[] => {
      const errors: EvolutionIssue[] = result.errors.map(e => ({
        where:e.where, message:e.message, code:e.category ?? 'runtime', source:e.moduleId || result.progress?.moduleId, side, phase, caseId,
      }));
      if (!result.ok) errors.push({ message: result.error ?? '执行失败', where:result.progress?.lastEvent,
        code:'program-failed', source:result.progress?.moduleId, side, phase, caseId });
      const slash = result.trace?.filter(t => t.kind === 'effect' && t.scope === 'unsupported-slash') ?? [];
      result.slash.forEach((command, i) => errors.push({ message:'未支持的斜杠命令 ' + command, code:'slash', side, phase, caseId,
        source:slash[i]?.moduleId ?? result.progress?.moduleId }));
      return errors;
    };
    const report = (errors: EvolutionIssue[]) => {
      for (const e of errors) {
        const unit = owner(e.source);
        if (!unit) continue;
        const key = JSON.stringify([unit.id, e.phase, e.side, e.code, e.where, e.message]);
        const prior = grouped.get(key);
        if (prior) { if (!prior.cases!.includes(e.caseId!)) prior.cases!.push(e.caseId!); continue; }
        const host = /宿主接口 (\S+)/.exec(e.message)?.[1] ?? null;
        const error = { code: host ? 'host-api' : e.code === 'program-failed' ? e.code : 'program-error', unit, category:e.code,
          line:e.line ?? 1, side:e.side, phase:e.phase, cases:[e.caseId!], snippet:'', symbol:host,
          message:'「' + e.caseId + '」' + e.side + ' / ' + e.phase + ' / ' + (e.where ?? e.code) + '：' + e.message };
        grouped.set(key, error);
        issues.push(error);
      }
    };
    const compare = (scenario: Scenario, source: BehaviorBaseline, target: BehaviorBaseline, a: SandboxResult,
      b: SandboxResult, label: string, pageGap = false): ProbeCoverage => {
      const { opening, phase } = scenario;
      const caseId = label ? scenario.name + '·' + label : scenario.name;
      const left = errorsFor(a, source, phase, caseId), right = errorsFor(b, target, phase, caseId);
      const button = scenario.input.button;
      const missed = button !== undefined && [a,b].some(run => !run.trace?.some(item => item.kind === 'button' && item.name === button && item.moduleId));
      const missing = [...new Set([...a.missing,...b.missing,...a.network,...b.network])];
      const errors = [...left, ...right];
      const differences: string[] = COMPARED.filter(key => !equalJson(a[key], b[key]));
      const difference = sameOutcome(a,b);
      if (difference === 'effects') differences.push(difference);
      const browser = pageGap || a.touchesPage || b.touchesPage;
      const status: VerificationStatus = left.length ? right.length ? 'both_error' : 'source_error' :
        right.length ? 'target_error' : browser || missed || missing.length ? 'uncovered' : difference ? 'different' : 'equal';
      const reason = errors.length ? errors.map(e => e.side + ' ' + (e.where ?? '') + ' ' + e.message).join('；') :
        browser ? '浏览器部分待真实页面验证' : missed ? '没有执行该按钮的监听器' :
        missing.length ? '沙箱未提供 ' + missing.join('、') : difference ?? undefined;
      const row = { caseId, source, target, phase, opening, environment, button, status, reason,
        ...(differences.length && { differences }), ...(errors.length && { errors }) };
      cover(row);
      return row;
    };
    for (const scenario of scenarios) {
      const noInitial = logic.some(item => item.roles.has('schema')) && plan.framework && !Object.keys(scenario.world.state).length &&
        options.trees.some(tree => Object.keys(tree).length) && !options.trees.some(tree => !Object.keys(tree).length);
      if (scenario.gap || noInitial) cover({ caseId:scenario.name, opening:scenario.opening, phase:scenario.phase,
        button:scenario.input.button, status:'uncovered', environment, reason:scenario.gap || '开场未提供校验器需要的初始状态' });
      else pending.push(scenario);
    }
    const replay = (scenario: Scenario, modules: SandboxRequest['modules'], bypassCache = false) =>
      probeSandbox({ modules, phase:scenario.phase, world:scenario.world, events:phaseEvents(scenario.phase, scenario.input) }, options, bypassCache);
    const validated: Scenario[] = [];
    const changed = new Map<string, Pick<SandboxResult,'state'|'stores'|'vars'>>();
    const visited = new Set(pending.filter(s => s.phase === 'button').map(s => JSON.stringify([s.opening, s.input.button])));
    const checks: ProbeCoverage[] = [];
    const fullComparisons: ProbeCoverage[] = [];
    const remember = (run: SandboxResult) => {
      if (Object.keys(run.symbols).length) symbolSamples.push(run.symbols);
      for (const name of [...Object.keys(run.symbols), ...run.symbolFunctions]) {
        const provider = logic.find(item => byUnit.get(item.unit)!.symbols.has(name));
        if (!symbols.has(name) && (provider || logic.length)) symbols.set(name, (provider ?? logic[0]!).unit.id);
      }
    };
    const needsBrowser = compiled.some(item => item.unit.enabled && item.page && (!item.pageOnlyCode || !!item.layers?.pageCode));
    const sameProgram = !needsBrowser && !compiled.some(item => item.unit.enabled && (item.layers?.native.length || !logic.includes(item)));
    while (pending.length) {
      const batch = pending.splice(0);
      const reads = new Map<Scenario, Map<string, SandboxTraceEntry>>();
      await pool(batch, options, async scenario => {
        const rawScenario = rawCases.get(scenario.name);
        const baseline = raw && rawScenario && !rawScenario.gap ? await replay(rawScenario, raw) : undefined;
        const source = await replay(scenario, overlaid);
        const full = sameProgram && original.every((m,i) => m.code === overlaid[i]?.code && m.phases.includes(scenario.phase))
          ? source : await replay(scenario, original);
        const part = await replay(scenario, sliced);
        return { baseline, source, full, part };
      }, (scenario, {baseline, source, full, part}) => {
        const { opening, phase, name:caseId } = scenario;
        const save = (label: string, value:SandboxResult) =>
          saveTrace({ caseId: label ? caseId + '·' + label : caseId, opening, phase, trace:value.trace ?? [] });
        if (baseline) {
          save('rawOriginal', baseline);
          compare(scenario,'rawOriginal','overlaid',baseline,source,'rawOriginal→overlaid');
        } else if (raw) cover({caseId:caseId+'·rawOriginal→overlaid',opening,phase,environment,source:'rawOriginal',
          target:'overlaid',status:'uncovered',reason:'原件没有可配对的场景'});
        save('overlaid', source);
        if (full !== source) save('full',full);
        save('',part);
        const comparison = compare(scenario,'overlaid','slicedOrNative',source,part,'', needsBrowser);
        fullComparisons.push(comparison);
        const check = full === source ? comparison : compare(scenario,'overlaid','slicedOrNative',full,part,'rule-only');
        checks.push(check);
        runs.push({ phase, elapsedMs: part.elapsedMs });
        validated.push(scenario);
        if (phase === 'commit' && scenario.variant === 'changed' && full.ok && !full.errors.length)
          changed.set(opening, { state:full.state, stores:full.stores, vars:full.vars });
        if (!scenario.variant && (phase === 'prepare' || phase === 'button')) {
          const deps = new Map<string, SandboxTraceEntry>();
          for (const entry of full.trace ?? []) if (entry.kind === 'read' && entry.moduleId)
            deps.set(stateAddressKey({ system:entry.system ?? '', scope:entry.scope, path:entry.path }),entry);
          reads.set(scenario,deps);
        }
        for (const listener of full.listeners) {
          if (!listener.startsWith('button:')) continue;
          const name = listener.slice(7), key = JSON.stringify([opening,name]);
          if (visited.has(key)) continue;
          visited.add(key);
          pending.push({name:opening+'·button·'+name, opening, world:{...scenario.world, state:full.state, vars:full.vars, stores:full.stores},
            phase:'button', input:{button:name}});
        }
        remember(part);
      });
      for (const [scenario,deps] of reads) {
        const after = changed.get(scenario.opening);
        if (!after) continue;
        const before = scenario.world;
        for (const entry of deps.values()) {
          const access = (value: Pick<SandboxResult,'state'|'stores'|'vars'>) => entry.system ? value.stores?.[entry.system]?.[entry.scope] :
            entry.scope === 'state' ? value.state : value.vars[entry.scope as keyof SandboxWorld['vars']];
          if (equalJson(readPath(access(before), entry.path), readPath(access(after), entry.path))) continue;
          pending.push({ ...scenario, name: scenario.name + '·after-commit', variant: 'after-commit',
            world: { ...before, state: after.state, vars: after.vars, stores:after.stores } });
          break;
        }
      }
    }
    const useSlices = checks.length > 0 && checks.every(c => c.status === 'equal');
    if (!useSlices && logic.length) {
      const first = checks.find(c => c.status !== 'equal');
      for (const item of logic) if (item.slice!.code !== item.layers!.ruleCode || first?.errors?.length)
        issues.push({ code:'slice-mismatch', unit:item.unit, line:1, message:'「' + (first?.caseId ?? '无样本') + '」未证实裁剪等价（' +
          (first?.reason ?? first?.status ?? '未覆盖') + '），退回完整规则并重跑',snippet:'',symbol:null });
      symbolSamples.length = 0;
      symbols.clear();
      await pool(validated, options, scenario => replay(scenario,original,true), (scenario,result) => {
        const {opening,phase} = scenario, caseId = scenario.name + '·delivered';
        saveTrace({caseId,opening,phase,trace:result.trace ?? []});
        const errors = errorsFor(result,'slicedOrNative',phase,caseId);
        report(errors);
        const gaps = new Set([...result.missing, ...result.network]);
        const located = new Set<string>();
        for (const entry of result.trace ?? []) {
          if (entry.kind !== 'effect' || !['missing','network','page'].includes(entry.scope) || !entry.name) continue;
          const name = entry.name;
          if (entry.scope === 'missing' && result.pageDependencies?.some(p => p.name === name && p.moduleId === entry.moduleId)) continue;
          located.add(name);
          report([{caseId, source:entry.moduleId, phase, side:'slicedOrNative', code:entry.scope === 'page' ? 'browser' : 'host-api',
            where:entry.event,message:'宿主接口 ' + name + ' 缺少承接'}]);
        }
        for (const name of gaps) if (!located.has(name))
          report([{caseId,phase,side:'slicedOrNative',code:'host-api',message:'宿主接口 ' + name + ' 缺少承接'}]);
        cover({caseId,opening,phase,environment,target:'slicedOrNative',status:errors.length?'target_error':'uncovered',
          reason:errors.length ? errors.map(e=>e.message).join('；') : '完整交付实现已独立重跑，未据此宣称原件等价', errors});
        runs.push({phase,elapsedMs:result.elapsedMs});
        remember(result);
      });
    }
    if (logic.some(item => item.roles.has('schema'))) {
      const samples = await probeSandbox({modules:useSlices?sliced:original,phase:'register',world:probeWorld,
        events:[{kind:'schema',samples:options.trees}]},options,!useSlices);
      schema = samples.schema?.registered ? samples.schema : null;
      saveTrace({caseId:'schema', opening:'',phase:'schema',trace:samples.trace ?? []});
      const errors = errorsFor(samples,'slicedOrNative','schema','schema');
      if (!schema) errors.push({caseId:'schema',phase:'schema',side:'slicedOrNative',code:'schema',
        source:logic.find(item=>item.roles.has('schema'))!.unit.id,message:'校验器未返回结果'});
      report(errors);
      if (errors.length) cover({caseId:'schema',opening:'',phase:'schema',status:'target_error',environment,errors});
    }
    for (const item of logic) {
      const code = useSlices ? item.slice!.code : item.layers!.ruleCode;
      const provides = [...symbols].filter(([, id]) => id === item.unit.id).map(([name]) => name);
      const events = [...new Set([...item.slice!.events.filter((event) => !useSlices || event.kept).map((event) => event.name), ...byUnit.get(item.unit)!.listeners])];
      item.program = {
        id: item.unit.id, title: item.unit.title, file: `rules/modules/${item.unit.id}.js`, phases: item.phases.length ? item.phases : item.roles.has('schema') ? ['commit'] : ['prepare'], schema: item.roles.has('schema'),
        events, buttons: item.nativeButtons, provides, uses: item.slice!.hosts.filter((name) => word([...STATE_WRITERS, ...PROMPT_WRITERS, ...LORE_WRITERS, ...GENERATORS]).test(name)), silentPage: false,
        source: { script: item.unit.title, bytes: Buffer.byteLength(item.unit.code), sha: sha(item.unit.code) }, bytes: Buffer.byteLength(code), verified: { runs: validated.length, equal: useSlices && fullComparisons.every(row => row.status === 'equal'), sliced: useSlices && item.slice!.after < item.slice!.before }, code,
      };
    }
  }

  for (const item of compiled) {
    const [status, reason, target] = settle(item);
    Object.assign(item, { status, reason, target });
  }
  if (!logic.length) for (const scenario of scenarios.filter((item) => item.phase === 'button')) {
    cover({ caseId: scenario.name, opening: scenario.opening, phase: scenario.phase, button: scenario.input.button, status: 'uncovered', reason: '按钮属于页面，未在规则沙箱执行' });
  }
  options.signal?.throwIfAborted();
  return { scripts: compiled, symbols, symbolSamples, schema, issues, runs, traces, coverage };
}

function settle(item: CompiledScript): [CompiledScript['status'], string, string | null] {
  if (!item.unit.enabled) return ['kept-disabled', '原卡里就是关闭的，原样存档', null];
  if (!item.program && !item.page && item.roles.has('memory')) return ['superseded', '周期性静默生成只用于历史回注，由故事记忆简报承接', null];
  const parts: string[] = [];
  if (item.program) parts.push(item.roles.has('schema') ? '字段校验器' : `确定性模块（${item.program.phases.map((phase) => ({ open: '开局', prepare: '回合准备', commit: '提交', button: '按钮' })[phase]).join('、')}）`);
  if (item.page) parts.push('界面脚本');
  if (item.program) return ['compiled', `${parts.join('；')}；${item.program.verified.runs} 组场景${item.program.verified.equal ? '与补编规则沙箱结果一致' : '有未覆盖项，详见分层对照'}`, item.program.file];
  if (item.roles.has('framework')) return ['superseded', item.page ? '宿主变量框架；引擎原生提供同名接口，只保留界面会读取的加载状态' : '宿主变量框架；引擎原生提供同名接口', null];
  return ['reused', '界面脚本，随原卡界面运行', null];
}
