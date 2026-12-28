/** Builds what the panel shows. Only the part that changed is sent, and long stories arrive a window at a time. */
import { createHash } from 'node:crypto';
import type { JobView, CardView, InspectView, RevisionView, TaskView, ActionView, RecallDiagnostics, LibraryView, OpeningView, PageBoot, PageMessage, PagePending, PageRefresh, StoryView, SyncAnswer, TurnView, WriterView } from '../shared/api';
import { readPath, type Json } from '../shared/logic';
import { fillNames, type RewriteNames } from '../shared/rewrite';
import { applyOp, echoProtocol } from '../shared/state-ops';
import { castOf, cardFields } from './compose';
import { titleOf } from './db';
import { digestView } from './digest';
import type { ParadiseEngine } from './engine';
import { illustrated } from './illustrate';
import type { LoadedPack } from './packs';
import { digest as pageDigest } from './effective-pack';
import { primaryStore } from '../sandbox/protocol';
import { phaseSpace, splitTree } from './programs';
import { dresserFor, readProse } from './cues';
import { parseProse, readingText, type Dresser } from './prose';
import { replyOf, sidePieces, readReply } from './reply';
import { changesToOps, sameStore, storeRef, isNews, visibleState, type Change, type Tree } from './state';
import type { Story, Turn } from './story';

import { taskList } from './backstage';
import { readRevision, turnOps } from './evolution';
import { WorldSim } from './world-sim';
import { Perspective } from './perspective';
import { memoryProviders } from './memory-providers';
import { redact } from '../sandbox/diagnostics';

const WINDOW = 12;

export function currentPack(engine: ParadiseEngine, story: Story) {
  const waiting = story.waiting();
  const head = waiting?.base ?? story.head;
  return { ...engine.packOf(story, head, waiting), head, waiting };
}

export function actionViews(pack: LoadedPack): ActionView[] {
  return pack.actions.map(item => {
    const { id, title, description, parameters, result, mechanismId, revisionId } = item as ActionView;
    return { id, title, description, parameters, result, mechanismId, revisionId };
  });
}

export function cleanSettings(value: unknown) {
  const result: Record<string, number> = {};
  for (const key of ['pageChars','fullStateEvery','scanDepth','epochTokens']) {
    const n = Number((value as Tree | null)?.[key]);
    if (Number.isSafeInteger(n) && n > 0) result[key] = n;
  }
  return result;
}

/** Only diagnostic summaries pass here. Never rewrite an executable definition or a packet. */
function summary<T>(value: T): T {
  return JSON.parse(JSON.stringify(value, (key, child) => {
    if (/^(authorization|headers|api[_-]?key|secret|password|cookie|checkpoint|scripts?|functions|html|codeText|programs)$/i.test(key)) return undefined;
    return typeof child === 'string' ? redact(child) : child;
  }));
}

export function taskViews(story: Story, head = story.head): TaskView[] {
  return summary(taskList(story, head).filter(task => !task.phase?.startsWith('aide:')));
}

function revisionViews(story: Story, pack: LoadedPack | null): RevisionView[] {
  return summary((pack?.effective?.revisions ?? []).map(id => {
    const r = readRevision(story, id);
    const activation = story.db.one('SELECT born_turn, seq FROM revision_activations WHERE revision_id=?', id);
    const { ok, changes, completed, errors, deps, resume, fired, cancelled } = r.report;
    return { id, mechanismId: r.mechanismId, title: r.artifact.title, parentRevision: r.parentRevision, status: r.status,
      basePackVersion: r.basePackVersion, sources: r.sources, bornTurn: activation?.born_turn, seq: activation?.seq,
      actions: r.artifact.actions.map(({ id: key, title, description, parameters, result }) => ({ id: key, title, description, parameters, result, revisionId: id, mechanismId: r.mechanismId })),
      views: r.artifact.views?.map(({ id, title, actions, paths }) => ({ id, title, actions, paths })), report: { ok, changes, completed, errors, deps, resume, fired, cancelled } };
  }));
}

export function inspectView(engine: ParadiseEngine, story: Story): InspectView | null {
  const { pack, waiting, head } = currentPack(engine, story);
  const saved = story.db.pref<InspectView>('inspect:packet');
  const token = waiting?.token ?? story.turn(head)?.token;
  const packet = saved && saved.token === token ? saved : story.db.pref<InspectView>(`inspect:turn:${head}`);
  const probe = story.db.pref<{ diagnostics?: RecallDiagnostics; comparisons?: RecallDiagnostics[] }>(`inspect:probe:${head}`);
  const tasks = taskViews(story, head);
  const operations = turnOps(story, head, waiting?.token).map(op => {
    const receipt = op.receipt as Record<string, any> | null;
    return { opId: op.opId, kind: op.kind, at: op.at, status: op.status, revisionId: receipt?.revisionId,
      changes: op.changes.map(v => ({ path: v.path, before: v.before ?? null, after: v.after ?? null })),
      result: receipt?.record?.result ?? receipt?.mechanismId ?? receipt?.error, errors: receipt?.errors };
  });
  const revisions = revisionViews(story, pack);
  const errors = [...(waiting?.draft.errors ?? []), ...operations.flatMap(o => o.errors ?? [])];
  if (!packet && !operations.length && !tasks.length && !probe && !revisions.length && !errors.length) return null;
  return summary({ token: token ?? '', at: 0, pages: [], overflow: [], problems: [], ms: 0, lore: [],
    recall: { mode: '', entities: [], trace: [], hits: [] }, ...packet, effective: pack?.effective, revisions, operations, errors, tasks,
    diagnostics: packet?.diagnostics ?? probe?.diagnostics, comparisons: probe?.comparisons ?? packet?.comparisons, liveEvolution: engine.library.liveEvolution(story.db.meta().cfg.liveEvolution), usage: engine.library.usage(story.id) });
}
const clip = (text: string, size: number) => (text.length > size ? `${text.slice(0, size)}…` : text);
const shown = (path: string[]) => !path.some((part) => part.startsWith('$'));

/** Somebody other than the present player character spoke here: the story has changed hands since. */
function spokeAs(story: Story): (turn: Turn) => { name: string; who: string } | null {
  const was = story.players();
  if (!was) return () => null;
  const { cfg } = story.db.meta();
  return (turn) => { const then = turn.action ? was(turn) : null; return then && (then.user !== (cfg.user ?? '') || then.who !== (cfg.who ?? '')) ? { name: then.user || '玩家', who: then.who } : null; };
}

export function turnView(engine: ParadiseEngine, story: Story, turn: Turn, pack: LoadedPack | null, dress: Dresser | null = null): TurnView {
  const { art } = engine;
  const { info } = turn;
  const ref = story.binding(turn.id);
  if (pack?.manifest.id !== ref.id || pack.manifest.version !== ref.version ||
      ref.reviewVersion && ref.reviewVersion !== pack.manifest.reviewVersion) {
    pack = engine.packOf(story, turn.id).pack;
    dress = dresserFor(pack, castOf(story, pack));
  }
  const by = spokeAs(story)(turn);
  return {
    pack: ref, id: turn.id, depth: turn.depth, parent: turn.parent, swipe: turn.swipe, siblings: story.siblings(turn.id), action: turn.action, director: turn.director, blocks: illustrated(art, pack, dress && turn.prose ? parseProse(turn.prose, dress) : turn.blocks), choices: turn.choices, scene: turn.scene, changes: turn.changes.filter((change) => shown(change.path) && isNews(change)), checks: info.checks ?? [], asides: [...(pack && info.parts ? sidePieces(pack.layout, turn, dress) : []), ...(info.asides ?? [])], render: info.render ?? [],
    files: story.exchange.byTurn([turn.id]).get(turn.id) ?? [], event: info.event ?? '', notices: info.notices ?? [], rejected: info.rejected ?? [], edits: (info.edits ?? []).map((edit) => ({ ...edit, changes: edit.changes.filter((change) => shown(change.path)) })).filter((edit) => edit.changes.length), panel: Boolean(info.panel), opening: info.opening ?? '', label: info.label ?? '', imported: info.imported ? String(info.imported.date ?? '旧存档') : '', recalled: turn.recalled, at: turn.at, ...(by ? { by } : {}),
  };
}

export const openingViews = (pack: LoadedPack, names: RewriteNames): OpeningView[] => pack.openings.map((item) => ({ id: item.id, title: fillNames(item.title, names), panel: item.panel, facts: (item.facts ?? []).map((fact) => ({ name: fact.name, value: fillNames(fact.value, names) })), excerpt: clip(readingText(readProse(pack, names, item.panel ? fillNames(item.prose, names) : readReply(pack.layout, fillNames(item.prose, names)).prose)).replace(/\s+/g, ' ').trim(), 220) }));

/** True when the card brings anything that paints a page: panels, page scripts, or rules that decorate text. */
export const hasPage = (pack: LoadedPack): boolean => pack.ui.views.length > 0 || pack.ui.scripts.some((item) => item.enabled && !item.native) || pack.regexes.some((item) => item.enabled && item.scope !== 'prompt' && item.scope !== 'store' && item.kind === 'markup');

export function cardView(engine: ParadiseEngine, pack: LoadedPack, names: RewriteNames): CardView {
  const { manifest } = pack;
  return {
    effective: pack.effective, dynamicViews: pack.views,
    id: manifest.id, version: manifest.version, title: manifest.title, creator: manifest.creator, avatar: manifest.avatar, accent: manifest.accent, system: manifest.state.system, views: pack.ui.views, page: hasPage(pack), openings: openingViews(pack, names), csp: engine.origins(manifest.id), latest: engine.packs.latest(manifest.id), affordances: pack.affordances,
    buttons: pack.ui.scripts.filter((item) => item.enabled).flatMap((item) => item.buttons.filter((button) => button.visible).map((button) => ({ script: item.title, name: button.name }))), actions: actionViews(pack),
  };
}

export function storyView(engine: ParadiseEngine, story: Story, size = WINDOW, writer: WriterView | null = null): StoryView {
  const meta = story.db.meta();
  const { pack, problem, waiting, head } = currentPack(engine, story);
  const cast = castOf(story, pack);
  const turns = story.history(meta.head_turn, size);
  const revisions = revisionViews(story, pack);
  story.db.useBranch(head);
  const lastMigration = story.db.one(`SELECT json_extract(t.info,'$.packMigration') AS migration
    FROM turns t JOIN chain c ON c.id=t.id WHERE json_type(t.info,'$.packMigration')='object'
    ORDER BY c.depth DESC LIMIT 1`);
  const draft = waiting?.draft ?? {};
  const house = engine.house(story);
  const dress = dresserFor(pack, cast);
  const mods = engine.mods.views(story, pack);
  return {
    liveEvolution: engine.library.liveEvolution(meta.cfg.liveEvolution), usage: engine.library.usage(story.id),
    migration: story.db.pref('migration:' + head) ?? (lastMigration ? JSON.parse(lastMigration.migration) : undefined),
    effective: pack?.effective, dynamicViews: pack?.views, revisions, schedules: new WorldSim(story).list(head),
    beliefs: new Perspective(story, head).beliefs(), upgradeSnapshot: story.db.upgradeSnapshot,
    id: meta.session_id, title: titleOf(meta), rev: meta.rev, art: engine.art.rev(meta.pack_id), head: meta.head_turn, depth: turns.at(-1)?.depth ?? 0, user: cast.user, char: cast.char, persona: cast.persona, who: String(meta.cfg.who ?? ''), own: Boolean(meta.cfg.own), before: story.formerly(), problem, epoch: meta.epoch, tokens: meta.est_tokens, limit: engine.settings().epochTokens, card: pack ? { ...cardView(engine, pack, cast), revisions } : null, turns: turns.map((turn) => turnView(engine, story, turn, pack, dress)), earlier: Math.max(0, (turns[0]?.depth ?? 1) - 1),
    state: visibleState(draft.tree ?? story.state(head), pack?.state.notes ?? {}) as Tree, notes: pack?.state.notes ?? {},
    tray: story.exchange.tray(), abilities: engine.abilities(story, pack), ownAbilities: Boolean(meta.cfg.abilities), house: house ? { id: house.id, name: house.name } : null, ownHouse: typeof meta.cfg.prompt === 'string',
    staged: waiting ? { files: story.exchange.of(waiting.token), token: waiting.token, status: waiting.status as 'staged' | 'begun', action: waiting.action, at: waiting.at, turnNo: (story.turn(waiting.base)?.depth ?? 0) + 1, base: waiting.base, swipe: Boolean(draft.swipe), pages: Array.isArray(draft.pages) ? draft.pages.length : 0, read: Array.isArray(draft.read) ? draft.read.length : 0 } : null, writer,
    tasks: engine.openTasks(story, head), sealed: story.sealed(meta.head_turn).map((item) => (item.open ? item : { ...item, body: '' })), memory: { items: meta.head_turn ? story.memory.items(meta.head_turn).length : 0, proposals: meta.head_turn ? story.memory.proposals(meta.head_turn).length : 0 }, draft: String(story.db.pref('ui:draft') ?? ''), imported: Boolean(meta.cfg.imported), tidied: story.db.pref('import:report') !== undefined, digest: digestView(story), note: String(meta.cfg.note ?? ''), ...(mods ? { mods } : {}),
  };
}

export interface ServerState { build: string; outdated: boolean; courier: boolean; writer?: (story: string, waiting: { token: string; at: number } | null) => WriterView | null }

export function libraryView(engine: ParadiseEngine, { build, outdated, courier }: ServerState): LibraryView {
  const prefs: Record<string, Json> = {};
  for (const row of engine.library.db.prepare(`SELECT key,value FROM prefs WHERE key GLOB 'ui.*' OR key GLOB 'csp:*'
      OR key GLOB 'persona.*' OR key IN ('player.name','engine.settings','engine.abilities','prompt.active') ORDER BY key`).iterate()) {
    try { prefs[String(row.key)] = JSON.parse(String(row.value)); }
    catch { prefs[String(row.key)] = String(row.value); }
  }
  if (prefs['engine.settings']) prefs['engine.settings'] = cleanSettings(prefs['engine.settings']);
  // Do not deserialize job diagnostics, source material or workbench paths for a shelf refresh.
  const compileJobs = engine.library.db.prepare(`SELECT json_extract(value,'$.id','$.title','$.rootJobId','$.attemptId',
      '$.successorJobId','$.pack','$.stage','$.handoffState') AS summary FROM prefs WHERE key GLOB 'compile:job:*'
    ORDER BY COALESCE(json_extract(value,'$.control.started'),updated_at) DESC,rowid DESC`).all().map(row => {
    const [id, title, rootJobId, attemptId, successorJobId, pack, stage, handoffState] =
      JSON.parse(String(row.summary), (_, value) => value === null ? undefined : value) as
        [string, string, string, string, string | undefined, JobView['pack'], JobView['stage'], JobView['handoffState']];
    return { id, title: redact(title || ''), rootJobId, attemptId, successorJobId, pack, stage, handoffState };
  });
  const packs = engine.packs.list().map(item => {
    const playablePack = engine.compiler?.playable?.(item.id) ?? (item.usable ? { id: item.id, version: item.version, reviewVersion: item.reviewVersion } : undefined);
    const recommendedPack = engine.compiler?.recommended?.(item.id) ?? playablePack;
    const reviewSnapshot = engine.compiler?.handoff?.(item.id, item.version, item.reviewVersion)?.reviewSnapshot;
    return { ...item, playablePack, recommendedPack, reviewSnapshot };
  });
  return { providers: memoryProviders(engine.library), liveEvolution: engine.library.liveEvolution(), usage: engine.library.usage(), compileJobs, active: engine.activeId(), packs, sessions: engine.sessions(), themes: engine.library.themes().map((item) => ({ id: item.id, name: item.name, data: item.data as Tree, updatedAt: item.updated_at })), assets: engine.library.assets(), prompts: engine.library.prompts(), personas: engine.library.personas(), mods: engine.mods.listed(), prefs, paths: { data: engine.dataDir, packs: engine.packsDir, sessions: engine.sessionsDir }, build, outdated, courier };
}

const digest = (value: unknown) => createHash('sha1').update(JSON.stringify(value)).digest('hex').slice(0, 12);

export function syncAnswer(engine: ParadiseEngine, server: ServerState, input: { story?: string; storyStamp?: string; libraryStamp?: string; turns?: number }): SyncAnswer {
  const id = input.story ?? engine.activeId();
  const size = input.turns ?? WINDOW;
  let story: SyncAnswer['story'] = null;
  let storyStamp = 'none';
  if (id) {
    const open = engine.story(id);
    const meta = open.db.meta();
    const waiting = open.waiting();
    const writer = server.writer?.(id, waiting) ?? null;
    // Behind the bar: where the story is being written, what the plugins keep, and what became known of the card's pictures. All of it changes several times a scene and is nothing to a card's page.
    const usage = engine.library.usage(id).map(({ storyId, at, ms, requestId, ...entry }) => entry);
    const behind = digest([writer, engine.mods.stamp(open), engine.art.rev(meta.pack_id),
      engine.library.liveEvolution(meta.cfg.liveEvolution), usage]);
    storyStamp = `${id}:${meta.rev}:${size}:${waiting?.token ?? ''}:${waiting?.status ?? ''}:${meta.pack_version}|${behind}`;
    story = storyStamp === input.storyStamp ? undefined : storyView(engine, open, size, writer);
  }
  if (storyStamp === input.storyStamp) story = undefined;
  const library = libraryView(engine, server);
  const libraryStamp = digest(library);
  return { story, storyStamp, library: libraryStamp === input.libraryStamp ? undefined : library, libraryStamp };
}

// -- What the card's own page needs -----------------------------------------------------------------

const HOST_MARK = '<StatusPlaceHolderImpl/>';

/** The story as the message list card pages were written against. */
export function pageChat(story: Story, pack: LoadedPack): PageMessage[] {
  const cast = castOf(story, pack);
  const was = spokeAs(story);
  const framework = pack.manifest.state.framework;
  const primary = primaryStore(pack.state);
  const main = (address: { system?: string; scope?: string }) => sameStore(storeRef(address, primary), primary);
  const marks = framework && pack.regexes.some((item) => /StatusPlaceHolderImpl/i.test(item.find));
  const out: PageMessage[] = [];
  const add = (message: Omit<PageMessage, 'stamp'>) => { out.push({ stamp: `${message.turn}${message.role[0]}${digest([message.name, message.text, message.swipe, message.turns, message.data, message.files.map((item) => item.id), message.face])}`, ...message }); };
  const history = story.history(story.head).reverse();
  const given = story.exchange.byTurn(history.map((turn) => turn.id));
  for (const turn of history) {
    const native = (item: Turn): string => {
      const parts = [replyOf(pack.layout, item)];
      // A card that checks its own replies looks for the block even when nothing changed.
      if (framework && item.depth > 1 && !/<(?:UpdateVariable|VariableUpdate)>/i.test(parts[0]!)) parts.push(echoProtocol(item.info.ops?.filter(main) ?? changesToOps(item.changes.filter((change) => change.by === 'agent' && main(change)), story.state(item.id))));
      if (marks && !parts.some((part) => part.includes(HOST_MARK))) parts.push(HOST_MARK);
      return parts.filter(Boolean).join('\n\n');
    };
    let swipes: string[];
    let swipe: number;
    let ids: number[];
    const chosen = turn.depth === 1 ? pack.openings.findIndex((item) => item.id === turn.info.opening) : -1;
    if (chosen >= 0) {
      // The first message offers every greeting the card has, the way a chat's first message does.
      const played = new Map(story.siblings(turn.id).map((id) => { const item = story.turn(id)!; return [item.info.opening, item] as const; }));
      swipes = pack.openings.map((item, index) => (index === chosen ? native(turn) : played.has(item.id) ? native(played.get(item.id)!) : fillNames(item.raw, cast)));
      swipe = chosen;
      ids = pack.openings.map((item, index) => (index === chosen ? turn.id : played.get(item.id)?.id ?? 0));
    } else {
      const siblings = story.siblings(turn.id);
      swipes = siblings.map((id) => (id === turn.id ? native(turn) : native(story.turn(id)!)));
      swipe = siblings.indexOf(turn.id);
      ids = siblings;
    }
    const text = swipes[swipe]!;
    const gifts = given.get(turn.id) ?? [];
    const tree = pageTree(story.state(turn.id), framework, turn.changes.filter(main));
    add({ turn: turn.id, role: 'assistant', name: turn.info.imported?.name ?? cast.char, text, swipes, swipe, turns: ids, data: tree, files: gifts.filter((item) => item.giver), at: turn.at });
    const by = was(turn);
    if (turn.action) add({ turn: turn.id, role: 'user', name: by?.name ?? cast.user, ...(by ? { face: by.who } : {}), text: turn.action, swipes: [turn.action], swipe: 0, turns: [turn.id], data: null, files: gifts.filter((item) => !item.giver), at: turn.at });
  }
  return out.reverse();
}

const short = (value: unknown) => String(JSON.stringify(value) ?? '').replace(/^"|"$/g, '');

/** Message-level variables in the shape the framework stores them, last change of each value written as `old->new (why)`. */
export function pageTree(tree: Tree, framework: boolean, changes: readonly Change[] = []): Tree {
  if (!framework) return tree;
  const { state } = splitTree(tree, true);
  if (!changes.length) return { stat_data: state, display_data: state, delta_data: {}, schema: {}, initialized_lorebooks: {} };
  const display = structuredClone(state);
  const delta: Tree = {};
  const put = (tree: Tree, path: string[], value: Json) => { try { applyOp(tree, { op: 'set', path, value }, { create: true }); } catch { /* a path the tree no longer has */ } };
  for (const change of changes) {
    if (change.path[0] === '$vars' || (change.after !== null && typeof change.after === 'object')) continue;
    const line = `${short(change.before)}->${short(change.after)} ${change.why ? `(${change.why})` : ''}`;
    if (readPath(display, change.path) !== undefined) put(display, change.path, line);
    put(delta, change.path, line);
  }
  return { stat_data: state, display_data: display, delta_data: delta, schema: {}, initialized_lorebooks: {} };
}

const pagePending = (story: Story): PagePending | null => { const waiting = story.waiting(); return waiting ? { token: waiting.token, action: waiting.action, swipe: Boolean(waiting.draft.swipe), begun: waiting.status === 'begun' } : null; };

function pageData(engine: ParadiseEngine, story: Story, pack: LoadedPack) {
  const meta = story.db.meta();
  const pending = story.waiting();
  const head = pending?.base ?? meta.head_turn;
  const state: Tree = pending?.draft.tree ?? story.state(head);
  const store: PageBoot['store'] = pending?.draft.store ?? story.scriptSnapshot(head).store;
  const globals: Tree = pending?.draft.globals ?? engine.library.globals();
  const space = phaseSpace(pack, { tree: state, store, globals });
  if (space) store.stores = space.stores;
  const baseline = { story: story.id, head: meta.head_turn, rev: meta.rev, turnToken: pending?.token,
    stamp: pack.effective?.stamp, page: pageDigest([story.id, head, pending?.token, pack.manifest.id, pack.manifest.version]) };
  // Old page clients supply only rev and a whole tree. Keep each revision independently.
  story.db.setPref('page:base:' + meta.rev, { ...baseline, tree: state, store, globals });
  story.db.setPref('page:last', meta.rev);
  const omitPanels = Object.values(engine.mods.views(story, pack) ?? {}).flatMap(mod => {
    const ids = (mod.view as { omitPanels?: string[] } | undefined)?.omitPanels;
    return mod.on && Array.isArray(ids) ? ids : [];
  });
  return { story: { id: meta.session_id, title: titleOf(meta), rev: meta.rev, head: meta.head_turn, ...castOf(story, pack) },
    baseline, state, store, stores: store.stores, globals, omitPanels, pending: pagePending(story) };
}

export function pageBoot(engine: ParadiseEngine, story: Story): PageBoot {
  const { pack, problem } = currentPack(engine, story);
  if (!pack) throw new Error(problem);
  return {
    ...pageData(engine, story, pack), pack: { id: pack.manifest.id, version: pack.manifest.version, title: pack.manifest.title, system: pack.manifest.state.system, framework: pack.manifest.state.framework, avatar: pack.manifest.avatar },
    card: { ...pack.card, ...cardFields(pack) }, regexes: pack.regexes.filter((item) => item.scope !== 'prompt'), ui: pack.ui, chat: pageChat(story, pack), effective: pack.effective, dynamicViews: pack.views, csp: engine.origins(pack.manifest.id), openings: pack.openings.map((item) => item.id),
  };
}

/** After the first load only messages the page has not seen travel again. */
export function pageRefresh(engine: ParadiseEngine, story: Story, known: string[]): PageRefresh {
  const { pack, problem } = currentPack(engine, story);
  if (!pack) throw new Error(problem);
  const chat = pageChat(story, pack);
  const seen = new Set(known);
  return { ...pageData(engine, story, pack), order: chat.map((item) => item.stamp), fresh: chat.filter((item) => !seen.has(item.stamp)), effective: pack.effective, dynamicViews: pack.views };
}
