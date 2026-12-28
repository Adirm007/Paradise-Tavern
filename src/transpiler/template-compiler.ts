/**
 * Card text (macros + embedded script tags + `@@` decorators) → static text or a Paradise Logic template.
 */
import { onePerGroup, type PromptBlock } from '../shared/prompts';
import type { LogicNode, LogicTemplate } from '../shared/logic';
import {
  JsFrontend, mergeText, simplifyTruth, staticTruth, type CompileIssue, type FrontendOptions, type SourceMapSpan, type SymbolBinding,
} from './js-frontend';
import { isPlainText, splitMacros as parseMacros, type MacroPart } from './macros';
import { expandEvents, hasEvents } from './xiaobaix';

/** A host format is independent of the store it reads. Preserve the macro family's
 * own address even when another store also declares the exact same key. */
function splitMacros(text: string, variables: FrontendOptions['variables']) {
  const parsed = parseMacros(text, variables);
  for (const part of parsed.parts) {
    if (part.family !== 'variable') continue;
    const macro = /^\{\{\s*(xbgetvar(?:_yaml(?:_idx)?)?|(?:get|format)_(character|script|preset|message)_variable)\s*(?:::?|\s+)\s*([\s\S]*?)\}\}$/i.exec(part.raw);
    const op = part.node;
    if (!macro || !op || typeof op !== 'object' || Array.isArray(op) || !Array.isArray(op.host) || op.host[0] !== 'format') continue;
    const scope = macro[2]?.toLowerCase();
    const path = macro[3]!.trim();
    if (scope === 'message' && /^(?:stat_data|display_data|delta_data|schema)(?:[.[]|$)/.test(path)) continue;
    const ref = scope ? { system: 'helper', scope } : { system: 'xiaobaix', scope: 'state' };
    op.host[1] = { host: ['getvar', path, { quote: ref }, null] };
  }
  return parsed;
}

export interface Decorators {
  /** Compiled `@@if` conditions; all must hold. */
  when: LogicNode[];
  flags: Set<string>;
  regex: { name: string; value: string }[];
}

export interface CompiledText {
  kind: 'static' | 'template';
  text: string;
  body: LogicTemplate;
  decorators: Decorators;
  issues: CompileIssue[];
  externals: Set<string>;
  includes: Set<string>;
  definitions: Set<string>;
  unknownMacros: string[];
  hasScript: boolean;
  macros: number;
}

const KNOWN_DECORATORS = new Set([
  '@@activate', '@@dont_activate', '@@message_formatting', '@@generate_before', '@@generate_after', '@@render_before', '@@render_after',
  '@@dont_preload', '@@initial_variables', '@@always_enabled', '@@only_preload', '@@preload', '@@iframe', '@@preprocessing', '@@if', '@@private',
]);

/** Decorators only count at the very top, one per line; `@@@` escapes a literal `@@`. */
export function splitDecorators(source: string): { lines: { name: string; value: string; offset: number }[]; body: string; offset: number } {
  const lines: { name: string; value: string; offset: number }[] = [];
  let offset = 0;
  while (source.startsWith('@@', offset)) {
    if (source.startsWith('@@@', offset)) return { lines, body: source.slice(offset + 1), offset: offset + 1 };
    const end = source.indexOf('\n', offset);
    const line = source.slice(offset, end < 0 ? source.length : end).replace(/\r$/, '');
    const name = /^@@[A-Za-z_]+/.exec(line)?.[0];
    if (!name || !KNOWN_DECORATORS.has(name)) break;
    lines.push({ name, value: line.slice(name.length).trim(), offset: offset + name.length + 1 });
    offset = end < 0 ? source.length : end + 1;
  }
  return { lines, body: source.slice(offset), offset };
}

interface Token {
  kind: 'text' | 'code' | 'output';
  value: string;
  offset: number;
}

const OPENERS = new Set(['<%', '<%_', '<%=', '<%-', '<%#']);
const TOKEN = /<%%|%%>|<%=|<%-|<%_|<%#|<%|%>|-%>|_%>/g;

/** Tokenises exactly like the reference template engine, including its whitespace slurping and nesting rules. */
export function tokenizeTemplate(source: string): { tokens: Token[]; error: { message: string; offset: number } | null } {
  // Whitespace slurping shifts offsets, so do it on a copy and remember where each kept character came from.
  const origin: number[] = [];
  let text = '';
  const slurp = /[ \t]*<%_|_%>[ \t]*/g;
  let last = 0;
  const copy = (from: number, to: number) => {
    for (let index = from; index < to; index += 1) origin.push(index);
    text += source.slice(from, to);
  };
  for (const match of source.matchAll(slurp)) {
    const tagAt = match[0].startsWith('_%>') ? match.index : match.index + match[0].length - 3;
    copy(last, match.index);
    copy(tagAt, tagAt + 3);
    last = match.index + match[0].length;
  }
  copy(last, source.length);
  origin.push(source.length);

  const raw: { value: string; at: number }[] = [];
  let cursor = 0;
  for (const match of text.matchAll(TOKEN)) {
    if (match.index > cursor) raw.push({ value: text.slice(cursor, match.index), at: cursor });
    raw.push({ value: match[0], at: match.index });
    cursor = match.index + match[0].length;
  }
  if (cursor < text.length) raw.push({ value: text.slice(cursor), at: cursor });

  const tokens: Token[] = [];
  let truncate = false;
  let literal = false;
  const pushText = (value: string, at: number) => {
    let start = at;
    let out = value;
    if (truncate) {
      const trimmed = out.replace(/^(?:\r\n|\r|\n)/, '');
      start += out.length - trimmed.length;
      out = trimmed;
      truncate = false;
    }
    if (out) tokens.push({ kind: 'text', value: out, offset: origin[start] ?? source.length });
  };
  for (let index = 0; index < raw.length; index += 1) {
    const token = raw[index]!;
    if (token.value === '<%%' || token.value === '%%>') {
      // The reference engine enters a literal mode until the next plain closer; text in between is output as is.
      tokens.push({ kind: 'text', value: token.value === '<%%' ? '<%' : '%>', offset: origin[token.at]! });
      literal = true;
      continue;
    }
    if (!OPENERS.has(token.value)) {
      if (/^[-_]?%>$/.test(token.value)) {
        // Printed only when it ends an escaped literal; a stray closer produces nothing.
        if (literal) pushText(token.value, token.at);
        literal = false;
        truncate = token.value !== '%>';
      } else pushText(token.value, token.at);
      continue;
    }
    let depth = 1;
    let content = '';
    let end = index + 1;
    const contentAt = raw[index + 1]?.at ?? token.at + token.value.length;
    for (; end < raw.length; end += 1) {
      const inner = raw[end]!.value;
      if (inner.startsWith('<%') && inner !== '<%%' && OPENERS.has(inner)) depth += 1;
      else if (inner.endsWith('%>') && inner !== '%%>' && /^[-_]?%>$/.test(inner)) {
        depth -= 1;
        if (depth === 0) break;
      }
      content += inner;
    }
    if (depth !== 0) return { tokens, error: { message: `脚本标签 ${token.value} 没有闭合`, offset: origin[token.at]! } };
    const closer = raw[end]!.value;
    truncate = closer !== '%>';
    if (token.value !== '<%#') {
      tokens.push({ kind: token.value === '<%=' || token.value === '<%-' ? 'output' : 'code', value: content, offset: origin[contentAt] ?? 0 });
    }
    index = end;
  }
  return { tokens, error: null };
}

interface Program {
  source: string;
  spans: SourceMapSpan[];
  texts: string[];
  symbols: Record<string, SymbolBinding>;
  macros: number;
  unknown: string[];
}

/** Rebuilds the single JavaScript program the reference engine would run, with text as `__t(n)` calls. */
function assemble(tokens: Token[], options: FrontendOptions): Program {
  let source = '';
  const spans: SourceMapSpan[] = [];
  const texts: string[] = [];
  const symbols: Record<string, SymbolBinding> = {};
  const unknown: string[] = [];
  let macros = 0;
  const addText = (text: string) => {
    texts.push(text);
    source += `    ; __t(${texts.length - 1})\n`;
  };
  const addNode = (node: LogicNode) => {
    const name = `__m${Object.keys(symbols).length}`;
    symbols[name] = { kind: 'logic', node };
    source += `    ; __o(${name})\n`;
    macros += 1;
  };
  for (const token of tokens) {
    if (token.kind === 'text') {
      const split = splitMacros(token.value, options.variables);
      unknown.push(...split.unknown);
      for (const part of split.parts) {
        if (part.text !== undefined) addText(part.text);
        else addNode(part.node!);
      }
      continue;
    }
    let code = token.value;
    if (code.includes('{{')) code = inlineMacros(code, options, symbols, () => { macros += 1; });
    if (code.lastIndexOf('//') > code.lastIndexOf('\n')) code += '\n';
    if (token.kind === 'output') {
      code = code.replace(/;(\s*$)/, '$1');
      source += '    ; __o(';
      spans.push({ from: source.length, to: source.length + code.length, origin: token.offset });
      source += `${code})\n`;
    } else {
      source += '    ; ';
      spans.push({ from: source.length, to: source.length + code.length, origin: token.offset });
      source += `${code}\n`;
    }
  }
  return { source, spans, texts, symbols, macros, unknown };
}

/**
 * Macros inside script tags are textual substitutions that happen before the script runs. Inside string
 * literals they become concatenation; bare ones become a value parsed the way the substituted text would be.
 */
function inlineMacros(code: string, options: FrontendOptions, symbols: Record<string, SymbolBinding>, count: () => void): string {
  let out = '';
  let quote: string | null = null;
  let index = 0;
  while (index < code.length) {
    const ch = code[index]!;
    if (quote && ch === '\\') {
      out += code.slice(index, index + 2);
      index += 2;
      continue;
    }
    if (ch === '{' && code[index + 1] === '{') {
      const parts = splitMacros(code.slice(index), options.variables).parts;
      const first = parts[0];
      if (first?.node !== undefined && first.offset === 0) {
        const name = `__m${Object.keys(symbols).length}`;
        count();
        if (quote) {
          symbols[name] = { kind: 'logic', node: { text: [first.node] } };
          out += quote === '`' ? `\${${name}}` : `${quote}+${name}+${quote}`;
        } else {
          symbols[name] = { kind: 'logic', node: { host: ['literal', { text: [first.node] }] } };
          out += name;
        }
        index += first.raw.length;
        continue;
      }
    }
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'" || ch === '`') quote = ch;
    out += ch;
    index += 1;
  }
  return out;
}

export function compileExpression(source: string, options: FrontendOptions): { node: LogicNode; issues: CompileIssue[]; externals: Set<string> } {
  const symbols: Record<string, SymbolBinding> = {};
  const code = source.includes('{{') ? inlineMacros(source, options, symbols, () => undefined) : source;
  const frontend = new JsFrontend(code.replace(/;\s*$/, ''), { ...options, symbols: { ...options.symbols, ...symbols } });
  const outcome = frontend.expression();
  return { node: outcome.body[0] ?? false, issues: outcome.issues, externals: outcome.externals };
}

function shiftIssues(issues: CompileIssue[], lineOffset: number, columnOffset = 0): CompileIssue[] {
  return issues.map((issue) => ({ ...issue, line: issue.line + lineOffset, column: issue.line === 1 ? issue.column + columnOffset : issue.column }));
}

export function compileText(source: string, options: FrontendOptions): CompiledText {
  const { lines, body: written, offset } = splitDecorators(source);
  const events = hasEvents(written) ? expandEvents(written) : null;
  const body = events?.text ?? written;
  const decorators: Decorators = { when: [], flags: new Set(), regex: [] };
  const issues: CompileIssue[] = [];
  const externals = new Set<string>();
  const lineOf = (position: number) => source.slice(0, position).split('\n').length - 1;
  for (const line of lines) {
    if (line.name === '@@if') {
      const compiled = compileExpression(line.value, options);
      issues.push(...shiftIssues(compiled.issues, lineOf(line.offset), 5));
      compiled.externals.forEach((name) => externals.add(name));
      const node = simplifyTruth(compiled.node);
      if (staticTruth(node) !== true) decorators.when.push(node);
      continue;
    }
    decorators.flags.add(line.name.slice(2));
    if (line.value) decorators.regex.push({ name: line.name.slice(2), value: line.value });
  }

  /** Where a position in the text that was compiled sits in the text the author wrote. */
  const place = (at: number) => { const head = written.slice(0, events ? events.origin(at) : at).split('\n'); return { line: lineOf(offset) + head.length, column: head.at(-1)!.length + 1 }; };
  const offsetAt = (line: number, column: number) => body.split('\n').slice(0, line - 1).reduce((sum, item) => sum + item.length + 1, 0) + column - 1;
  events?.issues.forEach((issue) => { const head = written.slice(0, issue.offset).split('\n'); issues.push({ code: 'syntax', message: issue.message, line: lineOf(offset) + head.length, column: head.at(-1)!.length + 1, snippet: issue.snippet }); });

  const result: CompiledText = {
    kind: 'static', text: body, body: [], decorators, issues, externals, includes: new Set(), definitions: new Set(), unknownMacros: [], hasScript: false, macros: 0,
  };
  const { tokens, error } = tokenizeTemplate(body);
  if (error) {
    issues.push({ code: 'syntax', message: error.message, ...place(error.offset), snippet: body.slice(error.offset, error.offset + 200) });
    return result;
  }
  result.hasScript = tokens.some((token) => token.kind !== 'text');
  if (!result.hasScript) {
    const parts: MacroPart[] = [];
    for (const token of tokens) {
      const split = splitMacros(token.value, options.variables);
      parts.push(...split.parts);
      result.unknownMacros.push(...split.unknown);
    }
    result.macros = parts.filter((part) => part.node !== undefined).length;
    if (isPlainText(parts)) {
      result.text = tokens.map((token) => token.value).join('');
      return result;
    }
    result.kind = 'template';
    result.body = mergeText(parts.map((part) => (part.text !== undefined ? part.text : typeof part.node === 'string' ? part.node : { out: part.node! })));
    return result;
  }

  const program = assemble(tokens, options);
  const frontend = new JsFrontend(program.source, { ...options, symbols: { ...options.symbols, ...program.symbols } }, { original: body, spans: program.spans, texts: program.texts });
  const outcome = frontend.program();
  issues.push(...outcome.issues.map((issue) => ({ ...issue, ...place(offsetAt(issue.line, issue.column)) })));
  outcome.externals.forEach((name) => externals.add(name));
  result.includes = outcome.includes;
  result.definitions = outcome.definitions;
  result.unknownMacros = program.unknown;
  result.macros = program.macros;
  result.kind = 'template';
  result.body = mergeText(flattenBlocks(outcome.body));
  if (result.body.every((node) => typeof node === 'string')) {
    result.kind = 'static';
    result.text = result.body.join('');
  }
  return result;
}

/** Disabled paragraphs participate in symbol discovery but are evaluated only on activation.
 * An edit or switch change can reuse the same host for the whole ordered preset. */
export function compilePreset(blocks: readonly PromptBlock[], options: FrontendOptions) {
  const ordered = onePerGroup([...blocks]);
  const shared = new Set(options.shared);
  const first = ordered.map(preset => {
    const compiled = compileText(preset.text, options);
    for (const name of compiled.definitions) shared.add(name);
    return { preset, compiled };
  });
  return { shared, blocks: first.map(({ preset, compiled }) => ({
    preset, compiled: [...compiled.externals].some(name => shared.has(name)) ? compileText(preset.text, { ...options, shared }) : compiled,
  })) };
}

/** A block that declares nothing is just grouping; inlining it lets adjacent text merge. */
function flattenBlocks(nodes: LogicNode[]): LogicNode[] {
  return nodes.flatMap((node) => {
    if (node !== null && typeof node === 'object' && !Array.isArray(node) && 'block' in node && Array.isArray(node.block)) {
      const inner = flattenBlocks(node.block);
      const declares = inner.some((item) => item !== null && typeof item === 'object' && !Array.isArray(item) && 'let' in item);
      return declares ? [{ block: inner }] : inner;
    }
    return [node];
  });
}
