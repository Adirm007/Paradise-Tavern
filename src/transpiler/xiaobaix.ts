/**
 * The LittleWhiteBox family: structured state bundles → initial tree, schema, rules and actions; timed tasks and
 * conditional event blocks → ordinary script logic.
 */
import * as acorn from 'acorn';
import { isPlainObject, parsePath, type Json, type LogicNode } from '../shared/logic';
import type { ActionRecord, RuleRecord, StateStores, StateMapping } from '../shared/pack';
import type { ScopedOp } from '../core/state';
import { parseStateInput } from '../shared/state-ops';
import type { SourceCard } from './card-reader';

type Dict = Record<string, any>;

export interface StateBundle {
  name: string;
  system: string;
  scope: string;
  stores: StateStores;
  mappings: StateMapping[];
  openingStores: StateStores[];
  storeModes: ('merge' | 'replace')[];
  initial: Record<string, Json>;
  schema: Json | null;
  rules: RuleRecord[];
  actions: ActionRecord[];
  openings: Record<string, Json>[];
  openingOps: ScopedOp[][];
  functions: Record<string, string>;
  scripts: Record<string, string>;
  issues: { where: string; message: string; snippet: string }[];
}

const OPERATORS: Record<string, string> = {
  add: 'add', subtract: 'sub', multiply: 'mul', divide: 'div', min: 'min', max: 'max', eq: '===', ne: '!==', lt: '<', lte: '<=', gt: '>', gte: '>=', and: 'and', or: 'or', not: '!', if: 'if', length: 'len', includes: 'in',
};

class ExpressionReader {
  readonly issues: string[] = [];
  constructor(private readonly functions: ReadonlySet<string>) {}

  read(node: unknown): LogicNode {
    if (node === null || typeof node !== 'object') return node as LogicNode;
    if (Array.isArray(node)) return { arr: node.map((item) => this.read(item)) } as LogicNode;
    const item = node as Dict;
    if ('literal' in item) return item.literal !== null && typeof item.literal === 'object' ? ({ quote: item.literal } as LogicNode) : (item.literal as LogicNode);
    if ('get' in item) return this.path(item.get);
    // "before" reads the value the turn started with; the engine exposes that tree as a context name.
    if ('before' in item) return this.reach({ ctx: 'before' }, item.before);
    if ('param' in item) return this.reach({ local: 'params' }, item.param);
    if ('prepared' in item) return this.reach({ ctx: 'prepared' }, item.prepared);
    if ('op' in item) {
      const name = OPERATORS[String(item.op)];
      const args = (Array.isArray(item.args) ? item.args : []).map((arg: unknown) => this.read(arg));
      if (!name) { this.issues.push(`未知运算 ${String(item.op)}`); return null; }
      if (name === 'in') return { in: [args[1] ?? null, args[0] ?? null] } as LogicNode;
      if (name === '!' || name === 'len') return { [name]: args[0] ?? null } as LogicNode;
      return { [name]: args } as LogicNode;
    }
    if ('call' in item) {
      if (!this.functions.has(String(item.call))) this.issues.push(`函数 ${String(item.call)} 没有源码`);
      return { host: ['program', String(item.call), ...(Array.isArray(item.args) ? item.args : []).map((arg: unknown) => this.read(arg))] } as unknown as LogicNode;
    }
    if ('during' in item) return { host: ['during', JSON.stringify(item.during)] } as unknown as LogicNode;
    this.issues.push(`看不懂的表达式 ${JSON.stringify(item)}`);
    return null;
  }

  segments(path: unknown): LogicNode[] {
    const list = Array.isArray(path) ? path : parsePath(String(path ?? ''));
    return list.map((item) => (item !== null && typeof item === 'object' ? this.read(item) : (item as LogicNode)));
  }

  private reach(base: LogicNode, path: unknown): LogicNode {
    return { std: ['_.get', base, { arr: this.segments(path) }] };
  }

  private path(path: unknown): LogicNode {
    const parts = this.segments(path);
    return parts.every((item) => typeof item === 'string' || typeof item === 'number') ? { path: parts } : this.reach({ path: [] }, path);
  }
}

const literalPath = (path: unknown): string[] => (Array.isArray(path) ? path.map((item) => (item !== null && typeof item === 'object' ? '*' : String(item))) : parsePath(String(path ?? '')));

/** Select by structure. A renamed fork can declare a separate system or store scope. */
export function readStateBundles(card: SourceCard): StateBundle[] {
  const records: { key: string; source: Dict }[] = [];
  const collect = (key: string, raw: unknown, specific = false) => {
    if (Array.isArray(raw)) {
      raw.forEach((item, i) => collect(key + '[' + i + ']', item, specific));
      return;
    }
    if (!isPlainObject(raw)) return;
    const d = isPlainObject(raw.definition) ? raw.definition : specific ? raw : null;
    if (d && ['initial','stores','openings','rules','actions','triggers','constraints','schema'].some(k => Object.hasOwn(d, k))) {
      records.push({ key, source: { ...raw, definition:d } });
    } else if (specific) {
      for (const [id, item] of Object.entries(raw)) collect(id, item);
    }
  };
  for (const [key, raw] of Object.entries(card.extensions))
    collect(key, raw, ['stateBundles', 'state_bundles', 'bundles'].includes(key));
  const unscopedV1 = records.filter(({ source }) => source.definition.format === 1 &&
    source.system === undefined && source.definition.system === undefined);
  return records.map(({ key, source }) => {
    // A lone v1 state bundle may be a renamed export. Multiple independent forks
    // need separate addresses unless the file actually declares a shared system.
    const standard = /^lwb-state\d*$/i.test(key) || unscopedV1.length === 1 && source.definition.format === 1;
    return readBundle(key, source, standard ? 'xiaobaix' : key);
  });
}

export function readStateBundle(card: SourceCard): StateBundle | null {
  return readStateBundles(card)[0] ?? null;
}

function readBundle(extension: string, bundle: Dict, defaultSystem: string): StateBundle {
  const definition = bundle.definition as Dict;
  const functions: Record<string, string> = Object.fromEntries(Object.entries((definition.functions ?? bundle.functions ?? {}) as Dict).map(([name, source]) => [name, String(source)]));
  const system = String(definition.system ?? bundle.system ?? defaultSystem);
  const scope = String(definition.scope ?? bundle.scope ?? (system === 'native' ? 'chat' : 'state'));
  const out: StateBundle = { name: String(definition.name ?? extension), system, scope,
    stores: structuredClone(definition.stores ?? bundle.stores ?? {}), mappings: structuredClone(definition.mappings ?? bundle.mappings ?? []),
    openingStores: [], storeModes: [], initial: isPlainObject(definition.initial) ? structuredClone(definition.initial as Record<string, Json>) : {}, schema: (definition.schema ?? null) as Json, rules: [], actions: [], openings: [], openingOps: [], functions, scripts: Object.create(null), issues: [] };
  for (const [name, source] of Object.entries((definition.scripts ?? bundle.scripts ?? {}) as Dict)) if (typeof source === 'string' && source.trim()) out.scripts[name] = source;
  const names = new Set(Object.keys(functions));
  const take = <T>(where: string, raw: unknown, build: (reader: ExpressionReader) => T): T => {
    const reader = new ExpressionReader(names);
    const value = build(reader);
    reader.issues.forEach((message) => out.issues.push({ where, message, snippet: JSON.stringify(raw) }));
    return value;
  };
  const effects = (reader: ExpressionReader, list: unknown) => (Array.isArray(list) ? list : []).filter(isPlainObject).map((item: Dict) => ({ path: literalPath(item.path ?? item.set ?? item.target), value: reader.read(item.value ?? item.to ?? null) }));
  for (const [index, rule] of ((definition.rules ?? []) as Dict[]).entries()) {
    const id = String(rule.id ?? `rule-${index + 1}`);
    out.rules.push(take(`rules.${id}`, rule, (reader) => ({ id, title: String(rule.description ?? id), kind: rule.kind === 'correct' ? 'correct' : 'derive', phase: 'commit', when: null, effects: [{ path: literalPath(rule.path), value: reader.read(rule.value) }] })));
  }
  for (const [index, rule] of ((definition.triggers ?? []) as Dict[]).entries()) {
    const id = String(rule.id ?? `trigger-${index + 1}`);
    out.rules.push(take(`triggers.${id}`, rule, (reader) => ({ id, title: String(rule.description ?? id), kind: 'trigger', phase: 'commit', when: reader.read(rule.when), effects: effects(reader, rule.effects) })));
  }
  for (const [index, rule] of ((definition.constraints ?? []) as Dict[]).entries()) {
    const id = String(rule.id ?? `constraint-${index + 1}`);
    out.rules.push(take(`constraints.${id}`, rule, (reader) => ({ id, title: String(rule.description ?? id), kind: 'constraint', phase: 'commit', when: reader.read(rule.test), effects: [], message: String(rule.description ?? id) })));
  }
  for (const [index, action] of ((definition.actions ?? []) as Dict[]).entries()) {
    const id = String(action.id ?? `action-${index + 1}`);
    out.actions.push(take(`actions.${id}`, action, (reader) => ({
      id, title: String(action.title ?? id), description: String(action.description ?? ''), parameters: (action.parameters ?? { type: 'object' }) as Json,
      requires: (Array.isArray(action.requires) ? action.requires : action.requires ? [action.requires] : []).map((item: Dict) => ({ test: reader.read(item.test ?? item), message: String(item.description ?? item.message ?? '条件不满足') })),
      effects: effects(reader, action.effects),
    })));
  }
  // Keep sparse/empty slots. Compacting this list changes which greeting owns the next tree.
  const openings = definition.openings ?? bundle.openings ?? [];
  const openingRows = Object.entries(openings as Dict);
  for (const [key, opening] of openingRows) {
    const value = isPlainObject(opening) ? opening as Dict : {};
    const wrapped = 'initial' in value || 'stores' in value || 'storeMode' in value || 'init' in value || Array.isArray(value.ops);
    const identifier = wrapped ? value.opening ?? value.id ?? key : key;
    const position = /^o[1-9]\d*$/.test(String(identifier)) ? Number(String(identifier).slice(1)) - 1
      : /^\d+$/.test(key) ? Number(key) : out.openings.length;
    const index = position;
    if (!Number.isSafeInteger(index) || index < 0 || out.openings[index]) {
      out.issues.push({ where: `openings.${key}`, message: '开场编号重复或不是有效索引', snippet: JSON.stringify(opening) });
      continue;
    }
    out.openingStores[index] = structuredClone(value.stores ?? {});
    const mode = value.storeMode ?? value.mode ?? definition.storeMode ?? 'merge';
    if (mode !== 'merge' && mode !== 'replace') out.issues.push({ where: 'openings.' + key + '.storeMode', message: '开场状态模式必须为 merge 或 replace', snippet: String(mode) });
    out.storeModes[index] = mode;
    const initial = wrapped ? value.initial ?? value.init ?? {} : value;
    if (!isPlainObject(initial) || (opening != null && !isPlainObject(opening))) {
      out.issues.push({ where: `openings.${key}`, message: '开场初始值不是变量树', snippet: JSON.stringify(opening) });
    }
    out.openings[index] = isPlainObject(initial) ? structuredClone(initial) as Record<string, Json> : {};
    out.openingOps[index] = [];
    const ops = wrapped ? value.ops : undefined;
    for (const command of Array.isArray(ops) ? ops : [ops]) {
      const parsed = parseStateInput(command);
      const ref = isPlainObject(command) && ('op' in command || 'operation' in command) ? command : {};
      for (const op of parsed.ops) out.openingOps[index]!.push({ ...op,
        ...(typeof ref.system === 'string' && { system: ref.system }),
        ...(typeof ref.scope === 'string' && { scope: ref.scope }) });
      for (const error of parsed.errors) out.issues.push({ where: `openings.${key}.ops`, message: error.message, snippet: error.source });
    }
  }
  for (const member of [...out.rules, ...out.actions]) Object.assign(member, { system, scope });
  return out;
}

export interface TaskScript { id: string; title: string; code: string; note: string }

const TIMING: Record<string, string> = {
  after_ai: 'message_received', any_message: 'message_received', before_user: 'generation_started', only_this_floor: 'message_received', initialization: 'chat_id_changed', plugin_init: 'chat_id_changed', chat_changed: 'chat_id_changed', character_init: 'chat_id_changed', chat_created: 'chat_id_changed',
};

/** Timed tasks (slash commands with embedded script blocks) become ordinary event modules. */
export function readTasks(card: SourceCard): TaskScript[] {
  return card.tasks.filter((task) => isPlainObject(task) && (task as Dict).disabled !== true && String((task as Dict).commands ?? '').trim()).map((raw, index) => {
    const task = raw as Dict;
    const title = String(task.name ?? `定时任务 ${index + 1}`);
    const event = TIMING[String(task.triggerTiming ?? 'after_ai')] ?? 'message_received';
    const interval = Math.max(0, Number(task.interval ?? 0) || 0);
    const body = String(task.commands).split(/(<<taskjs>>[\s\S]*?<<\/taskjs>>)/i).map((part) => {
      const script = /^<<taskjs>>([\s\S]*?)<<\/taskjs>>$/i.exec(part);
      if (script) return `await (async () => {\n${script[1]!.replace(/\bSTscript\s*\(/g, 'triggerSlash(')}\n})();`;
      return part.trim() ? `await triggerSlash(${JSON.stringify(part.trim())});` : '';
    }).filter(Boolean).join('\n');
    const gate = interval > 1 && event === 'message_received' ? `  const floor = getLastMessageId();\n  if (floor <= 0 || floor % ${interval} !== 0) return;\n` : '';
    return { id: `task-${index + 1}`, title, note: `${String(task.triggerTiming ?? 'after_ai')}${interval > 1 ? `，每 ${interval} 层` : ''}`, code: `eventOn(${JSON.stringify(event)}, async () => {\n${gate}${body}\n});` };
  });
}

// -- Conditional events ---------------------------------------------------------------------------------------

/**
 * `<varevent>` holds alternatives for one place in the text. The last one whose condition holds is shown there, and
 * its script runs once the reply has been written. Text turns into plain branches; scripts turn into a module.
 */
export interface EventBranch { id: string; test: string | null; code: string }
export interface EventExpansion {
  text: string;
  /** Maps an offset in the expanded text back to the author's text. */
  origin: (offset: number) => number;
  issues: { message: string; offset: number; snippet: string }[];
  /** One list per block, in the order the alternatives are tried. */
  blocks: EventBranch[][];
}

export const hasEvents = (text: string): boolean => /<\s*varevent\b/i.test(text);

const EVENT_HEADER = /^\s*\[\s*event\.([^\]]+)\]\s*$/i;
const EVENT_FIELD = /^([ \t]*(condition|display|js_execute)[ \t]*:[ \t]*)(.*)$/i;
interface EventField { value: string; at: number }
interface VarEvent { id: string; condition?: EventField; display?: EventField; js_execute?: EventField }

function closingQuote(text: string, start: number, limit: number): number {
  for (let index = start + 1; index < limit; index += 1) {
    if (text[index] === '\\') index += 1;
    else if (text[index] === text[start]) return index;
  }
  return -1;
}

function unquote(text: string): string {
  if (text[0] === '"' && !/[\r\n]/.test(text)) try { return JSON.parse(text) as string; } catch { /* hand-written quotes */ }
  return text.slice(1, -1).replace(/\\(["'])/g, '$1');
}

function readEvents(inner: string): VarEvent[] {
  const events: VarEvent[] = [];
  const endOf = (from: number) => { const end = inner.indexOf('\n', from); return end < 0 ? inner.length : end; };
  let at = 0;
  while (at < inner.length) {
    const end = endOf(at);
    const line = inner.slice(at, end).replace(/\r$/, '');
    const header = EVENT_HEADER.exec(line);
    if (header) { events.push({ id: header[1]!.trim() }); at = end + 1; continue; }
    const field = EVENT_FIELD.exec(line);
    if (!field) { at = end + 1; continue; }
    if (!events.length) events.push({ id: '' });
    const key = field[2]!.toLowerCase() as 'condition' | 'display' | 'js_execute';
    const start = at + field[1]!.length;
    let next = end + 1;
    while (next < inner.length) { const stop = endOf(next); const other = inner.slice(next, stop).replace(/\r$/, ''); if (EVENT_HEADER.test(other) || EVENT_FIELD.test(other)) break; next = stop + 1; }
    next = Math.min(next, inner.length);
    let value: string | null = null;
    if (inner[start] === '"' || inner[start] === "'") {
      // Text and scripts may run over several lines; a condition that merely starts with a quote is an expression.
      const close = closingQuote(inner, start, key === 'condition' ? next : inner.length);
      if (close >= 0 && (key !== 'condition' || !inner.slice(close + 1, endOf(close)).trim())) { value = unquote(inner.slice(start, close + 1)); at = endOf(close) + 1; }
    }
    if (value === null) { value = inner.slice(start, next).replace(/\r?\n$/, ''); at = next; }
    events.at(-1)![key] = { value, at: start };
  }
  return events;
}

const ORDERING = new Set(['>', '>=', '<', '<=']);
/** Rewrites `var(path)` / `val(text)` conditions into JavaScript that calls the comparison tools. */
export function compileCondition(source: string, read: (path: string) => string): string {
  const held: string[] = [];
  let text = '';
  let quote = '';
  for (let index = 0; index < source.length; index += 1) {
    const ch = source[index]!;
    if (quote) { text += ch; if (ch === '\\') { index += 1; text += source[index] ?? ''; } else if (ch === quote) quote = ''; continue; }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; text += ch; continue; }
    // Macros outside quotes stand for a value; the parser sees a name in their place.
    if (ch === '{' && source[index + 1] === '{') { const end = source.indexOf('}}', index); if (end > 0) { text += `__held${held.length}_`; held.push(source.slice(index, end + 2)); index = end + 1; continue; } }
    if (/^var\s*\(/.test(source.slice(index)) && !/[\w$.]/.test(source[index - 1] ?? '')) { text += 'VAR'; index += 2; continue; }
    text += ch;
  }
  const node = acorn.parseExpressionAt(text, 0, { ecmaVersion: 'latest' }) as acorn.Node & Dict;
  const tail = text.slice(node.end).replace(/^[\s;]+/, '');
  if (tail) throw Object.assign(new SyntaxError(`多出来的内容「${tail}」`), { pos: node.end });
  const macro = (item: Dict) => item?.type === 'CallExpression' && item.callee.type === 'Identifier' && (item.callee.name === 'VAR' || item.callee.name === 'val') && item.arguments.length === 1;
  const print = (item: Dict): string => {
    if (item.type === 'BinaryExpression' && ORDERING.has(item.operator) && (macro(item.left) || macro(item.right))) return `__cond.order(${print(item.left)}, '${item.operator}', ${print(item.right)})`;
    if (macro(item)) { const inner = print(item.arguments[0]); return item.callee.name === 'VAR' ? `__cond.text(${read(inner)})` : `__cond.val(${inner})`; }
    const children = Object.values(item).flat().filter((value): value is Dict => Boolean(value) && typeof value === 'object' && typeof (value as Dict).type === 'string').sort((a, b) => a.start - b.start);
    let out = '';
    let cursor = item.start as number;
    for (const child of children) { if (child.start < cursor) continue; out += text.slice(cursor, child.start) + print(child); cursor = child.end; }
    return out + text.slice(cursor, item.end);
  };
  return print(node).replace(/__held(\d+)_/g, (_all, index: string) => held[Number(index)]!);
}

export function expandEvents(source: string): EventExpansion {
  const out: EventExpansion = { text: '', origin: (offset) => offset, issues: [], blocks: [] };
  const spans: { at: number; from: number; exact: boolean }[] = [];
  const push = (text: string, from: number, exact = false) => { if (text) { spans.push({ at: out.text.length, from, exact }); out.text += text; } };
  let cursor = 0;
  for (const block of source.matchAll(/(<\s*varevent\b[^>]*>)([\s\S]*?)<\s*\/\s*varevent\s*>/gi)) {
    // Inside a script tag the block is data, not text; it stays and is reported by whoever reads the result.
    if (source.lastIndexOf('<%', block.index) > source.lastIndexOf('%>', block.index)) continue;
    push(source.slice(cursor, block.index), cursor, true);
    cursor = block.index + block[0].length;
    const base = block.index + block[1]!.length;
    const branches: EventBranch[] = [];
    const shown = readEvents(block[2]!).filter((event) => event.display?.value.trim() || event.js_execute?.value.trim()).reverse();
    const visible = shown.some((event) => event.display?.value.trim());
    let open = false;
    for (const event of shown) {
      const condition = event.condition?.value.trim() ?? '';
      const text = (event.display?.value ?? '').replace(/^[\r\n]+|[\r\n]+$/g, '');
      const code = event.js_execute?.value.trim() ? event.js_execute.value : '';
      const textAt = base + (event.display?.at ?? 0);
      if (!condition) {
        branches.push({ id: event.id, test: null, code });
        if (visible) { if (open) push('<% } else { %>', textAt); push(text, textAt); }
        break;
      }
      const at = base + event.condition!.at;
      try {
        const test = compileCondition(condition, (path) => `getvar(${path}, { system: 'xiaobaix', scope: 'state' })`);
        branches.push({ id: event.id, test: compileCondition(condition, (path) => `__cond.read(${path})`), code });
        if (visible) { push(`<% ${open ? '} else if' : 'if'} (__cond.ok(() => (${test}))) { %>`, at); push(text, textAt); open = true; }
      } catch (error) { out.issues.push({ message: `事件 ${event.id || '（未编号）'} 的条件无法解析：${(error as Error).message}`, offset: at, snippet: condition }); }
    }
    if (open) push('<% } %>', cursor);
    out.blocks.push(branches);
  }
  push(source.slice(cursor), cursor, true);
  out.origin = (offset) => { const span = spans.findLast((item) => item.at <= offset); return span ? Math.min(source.length, span.exact ? span.from + offset - span.at : span.from) : offset; };
  return out;
}

/** Inside a script, macros were plain text substitutions; here they are looked up when the script runs. */
function liveMacros(code: string): string {
  if (!code.includes('{{')) return code;
  let out = '';
  let quote = '';
  for (let index = 0; index < code.length; index += 1) {
    const ch = code[index]!;
    if (quote && ch === '\\') { out += code.slice(index, index + 2); index += 1; continue; }
    const macro = /^\{\{\s*[\p{L}_][\p{L}\p{N}_-]*\s*(?:::[^}]*)?\}\}/u.exec(code.slice(index))?.[0];
    if (macro) { const call = `substitudeMacros(${JSON.stringify(macro)})`; out += !quote ? call : quote === '`' ? `\${${call}}` : `${quote} + ${call} + ${quote}`; index += macro.length - 1; continue; }
    if (quote) { if (ch === quote) quote = ''; } else if (ch === '"' || ch === "'" || ch === '`') quote = ch;
    out += ch;
  }
  return out;
}

/** Scripts attached to conditional events: chosen from the state the turn was written with, run after the reply. */
export function readEventScripts(card: SourceCard): TaskScript[] {
  const places = [
    ...card.books.flatMap((book) => book.entries.map((entry) => ({ uid: entry.uid as number | null, title: entry.title, text: entry.content }))),
    ...[card.description, card.personality, card.scenario, card.system, card.instruction, card.examples, card.depthPrompt?.text ?? '', ...card.prompts.filter((item) => item.enabled).map((item) => item.content)].map((text) => ({ uid: null, title: '角色设定', text })),
  ].filter((place) => hasEvents(place.text));
  const parts = places.flatMap((place) => expandEvents(place.text).blocks.filter((block) => block.some((branch) => branch.code)).map((block) => ({ place, block })));
  if (!parts.length) return [];
  const code = parts.map(({ place, block }, index) => {
    const rows = block.map((branch) => `  { id: ${JSON.stringify(branch.id)}, test: () => (${branch.test === null ? 'true' : liveMacros(branch.test)}), run: ${branch.code ? `async (ctx, getVar, setVar, STscript) => {\n${liveMacros(branch.code)}\n}` : 'null'} },`).join('\n');
    return `// ${place.title.replace(/\s+/g, ' ')}\nconst due${index} = ${place.uid === null ? 'true' : `__served(${place.uid})`} && [\n${rows}\n].find((event) => __cond.ok(event.test));\neventOn('message_received', async () => { if (due${index} && due${index}.run) await due${index}.run(SillyTavern.getContext(), __local.get, __local.set, triggerSlash); });`;
  }).join('\n');
  return [{ id: 'events', title: '条件事件', note: `${parts.length} 处带脚本`, code }];
}
