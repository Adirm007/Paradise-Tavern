/**
 * The director, taken over from the author's own `reader-II`: it plans a volume ahead, lays a brief before every scene, watches where the story really goes,
 * and turns the plan round when the story has left it. The player's story always goes first; the plan is what bends.
 */
import { createHash } from 'node:crypto';
import { DIRECTOR, Perspective, perceived } from '../../core/perspective';
import type { Brief, Told } from '../../core/backstage';
import type { At, Mod, ModCall } from '../../core/mods';
import { Refusal } from '../../core/refusal';
import { bookAt, carryOn, DEFAULTS, drop, file, fileArchive, finish, lastOver, missed, movePerson, openVolume, pausedIn, restore, saveBrief, saveOutline, setPhase, tipOf, turnRound, undoRework, waysOf, writeUp } from './acts';
import { TABLES, type Book, type Kind, type Work } from './book';
import { isDict, rulesOf } from './clean';
import { edit, judge, overview, sayVerdict, shapeOf, slotNamed, slotsOf, slotTitle, started, write, type Finished } from './draft';
import { DRIFTS, phaseName, readArchive, readJudgement } from './keep';
import { asksWriter, BRIEF, briefFor, BUILT_IN, duty, noteDoc, profile, rulesIn, STATE, telling, wishesIn, writerDocs, writerScene, type Role } from './tell';
import type { DirectorBook, DirectorView, RulesView, WorkView } from './view';
import { aside, standingText } from './words';

// Retry history belongs to one unchanged submission. Older numeric totals have no such identity.
function repeated(at: At, key: string, value: unknown): number {
  const { db } = at.story;
  const mark = createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const last = db.pref<{ mark: string; count: number }>(key);
  const count = last?.mark === mark ? last.count + 1 : 1;
  db.setPref(key, { mark, count });
  return count;
}
const drafting = (work: Work): 'plan' | 'rework' => (work.kind === 'rework' ? 'rework' : 'plan');
const entries = (at: At): boolean => waysOf(at).people !== 'none';

// -- What the agents hand in ----------------------------------------------------------------------

/** A judgement from the keeper, who has a conversation of its own. */
function judged(at: At, call: ModCall, asked: boolean): Told {
  if (call.op !== 'verdict') throw new Refusal('这次只要判定：op "verdict"，text 写判定与简报');
  const { db } = at.story;
  const said = readJudgement(call.text);
  if (!said.value) {
    const bad = repeated(at, 'director:bad', [at.head, at.about, said.error, call.text?.trim()]);
    if (bad < 3) return { text: `判定没有收：${said.error}。照「怎样交判定」重写一份。` };
    db.setPref('director:bad', null);
    missed(at, `场记交来的判定读不懂：${said.error}`);
    return { text: '先到这里，这几幕留给下一次。', done: true };
  }
  db.setPref('director:bad', null);
  const ruling = file(at, at.head, tipOf(at), said.value, asked);
  if (!ruling) return { text: '这几幕已经有判定了，或者这一卷已经不在执导，不用再判。', done: true };
  const { volume: { outline, state, step }, drift, cooled, over } = ruling;
  // It wrote all this itself: next time only what somebody else has changed is told.
  at.courier.mark([{ id: STATE, title: '', text: standingText(outline.plan, state) }, { id: BRIEF, title: '', text: step.brief }]);
  return { text: `记下了：${phaseName(outline.plan, state.phase)}，${DRIFTS[drift]}${cooled ? '（不久前才重写过后续，这次先按绕道接住）' : ''}${over ? '，这一卷落幕了' : ''}。`, done: true };
}

/** The work as it stands, with every word of the player's that has reached this conversation counted as heard. */
function heard(at: At, work: Work): Work {
  const notes = work.notes.map((item, index) => (item.told || !at.courier.knows(noteDoc(work, index).id) ? item : { ...item, told: true }));
  if (notes.some((item, index) => item !== work.notes[index])) bookAt(at).putWork(work.id, { notes });
  return { ...work, notes };
}

/** A draft that will do becomes the volume, or what is left of it. */
function settle(at: At, work: Work, done: Finished): void {
  if (work.kind === 'rework') { turnRound(at, work, done); return; }
  const volume = openVolume(at, work, done);
  at.story.db.setPref('director:profile', { volume, text: profile(at) });
}

function drafted(at: At, call: ModCall, given: Work): Told {
  const book = bookAt(at);
  const work = heard(at, given);
  const kind = drafting(work);
  const text = call.text ?? '';
  const check = (slots = work.slots) => judge(slots, kind, at.cast.user, entries(at));
  if (call.op === 'view') {
    const id = slotNamed(text, kind);
    if (!id) throw new Refusal(`草稿里只有这几段：${slotsOf(kind).join('、')}`);
    return { text: work.slots[id] ? `<${id}>\n${work.slots[id].text}\n</${id}>` : `${id} 还没写。` };
  }
  if (call.op === 'check') { const verdict = check(); return { text: verdict.hard.length || verdict.soft.length ? sayVerdict(verdict) : `可以交了。${sayVerdict(verdict)}` }; }
  if (call.op === 'draft' || call.op === 'append' || call.op === 'edit') {
    const out = call.op === 'edit' ? edit(work.slots, text, kind) : write(work.slots, text, kind, call.op === 'append' ? 'append' : 'replace');
    if (out.error) return { text: out.error };
    book.putWork(work.id, { slots: out.draft });
    at.touch();
    return { text: `存好了。草稿现在是：\n${overview(out.draft, kind)}` };
  }
  if (call.op !== 'hand') throw new Refusal('写稿用 draft、append、edit、view、check，交稿用 hand');
  let { slots } = work;
  if (/<\/?[a-z_]+\s*>/i.test(text) || !started(slots)) {
    const out = write(slots, text, kind);
    if (out.error) return { text: out.error };
    slots = out.draft;
    book.putWork(work.id, { slots });
    at.touch();
  }
  // The player has said something the draft knows nothing of yet; it goes along with this answer.
  if (work.notes.some((item) => !item.told)) return { text: '先别交，玩家刚刚插了一句话。' };
  const verdict = check(slots);
  if (verdict.finished && !verdict.soft.length) {
    at.story.db.setPref('director:stall', null);
    settle(at, work, verdict.finished);
    return { text: work.kind === 'rework' ? '后续换上新的大纲了。' : '大纲定稿，这一卷开始执导。', done: true };
  }
  // Slot timestamps change even when exactly the same draft is handed back.
  const issues = [...verdict.hard, ...verdict.soft];
  const content = slotsOf(kind).map((id) => [id, slots[id]?.text.trim(), !!slots[id]?.partial]);
  if (repeated(at, 'director:stall', [work.id, content, issues]) >= 4) {
    book.putWork(work.id, { trouble: issues.join('；') });
    at.story.db.setPref('director:stall', null);
    at.touch();
    return { text: '先停在这里，玩家会来看这份草稿。', done: true };
  }
  at.touch();
  return { text: `还不能收。\n${sayVerdict(verdict)}\n改好再 hand，没有问题的段落不用重写。` };
}

function putAway(at: At, call: ModCall, work: Work): Told {
  const { value, error } = readArchive(call.text ?? '');
  if (value) { fileArchive(at, work, value); return { text: '档案收好了。', done: true }; }
  return { text: `档案没有收：${error}。只写那个 JSON 对象再交一次。` };
}

/** The writer hands in late what should have come with the scene. */
function late(at: At, call: ModCall): string {
  if (call.op !== 'verdict') throw new Refusal('这里只收补交的判定：op "verdict"，text 写判定');
  const { value, error } = readJudgement(call.text);
  if (!value) throw new Refusal(`判定没有收：${error}`);
  return file(at, at.head, at.head, value) ? '补上了。' : '这一幕已经有判定了，或者眼下没有在执导的卷。';
}

// -- What the panel asks --------------------------------------------------------------------------

type Ask = { text: string; name: string; state: string; volume: number; id: number };
const askOf = (input: unknown): Ask => { const from = isDict(input) ? input : {}; return { text: String(from.text ?? '').trim(), name: String(from.name ?? ''), state: String(from.state ?? ''), volume: Number(from.volume ?? 0), id: Number(from.id ?? 0) }; };
const works = (book: Book, ...kinds: Kind[]): Work | undefined => book.open().find((item) => kinds.includes(item.kind));

function look(at: At): DirectorBook {
  const book = bookAt(at);
  const volume = book.volume();
  return {
    outline: volume?.outline.body ?? '', brief: volume?.step.brief ?? '', facts: volume?.state.facts ?? [], patches: volume?.state.patches ?? [], filed: book.filed().reverse(),
    people: book.people().map(({ volume: from, name, kind, keys, body, state }) => ({ volume: from, name, kind, keys, body, state })), wishes: wishesIn(at),
  };
}
type Acts = Readonly<Record<string, (at: At, input: Ask) => unknown>>;
/** What the panel only looks at. */
const LOOKS: Acts = {
  look,
  draft: (at, { id }) => { const work = bookAt(at).work(id); return work ? Object.fromEntries(slotsOf(drafting(work)).flatMap((slot) => (work.slots[slot] ? [[slot, work.slots[slot].text]] : []))) : {}; },
};
const ACTS: Acts = {
  open: (at, { text }) => {
    const book = bookAt(at);
    if (!at.head) throw new Refusal('故事还没有开场');
    if (book.volume()) throw new Refusal('已经有一卷在执导，先归档或放弃它');
    if (works(book, 'plan')) throw new Refusal('已经在编纲了');
    book.addWork('plan', at.head, { notes: [text] });
  },
  /** Said while a plan is being written; it reaches whoever writes it with the next answer they get. */
  say: (at, { text }) => {
    const work = works(bookAt(at), 'plan', 'rework');
    if (!work) throw new Refusal('眼下没有在写的大纲');
    if (!text) throw new Refusal('要说什么？');
    at.story.db.setPref('director:stall', null);
    bookAt(at).putWork(work.id, { notes: [...work.notes, { text, told: false }], trouble: '' });
  },
  rework: (at, { text }) => {
    const book = bookAt(at);
    const volume = book.volume();
    if (volume?.step.status !== 'running') throw new Refusal('眼下没有在执导的卷');
    if (works(book, 'rework')) throw new Refusal('已经在重写后续了');
    book.addWork('rework', at.head, { volume: volume.step.volume, notes: [text] });
  },
  check: (at, { text }) => {
    const book = bookAt(at);
    if (book.volume()?.step.status !== 'running') throw new Refusal('眼下没有在执导的卷');
    book.addWork('check', at.head, { notes: [text] });
  },
  /** Goes on with something that had stopped. */
  again: (at) => { const work = bookAt(at).open().find((item) => item.trouble); if (work) bookAt(at).putWork(work.id, { trouble: '' }); },
  use: (at, { id }) => {
    const work = bookAt(at).work(id);
    if (!work || work.state !== 'open') throw new Refusal('这份草稿已经不在了');
    const { finished, hard } = judge(work.slots, drafting(work), at.cast.user, entries(at));
    if (!finished) throw new Refusal(`这份草稿还不能用：${hard.join('；')}`);
    settle(at, work, finished);
  },
  discard: (at, { id }) => { bookAt(at).putWork(id, { state: 'dropped' }); },
  outline: (at, { text }) => saveOutline(at, text), brief: (at, { text }) => saveBrief(at, text), phase: (at, { id }) => setPhase(at, id), undo: undoRework, finish: (at) => finish(at), 'go on': carryOn, drop, restore, 'write up': (at, { volume }) => writeUp(at, volume),
  pause: (at) => { at.story.db.setPref('director:paused', { by: 'user', why: '', at: Date.now() }); },
  resume: (at) => { at.story.db.setPref('director:paused', null); at.story.db.setPref('director:misses', null); },
  person: (at, { volume, name, state }) => {
    const book = bookAt(at);
    const person = book.people(volume).find((item) => item.name === name);
    if (!person || !(state === 'in' || state === 'out' || state === 'declined')) throw new Refusal('没有这个人');
    if (person.state !== state) movePerson(at, book, person, state, at.head);
  },
  wishes: (at, { name, text }) => at.engine.library.setPref(name === 'all' ? 'director:wishes' : `director:wishes:${at.pack.manifest.id}`, text || null),
};

function viewOf(at: At): DirectorView {
  const book = bookAt(at);
  const volume = book.volume();
  const last = volume ? null : lastOver(book);
  const paused = pausedIn(at);
  const outline = last && book.outline(last.volume);
  const filed = book.filed();
  return {
    volume: volume && {
      id: volume.step.volume, no: volume.no, title: volume.outline.plan.title, status: volume.step.status === 'landed' ? 'landed' : 'running', phase: volume.state.phase, phases: volume.outline.plan.phases.map((item) => item.title), progress: volume.state.progress, drift: volume.state.drift, reason: volume.state.reason,
      behind: book.unread(volume.step).length, keeper: asksWriter(at, book, volume) || waysOf(at).keeper === 'landing' || !at.staffed ? 'writer' : 'apart', turned: volume.outline.why === 'rework', note: volume.outline.note, mark: `${volume.outline.id}.${volume.step.id}`,
    },
    works: book.open().map((work): WorkView => {
      const kind = drafting(work);
      const slots = slotsOf(kind).flatMap((id) => { const slot = work.slots[id]; return slot ? [{ id, title: slotTitle(id), chars: slot.text.length, partial: Boolean(slot.partial), shape: id === 'volume_outline' ? shapeOf(slot.text) : '' }] : []; });
      return { id: work.id, kind: work.kind, reason: work.reason, notes: work.notes, slots, trouble: work.trouble, usable: slots.length > 0 && Boolean(judge(work.slots, kind, at.cast.user, false).finished), at: work.at };
    }),
    paused: paused && { by: paused.by, why: paused.why }, filed: filed.length, asked: volume ? book.people(volume.step.volume).filter((item) => item.state === 'asked').length : 0, last: last && { no: filed.find((item) => item.volume === last.volume)?.no ?? filed.length + 1, title: outline?.plan.title ?? '', dropped: last.status === 'dropped' },
  };
}

// -- The plugin -----------------------------------------------------------------------------------

/** Bind the original planner/keeper templates to the director's own view. This also
 * covers the previous-scene tail, which is read separately from scenesOf. */
function directorBrief(at: At): Brief | null {
  const pov = new Perspective(at.story, at.head, DIRECTOR);
  const reads = new Set<string>(['beliefs']);
  const scoped: At['story'] = Object.create(at.story);
  const memory: At['story']['memory'] = Object.create(at.story.memory);
  memory.briefing = (head, present) => {
    const book = at.story.memory.briefing(head, present, DIRECTOR);
    reads.add('relations');
    for (const m of [...book.pinned, ...book.arcs, ...book.recent, ...book.quests, ...book.people.flatMap(p => p.notes)]) reads.add(`mem:${m.id}`);
    return book;
  };
  Object.defineProperty(scoped, 'memory', { value: memory });
  scoped.turn = id => {
    const turn = at.story.turn(id);
    if (!turn) return null;
    reads.add(`turn:${id}`);
    const viewed = pov.scene(id);
    return viewed ? { ...turn, action: viewed.action, prose: viewed.prose, scene: viewed.scene } : { ...turn, action: '', prose: '', scene: {}, blocks: [] };
  };
  scoped.state = head => {
    reads.add('state');
    return at.story.state(head);
  };
  const engine: At['engine'] = Object.create(at.engine);
  engine.cardAt = (_story, head) => {
    const card = at.engine.cardAt(at.story, head);
    const records = pov.records(at.pack);
    const ids = new Set(pov.lore(card.names.map(n => ({ ...n, open: true })), records).map(n => n.id));
    const always = card.always.filter(n => ids.has(n.id));
    for (const id of ids) reads.add(`lore:${records.get(id)?.uid}`);
    return { ...card, always, names: card.names.filter(n => ids.has(n.id)) };
  };
  const brief = briefFor({ ...at, engine, story: scoped });
  if (!brief) return null;
  const beliefs = pov.beliefs().map(perceived);
  if (beliefs.length) brief.docs.push({ id: 'doc:mod:director:beliefs', title: '认知', text: JSON.stringify(beliefs) });
  return { ...brief, perspective: DIRECTOR, deps: { reads: [...reads], writes: [] } };
}

const ROLES: Role[] = ['planner', 'patrol'];
export const director: Mod = {
  id: 'director', title: '分卷导演', line: '先编好一卷的大纲，之后每一幕给主笔一份简报；你把剧情带去别处，大纲跟着改；演完归档，留下的钩子下一卷接着用。编纲与看稿都在它自己的对话里：写故事的那段每幕只多读一份千字上下的简报，看稿每幕花一次轻档调用。',
  defaults: DEFAULTS, tables: TABLES,
  docs: (at) => { const book = bookAt(at); const volume = telling(at, book); return volume ? writerDocs(at, asksWriter(at, book, volume)) : []; },
  scene: (at) => {
    const book = bookAt(at);
    const volume = telling(at, book);
    const asked = Boolean(volume && asksWriter(at, book, volume));
    const { db } = at.story;
    // Whoever answers this packet is held to what it said, whatever the settings say by then.
    if ((db.pref<number>('director:asked') ?? 0) !== (asked ? at.head : 0)) db.setPref('director:asked', asked ? at.head : null);
    return volume ? writerScene(at, book, volume, asked) : { text: '' };
  },
  land: (at, given, turn) => {
    const book = bookAt(at, turn);
    const volume = telling(at, book);
    const { db } = at.story;
    const asked = db.pref<number>('director:asked') === at.head;
    if (asked) db.setPref('director:asked', null);
    if (!volume) return given === undefined ? [] : ['导演：眼下没有在执导的卷，判定没有收。'];
    const { value, error } = given === undefined ? { value: null, error: '' } : readJudgement(given);
    const ruling = value && file(at, turn, turn, value);
    if (ruling) {
      const { brief } = ruling.volume.step;
      // As it was handed in, so there is no need to read it back in the next packet.
      if (value.brief.trim() === brief) at.courier.mark([{ id: BRIEF, title: '', text: brief }]);
      return ruling.over ? ['导演：这一卷落幕了。'] : [];
    }
    if (asked) missed(at, error ? `主笔交来的判定读不懂：${error}` : '主笔没有交判定');
    // Somebody else can still see to it; the writer is only asked again when there is nobody.
    if (at.staffed && duty(at, book)) { at.ring(); return []; }
    return asked && !pausedIn(at) ? [`导演：这一幕的判定${error ? `没有收（${error}）` : '没有交'}。用 rp_mod 补上：mod "director"，op "verdict"，text 写判定，写法见「兼做场记」。`] : [];
  },
  tool: (at, call) => {
    if (!at.backstage) return late(at, call);
    const [what, id] = at.about.split(' ');
    if (what === 'verdict') return judged(at, call, Number(id) > 0);
    const work = bookAt(at).work(Number(id));
    if (work?.state !== 'open') return { text: '这份活已经作罢，不用再写。', done: true };
    return work.kind === 'archive' ? putAway(at, call, work) : drafted(at, call, work);
  },
  aide: {
    title: '导演', brief: directorBrief,
    model: (at) => { const job = duty(at); const { model, keeperModel } = waysOf(at); return job?.kind === 'plan' || job?.kind === 'rework' ? model : keeperModel; },
    // A plan is better made with a clear head; a keeper gets by on what it has read until that costs more than telling it again.
    room: (at) => { const job = duty(at); return job?.kind === 'plan' || job?.kind === 'rework' ? 20_000 : 40_000; },
    aside: (at) => {
      const [what, id] = at.about.split(' ');
      const work = what === 'work' ? bookAt(at).work(Number(id)) : null;
      if (work?.state !== 'open') return '';
      const now = heard(at, work);
      const news = now.notes.flatMap((item, index) => (item.told ? [] : [noteDoc(now, index)]));
      if (!news.length) return '';
      at.courier.mark(news);
      heard(at, now);
      at.touch();
      return aside(news.map((item) => item.text));
    },
  },
  panel: (at, op, input) => {
    if (Object.hasOwn(LOOKS, op)) return LOOKS[op]!(at, askOf(input));
    if (!Object.hasOwn(ACTS, op)) throw new Refusal(`没有 ${op} 这项操作`);
    at.story.db.tx(() => ACTS[op]!(at, askOf(input)));
    at.touch();
    // Whatever was changed, whoever is at work or on the way is to know: an order nobody has read is written anew, or called off.
    at.ring();
    return null;
  },
  shelf: (engine, op, input) => {
    const own = rulesIn({ engine });
    if (op === 'rules') return Object.fromEntries(ROLES.map((role) => [role, { text: own[role] ?? BUILT_IN[role], own: own[role] !== undefined }])) as unknown as RulesView;
    if (op === 'wishes.all') return engine.library.pref<string>('director:wishes') ?? '';
    if (op === 'wishes') { const { text } = askOf(input); engine.library.setPref('director:wishes', text || null); return null; }
    if (op !== 'rules.save') throw new Refusal(`没有 ${op} 这项操作`);
    const { name, text } = askOf(input);
    const role = ROLES.find((item) => item === name);
    if (!role) throw new Refusal('只有编纲与场记两份规则');
    const body = rulesOf(text);
    if (body && body.length < 200) throw new Refusal('这份规则太短，没有存');
    const next = { ...own, [role]: body && body !== BUILT_IN[role] ? body : undefined };
    engine.library.setPref('director:rules', Object.values(next).some((item) => item !== undefined) ? next : null);
    return null;
  },
  view: (at) => viewOf(at) as unknown as ReturnType<NonNullable<Mod['view']>>,
};
