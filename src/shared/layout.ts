/**
 * How a card lays out one whole reply, and how to take such a reply apart.
 *
 * A single reply had to carry everything at once, so authors wrapped each piece in a tag and let display rules pick
 * the pieces out again. An agent hands the pieces in separately; only the card's own page still wants them wrapped.
 */
import type { LoreRecord, OpeningRecord, RegexRecord, SectionRecord } from './pack';

export interface LayoutPart {
  name: string;
  /** What the card's own rule calls it, for people. */
  title: string;
  /** `head` sits inside the shell next to the story: a chapter name, a date. The others stand before or after it. */
  where: 'head' | 'before' | 'after';
  /** One empty tag whose attributes say everything. It is handed in as those attributes, one mark a line. */
  flag?: true;
  /** Only the card's own rules read it; no reader is ever shown it. */
  quiet?: true;
}
export interface LayoutRecord {
  /** One whole reply with `{{prose}}` and `{{part}}` holes; empty when the card asks for no shell. */
  frame: string;
  /** Tags that only wrap the story, outermost first, the ones other presets wrap around it included. */
  shells: string[];
  parts: LayoutPart[];
  /** Tags that belong in the text, because they say where something happens. */
  marks: string[];
  /** Tags that only file one whole document of the card; nothing else ever mentions them. */
  covers?: string[];
  /** Tags the card passed its whole state on in. The state has a place of its own in what the writer is given, so advice that names such a tag means that place. */
  relays?: string[];
}
export const NO_LAYOUT: LayoutRecord = { frame: '', shells: [], parts: [], marks: [] };

/** `sample` is an actual reply of the card, `guide` advice about how to write one. */
export interface LayoutSource { title: string; text: string; sample?: boolean; guide?: boolean }
export type LayoutRule = Pick<RegexRecord, 'title' | 'find' | 'replace' | 'kind' | 'scope' | 'enabled'>;

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const HTML_TAG = /^(?:a|abbr|address|article|aside|audio|b|base|bdi|bdo|big|blockquote|body|br|button|canvas|caption|center|circle|cite|code|col|colgroup|dd|defs|del|details|dfn|dialog|div|dl|dt|ellipse|em|embed|fieldset|figcaption|figure|filter|font|footer|form|g|h[1-6]|head|header|hr|html|i|iframe|img|input|ins|kbd|label|legend|li|line|link|main|mark|marquee|mask|meta|nav|object|ol|optgroup|option|output|p|param|path|pattern|picture|polygon|polyline|pre|progress|q|rect|rp|rt|ruby|s|samp|script|section|select|small|source|span|stop|strike|strong|style|sub|summary|sup|svg|symbol|table|tbody|td|template|textarea|tfoot|th|thead|title|tr|track|tspan|tt|u|ul|use|var|video|wbr)$/i;
/** Blocks other parts of the compiler already turned into tool arguments. */
export const PROTOCOL_TAG = /^(?:updatevariables?|updatevariablevariable|variableupdate|json_?patch|initvar|update|updateanalysis|statusplaceholderimpl|state|plot-log|user|char|bot|start|end)$/i;
/** Thinking aloud before the story. An agent thinks for itself. */
export const PLANNING_TAG = /^(?:thinking|think|thought(?:_?process|s)?|analysis|analy[sz]e|reasoning|reflection|planning|plan|draft|scratchpad|cot|chain_?of_?thought|思考|思维链?|推演|检查|规划|分析|草稿|自检|[\p{L}\p{N}]+_check|check_[\p{L}\p{N}]+|[\p{L}\p{N}]*_(?:think(?:ing)?|plan|draft|thought|cot))$/iu;
/** Recaps a card asked for because the host forgot; the story's own memory took over. */
export const RECAP_TAG = /^(?:sum|summary|summar(?:y|ies)_?\w*|[a-z]+_summary|recap|abstract|synopsis|digest|memory_?(?:log|note|block)?|plot_?summary|小?总结|小结|摘要|梗概|概要|概括|回忆录?|剧情(?:总结|摘要|回顾)|前情提要)$/iu;

/** What variable frameworks teach authors to call the block that relays the whole state. */
const RELAY = /<\/?((?:status_?)?current_?(?:status_?)?variables?)\s*\/?>/gi;
/** Where the writer finds the state. */
const STATE_PLACE = '【状态】';
const SHELL = /^(?:content|正文|story|main_?text|game_?(?:txt|text|content)|剧情|output|reply|response|game|narration|narrative|main|text|body|now_?plot|plot|scene_?text|story_?(?:text|body|content|scene)|正文内容|剧情正文|故事)$/iu;
const LEAF = /^(?:now_?plot|main_?text|game_?(?:txt|text)|正文|正文内容|剧情正文|narration|narrative|scene_?text|plot|body|text|main|story_?(?:text|body|content)|content)$/iu;
const HEADING = /^(?:title|chapter(?:_?(?:name|title))?|story|time|date|clock|place|location|scene|weather|标题|章节?|章名|章回|回目|剧情|时间|日期|时刻|地点|位置|场景|天气)$/iu;
const PLACEHOLDER = /正文|(?:剧情|故事)(?:内容|文本|主体)|叙述|叙事|对白|旁白|\b(?:story|main|narrative|scene|reply)\s*(?:text|content|body|goes)|\byour\s+(?:reply|story|response|text)|^\s*(?:\.{3,}|…+|⋯+)\s*$/i;
const INSTRUCTS = /标签|包裹|格式|输出|回复|放在|写在|写进|放进|结构|排版|\bwrap|\bformat|\boutput|\btags?\b|\benclos/i;

export interface TagNode { name: string; attrs: string; from: number; open: number; close: number; to: number; children: TagNode[] }
const TAG = /<(\/?)([\p{L}_][\p{L}\p{N}_:.-]*)((?:\s(?:"[^"\n]*"|'[^'\n]*'|[^<>"'])*)?)>/gu;
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Paired tags as a tree. Marks left open and stray closings are simply not in it. */
export function tagTree(text: string): TagNode[] {
  const roots: TagNode[] = [];
  const stack: TagNode[] = [];
  for (const match of text.matchAll(TAG)) {
    const [all, slash, name, attrs] = match as unknown as [string, string, string, string];
    const at = match.index;
    if (attrs.endsWith('/')) continue;
    if (!slash) { stack.push({ name, attrs: attrs.trim(), from: at, open: at + all.length, close: -1, to: -1, children: [] }); continue; }
    const index = stack.findLastIndex((item) => same(item.name, name));
    if (index < 0) continue;
    const [node, ...open] = stack.splice(index) as [TagNode, ...TagNode[]];
    for (const item of open) node.children.push(...item.children);
    node.close = at;
    node.to = at + all.length;
    node.children.sort((a, b) => a.from - b.from);
    (stack.at(-1)?.children ?? roots).push(node);
  }
  for (const item of stack) roots.push(...item.children);
  return roots.sort((a, b) => a.from - b.from);
}
export const innerOf = (text: string, node: TagNode): string => text.slice(node.open, node.close);
const walkTags = (nodes: TagNode[], visit: (node: TagNode, parents: TagNode[]) => boolean | void, parents: TagNode[] = []): void => { for (const node of nodes) if (visit(node, parents) !== false) walkTags(node.children, visit, [...parents, node]); };

/** Tag names a pattern looks for: `<name>`, `</name>`, `<(?:one|two)\b`, with the optional spaces authors allow. */
export function namesIn(pattern: string): string[] {
  const flat = pattern.replace(/\\\//g, '/').replace(/\[<＜\]|\[＜<\]/g, '<').replace(/<(?:\\s|\[ \\t\]| )[*+?]*/g, '<').replace(/<\/\??(?:(?:\\s|\[ \\t\]| )[*+?]*)?/g, '<');
  const out = new Set<string>();
  for (const [, list] of flat.matchAll(/<\(?(?:\?:)?((?:[\p{L}_][\p{L}\p{N}_-]*)(?:\|[\p{L}_][\p{L}\p{N}_-]*)*)/gu)) for (const name of list!.split('|')) out.add(name);
  return [...out];
}

interface Shape { path: TagNode[]; heads: TagNode[]; score: number; text: string; source: LayoutSource }

/** The child that carries the story itself, when a wrapper has one. */
function carrier(text: string, node: TagNode): TagNode | null {
  let own = innerOf(text, node);
  for (const child of [...node.children].reverse()) own = own.slice(0, child.from - node.open) + own.slice(child.to - node.open);
  const rated = node.children.filter((child) => !HTML_TAG.test(child.name) && !PROTOCOL_TAG.test(child.name) && !PLANNING_TAG.test(child.name)).map((child) => {
    const inner = innerOf(text, child);
    const lines = inner.split('\n').filter((line) => line.trim()).length;
    const long = lines > 1 || inner.trim().length > 160;
    return { child, size: inner.trim().length, score: (LEAF.test(child.name) ? 2 : SHELL.test(child.name) ? 1 : 0) + (PLACEHOLDER.test(inner) ? 2 : 0) + (long ? 2 : 0) - (HEADING.test(child.name) && !long ? 2 : 0) };
  }).sort((a, b) => b.score - a.score || b.size - a.size)[0];
  return rated && rated.score >= 2 && (own.trim().length <= 40 || own.trim().length < rated.size) ? rated.child : null;
}

function shapeOf(source: LayoutSource, node: TagNode, sought: ReadonlySet<string>): Shape | null {
  const { text } = source;
  const path = [node];
  for (let next = carrier(text, node); next; next = carrier(text, next)) path.push(next);
  const leaf = path.at(-1)!;
  const inner = innerOf(text, leaf);
  const heads = path.slice(0, -1).flatMap((level, index) => level.children.filter((child) => child !== path[index + 1] && !child.children.length && !HTML_TAG.test(child.name) && !PLANNING_TAG.test(child.name) && !PROTOCOL_TAG.test(child.name) && innerOf(text, child).trim().length < 160 && child.from < path[index + 1]!.from));
  const placeholder = !inner.trim() || PLACEHOLDER.test(inner.slice(0, 400));
  const score = (path.some((item) => sought.has(item.name.toLowerCase())) ? 3 : 0) + (source.sample ? 2 : 0) + (placeholder ? 2 : 0) + (source.guide ? 1 : 0)
    + (INSTRUCTS.test(`${source.title}\n${text.slice(Math.max(0, node.from - 200), node.from)}`) ? 1 : 0) + (heads.length ? 1 : 0)
    // Background that merely happens to be filed under such a tag is not a layout.
    - (!source.sample && inner.length > 1500 ? 4 : 0) - (!source.sample && !placeholder && inner.length > 300 ? 3 : 0) - (source.sample && inner.trim().length < 40 ? 2 : 0);
  return score >= 4 ? { path, heads, score, text, source } : null;
}

/** Advice a rule module hands the writer while the story runs, dug out of its string literals. */
function adviceIn(code: string): LayoutSource[] {
  const out: LayoutSource[] = [];
  let until = 0;
  for (const match of code.matchAll(/<\/?([\p{L}_][\p{L}\p{N}_-]*)>/gu)) {
    if (match.index < until || !SHELL.test(match[1]!)) continue;
    const around = code.slice(Math.max(0, match.index - 240), match.index + 700);
    if ((around.match(/\p{Script=Han}|\b[a-z]{3,}\s[a-z]{2,}\b/gu)?.length ?? 0) < 40 || /\\s\*|\[\^<|\(\?[:=!<]/.test(code.slice(Math.max(0, match.index - 30), match.index + 60))) continue;
    until = match.index + 700;
    out.push({ title: '规则模块给主笔的说明', text: around.replace(/\\n/g, '\n').replace(/(["'`])\s*,\s*\1/g, '\n'), guide: true });
  }
  return out;
}

const STATED = /(?:正文|剧情|故事|叙事|叙述|回复内容|\b(?:story|narration|narrative|main text|reply))[^。！？\n<]{0,24}(?:放|写|包|置|裹|输出|\bwrap\w*|\benclos\w*|\bput\b|\binside\b|\bwithin\b|\bin\b)[^。！？\n<]{0,14}[`「『"“]?<([\p{L}_][\p{L}\p{N}_-]*)>/giu;
const TITLE = (title: string) => title.replace(/^\s*(?:[\[【（(][^\]】）)]{1,10}[\]】）)]\s*)+/, '').trim() || title.trim();

/** Reads the shell, the pieces around the story and the marks inside it out of what a card says and what its page looks for. */
export function findLayout(sources: LayoutSource[], rules: LayoutRule[], code: string[] = [], read: string[] = []): LayoutRecord {
  const live = rules.filter((rule) => rule.enabled);
  const shown = new Map<string, { title: string; sure: number }>();
  const hidden = new Set<string>();
  const wanted = new Set(read.map((name) => name.toLowerCase()));
  const sought = new Set<string>();
  for (const rule of live) {
    const names = namesIn(rule.find);
    for (const [index, name] of names.entries()) {
      const key = name.toLowerCase();
      sought.add(key);
      if (rule.scope === 'prompt') continue;
      if (rule.kind === 'hide') { hidden.add(key); continue; }
      // A rule about this one tag names it best; one that merely mentions it says something else.
      const sure = names.length === 1 ? 3 : index === 0 && !SHELL.test(name) ? 2 : 0;
      if (sure > (shown.get(key)?.sure ?? -1)) shown.set(key, { title: TITLE(rule.title), sure });
    }
  }
  for (const text of code) for (const [, name] of text.matchAll(/<\/([\p{L}_][\p{L}\p{N}_-]*)>/gu)) if (SHELL.test(name!)) sought.add(name!.toLowerCase());
  sources = [...sources, ...code.flatMap(adviceIn)];

  const shapes: Shape[] = [];
  for (const source of sources) {
    if (!/<\/[\p{L}_]/u.test(source.text)) continue;
    walkTags(tagTree(source.text), (node) => { if (!SHELL.test(node.name)) return; const shape = shapeOf(source, node, sought); if (!shape) return; shapes.push(shape); return false; });
  }
  const signature = (shape: Shape) => [...shape.path.map((item) => item.name), '/', ...shape.heads.map((item) => item.name)].join(' ');
  const tally = new Map<string, number>();
  for (const shape of shapes) tally.set(signature(shape), (tally.get(signature(shape)) ?? 0) + 1);
  const best = [...shapes].sort((a, b) => b.score - a.score || b.heads.length + b.path.length - a.heads.length - a.path.length || tally.get(signature(b))! - tally.get(signature(a))!)[0];
  let stated = '';
  if (!best) for (const source of sources) { if (source.sample) continue; for (const [, name] of source.text.matchAll(STATED)) if (SHELL.test(name!) && (source.guide || sought.has(name!.toLowerCase()))) stated ||= name!; }

  const lower = (list: string[]) => new Set(list.map((item) => item.toLowerCase()));
  const heads = best?.heads.map((item) => item.name) ?? [];
  const headed = lower(heads);
  const shells = [...new Set([...(best?.path.map((item) => item.name) ?? []), ...(stated ? [stated] : []), ...shapes.flatMap((shape) => shape.path.map((item) => item.name)), ...live.flatMap((rule) => namesIn(rule.find)).filter((name) => SHELL.test(name) && !HTML_TAG.test(name))])].filter((name, index, all) => !headed.has(name.toLowerCase()) && all.findIndex((item) => same(item, name)) === index);
  const shelled = lower(shells);
  const reserved = (name: string) => { const key = name.toLowerCase(); return shelled.has(key) || headed.has(key) || HTML_TAG.test(name) || PROTOCOL_TAG.test(name); };

  // -- Pieces beside the story ----------------------------------------------------------------
  const asks = new Map<string, { name: string; score: number; before: number; after: number; inside: number; empty: number; full: number }>();
  const ask = (name: string) => { const key = name.toLowerCase(); const known = asks.get(key) ?? { name, score: 0, before: 0, after: 0, inside: 0, empty: 0, full: 0 }; asks.set(key, known); return known; };
  const wrapped = shells.length ? `</?(?:${shells.map(escape).join('|')})>` : '(?!)';
  const beside = new RegExp(`(?:${wrapped}|正文|剧情|回复|故事)[\\s\`」』"”的标签块闭合结束写完输出]{0,8}(之?外(?:面|侧|层)?|以外|之?后(?:面)?|之?前(?:面)?|最?末尾|结尾|最后|开头|最前)|\\b(before|after|outside(?: of)?|at the (?:very )?(?:end|start|beginning) of)\\s+(?:the\\s+|your\\s+)?(?:${wrapped}|story|reply|response|main text|narration)`, 'giu');
  // The protocol pass has already sent these to their own argument.
  const sent = /`(?:extra|parts)`/g;
  // A block the author shows to nobody and yet asks for is there for the card's scripts, or for the writer's own checks.
  for (const key of hidden) if (!shown.get(key)?.sure) wanted.add(key);
  for (const source of sources) {
    const tree = tagTree(source.text);
    // A tag around a whole document only files it; its name is not a piece of a reply.
    const covers = new Set(tree.filter((node) => node.to - node.from > source.text.trim().length * 0.7 && !source.sample).map((node) => node.name.toLowerCase()));
    const pieces = tree.length === 1 && covers.size ? tree[0]!.children : tree;
    for (const node of pieces) if (wanted.has(node.name.toLowerCase()) && !reserved(node.name) && (source.sample || !source.text.slice(source.text.lastIndexOf('\n', node.from - 1) + 1, node.from).trim())) ask(node.name).score += 2;
    walkTags(tree, (node, parents) => {
      const within = parents.findIndex((item) => shelled.has(item.name.toLowerCase()));
      if (within >= 0 && !reserved(node.name)) ask(node.name).inside += 1;
    });
    // In a whole reply, whatever stands beside the shell is a piece of its own.
    const story = shapes.find((shape) => shape.source === source && shape.path.length + shape.heads.length > 1)?.path[0];
    const level = (nodes: TagNode[]): TagNode[] => { const holder = nodes.find((node) => node.from <= story!.from && node.to >= story!.to); return !holder || holder.from === story!.from ? nodes : level(holder.children); };
    if (story) for (const node of level(tree)) { if (node.from === story.from || reserved(node.name)) continue; const gap = node.to <= story.from ? source.text.slice(node.to, story.from) : source.text.slice(story.to, node.from); if (source.sample || gap.trim().length < 12) { const entry = ask(node.name); entry.score += 2; entry[node.from < story.from ? 'before' : 'after'] += 1; } }
    if (source.sample) continue;
    for (const match of [...source.text.matchAll(beside), ...source.text.matchAll(sent)]) {
      const from = Math.max(...['\n', '。', '；', '！', '？'].map((mark) => source.text.lastIndexOf(mark, match.index - 1))) + 1;
      const stop = /[\n。；！？]/.exec(source.text.slice(match.index + match[0].length));
      const to = stop ? match.index + match[0].length + stop.index : source.text.length;
      const word = match[1] ?? match[2] ?? '';
      // A line that ends in a colon introduces the block below it.
      const end = source.text.indexOf('\n', match.index);
      const below = end > 0 && /[:：]\s*$/.test(source.text.slice(match.index, end)) ? /^\s*<([\p{L}_][\p{L}\p{N}_-]*)/u.exec(source.text.slice(end, end + 80))?.[1] : undefined;
      for (const [name, empty] of [...[...source.text.slice(from, to).matchAll(/<\/?([\p{L}_][\p{L}\p{N}_-]*)([^<>\n]*)>/gu)].map((item) => [item[1]!, /\S\s*\/$/.test(item[2]!)] as const), [below ?? '', false] as const]) {
        if (!name || reserved(name) || covers.has(name.toLowerCase())) continue;
        const entry = ask(name);
        entry.score += 2;
        entry[empty ? 'empty' : 'full'] += 1;
        if (/前|开头|before|start|beginning/i.test(word)) entry.before += 1; else entry.after += 1;
      }
    }
  }
  // Marks the author's own rules list side by side with one of these work the same way.
  const flagged = new Set([...asks.values()].filter((item) => item.score >= 2 && !item.inside && item.empty && !item.full).map((item) => item.name.toLowerCase()));
  if (flagged.size) for (const rule of live) for (const [, group] of rule.find.matchAll(/<(?:\\\/\??)?(?:\((?:\?:)?)+((?:[\p{L}_][\p{L}\p{N}_-]*)(?:\|[\p{L}_][\p{L}\p{N}_-]*)+)\)+(?:\\s\+|\(\?=\[\\s)/gu)) {
    const names = group!.split('|');
    if (names.some((name) => flagged.has(name.toLowerCase()))) for (const name of names) { const entry = asks.get(name.toLowerCase()); if (!reserved(name) && !entry?.inside && !entry?.full) { const found = ask(name); found.score = Math.max(found.score, 2); found.after ||= 1; found.empty ||= 1; } }
  }
  const titleOf = (name: string) => { const known = shown.get(name.toLowerCase()); return known?.sure ? known.title : name; };
  const parts: LayoutPart[] = [
    ...heads.map((name) => ({ name, title: name, where: 'head' as const })),
    ...[...asks.values()].filter((item) => item.score >= 2 && !item.inside).map((item): LayoutPart => ({ name: item.name, title: titleOf(item.name), where: item.before > item.after || (item.before === item.after && PLANNING_TAG.test(item.name)) ? 'before' : 'after', ...(item.empty && !item.full ? { flag: true } : {}), ...(!shown.get(item.name.toLowerCase())?.sure && wanted.has(item.name.toLowerCase()) ? { quiet: true } : {}) })),
  ];
  const named = lower(parts.map((item) => item.name));
  const marks = [...new Set([...[...asks.values()].filter((item) => item.inside).map((item) => item.name), ...live.flatMap((rule) => namesIn(rule.find))])].filter((name, index, all) => !reserved(name) && !named.has(name.toLowerCase()) && all.findIndex((item) => same(item, name)) === index);
  return { frame: best ? frameOf(best) : stated ? `<${stated}>\n{{prose}}\n</${stated}>` : '', shells, parts, marks };
}

/** Names an author gave whole documents so a single prompt could be told apart. Each document already has its title here. */
function coversOf(documents: string[], others: string[], taken: ReadonlySet<string>): string[] {
  const tags = new Map<string, { opens: number; closes: number; at: Set<number> }>();
  documents.forEach((text, index) => { for (const [, slash, name] of text.matchAll(/<(\/?)([\p{L}_][\p{L}\p{N}_.-]*)>/gu)) { const known = tags.get(name!) ?? { opens: 0, closes: 0, at: new Set<number>() }; known[slash ? 'closes' : 'opens'] += 1; known.at.add(index); tags.set(name!, known); } });
  const found = [...tags].filter(([name, use]) => use.opens === 1 && use.closes === 1 && use.at.size === 1 && !taken.has(name.toLowerCase()) && !HTML_TAG.test(name) && !PROTOCOL_TAG.test(name)).map(([name]) => name);
  const plain = new Set(found.filter((name) => /^[A-Za-z_][\w.-]*$/.test(name)));
  const said = new Map<string, number>();
  const texts = [...documents, ...others];
  if (plain.size) for (const text of texts) for (const [word] of text.matchAll(/[A-Za-z_][\w.-]*/g)) if (plain.has(word)) said.set(word, (said.get(word) ?? 0) + 1);
  const mentions = (name: string): number => { let count = 0; for (const text of texts) for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + name.length)) count += 1; return count; };
  return found.filter((name) => (plain.has(name) ? said.get(name) : mentions(name)) === 2);
}
/** A document without the tag it was filed under. */
export function uncover(layout: LayoutRecord, text: string): string {
  const name = layout.covers?.length ? /^\s*<([\p{L}_][\p{L}\p{N}_.-]*)>/u.exec(text)?.[1] : undefined;
  if (!name || !layout.covers!.includes(name)) return text;
  const open = text.indexOf('>') + 1;
  const close = text.lastIndexOf(`</${name}>`);
  if (close < open || text.slice(close + name.length + 3).trim()) return text;
  // A name in words is a heading of sorts and stays as one; an identifier says nothing.
  return `${/\p{Script=Han}/u.test(name) ? `【${name.replace(/_+/g, ' ')}】\n` : ''}${text.slice(open, close).replace(/^\s*\n|\s+$/g, '')}`;
}

/** The layout of a compiled card. */
export function layoutOf(card: { sections: Pick<SectionRecord, 'title' | 'text' | 'body'>[]; lore: Pick<LoreRecord, 'title' | 'text' | 'body' | 'kind' | 'enabled'>[]; openings: Pick<OpeningRecord, 'title' | 'raw'>[]; regexes: LayoutRule[]; programs: string[]; blocks?: string[]; relays?: string[] }): LayoutRecord {
  const layout = findLayout([
    ...card.sections.map((item) => ({ title: item.title, text: item.text, guide: true })), ...card.lore.filter((item) => item.enabled).map((item) => ({ title: item.title, text: item.text, guide: item.kind !== 'world' })), ...card.openings.map((item) => ({ title: item.title, text: item.raw, sample: true })),
  ], card.regexes, card.programs, card.blocks);
  const documents = [...card.sections, ...card.lore].map((item) => (item.body ? JSON.stringify(item.body) : item.text));
  const ours = new Set([...layout.shells, ...layout.parts.map((item) => item.name)].map((name) => name.toLowerCase()));
  const relays = [...(card.relays ?? []), ...documents.flatMap((text) => [...text.matchAll(RELAY)].map((match) => match[1]!))].filter((name, index, all) => !ours.has(name.toLowerCase()) && !HTML_TAG.test(name) && all.findIndex((item) => same(item, name)) === index);
  const marks = layout.marks.filter((name) => !relays.some((item) => same(item, name)));
  const taken = new Set([...ours, ...[...marks, ...relays].map((name) => name.toLowerCase())]);
  return { ...layout, marks, ...(relays.length ? { relays } : {}), covers: coversOf(documents, [...card.openings.map((item) => item.raw), ...card.regexes.flatMap((item) => [item.find, item.replace]), ...card.programs], taken) };
}

function frameOf({ path, heads }: Shape): string {
  const tag = (node: TagNode) => `<${node.name}${node.attrs && !/[{｛<【]|\.\.\.|…/.test(node.attrs) ? ` ${node.attrs}` : ''}>`;
  const level = (index: number): string => {
    const node = path[index]!;
    if (index === path.length - 1) return `${tag(node)}\n{{prose}}\n</${node.name}>`;
    const own = heads.filter((head) => node.children.includes(head)).sort((a, b) => a.from - b.from).map((head) => `<${head.name}>{{${head.name}}}</${head.name}>`);
    return [tag(node), ...own, level(index + 1), `</${node.name}>`].join('\n');
  };
  return level(0);
}

// -- Putting a reply together for the card's own page -------------------------------------------

export type ReplyParts = Record<string, string>;
export const blockOf = (name: string, text: string): string => (new RegExp(`^\\s*<${escape(name)}[\\s>/]`, 'i').test(text) ? text.trim() : /\n/.test(text.trim()) || text.trim().length > 80 ? `<${name}>\n${text.trim()}\n</${name}>` : `<${name}>${text.trim()}</${name}>`);

/** The marks among the pieces, written out the way the card's page and rules look for them. */
export function flagLines(layout: LayoutRecord, parts: ReplyParts): string {
  return layout.parts.filter((item) => item.flag && parts[item.name]?.trim()).flatMap((item) => parts[item.name]!.split('\n').map((line) => line.trim()).filter(Boolean).map((line) => (/^</.test(line) ? line : `<${item.name} ${line.replace(/\s*\/?>?$/, '')}/>`))).join('\n');
}
export const isFlag = (layout: LayoutRecord, name: string): boolean => layout.parts.some((item) => item.flag && same(item.name, name));

/** What the writer handed in beside the story: a list of `{ name, text }`, a map, or blocks still in their tags. */
export function readParts(layout: LayoutRecord, value: unknown): ReplyParts {
  const out: ReplyParts = {};
  const known = new Map(layout.parts.flatMap((item) => [[item.name.toLowerCase(), item.name], [item.title.toLowerCase(), item.name]]));
  const put = (name: string, text: unknown) => {
    const plain = String(name).replace(/^`?parts\.|`$|^<|>$/g, '').trim();
    const own = known.get(plain.toLowerCase()) ?? plain;
    let words = (typeof text === 'string' ? text : text === null || text === undefined ? '' : JSON.stringify(text)).replace(/\r\n/g, '\n').trim();
    const wrapped = own && new RegExp(`^<${escape(own)}\\s*>([\\s\\S]*)</${escape(own)}\\s*>$`, 'iu').exec(words);
    if (wrapped) words = wrapped[1]!.trim();
    if (words) out[own] = out[own] ? `${out[own]}\n${words}` : words;
  };
  const walk = (item: unknown): void => {
    if (typeof item === 'string') {
      const text = item.trim();
      if (/^[[{]/.test(text)) try { walk(JSON.parse(text)); return; } catch { /* words that merely start with a bracket */ }
      const nodes = tagTree(text).filter((node) => !HTML_TAG.test(node.name));
      nodes.forEach((node) => put(node.name, node.attrs ? text.slice(node.from, node.to) : innerOf(text, node)));
      const rest = [...nodes].reverse().reduce((left, node) => left.slice(0, node.from) + left.slice(node.to), text).trim();
      if (rest) put('', rest);
    } else if (Array.isArray(item)) item.forEach(walk);
    else if (item && typeof item === 'object') {
      const row = item as Record<string, unknown>;
      const text = row.text ?? row.content ?? row.value;
      if (typeof row.name === 'string' && text !== undefined) put(row.name, text); else for (const [name, words] of Object.entries(row)) put(name, words);
    }
  };
  walk(value);
  return out;
}

/** True when a text already carries the card's outer shell. */
export const isWrapped = (layout: LayoutRecord, text: string): boolean => { const outer = /^<([^\s>]+)/.exec(layout.frame)?.[1]; return Boolean(outer && new RegExp(`<${escape(outer)}[\\s>]`, 'i').test(text)); };

export function wrapReply(layout: LayoutRecord, prose: string, parts: ReplyParts = {}): string {
  const text = [prose.trim(), flagLines(layout, parts)].filter(Boolean).join('\n\n');
  const given = new Map(Object.entries(parts).filter(([name, value]) => value.trim() && !isFlag(layout, name)));
  const head = new Set(layout.parts.filter((item) => item.where === 'head').map((item) => item.name));
  const body = !layout.frame || isWrapped(layout, text) ? text : text || [...head].some((name) => given.has(name)) ? layout.frame.split('\n').filter((line) => { const name = /\{\{([^{}]+)\}\}/.exec(line)?.[1]; return !name || name === 'prose' || given.has(name); }).join('\n').replace(/\{\{([^{}]+)\}\}/g, (_all, name: string) => (name === 'prose' ? text : given.get(name)!.trim())) : '';
  const place = new Map(layout.parts.map((item) => [item.name, item.where]));
  const out: Record<'before' | 'after', string[]> = { before: [], after: [] };
  for (const [name, value] of given) if (!head.has(name)) out[(place.get(name) ?? (PLANNING_TAG.test(name) ? 'before' : 'after')) === 'before' ? 'before' : 'after'].push(name ? blockOf(name, value) : value.trim());
  return [...out.before, body, ...out.after].filter(Boolean).join('\n\n');
}

// -- Taking a reply apart -----------------------------------------------------------------------

export interface LooseBlock { name: string; text: string; /** Whether it stood inside the story. */ inside: boolean }
export interface TakenReply { prose: string; parts: ReplyParts; loose: LooseBlock[]; /** Words outside the shell that no tag claims. */ stray: string; /** Whether the card's shell was there at all. */ framed: boolean }

/** Pulls the story out of a whole reply, with or without the closings a hurried writer forgot. */
export function takeReply(layout: LayoutRecord, source: string): TakenReply {
  const text = source.replace(/\r\n/g, '\n');
  const parts: ReplyParts = {};
  const loose: LooseBlock[] = [];
  const known = new Map(layout.parts.map((item) => [item.name.toLowerCase(), item]));
  const put = (name: string, value: string) => { const words = value.trim(); if (words) parts[name] = parts[name] ? `${parts[name]}\n\n${words}` : words; };
  const flags = layout.parts.filter((item) => item.flag).map((item) => escape(item.name)).join('|');
  const lifted: string[] = [];
  const liftFlags = (piece: string): string => (flags ? piece.replace(new RegExp(`<(?:${flags})\\s[^<>\\n]*>`, 'giu'), (all) => { lifted.push(all); return ''; }) : piece);
  const region = storyRegion(layout, text, known);
  const beside = (outside: string): string => {
    const piece = liftFlags(outside);
    const nodes = tagTree(piece);
    let rest = '';
    let at = 0;
    for (const node of nodes) {
      if (HTML_TAG.test(node.name) && !known.has(node.name.toLowerCase())) continue;
      rest += piece.slice(at, node.from);
      at = node.to;
      const part = known.get(node.name.toLowerCase());
      const own = node.attrs ? piece.slice(node.from, node.to) : innerOf(piece, node);
      if (part) put(part.name, own); else loose.push({ name: node.name, text: own.trim(), inside: false });
    }
    return rest + piece.slice(at);
  };
  if (!region) {
    // No shell to go by: only pieces the card names stand apart, everything else is the story.
    let rest = text;
    for (const part of layout.parts) {
      if (part.where === 'head' || part.flag) continue;
      rest = rest.replace(new RegExp(`<${escape(part.name)}(\\s[^<>]*)?>([\\s\\S]*?)</${escape(part.name)}\\s*>`, 'giu'), (all, attrs: string | undefined, inner: string) => { put(part.name, attrs?.trim() ? all : inner); return ''; });
    }
    return { prose: tidyGaps(rest), parts, loose, stray: '', framed: false };
  }
  const stray = [beside(text.slice(0, region.from)), beside(text.slice(region.to))].map((piece) => piece.replace(/<\/?[\p{L}_][^<>\n]*>/gu, '').trim()).filter(Boolean).join('\n\n');
  let inner = region.inner;
  for (const part of layout.parts) {
    if (part.where !== 'head') continue;
    // A heading left open ends with its line.
    inner = inner.replace(new RegExp(`<${escape(part.name)}(?:\\s[^<>]*)?>([^\\n<]*)(?:</${escape(part.name)}\\s*>)?[ \\t]*\\n?`, 'iu'), (_all, value: string) => { put(part.name, value); return ''; });
  }
  if (layout.shells.length) inner = inner.replace(new RegExp(`^[ \\t]*</?(?:${layout.shells.map(escape).join('|')})(?:\\s[^<>]*)?>[ \\t]*\\n?|</?(?:${layout.shells.map(escape).join('|')})(?:\\s[^<>]*)?>`, 'gimu'), '');
  // A piece that belongs beside the story sometimes slips inside it.
  for (const part of layout.parts) if (part.where !== 'head' && !part.flag) inner = inner.replace(new RegExp(`<${escape(part.name)}(?:\\s[^<>]*)?>([\\s\\S]*?)</${escape(part.name)}\\s*>`, 'giu'), (_all, value: string) => { put(part.name, value); return ''; });
  return { prose: tidyGaps([inner, ...lifted.filter((mark) => !inner.includes(mark))].join('\n')), parts, loose, stray, framed: true };
}

const tidyGaps = (text: string): string => text.replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();

/** Where the story stands: the shell with the most in it, or from its opening to the next piece when it was never closed. */
function storyRegion(layout: LayoutRecord, text: string, known: ReadonlyMap<string, LayoutPart>): { from: number; to: number; inner: string } | null {
  if (!layout.shells.length) return null;
  const names = layout.shells.map(escape).join('|');
  const opens = [...text.matchAll(new RegExp(`<(${names})(?:\\s[^<>]*)?>`, 'giu'))];
  let best: { from: number; to: number; inner: string } | null = null;
  for (const open of opens) {
    const start = open.index + open[0].length;
    const close = new RegExp(`</${escape(open[1]!)}\\s*>`, 'giu');
    close.lastIndex = start;
    // The last closing before the next opening of the same name: inner drafts quote the tag now and then.
    const again = opens.find((item) => item.index > open.index && same(item[1]!, open[1]!))?.index ?? text.length;
    let end = -1;
    let to = -1;
    for (let match = close.exec(text); match && match.index < Math.max(again, start); match = close.exec(text)) { end = match.index; to = match.index + match[0].length; }
    if (end < 0) {
      const next = [...text.slice(start).matchAll(/<\/?([\p{L}_][\p{L}\p{N}_-]*)(?:\s[^<>]*)?>/gu)].find((item) => { const part = known.get(item[1]!.toLowerCase()); return (part && part.where !== 'head') || PROTOCOL_TAG.test(item[1]!) || PLANNING_TAG.test(item[1]!); });
      end = next ? start + next.index : again;
      to = end;
    }
    const inner = text.slice(start, end);
    if (!best || inner.length > best.inner.length) best = { from: open.index, to, inner };
  }
  return best && best.inner.trim() ? best : null;
}

// -- Saying it the agent's way ------------------------------------------------------------------

export const PROSE_ARG = '`prose`';
export const partArg = (name: string): string => `\`parts.${name}\``;
export const PARTS_ARG = '`parts` 参数';
export interface LayoutNote { rule: string; before: string; after: string }
const clip = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 160);
/** What stands before a closing tag that is talked about rather than used: "…and after `</x>`, …". */
const MENTIONED = /(?:在|于|到|把|将|用|和|与|及|或|以|从|至|、|，|；|\b(?:after|before|outside|inside|and|or|the))\s*[`「『"“]?$/i;
const PRESET = /预设(?:的|要求|列出|里|中|自带|规定|启用|关闭|输出|分工|流水线)|(?:其他|外部|第三方)预设/;
const SHAPE_WORDS = /外壳|标签|格式|流水线|函数|围栏|htmlcontent|思维链|\bCOT\b|摘要|选项|<[^<>]+>/i;

/** Rewrites advice about wrapping a reply into advice about the arguments that replaced the wrapping. Field rules stay word for word. */
export function layoutWriter(layout: LayoutRecord): { text(value: string): string; touches(value: string): boolean; notes: LayoutNote[] } {
  const notes: LayoutNote[] = [];
  const shells = new Set(layout.shells.map((item) => item.toLowerCase()));
  const parts = new Map(layout.parts.map((item) => [item.name.toLowerCase(), item]));
  const relays = layout.relays ?? [];
  if (!shells.size && !parts.size && !relays.length) return { notes, touches: () => false, text: (value) => value };
  const heads = layout.parts.filter((item) => item.where === 'head').map((item) => item.name);
  const flags = new Map(layout.parts.filter((item) => item.flag).map((item) => [item.name.toLowerCase(), item.name]));
  const list = (names: Iterable<string>) => [...names].map(escape).join('|') || '(?!)';
  const strong = new RegExp(`<\\s*/?\\s*(?:${list([...layout.shells, ...layout.parts.filter((item) => item.where !== 'head').map((item) => item.name)])})(?:\\s[^<>]*)?/?>`, 'iu');
  const shellTag = `<\\s*/?\\s*(?:${list(layout.shells)})(?:\\s[^<>]*)?/?>`;
  const nounOf = (name: string): string => { const part = parts.get(name.toLowerCase()); return part ? partArg(part.name) : PROSE_ARG; };
  const every = `(?:${list([...layout.shells, ...layout.parts.map((item) => item.name)])})`;
  /** With its brackets any name will do; without them only one that is no word of its own. */
  const relayed = new RegExp(`(?:(?<=\\p{Script=Han})[ \\t]+)?[\`「『"“]?(?:<\\s*/?\\s*(?:${list(relays)})\\s*/?>|(?<![\\w<./-])(?:${list(relays.filter((name) => name.includes('_')))})(?![\\w>./-]))[\`」』"”]?(?:\\s*(?:标签|标记|区块|变量块|块))?(?:[ \\t]+(?=\\p{Script=Han}))?`, 'giu');

  /** One example reply, whole: what used to be nested is listed. */
  const listed = (text: string, node: TagNode, inline: boolean): string | null => {
    const path = [node];
    for (let next: TagNode | undefined = node; next; next = next.children.find((child) => shells.has(child.name.toLowerCase()))) if (next !== node) path.push(next);
    const rows: string[] = [];
    for (const level of path) for (const child of level.children) if (heads.some((name) => same(name, child.name))) rows.push(`${partArg(parts.get(child.name.toLowerCase())!.name)}：${innerOf(text, child).trim()}`);
    let inner = innerOf(text, path.at(-1)!);
    const last = path.at(-1)!;
    for (const child of [...last.children].reverse()) if (heads.some((name) => same(name, child.name))) inner = inner.slice(0, child.from - last.open) + inner.slice(child.to - last.open);
    inner = inner.trim();
    if (!inner && !rows.length) return null;
    rows.push(inner.includes('\n') || inner.length > 60 && !inline ? `${PROSE_ARG}：\n${inner}` : `${PROSE_ARG}：${inner || '正文'}`);
    return rows.join(inline ? '；' : '\n');
  };

  const run = (value: string): string => {
    let text = value;
    const change = (rule: string, pattern: RegExp, make: string | ((...args: string[]) => string)) => { text = text.replace(pattern, (...args: any[]) => { const groups = args.filter((item) => typeof item === 'string' || item === undefined).slice(0, -1).map((item) => item ?? ''); const after = typeof make === 'string' ? make : make(...groups as string[]); if (after !== args[0]) notes.push({ rule, before: clip(args[0]), after: clip(after) }); return after; }); };
    if (relays.length) change('转述状态的块', relayed, STATE_PLACE);
    // Sentences about living together with other presets: there are none here.
    change('与酒馆预设并存的说明', /(?:【[^】\n]*预设[^】\n]*】)|[^。！？\n]*[。！？]?/g, (all) => {
      if (/^【[^】\n]*预设[^】\n]*】$/.test(all)) return SHAPE_WORDS.test(all) || /分工|兼容/.test(all) ? '' : all;
      if (/^\s*(?:若|如果)(?:该|此)?工具(?:确实)?(?:已|没有|未)注册/.test(all)) return '';
      if (!PRESET.test(all) || !SHAPE_WORDS.test(all)) return all;
      // Only the preset's own list of blocks goes; what the sentence says about readers stays.
      const named = all.replace(/预设(?:要求|列出|规定|输出|自带)?的[^，,。；;\n]{0,80}?等(?=[\p{Script=Han}])/gu, '');
      if (named !== all && !PRESET.test(named) && !new RegExp(shellTag, 'iu').test(named)) return named;
      const kept = all.replace(/^(\s*)(?:无论|不论|不管|即使|如果|若)?[^，,。]*预设[^，,。]*[，,]/, '$1');
      const says = /`state`|`prose`/.test(kept) || (/必须|不能|不得/.test(kept) && !/标签|标记|外壳|闭合|<[^<>]+>/.test(kept));
      return !PRESET.test(kept) && kept !== all && says && !new RegExp(shellTag, 'iu').test(kept) ? kept : /^\s*/.exec(all)![0];
    });
    // Whole examples first, innermost material untouched.
    const examples = (source: string): string => {
      let out = '';
      let at = 0;
      const visit = (nodes: TagNode[]): void => {
        for (const node of nodes) {
          if (node.from < at) continue;
          const key = node.name.toLowerCase();
          const part = parts.get(key);
          const lineStart = source.lastIndexOf('\n', node.from - 1) + 1;
          const alone = !source.slice(lineStart, node.from).replace(/^\s*(?:[-*>]\s*|\d+[.、)]\s*)?/, '').trim();
          const inner = innerOf(source, node);
          // An opening named in one sentence and a closing named in a later one are two mentions, not an example.
          if (inner.includes('\n') && !((alone || /^[ \t]*\n/.test(inner)) && !source.slice(source.lastIndexOf('\n', node.close - 1) + 1, node.close).replace(/<\/?[^<>\n]*>/g, '').trim())) { visit(node.children); continue; }
          if (MENTIONED.test(inner)) { visit(node.children); continue; }
          let next: string | null = null;
          if (shells.has(key) && (node.children.length || inner.trim())) next = listed(source, node, !source.slice(node.from, node.to).includes('\n') && !alone);
          else if (part && part.where !== 'head') next = alone ? `${partArg(part.name)}：${inner.trim().includes('\n') ? `\n${inner.trim()}` : inner.trim()}` : inner.trim() ? `${partArg(part.name)}（${inner.trim()}）` : partArg(part.name);
          if (next === null) { visit(node.children); continue; }
          notes.push({ rule: '整段示例改成分项', before: clip(source.slice(node.from, node.to)), after: clip(next) });
          out += source.slice(at, node.from) + next;
          at = node.to;
        }
      };
      visit(tagTree(source));
      return out + source.slice(at);
    };
    text = examples(text);
    // A template splits an example into pieces: an opening alone on its line starts a field, a closing alone ends one.
    if (heads.length) { change('示例片段', new RegExp(`^([ \\t]*)<(${list(heads)})(?:\\s[^<>]*)?>(?![\`」』"”]|\\s*(?:写|用|优先|与|是|为|的|中|内|里))`, 'gimu'), (_all, gap, name) => `${gap}${nounOf(name)}：`); change('示例片段', new RegExp(`</(?:${list(heads)})\\s*>(?=[ \\t]*(?:\\n|$|<))`, 'giu'), ''); }
    if (layout.shells.length) { change('示例片段', new RegExp(`^[ \\t]*(?:<(?:${list(layout.shells)})(?:\\s[^<>]*)?>[ \\t]*)+(?:\\n|$)`, 'gimu'), ''); change('示例片段', new RegExp(`^[ \\t]*(?:</(?:${list(layout.shells)})\\s*>[ \\t]*)+(?:\\n|$)`, 'gimu'), ''); }
    const quoted = '[`「『"“]?';
    const unquoted = '[`」』"”]?';
    change('包裹要求', new RegExp(`(?<![不勿别莫])(?:必须|需要|务必|一律|都要?|请|应当?|要|需)*\\s*(?:完整|全部|统一|始终)*(?:地)?(?:包裹|包|裹|放置?|写|置)(?:在|于|进|入)\\s*(?:以下|如下|下列|下面|上述)?[^。；;：:，,\\n<]{0,14}?标签(?:之内|之中|内|里|中)?`, 'g'), '按下面几项分别填进 rp_commit_turn');
    change('包裹要求', /[，,；;]?\s*标签(?:名|名称)?[、,，]?[^。；;：:\n]{0,16}(?:闭合|嵌套|顺序)[^。；;：:\n]{0,14}(?:不得|不能|不可|不要)(?:改变|更改|遗漏|省略|变动)/g, '');
    if (flags.size) change('标签改称参数', new RegExp(`${quoted}<\\s*(${list(flags.values())})\\s+([^<>]*?)\\s*/?>${unquoted}`, 'giu'), (_all, name, attrs) => `${nounOf(name)}（填 \`${attrs}\`）`);
    change('标签改称参数', new RegExp(`${quoted}<\\s*/?\\s*(${every})(?:\\s[^<>]*)?/?>${unquoted}(?:\\s*(?:标签|标记|块|元素|外壳))?`, 'giu'), (_all, name) => nounOf(name));
    // Without its brackets an identifier still means the tag, while a word like 正文 is just the word it always was.
    const idents = list(layout.shells.filter((name) => !/\p{Script=Han}/u.test(name)));
    const words = list(layout.shells.filter((name) => /\p{Script=Han}/u.test(name)));
    if (layout.shells.length) change('标签改称参数', new RegExp(`(?<=(?:放|写|塞|混|包)(?:进|在|入|到))\\s*(?:${idents})(?:\\s*[/／、]\\s*(?:${idents}))*(?![\\p{L}\\p{N}_])`, 'giu'), ` ${PROSE_ARG}`);
    if (layout.shells.length) change('标签改称参数', new RegExp(`(?<![\\w<\`"'./-])(?:(?:${idents})(?:\\s*[/／、]\\s*(?:${idents}))*(?=\\s*(?:之?外|以外|之?内|里面?|之?中|之?后|之?前|标签|外壳)(?![\\p{L}]*格式))|(?:${words})\\s*(?:标签|外壳))`, 'giu'), PROSE_ARG);
    change('标签改称参数', /(`prose`)(?:\s*(?:和|与|及|或|、|\/|／|→|>|的)?\s*`prose`)+/g, PROSE_ARG);
    change('包裹要求', /(?:包裹|包|裹)(?:在|于|进|入)\s*`(prose|parts\.[^`\n]+)`(?:\s*(?:之内|之中|里面|内|里|中))?/g, (_all, name) => `写进 \`${name}\``);
    change('包裹要求', /(?:把|将)\s*`prose`\s*(?:完整|全部)?(?:地)?(?:写|放|置)(?:在|进|到|入)\s*`prose`(?:\s*(?:之内|之中|里面|内|里|中))?/g, '把正文写进 `prose`');
    change('改称参数', /`extra`(?=\s*参数)/g, '`parts`');
    // Where a piece stands in the reply no longer matters once it is handed in on its own.
    change('位置要求', /(?:在|于)?\s*`prose`\s*(?:之?后|之?前|之?外|以外)(?:面)?(?:\s*[、和与及]?\s*`state` 参数\s*(?:之?后|之?前|之?外|以外)(?:面)?)?\s*[，,]?\s*(?:额外|另外|单独|另行|再|先)*\s*(?=(?:输出|写出|写上|写|给出|附上|追加|加上)\s*(?:一个|一段|一份|一行|`parts))/g, '另外');
    return text.replace(/\n{4,}/g, '\n\n\n');
  };
  const touches = (value: string): boolean => strong.test(value) || (relays.length > 0 && value.search(relayed) >= 0) || value.includes('`extra` 参数') || (PRESET.test(value) && SHAPE_WORDS.test(value));
  return { notes, touches, text: (value) => (touches(value) ? run(value) : value) };
}

/** Shell tags that must not reach the agent once a card is compiled. */
export function shellResidue(layout: LayoutRecord, text: string): string | null {
  if (!layout.shells.length) return null;
  return new RegExp(`</?(?:${layout.shells.map(escape).join('|')})(?:\\s[^<>]*)?>`, 'iu').exec(text)?.[0] ?? null;
}
