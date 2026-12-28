/**
 * Paradise Logic — the JSON-serialisable program form every compiled card condition, template and
 * rule is stored in. It is a superset of JsonLogic (so hand-written rules stay readable) with the
 * statement and closure nodes needed to carry real template code over without losing behaviour.
 *
 * Properties the rest of the engine relies on:
 *  - no `eval`, no `Function`, no host objects: only own properties and whitelisted methods are reachable;
 *  - no ambient effects: anything that touches variables goes through `env.host`, which the engine owns;
 *  - explicit evaluation stack, with diagnostics for cycles and repeated machine states.
 *
 * Values are ordinary JavaScript values and operators follow JavaScript semantics exactly, because the
 * source material is JavaScript and "almost the same" comparisons silently change which lore is active.
 */
import lodash from 'lodash';
import { CONDITION_TOOLS } from './conditions';

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type LogicNode = Json;
/** A template is a list of statements; bare strings are literal text output. */
export type LogicTemplate = LogicNode[];

/** @deprecated Accepted for old callers only. Execution no longer consumes cumulative quotas. */
export interface LogicLimits {
  steps: number;
  output: number;
  depth: number;
}

export interface LogicEnv {
  state: unknown;
  /** Named values computed from state by the pack (see state/derived.json). */
  derived?: (name: string) => unknown;
  /** Turn context: user/char names, last messages, turn counters and so on. */
  ctx?: Record<string, unknown>;
  /** Engine-owned functions reachable through {host:[name,...args]}. */
  host?: Record<string, (...args: unknown[]) => unknown>;
  locals?: Record<string, unknown>;
  /** @deprecated Ignored, including when restored from a previous version. */
  limits?: Partial<LogicLimits>;
  signal?: AbortSignal;
  /** Optional snapshot of hidden host state for repeat detection across host calls. */
  progressKey?: () => unknown;
  rng?: () => number;
  now?: () => number;
}

export class LogicError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = 'LogicError';
  }
}

function diagnostic(error: unknown): boolean {
  return error instanceof LogicError && ['limit', 'cycle', 'stalled', 'cancelled', 'frame'].includes(error.code);
}
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

export function isForbiddenKey(key: string): boolean {
  return FORBIDDEN_KEYS.has(key);
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

// ---------------------------------------------------------------------------------------------
// Paths

/**
 * Splits a state path into segments. Accepts dotted (`a.b.0`), bracketed (`a["x.y"][0]`) and
 * JSON-pointer (`/a/b~1c`) notation so every card dialect addresses the same place.
 */
export function parsePath(path: string | readonly (string | number)[] | number | null | undefined): string[] {
  if (path === null || path === undefined || path === '') return [];
  if (typeof path === 'number') return [String(path)];
  if (typeof path !== 'string') return path.map(String);
  if (path.startsWith('/')) {
    return path
      .slice(1)
      .split('/')
      .map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~'))
      .filter((part, index, all) => part !== '' || index < all.length - 1);
  }
  const out: string[] = [];
  let current = '';
  let index = 0;
  const flush = () => {
    if (current !== '') out.push(current);
    current = '';
  };
  while (index < path.length) {
    const ch = path[index]!;
    if (ch === '\\' && index + 1 < path.length && (path[index + 1] === '.' || path[index + 1] === '[')) {
      current += path[index + 1];
      index += 2;
      continue;
    }
    if (ch === '.') {
      flush();
      index += 1;
      continue;
    }
    if (ch === '[') {
      const quote = path[index + 1];
      if (quote === '"' || quote === "'" || quote === '`') {
        let end = index + 2;
        let segment = '';
        while (end < path.length && path[end] !== quote) {
          if (path[end] === '\\' && end + 1 < path.length) end += 1;
          segment += path[end];
          end += 1;
        }
        if (path[end] === quote && path[end + 1] === ']') {
          flush();
          out.push(segment);
          index = end + 2;
          continue;
        }
      } else {
        const close = path.indexOf(']', index);
        const inner = close > index ? path.slice(index + 1, close) : '';
        if (/^-?\d+$/.test(inner) || /^[\p{L}\p{N}_$-]+$/u.test(inner)) {
          flush();
          out.push(inner);
          index = close + 1;
          continue;
        }
      }
    }
    current += ch;
    index += 1;
  }
  flush();
  return out;
}

export function formatPath(segments: readonly (string | number)[]): string {
  return segments
    .map(String)
    .map((segment, index) => {
      if (/^[^.[\]\s"'\\/]+$/u.test(segment)) return index === 0 ? segment : `.${segment}`;
      return `[${JSON.stringify(segment)}]`;
    })
    .join('');
}

export function getOwn(target: unknown, key: string | number): unknown {
  if (target === null || target === undefined) return undefined;
  if (typeof target === 'string') {
    if (key === 'length') return target.length;
    const index = typeof key === 'number' ? key : /^\d+$/.test(key) ? Number(key) : NaN;
    return Number.isInteger(index) ? target[index] : undefined;
  }
  if (typeof target !== 'object' && typeof target !== 'function') return undefined;
  if (Object.prototype.hasOwnProperty.call(target, key)) return (target as Record<string, unknown>)[key as string];
  if ((target instanceof Set || target instanceof Map) && key === 'size') return target.size;
  if (target instanceof RegExp && (key === 'source' || key === 'flags' || key === 'global')) return target[key];
  return undefined;
}

export function readPath(root: unknown, segments: readonly (string | number)[]): unknown {
  let node = root;
  for (const segment of segments) {
    if (node === null || node === undefined) return undefined;
    node = Array.isArray(node) && typeof segment === 'string' && /^-\d+$/.test(segment)
      ? node[node.length + Number(segment)]
      : getOwn(node, segment);
  }
  return node;
}

export function hasPath(root: unknown, segments: readonly (string | number)[]): boolean {
  if (segments.length === 0) return root !== undefined;
  const parent = readPath(root, segments.slice(0, -1));
  if (parent === null || typeof parent !== 'object') return false;
  return Object.prototype.hasOwnProperty.call(parent, String(segments[segments.length - 1]));
}

// ---------------------------------------------------------------------------------------------
// Whitelisted methods

const STRING_METHODS = new Set([
  'at', 'charAt', 'charCodeAt', 'codePointAt', 'concat', 'endsWith', 'includes', 'indexOf', 'lastIndexOf', 'localeCompare',
  'match', 'matchAll', 'normalize', 'padEnd', 'padStart', 'repeat', 'replace', 'replaceAll', 'search', 'slice', 'split',
  'startsWith', 'substr', 'substring', 'toLocaleLowerCase', 'toLocaleUpperCase', 'toLowerCase', 'toString', 'toUpperCase',
  'trim', 'trimEnd', 'trimStart', 'trimLeft', 'trimRight', 'valueOf', 'isWellFormed', 'toWellFormed',
]);
const NUMBER_METHODS = new Set(['toExponential', 'toFixed', 'toLocaleString', 'toPrecision', 'toString', 'valueOf']);
const ARRAY_READ_METHODS = new Set([
  'at', 'concat', 'entries', 'every', 'filter', 'find', 'findIndex', 'findLast', 'findLastIndex', 'flat', 'flatMap', 'forEach',
  'includes', 'indexOf', 'join', 'keys', 'lastIndexOf', 'map', 'reduce', 'reduceRight', 'slice', 'some', 'toReversed', 'toSorted',
  'toSpliced', 'toString', 'values', 'with',
]);
const ARRAY_WRITE_METHODS = new Set(['copyWithin', 'fill', 'pop', 'push', 'reverse', 'shift', 'sort', 'splice', 'unshift']);
const SET_METHODS = new Set([
  'add', 'clear', 'delete', 'difference', 'entries', 'forEach', 'has', 'intersection', 'isDisjointFrom', 'isSubsetOf',
  'isSupersetOf', 'keys', 'symmetricDifference', 'union', 'values',
]);
const MAP_METHODS = new Set(['clear', 'delete', 'entries', 'forEach', 'get', 'has', 'keys', 'set', 'values']);
const REGEXP_METHODS = new Set(['exec', 'test', 'toString']);
const DATE_METHODS = new Set([
  'getDate', 'getDay', 'getFullYear', 'getHours', 'getMilliseconds', 'getMinutes', 'getMonth', 'getSeconds', 'getTime',
  'getTimezoneOffset', 'getUTCDate', 'getUTCDay', 'getUTCFullYear', 'getUTCHours', 'getUTCMinutes', 'getUTCMonth', 'getUTCSeconds',
  'setDate', 'setFullYear', 'setHours', 'setMinutes', 'setMonth', 'setSeconds', 'setTime', 'setUTCDate', 'setUTCFullYear',
  'setUTCHours', 'setUTCMinutes', 'setUTCMonth', 'setUTCSeconds', 'toDateString', 'toISOString', 'toJSON', 'toLocaleDateString',
  'toLocaleString', 'toLocaleTimeString', 'toString', 'toTimeString', 'valueOf',
]);
const ITERATOR_METHODS = new Set(['drop', 'every', 'filter', 'find', 'flatMap', 'forEach', 'map', 'next', 'reduce', 'some', 'take', 'toArray']);
const FUNCTION_METHODS = new Set(['apply', 'bind', 'call']);
const OBJECT_METHODS = new Set(['hasOwnProperty', 'propertyIsEnumerable', 'toString', 'valueOf']);

/** Methods the compiler may emit for a receiver of unknown type. */
export const KNOWN_METHODS: ReadonlySet<string> = new Set([
  ...STRING_METHODS, ...NUMBER_METHODS, ...ARRAY_READ_METHODS, ...ARRAY_WRITE_METHODS, ...SET_METHODS, ...MAP_METHODS,
  ...REGEXP_METHODS, ...DATE_METHODS, ...ITERATOR_METHODS, ...FUNCTION_METHODS, ...OBJECT_METHODS,
]);
export const MUTATING_METHODS: ReadonlySet<string> = new Set([...ARRAY_WRITE_METHODS]);

const LODASH_FUNCTIONS = [
  'add', 'assign', 'at', 'capitalize', 'castArray', 'ceil', 'chunk', 'clamp', 'clone', 'cloneDeep', 'compact', 'concat', 'countBy',
  'defaultTo', 'defaults', 'defaultsDeep', 'difference', 'differenceBy', 'differenceWith', 'divide', 'drop', 'dropRight',
  'dropRightWhile', 'dropWhile', 'each', 'endsWith', 'entries', 'eq', 'escapeRegExp', 'every', 'extend', 'fill', 'filter', 'find',
  'findIndex', 'findKey', 'findLast', 'findLastIndex', 'findLastKey', 'first', 'flatMap', 'flatMapDeep', 'flatten', 'flattenDeep',
  'floor', 'forEach', 'forEachRight', 'forIn', 'forOwn', 'fromPairs', 'get', 'groupBy', 'gt', 'gte', 'has', 'hasIn', 'head',
  'identity', 'inRange', 'includes', 'indexOf', 'initial', 'intersection', 'intersectionBy', 'invert', 'invertBy', 'isArray',
  'isBoolean', 'isDate', 'isEmpty', 'isEqual', 'isFinite', 'isFunction', 'isInteger', 'isMap', 'isMatch', 'isNaN', 'isNil', 'isNull',
  'isNumber', 'isObject', 'isObjectLike', 'isPlainObject', 'isRegExp', 'isSafeInteger', 'isSet', 'isString', 'isUndefined', 'join',
  'keyBy', 'keys', 'last', 'lastIndexOf', 'lt', 'lte', 'lowerCase', 'lowerFirst', 'map', 'mapKeys', 'mapValues', 'max', 'maxBy',
  'mean', 'meanBy', 'merge', 'mergeWith', 'min', 'minBy', 'multiply', 'negate', 'noop', 'nth', 'omit', 'omitBy', 'orderBy', 'pad',
  'padEnd', 'padStart', 'partition', 'pick', 'pickBy', 'pull', 'pullAll', 'pullAt', 'range', 'rangeRight', 'reduce', 'reduceRight',
  'reject', 'remove', 'repeat', 'replace', 'result', 'reverse', 'round', 'set', 'size', 'slice', 'some', 'sortBy', 'sortedIndex',
  'split', 'startCase', 'startsWith', 'subtract', 'sum', 'sumBy', 'tail', 'take', 'takeRight', 'takeRightWhile', 'takeWhile', 'times',
  'toArray', 'toInteger', 'toLower', 'toNumber', 'toPairs', 'toString', 'toUpper', 'transform', 'trim', 'trimEnd', 'trimStart',
  'truncate', 'union', 'unionBy', 'uniq', 'uniqBy', 'uniqWith', 'unset', 'unzip', 'update', 'upperCase', 'upperFirst', 'values',
  'without', 'words', 'xor', 'zip', 'zipObject', 'zipObjectDeep', 'zipWith', 'isError', 'isSymbol', 'isLength', 'isTypedArray',
  'isArrayLike', 'constant', 'flip', 'over', 'property', 'propertyOf', 'matches', 'toPath', 'toPairsIn', 'valuesIn', 'keysIn',
] as const;

type StdFn = (run: Runner, args: unknown[]) => unknown;

/** One dense allocation needs at least one compressed V8 slot per element. Sparse arrays,
 * iterators and the sum of earlier allocations are not subject to this check. */
function checkArrayFrame(length: number): void {
  const heap = typeof process !== 'undefined' && process.getBuiltinModule?.('node:v8')?.getHeapStatistics();
  if (heap && length * Uint32Array.BYTES_PER_ELEMENT > heap.heap_size_limit) {
    throw new LogicError('frame', '单次数组展开所需空间超过当前运行时可用堆容量');
  }
}

function cleanDate(run: Runner, args: unknown[]): Date {
  if (args.length === 0) return new Date(run.now());
  return new (Date as unknown as new (...input: unknown[]) => Date)(...args);
}

export const STD_CONSTANTS: Readonly<Record<string, number | string>> = {
  'Math.PI': Math.PI, 'Math.E': Math.E, 'Math.LN2': Math.LN2, 'Math.LN10': Math.LN10, 'Math.LOG2E': Math.LOG2E,
  'Math.LOG10E': Math.LOG10E, 'Math.SQRT2': Math.SQRT2, 'Math.SQRT1_2': Math.SQRT1_2,
  'Number.MAX_SAFE_INTEGER': Number.MAX_SAFE_INTEGER, 'Number.MIN_SAFE_INTEGER': Number.MIN_SAFE_INTEGER,
  'Number.MAX_VALUE': Number.MAX_VALUE, 'Number.MIN_VALUE': Number.MIN_VALUE, 'Number.EPSILON': Number.EPSILON,
};

function buildStd(): Map<string, StdFn> {
  const std = new Map<string, StdFn>();
  for (const name of Object.getOwnPropertyNames(Math)) {
    const fn = (Math as unknown as Record<string, unknown>)[name];
    if (typeof fn === 'function' && name !== 'random') {
      std.set(`Math.${name}`, (_run, args) => (fn as (...input: unknown[]) => unknown)(...args));
    }
  }
  std.set('Math.random', (run) => run.random());
  std.set('Number', (_run, args) => (args.length ? Number(args[0]) : 0));
  std.set('String', (_run, args) => (args.length ? String(args[0]) : ''));
  std.set('Boolean', (_run, args) => Boolean(args[0]));
  std.set('parseInt', (_run, args) => parseInt(String(args[0]), args[1] as number | undefined));
  std.set('parseFloat', (_run, args) => parseFloat(String(args[0])));
  std.set('isNaN', (_run, args) => isNaN(args[0] as number));
  std.set('isFinite', (_run, args) => isFinite(args[0] as number));
  for (const name of ['isInteger', 'isFinite', 'isNaN', 'isSafeInteger', 'parseFloat', 'parseInt'] as const) {
    std.set(`Number.${name}`, (_run, args) => (Number[name] as (...input: unknown[]) => unknown)(...args));
  }
  std.set('JSON.stringify', (_run, args) => JSON.stringify(args[0], args[1] as never, args[2] as never));
  std.set('JSON.parse', (_run, args) => scrub(JSON.parse(String(args[0]))));
  for (const name of ['keys', 'values', 'entries'] as const) {
    std.set(`Object.${name}`, (_run, args) => Object[name](args[0] as object));
  }
  std.set('Object.fromEntries', (_run, args) => scrub(Object.fromEntries(args[0] as Iterable<readonly [string, unknown]>)));
  std.set('Object.assign', (_run, args) => {
    const target = (args[0] ?? {}) as Record<string, unknown>;
    for (const source of args.slice(1)) {
      if (source === null || source === undefined) continue;
      for (const key of Object.keys(source as object)) {
        if (!isForbiddenKey(key)) target[key] = (source as Record<string, unknown>)[key];
      }
    }
    return target;
  });
  std.set('Object.hasOwn', (_run, args) => args[0] != null && Object.prototype.hasOwnProperty.call(args[0], args[1] as PropertyKey));
  std.set('Object.freeze', (_run, args) => args[0]);
  std.set('Object.is', (_run, args) => Object.is(args[0], args[1]));
  std.set('Object.create', () => ({}));
  std.set('Object.getOwnPropertyNames', (_run, args) => Object.getOwnPropertyNames(args[0]));
  std.set('Object.tag', (_run, args) => Object.prototype.toString.call(args[0]));
  std.set('Object', (_run, args) => (args[0] === undefined || args[0] === null ? {} : args[0]));
  std.set('Array.isArray', (_run, args) => Array.isArray(args[0]));
  std.set('Array.of', (_run, args) => [...args]);
  std.set('Array.from', (run, args) => {
    const source = args[0] as Iterable<unknown> | ArrayLike<unknown>;
    if (source !== null && typeof source === 'object' && (Array.isArray(source) || !(Symbol.iterator in source))) checkArrayFrame(source.length);
    const mapper = args[1];
    return typeof mapper === 'function' ? Array.from(source as Iterable<unknown>, (value, index) => run.invoke(mapper, [value, index])) : Array.from(source as Iterable<unknown>);
  });
  std.set('Array', (_run, args) => {
    if (args.length === 1 && typeof args[0] === 'number') {
      return new Array(args[0]);
    }
    return [...args];
  });
  std.set('String.fromCharCode', (_run, args) => String.fromCharCode(...(args as number[])));
  std.set('String.fromCodePoint', (_run, args) => String.fromCodePoint(...(args as number[])));
  std.set('Date.now', (run) => run.now());
  std.set('Date.parse', (_run, args) => Date.parse(String(args[0])));
  std.set('Date.UTC', (_run, args) => Date.UTC(...(args as [number])));
  std.set('structuredClone', (_run, args) => lodash.cloneDeep(args[0]));
  std.set('encodeURIComponent', (_run, args) => encodeURIComponent(String(args[0])));
  std.set('decodeURIComponent', (_run, args) => decodeURIComponent(String(args[0])));
  std.set('Promise.resolve', (_run, args) => args[0]);
  std.set('Promise.all', (_run, args) => [...(args[0] as Iterable<unknown>)]);
  std.set('console', () => undefined);
  for (const name of LODASH_FUNCTIONS) {
    const fn = (lodash as unknown as Record<string, unknown>)[name];
    if (typeof fn === 'function') std.set(`_.${name}`, (_run, args) => (fn as (...input: unknown[]) => unknown)(...args));
  }
  std.set('_.random', (run, args) => {
    const [low, high] = args.length > 1 ? [Number(args[0]), Number(args[1])] : [0, Number(args[0] ?? 1)];
    return low + Math.floor(run.random() * (high - low + 1));
  });
  std.set('_.sample', (run, args) => {
    const pool = Array.isArray(args[0]) ? args[0] : Object.values((args[0] ?? {}) as object);
    return pool[Math.floor(run.random() * pool.length)];
  });
  std.set('_.sampleSize', (run, args) => shuffle(run, args[0]).slice(0, Number(args[1] ?? 1)));
  std.set('_.shuffle', (run, args) => shuffle(run, args[0]));
  // Constructors
  std.set('new Set', (_run, args) => new Set(args[0] as Iterable<unknown> | undefined));
  std.set('new Map', (_run, args) => new Map(args[0] as Iterable<readonly [unknown, unknown]> | undefined));
  std.set('new RegExp', (_run, args) => toRegExp(args[0], args[1]));
  std.set('new Date', cleanDate);
  std.set('new Array', (run, args) => std.get('Array')!(run, args));
  std.set('new Object', () => ({}));
  std.set('new Error', (_run, args) => ({ name: 'Error', message: String(args[0] ?? '') }));
  // Comparisons of conditional event blocks
  std.set('__cond.text', (_run, args) => CONDITION_TOOLS.text(args[0]));
  std.set('__cond.val', (_run, args) => CONDITION_TOOLS.val(args[0]));
  std.set('__cond.order', (_run, args) => CONDITION_TOOLS.order(args[0], args[1], args[2]));
  std.set('__cond.ok', (run, args) => { try { return Boolean(run.invoke(args[0], [])); } catch (error) { if (diagnostic(error)) throw error; return false; } });
  // Conveniences for hand-written rules
  std.set('num', (_run, args) => {
    const value = Number(args[0]);
    return Number.isFinite(value) ? value : Number(args[1] ?? 0);
  });
  return std;
}

function shuffle(run: Runner, input: unknown): unknown[] {
  const pool = Array.isArray(input) ? [...input] : Object.values((input ?? {}) as object);
  for (let index = pool.length - 1; index > 0; index -= 1) {
    const pick = Math.floor(run.random() * (index + 1));
    [pool[index], pool[pick]] = [pool[pick], pool[index]];
  }
  return pool;
}

/** Drops keys that could reach a prototype; parsed JSON is the only place they can enter from. */
function scrub<T>(value: T): T {
  const stack: unknown[] = [value];
  const seen = new WeakSet<object>();
  while (stack.length) {
    const item = stack.pop();
    if (item === null || typeof item !== 'object' || seen.has(item)) continue;
    seen.add(item);
    const object = item as Record<string, unknown>;
    for (const key of Object.keys(item)) {
      if (isForbiddenKey(key)) delete object[key];
      else stack.push(object[key]);
    }
  }
  return value;
}

const STD = buildStd();
export const STD_NAMES: ReadonlySet<string> = new Set(STD.keys());

const REGEX_CACHE = new Map<string, RegExp>();

/** Nested unbounded quantifiers are the one regex shape that can hang the engine; refuse them outright. */
export function isRiskyRegex(source: string): boolean {
  const stripped = source.replace(/\\./g, 'x').replace(/\[(?:[^\]\\]|\\.)*\]/g, 'x');
  const stack: { unbounded: boolean }[] = [];
  let index = 0;
  while (index < stripped.length) {
    const ch = stripped[index]!;
    if (ch === '(') {
      stack.push({ unbounded: false });
      index += 1;
      continue;
    }
    if (ch === ')') {
      const group = stack.pop();
      const rest = stripped.slice(index + 1);
      const repeated = /^(?:[*+]|\{\d+,\})/.test(rest);
      if (group?.unbounded && repeated && /^(?:[*+]|\{\d+,\})(?!\?)/.test(rest) && !stripped.includes('|')) {
        // `(a+)+` style: only dangerous when the inner run can also match what follows it.
        if (/\((?:\?:)?x?[*+]\)$/.test(stripped.slice(0, index + 1)) || /\((?:\?:)?[^()|]{1,2}[*+]\)$/.test(stripped.slice(0, index + 1))) return true;
      }
      const parent = stack[stack.length - 1];
      if (parent && (group?.unbounded || repeated)) parent.unbounded = true;
      index += 1;
      continue;
    }
    if (ch === '*' || ch === '+' || /^\{\d+,\}/.test(stripped.slice(index))) {
      const top = stack[stack.length - 1];
      if (top) top.unbounded = true;
    }
    index += 1;
  }
  return false;
}

function toRegExp(source: unknown, flags: unknown): RegExp {
  if (source instanceof RegExp) return new RegExp(source.source, flags === undefined ? source.flags : String(flags));
  const text = String(source);
  if (isRiskyRegex(text)) throw new LogicError('regex', `正则含嵌套的无界重复，可能导致卡死：${text}`);
  return new RegExp(text, flags === undefined ? '' : String(flags));
}

// ---------------------------------------------------------------------------------------------
// Interpreter

class Scope {
  readonly vars = new Map<string, unknown>();
  readonly parent: Scope | null;
  readonly boundary: boolean;
  constructor(parent: Scope | null, boundary = false) {
    this.parent = parent;
    this.boundary = boundary;
  }
  find(name: string): Scope | null {
    let scope: Scope | null = this;
    while (scope) {
      if (scope.vars.has(name)) return scope;
      scope = scope.parent;
    }
    return null;
  }
  functionScope(): Scope {
    let scope: Scope = this;
    while (!scope.boundary && scope.parent) scope = scope.parent;
    return scope;
  }
}

/** Marks a short-circuited optional chain; resolved to undefined at the enclosing {chain}. */
const SHORT = Symbol('short');
type Signal = undefined | { kind: 'break' | 'continue' | 'return'; value?: unknown };
type Expr = LogicNode;

class ThrownValue extends Error {
  readonly value: unknown;
  constructor(value: unknown) {
    super(isPlainObject(value) && typeof value.message === 'string' ? value.message : String(value));
    this.value = value;
  }
}

/** Only the active ancestry is a cycle. Shared subtrees and repeated calls are legal. */
function checkTree(root: LogicNode): void {
  if (!root || typeof root !== 'object') return;
  const path = new WeakSet<object>();
  const seen = new WeakSet<object>();
  const stack: { node: object; children: Iterator<unknown> }[] = [];
  const enter = (node: object) => {
    if (path.has(node)) throw new LogicError('cycle', '逻辑节点存在循环引用');
    if (seen.has(node)) return;
    path.add(node);
    seen.add(node);
    stack.push({ node, children: (Array.isArray(node) ? node : Object.values(node)).values() });
  };
  enter(root);
  while (stack.length) {
    const top = stack[stack.length - 1]!;
    const { done, value } = top.children.next();
    if (done) { path.delete(top.node); stack.pop(); }
    else if (value !== null && typeof value === 'object') enter(value);
  }
}

/** A yielded child is scheduled on the heap. Returning or throwing resumes its caller exactly once. */
type Frame<T = unknown> = Generator<Frame, T, unknown>;
function* child<T>(frame: Frame<T>): Frame<T> { return (yield frame) as T; }
function drive<T>(frame: Frame<T>): T {
  const stack: Frame[] = [frame];
  let input: unknown;
  let failed = false;
  while (stack.length) {
    const top = stack[stack.length - 1]!;
    try {
      const next = failed ? top.throw(input) : top.next(input);
      failed = false;
      if (next.done) { stack.pop(); input = next.value; }
      else { stack.push(next.value); input = undefined; }
    } catch (error) {
      stack.pop();
      input = error;
      failed = true;
    }
  }
  if (failed) throw input;
  return input as T;
}

/** Flatten observable state without JSON's loss of undefined, NaN, aliases, Map or Set.
 * References point to positions in this snapshot, so cyclic data do not recurse. */
const REF = Symbol('reference');
const captured = new WeakMap<object, Scope>();
function snapshotState(roots: unknown[]): unknown[] {
  const values: unknown[] = [];
  const seen = new Map<object, number>();
  const pending = roots.slice();
  while (pending.length) {
    const value = pending.pop();
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) { values.push(value); continue; }
    if (seen.has(value)) { values.push(REF, seen.get(value)); continue; }
    seen.set(value, seen.size);
    values.push(Object.getPrototypeOf(value));
    if (typeof value === 'function') {
      values.push(value);
      pending.push(captured.get(value));
    } else if (value instanceof Date) values.push(value.getTime());
    else if (value instanceof RegExp) values.push(value.source, value.flags, value.lastIndex);
    else if (value instanceof Map) {
      values.push(value.size);
      for (const [key, item] of value) pending.push(key, item);
    } else if (value instanceof Set) {
      values.push(value.size);
      for (const item of value) pending.push(item);
    } else {
      if (Array.isArray(value)) values.push(value.length);
      const keys = Object.keys(value);
      values.push(keys.length);
      for (const key of keys) pending.push(key, (value as Record<string, unknown>)[key]);
    }
  }
  return values;
}

const sameState = (a: unknown[], b: unknown[]) => a.length === b.length && a.every((value, index) => Object.is(value, b[index]));

/** Brent's cycle detector retains one checkpoint regardless of loop duration. A changing counter
 * or collection size avoids rescanning an entire growing collection on every iteration. */
class LoopState {
  private span = 1;
  private distance = 0;
  private state?: unknown[];
  private summary: unknown[] = [];
  fork(): LoopState { return Object.assign(new LoopState(), this); }
  observe(roots: unknown[], recursive = false): void {
    const summary = roots.map((value) => Array.isArray(value) ? value.length : value instanceof Set || value instanceof Map ? value.size
      : value !== null && typeof value === 'object' ? Object.getPrototypeOf(value) : value);
    let current: unknown[] | undefined;
    if (this.state && sameState(summary, this.summary)) {
      current = snapshotState(roots);
      if (sameState(current, this.state)) {
        const period = this.distance + 1;
        if (recursive) throw new LogicError('cycle', `函数递归重复了相同的参数与闭包状态，周期为 ${period}`);
        throw period === 1 ? new LogicError('stalled', '逻辑循环无进展，条件和可见状态未变化')
          : new LogicError('cycle', `逻辑循环重复了先前状态，周期为 ${period}`);
      }
    }
    if (!this.state || ++this.distance === this.span) {
      if (this.state) this.span *= 2;
      this.state = current ?? snapshotState(roots);
      this.summary = summary;
      this.distance = 0;
    }
  }
}

class Runner {
  private readonly items: unknown[] = [];
  private readonly closures = new WeakMap<object, (args: unknown[]) => Frame>();
  private opaqueReads = 0;
  readonly root: Scope;

  constructor(readonly env: LogicEnv, private readonly write?: (text: string) => void) {
    this.root = new Scope(null, true);
    for (const [name, value] of Object.entries(env.locals ?? {})) this.root.vars.set(name, value);
  }

  now(): number {
    this.opaqueReads++;
    return this.env.now ? this.env.now() : Date.now();
  }
  random(): number {
    this.opaqueReads++;
    return this.env.rng ? this.env.rng() : Math.random();
  }

  emit(value: unknown): void {
    if (value === undefined || value === null) return;
    const text = String(value);
    if (!this.write) return;
    // Transport frame size only. Never split a surrogate pair or discard a suffix.
    for (let start = 0; start < text.length;) {
      let end = Math.min(start + 64 * 1024, text.length);
      if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]!) && /[\uDC00-\uDFFF]/.test(text[end]!)) end--;
      this.write(text.slice(start, end));
      start = end;
    }
  }

  checkCancelled(): void {
    if (this.env.signal?.aborted) throw new LogicError('cancelled', '逻辑执行已中止');
  }

  /** Repeated visible values alone cannot prove that a host iterator or random stream is stuck. */
  external(): void {
    if (!this.env.progressKey) this.opaqueReads++;
  }

  roots(scope: Scope, args: unknown[] = []): unknown[] {
    const roots: unknown[] = [this.opaqueReads, this.env.progressKey?.(), this.env.state, this.env.ctx, this.items, args.length];
    for (const value of args) roots.push(value);
    for (let local: Scope | null = scope; local; local = local.parent) {
      roots.push(local.vars.size);
      for (const [name, value] of local.vars) roots.push(name, value);
    }
    return roots;
  }

  invoke(fn: unknown, args: unknown[]): unknown {
    if (typeof fn !== 'function') throw new LogicError('type', '调用了不是函数的值');
    return (fn as (...input: unknown[]) => unknown)(...args);
  }

  *eval(node: Expr, scope: Scope): Frame {
    this.checkCancelled();
    if (node === null || typeof node !== 'object') return node;
    if (Array.isArray(node)) return yield* this.list(node, scope);
    for (const op in node) {
      const handler = Object.hasOwn(EXPR, op) ? EXPR[op] : undefined;
      if (!handler) throw new LogicError('op', `未知运算 "${op}"`);
      return yield* handler(this, (node as Record<string, Json>)[op]!, scope);
    }
    return {};
  }

  *list(nodes: Expr[], scope: Scope): Frame<unknown[]> {
    const out: unknown[] = [];
    for (const node of nodes) {
      if (node !== null && typeof node === 'object' && !Array.isArray(node) && 'spread' in node) {
        const spread = yield this.eval(node.spread!, scope);
        if (spread === null || spread === undefined) throw new LogicError('type', '展开了空值');
        for (const item of spread as Iterable<unknown>) out.push(item);
      } else {
        out.push(yield this.eval(node, scope));
      }
    }
    return out;
  }

  *block(nodes: LogicNode, parent: Scope, fresh = true): Frame<Signal> {
    const list = Array.isArray(nodes) ? nodes : [nodes];
    const scope = fresh ? new Scope(parent) : parent;
    for (const node of list) {
      const signal = yield* this.stmt(node, scope);
      if (signal) return signal;
    }
    return undefined;
  }

  *stmt(node: LogicNode, scope: Scope): Frame<Signal> {
    this.checkCancelled();
    if (typeof node === 'string') {
      this.emit(node);
      return undefined;
    }
    if (node === null || typeof node !== 'object' || Array.isArray(node)) return undefined;
    for (const op in node) {
      const handler = Object.hasOwn(STMT, op) ? STMT[op] : undefined;
      if (handler) return yield* handler(this, node[op]!, scope);
      yield this.eval(node, scope);
      return undefined;
    }
    return undefined;
  }

  *bind(pattern: LogicNode, value: unknown, scope: Scope, assign: boolean): Frame<void> {
    if (typeof pattern === 'string') {
      if (assign) {
        const owner = scope.find(pattern);
        if (!owner) throw new LogicError('ref', `给未声明的变量赋值：${pattern}`);
        owner.vars.set(pattern, value);
      } else {
        scope.vars.set(pattern, value);
      }
      return;
    }
    if (pattern === null || typeof pattern !== 'object' || Array.isArray(pattern)) throw new LogicError('op', '无效的赋值目标');
    if ('=' in pattern) {
      const [inner, fallback] = pattern['='] as [LogicNode, LogicNode];
      yield this.bind(inner, value === undefined ? yield this.eval(fallback, scope) : value, scope, assign);
      return;
    }
    if ('[]' in pattern) {
      const items = pattern['[]'] as LogicNode[];
      const source = value === null || value === undefined ? undefined : [...(value as Iterable<unknown>)];
      if (!source) throw new LogicError('type', '解构了空值');
      for (const [index, item] of items.entries()) {
        if (item === null) continue;
        if (typeof item === 'object' && !Array.isArray(item) && '...' in item) yield this.bind(item['...']!, source.slice(index), scope, assign);
        else yield this.bind(item, source[index], scope, assign);
      }
      return;
    }
    if ('{}' in pattern) {
      if (value === null || value === undefined) throw new LogicError('type', '解构了空值');
      const used = new Set<string>();
      for (const entry of pattern['{}'] as LogicNode[]) {
        if (entry !== null && typeof entry === 'object' && !Array.isArray(entry) && '...' in entry) {
          const rest: Record<string, unknown> = {};
          for (const key of Object.keys(value as object)) if (!used.has(key)) rest[key] = (value as Record<string, unknown>)[key];
          yield this.bind(entry['...']!, rest, scope, assign);
          continue;
        }
        const [keyNode, target] = entry as [LogicNode, LogicNode];
        const key = String(yield this.eval(keyNode, scope));
        used.add(key);
        yield this.bind(target, getOwn(value, key), scope, assign);
      }
      return;
    }
    if ('local' in pattern) {
      yield this.bind(String(pattern.local), value, scope, true);
      return;
    }
    if ('get' in pattern) {
      const [objectNode, keyNode] = pattern.get as [LogicNode, LogicNode];
      this.put(yield this.eval(objectNode, scope), yield this.eval(keyNode, scope), value);
      return;
    }
    throw new LogicError('op', '无效的赋值目标');
  }

  put(target: unknown, key: unknown, value: unknown): void {
    if (target === null || typeof target !== 'object') throw new LogicError('type', `不能给 ${target === null ? 'null' : typeof target} 的属性赋值`);
    const name = String(key);
    if (isForbiddenKey(name)) throw new LogicError('key', `禁止写入 ${name}`);
    if (Object.isFrozen(target)) throw new LogicError('frozen', '模板试图改写只读状态');
    (target as Record<string, unknown>)[name] = value;
  }

  read(target: LogicNode, scope: Scope): Frame {
    if (typeof target === 'string') return this.eval({ local: target }, scope);
    return this.eval(target, scope);
  }

  *method(receiver: unknown, name: string, args: unknown[]): Frame {
    if (receiver === null || receiver === undefined) throw new LogicError('type', `对空值调用 ${name}()`);
    const own = typeof receiver === 'object' ? getOwn(receiver, name) : undefined;
    if (typeof own === 'function') return yield* this.apply(own, args);
    const allow = (set: ReadonlySet<string>) => set.has(name);
    let ok = false;
    if (typeof receiver === 'string') {
      ok = allow(STRING_METHODS);
      if ((name === 'match' || name === 'matchAll' || name === 'search') && args[0] !== undefined && !(args[0] instanceof RegExp)) args = [toRegExp(args[0], name === 'matchAll' ? 'g' : '')];
    } else if (typeof receiver === 'number') ok = allow(NUMBER_METHODS);
    else if (typeof receiver === 'boolean') ok = name === 'toString' || name === 'valueOf';
    else if (typeof receiver === 'function') {
      ok = allow(FUNCTION_METHODS);
      if (ok && !this.closures.has(receiver)) throw new LogicError('method', '不允许操作宿主函数');
      if (name === 'call') return yield* this.apply(receiver, args.slice(1));
      if (name === 'apply' && (args[1] == null || Array.isArray(args[1]))) return yield* this.apply(receiver, args[1] ?? []);
    } else if (Array.isArray(receiver)) {
      ok = allow(ARRAY_READ_METHODS) || allow(ARRAY_WRITE_METHODS) || name === 'hasOwnProperty';
      if (ok && allow(ARRAY_WRITE_METHODS) && Object.isFrozen(receiver)) throw new LogicError('frozen', '模板试图改写只读状态');
    } else if (receiver instanceof Set) ok = allow(SET_METHODS);
    else if (receiver instanceof Map) ok = allow(MAP_METHODS);
    else if (receiver instanceof RegExp) ok = allow(REGEXP_METHODS);
    else if (receiver instanceof Date) ok = allow(DATE_METHODS);
    else if (isPlainObject(receiver)) {
      if (name === 'hasOwnProperty' || name === 'propertyIsEnumerable') return Object.prototype.hasOwnProperty.call(receiver, args[0] as PropertyKey);
      if (name === 'toString') return '[object Object]';
      if (name === 'valueOf') return receiver;
      if (name === 'toLocaleString') return '[object Object]';
      throw new LogicError('method', `${name} 不是函数`);
    } else if (typeof (receiver as { next?: unknown }).next === 'function') {
      ok = allow(ITERATOR_METHODS);
      if (ok) this.external();
    }
    if (!ok) throw new LogicError('method', `不允许的方法调用：${name}()`);
    const fn = (receiver as Record<string, unknown>)[name];
    if (typeof fn !== 'function') throw new LogicError('method', `${name} 不是函数`);
    return (fn as (...input: unknown[]) => unknown).apply(receiver, args);
  }

  *apply(fn: unknown, args: unknown[]): Frame {
    const closure = typeof fn === 'function' ? this.closures.get(fn) : undefined;
    if (closure) return yield closure(args);
    return this.invoke(fn, args);
  }

  closure(params: LogicNode[], body: LogicNode, scope: Scope): unknown {
    const isBlock = body !== null && typeof body === 'object' && !Array.isArray(body) && 'do' in body;
    const run = this;
    // Native array callbacks do not need a checkpoint unless they actually recurse.
    let active: LoopState | undefined;
    function* call(args: unknown[]): Frame {
      const parent = active;
      active = parent?.fork() ?? new LoopState();
      try {
        if (parent) active.observe(run.roots(scope, args), true);
        const local = new Scope(scope, true);
        for (const [index, param] of params.entries()) {
          if (param !== null && typeof param === 'object' && !Array.isArray(param) && '...' in param) yield run.bind(param['...']!, args.slice(index), local, false);
          else yield run.bind(param, args[index], local, false);
        }
        if (!isBlock) return yield run.eval(body, local);
        const signal = yield* child(run.block((body as { do: LogicNode }).do, local, false));
        return signal?.kind === 'return' ? signal.value : undefined;
      } finally {
        active = parent;
      }
    }
    const fn = (...args: unknown[]): unknown => drive(call(args));
    this.closures.set(fn, call);
    captured.set(fn, scope);
    return fn;
  }

  *withItem(item: unknown, body: LogicNode, scope: Scope): Frame {
    this.items.push(item);
    try {
      return yield this.eval(body, scope);
    } finally {
      this.items.pop();
    }
  }

  *jsonVar(arg: LogicNode, scope: Scope): Frame {
    let pathNode = arg;
    let fallback: LogicNode | undefined;
    if (Array.isArray(arg)) {
      pathNode = arg[0] ?? '';
      fallback = arg[1];
    }
    const path = yield this.eval(pathNode, scope);
    const root = this.items.length ? this.items[this.items.length - 1] : this.env.state;
    const segments = parsePath(path as string);
    let value = readPath(root, segments);
    if (value === undefined && this.items.length && segments.length) value = readPath(this.env.state, segments);
    return value === undefined && fallback !== undefined ? yield this.eval(fallback, scope) : value;
  }
}

type ExprHandler = (run: Runner, arg: LogicNode, scope: Scope) => Frame;
type StmtHandler = (run: Runner, arg: LogicNode, scope: Scope) => Frame<Signal>;

const asList = (arg: LogicNode): LogicNode[] => (Array.isArray(arg) ? arg : [arg]);
function* pair(run: Runner, arg: LogicNode, scope: Scope): Frame<[unknown, unknown]> {
  const list = asList(arg);
  return [yield run.eval(list[0] ?? null, scope), yield run.eval(list[1] ?? null, scope)];
}
const compare = (test: (a: never, b: never) => boolean): ExprHandler => function* (run, arg, scope) {
  const list = asList(arg);
  let left = yield run.eval(list[0] ?? null, scope);
  for (let index = 1; index < Math.max(2, list.length); index += 1) {
    const right = yield run.eval(list[index] ?? null, scope);
    if (!test(left as never, right as never)) return false;
    left = right;
  }
  return true;
};
const numeric = (fold: (a: number, b: number) => number): ExprHandler => function* (run, arg, scope) {
  const list = (yield* run.list(asList(arg), scope)).map(Number);
  return list.slice(1).reduce(fold, list[0] ?? 0);
};
const quantify = (mode: 'all' | 'some' | 'none'): ExprHandler => function* (run, arg, scope) {
  const [source, test] = arg as [LogicNode, LogicNode];
  const list = yield run.eval(source, scope);
  const items = Array.isArray(list) ? list : isPlainObject(list) ? Object.values(list) : [];
  const length = items.length;
  for (let index = 0; index < length; index++) {
    if (!(index in items)) continue;
    const match = yield run.withItem(items[index], test, scope);
    if (mode === 'all' ? !match : match) return mode === 'some';
  }
  return mode === 'none' || (mode === 'all' && length > 0);
};

/* eslint-disable eqeqeq */
const BINARY: Record<string, (a: never, b: never) => unknown> = {
  add: (a: string, b: string) => a + b,
  sub: (a: number, b: number) => a - b,
  mul: (a: number, b: number) => a * b,
  div: (a: number, b: number) => a / b,
  mod: (a: number, b: number) => a % b,
  pow: (a: number, b: number) => a ** b,
  bitor: (a: number, b: number) => a | b,
  bitand: (a: number, b: number) => a & b,
  bitxor: (a: number, b: number) => a ^ b,
  shl: (a: number, b: number) => a << b,
  shr: (a: number, b: number) => a >> b,
  ushr: (a: number, b: number) => a >>> b,
};
export const BINARY_OPS: ReadonlySet<string> = new Set(Object.keys(BINARY));

const CLASS_TESTS: Record<string, (value: unknown) => boolean> = {
  Array: Array.isArray,
  Set: (value) => value instanceof Set,
  Map: (value) => value instanceof Map,
  Date: (value) => value instanceof Date,
  RegExp: (value) => value instanceof RegExp,
  Object: (value) => value !== null && (typeof value === 'object' || typeof value === 'function'),
  Function: (value) => typeof value === 'function',
  Error: (value) => isPlainObject(value) && typeof value.message === 'string' && typeof value.name === 'string',
};
export const CLASS_NAMES: ReadonlySet<string> = new Set(Object.keys(CLASS_TESTS));

const EXPR: Record<string, ExprHandler> = {
  // Reading
  var: function* (run, arg, scope) { return (yield run.jsonVar(arg, scope)); },
  path: function* (run, arg, scope) { return readPath(run.env.state, (yield* run.list(asList(arg), scope)).map((part) => (typeof part === 'number' ? part : String(part)))); },
  derived: function* (run, arg, scope) {
    const [name, ...rest] = asList(arg);
    if (run.env.derived) run.external();
    const base = run.env.derived ? run.env.derived(String(name)) : undefined;
    return rest.length ? readPath(base, (yield* run.list(rest, scope)).map((part) => (typeof part === 'number' ? part : String(part)))) : base;
  },
  ctx: function* (run, arg, scope) {
    const [name, ...rest] = asList(arg);
    const base = getOwn(run.env.ctx ?? {}, String(name));
    return rest.length ? readPath(base, (yield* run.list(rest, scope)).map(String)) : base;
  },
  local: function* (run, arg, scope) {
    const owner = scope.find(String(arg));
    if (!owner) throw new LogicError('ref', `变量未定义：${String(arg)}`);
    return owner.vars.get(String(arg));
  },
  get: function* (run, arg, scope) {
    const [objectNode, keyNode] = arg as [LogicNode, LogicNode];
    const target = (yield run.eval(objectNode, scope));
    if (target === SHORT) return SHORT;
    const key = (yield run.eval(keyNode, scope));
    if (target === null || target === undefined) throw new LogicError('type', `读取空值的属性：${String(key)}`);
    return getOwn(target, typeof key === 'number' ? key : String(key));
  },
  'get?': function* (run, arg, scope) {
    const [objectNode, keyNode] = arg as [LogicNode, LogicNode];
    const target = (yield run.eval(objectNode, scope));
    if (target === SHORT || target === null || target === undefined) return SHORT;
    const key = (yield run.eval(keyNode, scope));
    return getOwn(target, typeof key === 'number' ? key : String(key));
  },
  chain: function* (run, arg, scope) {
    const value = (yield run.eval(arg, scope));
    return value === SHORT ? undefined : value;
  },
  // Calling. flags: "o" receiver may be nullish, "f" method may be missing.
  call: function* (run, arg, scope) {
    const [receiverNode, nameNode, args, flags] = arg as [LogicNode, LogicNode, LogicNode[] | undefined, string | undefined];
    const receiver = (yield run.eval(receiverNode, scope));
    if (receiver === SHORT) return SHORT;
    if ((receiver === null || receiver === undefined) && flags?.includes('o')) return SHORT;
    const name = String((yield run.eval(nameNode, scope)));
    if (flags?.includes('f')) {
      const own = getOwn(receiver, name);
      const known = receiver !== null && receiver !== undefined && !isPlainObject(receiver) && KNOWN_METHODS.has(name);
      if (typeof own !== 'function' && !known) return SHORT;
    }
    return yield* run.method(receiver, name, yield* run.list(args ?? [], scope));
  },
  apply: function* (run, arg, scope) {
    const [fnNode, args, flags] = arg as [LogicNode, LogicNode[] | undefined, string | undefined];
    const fn = (yield run.eval(fnNode, scope));
    if (fn === SHORT) return SHORT;
    if ((fn === null || fn === undefined) && flags?.includes('f')) return SHORT;
    return yield* run.apply(fn, (yield* run.list(args ?? [], scope)));
  },
  fn: function* (run, arg, scope) {
    const [params, body] = arg as [LogicNode[], LogicNode];
    return run.closure(params, body, scope);
  },
  std: function* (run, arg, scope) {
    const [name, ...args] = arg as [string, ...LogicNode[]];
    const fn = STD.get(name);
    if (!fn) throw new LogicError('std', `未提供的标准函数：${name}`);
    return fn(run, (yield* run.list(args, scope)));
  },
  stdref: function* (run, arg) {
    const fn = STD.get(String(arg));
    if (!fn) throw new LogicError('std', `未提供的标准函数：${String(arg)}`);
    return (...args: unknown[]) => fn(run, args);
  },
  host: function* (run, arg, scope) {
    const [name, ...args] = arg as [string, ...LogicNode[]];
    const fn = run.env.host && Object.prototype.hasOwnProperty.call(run.env.host, name) ? run.env.host[name] : undefined;
    if (!fn) throw new LogicError('host', `引擎未提供函数：${name}`);
    const values = yield* run.list(args, scope);
    run.external();
    return fn(...values);
  },
  hostref: function* (run, arg) {
    const fn = run.env.host && Object.prototype.hasOwnProperty.call(run.env.host, String(arg)) ? run.env.host[String(arg)] : undefined;
    if (!fn) throw new LogicError('host', `引擎未提供函数：${String(arg)}`);
    return (...args: unknown[]) => { run.external(); return fn(...args); };
  },
  print: function* (run, arg, scope) {
    for (const value of (yield* run.list(asList(arg), scope))) run.emit(value);
    return undefined;
  },
  // Constructing
  quote: function* (_run, arg) { return (arg !== null && typeof arg === 'object' ? structuredClone(arg) : arg); },
  arr: function* (run, arg, scope) { return (yield* run.list(asList(arg), scope)); },
  obj: function* (run, arg, scope) {
    const out: Record<string, unknown> = {};
    for (const entry of arg as LogicNode[]) {
      if (entry !== null && typeof entry === 'object' && !Array.isArray(entry) && 'spread' in entry) {
        const source = (yield run.eval(entry.spread!, scope));
        if (source === null || source === undefined) continue;
        for (const key of Object.keys(source as object)) if (!isForbiddenKey(key)) out[key] = (source as Record<string, unknown>)[key];
        continue;
      }
      const [keyNode, valueNode] = entry as [LogicNode, LogicNode];
      const key = String((yield run.eval(keyNode, scope)));
      if (isForbiddenKey(key)) throw new LogicError('key', `禁止的属性名 ${key}`);
      out[key] = (yield run.eval(valueNode, scope));
    }
    return out;
  },
  re: function* (_run, arg) {
    const [source, flags] = arg as [string, string | undefined];
    const cacheKey = `${flags ?? ''}/${source}`;
    let regex = REGEX_CACHE.get(cacheKey);
    if (!regex) {
      regex = toRegExp(source, flags ?? '');
      if (REGEX_CACHE.size > 4000) REGEX_CACHE.clear();
      REGEX_CACHE.set(cacheKey, regex);
    }
    // Sticky/global expressions carry lastIndex; hand out a private copy for those.
    return /[gy]/.test(flags ?? '') ? new RegExp(regex.source, regex.flags) : regex;
  },
  undef: function* () { return undefined; },
  nan: function* () { return NaN; },
  inf: function* () { return Infinity; },
  // Logic
  if: function* (run, arg, scope) {
    const list = asList(arg);
    let index = 0;
    for (; index + 1 < list.length; index += 2) if ((yield run.eval(list[index]!, scope))) return (yield run.eval(list[index + 1]!, scope));
    return index < list.length ? (yield run.eval(list[index]!, scope)) : undefined;
  },
  and: function* (run, arg, scope) {
    let value: unknown = true;
    for (const node of asList(arg)) {
      value = (yield run.eval(node, scope));
      if (!value) return value;
    }
    return value;
  },
  or: function* (run, arg, scope) {
    let value: unknown = false;
    for (const node of asList(arg)) {
      value = (yield run.eval(node, scope));
      if (value) return value;
    }
    return value;
  },
  '??': function* (run, arg, scope) {
    let value: unknown;
    for (const node of asList(arg)) {
      value = (yield run.eval(node, scope));
      if (value !== null && value !== undefined) return value;
    }
    return value;
  },
  '!': function* (run, arg, scope) { return !(yield run.eval(Array.isArray(arg) ? arg[0] ?? null : arg, scope)); },
  '!!': function* (run, arg, scope) { return Boolean((yield run.eval(Array.isArray(arg) ? arg[0] ?? null : arg, scope))); },
  '==': function* (run, arg, scope) { const [a, b] = yield* pair(run, arg, scope); return a == b; },
  '===': function* (run, arg, scope) { const [a, b] = yield* pair(run, arg, scope); return a === b; },
  '!=': function* (run, arg, scope) { const [a, b] = yield* pair(run, arg, scope); return a != b; },
  '!==': function* (run, arg, scope) { const [a, b] = yield* pair(run, arg, scope); return a !== b; },
  '<': compare((a, b) => a < b),
  '<=': compare((a, b) => a <= b),
  '>': compare((a, b) => a > b),
  '>=': compare((a, b) => a >= b),
  typeof: function* (run, arg, scope) {
    if (arg !== null && typeof arg === 'object' && !Array.isArray(arg) && 'local' in arg && !scope.find(String(arg.local))) return 'undefined';
    const value = (yield run.eval(arg, scope));
    return typeof (value === SHORT ? undefined : value);
  },
  isa: function* (run, arg, scope) {
    const [value, name] = arg as [LogicNode, string];
    const test = CLASS_TESTS[name];
    if (!test) throw new LogicError('op', `未知类型：${name}`);
    return test((yield run.eval(value, scope)));
  },
  haskey: function* (run, arg, scope) {
    const [key, target] = yield* pair(run, arg, scope);
    return target !== null && typeof target === 'object' && Object.prototype.hasOwnProperty.call(target, String(key));
  },
  // Arithmetic
  '+': function* (run, arg, scope) { return (yield* run.list(asList(arg), scope)).map(Number).reduce((a, b) => a + b, 0); },
  '-': function* (run, arg, scope) {
    const list = (yield* run.list(asList(arg), scope)).map(Number);
    return list.length === 1 ? -list[0]! : list.slice(1).reduce((a, b) => a - b, list[0] ?? 0);
  },
  '*': numeric((a, b) => a * b),
  '/': numeric((a, b) => a / b),
  '%': numeric((a, b) => a % b),
  num: function* (run, arg, scope) { return +((yield run.eval(Array.isArray(arg) ? arg[0] ?? null : arg, scope)) as number); },
  neg: function* (run, arg, scope) { return -((yield run.eval(arg, scope)) as number); },
  bitnot: function* (run, arg, scope) { return ~((yield run.eval(arg, scope)) as number); },
  min: function* (run, arg, scope) { return (yield* run.list(asList(arg), scope)).reduce<number>((a, b) => Math.min(a, Number(b)), Infinity); },
  max: function* (run, arg, scope) { return (yield* run.list(asList(arg), scope)).reduce<number>((a, b) => Math.max(a, Number(b)), -Infinity); },
  clamp: function* (run, arg, scope) {
    const [value, low, high] = (yield* run.list(asList(arg), scope)).map(Number) as [number, number, number];
    return Math.min(high, Math.max(low, value));
  },
  ...Object.fromEntries(
    Object.entries(BINARY).map(([name, fn]) => [name, (function* (run, arg, scope) {
      const [a, b] = yield* pair(run, arg, scope);
      return fn(a as never, b as never);
    }) satisfies ExprHandler]),
  ),
  // Text
  cat: function* (run, arg, scope) { return (yield* run.list(asList(arg), scope)).map((value) => String(value)).join(''); },
  text: function* (run, arg, scope) { return (yield* run.list(asList(arg), scope)).map((value) => (value === null || value === undefined ? '' : String(value))).join(''); },
  substr: function* (run, arg, scope) {
    const [source, start, length] = (yield* run.list(asList(arg), scope));
    const text = String(source ?? '');
    const from = Number(start ?? 0);
    const base = from < 0 ? text.slice(from) : text.slice(from);
    if (length === undefined || length === null) return base;
    const span = Number(length);
    return span < 0 ? base.slice(0, span) : base.slice(0, span);
  },
  match: function* (run, arg, scope) {
    const [value, pattern, flags] = (yield* run.list(asList(arg), scope));
    return toRegExp(pattern, flags ?? '').test(String(value ?? ''));
  },
  in: function* (run, arg, scope) {
    const [needle, haystack] = yield* pair(run, arg, scope);
    if (typeof haystack === 'string') return haystack.includes(String(needle));
    if (Array.isArray(haystack)) return haystack.includes(needle);
    return isPlainObject(haystack) ? Object.prototype.hasOwnProperty.call(haystack, String(needle)) : false;
  },
  len: function* (run, arg, scope) {
    const value = (yield run.eval(Array.isArray(arg) ? arg[0] ?? null : arg, scope));
    if (typeof value === 'string' || Array.isArray(value)) return value.length;
    return isPlainObject(value) ? Object.keys(value).length : 0;
  },
  // Collections (JsonLogic style: {var} reads the current item)
  merge: function* (run, arg, scope) { return (yield* run.list(asList(arg), scope)).flatMap((value) => (Array.isArray(value) ? value : [value])); },
  map: function* (run, arg, scope) {
    const [source, body] = arg as [LogicNode, LogicNode];
    const list = yield run.eval(source, scope);
    if (!Array.isArray(list)) return [];
    const result = new Array<unknown>(list.length);
    for (let index = 0; index < result.length; index++) {
      if (index in list) result[index] = yield run.withItem(list[index], body, scope);
    }
    return result;
  },
  filter: function* (run, arg, scope) {
    const [source, body] = arg as [LogicNode, LogicNode];
    const list = yield run.eval(source, scope);
    if (!Array.isArray(list)) return [];
    const result: unknown[] = [];
    const length = list.length;
    for (let index = 0; index < length; index++) {
      if (!(index in list)) continue;
      const item = list[index];
      if (yield run.withItem(item, body, scope)) result.push(item);
    }
    return result;
  },
  reduce: function* (run, arg, scope) {
    const [source, body, initial] = arg as [LogicNode, LogicNode, LogicNode];
    const list = yield run.eval(source, scope);
    let accumulator = yield run.eval(initial ?? null, scope);
    for (const current of Array.isArray(list) ? list : []) accumulator = yield run.withItem({ current, accumulator }, body, scope);
    return accumulator;
  },
  all: quantify('all'),
  some: quantify('some'),
  none: quantify('none'),
  missing: function* (run, arg, scope) {
    return (yield* run.list(asList(arg), scope)).flat().filter((path) => {
      const value = readPath(run.env.state, parsePath(path as string));
      return value === undefined || value === null || value === '';
    });
  },
  // Assignment expressions
  set: function* (run, arg, scope) {
    const [target, valueNode] = arg as [LogicNode, LogicNode];
    const value = (yield run.eval(valueNode, scope));
    yield run.bind(typeof target === 'string' ? { local: target } : target, value, scope, true);
    return value;
  },
  upd: function* (run, arg, scope) {
    const [op, target, valueNode] = arg as [string, LogicNode, LogicNode];
    const before = yield run.read(target, scope);
    let value: unknown;
    if (op === '&&' || op === '||' || op === '??') {
      const keep = op === '&&' ? !before : op === '||' ? Boolean(before) : before !== null && before !== undefined;
      if (keep) return before;
      value = yield run.eval(valueNode, scope);
    } else {
      const fn = BINARY[op];
      if (!fn) throw new LogicError('op', `未知复合赋值 ${op}`);
      value = fn(before as never, (yield run.eval(valueNode, scope)) as never);
    }
    yield run.bind(typeof target === 'string' ? { local: target } : target, value, scope, true);
    return value;
  },
  inc: function* (run, arg, scope) {
    const [target, delta, prefix] = arg as [LogicNode, number, boolean | undefined];
    const before = Number(yield run.read(target, scope));
    const after = before + delta;
    yield run.bind(typeof target === 'string' ? { local: target } : target, after, scope, true);
    return prefix ? after : before;
  },
  del: function* (run, arg, scope) {
    const [target, key] = yield* pair(run, arg, scope);
    if (target !== null && typeof target === 'object') {
      if (Object.isFrozen(target)) throw new LogicError('frozen', '模板试图改写只读状态');
      delete (target as Record<string, unknown>)[String(key)];
    }
    return true;
  },
  seq: function* (run, arg, scope) {
    let value: unknown;
    for (const node of asList(arg)) value = (yield run.eval(node, scope));
    return value;
  },
  do: function* (run, arg, scope) {
    const signal = (yield* child(run.block(arg, scope)));
    return signal?.kind === 'return' ? signal.value : undefined;
  },
};
/* eslint-enable eqeqeq */

const STMT: Record<string, StmtHandler> = {
  // let: [kind, pattern, expr?]
  let: function* (run, arg, scope) {
    const [kind, pattern, value] = arg as [string, LogicNode, LogicNode | undefined];
    yield run.bind(pattern, value === undefined ? undefined : (yield run.eval(value, scope)), kind === 'var' ? scope.functionScope() : scope, false);
    return undefined;
  },
  when: function* (run, arg, scope) {
    for (const [test, body] of arg as [LogicNode, LogicNode][]) {
      if (test === null || (yield run.eval(test, scope))) return (yield* child(run.block(body, scope)));
    }
    return undefined;
  },
  out: function* (run, arg, scope) {
    run.emit((yield run.eval(arg, scope)));
    return undefined;
  },
  expr: function* (run, arg, scope) {
    (yield run.eval(arg, scope));
    return undefined;
  },
  block: function* (run, arg, scope) { return (yield* child(run.block(arg, scope))); },
  // each: [mode, declKind|null, pattern, source, body]
  each: function* (run, arg, scope) {
    const [mode, kind, pattern, source, body] = arg as [string, string | null, LogicNode, LogicNode, LogicNode];
    const value = (yield run.eval(source, scope));
    const items: Iterable<unknown> = mode === 'in' ? Object.keys((value ?? {}) as object) : (value as Iterable<unknown>);
    if (value === null || value === undefined) {
      if (mode === 'in') return undefined;
      throw new LogicError('type', '遍历了空值');
    }
    for (const item of items) {
      const local = new Scope(scope);
      if (kind === null) yield run.bind(typeof pattern === 'string' ? { local: pattern } : pattern, item, local, true);
      else yield run.bind(pattern, item, kind === 'var' ? scope.functionScope() : local, false);
      const signal = (yield* child(run.block(body, local)));
      if (signal?.kind === 'break') break;
      if (signal?.kind === 'return') return signal;
    }
    return undefined;
  },
  loop: function* (run, arg, scope) {
    const { init, test, step, body, post } = arg as { init?: LogicNode; test?: LogicNode; step?: LogicNode; body: LogicNode; post?: boolean };
    const outer = new Scope(scope);
    if (init !== undefined && init !== null) (yield* child(run.block(init, outer, false)));
    const checkpoint = new LoopState();
    let first = true;
    for (;;) {
      if (!(post && first) && test !== undefined && test !== null && !(yield run.eval(test, outer))) break;
      run.checkCancelled();
      checkpoint.observe(run.roots(outer));
      first = false;
      const signal = (yield* child(run.block(body, outer)));
      if (signal?.kind === 'break') break;
      if (signal?.kind === 'return') return signal;
      if (step !== undefined && step !== null) (yield run.eval(step, outer));
    }
    return undefined;
  },
  switch: function* (run, arg, scope) {
    const [subject, cases] = arg as [LogicNode, [LogicNode | null, LogicNode[], boolean?][]];
    const value = (yield run.eval(subject, scope));
    let index = -1;
    for (const [at, [test, , isDefault]] of cases.entries()) {
      if (!isDefault && (yield run.eval(test, scope)) === value) { index = at; break; }
    }
    if (index < 0) index = cases.findIndex(([, , isDefault]) => Boolean(isDefault));
    if (index < 0) return undefined;
    const local = new Scope(scope);
    for (; index < cases.length; index += 1) {
      const signal = (yield* child(run.block(cases[index]![1], local, false)));
      if (signal?.kind === 'break') return undefined;
      if (signal) return signal;
    }
    return undefined;
  },
  break: function* () { return ({ kind: 'break' }); },
  continue: function* () { return ({ kind: 'continue' }); },
  return: function* (run, arg, scope) { return ({ kind: 'return', value: arg === null ? undefined : (yield run.eval(arg, scope)) }); },
  throw: function* (run, arg, scope) {
    throw new ThrownValue((yield run.eval(arg, scope)));
  },
  try: function* (run, arg, scope) {
    const [body, param, handler, finalizer] = arg as [LogicNode, LogicNode | null, LogicNode | null, LogicNode | null];
    let result: Signal;
    try {
      result = (yield* child(run.block(body, scope)));
    } catch (error) {
      if (diagnostic(error)) throw error;
      if (handler === null || handler === undefined) {
        if (finalizer) (yield* child(run.block(finalizer, scope)));
        throw error;
      }
      const local = new Scope(scope);
      if (param !== null && param !== undefined) {
        const value = error instanceof ThrownValue ? error.value : { name: 'Error', message: error instanceof Error ? error.message : String(error) };
        yield run.bind(param, value, local, false);
      }
      result = (yield* child(run.block(handler, local)));
    }
    if (finalizer) {
      const final = (yield* child(run.block(finalizer, scope)));
      if (final) return final;
    }
    return result;
  },
};

const EXPR_OPS = new Set(Object.keys(EXPR));
const STMT_OPS = new Set(Object.keys(STMT));

// ---------------------------------------------------------------------------------------------
// Entry points

export function evaluate(node: LogicNode, env: LogicEnv): unknown {
  checkTree(node);
  const run = new Runner(env);
  const value = drive(run.eval(node, run.root));
  return value === SHORT ? undefined : value;
}

export function test(node: LogicNode | undefined | null, env: LogicEnv): boolean {
  return node === undefined || node === null ? true : Boolean(evaluate(node, env));
}

export function render(template: LogicTemplate, env: LogicEnv): string {
  const chunks: string[] = [];
  renderTo(template, env, (part) => { chunks.push(part); });
  try { return chunks.join(''); }
  catch (error) {
    if (error instanceof RangeError) throw new LogicError('frame', '输出无法合并为单个字符串，可用 renderTo 分段读取');
    throw error;
  }
}

/** Synchronous incremental output. Each callback receives only the new fragment. */
export function renderTo(template: LogicTemplate, env: LogicEnv, write: (part: string) => void): void {
  checkTree(template);
  const run = new Runner(env, write);
  drive(run.block(template, run.root, false));
}

/** Runs a function body (statement list) and returns its `return` value; used for derived symbols. */
export function execute(body: LogicTemplate, env: LogicEnv): unknown {
  checkTree(body);
  const run = new Runner(env);
  const signal = drive(run.block(body, run.root, false));
  return signal?.kind === 'return' ? signal.value : undefined;
}

// ---------------------------------------------------------------------------------------------
// Static inspection

export interface LogicUse {
  derived: Set<string>;
  ctx: Set<string>;
  host: Set<string>;
  paths: string[][];
  mutates: boolean;
}

/** Structural validation plus a dependency summary. Throws on any node the interpreter would refuse. */
export function inspect(root: LogicNode, asTemplate = false): LogicUse {
  checkTree(root);
  const use: LogicUse = { derived: new Set(), ctx: new Set(), host: new Set(), paths: [], mutates: false };
  type Visit = (node: LogicNode) => void;
  const stack: [Visit, LogicNode][] = [];
  const visitPattern: Visit = (node) => { stack.push([patternBody, node]); };
  const expr: Visit = (node) => { stack.push([expressionBody, node]); };
  const stmt: Visit = (node) => { stack.push([statementBody, node]); };
  const patternBody = (pattern: LogicNode): void => {
    if (pattern === null || typeof pattern === 'string') return;
    if (typeof pattern !== 'object' || Array.isArray(pattern)) throw new LogicError('op', '无效的解构模式');
    if ('=' in pattern) {
      visitPattern((pattern['='] as LogicNode[])[0]!);
      expr((pattern['='] as LogicNode[])[1]!);
    } else if ('[]' in pattern) (pattern['[]'] as LogicNode[]).forEach(visitPattern);
    else if ('...' in pattern) visitPattern(pattern['...']!);
    else if ('{}' in pattern) {
      for (const entry of pattern['{}'] as LogicNode[]) {
        if (Array.isArray(entry)) {
          expr(entry[0]!);
          visitPattern(entry[1]!);
        } else visitPattern(entry);
      }
    } else if ('local' in pattern) return;
    else if ('get' in pattern) {
      use.mutates = true;
      (pattern.get as LogicNode[]).forEach(expr);
    } else throw new LogicError('op', '无效的赋值目标');
  };
  const expressionBody = (node: LogicNode): void => {
    if (node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach(expr);
      return;
    }
    const keys = Object.keys(node);
    if (keys.length === 0) return;
    if (keys.length !== 1) throw new LogicError('op', `节点只能有一个运算名：${keys.join(',')}`);
    const op = keys[0]!;
    const arg = node[op]!;
    if (op === 'spread') {
      expr(arg);
      return;
    }
    if (!EXPR_OPS.has(op)) {
      if (STMT_OPS.has(op)) {
        stmt(node);
        return;
      }
      throw new LogicError('op', `未知运算 "${op}"`);
    }
    switch (op) {
      case 'quote':
      case 'undef':
      case 'nan':
      case 'inf':
        return;
      case 're': {
        const [source, flags] = arg as [string, string];
        toRegExp(source, flags);
        return;
      }
      case 'var': {
        const head = Array.isArray(arg) ? arg[0] : arg;
        if (typeof head === 'string' || typeof head === 'number') use.paths.push(parsePath(head as string));
        else expr(head ?? null);
        if (Array.isArray(arg) && arg.length > 1) expr(arg[1]!);
        return;
      }
      case 'path': {
        const list = asList(arg);
        const fixed: string[] = [];
        for (const part of list) {
          if (typeof part === 'string' || typeof part === 'number') fixed.push(String(part));
          else break;
        }
        use.paths.push(fixed);
        list.forEach(expr);
        return;
      }
      case 'derived':
        use.derived.add(String(asList(arg)[0]));
        asList(arg).slice(1).forEach(expr);
        return;
      case 'ctx':
        use.ctx.add(String(asList(arg)[0]));
        asList(arg).slice(1).forEach(expr);
        return;
      case 'local':
        return;
      case 'std': {
        const [name, ...args] = arg as [string, ...LogicNode[]];
        if (!STD.has(name)) throw new LogicError('std', `未提供的标准函数：${name}`);
        if (/^_\.(?:set|unset|update|pull|pullAll|pullAt|remove|merge|mergeWith|assign|defaults|defaultsDeep|extend|reverse|fill)$/.test(name) || name === 'Object.assign') use.mutates = true;
        args.forEach(expr);
        return;
      }
      case 'stdref':
        if (!STD.has(String(arg))) throw new LogicError('std', `未提供的标准函数：${String(arg)}`);
        return;
      case 'host':
        use.host.add(String((arg as LogicNode[])[0]));
        (arg as LogicNode[]).slice(1).forEach(expr);
        return;
      case 'hostref':
        use.host.add(String(arg));
        return;
      case 'fn': {
        const [params, body] = arg as [LogicNode[], LogicNode];
        params.forEach(visitPattern);
        if (body !== null && typeof body === 'object' && !Array.isArray(body) && 'do' in body) stmts(body.do!);
        else expr(body);
        return;
      }
      case 'call': {
        const [receiver, name, args] = arg as [LogicNode, LogicNode, LogicNode[] | undefined];
        expr(receiver);
        if (typeof name === 'string') {
          if (ARRAY_WRITE_METHODS.has(name)) use.mutates = true;
        } else expr(name);
        (args ?? []).forEach(expr);
        return;
      }
      case 'apply': {
        const [fn, args] = arg as [LogicNode, LogicNode[] | undefined];
        expr(fn);
        (args ?? []).forEach(expr);
        return;
      }
      case 'obj':
        for (const entry of arg as LogicNode[]) {
          if (Array.isArray(entry)) entry.forEach(expr);
          else expr(entry);
        }
        return;
      case 'isa': {
        const [value, name] = arg as [LogicNode, string];
        if (!CLASS_TESTS[name]) throw new LogicError('op', `未知类型：${name}`);
        expr(value);
        return;
      }
      case 'set': {
        const [target, value] = arg as [LogicNode, LogicNode];
        visitPattern(target);
        expr(value);
        return;
      }
      case 'upd': {
        const [name, target, value] = arg as [string, LogicNode, LogicNode];
        if (!BINARY[name] && !['&&', '||', '??'].includes(name)) throw new LogicError('op', `未知复合赋值 ${name}`);
        visitPattern(target);
        expr(value);
        return;
      }
      case 'inc':
        visitPattern((arg as LogicNode[])[0]!);
        return;
      case 'del':
        use.mutates = true;
        asList(arg).forEach(expr);
        return;
      case 'do':
        stmts(arg);
        return;
      default:
        asList(arg).forEach(expr);
    }
  };
  const stmts = (nodes: LogicNode): void => {
    (Array.isArray(nodes) ? nodes : [nodes]).forEach(stmt);
  };
  const statementBody = (node: LogicNode): void => {
    if (node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) throw new LogicError('op', '语句位置出现了数组');
    const keys = Object.keys(node);
    if (keys.length !== 1) throw new LogicError('op', `语句只能有一个名字：${keys.join(',')}`);
    const op = keys[0]!;
    const arg = node[op]!;
    if (!STMT_OPS.has(op)) {
      expr(node);
      return;
    }
    switch (op) {
      case 'let': {
        const [, pattern, value] = arg as [string, LogicNode, LogicNode | undefined];
        visitPattern(pattern);
        if (value !== undefined) expr(value);
        return;
      }
      case 'when':
        for (const [condition, body] of arg as [LogicNode, LogicNode][]) {
          expr(condition);
          stmts(body);
        }
        return;
      case 'each': {
        const [, , pattern, source, body] = arg as [string, string | null, LogicNode, LogicNode, LogicNode];
        visitPattern(pattern);
        expr(source);
        stmts(body);
        return;
      }
      case 'loop': {
        const loop = arg as { init?: LogicNode; test?: LogicNode; step?: LogicNode; body: LogicNode };
        if (loop.init) stmts(loop.init);
        if (loop.test !== undefined) expr(loop.test);
        if (loop.step !== undefined) expr(loop.step);
        stmts(loop.body);
        return;
      }
      case 'switch': {
        const [subject, cases] = arg as [LogicNode, [LogicNode, LogicNode[]][]];
        expr(subject);
        for (const [condition, body] of cases) {
          expr(condition);
          stmts(body);
        }
        return;
      }
      case 'try': {
        const [body, param, handler, finalizer] = arg as LogicNode[];
        stmts(body!);
        if (param) visitPattern(param);
        if (handler) stmts(handler);
        if (finalizer) stmts(finalizer);
        return;
      }
      case 'block':
        stmts(arg);
        return;
      case 'break':
      case 'continue':
        return;
      default:
        expr(arg);
    }
  };
  if (asTemplate) stmts(root);
  else expr(root);
  stack.reverse();
  while (stack.length) {
    const [visit, node] = stack.pop()!;
    const start = stack.length;
    visit(node);
    // Push children in source order, then reverse just this sibling group for DFS.
    for (let left = start, right = stack.length - 1; left < right; left++, right--) {
      [stack[left], stack[right]] = [stack[right]!, stack[left]!];
    }
  }
  return use;
}
