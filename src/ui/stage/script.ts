/** Splits a turn into the beats a player clicks through. */
import type { Block, Choice, Gift, Gloss, TurnView } from '../../shared/api';
import { briefOf, deal, sentences } from '../../shared/text';
import type { Prop } from '../parts/art';

/** What stands on the stage at one moment. It carries over from line to line and from scene to scene. */
export interface StageSet { backdrop?: Prop; picture?: Prop; music?: Prop; faces: Record<string, Prop>; front: string }
export const BARE: StageSet = { faces: {}, front: '' };

export type Beat = { set: StageSet; sounds?: Prop[] } & (
  | { kind: 'act'; who: string; text: string; gifts: Gift[] } | { kind: 'narr'; text: string; gloss?: Gloss } | { kind: 'say' | 'think'; who: string; mood?: string; text: string; gloss?: Gloss } | { kind: 'scene'; text: string; sub?: string } | { kind: 'effect'; name: string; mood?: string; text: string; parts?: Block[] }
  | { kind: 'picture'; prop?: Prop; gift?: Gift; text: string; /** Something small somebody sent, not a view. */ sticker?: boolean } | { kind: 'gift'; gift: Gift } | { kind: 'sound'; prop?: Prop; gift?: Gift; text: string } | { kind: 'end' });

const LONG = 150;
/** Cuts at sentence ends so a box never overflows and never stops mid-phrase. */
export function pieces(text: string, limit = LONG): string[] {
  const out: string[] = [];
  for (const part of text.split(/\n{2,}/)) {
    let held = '';
    for (const sentence of sentences(part)) { if (held && held.length + sentence.length > limit) { out.push(held.trim()); held = ''; } held += sentence; }
    if (held.trim()) out.push(held.trim());
  }
  return out.length ? out : [text];
}
/** The same cuts, with the other language dealt out alongside. */
function spread({ text, gloss }: Block, limit?: number): { text: string; gloss?: Gloss }[] {
  const parts = pieces(text, limit);
  const dealt = gloss ? deal(gloss.text, parts) : [];
  return parts.map((part, index) => ({ text: part, ...(gloss && dealt[index] ? { gloss: { ...gloss, text: dealt[index] } } : {}) }));
}

export const giftNamed = (gifts: Gift[], name: string): Gift | undefined => gifts.find((item) => item.name === name) ?? gifts.find((item) => item.name.replace(/\.[^.]+$/, '') === name.replace(/\.[^.]+$/, ''));
export const isPicture = (kind = '') => /^(?:img|image|图片|图像|画面|插画|插图|cg|bg|background|背景图?|场景图|sprite|portrait|立绘|差分|表情|头像|picture|pic|视频|影像|动画|video|movie)$/i.test(kind);
export const isSound = (kind = '') => /^(?:audio|bgm|bgs|se|sfx|背景音乐|音乐|配乐|歌曲?|环境音|音效|voice|语音|sound|music)$/i.test(kind);

/** Whose picture a direction like `千夏|害羞` or `千夏_害羞` is. */
export const whose = (text: string, names: string[]): string => names.filter((name) => name && text.startsWith(name)).sort((a, b) => b.length - a.length)[0] ?? text.split(/\s*[|｜,，/／_:：]\s*|\s+/)[0] ?? '';
const known = (turn: TurnView, set: StageSet) => [...turn.blocks.flatMap((block) => block.who ?? []), ...(turn.scene.present ?? []), ...Object.keys(set.faces)];
/** What a line brings along, as the stage carries it about. */
export const propOf = ({ src, text, film, more, ask }: Block): Prop | undefined => (src ? { src, name: text, ...(film ? { film } : {}), ...(more ? { more } : {}), ...(ask ? { ask } : {}) } : undefined);
/** The stage after one direction or one line. */
export function dressed(set: StageSet, block: Block, turn: TurnView, user: string): StageSet {
  if (block.t === 'scene') return set.picture ? { ...set, picture: undefined } : set;
  if (block.t === 'say' || block.t === 'think') { const who = block.who ?? ''; if (!who || who === (turn.by?.name ?? user)) return set; return { ...set, front: who, ...(block.face ? { faces: { ...set.faces, [who]: { src: block.face, name: who } } } : {}) }; }
  const prop = propOf(block);
  if (block.t !== 'media' || !prop || !block.role) return set;
  if (block.role === 'backdrop') return { ...set, backdrop: prop, picture: undefined };
  if (block.role === 'picture') return { ...set, picture: prop };
  if (block.role === 'music') return { ...set, music: prop };
  if (block.role === 'figure') { const who = block.who || whose(block.text, known(turn, set)); return { ...set, faces: { ...set.faces, [who]: prop }, front: who }; }
  return set;
}
/** The stage each scene starts from. */
export function setsOf(turns: TurnView[], user: string): StageSet[] {
  let set = BARE;
  return turns.map((turn) => { const before = set; set = { ...turn.blocks.reduce((held, block) => dressed(held, block, turn, user), before), picture: undefined }; return before; });
}

type Plain = Beat extends infer B ? B extends { set: StageSet } ? Omit<B, 'set' | 'sounds'> : never : never;
export function beatsOf(turn: TurnView, user: string, from: StageSet = BARE): Beat[] {
  const list: Beat[] = [];
  let set = from;
  let sounds: Prop[] = [];
  const beats = { push: (beat: Plain) => { list.push({ ...beat, set, ...(sounds.length ? { sounds } : {}) } as Beat); sounds = []; }, at: (index: number) => list.at(index) };
  const placed = new Set<number>();
  if (turn.action.trim()) beats.push({ kind: 'act', who: turn.by?.name ?? user, text: briefOf(turn.action) ?? turn.action, gifts: turn.files.filter((item) => !item.giver) });
  if (turn.scene.title || turn.scene.place) beats.push({ kind: 'scene', text: turn.scene.title || turn.scene.place!, sub: turn.scene.title ? [turn.scene.time, turn.scene.place].filter(Boolean).join(' · ') : turn.scene.time });
  for (const block of turn.blocks as Block[]) {
    set = dressed(set, block, turn, user);
    if (block.role === 'sticker' && block.src) { beats.push({ kind: 'picture', prop: propOf(block)!, text: block.text, sticker: true }); continue; }
    if (block.role && block.src) { if (block.role === 'sound') sounds.push(propOf(block)!); continue; }
    if (block.t === 'narr' || block.t === 'raw') spread(block).forEach((part) => beats.push({ kind: 'narr', ...part }));
    else if (block.t === 'say' || block.t === 'think') spread(block, 190).forEach((part) => beats.push({ kind: block.t as 'say', who: block.who ?? '', ...(block.mood ? { mood: block.mood } : {}), ...part }));
    else if (block.t === 'scene') { const last = beats.at(-1); if (last?.kind === 'scene' && (last.text === block.text || last.sub === block.text)) continue; beats.push({ kind: 'scene', text: block.text }); }
    else if (block.t === 'effect') beats.push({ kind: 'effect', name: block.kind ?? '', ...(block.mood ? { mood: block.mood } : {}), text: block.text, ...(block.parts ? { parts: block.parts } : {}) });
    else if (block.t === 'media') { const gift = giftNamed(turn.files, block.text); if (gift) placed.add(gift.id); if (gift && gift.kind !== 'image') beats.push(gift.kind === 'audio' ? { kind: 'sound', gift, text: gift.name } : { kind: 'gift', gift }); else if (gift || (block.src && isPicture(block.kind))) beats.push({ kind: 'picture', ...(block.src ? { prop: propOf(block)! } : {}), ...(gift ? { gift } : {}), text: block.text }); else if (block.src && isSound(block.kind)) beats.push({ kind: 'sound', prop: propOf(block)!, text: block.text }); }
  }
  for (const gift of turn.files) if (gift.giver && !placed.has(gift.id)) beats.push(gift.kind === 'image' ? { kind: 'picture', gift, text: gift.note || gift.name } : { kind: 'gift', gift });
  beats.push({ kind: 'end' });
  return list;
}
export const choiceLine = (choice: Choice): string => choice.action?.trim() || choice.label;
