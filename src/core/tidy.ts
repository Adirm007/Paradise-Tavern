/**
 * Old logs carry what one reply had to carry: outer shells, thinking aloud, recaps, drafts, notes to the host. There
 * the reader never met them, because a rule hid them. Here the rules of that preset are gone, so what they hid would
 * stand in the text and in every packet. This finds out how one log was written and takes its replies apart.
 *
 * The story itself is only ever cut around, never rewritten: whatever is kept is the original, letter for letter.
 */
import { HTML_TAG, innerOf, PLANNING_TAG, PROTOCOL_TAG, RECAP_TAG, tagTree, type LayoutRecord, type ReplyParts } from '../shared/layout';
import type { RegexRecord } from '../shared/pack';
import { applyRules, PLACEMENT, selectRules, type RewriteNames } from '../shared/rewrite';
import { signed } from './prose';
import { CHOICES } from './reply';
import { safeMatcher } from './safe-match';

/** What becomes of one kind of mark: kept where it stands, only its signs taken off, moved beside the scene or into memory, or left out. */
export type TidyLot = 'keep' | 'bare' | 'aside' | 'recap' | 'drop';
export interface TidyMark {
  key: string;
  label: string;
  lot: TidyLot;
  /** False when only a reader can tell. */
  sure: boolean;
  why: string;
  count: number;
  scenes: number;
  chars: number;
  sample: string;
}
export type TidyWishes = Record<string, TidyLot>;

/** A reply as the card's own page would show it, once as the newest scene and once as an older one. */
export type Paint = (text: string) => string[];
export function painter(rules: readonly RegexRecord[], names: RewriteNames): Paint {
  const layers = [0, 6].map((depth) => selectRules(rules, { layer: 'display', placement: PLACEMENT.reply, depth }));
  return (text) => layers.map((list) => applyRules(text, list, names, safeMatcher));
}

interface Cut { from: number; to: number }
interface Token extends Cut { key: string; name: string; closing: boolean; lone: boolean }
interface Span extends Cut { key: string; name: string; open: number; close: number; attrs: string }
interface Scan { text: string; tokens: Token[]; spans: Span[]; comments: Cut[]; pages: Cut[]; codes: Cut[] }
interface Region extends Cut { framed: boolean }

const TAG = /<(\/?)([\p{L}_][\p{L}\p{N}_:.-]*)((?:\s(?:"[^"\n]*"|'[^'\n]*'|[^<>"'])*)?\/?)>/gu;
const BOX = /([[【{])(\/?)([\p{L}_][\p{L}\p{N}_-]{2,30})([\]】}])/gu;
const FOLD = /<details\b[^>]*>\s*<summary\b[^>]*>([\s\S]{0,200}?)<\/summary\s*>[\s\S]*?<\/details\s*>/gi;
const DRAW = /\bimage###[\s\S]*?###/gi;
const FENCE = /^[ \t]*(```+|~~~+)[^\n]*\n([\s\S]*?)\n?[ \t]*\1[ \t]*$/gm;
const PAGE = /<(?:!doctype|html|head|body|script|style)\b/i;
const FIELD = /^\s*[^\s:：|｜]{1,16}\s*[:：|｜]/;
const COMMENT = /<!--[\s\S]*?-->/g;
const CODE = /<\|[^|<>\n]{1,40}\|>/g;
/** Never seen, only put there so that a filter would not recognise a word. */
const INVISIBLE = /[\u200B\u2060\uFEFF\u00AD]/g;

const SHELL = /^(?:content|正文|main_?text|game_?(?:txt|text|content)|output|reply|response|narration|narrative|now_?plot|scene_?text|story_?(?:text|body|content|scene)|正文内容|剧情正文|story|剧情|故事|game|main|text|body|plot)$/iu;
const THINKS = /思考|思维|推演|推理|分析|草稿|构思|规划|自检|\b(?:think\w*|thought|cot|draft|plan\w*|reason\w*)\b/iu;
const RECAPS = /摘要|总结|小结|纪要|梗概|概要|回顾|回忆录|前情|编年|\b(?:summar\w*|recap|synopsis|digest|memory)\b/iu;
const LOGS = /(?:^|[_-])(?:log|chronicle|journal|timeline)s?$|日志|大事记|编年|世界(?:动态|推演|态势)/iu;
/** `plot: …`, `事件：…`: a record rather than a scene, whatever the tag around it is called. */
const RECORDED = /(?:^|\n)\s*(?:[-*•◆]\s*)?\**(?:plot|summary|events?|recap|剧情|事件|摘要|总结|小结|概要|梗概|经过|纪要)\**\s*[:：]/iu;
/** Stand-ins for a name rather than tags of the protocol. */
const NAMING = /^(?:user|char|bot)$/i;
const lower = (text: string) => text.toLowerCase();
const tag = (name: string) => `<${lower(name)}>`;
const within = (list: readonly Cut[], item: Cut) => list.some((other) => other.from <= item.from && other.to >= item.to);
const cut = (match: RegExpMatchArray): Cut => ({ from: match.index!, to: match.index! + match[0].length });

function scan(text: string): Scan {
  const tokens: Token[] = [];
  for (const match of text.matchAll(TAG)) tokens.push({ ...cut(match), key: tag(match[2]!), name: match[2]!, closing: Boolean(match[1]), lone: match[3]!.trimEnd().endsWith('/') });
  // `[NOTES] … [/NOTES]`: only a name that is also closed is a pair rather than a heading.
  const boxes = [...text.matchAll(BOX)].filter(([, open, , , close]) => ({ '[': ']', '【': '】', '{': '}' })[open!] === close);
  const closed = new Set(boxes.filter((match) => match[2]).map((match) => match[3]!));
  for (const match of boxes) if (closed.has(match[3]!)) tokens.push({ ...cut(match), key: `[${lower(match[3]!)}]`, name: match[3]!, closing: Boolean(match[2]), lone: false });
  tokens.sort((a, b) => a.from - b.from);
  // Each name is paired on its own, so blocks that cross one another are still whole.
  const waiting = new Map<string, Token[]>();
  const spans: Span[] = [];
  for (const token of tokens) {
    if (token.lone) continue;
    const open = waiting.get(token.key) ?? [];
    waiting.set(token.key, open);
    if (!token.closing) { open.push(token); continue; }
    const from = open.pop();
    if (from) spans.push({ key: token.key, name: from.name, from: from.from, open: from.to, close: token.from, to: token.to, attrs: text.slice(from.from + from.name.length + 1, from.to - 1).trim() });
  }
  for (const match of text.matchAll(FOLD)) {
    const name = match[1]!.replace(/<[^>]*>/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().slice(0, 24);
    const [head, tail] = [match[0].search(/<\/summary/i), match[0].lastIndexOf('</')];
    if (THINKS.test(name) || RECAPS.test(name)) spans.push({ ...cut(match), key: `fold:${lower(name)}`, name, open: match.index + match[0].indexOf('>', head) + 1, close: match.index + tail, attrs: '' });
  }
  for (const match of text.matchAll(DRAW)) spans.push({ ...cut(match), key: 'draw:', name: 'image###…###', open: match.index + 8, close: match.index + match[0].length - 3, attrs: '' });
  const pages: Cut[] = [];
  for (const match of text.matchAll(FENCE)) {
    if (PAGE.test(match[2]!)) { pages.push(cut(match)); continue; }
    const lines = match[2]!.split('\n').filter((line) => line.trim());
    const open = match.index + match[0].indexOf('\n') + 1;
    if (lines.length > 1 && lines.filter((line) => FIELD.test(line)).length >= lines.length * 0.6) spans.push({ ...cut(match), key: 'fence:', name: '代码框里的状态栏', open, close: open + match[2]!.length, attrs: '' });
  }
  const free = <T extends Cut>(list: T[]): T[] => (pages.length ? list.filter((item) => !within(pages, item)) : list);
  return { text, tokens: free(tokens), spans: free(spans).sort((a, b) => a.from - b.from), comments: free([...text.matchAll(COMMENT)].map(cut)), pages, codes: [...text.matchAll(CODE)].map(cut) };
}

/** How one log was written. */
export interface Habits { marks: TidyMark[]; lots: Map<string, TidyLot>; order: string[]; shells: ReadonlySet<string>; heads: ReadonlyMap<string, string>; parts: ReadonlyMap<string, string>; comments: boolean; lines: { key: string; test: RegExp }[]; repeats: ReadonlySet<string> }
export interface Named { name: string; text: string }
export interface Tidied {
  prose: string;
  parts: ReplyParts;
  asides: Named[];
  /** What the old host wrote down to remember this scene by. */
  recaps: Named[];
  /** Pages a reply brought along; the card's own page still shows them. */
  extra: string;
  choices: string;
  /** Short things from around the story that may say when and where. */
  clues: string[];
}

const planning = (item: Pick<Span, 'name' | 'key'>) => PLANNING_TAG.test(item.name) || (item.key.startsWith('fold:') && THINKS.test(item.name) && !RECAPS.test(item.name));
const recapping = (item: Pick<Span, 'name' | 'key'>) => RECAP_TAG.test(item.name) || LOGS.test(item.name) || (item.key.startsWith('fold:') && RECAPS.test(item.name));

/** Where the story stands in one reply: inside the innermost shell the log uses, or all of it when there is none. */
function storyOf(found: Scan, habits: Pick<Habits, 'order' | 'parts'>): Region {
  const { text, tokens, spans } = found;
  const thoughts = spans.filter(planning);
  const isShell = new Set(habits.order);
  for (const key of habits.order) {
    const mine = tokens.filter((item) => item.key === key && !item.lone);
    // A shell quoted while thinking is not the shell itself, unless it is the only one there is.
    const sober = mine.filter((item) => !within(thoughts, item));
    const use = sober.some((item) => !item.closing) || !mine.some((item) => !item.closing) ? sober : mine;
    const first = use.find((item) => !item.closing);
    const last = use.findLast((item) => item.closing);
    if (first && last && last.from >= first.to) return { from: first.to, to: last.from, framed: true };
    if (first) {
      // Never closed: it runs up to the next piece that cannot be story.
      const end = tokens.find((item) => item.from >= first.to && ((item.closing && isShell.has(item.key)) || (PROTOCOL_TAG.test(item.name) && !NAMING.test(item.name)) || (!item.closing && (planning(item) || recapping(item) || habits.parts.has(item.key)))));
      return { from: first.to, to: end?.from ?? text.length, framed: true };
    }
    if (last) return { from: Math.max(0, ...tokens.filter((item) => item.closing && item.to <= last.from && planning(item)).map((item) => item.to)), to: last.from, framed: true };
  }
  // Thinking whose opening went into the host's own reasoning field ends with a closing nobody opened.
  const paired = new Set(spans.map((item) => item.close));
  const loose = tokens.findLast((item) => item.closing && planning(item) && !paired.has(item.from));
  return { from: loose?.to ?? 0, to: text.length, framed: false };
}

const label = (item: { key: string; name: string }): string => (item.key.startsWith('fold:') ? `折叠块「${item.name}」` : item.key.startsWith('[') ? `[${item.name}]` : item.key.startsWith('<') ? `<${item.name}>` : item.name);
const words = (text: string) => text.replace(/<[^<>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const squash = (text: string) => text.replace(/\s+/g, '');
const clip = (text: string, size = 150) => (text.length > size ? `${text.slice(0, size)}…` : text);
const UNSEEN = /<!--[\s\S]*?-->|<(\w+)[^<>]*(?:display\s*:\s*none|\shidden\b)[^<>]*>[\s\S]*?<\/\1\s*>/gi;

/** What a card's rules make of one block: they show it, they hide it, or they have nothing to say about it. */
function treated(paint: Paint, text: string, span: Cut & { open: number; close: number }): 'shown' | 'hidden' | 'left' {
  const opening = text.slice(span.from, Math.max(span.open, span.from + 1));
  // A few characters out of the longest unbroken runs of words can only have come from here.
  const signs = text.slice(span.open, span.close).split(/<[^<>]*>|\n/).map(squash).filter((run) => run.length > 1).sort((a, b) => b.length - a.length).slice(0, 3).map((run) => run.slice(Math.floor(run.length / 3)).slice(0, 12));
  let hidden = false;
  for (const shown of paint(text)) {
    if (shown.split(opening).length >= text.split(opening).length) continue;
    const seen = shown.replace(UNSEEN, '');
    if (!signs.length || signs.some((sign) => squash(seen.replace(/<[^<>]*>/g, '')).includes(sign) || squash(seen).includes(sign))) return 'shown';
    hidden = true;
  }
  return hidden ? 'hidden' : 'left';
}

const signOf = (line: string): string | null => signed(line)?.sign ?? null;
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export interface Survey {
  layout: LayoutRecord;
  replies: string[];
  /** Greetings of the card: whatever stands in them is the card's own way of writing. */
  greetings?: string[];
  paint?: Paint;
  /** Tags the card's own scripts look for in a message. */
  reads?: readonly string[];
  /** The card draws something out of comments. */
  commented?: boolean;
  wishes?: TidyWishes;
}

/** Reads every reply of a log once and settles, mark by mark, what is story and what was only there for the host. */
export function surveyLog(input: Survey): Habits {
  const { layout, wishes = {} } = input;
  const scans = input.replies.map(scan);
  const heads = new Map(layout.parts.filter((item) => item.where === 'head').map((item) => [tag(item.name), item.name]));
  const parts = new Map(layout.parts.filter((item) => item.where !== 'head' && !item.flag).map((item) => [tag(item.name), item.name]));
  const flags = new Set(layout.parts.filter((item) => item.flag).map((item) => tag(item.name)));
  const known = new Set(layout.marks.map(tag));
  const reads = new Set((input.reads ?? []).map(tag));
  const native = new Set((input.greetings ?? []).flatMap((text) => scan(text).spans.map((item) => item.key)));
  const leaf = /<([^\s<>]+)[^<>\n]*>\n\{\{prose\}\}/.exec(layout.frame)?.[1];

  // -- Shells: the card's own, and whatever this log wraps most of its text in -----------------------
  const cover = new Map<string, { name: string; replies: number; share: number; size: number }>();
  for (const found of scans) {
    const thoughts = found.spans.filter(planning);
    // Next to a short scene, notes and recaps would otherwise make the shell look like a small part of the reply.
    const beside = found.spans.filter((item) => planning(item) || recapping(item) || parts.has(item.key) || heads.has(item.key) || (item.key.startsWith('<') && PROTOCOL_TAG.test(item.name)));
    const whole = Math.max(1, found.text.length - beside.filter((item) => !beside.some((other) => other !== item && other.from <= item.from && other.to >= item.to)).reduce((sum, item) => sum + item.to - item.from, 0));
    const best = new Map<string, Span>();
    for (const item of found.spans) { const other = best.get(item.key); if (item.key.startsWith('<') && !within(thoughts, item) && (!other || item.close - item.open > other.close - other.open)) best.set(item.key, item); }
    for (const [key, item] of best) { const entry = cover.get(key) ?? { name: item.name, replies: 0, share: 0, size: 0 }; entry.replies += 1; entry.share += Math.min(1, (item.close - item.open) / whole); entry.size += item.close - item.open; cover.set(key, entry); }
  }
  const barred = (name: string) => heads.has(tag(name)) || (HTML_TAG.test(name) && !SHELL.test(name)) || PLANNING_TAG.test(name) || RECAP_TAG.test(name) || PROTOCOL_TAG.test(name) || parts.has(tag(name)) || flags.has(tag(name));
  const own = new Set(layout.shells.map(tag));
  const holds = [...cover].filter(([key, item]) => !barred(item.name) && item.share / item.replies >= 0.5 && (own.has(key) || SHELL.test(item.name) || item.replies >= Math.max(3, scans.length * 0.4))).map(([key]) => key);
  const shells = new Set([...own, ...holds]);
  // The card's own word on which one is innermost goes first, then whichever holds the least besides the text.
  const mean = (key: string) => cover.get(key)!.size / cover.get(key)!.replies;
  const order = [...new Set([...(leaf ? [tag(leaf)] : []), ...[...shells].filter((key) => cover.has(key)).sort((a, b) => mean(a) - mean(b)), ...shells])];

  // -- Every other mark: where it stands, and what the card's page does with it -----------------------
  interface Seen { key: string; name: string; count: number; scenes: Set<number>; chars: number; before: number; after: number; edge: number; inside: number; crossing: number; filled: number; recorded: number; samples: string[]; at: { reply: number; span: Span }[]; /** Marks it stands in, one for each time it does. */ holders: string[] }
  const seen = new Map<string, Seen>();
  const note = (item: Cut & { key: string; name: string }, reply: number) => { const entry = seen.get(item.key) ?? { key: item.key, name: item.name, count: 0, scenes: new Set<number>(), chars: 0, before: 0, after: 0, edge: 0, inside: 0, crossing: 0, filled: 0, recorded: 0, samples: [], at: [], holders: [] }; seen.set(item.key, entry); entry.count += 1; entry.scenes.add(reply); entry.chars += item.to - item.from; return entry; };
  const skip = (item: { key: string; name: string }) => shells.has(item.key) || heads.has(item.key) || flags.has(item.key) || (item.key.startsWith('<') && (PROTOCOL_TAG.test(item.name) || (HTML_TAG.test(item.name) && !known.has(item.key))));
  const regions = scans.map((found) => storyOf(found, { order, parts }));
  scans.forEach((found, index) => {
    const region = regions[index]!;
    const walls = found.tokens.filter((item) => shells.has(item.key));
    // Without a shell, what hangs at the very end of a reply is an addition more often than not.
    const tail = new Set<Span>();
    if (!region.framed) for (let end = found.text.trimEnd().length; ;) { const last = found.spans.find((item) => item.to === end && item.from > region.from && !(item.key.startsWith('<') && HTML_TAG.test(item.name))); if (!last) break; tail.add(last); end = found.text.slice(0, last.from).trimEnd().length; }
    const paired = new Set<number>();
    for (const item of found.spans) {
      paired.add(item.from); paired.add(item.close);
      if (skip(item)) continue;
      const entry = note(item, index);
      const body = found.text.slice(item.open, item.close);
      const holder = found.spans.findLast((other) => other !== item && other.from <= item.from && other.to >= item.to && !skip(other));
      if (holder) entry.holders.push(holder.key);
      if (region.framed && item.to <= region.from) entry.before += 1;
      else if (region.framed && item.from >= region.to) entry.after += 1;
      // A block that holds or cuts across a shell of the story holds the story too.
      else if ((region.framed && item.from < region.from && item.to > region.to) || walls.some((wall) => wall.from > item.from && wall.to <= item.close && !walls.some((other) => other.key === wall.key && other.closing !== wall.closing && other.from > item.from && other.to <= item.close))) entry.crossing += 1;
      else if (tail.has(item)) entry.edge += 1;
      else entry.inside += 1;
      if (body.trim()) { entry.filled += 1; if (RECORDED.test(body) && body.length < 2400) entry.recorded += 1; if (entry.samples.length < 3) entry.samples.push(body); }
      if (entry.at.length < 3) entry.at.push({ reply: index, span: item });
    }
    // Openings nobody closed and closings nobody opened.
    for (const item of found.tokens) if (!paired.has(item.from) && !skip(item)) { const entry = note(item, index); if (region.framed && item.to <= region.from) entry.before += 1; else if (region.framed && item.from >= region.to) entry.after += 1; else entry.inside += 1; }
  });
  const told = (text: string) => /[。！？!?…]/.test(text) && !/^\s*[[{]/.test(text) && words(text).length >= 40;
  const judge = (entry: Seen): { lot: TidyLot; sure: boolean; why: string } => {
    const around = entry.before + entry.after;
    if (wishes[entry.key]) return { lot: wishes[entry.key]!, sure: true, why: '照你说的' };
    if (parts.has(entry.key)) return { lot: 'keep', sure: true, why: '这张卡自己的一块，和正文分开放，原卡界面照样显示' };
    if (planning(entry)) return { lot: 'drop', sure: true, why: '写给模型自己看的思考稿' };
    if (!entry.filled) return known.has(entry.key) && entry.inside ? { lot: 'keep', sure: true, why: '这张卡会排版的记号' } : /\p{Script=Han}/u.test(entry.name) && !around ? { lot: 'keep', sure: false, why: '孤零零一个记号，说不准是不是正文' } : { lot: 'drop', sure: true, why: '空壳子，里面没有字' };
    if (entry.crossing) return { lot: 'bare', sure: true, why: '只是把正文裹起来的外壳' };
    if (entry.key === 'draw:') return { lot: 'drop', sure: true, why: '给生图插件的提示词' };
    const looks = input.paint ? entry.at.map((item) => treated(input.paint!, scans[item.reply]!.text, item.span)) : [];
    if (reads.has(entry.key)) return { lot: 'keep', sure: true, why: '这张卡自己的界面要读它' };
    if (looks.length && looks.every((item) => item === 'hidden')) return recapping(entry) ? { lot: 'recap', sure: true, why: '旧的前情小结，改记进记忆' } : { lot: 'drop', sure: true, why: '这张卡自己也不给人看' };
    if (looks.includes('shown') || (known.has(entry.key) && !around)) return { lot: 'keep', sure: true, why: '这张卡会排版的记号' };
    if (recapping(entry) || (entry.recorded > entry.filled / 2 && around + entry.edge >= entry.inside)) return { lot: 'recap', sure: true, why: '旧的前情小结，改记进记忆' };
    if (native.has(entry.key)) return { lot: 'keep', sure: true, why: '开场白里就有，是这张卡自己的写法' };
    if (CHOICES.test(entry.name) && around + entry.edge >= entry.inside) return { lot: 'aside', sure: true, why: '给你挑的选项' };
    if (entry.after > entry.before && entry.after >= entry.inside && entry.samples.some(told)) return { lot: 'aside', sure: true, why: '跟在正文后面的附带内容，放在这一幕旁边，点开才看' };
    if (around) return { lot: 'drop', sure: true, why: '写在正文外面，在原来那边是藏起来的' };
    if (entry.edge > entry.inside) return { lot: 'aside', sure: false, why: '总跟在末尾，不像正文；先放在这一幕旁边' };
    return { lot: 'keep', sure: false, why: '夹在正文里，说不准是不是正文' };
  };
  const marks: TidyMark[] = [];
  const lots = new Map<string, TidyLot>();
  const verdicts = new Map([...seen].map(([key, entry]) => [key, judge(entry)]));
  // What only ever stands inside a block that stays is a piece of that block.
  const piece = (entry: Seen, depth = 0): boolean => !wishes[entry.key] && !planning(entry) && entry.holders.length === entry.count && depth < 6 && entry.holders.every((key) => { const holder = seen.get(key); return holder && (verdicts.get(key)!.lot === 'keep' || piece(holder, depth + 1)); });
  for (const entry of seen.values()) {
    const verdict = verdicts.get(entry.key)!;
    if (piece(entry)) { lots.set(entry.key, 'keep'); continue; }
    lots.set(entry.key, verdict.lot);
    marks.push({ key: entry.key, label: label(entry), ...verdict, count: entry.count, scenes: entry.scenes.size, chars: entry.chars, sample: clip(words(entry.samples[0] ?? '')) });
  }
  const habits: Habits = { marks, lots, order, shells, heads, parts, comments: wishes['<!---->'] ? wishes['<!---->'] === 'keep' : Boolean(input.commented), lines: [], repeats: new Set() };
  const plain = (key: string, name: string, why: string, pick: (found: Scan) => string[], lot: TidyLot = 'drop') => {
    const found = scans.map(pick).filter((list) => list.length);
    if (!found.length) return;
    const all = found.flat();
    lots.set(key, wishes[key] ?? lot);
    marks.push({ key, label: name, lot: lots.get(key)!, sure: true, why: wishes[key] ? '照你说的' : why, count: all.length, scenes: found.length, chars: all.reduce((sum, item) => sum + item.length, 0), sample: clip(words(all.map((item) => item.replace(/^<!--|-->$/g, '')).find((item) => item.trim()) ?? '')) });
  };
  if (!input.commented) plain('<!---->', '<!-- … -->', '注释，原来就看不见', (found) => found.comments.map((at) => found.text.slice(at.from, at.to)));
  plain('code:', '<|…|>', '给模型接口的控制符', (found) => found.codes.map((at) => found.text.slice(at.from, at.to)));

  // -- Lines with a sign of their own, and one line said in scene after scene -------------------------
  const signs = new Map<string, { count: number; scenes: Set<number>; chars: number; sample: string; at: { reply: number; line: string }[]; kana: number }>();
  const said = new Map<string, Set<number>>();
  scans.forEach((found, index) => {
    for (const line of settle(found, regions[index]!, habits).prose.split('\n')) {
      const text = line.trim();
      if (text.length >= 6 && text.length <= 200 && /\p{L}/u.test(text)) (said.get(text) ?? said.set(text, new Set()).get(text)!).add(index);
      const sign = signOf(line);
      if (!sign) continue;
      const entry = signs.get(sign) ?? { count: 0, scenes: new Set<number>(), chars: 0, sample: text, at: [], kana: 0 };
      entry.count += 1; entry.scenes.add(index); entry.chars += text.length;
      if (/[ぁ-ヿ]/.test(text)) entry.kana += 1;
      if (entry.at.length < 3) entry.at.push({ reply: index, line });
      signs.set(sign, entry);
    }
  });
  for (const [sign, entry] of signs) {
    if (entry.count < 6 || (entry.scenes.size < 2 && entry.count < 12)) continue;
    const key = `line:${sign}`;
    const [open, close] = sign.split('…') as [string, string];
    const looks = input.paint ? entry.at.map(({ reply, line }) => { const { text } = scans[reply]!; const from = text.indexOf(line); const at = from + line.search(/\S/); return treated(input.paint!, text, { from: at, open: from + line.indexOf(open.at(-1)!) + 1, close: text.lastIndexOf(close, from + line.length), to: from + line.length }); }) : [];
    const gone = looks.length > 0 && looks.every((item) => item === 'hidden');
    const lot = wishes[key] ?? (gone ? 'drop' : 'keep');
    marks.push({ key, label: sign, lot, sure: Boolean(wishes[key]) || gone || looks.includes('shown'), why: wishes[key] ? '照你说的' : gone ? '这张卡自己也不给人看' : looks.includes('shown') ? '这张卡会排版的记号' : entry.kana > entry.count * 0.7 ? '整行日文，多半是预设让模型先写的底稿或双语对照' : '整行都裹在同一种记号里，多半是预设留给正则认的', count: entry.count, scenes: entry.scenes.size, chars: entry.chars, sample: clip(entry.sample) });
    lots.set(key, lot);
    if (lot !== 'keep') habits.lines.push({ key, test: new RegExp(`^[ \\t]*${[...open].map(escape).join('[ \\t]*')}([^\\n]+?)${escape(close)}[ \\t]*$`, 'gmu') });
  }
  const often = Math.max(4, Math.ceil(scans.length * 0.35));
  const repeats = new Set<string>();
  for (const [text, at] of said) {
    if (at.size < often || signOf(text) || /^<|^[-*=—]+$/.test(text)) continue;
    const key = `same:${text}`;
    const lot = wishes[key] ?? 'keep';
    marks.push({ key, label: clip(text, 40), lot, sure: Boolean(wishes[key]), why: wishes[key] ? '照你说的' : '一字不差地出现在很多幕里，可能是预设让模型每次都写的', count: at.size, scenes: at.size, chars: at.size * text.length, sample: clip(text) });
    lots.set(key, lot);
    if (lot !== 'keep') repeats.add(text);
  }
  habits.repeats = repeats;
  marks.sort((a, b) => Number(a.sure) - Number(b.sure) || b.chars - a.chars);
  return habits;
}

/** Leaves the cuts out. Only the blank space on either side of a cut closes up; everything else stands as it was. */
function without(text: string, from: number, to: number, cuts: readonly Cut[]): string {
  let out = '';
  let at = from;
  const join = (next: string) => {
    const left = /[ \t\n]*$/.exec(out)![0];
    const right = /^[ \t\n]*/.exec(next)![0];
    const [a, b] = [left.split('\n').length - 1, right.split('\n').length - 1];
    out = !out || !next ? out + next : a && b ? `${out.slice(0, out.length - left.length)}${'\n'.repeat(Math.min(2, Math.max(a, b)))}${/[ \t]*$/.exec(right)![0]}${next.slice(right.length)}` : left && right && !a && !b ? out + next.slice(right.length) : out + next;
  };
  for (const item of [...cuts].sort((a, b) => a.from - b.from || b.to - a.to)) {
    if (item.to <= at) continue;
    if (item.from >= to) break;
    if (item.from > at) join(text.slice(at, item.from));
    at = Math.min(to, item.to);
  }
  if (at < to) join(text.slice(at, to));
  return out.replace(/^(?:[ \t]*\n)+|\s+$/g, '');
}

function settle(found: Scan, region: Region, habits: Habits): Tidied {
  const { text, tokens, spans } = found;
  const out: Tidied = { prose: '', parts: {}, asides: [], recaps: [], extra: found.pages.map((item) => text.slice(item.from, item.to).trim()).join('\n\n'), choices: '', clues: [] };
  const put = (name: string, value: string) => { const next = value.trim(); if (next && !out.parts[name]?.includes(next)) out.parts[name] = out.parts[name] ? `${out.parts[name]}\n\n${next}` : next; };
  const cuts: Cut[] = [...found.pages, ...found.codes];
  const gone: Cut[] = [];
  const lift = (item: Cut) => { cuts.push(item); gone.push(item); };
  // Widest first, so that whatever leaves takes along what is inside it.
  for (const item of [...spans].sort((a, b) => b.to - b.from - (a.to - a.from))) {
    if (habits.shells.has(item.key) || within(gone, item)) continue;
    const body = text.slice(item.open, item.close);
    const outside = region.framed && (item.to <= region.from || item.from >= region.to);
    if (habits.heads.has(item.key)) {
      // A heading holds a line; the same tag around whole passages is one more shell.
      if (body.trim().length < 200 && !/<[\p{L}_]/u.test(body)) { put(habits.heads.get(item.key)!, body); lift(item); } else cuts.push({ from: item.from, to: item.open }, { from: item.close, to: item.to });
      continue;
    }
    const lot = habits.lots.get(item.key);
    if (!lot) continue;
    const own = habits.parts.get(item.key);
    if (lot === 'keep' && !own && !outside) continue;
    if (lot === 'keep') put(own ?? item.name, item.attrs || !item.key.startsWith('<') ? text.slice(item.from, item.to) : body);
    else if (lot === 'bare') { cuts.push({ from: item.from, to: item.open }, { from: item.close, to: item.to }); continue; }
    else if (!body.trim()) { /* nothing in it to put anywhere */ }
    else if (CHOICES.test(item.name)) out.choices = body.trim();
    else if (lot === 'aside') out.asides.push({ name: item.name, text: body.trim() });
    else if (lot === 'recap') out.recaps.push({ name: item.name, text: body.trim() });
    else if (outside && body.trim().length < 200 && !planning(item)) out.clues.push(words(body));
    lift(item);
  }
  const paired = new Set(spans.flatMap((item) => [item.from, item.close]));
  for (const item of tokens) {
    if (habits.shells.has(item.key) || (item.key.startsWith('<') && PROTOCOL_TAG.test(item.name) && !NAMING.test(item.name))) { cuts.push(item); continue; }
    if (paired.has(item.from) || within(gone, item)) continue;
    const head = habits.heads.get(item.key);
    if (head) {
      // A heading left open ends with its line.
      const line = item.closing ? '' : text.slice(item.to, `${text}\n`.indexOf('\n', item.to));
      const said = line.trim() && line.length < 120 && !/[<>]/.test(line);
      if (said) put(head, line);
      cuts.push({ from: item.from, to: item.to + (said ? line.length : 0) });
    } else if ((habits.lots.get(item.key) ?? 'keep') !== 'keep') cuts.push(item); // Half a pair: the sign goes, the words around it stay.
  }
  if (!habits.comments) cuts.push(...found.comments);
  const story = text.slice(region.from, region.to);
  for (const { key, test } of habits.lines) for (const match of story.matchAll(test)) {
    const from = region.from + match.index;
    const at = from + match[0].indexOf(match[1]!);
    if (habits.lots.get(key) === 'bare') cuts.push({ from, to: at }, { from: at + match[1]!.length, to: from + match[0].length }); else cuts.push({ from, to: from + match[0].length });
  }
  if (habits.repeats.size) { let at = region.from; for (const line of story.split('\n')) { if (habits.repeats.has(line.trim())) cuts.push({ from: at, to: at + line.length }); at += line.length + 1; } }
  out.prose = without(text, region.from, region.to, cuts);
  if (region.framed) for (const [from, to] of [[0, region.from], [region.to, text.length]] as const) for (const line of without(text, from, to, [...cuts, ...tokens]).split('\n')) if (line.trim() && line.length < 300) out.clues.push(line.trim());
  return out;
}

export const plainText = (text: string): string => text.replace(/\r\n/g, '\n').replace(INVISIBLE, '');
/** One reply without what the old host needed: the story, the card's own pieces beside it, and the recaps that go into memory. */
export function tidyReply(habits: Habits, reply: string): Tidied {
  const found = scan(plainText(reply));
  return settle(found, storyOf(found, habits), habits);
}

/** Whether everything kept is in the original, in the order it stood there. */
export function verbatim(source: string, prose: string): boolean {
  const from = plainText(source);
  let at = 0;
  for (const line of prose.split('\n')) for (let rest = line.trim(); rest; ) {
    // A sign taken out of the middle of a line leaves two pieces: the longest beginning that is still there, then the remainder.
    let size = rest.length;
    let next = from.indexOf(rest, at);
    if (next < 0) { let [low, high] = [0, rest.length - 1]; while (low < high) { const middle = (low + high + 1) >> 1; if (from.indexOf(rest.slice(0, middle), at) >= 0) low = middle; else high = middle - 1; } size = low; next = from.indexOf(rest.slice(0, size), at); }
    if (!size) return false;
    at = next + size;
    rest = rest.slice(size).trimStart();
  }
  return true;
}

const ASKED = /^(?:(?:本轮|当前|最新)?(?:用户|玩家)(?:的)?(?:本轮|当前)?(?:输入|行动|发言|消息)|(?:interactive|user|player)_?(?:input|action|message)|input)$/iu;
/** What the player said, without the wrapping some extensions put around it before sending. */
export function tidyAction(text: string): string {
  const source = plainText(text);
  const own = tagTree(source).find((item) => ASKED.test(item.name) && innerOf(source, item).trim());
  return (own ? innerOf(source, own) : source).replace(COMMENT, '').trim();
}
