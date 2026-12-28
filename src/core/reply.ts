/** One whole reply, taken apart for the story and put back together for the card's own page and rules. */
import { blockOf, flagLines, isFlag, PLANNING_TAG, PROTOCOL_TAG, takeReply, wrapReply, type LayoutRecord, type ReplyParts } from '../shared/layout';
import { readMessageProtocol, type OpError, type StateOp } from '../shared/state-ops';
import { isPlainObject, type Json } from '../shared/logic';
import { takeAsides, type Dresser } from './prose';
import type { Choice, Scene, Turn } from './story';

/** Pieces that offer the reader ways on. */
export const CHOICES = /^(?:options?|choices?|选项|行动选项|行动建议)$/i;

/** Ways on, however they were written down: a list, lines with numbers, or JSON. */
export const readChoices = (value: unknown): Choice[] => {
  const list = typeof value === 'string' ? (/^\s*\[/.test(value) ? (() => { try { return JSON.parse(value) as unknown[]; } catch { return value.split('\n'); } })() : value.split('\n')) : Array.isArray(value) ? value : [];
  return list.flatMap((item): Choice[] => {
    if (typeof item === 'string') { const label = item.replace(/^\s*(?:[-*•]|\d+[.、)）]|[A-Ha-h][.、)）])\s*/, '').trim(); return label ? [{ label }] : []; }
    if (!isPlainObject(item)) return [];
    const row = item as Record<string, unknown>;
    const label = String(row.label ?? row.text ?? row.title ?? '').trim();
    return label ? [{ label, ...(row.hint ?? row.check ?? row.cost ? { hint: String(row.hint ?? row.check ?? row.cost) } : {}), ...(row.action ? { action: String(row.action) } : {}) }] : [];
  });
};

export interface ReadReply {
  /** What a reader reads, with the marks that say where something happens and without anything wrapped around it. */
  prose: string;
  parts: ReplyParts;
  asides: { name: string; text: string }[];
  ops: StateOp[];
  errors: OpError[];
  init: Record<string, Json> | null;
}

/** Habits from single-reply cards are welcome: wrappers come off, update blocks and side pieces go where they belong, nothing is lost. */
export function readReply(layout: LayoutRecord, source: string): ReadReply {
  const found = readMessageProtocol(source);
  const taken = takeReply(layout, found.text);
  const plain = takeAsides(taken.prose);
  const own = new Set([...layout.parts.map((item) => item.name), ...layout.marks].map((name) => name.toLowerCase()));
  const parts = { ...taken.parts };
  const asides: ReadReply['asides'] = [];
  for (const { name, text } of [...plain.asides, ...taken.loose]) {
    if (!text.trim() || PROTOCOL_TAG.test(name)) continue;
    // Thinking aloud that the card merely hides has no use on its page either.
    if (own.has(name.toLowerCase()) && !(PLANNING_TAG.test(name) && !layout.parts.some((item) => item.name.toLowerCase() === name.toLowerCase())) && !(name in parts)) parts[name] = text; else asides.push({ name, text });
  }
  if (taken.stray) asides.push({ name: '正文以外', text: taken.stray });
  return { prose: plain.prose, parts, asides, ops: found.ops, errors: found.errors, init: found.init as Record<string, Json> | null };
}

/** Marks handed in on their own go to the end of the text, where the card asks for them. */
export function settleFlags(layout: LayoutRecord, prose: string, parts: ReplyParts): { prose: string; parts: ReplyParts } {
  const marks = flagLines(layout, parts).split('\n').filter((line) => line && !prose.includes(line));
  return { prose: [prose, marks.join('\n')].filter(Boolean).join('\n\n'), parts: Object.fromEntries(Object.entries(parts).filter(([name]) => !isFlag(layout, name))) };
}

const composed = (layout: LayoutRecord, turn: Turn): string => [wrapReply(layout, turn.prose, turn.info.parts ?? {}), turn.extra].filter(Boolean).join('\n\n');
/** A scene as the message the card's own page was written against. */
export const replyOf = (layout: LayoutRecord, turn: Turn): string => turn.info.raw ?? composed(layout, turn);
/** The same for the card's rules, which never need what a page script or an old log left around the story. */
export const messageOf = (layout: LayoutRecord, turn: Turn): string => (turn.prose ? composed(layout, turn) : turn.info.raw ?? '');

export const partsOf = (layout: LayoutRecord, turn: Turn): ReplyParts => turn.info.parts ?? readReply(layout, turn.info.raw ?? turn.prose).parts;

/** The pieces a reader may open beside the scene, under the names the card's own page gives them. */
export function sidePieces(layout: LayoutRecord, turn: Turn, dress: Dresser | null): { name: string; text: string }[] {
  return Object.entries(turn.info.parts ?? {}).flatMap(([name, text]) => {
    const part = layout.parts.find((item) => item.name === name);
    if (!text.trim() || part?.where === 'head' || part?.quiet || CHOICES.test(name)) return [];
    // What the author hides on their own page stays hidden here.
    if (dress && !dress.tidy(blockOf(name, text)).trim()) return [];
    return [{ name: part?.title ?? name, text }];
  });
}

const HEAD: [RegExp, 'time' | 'title' | 'place'][] = [[/time|date|clock|时间|日期|时刻|钟点/i, 'time'], [/title|chapter|story|标题|章|回目|剧情/i, 'title'], [/place|location|scene|地点|位置|场景/i, 'place']];
const headKind = (name: string) => HEAD.find(([pattern]) => pattern.test(name))?.[1];

/** A heading the writer left out is still the one of the scene before; a heading that was given says where and when. */
export function settleHeads(layout: LayoutRecord, parts: ReplyParts, before: Turn | null, scene: Scene): ReplyParts {
  const heads = layout.parts.filter((item) => item.where === 'head');
  if (!heads.length) return parts;
  const next = { ...parts };
  const old = heads.some((item) => !next[item.name]?.trim()) && before ? partsOf(layout, before) : {};
  for (const { name } of heads) {
    const kind = headKind(name);
    if (next[name]?.trim()) { if (kind) scene[kind] ??= next[name]!.trim(); continue; }
    const value = old[name]?.trim() || (kind ? scene[kind]?.trim() : '');
    if (value) next[name] = value;
  }
  return next;
}
