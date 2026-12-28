/** What each agent is told and when: the writer before a scene, the planner before a volume, the keeper after a scene. Only looks. */
import { deskDoc, scenesOf, type Brief } from '../../core/backstage';
import type { Doc } from '../../core/courier';
import { describeMemory, type MemoryItem } from '../../core/memory';
import type { At } from '../../core/mods';
import { outline as printed, visibleState } from '../../core/state';
import { bookAt, pausedIn, waysOf } from './acts';
import type { Book, Kind, Volume, Work } from './book';
import { nameUser, rulesOf } from './clean';
import { overview, phaseText, started } from './draft';
import { mergeWishes, phaseName } from './keep';
import patrol from './patrol.md';
import planner from './planner.md';
import { archiveTask, block, CONTRACT, DELIVERY, KEEPER, landingContract, patchText, planTask, reworkTask, standingText, usage, whoIsWho, wishesText } from './words';

export type Role = 'planner' | 'patrol';
export const BUILT_IN: Record<Role, string> = { planner: rulesOf(planner), patrol: rulesOf(patrol) };
export const rulesIn = (at: Pick<At, 'engine'>): Partial<Record<Role, string>> => at.engine.library.pref<Partial<Record<Role, string>>>('director:rules') ?? {};
const rules = (at: At, role: Role): string => nameUser(rulesOf(rulesIn(at)[role] ?? BUILT_IN[role]), at.cast.user);
export const wishesIn = (at: At): { all: string; card: string } => ({ all: at.engine.library.pref<string>('director:wishes') ?? '', card: at.engine.library.pref<string>(`director:wishes:${at.pack.manifest.id}`) ?? '' });

export const STATE = 'mod:director:state';
export const BRIEF = 'mod:director:brief';
const KEEPING = 'doc:mod:director:keeping';
const hidden = (id: string, text: string): Doc => ({ id, title: '', text });

// -- What there is to do --------------------------------------------------------------------------

export type Duty = { kind: Exclude<Kind, 'check'>; work: Work; volume: Volume | null } | { kind: 'verdict'; work: Work | null; volume: Volume; scenes: number[] };
export function duty(at: At, book: Book = bookAt(at)): Duty | null {
  const volume = book.volume();
  const open = book.open().filter((item) => !item.trouble);
  const of = (kind: Kind) => open.find((item) => item.kind === kind);
  const archive = of('archive');
  if (archive) return { kind: 'archive', work: archive, volume: null };
  const plan = of('plan');
  if (plan && !volume) return { kind: 'plan', work: plan, volume };
  if (!volume || volume.step.status !== 'running') return null;
  const rework = of('rework');
  if (rework) return { kind: 'rework', work: rework, volume };
  if (book.open('rework').length || pausedIn(at)) return null;
  const ways = waysOf(at);
  const scenes = book.unread(volume.step);
  const check = of('check');
  return check || (ways.keeper === 'apart' && scenes.length >= ways.patrolEvery) ? { kind: 'verdict', work: check ?? null, volume, scenes: scenes.length ? scenes : [book.head] } : null;
}

// -- For the writer -------------------------------------------------------------------------------

/** The volume that is being told right now, with nothing in its way. */
export function telling(at: At, book: Book): Volume | null { const volume = book.volume(); return volume?.step.status === 'running' && !pausedIn(at) ? volume : null; }
/** Whether the writer is to judge the scene it is about to write: because the player has it so, because nobody else is there, or because the keeper has fallen behind. */
export function asksWriter(at: At, book: Book, volume: Volume): boolean {
  if (book.open('rework').length) return false;
  const { keeper, patrolEvery } = waysOf(at);
  const waiting = book.unread(volume.step).length + 1;
  return keeper === 'landing' || !at.staffed ? waiting >= patrolEvery : waiting > patrolEvery + 1;
}
export function writerDocs(at: At, asked: boolean): Doc[] {
  const { user } = at.cast;
  return [
    { id: 'doc:mod:director:usage', title: '导演简报怎么用', text: usage(user) },
    // Once told it stays told: taking it back after every scene the keeper was in time for would only be noise.
    ...(asked || at.courier.knows(KEEPING) ? [{ id: KEEPING, title: '兼做场记', text: `${rules(at, 'patrol')}\n\n---\n\n## 怎样交判定\n${landingContract(user)}` }] : []),
  ];
}
export function writerScene(at: At, book: Book, volume: Volume, asked: boolean): { text: string; docs: Doc[] } {
  const { step, state, outline, no } = volume;
  const { courier } = at;
  const docs: Doc[] = [];
  const parts: string[] = [];
  const late = book.unread(step).length > 0;
  const opened = book.step(step.volume, 0, 'open');
  const turn = book.depth(book.head) - (opened ? book.depth(opened.seen) : 0);
  if (step.brief && turn % waysOf(at).briefEvery === 0) {
    const doc = hidden(BRIEF, step.brief);
    const note = late ? '（写在上一幕落幕之前，与刚发生的事对不上的地方以正文为准）' : '';
    if (courier.knows(BRIEF, step.brief)) parts.push(late ? `导演简报：仍是上一份${note}。` : '导演简报：就是你随上一幕交的那一份，照它写。'); else { parts.push(`导演简报（第 ${no} 卷，只给你看）${note}：\n${step.brief}`); docs.push(doc); }
  }
  if (asked) {
    const id = `mod:director:phase:${outline.id}:${state.phase}`;
    const phase = phaseText(outline.body, state.phase);
    parts.push([
      `场记：这一幕写完，把判定一并交在 mods.director 里。\n- 游标：${phaseName(outline.plan, state.phase)}\n- 进度摘要：${state.progress || '（本卷刚开始）'}${state.over ? '\n- 上一幕已判定本卷达成完结条件；这一幕请确认落地之后的余韵是否已经走完。' : ''}`,
      patchText(state), ...(phase && !courier.knows(id, phase) ? [`当前阶段的大纲：\n${phase}`] : []),
    ].filter(Boolean).join('\n\n'));
    if (phase) docs.push(hidden(id, phase));
  }
  return { text: parts.join('\n\n'), docs };
}

// -- For the director's own agent -----------------------------------------------------------------

/** All matching profile sections travel through the same paginated courier. */
export function profile(at: At): string {
  return at.engine.cardAt(at.story, at.head).about.filter((item) => item.role === 'persona' || item.role === 'scenario').map((item) => `### ${item.title}\n${item.text}`).join('\n\n');
}
/** Kept as it was when the volume was planned: what the card says of itself may change with every number in the state, and would be told again each time. */
const kept = (at: At, volume: Volume | null): string => { const held = at.story.db.pref<{ volume: number; text: string }>('director:profile'); return volume && held?.volume === volume.step.volume ? held.text : profile(at); };

function standing(at: At, role: Role, volume: Volume | null, more: Doc[] = []): Doc[] {
  const { all, card } = wishesIn(at);
  return [
    deskDoc('director'), { id: `doc:mod:director:${role}`, title: role === 'planner' ? '方法论' : '场记的方法', text: rules(at, role) },
    { id: 'doc:mod:director:who', title: '人物与约定', text: whoIsWho({ user: at.cast.user, wishes: mergeWishes(all, card), persona: at.cast.persona.trim(), card: kept(at, volume) }) },
    ...(volume ? [{ id: 'doc:mod:director:outline', title: '本卷大纲（板块 C 的「后台完整实情」只有你能看）', text: volume.outline.body }] : []), ...more,
  ];
}

/** What a planner starts from. The rest it looks up: names cost little, entries a lot. */
function materials(at: At, book: Book): { text: string; docs?: Doc[] }[] {
  const { engine, story, pack, head } = at;
  const card = engine.cardAt(story, head);
  const present = story.turn(head)?.scene.present ?? [];
  const memory = story.memory.briefing(head, present);
  const said = (items: MemoryItem[]): string => items.map((item) => `- ${describeMemory(item, present)}`).join('\n');
  const always = card.always.map((item) => `### ${item.title}\n${item.text}`);
  const names = card.names.map((item) => item.title);
  const filed = book.filed();
  const ids = story.db.chain(head).slice(-3);
  return [
    { text: block('## 此刻的状态', printed(visibleState(story.state(head), pack.state.notes))) }, { text: block('## 一直成立的设定（节选，全文用 lore 查）', always.join('\n\n')) },
    { text: block(`## 世界书目录${card.names.length > names.length ? `（前 ${names.length} 条，共 ${card.names.length} 条；没列出的也查得到）` : ''}`, names.join('、')) },
    { text: block('## 记忆', [block('篇章', said(memory.arcs)), block('近来', said(memory.recent)), block('未了的线索', said(memory.quests)), ...memory.people.map((item) => block(item.name, said(item.notes))), block('在场的人之间', memory.relations.map((item) => `- ${item.from} → ${item.to}：${item.rel}${item.note ? `（${item.note}）` : ''}`).join('\n'))].filter(Boolean).join('\n\n')) },
    { text: block('## 已完结的卷', filed.map((item) => `### 第 ${item.no} 卷${item.title ? `《${item.title}》` : ''}\n${item.summary}${item.hooks.length ? `\n留下的钩子：${item.hooks.join('；')}` : ''}`).join('\n\n')) },
    { text: `## 最近几幕（一共写到第 ${book.depth(head)} 幕，更早的用 read 看）` }, ...scenesOf(at, ids),
  ].filter((item) => item.text);
}

/** Something the player said about a piece of work. Whether it has been read is known from the conversation it was said in. */
export const noteDoc = (work: Work, index: number): Doc => hidden(`mod:director:note:${work.id}:${index}`, work.notes[index]!.text);
function planning(at: At, book: Book, { work, volume }: { work: Work; volume: Volume | null }): Brief {
  const kind = work.kind === 'rework' ? 'rework' : 'plan';
  const no = volume?.no ?? book.filed().length + 1;
  const begun = started(work.slots);
  return {
    docs: standing(at, 'planner', volume, [{ id: 'doc:mod:director:delivery', title: '怎样交稿', text: DELIVERY }]),
    parts: [
      { text: volume ? reworkTask(no, !work.reason) : planTask(no) }, ...(work.reason ? [{ text: `## 为什么要重写\n${work.reason}` }] : []),
      { text: wishesText(work.notes.map((item) => item.text)), docs: work.notes.map((_item, index) => noteDoc(work, index)) },
      ...(begun ? [{ text: `## 草稿里已经有的\n${overview(work.slots, kind)}\n接着没写完的往下写，写好的不用重写；原文用 op "view" 看。` }] : []),
      ...(volume ? [{ text: standingText(volume.outline.plan, volume.state) }] : []), ...materials(at, book),
    ].filter((item) => item.text),
    hand: 'op "hand"，text 写各段稿子（写法见「怎样交稿」）', about: `work ${work.id}`,
  };
}

/** How many scenes a keeper who has fallen behind still reads in full. */
const CATCH_UP = 5;
function keeping(at: At, book: Book, { volume, scenes, work }: { volume: Volume; scenes: number[]; work: Work | null }): Brief {
  const { courier } = at;
  const { step, outline, state } = volume;
  const last = scenes.slice(-CATCH_UP);
  const where = standingText(outline.plan, state);
  const chain = at.story.db.chain(book.head);
  const prior = at.story.turn(chain[chain.indexOf(last[0]!) - 1] ?? 0);
  return {
    docs: standing(at, 'patrol', volume, [{ id: 'doc:mod:director:contract', title: '怎样交判定', text: `${KEEPER}\n\n${CONTRACT}` }]),
    parts: [
      { text: `## 这次要做的：看${last.length > 1 ? `最新的 ${last.length} 幕` : '最新一幕'}，给出判定与下一幕的简报${scenes.length > last.length ? `\n（更早还有 ${scenes.length - last.length} 幕没有看过，要紧时用 read 看）` : ''}` },
      ...(work?.notes.length ? [{ text: wishesText(work.notes.map((item) => item.text)) }] : []),
      // Its own judgements it remembers; what somebody else has changed since is told again.
      ...(courier.knows(STATE, where) ? [] : [{ text: where, docs: [hidden(STATE, where)] }]), ...(!step.brief || courier.knows(BRIEF, step.brief) ? [] : [{ text: `## 上一份导演简报（主笔这一幕看到的就是它）\n${step.brief}`, docs: [hidden(BRIEF, step.brief)] }]),
      ...(prior && !courier.knows(`turn:${prior.id}`) ? [{ text: `### 第 ${prior.depth} 幕（已经看过，只留个尾巴）\n…${prior.prose.slice(-900)}` }] : []), ...scenesOf(at, last),
    ],
    hand: 'op "verdict"，text 写判定与简报（写法见「怎样交判定」）', about: `verdict ${work?.id ?? 0}`,
  };
}

function putAway(at: At, book: Book, work: Work): Brief | null {
  const step = book.step(work.volume);
  const outline = book.outline(work.volume);
  const filed = book.filed().find((item) => item.volume === work.volume);
  if (!step || !outline || !filed) return null;
  const volume: Volume = { no: filed.no, step, outline, state: step.state };
  const where = standingText(outline.plan, step.state);
  return {
    docs: [deskDoc('director'), ...standing(at, 'patrol', volume).filter((item) => item.id.endsWith(':who') || item.id.endsWith(':outline'))],
    parts: [
      { text: archiveTask(filed.no, outline.plan.title, book.people(work.volume).filter((item) => item.uid).map((item) => item.name)) }, ...(at.courier.knows(STATE, where) ? [] : [{ text: where, docs: [hidden(STATE, where)] }]),
      { text: '## 收尾的几幕' }, ...scenesOf(at, at.story.db.chain(at.head).filter((id) => book.depth(id) <= book.depth(step.seen)).slice(-4)),
    ],
    hand: 'op "hand"，text 只写那个 JSON 对象', about: `work ${work.id}`,
  };
}

export function briefFor(at: At): Brief | null {
  const book = bookAt(at);
  const job = duty(at, book);
  if (!job) return null;
  if (job.kind === 'archive') return putAway(at, book, job.work);
  return job.kind === 'verdict' ? keeping(at, book, job) : planning(at, book, job);
}
