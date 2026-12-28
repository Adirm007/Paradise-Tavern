/** What a card's own display rules make of a reply, so the built-in stage hides, rewords and illustrates the same things its own page does. */
import { createHash } from 'node:crypto';
import { isMedia } from '../shared/art';
import type { RegexRecord } from '../shared/pack';
import { applyRules, findOf, PLACEMENT, selectRules, writerOf, type FoundMatch, type RewriteNames } from '../shared/rewrite';
import type { LoadedPack } from './packs';
import { parseProse, STORY, wordsAt, type Block, type Dresser } from './prose';
import { safeMatcher } from './safe-match';

type Role = NonNullable<Block['role']>;
interface Found { src: string; tag: string; about: string }

const CARRIES = /<(?:img|audio|video|source)\b|url\(/i;
const ELEMENT = /<(img|audio|video|source)\b([^>]*)>|url\(\s*(?:"([^"]*)"|'([^']*)'|&quot;([\s\S]*?)&quot;|([^)"'\s]+))\s*\)/gi;
const SRC = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;
const USABLE = /^(?:https?:\/\/|data:(?:image|audio|video)\/)/i;
const ROLES: [RegExp, Role][] = [
  [/^(?:bg|background|背景图?|场景图)$/i, 'backdrop'], [/^(?:sprite|portrait|立绘|差分|表情|头像)$/i, 'figure'],
  [/^(?:bgm|bgs|背景音乐|音乐|配乐|歌曲?|环境音|music)$/i, 'music'], [/^(?:se|sfx|音效|voice|语音|audio|sound)$/i, 'sound'],
];
/** What a label like 立绘 or bgm is for. */
export const roleNamed = (kind: string): Role | undefined => ROLES.find(([pattern]) => pattern.test(kind))?.[1];
const HINTS: [RegExp, Role][] = [[/(?<![a-z])(?:stickers?|emojis?|emotes?|memes?)(?![a-z])|表情包|贴纸|贴图|斗图/i, 'sticker'], [/sprite|portrait|avatar|chara|立绘|头像|差分/i, 'figure'], [/\bbg\b|bg[-_]|[-_]bg|background|backdrop|scene|背景|场景/i, 'backdrop'], [/bgm|music|loop|音乐/i, 'music']];

/** Pictures written into the rules themselves; the panel fetches each once by its key instead of receiving it with every turn. */
const held = new Map<string, string>();
const KEPT = 600;
export function heldAsset(key: string): { mime: string; data: Buffer } | null {
  const uri = held.get(key);
  const head = uri && /^data:([^;,]*)((?:;[^,]*)?),/i.exec(uri);
  if (!uri || !head) return null;
  const body = uri.slice(head[0].length);
  let data: Buffer;
  if (/;base64/i.test(head[2]!)) data = Buffer.from(body, 'base64');
  else try { data = Buffer.from(decodeURIComponent(body)); } catch { data = Buffer.from(body); }
  return { mime: head[1] || 'application/octet-stream', data };
}
function address(src: string): string {
  if (!/^data:/i.test(src)) return src;
  const key = `held:${createHash('sha1').update(src).digest('hex').slice(0, 20)}`;
  held.delete(key);
  held.set(key, src);
  if (held.size > KEPT) held.delete(held.keys().next().value!);
  return key;
}

function mediaIn(html: string): Found[] {
  const out: Found[] = [];
  for (const [, tag, attrs = '', a, b, c, d] of html.matchAll(ELEMENT)) {
    const found = tag ? SRC.exec(attrs) : null;
    const src = (tag ? found?.[1] ?? found?.[2] ?? found?.[3] ?? '' : a ?? b ?? c ?? d ?? '').replace(/&amp;/g, '&').trim();
    // A path of the original host opens nowhere here, but whoever knows the card's pictures can tell what lay there.
    if (USABLE.test(src) || isMedia(src)) out.push({ src, tag: (tag ?? 'url').toLowerCase(), about: tag ? attrs.replace(SRC, '') : 'bg' });
  }
  return out;
}

const roleOf = (kind: string, found: Found, whole: string): Role => {
  const named = roleNamed(kind);
  const sounds = found.tag === 'audio' || (found.tag === 'source' && /<audio\b/i.test(whole));
  const hint = HINTS.find(([pattern]) => pattern.test(`${found.about} ${/class\s*=\s*["']?([^"'>]*)/i.exec(whole)?.[1] ?? ''}`))?.[1];
  if (sounds) return named === 'music' || (!named && hint === 'music') ? 'music' : 'sound';
  // 表情 may be the look on a face or a sticker; the card's own markup knows.
  if (kind === '表情' && hint === 'sticker') return hint;
  return named && named !== 'music' && named !== 'sound' ? named : hint && hint !== 'music' ? hint : 'picture';
};

/** The words a piece of markup leaves on the screen. */
const wordsIn = (html: string): string => html.replace(/<!--[\s\S]*?-->|<(style|script|template|svg)\b[\s\S]*?<\/\1\s*>/gi, '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;|&#160;/gi, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

const VANISHES = /^\s*(?:<!--[\s\S]*-->\s*)?$|^\s*<(\w+)[^>]*(?:display\s*:\s*none|\shidden\b)[^>]*>[\s\S]*<\/\1>\s*$/i;
const PANELISH = /状态|面板|数值|属性|菜单|占位|status|panel|hud|menu|placeholder|widget/i;
const MARKS = /[[【<{][^[\]【】<>{}\n]*[\]】>}]/g;
const LETTERS = /[\p{L}\p{N}]/u;
const WHOLE_TAG = /^<([\p{L}_][\p{L}\p{N}_-]*)\b[\s\S]*(?:<\/\1\s*>|\/>)$/u;
/** Longest mark that can only be a mark. */
const SHORT = 200;

/** One match inside its text: the line it sits on, and what is matched without the blank space around it. */
interface Spot { found: FoundMatch; core: string; before: string; after: string; text: string }
/** What a rule leaves where it matched, or null when the stage is better served by the text as written. */
type Edit = (spot: Spot) => string | null;

function editAll(text: string, regex: RegExp, edit: Edit, longest: number): string {
  let out = '';
  let at = 0;
  for (const found of safeMatcher(text, regex)) {
    const core = found.text.trim();
    if (!core || core.length > longest) continue;
    const from = found.index + found.text.indexOf(core);
    const to = from + core.length;
    const end = text.indexOf('\n', to);
    const next = edit({ found, core, text, before: text.slice(text.lastIndexOf('\n', from - 1) + 1, from), after: text.slice(to, end < 0 ? text.length : end) });
    if (next === null) continue;
    out += text.slice(at, from) + next;
    at = to;
  }
  return out + text.slice(at);
}

const standsAlone = ({ before, after }: Spot): boolean => !(before + after).replace(MARKS, '').trim();
/** The story itself, or half of a pair of tags: both tell the stage more than their absence would. */
function carriesStory({ core, text }: Spot): boolean {
  const half = /^<(\/?)([\p{L}_][\p{L}\p{N}_-]*)[^<>]*>$/u.exec(core);
  return STORY.test(core) || Boolean(half && !core.endsWith('/>') && text.includes(half[1] ? `<${half[2]}` : `</${half[2]}`));
}

/** The author's rewording, and what the author strips from a sentence. Who is speaking stays readable for the stage. */
function wording(write: (found: FoundMatch) => string): Edit {
  return ({ found, core, before, after }) => {
    const opens = wordsAt(before + core + after);
    if (before.length < opens || core.split('\n').slice(1).some((line) => wordsAt(line) > 0)) return null;
    const words = write(found);
    return opens && wordsAt(before + words + after) !== opens ? null : words;
  };
}

function editOf(rule: RegexRecord, names: RewriteNames): Edit | null {
  if (VANISHES.test(rule.replace)) { const strip = wording(() => ''); return (spot) => (standsAlone(spot) || WHOLE_TAG.test(spot.core) ? (carriesStory(spot) ? null : '') : strip(spot)); }
  if (rule.kind === 'rewrite') return /\{\{(?!(?:user|char|match)\}\})/i.test(rule.replace) ? null : wording(writerOf(rule, names));
  const shown = rule.kind === 'panel' ? '' : wordsIn(rule.replace).replace(/[[\]【】]/g, '');
  // A rule that only brings a picture or a sound illustrates its line instead of replacing it.
  if (rule.kind !== 'panel' && !shown && CARRIES.test(rule.replace)) return null;
  const used = new Set([...rule.replace.matchAll(/\$(\d+)|\$<([^>]+)>|\{\{match\}\}/gi)].map((item) => item[1] ?? item[2] ?? '0'));
  const quotes = (found: FoundMatch) => used.has('0') || found.groups.some((text, index) => text?.trim() && used.has(String(index + 1))) || Object.entries(found.named ?? {}).some(([name, text]) => text?.trim() && used.has(name));
  const title = shown.length > 1 && shown.length <= 60 && LETTERS.test(shown) && !shown.includes('{{') && !PANELISH.test(`${rule.find} ${rule.title}`) ? `【${shown}】` : '';
  return (spot) => (!standsAlone(spot) || quotes(spot.found) || carriesStory(spot) || spot.core.split('\n').filter((line) => /[「『“"]/.test(line) && wordsAt(line) > 0).length > 1 ? null : title);
}

function memo<T>(make: (key: string) => T): (key: string) => T {
  const known = new Map<string, T>();
  return (key) => {
    if (!known.has(key)) { if (known.size > 3000) known.clear(); known.set(key, make(key)); }
    return known.get(key)!;
  };
}

function build(pack: LoadedPack, names: RewriteNames): Dresser | null {
  const rules = selectRules(pack.regexes, { layer: 'display', placement: PLACEMENT.reply, depth: 0 });
  const edits = rules.flatMap((rule) => { const regex = findOf(rule, names); const edit = regex && editOf(rule, names); return edit ? [{ regex, edit }] : []; });
  const paints = rules.filter((rule) => rule.kind !== 'panel');
  const carries = paints.some((rule) => CARRIES.test(rule.replace));
  if (!edits.length && !carries) return null;
  const apply = (prose: string, longest: number) => edits.reduce((text, { regex, edit }) => editAll(text, regex, edit, longest), prose);
  const read = memo((raw) => {
    const html = applyRules(raw, paints, names, safeMatcher);
    return html === raw || !CARRIES.test(html) ? { found: [], html: '', bare: false } : { found: mediaIn(html), html, bare: !wordsIn(html) };
  });
  return {
    // An author who takes the whole reply away shows it some other way; on the stage it is all there is.
    tidy: memo((prose) => { const next = apply(prose, Infinity); return LETTERS.test(wordsIn(next)) ? next : apply(prose, SHORT); }),
    line: (raw, block) => {
      if (!carries || raw.length > 2000) return block;
      const { found, html, bare } = read(raw);
      const first = found[0];
      if (!first) return block;
      if (block?.t === 'say' || block?.t === 'think') { const face = found.find((item) => item.tag === 'img' || item.tag === 'url'); return face ? { ...block, face: address(face.src) } : block; }
      if (!block && !bare) return null;
      const role = roleOf(block?.kind ?? '', first, html);
      return { t: 'media', kind: block?.kind ?? role, text: block?.text || raw.replace(/^[\s\[【<{]+|[\s\]】>}]+$/g, ''), src: address(first.src), role, ...(first.tag === 'video' || (first.tag === 'source' && role !== 'music' && role !== 'sound') ? { film: true } : {}) };
    },
  };
}

const made = new WeakMap<LoadedPack, Map<string, Dresser | null>>();
/** Null when the card has no display rules a stage could follow, so ordinary cards pay nothing for this. */
export function dresserFor(pack: LoadedPack | null, names: RewriteNames): Dresser | null {
  if (!pack) return null;
  const key = `${names.user}\n${names.char}`;
  const shelf = made.get(pack) ?? new Map<string, Dresser | null>();
  made.set(pack, shelf);
  if (!shelf.has(key)) { if (shelf.size > 8) shelf.clear(); shelf.set(key, build(pack, names)); }
  return shelf.get(key)!;
}

/** A scene as its reader meets it: what the manuscript, the excerpts and the memory keep. Borrowed picture keys only live as long as this process. */
export function readProse(pack: LoadedPack | null, names: RewriteNames, prose: string): Block[] {
  const lasting = (src: string | undefined) => !src?.startsWith('held:');
  return parseProse(prose, dresserFor(pack, names) ?? undefined).map(({ src, face, ...block }) => ({ ...block, ...(src && lasting(src) ? { src } : {}), ...(face && lasting(face) ? { face } : {}) }));
}
