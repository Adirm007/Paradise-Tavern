/** Everything that changes a volume: opening it, judging a scene, turning it round, putting it away and taking it back. */
import type { At } from '../../core/mods';
import { Refusal } from '../../core/refusal';
import { Book, type Person, type Step, type Volume, type Work } from './book';
import { BRIEF_CHARS, cleanBrief, defuse, nameUser, removeLeaks, tidy, whole } from './clean';
import { phasesIn, readPlan, type Finished, type Plan } from './draft';
import { apply, BEGIN, roughArchive, type Archive, type Judgement } from './keep';
import { BRIDGE } from './words';

export interface Ways { keeper: 'apart' | 'landing'; keeperModel: string; model: string; briefEvery: number; patrolEvery: number; people: 'auto' | 'ask' | 'none'; autoArchive: boolean; rest: number }
export const DEFAULTS = { keeper: 'apart', keeperModel: 'flash', model: '', briefEvery: 1, patrolEvery: 1, people: 'auto', autoArchive: false, rest: 2, mask: true };
export const waysOf = ({ settings }: At): Ways => ({
  keeper: settings.keeper === 'landing' ? 'landing' : 'apart', keeperModel: String(settings.keeperModel), model: String(settings.model), briefEvery: whole(settings.briefEvery, 1, 20, 1), patrolEvery: whole(settings.patrolEvery, 1, 20, 1),
  people: settings.people === 'ask' || settings.people === 'none' ? settings.people : 'auto', autoArchive: settings.autoArchive === true, rest: whole(settings.rest, 0, 20, 2),
});

export interface Paused { by: 'user' | 'failures'; why: string; at: number }
export const pausedIn = (at: At): Paused | null => at.story.db.pref<Paused>('director:paused') ?? null;
export const bookAt = (at: At, head = at.head): Book => new Book(at.story, head);
/** Where things stand by now, for something that was asked about an earlier scene: the end of the branch that scene is still part of. */
export const tipOf = (at: At, scene = at.head): number => { const { head } = at.story; return head !== scene && bookAt(at, head).holds(scene) ? head : scene; };
const live = (volume: Volume | null): Volume => { if (!volume) throw new Refusal('眼下没有在执导的卷'); return volume; };

/** How many judgements in a row may go missing before the director stops and says so. */
const PATIENCE = 3;
/** A judgement that was asked for and did not come, or could not be read. */
export function missed(at: At, why: string): void {
  const { db } = at.story;
  const count = (db.pref<number>('director:misses') ?? 0) + 1;
  db.setPref('director:misses', count < PATIENCE ? count : null);
  if (count >= PATIENCE) db.setPref('director:paused', { by: 'failures', why, at: Date.now() } satisfies Paused);
  at.touch();
}

// -- The people a volume brings in ----------------------------------------------------------------

/** Lets an entry of the world book hold or rest. Nothing is thrown away: whoever has been met may be needed again. */
export function movePerson(at: At, book: Book, person: Person, state: Person['state'], born: number): void {
  const { story } = at;
  let { uid } = person;
  if (state === 'in' && !uid) {
    uid = Math.max(900_000, Number(story.db.one('SELECT COALESCE(MAX(uid), 0) + 1 AS n FROM lore_edits')!.n), ...at.pack.lore.map((record) => record.uid + 1));
    story.addLoreEdit(born, uid, { added: true, title: person.name, content: person.body, keys: person.keys, enabled: true, constant: false }, 'director');
  } else if (uid) story.addLoreEdit(born, uid, { enabled: state === 'in' }, 'director');
  book.addPerson({ ...person, uid, state }, born);
  story.db.touch();
}
function bringIn(at: At, book: Book, volume: number, { plan, entries, outline }: Pick<Finished, 'plan' | 'entries' | 'outline'>, born: number): void {
  const { people } = waysOf(at);
  if (people === 'none') return;
  const known = new Set([...at.pack.lore.map((record) => record.title), ...at.story.loreEdits(at.head).map((item) => String(item.patch.title ?? ''))]);
  const met = book.people();
  for (const { name, kind, line, keys } of plan.people) {
    // Somebody an earlier volume brought along is not made a second time.
    const old = met.find((item) => item.name === name && item.uid);
    if (old) { if (old.state === 'out' && people === 'auto') movePerson(at, book, { ...old, volume, kind }, 'in', born); continue; }
    if (known.has(name) || met.some((item) => item.volume === volume && item.name === name)) continue;
    const written = entries.get(name) ?? line;
    const body = tidy(removeLeaks(defuse(nameUser(written, at.cast.user)), outline).text);
    if (body) movePerson(at, book, { volume, name, kind, uid: 0, keys: [...new Set([name, ...keys])], body, state: 'asked' }, people === 'auto' ? 'in' : 'asked', born);
  }
}
/** Those who were only there for one volume rest once it is over, and are back when it is taken up again. */
const settleExtras = (at: At, book: Book, volume: number, from: Person['state'], to: Person['state'], born: number): void => { for (const person of book.people(volume)) if (person.kind === 'extra' && person.state === from) movePerson(at, book, person, to, born); };

// -- Plans ----------------------------------------------------------------------------------------

const textOf = (at: At, outline: string): string => defuse(nameUser(tidy(outline), at.cast.user));

/** The first scenes of a volume may already have been told by the time its plan is ready; they are looked at next. */
function goOn(at: At): void { at.touch(); if (at.story.head !== at.head) at.ring(); }

export function openVolume(at: At, work: Work, done: Finished): number {
  const book = bookAt(at);
  if (book.volume()) throw new Refusal('已经有一卷在执导');
  const volume = book.number();
  const born = book.root(at.head);
  book.addOutline({ volume, why: 'plan', body: textOf(at, done.outline), plan: done.plan, born });
  book.addStep({ volume, why: 'open', status: 'running', state: { ...BEGIN, turn: book.depth(at.head) }, brief: done.brief, seen: at.head, born });
  bringIn(at, book, volume, done, born);
  book.putWork(work.id, { state: 'done' });
  goOn(at);
  return volume;
}
/** What has happened stays, whoever noted it and when; what comes next starts over from here. */
export function turnRound(at: At, work: Work, done: Finished): void {
  const book = bookAt(at);
  const { step, state } = live(book.volume());
  const turn = book.depth(at.head);
  book.addOutline({ volume: step.volume, why: 'rework', body: textOf(at, done.outline), plan: done.plan, note: done.note, born: at.head });
  book.addStep({ volume: step.volume, why: 'rework', status: 'running', state: { ...state, phase: 1, patches: [], over: 0, broke: turn, turn, drift: 0, reason: done.note || work.reason }, brief: done.brief, seen: at.head, born: at.head });
  bringIn(at, book, step.volume, done, at.head);
  book.putWork(work.id, { state: 'done' });
  goOn(at);
}
/** Back to the outline before the last rework, from the present scene on. */
export function undoRework(at: At): void {
  const book = bookAt(at);
  const { step, outline, state } = live(book.volume());
  const turned = outline.why === 'rework' ? book.step(step.volume, 0, 'rework') : null;
  const before = turned && book.outline(step.volume, outline.id);
  const was = turned && book.step(step.volume, turned.id);
  if (!before || !was) throw new Refusal('没有可以撤回的重写');
  const turn = book.depth(at.head);
  // The judgement that called for the rework left only a line to bridge the gap; the brief before it is the last real one.
  const brief = (was.state.drift === 2 ? book.step(step.volume, was.id) : was)?.brief ?? was.brief;
  book.addOutline({ volume: step.volume, why: 'undo', body: before.body, plan: before.plan, note: before.note, born: at.head });
  book.addStep({ volume: step.volume, why: 'undo', status: 'running', state: { ...was.state, facts: [...new Set([...was.state.facts, ...state.facts])], broke: turn, turn, drift: 0, over: 0 }, brief, seen: step.seen, born: at.head });
  at.touch();
}
/** The player's own wording. It hangs where the volume hangs, so another version of the last scene keeps it. */
export function saveOutline(at: At, given: string): void {
  const book = bookAt(at);
  const { step, outline } = live(book.volume());
  const body = textOf(at, given);
  if (body.length < 120 || !phasesIn(body).length) throw new Refusal('大纲太短，或者找不到「#### Phase N：阶段名」这样的阶段标题，没有存');
  if (body === outline.body) return;
  const plan: Plan = { ...readPlan(null, body), people: outline.plan.people };
  book.addOutline({ volume: step.volume, why: 'edit', body, plan: { ...plan, title: plan.title || outline.plan.title }, note: outline.note, born: book.root(at.head) });
  at.touch();
}
const stepOn = (at: At, book: Book, step: Step, patch: Partial<Step> & Pick<Step, 'why'>, born = at.head): void => { book.addStep({ ...step, ...patch, born }); at.touch(); };
export function saveBrief(at: At, given: string): void {
  const book = bookAt(at);
  const { step } = live(book.volume());
  const brief = cleanBrief(given, at.cast.user, BRIEF_CHARS);
  if (!brief) throw new Refusal('简报是空的，没有存');
  if (brief !== step.brief) stepOn(at, book, step, { why: 'brief', brief });
}
export function setPhase(at: At, phase: number): void {
  const book = bookAt(at);
  const { step, state, outline } = live(book.volume());
  const next = whole(phase, 1, Math.max(1, outline.plan.phases.length), state.phase);
  if (next !== state.phase) stepOn(at, book, step, { why: 'phase', state: { ...state, phase: next, over: 0 } });
}

// -- Judgements -----------------------------------------------------------------------------------

export interface Ruling { drift: 0 | 1 | 2; cooled: boolean; over: boolean; volume: Volume }
/** Files a judgement with the scene it is about, and sets going what follows from it. Nothing, when the volume is no longer told or somebody else was faster. */
export function file(at: At, scene: number, tip: number, said: Judgement, asked = false): Ruling | null {
  const book = bookAt(at, tip);
  const volume = book.volume();
  if (!volume || volume.step.status !== 'running' || (!asked && !book.unread(volume.step).includes(scene))) return null;
  const { step } = volume;
  const ways = waysOf(at);
  const turn = book.depth(scene);
  const { state, drift, cooled, over } = apply(volume.state, said, volume.outline.plan, { turn, rest: ways.rest, asked });
  // What the player has written for the next scene stays, whoever else has an idea about it.
  const own = step.why === 'brief' && step.born === tip;
  const brief = own ? step.brief : cleanBrief(said.brief, at.cast.user) || (drift === 2 ? BRIDGE : step.brief);
  // Something else may have been decided at a later scene since; a row at the older one would be read as older.
  const born = book.depth(step.born) > turn ? tip : scene;
  book.addStep({ volume: step.volume, why: 'verdict', status: over ? 'landed' : 'running', state, brief, seen: scene, born });
  at.story.db.setPref('director:misses', null);
  for (const check of book.open('check')) book.putWork(check.id, { state: 'done' });
  if (drift === 2 && !book.open('rework').length) { book.addWork('rework', born, { volume: step.volume, reason: said.reason }); at.ring(); }
  if (over && ways.autoArchive) finish(at, tip);
  at.touch();
  return { drift, cooled, over, volume: book.volume() ?? volume };
}

// -- The end of a volume --------------------------------------------------------------------------

/** Put away at once with what was noted along the way; whoever is there writes it up properly afterwards. */
export function finish(at: At, head = at.head): void {
  const book = bookAt(at, head);
  const { step, outline, state } = live(book.volume());
  book.addStep({ ...step, why: 'finish', status: 'finished', born: head });
  book.addArchive(step.volume, roughArchive(outline.plan, state), true, head);
  settleExtras(at, book, step.volume, 'in', 'out', head);
  for (const work of book.open()) if (work.kind === 'rework' || work.kind === 'check') book.putWork(work.id, { state: 'dropped' });
  if (at.staffed) { book.addWork('archive', head, { volume: step.volume }); at.ring(); }
  at.touch();
}
export function writeUp(at: At, volume: number): void { const book = bookAt(at); if (!book.filed().some((item) => item.volume === volume)) throw new Refusal('没有这一卷的档案'); book.addWork('archive', at.head, { volume }); at.ring(); at.touch(); }
export function fileArchive(at: At, work: Work, archive: Archive): void { const book = bookAt(at); book.addArchive(work.volume, { ...archive, title: archive.title || (book.filed().find((item) => item.volume === work.volume)?.title ?? '') }, false, at.head); book.putWork(work.id, { state: 'done' }); at.touch(); }

export function carryOn(at: At): void { const book = bookAt(at); const { step, state } = live(book.volume()); if (step.status === 'landed') stepOn(at, book, step, { why: 'go on', status: 'running', state: { ...state, over: 0 } }); }
export function drop(at: At): void {
  const book = bookAt(at);
  const { step } = live(book.volume());
  const born = book.root(at.head);
  settleExtras(at, book, step.volume, 'in', 'out', born);
  for (const work of book.open()) if (work.kind === 'rework' || work.kind === 'check') book.putWork(work.id, { state: 'dropped' });
  stepOn(at, book, step, { why: 'drop', status: 'dropped' }, born);
}
/** The volume that was put away or given up last, as long as nothing else is being told. */
export const lastOver = (book: Book): Step | null => { const step = book.step(); return step && (step.status === 'finished' || step.status === 'dropped') ? step : null; };
export function restore(at: At): void {
  const book = bookAt(at);
  const step = lastOver(book);
  if (!step) throw new Refusal('没有可以取回的卷');
  for (const work of book.open('archive')) if (work.volume === step.volume) book.putWork(work.id, { state: 'dropped' });
  settleExtras(at, book, step.volume, 'out', 'in', at.head);
  stepOn(at, book, step, { why: 'restore', status: 'running', state: { ...step.state, over: 0 } });
}
