/** Tolerant literal parsing shared by the compiler, the save importer and the card runtime. */
import YAML from 'js-yaml';
import JSON5 from 'json5';
import { parse as parseToml } from 'smol-toml';
import { isForbiddenKey, isPlainObject, type Json } from './logic';

/** Dates, undefined and exotic objects become plain JSON; prototype keys are dropped. */
export function toJson(value: unknown): Json {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return Number(value);
  if (value instanceof Date) {
    const text = value.toISOString();
    return text.endsWith('T00:00:00.000Z') ? text.slice(0, 10) : text;
  }
  if (Array.isArray(value)) return value.map(toJson);
  if (typeof value !== 'object') return null;
  const out: Record<string, Json> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (!isForbiddenKey(key) && item !== undefined) out[key] = toJson(item);
  }
  return out;
}

export function stripFence(text: string): string {
  const trimmed = text.trim().replace(/^\uFEFF/, '');
  const match = /^```[\w-]*[ \t]*\r?\n([\s\S]*?)\r?\n?```$/.exec(trimmed);
  return match ? match[1]!.trim() : trimmed;
}

export interface ParsedDocument {
  value: Record<string, Json>;
  format: 'json' | 'json5' | 'yaml' | 'toml';
}

/** Parses a variable tree written in any of the formats card authors use. Null when it is not a tree at all. */
export function parseTree(source: string): ParsedDocument | null {
  const text = stripFence(source).replace(/^<!--[\s\S]*?-->\s*/, '');
  if (!text) return null;
  const attempts: [ParsedDocument['format'], () => unknown][] = text.startsWith('{') || text.startsWith('[')
    ? [['json', () => JSON.parse(text)], ['json5', () => JSON5.parse(text)], ['yaml', () => YAML.load(text)], ['toml', () => parseToml(text)]]
    : [['yaml', () => YAML.load(text)], ['toml', () => parseToml(text)], ['json5', () => JSON5.parse(text)]];
  if (/^\s*\[[\w.\u4e00-\u9fff"' -]+\]\s*$/m.test(text) && /^\s*[^\s:=]+\s*=/m.test(text)) attempts.unshift(['toml', () => parseToml(text)]);
  for (const [format, parse] of attempts) {
    try {
      const value = toJson(parse());
      if (isPlainObject(value) && Object.keys(value).length > 0) return { value: value as Record<string, Json>, format };
    } catch {
      // Try the next dialect.
    }
  }
  return null;
}

const ARITHMETIC = /^[\d\s+\-*/().%]+$/;

/** Evaluates `3 * (2 + 1)`-style literals with a tiny recursive-descent parser. */
export function parseArithmetic(source: string): number | null {
  if (!ARITHMETIC.test(source) || !/\d/.test(source)) return null;
  let index = 0;
  const skip = () => {
    while (source[index] === ' ' || source[index] === '\t') index += 1;
  };
  const primary = (): number => {
    skip();
    if (source[index] === '-') { index += 1; return -primary(); }
    if (source[index] === '+') { index += 1; return primary(); }
    if (source[index] === '(') {
      index += 1;
      const value = sum();
      skip();
      if (source[index] !== ')') throw new Error('paren');
      index += 1;
      return value;
    }
    const match = /^\d+(?:\.\d+)?|^\.\d+/.exec(source.slice(index));
    if (!match) throw new Error('number');
    index += match[0].length;
    return Number(match[0]);
  };
  const product = (): number => {
    let value = primary();
    for (;;) {
      skip();
      const op = source[index];
      if (op !== '*' && op !== '/' && op !== '%') return value;
      index += 1;
      const right = primary();
      value = op === '*' ? value * right : op === '/' ? value / right : value % right;
    }
  };
  const sum = (): number => {
    let value = product();
    for (;;) {
      skip();
      const op = source[index];
      if (op !== '+' && op !== '-') return value;
      index += 1;
      const right = product();
      value = op === '+' ? value + right : value - right;
    }
  };
  try {
    const value = sum();
    skip();
    return index === source.length && Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

/** Interprets one command argument the way the variable frameworks do: literal, JSON, JSON5, arithmetic, YAML, text. */
export function parseLiteral(source: string): Json {
  const text = source.trim();
  if (text === 'true') return true;
  if (text === 'false') return false;
  if (text === 'null') return null;
  if (text === 'undefined' || text === '') return null;
  try {
    return toJson(JSON.parse(text));
  } catch {
    // Not strict JSON.
  }
  if (/^[[{"'\-.\d]/.test(text)) {
    try {
      return toJson(JSON5.parse(text));
    } catch {
      // Not JSON5 either.
    }
  }
  const arithmetic = parseArithmetic(text);
  if (arithmetic !== null) return Number(arithmetic.toPrecision(12));
  if (/^[[{]/.test(text)) {
    try {
      return toJson(YAML.load(text));
    } catch {
      // Fall through to text.
    }
  }
  return text.replace(/^(["'`])([\s\S]*)\1$/, '$2').trim();
}

export function parseLooseJson(source: string): Json | undefined {
  const text = stripFence(source);
  try {
    return toJson(JSON.parse(text));
  } catch {
    try {
      return toJson(JSON5.parse(text));
    } catch {
      return undefined;
    }
  }
}

export function dumpYaml(value: unknown, options: { flow?: number } = {}): string {
  if (value === undefined) return '';
  if (value === null || typeof value !== 'object') return String(value);
  return YAML.dump(value, { lineWidth: -1, noRefs: true, flowLevel: options.flow ?? -1, quotingType: '"' }).trimEnd();
}

/** The same, with each list item's number beside it. */
export function indexedYaml(value: unknown): string { return Array.isArray(value) ? value.map((item, index) => `${dumpYaml([item])}  # [${index}]`).join('\n') : dumpYaml(value); }

/** Deep merge where later sources win; arrays are replaced, matching how variable frameworks combine books. */
export function mergeTrees(target: Record<string, Json>, source: Record<string, Json>): Record<string, Json> {
  for (const [key, value] of Object.entries(source)) {
    if (isForbiddenKey(key)) continue;
    const current = target[key];
    if (isPlainObject(value) && isPlainObject(current)) mergeTrees(current as Record<string, Json>, value as Record<string, Json>);
    else target[key] = structuredClone(value);
  }
  return target;
}

export function equalJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === (b as unknown[]).length && a.every((item, index) => equalJson(item, (b as unknown[])[index]));
  const left = Object.keys(a as object);
  const right = Object.keys(b as object);
  return left.length === right.length && left.every((key) => Object.prototype.hasOwnProperty.call(b, key) && equalJson((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}
