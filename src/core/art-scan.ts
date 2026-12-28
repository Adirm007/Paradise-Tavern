/**
 * Finds the pictures and sounds a card brings along, whatever way its author wrote them down: tables in scripts and data,
 * addresses put together from a base and a file name, markup, style rules, lists in the lore, and display rules that turn a word into a picture.
 * It reads values, not formats: a string that can only be a picture is one, and the words around it are its names.
 */
import { createHash } from 'node:crypto';
import * as acorn from 'acorn';
import { artKey, isMedia, kindOf, pathKey, readLabel, settle, stepsOf, useOf, type Art, type ArtPattern, type Sight } from '../shared/art';
import type { RegexRecord } from '../shared/pack';

export interface Inline { mime: string; data: Buffer }
export interface ArtSource {
  scripts: { title: string; code: string }[]; bundles: { title: string; value: unknown }[]; rules: Pick<RegexRecord, 'title' | 'find' | 'replace'>[]; texts: { title: string; text: string }[];
  files: { name: string; kind: string; file: string }[];
  /** Names the card itself uses for people and places. */
  known: Iterable<string>;
}
export interface CardArt { arts: Art[]; patterns: ArtPattern[]; /** Where bare paths may lie, the likeliest first. */ bases: string[]; inline: Map<string, Inline> }

type Node = acorn.Node & { [key: string]: any };
/** A string whose missing pieces are only known at run time. */
class Holed { constructor(readonly pieces: string[]) {} }

const NAME_FIELDS = ['name', 'title', 'label', 'alt', 'nickname', 'nick', 'who', 'character', 'char', 'role', 'song', '名称', '名字', '姓名', '昵称', '标题', '歌名', '曲名', '角色', '名', 'id', 'uid', 'key', 'code'];
const ID_FIELDS = ['id', 'uid', 'key', 'code', 'slug'];
const ALSO_FIELDS = /^(?:alias(?:es)?|keywords?|tags?|别名|别称|关键词|同义词)$/i;
const SORT_FIELDS = /^(?:kind|type|category|group|usage|分类|类型|种类|用途)$/i;
const LIMIT = { arts: 40_000, text: 12_000_000, depth: 16 };
const isDict = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Holed);
const short = (value: unknown, most = 60): value is string => typeof value === 'string' && value.trim() !== '' && value.length <= most && !isMedia(value);

const DATA = /data:((?:image|audio|video)\/[\w.+-]+)(?:;[\w=.+-]+)*;base64,([A-Za-z0-9+/=]{40,})/g;
const ADDRESS = /https?:\/\/[^\s"'`<>()\\\]}，。；、）】|]+|held:[0-9a-f]{20}|(?:[\p{L}\p{N}_.-]+\/)*[\p{L}\p{N}_][\p{L}\p{N}_. -]*\.(?:png|jpe?g|webp|gif|avif|mp3|ogg|wav|m4a|flac)\b/giu;
const TAG = /<([a-z][\w-]*)\b((?:"[^"]*"|'[^']*'|[^"'<>])*)>/gi;
const ATTRIBUTE = /([:@\w.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
const URL_VALUE = /url\(\s*(?:"([^"]*)"|'([^']*)'|&quot;([\s\S]*?)&quot;|([^)"'\s]+))\s*\)/gi;
const NAMING = /^(?:alt|title|aria-label|data-(?:[\w-]*(?:name|who|char(?:acter)?|user|role|person|mood|key|id|label))|name)$/i;
const bare = (html: string): string => html.replace(/<(style|script|template|svg)\b[\s\S]*?<\/\1\s*>/gi, ' ').replace(/<[^>]*>/g, '\n').replace(/&nbsp;|&#160;/gi, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
const wordy = (text: string): boolean => /\p{L}/u.test(text) && !/[{}<>$=;]/.test(text);

// -- What a pattern can match ------------------------------------------------------------------------------

type Piece = { t: 'lit'; s: string } | { t: 'open' } | { t: 'seq' | 'alt'; of: Piece[] } | { t: 'group'; n: number; name: string; of: Piece };
const EMPTY: Piece = { t: 'lit', s: '' };
const WORDS = 400;

/** Reads a pattern just far enough to tell the words it spells out from the places it leaves open. */
export function readPattern(source: string): { whole: Piece; groups: Map<string, Piece> } {
  let at = 0;
  let count = 0;
  const groups = new Map<string, Piece>();
  const alternatives = (): Piece => {
    const branches: Piece[][] = [[]];
    while (at < source.length && source[at] !== ')') { if (source[at] === '|') { at += 1; branches.push([]); continue; } branches.at(-1)!.push(repeated(atom())); }
    const all = branches.map((of): Piece => (of.length === 1 ? of[0]! : { t: 'seq', of }));
    return all.length === 1 ? all[0]! : { t: 'alt', of: all };
  };
  const repeated = (piece: Piece): Piece => {
    const found = /^(?:([*+?])|\{(\d+)(,?)(\d*)\})\??/.exec(source.slice(at, at + 24));
    if (!found) return piece;
    at += found[0].length;
    if (found[1] === '+' || Number(found[2]) > 0) return piece;
    // What may be left out counts as left out, unless it is where the words go.
    return piece.t === 'open' || (piece.t === 'group' && spelled(piece) === null) ? piece : { t: 'alt', of: [EMPTY, piece] };
  };
  const inside = (): Piece => {
    if (source[at] !== '?') { const n = (count += 1); const of = alternatives(); at += 1; const group: Piece = { t: 'group', n, name: '', of }; groups.set(String(n), group); return group; }
    const head = /^\?(?:(:)|(<?[=!])|<([^>]+)>|[\w-]*:)/.exec(source.slice(at, at + 80));
    at += head?.[0].length ?? 1;
    const n = head?.[3] ? (count += 1) : 0;
    const of = alternatives();
    at += 1;
    if (head?.[2]) return EMPTY;
    if (!head?.[3]) return of;
    const group: Piece = { t: 'group', n, name: head[3], of };
    groups.set(String(n), group).set(head[3], group);
    return group;
  };
  const inClass = (): Piece => {
    const from = at;
    const not = source[at] === '^';
    if (not) at += 1;
    const chars: string[] = [];
    let open = not;
    while (at < source.length && (source[at] !== ']' || at === from)) {
      if (source[at] === '\\') { const found = escaped(); if (found.t === 'lit' && found.s) chars.push(found.s); else open = true; } else { const char = String.fromCodePoint(source.codePointAt(at)!); chars.push(char); at += char.length; }
      if (source[at] === '-' && source[at + 1] !== ']' && at + 1 < source.length) { open = true; at += 1; }
    }
    at += 1;
    return open || chars.length > 12 ? { t: 'open' } : { t: 'alt', of: chars.map((s) => ({ t: 'lit', s })) };
  };
  const escaped = (): Piece => {
    const code = /^\\(?:u\{([0-9a-f]+)\}|u([0-9a-f]{4})|x([0-9a-f]{2}))/i.exec(source.slice(at, at + 12));
    if (code) { at += code[0].length; return { t: 'lit', s: String.fromCodePoint(parseInt(code[1] ?? code[2] ?? code[3]!, 16)) }; }
    const char = source[at + 1] ?? '';
    at += 2;
    // One that never closes is only a letter.
    const close = /[pPk]/.test(char) && /[{<]/.test(source[at] ?? '') ? source.indexOf(char === 'k' ? '>' : '}', at) : -1;
    if (close >= 0) { at = close + 1; return char === 'k' ? EMPTY : { t: 'open' }; }
    if (/[wWdDS]/.test(char)) return { t: 'open' };
    if (/[bBsnrt\d]/.test(char)) return EMPTY;
    return { t: 'lit', s: char };
  };
  const atom = (): Piece => {
    const char = String.fromCodePoint(source.codePointAt(at)!);
    if (char === '\\') return escaped();
    at += char.length;
    if (char === '(') return inside();
    if (char === '[') return inClass();
    if (char === '.') return { t: 'open' };
    return char === '^' || char === '$' ? EMPTY : { t: 'lit', s: char };
  };
  const whole = alternatives();
  return { whole, groups };
}
/** Every text a piece of a pattern can stand for, or null when it leaves something open. */
export function spelled(piece: Piece): string[] | null {
  if (piece.t === 'open') return null;
  if (piece.t === 'lit') return [piece.s];
  if (piece.t === 'group') return spelled(piece.of);
  if (piece.t === 'alt') { const all = piece.of.map(spelled); return all.some((item) => item === null) || all.reduce((sum, item) => sum + item!.length, 0) > WORDS ? null : [...new Set(all.flat() as string[])]; }
  let out = [''];
  for (const part of piece.of) { const next = spelled(part); if (!next || out.length * next.length > WORDS) return null; out = out.flatMap((head) => next.map((tail) => head + tail)); }
  return out;
}
/** The words a pattern insists on, whatever it leaves open around them. */
function insisted(piece: Piece): string[] {
  if (piece.t !== 'seq') return piece.t === 'group' ? insisted(piece.of) : [];
  const out = [''];
  for (const part of piece.of) { if (part.t === 'lit') out[out.length - 1] += part.s; else out.push(...insisted(part), ''); }
  return out.map((item) => item.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')).filter((item) => /\p{L}/u.test(item));
}
/** `[表情:开心]` is called 开心; what stands in front tells what kind of thing it is. */
const labelsOf = (mark: string): string[] => mark.split(/[:：|=\s]+/).map((part) => part.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')).filter((part) => /[\p{L}\p{N}]/u.test(part)).reverse();

// -- The scan --------------------------------------------------------------------------------------------------

export class ArtScan {
  private readonly sights: Sight[] = [];
  private readonly patterns = new Map<string, ArtPattern>();
  private readonly bases = new Map<string, number>();
  /** What an id stands for, where the card says so; empty when two tables use it for different things. */
  private readonly ids = new Map<string, string>();
  private readonly inline = new Map<string, Inline>();
  private read = 0;

  /** Pictures written into the card are taken out of its text once and stand there as a short key from then on. */
  private held(text: string): string {
    if (!text.includes(';base64,')) return text;
    return text.replace(DATA, (_all, mime: string, body: string) => this.keep({ mime, data: Buffer.from(body, 'base64') }));
  }
  private keep(item: Inline): string { const key = `held:${createHash('sha1').update(item.data).digest('hex').slice(0, 20)}`; this.inline.set(key, item); return key; }

  private sight(sight: Sight): void { if (this.sights.length < LIMIT.arts) this.sights.push(this.inline.get(sight.src)?.mime.startsWith('audio/') ? { ...sight, about: `audio ${sight.about ?? ''}` } : sight); }
  private base(address: string, weight: number): void { if (/^https?:\/\/[^/]+\/.+\/$|^https?:\/\/[^/]+\/$/i.test(address) && address.length < 300) this.bases.set(address, (this.bases.get(address) ?? 0) + weight); }

  // -- Values ---------------------------------------------------------------------------------------------------

  private walk(value: unknown, labels: string[], about: string, depth = 0): void {
    if (depth > LIMIT.depth || value === null || value === undefined) return;
    if (typeof value === 'string') { this.leaf(value, labels, about); return; }
    if (value instanceof Holed) { this.joined(value.pieces, `${labels.join(' ')} ${about}`); return; }
    if (Array.isArray(value)) {
      const media = value.filter((item) => typeof item === 'string' && isMedia(item)) as string[];
      const name = value.length <= 4 && media.length === 1 ? value.find((item) => short(item)) as string | undefined : undefined;
      if (name) { this.sight({ src: media[0]!, labels: [name, ...labels], about }); value.forEach((item) => { if (typeof item === 'object') this.walk(item, [name, ...labels], about, depth + 1); }); return; }
      for (const item of value) this.walk(item, labels, about, depth + 1);
      return;
    }
    if (!isDict(value)) return;
    const field = NAME_FIELDS.find((key) => short(value[key]));
    // 「阿棠 / 棠姐」 is one person with two names.
    const [own = '', ...others] = field ? (value[field] as string).split(/\s+\/\s+/).map((item) => item.trim()).filter(Boolean) : [];
    if (own && !ID_FIELDS.includes(field!)) for (const key of ID_FIELDS) if (short(value[key], 40)) { const id = artKey(value[key] as string); if (id.length > 2) this.ids.set(id, (this.ids.get(id) ?? own) === own ? own : ''); }
    const entries = Object.entries(value);
    const also = others.concat(entries.flatMap(([key, item]) => (ALSO_FIELDS.test(key) ? (Array.isArray(item) ? item : typeof item === 'string' ? item.split(/[,，、|\s]+/) : []).filter((one) => short(one)) as string[] : [])));
    const sort = entries.map(([key, item]) => (SORT_FIELDS.test(key) && short(item) ? item : '')).join(' ').trim();
    const around = sort ? `${sort} ${about}` : about;
    const above = own ? [own, ...labels] : labels;
    for (const [key, item] of entries) {
      if (key === field) continue;
      if (isMedia(key)) {
        // A table keyed by file: the value is its address, or a word about it, or a fingerprint nobody needs.
        const address = typeof item === 'string' && isMedia(item) ? item : '';
        const named = isDict(item) ? NAME_FIELDS.map((one) => item[one]).find((one) => short(one)) as string | undefined : undefined;
        // What such a table is called is no name of anything in it, unless it is written for people.
        this.sight({ src: address || key, ...(address ? { path: key } : {}), labels: [...(named ? [named] : []), stepsOf(key).at(-1) ?? '', ...above.filter((label) => /[^\x00-\x7f]/.test(label))], about: around });
        if (isDict(item)) this.walk(item, [key, ...above], around, depth + 1);
      } else if (typeof item === 'string' && isMedia(item)) this.sight({ src: item, labels: [key, ...above], about: around, ...(also.length ? { also } : {}) });
      else this.walk(item, [key, ...above], around, depth + 1);
    }
  }

  private leaf(value: string, labels: string[], about: string): void {
    const text = this.held(value.trim());
    if (isMedia(text)) { this.sight({ src: text, labels, about }); return; }
    if (/^data:(?:image|audio|video)\//i.test(text)) { this.sight({ src: this.raw(text), labels, about }); return; }
    if (/^https?:\/\/\S+$/i.test(text)) { if (text.endsWith('/')) this.base(text, 3); else if (!kindOf(text) && /^https?:\/\/[^/]+\/\S/.test(text) && labels.slice(0, 2).some((label) => useOf(label))) this.sight({ src: text, labels, about }); return; }
    if (text.length > 20 && /[<{:/]/.test(text)) this.text(text, about, labels);
  }
  /** Data written out in the clear, as small drawings are. */
  private raw(uri: string): string { const head = /^data:([^;,]*)[^,]*,/i.exec(uri)!; let data: Buffer; try { data = Buffer.from(decodeURIComponent(uri.slice(head[0].length))); } catch { data = Buffer.from(uri.slice(head[0].length)); } return this.keep({ mime: head[1]!, data }); }

  /** An address with holes in it, as `${base}/faces/${name}.png` leaves behind. */
  private joined(pieces: readonly string[], about: string): void {
    const cut = pieces.findIndex((piece, index) => index > 0 && kindOf(piece.split(/[?#]/)[0]!) && /[?#]/.test(piece));
    const own = (cut < 0 ? [...pieces] : [...pieces.slice(0, cut), pieces[cut]!.replace(/[?#].*$/s, '')]).map((piece) => piece.trim());
    const whole = own.join('\u0000');
    if (whole.length > 400 || /[\n<>"'`{}]/.test(whole)) { if (/<|url\(/.test(whole)) this.text(pieces.join('\u0000'), about); return; }
    if (own.length === 1) { if (isMedia(own[0]!)) this.sight({ src: own[0]!, labels: [], about }); return; }
    if (!kindOf(own.at(-1)!) || own.length > 3 || !/^[^\s[\]\\]+\/[^\s[\]\\]*$/.test(own[0]!)) { if (/^https?:\/\/\S+\/$/i.test(own[0] ?? '')) this.base(own[0]!, 2); return; }
    if (/^https?:\/\//i.test(own[0]!)) this.base(own[0]!.slice(0, own[0]!.lastIndexOf('/') + 1), 1);
    if (this.patterns.size < 60) this.patterns.set(whole, { use: kindOf(own.at(-1)!) === 'audio' ? 'sound' : useOf(`${own.join(' ')} ${about}`) ?? 'picture', pieces: own });
  }

  // -- Text of any kind -------------------------------------------------------------------------------------------

  /** Whatever a string turns out to hold: data, a program, markup, style rules or a plain list. */
  text(given: string, about = '', labels: string[] = []): void {
    this.read += given.length;
    if (this.read > LIMIT.text * 6 || given.length > LIMIT.text) return;
    const text = this.held(given);
    const head = /^\s*[[{]/.test(text) ? /[\]}]\s*$/.test(text) : false;
    if (head) try { this.walk(JSON.parse(text), labels, about); return; } catch { /* not data after all */ }
    if (!/^\s*(?:<|```)/.test(text) && /\bfunction\b|=>|\b(?:const|let|var)\s+[\w${[]/.test(text) && this.program(text, about)) return;
    if (/<[a-z][\w-]*[\s>/]/i.test(text)) { this.markup(text, about, labels); return; }
    if (/url\(/i.test(text) && /\{[^}]*url\(/i.test(text)) { this.styles(text, about); return; }
    if (/(?:https?:\/\/|held:|\.(?:png|jpe?g|webp|gif|avif|mp3|ogg|wav|m4a|flac)\b)/i.test(text)) this.lines(text, about, labels);
  }

  private markup(html: string, about: string, labels: string[] = []): void {
    let rest = html;
    rest = rest.replace(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi, (_all, head: string, body: string) => { if (/json/i.test(head)) this.text(body, about); else if (body.trim() && !this.program(body, about)) this.loose(body, about); return ' '; });
    rest = rest.replace(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi, (_all, body: string) => { this.styles(body, about); return ' '; });
    let parent = '';
    for (const match of rest.matchAll(TAG)) {
      const [all, tag, inner] = match as unknown as [string, string, string];
      const attributes = Object.fromEntries([...inner.matchAll(ATTRIBUTE)].map(([, name, a, b, c]) => [name!.toLowerCase(), a ?? b ?? c ?? '']));
      const media = [attributes.src, attributes['data-src'], attributes.poster, attributes.href && /^image$/i.test(tag) ? attributes.href : '', ...[...(attributes.style ?? '').matchAll(URL_VALUE)].map((item) => item[1] ?? item[2] ?? item[3] ?? item[4])].filter((item): item is string => Boolean(item));
      const sort = `${attributes.class ?? ''} ${attributes.id ?? ''}`;
      for (const src of media) {
        const named = Object.entries(attributes).filter(([name, value]) => NAMING.test(name) && short(value, 40) && wordy(value)).map(([, value]) => value);
        const after = bare(rest.slice(match.index + all.length, match.index + all.length + 260).replace(/<img\b[\s\S]*$/i, '')).split('\n').map((item) => item.trim()).find(Boolean) ?? '';
        const before = named.length || after ? '' : bare(rest.slice(Math.max(0, match.index - 160), match.index).replace(/^[^<]*>/, '')).split('\n').map((item) => item.trim()).filter(Boolean).at(-1) ?? '';
        const near = [after, before].filter((item) => short(item, 16) && wordy(item));
        const address = src.replace(/&amp;/g, '&').trim();
        if (/\u0000/.test(address)) this.joined(address.split('\u0000'), `${sort} ${parent} ${about}`);
        else if (isMedia(address)) this.sight({ src: address, labels: [...named, ...near, ...labels], about: `${sort} ${parent} ${about}` });
        else if (/^data:(?:image|audio)\//i.test(address)) this.sight({ src: this.raw(address), labels: [...named, ...near, ...labels], about: `${sort} ${parent} ${about}` });
        else if (/^https?:\/\/[^/\s]+\/\S+$/i.test(address) && /^(?:img|image|audio)$/i.test(tag)) this.sight({ src: address, labels: [...named, ...near, ...labels], about: `${sort} ${parent} ${/audio/i.test(tag) ? 'audio' : ''} ${about}` });
      }
      if (!/^(?:img|br|hr|input|source|i|b|span)$/i.test(tag)) parent = sort;
    }
  }

  private styles(css: string, about: string): void {
    const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
    for (let at = text.indexOf('url('); at >= 0;) {
      const [open, shut] = [text.lastIndexOf('{', at), text.indexOf('}', at)];
      const end = shut < 0 ? text.length : shut;
      const next = text.indexOf('url(', end);
      if (open < 0 || text.lastIndexOf('}', at) > open) { at = text.indexOf('url(', at + 4); continue; }
      const selector = text.slice(Math.max(text.lastIndexOf('{', open - 1), text.lastIndexOf('}', open), text.lastIndexOf(';', open), open - 12_000) + 1, open);
      const body = text.slice(open + 1, Math.min(end, open + 20_000));
      at = next;
      for (const one of body.matchAll(/([\w-]+)\s*:\s*([^;]*url\([^;]*)/gi)) for (const found of one[2]!.matchAll(URL_VALUE)) {
        const src = (found[1] ?? found[2] ?? found[3] ?? found[4] ?? '').trim();
        if (!isMedia(src)) { if (src.includes('\u0000')) this.joined(src.split('\u0000'), `${one[1]} ${selector} ${about}`); continue; }
        for (const part of selector.split(',')) {
          const values = [...part.matchAll(/\[[\w-]+[~|^$*]?=\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]+))\s*\]/g)].map((item) => item[1] ?? item[2] ?? item[3] ?? '');
          const names = [...part.matchAll(/[.#]([\p{L}_][\p{L}\p{N}_-]*)/gu)].map((item) => item[1]!);
          this.sight({ src, labels: values.length ? values.reverse() : names.reverse().slice(0, 1), about: `${one[1]} ${names.join(' ')} ${about}` });
        }
      }
    }
  }

  /** Lists written for a reader: `开心：地址`, `![开心](地址)`, a heading with addresses under it. */
  private lines(text: string, about: string, labels: string[] = []): void {
    let heading = '';
    for (const line of text.split('\n')) {
      const found = [...line.matchAll(ADDRESS)];
      if (!found.length) { const words = line.replace(/^[\s#>*+\-\d.、]+|[\s:：*]+$/g, ''); if (words) heading = short(words, 30) && wordy(words) ? words : ''; continue; }
      let last = '';
      let from = 0;
      for (const match of found) {
        const before = line.slice(from, match.index);
        from = match.index + match[0].length;
        const src = match[0].replace(/[.,;:]+$/, '').trim();
        const mark = /!\[([^\]]{1,60})\]\(\s*$/.exec(before)?.[1] ?? /(?:^|[\s,，、;；|>\-*+(（"'「【[])([^\s:：=|,，、;；"'「」【】[\]()（）<>]{1,40})["'」】\])）]?\s*(?:[:：=|]|=>|->|→|—+|是|为)\s*["'(（<「【[]*$/.exec(before)?.[1] ?? '';
        if (mark && wordy(mark)) last = mark;
        if (src.endsWith('/')) this.base(src, 2);
        else if (isMedia(src)) this.sight({ src, labels: [...(last ? [last] : []), ...(last && heading !== last ? [heading] : heading && !last ? [heading] : []), ...labels].filter(Boolean), about: `${heading} ${about}` });
      }
    }
  }

  // -- Programs ------------------------------------------------------------------------------------------------------

  /** False when it is no program at all. */
  program(given: string, about: string): boolean {
    this.read += given.length;
    if (given.length > LIMIT.text || this.read > LIMIT.text * 6) return false;
    const code = this.held(given);
    let ast: Node | null = null;
    for (const sourceType of ['module', 'script'] as const) try { ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType, allowAwaitOutsideFunction: true, allowReturnOutsideFunction: true, allowHashBang: true }) as Node; break; } catch { /* the other way, or not at all */ }
    if (ast) this.tree(ast, about);
    return ast !== null;
  }
  /** Code no parser takes: tables are still tables. */
  loose(given: string, about: string): void {
    const code = this.held(given);
    for (const [, a, b, c, value] of code.matchAll(/(?:"([^"\n]{1,60})"|'([^'\n]{1,60})'|([\p{L}_][\p{L}\p{N}_]{0,40}))\s*[:=,]\s*["'`]([^"'`\n]{5,300})["'`]/gu)) if (isMedia(value!)) this.sight({ src: value!, labels: [a ?? b ?? c ?? ''], about });
    if (/\burl\(/.test(code)) this.styles(code, about);
  }

  private tree(ast: Node, about: string): void {
    const known = new Map<string, unknown>();
    const bound = new Map<string, number>();
    const done = new Set<Node>();
    const keyOf = (node: Node): string => (node.computed ? (typeof valueOf(node.key) === 'string' ? valueOf(node.key) as string : '') : String(node.key?.name ?? node.key?.value ?? ''));
    const add = (left: unknown, right: unknown): unknown => {
      const pieces = (value: unknown): string[] => (value instanceof Holed ? value.pieces : typeof value === 'string' || typeof value === 'number' ? [String(value)] : ['', '']);
      const [a, b] = [pieces(left), pieces(right)];
      const all = [...a.slice(0, -1), a.at(-1)! + b[0]!, ...b.slice(1)];
      return all.length === 1 ? all[0] : new Holed(all);
    };
    /** What a node amounts to without running anything. */
    const valueOf = (node: Node | null | undefined): unknown => {
      switch (node?.type) {
        case 'Literal': return typeof node.value === 'string' || typeof node.value === 'number' || typeof node.value === 'boolean' ? node.value : null;
        case 'Identifier': return known.get(node.name);
        case 'TemplateLiteral': return node.quasis.reduce((all: unknown, quasi: Node, index: number) => add(index ? add(all, valueOf(node.expressions[index - 1])) : '', quasi.value.cooked ?? ''), '');
        case 'BinaryExpression': return node.operator === '+' ? add(valueOf(node.left), valueOf(node.right)) : undefined;
        case 'LogicalExpression': return valueOf(node.right) ?? valueOf(node.left);
        case 'ConditionalExpression': return valueOf(node.consequent) ?? valueOf(node.alternate);
        case 'ParenthesizedExpression': case 'ChainExpression': return valueOf(node.expression);
        case 'MemberExpression': { const from = valueOf(node.object); const key = node.computed ? valueOf(node.property) : node.property.name; return isDict(from) && typeof key === 'string' && Object.hasOwn(from, key) ? from[key] : undefined; }
        case 'ArrayExpression': done.add(node); return node.elements.map((item: Node | null) => (item?.type === 'SpreadElement' ? undefined : valueOf(item)));
        case 'ObjectExpression': { done.add(node); const out: Record<string, unknown> = {}; for (const item of node.properties) if (item.type === 'Property' && item.kind === 'init') { const key = keyOf(item); if (key && key !== '__proto__') out[key] = valueOf(item.value); } return out; }
        case 'NewExpression': return /^(?:Map|Set)$/.test(node.callee.name ?? '') ? valueOf(node.arguments[0]) : undefined;
        case 'CallExpression': {
          const callee = node.callee.type === 'MemberExpression' ? `${node.callee.object.name ?? ''}.${node.callee.property.name ?? ''}` : node.callee.name ?? '';
          if (/^Object\.(?:freeze|seal|fromEntries)$|^encodeURI(?:Component)?$/.test(callee)) return valueOf(node.arguments[0]);
          if (callee === 'JSON.parse') { const text = valueOf(node.arguments[0]); if (typeof text === 'string') try { return JSON.parse(text); } catch { return undefined; } }
          if (callee.endsWith('.split')) { const [text, by] = [valueOf(node.callee.object), valueOf(node.arguments[0])]; if (typeof text === 'string' && typeof by === 'string') return text.split(by); }
          return undefined;
        }
        default: return undefined;
      }
    };
    // A name that stands for several things in one program, as short names do, is not to be trusted for any of them.
    const bind = (target: Node | null | undefined): void => { if (target?.type === 'Identifier') bound.set(target.name, (bound.get(target.name) ?? 0) + 1); else if (target?.type === 'AssignmentPattern') bind(target.left); else if (target?.type === 'RestElement') bind(target.argument); else if (target?.type === 'ArrayPattern') target.elements.forEach(bind); else if (target?.type === 'ObjectPattern') target.properties.forEach((item: Node) => bind(item.value ?? item.argument)); };
    const variables: Node[] = [];
    const found: [Node, string[]][] = [];
    const visit = (node: Node, words: string[]): void => {
      let own: unknown;
      switch (node.type) {
        case 'VariableDeclarator': bind(node.id); own = node.id.name; if (node.init && own) variables.push(node); break;
        case 'FunctionDeclaration': bind(node.id); own = node.id?.name; node.params.forEach(bind); break;
        case 'FunctionExpression': case 'ArrowFunctionExpression': node.params.forEach(bind); break;
        case 'CatchClause': bind(node.param); break;
        case 'AssignmentExpression': bind(node.left); own = node.left.property?.name ?? node.left.name; break;
        case 'Property': found.push([node, words]); own = keyOf(node); break;
        case 'PropertyDefinition': own = keyOf(node); break;
        case 'Literal': if (typeof node.value !== 'string') return; found.push([node, words]); return;
        case 'ObjectExpression': case 'ArrayExpression': case 'CallExpression': case 'TemplateLiteral': case 'BinaryExpression': found.push([node, words]); break;
        case 'Identifier': case 'TemplateElement': return;
        default:
      }
      const next = own ? [String(own), ...words.slice(0, 3)] : words;
      for (const key in node) {
        const child = node[key];
        if (!child || typeof child !== 'object') continue;
        if (Array.isArray(child)) { for (const item of child) if (item && typeof item.type === 'string') visit(item, next); } else if (typeof child.type === 'string') visit(child, next);
      }
    };
    visit(ast, []);
    // Bases and tables first, so whatever is put together from them can be read. Later ones may lean on earlier ones.
    for (const node of variables) if (bound.get(node.id.name) === 1) { const value = valueOf(node.init); if (typeof value === 'string' || value instanceof Holed || isDict(value)) known.set(node.id.name, value); }
    done.clear();
    const inner = new Set<Node>();
    for (const [node, words] of found) {
      const around = `${words.join(' ')} ${about}`;
      // Names a minifier made up name nothing.
      const first = words[0] && (words[0].length > 2 || /[^\w$]/.test(words[0])) ? [words[0]] : [];
      if (node.type === 'ObjectExpression' || node.type === 'ArrayExpression') { if (!done.has(node)) this.walk(valueOf(node), [], around); continue; }
      if (node.type === 'CallExpression') {
        const args = node.arguments.map((item: Node) => (item.type === 'Literal' || item.type === 'TemplateLiteral' || item.type === 'BinaryExpression' ? valueOf(item) : undefined)) as unknown[];
        const media = args.filter((item) => typeof item === 'string' && isMedia(item));
        const name = args.find((item) => short(item, 40));
        if (media.length === 1 && name) { node.arguments.forEach((item: Node) => inner.add(item)); this.sight({ src: media[0] as string, labels: [name as string], about: `${node.callee.property?.name ?? node.callee.name ?? ''} ${around}` }); }
        else { const value = valueOf(node); if (value !== undefined) { node.arguments.forEach((item: Node) => inner.add(item)); this.walk(value, first, around); } }
        continue;
      }
      if (node.type === 'Property') { if (typeof node.value?.type === 'string' && /Literal|BinaryExpression/.test(node.value.type)) inner.add(node.value); inner.add(node.key); continue; }
      if (inner.has(node)) { if (node.type === 'BinaryExpression') inner.add(node.left).add(node.right); continue; }
      if (node.type === 'Literal' && typeof node.value === 'string') this.leaf(node.value, first, around);
      else if (node.type === 'TemplateLiteral' || (node.type === 'BinaryExpression' && node.operator === '+')) {
        inner.add(node.left).add(node.right);
        const value = valueOf(node);
        if (typeof value === 'string') this.leaf(value, first, around); else if (value instanceof Holed) this.joined(value.pieces, around);
      }
    }
  }

  // -- Display rules -----------------------------------------------------------------------------------------------------

  /** A rule that puts a picture where a word stood gives that picture the word for a name. */
  rule(rule: Pick<RegexRecord, 'title' | 'find' | 'replace'>): void {
    const html = this.held(rule.replace.replace(/^\s*```\w*\n?|```\s*$/g, '').replace(/\{\{match\}\}|\$&/gi, '$0'));
    if (!/<|url\(/.test(html)) return;
    // A whole page set in place of a mark: its pictures go by what the page says about them.
    if (/<(?:html|body|script|!doctype)\b/i.test(html) || (!/\$(?:\d|<)/.test(html) && html.length > 4000)) { this.markup(html, rule.title); return; }
    const source = /^\/([\s\S]+)\/[a-z]*$/i.exec(rule.find)?.[1] ?? rule.find;
    const { whole, groups } = readPattern(source);
    const wordsFor = (ref: string): string[] | null => spelled(ref === '0' ? whole : groups.get(ref) ?? EMPTY);
    const about = `${rule.title} ${[...html.matchAll(/class\s*=\s*["']([^"']*)/gi)].map((item) => item[1]).join(' ')}`;
    const shown = [...html.matchAll(TAG)].flatMap(([, tag, inner]) => { const own = Object.fromEntries([...inner!.matchAll(ATTRIBUTE)].map(([, name, a, b, c]) => [name!.toLowerCase(), a ?? b ?? c ?? ''])); return [/^(?:img|audio|video|source|image)$/i.test(tag!) ? own.src ?? own['data-src'] : '', ...[...(own.style ?? '').matchAll(URL_VALUE)].map((item) => item[1] ?? item[2] ?? item[3] ?? item[4])]; }).filter((item): item is string => Boolean(item));
    // Several pictures, or a mark that is nothing but a tag: then the interface it stands for says what they are.
    const marks = spelled(whole) ?? insisted(whole).slice(0, 1);
    const page = shown.filter((src) => !/\$(?:\d|<)/.test(src)).length > 1 || marks.every((mark) => /^<\/?[a-z][\w-]*\s*\/?>$/i.test(mark.trim()));
    if (page && marks.length) this.markup(html, rule.title, labelsOf(marks[0]!).slice(0, 1));
    for (const src of new Set(shown)) {
      const refs = [...src.matchAll(/\$(\d+)|\$<([^>]+)>/g)].map((item) => item[1] ?? item[2]!);
      if (!refs.length) {
        if (page || (!isMedia(src) && !/^https?:\/\/[^/\s]+\/\S+$/i.test(src))) continue;
        for (const mark of marks.slice(0, WORDS)) { const labels = labelsOf(mark); if (labels.length) this.sight({ src, labels: labels.slice(0, 1), about: `${labels.slice(1).join(' ')} ${about}` }); }
        continue;
      }
      // Nothing of the address is the card's own: the writer has to give all of it.
      const pieces = src.split(/\$\d+|\$<[^>]+>/);
      if (!pieces.some((piece) => /\p{L}|\p{N}/u.test(piece))) continue;
      const words = refs.map(wordsFor);
      if (refs.length === 1 && words[0]) { for (const word of words[0]) if (word) this.sight({ src: pieces.join(word), labels: [word], about: `${insisted(whole).join(' ')} ${about}` }); } else this.joined(pieces, `${insisted(whole).join(' ')} ${about}`);
    }
  }

  // -- Everything together --------------------------------------------------------------------------------------------------

  finish(known: ReadonlySet<string>): CardArt {
    const addresses = new Map<string, string>();
    for (const { src, path } of this.sights) if (path) { addresses.set(pathKey(path), src); addresses.set(pathKey(stepsOf(path).at(-1) ?? ''), src); }
    // A label over scores of different names is not whose pictures they are but the shelf they stand on.
    const over = new Map<string, Set<string>>();
    for (const { labels, src } of this.sights) {
      const [first = '', ...rest] = labels.map((label) => artKey(readLabel(label).rest)).filter(Boolean);
      for (const key of rest.length || !first ? rest : [first]) { const names = over.get(key); const name = rest.length ? first : src; if (names) names.add(name); else over.set(key, new Set([name])); }
    }
    const shelves = new Set([...over].filter(([, names]) => names.size > 60).map(([key]) => key));
    const seen = new Set<string>();
    const arts: Art[] = [];
    for (const sight of this.sights) {
      const address = !/^(?:https?|held|pack|data):/i.test(sight.src) ? addresses.get(pathKey(sight.src)) ?? addresses.get(pathKey(stepsOf(sight.src).at(-1) ?? '')) : undefined;
      const art = settle(address ? { ...sight, src: address, path: sight.path ?? sight.src } : sight, 'card', known, shelves);
      if (!art) continue;
      for (const part of ['who', 'name'] as const) { const real = this.ids.get(artKey(art[part])); if (real && real !== art[part]) { art.also = [...new Set([...(art.also ?? []), art[part]])]; art[part] = real; } }
      const key = `${art.use}\u0000${artKey(art.who)}\u0000${artKey(art.name)}\u0000${art.src}`;
      if (seen.has(key)) continue;
      seen.add(key);
      arts.push(art);
      if (/^https?:/i.test(art.src)) this.base(art.src.slice(0, art.src.lastIndexOf('/') + 1), 0.01);
    }
    return { arts, patterns: [...this.patterns.values()], bases: [...this.bases].sort((a, b) => b[1] - a[1]).map(([address]) => address).slice(0, 12), inline: this.inline };
  }
}

export function scanArt(source: ArtSource): CardArt {
  const scan = new ArtScan();
  const guard = (work: () => void) => { try { work(); } catch { /* one odd piece must not hide the rest */ } };
  for (const { name, kind, file } of source.files) guard(() => scan.text(JSON.stringify({ [kind || 'picture']: [[name, `pack:${file}`]] })));
  for (const rule of source.rules) guard(() => scan.rule(rule));
  for (const { title, code } of source.scripts) guard(() => { if (/^\s*</.test(code)) scan.text(code, title); else if (!scan.program(code, title)) scan.loose(code, title); });
  for (const { title, value } of source.bundles) guard(() => scan.text(typeof value === 'string' ? value : JSON.stringify(value), title));
  for (const { title, text } of source.texts) guard(() => scan.text(text, title));
  return scan.finish(new Set([...source.known].map(artKey).filter(Boolean)));
}
