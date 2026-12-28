/**
 * Slash-command scripts (`/setvar key=a 1 | /getvar a | /echo`).
 *
 * The parser and every command whose meaning is pure computation or variable access live here, so the rule modules
 * and the card pages read a script the same way. Commands that touch a chat go to the host, which either answers
 * with the next pipe value or says it has no such command — nothing is skipped in silence.
 */
import { isForbiddenKey, isPlainObject, parsePath, type Json } from './logic';
import { parseLooseJson } from './values';

type Tree = Record<string, Json>;
export type SlashScope = 'chat' | 'global';
export interface SlashCall { name: string; named: Record<string, string>; text: string; pipe: string }
export interface SlashHost {
  read(scope: SlashScope): Tree;
  write(scope: SlashScope, change: (variables: Tree) => void): void;
  /** Optional dedicated variable store for `/xb*var` commands; defaults to this host's `chat` scope. */
  xb?: Pick<SlashHost, 'read' | 'write'>;
  macros(text: string): string;
  random(): number;
  /** Only pages have a clock worth waiting on. */
  wait?(ms: number): Promise<void>;
  /** Commands that belong to the chat. `undefined` means this host has no such command. */
  run(call: SlashCall): Promise<string | undefined> | string | undefined;
  unknown(name: string, source: string): void;
}

interface Closure { script: Command[]; params: [string, Arg][]; immediate: boolean }
type Arg = { text: string } | { closure: Closure };
interface Command { name: string; named: [string, Arg][]; args: Arg[]; source: string; fresh: boolean }

// -- Parsing ------------------------------------------------------------------------------------------------

/** Commands whose text keeps its quotation marks. */
const RAW_QUOTES = new Set(['send', 'sendas', 'sys', 'nar', 'comment']);

class Reader {
  at = 0;
  constructor(readonly source: string) {}

  private space(): void { while (/\s/.test(this.source[this.at] ?? '')) this.at += 1; }
  private ends(): boolean { return this.at >= this.source.length || this.source[this.at] === '|' || this.source.startsWith(':}', this.at); }

  script(): Command[] {
    const out: Command[] = [];
    let fresh = false;
    for (;;) {
      this.space();
      if (this.at >= this.source.length) return out;
      if (this.source.startsWith(':}', this.at)) return out;
      if (this.source[this.at] === '|') { fresh = this.source[this.at + 1] === '|'; this.at += fresh ? 2 : 1; continue; }
      if (this.source.startsWith('/*', this.at)) { const end = this.source.indexOf('*|', this.at); this.at = end < 0 ? this.source.length : end + 2; continue; }
      if (/^\/(?:\/|#)/.test(this.source.slice(this.at, this.at + 2))) { while (!this.ends()) this.at += 1; continue; }
      if (this.source[this.at] !== '/') { while (!this.ends()) this.at += 1; continue; }
      out.push(this.command(fresh));
      fresh = false;
    }
  }

  private command(fresh: boolean): Command {
    const from = this.at;
    this.at += 1;
    const name = /^(?::[^\s|]+|[^\s|:]+)/.exec(this.source.slice(this.at))?.[0] ?? '';
    this.at += name.length;
    const named: [string, Arg][] = [];
    for (;;) {
      this.space();
      const key = /^([A-Za-z_][\w-]*)=/.exec(this.source.slice(this.at));
      if (!key) break;
      this.at += key[0].length;
      named.push([key[1]!, this.value(false)]);
    }
    const args: Arg[] = [];
    this.space();
    if (!this.ends()) args.push(...this.rest(RAW_QUOTES.has(name.toLowerCase())));
    return { name, named, args, source: this.source.slice(from, this.at).trim(), fresh };
  }

  private value(raw: boolean): Arg {
    if (this.source.startsWith('{:', this.at)) return { closure: this.closure() };
    if (this.source[this.at] === '"' && !raw) return { text: this.quoted() };
    let text = '';
    while (!this.ends() && !/\s/.test(this.source[this.at]!)) text += this.char();
    return { text };
  }

  private quoted(): string {
    let text = '';
    this.at += 1;
    while (this.at < this.source.length && this.source[this.at] !== '"') text += this.char();
    this.at += 1;
    return text;
  }

  private char(): string {
    const ch = this.source[this.at]!;
    const next = this.source[this.at + 1] ?? '';
    if (ch === '\\' && /[|"{}:\\]/.test(next)) { this.at += 2; return next; }
    // A macro is copied whole: its braces and separators mean nothing to the command line.
    if (ch === '{' && next === '{') { const end = this.source.indexOf('}}', this.at); if (end > 0) { const text = this.source.slice(this.at, end + 2); this.at = end + 2; return text; } }
    this.at += 1;
    return ch;
  }

  private rest(raw: boolean): Arg[] {
    const out: Arg[] = [];
    let text = '';
    const flush = () => { if (text.trim()) out.push({ text: text.trim() }); text = ''; };
    while (!this.ends()) {
      if (this.source.startsWith('{:', this.at)) { flush(); out.push({ closure: this.closure() }); continue; }
      if (!raw && this.source[this.at] === '"' && !text.trim()) {
        const from = this.at;
        const value = this.quoted();
        const after = this.source[this.at] ?? '';
        if (this.at >= this.source.length || /\s/.test(after) || this.ends()) { text = ''; out.push({ text: value }); this.space(); continue; }
        this.at = from + 1;
        text += '"';
        continue;
      }
      text += this.char();
    }
    flush();
    return out;
  }

  private closure(): Closure {
    this.at += 2;
    const params: [string, Arg][] = [];
    for (;;) {
      this.space();
      const key = /^([A-Za-z_][\w-]*)=/.exec(this.source.slice(this.at));
      if (!key) break;
      this.at += key[0].length;
      params.push([key[1]!, this.value(false)]);
    }
    const script = this.script();
    if (this.source.startsWith(':}', this.at)) this.at += 2;
    const immediate = this.source.startsWith('()', this.at);
    if (immediate) this.at += 2;
    return { script, params, immediate };
  }
}

// -- Values -------------------------------------------------------------------------------------------------

/** How variable commands print a stored value. */
export const slashText = (value: unknown): string => (value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value));

const isNumeric = (value: string) => value.trim() !== '' && Number.isFinite(Number(value));

/** Path commands store JSON, numbers and booleans as what they are and everything else as text. */
export function pathValue(text: string): Json {
  const source = text.trim();
  if (/^[{[]/.test(source)) { const parsed = parseLooseJson(source); if (parsed !== undefined) return parsed; }
  if (source === 'true' || source === 'false' || source === 'null') return JSON.parse(source) as Json;
  if (/^-?\d+(?:\.\d+)?$/.test(source)) return Number(source);
  return text;
}

/** A root variable may hold JSON text; path commands look inside it. */
const opened = (value: Json | undefined): Json | undefined => (typeof value === 'string' && /^\s*[{[]/.test(value) ? parseLooseJson(value) ?? value : value);

/** Rule tokens written into keys (`"$ro 名字"`) belong to the guard, not to the data. */
function plainKeys(value: Json): Json {
  if (Array.isArray(value)) return value.map(plainKeys);
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(Object.entries(value as Tree).flatMap(([key, item]): [string, Json][] => { const name = key.replace(/\$\S+\s*/g, '').trim(); return name && !isForbiddenKey(name) ? [[name, plainKeys(item)]] : []; }));
}

export function readVariable(variables: Tree, path: string): Json | undefined {
  const [root, ...rest] = parsePath(path);
  if (root === undefined) return undefined;
  let node: Json | undefined = Object.prototype.hasOwnProperty.call(variables, root) ? variables[root] : undefined;
  if (rest.length) node = opened(node);
  for (const key of rest) {
    if (node === null || typeof node !== 'object' || isForbiddenKey(key) || !Object.prototype.hasOwnProperty.call(node, key)) return undefined;
    node = (node as Tree)[key];
  }
  return node;
}

/** Runs `change` on the container that holds the last path segment, creating objects and lists on the way. */
function reach(variables: Tree, path: string, change: (parent: Json[] | Tree, key: string) => void, create = true): void {
  const parts = parsePath(path);
  if (!parts.length || parts.some(isForbiddenKey)) return;
  if (parts.length === 1) { change(variables, parts[0]!); return; }
  const [root, ...rest] = parts as [string, ...string[]];
  const index = (key: string | undefined) => key !== undefined && /^\d+$/.test(key);
  let node = opened(variables[root]);
  if (node === null || typeof node !== 'object') { if (!create) return; node = index(rest[0]) ? [] : {}; }
  variables[root] = node as Json;
  for (let at = 0; at < rest.length - 1; at += 1) {
    const holder = node as Tree;
    const key = rest[at]!;
    let next = holder[key];
    if (next === null || typeof next !== 'object') { if (!create) return; next = index(rest[at + 1]) ? [] : {}; holder[key] = next; }
    node = next;
  }
  change(node as Json[] | Tree, rest.at(-1)!);
}

export function writeVariable(variables: Tree, path: string, value: Json): void {
  reach(variables, path, (parent, key) => { (parent as Tree)[key] = value; });
}

export function removeVariable(variables: Tree, path: string): void {
  if (parsePath(path).length === 1) { delete variables[parsePath(path)[0]!]; return; }
  reach(variables, path, (parent, key) => {
    if (!Array.isArray(parent)) { delete parent[key]; return; }
    if (/^\d+$/.test(key)) { parent.splice(Number(key), 1); return; }
    for (let at = parent.length - 1; at >= 0; at -= 1) if (String(parent[at]) === key) parent.splice(at, 1);
  }, false);
}

const add = (current: Json | undefined, by: string): Json => {
  const text = slashText(current);
  if (text !== '' && isNumeric(text) && isNumeric(by)) return Number(text) + Number(by);
  return text + by;
};

// -- Running ------------------------------------------------------------------------------------------------

class Stop extends Error { constructor(readonly value: string) { super('stop'); } }
interface Frame { vars: Map<string, string | Closure>; parent: Frame | null }
const find = (frame: Frame | null, name: string): Frame | null => { for (let at = frame; at; at = at.parent) if (at.vars.has(name)) return at; return null; };

const COMPARE: Record<string, (a: string | number, b: string | number) => boolean> = {
  eq: (a, b) => String(a) === String(b), neq: (a, b) => String(a) !== String(b), gt: (a, b) => a > b, gte: (a, b) => a >= b, lt: (a, b) => a < b, lte: (a, b) => a <= b,
  in: (a, b) => String(a).toLowerCase().includes(String(b).toLowerCase()), nin: (a, b) => !String(a).toLowerCase().includes(String(b).toLowerCase()), not: (a) => !truthy(a),
};
const truthy = (value: string | number) => value !== '' && value !== 0 && value !== '0' && !/^(?:false|off|null|undefined)$/i.test(String(value));

export async function runSlash(source: string, host: SlashHost): Promise<string> {
  let budget = 5000;
  let pipe = '';

  const expand = (text: string, frame: Frame): string => host.macros(text
    .replace(/\{\{pipe\}\}/gi, () => pipe)
    .replace(/\{\{timesIndex\}\}/gi, (all) => { const held = find(frame, 'timesIndex')?.vars.get('timesIndex'); return typeof held === 'string' ? held : all; })
    .replace(/\{\{(?:var|arg)::([^}:]+)(?:::([^}]*))?\}\}/gi, (all, name: string, index?: string) => {
      const found = find(frame, name.trim())?.vars.get(name.trim());
      if (typeof found !== 'string') return found ? all : '';
      return index === undefined ? found : slashText(readVariable({ value: opened(found) ?? found }, `value.${index}`));
    }));

  const call = async (closure: Closure, frame: Frame, given: Record<string, string> = {}): Promise<string> => {
    const inner: Frame = { vars: new Map(), parent: frame };
    for (const [name, arg] of closure.params) inner.vars.set(name, given[name] ?? ('text' in arg ? expand(arg.text, frame) : arg.closure));
    for (const [name, value] of Object.entries(given)) inner.vars.set(name, value);
    return run(closure.script, inner);
  };
  const textOf = async (arg: Arg | undefined, frame: Frame): Promise<string> => (!arg ? '' : 'text' in arg ? expand(arg.text, frame) : arg.closure.immediate ? call(arg.closure, frame) : '');
  /** A branch may be a closure, or command text in quotes. */
  const branch = async (arg: Arg | undefined, frame: Frame): Promise<string> => (!arg ? '' : 'closure' in arg ? call(arg.closure, frame) : run(new Reader(arg.text).script(), frame));

  const operand = (raw: string | undefined, frame: Frame): string | number => {
    if (raw === undefined) return '';
    if (isNumeric(raw)) return Number(raw);
    const scoped = find(frame, raw)?.vars.get(raw);
    const value = typeof scoped === 'string' ? scoped : slashText(readVariable(host.read('chat'), raw) ?? readVariable(host.read('global'), raw) ?? raw);
    return isNumeric(value) ? Number(value) : value;
  };
  const holds = (named: Record<string, string>, frame: Frame): boolean => {
    const left = operand(named.left ?? named.a, frame);
    const rule = named.rule ?? '';
    if ((named.right ?? named.b) === undefined) return rule === 'not' ? !truthy(left) : truthy(left);
    return (COMPARE[rule] ?? COMPARE.eq!)(left, operand(named.right ?? named.b, frame));
  };
  const numbers = (text: string, frame: Frame) => { const list = opened(text); return (Array.isArray(list) ? list.map(String) : text.split(/\s+/).filter(Boolean)).map((item) => Number(operand(item, frame)) || 0); };

  const run = async (script: Command[], frame: Frame): Promise<string> => {
    for (const command of script) {
      budget -= 1;
      if (budget < 0) throw new Error('斜杠脚本执行步数过多');
      pipe = await step(command, frame);
    }
    return pipe;
  };

  const step = async (command: Command, frame: Frame): Promise<string> => {
    const name = command.name.toLowerCase();
    const named: Record<string, string> = {};
    for (const [key, arg] of command.named) named[key] = await textOf(arg, frame);
    const namedArg = (key: string) => command.named.find(([other]) => other === key)?.[1];
    const parts: string[] = [];
    if (!/^(?:if|while|times|foreach|map)$/.test(name)) for (const arg of command.args) parts.push(await textOf(arg, frame));
    // An omitted argument takes the pipe, unless the commands are separated with `||`.
    const text = command.args.length ? parts.join(' ') : command.fresh ? '' : pipe;

    const variable = /^(get|set|add|inc|dec|flush)(global|chat)?var$/.exec(name);
    if (variable) {
      const scope: SlashScope = variable[2] === 'global' ? 'global' : 'chat';
      const words = named.key !== undefined || named.name !== undefined ? null : /^(\S+)\s*([\s\S]*)$/.exec(command.args.length ? parts.join(' ') : '');
      const key = named.key ?? named.name ?? words?.[1] ?? '';
      const value = named.key !== undefined || named.name !== undefined ? text : words?.[2] || (command.fresh || variable[1] === 'get' ? '' : pipe);
      if (!key) return variable[1] === 'get' ? slashText(host.read(scope)[text.trim()]) : '';
      const at = named.index;
      const current = () => { const stored = readVariable(host.read(scope), key); return at === undefined ? stored : readVariable({ value: opened(stored) ?? null }, `value.${at}`); };
      const put = (next: Json) => host.write(scope, (all) => {
        if (at === undefined) { writeVariable(all, key, next); return; }
        const box: Tree = { value: opened(readVariable(all, key)) ?? (/^\d+$/.test(at) ? [] : {}) };
        writeVariable(box, `value.${at}`, next);
        writeVariable(all, key, box.value!);
      });
      switch (variable[1]) {
        case 'get': return slashText(current());
        case 'set': put(value); return value;
        case 'flush': host.write(scope, (all) => removeVariable(all, key)); return '';
        case 'inc': case 'dec': { const next = (Number(slashText(current())) || 0) + (variable[1] === 'inc' ? 1 : -1); put(next); return String(next); }
        default: {
          const held = opened(current());
          if (Array.isArray(held)) { put([...held, value]); return JSON.stringify([...held, value]); }
          const next = held === undefined || held === null || held === '' ? (isNumeric(value) ? Number(value) : value) : add(held, value);
          put(next);
          return slashText(next);
        }
      }
    }

    const reached = /^xb(get|set|add|del|push)var$/.exec(name);
    if (reached) {
      const words = named.key !== undefined ? null : /^((?:\$\S+\s+)*)(\S+)\s*([\s\S]*)$/.exec(text.trim());
      const key = named.key ?? words?.[2] ?? '';
      const value = named.key !== undefined ? text : words?.[3] ?? '';
      if (!key) return '';
      const xb = host.xb ?? host;
      switch (reached[1]) {
        case 'get': return slashText(readVariable(xb.read('chat'), key));
        case 'set': xb.write('chat', (all) => writeVariable(all, key, plainKeys(pathValue(value)))); return '';
        case 'del': xb.write('chat', (all) => removeVariable(all, key)); return '';
        case 'add': { const next = add(readVariable(xb.read('chat'), key), value.trim()); xb.write('chat', (all) => writeVariable(all, key, next)); return slashText(next); }
        default: {
          let size = 0;
          xb.write('chat', (all) => { const held = opened(readVariable(all, key)); const list = Array.isArray(held) ? [...held] : held === undefined || held === null || held === '' ? [] : [held]; list.push(pathValue(value)); size = list.length; writeVariable(all, key, list); });
          return String(size);
        }
      }
    }

    switch (name) {
      case 'pass': case 'return': if (name === 'return' && frame.parent) return text; if (name === 'return') throw new Stop(text); return text;
      case 'abort': throw new Stop('');
      case 'delay': case 'wait': case 'sleep': await host.wait?.(Number(text) || 0); return pipe;
      case 'comment': case 'parser-flag': case 'breakpoint': return pipe;
      case 'let': case 'var': {
        const words = named.key !== undefined ? null : /^(\S+)\s*([\s\S]*)$/.exec(parts.join(' '));
        const key = named.key ?? words?.[1] ?? '';
        const closure = command.args.map((arg) => ('closure' in arg && !arg.closure.immediate ? arg.closure : null)).find(Boolean);
        const value = closure ?? (named.key !== undefined ? parts.join(' ') : words?.[2] ?? '');
        const owner = name === 'var' ? find(frame, key) ?? frame : frame;
        if (name === 'let' || closure || value !== '') owner.vars.set(key, value);
        const held = owner.vars.get(key);
        return typeof held === 'string' ? held : '';
      }
      case 'if': return holds(named, frame) ? branch(command.args[0], frame) : branch(namedArg('else'), frame);
      case 'while': { let rounds = 0; while (holds(Object.fromEntries(await Promise.all(command.named.map(async ([key, arg]) => [key, await textOf(arg, frame)]))) as Record<string, string>, frame) && rounds < 100) { rounds += 1; pipe = await branch(command.args[0], frame); } return pipe; }
      case 'times': {
        const [count, body] = command.args.length > 1 ? [await textOf(command.args[0], frame), command.args[1]] : [/^\s*(\d+)/.exec('text' in (command.args[0] ?? { text: '' }) ? (command.args[0] as { text: string }).text : '')?.[1] ?? '0', { text: (command.args[0] as { text?: string } | undefined)?.text?.replace(/^\s*\d+\s*/, '') ?? '' }];
        for (let index = 0; index < Math.min(100, Number(count) || 0); index += 1) pipe = 'closure' in body! ? await call(body.closure, frame, { timesIndex: String(index) }) : await run(new Reader((body as { text: string }).text).script(), { vars: new Map([['timesIndex', String(index)]]), parent: frame });
        return pipe;
      }
      case 'foreach': case 'map': {
        const list = opened(await textOf(command.args[0], frame));
        const body = command.args.find((arg) => 'closure' in arg);
        const rows = Array.isArray(list) ? list.map((item, index) => [String(index), item] as const) : isPlainObject(list) ? Object.entries(list as Tree) : [];
        const out: string[] = [];
        if (body && 'closure' in body) for (const [index, item] of rows) out.push(await call(body.closure, frame, { item: slashText(item), index }));
        return name === 'map' ? JSON.stringify(out) : out.at(-1) ?? pipe;
      }
      case 'run': case 'call': case 'exec': { const held = find(frame, text.trim())?.vars.get(text.trim()); if (held && typeof held !== 'string') return call(held, frame, named); break; }
      case 'add': return String(numbers(text, frame).reduce((sum, item) => sum + item, 0));
      case 'mul': return String(numbers(text, frame).reduce((sum, item) => sum * item, 1));
      case 'max': return String(Math.max(...numbers(text, frame)));
      case 'min': return String(Math.min(...numbers(text, frame)));
      case 'sub': case 'div': case 'mod': case 'pow': { const [first = 0, ...others] = numbers(text, frame); return String(others.reduce((left, right) => (name === 'sub' ? left - right : name === 'div' ? (right ? left / right : 0) : name === 'mod' ? (right ? left % right : 0) : left ** right), first)); }
      case 'abs': case 'sqrt': case 'round': case 'sin': case 'cos': case 'log': return String((Math[name] as (value: number) => number)(numbers(text, frame)[0] ?? 0));
      case 'rand': { const [a, b] = text.trim().split(/\s+/).map(Number); const from = Number(named.from ?? (Number.isFinite(b) ? a : 0)) || 0; const to = Number(named.to ?? (Number.isFinite(b) ? b : Number.isFinite(a) && text.trim() ? a : 1)); const value = from + host.random() * (to - from); return String(named.round === 'round' ? Math.round(value) : named.round === 'floor' ? Math.floor(value) : named.round === 'ceil' ? Math.ceil(value) : value); }
      case 'len': { const value = opened(text); return String(Array.isArray(value) ? value.length : isPlainObject(value) ? Object.keys(value as object).length : text.length); }
      case 'upper': case 'uppercase': return text.toUpperCase();
      case 'lower': case 'lowercase': return text.toLowerCase();
      case 'trim': return text.trim();
      case 'substr': case 'substring': return text.slice(Number(named.start ?? 0) || 0, named.end === undefined ? undefined : Number(named.end));
      case 'test': case 'match': case 'replace': case 're': {
        const literal = /^\/([\s\S]+)\/([a-z]*)$/.exec(named.pattern ?? named.find ?? '');
        try {
          if (name === 'replace' || name === 're') return named.mode === 'regex' || literal ? text.replace(literal ? new RegExp(literal[1]!, literal[2]) : new RegExp(named.pattern ?? '', 'g'), named.replacer ?? '') : text.split(named.pattern ?? '\u0000').join(named.replacer ?? '');
          const pattern = literal ? new RegExp(literal[1]!, literal[2]) : new RegExp(named.pattern ?? '');
          return name === 'test' ? String(pattern.test(text)) : JSON.stringify(text.match(pattern) ?? '');
        } catch { return ''; }
      }
      default: break;
    }
    if (name.startsWith(':')) { const held = find(frame, command.name.slice(1))?.vars.get(command.name.slice(1)); if (held && typeof held !== 'string') return call(held, frame, named); }
    const answer = await host.run({ name, named, text, pipe });
    if (answer !== undefined) return answer;
    host.unknown(name, command.source.slice(0, 300));
    return '';
  };

  try { return await run(new Reader(String(source)).script(), { vars: new Map(), parent: null }); } catch (error) { if (error instanceof Stop) return error.value; throw error; }
}
