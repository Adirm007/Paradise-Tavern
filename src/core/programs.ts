/**
 * Runs a pack's compiled modules for one engine phase. Every phase gets a fresh sandbox with all modules loaded
 * in card order — the same way the compiler proved them equal to the original scripts.
 */
import { runSandbox } from '../sandbox/host';
import type { SandboxEvent, SandboxOptions } from '../sandbox/protocol';
import { digest, mappedOps, migrateState, originalPack, startsWithPath, syncMappings } from './effective-pack';
import { applyOp } from '../shared/state-ops';
import { equalJson, toJson } from '../shared/values';
import { changesToOps, diffTrees, projectPrimary, rootOf, sameStore, storeRef, storeTree, type StateSpace } from './state';
import { phaseEvents, type PhaseInput } from '../sandbox/phases';
import type { SandboxGeneration, SandboxLoreEntry, SandboxMessage, SandboxNote, SandboxResult, SandboxWorld } from '../sandbox/protocol';
import type { Phase } from '../shared/host-events';
import { isPlainObject, readPath, type Json } from '../shared/logic';
import { primaryStore } from '../sandbox/protocol';
import type { LoreRecord, StateStores, BackgroundTaskRecord } from '../shared/pack';
import type { LorePatch } from './lore';
import type { LoadedPack } from './packs';
import type { Tree } from './state';

/** What scripts keep between phases besides the state tree itself. */
export interface ScriptStore { stores?: StateStores; character: Record<string, Json>; script: Record<string, Record<string, Json>>; storage: Record<string, string> }
export const emptyStore = (): ScriptStore => ({ character: {}, script: {}, storage: {} });

export interface PhaseWorld {
  stores?: StateStores;
  /** Stable identity of the enclosing action, separate from the sandbox's ordinal. */
  instance?: string;
  tree: Tree; globals: Tree; store: ScriptStore; chat: SandboxMessage[]; user: string; char: string; sessionId: string; lore: LoreRecord[]; seed: number; now: number; answers: Record<string, string>;
  /** Entries the turn was written with, for scripts that belong to a served entry. */
  served?: string[];
}

export type Invocation = NonNullable<BackgroundTaskRecord['invocation']>;
export interface BoundGeneration extends SandboxGeneration {
  invocation: Invocation;
  taskId?: string;
  title?: string;
  revisionId?: string;
  resultSchema?: Json;
}

/** Preserve wait order rather than attempting to recover it from task ids or a current branch. */
export function replayAnswers(invocation?: Invocation, key?: string, answer?: string): Record<string, string> {
  const answers: Record<string, string> = Object.create(null);
  for (const item of invocation?.answers ?? []) {
    if (!isPlainObject(item) || typeof item.key !== 'string' || typeof item.answer !== 'string')
      throw new Error('任务答案链中的记录缺少请求键或原回答');
    answers[item.key] = item.answer;
  }
  if (key !== undefined && answer !== undefined) answers[key] = answer;
  return answers;
}

function bindGeneration(pack: LoadedPack, world: PhaseWorld, phase: Phase, request: SandboxGeneration): BoundGeneration {
  const program = pack.programs.find(v => v.id === request.moduleId) ??
    (request.moduleId === undefined && pack.programs.length === 1 ? pack.programs[0] : undefined);
  if (!program) throw new Error(`生成请求 ${request.key} 无法定位触发程序 ${request.moduleId ?? ''}`);
  const tasks = pack.tasks.filter(t => t.program === program.id && t.phases.includes(phase));
  const match = tasks.find(t => t.id === request.key || t.id === request.callSite) ??
    (request.perspective ? tasks.find(t => t.perspective === request.perspective) : undefined) ??
    (tasks.length === 1 ? tasks[0] : undefined);
  if (!match && tasks.length > 1) throw new Error(`程序 ${program.id} 的生成请求 ${request.key} 有多份任务定义，需绑定调用位置或视角`);
  const revisionId = (program as { revisionId?: string }).revisionId ?? (program.mechanismId ? pack.revisionByMechanism?.[program.mechanismId] : undefined);
  const perspective = request.perspective ?? match?.perspective;
  const callSite = request.callSite ?? request.key;
  const instance = digest([world.sessionId, world.instance ?? [world.seed, world.now], phase, program.id, request.instance, perspective, revisionId]);
  const resultSchema = request.schema ?? match?.result;
  return { ...request, moduleId: program.id, taskId: match?.id, title: match?.title, perspective, revisionId, resultSchema,
    schema: resultSchema ?? null, invocation: { program: program.id, callSite, instance,
      answers: Object.entries(world.answers).map(([key, answer]) => ({ key, answer })) } };
}

export function phaseSpace(pack: LoadedPack, world: Pick<PhaseWorld, 'tree' | 'globals' | 'stores' | 'store'>): StateSpace | undefined {
  const snapshot = world.stores ?? world.store.stores ?? pack.state.stores;
  const mappings = pack.mappings ?? pack.state.mappings;
  if (!snapshot && !mappings?.some(m => m.system || m.scope || m.fromSystem || m.fromScope || m.toSystem || m.toScope) &&
      !pack.mechanisms?.some(m => Object.keys(m.stores ?? {}).length)) return;
  const primary = primaryStore(pack.state);
  const space = { stores: structuredClone(snapshot ?? {}), primary };
  projectPrimary(world.tree, space);
  const bind = (system: string, scope: string, value: Tree) => {
    const root = storeTree(space.stores, { system, scope }, true);
    applyOp(root, { op: 'set', path: [], value });
  };
  bind('native', 'global', world.globals);
  bind('helper', 'character', world.store.character);
  for (const [id, value] of Object.entries(world.store.script)) bind('helper', 'script:' + id, value);
  return space;
}

export function exportSpace(world: Pick<PhaseWorld, 'tree' | 'store' | 'globals'>, space?: StateSpace) {
  if (!space) return;
  projectPrimary(world.tree, space);
  world.store.stores = space.stores;
  world.globals = space.stores.native?.global ?? world.globals;
  world.store.character = space.stores.helper?.character ?? world.store.character;
  for (const [scope, tree] of Object.entries(space.stores.helper ?? {}))
    if (scope.startsWith('script:')) Object.defineProperty(world.store.script, scope.slice(7), { value: tree, writable: true, enumerable: true, configurable: true });
}

export interface PhaseOutcome {
  stores?: StateStores;
  trace?: SandboxResult['trace']; diagnostics?: SandboxResult['diagnostics']; checkpoint?: SandboxResult['checkpoint'];
  progress?: SandboxResult['progress']; cancelled?: boolean; effects?: Json[]; dryRun?: boolean; schema?: SandboxResult['schema'];
  ran: boolean; tree: Tree; globals: Tree; store: ScriptStore; symbols: Tree; notes: SandboxNote[]; notices: string[]; lore: { uid: number; patch: LorePatch }[]; turnLore: { uid: number; patch: LorePatch }[];
  generations: BoundGeneration[]; messages: { role: string; text: string }[]; rejected: { op: string; reason: string }[]; prose: string | null; errors: string[]; elapsedMs: number;
}

/** The variable framework keeps its tree under one root; everything else a script stores sits beside it. */
export function splitTree(tree: Tree, framework: boolean): { state: Tree; vars: Tree } {
  if (!framework) return { state: tree, vars: {} };
  const { $vars, ...state } = tree;
  return { state, vars: isPlainObject($vars) ? ($vars as Tree) : {} };
}

export const joinTree = (state: Tree, vars: Tree, framework: boolean): Tree => (framework && Object.keys(vars).length ? { ...state, $vars: vars } : state);

const loreEntry = (record: LoreRecord): SandboxLoreEntry => ({ uid: record.uid, name: record.title, content: record.text, enabled: record.enabled, constant: record.constant, keys: record.keys, keys2: record.keys2, logic: record.logic, depth: record.depth, role: record.role, order: record.order, probability: record.probability });

const patchOf = (patch: Record<string, Json>): LorePatch => {
  const out: LorePatch = {};
  if (typeof patch.enabled === 'boolean') out.enabled = patch.enabled;
  if (typeof patch.constant === 'boolean') out.constant = patch.constant;
  if (typeof patch.content === 'string') out.content = patch.content;
  if (typeof patch.name === 'string') out.title = patch.name;
  if (typeof patch.order === 'number') out.order = patch.order;
  if (Array.isArray(patch.keys)) out.keys = patch.keys.map(String);
  return out;
};

export const hasPhase = (pack: LoadedPack, phase: Phase): boolean => pack.programs.some((item) => item.phases.includes(phase) || (item.schema && (phase === 'commit' || phase === 'open')));

export interface PhaseOptions extends SandboxOptions {
  events?: SandboxEvent[];
  dryRun?: boolean;
  trace?: boolean;
  onSandbox?: (result: SandboxResult) => void;
}

/** A validator that rejects unknown keys only receives the card's own part of the state. */
export function cardProjection(pack: LoadedPack, tree: Tree): Tree {
  const base = originalPack(pack);
  const value = structuredClone(tree);
  const declared = base.schema.fields.filter(v => sameStore(storeRef(v, primaryStore(pack.state)), primaryStore(pack.state))).map((f) => f.path);
  const protectedKeys = (pack.mappings ?? []).map((m) => m.to);
  const owned = (path: string[]) => readPath(base.state.initial, path) !== undefined ||
    declared.some((pattern) => pattern.length >= path.length && path.every((p, i) => pattern[i] === '*' || pattern[i] === p)) ||
    protectedKeys.some((target) => startsWithPath(target, path) || startsWithPath(path, target));
  for (const m of pack.mechanisms ?? []) {
    const paths = [...Object.keys(m.initial ?? {}).map((p) => [p]), ...(m.fields ?? []).map((f) => f.path), ...(m.mappings ?? []).map((v) => v.from)];
    for (const full of paths) {
      for (let i = 1; i <= full.length; i++) {
        const path = full.slice(0, i);
        if (owned(path)) continue;
        if (readPath(value, path) !== undefined) applyOp(value, { op: 'remove', path });
        break;
      }
    }
  }
  return value;
}

export function sandboxEffects(result: SandboxResult): Json[] {
  const intents: Json[] = [];
  // Keep event order and identity. Do not put prompts, message bodies or URL credentials in inspection.
  for (const event of result.trace ?? []) if (event.kind === 'effect') intents.push(toJson(event));
  for (const request of result.generations) intents.push({ kind: 'generation', key: request.key, parts: request.prompts.length });
  for (const item of result.messages) intents.push({ kind: 'message', role: item.role, chars: item.text.length });
  for (const item of result.editedMessages) intents.push({ kind: 'edit', index: item.index, chars: item.text.length });
  for (const name of ['network', 'slash'] as const) if (result[name].length) intents.push({ kind: name, count: result[name].length });
  return intents;
}

/** Verify the final computed tree too: declarative rules may run after the card's commit hooks. */
export async function validatePrograms(pack: LoadedPack, world: PhaseWorld, control: PhaseOptions, prior?: Tree): Promise<string[]> {
  const ids = new Set(pack.mechanisms?.flatMap((m) => m.programs.map((p) => p.id)));
  const errors: string[] = [];
  for (const extension of [false, true]) {
    const programs = pack.programs.filter((p) => ids.has(p.id) === extension);
    if (!programs.some((p) => p.schema)) continue;
    const tree = extension ? world.tree : cardProjection(pack, world.tree);
    const sample = splitTree(tree, pack.manifest.state.framework).state;
    const priorSample = prior ? splitTree(extension ? prior : cardProjection(pack, prior), pack.manifest.state.framework).state : undefined;
    const samples = priorSample ? [sample, priorSample] : [sample];
    const result = await executePhase({ ...pack, programs }, 'commit', { ...world, tree }, {},
      { ...control, dryRun: true, events: [{ kind: 'schema', samples }] });
    errors.push(...result.errors);
    const verdict = result.schema?.samples[0];
    const before = priorSample ? result.schema?.samples[1] : undefined;
    if (!verdict) errors.push(`未取得字段校验结果：${programs.filter((m) => m.schema).map((m) => m.id).join('、')}`);
    else if (!verdict.ok) {
      const partial = Boolean(before && priorSample && (!before.ok || !Object.keys(priorSample).length));
      if (partial) {
        const known = new Set(before!.wrong ?? []);
        const wrong = (verdict.wrong ?? verdict.issues).filter((issue) => !known.has(issue));
        errors.push(...wrong);
      } else errors.push(...(verdict.issues.length ? verdict.issues : ['卡内字段校验失败']));
    } else if (!equalJson(verdict.value, sample)) errors.push('字段结算结果与卡内校验后的值不一致');
  }
  return errors;
}

export async function runPhase(pack: LoadedPack, phase: Phase, world: PhaseWorld, input: PhaseInput & PhaseOptions = {}, options: PhaseOptions = {}): Promise<PhaseOutcome> {
  const control = { ...input, ...options };
  control.signal?.throwIfAborted();
  const mappings = pack.mappings ?? pack.state.mappings ?? [];
  const space = phaseSpace(pack, world);
  let tree = structuredClone(world.tree);
  if (phase === 'open' && !control.events) {
    const baseMappings = pack.state.mappings ?? [];
    if (baseMappings.some(m => m.mode && m.mode !== 'alias')) tree = migrateState(tree, {
      id: '@state', title: '@state', actions: [], rules: [], programs: [], functions: {}, mappings: baseMappings,
    }, mappings, space);
    for (const item of pack.mechanisms ?? []) tree = migrateState(tree, item, mappings, space);
  }
  syncMappings(tree, mappings, undefined, space);
  const prior = structuredClone(space);
  let ops = mappedOps(input.ops ?? [], mappings, space?.primary).filter(op => {
    const root = rootOf(tree, space, op, true);
    if (root === tree) return true;
    applyOp(root, op, { create: true });
    return false;
  });
  world = { ...world, tree, globals: structuredClone(world.globals), store: structuredClone(world.store), stores: space?.stores };
  exportSpace(world, space);
  if (pack.manifest.state.framework && ops.some((op) => op.path[0] === '$vars' || (op.op === 'move' && op.from[0] === '$vars'))) {
    // Chat locals are siblings of stat_data. Never feed them to the framework validator.
    const after = structuredClone(tree);
    for (const op of ops) applyOp(after, op, { create: true });
    ops = changesToOps(diffTrees(tree, after), after).filter((op) => op.path[0] !== '$vars');
    if (after.$vars === undefined) delete tree.$vars; else tree.$vars = after.$vars;
  }
  const programs = pack.programs;
  const extensionIds = new Set(pack.mechanisms?.flatMap((m) => m.programs.map((p) => p.id)));
  const strictCard = pack.mechanisms?.length && programs.some((p) => p.schema && !extensionIds.has(p.id));
  if (!strictCard) {
    if (!space && mappings.length && ops.length && hasPhase(pack, phase)) {
      const requested = structuredClone(tree);
      for (const op of ops) applyOp(requested, op, { create: true });
      const mirrored = syncMappings(structuredClone(requested), mappings, tree);
      // Script listeners must see the new value at either name on the very same event.
      ops = [...ops, ...changesToOps(diffTrees(requested, mirrored), mirrored)];
    }
    const outcome = await executePhase(pack, phase, { ...world, tree }, { ...input, ops }, control);
    const actual = phaseSpace(pack, outcome);
    outcome.tree = syncMappings(outcome.tree, mappings, tree, actual, prior);
    exportSpace(outcome, actual);
    outcome.stores = outcome.store.stores;
    return outcome;
  }
  // Keep private mechanism fields outside a closed card schema, then give its actual changes
  // to the extension scripts. No event is run twice on the same module.
  const baseTree = cardProjection(pack, tree);
  const requested = structuredClone(tree);
  for (const op of ops) applyOp(requested, op, { create: true });
  const projected = cardProjection(pack, requested);
  const baseOps = equalJson(tree, baseTree) && equalJson(requested, projected) ? ops : changesToOps(diffTrees(baseTree, projected), projected);
  const common = { ...pack, programs: programs.filter((p) => !extensionIds.has(p.id)) };
  const first = await executePhase(common, phase, { ...world, tree: baseTree }, { ...input, ops: baseOps }, control);
  if (first.errors.length || first.cancelled) return first;
  if (first.ran) {
    for (const op of changesToOps(diffTrees(projected, first.tree), first.tree)) applyOp(requested, op, { create: true });
    const actual = phaseSpace(pack, first);
    first.tree = syncMappings(requested, mappings, tree, actual, prior);
    exportSpace(first, actual);
    first.stores = first.store.stores;
  } else first.tree = tree;
  const extra = { ...pack, programs: programs.filter((p) => extensionIds.has(p.id)) };
  if (!extra.programs.length || (!control.events && !hasPhase(extra, phase))) return first;
  const second = await executePhase(extra, phase, { ...world, tree: first.tree, globals: first.globals, store: first.store, stores: first.stores },
    { ...input, ops: first.ran ? [] : ops }, control);
  const next = phaseSpace(pack, second);
  second.tree = syncMappings(second.tree, mappings, first.tree, next, phaseSpace(pack, first));
  exportSpace(second, next);
  second.stores = second.store.stores;
  return { ...second, schema: second.schema?.registered ? second.schema : first.schema, symbols: { ...first.symbols, ...second.symbols }, prose: second.prose ?? first.prose,
    elapsedMs: first.elapsedMs + second.elapsedMs, notes: [...first.notes, ...second.notes], notices: [...first.notices, ...second.notices],
    lore: [...first.lore, ...second.lore], turnLore: [...first.turnLore, ...second.turnLore], messages: [...first.messages, ...second.messages],
    generations: [...first.generations, ...second.generations], rejected: [...first.rejected, ...second.rejected],
    trace: [...(first.trace ?? []), ...(second.trace ?? [])], effects: [...(first.effects ?? []), ...(second.effects ?? [])],
    diagnostics: [...(first.diagnostics ?? []), ...(second.diagnostics ?? [])] };
}

async function executePhase(pack: LoadedPack, phase: Phase, world: PhaseWorld, input: PhaseInput, control: PhaseOptions): Promise<PhaseOutcome> {
  const framework = pack.manifest.state.framework;
  const idle: PhaseOutcome = { ran: false, tree: world.tree, globals: world.globals, store: world.store, symbols: {}, notes: [], notices: [], lore: [], turnLore: [], generations: [], messages: [], rejected: [], prose: null, errors: [], elapsedMs: 0 };
  if (!control.events && !hasPhase(pack, phase)) return idle;
  const { state, vars } = splitTree(world.tree, framework);
  const card = pack.card as Record<string, Json>;
  const sandboxWorld: SandboxWorld = {
    ...(world.stores || world.store.stores ? { stores: phaseSpace(pack, world)?.stores, primary: primaryStore(pack.state) } : {}),
    mappings: pack.mappings ?? pack.state.mappings,
    framework, state: structuredClone(state), vars: { chat: structuredClone(vars), global: structuredClone(world.globals), character: structuredClone(world.store.character), script: { ...Object.fromEntries(pack.ui.scripts.map((item) => [item.id, structuredClone(item.data)])), ...structuredClone(world.store.script) }, storage: { ...world.store.storage } },
    chat: world.chat, user: world.user, char: world.char, cardName: pack.manifest.title, chatId: world.sessionId, card, book: pack.lore.length ? { name: String(card.book ?? ''), entries: world.lore.map(loreEntry) } : null, now: world.now, seed: world.seed, answers: world.answers,
    ...(world.served ? { served: world.lore.filter((item) => world.served!.includes(item.id)).map((item) => item.uid) } : {}),
  };
  const registration = control.events?.every(e => e.kind === 'schema') === true;
  const result = await runSandbox({ phase: registration ? 'register' : phase, modules: pack.programs.map(item => {
    const owners = pack.tasks.filter(task => task.program === item.id && task.phases.includes(phase));
    return { id: item.id, name: item.title, code: item.code, buttons: item.buttons, phases: item.phases,
      perspective: owners.length === 1 ? owners[0]!.perspective : undefined, registrationOnly: registration || !item.phases.includes(phase) };
  }), world: sandboxWorld,
    events: control.events ?? phaseEvents(phase, input), silentPage: pack.programs.some((item) => item.silentPage),
    signal: control.signal, onProgress: control.onProgress, dryRun: control.dryRun, trace: control.trace });
  control.onSandbox?.(result);
  const evidence = { trace: result.trace, diagnostics: result.diagnostics, progress: result.progress, checkpoint: result.checkpoint,
    cancelled: result.cancelled, dryRun: result.dryRun, effects: sandboxEffects(result), schema: result.schema };
  if (!result.ok) return { ...idle, ...evidence, ran: true, errors: [`规则模块没有跑成：${result.error ?? '未知原因'}`, ...result.errors.map((e) => `${e.where}：${e.message}`)], elapsedMs: result.elapsedMs };
  return { ran: true, ...evidence, ...readResult(result, world, framework, input.message ?? null, pack, phase) };
}

function readResult(result: SandboxResult, world: PhaseWorld, framework: boolean, message: string | null, pack: LoadedPack, phase: Phase): Omit<PhaseOutcome, 'ran'> {
  const edited = message !== null ? result.editedMessages.filter((item) => item.index === world.chat.length - 1).at(-1)?.text ?? null : null;
  const stores = world.stores || world.store.stores ? result.stores : undefined;
  return {
    stores, tree: joinTree(result.state, framework ? result.vars.chat : {}, framework), globals: result.vars.global, store: { ...(stores ? { stores } : {}), character: result.vars.character, script: result.vars.script, storage: result.vars.storage },
    symbols: result.symbols, notes: result.notes.filter((item) => item.content.trim()), notices: result.notices.map((item) => item.text),
    lore: [...result.lore.map((item) => ({ uid: item.uid, patch: patchOf(item.patch) })), ...result.loreAdded.map((item) => ({ uid: item.uid, patch: { added: true, title: item.name, content: item.content, enabled: item.enabled, constant: item.constant, keys: item.keys } as LorePatch }))],
    turnLore: result.turnLore.map((item) => ({ uid: item.uid, patch: patchOf(item.patch) })), generations: result.generations.map(g => bindGeneration(pack, world, phase, g)), messages: result.messages,
    rejected: result.rejected.map((item) => ({ op: item.op.path.join('.'), reason: item.reason })), prose: edited, errors: [...result.errors.map((item) => `${item.where}：${item.message}`), ...(result.slash.length ? [`卡内脚本用了这里没有的斜杠命令：${[...new Set(result.slash)].join('；')}`] : [])], elapsedMs: result.elapsedMs,
  };
}
