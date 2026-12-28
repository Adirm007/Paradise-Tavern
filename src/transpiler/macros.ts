/**
 * Host text macros ({{...}} and the legacy <user>/<bot> tags) → Paradise Logic.
 *
 * Names are matched the way the original host matches them (case-insensitive, `::` or `:` separated).
 * A macro nobody defines stays literal text there, so it stays literal text here too — cards rely on that
 * to show the model fill-in placeholders.
 */
import type { LogicNode } from '../shared/logic';
import { statePath, type VariableMapping } from './js-frontend';

export interface MacroHit {
  node: LogicNode;
  /** Macro family, for the compile ledger. */
  family: 'identity' | 'card' | 'chat' | 'clock' | 'random' | 'variable' | 'layout' | 'comment';
}

/** Marks {{trim}}: removed together with the blank lines around it once the text is assembled. */
export const TRIM_MARK = '\uE010';

const IDENTITY: Record<string, LogicNode> = {
  user: { ctx: 'user' }, char: { ctx: 'char' }, bot: { ctx: 'char' }, group: { ctx: 'char' }, charifnotgroup: { ctx: 'char' },
  groupnotmuted: { ctx: 'char' }, notchar: { ctx: 'user' },
};
const CARD: Record<string, string> = {
  description: 'description', chardescription: 'description', personality: 'personality', charpersonality: 'personality', scenario: 'scenario',
  charscenario: 'scenario', persona: 'persona', mesexamples: 'examples', mesexamplesraw: 'examples', charprompt: 'system', charinstruction: 'instruction',
  charjailbreak: 'instruction', charversion: 'version', char_version: 'version', charcreatornotes: 'notes', charfirstmessage: 'greeting', chardepthprompt: 'depthPrompt',
};
const CHAT: Record<string, string> = {
  lastmessage: 'lastMessage', lastmessageid: 'lastMessageId', lastusermessage: 'lastUserMessage', lastcharmessage: 'lastCharMessage',
  firstincludedmessageid: 'firstMessageId', currentswipeid: 'swipeId', lastswipeid: 'swipeCount', input: 'lastUserMessage', idle_duration: 'idle', idleduration: 'idle',
};
const CLOCK: Record<string, string> = { time: 'time', date: 'date', weekday: 'weekday', isotime: 'isotime', isodate: 'isodate' };
const EMPTY = new Set(['noop', 'original', 'ismobile', 'maxprompt', 'maxprompttokens', 'maxcontext', 'maxresponse', 'maxresponsetokens', 'reasoningprefix', 'reasoningsuffix']);

const VARIABLE_SCOPES: Record<string, string> = { chat: 'local', message: 'cache', global: 'global', character: 'character', preset: 'preset', script: 'script' };

function splitArgs(body: string): { name: string; args: string[] } {
  const double = body.indexOf('::');
  if (double >= 0) {
    const [name, ...args] = body.split('::');
    return { name: name!.trim(), args };
  }
  const match = /^([\p{L}_][\p{L}\p{N}_-]*)\s*(?::\s*|\s+)([\s\S]*)$/u.exec(body);
  return match ? { name: match[1]!, args: [match[2]!] } : { name: body.trim(), args: [] };
}

function variableNode(variables: VariableMapping, path: string, scope: string): LogicNode {
  const mapped = variables.resolve(path.trim(), scope);
  return mapped ? statePath(mapped) : { host: ['getvar', path.trim(), { quote: { scope } }, null] };
}

export function compileMacro(body: string, variables: VariableMapping): MacroHit | null {
  const trimmed = body.trim();
  if (trimmed.startsWith('//')) return { node: '', family: 'comment' };
  if (/^bias\s+["“]/i.test(trimmed) || /^banned\s+["“]/i.test(trimmed)) return { node: '', family: 'layout' };
  const { name, args } = splitArgs(trimmed);
  const key = name.toLowerCase();

  if (args.length === 0) {
    if (Object.prototype.hasOwnProperty.call(IDENTITY, key)) return { node: IDENTITY[key]!, family: 'identity' };
    if (Object.prototype.hasOwnProperty.call(CARD, key)) return { node: { ctx: ['card', CARD[key]!] }, family: 'card' };
    if (Object.prototype.hasOwnProperty.call(CHAT, key)) return { node: { ctx: CHAT[key]! }, family: 'chat' };
    if (Object.prototype.hasOwnProperty.call(CLOCK, key)) return { node: { host: ['clock', CLOCK[key]!] }, family: 'clock' };
    if (key === 'newline') return { node: '\n', family: 'layout' };
    if (key === 'space') return { node: ' ', family: 'layout' };
    if (key === 'trim') return { node: TRIM_MARK, family: 'layout' };
    if (key === 'model') return { node: { ctx: 'model' }, family: 'chat' };
    if (EMPTY.has(key)) return { node: '', family: 'layout' };
    const utc = /^time_utc([+-]\d+)$/i.exec(name);
    if (utc) return { node: { host: ['clock', 'utc', Number(utc[1])] }, family: 'clock' };
    return null;
  }

  const [first = '', second = ''] = args;
  switch (key) {
    case 'newline': return { node: '\n'.repeat(Math.min(50, Math.max(1, Number(first) || 1))), family: 'layout' };
    case 'space': return { node: ' '.repeat(Math.min(200, Math.max(1, Number(first) || 1))), family: 'layout' };
    case 'datetimeformat': return { node: { host: ['clock', 'format', first] }, family: 'clock' };
    case 'timediff': return { node: { host: ['clock', 'diff', first, second] }, family: 'clock' };
    case 'reverse': return { node: [...first].reverse().join(''), family: 'layout' };
    case 'roll': return { node: { host: ['roll', /^\d+$/.test(first.trim()) ? `1d${first.trim()}` : first.trim()] }, family: 'random' };
    case 'random':
    case 'pick': {
      const list = args.length > 1 ? args : first.replace(/\\,/g, '\uE011').split(',').map((item) => item.replace(/\uE011/g, ','));
      const options = list.map((item) => item.trim());
      return { node: { host: [key === 'pick' ? 'pick' : 'choose', { quote: options }] }, family: 'random' };
    }
    case 'getvar': return { node: textual(variableNode(variables, first, 'local')), family: 'variable' };
    case 'getglobalvar': return { node: textual(variableNode(variables, first, 'global')), family: 'variable' };
    case 'setvar': return { node: silent({ host: ['setvar', first.trim(), second, { quote: { __scope: 'local' } }] }), family: 'variable' };
    case 'setglobalvar': return { node: silent({ host: ['setvar', first.trim(), second, { quote: { __scope: 'global' } }] }), family: 'variable' };
    case 'addvar': return { node: silent({ host: ['addvar', first.trim(), second, { quote: { __scope: 'local' } }] }), family: 'variable' };
    case 'addglobalvar': return { node: silent({ host: ['addvar', first.trim(), second, { quote: { __scope: 'global' } }] }), family: 'variable' };
    case 'incvar': return { node: { host: ['incvar', first.trim(), 1, { quote: { __scope: 'local' } }] }, family: 'variable' };
    case 'decvar': return { node: { host: ['decvar', first.trim(), 1, { quote: { __scope: 'local' } }] }, family: 'variable' };
    case 'incglobalvar': return { node: { host: ['incvar', first.trim(), 1, { quote: { __scope: 'global' } }] }, family: 'variable' };
    case 'decglobalvar': return { node: { host: ['decvar', first.trim(), 1, { quote: { __scope: 'global' } }] }, family: 'variable' };
    case 'outlet': return { node: { host: ['outlet', first.trim()] }, family: 'card' };
    case 'xbgetvar': return { node: { host: ['format', { host: ['getvar', first.trim(), { quote: { system: 'xiaobaix', scope: 'state' } }, null] }, 'json'] }, family: 'variable' };
    case 'xbgetvar_yaml': return { node: { host: ['format', { host: ['getvar', first.trim(), { quote: { system: 'xiaobaix', scope: 'state' } }, null] }, 'yaml'] }, family: 'variable' };
    case 'xbgetvar_yaml_idx': return { node: { host: ['format', { host: ['getvar', first.trim(), { quote: { system: 'xiaobaix', scope: 'state' } }, null] }, 'yaml-index'] }, family: 'variable' };
    default: break;
  }
  const scoped = /^(get|format)_(chat|message|global|character|preset|script)_variable$/.exec(key);
  if (scoped) {
    const node = variableNode(variables, first, VARIABLE_SCOPES[scoped[2]!]!);
    return { node: { host: ['format', node, scoped[1] === 'format' ? 'yaml' : 'json'] }, family: 'variable' };
  }
  return null;
}

const textual = (node: LogicNode): LogicNode => ({ host: ['format', node, 'text'] });
const silent = (node: LogicNode): LogicNode => ({ seq: [node, ''] });

export interface MacroPart {
  text?: string;
  node?: LogicNode;
  raw: string;
  offset: number;
  family?: MacroHit['family'];
}

const TAG_IDENTITY = /<(user|bot|char|charifnotgroup|group)>/gi;

/** Splits text into literal runs and compiled macros. Macros may nest (`{{setvar::a::{{roll:d6}}}}`). */
export function splitMacros(text: string, variables: VariableMapping): { parts: MacroPart[]; unknown: string[] } {
  const parts: MacroPart[] = [];
  const unknown: string[] = [];
  let cursor = 0;
  let literalStart = 0;
  const pushLiteral = (end: number) => {
    if (end > literalStart) pushTagged(text.slice(literalStart, end), literalStart, parts);
  };
  while (cursor < text.length) {
    const open = text.indexOf('{{', cursor);
    if (open < 0) break;
    const close = matchClose(text, open);
    if (close < 0) break;
    const inner = text.slice(open + 2, close);
    const hit = compileNested(inner, variables);
    if (hit) {
      pushLiteral(open);
      parts.push({ node: hit.node, raw: text.slice(open, close + 2), offset: open, family: hit.family });
      literalStart = close + 2;
      cursor = close + 2;
    } else {
      if (/^[\w\p{L}]+(?:::|$)/u.test(inner)) unknown.push(inner.slice(0, 80));
      cursor = open + 2;
    }
  }
  pushLiteral(text.length);
  return { parts, unknown };
}

function pushTagged(text: string, offset: number, parts: MacroPart[]): void {
  let last = 0;
  for (const match of text.matchAll(TAG_IDENTITY)) {
    // `<user>…</user>` is an XML section, not the legacy placeholder.
    if (text.includes(`</${match[1]}>`)) continue;
    if (match.index > last) parts.push({ text: text.slice(last, match.index), raw: '', offset: offset + last });
    parts.push({ node: match[1]!.toLowerCase() === 'user' ? { ctx: 'user' } : { ctx: 'char' }, raw: match[0], offset: offset + match.index, family: 'identity' });
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last), raw: '', offset: offset + last });
}

function matchClose(text: string, open: number): number {
  let depth = 0;
  for (let index = open; index < text.length - 1; index += 1) {
    if (text[index] === '{' && text[index + 1] === '{') {
      depth += 1;
      index += 1;
    } else if (text[index] === '}' && text[index + 1] === '}') {
      depth -= 1;
      if (depth === 0) return index;
      index += 1;
    }
  }
  return -1;
}

function compileNested(inner: string, variables: VariableMapping): MacroHit | null {
  if (!inner.includes('{{')) return compileMacro(inner, variables);
  const { name } = splitArgs(inner);
  const probe = compileMacro(inner.replace(/\{\{[\s\S]*?\}\}/g, 'x'), variables);
  if (!probe) return null;
  // Arguments holding macros become computed strings.
  const args = inner.slice(inner.indexOf(name) + name.length).replace(/^::?/, '').split(/::(?![^{]*\}\})/);
  const nodes = args.map((arg): LogicNode => {
    const parts = splitMacros(arg, variables).parts;
    if (parts.length === 1 && parts[0]!.text !== undefined) return parts[0]!.text;
    return { text: parts.map((part) => part.text ?? part.node ?? '') };
  });
  const key = name.toLowerCase();
  const scope = /global/.test(key) ? 'global' : 'local';
  const op = key.replace('global', '');
  if (/^(?:set|add)var$/.test(op)) return { node: silent({ host: [op, nodes[0] ?? '', nodes[1] ?? '', { quote: { __scope: scope } }] }), family: 'variable' };
  if (op === 'getvar') return { node: textual({ host: ['getvar', nodes[0] ?? '', { quote: { scope } }, null] }), family: 'variable' };
  if (key === 'xbgetvar' || key === 'xbgetvar_yaml' || key === 'xbgetvar_yaml_idx') {
    const format = key === 'xbgetvar' ? 'json' : key === 'xbgetvar_yaml' ? 'yaml' : 'yaml-index';
    return { node: { host: ['format', { host: ['getvar', nodes[0] ?? '', { quote: { system: 'xiaobaix', scope: 'state' } }, null] }, format] }, family: 'variable' };
  }
  if (op === 'roll') return { node: { host: ['roll', nodes[0] ?? ''] }, family: 'random' };
  if (op === 'random' || op === 'pick') return { node: { host: [op === 'pick' ? 'pick' : 'choose', { arr: nodes }] }, family: 'random' };
  return null;
}

/** Only user/char placeholders: such text stays a plain file and is substituted when served. */
export function isPlainText(parts: MacroPart[]): boolean {
  return parts.every((part) => part.text !== undefined || part.family === 'identity');
}
