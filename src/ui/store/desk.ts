/** The panel's one source of truth: what is open, what is on its way to the writer, and every action a screen can take. */
import { useEffect, useSyncExternalStore } from 'react';
import type { AppApi, PackRef, ShelfPack, CardView, EffectivePackMeta, Carried, DigestWay, Director, Gift, TaskView, JobView, Json, LibraryView, ModView, ModWish, PageNote, StoryView, TurnView } from '../../shared/api';
import type { WriterHabit } from '../../shared/courier';
import type { Faces } from '../../shared/face';
import { isLook } from '../../shared/looks';
import type { Persona } from '../../shared/persona';
import { resolveLiveEvolution } from '../../shared/evolution';
import { redact } from '../../sandbox/diagnostics';
import { digestPhrase, errandOf, relayPhrase, taskPhrase, turnPhrase, type Errand } from '../../shared/phrases';
import { BOOT, Link, LinkDown } from '../bridge/link';
import { PageHost, type PageDesk, type PageState } from '../page/host';
import type { PageReport, PageShape } from '../../page/port';
import { blankTheme, hostVars, readTheme, themeData, varsCss, type Dress, type Theme } from '../theme/model';
import { ArtShelf } from './art';
import { dataUrl, MediaShelf, shrink, type Cover } from './media';
import { clip, monogram } from './text';

export type Route =
  | { at: 'library' } | { at: 'pack'; id: string; version?: string; reviewVersion?: string; tab?: string } | { at: 'start'; id: string; version?: string; reviewVersion?: string; opening?: string } | { at: 'intake' } | { at: 'import'; id?: string }
  | { at: 'stage' } | { at: 'workshop' } | { at: 'house'; tab?: 'prompts' | 'abilities' } | { at: 'me'; id?: string } | { at: 'mods' } | { at: 'settings' };
export type DrawerId = 'state' | 'cast' | 'memory' | 'lore' | 'timeline' | 'director' | 'check' | 'sealed' | 'packet' | 'story' | `mod:${string}`;
export interface Toast { id: number; level: 'info' | 'good' | 'warning' | 'error'; text: string; action?: { label: string; run: () => void } }
export interface Confirm { title: string; body: string; yes: string; danger?: boolean; field?: { label: string; value: string; long?: boolean }; resolve: (answer: string | null) => void }
/** A line that has not reached a conversation yet, and what stands in the way. Without a text only the place is being settled. */
type Destination = Pick<AppApi['writer.send']['in'], 'to' | 'fresh' | 'model'>;
export interface Phrase { text: string; story?: string; why: Extract<Carried, { done: false }>['why']; note: string; destination?: Destination }
/** How a line got away: said beside this panel, taken to a conversation, taken to one opened for it. Empty: not at all, and the player is being asked. */
type Told = 'said' | 'sent' | 'opened' | '';
export interface Upload { id: number; name: string; done: number }
export type Kit = AppApi['pack.kit']['out'];
type JobSummary = Pick<JobView, 'id' | 'title' | 'rootJobId' | 'attemptId' | 'successorJobId' | 'pack' | 'stage' | 'handoffState'>;
export function compileHistory(library: (LibraryView & { compileJobs?: JobSummary[] }) | null, jobs: DeskState['jobs']) {
  const known = new Map((library?.compileJobs ?? []).map(job => [job.id, job]));
  for (const job of Object.values(jobs)) if (!known.has(job.id)) known.set(job.id, job);
  return [...known.values()];
}
export const LAST_JOB = 'ui.compile.current';
export const playable = (card: ShelfPack): PackRef => card.playablePack ?? { id: card.id, version: card.version, reviewVersion: card.reviewVersion };
export const preferred = (card: ShelfPack): PackRef => card.recommendedPack ?? playable(card);
export const sameEdition = (a?: PackRef | null, b?: PackRef | null) =>
  !!a && !!b && a.id === b.id && a.version === b.version && a.reviewVersion === b.reviewVersion;
export const activeTask = (task: TaskView) => task.supersededBy === undefined && !task.cancelled && !/^(done|complete|completed|failed|error|paused|cancelled|canceled|stale|aborted|discarded|retained)$/.test(task.status ?? '');
export const effectiveOf = (story?: StoryView | null) => story?.effective ?? story?.card?.effective;
export const storyKitKey = (story?: StoryView | null) => story?.card ? kitKey(story.card.id, story.card.version, story.id, effectiveOf(story)) : '';
export interface DeskState {
  phase: 'connecting' | 'ready' | 'down'; problem: string; library: LibraryView | null; story: StoryView | null; older: TurnView[]; route: Route; trail: Route[]; drawer: DrawerId | null; view: string;
  page: { state: PageState; report: PageReport; blocked: string[]; problem: string };
  toasts: Toast[]; confirm: Confirm | null; lens: { gift?: Gift; url?: string; title: string; text?: string } | null; picked: File[] | null; uploads: Upload[]; sending: boolean; phrase: Phrase | null; job: JobView | null; jobs: Record<string, JobView>; jobProblem: string; jobErrors: Record<string, string>; savingPolicy: boolean; kits: Record<string, Kit>; covers: Record<string, Cover | null>;
  /** The turn that has just arrived and has not been read yet. */
  fresh: number; director: Director; draftSeed: { text: string; at: number }; fitting: Theme | null; trial: { theme: Theme; keep: () => Promise<void>; until: number } | null; safe: boolean; voice: boolean; menu: boolean;
  /** The way to spare the writer's questions is being explained. */
  trusting: boolean;
  /** A picture being trimmed into a face. */
  trimming: { url: string; file: Blob; resolve: (picture: Blob | null) => void } | null;
  /** The old save whose going-over is being looked at. */
  looking: string | null;
  /** What the player has asked to see although it tells of things to come: `plugin:story`, until the panel is closed. */
  unveiled: readonly string[];
  /** The backdrop the card has hung behind the current line. */
  setpiece: { url: string; film: boolean } | null;
}

/** A line is written down, but no conversation has it yet. */
export const isHeld = ({ story, voice, sending }: DeskState): boolean => Boolean(story?.staged?.status === 'staged' && !voice && !sending && !story.writer?.sent && !story.writer?.heard);

const SLOW = 7000;
const QUICK = 1800;
/** A reading nobody has carried on for this long is not being waited for. */
const RESTED = 15 * 60_000;
/** What is said once a line has found its place for the first time. */
const SETTLED: Record<Errand, (title: string) => string> = {
  turn: (title) => `交给${title}了，往后每一幕都会自己送过去`, task: (title) => `交给${title}了，往后都会自己送过去`, relay: (title) => `已经在${title}里续上`,
  digest: (title) => `${title}已经开始读了，读到哪里会显示在「故事」里`, compile: (title) => `${title}已经开始补了，补完会自动入库`, aide: (title) => `${title}接下了`,
};
const NO_REPORT: PageReport = { missing: [], errors: [], views: [], buttons: [], ready: false };
export const kitKey = (id: string, version: string, story?: string, effective?: EffectivePackMeta) =>
  story ? JSON.stringify([id, version, story, effective?.stamp, effective?.viewStamp]) : `${id}@${version}`;

export class Desk implements PageDesk {
  readonly link = new Link();
  readonly media: MediaShelf;
  readonly art = new ArtShelf(this.link);
  readonly host: PageHost;
  dress: Dress | null = null;
  private state: DeskState = {
    phase: 'connecting', problem: '', looking: null, library: null, story: null, older: [], route: { at: 'library' }, trail: [], drawer: null, view: 'stage', page: { state: 'off', report: NO_REPORT, blocked: [], problem: '' }, toasts: [], confirm: null, lens: null, picked: null, uploads: [], sending: false, phrase: null, job: null, jobs: {}, jobProblem: '', jobErrors: {}, savingPolicy: false, kits: {}, covers: {}, fresh: 0, director: {}, draftSeed: { text: '', at: 0 }, fitting: null, trial: null, safe: false, voice: false, menu: false, trusting: false, trimming: null, unveiled: [], setpiece: null,
  };
  private readonly listeners = new Set<() => void>();
  private stamps = { story: '', library: '' };
  private policyRevision = 0;
  private window = 12;
  private syncing: Promise<void> | null = null;
  private again = false;
  private timer = 0;
  private serial = 0;
  private readonly loadingKits = new Set<string>();
  private lastProblem = '';

  constructor() {
    this.media = new MediaShelf(this.link, () => this.state.library?.assets ?? []);
    this.host = new PageHost(this);
  }

  // -- State --------------------------------------------------------------------------------------

  readonly get = (): DeskState => this.state;
  readonly subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  set(patch: Partial<DeskState>): void { this.state = { ...this.state, ...patch }; for (const listener of [...this.listeners]) listener(); }

  async connect(): Promise<void> {
    this.link.onStory = (id) => { if (this.state.phase === 'ready' && id) { this.stamps.story = ''; void this.sync().then(() => this.go({ at: 'stage' })); } };
    try {
      await this.link.connect();
      await this.pull();
      const { library, story } = this.state;
      this.set({ phase: 'ready', safe: library?.prefs['ui.safe'] === true, voice: this.link.canSpeak, route: story ? { at: 'stage' } : { at: 'library' } });
      this.schedule();
    } catch (error) { this.set({ phase: 'down', problem: (error as Error).message }); }
    document.addEventListener('visibilitychange', () => { if (!document.hidden) void this.sync(); });
  }
  async reconnect(): Promise<void> { this.set({ phase: 'connecting', problem: '' }); this.stamps = { story: '', library: '' }; try { await this.pull(); this.set({ phase: 'ready' }); this.schedule(); } catch (error) { this.set({ phase: 'down', problem: (error as Error).message }); } }

  private schedule(): void {
    clearTimeout(this.timer);
    const { story, phase } = this.state;
    if (phase !== 'ready') return;
    const digest = story?.digest;
    const aides = Object.values(story?.mods ?? {}).some(({ aide }) => aide && aide.state !== 'idle' && Date.now() - aide.at < RESTED);
    const waiting = Boolean(story?.staged || story?.tasks.some(activeTask) || aides || (digest && digest.read < digest.total && Date.now() - digest.at < RESTED));
    this.timer = window.setTimeout(() => { void this.sync(); }, document.hidden ? 20_000 : waiting ? QUICK : SLOW);
  }

  readonly sync = (): Promise<void> => {
    if (this.syncing) { this.again = true; return this.syncing; }
    this.syncing = (async () => {
      do {
        this.again = false;
        try { await this.pull(); this.lastProblem = ''; if (this.state.phase === 'down') this.set({ phase: 'ready', problem: '' }); }
        catch (error) {
          const { message } = error as Error;
          if (error instanceof LinkDown) { this.set({ phase: 'down', problem: message }); return; }
          if (message !== this.lastProblem) { this.lastProblem = message; this.toast('error', message); }
        }
      } while (this.again);
    })().finally(() => { this.syncing = null; this.schedule(); });
    return this.syncing;
  };

  private async pull(): Promise<void> {
    const before = this.state;
    const policyRevision = this.policyRevision;
    const answer = await this.link.call('sync', { storyStamp: this.stamps.story || undefined, libraryStamp: this.stamps.library || undefined, turns: this.window });
    // A settings receipt may overtake a pending sync. The next pull gets both scopes together.
    if (policyRevision !== this.policyRevision) { this.again = true; return; }
    this.stamps = { story: answer.storyStamp, library: answer.libraryStamp };
    const patch: Partial<DeskState> = {};
    if (answer.library) patch.library = answer.library;
    if (answer.story !== undefined) {
      const { story } = answer;
      patch.story = story;
      const same = story && before.story?.id === story.id;
      if (!same) { patch.older = []; patch.phrase = null; patch.fresh = 0; patch.director = {}; patch.draftSeed = { text: story?.draft ?? '', at: Date.now() }; patch.view = story ? this.viewFor(story, answer.library ?? before.library) : 'stage'; }
      else {
        const first = story.turns[0];
        if (before.older.length && before.older.at(-1)!.id !== first?.parent) patch.older = before.older.some((turn) => turn.id === first?.parent) ? before.older.slice(0, before.older.findIndex((turn) => turn.id === first?.parent) + 1) : [];
        const last = story.turns.at(-1);
        if (last && last.id !== before.story!.turns.at(-1)?.id && last.depth > (before.story!.turns.at(-1)?.depth ?? 0)) { patch.fresh = last.id; patch.phrase = null; if (before.story!.turns.at(-1)?.panel && before.view !== 'stage' && last.depth === 2) patch.view = 'page'; }
        // Carried by hand, or written already: there is nothing left to ask about it.
        if ((before.story!.staged && !story.staged) || (before.phrase && errandOf(before.phrase.text)?.errand === 'turn' && story.writer?.heard)) patch.phrase = null;
      }
    }
    if (answer.story !== undefined && storyKitKey(answer.story) !== storyKitKey(before.story)) {
      patch.kits = Object.fromEntries(Object.entries(this.state.kits).filter(([key]) => !key.startsWith('[')));
    }
    if (answer.story !== undefined) this.art.follow(answer.story?.id ?? '', answer.story?.art ?? 0);
    const repainted = Boolean(answer.story && before.story?.id === answer.story.id && before.story.art !== answer.story.art);
    if (Object.keys(patch).length) this.set(patch);
    if (repainted) void this.reread();
    const { story } = this.state;
    if (answer.story !== undefined && story?.card) { void this.kit(story.card.id, story.card.version, story); void this.cover(story.card.id, story.card.version, story.card.avatar); }
    this.host.faces(this.avatars(this.state.story?.card ?? null));
    this.host.art(this.state.story?.art ?? 0);
    this.host.tray(this.state.story?.tray ?? []);
    this.host.notice(this.pageStamp);
    this.mountPage();
    const { phrase } = this.state;
    if (answer.library?.courier && before.library?.courier === false && phrase?.text && phrase.why === 'asleep') void this.carry(phrase, phrase.destination);
  }
  /** Where the story is being written is nothing to a card's page. */
  private get pageStamp(): string { const story = this.state.story; return JSON.stringify([this.stamps.story.replace(/\|[^|]*$/, ''), story?.rev, effectiveOf(story)?.stamp, effectiveOf(story)?.viewStamp, story?.staged?.token, story?.liveEvolution]); }

  /** Cards with a page of their own open on it; the player's last choice for the card wins. */
  private viewFor(story: StoryView, library: LibraryView | null): string {
    const saved = library?.prefs[`ui.view:${story.card?.id}`];
    if (!story.card?.page) return 'stage';
    if (story.turns.length === 1 && story.turns[0]!.panel) return 'page';
    return typeof saved === 'string' ? saved : 'page';
  }

  call<K extends keyof AppApi>(op: K, input: AppApi[K]['in']): Promise<AppApi[K]['out']> { return this.link.call(op, input); }
  /** Runs an action, says so when it fails, and looks at the server again afterwards. */
  async run<T>(work: () => Promise<T>, done?: string): Promise<T | null> {
    try { const result = await work(); if (done) this.toast('good', done); await this.sync(); return result; } catch (error) { this.toast('error', (error as Error).message); return null; }
  }

  // -- Moving around ------------------------------------------------------------------------------

  go(route: Route, options: { replace?: boolean } = {}): void {
    const { route: from, trail } = this.state;
    // Freeze both coordinates at navigation, before a background publication can change the shelf.
    if ((route.at === 'pack' || route.at === 'start') && !route.version) {
      const id = route.id;
      const card = this.state.library?.packs.find(item => item.id === id);
      if (card?.usable) route = { ...route, ...preferred(card) };
    }
    if (JSON.stringify(from) === JSON.stringify(route)) return;
    this.set({ route, trail: options.replace || route.at === 'library' ? (route.at === 'library' ? [] : trail) : [...trail, from].slice(-12), drawer: route.at === 'stage' ? this.state.drawer : null, menu: false });
    this.mountPage();
  }
  back(): void { const trail = [...this.state.trail]; const route = trail.pop() ?? { at: this.state.story && this.state.route.at === 'library' ? 'stage' : 'library' } as Route; this.set({ route, trail, drawer: null }); this.mountPage(); }
  drawer(id: DrawerId | null): void { this.set({ drawer: this.state.drawer === id ? null : id }); }
  setView(view: string): void { const { story } = this.state; this.set({ view }); if (story?.card) void this.pref(`ui.view:${story.card.id}`, view); this.mountPage(); }

  /** Brings the card's page up when it is being looked at, and lets it know when it is not. */
  mountPage(): void {
    const { story, route, view } = this.state;
    if (!story?.card?.page) { if (this.host.state !== 'off') { this.host.close(); this.changed(); } return; }
    const seen = route.at === 'stage' && view !== 'stage';
    const opening = story.turns.length === 1 && story.turns[0]!.panel;
    this.host.show(seen ? (view === 'page' ? (opening ? 'opening' : 'page') : 'view') : null, seen && view !== 'page' ? view : null);
    if (seen || this.host.state !== 'off') void this.host.open(story, this.pageStamp);
  }

  /** The player changed what a card has to show. Its own page, out of sight just now, starts over with it: scripts ask for their pictures only once. */
  repaint(pack: string): void { const { story } = this.state; if (story?.card?.id === pack && this.host.live && !this.host.typed) this.host.reload(story); }

  // -- Words to the writer ------------------------------------------------------------------------

  /** Hands a pass phrase to a conversation: to the one beside this panel, else through the courier, else the player is asked where it goes. */
  private async speak(text: string, { story, fresh }: { story?: string; fresh?: boolean } = {}): Promise<Told> {
    const said = await this.link.say(text, fresh);
    this.set({ voice: this.link.canSpeak });
    if (!said) return this.carry({ text, story });
    this.set({ phrase: null });
    return 'said';
  }
  /** Sends the courier with a line, to where it goes by itself or to where the player has just said. */
  async carry({ text, story }: { text: string; story?: string }, how: Destination = {}): Promise<Told> {
    const told = await this.link.call('writer.send', { phrase: text, ...(story ? { story } : {}), ...how }).catch((error: Error): Carried => ({ done: false, why: 'refused', text: error.message }));
    this.set({ phrase: told.done ? null : { text, ...(story ? { story } : {}), why: told.why, note: told.text, destination: how } });
    if (told.done && (told.opened || how.to)) this.toast('good', SETTLED[errandOf(text)?.errand ?? 'turn'](told.title ? `「${told.title}」` : '那段对话'));
    await this.sync();
    return !told.done ? '' : told.opened ? 'opened' : 'sent';
  }
  /** Has a plugin's own agent called. With no courier there the plugin's own page says what to do, so nothing is asked here. */
  async ring(mod: string, fresh?: boolean): Promise<Carried> {
    const story = this.state.story!.id;
    const told = await this.link.call('mod.ring', { story, mod, ...(fresh ? { fresh } : {}) }).catch((error: Error): Carried => ({ done: false, why: 'refused', text: error.message }));
    if (!told.done && told.why !== 'asleep') this.toast('error', told.text);
    await this.sync();
    return told;
  }
  /** Asks one thing of a plugin: about the open story, or about what belongs to none. */
  async mod<T = null>(mod: string, op: string, input: Json = null, shelf = false): Promise<T> { const { story } = this.state; return await this.link.call('mod.call', { ...(!shelf && story ? { story: story.id } : {}), mod, op, input }) as T; }
  /** Asks where the open story is to be written from now on, with no line waiting. */
  askPlace(): void { const { story } = this.state; if (story) this.set({ phrase: { text: '', story: story.id, why: 'choose', note: '' } }); }
  /** The player picked one of their conversations. */
  async placeIn(to: string): Promise<void> {
    const { phrase } = this.state;
    if (!phrase) return;
    if (phrase.text) { await this.carry(phrase, { to }); return; }
    if (await this.run(async () => { await this.link.call('writer.set', { story: phrase.story!, to }); return true; }, '记住了，往后就送到那边')) this.set({ phrase: null });
  }
  /** The player wants a conversation opened, written with this model; `always` settles it for every story to come. */
  async placeNew(model: string, always?: boolean): Promise<void> {
    const { phrase } = this.state;
    if (!phrase) return;
    if (always !== undefined) await this.pref('ui.writer', { way: always ? 'new' : 'ask', model } satisfies WriterHabit);
    if (phrase.text) await this.carry(phrase, { fresh: true, model }); else await this.relay(undefined, model);
  }

  readonly send = async (action: string, options: { swipeOf?: number; notes?: PageNote[]; director?: Director | null; base?: number } = {}): Promise<void> => {
    const { story, sending, draftSeed: submitted } = this.state;
    if (!story) throw new Error('还没有打开故事');
    if (sending) return;
    this.set({ sending: true });
    try {
      const director = options.director === undefined ? this.state.director : options.director;
      const made = await this.link.call('act', { story: story.id, action, files: this.tray(), ...(director && Object.values(director).some(Boolean) ? { director } : {}), ...(options.swipeOf ? { swipeOf: options.swipeOf } : {}), ...(options.base ? { base: options.base } : {}), ...(options.notes?.length ? { notes: options.notes } : {}) });
      if (this.state.director === director && this.state.director.instruction) this.set({ director: { ...this.state.director, instruction: '' } });
      // What a card's page left in the box has been said now; anything else half-written stays.
      const { draftSeed } = this.state;
      if (draftSeed === submitted && draftSeed.text.trim() && action.includes(draftSeed.text.trim())) this.set({ draftSeed: { text: '', at: Date.now() } });
      await this.sync();
      await this.speak(turnPhrase(made.turnNo, made.token), { story: story.id });
    } finally { this.set({ sending: false }); }
  };
  /** Says the phrase for the waiting line once more, for when the writer missed it. */
  async nudge(): Promise<void> {
    const { story } = this.state;
    if (!story) return;
    const { staged, writer, tasks } = story;
    if (!staged) { const task = tasks.find(activeTask); if (task) await this.ask(task.id, story.id); return; }
    // Said twice while the writer is at it, the line would only be read twice.
    if (writer?.heard && writer.state === 'busy') { this.toast('info', `主笔已经收到，正在${writer.title ? `「${writer.title}」里` : ''}写`); return; }
    const told = await this.speak(turnPhrase(staged.turnNo, staged.token), { story: story.id });
    if (told === 'said' || told === 'sent') this.toast('info', '已经再叫了主笔一次');
  }
  async withdraw(): Promise<void> { const { story } = this.state; if (!story?.staged) return; const { action, token } = story.staged; const done = await this.run(async () => { await this.link.call('abort', { story: story.id, token }); return true; }); if (done) { this.set({ phrase: null, draftSeed: { text: action, at: Date.now() } }); this.toast('info', '已经收回，原话放回输入框了'); } }
  readonly ask = async (task: number, story = this.state.story?.id): Promise<void> => {
    if (!story) return;
    await this.sync();
    if (this.state.story?.id !== story) { this.toast('info', '任务留在原故事，回去后可在卷宗里接续。'); return; }
    await this.speak(taskPhrase(task), { story });
  };
  async check(story: StoryView, input: Omit<AppApi['check']['in'], 'story'>) {
    const turnToken = input.turnToken ?? story.staged?.token;
    const result = await this.call('check', { story: story.id, ...input, ...(turnToken ? { turnToken } : {}), opId: input.opId ?? crypto.randomUUID() });
    await this.sync();
    return result;
  }
  /** Goes on in a new conversation; the ticket takes the memory, the state and a waiting line along. */
  async relay(reason?: string, model?: string): Promise<void> {
    const { story } = this.state;
    if (!story) return;
    const made = await this.run(() => this.link.call('relay', { story: story.id, reason }));
    if (!made) return;
    const line = relayPhrase(made.ticket);
    const told = model === undefined ? await this.speak(line, { story: story.id, fresh: true }) : await this.carry({ text: line, story: story.id }, { fresh: true, model });
    if (told === 'said') this.toast('good', '已经在新对话里续上');
  }
  async setLiveEvolution(input: AppApi['liveEvolution.set']['in']): Promise<void> {
    if (this.state.savingPolicy) return;
    this.set({ savingPolicy: true });
    try {
      const policy = await this.call('liveEvolution.set', input);
      this.policyRevision++;
      this.stamps = { story: '', library: '' };
      const { library, story } = this.state;
      this.set({
        library: library && { ...library, liveEvolution: resolveLiveEvolution(policy.global) },
        story: story && { ...story, liveEvolution: 'story' in input && input.story === story.id
          ? policy : resolveLiveEvolution(policy.global, story.liveEvolution?.story) },
      });
      await this.sync();
    } catch (error) { this.toast('error', redact((error as Error).message)); }
    finally { this.set({ savingPolicy: false }); }
  }

  /** Frees an old text of what only its old host needed, and remembers its past anew. */
  async tidy(story: string): Promise<void> {
    if (await this.run(() => this.link.call('story.tidy', { story }))) this.set({ looking: story });
  }
  /** Has the writer read an old text through in a conversation of its own; without a way, goes on where it stopped. */
  async readOver(story: string, way?: DigestWay): Promise<void> {
    if (way && !await this.run(() => this.link.call('story.digest', { story, way }))) return;
    if (await this.speak(digestPhrase(story), { story, fresh: true }) === 'said') this.toast('good', '已经请主笔去读了，读到哪里会显示在「故事」里');
  }

  // -- Things handed over -------------------------------------------------------------------------

  readonly tray = (): number[] => this.state.story?.tray.map((gift) => gift.id) ?? [];
  readonly give = async (file: Blob, name: string, mod?: string, story = this.state.story): Promise<Gift> => {
    if (!story) throw new Error('先打开一段故事，再递东西');
    const id = (this.serial += 1);
    const step = (done: number) => this.set({ uploads: [...this.state.uploads.filter((item) => item.id !== id), { id, name, done }] });
    step(0);
    try {
      // The writer sees pictures directly; very large ones travel with a reduced copy for that.
      const preview = /^image\/(?!svg|gif)/.test(file.type) && file.size > 600_000 ? await shrink(file, 1280, 1280, 0.82, 'image/jpeg').then((blob) => this.link.upload(blob, 'preview.jpg')).catch((error: Error) => { this.toast('warning', `预览生成失败，仍会递上原件：${error.message}`); return undefined; }) : undefined;
      const upload = await this.link.upload(file, name, step);
      const gift = await this.link.call('file.add', { story: story.id, upload, name, ...(mod ? { mod } : {}), ...(file.type ? { mime: file.type } : {}), ...(preview ? { preview } : {}) });
      await this.sync();
      return gift;
    } finally { this.set({ uploads: this.state.uploads.filter((item) => item.id !== id) }); }
  };
  async giveAll(files: Iterable<File>): Promise<void> { const { story } = this.state; for (const file of files) await this.give(file, file.name || '图片.png', undefined, story).catch((error: Error) => this.toast('error', `「${file.name}」没有递上去：${error.message}`)); }
  async takeBack(gift: Gift): Promise<void> { const { story } = this.state; if (story) await this.run(() => this.link.call('file.drop', { story: story.id, id: gift.id })); }
  readonly gift = async (gift: Gift): Promise<string> => (gift.url ? gift.url : (await this.media.gift(this.state.story!.id, gift)).url);
  readonly show = (gift: Gift): void => {
    if (gift.kind === 'link') { void this.openLink(gift.url); return; }
    this.set({ lens: { gift, title: gift.name } });
    if (gift.kind === 'text') void this.media.gift(this.state.story!.id, gift).then(({ blob }) => blob.text()).then((text) => { if (this.state.lens?.gift?.id === gift.id) this.set({ lens: { gift, title: gift.name, text } }); }).catch((error: Error) => this.toast('error', error.message));
  };
  readonly picked = (files: File[]): void => { if (files.length) this.set({ picked: files }); };
  readonly draft = (text: string): void => { this.set({ draftSeed: { text, at: Date.now() } }); };

  // -- Messages, dialogs, clipboard ---------------------------------------------------------------

  readonly toast = (level: string, text: string, action?: Toast['action']): void => {
    if (!text.trim()) return;
    const known = level === 'success' || level === 'good' ? 'good' : level === 'warning' || level === 'warn' ? 'warning' : level === 'error' || level === 'danger' ? 'error' : 'info';
    const id = (this.serial += 1);
    this.set({ toasts: [...this.state.toasts.filter((item) => item.text !== text).slice(-3), { id, level: known, text: clip(text, 400), ...(action ? { action } : {}) }] });
    window.setTimeout(() => this.dismiss(id), known === 'error' ? 9000 : action ? 8000 : 4200);
  };
  dismiss(id: number): void { if (this.state.toasts.some((item) => item.id === id)) this.set({ toasts: this.state.toasts.filter((item) => item.id !== id) }); }
  confirm(options: Omit<Confirm, 'resolve'>): Promise<string | null> { return new Promise((resolve) => { this.state.confirm?.resolve(null); this.set({ confirm: { ...options, resolve: (answer) => { this.set({ confirm: null }); resolve(answer); } } }); }); }
  readonly copy = async (text: string): Promise<boolean> => {
    try { await navigator.clipboard.writeText(text); return true; } catch { /* the host may refuse the modern way */ }
    const box = Object.assign(document.createElement('textarea'), { value: text });
    box.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
    document.body.append(box); box.select();
    try { return document.execCommand('copy'); } catch { return false; } finally { box.remove(); }
  };
  async copyOut(text: string, done = '已经复制'): Promise<void> { if (await this.copy(text)) this.toast('good', done); else this.set({ lens: { title: '请手动复制', text } }); }
  async openLink(url: string): Promise<void> { if (!(await this.link.open(url))) await this.copyOut(url, '没能直接打开，链接已复制'); }
  /** The host lets no panel download anything: the server writes the file down and says where. */
  async save(name: string, data: string | Blob, type = 'text/plain;charset=utf-8'): Promise<void> {
    const made = await this.run(async () => { const upload = await this.link.upload(typeof data === 'string' ? new Blob([data], { type }) : data, name); return this.link.call('file.out', { upload, name }); });
    if (made) this.saved(made.file);
  }
  saved(file: string): void { this.toast('good', `已经存到 ${file}`, { label: '打开文件夹', run: () => void this.run(async () => { const { shown } = await this.link.call('file.show', { file }); if (!shown) await this.copyOut(file, '没能打开，路径已复制'); }) }); }

  // -- What a card's page asks about --------------------------------------------------------------

  readonly changed = (): void => { const { host } = this; if (!host) return; this.set({ page: { state: host.state, report: host.report, blocked: host.blocked, problem: host.problem } }); this.recallViews(); };
  private settling = 0;
  /** Notes which panels this story's page carries, once the page has stopped filling up. */
  private recallViews(): void {
    window.clearTimeout(this.settling);
    this.settling = window.setTimeout(() => {
      const { story, page } = this.state;
      const key = `ui.views:${story?.id}`;
      if (story && page.state === 'ready' && String(this.prefOf<string[]>(key, [])) !== String(page.report.views)) void this.pref(key, page.report.views.length ? page.report.views : null);
    }, 1200);
  }
  /** The card's page keeps its own idea of how wide it reads: panels need more room than lines of text. */
  readonly theme = (): string => { const { dress } = this; if (!dress) return ''; const { '--sheldWidth': _measure, ...vars } = hostVars(dress.vars); return `:root {\n${varsCss(vars)}\ncolor-scheme: ${dress.tone};\n}\n${this.state.safe ? '' : dress.css}`; };
  readonly avatars = (card: CardView | null): Faces => {
    const { covers, story } = this.state;
    const cover = card ? covers[kitKey(card.id, card.version)] : null;
    const [user, char] = [story?.user ?? '', story?.char ?? card?.title ?? ''];
    return { user: this.portraitUrl(user) || monogram(user), char: this.portraitUrl(char) || cover?.url || monogram(char), people: Object.fromEntries((story?.before ?? []).map((item) => [item.who, this.faceOf(item.who) || monogram(item.name)])) };
  };
  readonly shape = (pack: string): PageShape => this.prefOf(`ui.page:${pack}`, {}) as PageShape;
  readonly arrange = (pack: string, next: PageShape): void => { void this.pref(`ui.page:${pack}`, Object.keys(next).length ? next as Json : null); };
  /** Settles when the card's picture is in, or after a moment without one. */
  readonly faces = (card: CardView | null): Promise<unknown> => (card ? Promise.race([this.cover(card.id, card.version, card.avatar), new Promise((resolve) => { setTimeout(resolve, 2500); })]) : Promise.resolve());

  // -- Card art and dress -------------------------------------------------------------------------

  async kit(id: string, version: string, story?: StoryView): Promise<void> {
    const key = kitKey(id, version, story?.id, effectiveOf(story));
    if (this.loadingKits.has(key) || this.state.kits[key]) return;
    this.loadingKits.add(key);
    try {
      const kit = await this.link.call('pack.kit', { id, version, ...(story ? { story: story.id } : {}) });
      if (story && storyKitKey(this.state.story) !== key) return;
      const versionSeen = effectiveOf(story);
      if (story && kit.effective && versionSeen && (kit.effective.stamp !== versionSeen.stamp ||
        (kit.effective.viewStamp !== undefined && versionSeen.viewStamp !== undefined && kit.effective.viewStamp !== versionSeen.viewStamp))) {
        // A revision landed between sync and kit. Never bind its fields to the old branch.
        this.stamps.story = '';
        void this.sync();
        return;
      }
      const kits = { ...this.state.kits };
      if (story) for (const old of Object.keys(kits)) if (old.startsWith('[')) delete kits[old];
      kits[key] = { ...kit, look: kit.look && isLook(kit.look.base) ? kit.look : null };
      this.set({ kits });
    } catch (error) { this.toast('warning', `卡片字段没有载入：${(error as Error).message}`, { label: '再试', run: () => void this.kit(id, version, story) }); }
    finally { this.loadingKits.delete(key); }
  }
  private readonly coming = new Map<string, Promise<void>>();
  cover(id: string, version: string, file: string | null): Promise<void> {
    const key = kitKey(id, version);
    const known = this.coming.get(key);
    if (known) return known;
    const made = (async () => {
      if (!file) return;
      try { const cover = await this.media.cover(id, version, file); this.set({ covers: { ...this.state.covers, [key]: cover } }); } catch { /* a card without readable art gets a drawn cover */ }
    })();
    this.coming.set(key, made);
    return made;
  }

  private readonly portraits = new Map<string, string>();
  castOf(packId: string | undefined): Record<string, string> { const value = packId ? this.state.library?.prefs[`ui.cast:${packId}`] : null; return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, string> : {}; }
  /** Address of a picture kept on the shelf, or an empty string until it is there. */
  private hung(asset: string): string {
    const known = this.portraits.get(asset);
    if (known !== undefined) return known;
    this.portraits.set(asset, '');
    void this.media.asset(asset).then(({ url }) => { this.portraits.set(asset, url); this.set({}); this.host.faces(this.avatars(this.state.story?.card ?? null)); }).catch(() => undefined);
    return '';
  }
  /** The face of one of the player's saved people. */
  faceOf(id: string): string { const face = id ? this.state.library?.personas.find((item) => item.id === id)?.face : ''; return face ? this.hung(face) : ''; }
  /** The picture for a name: what this card's cast was given, then the player's own people. */
  portraitUrl(name: string): string {
    const { story } = this.state;
    const own = this.castOf(story?.card?.id)[name];
    if (own) return this.hung(own);
    if (!name || !story) return '';
    return this.faceOf(name === story.user ? story.who : story.before.find((item) => item.name === name)?.who ?? '');
  }
  async setPortrait(name: string, file: File | null): Promise<void> {
    const { story, library } = this.state;
    const pack = story?.card?.id;
    if (!pack) return;
    const cast = { ...this.castOf(pack) };
    const old = cast[name];
    // The player's own face belongs to who they are, not to this card.
    const mine = name === story.user && !old ? library?.personas.find((item) => item.id === story.who) : undefined;
    if (mine) { await this.keepPerson(mine, file); return; }
    if (file) { const blob = await shrink(file, 900, 1400).catch(() => file as Blob); const upload = await this.link.upload(blob, file.name); const made = await this.link.call('asset.add', { owner: `cast:${pack}`, upload, name, mime: blob.type || 'image/png' }); cast[name] = made.id; } else delete cast[name];
    await this.pref(`ui.cast:${pack}`, cast);
    if (old) await this.link.call('asset.drop', { id: old }).catch(() => undefined);
    await this.sync();
  }

  // -- Who the player is --------------------------------------------------------------------------

  /** The one a new story starts with: kept for this card, or for all of them. */
  usualPerson(pack = ''): Persona | null { const { library } = this.state; for (const key of [`persona.card:${pack}`, 'persona.default']) { const found = library?.personas.find((item) => item.id === library.prefs[key]); if (found) return found; } return null; }
  readonly people = (): { list: Persona[]; now: string; usual: string; faces: Record<string, string> } => { const { library, story } = this.state; const list = library?.personas ?? []; return { list, now: story?.who ?? '', usual: this.usualPerson(story?.card?.id)?.id ?? '', faces: Object.fromEntries(list.map((item) => [item.id, this.faceOf(item.id)])) }; };
  readonly who = (): void => { this.set({ menu: true }); };
  /** Plays on as someone else, one tap; what was said before stays with whoever said it. */
  readonly playAs = async (id: string, quiet = false): Promise<boolean> => {
    const { story, library } = this.state;
    const next = library?.personas.find((item) => item.id === id);
    if (!story || !next) return false;
    if (story.who === id && !story.own) return true;
    const was = story.who;
    const done = await this.run(async () => { await this.link.call('story.wear', { story: story.id, id }); return true; });
    if (done && !quiet) this.toast('good', story.who === id ? `又和书架上的「${next.name}」一样了` : `从现在起，你是「${next.name}」`, was && was !== id && library!.personas.some((item) => item.id === was) ? { label: '换回去', run: () => void this.playAs(was) } : undefined);
    return Boolean(done);
  };
  /** Keeps a person on the shelf. A picture replaces the old one, `null` takes it away. */
  async keepPerson(person: Persona, picture?: Blob | null): Promise<boolean> {
    return Boolean(await this.run(async () => {
      let { face } = person;
      if (picture) {
        const small = /^image\/(?:gif|svg)/.test(picture.type) ? picture : await shrink(picture, 900, 1400).catch(() => picture);
        const upload = await this.link.upload(small, 'face');
        face = (await this.link.call('asset.add', { owner: `persona:${person.id}`, upload, name: person.name || '头像', mime: small.type || 'image/png' })).id;
      } else if (picture === null) face = '';
      await this.link.call('persona.save', { persona: { ...person, name: person.name.trim(), text: person.text.trim(), face } });
      return true;
    }));
  }
  /** Lets the player choose which part of a picture is the face. Moving pictures are taken whole. */
  trim(file: Blob): Promise<Blob | null> {
    if (/^image\/(?:gif|svg)/.test(file.type)) return Promise.resolve(file);
    return new Promise((resolve) => { this.state.trimming?.resolve(null); const url = URL.createObjectURL(file); this.set({ trimming: { url, file, resolve: (picture) => { this.set({ trimming: null }); URL.revokeObjectURL(url); resolve(picture); } } }); });
  }

  async pref(key: string, value: Json): Promise<void> {
    const { library } = this.state;
    if (library) { const prefs = { ...library.prefs }; if (value === null) delete prefs[key]; else prefs[key] = value; this.set({ library: { ...library, prefs } }); }
    try { await this.link.call('pref', { key, value }); } catch (error) { this.toast('error', `没有存下这项设置：${(error as Error).message}`); }
  }

  // -- Plugins ------------------------------------------------------------------------------------

  /** For the open story alone, or for every story. */
  setMods(mods: Record<string, ModWish>, here = false): Promise<unknown> { const { story } = this.state; return this.run(async () => { await this.link.call('mod.set', { ...(here && story ? { story: story.id } : {}), mods }); return true; }); }
  async switchMod(mod: ModView, on: boolean | null, here = false): Promise<void> {
    const was = this.state.story?.mods?.[mod.id]?.on ?? false;
    if (!await this.setMods({ [mod.id]: { on } }, here)) return;
    const { story } = this.state;
    const now = here && story ? Boolean(story.mods?.[mod.id]?.on) : Boolean(on);
    if (!here || now !== was) this.toast('good', now ? `「${mod.title}」开了，下一幕起生效` : `「${mod.title}」关了，记下的东西都留着`);
  }

  prefOf<T extends Json>(key: string, fallback: T): T { const value = this.state.library?.prefs[key]; return value === undefined || value === null || typeof value !== typeof fallback ? fallback : value as T; }

  // -- Themes -------------------------------------------------------------------------------------

  findTheme(id: string | null | undefined): Theme | null { if (!id || id === 'auto') return null; if (isLook(id)) return blankTheme(id); const record = this.state.library?.themes.find((item) => item.id === id); return record ? readTheme(record) : null; }
  async saveTheme(theme: Theme): Promise<void> { await this.link.call('theme.save', { id: theme.id, name: theme.name.trim() || '未命名主题', data: themeData(theme) }); await this.sync(); }
  /** Puts a theme on. One that carries its own CSS is worn on trial first: until there is a yes nothing is written down, so closing the panel undoes it too. */
  async wear(id: string, scope: 'all' | 'card', trial = true): Promise<void> {
    const pack = this.state.story?.card?.id;
    const own = pack ? `ui.theme:${pack}` : '';
    const theme = this.findTheme(id);
    const keep = async () => {
      if (scope === 'all' && own && this.prefOf(own, '')) await this.pref(own, null);
      await this.pref(scope === 'card' && own ? own : 'ui.theme', id === 'auto' && scope === 'card' ? null : id);
    };
    if (this.state.safe) { this.set({ safe: false }); void this.pref('ui.safe', null); }
    if (theme?.css.trim() && trial) { this.set({ fitting: null, trial: { theme, keep, until: Date.now() + 15_000 } }); return; }
    this.set({ trial: null });
    await keep();
  }
  settleTrial(keep: boolean): void {
    const { trial } = this.state;
    if (!trial) return;
    if (keep) void trial.keep().then(() => this.set({ trial: null })); else { this.set({ trial: null }); this.toast('info', '已经换回原来的样子'); }
  }
  /** Back to the plain built-in dress, whatever a style sheet did to the page. What was being written stays on the table. */
  async safety(on: boolean): Promise<void> { this.set({ safe: on, trial: null }); await this.pref('ui.safe', on ? true : null); this.toast('info', on ? '安全模式：自定义样式已停用' : '自定义样式已恢复'); }

  async addAsset(owner: string, file: Blob, name: string): Promise<string> { const upload = await this.link.upload(file, name); const made = await this.link.call('asset.add', { owner, upload, name, mime: file.type || (/\.(?:woff2?|ttf|otf)$/i.test(name) ? `font/${name.split('.').pop()!.toLowerCase()}` : 'application/octet-stream') }); await this.sync(); return made.id; }
  async assetData(id: string): Promise<{ id: string; name: string; mime: string; data: string }> { const { blob } = await this.media.asset(id); const known = this.state.library?.assets.find((item) => item.id === id); return { id, name: known?.name ?? id, mime: blob.type, data: await dataUrl(blob) }; }

  // -- Stories and cards --------------------------------------------------------------------------

  /** `stay` only makes it the story at hand; the player is still reading something else. */
  async open(id: string | null, stay = false): Promise<void> { const done = await this.run(async () => { await this.link.call('story.open', { id }); this.stamps.story = ''; this.window = 12; if (stay) await this.sync(); return true; }); if (done && !stay) this.go(id ? { at: 'stage' } : { at: 'library' }); }
  async earlier(): Promise<void> {
    const { story, older } = this.state;
    const first = older[0] ?? story?.turns[0];
    if (!story || !first || first.depth <= 1) return;
    const more = await this.link.call('turns', { story: story.id, before: first.depth, limit: 20 }).catch((error: Error) => { this.toast('error', error.message); return []; });
    if (this.state.story?.id === story.id && more.at(-1)?.id === first.parent) this.set({ older: [...more, ...this.state.older] });
  }
  /** Pages turned back to were told what the card had to show at the time; they are read once more when it has more. */
  private async reread(): Promise<void> {
    const { story, older } = this.state;
    const again = new Map<number, TurnView>();
    for (let before = story?.turns[0]?.depth ?? 0; story && again.size < older.length && before > 1;) {
      const part = await this.link.call('turns', { story: story.id, before, limit: 60 }).catch(() => []);
      if (!part.length) break;
      for (const turn of part) again.set(turn.id, turn);
      before = part[0]!.depth;
    }
    if (again.size && this.state.story?.id === story?.id) this.set({ older: this.state.older.map((turn) => again.get(turn.id) ?? turn) });
  }
  private selection = 0;
  // Only a bookmark. Never persist snapshots, guessed progress or the contents of the workshop here.
  private rememberSelection(id: string) {
    if (id !== this.state.library?.prefs[LAST_JOB]) void this.pref(LAST_JOB, id);
  }
  private readonly jobReads = new Map<string, number>();

  async compile(input: AppApi['pack.compile']['in'] & { file?: File; files?: File[] }): Promise<void> {
    const { file, files = file ? [file] : [], ...options } = input;
    const selection = ++this.selection;
    const before = this.state.job;
    const working: JobView = { id: '', state: 'running', title: files[0]?.name ?? input.path ?? input.inputs?.[0] ?? '装订', log: [], pack: null, pending: [], dir: '', overlay: '', source: '', error: '' };
    this.set({ job: working, jobProblem: '' });
    try {
      const uploads: string[] = [];
      for (const part of files) {
        uploads.push(await this.link.upload(part, part.name, (done) => {
          if (selection === this.selection) this.set({ job: { ...working, log: [`送入装订台 ${uploads.length + 1} / ${files.length} · ${part.name} · ${Math.round(done * 100)}%`] } });
        }));
      }
      const { job } = await this.call('pack.compile', {
        ...options, opId: options.opId ?? crypto.randomUUID(),
        ...(uploads.length > 1 ? { uploads } : uploads.length ? { upload: uploads[0] } : {}),
      });
      if (selection === this.selection) {
        this.set({ job: { ...working, id: job, log: [] } });
        this.rememberSelection(job);
        if (this.state.route.at !== 'intake') await this.follow(job);
      } else await this.sync();
    } catch (error) {
      const message = redact((error as Error).message);
      if (selection === this.selection) this.set({ job: before, jobProblem: message });
      else this.toast('error', message);
    }
  }

  private remember(job: JobView) {
    const jobErrors = { ...this.state.jobErrors };
    delete jobErrors[job.id];
    const prior = this.state.jobs[job.id];
    this.set({ jobErrors, jobs: { ...this.state.jobs, [job.id]: job }, ...(this.state.job?.id === job.id ? { job } : {}) });
    if (job.installed !== prior?.installed || job.successorJobId !== prior?.successorJobId ||
        job.handoffState !== prior?.handoffState || job.state !== prior?.state ||
        job.reviewSnapshot?.hash !== prior?.reviewSnapshot?.hash) void this.sync();
  }

  async readJob(id: string): Promise<JobView | undefined> {
    const read = (this.jobReads.get(id) ?? 0) + 1;
    this.jobReads.set(id, read);
    try {
      const job = await this.call('job', { id });
      if (job.id !== id) throw new Error('服务返回了另一份装订记录，请重新查询');
      if (read !== this.jobReads.get(id)) return this.state.jobs[id];
      this.remember(job);
      return job;
    } catch (error) {
      if (read !== this.jobReads.get(id)) return this.state.jobs[id];
      this.set({ jobErrors: { ...this.state.jobErrors, [id]: redact((error as Error).message) } });
      throw error;
    }
  }

  async follow(id: string): Promise<void> {
    const selection = ++this.selection;
    this.set({ jobProblem: '' });
    try {
      const job = await this.readJob(id);
      if (job && selection === this.selection) {
        this.set({ job });
        this.rememberSelection(job.id);
      }
    } catch (error) {
      if (selection === this.selection) this.set({ jobProblem: redact((error as Error).message) });
    }
  }

  async jobAction(op: 'job.handoff' | 'job.resume' | 'job.pause' | 'job.cancel', job: JobView,
    options: Omit<AppApi['job.resume']['in'] & AppApi['job.handoff']['in'], 'id'> = {}) {
    const selection = this.selection;
    try {
      const next = op === 'job.cancel' ? await this.call(op, { id: job.id }) : await this.call(op, {
        id: job.id, attemptId: job.attemptId, workshopRevision: job.workshopRevision, opId: crypto.randomUUID(), ...options,
      });
      // A poll started before the receipt must not undo pause, cancellation or a successor.
      for (const id of new Set([job.id, next.id])) this.jobReads.set(id, (this.jobReads.get(id) ?? 0) + 1);
      this.remember(next);
      if (next.id !== job.id) {
        if (selection === this.selection && this.state.job?.id === job.id && this.state.route.at === 'intake') {
          this.set({ job: next });
          this.rememberSelection(next.id);
        }
        await this.readJob(job.id).catch((error: Error) => this.toast('warning', redact(error.message)));
      }
      return next;
    } catch (error) { this.toast('error', redact((error as Error).message)); }
  }
  /** Installed after this panel was opened: the host has not allowed the card's addresses yet. */
  unreached(card: Pick<CardView, 'csp'> | null | undefined): string[] { if (!card || !Object.keys(BOOT.csp).length) return []; return [...new Set((['resourceDomains', 'frameDomains'] as const).flatMap((key) => (card.csp[key] ?? []).filter((item) => !(BOOT.csp[key] ?? []).includes(item))))]; }
}

export const desk = new Desk();

/** Observation only. Publications and writer handoffs continue on the server after unmount. */
export function useJob(id?: string) {
  const job = useDesk(state => id ? state.jobs[id] : undefined);
  useEffect(() => {
    if (!id) return;
    let live = true, timer = 0;
    const read = async () => {
      let delay = SLOW;
      try {
        const record = await desk.readJob(id);
        if (!live) return;
        if (record?.state === 'running') delay = 700;
        else if (!record?.successorJobId && record?.handoffState && ['queued', 'dispatched', 'reviewing', 'claimed', 'submitted', 'recompiling'].includes(record.handoffState)) delay = QUICK;
      } catch {
        // readJob publishes the cause beside the last known status until a fresh read succeeds.
        if (!live) return;
      }
      if (live) timer = window.setTimeout(read, document.hidden ? 20_000 : delay);
    };
    void read();
    return () => { live = false; window.clearTimeout(timer); };
  }, [id, job?.handoffState, job?.successorJobId]);
  return job;
}
export function useDesk<T>(pick: (state: DeskState) => T): T { return useSyncExternalStore(desk.subscribe, () => pick(desk.get())); }
