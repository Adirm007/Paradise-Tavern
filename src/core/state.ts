/** Guards between "someone wants this value changed" and the state tree, plus the views the agent and UI read. */
import { formatPath, hasPath, isPlainObject, readPath, type Json } from '../shared/logic';
import type { FieldRule, SchemaFile, StateFile, StateAddress, StateStores } from '../shared/pack';
import { applyOp, formatOp, type StateOp } from '../shared/state-ops';
import { equalJson } from '../shared/values';

export type Tree = Record<string, Json>;
export type StoreRef = Pick<StateAddress, 'system' | 'scope'>;
export type ScopedOp = StateOp & Partial<StoreRef> & { fromSystem?: string; fromScope?: string };
export const sameStore = (a: StoreRef, b: StoreRef) => a.system === b.system && a.scope === b.scope;
export const flatStore: StoreRef = { system: '', scope: '' };
export function storeRef(value: Partial<StoreRef>, primary = flatStore): StoreRef {
  const system = value.system ?? primary.system;
  const scope = value.scope ?? (system === primary.system ? primary.scope : system === 'native' ? 'chat' : 'state');
  return { system, scope: system === 'native' && scope === 'local' ? 'chat' : scope };
}
export interface StateSpace { stores: StateStores; primary: StoreRef }

/** Explicit addresses stay literal. Never run user-supplied system/scope names through dotted-path parsers. */
export function storeTree(stores: StateStores, ref: StoreRef, create = false): Tree {
  const { system, scope } = ref;
  if (!Object.hasOwn(stores, system)) {
    if (!create) return {};
    Object.defineProperty(stores, system, { value: {}, configurable: true, enumerable: true, writable: true });
  }
  const scopes = stores[system]!;
  if (!Object.hasOwn(scopes, scope)) {
    if (!create) return {};
    Object.defineProperty(scopes, scope, { value: {}, configurable: true, enumerable: true, writable: true });
  }
  return scopes[scope]!;
}

export function rootOf(tree: Tree, space: StateSpace | undefined, ref: Partial<StoreRef>, create = false): Tree {
  const actual = storeRef(ref, space?.primary);
  if (sameStore(actual, space?.primary ?? flatStore)) return tree;
  if (!space) throw new Error(`变量体系 ${actual.system}/${actual.scope} 缺少状态存储`);
  if (space.primary.system === 'mvu' && actual.system === 'native' && actual.scope === 'chat') {
    if (!isPlainObject(tree.$vars) && create) tree.$vars = {};
    return isPlainObject(tree.$vars) ? tree.$vars as Tree : {};
  }
  return storeTree(space.stores, actual, create);
}

/** Materialize the compatibility view for consumers which only have the script snapshot. */
export function projectPrimary(tree: Tree, space: StateSpace): void {
  const { $vars, ...state } = tree;
  const primary = storeTree(space.stores, space.primary, true);
  const framework = space.primary.system === 'mvu';
  if (primary !== tree) applyOp(primary, { op: 'set', path: [], value: framework ? state : tree });
  if (framework && (isPlainObject($vars) || space.stores.native?.chat)) {
    const chat = storeTree(space.stores, { system: 'native', scope: 'chat' }, true);
    if (chat !== $vars) applyOp(chat, { op: 'set', path: [], value: isPlainObject($vars) ? $vars as Tree : {} });
  }
}
export type Actor = 'agent' | 'user' | 'card' | 'rule';
export interface Change extends Partial<StoreRef> { path: string[]; before: Json | null; after: Json | null; why?: string; by?: Actor }
export interface Rejection { op: string; reason: string }
export interface GuardResult { stores?: StateStores; tree: Tree; changes: Change[]; rejected: Rejection[]; notices: string[]; accepted: ScopedOp[] }

interface TrieNode { rule: FieldRule | null; next: Map<string, TrieNode> }
const node = (): TrieNode => ({ rule: null, next: new Map() });

/** Field rules by path; `*` in a rule stands for one level of any name. */
export class FieldIndex {
  private readonly root = node();
  private readonly leaves: string[][] = [];
  private readonly children = new Map<string, FieldIndex>();
  constructor(fields: FieldRule[], readonly primary: StoreRef = flatStore) {
    const groups = new Map<string, FieldRule[]>();
    for (const rule of fields) {
      const ref = storeRef(rule, primary);
      if (!sameStore(ref, primary)) {
        const key = JSON.stringify(ref);
        const group = groups.get(key) ?? [];
        group.push(rule);
        groups.set(key, group);
        continue;
      }
      let at = this.root;
      for (const part of rule.path) { let next = at.next.get(part); if (!next) { next = node(); at.next.set(part, next); } at = next; }
      at.rule = rule;
      this.leaves.push(rule.path);
    }
    for (const [key, group] of groups) this.children.set(key, new FieldIndex(group, JSON.parse(key)));
  }

  forStore(value: Partial<StoreRef>): FieldIndex {
    const ref = storeRef(value, this.primary);
    if (sameStore(ref, this.primary)) return this;
    const key = JSON.stringify(ref);
    let child = this.children.get(key);
    if (!child) this.children.set(key, child = new FieldIndex([], ref));
    return child;
  }

  private walk(path: readonly string[], at: TrieNode, depth: number): TrieNode | null {
    if (depth === path.length) return at;
    const exact = at.next.get(path[depth]!);
    const found = exact ? this.walk(path, exact, depth + 1) : null;
    if (found) return found;
    const any = at.next.get('*');
    return any ? this.walk(path, any, depth + 1) : null;
  }

  rule(path: readonly string[] | StateAddress, system?: string, scope?: string): FieldRule | null {
    const index = this.forStore('path' in path ? path : { system, scope });
    return index.walk('path' in path ? path.path : path, index.root, 0)?.rule ?? null;
  }
  known(path: readonly string[] | StateAddress, system?: string, scope?: string): boolean {
    const index = this.forStore('path' in path ? path : { system, scope });
    return index.walk('path' in path ? path.path : path, index.root, 0) !== null;
  }

  /** Existing fields that look like a mistyped path. */
  similar(path: readonly string[], limit = 3): string[] {
    const tail = path.at(-1) ?? '';
    const score = (other: string[]) => {
      const last = other.at(-1)!;
      const name = last === tail ? 3 : last.includes(tail) || tail.includes(last) ? 1.5 : 0;
      return name ? name + other.filter((part) => path.includes(part)).length * 0.5 : 0;
    };
    return this.leaves.map((leaf) => ({ leaf, value: score(leaf) })).filter((item) => item.value > 1).sort((a, b) => b.value - a.value).slice(0, limit).map((item) => formatPath(item.leaf));
  }
}

const typeName: Record<FieldRule['type'], string> = { number: '数字', integer: '整数', string: '文字', boolean: '真假', array: '列表', object: '对象', any: '任意' };

function settle(value: Json, rule: FieldRule | null, before: Json | undefined): { value: Json; note?: string; error?: string } {
  if (!rule) {
    if (typeof before === 'number' && typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return { value: Number(value) };
    return { value };
  }
  if (value === null) return rule.nullable || rule.type === 'any' || rule.origin === 'inferred' ? { value } : { value, error: '这一项不能为空' };
  let next = value;
  if (rule.type === 'number' || rule.type === 'integer') {
    const numeric = typeof next === 'number' ? next : typeof next === 'string' && next.trim() !== '' ? Number(next.replace(/[,，\s]/g, '')) : NaN;
    if (!Number.isFinite(numeric)) return rule.origin === 'inferred' && typeof next === 'string' ? { value: next } : { value, error: `需要${typeName[rule.type]}，收到的是 ${JSON.stringify(value)}` };
    next = rule.type === 'integer' ? Math.round(numeric) : numeric;
    const low = typeof rule.min === 'number' && next < rule.min;
    const high = typeof rule.max === 'number' && next > rule.max;
    if (low || high) { const bound = (low ? rule.min : rule.max) as number; return { value: bound, note: `${next} 超出范围 ${rule.min ?? '−∞'}~${rule.max ?? '+∞'}，按 ${bound} 记` }; }
    if (typeof rule.step === 'number' && rule.step > 0 && typeof before === 'number' && Math.abs(next - before) > rule.step) { const capped = before + Math.sign(next - before) * rule.step; return { value: capped, note: `单次变动上限 ${rule.step}，按 ${capped} 记` }; }
  } else if (rule.type === 'boolean') {
    if (typeof next === 'string' && /^(?:true|false|是|否)$/i.test(next.trim())) next = /^(?:true|是)$/i.test(next.trim());
    if (typeof next !== 'boolean') return rule.origin === 'inferred' ? { value: next } : { value, error: '需要 true / false' };
  } else if (rule.type === 'string') {
    if (typeof next === 'number' || typeof next === 'boolean') next = String(next);
    if (typeof next !== 'string' && rule.origin !== 'inferred') return { value, error: '需要文字' };
  } else if (rule.type === 'array' && !Array.isArray(next)) {
    if (rule.origin !== 'inferred') return { value, error: '需要列表；追加一项请写 路径 << 值' };
  } else if (rule.type === 'object' && !isPlainObject(next) && rule.origin !== 'inferred') return { value, error: '需要对象；修改其中一项请写到具体字段' };
  if (rule.values?.length && !rule.values.some((item) => equalJson(item, next))) return { value, error: `只能是 ${rule.values.map((item) => JSON.stringify(item)).join('、')}` };
  return { value: next };
}

export interface GuardOptions { stores?: StateStores; primary?: StoreRef; schema: SchemaFile; index: FieldIndex; notes: Record<string, string>; framework: boolean; actor: Actor }

const ROOT_NAMES = new Set(['stat_data', '当前状态', '状态变量', 'state']);

/** Card authors write paths several ways; the tree knows only one. */
function localPath(tree: Tree, path: string[]): string[] {
  let next = path;
  while (next.length > 1 && ROOT_NAMES.has(next[0]!) && !(next[0]! in tree)) next = next.slice(1);
  return next;
}

export function applyGuarded(source: Tree, ops: ScopedOp[], options: GuardOptions): GuardResult {
  const primary = options.primary ?? options.index.primary;
  const space = options.stores || ops.some(op => op.system || op.scope)
    ? { stores: structuredClone(options.stores ?? {}), primary } : undefined;
  const result: GuardResult = { tree: structuredClone(source), changes: [], rejected: [], notices: [], accepted: [] };
  const index = sameStore(options.index.primary, primary) ? options.index : new FieldIndex(options.schema.fields, primary);
  const free = options.actor === 'user' || options.actor === 'rule';
  for (const raw of ops) {
    const ref = storeRef(raw, primary);
    const main = sameStore(ref, primary);
    const tree = main ? result.tree : rootOf(result.tree, space, ref, true);
    const fields = index.forStore(ref);
    const literal = !main || raw.system !== undefined || raw.scope !== undefined;
    const op = literal ? raw : { ...raw, path: localPath(tree, raw.path), ...(raw.op === 'move' ? { from: localPath(tree, raw.from) } : {}) } as StateOp;
    const label = formatOp(raw);
    const refuse = (reason: string) => { result.rejected.push({ op: label, reason }); };
    if (raw.op === 'move' && !sameStore(ref, storeRef({ system: raw.fromSystem, scope: raw.fromScope }, ref))) {
      refuse('跨体系移动请使用显式 move 映射'); continue;
    }
    if (!op.path.length && op.op !== 'set') { refuse('缺少路径'); continue; }
    if (!op.path.length && options.actor === 'agent') { refuse('不能整棵覆盖状态，请逐项修改'); continue; }
    if (!free) {
      const guarded = [op.path, ...(op.op === 'move' ? [op.from] : [])].flat().find((part) => part.startsWith('_') || part.startsWith('$'));
      if (guarded) { refuse(`${guarded} 由规则维护，不能直接改`); continue; }
    }
    const target = op.op === 'insert' && op.key !== null && op.key !== '-' ? [...op.path, String(op.key)] : op.path;
    const rule = fields.rule(target);
    if (rule?.readonly && !free) { refuse('只读字段，由规则维护'); continue; }
    const pair = main && options.notes[target.join('.')] !== undefined && Array.isArray(readPath(tree, target)) && (readPath(tree, target) as Json[]).length === 2;
    const place = pair ? [...target, '0'] : target;
    const strict = main && options.schema.strict;
    const exists = hasPath(tree, place);
    const before = structuredClone(readPath(tree, place)) as Json | undefined;
    if (!exists && !free && (op.op === 'set' || op.op === 'inc' || op.op === 'insert' || op.op === 'move')) {
      const parent = place.slice(0, -1);
      const allowed = !main || (fields.known(target) || (main && options.schema.open.includes(parent.join('.'))) || parent.length === 0 ? !strict || fields.known(target) || (main && options.schema.open.includes(parent.join('.'))) : hasPath(tree, parent) && !strict);
      if (!allowed) {
        const near = fields.similar(target);
        refuse(`没有这个字段${near.length ? `，是不是 ${near.join('、')}？` : hasPath(tree, parent) ? '' : `（上一级 ${formatPath(parent)} 也不存在）`}`);
        continue;
      }
      if (op.op === 'inc' && main && !fields.known(target)) { refuse('字段还不存在，先用 = 给它一个初值'); continue; }
    }
    if ((op.op === 'remove' || op.op === 'pull') && !exists) { refuse('字段不存在'); continue; }
    try {
      let next: StateOp = { ...op, path: op.op === 'insert' ? op.path : place } as StateOp;
      if (op.op === 'set' || op.op === 'inc') {
        const wanted = op.op === 'inc' ? (typeof before === 'number' ? before : before === undefined || before === null ? 0 : Number(before)) + op.value : op.value;
        if (op.op === 'inc' && !Number.isFinite(wanted as number)) { refuse(`${JSON.stringify(before)} 不是数字，不能加减`); continue; }
        const settled = settle(op.op === 'inc' ? Number((wanted as number).toPrecision(12)) : wanted, rule, before);
        if (settled.error && !free) { refuse(settled.error); continue; }
        if (settled.note) result.notices.push(`${formatPath(target)}：${settled.note}`);
        next = { op: 'set', path: place, value: settled.value, why: op.why };
      } else if (op.op === 'insert' && op.key !== null && op.key !== '-' && typeof op.key === 'string') {
        const settled = settle(op.value, rule, before);
        if (settled.error && !free) { refuse(settled.error); continue; }
        next = { ...op, value: settled.value };
      }
      applyOp(tree, next, { create: free || !strict || fields.known(target) });
      if (isPlainObject(readPath(tree, target)) && (op.op === 'set' || op.op === 'insert')) clampInside(tree, target, fields, result.notices);
      const after = structuredClone(readPath(tree, place)) as Json | undefined;
      const shown = op.op === 'insert' && (op.key === null || op.key === '-') ? { before: before ?? null, after: after ?? null } : { before: before ?? null, after: after ?? null };
      if (!equalJson(shown.before, shown.after) || op.op === 'move') result.changes.push({ ...(main && !literal ? {} : ref), path: target, ...shown, ...(op.why ? { why: op.why } : {}), by: options.actor });
      result.accepted.push(main && !literal ? next : { ...next, ...ref });
    } catch (error) { refuse((error as Error).message); }
  }
  if (space) {
    if (primary.system) projectPrimary(result.tree, space);
    result.stores = space.stores;
  }
  return result;
}

function clampInside(tree: Tree, path: string[], index: FieldIndex, notices: string[]): void {
  const value = readPath(tree, path);
  if (!isPlainObject(value)) return;
  for (const [key, item] of Object.entries(value as Tree)) {
    const here = [...path, key];
    if (isPlainObject(item)) { clampInside(tree, here, index, notices); continue; }
    const rule = index.rule(here);
    if (!rule || typeof item !== 'number') continue;
    const settled = settle(item, { ...rule, step: null }, undefined);
    if (!settled.error && !equalJson(settled.value, item)) { (value as Tree)[key] = settled.value; notices.push(`${formatPath(here)}：${settled.note ?? '已按字段规则取整'}`); }
  }
}

/** Leaf-level differences between two trees, in reading order. */
export function diffTrees(before: Json | undefined, after: Json | undefined, by?: Actor, path: string[] = [], out: Change[] = []): Change[] {
  if (equalJson(before, after)) return out;
  if (isPlainObject(before) && isPlainObject(after)) {
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) diffTrees((before as Tree)[key], (after as Tree)[key], by, [...path, key], out);
    return out;
  }
  out.push({ path, before: before === undefined ? null : structuredClone(before), after: after === undefined ? null : structuredClone(after), ...(by ? { by } : {}) });
  return out;
}

/**
 * Fields a newer card version declares and an older tree lacks. Entries of open collections are left alone:
 * an item missing from a bag was used up, not forgotten.
 */
export function addMissing(tree: Tree, defaults: Tree, fields: FieldRule[]): Tree {
  const next = structuredClone(tree);
  for (const [key, value] of Object.entries(defaults)) if (!(key in next)) next[key] = structuredClone(value);
  for (const rule of fields) {
    if (rule.origin === 'inferred' || rule.path.includes('*') || rule.path.length < 2 || hasPath(next, rule.path) || !hasPath(defaults, rule.path)) continue;
    const parent = readPath(next, rule.path.slice(0, -1));
    if (isPlainObject(parent)) (parent as Tree)[rule.path.at(-1)!] = structuredClone(readPath(defaults, rule.path)) as Json;
  }
  return next;
}

export function diffState(before: Tree, after: Tree, prior?: StateSpace, next?: StateSpace, by?: Actor): Change[] {
  const changes = diffTrees(before, after, by);
  for (const system of new Set([...Object.keys(prior?.stores ?? {}), ...Object.keys(next?.stores ?? {})])) {
    for (const scope of new Set([...Object.keys(prior?.stores[system] ?? {}), ...Object.keys(next?.stores[system] ?? {})])) {
      const ref = { system, scope };
      if (sameStore(ref, next?.primary ?? prior?.primary ?? flatStore)) continue;
      for (const change of diffTrees(prior?.stores[system]?.[scope] ?? {}, next?.stores[system]?.[scope] ?? {}, by))
        changes.push({ ...change, ...ref });
    }
  }
  return changes;
}

export function changesToOps(changes: Change[], after: Tree, space?: StateSpace): ScopedOp[] {
  return changes.map((change): ScopedOp => {
    const at = change.system !== undefined || change.scope !== undefined ? { system: change.system, scope: change.scope } : {};
    return hasPath(rootOf(after, space, at), change.path)
      ? { ...at, op: 'set', path: change.path, value: change.after } : { ...at, op: 'remove', path: change.path };
  });
}

const HERO = /^(?:主角|玩家|主人公|主控|用户|player|user|protagonist|hero)$/i;
const CALLED = /^(?:姓名|名字|名称|昵称|name)$/i;
const UNNAMED = /^(?:未知|未定|待定|待填|未命名|未设定|未填写|无|无名|玩家|主角|用户|你|user|player|none|null|n\/a|\?+|？+|\{\{user\}\}|<user>)?$/i;
/** The name a card's own state gives its protagonist, once somebody has filled it in. */
export function heroName(tree: Tree): string | null {
  for (const [key, value] of Object.entries(tree)) {
    if (!HERO.test(key) || !isPlainObject(value)) continue;
    const field = Object.entries(value).find(([name]) => CALLED.test(name))?.[1];
    const text = (Array.isArray(field) ? field[0] : field) as Json | undefined;
    if (typeof text === 'string' && !UNNAMED.test(text.trim()) && [...text.trim()].length <= 16) return text.trim();
  }
  return null;
}

/** What a reader should see: no private keys, `[value, "note"]` pairs shown as their value. */
export function visibleState(value: Json, notes: Record<string, string>, path: string[] = []): Json {
  if (Array.isArray(value)) return notes[path.join('.')] !== undefined && value.length === 2 ? visibleState(value[0]!, notes, [...path, '0']) : value.map((item, index) => visibleState(item, notes, [...path, String(index)]));
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(Object.entries(value as Tree).filter(([key]) => !key.startsWith('$')).map(([key, item]) => [key, visibleState(item, notes, [...path, key])]));
}

const scalar = (value: Json): string => (typeof value === 'string' ? (value === '' ? '""' : /^[\s"'{[]|[\n:#,{}[\]]|\s$|^(?:true|false|null|-?\d)/.test(value) ? JSON.stringify(value) : value) : JSON.stringify(value));
const flat = (value: Json): string | null => {
  if (value === null || typeof value !== 'object') return scalar(value);
  const text = Array.isArray(value) ? `[${value.map((item) => flat(item) ?? '\u0000').join(', ')}]` : `{${Object.entries(value).map(([key, item]) => `${key}: ${flat(item) ?? '\u0000'}`).join(', ')}}`;
  return text.includes('\u0000') || text.length > 110 ? null : text;
};

/** Compact outline: small groups on one line, nesting by indentation. Readable, and about half the size of JSON. */
export function outline(value: Json, indent = ''): string {
  if (value === null || typeof value !== 'object') return `${indent}${scalar(value)}`;
  const entries: [string, Json][] = Array.isArray(value) ? value.map((item) => ['-', item]) : Object.entries(value);
  return entries.map(([key, item]) => { const line = flat(item); const lead = key === '-' ? `${indent}-` : `${indent}${key}:`; return line !== null ? `${lead} ${line}` : `${lead}\n${outline(item, `${indent}  `)}`; }).join('\n');
}

const blank = (value: Json | null): boolean => value === null || value === '' || (typeof value === 'object' && !Object.keys(value).length);
/** Whether a reader would notice: laying out a field that is still empty is no news. */
export const isNews = (change: Change): boolean => !(blank(change.before) && blank(change.after));

export function describeChange(change: Change): string {
  const show = (value: Json) => { const text = flat(value) ?? JSON.stringify(value); return text.length > 90 ? `${text.slice(0, 90)}…` : text; };
  const gone = change.after === null && change.before !== null;
  return `${change.system ? `${change.system}/${change.scope} ` : ''}${formatPath(change.path)}: ${change.before === null ? '' : `${show(change.before)} → `}${gone ? '（移除）' : show(change.after)}${change.why ? `（${change.why}）` : ''}`;
}

/** Field rules in the words the agent needs when it fills in the `state` argument. */
export function describeFields(schema: SchemaFile, state: StateFile): string {
  const lines: string[] = [];
  for (const rule of schema.fields) {
    const leaf = rule.path.at(-1)!;
    if (leaf.startsWith('$') || (rule.origin === 'inferred' && !rule.readonly)) continue;
    const facts = [
      typeof rule.min === 'number' || typeof rule.max === 'number' ? `${rule.min ?? '−∞'}~${rule.max ?? '+∞'}` : '', rule.type === 'integer' ? '整数' : '', rule.values?.length ? `取值 ${rule.values.map(String).join('/')}` : '',
      typeof rule.step === 'number' ? `单次≤${rule.step}` : '', rule.readonly || leaf.startsWith('_') ? '只读' : '', rule.note ? rule.note.replace(/\s+/g, ' ') : '',
    ].filter(Boolean);
    if (!facts.length) continue;
    const line = `${rule.system ? `${rule.system}/${rule.scope} ` : ''}${formatPath(rule.path)}：${facts.join('，')}`;
    lines.push(line);
  }
  for (const [key, note] of Object.entries(state.notes)) lines.push(`${key}：${note}`);
  return lines.join('\n');
}
