/**
 * Plugins as a story sees them. One may speak to the writer, keep tables of its own and show something in the panel;
 * it is switched whenever the player likes, leaves no trace while it is off, and can never cost a scene its words.
 */
import { createHash, randomBytes } from 'node:crypto';
import { isPlainObject, type Json } from '../shared/logic';
import { choiceIn, readMod, wishMod, type ModSettings, type ModView, type ModWish, type StoryModView } from '../shared/mods';
import { Backstage, createTask, type About, type Brief, type Told } from './backstage';
import { aideKey } from './aides';
import { castOf, type Cast } from './compose';
import { Courier, type Doc } from './courier';
import type { Handed, ParadiseEngine } from './engine';
import type { Gift, GivenBack } from './exchange';
import type { LoadedPack } from './packs';
import { Refusal } from './refusal';
import type { Staged, Story } from './story';

/** Where a plugin stands when it is called. */
export interface At {
  engine: ParadiseEngine; story: Story; pack: LoadedPack; cast: Cast; settings: ModSettings;
  /** The scene everything is read from: the one being answered while a packet is made or a scene lands, the one its order is about while the plugin's own agent asks, the latest one otherwise. */
  head: number;
  /** What the conversation this is for has been given already: the writer's present one, or the plugin's own. */
  readonly courier: Courier;
  /** The plugin's own agent is being told what to do, or is asking. */
  readonly backstage: boolean;
  /** What the order was about that this agent has in hand, as its brief put it. */
  readonly about: string;
  /** Somebody is there who could call that agent. */
  readonly staffed: boolean;
  /** Tells every open panel that something of the plugin's own has changed. The card's page hears nothing of it. */
  touch(): void;
  /** Ask for a dispatch after this write. A delay coalesces rapid edits until the next dispatch. */
  ring(delayMs?: number): void;
  /** Extend a pending delayed dispatch while the player is still typing. Does nothing if no delay is armed. */
  hold(delayMs: number): void;
  /** True while a delayed dispatch timer is waiting to coalesce rapid messages. */
  readonly holding: boolean;
  /** Leaves work for whoever answers `rp_task`. It hangs on a scene, the present one unless another is named, and goes when that scene is removed. */
  ask(task: { title: string; prompts: { role: string; content: string }[]; key?: string; input?: Record<string, Json>; turn?: number }): number;
}
export interface ModTask { id: number; key: string; title: string; turn: number; input: Record<string, Json> }
export interface ModCall { op: string; text?: string; id?: number; files?: GivenBack[] }

/** Everything a plugin can be. Each part is called only while the plugin is on; what a part throws is told, and what it wrote is undone, without touching the rest. */
export interface Mod {
  id: string; title: string;
  /** What being on does, and what it costs. */
  line: string;
  /** Its settings as they come. Only these keys, each with a value of the same kind, are ever kept. */
  defaults?: ModSettings;
  /** `CREATE … IF NOT EXISTS` and nothing else. Rows with a `born_turn` go when that scene is removed; joined to `chain` they follow every branch and reroll. */
  tables?: string;
  /** Standing instructions, each sent once per conversation. Their ids begin with `doc:mod:<id>:`. */
  docs?(at: At): Doc[];
  /** What belongs to the scene about to be written. Its documents count as read once the page they are on has gone out; their ids begin with `mod:<id>:`. */
  scene?(at: At, staged: Staged): { text: string; docs?: Doc[] };
  /** Entries (`lore:<id>`) and sections (`sec:<id>`) of the card that do not hold while this is on. Only looks. */
  mute?(at: At): ReadonlySet<string>;
  /** Inside the write that lands a scene: `at.head` is the scene before it, `turn` the new one. Answers with lines for the receipt. */
  land?(at: At, given: unknown, turn: number): string[];
  /** The answer to something left with `at.ask`. Answers with lines for whoever wrote it. */
  task?(at: At, task: ModTask, answer: string, files: Gift[]): string[];
  /** What an agent asks through `rp_mod`: the writer, or with `at.backstage` the plugin's own. */
  tool?(at: At, call: ModCall): string | Told | Promise<string | Told>;
  /** An agent of its own, in a conversation apart from the one the story is written in. */
  aide?: {
    /** Goes into the name of that conversation. */
    title: string;
    /** What there is to do, or nothing. Only looks: it may be asked again before anybody has read the answer. */
    brief(at: At): Brief | null;
    /** A private audience needs its own conversation. Choose it before comparing already delivered documents. */
    recipient?(at: At): string | undefined;
    /** The model for what there is to do now; empty for the one the story is written with. */
    model?(at: At): string;
    /** How many tokens a conversation may hold already and still be the better place for what there is to do now. */
    room?(at: At): number;
    /** Something the agent has to hear before its order is over. Goes along with the next answer it gets, whatever it asked; marks what it says as read. */
    aside?(at: At): string;
  };
  /** What the panel asks. Nobody has looked at the input before. */
  panel?(at: At, op: string, input: unknown): unknown;
  /** The same for what belongs to no story. */
  shelf?(engine: ParadiseEngine, op: string, input: unknown): unknown;
  /** Optional additions to a memory search, scoped to the requested branch. */
  recall?(at: At, query: string): string[];
  /** A change that needs no write, such as a scheduled delivery. */
  stamp?(at: At): string;
  /** What the panel keeps at hand. It travels with every change of the story, so it stays small. Only looks. */
  view?(at: At): Json;
}

type On = Record<string, ModSettings>;
/** What the plugins of one story add to a packet. */
export interface Brought { docs: Doc[]; scenes: { text: string; docs: Doc[] }[] }
type Failed = (mod: Mod, reason: string) => void;
const NONE: ReadonlySet<string> = new Set();
const PHASE = 'mod:';

/** What the writer handed in for the plugins: an object, or the same thing written out. */
function givenOf(value: unknown): Record<string, unknown> {
  if (isPlainObject(value)) return value as Record<string, unknown>;
  if (value === undefined || value === null || value === '') return {};
  if (typeof value === 'string') try { const read = JSON.parse(value) as unknown; if (isPlainObject(read)) return read as Record<string, unknown>; } catch { /* said below */ }
  throw new Refusal('mods 要写成 { 插件编号: 内容 }');
}

export class ModDesk {
  private readonly logged = new Set<string>();
  private readonly delayed = new Map<string, NodeJS.Timeout>();
  readonly backstage: Backstage;
  constructor(private readonly engine: ParadiseEngine, readonly list: readonly Mod[]) { this.backstage = new Backstage(engine, (story, id, courier, order) => this.bench(story, id, courier, order)); }

  // -- Who is on ------------------------------------------------------------------------------

  private layers(story: Story | null): unknown[] { return [this.engine.library.pref('mods'), ...(story ? [story.db.meta().cfg.mods] : [])]; }
  private find(key: string): Mod { const mod = this.list.find((item) => item.id === key || item.title === key); if (!mod) throw new Refusal(`没有插件 ${key}${this.list.length ? `，有的是 ${this.list.map((item) => `${item.id}（${item.title}）`).join('、')}` : ''}`); return mod; }

  /** The plugins at work in a story, and how each is set there. */
  on(story: Story): On {
    if (!this.list.length) return {};
    const layers = this.layers(story);
    return Object.fromEntries(this.list.flatMap((mod) => { const { on, settings } = readMod(mod.id, mod.defaults ?? {}, ...layers); return on ? [[mod.id, settings]] : []; }));
  }
  /** With a story, only that story; without one, what every story starts from. */
  set(story: Story | null, wishes: Record<string, ModWish>): void {
    for (const id of Object.keys(wishes)) this.find(id);
    if (!story) this.engine.library.setPref('mods', wishMod(this.engine.library.pref('mods'), wishes));
    else { const { mods, ...cfg } = story.db.meta().cfg; const next = wishMod(mods, wishes); story.db.set({ cfg: next ? { ...cfg, mods: next } : cfg }); }
    // What a plugin was still having done goes with it: nobody is sent off for something that is switched off by now.
    const { aides } = this.engine.library;
    for (const id of Object.keys(wishes)) for (const row of this.find(id).aide ? aides.open(id) : []) { const key = row.key.slice(0, -id.length - 1); if (this.engine.has(key) && !this.on(this.engine.story(key))[id]) aides.drop(row.key, row.serial); }
  }

  touch(story: Story): void { story.db.setPref('mods:rev', (story.db.pref<number>('mods:rev') ?? 0) + 1); }

  // -- Calling them ---------------------------------------------------------------------------

  private cancelDelay(story: string, mod: string): void {
    const key = aideKey(story, mod);
    clearTimeout(this.delayed.get(key));
    this.delayed.delete(key);
  }

  private at(story: Story, pack: LoadedPack, head: number, mod: Mod, settings: ModSettings, courier?: Courier, about = ''): At {
    // Every time: a write that was taken back takes the tables back too.
    if (mod.tables) story.db.db.exec(mod.tables);
    let held = courier;
    const { backstage, delayed } = this, { id } = story;
    return {
      engine: this.engine, story, pack, cast: castOf(story, pack), settings, head, get courier() { return (held ??= new Courier(story.db, story.db.meta().epoch)); }, backstage: Boolean(courier && courier.epoch < 0), about, get staffed() { return backstage.bell.awake(); },
      touch: () => this.touch(story),
      ring: (delayMs) => {
        this.cancelDelay(id, mod.id);
        if (!delayMs) { setImmediate(() => backstage.bell.ring(id, mod.id)); return; }
        const key = aideKey(id, mod.id);
        this.delayed.set(key, setTimeout(() => {
          this.delayed.delete(key);
          backstage.bell.ring(id, mod.id);
        }, delayMs).unref());
      },
      hold: (delayMs) => {
        const key = aideKey(id, mod.id);
        if (!this.delayed.has(key) || !(delayMs > 0)) return;
        this.cancelDelay(id, mod.id);
        this.delayed.set(key, setTimeout(() => {
          this.delayed.delete(key);
          backstage.bell.ring(id, mod.id);
        }, delayMs).unref());
      },
      get holding() { return delayed.has(aideKey(id, mod.id)); },
      ask: (task) => {
        this.touch(story);
        const turn = task.turn ?? head;
        const target = task.turn === undefined ? head : (story.db.chain(head).includes(turn) ? head : turn);
        return createTask(story, {
          key: task.key ?? `${mod.id}-${randomBytes(4).toString('hex')}`,
          program: '', phase: PHASE + mod.id, turn, baseTurn: turn, targetBranch: target,
          title: task.title, prompts: task.prompts, schema: null, input: task.input ?? {},
        });
      },
    };
  }
  /** Asks one thing of each plugin that is on; one that fails is reported and the others go on. */
  private each<T>(on: On, ask: (mod: Mod, settings: ModSettings) => T, failed: Failed): T[] {
    return this.list.flatMap((mod) => {
      const settings = on[mod.id];
      if (!settings) return [];
      try { return [ask(mod, settings)]; } catch (error) {
        const reason = (error as Error).message || String(error);
        // The panel looks every few seconds; the same fault is written down once.
        if (!(error instanceof Refusal) && !this.logged.has(`${mod.id} ${reason}`)) { this.logged.add(`${mod.id} ${reason}`); process.stderr.write(`[paradise-tavern] 插件 ${mod.id}：${(error as Error).stack ?? error}\n`); }
        failed(mod, reason);
        return [];
      }
    });
  }

  /** What of the card gives way to the plugins. */
  mute(story: Story, pack: LoadedPack, head: number, on: On = this.on(story), failed: Failed = () => undefined): ReadonlySet<string> {
    const sets = this.each(on, (mod, settings) => (mod.mute ? mod.mute(this.at(story, pack, head, mod, settings)) : NONE), failed).filter((set) => set.size);
    return sets.length ? new Set(sets.flatMap((set) => [...set])) : NONE;
  }
  bring(story: Story, pack: LoadedPack, staged: Staged, courier: Courier, on: On, failed: Failed): Brought {
    const out: Brought = { docs: [], scenes: [] };
    this.each(on, (mod, settings) => story.db.attempt(() => {
      const at = this.at(story, pack, staged.base, mod, settings, courier);
      const docs = mod.docs?.(at) ?? [];
      const scene = mod.scene?.(at, staged);
      for (const [list, prefix] of [[docs, `doc:mod:${mod.id}:`], [scene?.docs ?? [], `mod:${mod.id}:`]] as const) for (const doc of list) if (!doc.id.startsWith(prefix)) throw new Error(`文档编号 ${doc.id} 要以 ${prefix} 开头`);
      out.docs.push(...docs);
      if (scene) out.scenes.push({ text: scene.text.trim(), docs: scene.docs ?? [] });
    }), failed);
    return out;
  }
  /** Inside the write that lands the scene. `on` is what the draft remembers: whoever was told how to write something may hand it in, whatever the switches say by now. */
  land(story: Story, pack: LoadedPack, head: number, turn: number, on: On, value: unknown): string[] {
    const lines: string[] = [];
    let given: Record<string, unknown> = {};
    try { given = givenOf(value); } catch (error) { lines.push(`插件的内容没有收：${(error as Error).message}`); }
    for (const id of Object.keys(given)) if (!on[id]) lines.push(`插件「${this.list.find((mod) => mod.id === id)?.title ?? id}」没有开，交给它的内容没有收。`);
    this.each(on, (mod, settings) => { if (mod.land) lines.push(...story.db.attempt(() => mod.land!(this.at(story, pack, head, mod, settings), given[mod.id], turn))); }, (mod, reason) => lines.push(`插件「${mod.title}」没有记上这一幕：${reason}。正文与状态不受影响。`));
    return lines.filter((line) => line.trim());
  }

  /** One plugin by name, for something asked of it alone. */
  private bench(story: Story, id: string, courier?: Courier, order?: About): { mod: Mod; at: At } {
    const mod = this.find(id);
    const settings = this.on(story)[mod.id];
    if (!settings) throw new Refusal(`插件「${mod.title}」没有开`);
    const { pack, problem } = this.engine.packOf(story);
    if (!pack) throw new Refusal(problem);
    return { mod, at: this.at(story, pack, order?.head ?? story.head, mod, settings, courier, order?.about) };
  }
  /** A plugin with an agent of its own, for whoever is about to call that agent. */
  staff(story: Story, id: string): { mod: Mod; model: string } {
    const { mod, at } = this.bench(story, id);
    if (!mod.aide) throw new Refusal(`插件「${mod.title}」没有自己的对话`);
    // A manual dispatch or a follow-up can get here before the pending batch's timer.
    this.cancelDelay(story.id, mod.id);
    return { mod, model: mod.aide.model?.(at) ?? '' };
  }
  /** The plugins at work here that keep an agent. */
  keeping(story: Story): string[] { if (!this.list.some((mod) => mod.aide)) return []; const on = this.on(story); return this.list.filter((mod) => mod.aide && on[mod.id]).map((mod) => mod.id); }

  /** `order` is the number of the order the plugin's own agent has in hand; the writer has none. */
  async tool(story: Story, id: string, call: ModCall, order = 0): Promise<string | Handed> {
    const { mod, at } = this.bench(story, id);
    if (order) return this.backstage.tool(story, mod.id, order, call);
    if (!mod.tool) throw new Refusal(`插件「${mod.title}」不用 rp_mod`);
    const told = await mod.tool(at, call);
    return typeof told === 'string' ? told : told.images?.length ? { text: told.text, images: told.images } : told.text;
  }
  async panel(story: Story | null, id: string, op: string, input: unknown): Promise<unknown> {
    const none = (mod: Mod) => new Refusal(`插件「${mod.title}」没有这项操作`);
    if (!story) { const mod = this.find(id); if (!mod.shelf) throw none(mod); return mod.shelf(this.engine, op, input); }
    const { mod, at } = this.bench(story, id);
    if (!mod.panel) throw none(mod);
    return mod.panel(at, op, input);
  }

  // -- Work left for an agent -----------------------------------------------------------------

  owns(phase: unknown): boolean { return String(phase).startsWith(PHASE); }
  /** The plugins whose tasks are to be seen, by the name their tasks carry. The others' wait out of sight. */
  asking(story: Story): Map<string, Mod> { const on = this.on(story); return new Map(this.list.filter((mod) => on[mod.id]).map((mod) => [PHASE + mod.id, mod])); }
  answer(story: Story, phase: unknown, task: ModTask, answer: string, files: Gift[]): string[] {
    const { mod, at } = this.bench(story, String(phase).slice(PHASE.length));
    return mod.task?.(at, task, answer, files) ?? [];
  }

  // -- For the panel --------------------------------------------------------------------------

  listed(): ModView[] { const layers = this.layers(null); return this.list.map((mod) => ({ id: mod.id, title: mod.title, line: mod.line, ...readMod(mod.id, mod.defaults ?? {}, ...layers) })); }

  /** Only plugins that are on here, or that this story has decided about. With neither, the story says nothing of plugins at all. */
  views(story: Story, pack: LoadedPack | null): Record<string, StoryModView> | undefined {
    const layers = this.layers(story);
    const out: Record<string, StoryModView> = {};
    for (const mod of this.list) { const said = choiceIn(layers[1], mod.id); const { on, settings } = readMod(mod.id, mod.defaults ?? {}, ...layers); if (on || said.on !== undefined || said.settings) out[mod.id] = { on, own: said.on ?? null, settings }; }
    if (!Object.keys(out).length) return undefined;
    if (pack) this.each(Object.fromEntries(Object.entries(out).flatMap(([id, item]) => (item.on ? [[id, item.settings]] : []))), (mod, settings) => { if (mod.aide) out[mod.id]!.aide = this.backstage.view(story, mod.id); if (mod.view) out[mod.id]!.view = mod.view(this.at(story, pack, story.head, mod, settings)); }, (mod, reason) => { out[mod.id]!.problem = reason; });
    return out;
  }
  recall(story: Story, head: number, query: string): string[] {
    const pack = this.engine.packOf(story).pack;
    const lines: string[] = [];
    if (pack) this.each(this.on(story), (mod, settings) => {
      if (mod.recall) lines.push(...mod.recall(this.at(story, pack, head, mod, settings), query));
    }, (mod, reason) => lines.push(mod.title + '检索失败：' + reason));
    return lines;
  }

  /** Differs whenever `views` may. Empty while there is nothing to show. */
  stamp(story: Story): string {
    if (!this.list.length) return '';
    const own = story.db.meta().cfg.mods ?? null;
    const on = this.on(story);
    const aides = this.list.flatMap((mod) => (mod.aide && on[mod.id] ? [this.backstage.view(story, mod.id)] : []));
    const marks = this.each(on, (mod, settings) => {
      if (!mod.stamp) return '';
      const pack = this.engine.packOf(story).pack;
      return pack ? mod.stamp(this.at(story, pack, story.head, mod, settings)) : '';
    }, () => { /* already reported by each */ });
    return own || Object.keys(on).length ? `~${createHash('sha1').update(JSON.stringify([own, on, story.db.pref('mods:rev') ?? 0, ...aides, ...marks])).digest('hex').slice(0, 10)}` : '';
  }
}
