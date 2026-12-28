/** Cleaning up what a model has written before anybody else reads it, and telling what only the director may know from the rest. */

/** The most a brief may say. */
export const BRIEF_CHARS = 1200;
/** So many characters in a row out of the hidden part of an outline are no accident. */
const LEAK_CHARS = 18;

export const clip = (text: unknown, max: number): string => { const source = String(text ?? '').trim(); return source.length > max ? `${source.slice(0, Math.max(0, max - 1))}…` : source; };
export const whole = (value: unknown, least: number, most: number, otherwise: number): number => { const number = Math.trunc(Number(value ?? NaN)); return Number.isFinite(number) ? Math.max(least, Math.min(most, number)) : otherwise; };
export const isDict = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
export const tidy = (text: string): string => text.replace(/\r\n?/g, '\n').replace(/[ \t\u3000]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

/** The text of a set of rules, without the lines that only name it. */
export const rulesOf = (text: string): string => text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/^---\n[\s\S]*?\n---[ \t]*(?:\n|$)/, '').trim();

/** Blocks a model brings along out of habit: its thinking, updates of variables, styles and scripts. One that was never closed goes too. */
export const stripBlocks = (text: string): string => text
  .replace(/<(thinking|think|reasoning|thought)\b[^>]*>[\s\S]*?<\/\1>/gi, '').replace(/<UpdateVariable>[\s\S]*?(?:<\/UpdateVariable>|$)/gi, '').replace(/<(style|script)\b[\s\S]*?(?:<\/\1>|$)/gi, '');

/** The player's character by name. The card's own name is left alone: in a story of many it is often nobody's. */
export const nameUser = (text: string, user: string): string => { const name = user.trim() || '主角'; return text.replace(/\{\{\s*user\s*\}\}/gi, () => name).replace(/<user>/gi, () => name); };
/** Whatever else looks like a command to some host is still legible and does nothing. */
export const defuse = (text: string): string => text.replace(/\{\{/g, '｛｛').replace(/\}\}/g, '｝｝').replace(/<%/g, '＜%').replace(/%>/g, '%＞').replace(/<(\/?)(bot|char|group|charifnotgroup)>/gi, '＜$1$2＞');

/** What section C keeps from everybody but the director. The clock beside it may be seen. */
export function hiddenTruth(outline: string): string {
  const mark = '后台完整实情';
  const start = outline.indexOf(mark);
  if (start < 0) return '';
  const from = start + mark.length;
  let end = outline.indexOf('客观推进时钟', from);
  if (end < 0) { const next = /\n#{1,4}[ \t]*板块[ \t]*[D-Ed-e]/.exec(outline.slice(from)); end = next ? from + next.index : Math.min(outline.length, from + 4000); }
  return outline.slice(from, end);
}

/** A text without its spaces and markup, and where each character stood. */
function pack(source: string): { text: string; at: number[] } {
  let text = '';
  const at: number[] = [];
  for (let index = 0; index < source.length; index += 1) { const char = source.charAt(index); if (/[\s*_`#>~]/.test(char)) continue; text += char; at.push(index); }
  return { text, at };
}
const ENDS = '。！？!?；;\n';
/** Takes out every sentence that copies from the hidden part of the outline. Names and single facts are too short to count. */
export function removeLeaks(text: string, outline: string, span = LEAK_CHARS): { text: string; leaks: number } {
  const hidden = pack(hiddenTruth(outline)).text;
  if (hidden.length < span || text.length < span) return { text, leaks: 0 };
  const grams = new Set<string>();
  for (let index = 0; index + span <= hidden.length; index += 1) grams.add(hidden.slice(index, index + span));
  const packed = pack(text);
  const cuts: [number, number][] = [];
  let leaks = 0;
  for (let index = 0; index + span <= packed.text.length; index += 1) {
    if (!grams.has(packed.text.slice(index, index + span))) continue;
    let end = index + span;
    while (end < packed.text.length && grams.has(packed.text.slice(end - span + 1, end + 1))) end += 1;
    leaks += 1;
    let from = packed.at[index]!;
    let to = packed.at[end - 1]! + 1;
    const first = from;
    while (from > 0 && !ENDS.includes(text.charAt(from - 1)) && text.charAt(from - 1) !== '】') from -= 1;
    while (from < first && /[：:\s]/.test(text.charAt(from))) from += 1;
    while (to < text.length && !ENDS.includes(text.charAt(to))) to += 1;
    if (to < text.length && text.charAt(to) !== '\n') to += 1;
    const last = cuts.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to); else cuts.push([from, to]);
    index = end - 1;
  }
  if (!cuts.length) return { text, leaks: 0 };
  let out = text;
  for (const [from, to] of cuts.reverse()) out = out.slice(0, from) + out.slice(to);
  return { text: tidy(out), leaks };
}

function cutLine(line: string, target: number): string {
  if (target >= line.length) return line;
  const keep = Math.max(1, target - 1);
  for (let index = keep - 1; index >= Math.floor(keep * 0.6); index -= 1) if ('。！？!?；;，,、'.includes(line.charAt(index))) return `${line.slice(0, index + 1).replace(/[，,、；;]$/, '')}…`;
  return `${line.slice(0, keep)}…`;
}
/** Shortens the longest paragraph first, at a pause, so that every column keeps its beginning. */
export function clampBrief(text: string, max = BRIEF_CHARS): string {
  const source = tidy(text);
  if (source.length <= max) return source;
  const lines = source.split('\n');
  const LEAST = 26;
  for (let guard = 0; guard < 400; guard += 1) {
    const over = lines.join('\n').length - max;
    if (over <= 0) break;
    const longest = lines.reduce((best, line, index) => (line.length > lines[best]!.length ? index : best), 0);
    const line = lines[longest]!;
    if (line.length <= LEAST) break;
    lines[longest] = cutLine(line, Math.max(LEAST, line.length - over));
    if (lines[longest]!.length >= line.length) break;
  }
  const out = lines.join('\n');
  return out.length > max ? `${out.slice(0, max - 1).trimEnd()}…` : out;
}

/** A brief as it was written, into one that may be laid before the writer. Truths a character's mood depends on stay in it: the text itself says what must not be spoken aloud. */
export function cleanBrief(text: string, user: string, max = BRIEF_CHARS): string {
  const body = stripBlocks(text).replace(/^[ \t]*```[A-Za-z0-9_-]*[ \t]*$/gm, '');
  return clampBrief(defuse(nameUser(body, user)).replace(/<\/?[A-Za-z_][^<>\n]{0,120}>/g, ''), max);
}

/** Where the brace opened at `from` closes again, or -1. */
function closing(text: string, from: number): number {
  let depth = 0;
  let quoted = false;
  for (let index = from; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) { if (char === '\\') index += 1; else if (char === '"') quoted = false; continue; }
    if (char === '"') quoted = true; else if (char === '{') depth += 1; else if (char === '}' && (depth -= 1) === 0) return index;
  }
  return -1;
}
/** Models leave a comma too many, and put real line breaks inside a string. */
function parseLoose(text: string): unknown {
  try { return JSON.parse(text); } catch (error) {
    let out = '';
    let quoted = false;
    for (let index = 0; index < text.length; index += 1) {
      const char = text[index]!;
      if (quoted) { if (char === '\\') { out += char + (text[index + 1] ?? ''); index += 1; continue; } if (char === '"') quoted = false; out += char === '\n' ? '\\n' : char === '\r' ? '' : char === '\t' ? '\\t' : char; continue; }
      if (char === '"') quoted = true;
      if (char === ',' && /^\s*[}\]]/.test(text.slice(index + 1, index + 200))) continue;
      out += char;
    }
    try { return JSON.parse(out); } catch { throw error; }
  }
}
/** The first object found in a reply, whatever was said around it. One that was begun and cannot be read is an error: a smaller object inside it is not what was handed in. */
export function objectIn(text: string): { value: Record<string, unknown>; error: '' } | { value: null; error: string } {
  const fenced = [...text.matchAll(/```(?:json)?[ \t]*\r?\n?([\s\S]*?)```/gi)].map((match) => match[1]!);
  let error = '里面没有 JSON 对象';
  for (const body of [...fenced, text]) {
    for (let from = body.indexOf('{'), tries = 0; from >= 0 && tries < 12; tries += 1) {
      const end = closing(body, from);
      const begun = /^\{\s*"/.test(body.slice(from, from + 80));
      if (end < 0 && begun) { error = '最外层的 { 没有合上'; break; }
      if (end >= 0) try { const value = parseLoose(body.slice(from, end + 1)); if (isDict(value)) return { value, error: '' }; } catch (problem) { error = (problem as Error).message; }
      from = body.indexOf('{', (begun ? end : from) + 1);
    }
  }
  return { value: null, error };
}

/** What stands between a tag and its end. `closed` is false when the end never came. */
export function tagBody(text: string, name: string): { body: string; closed: boolean } | null {
  const open = new RegExp(`<${name}>`, 'i').exec(text);
  if (!open) return null;
  const rest = text.slice(open.index + open[0].length);
  const end = new RegExp(`</${name}\\s*>`, 'i').exec(rest);
  return end ? { body: rest.slice(0, end.index).trim(), closed: true } : { body: rest.trim(), closed: false };
}
