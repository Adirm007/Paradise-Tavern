/** Local, branch-scoped event agenda. The caller settles the returned tree before committing its journal. */
import type { BeliefInput, CardMechanism, CharacterBelief, EffectivePackMeta, ReadWriteDeps, ScheduleInput, TaskProgress, WorldSchedule } from '../shared/evolution';
import { formatPath, parsePath, isPlainObject, LogicError, test, type Json } from '../shared/logic';
import { stateAddressKey, type StateAddress } from '../shared/pack';
import { applyOp, type StateOp } from '../shared/state-ops';
import { toJson } from '../shared/values';
import { backgroundTask, cancelTask, createTask, reviewTask, supersedeTask, taskAnswerIssue } from './backstage';
import { castOf, chatOf, seedNumber, templateBase } from './compose';
import type { Row } from './db';
import { digest } from './effective-pack';
import { effectiveLore, type LorePatch } from './lore';
import type { LoadedPack } from './packs';
import { loreAudience, perceived, Perspective, savePerspective, type PerspectiveSnapshot } from './perspective';
import type { BoundGeneration, PhaseOutcome, ScriptStore } from './programs';
import { runStage, stageErrors } from './stage-runner';
import { primaryStore } from '../sandbox/protocol';
import { diffState, diffTrees, type Change, type Tree } from './state';
import type { Story } from './story';
import { TemplateHost } from './template-env';

export type Decision = 'information' | 'blocked' | 'choice';
/** Optional generic agenda data in ScheduleInput.payload. Card terms and units belong to the pack. */
interface AgendaData {
  decision?: Decision; every?: number; until?: number;
  resultSchema?: Json;
  ops?: StateOp[]; next?: ScheduleInput[]; beliefs?: BeliefInput[];
}
export interface WorldStep {
  replay?: Record<string, unknown>;
  tree?: Tree; next?: ScheduleInput[]; beliefs?: BeliefInput[]; decision?: Decision; reason?: string;
  fired?: string[]; script?: PhaseOutcome; triggered?: string[]; changes?: Change[];
  store?: ScriptStore; globals?: Tree; symbols?: Tree; notices?: string[];
}
export interface WorldContext {
  head: number; until: number; now: number; signal?: AbortSignal;
  beliefs: ReturnType<typeof perceived>[]; perspective?: string;
}
export interface AdvanceOptions {
  previous?: WorldAdvance; triggered?: string[]; turnToken?: string;
  beliefs?: BeliefInput[]; lore?: WorldAdvance['lore'];
  tree?: Tree; pack?: LoadedPack; store?: ScriptStore; globals?: Tree; symbols?: Tree;
  signal?: AbortSignal; onProgress?: (progress: TaskProgress) => void;
  run?: (item: WorldSchedule, tree: Tree, context: WorldContext) => WorldStep | Promise<WorldStep>;
  /** Inputs from a draft can be tried without inserting training or story data. */
  schedules?: ScheduleInput[];
}
export interface WorldEvent { schedule: WorldSchedule; changes: Change[]; fired: string[]; decision?: Decision; reason?: string; snapshotId?: string; effective?: EffectivePackMeta }
type JournalEntry = { input: ScheduleInput; status: string; next?: ScheduleInput[]; decision?: Decision; reason?: string;
  snapshotId?: string; snapshot?: PerspectiveSnapshot; replay?: Record<string, unknown>; generation?: BoundGeneration };
export interface WorldAdvance {
  storyId: string; head: number; until: number; stamp: string; sourceStamp: string;
  tree: Tree; store: ScriptStore; globals: Tree; symbols: Tree;
  events: WorldEvent[]; decisions: WorldEvent[]; journal: JournalEntry[]; beliefs: BeliefInput[];
  effects: Json[]; lore: PhaseOutcome['lore']; notices: string[];
  triggered: string[]; turnToken?: string; effective?: EffectivePackMeta;
  delta: { events: WorldEvent[]; changes: Change[]; beliefs: BeliefInput[]; lore: PhaseOutcome['lore']; effects: Json[]; notices: string[] };
  submitted: string[]; suppliedBeliefs: BeliefInput[]; baseLore: PhaseOutcome['lore'];
}

const dataOf = (s: ScheduleInput): AgendaData => isPlainObject(s.payload) ? s.payload as AgendaData : {};
const validate = (input: ScheduleInput) => {
  if (!input.key?.trim() || !Number.isFinite(input.due)) throw new Error('排程需要非空 key 和有限世界时标 due');
};
function decode(row: Row): WorldSchedule {
  const stored = JSON.parse(row.payload);
  const wrapped = stored?.format === 'agenda/v1';
  return {
    id: row.id, bornTurn: row.born_turn, key: row.key, due: row.due, action: row.action || undefined, event: row.event || undefined,
    params: JSON.parse(row.params), perspective: row.perspective || undefined, revisionId: row.revision_id || undefined,
    deps: JSON.parse(row.deps), status: row.status, createdAt: row.created_at,
    payload: wrapped ? stored.value : stored, when: wrapped ? stored.when : stored?.when,
  };
}
function successors(item: ScheduleInput, additional: ScheduleInput[] = []): ScheduleInput[] {
  const data = dataOf(item);
  const plans = [...(data.next ?? []), ...additional];
  if (data.every !== undefined) {
    const due = item.due + data.every;
    if (!(due > item.due)) throw new LogicError('stalled', `排程 ${item.key} 的时标未推进`);
    if (data.until === undefined || due <= data.until) plans.push({ ...item, due });
  }
  return plans.map(next => {
    validate(next);
    if (next.due < item.due) throw new LogicError('stalled', `排程 ${item.key} 的后继时间倒退`);
    return { ...next, revisionId: next.revisionId ?? item.revisionId };
  });
}

/** The host emits full address keys for explicit variable calls and store+path
 * keys for property reads. Both refer to identical literal path segments. */
export function dependencyAddress(key: string): StateAddress | undefined {
  if (key.startsWith('store:[')) {
    const [system, scope, path] = JSON.parse(key.slice(6));
    if (typeof system === 'string' && typeof scope === 'string' && Array.isArray(path) && path.every(p => typeof p === 'string'))
      return { system, scope, path };
    throw new Error('变量依赖地址无效');
  }
  if (!key.startsWith('stores:{')) return;
  const m = /^stores:(\{(?:[^"{}]|"(?:[^"\\]|\\.)*")*\}):(.*)$/s.exec(key);
  if (!m) throw new Error('变量依赖地址无效');
  const { system, scope } = JSON.parse(m[1]!);
  return { system, scope, path: parsePath(m[2]!) };
}

function conflicts(a?: ReadWriteDeps, b?: ReadWriteDeps) {
  if (!a || !b || !a.reads.length && !a.writes.length || !b.reads.length && !b.writes.length) return false;
  const intersects = (left: string, right: string) => {
    const l = dependencyAddress(left), r = dependencyAddress(right);
    if (l && r) return l.system === r.system && l.scope === r.scope &&
      l.path.every((p, i) => i >= r.path.length || p === r.path[i]);
    const [x, y] = [left, right].map(path => path.replace(/^state[:.]/, '')) as [string, string];
    return x === '*' || y === '*' || x === y || x.startsWith(y + '.') || y.startsWith(x + '.') || x.startsWith(y + '[') || y.startsWith(x + '[');
  };
  return a.writes.some(x => [...b.reads, ...b.writes].some(y => intersects(x, y))) ||
    b.writes.some(y => a.reads.some(x => intersects(x, y)));
}

/** One live slot per key. Updates append rows, even cancellation and completion. */
export class WorldSim {
  constructor(readonly story: Story) {}

  list(head = this.story.head): WorldSchedule[] {
    const { db } = this.story;
    db.useBranch(head);
    return db.all(`SELECT * FROM (SELECT w.*, row_number() OVER(PARTITION BY w.key ORDER BY c.depth DESC,w.id DESC) AS pos
      FROM world_schedules w JOIN chain c ON c.id=w.born_turn) WHERE pos=1 ORDER BY due,id`).map(decode);
  }
  private write(turn: number, input: ScheduleInput, status: string): number {
    validate(input);
    const { db } = this.story;
    if (turn && !db.one('SELECT 1 FROM turns WHERE id=?', turn)) throw new Error('排程所在的幕已删除');
    return db.run(`INSERT INTO world_schedules(key,born_turn,due,event,action,params,perspective,revision_id,deps,status,payload,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, input.key, turn, input.due, input.event ?? '', input.action ?? '', JSON.stringify(input.params ?? {}),
      input.perspective ?? '', input.revisionId ?? '', JSON.stringify(input.deps ?? { reads: [], writes: [] }), status,
      JSON.stringify({ format: 'agenda/v1', value: input.payload, when: input.when }), Date.now());
  }
  schedule(turn: number, input: ScheduleInput): number {
    return this.story.db.tx(() => {
      const { db } = this.story;
      db.useBranch(turn);
      const slot = db.one(`SELECT w.* FROM world_schedules w JOIN chain c ON c.id=w.born_turn
        WHERE w.key=? ORDER BY c.depth DESC,w.id DESC LIMIT 1`, input.key);
      if (slot?.status === 'waiting') this.withdraw(turn, decode(slot));
      return this.write(turn, input, 'pending');
    });
  }
  private withdraw(turn: number, scheduled: WorldSchedule) {
    const { db } = this.story;
    const task = db.one("SELECT id,target_branch FROM tasks WHERE story_id=? AND key=? AND phase='world' AND cancelled=0",
      this.story.id, 'world:' + scheduled.id);
    if (task?.target_branch === turn) cancelTask(this.story, task.id);
    else this.write(turn, scheduled, 'cancelled');
  }
  /** Close only the exact waiting incarnation. An old callback cannot close a later slot with the same key. */
  retire(turn: number, taskId: number, status: 'cancelled' | 'invalidated' | 'replaced'): boolean {
    const row = this.story.db.one("SELECT input FROM tasks WHERE id=? AND story_id=? AND phase='world'", taskId, this.story.id);
    if (!row) return false;
    const { scheduleId } = JSON.parse(row.input);
    const scheduled = this.list(turn).find(s => s.id === scheduleId && s.status === 'waiting');
    if (!scheduled) return false;
    this.write(turn, scheduled, status);
    return true;
  }
  cancel(turn: number, key: string): boolean {
    const scheduled = this.list(turn).find(item => item.key === key);
    if (!scheduled || !['pending', 'waiting'].includes(scheduled.status)) return false;
    this.withdraw(turn, scheduled);
    return true;
  }
  /** Waiting decisions retain their original slot and frozen lookup. Pending actions get a
   * successor binding so a rewind can still execute the original revision. */
  migrate(turn: number, schedules: WorldSchedule[], revisions: Record<string, string>) {
    for (const item of schedules) {
      const revisionId = item.revisionId && revisions[item.revisionId];
      if (item.status === 'pending' && revisionId) this.write(turn, { ...item, revisionId }, 'pending');
    }
  }
  install(turn: number, mechanisms: readonly CardMechanism[] = [], revisionByMechanism: Record<string, string> = {}) {
    return this.story.db.tx(() => {
      const pov = new Perspective(this.story, turn);
      for (const m of mechanisms) {
        for (const entry of m.schedules ?? []) this.schedule(turn, { ...entry, revisionId: entry.revisionId ?? revisionByMechanism[m.id], deps: entry.deps ?? m.deps });
        for (const belief of m.beliefs ?? []) pov.record(belief);
      }
    });
  }

  private runtime(head: number, pack: LoadedPack) {
    const cast = castOf(this.story, pack);
    const chats = new Map<string, ReturnType<typeof chatOf>>();
    const edits = new Map<number, ReturnType<Story['loreEdits']>>();
    const depth = this.story.turn(head)?.depth ?? 0;
    const chatFor = (actor: string | undefined, due: number, beliefs: CharacterBelief[]) => {
      const pov = new Perspective(this.story, head, actor, { due });
      const uncertain = actor ? new Set(beliefs.flatMap(b => b.kind !== 'fact' && b.memId ? [b.memId] : [])) : undefined;
      const key = JSON.stringify([actor, pov.sourceHead, [...uncertain ?? []]]);
      const cached = chats.get(key);
      if (cached) return cached;
      const readable = this.story.memory.readableTurns(pov.sourceHead, actor, uncertain);
      const turns = this.story.history(pov.sourceHead).filter(turn => readable.has(turn.id));
      const chat = chatOf(pack, this.story, turns, cast);
      chats.set(key, chat);
      return chat;
    };
    const loreFor = (actor: string | undefined, changes: WorldAdvance['lore'], due: number) => {
      const { sourceHead } = new Perspective(this.story, head, actor, { due });
      if (!edits.has(sourceHead)) edits.set(sourceHead, this.story.loreEdits(sourceHead));
      return effectiveLore(pack.lore, [...edits.get(sourceHead)!, ...changes] as { uid: number; patch: LorePatch }[], pack.traits)
        .filter(record => loreAudience(record, actor));
    };
    return { pack, cast, chatFor, loreFor, depth };
  }

  private async execute(item: WorldSchedule, tree: Tree, context: WorldContext, out: WorldAdvance, beliefs: CharacterBelief[], runtime?: ReturnType<WorldSim['runtime']>): Promise<WorldStep> {
    const { signal, now, head } = context;
    const pack = runtime?.pack;
    const ruleData = dataOf(item);
    if (!runtime || !pack) {
      if (item.action) throw new Error(`排程 ${item.key} 缺少动作 ${item.action} 的有效卡包`);
      for (const op of ruleData.ops ?? []) applyOp(tree, op, { create: true });
      return { tree };
    }
    const { cast, loreFor, chatFor, depth } = runtime;
    const opId = JSON.stringify([item.key, item.due, item.revisionId]);
    const seed = JSON.stringify([this.story.id, head, opId]);
    const chat = pack.programs.length || pack.rules.length || item.action ? chatFor(item.perspective, now, beliefs) : [];
    const lore = loreFor(item.perspective, [...out.baseLore, ...out.lore], now);
    const reads = new Set(item.deps?.reads), writes = new Set(item.deps?.writes);
    const result = await runStage({
      pack, stage: 'schedule', turn: depth, seed, opId, turnToken: out.turnToken, signal, trace: true, dryRun: true,
      world: { tree, store: out.store, globals: out.globals, chat, user: cast.user, char: cast.char,
        sessionId: this.story.id, lore, seed: seedNumber(seed), now, answers: {}, instance: opId },
      symbols: out.symbols, triggered: out.triggered,
      extra: { beliefs: context.beliefs, perspective: context.perspective, due: now, until: context.until, params: item.params },
      ops: ruleData.ops, action: item.action, params: item.params,
      events: item.event ? [{ kind: 'emit', name: item.event, args: [item.params ?? {}, toJson(context.beliefs)] }] : undefined,
      onRead(key) {
        const record = key.startsWith('lore:') && lore.find(l => l.id === key.slice(5));
        reads.add(record ? `lore:${record.uid}` : key);
      },
    });
    for (const entry of result.phase?.trace ?? []) {
      const key = `${entry.scope}:${formatPath(entry.path)}`;
      if (entry.kind === 'read') reads.add(key);
      if (entry.kind === 'write' || entry.kind === 'lore') writes.add(key);
    }
    item.deps = { reads: [...reads], writes: [...writes] };
    const issues = stageErrors(result);
    if (issues.length) {
      if (!item.perspective || result.errors.length) throw new Error(`排程 ${item.key}：${issues.join('；')}`);
      return { decision: 'blocked', reason: issues.join('；') };
    }
    const replay = result.phase?.generations.length ? structuredClone({
      tree, store: out.store, globals: out.globals, symbols: out.symbols, base: head, seed, now, instance: opId,
      turn: depth, action: '', message: '', scheduleAction: item.action, params: item.params, triggered: out.triggered,
      extra: { beliefs: context.beliefs, perspective: context.perspective, due: now, until: context.until, params: item.params },
      ops: ruleData.ops, events: item.event ? [{ kind: 'emit', name: item.event, args: [item.params ?? {}, toJson(context.beliefs)] }] : undefined,
    }) : undefined;
    return { replay, tree: result.tree, store: result.store, globals: result.globals, symbols: result.symbols,
      changes: result.changes, fired: result.fired, script: result.phase, notices: result.notices, triggered: result.triggered,
      ...(result.phase?.generations.length ? { decision: 'choice' as const } : {}) };
  }

  /** Work on copies only. Neither dry runs nor a failed turn advance a durable schedule. */
  async advance(head: number, until: number, options: AdvanceOptions = {}): Promise<WorldAdvance> {
    if (!Number.isFinite(until)) throw new Error('世界时标必须是有限数值');
    if (head && !this.story.turn(head)) throw new Error('推进所依据的幕已删除');
    const snapshot = this.story.scriptSnapshot(head);
    const initial = this.list(head);
    const state = this.story.state(head);
    const previous = options.previous;
    const stamp = digest(initial), sourceStamp = digest([state, snapshot]);
    if (previous && (previous.head !== head || previous.storyId !== this.story.id || previous.stamp !== stamp ||
        previous.sourceStamp !== sourceStamp || options.turnToken && previous.turnToken && previous.turnToken !== options.turnToken))
      throw new Error('预推进所依据的故事、分支、排程或快照已经变化');
    if (previous && previous.until > until) throw new Error('不能在预推进结果上倒退时标，请从原始起点重新计算');
    const prior = previous && structuredClone(previous);
    const start = options.tree ?? prior?.tree ?? state;
    const meta = this.story.db.meta();
    const effective = options.pack?.effective ?? prior?.effective ?? {
      packId: options.pack?.manifest.id ?? meta.pack_id, basePackVersion: options.pack?.manifest.version ?? meta.pack_version,
      revisions: [], stamp: digest([options.pack?.manifest.id ?? meta.pack_id, options.pack?.manifest.version ?? meta.pack_version, []]),
    };
    const out: WorldAdvance = {
      storyId: this.story.id, head, until, stamp, sourceStamp, effective, tree: structuredClone(start),
      store: structuredClone(options.store ?? prior?.store ?? snapshot.store), symbols: structuredClone(options.symbols ?? prior?.symbols ?? snapshot.symbols),
      globals: structuredClone(options.globals ?? prior?.globals ?? {}), events: prior?.events ?? [], decisions: prior?.decisions ?? [],
      beliefs: prior?.beliefs ?? [], journal: prior?.journal ?? [], effects: prior?.effects ?? [], lore: prior?.lore ?? [], notices: prior?.notices ?? [],
      turnToken: options.turnToken ?? prior?.turnToken, triggered: [...new Set([...(prior?.triggered ?? []), ...(options.triggered ?? [])])],
      delta: { events: [], changes: [], beliefs: [], lore: [], effects: [], notices: [] }, submitted: prior?.submitted ?? [],
      suppliedBeliefs: structuredClone(options.beliefs ?? prior?.suppliedBeliefs ?? []),
      baseLore: structuredClone(options.lore ?? prior?.baseLore ?? []),
    };
    const live = new Map(initial.map(item => [item.key, item]));
    const primary = options.pack && primaryStore(options.pack.state);
    const priorStores = out.store.stores;
    // Restore pending successors and blocked slots from the dry journal. Durable
    // rows remain untouched until commit, even after a restart or failed extension.
    let sequence = 0;
    for (const entry of out.journal) live.set(entry.input.key,
      { ...entry.input, id: --sequence, bornTurn: head, status: entry.status });
    // Reconsider a previously blocked condition at the earliest *new* instant.
    // Probing a prior due time against the extension's tree would backdate the decision.
    if (prior) for (const item of live.values()) if (item.status === 'pending' && item.due < prior.until)
      live.set(item.key, { ...item, due: prior.until });
    const queue = [...live.values()].filter(item => item.status === 'pending' && item.due <= until).sort((a,b) => a.due - b.due).reverse();
    const waiting = [...live.values()].filter(item => item.status === 'waiting');
    const conditions = new Set<WorldSchedule>();
    const seen = new Set<string>();
    const push = (item: WorldSchedule) => {
      let lo = 0, hi = queue.length;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (queue[mid]!.due > item.due) lo = mid + 1; else hi = mid;
      }
      queue.splice(lo, 0, item);
    };
    const enqueue = (input: ScheduleInput) => {
      validate(input);
      const item: WorldSchedule = { ...input, id: --sequence, bornTurn: head, status: 'pending' };
      live.set(item.key, item);
      out.journal.push({ input, status: 'pending' });
      if (item.due <= until) push(item);
    };
    const submitted = new Set(out.submitted);
    for (const item of options.schedules ?? []) {
      const hash = digest(item);
      if (submitted.has(hash)) continue;
      submitted.add(hash);
      out.submitted.push(hash);
      enqueue({ ...structuredClone(item), due: prior ? Math.max(prior.until, item.due) : item.due });
    }
    const priorCounts = { events: out.events.length, beliefs: out.beliefs.length, lore: out.lore.length, effects: out.effects.length, notices: out.notices.length };
    const known = (actor: string, due: number): CharacterBelief[] => {
      const active = new Perspective(this.story, head, actor, { due }).beliefs();
      const incoming = [...out.beliefs.map((b, i) => ({ ...b, id: -i - 1, bornTurn: head })),
        ...out.suppliedBeliefs.map((b, i) => ({ ...b, id: Number.MIN_SAFE_INTEGER + i, bornTurn: head }))]
        .filter(b => b.character === actor && (b.learnedAt ?? due) <= due);
      const revised = new Set(incoming.map(b => b.supersedes));
      return [...active, ...incoming].filter(b => !revised.has(b.id));
    };
    const runtime = options.pack && !options.run ? this.runtime(head, options.pack) : undefined;
    while (queue.length) {
      options.signal?.throwIfAborted();
      const item = queue.pop()!;
      if (live.get(item.key) !== item) continue;
      if (waiting.some(w => w.key === item.key || conflicts(w.deps, item.deps))) continue;
      const actor = item.perspective;
      const beliefs = actor ? known(actor, item.due) : [];
      const context: WorldContext = { head, until, now: item.due, signal: options.signal, perspective: actor,
        beliefs: beliefs.map(perceived) };
      const data = dataOf(item);
      if (item.when !== undefined) {
        const reads = new Set(item.deps?.reads);
        const seed = `${this.story.id}:${item.key}:${item.due}`;
        const globals = structuredClone(out.globals);
        const lore = runtime?.loreFor(actor, [...out.baseLore, ...out.lore], item.due) ?? [];
        const base = runtime
          ? templateBase(runtime.pack, this.story, runtime.cast, runtime.chatFor(actor, item.due, beliefs), {
            globals, stores: structuredClone(out.store.stores), symbols: out.symbols, lore, seed, now: item.due, turn: runtime.depth })
          : { framework: false, user: '', char: '', book: '', card: {}, chat: [], globals, symbols: out.symbols, lore, seed, now: item.due };
        const host = new TemplateHost({ ...base, tree: structuredClone(out.tree), signal: options.signal,
          extra: { due: item.due, until, perspective: actor, beliefs: context.beliefs, params: item.params },
          onRead: key => {
            const record = key.startsWith('lore:') && lore.find(l => l.id === key.slice(5));
            reads.add(record ? `lore:${record.uid}` : key);
          } });
        const due = test(item.when, host.env({ params: item.params ?? {}, beliefs: context.beliefs }));
        item.deps = { reads: [...reads], writes: item.deps?.writes ?? [] };
        if (!due) { conditions.add(item); continue; }
        if (waiting.some(w => conflicts(w.deps, item.deps))) continue;
      }
      const mark = digest([item.key, item.due, item.params, item.action, item.event, item.payload, item.when, actor, context.beliefs, out.tree, out.store, out.globals, out.symbols]);
      if (seen.has(mark)) throw new LogicError('cycle', `排程 ${item.key} 在 ${item.due} 重复相同状态`);
      seen.add(mark);
      const tree = structuredClone(out.tree);
      const notification = data.decision === 'information' && !item.action && !item.event && !data.ops?.length;
      const step: WorldStep = notification ? {} : options.run ? await options.run(item, tree, context) : await this.execute(item, tree, context, out, beliefs, runtime);
      options.signal?.throwIfAborted();
      const learned = [...(data.beliefs ?? []), ...(step.beliefs ?? [])].map(b => ({ ...b, learnedAt: Math.max(item.due, b.learnedAt ?? item.due) }));
      const generations = step.script?.generations ?? [];
      const subject = actor ?? generations[0]?.perspective;
      const decision = step.decision ?? data.decision ?? (actor && learned.some(b => b.character === actor && b.learnedAt === item.due) ? 'information' : undefined);
      if (decision && !subject) throw new Error(`排程 ${item.key} 的决策缺少人物视角：${step.reason ?? decision}`);
      const nextTree = decision === 'blocked' ? out.tree : step.tree ?? tree;
      const event: WorldEvent = { schedule: item, changes: decision === 'blocked' ? [] : step.changes ?? diffTrees(out.tree, nextTree, 'rule'),
        fired: decision === 'blocked' ? [] : step.fired ?? [], decision, reason: step.reason };
      const writes = new Set(item.deps?.writes);
      for (const { path, system, scope } of event.changes)
        writes.add(system && scope ? 'store:' + stateAddressKey({ system, scope, path }) : `state:${formatPath(path)}`);
      item.deps = { reads: item.deps?.reads ?? [], writes: [...writes] };
      if (waiting.some(w => conflicts(w.deps, item.deps))) continue;
      out.tree = nextTree;
      out.events.push(event);
      if (decision !== 'blocked') {
        out.triggered = step.triggered ?? out.triggered;
        out.beliefs.push(...learned);
        const notifications = new Set<string>();
        for (const { character, learnedAt: due } of learned) {
          if (character === actor && due === item.due) continue;
          const key = JSON.stringify([item.key, item.due, character, due]);
          if (notifications.has(key)) continue;
          notifications.add(key);
          enqueue({ key, due, perspective: character,
            revisionId: item.revisionId, payload: { decision: 'information' } });
        }
        if (step.script) {
          const script = step.script;
          out.globals = script.globals;
          out.store = script.store;
          Object.assign(out.symbols, script.symbols);
          out.lore.push(...script.lore);
          out.effects.push(...(script.effects ?? []));
          if (!step.notices) out.notices.push(...script.notices);
        }
        if (step.store) out.store = step.store;
        if (step.globals) out.globals = step.globals;
        if (step.symbols) out.symbols = step.symbols;
        if (step.notices) out.notices.push(...step.notices);
      }
      const next = decision === 'blocked' ? [] : successors(item, step.next);
      if (decision) {
        // Every independent request gets its own snapshot and schedule slot.
        for (const [i, generation] of (generations.length ? generations : [undefined]).entries()) {
          const perspective = generation?.perspective ?? subject;
          if (!perspective) throw new Error(`排程 ${item.key} 的生成请求没有人物视角`);
          const key = i ? JSON.stringify([item.key, item.due, generation!.invocation, i]) : item.key;
          const input = { ...item, key, perspective };
          const snapshot = new Perspective(this.story, head, perspective, { due: item.due }).freeze({
            due: item.due, effective, beliefs: known(perspective, item.due), lore: [...out.baseLore, ...out.lore],
            tree: out.tree, stores: out.store.stores, globals: out.globals, symbols: out.symbols,
          });
          const snapshotId = digest([head, key, out.journal.length, snapshot]);
          if (!i) Object.assign(event, { snapshotId, effective });
          out.journal.push({ input, status: 'waiting', decision, reason: step.reason, generation, replay: step.replay, snapshot, snapshotId, next: i ? [] : next });
          waiting.push(input);
        }
        out.decisions.push(event);
      } else {
        out.journal.push({ input: item, status: 'done' });
        for (const plan of next) enqueue(plan);
      }
      if (event.changes.length || learned.length || step.script || decision === 'information') {
        for (const blocked of conditions) {
          if (live.get(blocked.key) !== blocked) continue;
          const ready = { ...blocked, due: item.due };
          live.set(ready.key, ready);
          push(ready);
        }
        conditions.clear();
      }
      options.onProgress?.({ phase: 'world', detail: item.key, completed: out.events.length, checkpoint: { due: item.due, key: item.key } });
    }
    out.delta = { events: out.events.slice(priorCounts.events), changes: diffState(start, out.tree,
      primary && priorStores && { stores: priorStores, primary }, primary && out.store.stores && { stores: out.store.stores, primary }, 'rule'),
      beliefs: out.beliefs.slice(priorCounts.beliefs), lore: out.lore.slice(priorCounts.lore),
      effects: out.effects.slice(priorCounts.effects), notices: out.notices.slice(priorCounts.notices) };
    return out;
  }

  /** Called in the transaction that inserts the new turn. State and script snapshots belong to the caller. */
  commit(turn: number, report: WorldAdvance): number[] {
    const { story } = this;
    return story.db.tx(() => {
      if (report.storyId !== story.id || (turn !== report.head && story.turn(turn)?.parent !== report.head)) throw new Error('排程与提交的故事或起点不一致');
      const marker = 'world:' + digest([report.head, report.stamp, report.until, report.journal.map(j => [j.input, j.status, j.next]), report.beliefs, report.lore]);
      const prior = story.db.one("SELECT payload FROM overrides WHERE target=? AND op='advance' AND born_turn=?", marker, turn);
      if (prior) return JSON.parse(prior.payload) as number[];
      if (digest(this.list(report.head)) !== report.stamp) throw new Error('排程已变更，请从当前起点重新推进');
      if (turn !== report.head && digest([story.state(report.head), story.scriptSnapshot(report.head)]) !== report.sourceStamp) throw new Error('推进所依据的状态或脚本快照已经变化');
      story.db.setPref(`world:report:${turn}`, { until: report.until });
      const pov = new Perspective(story, turn);
      const recorded = new Map<number, CharacterBelief>();
      for (const [i, belief] of report.beliefs.entries()) {
        const supersedes = belief.supersedes && recorded.get(belief.supersedes)?.id || belief.supersedes;
        recorded.set(-i - 1, pov.record({ ...belief, supersedes }));
      }
      for (const edit of report.lore) story.addLoreEdit(turn, edit.uid, { ...edit.patch }, 'card');
      const tasks: number[] = [];
      for (const entry of report.journal) {
        const { input, status, decision } = entry;
        const scheduleId = this.write(turn, input, status);
        if (!decision) continue;
        if (!entry.snapshot || !entry.snapshotId) throw new Error('排程缺少决策时刻的视角快照，请重新推进');
        const beliefs = entry.snapshot.beliefs.map(b => {
          if (b.id >= 0) return b;
          const actual = recorded.get(b.id) ?? pov.beliefs().find(item =>
            item.character === b.character && item.text === b.text && item.kind === b.kind && item.source === b.source);
          if (!actual) throw new Error('草稿认知还未生效，无法派发决策');
          return actual;
        });
        const frozen = { ...entry.snapshot, beliefs };
        tasks.push(this.dispatch(turn, scheduleId, entry, frozen, entry.snapshotId));
      }
      story.db.run("INSERT INTO overrides(target,op,payload,born_turn) VALUES (?,'advance',?,?)", marker, JSON.stringify(tasks), turn);
      return tasks;
    });
  }

  private dispatch(turn: number, scheduleId: number, entry: JournalEntry, frozen: PerspectiveSnapshot, snapshotId: string) {
    const { story } = this;
    const { input, decision, reason, generation, next } = entry;
    const { key, due, event, action, params, perspective, revisionId } = input;
    const data = { scheduleId, key, due, event, action, params, perspective, decision, reason, snapshotId, effective: frozen.effective };
    savePerspective(story, turn, snapshotId, frozen);
    const actor = new Perspective(story, turn, perspective, { due, snapshotId });
    const reads = new Set([...(input.deps?.reads ?? []), `schedule:${key}`]);
    const found = actor.recall([event, action, key, reason].filter(Boolean).join(' '));
    const memoryIds = new Set(found.hits.map(hit => hit.item.id));
    const memories = actor.memories().filter(m => m.pinned || memoryIds.has(m.id) || reads.has(`mem:${m.id}`));
    const beliefs = actor.beliefs();
    const scene = actor.scene(frozen.head);
    for (const m of memories) reads.add(`mem:${m.id}`);
    for (const b of beliefs) reads.add(`belief:${b.id}`);
    for (const id of frozen.edges) reads.add(`edge:${id}`);
    if (scene) reads.add(`turn:${scene.turn}`);
    for (const passage of found.passages) reads.add(`turn:${passage.turn}`);
    const materials = { scene, beliefs: beliefs.map(perceived), relations: actor.relations(), memories, passages: found.passages };
    return createTask(story, {
      key: `world:${scheduleId}`, turn, baseTurn: frozen.head, phase: 'world', title: generation?.title || event || action || key,
      perspective, revisionId: generation?.revisionId ?? revisionId, due, snapshotId, effective: frozen.effective,
      deps: { reads: [...reads], writes: input.deps?.writes ?? [] }, input: { ...data, next, generation, replay: entry.replay },
      prompts: [{ role: 'user', content: JSON.stringify({ ...data, materials }) }, ...generation?.prompts ?? []],
      program: generation?.invocation.program, invocation: generation?.invocation,
      resultSchema: generation?.resultSchema ?? generation?.schema ?? dataOf(input).resultSchema,
    });
  }

  /** Reissue the decision, never replay an action whose changes were already committed. */
  redispatch(head: number, id: number, at?: number, globals: Tree = {}): number {
    const { story } = this;
    return story.db.tx(() => {
      const old = backgroundTask(story, id);
      if (old.supersededBy != null) return old.supersededBy;
      if (old.phase !== 'world' || old.status === 'done' || (old.targetBranch && !story.db.chain(head).includes(old.targetBranch)))
        throw new Error('只能在原任务所在分支重新派发未完成的决定');
      const data = JSON.parse(story.db.one('SELECT input FROM tasks WHERE id=?', id)!.input);
      const item = this.list(head).find(s => s.key === data.key);
      if (!item || item.status === 'done' || item.status === 'pending' || item.status === 'waiting' && item.id !== data.scheduleId)
        throw new Error('该排程已有后继或已结算');
      const due = at ?? Math.max(item.due, story.db.pref<{ until: number }>(`world:report:${head}`)?.until ?? item.due);
      if (due < item.due) throw new Error('重派时间早于原决定');
      const actor = new Perspective(story, head, item.perspective, { due });
      const { store, symbols } = story.scriptSnapshot(actor.sourceHead);
      const frozen = actor.freeze({ due, tree: story.state(actor.sourceHead), stores: store.stores, globals, symbols, effective: old.effective });
      const input = { ...item, due };
      const scheduleId = this.write(head, input, 'waiting');
      const successors = (data.next as ScheduleInput[] | undefined)?.map(plan => ({ ...plan, due: Math.max(due, plan.due) }));
      // Generated prompts may contain revoked quotations. Keep the replay locator
      // and schema, then construct a new brief from the current projection.
      const generation = data.generation && old.status === 'invalidated' ? { ...data.generation, prompts: [] } : data.generation;
      const next = this.dispatch(head, scheduleId, { input, status: 'waiting', decision: data.decision,
        generation, replay: data.replay, next: successors }, frozen, digest([id, head, scheduleId, frozen]));
      supersedeTask(story, id, next);
      return next;
    });
  }

  /** A decision can supply structured successor plans and observations, or just a narrative answer. */
  resolve(turn: number, taskId: number, answer: string | Json, follow: BoundGeneration[] = [], apply?: () => void): void {
    const { story } = this;
    story.db.tx(() => {
      const review = reviewTask(story, taskId, turn);
      if (!review.ok || review.task.phase !== 'world') throw new Error(review.reason ?? '任务不属于世界排程');
      const issue = taskAnswerIssue(review.task.resultSchema, typeof answer === 'string' ? answer : JSON.stringify(answer));
      if (issue) throw new Error(issue);
      const raw = story.db.one('SELECT input FROM tasks WHERE id=?', taskId)!;
      const { scheduleId, next, replay } = JSON.parse(raw.input) as { scheduleId: number; next?: ScheduleInput[]; replay?: Record<string, unknown> };
      const item = this.list(turn).find(s => s.id === scheduleId && s.status === 'waiting');
      if (!item) throw new Error('排程已处理、已取消或不在当前分支');
      const { task } = review;
      const revisionId = task.revisionId ?? item.revisionId;
      const plans = (next ?? successors(item)).map(p => p.revisionId && p.revisionId === item.revisionId ? { ...p, revisionId } : p);
      // Apply the verified callback once, after the slot and its read set have
      // been checked. The next request sees the same historical viewpoint.
      apply?.();
      this.write(turn, item, 'done');
      if (follow.length) {
        const source = new Perspective(story, turn, item.perspective, task).snapshot;
        if (!source) throw new Error('连续决策缺少派发时的视角');
        for (const [i, generation] of follow.entries()) {
          const perspective = generation.perspective ?? item.perspective;
          const frozen = perspective === item.perspective ? source :
            new Perspective(story, source.head, perspective, { due: item.due }).freeze({
              due: item.due, tree: source.tree, stores: source.stores, symbols: source.symbols, globals: source.globals, effective: source.effective });
          const key = i ? JSON.stringify([item.key, taskId, generation.invocation, i]) : item.key;
          const input = { ...item, key, perspective, revisionId };
          const slot = this.write(turn, input, 'waiting');
          this.dispatch(turn, slot, { input, status: 'waiting', decision: 'choice', next: i ? [] : plans,
            generation: { ...generation, revisionId: generation.revisionId === item.revisionId ? revisionId : generation.revisionId },
            replay }, frozen, digest([slot, taskId, frozen]));
        }
        return;
      }
      const value = !task.invocation && typeof answer === 'string' && answer.trim().startsWith('{') ? JSON.parse(answer) : answer;
      const result = !task.invocation && isPlainObject(value) ? value as { schedules?: ScheduleInput[]; beliefs?: BeliefInput[] } : {};
      const pov = new Perspective(story, turn, item.perspective);
      for (const b of result.beliefs ?? []) pov.record({ ...b, learnedAt: Math.max(item.due, b.learnedAt ?? item.due) });
      for (const plan of result.schedules ?? plans) {
        if (plan.due < item.due) throw new LogicError('stalled', `排程 ${item.key} 的后继时间倒退`);
        this.schedule(turn, { ...plan, revisionId: plan.revisionId ?? revisionId });
      }
    });
  }
}
