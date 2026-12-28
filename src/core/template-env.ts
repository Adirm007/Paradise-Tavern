/**
 * Evaluation environment for compiled card text. The compiler's checks and the engine's turns share this file,
 * so what was verified at build time is exactly what runs during play.
 */
import { createHash } from 'node:crypto';
import { evaluate, formatPath, isForbiddenKey, isPlainObject, LogicError, parsePath, readPath, renderTo, test, type Json, type LogicEnv, type LogicTemplate } from '../shared/logic';
import type { StateMapping } from '../shared/evolution';
import { canonicalAddress, syncMappings } from './effective-pack';
import { flatStore, rootOf, sameStore, storeRef, storeTree, type StoreRef } from './state';
import { stateAddressKey, type StateStores, type LoreRecord } from '../shared/pack';
import { applyOp, nativeValue, parseStateInput, type StateOp } from '../shared/state-ops';
import { fillNames } from '../shared/rewrite';
import { dumpYaml, indexedYaml, parseLiteral, parseLooseJson, toJson } from '../shared/values';

type Tree = Record<string, Json>;

export interface TemplateInput {
  signal?: AbortSignal;
  mappings?: StateMapping[];
  stores?: StateStores;
  primary?: StoreRef;
  current?: StoreRef;
  beforeStores?: StateStores;
  preparedStores?: StateStores;
  functionOwner?: string;
  functions?: Record<string, string>;
  onRandom?: (n: number) => void;
  onRead?: (key: string) => void;
  framework: boolean;
  /** Working copy: templates may write to it. Local variables of framework cards sit under `$vars`. */
  tree: Tree;
  globals: Tree;
  user: string;
  char: string;
  chat: { role: 'user' | 'assistant' | 'system'; text: string }[];
  lore: readonly LoreRecord[];
  book: string;
  symbols: Tree;
  card: Record<string, string>;
  seed: string;
  now: number;
  chatId?: string;
  turn?: number;
  /** Results of card functions computed in the sandbox, keyed by call. */
  calls?: Map<string, Json>;
  /** Additional named values for `{ctx:…}`. */
  extra?: Record<string, unknown>;
}

export interface Injection { key: string; text: string; order: number; sticky: number }
export interface NeededCall { key: string; name: string; args: Json[] }

/** Suspend this evaluation. A pending answer must never select a branch as if it were null. */
export class PendingCall extends LogicError {
  constructor(readonly call: NeededCall) { super('stalled', `函数「${call.name}」等待计算`); }
}

export function seededRandom(seed: string): () => number {
  let state = createHash('sha256').update(seed).digest().readUInt32LE(0);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export function rollDice(spec: string, random: () => number): number {
  const match = /^\s*(\d*)\s*d\s*(\d+|%)\s*([+-]\s*\d+)?\s*$/i.exec(spec);
  if (!match) return Number(spec) || 0;
  const count = Math.max(1, Number(match[1] || 1));
  const sides = Math.max(1, match[2] === '%' ? 100 : Number(match[2]));
  if (!Number.isSafeInteger(count) || !Number.isSafeInteger(sides)) throw new Error('骰数或面数无法精确表示');
  let total = Number((match[3] ?? '0').replace(/\s+/g, ''));
  for (let index = 0; index < count; index += 1) total += 1 + Math.floor(random() * sides);
  return total;
}

const asText = (value: unknown): string => (value === undefined || value === null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value));
const pad = (value: number) => String(value).padStart(2, '0');
const WEEK = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

export const callKey = (name: string, args: Json[]): string => `${name}:${JSON.stringify(args)}`;

export class TemplateHost {
  readonly activated = new Map<string, { force: boolean }>();
  readonly keywords: string[] = [];
  readonly injections = new Map<string, Injection>();
  readonly needed = new Map<string, NeededCall>();
  /** True once a template changed variables through the host. */
  wrote = false;
  wroteGlobals = false;
  readonly random: () => number;
  private readonly shared: Tree = {};
  private readonly byId: Map<string, LoreRecord>;
  private draws = 0;
  private readonly including = new Map<string, string>();
  private readonly host: LogicEnv['host'];

  constructor(readonly input: TemplateInput) {
    if (input.stores) {
      const globals = storeTree(input.stores, { system: 'native', scope: 'global' }, true);
      if (globals !== input.globals) input.stores.native!.global = input.globals;
    }
    const draw = seededRandom(input.seed);
    this.random = () => { const n = draw(); this.draws++; input.onRandom?.(n); return n; };
    this.byId = new Map(input.lore.map((record) => [record.id, record]));
    this.host = this.functions();
  }

  // -- Rendering ------------------------------------------------------------------------------

  /** Observe evaluated operands, including computed keys and reads of missing fields. */
  private tracked(value: unknown, scope: string): unknown {
    const observe = this.input.onRead;
    if (!observe || !value || typeof value !== 'object') return value;
    const seen = new WeakMap<object, object>();
    const wrap = (target: object, path: string[]): object => {
      const previous = seen.get(target);
      if (previous) return previous;
      const proxy = new Proxy(target, {
        getOwnPropertyDescriptor(obj, key) {
          if (typeof key === 'string') observe(`${scope}:${formatPath([...path, key])}`);
          return Reflect.getOwnPropertyDescriptor(obj, key);
        },
        get(obj, key) {
          const item = Reflect.get(obj, key);
          return item && typeof item === 'object' && typeof key === 'string' ? wrap(item, [...path, key]) : item;
        },
      });
      seen.set(target, proxy);
      return proxy;
    };
    return wrap(value, []);
  }

  env(locals?: Record<string, unknown>): LogicEnv {
    const ctx = this.context();
    for (const key of ['before', 'prepared']) if (Object.hasOwn(ctx, key)) ctx[key] = this.tracked(ctx[key], key);
    const current = this.input.current;
    const state = current && !sameStore(current, this.primary()) ? rootOf(this.input.tree, this.space(), current) : this.input.tree;
    return { state: this.tracked(state, current && !sameStore(current, this.primary()) ? 'stores:' + JSON.stringify(current) : 'state'), derived: (name) => { this.input.onRead?.(`symbol:${name}`); return this.input.symbols[name]; },
      ctx, host: this.host!, locals, rng: this.random, now: () => this.input.now, signal: this.input.signal,
      progressKey: () => [this.draws, this.input.globals, this.input.stores, this.shared, [...this.activated], [...this.injections], this.keywords] };
  }

  when(record: Pick<LoreRecord, 'when'>): boolean {
    return record.when.every((node) => test(node, this.env()));
  }

  text(source: { text: string; body: LogicTemplate | null }, locals?: Record<string, unknown>): string {
    const chunks: string[] = [];
    this.textTo(source, (chunk) => chunks.push(chunk), locals);
    try { return chunks.join(''); }
    catch (error) { if (error instanceof RangeError) throw new LogicError('frame', '模板结果无法合成单个字符串，可用 textTo 分段读取'); throw error; }
  }

  /** Preserve whitespace until the next token decides whether a trim marker consumes it. */
  textTo(source: { text: string; body: LogicTemplate | null }, write: (part: string) => void, locals?: Record<string, unknown>): void {
    if (!source.body) { write(fillNames(source.text, this.input)); return; }
    let trimming = false;
    let pending: string[] = [];
    renderTo(source.body, this.env(locals), (chunk) => {
      const parts = chunk.split('\uE010');
      for (let i = 0; i < parts.length; i++) {
        if (i) { pending = []; trimming = true; }
        const part = trimming ? parts[i]!.trimStart() : parts[i]!;
        if (!part) continue;
        trimming = false;
        const body = part.trimEnd();
        if (body) { for (const space of pending) write(space); pending = []; write(body); }
        if (body.length < part.length) pending.push(part.slice(body.length));
      }
    });
    for (const space of pending) write(space);
  }

  value(node: Json, locals?: Record<string, unknown>): unknown {
    return evaluate(node, this.env(locals));
  }

  find(target: unknown): LoreRecord | null {
    if (isPlainObject(target) && typeof target.id === 'string') return this.byId.get(target.id) ?? null;
    if (target instanceof RegExp) return this.input.lore.find((record) => target.test(record.title)) ?? null;
    const name = asText(target);
    return this.input.lore.find((record) => record.title === name) ?? this.input.lore.find((record) => String(record.uid) === name) ?? null;
  }

  // -- Variables ------------------------------------------------------------------------------

  private primary(): StoreRef {
    return this.input.primary ?? (this.input.framework ? { system: 'mvu', scope: 'state' } : flatStore);
  }

  private space() {
    return this.input.stores ? { stores: this.input.stores, primary: this.primary() } : undefined;
  }

  private stat(display = false): Tree {
    if (display && this.input.stores?.mvu?.display) return this.input.stores.mvu.display;
    const { $vars: _hidden, ...stat } = this.input.tree;
    return stat;
  }

  private locals(): Tree {
    if (this.input.stores && !['native', 'mvu'].includes(this.primary().system))
      return storeTree(this.input.stores, { system: 'native', scope: 'chat' }, true);
    if (!this.input.framework) return this.input.tree;
    const current = this.input.tree.$vars;
    if (isPlainObject(current)) return current as Tree;
    const created: Tree = {};
    this.input.tree.$vars = created;
    return created;
  }

  private merged(): Tree {
    if (!this.input.framework) return { ...this.input.globals, ...this.locals() };
    const { $vars, ...stat } = this.input.tree;
    return { ...this.input.globals, ...((isPlainObject($vars) ? $vars : {}) as Tree), stat_data: stat, display_data: this.stat(true) };
  }

  private read(key: unknown, scope: string, ref?: StoreRef): unknown {
    const path = parsePath(key as string);
    if (ref) {
      const at = canonicalAddress({ ...ref, path }, this.input.mappings ?? [], this.primary());
      this.input.onRead?.('store:' + stateAddressKey(at));
      return readPath(rootOf(this.input.tree, this.space(), at), at.path);
    }
    this.input.onRead?.(`${scope}:${formatPath(path)}`);
    if (!path.length) return scope === 'global' ? this.input.globals : this.merged();
    if (scope === 'global') return readPath(this.input.globals, path);
    if (this.input.framework && (path[0] === 'stat_data' || path[0] === 'display_data') && scope !== 'local')
      return readPath(this.stat(path[0] === 'display_data'), path.slice(1));
    const local = readPath(this.locals(), path);
    return local === undefined && scope !== 'local' ? readPath(this.input.globals, path) : local;
  }

  private write(key: unknown, options: ReturnType<TemplateHost['options']>, change: (current: Json | undefined) => Json | undefined): Json | undefined {
    const primary = this.primary();
    const space = this.space();
    let path = parsePath(key as string);
    let ref = options.ref;
    if (!ref && this.input.framework && ['stat_data', 'display_data'].includes(path[0]!) && options.scope !== 'global') {
      ref = path[0] === 'display_data' && space?.stores.mvu?.display ? { system: 'mvu', scope: 'display' } : primary;
      path = path.slice(1);
    }
    if (!path.length || path.some(isForbiddenKey)) throw new LogicError('path', `变量路径无效：${formatPath(path)}`);
    const global = options.scope === 'global' && !ref;
    if (!ref && space) ref = { system: 'native', scope: global ? 'global' : 'chat' };
    if (!space && !ref && !global && this.input.framework) path = ['$vars', ...path];
    const mappings = this.input.mappings ?? [];
    const address = canonicalAddress({ ...(ref ?? primary), path }, mappings, primary);
    const root = global && !space ? this.input.globals : sameStore(address, primary) ? this.input.tree : rootOf(this.input.tree, space, address, true);
    const current = readPath(root, address.path) as Json | undefined;
    const next = change(current);
    if (next === undefined && current === undefined) return next;
    const previous = mappings.length ? structuredClone(this.input.tree) : undefined;
    const prior = mappings.length ? structuredClone(space) : undefined;
    const op: StateOp = next === undefined ? { op: 'remove', path: address.path } : { op: 'set', path: address.path, value: next };
    applyOp(root, op, { create: true });
    if (space || !global) syncMappings(this.input.tree, mappings, previous, space, prior);
    if (root === this.input.globals) this.wroteGlobals = true;
    else this.wrote = true;
    return next;
  }

  private options(value: unknown) {
    const dict = (isPlainObject(value) ? value : {}) as Record<string, any>;
    const explicit = dict.__scope ?? dict.scope ?? dict.outscope;
    const scope = String(explicit ?? (typeof value === 'string' ? value : 'cache'));
    const ref = dict.system && this.input.stores ? storeRef({ system: String(dict.system), scope: explicit }, this.primary()) : undefined;
    return { scope, ref, fixed: '__scope' in dict, defaults: dict.defaults, index: dict.index, results: String(dict.results ?? 'new'), min: Number(dict.min ?? -Infinity), max: Number(dict.max ?? Infinity) };
  }

  // -- Host functions -------------------------------------------------------------------------

  private context(): Record<string, unknown> {
    const { chat, user, char, card, turn = 0 } = this.input;
    const last = (role: string) => chat.findLastIndex((item) => item.role === role);
    return {
      user, char, card, lastUserMessage: chat[last('user')]?.text ?? '', lastCharMessage: chat[last('assistant')]?.text ?? '', lastMessage: chat.at(-1)?.text ?? '',
      lastUserMessageId: last('user'), lastCharMessageId: last('assistant'), lastMessageId: chat.length - 1, firstMessageId: 0, swipeId: 0, swipeCount: 1, chatId: this.input.chatId ?? '', characterId: 0,
      turn, loreBook: this.input.book, none: null, emptyList: [], charAvatar: 'avatar', userAvatar: '', idle: '片刻', model: 'agent', ...this.input.extra,
    };
  }

  private include(target: unknown, data: unknown): string {
    const record = this.find(target);
    if (!record) return '';
    const key = JSON.stringify([record.id, data, this.input.tree, this.input.globals, this.input.stores, this.shared, this.draws]);
    const label = `${record.title} (${record.id})`;
    if (this.including.has(key)) throw new LogicError('cycle', `模板包含循环：${[...this.including.values(), label].join(' → ')}`);
    this.input.onRead?.(`lore:${record.id}`);
    this.including.set(key, label);
    try { return this.text(record, isPlainObject(data) ? data : undefined); } finally { this.including.delete(key); }
  }

  private clock(kind: unknown, a?: unknown, b?: unknown): string {
    const now = new Date(this.input.now);
    switch (kind) {
      case 'time': return `${now.getHours()}:${pad(now.getMinutes())}`;
      case 'date': return `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日`;
      case 'weekday': return WEEK[now.getDay()]!;
      case 'isotime': return `${pad(now.getHours())}:${pad(now.getMinutes())}`;
      case 'isodate': return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
      case 'utc': { const shifted = new Date(this.input.now + Number(a) * 3_600_000); return `${shifted.getUTCHours()}:${pad(shifted.getUTCMinutes())}`; }
      case 'diff': { const minutes = Math.round((Date.parse(asText(a)) - Date.parse(asText(b))) / 60_000); return Number.isFinite(minutes) ? (Math.abs(minutes) >= 1440 ? `${Math.round(minutes / 1440)} 天` : Math.abs(minutes) >= 60 ? `${Math.round(minutes / 60)} 小时` : `${minutes} 分钟`) : ''; }
      case 'format': return asText(a).replace(/YYYY/g, String(now.getFullYear())).replace(/MM/g, pad(now.getMonth() + 1)).replace(/DD/g, pad(now.getDate())).replace(/HH/g, pad(now.getHours())).replace(/mm/g, pad(now.getMinutes())).replace(/ss/g, pad(now.getSeconds())).replace(/dddd/g, WEEK[now.getDay()]!);
      default: return '';
    }
  }

  private messages(from: unknown, to: unknown, options: unknown): string[] {
    const role = isPlainObject(options) ? asText(options.role) : isPlainObject(from) ? asText(from.role) : '';
    const list = this.input.chat.filter((item) => !role || role === 'any' || item.role === role).map((item) => item.text);
    const start = typeof from === 'number' ? (from < 0 ? Math.max(0, list.length + from) : from) : 0;
    const end = typeof to === 'number' ? (to < 0 ? list.length + to + 1 : to) : list.length;
    return typeof from === 'number' && typeof to !== 'number' && from >= 0 ? list.slice(0, from) : list.slice(start, end);
  }

  private functions(): NonNullable<LogicEnv['host']> {
    const add = (sign: 1 | -1) => (key: unknown, by: unknown = 1, options?: unknown): unknown => {
      const o = this.options(options);
      return this.write(key, o, (current) => Math.min(o.max, Math.max(o.min, (Number(current ?? o.defaults ?? 0) || 0) + sign * (Number(by) || 0)))) ?? 0;
    };
    const entryView = (record: LoreRecord) => ({ uid: record.uid, comment: record.title, name: record.title, content: record.text, key: record.keys, keys: record.keys, keysecondary: record.keys2, constant: record.constant, disable: !record.enabled, enabled: record.enabled, order: record.order, depth: record.depth, position: record.slot });
    return {
      getvar: (key, options, fixed) => {
        const o = this.options(options);
        const value = this.read(key, fixed ? String(fixed) : o.scope, o.ref);
        const picked = o.index !== undefined && o.index !== null && value !== undefined ? readPath(typeof value === 'string' ? parseLooseJson(value) : value, [String(o.index)]) : value;
        return picked === undefined ? o.defaults : picked;
      },
      setvar: (key, value, options) => {
        const o = this.options(options);
        const next = toJson(o.fixed && typeof value === 'string' ? nativeValue(value) : value);
        return this.write(key, o, (current) => {
          if (o.index !== undefined && o.index !== null) { const holder = structuredClone((current ?? {}) as Tree); holder[String(o.index)] = next; return holder; }
          return next;
        });
      },
      addvar: (key, value, options) => this.write(key, this.options(options), (current) => {
        const extra = nativeValue(asText(value));
        if (Array.isArray(current)) return [...current, extra];
        if (typeof extra === 'number' && (current === undefined || current === '' || Number.isFinite(Number(current)))) return (Number(current ?? 0) || 0) + extra;
        return `${asText(current)}${asText(value)}`;
      }),
      incvar: add(1),
      decvar: add(-1),
      delvar: (key, index, options) => this.write(key, this.options(options ?? index), (current) => {
        if (index === undefined || index === null || isPlainObject(index)) return undefined;
        const copy = structuredClone(current);
        if (Array.isArray(copy)) copy.splice(Number(index), 1);
        else if (isPlainObject(copy)) delete copy[String(index)];
        return copy as Json;
      }),
      insvar: (key, value, index, options) => this.write(key, this.options(options ?? index), (current) => {
        const next = toJson(value);
        if (Array.isArray(current)) { const copy = [...current]; if (typeof index === 'number') copy.splice(index, 0, next); else copy.push(next); return copy; }
        if (isPlainObject(current) && typeof index === 'string') return { ...(current as Tree), [index]: next };
        if (isPlainObject(current) && isPlainObject(next)) return { ...(current as Tree), ...(next as Tree) };
        return current === undefined ? (typeof index === 'string' ? { [index]: next } : [next]) : next;
      }),
      patchvars: (key, change, options) => this.write(key, this.options(options), (current) => this.patched(current ?? {}, change)),
      findvars: (key, options) => this.read(key, this.options(options).scope, this.options(options).ref),
      include: (target, data) => this.include(target, data),
      card: () => ['description', 'personality', 'scenario'].map((name) => this.input.card[name] ?? '').filter(Boolean).join('\n\n'),
      message: (id) => { const index = Number(id); return this.input.chat.at(index)?.text ?? ''; },
      messages: (from, to, options) => this.messages(from, to, options),
      matchmessages: (pattern, options) => this.messages(-Math.max(1, Number((isPlainObject(options) ? options.start : undefined) ?? 2) || 2), undefined, options).some((text) => (pattern instanceof RegExp ? new RegExp(pattern.source, pattern.flags.replace('g', '')).test(text) : text.includes(asText(pattern)))),
      activate: (...args) => {
        const force = args.some((arg) => arg === true);
        const names = args.filter((arg) => typeof arg === 'string' || typeof arg === 'number' || arg instanceof RegExp);
        const record = this.find(names.at(-1));
        if (record) this.activated.set(record.id, { force });
        return record ? entryView(record) : null;
      },
      activatekeys: (keys) => { (Array.isArray(keys) ? keys : [keys]).forEach((key) => this.keywords.push(asText(key))); return []; },
      entries: () => this.input.lore.map(entryView),
      inject: (key, text, order = 100, sticky = 0) => { this.injections.set(asText(key), { key: asText(key), text: asText(text), order: Number(order) || 100, sticky: Number(sticky) || 0 }); return ''; },
      injected: (key) => this.injections.get(asText(key))?.text ?? '',
      hasinjected: (key) => this.injections.has(asText(key)),
      define: (name, value) => {
        const path = asText(name).split('.');
        if (path.some(isForbiddenKey)) return undefined;
        let node: Record<string, unknown> = this.shared;
        for (const part of path.slice(0, -1)) node = (isPlainObject(node[part]) ? node[part] : (node[part] = {})) as Record<string, unknown>;
        node[path.at(-1)!] = value;
        return value;
      },
      shared: (name) => (Object.prototype.hasOwnProperty.call(this.shared, asText(name)) ? this.shared[asText(name)] : undefined),
      variables: () => this.merged(),
      // The variable framework as templates see it: one answer per turn, never a second analysis pass.
      framework: () => ({
        isDuringExtraAnalysis: () => false, getMvuData: () => { const { $vars: _vars, ...stat } = this.input.tree; return { stat_data: stat, display_data: this.stat(true), delta_data: {}, schema: {}, initialized_lorebooks: {} }; },
        getMvuVariable: (data: unknown, path: unknown, options: unknown) => readPath((data as Tree | undefined)?.stat_data, parsePath(path as string)) ?? (options as Tree | undefined)?.default_value,
      }),
      parsejson: (text) => parseLooseJson(asText(text)),
      jsonpatch: (target, patch) => this.patched(toJson(target), patch),
      format: (value, kind) => (kind === 'yaml' ? dumpYaml(value) : kind === 'yaml-index' ? indexedYaml(value) : kind === 'json' ? (typeof value === 'string' ? value : value === undefined ? '' : JSON.stringify(value)) : asText(value)),
      clock: (kind, a, b) => this.clock(kind, a, b),
      roll: (spec) => rollDice(asText(spec), this.random),
      choose: (list) => (Array.isArray(list) && list.length ? list[Math.floor(this.random() * list.length)] : ''),
      pick: (list) => (Array.isArray(list) && list.length ? list[Math.floor(seededRandom(`${this.input.chatId}|${JSON.stringify(list)}`)() * list.length)] : ''),
      outlet: (name) => this.input.lore.filter((record) => record.enabled && record.slot === 'outlet' && record.outlet === asText(name) && this.when(record)).sort((a, b) => a.order - b.order).map((record) => this.include({ id: record.id }, null)).join('\n'),
      literal: (text) => parseLiteral(asText(text)),
      quickreply: () => '', preset: () => '',
      program: (name, ...args) => {
        const values = args.map(toJson);
        const owned = this.input.functionOwner + '::' + asText(name);
        const target = this.input.functionOwner && Object.hasOwn(this.input.functions ?? {}, owned) ? owned : asText(name);
        const key = callKey(target, values);
        if (this.input.calls?.has(key)) return this.input.calls.get(key);
        const call = { key, name: target, args: values };
        this.needed.set(key, call);
        throw new PendingCall(call);
      },
      during: (spec) => this.during(parseLooseJson(asText(spec))),
    };
  }

  private patched(target: Json, change: unknown): Json {
    const holder: Tree = { root: structuredClone(target) };
    const parsed = parseStateInput(change);
    if (parsed.errors.length) throw new LogicError('patch', parsed.errors.map((e) => e.message).join('；'));
    for (const op of parsed.ops) {
      const moved = op.op === 'move' ? { ...op, from: ['root', ...op.from], path: ['root', ...op.path] } : { ...op, path: ['root', ...op.path] };
      applyOp(holder, moved as StateOp, { create: true });
    }
    return holder.root!;
  }

  /** `{start, end, value}` windows against the story clock kept in state. */
  private during(spec: unknown): boolean {
    if (!isPlainObject(spec)) return Boolean(spec);
    const dict = spec as Record<string, any>;
    const value = dict.path !== undefined ? readPath(this.input.tree, parsePath(dict.path)) : this.input.turn;
    const low = dict.from ?? dict.start ?? dict.gte;
    const high = dict.to ?? dict.end ?? dict.lte;
    const compare = (a: any, b: any) => (typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b)));
    return (low === undefined || compare(value, low) >= 0) && (high === undefined || compare(value, high) <= 0);
  }
}
