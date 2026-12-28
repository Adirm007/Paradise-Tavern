/** Decides which conversation a pass phrase belongs in and has the courier take it there. One phrase said anywhere settles it for a story; nobody carries the second one by hand. */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { isModel, isTalk, type Talk } from '../courier/host';
import { aideKey } from '../core/aides';
import { titleOf } from '../core/db';
import { Refusal, type ParadiseEngine } from '../core/engine';
import type { AppApi, Carried, JobView, WriterView } from '../shared/api';
import { redact } from '../sandbox/diagnostics';
import { familyOf, readHabit, TIERS } from '../shared/courier';
import { aideOf, compileOf, errandOf, type Errand } from '../shared/phrases';
import { Asleep, type Post } from './post';

const NAME = '乐园书库';
const ASLEEP: Carried = { done: false, why: 'asleep', text: '信使没有在岗，这一句要自己发。' };
/** How long a look at a conversation stays good: closely while a line is waiting there, now and then otherwise. */
const WATCHING = 3500;
const RESTING = 180_000;
/** A second press this soon is the same press. */
const TWICE = 2500;
/** With nobody there to look, an agent that has been quiet for this long is taken to have stopped. */
const SILENT = 10 * 60_000;
type Send = AppApi['writer.send']['in'];
export type Delivery = Carried & { conversation?: string };

export class Errands {
  private readonly seen = new Map<string, { state: WriterView['state']; at: number }>();
  /** A slow host can hear a line long before it acknowledges delivery. Keep sentAt for the hook. */
  private readonly delivered = new Map<string, { conversation: string; receipt: string; at: number }>();
  /** Orders that were left lying while nobody was there to carry them, and have been seen to since. */
  private readonly caught = new Set<string>();
  private line: Promise<unknown> = Promise.resolve();
  constructor(private readonly engine: ParadiseEngine, private readonly post: Post, private readonly hasJob?: (id: string) => boolean) {
    engine.mods.backstage.bell = { awake: () => this.post.awake, ring: (story, mod) => { void this.ring({ story, mod }).catch((error: Error) => { if (!(error instanceof Refusal)) process.stderr.write(`[paradise-tavern] 后台 ${mod}：${error.stack ?? error}\n`); }); }, seen: (conversation) => this.seen.get(conversation)?.state ?? '' };
  }

  get awake(): boolean { return this.post.awake; }

  private deliveredTo(target: string, conversation: string, receipt: string): void {
    if (!target) return;
    const at = Date.now();
    // Keep completion order so old stories and jobs leave the cache as the window moves.
    for (const [id, last] of this.delivered) {
      if (at - last.at < TWICE) break;
      this.delivered.delete(id);
    }
    this.delivered.delete(target);
    this.delivered.set(target, { conversation, receipt, at });
  }

  /** One after another: two at once would open two conversations for the same story. */
  private queue(work: () => Promise<Delivery>): Promise<Delivery> { const next = this.line.then(work); this.line = next.catch(() => undefined); return next; }
  /** Old writer.send callers go through the same persistent reservation as job.handoff. */
  compileRoute?: (input: Send) => Promise<Delivery>;
  send(input: Send): Promise<Delivery> {
    const target = errandOf(input.phrase);
    if (target?.errand === 'compile' && target.key.startsWith('job:') && this.compileRoute && this.awake) return this.compileRoute(input);
    return this.queue(() => this.carry(input));
  }
  dispatch(input: Send, current: () => boolean): Promise<Delivery> {
    return this.queue(() => this.carry(input, current));
  }
  /** Has a plugin's own agent come and look. Nobody is asked where to: it has its own conversation, and gets one when it has none. */
  ring(input: AppApi['mod.ring']['in']): Promise<Carried> { return this.queue(() => this.call(input)); }

  private async call({ story: id, mod: name, fresh }: AppApi['mod.ring']['in']): Promise<Carried> {
    const story = this.engine.story(id);
    const { library, mods } = this.engine;
    const { mod, model: asked } = mods.staff(story, name);
    const key = aideKey(story.id, mod.id);
    const home = library.writers.of(story.id);
    const known = library.writers.of(key);
    // Somebody may have carried a line by hand to where the story is written. That conversation is not for this.
    const own = known && known.conversation !== home?.conversation ? known : null;
    const personal = !!mod.aide?.recipient;
    /** Null: it is gone. Undefined: nobody could look. */
    const talk = own && this.post.awake ? await this.post.look(own.conversation).catch(() => undefined) : undefined;
    const row = library.aides.of(key);
    const working = row?.state === 'taken' && (talk ? talk.busy : talk === undefined && Date.now() - row.at < SILENT);
    const there: Carried = { done: true, title: own?.title ?? '', model: own?.want ?? '', opened: false };
    if (working && library.aides.ring(key)) return there;
    const where = personal && !fresh ? undefined : !own || fresh || talk === null || talk?.archived || mods.backstage.tired(story, mod.id) ? '' : own.conversation;
    const order = await story.exclusive(async () => mods.backstage.order(story, mod.id, where));
    if (!order) return there;
    if (!this.post.awake) return ASLEEP;
    // The line that carries it is still waiting for its turn over there; what it leads to has just been brought up to date.
    if (order.again && talk?.busy && own?.sent === `${mod.id} · ${order.order}`) return there;
    const model = asked || home?.want || home?.model;
    const route = personal ? (order.conversation ? { to: order.conversation } : { fresh: true }) : where ? {} : { fresh: true };
    const sent = await this.carry({ phrase: order.phrase, story: story.id, ...(model ? { model } : {}), ...route });
    // A saved destination may have disappeared while another recipient was active. Rebuild
    // with a clean document ledger before opening a conversation in its place.
    if (!fresh && personal && order.conversation && !sent.done && sent.why === 'gone') return this.call({ story: id, mod: name, fresh: true });
    return sent;
  }

  private async carry(input: Send, current?: () => boolean): Promise<Delivery> {
    const found = errandOf(input.phrase);
    if (!found) throw new Refusal('这不是乐园书库的口令');
    const { errand, key } = found;
    // The only phrase with room for words of somebody's own: it has to name something that is really on this disk.
    const order = errand === 'compile' ? compileOf(input.phrase) : null;
    let compileKey = '';
    if (order) {
      const jobId = key.startsWith('job:') ? key.slice(4) : '';
      const job = jobId && this.engine.library.pref<JobView>('compile:job:' + jobId);
      const ok = jobId ? (this.hasJob ? this.hasJob(jobId) : !!job) : order.intent === 'repair' && path.isAbsolute(key) && existsSync(key);
      if (!ok) throw new Refusal('找不到要补编译的那张卡');
      if (jobId) compileKey = 'compile:' + (job && job.rootJobId || jobId);
      if (input.to && !isTalk(input.to)) throw new Refusal('对话编号不对');
      if (input.model && !isModel(input.model)) throw new Refusal('模型名不对');
    }
    const stopped = (): Carried => ({ done: false, why: 'refused', text: '该次交接已暂停、取消或由后继接手' });
    if (current && !current()) return stopped();
    if (!this.post.awake) return ASLEEP;
    const { library } = this.engine;
    const { writers } = library;
    const aide = errand === 'aide' ? aideOf(input.phrase)! : null;
    const owner: Record<Errand, string | null | undefined> = { turn: library.sessionOf(key), relay: library.sessionOf(key), digest: key, task: input.story, compile: null, aide: aide?.story };
    const story = owner[errand] ? this.engine.story(owner[errand]) : null;
    /** Reading an old text through is work about a story, not the writing of it: it leaves the story's own conversation alone. So does everything a plugin has done for itself. */
    const mine = compileKey || (!story || errand === 'digest' ? '' : aide ? aideKey(story.id, aide.mod) : story.id);
    const receipt = compileKey ? input.phrase : key;
    const note = (model: string) => { if (mine && errand !== 'task') writers.carry(mine, receipt, model); };
    const writer = mine ? writers.of(mine) : null;
    const here = errand === 'turn' || errand === 'task' || errand === 'aide' || !!compileKey;
    if (writer && (!input.to || (aide && input.to === writer.conversation)) && !input.fresh && writer.sent === receipt) {
      const last = this.delivered.get(mine);
      const now = Date.now();
      const repeated = now - writer.sentAt < TWICE ||
        (last?.conversation === writer.conversation && last.receipt === receipt && now - last.at < TWICE);
      if (compileKey ? !current : repeated) return { done: true, title: writer.title, model: writer.want, opened: false, ...(compileKey && { conversation: writer.conversation }) };
    }
    try {
      const to = input.fresh ? '' : input.to ?? (here ? writer?.conversation ?? '' : '');
      if (to) {
        const talk = await this.post.look(to);
        if (talk && !talk.archived) {
          if (current && !current()) return stopped();
          const model = input.model ?? (writer?.conversation === to ? writer.want || writer.model : '');
          if (mine) writers.bind(mine, to, talk.title);
          note(model);
          try { await this.post.send({ to, phrase: input.phrase, model }); }
          catch (error) {
            if (mine) { writers.undo(mine, receipt); this.delivered.delete(mine); }
            throw error;
          }
          this.deliveredTo(mine, to, receipt);
          this.seen.delete(to);
          return { done: true, title: talk.title, model, opened: false, ...(compileKey && { conversation: talk.id }) };
        }
        if (writer?.conversation === to) { writers.forget(mine); this.delivered.delete(mine); }
        if (input.to) return { done: false, why: 'gone', text: '那段对话刚刚被删掉或归档了。' };
      }
      // A new conversation shows up among the player's own and spends their allowance: how it is written was settled once, or is asked now.
      const habit = readHabit(library.pref('ui.writer'));
      const main = errand === 'turn' || errand === 'task' || errand === 'relay';
      const model = input.model ?? (writer?.want || writer?.model || habit.model || (main ? writers.lastMain() : writers.models()[0]) || '');
      if (!input.fresh && !aide && (!model || (here && habit.way !== 'new' && !(compileKey && input.model)))) return to ? { done: false, why: 'gone', text: '原来那段对话已经删掉或归档了。' } : { done: false, why: 'choose', text: compileKey ? '尚未选择接手首编的主笔对话或模型' : '' };
      // A pinned ID may no longer exist after a plan or account change. Never silently replace it.
      if (main && model && !TIERS.some(item => item.id === model) && !familyOf(await this.models({}), model)) {
        return { done: false, why: 'choose', text: `模型 ${model} 已不在当前账号的清单里，请重新选择。` };
      }
      const recipient = aide && story ? this.engine.mods.backstage.recipientLabel(story, aide.mod) : '';
      const title = `${NAME} · ${!story ? input.phrase.split(' ')[0] : errand === 'digest' ? `整理《${titleOf(story.db.meta())}》` : aide ? `《${titleOf(story.db.meta())}》${this.role(aide.mod)}` : titleOf(story.db.meta())}${recipient ? ' · ' + recipient : ''}`;
      const near = await this.near();
      if (current && !current()) return stopped();
      const talk = await this.post.open({ phrase: input.phrase, title, model, project: near?.project ?? '', environment: near?.environment ?? '' });
      if (!talk?.id) throw new Error('宿主未返回对话编号');
      if (aide) library.aides.house(mine, aide.serial, talk.id);
      const actualTitle = compileKey && talk.title || title;
      if (mine) writers.bind(mine, talk.id, actualTitle);
      note(model);
      this.deliveredTo(mine, talk.id, receipt);
      return { done: true, title: actualTitle, model, opened: true, ...(compileKey && { conversation: talk.id }) };
    } catch (error) {
      if (error instanceof Asleep) return ASLEEP;
      return { done: false, why: 'refused', text: `信使没能送到：${redact((error as Error).message)}` };
    }
  }

  /** What the agent of a plugin is called. */
  private role(mod: string): string { const { list } = this.engine.mods; return list.find((item) => item.id === mod)?.aide?.title ?? '后台'; }

  /** A conversation that did work for us before: a new one goes into the same project, where the player's permissions already hold. */
  private async near(): Promise<Talk | null> { for (const id of this.engine.library.writers.places(4)) { const talk = await this.post.look(id).catch(() => null); if (talk) return talk; } return null; }

  async list(): Promise<AppApi['writer.list']['out']> {
    const { writers } = this.engine.library;
    const models = writers.models(), lastModel = writers.lastMain();
    try {
      const talks = await this.post.recent();
      const titles = new Map(this.engine.sessions().map((item) => [item.id, item.title]));
      const writes = new Map(writers.all().map((item) => { const [story = '', mod] = item.story.split('/'); const title = titles.get(story); return [item.conversation, title && mod ? `${title} · ${this.role(mod)}` : title ?? '']; }));
      return { awake: true, talks: talks.map((item) => ({ id: item.id, title: item.title, at: item.at, busy: item.busy, story: writes.get(item.id) ?? '' })), models, lastModel };
    } catch (error) { if (error instanceof Asleep) return { awake: false, talks: [], models, lastModel }; throw new Refusal(`没能取到最近的对话：${(error as Error).message}`); }
  }

  async models({ refresh }: AppApi['writer.models']['in']): Promise<AppApi['writer.models']['out']> {
    try { return await this.post.models(refresh); }
    catch (error) { throw new Refusal(`没能读取 Antigravity 的可用模型：${redact((error as Error).message)}`); }
  }

  async set(input: AppApi['writer.set']['in']): Promise<void> {
    const story = this.engine.story(input.story);
    const { writers } = this.engine.library;
    if (input.to === null) { writers.forget(story.id); this.delivered.delete(story.id); return; }
    if (input.to !== undefined) {
      if (!isTalk(input.to)) throw new Refusal('对话编号不对');
      const talk = await this.post.look(input.to).catch((error: Error) => { throw new Refusal(error.message); });
      if (!talk) throw new Refusal('那段对话已经不在了');
      writers.bind(story.id, talk.id, talk.title);
    }
    if (input.model !== undefined) { if (!isModel(input.model)) throw new Refusal('模型名不对'); writers.want(story.id, input.model); }
  }

  view(id: string, waiting: { token: string; at: number } | null): WriterView | null {
    const writer = this.engine.library.writers.of(id);
    if (!writer) return null;
    const { conversation, title, model, want, sent, sentAt, heard, heardAt } = writer;
    const named = want && !TIERS.some((item) => item.id === want);
    // A ticket handed over after the line was written takes the line along with it.
    const covers = (phrase: string, at: number) => Boolean(waiting) && (phrase === waiting!.token || (phrase.startsWith('RLY-') && at >= waiting!.at));
    // A change for the next scene is not evidence that the last request was refused.
    // On creation the hook can run before the courier is told the new conversation ID.
    const missed = named && model && want !== model && sent === heard && covers(sent, sentAt) ? want : '';
    return { conversation, title, model, want, missed, sent: covers(sent, sentAt), heard: covers(heard, heardAt), sentAt, heardAt, state: this.seen.get(conversation)?.state ?? '' };
  }

  /** Keeps an eye on the conversations of a story while something is waiting there, so an agent who has stopped is noticed from here. The panel's next look brings it in. */
  tend(id: string): void {
    if (!this.post.awake) return;
    const story = this.engine.story(id);
    this.watch(id, Boolean(story.waiting()));
    for (const mod of this.engine.mods.keeping(story)) {
      const row = this.engine.library.aides.of(aideKey(id, mod));
      if (!row) continue;
      this.watch(row.key, row.state !== 'idle');
      const name = `${row.key}#${row.serial}`;
      // Written while there was no courier: it goes out now, once.
      if (row.state !== 'out' || Date.now() - row.at < WATCHING || this.caught.has(name) || this.engine.library.writers.of(row.key)?.sent.endsWith(`#${row.serial}`)) continue;
      this.caught.add(name);
      this.engine.mods.backstage.bell.ring(id, mod);
    }
  }
  private watch(id: string, waiting: boolean): void {
    const { writers } = this.engine.library;
    const writer = writers.of(id);
    if (!writer) return;
    const known = this.seen.get(writer.conversation);
    if (known && Date.now() - known.at < (waiting ? WATCHING : RESTING)) return;
    this.seen.set(writer.conversation, { state: known?.state ?? '', at: Date.now() });
    void this.post.look(writer.conversation).then((talk) => {
      this.seen.set(writer.conversation, { state: !talk || talk.archived ? 'gone' : talk.busy ? 'busy' : 'idle', at: Date.now() });
      if (talk?.title && talk.title !== writer.title && writers.of(id)?.conversation === talk.id) writers.name(id, talk.title);
    }).catch(() => undefined);
  }
}
