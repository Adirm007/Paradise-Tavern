/** Declarative rules and named actions of a pack, evaluated against the state tree. */
import { formatPath, inspect, isPlainObject, LogicError, readPath, type Json, type LogicNode, type LogicUse } from '../shared/logic';
import { stateAddressKey, type ActionRecord, type RuleRecord } from '../shared/pack';
import { applyOp } from '../shared/state-ops';
import { equalJson, toJson } from '../shared/values';
import { emptyWorld, runSandbox } from '../sandbox/host';
import { diffTrees, rootOf, storeRef, sameStore, flatStore, type StoreRef, type StateSpace, type Change, type Tree } from './state';
import { PendingCall, TemplateHost, type NeededCall, type TemplateInput } from './template-env';

import type { SandboxOptions, SandboxResult } from '../sandbox/protocol';
import { validateValue, triggerKey } from './stage-runner';
import { canonicalAddress, digest, syncMappings } from './effective-pack';

export interface RunOptions extends SandboxOptions {
  dryRun?: boolean; trace?: boolean;
  triggered?: string[];
  onSandbox?: (result: SandboxResult) => void;
}

export interface RuleOutcome { triggered?: string[]; tree: Tree; changes: Change[]; violations: string[]; fired: string[]; errors: string[] }
type Base = Omit<TemplateInput, 'tree' | 'calls'>;

const paths = (tree: Tree, pattern: string[]): string[][] => {
  const star = pattern.indexOf('*');
  if (star < 0) return [pattern];
  const holder = readPath(tree, pattern.slice(0, star));
  const keys = Array.isArray(holder) ? holder.map((_item, index) => String(index)) : isPlainObject(holder) ? Object.keys(holder as Tree) : [];
  return keys.flatMap((key) => paths(tree, [...pattern.slice(0, star), key, ...pattern.slice(star + 1)]));
};

/** File answers by original Unicode identifier and arguments. null is a valid answer, absence is not. */
export async function computeCalls(functions: Record<string, string>, needed: NeededCall[], into: Map<string, Json>, options: RunOptions & { now?: number; seed?: string } = {}): Promise<string[]> {
  const todo = [...new Map(needed.filter((item) => !into.has(item.key)).map((item) => [item.key, item])).values()];
  if (!todo.length) return [];
  const missing = todo.filter((item) => !Object.hasOwn(functions, item.name) || !functions[item.name]?.trim());
  if (missing.length) return missing.map((item) => `卡片函数「${item.name}」缺少实现`);
  const source = todo.map((call) => `answers[${JSON.stringify(call.key)}] = await (${functions[call.name]}\n)(...${JSON.stringify(call.args)});`).join('\n');
  const result = await runSandbox({
    modules: [{ id: 'functions', name: '卡片函数', code: `const answers = Object.create(null);\n${source}\neventOn('prompt_template_prepare', (context) => { context.answers = answers; });` }],
    world: emptyWorld({ ...(options.now === undefined ? {} : { now: options.now }), ...(options.seed ? { seed: Number.parseInt(digest(options.seed).slice(0, 8), 16) || 1 } : {}) }),
    events: [{ kind: 'symbols', context: {} }], signal: options.signal, onProgress: options.onProgress, dryRun: options.dryRun, trace: options.trace,
  });
  options.onSandbox?.(result);
  const errors = result.errors.map((item) => `${item.where}：${item.message}`);
  if (result.slash.length) errors.push(`卡片函数用了未支持的斜杠命令：${result.slash.join('；')}`);
  if (!result.ok) errors.push(result.error ?? (result.cancelled ? '函数已取消' : '函数执行失败'));
  const answers = (result.symbols.answers ?? {}) as Tree;
  for (const call of todo) {
    if (!Object.hasOwn(answers, call.key)) errors.push(`卡片函数「${call.name}」没有返回可序列化的结果`);
    else into.set(call.key, answers[call.key]!);
  }
  return errors;
}

/** Re-run only a suspended expression/render. Writes and random draws escape exactly once. */
export async function renderResolved<T>(input: TemplateInput, functions: Record<string, string>, work: (host: TemplateHost) => T, options: RunOptions = {}): Promise<T> {
  const calls = input.calls ?? new Map<string, Json>();
  const signal = options.signal ?? input.signal;
  for (;;) {
    signal?.throwIfAborted();
    const draws: number[] = [];
    const host = new TemplateHost({ ...input, signal, calls, stores: structuredClone(input.stores), tree: structuredClone(input.tree), globals: structuredClone(input.globals), onRandom: (n) => draws.push(n) });
    let value: T;
    try {
      value = work(host);
      if (!host.needed.size) {
        if (host.wrote || !equalJson(input.tree, host.input.tree)) applyOp(input.tree, { op: 'set', path: [], value: host.input.tree });
        if (host.wroteGlobals || !equalJson(input.globals, host.input.globals)) applyOp(input.globals, { op: 'set', path: [], value: host.input.globals });
        if (input.stores && host.input.stores && !equalJson(input.stores, host.input.stores))
          applyOp(input.stores, { op: 'set', path: [], value: host.input.stores });
        for (const draw of draws) input.onRandom?.(draw);
        return value;
      }
    } catch (error) { if (!(error instanceof PendingCall)) throw error; }
    const previous = calls.size;
    for (const call of host.needed.values()) input.onRead?.(`function:${call.name}`);
    const errors = await computeCalls(functions, [...host.needed.values()], calls, { ...options, signal, now: input.now, seed: input.seed });
    signal?.throwIfAborted();
    if (errors.length) throw new Error(errors.join('；'));
    if (calls.size === previous) throw new LogicError('stalled', `函数求值没有进展：${[...host.needed.values()].map((v) => v.name).join('、')}`);
  }
}

type Locals = { before: Tree; prepared: Json; params?: Json; member?: RuleRecord | ActionRecord };
const analysis = new WeakMap<object, LogicUse>();
function uses(node: LogicNode): LogicUse {
  if (node === null || typeof node !== 'object') return inspect(node);
  const cached = analysis.get(node);
  if (cached) return cached;
  const use = inspect(node);
  analysis.set(node, use);
  return use;
}

/** A dynamic read may depend on the whole tree. Otherwise only revisit intersecting paths. */
function watches(rule: RuleRecord): string[][] {
  const watched = rule.effects.map((effect) => effect.path);
  for (const node of [rule.when, ...rule.effects.map((effect) => effect.value)]) {
    const use = uses(node);
    if (use.mutates || use.host.size || use.paths.some((path) => !path.length)) return [[]];
    for (const path of use.paths) watched.push(path);
  }
  return watched;
}
const intersects = (a: string[], b: string[]) => a.every((p, i) => i >= b.length || p === '*' || b[i] === '*' || p === b[i]);

export class RuleRunner {
  private readonly calls = new Map<string, Json>();
  constructor(private readonly base: Base, private readonly functions: Record<string, string>, private readonly options: RunOptions = {}) {}

  private space(): StateSpace | undefined {
    return this.base.stores || this.base.primary ? { stores: this.base.stores ?? {}, primary: this.base.primary ?? flatStore } : undefined;
  }

  private ref(member?: RuleRecord | ActionRecord) {
    return storeRef((member ?? {}) as Partial<StoreRef>, this.base.primary);
  }

  private eval(node: LogicNode, tree: Tree, extra: Locals): Promise<unknown> {
    const current = this.ref(extra.member);
    const snapshot = (tree: Json, key: 'beforeStores' | 'preparedStores') => {
      if (!isPlainObject(tree) || sameStore(current, this.base.primary ?? flatStore)) return tree;
      const space = this.space();
      return rootOf(tree as Tree, space && { ...space, stores: this.base[key] ?? space.stores }, current);
    };
    const input = { ...this.base, tree, current, signal: this.options.signal ?? this.base.signal, calls: this.calls,
      functionOwner: extra.member?.mechanismId,
      extra: { ...this.base.extra, before: snapshot(extra.before, 'beforeStores'), prepared: snapshot(extra.prepared, 'preparedStores') } };
    const evaluate = (host: TemplateHost) => host.value(node, { params: extra.params ?? {} });
    const use = uses(node);
    if (!use.mutates && !use.host.size) return Promise.resolve(evaluate(new TemplateHost(input)));
    return renderResolved(input, this.functions, evaluate, this.options);
  }

  private async assign(tree: Tree, effects: RuleRecord['effects'], extra: Locals): Promise<boolean> {
    const mappings = this.base.mappings ?? [];
    let changed = false;
    const space = this.space();
    const ref = this.ref(extra.member);
    // Two spellings of the same assignment in one declaration share its incoming value.
    // Keep non-aliased effects in authored order (later effects can observe earlier writes).
    const shared = new Set<string>();
    if (mappings.length && effects.length > 1) {
      const writes = new Map<string, string>();
      for (const effect of effects) for (const path of paths(rootOf(tree, space, ref), effect.path)) {
        const key = stateAddressKey(canonicalAddress({ ...ref, path }, mappings, this.base.primary));
        const via = JSON.stringify(path);
        if (writes.has(key) && writes.get(key) !== via) shared.add(key);
        writes.set(key, via);
      }
    }
    const seen = new Map<string, { via: string; value: Json; tree: Tree; globals: Tree; space?: StateSpace }>();
    for (const effect of effects) for (const target of paths(rootOf(tree, space, ref), effect.path)) {
      const address = canonicalAddress({ ...ref, path: target }, mappings, this.base.primary);
      const key = stateAddressKey(address);
      const via = JSON.stringify(target);
      const earlier = seen.get(key);
      if (earlier && earlier.via !== via) {
        const check = new RuleRunner({ ...this.base, globals: earlier.globals,
          stores: earlier.space?.stores, onRandom: undefined }, this.functions, this.options);
        const reflected = toJson(await check.eval(effect.value, earlier.tree, extra));
        if (!equalJson(earlier.value, reflected)) throw new Error('映射字段有冲突的赋值：' + formatPath(target));
        continue;
      }
      const incoming = shared.has(key) ? { tree: structuredClone(tree), globals: structuredClone(this.base.globals), space: structuredClone(space) } : undefined;
      const value = toJson(await this.eval(effect.value, tree, extra));
      if (incoming) seen.set(key, { ...incoming, via, value });
      const root = rootOf(tree, space, address, true);
      if (equalJson(readPath(root, address.path), value)) continue;
      const previous = mappings.length ? structuredClone(tree) : undefined;
      const prior = mappings.length ? structuredClone(space) : undefined;
      applyOp(root, { op: 'set', path: address.path, value }, { create: true });
      syncMappings(tree, mappings, previous, space, prior);
      changed = true;
    }
    return changed;
  }

  async run(rules: RuleRecord[], phase: RuleRecord['phase'], source: Tree, before: Tree, prepared: Json = null): Promise<RuleOutcome> {
    const tree = syncMappings(structuredClone(source), this.base.mappings ?? [], undefined, this.space());
    const out: RuleOutcome = { tree, changes: [], violations: [], fired: [], errors: [] };
    const active = rules.filter((rule) => rule.phase === phase);
    const derived = active.filter((rule) => rule.kind === 'derive' || rule.kind === 'correct');
    const extra: Locals = { before, prepared };
    const triggered = new Set(this.options.triggered);
    const holds = async (rule: RuleRecord) => rule.when === null || Boolean(await this.eval(rule.when, tree, { ...extra, member: rule }));
    let current: RuleRecord | undefined;
    const settleDerived = async () => {
      if (!derived.length) return;
      const seen = new Map<string, number>();
      const start = performance.now();
      const signature = () => digest([tree, this.base.globals, this.base.stores]);
      let key = signature();
      let pending = derived;
      const dependencies = new Map(derived.map((rule) => [rule, watches(rule)]));
      for (;;) {
        (this.options.signal ?? this.base.signal)?.throwIfAborted();
        seen.set(key, seen.size);
        const moved: RuleRecord[] = [];
        for (const rule of pending) {
          current = rule;
          if (await holds(rule) && await this.assign(tree, rule.effects, { ...extra, member: rule })) moved.push(rule);
        }
        const next = signature();
        if (!moved.length && next === key) return;
        if (seen.has(next)) {
          const names = (moved.length ? moved : derived).map((rule) => `${rule.title} (${rule.effects.map((v) => formatPath(v.path)).join('、')})`);
          throw new LogicError(next === key ? 'stalled' : 'cycle', `派生规则${next === key ? '停滞，写入相互抵消' : '循环振荡'}，恢复到第 ${seen.get(next)} 轮状态：${names.join(' → ')}`);
        }
        key = next;
        // A write to an alias is visible through all other declarations of its canonical path.
        // Host setters may also update keys outside the effect list, so do a full pass for them.
        if (!this.base.mappings?.length && moved.length && !pending.some((rule) =>
          [rule.when, ...rule.effects.map((effect) => effect.value)].some((node) => uses(node).host.size || uses(node).mutates))) {
          const changed = moved.flatMap((rule) => rule.effects.map((effect) => effect.path));
          pending = derived.filter((rule) => dependencies.get(rule)!.some((path) => changed.some((effect) => intersects(path, effect))));
        } else pending = derived;
        this.options.onProgress?.({ type: 'progress', phase, moduleId: current!.id, moduleName: current!.title, lastEvent: 'derive', steps: seen.size, elapsedMs: performance.now() - start });
        // Give an abort request a chance even if the card only does synchronous arithmetic.
        if (this.options.signal || this.base.signal) await new Promise<void>((resolve) => setImmediate(resolve));
      }
    };
    try {
      await settleDerived();
      for (const rule of active) if (rule.kind === 'trigger') {
        current = rule;
        const key = triggerKey(rule);
        if (!await holds(rule)) { triggered.delete(key); continue; }
        // A later press/open/prepare is a new event; only settlement reuses a crossing.
        if (phase === 'commit' && triggered.has(key)) continue;
        await this.assign(tree, rule.effects, { ...extra, member: rule });
        if (phase === 'commit') triggered.add(key);
        out.fired.push(rule.title);
      }
      if (out.fired.length) await settleDerived();
      for (const rule of active) if (rule.kind === 'constraint') {
        current = rule;
        if (!await holds(rule)) out.violations.push(rule.message ?? rule.title);
      }
    } catch (error) {
      out.errors.push(`${current?.title ?? phase} [${current?.id ?? phase}]：${(error as Error).message}`);
    }
    out.triggered = [...triggered];
    out.changes = diffTrees(source, tree, 'rule');
    return out;
  }

  async act(action: ActionRecord, params: Json, source: Tree, snapshot: Partial<Locals> = {}): Promise<{ tree: Tree; changes: Change[]; refused: string | null }> {
    const tree = syncMappings(structuredClone(source), this.base.mappings ?? [], undefined, this.space());
    validateValue(action.parameters, params, action.id + '.params');
    const extra: Locals = { before: snapshot.before ?? source, prepared: snapshot.prepared ?? null, params, member: action };
    for (const need of action.requires) if (!await this.eval(need.test, tree, extra)) return { tree: source, changes: [], refused: need.message };
    await this.assign(tree, action.effects, extra);
    if (action.result != null) validateValue(action.result, rootOf(tree, this.space(), this.ref(action)), action.id + '.result');
    return { tree, changes: diffTrees(source, tree, 'rule'), refused: null };
  }
}
