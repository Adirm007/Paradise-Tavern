/**
 * Pictures and sounds that belong to a card, under the names people use for them.
 * Cards write them down in every way there is, so nothing here asks how: a picture is known by the words around it,
 * and whoever wants one says a name and what it is for.
 */
import { decoded, normalize } from './text';

export const ART_USES = ['face', 'figure', 'sticker', 'picture', 'sound'] as const;
export type ArtUse = (typeof ART_USES)[number];
export const USE_NAMES: Record<ArtUse, string> = { face: '头像', figure: '立绘', sticker: '表情', picture: '图片', sound: '声音' };
/** Who says that a picture goes by a name, the one who counts most first: the player, the files they brought in, an agent who worked it out, the card's own page at work, the card as written. */
export const ART_ORIGINS = ['player', 'given', 'told', 'seen', 'card'] as const;
export type ArtOrigin = (typeof ART_ORIGINS)[number];

export interface Art {
  /** Which one of somebody's pictures it is, or what it is called. Empty for the usual face of `who`. */
  name: string;
  who: string;
  use: ArtUse;
  /** An address; `art:<id>` for a file kept here; `held:<key>` for one written into the card; `pack:<file>` for one inside the card file; or a bare path whose place has to be tried. */
  src: string;
  origin: ArtOrigin;
  /** Where it lies inside what it came from, for whoever asks by path. */
  path?: string;
  /** Other names it answers to. */
  also?: string[];
  mime?: string;
  size?: number;
}
/** An address the card puts together itself. The names go between the pieces: one name, or whose and which. */
export interface ArtPattern { use: ArtUse; pieces: string[] }
export interface ArtAsk { name: string; use: ArtUse; /** Whose, when that is known: the one who speaks, the one who sends it. */ who?: string }

// -- Addresses ----------------------------------------------------------------------------------------

const ENDING = /\.(?:(png|jpe?g|jfif|webp|gif|avif|apng|bmp|svg|ico)|(mp3|ogg|oga|wav|m4a|aac|flac|opus|weba)|(mp4|webm|mov|m4v|ogv))(?=$|[?#])/i;
export type MediaKind = 'image' | 'audio' | 'video';
export function kindOf(src: string): MediaKind | null {
  const data = /^data:(image|audio|video)\//i.exec(src);
  if (data) return data[1]!.toLowerCase() as MediaKind;
  const found = ENDING.exec(src);
  return found ? (found[1] ? 'image' : found[2] ? 'audio' : 'video') : null;
}
const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', apng: 'image/apng', bmp: 'image/bmp', svg: 'image/svg+xml', ico: 'image/x-icon', mp3: 'audio/mpeg', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', weba: 'audio/webm', mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', ogv: 'video/ogg' };
export const mimeFor = (file: string): string => MIME[/\.([a-z0-9]+)(?:[?#].*)?$/i.exec(file)?.[1]?.toLowerCase() ?? ''] ?? '';

/** The folders and the file a path or an address names, without host, query and dots. */
export function stepsOf(src: string): string[] {
  // In an address `?` and `#` end the path. In the name of a file they are signs like any other, up to where the file itself ends.
  const file = /^[a-z][a-z0-9+.-]*:\/\//i.test(src) ? null : ENDING.exec(src);
  const bare = file ? src.slice(0, file.index + file[0].length) : src.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, '').replace(/[?#].*$/, '');
  return decoded(bare).split(/[\\/]+/).filter((step) => step && step !== '.' && step !== '..');
}
/** Whether an address says by itself where to look, for a browser or for this library. A bare path does not. */
export const hasPlace = (src: string): boolean => /^(?:https?|data|blob|held|art|pack):/i.test(src);
/** One spelling per path, for comparing. */
export const pathKey = (path: string): string => normalize(stepsOf(path).join('/'));
/** Whether a string can only be a place where a picture or a sound lies. */
export function isMedia(text: string): boolean {
  if (/^(?:held|pack):\S/.test(text)) return true;
  if (text.length < 5 || text.length > 600 || /[\n\r<>"|*]|\$\{/.test(text)) return false;
  return kindOf(text) !== null && !/^\.[a-z0-9]+$/i.test(text) && (/^https?:\/\//i.test(text) ? !/\s/.test(text) : !/[:;,，。]\s|https?:/i.test(text));
}

// -- Names ----------------------------------------------------------------------------------------------

const EDGES = /^[\s"'`“”‘’$:：;；,，.。!！?？#*~|/\\_\-]+|[\s"'`“”‘’:：;；,，.。!！?？#*~|/\\_\-]+$/g;
const WRAPPED = /^[「『《〈【[({<（]+([^「『《〈【[({<（」』》〉】\])}>）]*)[」』》〉】\])}>）]+$/;
/** A name without the quotes, brackets and stray marks around it. Brackets inside it stay: they are part of who somebody is. */
const trimName = (name: string): string => { let text = name; for (let last = ''; last !== text;) { last = text; text = text.replace(EDGES, '').replace(WRAPPED, '$1'); } return text; };
/** One spelling per name: width, case, quotes, a file ending and the marks between words make no difference. */
export const artKey = (name: string): string => trimName(trimName(normalize(name)).replace(ENDING, '')).replace(/[\s_\-·•・.]+/g, ' ').trim();
/** 「阿棠（邻居）」 is also just 阿棠. */
const shorter = (key: string): string => key.replace(/\s*[(\[（【][^()\[\]（）【】]*[)\]）】]\s*/g, ' ').trim();
/** What stands for somebody as they usually look. */
const NEUTRAL = /^(?:默认|普通|正常|平静|平常|平时|日常|常态|常规|基础|标准|微笑|neutral|normal|default|idle|base|basic|calm|common|usual|standard|main|\d{1,2})?$/;
const usual = (key: string): boolean => NEUTRAL.test(key);
/** Faces people pull: a word like these never names anybody. */
const MOODS = new RegExp(`^(?:${'neutral normal default calm idle happy joy glad smile smiling laugh laughing grin smirk smug sad cry crying tears angry anger mad furious annoyed shy blush blushing embarrassed surprised surprise shocked shock scared afraid fear worried worry anxious nervous confused puzzled thinking think serious cold tired sleepy sleep bored disgust disgusted frown pout wink love proud determined pain hurt relaxed relieved excited '
  .trim().split(' ').join('|')}|默认|普通|正常|平静|平常|开心|高兴|快乐|喜悦|微笑|大笑|苦笑|坏笑|偷笑|笑|悲伤|难过|伤心|哭泣|大哭|哭|流泪|生气|愤怒|恼怒|发怒|不满|害羞|脸红|羞涩|惊讶|吃惊|震惊|惊恐|害怕|恐惧|担心|担忧|紧张|困惑|疑惑|思考|沉思|严肃|认真|冷淡|冷漠|疲惫|疲倦|困倦|睡觉|无聊|厌恶|嫌弃|得意|骄傲|坚定|痛苦|放松|兴奋|无奈|尴尬|委屈|撒娇|期待|温柔|嘲讽)(?:\\s?[0-9a-f]{1,16})?$`);
export const isMood = (name: string): boolean => MOODS.test(artKey(name));

const HAN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const HAN_WORDS: [RegExp, ArtUse][] = [
  [/背景音乐|音乐|歌曲|配乐|音效|语音|环境音|音频|铃声/, 'sound'], [/表情包|贴纸|贴图|斗图|表情/, 'sticker'], [/大头照|大头贴|头像/, 'face'], [/立绘|差分|全身像|半身像|全身|半身/, 'figure'], [/背景图?|场景图?|插画|插图|照片|相片|相册|壁纸|封面/, 'picture'],
];
/** The same words where they stand at either end of a name. */
const HAN_ENDS = HAN_WORDS.map(([{ source }, use]): [RegExp, ArtUse] => [new RegExp(`^(?:${source})(?:包|图|集|表)?|(?:${source})(?:包|图|集|表)?\\d*$`), use]);
const LATIN_WORDS: Record<string, ArtUse> = Object.fromEntries((Object.entries({
  face: 'avatar avatars ava face faces portrait portraits headshot headshots pfp', sticker: 'sticker stickers emoji emojis emote emotes meme memes', figure: 'sprite sprites figure figures tachie standing fullbody mood moods emotion emotions expression expressions pose poses',
  sound: 'bgm bgs sfx music song songs audio voice voices sound sounds track tracks', picture: 'bg bgs background backgrounds scene scenes cg gallery photo photos illustration illustrations wallpaper',
}) as [ArtUse, string][]).flatMap(([use, words]) => words.split(' ').map((word) => [word, use])));
/** `avatarMap`, `avatar_map` and `avatar-map` are all two words. */
const wordsOf = (text: string): string[] => text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/).filter(Boolean);
/** What the words around a picture say it is for. */
export function useOf(text: string): ArtUse | null {
  if (!text) return null;
  const han = HAN_WORDS.find(([pattern]) => pattern.test(text))?.[1];
  return han ?? wordsOf(text).map((word) => LATIN_WORDS[word]).find(Boolean) ?? null;
}

/** Words that say "a picture goes here" without naming it. */
const GENERIC = new Set(('url uri src image images img imgs pic pics picture pictures link links href path paths file files filename cover covers thumb thumbs thumbnail thumbnails value values data content list items item map maps table config settings options option asset assets media resource resources static public res static dist main master user users char chars character characters chara npc npcs people person role roles cast name names title label id key type index icon icons records record entries entry rows all any other others source sources raw meta info detail details aliases alias catalog manifest registry true false null none undefined '
  + '图 图片 图像 图标 地址 链接 路径 文件 文件名 名称 名字 素材 资源 缩略图 原图 角色 人物 列表 默认图').split(' '));
/** Names of tables, however they begin: `castCatalog`, `media_list`. */
const TABLES = new Set('map maps list lists table tables catalog catalogs manifest manifests data dict index registry set sets pool library config configs lookup array refs records assets files images urls paths url src bundle bundles cache store info meta options items entries'.split(' '));
/** A label with its use taken off: `阿棠_头像` is 阿棠's face, `stickers` names nothing at all. */
export function readLabel(label: string): { rest: string; use: ArtUse | null } {
  const text = trimName(trimName(label.split(/[\\/]/).filter((step) => step.trim()).at(-1) ?? '').replace(ENDING, ''));
  if (!text || text.length > 80 || /^(?:\d+|[a-z])$/i.test(text) || GENERIC.has(normalize(text))) return { rest: '', use: null };
  if (HAN.test(text)) for (const [pattern, use] of HAN_ENDS) {
    const found = pattern.exec(text);
    if (found) { const rest = trimName(text.replace(found[0], '')); return { rest: GENERIC.has(rest) ? '' : rest, use }; }
  }
  const parts = text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[\s_\-.]+/);
  const [first, last] = [LATIN_WORDS[parts[0]!.toLowerCase()], LATIN_WORDS[parts.at(-1)!.toLowerCase()]];
  const use = first ?? last ?? null;
  const table = parts.length > 1 && TABLES.has(parts.at(-1)!.toLowerCase());
  if (table) return { rest: '', use: use ?? useOf(text) };
  if (!use) return { rest: text, use: null };
  const left = (first ? parts.slice(1) : parts.slice(0, -1)).filter((part) => !LATIN_WORDS[part.toLowerCase()]);
  return { rest: left.length && !left.every((part) => GENERIC.has(part.toLowerCase())) ? left.join(/[_\-\s]/.test(text) ? ' ' : '') : '', use };
}

/** Everything found out about one picture where it was met. */
export interface Sight {
  src: string;
  /** What it is called there, nearest first: its own key, the name beside it, the keys above. */
  labels: string[];
  /** Words that tell its use but no name: a class, a variable, a heading. */
  about?: string;
  also?: string[];
  path?: string;
}

/** Who and what a picture shows. `known` holds the keys of names the card itself uses, so a person is told from a table. */
export function settle(sight: Sight, origin: ArtOrigin, known?: ReadonlySet<string>, /** Labels that stand over so many pictures that they can only be a shelf. */ shelves?: ReadonlySet<string>): Art | null {
  const kind = kindOf(sight.path || sight.src) ?? kindOf(sight.src);
  const isKnown = (name: string) => Boolean(known?.has(artKey(name)));
  const steps = /^(?:held|data|art):/i.test(sight.src) && !sight.path ? [] : stepsOf(sight.path || sight.src);
  const remote = /^https?:/i.test(sight.path || sight.src);
  const read = (labels: readonly string[]) => {
    const names: string[] = [];
    let above = '';
    let use: ArtUse | null = null;
    for (const label of labels) {
      const { rest, use: said } = readLabel(label);
      if (rest && !names.includes(rest) && !shelves?.has(artKey(rest))) {
        // Above a word like `avatars` only names somebody goes by still belong to the picture; what else stands there is kept in mind.
        if (!use || !names.length || isKnown(rest) || HAN.test(rest)) names.push(rest); else above ||= rest;
      }
      use ??= said;
    }
    return { names, use, above };
  };
  const file = steps.length ? readLabel(steps.at(-1)!) : { rest: '', use: null };
  const folders = steps.slice(0, -1).reverse().slice(0, 4);
  // Folders of a site are its own business unless they name a use or somebody known.
  const shelf = read(remote ? folders.filter((step, index) => isKnown(step) || readLabel(step).use || (index === 0 && folders.slice(1).some((above) => readLabel(above).use))) : folders);
  const told = read(sight.labels);
  const about = useOf(sight.about ?? '');
  let use: ArtUse = told.use ?? file.use ?? about ?? shelf.use ?? 'picture';
  if (kind === 'audio') use = 'sound'; else if (use === 'sound' && kind) use = 'picture';
  const names = told.names.length ? [...told.names, ...(file.rest && told.names.length === 1 && isKnown(shelf.names[0] ?? '') ? [shelf.names[0]!] : [])] : [file.rest, ...shelf.names].filter(Boolean);
  if (!names.length) return null;
  let [name = '', who = ''] = names;
  const split = (text: string): [string, string] | null => {
    // `阿棠_开心`: one label that holds both.
    const mood = /^(.+?)[\s_\-·:：|/]+([^\s_\-·:：|/]+(?:-[0-9a-f]{6,})?)$/u.exec(text);
    if (mood && isMood(mood[2]!) && !isMood(mood[1]!)) return [mood[1]!, mood[2]!];
    const cut = /^(.+?)[\s_\-:：|/]+(.+)$/u.exec(text);
    return cut && isKnown(cut[1]!) ? [cut[1]!, cut[2]!] : cut && isKnown(cut[2]!) ? [cut[2]!, cut[1]!] : null;
  };
  if (who && isMood(who) && !isMood(name)) [who, name] = [name, who];
  if (name && !isKnown(who)) {
    const both = split(name);
    if (both) [who, name] = both;
    // A mood by itself is somebody's: the one named further up, or by the file, or by its folder.
    else if (!who && isMood(name) && use !== 'sticker') who = told.above || (split(file.rest)?.[0] ?? '') || shelf.names.find((item) => !isMood(item)) || '';
  }
  if (isKnown(name) && who && !isKnown(who)) who = '';
  if (use === 'picture' && kind !== 'video' && who && (isKnown(who) || isMood(name)) && !told.use && !file.use && !shelf.use) use = 'figure';
  if (!who && (use === 'face' || use === 'figure') && !isMood(name)) [who, name] = [name, ''];
  const also = [...new Set([...(sight.also ?? []), steps.length ? steps.at(-1)!.replace(ENDING, '') : ''].map(trimName))].filter((item) => item && item.length <= 80 && item !== name && item !== who);
  return { name, who, use, src: sight.src, origin, ...(sight.path ? { path: sight.path } : {}), ...(also.length ? { also } : {}) };
}

// -- Finding -------------------------------------------------------------------------------------------------

const RANK = Object.fromEntries(ART_ORIGINS.map((origin, index) => [origin, index])) as Record<ArtOrigin, number>;
interface Kept { art: Art; name: string; who: string; path: string; at: number }

export class ArtIndex {
  private readonly keys = new Map<string, Kept[]>();
  private readonly paths = new Map<string, Kept>();
  /** Ends of paths that lead to different pictures. */
  private readonly forks = new Set<string>();
  private readonly kept: Kept[] = [];
  constructor(list: readonly Art[], readonly patterns: readonly ArtPattern[] = []) { for (const art of list) this.add(art); }

  get size(): number { return this.kept.length; }
  get list(): Art[] { return this.kept.map((item) => item.art); }

  private add(art: Art): void {
    const [name, who] = [artKey(art.name), artKey(art.who)];
    const item: Kept = { art, name, who, path: '', at: this.kept.push(null as never) - 1 };
    this.kept[item.at] = item;
    for (const key of new Set([name, who, shorter(name), shorter(who), ...(name && who ? [`${who} ${name}`, `${name} ${who}`, `${who}${name}`] : []), ...(art.also ?? []).map(artKey)])) if (key) { const list = this.keys.get(key); if (list) list.push(item); else this.keys.set(key, [item]); }
    const steps = (art.path || (/^(?:held|art|data):/i.test(art.src) ? '' : stepsOf(art.src).join('/'))).split('/').filter(Boolean).map(normalize);
    item.path = steps.join('/');
    for (let from = steps.length - 1; from >= 0; from -= 1) {
      const key = steps.slice(from).join('/');
      const old = this.paths.get(key);
      if (old && !`/${old.path}`.endsWith(`/${item.path}`) && !`/${item.path}`.endsWith(`/${old.path}`)) this.forks.add(key);
      if (!old || RANK[art.origin] < RANK[old.art.origin]) this.paths.set(key, item);
    }
  }

  /** How well one picture answers a question, 0 for not at all. */
  private fit({ art, name, who }: Kept, key: string, { use }: ArtAsk, asker: string): number {
    if ((art.use === 'sound') !== (use === 'sound')) return 0;
    const called = name === key || shorter(name) === key || (art.also ?? []).some((item) => artKey(item) === key);
    const whole = Boolean(name && who) && (`${who} ${name}` === key || `${name} ${who}` === key || `${who}${name}` === key);
    if (use === 'sound') return called || whole ? 10 : who === key ? 4 : 0;
    if (use === 'face' || use === 'figure') {
      // Somebody else's smile is no answer.
      if (asker && who && who !== asker && shorter(who) !== asker) return 0;
      const own = who === key || (who !== '' && shorter(who) === key);
      if (art.use === use) return own ? (usual(name) ? 10 : 7) : called || whole ? 9 : 0;
      if (use === 'figure' && art.use === 'face') return own && usual(name) ? 5 : 0;
      if (art.use === 'figure') return own ? (usual(name) ? 6 : 4) : called || whole ? 6 : 0;
      if (art.use === 'picture') return called || whole ? 5 : own && usual(name) ? 4 : 0;
      return own && usual(name) ? 3 : 0;
    }
    if (use === 'sticker') {
      const mine = Boolean(asker) && who === asker;
      if (!called && !whole) return 0;
      if (art.use === 'sticker') return whole || mine ? 10 : who ? 6 : 9;
      if (art.use === 'picture') return 5;
      return mine || whole ? (art.use === 'figure' ? 7 : 4) : 0;
    }
    if (whole) return 10;
    if (called) return art.use === 'picture' ? 9 : 8;
    return usual(name) ? (art.use === 'figure' ? 6 : art.use === 'face' ? 5 : 0) : 0;
  }

  /** The one that answers best: the player's own choice first, then the closest use, then whoever is most to be believed. */
  private best(among: readonly Kept[], key: string, ask: ArtAsk): Art | null {
    const asker = artKey(ask.who ?? '');
    let found: { item: Kept; score: number } | null = null;
    for (const item of among) {
      const fit = this.fit(item, key, ask, asker);
      if (!fit) continue;
      const score = (item.art.origin === 'player' && fit >= 8 ? 1000 : 0) + fit * 10 - RANK[item.art.origin];
      if (!found || score > found.score) found = { item, score };
    }
    return found?.item.art ?? null;
  }

  find(ask: ArtAsk): Art | null {
    const key = artKey(ask.name);
    if (!key) return null;
    if (/[\\/]/.test(ask.name)) { const found = this.at(ask.name); if (found && (found.use === 'sound') === (ask.use === 'sound')) return found; }
    // `阿棠|开心`: whose, and which of theirs. Without that one, the way they usually look.
    const parts = ask.name.split(/\s*[|｜]\s*/).filter((part) => artKey(part));
    if (parts.length > 1) return this.find({ ...ask, name: parts.join(' ') }) ?? this.find({ ...ask, name: parts[0]! });
    const direct = this.best(this.keys.get(key) ?? [], key, ask);
    if (direct) return direct;
    // `阿棠_头像` asks for 阿棠's face, whatever it was asked as.
    const said = readLabel(ask.name);
    if (said.use && said.rest && artKey(said.rest) !== key) { const found = this.find({ ...ask, name: said.rest, use: said.use }); if (found) return found; }
    const steps = stepsOf(ask.name);
    if (steps.length > 1) return this.find({ ...ask, name: steps.at(-1)!, who: ask.who || steps.at(-2)! });
    return this.near(key, ask);
  }

  /** By where it lies, given whole or only its last steps. Two people may each have a `开心.png`: with the folder lost on the way, neither is taken for the other. */
  at(path: string): Art | null {
    const steps = stepsOf(path).map(normalize);
    for (let from = 0; from < steps.length; from += 1) { const key = steps.slice(from).join('/'); const found = this.paths.get(key); if (found && (!from || !this.forks.has(key))) return found.art; }
    return null;
  }

  /** The same name said a little shorter or longer. Somebody's face is only guessed when nobody else could be meant. */
  private near(key: string, ask: ArtAsk): Art | null {
    if (ask.use === 'picture' || key.length < 2 || (!HAN.test(key) && key.length < 4)) return null;
    const person = ask.use === 'face' || ask.use === 'figure';
    const close = new Map<string, Kept[]>();
    for (const item of this.kept) {
      if (person ? item.art.use === 'sticker' || item.art.use === 'sound' : item.art.use !== ask.use) continue;
      const own = person ? item.who || item.name : item.name;
      if (own.length < 2 || !(own.includes(key) || key.includes(own))) continue;
      const list = close.get(own); if (list) list.push(item); else close.set(own, [item]);
    }
    if (!close.size || (person && close.size > 1)) return null;
    const [own, items] = [...close].sort(([a], [b]) => Math.abs(a.length - key.length) - Math.abs(b.length - key.length) || a.length - b.length)[0]!;
    return this.best(items, own, ask);
  }

  /** Addresses that would hold the picture if the card's own way of putting them together is followed. */
  guess(ask: ArtAsk): string[] {
    const name = trimName(ask.name).replace(ENDING, '');
    if (!name || name.length > 60 || /[\\/]/.test(name)) return [];
    const wanted = (use: ArtUse) => use === ask.use || (use !== 'sound' && ask.use !== 'sound' && (ask.use === 'picture' || (ask.use === 'face' && use === 'figure')));
    return this.patterns.filter((pattern) => wanted(pattern.use)).flatMap(({ pieces }) => {
      const holes = pieces.length - 1;
      // One gap has no room for whose it is.
      const words = holes === 1 ? (ask.who && (ask.use === 'face' || ask.use === 'figure') ? [] : [name]) : holes === 2 ? (ask.who ? [ask.who, name] : (/^(.+?)[\s_\-·:：|]+(.+)$/u.exec(name)?.slice(1, 3) ?? [])) : [];
      return words.length === holes ? [pieces.reduce((all, piece, index) => all + encodeURIComponent(words[index - 1]!) + piece)] : [];
    }).slice(0, 6);
  }

  /** What can be sent as a sticker: the shared ones, and the ones that belong to `who`. */
  stickers(who = ''): Art[] { const mine = artKey(who); return this.kept.filter(({ art, who: whose }) => art.use === 'sticker' && (!whose || whose === mine || !this.isPerson(whose))).map((item) => item.art); }
  /** Somebody with a face or a figure here. */
  private isPerson(key: string): boolean { return (this.keys.get(key) ?? []).some((item) => item.who === key && (item.art.use === 'face' || item.art.use === 'figure')); }
  /** Everybody who has a face here. */
  people(): string[] { return [...new Set(this.kept.filter((item) => item.who && (item.art.use === 'face' || item.art.use === 'figure')).map((item) => item.art.who))]; }
}
