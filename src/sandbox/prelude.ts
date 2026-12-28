/**
 * Runs inside the isolated realm before any card program. Provides the deterministic library set and a small,
 * recorded host surface: state, variables, chat, lore, notes and generation requests. There is no DOM, no
 * network, no real clock and no way out; interfaces outside the surface are recorded by name and throw.
 */
import { useRandom } from './seeded';
import { sameStore, storeRef, storeTree, type StoreRef } from '../core/state';
import { primaryStore } from './protocol';
import { stateAddressKey, type StateAddress, type StateStores } from '../shared/pack';
import lodash from 'lodash';
import * as zod from 'zod';
import YAML from 'js-yaml';
import JSON5 from 'json5';
import { fillMessageMacros } from '../shared/host-macros';
import { clone, expandMacros, frameworkApi, toLorebookEntry, Validators, variableApi } from '../shared/host-kit';
import { applyOp } from '../shared/state-ops';
import { equalJson, nativeSafe } from './support';
import { redact } from './diagnostics';
import { BehaviourTrace } from './trace';
import { CONDITION_TOOLS } from '../shared/conditions';
import { parsePath, readPath, type Json } from '../shared/logic';
import { pathValue, readVariable, runSlash, slashText, writeVariable, type SlashCall, type SlashHost } from '../shared/slash';
import { LEGACY_INITIALIZED, IFRAME_EVENTS, MVU_EVENTS, TAVERN_EVENTS } from '../shared/host-events';
import type {
  SandboxEvent, SandboxGeneration, SandboxLoreEntry, SandboxNote, SandboxRequest, SandboxResult, SandboxWorld, SchemaFacts,
} from './protocol';

type Dict = Record<string, any>;
type Script = { id: string; name: string; buttons: string[]; perspective?: string };
type Listener = { fn: (...args: any[]) => unknown; once: boolean; script: Script; targetScriptId?: string };

const root = globalThis as unknown as Dict;

let world!: SandboxWorld;
let trace = false;
let dryRun = false;
let currentScript: Script = { id: '', name: '', buttons: [] };
let currentEvent = '';
const observed = new BehaviourTrace(() => ({ moduleId: currentScript.id, event: currentEvent }));
const record = observed.record;
let primary: StoreRef;
let stores: StateStores;
let legacy = false;
const out: SandboxResult = {
  ok: true, error: null, state: {}, vars: { chat: {}, global: {}, character: {}, script: {}, storage: {} }, symbols: {}, symbolFunctions: [], notes: [], notices: [],
  lore: [], turnLore: [], loreAdded: [], generations: [], messages: [], editedMessages: [], slash: [], rejected: [], accepted: 0, schema: null, missing: [], touchesPage: false,
  network: [], listeners: [], macros: [], errors: [], log: [], elapsedMs: 0,
};
const missing = new Set<string>();
const note = (name: string) => {
  record('effect', 'missing', [], name);
  missing.add(name);
};
class HostUnsupported extends Error {
  constructor(name: string) {
    super(`宿主接口 ${name} 在 Agent 运行环境中不存在`);
    this.name = 'HostUnsupported';
  }
}
const fail = (where: string, error: unknown) => {
  const category = error instanceof HostUnsupported ? 'host-api' : error instanceof Error ? error.name : 'runtime';
  out.errors.push({ moduleId: redact(currentScript.id), event: redact(currentEvent), category: redact(category), where: redact(String(where)), message: redact(String((error as Error)?.message ?? error)) });
};

// Captured before boot. Scripts see the virtual clock only. Sampling controls telemetry cost,
// never execution. A repeated step is evidence of activity, not necessarily of progress.
const report = root.__progressSink;
delete root.__progressSink;
const wallTime = Date.now;
let sampled = wallTime();
let steps = 0;
function activity(type: 'heartbeat' | 'progress' | 'stall_diagnostic', reason = '', data = '') {
  report(currentScript.id, currentScript.name, currentEvent, steps, type, reason, data);
  steps = 0;
  sampled = wallTime();
}
let previousSnapshot = '';
let sampling = false;
function sampleLoop() {
  if (sampling || !world) return;
  sampling = true;
  try {
    const data = JSON.stringify(snapshot());
    const changed = previousSnapshot !== data;
    previousSnapshot = data;
    activity(changed ? 'progress' : 'heartbeat', '', changed ? data : '');
  } catch (error) {
    // A live object may be incomplete while its owner is still filling it.
    activity('stall_diagnostic', `暂时无法保存计算断点：${String(error)}`);
  } finally {
    sampling = false;
  }
}
const NativePromise = Promise;
const resolvePromise = Promise.resolve;
const thenPromise = Promise.prototype.then;
Object.defineProperties(root, {
  __sandboxStep: { value: () => {
    if ((++steps & 4095) === 0 && wallTime() - sampled >= 250) sampleLoop();
  } },
  __sandboxCycle: { value: (offset: number, promise?: typeof Promise) => {
    if (promise && (promise !== NativePromise || promise.resolve !== resolvePromise || promise.prototype.then !== thenPromise)) return;
    const reason = `${promise ? '微任务无条件重复调度自身' : '无退出条件的空循环'}（源码位置 ${offset}）`;
    activity('stall_diagnostic', reason);
    throw new Error(reason);
  } },
});

// -- Deterministic clock, timers, randomness -----------------------------------------------------

let clock = 0;
let sequence = 0;
interface Timer { id: number; at: number; order: number; every: number | null; fn: () => void; script: Script; event: string }
const timers = new Map<number, Timer>();
let randomState = 1;
const random = () => {
  randomState = (randomState + 0x6d2b79f5) | 0;
  let t = Math.imul(randomState ^ (randomState >>> 15), 1 | randomState);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const schedule = (fn: unknown, delay: unknown, every: boolean, args: unknown[]): number => {
  const id = ++sequence;
  const wait = Math.max(0, Number(delay) || 0);
  if (typeof fn !== 'function') return id;
  timers.set(id, { id, at: clock + wait, order: id, every: every ? Math.max(1, wait) : null, fn: () => (fn as (...input: unknown[]) => unknown)(...args), script: currentScript, event: currentEvent });
  return id;
};

function installClock(now: number, seed: number): void {
  clock = now;
  randomState = seed | 0 || 1;
  const NativeDate = Date;
  class SandboxDate extends NativeDate {
    constructor(...args: any[]) {
      if (args.length === 0) super(clock);
      else super(...(args as [any]));
    }
    static override now(): number {
      return clock;
    }
  }
  root.Date = SandboxDate;
  useRandom(random);
  root.setTimeout = (fn: unknown, delay: unknown, ...args: unknown[]) => schedule(fn, delay, false, args);
  root.setInterval = (fn: unknown, delay: unknown, ...args: unknown[]) => schedule(fn, delay, true, args);
  root.requestAnimationFrame = (fn: unknown) => schedule(fn, 16, false, [clock]);
  root.requestIdleCallback = (fn: unknown) => schedule(fn, 1, false, [{ didTimeout: false, timeRemaining: () => 10 }]);
  root.clearTimeout = root.clearInterval = root.cancelAnimationFrame = root.cancelIdleCallback = (id: number) => void timers.delete(id);
  root.queueMicrotask = (fn: () => void) => void Promise.resolve().then(fn);
  root.performance = { now: () => clock - now, mark: () => undefined, measure: () => undefined, timeOrigin: now };
}

// -- Browser-ish value types that pure code commonly touches -------------------------------------

const blobs = new Map<string, string>();
class SandboxBlob {
  readonly text_: string;
  readonly type: string;
  constructor(parts: unknown[] = [], options: { type?: string } = {}) {
    this.text_ = parts.map((part) => (part instanceof SandboxBlob ? part.text_ : typeof part === 'string' ? part : String(part))).join('');
    this.type = options.type ?? '';
  }
  get size() { return this.text_.length; }
  text() { return Promise.resolve(this.text_); }
}
class SandboxURL {
  href: string; protocol = ''; host = ''; hostname = ''; pathname = '/'; search = ''; hash = ''; origin = '';
  constructor(input: string, base?: string) {
    let source = String(input);
    if (!/^[a-z][\w+.-]*:/i.test(source) && base) source = `${String(base).replace(/[^/]*$/, '')}${source.replace(/^\.?\//, '')}`;
    const match = /^([a-z][\w+.-]*:)(?:\/\/([^/?#]*))?([^?#]*)(\?[^#]*)?(#.*)?$/i.exec(source);
    if (!match) throw new TypeError(`Invalid URL: ${source}`);
    this.href = source; this.protocol = match[1]!; this.host = match[2] ?? ''; this.hostname = this.host.replace(/:\d+$/, '');
    this.pathname = match[3] || '/'; this.search = match[4] ?? ''; this.hash = match[5] ?? ''; this.origin = this.host ? `${this.protocol}//${this.host}` : 'null';
  }
  toString() { return this.href; }
  static createObjectURL(blob: SandboxBlob): string {
    const id = `blob:sandbox/${blobs.size + 1}`;
    blobs.set(id, blob.text_);
    return id;
  }
  static revokeObjectURL(): void { /* kept: imports resolve asynchronously */ }
  static canParse(input: string): boolean { try { return Boolean(new SandboxURL(input)); } catch { return false; } }
}
const utf8Encode = (value: string): Uint8Array => Uint8Array.from(unescape(encodeURIComponent(value)), (ch) => ch.charCodeAt(0));
const utf8Decode = (bytes: ArrayLike<number>): string => {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index]!);
  try { return decodeURIComponent(escape(binary)); } catch { return binary; }
};
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function installValueTypes(): void {
  root.Blob = SandboxBlob;
  root.URL = SandboxURL;
  root.TextEncoder = class { encode(value = '') { return utf8Encode(value); } };
  root.TextDecoder = class { decode(value?: ArrayBuffer | ArrayBufferView) { return value ? utf8Decode(value instanceof ArrayBuffer ? new Uint8Array(value) : new Uint8Array((value as Uint8Array).buffer, (value as Uint8Array).byteOffset, (value as Uint8Array).byteLength)) : ''; } };
  root.btoa = (value: string) => {
    let result = '';
    for (let index = 0; index < value.length; index += 3) {
      const [a, b, c] = [value.charCodeAt(index), value.charCodeAt(index + 1), value.charCodeAt(index + 2)];
      const triple = (a << 16) | ((b || 0) << 8) | (c || 0);
      result += B64[(triple >> 18) & 63]! + B64[(triple >> 12) & 63]! + (Number.isNaN(b) ? '=' : B64[(triple >> 6) & 63]!) + (Number.isNaN(c) ? '=' : B64[triple & 63]!);
    }
    return result;
  };
  root.atob = (value: string) => {
    let result = '';
    let buffer = 0;
    let bits = 0;
    for (const ch of value.replace(/[\s=]+/g, '')) {
      const index = B64.indexOf(ch);
      if (index < 0) throw new Error('Invalid base64');
      buffer = (buffer << 6) | index;
      bits += 6;
      if (bits >= 8) { bits -= 8; result += String.fromCharCode((buffer >> bits) & 255); }
    }
    return result;
  };
  root.structuredClone = (value: unknown) => lodash.cloneDeep(value);
  root.crypto = {
    randomUUID: () => 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => Math.floor(random() * 16).toString(16)),
    getRandomValues: (list: Uint8Array) => { for (let index = 0; index < list.length; index += 1) list[index] = Math.floor(random() * 4294967296); return list; },
  };
  class Signal {
    aborted = false;
    reason: unknown;
    listeners = new Set<() => void>();
    addEventListener(name: string, fn: () => void) { if (name === 'abort') this.listeners.add(fn); }
    removeEventListener(name: string, fn: () => void) { if (name === 'abort') this.listeners.delete(fn); }
    throwIfAborted() { if (this.aborted) throw this.reason; }
    abort(reason: unknown = new Error('Aborted')) {
      if (this.aborted) return;
      this.aborted = true;
      this.reason = reason;
      for (const fn of this.listeners) fn.call(this);
      this.listeners.clear();
    }
    static timeout(ms: number) {
      const signal = new Signal();
      root.setTimeout(() => signal.abort(new Error('Timeout')), ms);
      return signal;
    }
    static any(signals: Signal[]) {
      const combined = new Signal();
      for (const item of signals) {
        if (item.aborted) { combined.abort(item.reason); break; }
        item.addEventListener('abort', () => combined.abort(item.reason));
      }
      return combined;
    }
  }
  root.AbortController = class { signal = new Signal(); abort(reason?: unknown) { this.signal.abort(reason); } };
  root.AbortSignal = Signal;
  // Libraries probe the environment (e.g. Zod tests the user agent before codegen).
  // These are real sandbox properties. Browser-specific services stay unavailable.
  root.navigator = new Proxy({ userAgent: 'ParadiseSandbox', language: 'zh-CN', onLine: false }, {
    get(target, key) {
      if (typeof key === 'string' && !(key in target)) pageAccess('navigator.' + key);
      return Reflect.get(target, key);
    },
  });
  const storageOrigin = at({ system: 'script', scope: 'storage' });
  world.vars.storage = observed.view(world.vars.storage, storageOrigin, true);
  const storage = {
    getItem: (key: string) => { if (!Object.hasOwn(world.vars.storage, key)) record('read', 'storage', [String(key)], undefined, 'script'); return Object.hasOwn(world.vars.storage, key) ? world.vars.storage[String(key)]! : null; },
    setItem: (key: string, value: unknown) => { world.vars.storage[String(key)] = String(value); },
    removeItem: (key: string) => { delete world.vars.storage[String(key)]; },
    key: (index: number) => Object.keys(world.vars.storage)[index] ?? null,
    clear: () => { for (const key of Object.keys(world.vars.storage)) delete world.vars.storage[key]; },
    get length() { return Object.keys(world.vars.storage).length; },
  };
  root.localStorage = root.sessionStorage = storage;
  root.fetch = (input: unknown) => {
    const url = String((input as Dict)?.url ?? input);
    out.network.push(redact(url));
    record('effect', 'network', [], 'fetch');
    return Promise.reject(new HostUnsupported(`fetch(${redact(url)})`));
  };
  root.console = Object.fromEntries(['log', 'info', 'debug', 'warn', 'error', 'trace', 'group', 'groupCollapsed', 'groupEnd', 'table', 'time', 'timeEnd', 'dir', 'assert', 'count'].map((level) => [level, (...args: unknown[]) => {
    out.log.push(redact(`${level}: ${args.map((arg) => (typeof arg === 'string' ? arg : nativeSafe(arg))).join(' ')}`));
  }]));
}

// -- Events ----------------------------------------------------------------------------------------

const listeners = new Map<string, Listener[]>();
const targetedButtons = new Map<string, { name: string; scriptId: string }>();
const on = (name: string, fn: Listener['fn'], where: 'last' | 'first' | 'end' = 'end', once = false) => {
  const raw = String(name);
  const targeted = targetedButtons.get(raw);
  const key = targeted ? `button:${targeted.name}` : raw;
  const list = listeners.get(key) ?? [];
  if (!list.some((item) => item.fn === fn && item.targetScriptId === targeted?.scriptId)) {
    const item: Listener = { fn, once, script: currentScript, ...(targeted ? { targetScriptId: targeted.scriptId } : {}) };
    if (where === 'first') list.unshift(item);
    else list.push(item);
    record('register', 'event', [], key);
  }
  listeners.set(key, list);
  return { stop: () => off(raw, fn) };
};
const off = (name: string, fn: Listener['fn']) => {
  const raw = String(name);
  const targeted = targetedButtons.get(raw);
  const key = targeted ? `button:${targeted.name}` : raw;
  listeners.set(key, (listeners.get(key) ?? []).filter((item) => item.fn !== fn || (targeted !== undefined && item.targetScriptId !== targeted.scriptId)));
};
async function dispatch(name: string, args: unknown[], targetScriptId?: string): Promise<void> {
  const raw = String(name);
  const targeted = !targetScriptId ? targetedButtons.get(raw) : undefined;
  const eventName = targeted ? `button:${targeted.name}` : raw;
  const scriptId = targetScriptId ?? targeted?.scriptId;
  const registered = listeners.get(eventName) ?? [];
  const queue = scriptId ? registered.filter((item) => (item.targetScriptId ?? item.script.id) === scriptId) : [...registered];
  const button = eventName.startsWith('button:');
  if (!button) record('emit', 'event', [], eventName);
  else if (!queue.length) record('button', 'event', [], eventName.slice(7));
  for (const item of queue) {
    if (item.once) listeners.set(eventName, (listeners.get(eventName) ?? []).filter((entry) => entry !== item));
    const previous = currentScript;
    const previousEvent = currentEvent;
    currentScript = item.script;
    currentEvent = eventName;
    if (button) record('button', 'event', [], eventName.slice(7));
    steps++;
    activity('heartbeat');
    try {
      await item.fn(...listenerArgs(eventName, args));
    } catch (error) {
      fail(`event:${eventName}`, error);
    } finally {
      currentScript = previous;
      currentEvent = previousEvent;
    }
  }
}
async function emit(name: string, ...args: unknown[]): Promise<void> {
  return dispatch(name, args);
}

// -- Variables ---------------------------------------------------------------------------------------

let mvuData: Dict = {};
const rangeOf = (value: unknown): [number, number] => {
  const last = world.chat.length - 1;
  const fix = (part: string) => { const parsed = Number(part.replace(/\{\{lastMessageId\}\}/gi, String(last))); return parsed < 0 ? last + 1 + parsed : parsed; };
  const source = String(value).trim();
  const pair = /^(-?[\d{}a-z]+)\s*-\s*(-?[\d{}a-z]+)$/i.exec(source);
  if (pair) return [fix(pair[1]!), fix(pair[2]!)];
  const single = fix(source);
  return [single, single];
};
const scopeOf = (scope: string, ...prefix: string[]) => (path: string[]) => ({ scope, path: [...prefix, ...path] });
const at = (ref: StoreRef) => (path: string[]) => ({ ...ref, path });
const stateOrigin = (path: string[]) => legacy && !world.framework ? { system: primary.system, scope: 'state', path } : at(primary)(path);
const helper = (scope: string) => ({ system: 'helper', scope });
const native = (scope: string) => ({ system: 'native', scope });
const categories: Record<string, string> = { stat_data: 'state', display_data: 'display', delta_data: 'delta' };
const frameworkOrigin = (path: string[]) => {
  const key = path[0]!;
  if (Object.hasOwn(categories, key)) return { system: 'mvu', scope: categories[key]!, path: path.slice(1) };
  return at(helper('message'))(path);
};
function messageIndex(option: Dict) {
  const id = option.message_id;
  return id === undefined || id === 'latest' ? world.chat.length - 1 : Number(id) < 0 ? world.chat.length + Number(id) : Number(id);
}
function addressFor(option: Dict = {}): StoreRef {
  const type = String(option.type ?? option.scope ?? 'chat');
  if (option.system) return storeRef({ system: String(option.system), scope: option.scope ?? option.type }, primary);
  if (type === 'message') {
    const index = messageIndex(option);
    if (index !== world.chat.length - 1) return helper('message:' + index);
    return helper('message');
  }
  if (type === 'script') return helper('script:' + String(option.script_id ?? currentScript.id));
  if (type === 'character') return helper(option.character_id === undefined ? type : 'character:' + String(option.character_id));
  if (type === 'global') return native(type);
  if (type === 'local' || type === 'chat') return legacy && !world.framework ? primary : native('chat');
  return helper(type);
}
function originOf(option: Dict = {}) {
  const ref = addressFor(option);
  if (!option.system && ref.system === 'helper' && ref.scope === 'message') {
    if (world.framework) return frameworkOrigin;
    if (legacy) return stateOrigin;
  }
  return legacy && sameStore(ref, primary) ? stateOrigin : at(ref);
}

// All lenses for an address use the same live backing object, even after a whole-tree replacement.
function lens(ref: StoreRef): { get: () => Dict; put: (value: Dict) => void } {
  const { system, scope } = ref;
  if (sameStore(ref, primary)) return {
    get: () => (world.framework ? mvuData.stat_data : mvuData) ?? {},
    put: (value) => { if (world.framework) mvuData.stat_data = value; else mvuData = value; },
  };
  if (system === 'mvu' && world.framework && (scope === 'display' || scope === 'delta')) {
    const key = scope + '_data';
    return { get: () => mvuData[key] ?? {}, put: value => { mvuData[key] = value; } };
  }
  if (system === 'native' && (scope === 'global' || scope === 'chat') || system === 'helper' && scope === 'character') {
    const key = scope as 'chat' | 'global' | 'character';
    return { get: () => world.vars[key], put: value => { world.vars[key] = value; } };
  }
  if (system === 'helper' && scope.startsWith('message:')) {
    const message = world.chat[Number(scope.slice(8))];
    if (message) return {
      get: () => message.data ?? storeTree(stores, ref),
      put: value => {
        message.data = value;
        storeTree(stores, ref, true);
        stores[system]![scope] = value;
      },
    };
  }
  if (system === 'helper' && scope.startsWith('script:')) {
    const id = scope.slice(7);
    return { get: () => Object.hasOwn(world.vars.script, id) ? world.vars.script[id]! : {},
      put: value => { Object.defineProperty(world.vars.script, id, {value, enumerable:true, configurable:true, writable:true}); } };
  }
  const tree = storeTree(stores, ref, true);
  return { get: () => tree, put: value => { stores[system]![scope] = value; } };
}
function rawTable(option: Dict = {}) {
  synchronizeAliases();
  const ref = addressFor(option);
  if (ref.system === 'helper' && ref.scope === 'message' && !option.system && (world.framework || legacy))
    return { get: () => mvuData, put: (value: Dict) => { mvuData = value; } };
  return lens(ref);
}
const aliases: { from: StateAddress; to: StateAddress }[] = [];
const originals = new Map<string, unknown>();
function synchronizeAliases() {
  if (!aliases.length) return;
  const read = (address: StateAddress) => readPath(lens(address).get(), address.path);
  const write = (address: StateAddress, value: unknown) => {
    if (equalJson(read(address), value)) return;
    const target = lens(address);
    const tree = target.get();
    if (value === undefined) lodash.unset(tree, address.path);
    else lodash.set(tree, address.path, clone(value));
    target.put(tree);
  };
  const changes = new Map<string, unknown>();
  for (const { from, to } of aliases) {
    const key = stateAddressKey(to);
    const current = read(to);
    const via = read(from);
    const previous = originals.get(key);
    if (!originals.has(key)) {
      if (current === undefined && via !== undefined) write(to, via);
    } else if (!equalJson(via, previous)) {
      if (!equalJson(current, previous) && !equalJson(current, via) || changes.has(key) && !equalJson(changes.get(key), via))
        throw new Error('映射写入冲突 ' + key);
      changes.set(key, via);
      write(to, via);
    }
  }
  for (const { from, to } of aliases) {
    const value = read(to);
    write(from, value);
    originals.set(stateAddressKey(to), clone(value));
  }
}
function startStores() {
  legacy = !world.stores && !world.primary;
  primary = world.primary ?? primaryStore({ system: 'native', framework: world.framework });
  stores = world.stores ?? {};
  const seed = (ref: StoreRef, fallback: Dict) => {
    if (Object.hasOwn(stores, ref.system) && Object.hasOwn(stores[ref.system]!, ref.scope)) return storeTree(stores, ref);
    const tree = storeTree(stores, ref, true);
    Object.assign(tree, fallback);
    return tree;
  };
  const state = seed(primary, world.state);
  mvuData = world.framework ? { ...stores.helper?.message, stat_data: state,
    display_data: stores.mvu?.display ?? clone(state), delta_data: stores.mvu?.delta ?? {},
    schema: {}, initialized_lorebooks: world.book ? { [world.book.name]: [] } : {} } : state;
  if (!sameStore(primary, native('chat'))) world.vars.chat = seed(native('chat'), world.vars.chat);
  world.vars.global = seed(native('global'), world.vars.global);
  world.vars.character = seed(helper('character'), world.vars.character);
  for (const scope of Object.keys(stores.helper ?? {})) if (scope.startsWith('script:')) lens(helper(scope)).put(stores.helper![scope]!);
  for (const [index, item] of world.chat.entries()) if (item.data && index < world.chat.length - 1)
    item.data = seed(helper('message:' + index), item.data);
  for (const m of world.mappings ?? []) if (!m.mode || m.mode === 'alias') {
    const from = { ...storeRef({system:m.fromSystem ?? m.system, scope:m.fromScope ?? m.scope},primary), path:m.from };
    const to = { ...storeRef({system:m.toSystem ?? m.system, scope:m.toScope ?? m.scope},primary), path:m.to };
    aliases.push({from, to});
  }
  synchronizeAliases();
}
function saveStores() {
  synchronizeAliases();
  const project = (ref: StoreRef) => {
    storeTree(stores, ref, true);
    stores[ref.system]![ref.scope] = lens(ref).get();
  };
  project(primary);
  project(native('chat'));
  project(native('global'));
  project(helper('character'));
  for (const id of Object.keys(world.vars.script)) project(helper('script:' + id));
  if (world.framework) {
    project({system:'mvu',scope:'display'});
    project({system:'mvu',scope:'delta'});
    const { stat_data, display_data, delta_data, schema, initialized_lorebooks, ...extra } = mvuData;
    if (Object.keys(extra).length || stores.helper?.message) stores.helper!.message = extra;
  }
  return stores;
}
function listenerArgs(name: string, args: unknown[]) {
  if (!observed.enabled || !args[0] || typeof args[0] !== 'object') return args;
  const [first, ...rest] = args;
  if (name === MVU_EVENTS.BEFORE_MESSAGE_UPDATE) {
    return [observed.view(first, (path) => path[0] === 'variables' ? originOf({ type: 'message' })(path.slice(1)) : scopeOf('event')(path), true), ...rest];
  }
  if (name === MVU_EVENTS.VARIABLE_INITIALIZED || name === LEGACY_INITIALIZED) {
    return [observed.view(first, originOf({ type: 'message' }), true), ...rest];
  }
  if ([MVU_EVENTS.VARIABLE_UPDATE_STARTED, MVU_EVENTS.COMMAND_PARSED, MVU_EVENTS.VARIABLE_UPDATE_ENDED].some((event) => event === name)) {
    if (name === MVU_EVENTS.VARIABLE_UPDATE_ENDED && rest[0] && typeof rest[0] === 'object') rest[0] = observed.view(rest[0], frameworkOrigin);
    return [observed.view(first, frameworkOrigin, true), ...rest];
  }
  return args;
}
function variableTable(option?: Dict) {
  const target = rawTable(option);

  const origin = originOf(option);
  return {
    get: target.get,
    put(value: Dict) {
      observed.changes(target.get(), value, origin);
      target.put(observed.raw(value));
      synchronizeAliases();
    },
  };
}
function table(option?: Dict) {
  const target = variableTable(option);
  return { get: () => observed.view(target.get(), originOf(option), true), put: target.put };
}
const variables = variableApi(lodash, variableTable);
const { insertOrAssignVariables, insertVariables, deleteVariable, overwrite: mergeOverwrite } = variables;
const getVariables = (option?: Dict) => observed.view(variables.getVariables(option), originOf(option));
const replaceVariables = (value: Dict, option?: Dict) => variables.replaceVariables(observed.raw(value), option);
const updateVariablesWith = (updater: (value: Dict) => any, option?: Dict) => variables.updateVariablesWith((value) => {
  const result = observed.raw(updater(observed.view(value, originOf(option))));
  return result && typeof result.then === 'function' ? result.then((next: Dict) => observed.raw(next)) : observed.raw(result);
}, option);
const getAllVariables = () => observed.view(mergeOverwrite(mergeOverwrite(clone(world.vars.global), clone(lens(native('chat')).get())), clone(mvuData)), (path) => {
  if (Object.hasOwn(mvuData, path[0]!)) return world.framework ? frameworkOrigin(path) : stateOrigin(path);
  return at(native(Object.hasOwn(world.vars.chat, path[0]!) ? 'chat' : 'global'))(path);
});

// -- Schema ------------------------------------------------------------------------------------------

const validators = new Validators();
const schemas = validators.list;
const registerMvuSchema = validators.register;
const parseState = (state: Dict) => validators.parse(state);
function numericLeaves(node: unknown, path: string[], found: string[][]): void {
  if (typeof node === 'number') found.push(path);
  else if (node && typeof node === 'object') for (const key of Object.keys(node)) numericLeaves((node as Dict)[key], [...path, key], found);
}
function schemaFacts(samples: Dict[]): SchemaFacts {
  const facts: SchemaFacts = { registered: schemas.length > 0, jsonSchema: null, defaults: null, ranges: [], structural: true, samples: [] };
  if (!schemas.length) return facts;
  try {
    facts.jsonSchema = clone((zod as unknown as Dict).toJSONSchema(schemas[schemas.length - 1]!(), { io: 'input', unrepresentable: 'any', cycles: 'ref', reused: 'inline' })) as Json;
  } catch (error) {
    fail('schema', error);
  }
  const empty = parseState({});
  if (empty.ok) facts.defaults = clone(empty.value) as Record<string, Json>;
  const probe = [...samples, ...(empty.ok ? [empty.value] : [])];
  const seen = new Set<string>();
  for (const sample of probe) {
    const base = parseState(sample);
    facts.samples.push({ ok: base.ok, value: base.ok ? (clone(base.value) as Record<string, Json>) : null, issues: base.issues, wrong: base.wrong });
    if (!base.ok) continue;
    const stable = parseState(base.value);
    if (!stable.ok || !equalJson(stable.value, base.value)) facts.structural = false;
    const leaves: string[][] = [];
    numericLeaves(base.value, [], leaves);
    for (const path of leaves) {
      const key = JSON.stringify(path);
      if (seen.has(key)) continue;
      seen.add(key);
      const push = (value: number) => {
        const next = clone(base.value);
        lodash.set(next, path, value);
        const result = parseState(next);
        return result.ok ? readPath(result.value, path) : undefined;
      };
      const high = push(1e9);
      const low = push(-1e9);
      const half = push((readPath(base.value, path) as number) + 0.5);
      const max = typeof high === 'number' && high !== 1e9 ? high : null;
      const min = typeof low === 'number' && low !== -1e9 ? low : null;
      const integer = typeof half === 'number' && Number.isInteger(half);
      if (max !== null || min !== null || integer) facts.ranges.push({ path, min, max, integer });
    }
  }
  return facts;
}

// -- Variable framework facade -------------------------------------------------------------------------

const { applyCommands, Mvu } = frameworkApi({
  tools: lodash, validators, emit, getVariables, replaceVariables, current: () => mvuData, setCurrent: (value) => {
    observed.changes(mvuData, value, originOf({ type: 'message' }));
    mvuData = value;
  },
  accepted: () => { out.accepted += 1; }, rejected: (op, reason) => { out.rejected.push({ op, reason }); },
  pending: issues => out.notices.push({ level: 'warning', text: redact('开场状态待补齐，补齐后触发变量更新结束事件。' + issues.join('；')) }),
});
const currentMvu = Mvu.getCurrentMvuData;
Mvu.getCurrentMvuData = () => observed.view(currentMvu(), originOf({ type: 'message' }));

// -- Lore ------------------------------------------------------------------------------------------------

const toWorldbookEntry = (entry: SandboxLoreEntry): Dict => ({
  uid: entry.uid, name: entry.name, enabled: entry.enabled,
  strategy: { type: entry.constant ? 'constant' : 'selective', keys: [...entry.keys], keys_secondary: { logic: entry.logic ?? 'and_any', keys: [...(entry.keys2 ?? [])] }, scan_depth: 'same_as_global' },
  position: { type: entry.position ?? 'after_character_definition', role: entry.role ?? 'system', depth: entry.depth ?? 4, order: entry.order ?? 100 },
  content: entry.content, probability: entry.probability ?? 100, recursion: { prevent_incoming: false, prevent_outgoing: false, delay_until: null }, effect: { sticky: null, cooldown: null, delay: null }, extra: {},
});
const loreView = (entry: Dict) => observed.view(entry, scopeOf('lore', String(entry.uid)));
const worldbookView = (entry: SandboxLoreEntry) => loreView(toWorldbookEntry(entry));
const lorebookEntries = (): Dict[] => (world.book?.entries ?? []).map((entry) => loreView(toLorebookEntry(toWorldbookEntry(entry))));
function loreChange(uid: number, fields: Dict, name: 'patch' | 'turn' | 'add') {
  if (!observed.enabled) return;
  for (const field of Object.keys(fields)) record('lore', 'lore', [String(uid), field], name);
}
function addLore(entry: SandboxLoreEntry) {
  loreChange(entry.uid, entry, 'add');
  out.loreAdded.push(entry);
}
function patchLore(uid: number, patch: Dict): void {
  const entry = world.book?.entries.find((item) => item.uid === uid);
  if (!entry) return;
  const fields: Dict = {};
  if (patch.enabled !== undefined) fields.enabled = Boolean(patch.enabled);
  if (typeof patch.content === 'string') fields.content = patch.content;
  const name = patch.name ?? patch.comment;
  if (typeof name === 'string') fields.name = name;
  const type = patch.strategy?.type ?? patch.type;
  if (type) fields.constant = type === 'constant';
  const keys = patch.strategy?.keys ?? patch.keys;
  if (Array.isArray(keys)) fields.keys = keys.map(String);
  const order = patch.position?.order ?? patch.order;
  if (typeof order === 'number') fields.order = order;
  const changed: Record<string, Json> = {};
  for (const [key, value] of Object.entries(fields)) if (!equalJson((entry as unknown as Dict)[key], value)) changed[key] = value;
  if (!Object.keys(changed).length) return;
  loreChange(uid, changed, 'patch');
  Object.assign(entry, changed);
  const existing = out.lore.find((item) => item.uid === uid);
  if (existing) Object.assign(existing.patch, changed);
  else out.lore.push({ uid, patch: changed });
}
const bookOf = (name?: unknown) => {
  if (!world.book) throw new Error(`世界书不存在：${String(name)}`);
  return world.book;
};
const replaceBook = (entries: Dict[]) => {
  const known = new Set(world.book?.entries.map((entry) => entry.uid));
  entries = entries.map((entry) => observed.raw(entry));
  entries.forEach((entry) => {
    if (known.has(entry.uid)) patchLore(entry.uid, entry);
    else addLore({ uid: Number(entry.uid) || 900000 + out.loreAdded.length, name: String(entry.name ?? entry.comment ?? '新条目'), content: String(entry.content ?? ''), enabled: entry.enabled !== false, constant: (entry.strategy?.type ?? entry.type) === 'constant', keys: (entry.strategy?.keys ?? entry.keys ?? []).map(String) });
  });
  const kept = new Set(entries.map((entry) => entry.uid));
  world.book?.entries.forEach((entry) => { if (!kept.has(entry.uid)) patchLore(entry.uid, { enabled: false }); });
};

// -- Chat ---------------------------------------------------------------------------------------------------

const toChatMessage = (message: SandboxWorld['chat'][number], index: number, swiped: boolean): Dict => {
  const base = { message_id: index, name: message.name, role: message.role, is_hidden: Boolean(message.hidden) };
  const data = observed.view(index === world.chat.length - 1 ? clone(mvuData) : clone(message.data ?? {}), originOf({ type: 'message', message_id: index }));
  if (swiped) return { ...base, swipe_id: message.swipe ?? 0, swipes: message.swipes ?? [message.text], swipes_data: [data], swipes_info: [{}] };
  return { ...base, message: message.text, data, extra: {} };
};
const getChatMessages = (range: unknown, option: Dict = {}) => {
  const [from, to] = rangeOf(range);
  return world.chat
    .map((message, index) => ({ message, index }))
    .filter(({ message, index }) => index >= from && index <= to && (!option.role || option.role === 'all' || option.role === message.role) && (!option.hide_state || option.hide_state === 'all' || (option.hide_state === 'hidden') === Boolean(message.hidden)))
    .map(({ message, index }) => toChatMessage(message, index, Boolean(option.include_swipes ?? option.include_swipe)));
};
const stMessage = (message: SandboxWorld['chat'][number], index: number): Dict => ({
  name: message.name, is_user: message.role === 'user', is_system: message.role === 'system' || Boolean(message.hidden), mes: message.text, swipe_id: message.swipe ?? 0, swipes: message.swipes ?? [message.text],
  extra: {}, send_date: '', variables: [observed.view(index === world.chat.length - 1 ? clone(mvuData) : clone(message.data ?? {}), originOf({ type: 'message', message_id: index }))],
});
let chatProxy: Dict[] | null = null;
const chatView = () => (chatProxy ??= world.chat.map(stMessage));

const setChatMessages = async (list: Dict[]) => {
  for (const item of list) {
    const index = Number(item.message_id) < 0 ? world.chat.length + Number(item.message_id) : Number(item.message_id);
    const target = world.chat[index];
    if (!target) continue;
    if (typeof item.message === 'string' && item.message !== target.text) {
      target.text = item.message;
      out.editedMessages.push({ index, text: item.message });
    }
    if (item.data) {
      const next = clone(observed.raw(item.data));
      observed.changes(index === world.chat.length - 1 ? mvuData : target.data, next, originOf({ type: 'message', message_id: index }));
      if (index === world.chat.length - 1) mvuData = next;
      else target.data = next;
    }
  }
  chatProxy = null;
};
const createChatMessages = async (list: Dict[]) => {
  record('effect', 'chat', [], 'createChatMessages');
  for (const item of list) out.messages.push({ role: String(item.role ?? 'assistant'), text: String(item.message ?? '') });
};

// -- Notes, generation, slash ----------------------------------------------------------------------------------

const notes = new Map<string, SandboxNote>();
const injectPrompts = (list: Dict[]) => {
  const ids: string[] = [];
  for (const item of Array.isArray(list) ? list : [list]) {
    const id = String(item.id ?? `note-${notes.size}`);
    ids.push(id);
    notes.set(id, { id, role: String(item.role ?? 'system'), content: String(item.content ?? ''), depth: Number(item.depth ?? 0), scan: Boolean(item.should_scan), scanOnly: item.position === 'none' });
  }
  return { uninject: () => ids.forEach((id) => notes.delete(id)) };
};
const setExtensionPrompt = (key: string, value: string, position: number, depth = 0, scan = false, role: unknown = 0) => {
  if (!value) notes.delete(key);
  else notes.set(key, { id: key, content: String(value), depth: Number(depth) || 0, role: role === 1 || role === 'user' ? 'user' : role === 2 || role === 'assistant' ? 'assistant' : 'system', scan, scanOnly: position === -1 && scan });
};
let generationCount = 0;
const occurrences = new Map<string, number>();
const hash = (value: string) => {
  let h = 2166136261;
  for (let index = 0; index < value.length; index += 1) h = Math.imul(h ^ value.charCodeAt(index), 16777619);
  return (h >>> 0).toString(36);
};
const generate = (config: Dict = {}): Promise<string> => {
  record('effect', 'generation', [], 'generate');
  const prompts: SandboxGeneration['prompts'] = [];
  const add = (role: unknown, content: unknown) => { if (typeof content === 'string' && content.trim()) prompts.push({ role: String(role ?? 'system'), content }); };
  for (const item of config.ordered_prompts ?? []) if (typeof item === 'object') add(item.role, item.content);
  for (const item of config.injects ?? []) add(item.role, item.content);
  for (const item of config.overrides?.chat_history?.prompts ?? []) add(item.role, item.content);
  add('user', config.user_input ?? config.quiet_prompt ?? config.prompt);
  const moduleId = currentScript.id;
  const perspective = config.perspective ?? currentScript.perspective;
  const frame = String(new Error().stack ?? '').split('\n').find(line => line.includes(moduleId + '.js:'));
  const callSite = currentEvent + '@' + (frame?.match(/:(\d+:\d+)\)?$/)?.[1] ?? 'dynamic');
  const source = JSON.stringify([moduleId, callSite, perspective ?? null, config.generation_id ?? null]);
  const instance = String((occurrences.get(source) ?? 0) + 1);
  occurrences.set(source, Number(instance));
  const legacyKey = String(config.generation_id ?? 'gen-' + ++generationCount + '-' + hash(JSON.stringify(prompts)));
  const key = JSON.stringify([moduleId, callSite, instance, perspective ?? null, config.generation_id ?? null]);
  if (Object.hasOwn(world.answers, key)) return Promise.resolve(world.answers[key]!);
  if (legacy && Object.hasOwn(world.answers, legacyKey)) return Promise.resolve(world.answers[legacyKey]!);
  out.generations.push({ key, moduleId, callSite, instance, ...(perspective !== undefined && { perspective: String(perspective) }),
    prompts, schema: clone(config.json_schema ?? null) });
  return new Promise(() => undefined);
};
const entryAt = (named: Record<string, string>, text = ''): SandboxLoreEntry | undefined => { const uid = Number(named.uid ?? text); return world.book?.entries.find((entry) => entry.uid === uid); };
const ENTRY_FIELDS: Record<string, (entry: SandboxLoreEntry) => unknown> = {
  content: (entry) => entry.content, comment: (entry) => entry.name, key: (entry) => entry.keys.join(', '), keysecondary: (entry) => (entry.keys2 ?? []).join(', '), order: (entry) => entry.order ?? 100, depth: (entry) => entry.depth ?? 4, constant: (entry) => entry.constant, disable: (entry) => !entry.enabled,
};
const isOn = (text: string) => /^(?:1|on|true)$/i.test(text.trim());
/** Commands that touch the chat, the lore or the model. */
const slashCommand = ({ name, named, text }: SlashCall): Promise<string | undefined> | string | undefined => {
  record('effect', 'slash', [], name);
  switch (name) {
    case 'send': out.messages.push({ role: 'user', text }); return '';
    case 'sys': case 'nar': case 'sendas': out.messages.push({ role: name === 'sendas' ? 'assistant' : 'system', text }); return '';
    case 'echo': case 'popup': out.notices.push({ level: /warn|error|success/.exec(named.severity ?? '')?.[0] ?? 'info', text: redact(text) }); return text;
    case 'inject': injectPrompts([{ id: named.id ?? 'slash', content: text, depth: Number(named.depth ?? 4), role: named.role ?? 'system', should_scan: isOn(named.scan ?? ''), position: named.position === 'none' ? 'none' : 'in_chat' }]); return '';
    case 'flushinject': case 'flushinjects': if (text.trim() || named.id) notes.delete((named.id ?? text).trim()); else notes.clear(); return '';
    case 'listinjects': return JSON.stringify(Object.fromEntries([...notes.values()].map((item) => [item.id, { value: item.content, depth: item.depth, role: item.role }])));
    case 'gen': case 'genraw': case 'sysgen': return generate({ user_input: text, ...(named.system ? { ordered_prompts: [{ role: 'system', content: named.system }, 'user_input'] } : {}) });
    case 'world': return '';
    case 'getcharbook': case 'getcharlore': case 'getchatbook': case 'getchatlore': case 'getglobalbooks': return name === 'getglobalbooks' ? '[]' : world.book?.name ?? '';
    case 'getentryfield': { const entry = entryAt(named, text); return entry ? slashText(ENTRY_FIELDS[named.field ?? 'content']?.(entry)) : ''; }
    case 'setentryfield': {
      const entry = entryAt(named);
      if (!entry) return '';
      const field = named.field ?? 'content';
      const list = () => text.split(/[,，]/).map((item) => item.trim()).filter(Boolean);
      patchLore(entry.uid, field === 'disable' ? { enabled: !isOn(text) } : field === 'constant' ? { type: isOn(text) ? 'constant' : 'selective' } : field === 'key' ? { keys: list() } : field === 'comment' ? { name: text } : field === 'order' ? { order: Number(text) } : { content: text });
      return '';
    }
    case 'findentry': { const field = ENTRY_FIELDS[named.field ?? 'key'] ?? ENTRY_FIELDS.key!; const found = world.book?.entries.find((entry) => slashText(field(entry)) === text) ?? world.book?.entries.find((entry) => slashText(field(entry)).toLowerCase().includes(text.toLowerCase())); return found ? String(found.uid) : ''; }
    case 'messages': { const [from, to] = rangeOf(text || '0-{{lastMessageId}}'); return world.chat.slice(from, to + 1).filter((item) => !named.role || item.role === named.role).map((item) => (named.names === 'off' ? item.text : `${item.name}: ${item.text}`)).join('\n\n'); }
    case 'is-mobile': return 'false';
    // These require a real host. Preserve the command for the caller's diagnostic.
    case 'trigger': case 'continue': case 'swipes-swipe': case 'chat-reload': case 'chat-render': case 'stop': case 'setinput': case 'bg': case 'sound': case 'expression-set': case 'sprite': case 'hide': case 'unhide': return undefined;
    default: return undefined;
  }
};
/** Keep closures, pipes, argument expansion and individual operations in the host parser.
 * Only command tokens at a command boundary are dispatched. Quoted arguments, macros
 * and escaped separators retain their literal text. Values never become script source. */
function triggerSlash(command: string): Promise<string> {
  const input = String(command);
  const variables = (option: Dict): Pick<SlashHost, 'read' | 'write'> => ({
    read: () => table(option).get() as Record<string, Json>,
    write: (_scope, change) => { updateVariablesWith(all => { change(all as Record<string, Json>); return all; }, option); },
  });
  const xb = variables(xbTable());
  let prefix = 'pt-store-';
  while (input.toLowerCase().includes('/' + prefix)) prefix += '-';
  const routed = input.replace(/\\.|"(?:\\.|[^"\\])*"|\{\{[\s\S]*?\}\}|\/\*[\s\S]*?\*\||(^|\||\{:)(\s*)\/(xb(?:get|set|add|del|push)var)(?=[\s|:]|$)/gi,
    (whole, at, space, name) => name ? at + space + '/' + prefix + name : whole);
  const host: SlashHost = {
    ...{ xb },
    read: scope => variables({ type:scope }).read(scope),
    write: (scope, change) => variables({ type:scope }).write(scope, change),
    macros: text => substitute(text), random,
    run(call) {
      if (!call.name.startsWith(prefix)) return slashCommand(call);
      const name = call.name.slice(prefix.length);
      const hasKey = call.named.key !== undefined;
      return runSlash('/' + name + (hasKey ? ' key=path' : '') + ' value', {
        ...host, ...xb, macros: token => token === 'path' ? call.named.key! : call.text,
      });
    },
    unknown(name, source) { record('effect', 'unsupported-slash', [], source); note('/' + name); out.slash.push(source); },
  };
  return runSlash(routed, host);
}

/** What conditional event scripts see as chat variables: JSON text for structures, numbers for numeric text. */
const xbTable = () => legacy ? { type: 'chat' } : { system: 'xiaobaix', scope: 'state' };
const localVariable = {
  get: (key: string): unknown => { const value = readVariable(table(xbTable()).get() as Record<string, Json>, String(key)); if (value === undefined || value === null) return ''; if (typeof value === 'object') return JSON.stringify(value); return typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)) ? Number(value) : value; },
  set: (key: string, value: unknown): unknown => { updateVariablesWith((all) => { writeVariable(all as Record<string, Json>, String(key), typeof value === 'string' ? pathValue(value) : (clone(value) as Json) ?? null); return all; }, xbTable()); return value; },
};

// -- Page access is recorded, never provided ----------------------------------------------------------------------

function pageAccess(name: string) {
  out.touchesPage = true;
  (out.pageDependencies ??= []).push({ name, event: redact(currentEvent), moduleId: redact(currentScript.id) });
  record('effect', 'page', [], name);
  note(name);
}
function requirePage(name: string): never {
  pageAccess(name);
  throw new HostUnsupported(name);
}
const jq = (input: unknown): unknown => {
  if (typeof input !== 'function') return requirePage('$');
  // A ready callback can register ordinary listeners without querying any browser object.
  return Promise.resolve().then(() => (input as () => unknown)()).catch((error) => fail('ready', error));
};

// -- Modules --------------------------------------------------------------------------------------------------------

const modules = new Map<string, Dict>();
const pendingImports: { id: number; code: string }[] = [];
const importWaiters = new Map<number, { resolve: (value: Dict) => void; reject: (error: Error) => void }>();
let importId = 0;
const mvuZod = { registerMvuSchema };
function builtinModule(specifier: string): Dict | null {
  const name = specifier.toLowerCase();
  if (/mvu_zod/.test(name)) return mvuZod;
  if (/(?:^|\/)magvarupdate(?:@[^/]+)?(?:\/|$)|\/mvu(?:\.min)?\.js$/.test(name)) return { Mvu, default: Mvu };
  if (/(?:^|\/)zod(?:@[\w.^~-]+)?(?:\/|$)/.test(name)) return { ...zod, default: zod, z: zod };
  if (/(?:^|\/)lodash(?:-es)?(?:@[\w.^~-]+)?(?:\/|$)/.test(name)) return { ...lodash, default: lodash };
  if (/(?:^|\/)(?:js-)?yaml(?:@[\w.^~-]+)?(?:\/|$)/.test(name)) return yamlModule;
  if (/(?:^|\/)json5(?:@[\w.^~-]+)?(?:\/|$)/.test(name)) return { ...JSON5, default: JSON5 };
  if (/(?:^|\/)klona(?:@[\w.^~-]+)?(?:\/|$)/.test(name)) return { klona: lodash.cloneDeep, default: lodash.cloneDeep };
  return null;
}
const yamlModule: Dict = {
  parse: (text: string) => YAML.load(text), stringify: (value: unknown) => YAML.dump(value, { lineWidth: -1, noRefs: true }), load: YAML.load, dump: YAML.dump,
};
yamlModule.default = yamlModule;
root.__import = (specifier: unknown): Promise<Dict> => {
  const name = String(specifier);
  const cached = modules.get(name);
  if (cached) return Promise.resolve(cached);
  const code = blobs.get(name) ?? /^data:text\/javascript[^,]*,([\s\S]*)$/.exec(name)?.[1];
  if (code !== undefined) {
    const id = ++importId;
    pendingImports.push({ id, code });
    return new Promise((resolve, reject) => importWaiters.set(id, { resolve, reject }));
  }
  const builtin = builtinModule(name);
  if (builtin) return Promise.resolve(builtin);
  out.network.push(redact(name));
  record('effect', 'network', [], 'import');
  return Promise.reject(new HostUnsupported(`import(${redact(name)})`));
};
root.__export = (id: number, exports: Dict) => { importWaiters.get(id)?.resolve(exports); importWaiters.delete(id); };

// -- Surface ----------------------------------------------------------------------------------------------------------

const UNSUPPORTED = [
  'playAudio', 'pauseAudio', 'getAudioList', 'replaceAudioList', 'appendAudioList', 'getAudioSettings', 'setAudioSettings', 'createCharacter', 'createOrReplaceCharacter', 'deleteCharacter',
  'replaceCharacter', 'updateCharacterWith', 'deleteChatMessages', 'rotateChatMessages', 'installExtension', 'uninstallExtension', 'reinstallExtension', 'updateExtension', 'uploadTavernFile',
  'deleteTavernFile', 'importRawCharacter', 'importRawChat', 'importRawPreset', 'importRawWorldbook', 'importRawTavernRegex', 'loadPreset', 'createPreset', 'createOrReplacePreset', 'deletePreset',
  'renamePreset', 'replacePreset', 'updatePresetWith', 'setPreset', 'createPersona', 'createOrReplacePersona', 'deletePersona', 'replacePersona', 'updatePersonaWith', 'replaceTavernRegexes', 'updateTavernRegexesWith',
];

function installHost(): void {
  const context: Dict = {
    get chat() { return chatView(); },
    get name1() { return world.user; },
    get name2() { return world.char; },
    characterId: 0, groupId: null, mainApi: 'openai', extensionSettings: {}, chatCompletionSettings: {}, powerUserSettings: {}, maxContext: Number.MAX_SAFE_INTEGER,
    get characters() { return [{ name: world.cardName, avatar: `${world.cardName}.png`, data: clone(world.card) }]; },
    get chatMetadata() { return { variables: table({ type: 'chat' }).get(), tainted: true }; },
    get chatId() { return world.chatId; },
    getCurrentChatId: () => world.chatId, saveMetadata: async () => undefined, saveMetadataDebounced: () => undefined, saveChat: async () => undefined, saveSettingsDebounced: () => undefined,
    substituteParams: (text: string) => substitute(text), setExtensionPrompt, registerMacro: (name: string) => out.macros.push(String(name)), unregisterMacro: () => undefined,
    eventSource: { on, once: (name: string, fn: Listener['fn']) => on(name, fn, 'end', true), makeLast: (name: string, fn: Listener['fn']) => on(name, fn, 'last'), makeFirst: (name: string, fn: Listener['fn']) => on(name, fn, 'first'), off, removeListener: off, emit, emitAndWait: emit },
    eventTypes: TAVERN_EVENTS, event_types: TAVERN_EVENTS, extensionPrompts: {}, getRequestHeaders: () => ({}), executeSlashCommandsWithOptions: async (text: string) => ({ pipe: await triggerSlash(text) }),
    generate: () => { note('SillyTavern.generate'); return Promise.resolve(); }, generateRaw: (config: Dict | string) => generate(typeof config === 'string' ? { user_input: config } : config),
    generateQuietPrompt: (config: Dict | string) => generate(typeof config === 'string' ? { user_input: config } : config), stopGeneration: () => false, isMobile: () => false,
    getTokenCountAsync: async (text: string) => Math.ceil(String(text).length / 1.6), callGenericPopup: async () => null, reloadCurrentChat: async () => undefined,
    ToolManager: { registerFunctionTool: () => note('registerFunctionTool'), isToolCallingSupported: () => false }, loadWorldInfo: async () => ({ entries: {} }), renderExtensionTemplateAsync: async () => '',
  };
  const helper: Dict = {
    getVariables, replaceVariables, updateVariablesWith, insertOrAssignVariables, insertVariables, deleteVariable, getAllVariables, registerVariableSchema: () => undefined,
    getChatMessages, setChatMessages, createChatMessages, getLastMessageId: () => world.chat.length - 1, getCurrentMessageId: () => world.chat.length - 1, getMessageId: () => world.chat.length - 1,
    getWorldbookNames: () => (world.book ? [world.book.name] : []), getGlobalWorldbookNames: () => [], getCharWorldbookNames: () => ({ primary: world.book?.name ?? null, additional: [] }), getChatWorldbookName: () => null,
    getWorldbook: async (name: unknown) => bookOf(name).entries.map(worldbookView), replaceWorldbook: async (_name: string, entries: Dict[]) => replaceBook(entries),
    updateWorldbookWith: async (name: unknown, updater: (entries: Dict[]) => any) => { const next = await updater(bookOf(name).entries.map(worldbookView)); replaceBook(next); return next; },
    createWorldbookEntries: async (_name: string, entries: Dict[]) => { replaceBook([...(world.book?.entries.map(toWorldbookEntry) ?? []), ...entries.map((entry, index) => ({ uid: 900000 + index, ...entry }))]); return { worldbook: [], new_entries: entries }; },
    deleteWorldbookEntries: async (_name: string, test: (entry: Dict) => boolean) => { const all = world.book?.entries.map(worldbookView) ?? []; replaceBook(all.filter((entry) => !test(entry))); return { worldbook: [], deleted_entries: all.filter(test) }; },
    createWorldbook: async () => false, createOrReplaceWorldbook: async (_name: string, entries: Dict[] = []) => { replaceBook(entries); return false; }, rebindCharWorldbooks: async () => undefined, rebindGlobalWorldbooks: async () => undefined, getOrCreateChatWorldbook: async () => world.book?.name ?? '',
    getLorebooks: () => (world.book ? [world.book.name] : []), getCharLorebooks: () => ({ primary: world.book?.name ?? null, additional: [] }), getCurrentCharPrimaryLorebook: () => world.book?.name ?? null, getLorebookSettings: () => ({ selected_global_lorebooks: [], scan_depth: 2 }), setLorebookSettings: () => undefined,
    getLorebookEntries: async () => lorebookEntries(), setLorebookEntries: async (_name: string, entries: Dict[]) => { entries.forEach((entry) => patchLore(entry.uid, entry)); return lorebookEntries(); },
    replaceLorebookEntries: async (_name: string, entries: Dict[]) => replaceBook(entries), updateLorebookEntriesWith: async (_name: string, updater: (entries: Dict[]) => any) => { const next = await updater(lorebookEntries()); replaceBook(next); return next; },
    createLorebookEntries: async (_name: string, entries: Dict[]) => { entries.forEach((entry, index) => addLore({ uid: 910000 + index, name: String(entry.comment ?? '新条目'), content: String(entry.content ?? ''), enabled: entry.enabled !== false, constant: entry.type === 'constant', keys: (entry.keys ?? []).map(String) })); return { entries: [], new_uids: [] }; },
    injectPrompts, uninjectPrompts: (ids: string[]) => ids.forEach((id) => notes.delete(id)), generate, generateRaw: generate, stopGenerationById: () => false, stopAllGeneration: () => false,
    triggerSlash, triggerSlashWithResult: triggerSlash, eventOn: on, eventOnce: (name: string, fn: Listener['fn']) => on(name, fn, 'end', true), eventMakeLast: (name: string, fn: Listener['fn']) => on(name, fn, 'last'),
    eventMakeFirst: (name: string, fn: Listener['fn']) => on(name, fn, 'first'), eventEmit: emit, eventEmitAndWait: (name: string, ...args: unknown[]) => void emit(name, ...args), eventRemoveListener: off,
    eventClearEvent: (name: string) => { const targeted = targetedButtons.get(String(name)); if (targeted) listeners.set(`button:${targeted.name}`, (listeners.get(`button:${targeted.name}`) ?? []).filter((item) => (item.targetScriptId ?? item.script.id) !== targeted.scriptId)); else listeners.delete(String(name)); }, eventClearAll: () => listeners.clear(), eventClearListener: (fn: Listener['fn']) => { for (const name of listeners.keys()) off(name, fn); }, eventOnButton: (name: string, fn: Listener['fn']) => on(`button:${name}`, fn),
    getButtonEvent: (name: string, targetScriptId?: string) => { const label = String(name); if (!targetScriptId) return `button:${label}`; const scriptId = String(targetScriptId); const token = `button\0${scriptId}\0${label}`; targetedButtons.set(token, { name: label, scriptId }); return token; }, getScriptButtons: () => currentScript.buttons.map((name) => ({ name, visible: true })), replaceScriptButtons: () => undefined, updateScriptButtonsWith: () => [], appendInexistentScriptButtons: () => undefined, getAllEnabledScriptButtons: () => ({}),
    getScriptId: () => currentScript.id, getScriptName: () => currentScript.name, getScriptInfo: () => '', replaceScriptInfo: () => undefined, getScriptWorldbookName: () => null, getIframeName: () => `TH-script--${currentScript.name}--${currentScript.id}`, reloadIframe: () => undefined,
    substitudeMacros: (text: string) => substitute(text), errorCatched: (fn: (...args: unknown[]) => unknown) => fn, registerMacroLike: (pattern: RegExp) => { out.macros.push(String(pattern)); return { unregister: () => undefined }; }, unregisterMacroLike: () => undefined,
    getCharacterNames: () => [world.cardName], getCurrentCharacterName: () => world.cardName, getCurrentCharacterId: () => `${world.cardName}.png`, getCharacter: async () => clone(world.card), getCharData: () => ({ name: world.cardName, data: clone(world.card) }), getCharAvatarPath: () => null, getPersonaNames: () => [world.user], getCurrentPersonaName: () => world.user, getPersona: () => ({ name: world.user, description: '' }),
    getPresetNames: () => [], getLoadedPresetName: () => '', getPreset: () => ({ prompts: [], settings: {} }), getTavernRegexes: () => [], isCharacterTavernRegexesEnabled: () => true, formatAsTavernRegexedString: (text: string) => text, formatAsDisplayedMessage: (text: string) => text, retrieveDisplayedMessage: () => requirePage('retrieveDisplayedMessage'), refreshOneMessage: async () => requirePage('refreshOneMessage'),
    initializeGlobal: (name: string, value: unknown) => { root[name] = value; void emit(`global_${name}_initialized`); }, waitGlobalInitialized: async (name: string) => root[name], getTavernHelperVersion: () => '4.8.0', getFrontendVersion: () => '4.8.0', getTavernHelperExtensionId: () => 'JS-Slash-Runner', getTavernVersion: () => '1.14.0', isAdmin: () => false, isInstalledExtension: () => true, getExtensionType: () => 'local', getChatHistoryBrief: async () => [], getChatHistoryDetail: async () => ({}),
    builtin: { duringGenerating: () => false, saveSettings: async () => undefined, uuidv4: () => root.crypto.randomUUID(), renderMarkdown: (text: string) => text, copyText: () => undefined, reloadChatWithoutEvents: async () => undefined, reloadAndRenderChatWithoutEvents: async () => undefined, reloadEditor: () => undefined, reloadEditorDebounced: () => undefined, renderPromptManager: () => undefined, addOneMessage: () => undefined, parseRegexFromString: (text: string) => { const match = /^\/([\s\S]+)\/([a-z]*)$/i.exec(text); return match ? new RegExp(match[1]!, match[2]) : null; } }, _bind: {}, _th_impl: {},
  };
  for (const name of UNSUPPORTED) helper[name] = () => { note(name); throw new HostUnsupported(name); };
  Object.assign(root, helper);
  root.TavernHelper = helper;
  root.SillyTavern = { ...{ getContext: () => context, libs: { lodash, yaml: yamlModule, DOMPurify: { sanitize: (text: string) => text } } } };
  Object.setPrototypeOf(root.SillyTavern, context);
  root.STscript = triggerSlash;
  root.__cond = { ...CONDITION_TOOLS, read: (path: string) => readVariable(table(xbTable()).get() as Record<string, Json>, String(path)) };
  root.__local = localVariable;
  root.__served = (uid: number) => (world.served ? world.served.includes(uid) : world.book?.entries.find((entry) => entry.uid === uid)?.enabled ?? false);
  root.tavern_events = TAVERN_EVENTS;
  root.iframe_events = IFRAME_EVENTS;
  root.Mvu = Mvu;
  root._ = lodash;
  root.z = zod;
  root.YAML = yamlModule;
  root.JSON5 = JSON5;
  root.jQuery = root.$ = Object.assign(jq, { extend: lodash.extend, each: lodash.each, isFunction: lodash.isFunction, fn: {} });
  root.toastr = Object.fromEntries(['info', 'success', 'warning', 'error', 'clear', 'remove'].map((level) => [level, (text: unknown, title?: unknown) => { if (text) out.notices.push({ level, text: redact(`${title ? `${String(title)}：` : ''}${String(text)}`) }); }]));
  root.EjsTemplate = { evalTemplate: async (text: string) => { note('EjsTemplate.evalTemplate'); return text; }, prepareContext: async () => ({}), getSyntaxErrorInfo: async () => '', allVariables: getAllVariables, saveVariables: async () => undefined, refreshWorldInfo: async () => undefined, setFeatures: () => undefined, getFeatures: () => ({ enabled: true }) };
  root.window = root.self = root.parent = root.top = root.frames = root;
  for (const name of ['document', 'HTMLElement', 'Element', 'Node', 'DOMParser', 'MutationObserver', 'ResizeObserver',
    'IntersectionObserver', 'PerformanceObserver', 'Image', 'Audio', 'AudioContext', 'webkitAudioContext', 'MediaRecorder',
    'HTMLAudioElement', 'HTMLVideoElement', 'HTMLMediaElement', 'MediaSource', 'MediaStream', 'Event', 'CustomEvent',
    'KeyboardEvent', 'MouseEvent', 'addEventListener', 'removeEventListener', 'dispatchEvent', 'postMessage', 'alert',
    'confirm', 'prompt', 'getComputedStyle', 'getSelection', 'matchMedia', 'EventTarget', 'screen', 'customElements',
    'visualViewport', 'CSS', 'history', 'speechSynthesis', 'location']) {
    Object.defineProperty(root, name, { configurable: true,
      get() { pageAccess(name); return undefined; },
      set(value) { Object.defineProperty(root, name, { value, configurable: true, writable: true }); } });
  }
}

function substitute(text: string): string {
  const family = (xb: boolean) => ({
    user: world.user, char: world.char, messages: () => world.chat, random,
    table: (type: 'chat' | 'global') => table(xb ? xbTable() : { type }),
    xb: () => table(xbTable()),
  });
  const host = family(false);
  if (!/xbgetvar/i.test(text)) return expandMacros(text, host);
  return fillMessageMacros(text, host, (name, args) =>
    expandMacros('{{' + [name, ...args].join('::') + '}}', family(name.startsWith('xbgetvar'))));
}

// -- Entry points called by the runner ------------------------------------------------------------------------------------

function boot(request: SandboxRequest): void {
  world = request.world;
  trace = Boolean(request.trace);
  dryRun = Boolean(request.dryRun);
  if (trace || dryRun) {
    out.trace = observed.entries;
    observed.enabled = true;
    out.dryRun = dryRun;
  }
  installClock(world.now, world.seed);
  startStores();
  installValueTypes();
  installHost();
}

async function commit(event: Extract<SandboxEvent, { kind: 'commit' }>): Promise<void> {
  const before = observed.enabled ? clone(world.framework ? mvuData.stat_data : mvuData) : undefined;
  const ops: typeof event.ops = [];
  for (const op of event.ops) {
    const ref = storeRef(op, primary);
    if (op.op === 'move') record('read', ref.scope, op.from, undefined, ref.system);
    else if (op.op !== 'set') record('read', ref.scope, op.path, undefined, ref.system);
    if (sameStore(primary, ref)) { ops.push(op); continue; }
    const target = variableTable(ref);
    const copy = clone(target.get());
    try { applyOp(copy, op, { create: true }); }
    catch (error) { out.rejected.push({ op, reason: (error as Error).message }); continue; }
    target.put(copy);
    out.accepted++;
  }
  if (world.framework || schemas.length) {
    const data = world.framework ? mvuData : { stat_data: mvuData };
    const next = await applyCommands(data, ops, event.message, true);
    if (world.framework) mvuData = next;
    else mvuData = next.stat_data;
    await emit(MVU_EVENTS.BEFORE_MESSAGE_UPDATE, { variables: mvuData, message_id: world.chat.length - 1, swipe_id: 0, message_content: event.message });
  } else {
    for (const op of ops) {
      try {
        applyOp(mvuData as Record<string, Json>, op, { create: true });
        out.accepted += 1;
      } catch (error) {
        out.rejected.push({ op, reason: (error as Error).message });
      }
    }
  }
  observed.changes(before, world.framework ? mvuData.stat_data : mvuData, stateOrigin);
  synchronizeAliases();
  const id = world.chat.length - 1;
  await emit(TAVERN_EVENTS.MESSAGE_RECEIVED!, id, 'normal');
  await emit(TAVERN_EVENTS.CHARACTER_MESSAGE_RENDERED!, id, 'normal');
  await emit(TAVERN_EVENTS.GENERATION_ENDED!, id + 1);
}

/** Raw entry shape used by the host's entry-loading hook; the hook mutates these objects in place. */
const toRawEntry = (entry: SandboxLoreEntry): Dict => ({
  uid: entry.uid, world: world.book?.name ?? '', comment: entry.name, content: entry.content, disable: !entry.enabled, constant: entry.constant, selective: Boolean(entry.keys2?.length),
  key: [...entry.keys], keysecondary: [...(entry.keys2 ?? [])], order: entry.order ?? 100, depth: entry.depth ?? 4, probability: entry.probability ?? 100, useProbability: true, position: 1, hash: 0, extensions: {},
});
async function loreHooks(): Promise<void> {
  if (!world.book || !listeners.get(TAVERN_EVENTS.WORLDINFO_ENTRIES_LOADED!)?.length) return;
  const raw = world.book.entries.map((entry) => loreView(toRawEntry(entry)));
  const bags: Dict = { globalLore: [], characterLore: raw, chatLore: [], personaLore: [] };
  await emit(TAVERN_EVENTS.WORLDINFO_ENTRIES_LOADED!, bags);
  const left = new Map<number, Dict>();
  for (const list of Object.values(bags)) if (Array.isArray(list)) list.forEach((item: Dict) => { const entry = observed.raw(item); left.set(Number(entry?.uid), entry); });
  for (const entry of world.book.entries) {
    const now = left.get(entry.uid);
    const patch: Record<string, Json> = {};
    const enabled = Boolean(now) && !now!.disable;
    if (enabled !== entry.enabled) patch.enabled = enabled;
    if (now && Boolean(now.constant) !== entry.constant) patch.constant = Boolean(now.constant);
    if (now && typeof now.content === 'string' && now.content !== entry.content) patch.content = now.content;
    if (now && Array.isArray(now.key) && !equalJson(now.key, entry.keys)) patch.keys = now.key.map(String);
    if (Object.keys(patch).length) { loreChange(entry.uid, patch, 'turn'); out.turnLore.push({ uid: entry.uid, patch }); }
  }
}

async function fire(event: SandboxEvent): Promise<void> {
  if (event.kind === 'emit') return emit(event.name, ...event.args);
  if (event.kind === 'button') return dispatch(`button:${event.name}`, [], event.scriptId);
  if (event.kind === 'commit') return commit(event);
  if (event.kind === 'schema') { out.schema = schemaFacts(event.samples); return undefined; }
  if (event.kind === 'symbols') {
    const context: Dict = {
      ...event.context, variables: getAllVariables(), userName: world.user, charName: world.char, assistantName: world.char, runType: 'generate', isDryRun: dryRun, generateType: 'normal',
      chatId: world.chatId, charAvatar: `${world.cardName}.png`, groupId: null, runID: 1,
      lastUserMessage: [...world.chat].reverse().find((item) => item.role === 'user')?.text ?? '', lastCharMessage: [...world.chat].reverse().find((item) => item.role === 'assistant')?.text ?? '',
      getvar: (key: string | string[], option: Dict = {}) => {
        const source = option.system || (option.scope && option.scope !== 'cache') ? table(option).get() : getAllVariables();
        const raw = readPath(source, parsePath(key));
        const value = raw === undefined ? option.defaults : raw;
        return option.clone ? clone(value) : value;
      },
      setvar: (key: string | string[], value: unknown, option: Dict = {}) => {
        const path = parsePath(key);
        const target = option.system || option.scope && option.scope !== 'cache' ? option :
          { type: world.framework && Object.hasOwn(categories, path[0]!) ? 'message' : 'chat' };
        insertOrAssignVariables(lodash.set({}, path, value), target);
        return value;
      },
    };
    const before = new Set(Object.keys(context));
    await emit('prompt_template_prepare', context);
    for (const key of Object.keys(context)) {
      if (before.has(key)) continue;
      const functions: string[] = [];
      const value = JSON.stringify(context[key], (name, item) => { if (typeof item === 'function') { functions.push(name || key); return undefined; } return item instanceof Set ? [...item] : item; });
      if (typeof context[key] === 'function') out.symbolFunctions.push(key);
      else if (value !== undefined) out.symbols[key] = JSON.parse(value) as Json;
      functions.forEach((name) => out.symbolFunctions.push(name === key ? key : `${key}.${name}`));
    }
    return undefined;
  }
  if (event.kind === 'lore') return loreHooks();
  if (event.kind === 'open') {
    const settled = parseState((world.framework ? mvuData.stat_data : mvuData) ?? {});
    if (settled.ok) observed.changes(world.framework ? mvuData.stat_data : mvuData, settled.value, stateOrigin);
    if (settled.ok) { if (world.framework) mvuData.stat_data = settled.value; else mvuData = settled.value; }
    await emit(MVU_EVENTS.VARIABLE_INITIALIZED, mvuData, 0);
    await emit(LEGACY_INITIALIZED, mvuData, 0);
    await emit(TAVERN_EVENTS.CHAT_CHANGED!, world.chatId);
    await emit(TAVERN_EVENTS.CHAT_LOADED!, { detail: { id: 0, character: { name: world.cardName } } });
    return undefined;
  }
  const messages = event.messages.map((item) => ({ ...item }));
  const originals = new Set(messages);
  const texts = new Map(messages.map((item) => [item, item.content]));
  const data: Dict = { chat: messages, messages, dryRun, model: 'agent', stream: false };
  await emit(TAVERN_EVENTS.CHAT_COMPLETION_PROMPT_READY!, { chat: messages, dryRun });
  await emit(TAVERN_EVENTS.CHAT_COMPLETION_SETTINGS_READY!, data);
  const finalList: Dict[] = Array.isArray(data.messages) ? data.messages : messages;
  finalList.forEach((item, index) => {
    if (originals.has(item as never)) {
      const old = texts.get(item as never)!;
      if (typeof item.content === 'string' && item.content !== old && item.content.startsWith(old)) out.notes.push({ id: `append-${index}`, role: String(item.role), content: item.content.slice(old.length).trim(), depth: finalList.length - 1 - index, scan: false, scanOnly: false });
      return;
    }
    if (typeof item?.content === 'string' && item.content.trim()) out.notes.push({ id: `prompt-${index}`, role: String(item.role ?? 'system'), content: item.content, depth: finalList.length - 1 - index, scan: false, scanOnly: false });
  });
  return undefined;
}

// A module can await a later event. Diagnose unresolved work only after all input has run.
const pending = new Set<{ script: Script; event: string; where: string }>();
root.__boot = (request: string): void => boot(JSON.parse(request) as SandboxRequest);
root.__enter = (id: string, name: string, buttons: string, perspective: string): void => {
  currentScript = { id, name, buttons: JSON.parse(buttons) as string[], perspective: perspective || undefined };
  currentEvent = '';
};
root.__fail = (where: string, message: string): void => fail(where, message);
root.__track = (task: Promise<unknown>, where: string): void => {
  const item = { script: currentScript, event: currentEvent, where };
  pending.add(item);
  void task.catch((error) => fail(where, error)).finally(() => pending.delete(item));
};
root.__fire = (json: string): void => {
  const event = JSON.parse(json) as SandboxEvent;
  currentScript = { id: '', name: '', buttons: [] };
  currentEvent = event.kind === 'emit' ? event.name : event.kind === 'button' ? `button:${event.name}` : event.kind;
  root.__track(fire(event), currentEvent);
};
/** Advance a single virtual timer. Clear only one-shot timers or intervals cancelled by the card. */
root.__pump = (): string => {
  if (pendingImports.length) return JSON.stringify({ state: 'import', imports: pendingImports.splice(0) });
  const next = [...timers.values()].sort((a, b) => a.at - b.at || a.order - b.order)[0];
  if (next) {
    clock = Math.max(clock, next.at);
    if (next.every === null) timers.delete(next.id);
    else next.at = clock + next.every;
    currentScript = next.script;
    currentEvent = next.event || (next.every === null ? 'timeout' : 'interval');
    try { next.fn(); } catch (error) { fail('timer', error); }
    return JSON.stringify({ state: 'timer', event: currentEvent });
  }
  if (steps) activity('heartbeat');
  return JSON.stringify({ state: 'idle' });
};
const snapshot = () => ({
  state: (world.framework ? mvuData.stat_data : mvuData) ?? {},
  stores: saveStores(),
  vars: { ...world.vars, storage: observed.raw(world.vars.storage) },
});
root.__snapshot = () => JSON.stringify(snapshot());
root.__collect = (): string => {
  if (!out.generations.length) for (const item of pending) {
    currentScript = item.script;
    currentEvent = item.event;
    const reason = '异步任务尚未完成，已无可推进的定时器、导入、事件或微任务';
    activity('stall_diagnostic', reason);
    fail(item.where, reason);
  }
  Object.assign(out, snapshot());
  out.notes = out.notes.concat([...notes.values()]);
  out.missing = [...missing].map(redact);
  out.listeners = [...listeners.entries()].filter(([, list]) => list.length).map(([name]) => name);
  out.network = [...new Set(out.network)];
  return JSON.stringify(out);
};
