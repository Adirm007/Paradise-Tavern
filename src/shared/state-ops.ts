/**
 * State operations: one normalized form for every way a card, a save file or the agent can say
 * "this value changed", plus a safe applier. Guard rules live in core/state.ts; this file only parses.
 */
import { formatPath, getOwn, isForbiddenKey, isPlainObject, parsePath, readPath, type Json } from './logic';
import { equalJson, parseLiteral, parseLooseJson, parseTree, toJson } from './values';

export type StateOp =
  | { op: 'set'; path: string[]; value: Json; why?: string }
  | { op: 'inc'; path: string[]; value: number; why?: string }
  | { op: 'insert'; path: string[]; key: string | number | null; value: Json; why?: string }
  | { op: 'remove'; path: string[]; why?: string }
  | { op: 'pull'; path: string[]; value: Json; why?: string }
  | { op: 'move'; path: string[]; from: string[]; why?: string };

export interface OpError {
  source: string;
  message: string;
}

export interface ParsedOps {
  ops: StateOp[];
  errors: OpError[];
}

// ---------------------------------------------------------------------------------------------
// Applying

export class StateOpError extends Error {}

function locate(root: Json, path: readonly string[], create: boolean): { parent: Record<string, Json> | Json[]; key: string } {
  if (path.length === 0) throw new StateOpError('路径不能为空');
  let node: Json = root;
  for (let index = 0; index < path.length - 1; index += 1) {
    const segment = path[index]!;
    if (isForbiddenKey(segment)) throw new StateOpError(`禁止的字段名：${segment}`);
    let next = readPath(node, [segment]) as Json | undefined;
    if (next === undefined || next === null) {
      if (!create) throw new StateOpError(`路径不存在：${formatPath(path.slice(0, index + 1))}`);
      next = {};
      putKey(node, segment, next, path);
    }
    if (typeof next !== 'object') throw new StateOpError(`${formatPath(path.slice(0, index + 1))} 是${typeof next === 'string' ? '文本' : '数值'}，不能再有下级字段`);
    node = next;
  }
  if (node === null || typeof node !== 'object') throw new StateOpError(`路径不存在：${formatPath(path)}`);
  const key = path[path.length - 1]!;
  if (isForbiddenKey(key)) throw new StateOpError(`禁止的字段名：${key}`);
  return { parent: node, key };
}

function arrayIndex(list: Json[], key: string, forInsert: boolean): number {
  if (key === '-' || key === '$') return forInsert ? list.length : list.length - 1;
  if (!/^-?\d+$/.test(key)) throw new StateOpError(`数组下标无效：${key}`);
  const value = Number(key);
  const index = value < 0 ? list.length + value : value;
  if (index < 0 || index > list.length || (!forInsert && index >= list.length)) throw new StateOpError(`数组下标越界：${key}（长度 ${list.length}）`);
  return index;
}

function putKey(node: Json, key: string, value: Json, path: readonly string[]): void {
  if (Array.isArray(node)) {
    const index = arrayIndex(node, key, true);
    if (index === node.length) node.push(value);
    else node[index] = value;
  } else if (isPlainObject(node)) (node as Record<string, Json>)[key] = value;
  else throw new StateOpError(`路径不存在：${formatPath(path)}`);
}

export interface ApplyOptions {
  /** Create missing parents. Rule-following callers keep this off so typos surface. */
  create?: boolean;
}

/** Applies one op in place. Throws StateOpError with a player-readable reason when it cannot. */
export function applyOp(root: Record<string, Json>, op: StateOp, options: ApplyOptions = {}): void {
  const create = options.create ?? false;
  switch (op.op) {
    case 'set': {
      if (op.path.length === 0) {
        if (!isPlainObject(op.value)) throw new StateOpError('根状态只能整体替换为对象');
        for (const key of Object.keys(root)) delete root[key];
        Object.assign(root, structuredClone(op.value));
        return;
      }
      const { parent, key } = locate(root, op.path, create);
      putKey(parent, key, structuredClone(op.value), op.path);
      return;
    }
    case 'inc': {
      const { parent, key } = locate(root, op.path, create);
      const current = getOwn(parent, Array.isArray(parent) ? String(arrayIndex(parent, key, false)) : key);
      const base = current === undefined || current === null ? 0 : typeof current === 'number' ? current : Number(current);
      if (!Number.isFinite(base)) throw new StateOpError(`${formatPath(op.path)} 不是数值，不能加减`);
      putKey(parent, key, Number((base + op.value).toPrecision(12)), op.path);
      return;
    }
    case 'insert': {
      const target = readPath(root, op.path) as Json | undefined;
      if (Array.isArray(target)) {
        if (op.key === null || op.key === '-') target.push(structuredClone(op.value));
        else target.splice(arrayIndex(target, String(op.key), true), 0, structuredClone(op.value));
        return;
      }
      if (isPlainObject(target)) {
        if (op.key === null) {
          if (!isPlainObject(op.value)) throw new StateOpError(`${formatPath(op.path)} 是对象，追加时要给出键名`);
          Object.assign(target, structuredClone(op.value));
        } else {
          if (isForbiddenKey(String(op.key))) throw new StateOpError(`禁止的字段名：${op.key}`);
          (target as Record<string, Json>)[String(op.key)] = structuredClone(op.value);
        }
        return;
      }
      if (target === undefined || target === null) {
        const { parent, key } = locate(root, op.path, create);
        putKey(parent, key, op.key === null || op.key === '-' || typeof op.key === 'number' ? [structuredClone(op.value)] : { [op.key]: structuredClone(op.value) }, op.path);
        return;
      }
      throw new StateOpError(`${formatPath(op.path)} 不是列表或对象，不能追加`);
    }
    case 'remove': {
      const { parent, key } = locate(root, op.path, false);
      if (Array.isArray(parent)) {
        parent.splice(arrayIndex(parent, key, false), 1);
        return;
      }
      if (!Object.prototype.hasOwnProperty.call(parent, key)) throw new StateOpError(`要删除的字段不存在：${formatPath(op.path)}`);
      delete parent[key];
      return;
    }
    case 'pull': {
      const target = readPath(root, op.path) as Json | undefined;
      if (Array.isArray(target)) {
        const index = target.findIndex((item) => equalJson(item, op.value));
        if (index < 0) throw new StateOpError(`${formatPath(op.path)} 里没有要移除的值`);
        target.splice(index, 1);
        return;
      }
      if (isPlainObject(target) && Object.prototype.hasOwnProperty.call(target, String(op.value))) {
        delete (target as Record<string, Json>)[String(op.value)];
        return;
      }
      throw new StateOpError(`${formatPath(op.path)} 里没有要移除的值`);
    }
    case 'move': {
      const value = readPath(root, op.from) as Json | undefined;
      if (value === undefined) throw new StateOpError(`要移动的字段不存在：${formatPath(op.from)}`);
      applyOp(root, { op: 'remove', path: op.from }, options);
      applyOp(root, { op: 'set', path: op.path, value }, { create: true });
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Agent-facing input: JSON-Patch style objects or compact lines

const OPERATIONS: Record<string, StateOp['op'] | 'add'> = {
  set: 'set', replace: 'set', assign: 'set', add: 'add', insert: 'insert', push: 'insert', append: 'insert', delta: 'inc', inc: 'inc', increment: 'inc', bump: 'inc',
  remove: 'remove', delete: 'remove', del: 'remove', unset: 'remove', pull: 'pull', move: 'move',
};

function fromPatchObject(item: Record<string, unknown>): StateOp {
  const name = String(item.op ?? item.operation ?? '').toLowerCase();
  const kind = OPERATIONS[name];
  if (!kind) throw new StateOpError(`未知操作 "${name || '（空）'}"，可用 set/inc/insert/remove/pull/move`);
  const path = parsePath((item.path ?? item.key ?? '') as string);
  const why = typeof item.why === 'string' ? item.why : typeof item.reason === 'string' ? item.reason : undefined;
  const extra = why ? { why } : {};
  const last = path[path.length - 1];
  if (kind === 'move') return { op: 'move', from: parsePath((item.from ?? item.path) as string), path: parsePath((item.to ?? item.path) as string), ...extra };
  if (kind === 'remove') return { op: 'remove', path, ...extra };
  if (kind === 'inc') {
    const value = Number(item.value ?? item.delta ?? item.by);
    if (!Number.isFinite(value)) throw new StateOpError(`${formatPath(path)} 的增量不是数值`);
    return { op: 'inc', path, value, ...extra };
  }
  if (!('value' in item)) throw new StateOpError(`${name} ${formatPath(path)} 缺少 value`);
  const value = toJson(item.value);
  if (kind === 'pull') return { op: 'pull', path, value, ...extra };
  if (kind === 'set') return { op: 'set', path, value, ...extra };
  // JSON-Patch `add`/`insert`: "/list/-" appends, "/list/0" inserts, "/object/key" sets the member.
  if (last === '-' || (kind === 'insert' && name !== 'insert')) return { op: 'insert', path: last === '-' ? path.slice(0, -1) : path, key: null, value, ...extra };
  if (last !== undefined && /^\d+$/.test(last)) return { op: 'insert', path: path.slice(0, -1), key: Number(last), value, ...extra };
  return { op: 'set', path, value, ...extra };
}

const LINE = /^(?<path>.+?)\s*(?<op>\+=|-=|<<|:=|=)\s*(?<value>[\s\S]*)$/;
/** A patch said as a line, `replace /世界/地点 {…}`: the way many cards word their own rules. A name with blanks in it needs a value that is plainly one. */
const SPOKEN = [/^(replace|set|insert|add|append|delta|inc|increment)\s*[:：]?\s+(\/.+?)(?:\s*[:：=]\s*|\s+)(\{[\s\S]*\}|\[[\s\S]*\]|"(?:[^"\\]|\\.)*"|[-+]?\d+(?:\.\d+)?|true|false|null)$/i, /^(replace|set|insert|add|append|delta|inc|increment)\s*[:：]?\s+([\p{L}_$/][^\s=:：]*)(?:\s*[:：=]\s*|\s+)(\S[\s\S]*)$/iu];
const SPOKEN_MOVE = /^move\s*[:：]?\s+(\S+)(?:\s*(?:->|→)\s*|\s+(?:to\s+|到\s*)?)(\S+)$/i;

export function parseStateLine(line: string): StateOp {
  let text = line.trim().replace(/;$/, '').trim();
  let why: string | undefined;
  const comment = /\s(?:\/\/|#)\s*([^"'{}[\]]+)$/.exec(text);
  if (comment) {
    why = comment[1]!.trim();
    text = text.slice(0, comment.index).trim();
  }
  const extra = why ? { why } : {};
  const spoken = SPOKEN[0]!.exec(text) ?? SPOKEN[1]!.exec(text);
  if (spoken) return { ...fromPatchObject({ op: spoken[1], path: spoken[2], value: parseLiteral(spoken[3]!) }), ...extra };
  const carried = SPOKEN_MOVE.exec(text);
  if (carried) return { op: 'move', from: parsePath(carried[1]!), path: parsePath(carried[2]!), ...extra };
  const removal = /^(?:del|delete|remove|删除|移除)\s+(.+)$/i.exec(text);
  if (removal) return { op: 'remove', path: parsePath(removal[1]!.trim()), ...extra };
  const move = /^(.+?)\s*->\s*(.+)$/.exec(text);
  if (move && !text.includes('=')) return { op: 'move', from: parsePath(move[1]!.trim()), path: parsePath(move[2]!.trim()), ...extra };
  const match = LINE.exec(text);
  if (!match?.groups) throw new StateOpError(`看不懂的状态行：${line.slice(0, 80)}`);
  const path = parsePath(match.groups.path!.trim());
  const value = parseLiteral(match.groups.value!);
  switch (match.groups.op) {
    case '+=': return typeof value === 'number' ? { op: 'inc', path, value, ...extra } : { op: 'insert', path, key: null, value, ...extra };
    case '-=': return typeof value === 'number' ? { op: 'inc', path, value: -value, ...extra } : { op: 'pull', path, value, ...extra };
    case '<<': return { op: 'insert', path, key: null, value, ...extra };
    default: return { op: 'set', path, value, ...extra };
  }
}

/** Inverse of parseStateLine: the compact form the agent reads and writes. */
export function formatOp(op: StateOp): string {
  const literal = (value: Json) => JSON.stringify(value);
  const why = op.why ? `  // ${op.why}` : '';
  const path = formatPath(op.path);
  if (op.op === 'set') return `${path} = ${literal(op.value)}${why}`;
  if (op.op === 'inc') return `${path} ${op.value < 0 ? '-=' : '+='} ${Math.abs(op.value)}${why}`;
  if (op.op === 'insert') return op.key === null || op.key === '-' ? `${path} << ${literal(op.value)}${why}` : `${formatPath([...op.path, String(op.key)])} = ${literal(op.value)}${why}`;
  if (op.op === 'pull') return `${path} -= ${literal(op.value)}${why}`;
  if (op.op === 'move') return `${formatPath(op.from)} -> ${path}${why}`;
  return `del ${path}${why}`;
}

export function parseStateInput(input: unknown): ParsedOps {
  const ops: StateOp[] = [];
  const errors: OpError[] = [];
  const take = (item: unknown): void => {
    try {
      if (typeof item === 'string') {
        const text = item.trim();
        if (!text) return;
        if (/^[[{]/.test(text)) {
          const parsed = parseLooseJson(text);
          if (parsed !== undefined) {
            take(parsed);
            return;
          }
        }
        if (text.includes('\n')) {
          text.split(/\r?\n/).forEach(take);
          return;
        }
        ops.push(parseStateLine(text));
      } else if (Array.isArray(item)) item.forEach(take);
      else if (isPlainObject(item)) {
        if ('op' in item || 'operation' in item) ops.push(fromPatchObject(item));
        else for (const [path, value] of Object.entries(item)) ops.push({ op: 'set', path: parsePath(path), value: toJson(value) });
      } else if (item !== null && item !== undefined) throw new StateOpError('状态更新只接受文本行或操作对象');
    } catch (error) {
      errors.push({ source: typeof item === 'string' ? item.slice(0, 160) : JSON.stringify(item).slice(0, 160), message: (error as Error).message });
    }
  };
  take(input);
  return { ops, errors };
}

// ---------------------------------------------------------------------------------------------
// Protocol dialects found inside messages

const UPDATE_TAGS = 'UpdateVariable|VariableUpdate|UpdateVariables|变量更新|update';
/** From an opening to its own closing: an opening that is only talked about must not swallow the block that follows it. */
const UPDATE_BLOCK = new RegExp(`<(${UPDATE_TAGS})>((?:(?!<\\1>)[\\s\\S])*?)(</\\1>|$)`, 'gi');
/** What follows an opening that was really meant as one: more markup, a call, data, a comment, or a cut-off reply. */
const MEANT = /^\s*(?:$|<|_\.|[[{]|\/\/)/;
const THINKING = /<(think|thinking|reasoning|analysis|thought)>[\s\S]*?<\/\1>/gi;
export const INITVAR_BLOCK = /<(initvar)>(?:\s*```[^\n]*)?([\s\S]*?)(?:```\s*)?<\/\1>/gi;

export interface MessageProtocol {
  /** Replaces the whole tree (opening messages); inline metadata is already taken out. */
  init: Record<string, Json> | null;
  /** The same tree as it was written, metadata included. */
  declared: Record<string, Json> | null;
  ops: StateOp[];
  errors: OpError[];
  dialects: Set<'mvu' | 'jsonpatch' | 'plot-log' | 'state' | 'macro' | 'slash'>;
  /** Message with every protocol block removed. */
  text: string;
}

function balancedCall(source: string, open: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let index = open; index < source.length; index += 1) {
    const ch = source[index]!;
    if (quote) {
      if (ch === '\\') index += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') quote = ch;
    else if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

export function splitArguments(source: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let index = 0; index < source.length; index += 1) {
    const ch = source[index]!;
    if (quote) {
      if (ch === '\\') index += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') quote = ch;
    else if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') depth -= 1;
    else if (ch === ',' && depth === 0) {
      out.push(source.slice(start, index).trim());
      start = index + 1;
    }
  }
  const tail = source.slice(start).trim();
  if (tail || out.length) out.push(tail);
  return out;
}

/** `_.set('path', old, new);//why` and friends. */
export function parseCallCommands(source: string): ParsedOps {
  const ops: StateOp[] = [];
  const errors: OpError[] = [];
  const pattern = /_\.(set|insert|assign|remove|unset|delete|add|move)\s*\(/g;
  for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
    const open = match.index + match[0].length - 1;
    const close = balancedCall(source, open);
    if (close < 0) {
      errors.push({ source: source.slice(match.index, match.index + 160), message: '指令括号不完整' });
      break;
    }
    pattern.lastIndex = close + 1;
    const rest = source.slice(close + 1);
    const tail = /^\s*;(?:[ \t]*\/\/([^\n]*))?/.exec(rest);
    if (!tail) {
      errors.push({ source: source.slice(match.index, close + 1).slice(0, 160), message: '指令缺少结尾分号，原框架不会执行' });
      continue;
    }
    const why = tail[1]?.trim();
    const extra = why ? { why } : {};
    const args = splitArguments(source.slice(open + 1, close));
    const pathOf = (raw: string): string[] => {
      const literal = parseLiteral(raw);
      const path = parsePath(typeof literal === 'string' ? literal : String(literal ?? ''));
      return path[0] === 'stat_data' ? path.slice(1) : path;
    };
    try {
      const path = pathOf(args[0] ?? '');
      switch (match[1]) {
        case 'set':
          if (args.length < 2) throw new StateOpError('set 缺少新值');
          ops.push({ op: 'set', path, value: parseLiteral(args[args.length - 1]!), ...extra });
          break;
        case 'add': {
          const value = parseLiteral(args[1] ?? '1');
          if (typeof value === 'number') ops.push({ op: 'inc', path, value, ...extra });
          else throw new StateOpError('add 的增量不是数值');
          break;
        }
        case 'insert':
        case 'assign':
          if (args.length < 2) throw new StateOpError('insert 缺少值');
          if (args.length === 2) ops.push({ op: 'insert', path, key: null, value: parseLiteral(args[1]!), ...extra });
          else {
            const key = parseLiteral(args[1]!);
            ops.push({ op: 'insert', path, key: typeof key === 'number' ? key : String(key), value: parseLiteral(args[2]!), ...extra });
          }
          break;
        case 'move':
          ops.push({ op: 'move', from: path, path: pathOf(args[1] ?? ''), ...extra });
          break;
        default:
          if (args.length < 2) ops.push({ op: 'remove', path, ...extra });
          else {
            const key = parseLiteral(args[1]!);
            ops.push(typeof key === 'number' ? { op: 'remove', path: [...path, String(key)], ...extra } : { op: 'pull', path, value: key, ...extra });
          }
      }
    } catch (error) {
      errors.push({ source: source.slice(match.index, close + 1).slice(0, 160), message: (error as Error).message });
    }
  }
  return { ops, errors };
}

function patchArray(source: string): ParsedOps {
  let body = source.trim();
  let parsed = parseLooseJson(body);
  if (parsed === undefined) {
    // Truncated replies: keep every complete object.
    body = body.replace(/^[^[]*\[/, '[');
    const objects: Json[] = [];
    let index = body.indexOf('{');
    while (index >= 0) {
      const end = balancedCall(body, index);
      if (end < 0) break;
      const item = parseLooseJson(body.slice(index, end + 1));
      if (item !== undefined) objects.push(item);
      index = body.indexOf('{', end + 1);
    }
    if (objects.length === 0) return { ops: [], errors: [{ source: source.slice(0, 160), message: 'JSON 补丁无法解析' }] };
    parsed = objects;
  }
  const list = Array.isArray(parsed) ? parsed : [parsed];
  const result: ParsedOps = { ops: [], errors: [] };
  for (const item of list) {
    const one = parseStateInput(item);
    result.ops.push(...one.ops.map(dropRootAlias));
    result.errors.push(...one.errors);
  }
  return result;
}

function dropRootAlias(op: StateOp): StateOp {
  const strip = (path: string[]) => (path[0] === 'stat_data' ? path.slice(1) : path);
  return op.op === 'move' ? { ...op, path: strip(op.path), from: strip(op.from) } : { ...op, path: strip(op.path) };
}

const PLOT_LOG = /<plot-log\b[^>]*>((?:(?!<plot-log\b)[\s\S])*?)<\/plot-log>/gi;
const PLOT_OPS: [RegExp, 'set' | 'push' | 'bump' | 'del'][] = [
  [/^(?:set|记下|記下|记录|記錄|录入|錄入|record)$/i, 'set'],
  [/^(?:push|添入|增录|增錄|追加|append)$/i, 'push'],
  [/^(?:bump|推移|变更|變更|调整|調整|adjust)$/i, 'bump'],
  [/^(?:del|遗忘|遺忘|抹去|删除|刪除|erase)$/i, 'del'],
];
const plotOp = (name: string) => PLOT_OPS.find(([pattern]) => pattern.test(name.trim()))?.[1] ?? null;
const cleanKey = (raw: string) => raw.replace(/\$\S+\s*/g, '').trim();

/** First-generation log blocks: `[set]` / `[push]` / `[bump]` / `[del]` sections holding YAML, or one JSON/TOML object. */
export function parsePlotLog(source: string): ParsedOps {
  const ops: StateOp[] = [];
  const errors: OpError[] = [];
  const walk = (kind: 'set' | 'push' | 'bump' | 'del', node: Json, path: string[]): void => {
    if (kind === 'del') {
      if (Array.isArray(node)) node.forEach((item) => (item !== null && typeof item === 'object' ? walk(kind, item, path) : ops.push({ op: 'remove', path: [...path, ...parsePath(cleanKey(String(item)))] })));
      else if (isPlainObject(node)) Object.entries(node).forEach(([key, value]) => walk(kind, value as Json, [...path, ...parsePath(cleanKey(key))]));
      else if (node !== null && String(node).trim()) ops.push({ op: 'remove', path: [...path, ...parsePath(cleanKey(String(node)))] });
      else if (path.length) ops.push({ op: 'remove', path });
      return;
    }
    if (isPlainObject(node) && !(kind === 'set' && Object.keys(node).length === 0)) {
      Object.entries(node).forEach(([key, value]) => {
        const next = cleanKey(key);
        walk(kind, value as Json, next ? [...path, ...parsePath(next)] : path);
      });
      return;
    }
    if (path.length === 0) return;
    if (kind === 'set') ops.push({ op: 'set', path, value: node });
    else if (kind === 'push') (Array.isArray(node) ? node : [node]).forEach((value) => ops.push({ op: 'insert', path, key: null, value }));
    else {
      const value = Number(String(node).replace(/^\+/, ''));
      if (Number.isFinite(value)) ops.push({ op: 'inc', path, value });
      else errors.push({ source: `${formatPath(path)}: ${String(node)}`.slice(0, 160), message: '增量不是数值' });
    }
  };
  const structured = parseLooseJson(source);
  const sections: [string, Json][] = [];
  if (isPlainObject(structured)) sections.push(...(Object.entries(structured) as [string, Json][]));
  else {
    const heading = /^[ \t]*\[([^\]\n]+)\][ \t]*$/gm;
    const marks = [...source.matchAll(heading)].filter((match) => plotOp(match[1]!));
    marks.forEach((match, index) => {
      const body = source.slice(match.index + match[0].length, marks[index + 1]?.index ?? source.length).trim();
      if (!body) return;
      const kind = plotOp(match[1]!)!;
      const list = kind === 'del' && !/:/.test(body) ? (body.split(/\r?\n/).map((line) => line.replace(/^\s*-\s*/, '').trim()).filter(Boolean) as Json) : undefined;
      const tree = list ?? parseTree(body.replace(/^(\s*)(\$[^\s:]+\s+)+/gm, '$1'))?.value;
      if (tree === undefined) errors.push({ source: body.slice(0, 160), message: '日志段落无法解析' });
      else sections.push([match[1]!, tree]);
    });
  }
  for (const [name, body] of sections) {
    const kind = plotOp(name);
    if (kind) walk(kind, body, []);
  }
  return { ops, errors };
}

const STATE_BLOCK = /<state\b[^>]*>((?:(?!<state\b)[\s\S])*?)<\/state>/gi;

/** Second-generation `<state>` blocks. Schema and guard lines are returned separately for the compiler. */
export function parseStateBlock(source: string): ParsedOps & { directives: { path: string[]; tokens: string[] }[]; schemas: { path: string[]; sample: Json }[] } {
  const ops: StateOp[] = [];
  const errors: OpError[] = [];
  const directives: { path: string[]; tokens: string[] }[] = [];
  const schemas: { path: string[]; sample: Json }[] = [];
  const json = /^\s*[[{]/.test(source) ? parseLooseJson(source) : undefined;
  if (json !== undefined) {
    const list = isPlainObject(json) && Array.isArray(json.ops) ? json.ops : json;
    const parsed = parseStateInput(list);
    return { ...parsed, directives, schemas };
  }
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const indentOf = (line: string) => line.length - line.trimStart().length;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (!line.trim() || /^\s*(?:#|\/\/)/.test(line)) continue;
    const indent = indentOf(line);
    const block: string[] = [];
    while (index + 1 < lines.length && (!lines[index + 1]!.trim() || indentOf(lines[index + 1]!) > indent)) {
      index += 1;
      block.push(lines[index]!);
    }
    const text = line.trim();
    const schema = /^\$schema\s+(.+?):?$/.exec(text);
    if (schema) {
      const sample = parseTree(block.join('\n'))?.value;
      if (sample) schemas.push({ path: parsePath(schema[1]!.replace(/:$/, '').trim()), sample });
      else errors.push({ source: text, message: '结构样例无法解析' });
      continue;
    }
    if (text.startsWith('$')) {
      const tokens = text.split(/\s+/);
      const path = tokens.filter((token) => !token.startsWith('$')).join(' ').replace(/:$/, '');
      if (path) directives.push({ path: parsePath(path), tokens: tokens.filter((token) => token.startsWith('$')) });
      if (!/:\s*\S/.test(path)) continue;
    }
    const pair = splitPair(text.replace(/^(?:\$\S+\s+)+/, ''));
    if (!pair) {
      errors.push({ source: text.slice(0, 160), message: '看不懂的状态行' });
      continue;
    }
    const path = parsePath(pair.key);
    if (block.some((item) => item.trim())) {
      const value = parseTree(`v:\n${block.join('\n')}`)?.value.v;
      if (value === undefined) errors.push({ source: text.slice(0, 160), message: '缩进内容无法解析' });
      else ops.push({ op: 'set', path, value });
      continue;
    }
    const raw = pair.value;
    if (raw === 'null') ops.push({ op: 'remove', path });
    else if (/^\(\s*-?\d+(?:\.\d+)?\s*\)$/.test(raw)) ops.push({ op: 'set', path, value: Number(raw.slice(1, -1)) });
    else if (/^[+-]\d+(?:\.\d+)?$/.test(raw)) ops.push({ op: 'inc', path, value: Number(raw) });
    else if (/^\+\s*\[/.test(raw)) {
      const list = parseLiteral(raw.slice(1));
      (Array.isArray(list) ? list : [list]).forEach((value) => ops.push({ op: 'insert', path, key: null, value }));
    } else if (/^\+\s*["'{]/.test(raw)) ops.push({ op: 'insert', path, key: null, value: parseLiteral(raw.slice(1)) });
    else if (/^-\s*["'[]/.test(raw)) {
      const list = parseLiteral(raw.slice(1));
      (Array.isArray(list) ? list : [list]).forEach((value) => ops.push({ op: 'pull', path, value }));
    } else ops.push({ op: 'set', path, value: parseLiteral(raw) });
  }
  return { ops, errors, directives, schemas };
}

function splitPair(text: string): { key: string; value: string } | null {
  let quote: string | null = null;
  let depth = 0;
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index]!;
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '[') depth += 1;
    else if (ch === ']') depth -= 1;
    else if ((ch === ':' || ch === '：') && depth === 0) return { key: text.slice(0, index).trim(), value: text.slice(index + 1).trim() };
  }
  return null;
}

/** Native variable macros and slash commands that write chat variables. */
export function parseNativeWrites(source: string): { ops: StateOp[]; globals: StateOp[]; text: string } {
  const ops: StateOp[] = [];
  const globals: StateOp[] = [];
  let text = source.replace(/\{\{(set|add|inc|dec)(global)?var::([^:}]+)(?:::([\s\S]*?))?\}\}/gi, (_all, verb: string, isGlobal: string | undefined, name: string, value: string | undefined) => {
    const path = parsePath(name.trim());
    const list = isGlobal ? globals : ops;
    const kind = verb.toLowerCase();
    if (kind === 'set') list.push({ op: 'set', path, value: nativeValue(value ?? '') });
    else {
      const delta = kind === 'inc' ? 1 : kind === 'dec' ? -1 : Number(value);
      if (Number.isFinite(delta)) list.push({ op: 'inc', path, value: delta });
      else list.push({ op: 'insert', path, key: null, value: nativeValue(value ?? '') });
    }
    return '';
  });
  text = text.replace(/^[ \t]*\/(set|add|flush)(global|chat)?var\s+(?:key=)?("[^"]+"|\S+)[ \t]*([^\n|]*)\|?[ \t]*$/gim, (all, verb: string, scope: string | undefined, name: string, value: string) => {
    const path = parsePath(name.replace(/^"|"$/g, ''));
    const list = scope?.toLowerCase() === 'global' ? globals : ops;
    if (verb.toLowerCase() === 'flush') list.push({ op: 'remove', path });
    else if (!value.trim()) return all;
    else if (verb.toLowerCase() === 'set') list.push({ op: 'set', path, value: nativeValue(value.trim()) });
    else if (Number.isFinite(Number(value))) list.push({ op: 'inc', path, value: Number(value) });
    return '';
  });
  return { ops, globals, text };
}

/** Native variables are text, but numerals behave as numbers everywhere they are used. */
export function nativeValue(raw: string): Json {
  const text = raw.trim();
  if (/^-?\d+(?:\.\d+)?$/.test(text) && String(Number(text)) === text) return Number(text);
  if (/^[[{]/.test(text)) {
    const parsed = parseLooseJson(text);
    if (parsed !== undefined) return parsed;
  }
  return text;
}

/** Drops the framework's inline notes about what may grow or be deleted; they describe the tree and are not part of it. */
function stripMeta(node: Json): Json {
  if (Array.isArray(node)) return node.filter((item, index) => item !== '$__META_EXTENSIBLE__$' && !(index === 0 && isPlainObject(item) && (item as Record<string, Json>).$arrayMeta === true)).map(stripMeta);
  return isPlainObject(node) ? Object.fromEntries(Object.entries(node as Record<string, Json>).filter(([key]) => key !== '$meta').map(([key, value]) => [key, stripMeta(value)])) : node;
}

/** Update blocks of one message. */
function updateBlocks(text: string): { from: number; to: number; body: string }[] {
  const out: { from: number; to: number; body: string }[] = [];
  UPDATE_BLOCK.lastIndex = 0;
  for (let match = UPDATE_BLOCK.exec(text); match; match = UPDATE_BLOCK.exec(text)) {
    const [all, name, body, closing] = match as unknown as [string, string, string, string];
    if (!closing && !MEANT.test(body)) { UPDATE_BLOCK.lastIndex = match.index + name.length + 2; continue; }
    out.push({ from: match.index, to: match.index + all.length, body });
  }
  return out;
}

/** Reads every variable protocol embedded in one message and returns the prose without it. */
export function readMessageProtocol(message: string): MessageProtocol {
  const out: MessageProtocol = { init: null, declared: null, ops: [], errors: [], dialects: new Set(), text: message };
  const visible = message.replace(THINKING, (block) => ' '.repeat(block.length));
  const add = (parsed: ParsedOps, dialect: 'mvu' | 'jsonpatch' | 'plot-log' | 'state') => {
    if (parsed.ops.length === 0 && parsed.errors.length === 0) return;
    out.ops.push(...parsed.ops);
    out.errors.push(...parsed.errors);
    out.dialects.add(dialect);
  };
  for (const match of visible.matchAll(INITVAR_BLOCK)) {
    const tree = parseTree(match[2]!);
    const root = tree?.value as Record<string, Json> | undefined;
    if (root) out.declared = { ...(Object.keys(root).length === 1 && isPlainObject(root.stat_data) ? (root.stat_data as Record<string, Json>) : root) };
    else out.errors.push({ source: match[2]!.trim().slice(0, 160), message: '初始变量块无法解析' });
    out.dialects.add('mvu');
  }
  if (out.declared) out.init = stripMeta(out.declared) as Record<string, Json>;
  const withoutInit = visible.replace(INITVAR_BLOCK, '');
  let sawBlock = false;
  for (const { body } of updateBlocks(withoutInit)) {
    sawBlock = true;
    const patches = [...body.matchAll(/<(json_?patch)>([\s\S]*?)(?:<\/\1>|$)/gi)];
    if (patches.length) patches.forEach((patch) => add(patchArray(patch[2]!), 'jsonpatch'));
    else add(parseCallCommands(body), 'mvu');
  }
  if (!sawBlock) add(parseCallCommands(withoutInit), 'mvu');
  for (const match of withoutInit.matchAll(PLOT_LOG)) add(parsePlotLog(match[1]!), 'plot-log');
  for (const match of withoutInit.matchAll(STATE_BLOCK)) {
    const parsed = parseStateBlock(match[1]!);
    if (parsed.ops.length) add(parsed, 'state');
  }
  const native = parseNativeWrites(withoutInit);
  if (native.ops.length) {
    out.ops.push(...native.ops);
    out.dialects.add('macro');
  }
  out.text = stripProtocol(message);
  return out;
}

/**
 * The update block a single-reply host would have found in this message. Card scripts and panels still look for
 * it in the message text, so it is rebuilt from what was actually submitted.
 */
export function echoProtocol(ops: StateOp[]): string {
  const pointer = (path: string[]) => `/${path.map((part) => part.replace(/~/g, '~0').replace(/\//g, '~1')).join('/')}`;
  const list = ops.map((op) => {
    switch (op.op) {
      case 'set': return { op: 'replace', path: pointer(op.path), value: op.value };
      case 'inc': return { op: 'delta', path: pointer(op.path), value: op.value };
      case 'insert': return { op: 'insert', path: pointer([...op.path, op.key === null ? '-' : String(op.key)]), value: op.value };
      case 'move': return { op: 'move', from: pointer(op.from), to: pointer(op.path) };
      case 'pull': return { op: 'remove', path: pointer(op.path), value: op.value };
      default: return { op: 'remove', path: pointer(op.path) };
    }
  });
  return `<UpdateVariable>\n<JSONPatch>\n${list.length ? `[\n${list.map((item) => `  ${JSON.stringify(item)}`).join(',\n')}\n]` : '[]'}\n</JSONPatch>\n</UpdateVariable>`;
}

export function stripProtocol(message: string): string {
  const started = message.replace(INITVAR_BLOCK, '');
  const updates = updateBlocks(started);
  return parseNativeWrites(
    [...updates.map((block, index) => started.slice(updates[index - 1]?.to ?? 0, block.from)), started.slice(updates.at(-1)?.to ?? 0)].join('')
      .replace(PLOT_LOG, '')
      .replace(STATE_BLOCK, '')
      .replace(/^[ \t]*_\.(?:set|insert|assign|remove|unset|delete|add|move)\s*\([^\n]*\);?[^\n]*$/gm, ''),
  ).text.replace(/\n{3,}/g, '\n\n').trim();
}
