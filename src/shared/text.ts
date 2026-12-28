/** Text tools shared by lore search and memory recall: one tokenizer, one in-memory index. */

const STOP = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'was', 'are', 'you', 'his', 'her', 'she', 'him', 'they', 'have', 'has', 'not', 'but', 'from', 'then', 'what', 'who']);
const FUNCTION_CHARS = new Set([...'的了着过在是和与及或就都也还又很更最把被让给向从到对于而且但却因所以如果那这个些每某其之乎者吧吗呢啊呀哦嗯我你他她它们']);

const CJK = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}ー々';
const HAN_FIRST = new RegExp(`^[${CJK}]`, 'u');
/** Han is a letter too, so the word branch has to step around it: `第5回` is three runs, not two. */
const WORD_CHAR = `(?:(?![${CJK}])[\\p{L}\\p{N}])`;
const RUNS = new RegExp(`[${CJK}]+|${WORD_CHAR}+(?:['’.-]${WORD_CHAR}+)*`, 'gu');

export const normalize = (text: string): string => text.normalize('NFKC').toLowerCase();
/** What percent signs stand for, or the text as it is where they stand for themselves. */
export const decoded = (text: string): string => { try { return decodeURIComponent(text); } catch { return text; } };

/** Han and kana runs become bigrams (single characters stay whole), other scripts become words. */
export function tokenize(text: string): string[] {
  const out: string[] = [];
  for (const match of normalize(text).matchAll(RUNS)) {
    const run = match[0];
    if (!HAN_FIRST.test(run)) { if ((run.length > 1 || /\p{N}/u.test(run)) && !STOP.has(run)) out.push(run); continue; }
    const chars = [...run];
    if (chars.length === 1) { if (!FUNCTION_CHARS.has(run)) out.push(run); continue; }
    for (let index = 0; index + 1 < chars.length; index += 1) if (!(FUNCTION_CHARS.has(chars[index]!) && FUNCTION_CHARS.has(chars[index + 1]!))) out.push(chars[index]! + chars[index + 1]!);
  }
  return out;
}

/** FTS5 column text: tokens separated by spaces, matched as whole terms. */
export const gramText = (text: string): string => tokenize(text).join(' ');
export const ftsQuery = (tokens: string[]): string => [...new Set(tokens)].map((token) => `"${token.replace(/"/g, '""')}"`).join(' OR ');

export interface SearchField { text: string; weight: number }
interface IndexedDoc { id: string; length: number; terms: Map<string, number> }

/** BM25 over weighted fields. Good for a few thousand documents, which is what a card's lore amounts to. */
export class TextIndex {
  private readonly docs: IndexedDoc[] = [];
  private readonly postings = new Map<string, number[]>();
  private total = 0;

  add(id: string, fields: SearchField[]): void {
    const terms = new Map<string, number>();
    let length = 0;
    for (const field of fields) for (const token of tokenize(field.text)) { terms.set(token, (terms.get(token) ?? 0) + field.weight); length += field.weight; }
    const at = this.docs.push({ id, length, terms }) - 1;
    this.total += length;
    for (const token of terms.keys()) { const list = this.postings.get(token); if (list) list.push(at); else this.postings.set(token, [at]); }
  }

  search(query: string, limit = 10, accept?: (id: string) => boolean): { id: string; score: number }[] {
    const average = this.total / Math.max(1, this.docs.length);
    const scores = new Map<number, number>();
    for (const token of new Set(tokenize(query))) {
      const list = this.postings.get(token);
      if (!list) continue;
      const idf = Math.log(1 + (this.docs.length - list.length + 0.5) / (list.length + 0.5));
      for (const at of list) {
        const doc = this.docs[at]!;
        const tf = doc.terms.get(token)!;
        scores.set(at, (scores.get(at) ?? 0) + idf * ((tf * 2.2) / (tf + 1.2 * (0.35 + 0.65 * (doc.length / average)))));
      }
    }
    return [...scores].map(([at, score]) => ({ id: this.docs[at]!.id, score })).filter((item) => !accept || accept(item.id)).sort((a, b) => b.score - a.score).slice(0, limit);
  }

  get size(): number { return this.docs.length; }
}

/** The passage around the densest cluster of query terms. */
export function excerpt(text: string, query: string, size = 420): string {
  if (text.length <= size) return text.trim();
  const terms = [...new Set(tokenize(query))].slice(0, 40);
  const lower = normalize(text);
  if (lower.length !== text.length || !terms.length) return `${text.slice(0, size).trim()}…`;
  const hits: number[] = [];
  for (const term of terms) for (let at = lower.indexOf(term); at >= 0 && hits.length < 400; at = lower.indexOf(term, at + term.length)) hits.push(at);
  if (!hits.length) return `${text.slice(0, size).trim()}…`;
  hits.sort((a, b) => a - b);
  let best = 0;
  let most = 0;
  for (let from = 0, to = 0; from < hits.length; from += 1) {
    while (to < hits.length && hits[to]! - hits[from]! < size * 0.8) to += 1;
    if (to - from > most) { most = to - from; best = hits[from]!; }
  }
  const lineStart = Math.max(text.lastIndexOf('\n', best) + 1, best - Math.floor(size * 0.25));
  const start = Math.max(0, lineStart);
  return `${start > 0 ? '…' : ''}${text.slice(start, start + size).trim()}${start + size < text.length ? '…' : ''}`;
}

const MARKUP = /^(?:a|b|i|u|s|q|p|br|hr|em|del|ins|mark|small|big|strong|code|pre|div|span|img|font|center|details|summary|blockquote|h[1-6]|ul|ol|li|table|tr|td|th)$/i;
export const sentences = (text: string): string[] => text.trim().match(/[^。！？!?…\n]+(?:[。！？!?…]+["”』」）)]*|\n|$)|[。！？!?…]+["”』」）)]*/g) ?? [text];
/** Deals a text out to parts of another one that says the same: sentence by sentence, each to the part about as far along. */
export function deal(text: string, parts: string[]): string[] {
  const whole = parts.join('').length || 1;
  const ends = parts.map((_part, index) => parts.slice(0, index + 1).join('').length / whole);
  const dealt = parts.map(() => '');
  let read = 0;
  for (const sentence of parts.length > 1 ? sentences(text) : [text]) { const middle = (read + sentence.length / 2) / (text.length || 1); const at = ends.findIndex((end) => middle <= end); dealt[at < 0 ? parts.length - 1 : at] += sentence; read += sentence.length; }
  return dealt.map((part) => part.trim());
}
/** A line as it is copied or written out: with the other language it was given in, on the side that one stood. */
interface Twofold { text: string; who?: string; gloss?: { text: string; under?: true }; parts?: Twofold[] }
export const bothOf = (block: Twofold, line: string): string => (block.parts ? block.parts.map((part) => bothOf(part, part.who ? `${part.who}：${part.text}` : part.text)).join('\n\n') : block.gloss ? (block.gloss.under ? [line, block.gloss.text] : [block.gloss.text, line]).join('\n\n') : line);

/**
 * A card's panel often phrases the player's move as a long tagged brief for the model. The writer gets it whole;
 * a reader gets what it says: the tag's own attributes, else its first plain line. Null for ordinary lines.
 */
export function briefOf(action: string): string | null {
  const text = action.trim();
  const open = /^<([\p{L}_][\p{L}\p{N}_.:-]*)((?:\s+[\p{L}_][\p{L}\p{N}_.:-]*\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*>/u.exec(text);
  if (!open || MARKUP.test(open[1]!)) return null;
  const close = text.lastIndexOf(`</${open[1]}>`);
  if (close < open[0].length) return null;
  const values = [...open[2]!.matchAll(/=\s*(?:"([^"]*)"|'([^']*)')/g)].map((match) => (match[1] ?? match[2] ?? '').trim()).filter((value) => value && value.length <= 60 && !/^(?:[\d.]+|true|false|null)$/i.test(value));
  const inner = text.slice(open[0].length, close).replace(/<[^>]+>/g, '\n').split('\n').map((line) => line.replace(/^[\s#>*【[（(-]+|[\s】\]）):：]+$/g, '').trim()).find((line) => line.length > 3 && /\p{L}/u.test(line));
  const said = values.length ? [...new Set(values)].slice(0, 6).join(' · ') : inner ? (inner.length > 90 ? `${inner.slice(0, 90)}…` : inner) : null;
  const rest = text.slice(close + open[1]!.length + 3).trim();
  return said ? [said, rest].filter(Boolean).join('\n') : rest || null;
}

/** Rough token estimate for mixed CJK / Latin text. */
export function estimateTokens(text: string): number {
  const wide = text.match(/[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]/g)?.length ?? 0;
  return Math.ceil(wide * 0.9 + (text.length - wide) / 3.6);
}
