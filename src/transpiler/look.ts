/** Every card gets a dress of its own, a plain text card included: style, seal, tagline and status blocks read off the card. */
import type { Json } from '../shared/logic';
import { isPlainObject } from '../shared/logic';
import { LOOK_IDS, LOOKS, type CardLook, type HudBlock, type LookId } from '../shared/looks';

export interface LookSource { name: string; tags: string[]; description: string; openings: string[]; texts: string[]; state: Record<string, Json> }

const DEEP = 160_000;
const weigh = (text: string, look: LookId): number => (text.slice(0, DEEP).match(LOOKS[look].words) ?? []).length;

function chooseBase(source: LookSource): { base: LookId; why: string } {
  const world = source.texts.join('\n').slice(0, DEEP);
  const size = Math.max(1, world.length / 10_000);
  const ranked = LOOK_IDS.map((id) => {
    const near = weigh(`${source.name} ${source.tags.join(' ')}`, id) * 6 + Math.min(12, weigh(source.description, id) * 2) + Math.min(12, weigh(source.openings.join('\n'), id));
    return { id, score: near + Math.min(20, weigh(world, id) / size) };
  }).sort((a, b) => b.score - a.score);
  const [first, second] = ranked as [typeof ranked[number], typeof ranked[number]];
  if (first.score < 2) return { base: 'library', why: '卡里没有明显的题材倾向，用默认的书库' };
  return { base: first.id, why: `题材最接近「${LOOKS[first.id].name}」这一类${second.score >= first.score * 0.6 ? `，和「${LOOKS[second.id].name}」也只差一点` : ''}` };
}

/** One or two characters that can stand on a seal. */
export function emblemOf(name: string): string {
  const plain = name.replace(/[（(【[].*?[）)】\]]/g, '').replace(/[vV]?\d+(?:\.\d+)+/g, '').trim() || name;
  const han = /[\p{Script=Han}]/u.exec(plain)?.[0];
  if (han) return han;
  const words = plain.split(/[\s_\-·:]+/).filter(Boolean);
  return (words.length > 1 ? words.slice(0, 2).map((word) => [...word][0]).join('') : [...plain].slice(0, 1).join('')).toUpperCase() || '书';
}

function taglineOf(source: LookSource): string {
  const from = [source.description, ...source.openings].join('\n').split(/\n+/).map((line) => line.replace(/<[^>]+>|[*_#`>]/g, '').trim()).filter((line) => line.length >= 8 && line.length <= 90 && !/https?:|作者|版本|更新|禁止|授权|群号|\{\{/.test(line));
  const line = from[0]?.split(/(?<=[。！？!?])/)[0] ?? '';
  return line.length > 46 ? `${line.slice(0, 45)}…` : line;
}

/** Branches with something to show become blocks, in the order the author wrote them. */
function hudOf(state: Record<string, Json>): HudBlock[] {
  const blocks: HudBlock[] = [];
  const loose: string[] = [];
  for (const [key, value] of Object.entries(state)) {
    if (/^[_$]/.test(key)) continue;
    if (isPlainObject(value) || Array.isArray(value)) blocks.push({ title: key, paths: [key] });
    else loose.push(key);
  }
  return [...(loose.length ? [{ title: '近况', paths: loose }] : []), ...blocks].slice(0, 40);
}

export function planLook(source: LookSource, patch: Partial<CardLook> = {}): CardLook {
  const { base, why } = chooseBase(source);
  const motif = [...new Set([...source.tags, ...source.name.split(/[\s·:：\-_|]+/)])].map((item) => item.trim()).filter((item) => item.length >= 2 && item.length <= 12).slice(0, 6);
  return { base, accent: '', accent2: '', emblem: emblemOf(source.name), tagline: taglineOf(source), motif, hud: hudOf(source.state), css: '', why, ...patch, ...(patch.base && !patch.why ? { why: '由补充说明指定' } : {}) };
}
