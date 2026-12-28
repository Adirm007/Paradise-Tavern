/** Where a volume stands: how a scene is judged, and what a judgement does to the state. Nothing here touches a database, so every rule can be tried on its own. */
import { clip, isDict, objectIn, stripBlocks, tagBody, whole } from './clean';
import type { Plan } from './draft';

export interface Patch { phase: number; turn: number; text: string }
export interface Standing {
  /** The phase the story is in. It only ever goes forward. */
  phase: number; progress: string; facts: string[]; patches: Patch[];
  /** How many scenes in a row the volume has been called over. */
  over: number;
  /** The scene that last broke the outline, and the one judged last. */
  broke: number; turn: number; drift: 0 | 1 | 2; reason: string;
}
export const ARCHIVE_CHARS = 400;
const plain = (value: unknown) => String(value ?? '').trim();
export const BEGIN: Standing = { phase: 1, progress: '', facts: [], patches: [], over: 0, broke: -1000, turn: 0, drift: 0, reason: '' };

export function readStanding(value: unknown): Standing {
  const from = isDict(value) ? value : {};
  return {
    phase: whole(from.phase, 1, Number.MAX_SAFE_INTEGER, 1), progress: plain(from.progress), facts: (Array.isArray(from.facts) ? from.facts : []).map(plain).filter(Boolean),
    patches: (Array.isArray(from.patches) ? from.patches : []).filter(isDict).map((item) => ({ phase: whole(item.phase, 1, Number.MAX_SAFE_INTEGER, 1), turn: whole(item.turn, 0, Number.MAX_SAFE_INTEGER, 0), text: plain(item.text) })).filter((item) => item.text),
    over: whole(from.over, 0, Number.MAX_SAFE_INTEGER, 0), broke: whole(from.broke, -1000, Number.MAX_SAFE_INTEGER, -1000), turn: whole(from.turn, 0, Number.MAX_SAFE_INTEGER, 0), drift: whole(from.drift, 0, 2, 0) as Standing['drift'], reason: plain(from.reason),
  };
}

// -- A judgement ----------------------------------------------------------------------------------

export interface Judgement { drift: 0 | 1 | 2; reason: string; phase: number; progress: string; facts: string[]; patch: string; brief: string; over: boolean }

/** Takes a judgement as an object, or as the text it was written in; the brief may stand in a tag of its own, where it needs no escaping. */
export function readJudgement(given: unknown): { value: Judgement; error: '' } | { value: null; error: string } {
  const no = (error: string) => ({ value: null, error });
  let from: Record<string, unknown>;
  let tagged = '';
  if (isDict(given)) from = given; else {
    const text = stripBlocks(String(given ?? ''));
    tagged = tagBody(text, 'next_brief')?.body ?? '';
    const found = objectIn(tagged ? text.replace(/<next_brief>[\s\S]*?(?:<\/next_brief\s*>|$)/i, '') : text);
    if (!found.value) return no(`判定不是 JSON：${found.error}`);
    from = found.value;
  }
  const level = /^\s*[Ll]?([012])\s*$/.exec(String(from.drift_level ?? from.level ?? ''));
  if (!level) return no('缺少 drift_level（0、1 或 2）');
  const drift = Number(level[1]) as Judgement['drift'];
  const brief = tagged || String(from.next_brief ?? from.brief ?? '').trim();
  if (drift < 2 && !brief) return no('缺少 next_brief');
  const facts = Array.isArray(from.facts_add) ? from.facts_add : typeof from.facts_add === 'string' && from.facts_add.trim() ? [from.facts_add] : [];
  return { value: { drift, reason: plain(from.reason), phase: whole(from.phase_cursor, 1, Number.MAX_SAFE_INTEGER, 0), progress: plain(from.state_delta), facts: facts.map(plain).filter(Boolean), patch: plain(from.local_patch), brief, over: from.volume_completed === true || /^true$/i.test(String(from.volume_completed ?? '').trim()) }, error: '' };
}

/**
 * What a judgement does to where the volume stands.
 * 0 only moves on. 1 leaves a patch beside the outline, which itself stays as it is. 2 calls for the outline to be written anew, unless that was done only `rest` scenes ago:
 * a judge who cries wolf twice running gets a patch the second time. A volume is over when its last phase is reached and two judgements in a row say so, the second one having seen the aftermath.
 */
export function apply(before: Standing, said: Judgement, plan: Pick<Plan, 'phases'>, { turn, rest, asked = false }: { turn: number; rest: number; asked?: boolean }): { state: Standing; drift: 0 | 1 | 2; cooled: boolean; over: boolean } {
  const last = plan.phases.length;
  const cooled = said.drift === 2 && !asked && turn - before.broke < rest;
  const drift = cooled ? 1 : said.drift;
  const moved = Math.max(before.phase, said.phase || before.phase);
  const phase = last ? Math.min(last, moved) : moved;
  const patches = before.patches.filter((item) => item.phase >= phase - 1);
  const patch = said.patch || (cooled ? `（冷却期内的结构偏移，先按局部绕道接住）${said.reason}` : said.reason);
  if (drift === 1 && patch) patches.push({ phase, turn, text: plain(patch) });
  const claimed = said.over && drift < 2 && (!last || phase >= last);
  return {
    state: { phase, progress: said.progress || before.progress, facts: [...new Set([...before.facts, ...said.facts])], patches, over: claimed ? before.over + 1 : 0, broke: drift === 2 ? turn : before.broke, turn, drift, reason: said.reason },
    drift, cooled, over: claimed && before.over >= 1,
  };
}
export const DRIFTS = ['顺轨', '局部绕道', '结构破局'] as const;
export const phaseName = (plan: Pick<Plan, 'phases'>, phase: number): string => { const title = plan.phases[phase - 1]?.title; return `Phase ${phase}${plan.phases.length ? ` / ${plan.phases.length}` : ''}${title ? `（${title}）` : ''}`; };

// -- When it is over --------------------------------------------------------------------------------

export interface Archive { title: string; summary: string; fullSummary?: string; hooks: string[] }
export function readArchive(given: string): { value: Archive; error: '' } | { value: null; error: string } {
  const { value, error } = objectIn(stripBlocks(given));
  if (!value) return { value: null, error: `档案不是 JSON：${error}` };
  const fullSummary = plain(value.summary);
  const summary = clip(fullSummary, ARCHIVE_CHARS);
  if (!summary) return { value: null, error: '档案里缺少 summary' };
  return { value: { title: plain(value.title).replace(/[《》]/g, ''), summary, ...(summary === fullSummary ? {} : { fullSummary }), hooks: (Array.isArray(value.hooks) ? value.hooks : []).map(plain).filter(Boolean) }, error: '' };
}
/** What was noted along the way does as an archive until a better one is written, or if none ever is. */
export const roughArchive = (plan: Plan, state: Standing): Archive => ({ title: plan.title, summary: [state.progress, ...state.facts].filter(Boolean).join('；') || '（这一卷没有留下可用的记录）', hooks: [] });

/** The player's lasting wishes: for every story first, then for this card, which has the last word. */
export const mergeWishes = (all: string, card: string): string => [all.trim() && `【全局偏好】\n${all.trim()}`, card.trim() && `【这张卡的偏好（与全局冲突时以这里为准）】\n${card.trim()}`].filter(Boolean).join('\n\n');
