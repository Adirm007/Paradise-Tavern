/** Card-native or plain prose → blocks the built-in stage and the memory index can work with. */
import type { ArtAsk } from '../shared/art';
import { deal, decoded } from '../shared/text';

export interface Block {
  t: 'narr' | 'say' | 'think' | 'scene' | 'effect' | 'media' | 'choice' | 'raw';
  text: string;
  who?: string;
  mood?: string;
  kind?: string;
  src?: string;
  /** What a stage direction is for, when the card has something to show or play for it. */
  role?: 'backdrop' | 'figure' | 'picture' | 'sticker' | 'music' | 'sound';
  film?: boolean;
  /** Other addresses the same thing may lie at. */
  more?: string[];
  /** What was asked for, when the address is only a guess: whoever tries it says how it went. */
  ask?: ArtAsk;
  /** The card's own picture of the speaker for this very line. */
  face?: string;
  gloss?: Gloss;
  /** What is said and told inside a block with a name of its own, when that is more than plain lines. */
  parts?: Block[];
}
/** The same line in the other language, where a text gives its lines twice. */
export interface Gloss { text: string; /** Which language, when its letters tell. */ lang?: 'ja' | 'ko' | 'ru'; /** It was written after the line, not before it. */ under?: true }
/** What the card's own display rules do to a reply, for a reader who is not on the card's own page. */
export interface Dresser {
  /** Leaves out what the author shows to nobody and marks that only stand for a panel, and rewords what the author rewords. */
  tidy(prose: string): string;
  /** The picture, music or voice of a line. Called with no block for a lone mark nobody recognised. */
  line(raw: string, block: Block | null): Block | null;
}

/** Wrapper tags that only structure a reply. Their content reads on as if the tag were not there. */
const WRAPPERS = /^(?:content|story|正文|剧情|main|output|reply|text|body|gametxt|main_?text|scene_text|narration)$/i;
const PLANNING = 'thinking|think|thought_process|analysis|reasoning|planning|plan|draft|cot|思考|推演|检查|规划|[a-z]+_check|check_[a-z]+';
const HIDDEN = new RegExp(`^(?:${PLANNING}|summary|details_hidden|updatevariable|variableupdate|update|json_?patch|initvar|state|plot-log|statusplaceholderimpl|memo|note_to_self|disclaimer)$`, 'i');
/** The part of a reply that is the story itself, when a card marks it. */
export const STORY = /<(content|正文|story|main_?text|gametxt|剧情)(?:\s[^>]*)?>[\s\S]*<\/\1\s*>/i;
const MEDIA = /^(?:img|image|audio|video|bgm|cg|bg|sprite|立绘|背景|音乐)$/i;

const OPEN_QUOTES = '「『“"‘《';
const SAY = [
  /^\s*[{｛【\[]\s*([^|｜{}\[\]【】\n]{1,24}?)\s*[|｜]\s*([^{}\[\]【】\n]{0,24}?)\s*[}｝】\]]\s*[:：]?\s*([「『“"][\s\S]*)$/,
  /^\s*[{｛【\[]\s*([^|｜{}\[\]【】:：\n]{1,24}?)\s*()[}｝】\]]\s*[:：]?\s*([「『“"][\s\S]*)$/,
  /^\s*(?:\*\*)?([\p{L}\p{N}·・•\-—_ .'’]{1,24}?)(?:\*\*)?\s*(?:[（(【\[]\s*([^）)】\]\n]{1,24})\s*[）)】\]])?\s*[:：]\s*([「『“"][\s\S]*)$/u,
];
const SCENE = /^\s*(?:[【\[〔]\s*([^】\]〕\n]{2,60})\s*[】\]〕]|(?:地点|场景|时间)[:：]\s*([^\n]{2,60}))\s*$/;
const GAL = /^\s*[\[【<]\s*(立绘|差分|表情|头像|sprite|portrait|bg|background|背景图?|场景图|插画|插图|图片|图像|画面|cg|image|img|picture|pic|视频|影像|动画|video|movie|bgm|bgs|背景音乐|音乐|配乐|歌曲?|se|sfx|音效|环境音|voice|语音|audio|sound|music)\s*[:：|=\s]\s*([^\]】>\n]+?)\s*[\]】>]\s*$/i;
/** `[名目：内容]` is a labelled note unless the label says where or when. */
const LABELLED = /^\s*[\[【〔]\s*([\p{L}\p{N}_ ·-]{1,14}?)\s*[:：=]\s*([^\]】〕\n]{1,400}?)\s*[\]】〕]\s*$/u;
const WHEREABOUTS = /地点|场景|舞台|时间|日期|时刻|时段|位置|所在|章|回目|标题|^第|^(?:scene|place|location|time|date|chapter|title)$/i;
const LONE = /^(?:\[[^\[\]\n]{1,120}\]|【[^【】\n]{1,120}】|<[^<>\n]{1,120}>|\{{1,2}[^{}\n]{1,120}\}{1,2}|「?(?:img|image|图片?)[:：][^\n]{1,120})$/iu;

const SPEAKS = /^(.+?)((?:低声|轻声|小声|大声|沉声|冷声|柔声|高声|厉声|颤声|哑声|笑着|苦笑着?|冷冷地?|淡淡地?|缓缓地?|忽然|突然|继续|接着|随即|又|才|也|便|就)*)(?:说道?|(?<![莫不无])问道?|答道?|喊道?|叫道|笑道|叹道|回道|应道|念道|写道|回答|反问|追问|补充|开口|低语|嘟囔|喃喃|嘀咕|制止|打断|插嘴|感叹|怒斥|斥道|喝道|讥讽|调侃|冷笑|轻笑|苦笑|嗤笑|哼道|叫嚷|抱怨|解释|提醒|嘱咐|劝道|威胁|叮嘱|宣言|宣布|总结)$/u;
/** A sentence of the story that happens to run into a quotation: "on the door stood written: …", "he said: …". */
const SENTENCE = /[写刻印画标]着$|(?:显示着?|传来|响起|浮现出?|飘来|出声)$|^(?:你|我|他|她|它|祂|对方|有人|谁|大家|众人|旁人)们?$|[的着了]|[上里中]$/;
/** Narrative clause patterns that never belong inside a bare speaker label before a colon without harming real names (e.g. 彼得, 和也, 向晚). */
const NARRATIVE_CLAUSE = /^(?:你|我|他|她|它|祂|咱|您|对方|有人|众人|大家|旁人)(?:们)?(?:$|在|从|把|将|向|对|给|也|便|就|却|又|还|正|已|才|刚|忽|突|缓|轻|低|冷|微|笑|皱|抬|转|站|坐|走|看|望|听|补|拿|握|伸|点|摇|叹|说|问|答|是|有|不|没)|(?:皱起?|眯起?|睁开?|抬起?|低下?|垂下?|伸出?|挥了?|转过?|转身|起身|站起|坐下|走来|走去|跑来|跑去|补写|飘来|传来|响起|浮现|出声|打断|制止|嘀咕|一[声句行番下阵])|的.*(?:也|便|就|却|又|还|正|已|着|了|在|把|将|被)/;
/** Whoever a line says is speaking, and in what manner; null when what stands before the colon is no name. */
function speakerIn(label: string): { who: string; mood?: string } | null {
  const name = label.trim();
  const told = SPEAKS.exec(name);
  if (!told) {
    if (!name || /[写刻印画标]着$|(?:显示着?|传来|响起|浮现出?|飘来|出声)$/.test(name) || NARRATIVE_CLAUSE.test(name)) return null;
    if (/[着了]/.test(name) && name.length > 4) return null;
    if (/\p{Script=Han}/u.test(name) && name.length > 10) return null;
    return { who: name };
  }
  const [who, mood] = [told[1]!.trim(), told[2]!.replace(/地$/, '')];
  // A name may well end like a verb does; one character before it is hardly a sentence.
  if (who.length < 2 && !/说道?$/.test(name)) {
    if (SENTENCE.test(name) || NARRATIVE_CLAUSE.test(name)) return null;
    return { who: name };
  }
  return who.length > 12 || SENTENCE.test(who) || NARRATIVE_CLAUSE.test(who) ? null : { who, ...(mood ? { mood } : {}) };
}
interface Said { who: string; mood: string | undefined; spoken: string }
function saidIn(line: string): Said | null {
  for (const pattern of SAY) {
    const said = pattern.exec(line);
    if (!said) continue;
    const speaker = pattern === SAY[2] ? speakerIn(said[1]!) : { who: said[1]!.trim() };
    return speaker ? { who: speaker.who, mood: said[2]?.trim() || ('mood' in speaker ? speaker.mood : undefined) || undefined, spoken: said[3]! } : null;
  }
  return null;
}

/** Where a line's own words begin: after whoever says them. A line that is only a mark has none. */
export function wordsAt(line: string): number {
  if (LONE.test(line.trim())) return line.length;
  const said = saidIn(line);
  return said ? line.length - said.spoken.length : 0;
}

const attributes = (text: string): string => [...text.matchAll(/([\p{L}\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gu)].map((match) => `${match[2] ?? match[3] ?? match[4] ?? ''}`).filter(Boolean).join(' · ');
const clean = (text: string) => text.replace(/<br\s*\/?>/gi, '\n').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

const INLINE = /<\/?(?:b|i|u|em|strong|span|small|sup|sub|ruby|rt|rp|font|q|del|s|a)(?:\s[^<>]*)?>/gi;
const LEAF = /<([\p{L}_][\p{L}\p{N}_-]*)(?:\s[^<>]*)?>([^<]*)<\/\1\s*>/gu;
/** What a structured element says, one fact a line. Keys meant for programs stay out. */
function factsIn(inner: string): string {
  const flat = inner.replace(INLINE, '');
  const facts = flat.replace(LEAF, (_all, name: string, text: string) => (/(?:^|_)(?:id|key|ref|url|uuid)$/i.test(name) ? '\n' : `\n${/\p{Script=Han}/u.test(name) && text.trim() ? `${name}：` : ''}${text.trim()}\n`));
  const lines = clean(facts.replace(/<[^>]+>/g, '\n')).split(/\n+/).map((item) => item.trim()).filter(Boolean);
  return (facts === flat ? lines : lines.filter((item, index) => item !== lines[index - 1])).join('\n');
}

/** `[附件:名字]` marks where something really handed over belongs; it follows the line it was written in. */
const GIFT = /[\[【]\s*附件\s*[:：]\s*([^\]】\n]+?)\s*[\]】]/g;
/** `${名字}` is how prose calls a picture from a gallery. The bare mark is never for a reader. */
const CALLED = /\$\{\s*([^${}\n]{1,80}?)\s*\}/g;
const called = (text: string, dress?: Dresser): Block[] => [...text.matchAll(CALLED)].map(([mark, name]) => dress?.line(mark, null) ?? { t: 'media', kind: '图片', text: name! });

/** A line written wholly inside one unusual pair of signs, the way a preset marks lines for one of its display rules. */
const SIGNED = /^\s*([^\p{L}\p{N}\s「『“"'‘《（(【[*#>\-—…·•]{0,3})[ \t]*([‹«<{(（[【〔⟨⟪＜])([\s\S]+?)([›»>})）\]】〕⟩⟫＞])\s*$/u;
const RARE = /[‹«⟨⟪〔]/;
/** `bare`: signs nobody would write for a reader, so without the rule they are only in the way. */
export function signed(text: string): { sign: string; words: string; bare: boolean } | null {
  const [, lead = '', open = '', words = '', close = ''] = SIGNED.exec(text) ?? [];
  return open && (lead || RARE.test(open)) ? { sign: `${lead}${open}…${close}`, words: words.trim(), bare: Boolean(lead) && /[‹«⟨⟪＜]/.test(open) } : null;
}
/** A block still being read. `held` came in signs or in a tag that names a language; whether it goes with a line beside it shows once the whole text is read. */
interface Draft extends Block { held?: { raw: string; bare: boolean }; /** The line of the text it came from: one line may be taken apart into several blocks. */ row?: number }

function told(raw: string, out: Draft[]): void {
  if (OPEN_QUOTES.includes(raw[0]!) && /[」』”"’]$/.test(raw) && raw.length < 400) out.push({ t: raw[0] === '『' ? 'think' : 'say', text: raw });
  else out.push({ t: 'narr', text: raw.replace(/^\*([^*]+)\*$/, '$1') });
}

function line(text: string, out: Draft[], dress?: Dresser): void {
  const given = [...text.matchAll(GIFT)].map((match) => match[1]!);
  if (given.length) { line(text.replace(GIFT, ''), out, dress); for (const name of given) out.push({ t: 'media', kind: 'gift', text: name }); return; }
  const shown = called(text, dress);
  if (shown.length) { line(text.replace(CALLED, ''), out, dress); out.push(...shown); return; }
  const raw = text.trim();
  if (!raw || /^(?:-{3,}|\*{3,}|={3,}|—{3,})$/.test(raw)) return;
  const media = GAL.exec(raw);
  if (media) { const block: Block = { t: 'media', kind: media[1]!.toLowerCase(), text: media[2]!.trim() }; out.push(dress?.line(raw, block) ?? block); return; }
  const own = dress && LONE.test(raw) ? dress.line(raw, null) : null;
  if (own) { out.push(own); return; }
  const image = /^!\[([^\]]*)\]\(([^)\s]+)[^)]*\)$/.exec(raw);
  if (image) { const own = /^gift:\/\/(.+)$/.exec(image[2]!)?.[1]; out.push(own ? { t: 'media', kind: 'gift', text: decoded(own) } : { t: 'media', kind: 'image', text: image[1]!, src: image[2]! }); return; }
  const note = LABELLED.exec(raw);
  if (note && !WHEREABOUTS.test(note[1]!) && !(/\d$/.test(note[1]!) && /^\d/.test(note[2]!))) { out.push({ t: 'effect', kind: note[1]!, text: note[2]! }); return; }
  const scene = SCENE.exec(raw);
  if (scene) { out.push({ t: 'scene', text: (scene[1] ?? scene[2])!.trim() }); return; }
  const said = saidIn(raw);
  if (said) {
    const { mood } = said;
    const spoken = said.spoken.trim();
    const closing = ({ '「': '」', '『': '』', '“': '”', '"': '"' } as Record<string, string>)[spoken[0]!]!;
    const end = spoken.indexOf(closing, 1);
    const inner = /内心|心声|心想|思考|os/i.test(mood ?? '') || spoken[0] === '『';
    const block: Block = { t: inner ? 'think' : 'say', who: said.who, ...(mood ? { mood } : {}), text: end > 0 ? spoken.slice(0, end + 1) : spoken };
    out.push(dress?.line(raw, block) ?? block);
    const rest = end > 0 ? spoken.slice(end + 1).trim() : '';
    if (rest) line(rest, out, dress);
    return;
  }
  const held = signed(raw);
  if (held) out.push({ t: 'narr', text: held.words, held: { raw, bare: held.bare } }); else told(raw, out);
}

/** Which language a line is in, and how much it says: a character where characters are words, a word elsewhere. */
function tongue(text: string): { lang: '' | 'ja' | 'ko' | 'zh' | 'ru' | 'latin'; size: number } {
  const count = (pattern: RegExp) => text.match(pattern)?.length ?? 0;
  const [kana, hangul, han, latin, cyrillic] = [count(/[ぁ-ゖァ-ヺ]/g), count(/\p{Script=Hangul}/gu), count(/\p{Script=Han}/gu), count(/\p{Script=Latin}+/gu), count(/\p{Script=Cyrillic}+/gu)] as [number, number, number, number, number];
  const size = kana + hangul + han + latin + cyrillic;
  const makes = (part: number, share: number) => part > 0 && part >= size * share;
  return { lang: makes(kana, 0.2) ? 'ja' : makes(hangul, 0.3) ? 'ko' : makes(han, 0.5) ? 'zh' : makes(cyrillic, 0.6) ? 'ru' : makes(latin, 0.6) ? 'latin' : '', size };
}
const worded = (block: Block): boolean => block.t === 'narr' || block.t === 'say' || block.t === 'think';
const settled = ({ held: _held, row: _row, ...block }: Draft): Block => block;

/** Hands a line's twin out to the blocks the line was taken apart into: a quotation to the quotation, what follows it to the rest. */
function handOut(text: string, lines: string[]): string[] {
  if (lines.length < 2) return [text];
  const quote = /^\s*(?:「[^」]*」|『[^』]*』|“[^”]*”|"[^"]*")/;
  const head = quote.test(lines[0]!) ? quote.exec(text)?.[0] : undefined;
  return head ? [head.trim(), ...handOut(text.slice(head.length).trim(), lines.slice(1))] : deal(text, lines);
}

/** Puts a line and the same line in the other language together. Whatever stood in signs for another reason is read as the line it is. */
function paired(drafts: Draft[], dress?: Dresser): Block[] {
  if (!drafts.some((item) => item.held)) return drafts.map(settled);
  const rows: { blocks: Draft[]; held: Draft['held']; lines: Draft[]; text: string }[] = [];
  for (const item of drafts) {
    const last = rows.at(-1);
    if (!last || last.held || item.held || item.row === undefined || last.blocks[0]!.row !== item.row) rows.push({ blocks: [item], held: item.held, lines: [], text: '' }); else last.blocks.push(item);
  }
  for (const row of rows) { row.lines = row.held ? [] : row.blocks.filter(worded); row.text = (row.held ? row.blocks : row.lines).map((item) => item.text).join(''); }
  const tongues = rows.map((row) => tongue(row.text));
  const twins = (a: number, b: number | undefined): boolean => { if (b === undefined) return false; const [one, two] = [tongues[a]!, tongues[b]!]; return Boolean(one.lang && two.lang) && one.lang !== two.lang && one.size <= two.size * 5 && two.size <= one.size * 5; };
  const runs: { held: number[]; before: number[]; after: number[] }[] = [];
  for (let at = 0; at < rows.length; at += 1) {
    if (!rows[at]!.held) continue;
    const held = [at];
    while (rows[at + 1]?.held) held.push(at += 1);
    const beside = (from: number, step: number): number[] => { const list: number[] = []; for (let next = from; list.length < held.length && rows[next]?.lines.length; next += step) list.push(next); return list; };
    runs.push({ held, before: beside(held[0]! - 1, -1).reverse(), after: beside(at + 1, 1) });
  }
  // Lines and signs take turns, so one end of the text tells which of the two comes first.
  const [leads, trails] = [runs.filter((run) => twins(run.held[0]!, run.after[0])).length, runs.filter((run) => twins(run.held.at(-1)!, run.before.at(-1))).length];
  const found = Math.max(leads, trails);
  const above = leads >= trails;
  const goes = new Set<number>();
  if (found > 1 || (found && rows.some((row) => row.held?.bare))) for (const run of runs) {
    const beside = above ? run.after : run.before;
    // A line of names alone looks the same in both; where most lines come twice, it does too.
    if (!beside.length || !(found * 2 >= runs.length || twins(run.held[0]!, beside[0]))) continue;
    run.held.forEach((from, index) => {
      const at = beside[Math.min(index, beside.length - 1)]!;
      const [{ lines, text }, other] = [rows[at]!, rows[from]!.text];
      goes.add(from);
      if (other === text) return;
      // The reader's own language is the line; the other one goes with it.
      const turned = tongues[from]!.lang === 'zh' && !['zh', ''].includes(tongues[at]!.lang);
      const { lang } = tongues[turned ? at : from]!;
      const gloss = (words: string): Gloss => ({ text: words, ...(lang === 'ja' || lang === 'ko' || lang === 'ru' ? { lang } : {}), ...(turned === above ? { under: true } : {}) });
      const last = lines.at(-1)!;
      if (lines.some((item) => item.gloss)) { if (turned) last.text += `\n${other}`; else if (last.gloss) last.gloss.text += `\n${other}`; else last.gloss = gloss(other); return; }
      const shares = handOut(other, lines.map((item) => item.text));
      if (!turned) lines.forEach((item, share) => { if (shares[share]) item.gloss = gloss(shares[share]); });
      else if (shares.every(Boolean)) lines.forEach((item, share) => { item.gloss = gloss(item.text); item.text = shares[share]!; });
      else { lines[0]!.gloss = gloss(text); lines[0]!.text = other; rows[at]!.blocks = rows[at]!.blocks.filter((item) => item === lines[0] || !lines.includes(item)); }
    });
  }
  return rows.flatMap(({ blocks, held }, index): Block[] => {
    if (goes.has(index)) return [];
    if (!held) return blocks.map(settled);
    const own: Draft[] = [];
    if (held.bare) line(blocks[0]!.text, own, dress); else told(held.raw, own);
    return own.map(settled);
  });
}

/** Paragraphs that follow one another are one stretch of narration. */
function joined(blocks: Block[]): Block[] {
  const out: Block[] = [];
  for (const block of blocks) {
    const last = out.at(-1);
    if (block.t === 'narr' && last?.t === 'narr' && !block.gloss && !last.gloss && last.text.length + block.text.length < 1400) last.text += `\n\n${block.text}`; else out.push(block);
  }
  return out;
}

function read(text: string, out: Draft[], dress?: Dresser): void {
  for (const part of text.split(/\n+/)) { const from = out.length; line(part, out, dress); for (const block of out.slice(from)) block.row = from; }
}

/** Tags that say which of two languages they hold. */
const ORIGINAL = /^(?:ja|jp|jpn|ko|kr|en|eng|(?:[a-z]+_)?orig(?:inal)?|原文|日文|日语|韩文|英文)$/i;
const TRANSLATED = /^(?:zh|cn|chs|(?:[a-z]+_)?trans(?:lation|lated)?|译文|翻译|中文)$/i;

/** Walks tags without assuming valid HTML: wrappers dissolve, planning is dropped, anything named stays labelled. */
function walk(source: string, out: Draft[], dress?: Dresser): void {
  const tag = /<([\p{L}_][\p{L}\p{N}_-]*)((?:\s[^<>]*)?)(\/?)>/gu;
  let at = 0;
  for (let match = tag.exec(source); match; match = tag.exec(source)) {
    const [all, name, attrs, selfClosing] = match as unknown as [string, string, string, string];
    if (/^(?:b|i|u|em|strong|span|p|br|small|sup|sub|ruby|rt|rp|font|q|del|s|a|h[1-6]|li|ul|ol|blockquote|center|hr)$/i.test(name)) continue;
    read(clean(source.slice(at, match.index)), out, dress);
    const close = new RegExp(`</${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*>`, 'iu');
    const rest = source.slice(match.index + all.length);
    const end = selfClosing ? null : close.exec(rest);
    const inner = end ? rest.slice(0, end.index) : '';
    at = match.index + all.length + (end ? end.index + end[0].length : 0);
    tag.lastIndex = at;
    if (HIDDEN.test(name)) continue;
    const label = attributes(attrs);
    if (MEDIA.test(name)) { const src = /\bsrc\s*=\s*["']?([^"'\s>]+)/i.exec(attrs)?.[1]; const block: Block = { t: 'media', kind: name.toLowerCase(), text: label || inner.trim(), ...(src ? { src } : {}) }; out.push(dress?.line(source.slice(match.index, at).trim(), block) ?? block); continue; }
    const own = dress && !end && all.length < 160 ? dress.line(all, null) : null;
    if (own) { out.push(own); continue; }
    if (/^(?:style|script|head)$/i.test(name)) continue;
    if (end && ORIGINAL.test(name)) { for (const part of clean(inner.replace(/<[^<>]+>/g, '')).split(/\n+/)) if (part.trim()) out.push({ t: 'narr', text: part.trim(), held: { raw: part.trim(), bare: true } }); continue; }
    if (TRANSLATED.test(name) || WRAPPERS.test(name) || /^(?:div|section|article|main|details|figure|table|tbody|tr|td|center)$/i.test(name)) { walk(inner, out, dress); continue; }
    if (/^(?:time|date|place|location|scene|时间|地点|场景)$/i.test(name) && (inner.trim() || label).length < 80) { const text = (inner.trim() || label).replace(/<[^>]+>/g, '').trim(); if (text) out.push({ t: 'scene', text }); if (/^(?:scene|场景)$/i.test(name) && label && inner.trim()) walk(inner, out, dress); continue; }
    // A tag with facts but no body states where and when; the rest of it is for the card's own page.
    if (!end && (attrs.match(/=/g)?.length ?? 0) >= 3) { const place = [...attrs.matchAll(/([\p{L}\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu)].filter((item) => /日期|时间|时段|地点|场景|date|time|place|location/i.test(item[1]!)).map((item) => item[2] ?? item[3] ?? '').filter(Boolean).join(' · '); if (place) out.push({ t: 'scene', text: place }); continue; }
    const text = factsIn(inner.replace(CALLED, ''));
    // An unfamiliar tag around whole passages is structure; around a phrase it is a flourish worth naming.
    if (text.length > 500 || /<([\p{L}_][\p{L}\p{N}_-]*)[^<>]*>[\s\S]*<\/\1\s*>/u.test(inner) && text.length > 160 || inner.split('\n').filter((part) => saidIn(part)).length > 1) { walk(inner, out, dress); continue; }
    const inside: Draft[] = [];
    if (text.split('\n').some((part) => signed(part)?.bare || saidIn(part))) read(text, inside, dress);
    const parts = joined(paired(inside, dress));
    if (text || label) out.push({ t: 'effect', kind: name, ...(label ? { mood: label } : {}), text: (parts.length ? readingText(parts) : text) || label, ...(parts.length ? { parts } : {}) });
    out.push(...called(inner, dress));
  }
  read(clean(source.slice(at)), out, dress);
}

export function parseProse(prose: string, dress?: Dresser): Block[] {
  const out: Draft[] = [];
  const source = (dress?.tidy(prose) ?? prose).replace(/\r\n/g, '\n').replace(/<!--[\s\S]*?-->/g, '').replace(/^```[^\n]*\n[\s\S]*?^```\s*$/gm, '');
  walk(source, out, dress);
  const bared = (text: string) => text.replace(/<\/?(?:b|i|u|em|strong|span|p|small|font|q|center|h[1-6]|li|ul|ol|blockquote|a)(?:\s[^>]*)?>/gi, '').trim();
  for (const block of out) { block.text = bared(block.text); if (block.held) block.held.raw = bared(block.held.raw); }
  return joined(paired(out.filter((block) => block.text || block.src), dress));
}

/** Plain reading text: what a reader would remember, without markup, panels or planning, and each line in one language. */
export function readingText(blocks: Block[]): string {
  return blocks.filter((block) => block.t !== 'media' && block.t !== 'choice').map((block) => (block.who ? `${block.who}：${block.text}` : block.t === 'scene' ? `【${block.text}】` : block.text)).join('\n');
}

const PAIRED = /<([\p{L}_][\p{L}\p{N}_-]*)(?:\s[^<>]*)?>([\s\S]*?)<\/\1\s*>/gu;
/** Where a host used to paint its status panel. The card's page gets it back; readers never see it. */
export const PANEL_MARK = /<StatusPlaceHolderImpl\s*\/?>(?:\s*<\/StatusPlaceHolderImpl\s*>)?/gi;

/** Lifts named blocks out of a text, whole and in order. */
export function takeBlocks(text: string, names: string[]): { rest: string; blocks: string[] } {
  const blocks: string[] = [];
  const pattern = new RegExp(`<(${names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?:\\s[^<>]*)?>[\\s\\S]*?</\\1\\s*>`, 'g');
  const rest = text.replace(pattern, (all) => { blocks.push(all); return ''; });
  return { rest, blocks };
}

/** Planning, and anything a card asks for outside its story tag, belongs beside the text rather than in it. */
export function takeAsides(prose: string): { prose: string; asides: { name: string; text: string }[] } {
  const asides: { name: string; text: string }[] = [];
  const lift = (name: string, text: string): string => { if (text.trim()) asides.push({ name, text: text.trim() }); return ''; };
  let next = prose.replace(PANEL_MARK, '').replace(new RegExp(`<(${PLANNING})(?:\\s[^>]*)?>([\\s\\S]*?)<\\/\\1\\s*>`, 'gi'), (_all, name: string, text: string) => lift(name, text));
  const outside = (part: string) => part.replace(PAIRED, (_all, name: string, text: string) => lift(name, text));
  for (let depth = 0; depth < 4; depth += 1) {
    const story = STORY.exec(next);
    if (!story) break;
    // The tag said "this is the story"; nothing here needs telling.
    next = [outside(next.slice(0, story.index)), story[0].slice(story[0].indexOf('>') + 1, story[0].lastIndexOf('</')), outside(next.slice(story.index + story[0].length))].map((part) => part.trim()).filter(Boolean).join('\n\n');
  }
  return { prose: next.replace(/\n{3,}/g, '\n\n').trim(), asides };
}
