/** What the player hands over in conversation instead of in the panel: an old chat log, a set of rules, people to play as. And the reading of an old log, stretch by stretch. */
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { castOf } from '../core/compose';
import { titleOf } from '../core/db';
import { digestOf, digestSizes, sittingText, takeSitting, type Digest, type DigestWay } from '../core/digest';
import { Refusal, type ParadiseEngine } from '../core/engine';
import { readChatLog, type ImportReport } from '../core/importer';
import { kindLabel, type MemoryKind } from '../core/memory';
import type { Story } from '../core/story';
import type { TidyMark, TidyWishes } from '../core/tidy';
import { newPersona, readPersonas } from '../shared/persona';
import { readPromptFile, renewPreset } from '../shared/prompts';
import { normalize } from '../shared/text';


const told = <T>(work: () => T): T => { try { return work(); } catch (error) { throw error instanceof Refusal ? error : new Refusal((error as Error).message); } };
/** 1、2、3、5 → 1～3、5 */
const spans = (list: number[]) => list.reduce<number[][]>((out, item) => { const last = out.at(-1); if (last && item === last.at(-1)! + 1) last.push(item); else out.push([item]); return out; }, []).map((run) => (run.length > 2 ? `${run[0]}～${run.at(-1)}` : run.join('、'))).join('、');
const wan = (chars: number) => (chars >= 10_000 ? `${Math.round(chars / 1000) / 10} 万字` : `${chars} 字`);

// -- Bringing things in ------------------------------------------------------------------------------

export type Kind = 'story' | 'rules' | 'persona';
export interface Bringing { kind?: Kind; path?: string; text?: string; name?: string; pack_id?: string; use?: boolean }

function kindOf(file: string, text: string): Kind {
  if (/\.jsonl$/i.test(file)) return 'story';
  if (!/^\s*[[{]/.test(text)) return 'rules';
  if (/"(?:persona_descriptions|personas|people)"\s*:/.test(text) && !/"mes"\s*:/.test(text)) return 'persona';
  return /"(?:prompts|blocks|prompt_order|system_prompt|main_prompt)"\s*:/.test(text) && !/"mes"\s*:/.test(text) ? 'rules' : 'story';
}

/** The card an old log belongs to: the one asked for, the one of that name, or the only one there is. */
function cardFor(engine: ParadiseEngine, text: string, asked: string | undefined): string {
  const list = engine.packs.list().filter((item) => item.usable);
  if (!list.length) throw new Refusal('书库里还没有卡。先用 rp_compile_card 把这段旧档用的卡装订进来');
  if (asked) { const found = list.find((item) => item.id === asked || item.title === asked); if (found) return found.id; }
  else {
    const { header, messages } = readChatLog(text);
    const names = [header?.character_name, ...messages.filter((item) => !item.value.is_user && !item.value.is_system).map((item) => item.value.name)].filter((name): name is string => typeof name === 'string' && name.length > 1).map(normalize);
    const close = list.filter((item) => names.some((name) => { const title = normalize(item.title); return title === name || title.includes(name) || name.includes(title); }));
    const [only] = close.length ? close : list;
    if ((close.length || list.length) === 1) return only!.id;
  }
  throw new Refusal(`${asked ? `书库里没有「${asked}」。` : '看不出这段旧档接在哪张卡上。'}书库里有：\n${list.map((item) => `- ${item.id}《${item.title}》`).join('\n')}\n问过玩家后带 pack_id 再调用。`);
}

const switches = (names: string[]) => (names.length ? names.map((name) => `「${name}」`).join('、') : '无');

export function bring(engine: ParadiseEngine, input: Bringing): string {
  const file = input.path ? path.resolve(input.path.trim().replace(/^"|"$/g, '')) : '';
  if (file && (!/\.(?:jsonl|json|md|markdown|txt)$/i.test(file) || !existsSync(file) || !statSync(file).isFile())) throw new Refusal('找不到这个文件，或者不是 .jsonl / .json / .md / .txt。请给出完整路径');
  const text = file ? readFileSync(file, 'utf8') : input.text ?? '';
  if (!text.trim()) throw new Refusal('请给出 path（文件的完整路径），或把内容放进 text');
  const name = input.name?.trim() || (file ? path.basename(file).replace(/\.[^.]+$/, '') : '');
  const kind = input.kind ?? kindOf(file, text);

  if (kind === 'rules') return told(() => {
    const read = readPromptFile(name || '新的规矩', text);
    const old = engine.library.prompts().find((item) => item.name === read.preset.name);
    const preset = old ? renewPreset(old, read) : read.preset;
    engine.library.savePrompt(preset);
    if (input.use) engine.library.setPref('prompt.active', preset.id);
    const active = engine.library.pref('prompt.active') === preset.id;
    return [
      `规矩《${preset.name}》${old ? '已更新，文件里没写明的开关照旧' : '已存好'}：共 ${preset.blocks.length} 段。`, `开着：${switches(preset.blocks.filter((item) => item.on).map((item) => item.title))}\n关着：${switches(preset.blocks.filter((item) => !item.on).map((item) => item.title))}`,
      ...read.notes, active ? '现在用的就是这一套。' : '还没有启用。玩家可以在面板的「规矩」里选用，也可以带 use: true 再调用一次。',
    ].join('\n\n');
  });

  if (kind === 'persona') return told(() => {
    const people = /^\s*\{/.test(text) ? readPersonas(text).people : [{ name, note: '', text: text.trim() }];
    if (people.some((item) => !item.name)) throw new Refusal('请用 name 写明角色的名字');
    const known = engine.library.personas();
    for (const item of people) { const old = known.find((other) => other.name === item.name && other.note === item.note); engine.library.savePersona({ ...(old ?? newPersona()), name: item.name, note: item.note, text: item.text || old?.text || '' }); }
    return `已存进「身份」：${people.map((item) => item.name).join('、')}。玩家在面板里点一下就能换上；头像在那里上传。`;
  });

  const { id, report } = engine.importStory({ packId: cardFor(engine, text, input.pack_id), text, ...(name ? { title: name } : {}) });
  const { tidy, memory } = report;
  const gone = tidy.marks.filter((item) => item.lot !== 'keep');
  return [
    `旧档已迁成新故事《${titleOf(engine.story(id).db.meta())}》（${id}）：${report.turns} 幕${report.branches ? `，另有 ${report.branches} 条岔路` : ''}。原文件没有动。`,
    `正文一字未改，只拆掉旧环境留下的标签、思考稿和小结：${wan(tidy.before)} → ${wan(tidy.after)}${gone.length ? `（${gone.map((item) => item.label).join('、')}）` : ''}。`,
    `往事已记下 ${Object.entries(memory.counts).map(([key, count]) => `${kindLabel(key as MemoryKind)} ${count}`).join('、') || '0 条'}${memory.sources.length ? `，来自${memory.sources.map((item) => item.name).join('、')}` : ''}。`,
    ...report.notes, brief(engine, engine.story(id), null, report),
  ].join('\n\n');
}

// -- Reading an old log through ----------------------------------------------------------------------

export interface Reading { story?: string; way?: DigestWay; part?: number; memory?: unknown; marks?: TidyWishes }

export async function readThrough(engine: ParadiseEngine, input: Reading): Promise<string> {
  const story = input.story ? engine.story(input.story) : engine.current();
  if (!story.db.meta().cfg.imported) throw new Refusal('这段故事不是从旧档迁来的，没有要整理的往事');
  // A story that came in before texts were gone over gets that first; reading shells and drafts would be a waste.
  const { report, wishes } = engine.importOf(story);
  const judged = input.marks && Object.keys(input.marks).length ? input.marks : null;
  const now = !report || judged ? await engine.tidyStory(story, { ...wishes, ...judged }) : report;
  // Naming the way again is not asking to start over: what has been handed in stays handed in.
  if (input.way && digestOf(story)?.way !== input.way) engine.planDigest(story, input.way);
  const plan = digestOf(story);
  if (input.part === undefined || !plan) return brief(engine, story, plan, now);
  const { part } = input;
  const total = plan.sittings.length + 1;
  if (part < 1 || part > total) throw new Refusal(`一共 ${total} 段，没有第 ${part} 段`);
  const rest = (sittings: Digest['sittings']) => sittings.flatMap((item, index) => (item.done || index === part - 1 ? [] : [index + 1]));
  if (part === total && rest(plan.sittings).length) throw new Refusal(`收尾要等前面都读完，还差第 ${spans(rest(plan.sittings))} 段`);
  const { user } = castOf(story, engine.packOf(story).pack);
  if (input.memory === undefined || input.memory === null || input.memory === '') return told(() => sittingText(story, plan, part, user));
  return story.exclusive(async () => told(() => {
    const { kinds, notes, bare } = takeSitting(story, digestOf(story)!, part, input.memory, user);
    const left = rest(digestOf(story)!.sittings);
    const counted = Object.entries(kinds).map(([kind, count]) => `${kindLabel(kind as MemoryKind)} ${count}`).join('、');
    return [
      `第 ${part}/${total} 段已记下${counted ? `：${counted}` : ''}。`,
      ...(notes.length ? [`留意：\n${notes.map((item) => `- ${item}`).join('\n')}`] : []), ...(bare.length ? [`${bare.map((item) => `@${item}`).join('、')} 没有留下记录。确实有事可记的话，把整段连同补上的再交一次。`] : []),
      part === total ? '旧档整理完毕。对玩家只回一句「往事都记好了」。' : left.length ? `还剩 ${left.length} 段。接着读第 ${left.find((item) => item > part) ?? left[0]} 段；只负责其中几段的话，做完自己的就好。` : `各段都读过了，最后做收尾：rp_digest({ story: "${story.id}", part: ${total} })。`,
    ].join('\n\n');
  }));
}

const LOTS = 'keep（原样留在正文）、bare（去掉记号、留下字）、aside（放到这一幕旁边）、recap（是前情小结，记进记忆）、drop（不要）';
const doubt = (story: Story, marks: TidyMark[]) => (marks.length ? [`有 ${marks.length} 种记号，程序拿不准该不该留在正文里。看过样本再定，用 rp_digest({ story: "${story.id}", marks: { "记号": "归处" } }) 改判。归处：${LOTS}。\n${marks.map((item) => `- ${item.key}（现在 ${item.lot}，${item.count} 处）：${item.sample}`).join('\n')}`] : []);

function brief(engine: ParadiseEngine, story: Story, plan: Digest | null, report: ImportReport): string {
  const title = titleOf(story.db.meta());
  const doubts = plan?.sittings.some((item) => item.done) ? [] : doubt(story, report.tidy.marks.filter((item) => !item.sure));
  if (!plan) {
    const { whole, notes } = digestSizes(story);
    return [
      `现在就能在面板里接着玩。想让往事更完整，可以把旧剧情读一遍${notes.chars ? '，读法由玩家选；玩家已经说过要整理就直接选 whole' : '，要不要读由玩家定'}：`,
      [`- whole：通读全文，约 ${wan(whole.chars)}，分 ${whole.total} 段。人物、关系、秘密、线索记得最全，会用掉较多额度。`, ...(notes.chars ? [`- notes：只读旧档自己留下的小结，约 ${wan(notes.chars)}，分 ${notes.total} 段，很快。`] : [])].join('\n'),
      ...doubts, `定下后调用 rp_digest({ story: "${story.id}", way: "whole" })。`,
    ].join('\n\n');
  }
  const total = plan.sittings.length + 1;
  const left = plan.sittings.flatMap((item, index) => (item.done ? [] : [index + 1]));
  if (!left.length && plan.closed) return `《${title}》的旧档已经整理完毕，共 ${total} 段。`;
  const helpers = left.length > 3 && engine.abilities(story, engine.packOf(story).pack).delegate !== 'off';
  return [
    `《${title}》旧档整理：共 ${total} 段，已读 ${total - 1 - left.length} 段，${left.length ? `还剩第 ${spans(left)} 段，最后是收尾第 ${total} 段` : '只差收尾'}。`, ...doubts,
    `一次一段：rp_digest({ story: "${story.id}", part: ${left[0] ?? total} }) 取来读完，按里面的写法带 memory 交回，再取下一段。${left.length ? '收尾要等前面都交齐。' : ''}`,
    ...(helpers ? [`能用子代理时，把剩下各段分给几个子代理同时读，一人几段，各段互不依赖。这样交代：「调用 rp_digest({ story: "${story.id}", part: N }) 取第 N 段，读完按返回的写法带 memory 交回，再做下一段。只用这个工具，不必回报剧情。」收尾由你自己做。`] : []),
    '中途停下也没有关系，交回的都已经记好，下次从剩下的接着读。剧情内容不写进主对话，对玩家只说读到第几段。',
  ].join('\n\n');
}
