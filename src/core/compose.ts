/** Everything a turn needs before writing starts: prepared state, lore in force, rendered sections. */
import { primaryStore, type SandboxMessage, type SandboxNote } from '../sandbox/protocol';
import { isPlainObject, type Json } from '../shared/logic';
import type { LoreRecord, SectionRecord, StateStores } from '../shared/pack';
import { applyRules, fillNames, PLACEMENT, selectRules, type RewriteNames } from '../shared/rewrite';
import { mergeTrees } from '../shared/values';
import { activateLore, effectiveLore, plainWording, type ActiveLore, type LorePatch } from './lore';
import type { LoadedPack } from './packs';
import { emptyStore, phaseSpace, splitTree, type BoundGeneration, type PhaseWorld, type ScriptStore } from './programs';
import { messageOf } from './reply';
import { runStage, stageErrors } from './stage-runner';
import { renderResolved, type RunOptions } from './rules';
export { renderResolved } from './rules';
import { draftRevisions, migrateState, syncMappings } from './effective-pack';
import { safeMatcher } from './safe-match';
import type { Tree } from './state';
import type { Story, Turn } from './story';
import { TemplateHost, type TemplateInput } from './template-env';

export interface Cast { user: string; char: string; persona: string }
export interface Composed {
  prepared?: Tree; ruleTriggers?: string[];
  tree: Tree; globals: Tree; store: ScriptStore; symbols: Tree; lore: LoreRecord[]; active: ActiveLore[]; triggered: string[]; sections: { record: SectionRecord; text: string }[]; notes: SandboxNote[]; notices: string[]; problems: string[];
  loreEdits: { uid: number; patch: LorePatch }[]; generations: BoundGeneration[]; cast: Cast; depth: number; elapsedMs: number;
  /** Whether an entry's conditions hold right now, keywords aside. */
  valid: (id: string) => boolean;
}

export const DEFAULT_SCAN_DEPTH = 3;

export function castOf(story: Story, pack: LoadedPack | null): Cast {
  const cfg = story.db.meta().cfg;
  return { user: String(cfg.user || '玩家'), char: String(cfg.char || pack?.manifest.cast.char || pack?.manifest.title || '叙述者'), persona: String(cfg.persona ?? '') };
}

export function fillTree(value: Json, names: RewriteNames): Json {
  if (typeof value === 'string') return fillNames(value, names);
  if (Array.isArray(value)) return value.map((item) => fillTree(item, names));
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(Object.entries(value as Tree).map(([key, item]) => [fillNames(key, names), fillTree(item, names)]));
}

/** The card's own starting tree, before any opening has touched it. */
export function baseTree(pack: LoadedPack, names: RewriteNames): Tree {
  const tree = fillTree(structuredClone(pack.state.initial), names) as Tree;
  const locals = structuredClone(pack.state.locals);
  if (!pack.manifest.state.framework) return mergeTrees(locals, tree) as Tree;
  return Object.keys(locals).length ? { ...tree, $vars: locals } : tree;
}

/** Every branch turn as chat messages, oldest first: what the player did, then what was written. */
export function chatOf(pack: LoadedPack, story: Story, turns: Turn[], cast: Cast, action?: string): SandboxMessage[] {
  const was = story.players();
  const chat = turns.flatMap((turn): SandboxMessage[] => [
    ...(turn.action ? [{ role: 'user' as const, name: was?.(turn).user || cast.user, text: turn.action }] : []), { role: 'assistant' as const, name: cast.char, text: messageOf(pack.layout, turn) },
  ]);
  if (action !== undefined) chat.push({ role: 'user', name: cast.user, text: action });
  return chat;
}

/** Scripts read variables off individual messages; the last few carry the tree they were written with. */
export function withData(chat: SandboxMessage[], tree: Tree, before: Tree | null, framework: boolean): SandboxMessage[] {
  const wrap = (value: Tree): Record<string, Json> => { if (!framework) return value; const { state } = splitTree(value, true); return { stat_data: state, display_data: state, delta_data: {}, schema: {}, initialized_lorebooks: {} }; };
  return chat.map((item, index) => (index >= chat.length - 3 && index < chat.length - 1 ? { ...item, data: wrap(index === chat.length - 2 || !before ? tree : before) } : item));
}

export const cardFields = (pack: LoadedPack): Record<string, string> => Object.fromEntries(Object.entries(pack.card).filter(([, value]) => typeof value === 'string')) as Record<string, string>;

export interface ComposeRequest extends RunOptions { story: Story; pack: LoadedPack; head: number; tree: Tree; globals: Tree; store: ScriptStore; action: string; seed: string; now: number; scanDepth: number; prepare: boolean; /** What of the card gives way to a plugin, as document ids. */ mute?: ReadonlySet<string> }

export function templateBase(pack: LoadedPack, story: Pick<Story, 'id'>, cast: Cast, chat: SandboxMessage[], extra: { stores?: StateStores; globals: Tree; symbols: Tree; lore: LoreRecord[]; seed: string; now: number; turn: number }): Omit<TemplateInput, 'tree' | 'calls'> {
  return { framework: pack.manifest.state.framework, mappings: pack.mappings, primary: primaryStore(pack.state),
    stores: extra.stores ?? structuredClone(pack.state.stores), functions: pack.functions, globals: extra.globals, user: cast.user, char: cast.char, chat, lore: extra.lore, book: String((pack.card as Tree).book ?? ''), symbols: extra.symbols, card: cardFields(pack), seed: extra.seed, now: extra.now, chatId: story.id, turn: extra.turn };
}

export const seedNumber = (seed: string): number => { let value = 2166136261; for (let index = 0; index < seed.length; index += 1) value = Math.imul(value ^ seed.charCodeAt(index), 16777619); return (value >>> 0) % 2147483647 || 1; };

/** Entries that a plugin stands in for do not hold, whatever the card or its scripts say. */
export const hush = (lore: LoreRecord[], mute: ReadonlySet<string> | undefined): LoreRecord[] => (mute?.size ? lore.map((item) => (mute.has(`lore:${item.id}`) ? { ...item, enabled: false } : item)) : lore);

export async function compose(request: ComposeRequest): Promise<Composed> {
  const { story, pack, head, action, seed, now } = request;
  const cast = castOf(story, pack);
  const turns = story.history(head);
  const depth = (turns.at(-1)?.depth ?? 0) + 1;
  const chat = chatOf(pack, story, turns, cast, request.prepare ? action : undefined);
  const framework = pack.manifest.state.framework;
  const edits = story.loreEdits(head) as { uid: number; patch: LorePatch }[];
  const problems: string[] = [];
  const started = performance.now();

  const lore = hush(effectiveLore(pack.lore, edits, pack.traits), request.mute);
  const snapshot = story.scriptSnapshot(head);
  if (snapshot.warning) problems.push(snapshot.warning);
  const staged = request.prepare ? story.staged(seed) : null;
  const kept = staged?.base === head && staged.status === 'begun' ? staged.draft : undefined;
  const working = staged?.base === head && ['staged', 'begun'].includes(staged.status) ? staged.draft.tree : undefined;
  let initial = structuredClone(working ?? request.tree);
  const space = phaseSpace(pack, { tree: initial, store: kept?.store ?? request.store, globals: kept?.globals ?? request.globals });
  if (!working && staged && staged.base === head) for (const revision of draftRevisions(story, staged))
    initial = migrateState(initial, revision.artifact, pack.mappings, space);
  syncMappings(initial, pack.mappings ?? [], undefined, space);
  const world: PhaseWorld = { tree: initial, stores: space?.stores, globals: request.globals, store: request.store ?? emptyStore(), chat: withData(chat, initial, null, framework), user: cast.user, char: cast.char, sessionId: story.id, lore, seed: seedNumber(seed), now, answers: {} };
  return prepareWorld({
    ...request, world, cast, depth, started, kept, edits, problems, symbols: snapshot.symbols,
    history: turns.map(turn => ({ depth: turn.depth, ids: turn.info.lore ?? [] })),
  });
}

export interface Preparation extends RunOptions {
  pack: LoadedPack; world: PhaseWorld; seed: string; depth: number; action: string;
  tree?: Tree; cast?: Cast; started?: number; symbols?: Tree;
  history?: { depth: number; ids: string[] }[];
  kept?: Record<string, any>; edits?: { uid: number; patch: LorePatch }[]; problems?: string[];
  scanDepth?: number; prepare?: boolean; mute?: ReadonlySet<string>;
}

/** The same post-hook template and lore pass for a real draft, a preview or an isolated replay. */
export async function prepareWorld(request: Preparation): Promise<Composed> {
  const { world, pack, seed, depth, kept, edits = [], problems = [], started = performance.now(), action, history = [] } = request;
  const { tree: initial, chat, now } = world;
  const cast = request.cast ?? { user: world.user, char: world.char, persona: '' };
  let lore = world.lore;
  const stage = request.prepare !== false && !kept?.tree ? await runStage({
    ...request, stage: 'prepare', action: undefined, world, turn: depth, before: request.tree ?? initial, prepared: initial, symbols: request.symbols,
    input: { messages: [{ role: 'user', content: action }], lastIndex: chat.length - 1 },
  }) : undefined;
  if (stage) problems.push(...stageErrors(stage));
  const prepared = stage?.phase;
  const notes: SandboxNote[] = prepared?.notes ?? kept?.phaseNotes ?? [];
  const loreEdits = prepared?.lore ?? kept?.loreEdits ?? [];
  const turnLore = prepared?.turnLore ?? kept?.turnLore ?? [];
  if (loreEdits.length || turnLore.length) lore = hush(effectiveLore(request.edits ? pack.lore : lore,
    [...edits, ...loreEdits, ...turnLore], pack.traits), request.mute);
  const symbols: Tree = stage?.symbols ?? kept?.symbols ?? request.symbols ?? {};
  const store = structuredClone(stage?.store ?? kept?.store ?? world.store) as ScriptStore;
  const globals: Tree = structuredClone(stage?.globals ?? kept?.globals ?? world.globals);
  const base = templateBase(pack, { id: world.sessionId }, cast, chat, { globals, stores: store.stores, symbols, lore, seed, now, turn: depth });
  const tree = stage?.tree ?? initial;

  const spoken = chat.map((item) => item.text).reverse();
  return renderResolved({ ...base, tree: structuredClone(tree) }, pack.functions, (host) => {
    const found = activateLore({ lore, host, messages: spoken, scan: notes.filter((item) => item.scan).map((item) => item.content), scanDepth: request.scanDepth ?? DEFAULT_SCAN_DEPTH, depth, history, seed, user: cast.user, char: cast.char });
    const sections = pack.sections.flatMap(record => {
      const preset = (record as SectionRecord & { preset?: { on?: boolean } }).preset;
      if (preset?.on === false || request.mute?.has(`sec:${record.id}`)) return [];
      try {
        const text = plainWording(host.text(record).trim(), pack.layout);
        return text ? [{ record, text }] : [];
      } catch (error) { found.errors.push(`${record.title}：${(error as Error).message}`); return []; }
    });
    const rules = (depthOf: number) => selectRules(pack.regexes, { layer: 'prompt', placement: PLACEMENT.lore, depth: depthOf });
    const active = found.active.map((item) => ({ ...item, text: plainWording(applyRules(item.text, rules(item.record.depth), cast, safeMatcher).trim(), pack.layout) })).filter((item) => item.text);
    return {
      tree: kept?.tree ?? host.input.tree, prepared: kept?.prepared ?? host.input.tree, ruleTriggers: kept?.triggered ?? stage?.triggered,
      globals: kept?.globals ?? host.input.globals, store: kept?.store ?? { ...store, stores: host.input.stores }, symbols, lore, active, triggered: found.triggered, sections, notes: notes.filter((item) => !item.scanOnly), notices: prepared?.notices ?? [], problems: [...new Set([...problems, ...found.errors])], loreEdits, generations: prepared?.generations ?? kept?.generations ?? [],
      cast, depth, elapsedMs: Math.round(performance.now() - started),
      valid: (id) => { const record = lore.find((item) => item.id === id); if (!record?.enabled || record.locked) return false; return host.when(record); },
    };
  }, request);
}

/** Entries that decorate a finished reply instead of guiding it. */
export function renderEntries(host: TemplateHost, lore: LoreRecord[]): { title: string; where: 'before' | 'after'; text: string }[] {
  return lore.filter((record) => record.enabled && !record.locked && record.flags.some((flag) => flag.startsWith('render_'))).sort((a, b) => a.order - b.order).flatMap((record) => {
    if (!host.when(record)) return []; const text = host.text(record).trim(); return text ? [{ title: record.title, where: record.flags.includes('render_before') ? 'before' as const : 'after' as const, text }] : [];
  });
}
