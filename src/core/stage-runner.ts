/** One isolated transition for compilation, branch previews and live play. Publication is a separate transaction. */
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import { primaryStore, type SandboxEvent } from '../sandbox/protocol';
import type { PhaseInput } from '../sandbox/phases';
import type { Phase } from '../shared/host-events';
import { formatPath, isPlainObject, readPath, type Json } from '../shared/logic';
import type { ActionRecord, RuleRecord, StateStores, TurnOpRecord } from '../shared/pack';
import { equalJson } from '../shared/values';
import { digest, mappedOps, startsWithPath, syncMappings } from './effective-pack';
import { applyGuarded, changesToOps, diffState, diffTrees, FieldIndex, rootOf, sameStore, storeRef,
  type Actor, type Change, type Rejection, type ScopedOp, type StateSpace, type Tree } from './state';
import { RuleRunner } from './rules';
import { exportSpace, phaseSpace, runPhase, validatePrograms, type PhaseWorld, type PhaseOutcome, type PhaseOptions, type ScriptStore } from './programs';
import type { LoadedPack } from './packs';
import type { Row } from './db';
import type { Story, Staged } from './story';
import { Refusal } from './refusal';

export type Stage = Phase | 'check' | 'schedule' | 'task-callback' | 'settle' | 'dryRun' | 'review-verify';
export interface StageRequest extends PhaseOptions {
  pack: LoadedPack;
  stage: Stage;
  /** Subphase of a rehearsal or task replay. */
  phase?: Phase | 'check' | 'schedule' | 'settle';
  world: PhaseWorld;
  before?: Tree;
  prepared?: Tree;
  beforeStores?: StateStores;
  preparedStores?: StateStores;
  seed: string;
  turn: number;
  symbols?: Tree;
  extra?: Record<string, unknown>;
  actor?: Actor;
  ops?: ScopedOp[];
  action?: string;
  params?: Json;
  input?: PhaseInput;
  modules?: boolean;
  /** Trigger ledger and last state consumed by hooks, carried by a draft through previews. */
  triggered?: string[];
  settled?: Tree;
  onRead?: (key: string) => void;
  onRandom?: (value: number) => void;
  opId?: string;
  turnToken?: string;
  /** A private, per-rehearsal replay log. Durable operations use the transaction journal below. */
  journal?: Map<string, StageOutcome>;
}

export interface StageOutcome {
  tree: Tree; globals: Tree; store: ScriptStore; symbols: Tree;
  before: Tree; prepared: Tree; state: Tree;
  phase?: PhaseOutcome; action?: ActionRecord;
  changes: Change[]; accepted: ScopedOp[]; rejected: Rejection[];
  errors: string[]; violations: string[]; fired: string[]; triggered: string[];
  refused: string | null; notices: string[]; completed: string[];
}

export const triggerKey = (rule: RuleRecord) => JSON.stringify([rule.phase, rule.mechanismId, rule.memberId ?? rule.id]);

const validators = new WeakMap<object, ReturnType<AjvJsonSchemaValidator['getValidator']>>();
/** One validator per declaration, even across cards that happen to reuse a JSON Schema $id. */
export function validateValue(schema: Json | undefined, value: unknown, where: string) {
  if (schema == null || schema === true) return;
  if (!isPlainObject(schema)) throw new Refusal(where + '：不符合声明的 JSON Schema');
  let validate = validators.get(schema);
  if (!validate) {
    validate = new AjvJsonSchemaValidator().getValidator(schema);
    validators.set(schema, validate);
  }
  const result = validate(value);
  if (!result.valid) throw new Refusal(where + '：' + result.errorMessage);
}

const indexes = new WeakMap<LoadedPack['schema'], FieldIndex>();
export function fieldIndex(pack: LoadedPack): FieldIndex {
  let index = indexes.get(pack.schema);
  const primary = primaryStore(pack.state);
  if (!index || !sameStore(index.primary, primary)) {
    index = new FieldIndex(pack.schema.fields, primary);
    indexes.set(pack.schema, index);
  }
  return index;
}

/** Validate computed changes, including a new object or an array written as a single value. */
export function fieldErrors(pack: LoadedPack, before: Tree, next: Tree, prior?: StateSpace, space?: StateSpace): string[] {
  const errors = new Set<string>();
  const index = fieldIndex(pack);
  const extensions = (pack.mechanisms ?? []).flatMap(m => m.fields ?? []);
  for (const change of diffState(before, next, prior, space)) {
    const ref = storeRef(change, index.primary);
    const source = rootOf(before, prior ?? { primary: index.primary, stores: {} }, ref);
    const dest = rootOf(next, space, change);
    const pending = [change.path];
    while (pending.length) {
      const path = pending.pop()!;
      const value = readPath(dest, path);
      const old = readPath(source, path);
      if (value === undefined || equalJson(value, old)) continue;
      if (value && typeof value === 'object') for (const key of Object.keys(value)) pending.push([...path, key]);
      const rules = [index.rule({ ...ref, path }), ...extensions.filter(v =>
        sameStore(storeRef(v, index.primary), ref) && v.path.length === path.length && v.path.every((part, i) => part === '*' || part === path[i]))];
      for (const rule of rules) {
        if (!rule || rule.origin === 'inferred' || value === null && rule.nullable) continue;
        const valid = rule.type === 'any' || (rule.type === 'array' ? Array.isArray(value) : rule.type === 'integer' ? Number.isInteger(value) :
          rule.type === 'object' ? isPlainObject(value) : typeof value === rule.type);
        let reason: string | undefined;
        if (!valid) reason = `需要 ${rule.type}`;
        else if (typeof value === 'number' && (!Number.isFinite(value) || value < (rule.min ?? -Infinity) || value > (rule.max ?? Infinity)))
          reason = `${value} 不在 ${rule.min ?? '−∞'}~${rule.max ?? '∞'} 内`;
        else if (typeof value === 'number' && typeof old === 'number' && rule.step && Math.abs(value - old) > rule.step)
          reason = `单次变动超过 ${rule.step}`;
        else if (rule.values?.length && !rule.values.some(allowed => equalJson(value, allowed))) reason = '不符合字段可选值';
        if (reason) errors.add(`${ref.system}/${ref.scope} ${formatPath(path)}：${reason}`);
      }
    }
  }
  return [...errors];
}

export function resolveAction(pack: LoadedPack, name: string): ActionRecord {
  const direct = pack.actions.find(a => a.id === name);
  if (direct) return direct;
  const named = pack.actions.filter(a => a.title === name);
  if (named.length === 1) return named[0]!;
  if (named.length > 1) throw new Refusal(`同名动作请指定编号：${named.map(v => v.id).join('、')}`);
  throw new Refusal(pack.actions.length ? `没有动作 ${name}，可用：${pack.actions.map(item => item.id).join('、')}` : '这张卡没有预设动作，掷骰请用 dice');
}

export async function runStage(request: StageRequest): Promise<StageOutcome> {
  const { pack, world, signal } = request;
  const primary = primaryStore(pack.state);
  const mappings = pack.mappings ?? pack.state.mappings ?? [];
  const key = request.turnToken && request.opId ? JSON.stringify([request.turnToken, request.opId]) : undefined;
  const replay = key && request.journal?.get(key);
  if (replay) return structuredClone(replay);
  const trial = request.stage === 'dryRun' || request.stage === 'review-verify';
  const stage = request.stage === 'dryRun' || request.stage === 'review-verify' || request.stage === 'task-callback' ? request.phase ?? 'commit' : request.stage;
  const phase: Phase = stage === 'settle' || stage === 'schedule' || stage === 'check' ? 'commit' : stage;
  const options = { ...request, dryRun: trial || request.dryRun };
  const actor = request.actor ?? (stage === 'commit' ? 'agent' : 'rule');
  const original = world.tree;
  const before = structuredClone(request.before ?? original);
  const prepared = structuredClone(request.prepared ?? original);
  const prior = phaseSpace(pack, world);
  let space = structuredClone(prior);
  let beforeStores = request.beforeStores ?? prior?.stores;
  let preparedStores = request.preparedStores ?? prior?.stores;
  const out: StageOutcome = {
    tree: structuredClone(original), state: structuredClone(original), before, prepared,
    globals: structuredClone(world.globals), store: structuredClone(world.store), symbols: structuredClone(request.symbols ?? {}),
    changes: [], accepted: [], rejected: [], errors: [], violations: [], fired: [], triggered: [...(request.triggered ?? [])],
    refused: null, notices: [], completed: [],
  };
  const working = (tree: Tree): PhaseWorld => ({ ...world, tree, globals: out.globals, store: out.store, stores: space?.stores,
    instance: world.instance ?? key });
  const runner = () => new RuleRunner({
    framework: pack.state.framework, mappings, primary, stores: space?.stores, functions: pack.functions,
    beforeStores, preparedStores,
    globals: out.globals, symbols: out.symbols, user: world.user, char: world.char, chat: world.chat, lore: world.lore,
    book: String(pack.card.book ?? ''), card: Object.fromEntries(Object.entries(pack.card).filter(([, value]) => typeof value === 'string')) as Record<string, string>,
    seed: request.seed, now: world.now, chatId: world.sessionId, turn: request.turn, extra: request.extra,
    onRead: request.onRead, onRandom: request.onRandom,
  }, pack.functions, options);
  const finish = () => {
    if (out.refused) {
      out.tree = structuredClone(original);
      out.globals = structuredClone(world.globals);
      out.store = structuredClone(world.store);
      space = prior;
    }
    exportSpace(out, space);
    out.state = out.tree;
    out.changes = diffState(original, out.tree, prior, space).map(change => {
      const own = out.accepted.find(op => sameStore(storeRef(op, primary), storeRef(change, primary)) &&
        (startsWithPath(change.path, op.path) || startsWithPath(op.path, change.path)));
      return { ...change, by: own ? actor : 'rule', ...(own?.why ? { why: own.why } : {}) };
    });
    if (key && request.journal && !out.errors.length) request.journal.set(key, structuredClone(out));
    return out;
  };
  try {
    signal?.throwIfAborted();
    const edits = mappedOps(request.ops ?? request.input?.ops ?? [], mappings, primary);
    if (mappings.length) {
      // A revision may have introduced an alias after both historical snapshots were saved.
      // Project it on private copies without introducing today's values into the old snapshots.
      const project = (tree: Tree, stores?: StateStores) => {
        const view = stores && { primary, stores: structuredClone(stores) };
        syncMappings(tree, mappings, undefined, view);
        return view?.stores;
      };
      beforeStores = project(before, beforeStores);
      preparedStores = project(prepared, preparedStores);
    }
    const priorTree = syncMappings(out.tree, mappings, undefined, space);
    const guard = applyGuarded(priorTree, edits, {
      schema: pack.schema, index: fieldIndex(pack), notes: pack.state.notes, framework: pack.state.framework,
      actor, primary, stores: space?.stores,
    });
    const guardedSpace = guard.stores ? { stores: guard.stores, primary } : space;
    out.tree = syncMappings(guard.tree, mappings, priorTree, guardedSpace, space);
    space = guardedSpace;
    out.accepted = guard.accepted;
    out.rejected.push(...guard.rejected);
    out.notices.push(...guard.notices);
    if (out.rejected.length && actor !== 'user') return finish();
    out.completed.push('guard');
    exportSpace(out, space);
    if (request.action) {
      const action = out.action = resolveAction(pack, request.action);
      request.onRead?.(action.mechanismId ? 'revision:' + action.mechanismId : 'pack');
      request.onRead?.('action:' + action.id);
      const acted = await runner().act(action, request.params ?? {}, out.tree, { before, prepared });
      if (acted.refused) { out.refused = acted.refused; return finish(); }
      out.tree = acted.tree;
      out.completed.push('action');
      const errors = fieldErrors(pack, original, out.tree, prior, space);
      if (errors.length) { out.errors.push(...errors); return finish(); }
    }

    // Explicit page changes have no host commit hooks. Only replay deltas the hooks haven't consumed.
    const modules = request.modules ?? (stage !== 'check' && stage !== 'settle' && (stage !== 'schedule' || !!request.events));
    if (modules) {
      let initial = out.tree;
      let ops: ScopedOp[] = [];
      if (stage === 'commit' && !request.events) {
        initial = request.settled ?? prepared;
        const delta = changesToOps(diffTrees(initial, original), original);
        ops = [...delta, ...out.accepted.filter(op => sameStore(storeRef(op, primary), primary))];
        if (request.action || space || mappings.length) ops = changesToOps(diffTrees(initial, out.tree), out.tree);
      }
      const result = await runPhase(pack, phase, working(initial), { ...request.input, ops }, options);
      out.phase = result;
      out.errors.push(...result.errors);
      out.rejected.push(...result.rejected);
      out.notices.push(...result.notices);
      if (result.ran || stage === 'open') {
        out.tree = result.tree;
        out.store = result.store;
        out.globals = result.globals;
        out.symbols = { ...out.symbols, ...result.symbols };
        space = phaseSpace(pack, result);
      }
      signal?.throwIfAborted();
      if (result.cancelled && !result.errors.length) out.errors.push('阶段执行已取消');
      if (out.errors.length || result.rejected.length) return finish();
      out.completed.push('programs');
    }
    if (stage !== 'check') {
      const rules = phase === 'open' ? pack.rules.map(r => r.kind === 'derive' ? { ...r, phase } : r) : pack.rules;
      if (rules.some(rule => rule.phase === phase)) {
        const ruled = await runner().run(rules, phase, out.tree, before, prepared);
        out.tree = ruled.tree;
        out.fired = ruled.fired;
        out.triggered = ruled.triggered ?? out.triggered;
        out.errors.push(...ruled.errors);
        out.violations.push(...ruled.violations);
        out.completed.push('rules');
      }
    }
    if (stage === 'prepare') out.prepared = structuredClone(out.tree);
    out.errors.push(...fieldErrors(pack, original, out.tree, prior, space));
    if (!out.errors.length && pack.programs.some(p => p.schema))
      out.errors.push(...await validatePrograms(pack, working(out.tree), options, original));
    signal?.throwIfAborted();
    if (!out.errors.length && !out.violations.length) out.completed.push('validation');
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof Refusal && out.action) out.refused = error.message;
    else out.errors.push((error as Error).message);
  }
  return finish();
}

export function stageErrors(result: StageOutcome): string[] {
  return [...result.errors, ...result.violations, ...result.rejected.map(r => r.op + '：' + r.reason), ...(result.refused ? [result.refused] : [])];
}

const fromRow = (row: Row): TurnOpRecord => ({
  turnToken: row.turn_token, opId: row.op_id, storyId: row.story_id, baseTurn: row.base_turn, bornTurn: row.born_turn,
  pack: row.pack ? JSON.parse(row.pack) : row.pack_id ? { id: row.pack_id, version: row.pack_version, reviewVersion: row.review_version } : undefined,
  trigger: row.trigger ?? undefined, mechanismId: row.mechanism_id ?? undefined, kind: row.kind, seq: row.seq, at: row.at, status: row.status, deps: JSON.parse(row.deps), input: JSON.parse(row.input),
  random: JSON.parse(row.random), changes: JSON.parse(row.changes), receipt: row.receipt === null ? null : JSON.parse(row.receipt),
});

export function getTurnOp(story: Story, token: string, opId: string): TurnOpRecord | undefined {
  const row = story.db.one('SELECT * FROM turn_ops WHERE story_id=? AND turn_token=? AND op_id=?', story.id, token.trim().toUpperCase(), opId);
  return row ? fromRow(row) : undefined;
}

export function turnOps(story: Story, head = story.head, token?: string): TurnOpRecord[] {
  story.db.useBranch(head);
  return story.db.all(`SELECT o.* FROM turn_ops o LEFT JOIN chain c ON c.id=o.born_turn
    WHERE o.story_id=? AND (c.id IS NOT NULL OR (o.born_turn IS NULL AND o.base_turn=? AND o.turn_token=?))
    ORDER BY c.depth IS NULL, c.depth, c.id, o.seq`, story.id, head, token ?? null).map(fromRow);
}

export function live(story: Story, token: string): Staged {
  const staged = story.staged(token);
  if (!staged || !['staged', 'begun'].includes(staged.status)) throw new Refusal('行动已替换、撤回、提交或不存在，未改变故事');
  return staged;
}

export function startOp(story: Story, staged: Pick<Staged, 'token' | 'base'>, opId: string, kind: string, input: unknown, outside = false): TurnOpRecord {
  return story.db.tx(() => {
    staged = { ...staged, token: staged.token.trim().toUpperCase() };
    const prior = getTurnOp(story, staged.token, opId);
    if (prior) {
      if (prior.kind !== kind || prior.baseTurn !== staged.base) throw new Refusal('此操作号已用于其他操作');
      return prior;
    }
    if (!outside) live(story, staged.token);
    else if (staged.base !== story.head) throw new Refusal('操作基点已变动');
    story.db.run(`INSERT INTO turn_ops(turn_token,op_id,story_id,base_turn,seq,kind,input,at)
      SELECT ?,?,?,?,COALESCE(MAX(seq),0)+1,?,?,? FROM turn_ops WHERE turn_token=?`,
      staged.token, opId, story.id, staged.base, kind, JSON.stringify(input), Date.now(), staged.token);
    return getTurnOp(story, staged.token, opId)!;
  });
}

/** Completion and the staged tree are written in the same story transaction. */
export function finishOp(story: Story, op: TurnOpRecord, receipt: unknown, status = 'done', bornTurn?: number): void {
  const count = story.db.changes(`UPDATE turn_ops SET deps=?,random=?,changes=?,receipt=?,status=?
      WHERE turn_token=? AND op_id=? AND story_id=? AND status='pending' AND born_turn IS NULL`,
    JSON.stringify(op.deps), JSON.stringify(op.random), JSON.stringify(op.changes), JSON.stringify(receipt),
    status, op.turnToken, op.opId, story.id);
  if (!count) throw new Refusal('此操作已收回或随原分支移除');
  if (bornTurn !== undefined) story.db.run('UPDATE turn_ops SET born_turn=? WHERE turn_token=? AND op_id=?', bornTurn, op.turnToken, op.opId);
  const values: Record<string, string | undefined> = {
    pack: op.pack && JSON.stringify(op.pack), pack_id: op.pack?.id, pack_version: op.pack?.version, review_version: op.pack?.reviewVersion,
    trigger: op.trigger, mechanism_id: op.mechanismId,
  };
  // Preserve compatibility with v5 databases and write additional columns when the schema exposes them.
  const cols = story.db.all('PRAGMA table_info(turn_ops)').map(row => String(row.name)).filter(name => Object.hasOwn(values, name) && values[name] !== undefined);
  if (cols.length) story.db.run(`UPDATE turn_ops SET ${cols.map(name => name + '=?').join(',')} WHERE turn_token=? AND op_id=?`,
    ...cols.map(name => values[name]!), op.turnToken, op.opId);
  story.db.touch();
}

const running = new WeakMap<Story, Map<string, Promise<unknown>>>();
export function once<T>(story: Story, token: string, opId: string, kind: string, run: () => Promise<T>): Promise<T> {
  let map = running.get(story);
  if (!map) { map = new Map(); running.set(story, map); }
  const key = JSON.stringify([token, opId, kind]);
  const prior = map.get(key);
  if (prior) return prior as Promise<T>;
  const current = run().finally(() => { map.delete(key); });
  map.set(key, current);
  return current;
}
