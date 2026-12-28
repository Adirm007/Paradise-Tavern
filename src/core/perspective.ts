/** The same branch and audience are used for handoff, lookup and revalidation. */
import type { BeliefInput, CharacterBelief, CapabilityCatalog, CapabilityAnswer, CapabilityEntry, CapabilityQuery, EffectivePackMeta, SourceRef } from '../shared/evolution';
import type { LoreRecord, StateStores } from '../shared/pack';
import type { Row, SessionDB } from './db';
import { effectiveLore, type LorePatch } from './lore';
import type { LoadedPack } from './packs';
import { digest } from './effective-pack';
import type { MemoryItem, RecallScope } from './memory';
import type { LibraryDB } from './library';
import type { Tree } from './state';
import type { Story } from './story';

/** Public only. Even a character with this name cannot grant a public desk access to private rows. */
export const PUBLIC = '@public';
export const DIRECTOR = '@director';
export function canKnow(vis: string, knowers: readonly string[], character?: string): boolean {
  if (character === undefined || vis === 'open') return true;
  return !!character && character !== PUBLIC && vis === 'limited' && knowers.includes(character);
}
export function canReadEdge(vis: string, character?: string): boolean {
  if (!character || vis === 'open') return character === undefined || vis === 'open';
  return vis.startsWith('[') && canKnow('limited', JSON.parse(vis) as string[], character);
}

export function loreAudience(record: LoreRecord, character?: string): boolean {
  if (character === undefined) return true;
  const flags = record.flags ?? [];
  if (flags.includes('sealed')) return false;
  const known = (record as LoreRecord & { known_by?: string[] }).known_by;
  if (Array.isArray(known) && !canKnow('limited', known, character)) return false;
  const audience = flags.flatMap(flag => /^(?:known_by|perspective):/.test(flag)
    ? flag.slice(flag.indexOf(':') + 1).split(/[,、]/).map(name => name.trim()) : []);
  return !audience.length || canKnow('limited', audience, character);
}

/** Raw beliefs are authoritative for bookkeeping. A false belief is not labelled false to the believer. */
export function beliefsAt(db: SessionDB, head: number, character?: string, due?: number, sourceHead = head): CharacterBelief[] {
  if (character === PUBLIC) return [];
  const chain = sourceHead === head ? undefined : new Set([0, ...db.chain(sourceHead)]);
  db.useBranch(head);
  const rows = db.all(`SELECT b.*,o.payload AS provenance FROM character_beliefs b JOIN chain c ON c.id=b.born_turn
    LEFT JOIN overrides o ON o.target='belief:'||b.id AND o.op='learned' AND o.born_turn=b.born_turn
    WHERE (? IS NULL OR b.character=?) ORDER BY c.depth,b.id`, character ?? null, character ?? null).map((row): Row => {
      const saved = row.provenance ? JSON.parse(row.provenance) : {};
      return { ...row, learnedAt: row.learned_at ?? saved.learnedAt, via: row.via ? JSON.parse(row.via) : saved.via };
    }).filter(row => row.learnedAt == null ? !chain || chain.has(row.born_turn) : due == null || row.learnedAt <= due);
  const superseded = new Set(rows.map(row => Number(row.supersedes)).filter(Boolean));
  return rows.filter(row => !superseded.has(row.id)).map(row => ({
    id: row.id, bornTurn: row.born_turn, character: row.character, kind: row.kind, text: row.text,
    source: row.source || undefined, memId: row.mem_id ?? undefined, supersedes: row.supersedes ?? undefined, createdAt: row.created_at,
    learnedAt: row.learnedAt, via: row.via,
  }));
}

export function perceived(belief: CharacterBelief) {
  const { id, bornTurn, kind, text, source, supersedes } = belief;
  return { id, bornTurn, text, source, supersedes, learnedAt: belief.learnedAt, via: belief.via, kind: kind === 'false_belief' ? 'fact' as const : kind };
}

export interface PerspectiveTime { due?: number; snapshotId?: string }
/** Local-only data. Raw state is used for evaluation and never sent as character material. */
export interface PerspectiveSnapshot {
  head: number; character?: string; due: number; effective?: EffectivePackMeta;
  beliefs: CharacterBelief[]; memories: [number, string][]; edges: number[]; turns: [number, string][];
  lore: { uid: number; patch: LorePatch }[];
  tree: Tree; stores?: StateStores; globals: Tree; symbols: Tree;
}
const memoryVersion = ({ id, text, quote, vis, knowers, who, tags, time, place }: MemoryItem) =>
  digest([id, text, quote, vis, knowers, who, tags, time, place]);

export function savePerspective(story: Story, turn: number, snapshotId: string, snapshot: PerspectiveSnapshot) {
  story.db.run("INSERT INTO overrides(target,op,payload,born_turn) VALUES (?,'snapshot',?,?)",
    'pov:' + snapshotId, JSON.stringify(snapshot), turn);
}

export interface CapabilityScope {
  story?: string; head?: number; task?: number; turnToken?: string; opening?: string; perspective?: string;
  scenes?: readonly string[]; due?: number; effective?: EffectivePackMeta;
}
const includesText = (values: readonly string[] | undefined, needle: string | undefined) =>
  !needle || !!values?.some(value => value.toLowerCase().includes(needle.toLowerCase()));
const admitted = (entry: CapabilityEntry, scope: CapabilityScope, versions: Set<string>) => {
  if (entry.revisionId && !versions.has(entry.revisionId)) return false;
  if (entry.perspectives?.length && !entry.perspectives.includes(PUBLIC) &&
      !entry.perspectives.includes(scope.perspective ?? PUBLIC)) return false;
  if (entry.openings?.length && (!scope.opening || !entry.openings.includes(scope.opening))) return false;
  if (entry.scenes?.length && !entry.scenes.some(scene => scope.scenes?.includes(scene))) return false;
  const timed = entry as CapabilityEntry & { learnedAt?: number; due?: number };
  if (scope.due != null && (timed.learnedAt ?? timed.due ?? -Infinity) > scope.due) return false;
  return true;
};

/** The authenticated scope is supplied separately from the untrusted filters. */
export function queryCapabilities(catalog: CapabilityCatalog, query: CapabilityQuery = {}, scope: CapabilityScope = {}): CapabilityAnswer {
  const { effective, index } = catalog;
  if (scope.effective && (effective.stamp !== scope.effective.stamp || effective.packId !== scope.effective.packId ||
      effective.basePackVersion !== scope.effective.basePackVersion)) throw new Error('能力目录与任务生效版本不符');
  if (query.stamp && query.stamp !== effective.stamp) throw new Error('能力版本已变化');
  for (const key of ['story', 'head', 'task', 'turnToken'] as const)
    if (query[key] != null && query[key] !== scope[key]) throw new Error('能力查询超出绑定的故事、分支或任务');
  const perspective = scope.perspective ?? PUBLIC;
  const offset = query.offset ?? 0;
  if (!Number.isSafeInteger(offset) || offset < 0 || (query.limit != null && (!Number.isSafeInteger(query.limit) || query.limit <= 0))) throw new Error('能力分页参数无效');
  const answer: CapabilityAnswer = { effective, perspective, opening: scope.opening, entries: [], total: 0, offset };
  if ((query.perspective != null && query.perspective !== perspective) ||
      (query.opening != null && query.opening !== scope.opening) ||
      (query.scene != null && !scope.scenes?.includes(query.scene))) return answer;
  const versions = new Set([...effective.revisions, ...effective.draft ?? []]);
  const entries = index.entries ?? [];
  const restricted = new Set<string>();
  const hiddenOwners = new Set(entries.filter(e => e.kind === 'mechanism' && !admitted(e, scope, versions)).map(e => e.id));
  const visible: CapabilityEntry[] = [];
  for (const entry of entries) {
    if (admitted(entry, scope, versions) && (!entry.mechanismId || !hiddenOwners.has(entry.mechanismId))) visible.push(entry);
    else {
      for (const id of entry.sourceIds ?? []) restricted.add(id);
      if (entry.kind === 'source') restricted.add(entry.id);
    }
  }
  // A permitted outer document can still contain a restricted child. Resolve
  // ancestry only on explicit raw reads, before matching or counting the range.
  const sources = (query.range || query.sourceIds ? catalog.sources : []) as CapabilityCatalog['sources'] & { get?(id: string): SourceRef | undefined };
  let ranged: SourceRef | undefined;
  if (query.range) {
    const id = query.range.id;
    if (restricted.has(id) || !visible.some(e => (e.kind === 'source' && e.id === id) || e.sourceIds?.includes(id))) return answer;
    if (sources.get) {
      for (const key of restricted) {
        const parent = sources.get(key)?.parent;
        if (parent === id) return answer;
        if (parent) restricted.add(parent);
      }
      ranged = sources.get(id);
    } else {
      const parents = new Map<string, string>();
      for (const source of sources) {
        if (source.id === id) ranged = source;
        if (source.parent) parents.set(source.id, source.parent);
      }
      for (const key of restricted) {
        const parent = parents.get(key);
        if (parent === id) return answer;
        if (parent) restricted.add(parent);
      }
    }
    if (!ranged || ranged.enabled === false || ranged.text == null) return answer;
  }
  const references = new Set<string>();
  const needle = query.query?.trim().toLowerCase();
  for (const entry of visible) {
    if (entry.kind === 'source' && restricted.has(entry.id)) continue;
    if (query.scene && entry.scenes?.length && !entry.scenes.includes(query.scene)) continue;
    const sourceIds = restricted.size ? entry.sourceIds?.filter(id => !restricted.has(id)) : entry.sourceIds;
    if (query.kinds && !query.kinds.includes(entry.kind) || query.ids && !query.ids.includes(entry.id) ||
      query.sourceIds && !query.sourceIds.some(id => sourceIds?.includes(id) || (entry.kind === 'source' && entry.id === id)) ||
      !includesText(entry.triggers, query.trigger) || !includesText(entry.objects, query.object) ||
      !includesText(entry.effects, query.effect) || !includesText(entry.relations, query.relation)) continue;
    if (needle && ![entry.title, entry.description, entry.id, entry.mechanismId, ...entry.objects ?? [], ...entry.effects ?? [],
      ...entry.relations ?? [], ...entry.triggers ?? [], ...entry.conditions ?? [], ...sourceIds ?? []].some(s => s?.toLowerCase().includes(needle))) continue;
    if (query.range && !(entry.kind === 'source' && entry.id === query.range.id || sourceIds?.includes(query.range.id))) continue;
    if (answer.total++ < offset || (query.limit != null && answer.entries.length >= query.limit)) continue;
    answer.entries.push(sourceIds ? { ...entry, sourceIds } : entry);
    if (query.range || query.sourceIds) for (const id of sourceIds ?? []) references.add(id);
    if (entry.kind === 'source') references.add(entry.id);
  }
  const next = offset + answer.entries.length;
  if (next < answer.total) answer.next = next;
  const requested = new Set(query.range ? [query.range.id] : query.sourceIds);
  if (requested.size && [...requested].some(id => references.has(id))) {
    const lookup = ranged ? [ranged] : sources.get ? [...requested].filter(id => references.has(id)).flatMap(id => sources.get!(id) ?? []) : sources;
    for (const source of lookup) {
      const { id, kind, title, hash } = source;
      if (!requested.has(id) || !references.has(id) || source.enabled === false) continue;
      const { range } = query;
      if (range && source.text != null) {
        const total = source.text.length;
        const start = range.start, end = Math.min(total, range.end ?? total);
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) throw new Error('原件区间无效');
        (answer.sources ??= []).push({ id, kind, title, hash, start, end, total, text: source.text.slice(start, end) });
      } else (answer.sources ??= []).push({ id, kind, title, hash });
      requested.delete(id);
      if (!requested.size) break;
    }
  }
  return answer;
}

export class Perspective {
  readonly snapshot?: PerspectiveSnapshot;
  readonly sourceHead: number;
  readonly due?: number;
  constructor(readonly story: Story, readonly head: number, readonly character?: string, readonly time: PerspectiveTime = {}) {
    if (!Number.isSafeInteger(head) || head < 0 || (head && !story.turn(head))) throw new Error('视角所在的幕已不存在');
    if (time.due != null && !Number.isFinite(time.due)) throw new Error('视角时标无效');
    this.due = time.due;
    this.sourceHead = head;
    if (time.snapshotId) {
      story.db.useBranch(head);
      const row = story.db.one(`SELECT o.payload FROM overrides o JOIN chain c ON c.id=o.born_turn
        WHERE o.target=? AND o.op='snapshot' ORDER BY c.depth DESC,o.id DESC LIMIT 1`, 'pov:' + time.snapshotId);
      if (!row) throw new Error('视角快照不在此分支');
      const saved = JSON.parse(row.payload) as PerspectiveSnapshot;
      if (saved.character !== character || (time.due != null && time.due !== saved.due) ||
          !story.db.one('SELECT 1 FROM chain WHERE id=?', saved.head)) throw new Error('视角快照与人物、时标或分支不符');
      this.snapshot = saved;
      this.due = saved.due;
      this.sourceHead = saved.head;
    } else if (time.due != null) {
      // A turn only becomes readable as a whole at its recorded horizon. Earlier
      // events in that turn use their own learnedAt, not the later turn prose.
      story.db.useBranch(head);
      const future = story.db.one(`SELECT t.parent_id FROM chain c JOIN turns t ON t.id=c.id
        JOIN prefs p ON p.key='world:report:'||t.id WHERE json_extract(p.value,'$.until') > ?
        ORDER BY c.depth,c.id LIMIT 1`, time.due);
      if (future) this.sourceHead = future.parent_id ?? 0;
    }
  }

  record(input: BeliefInput): CharacterBelief {
    const { db, memory } = this.story;
    const { character, text, kind, source, supersedes, memId } = input;
    if (this.snapshot) throw new Error('历史视角快照只读');
    if (input.learnedAt != null && !Number.isFinite(input.learnedAt)) throw new Error('认知时标无效');
    if (!character.trim() || !text.trim() || !['fact', 'hearsay', 'inference', 'false_belief'].includes(kind)) throw new Error('认知缺少人物、内容或有效类型');
    if (this.character !== undefined && this.character !== character) throw new Error('认知与任务人物不一致');
    return db.tx(() => {
      if (this.head && !this.story.turn(this.head)) throw new Error('认知所在的幕已删除');
      if (supersedes !== undefined && !beliefsAt(db, this.head, character).some(b => b.id === supersedes)) throw new Error('更正对象不在此人物的当前认知中');
      if (memId !== undefined) {
        const item = memory.load(this.head).items.get(memId);
        if (!item || item.hidden) throw new Error('认知依据不在当前时间线的有效记忆中');
        if (kind === 'fact' && !canKnow(item.vis, item.knowers, character)) throw new Error('人物尚不知晓这条事实');
      }
      const createdAt = Date.now();
      const id = db.run(`INSERT INTO character_beliefs (born_turn,character,kind,text,source,mem_id,supersedes,created_at)
        VALUES (?,?,?,?,?,?,?,?)`, this.head, character, kind, text, source ?? '', memId ?? null, supersedes ?? null, createdAt);
      const learnedAt = input.learnedAt ?? this.due;
      if (learnedAt !== undefined || input.via) {
        if (db.one("SELECT 1 FROM pragma_table_info('character_beliefs') WHERE name='learned_at'")) {
          db.run('UPDATE character_beliefs SET learned_at=?,via=? WHERE id=?', learnedAt ?? null, JSON.stringify(input.via ?? []), id);
        } else db.run("INSERT INTO overrides(target,op,payload,born_turn) VALUES (?,'learned',?,?)",
          'belief:' + id, JSON.stringify({ learnedAt, via: input.via }), this.head);
      }
      return { ...input, id, bornTurn: this.head, createdAt, learnedAt };
    });
  }

  beliefs(): CharacterBelief[] {
    const view = this.story.memory.load(this.head);
    return (this.snapshot?.beliefs ?? beliefsAt(this.story.db, this.head, this.character, this.due, this.sourceHead)).filter(b => {
      if (b.memId === undefined) return true;
      const item = view.items.get(b.memId);
      if (!item || item.hidden || (item.edited && b.text !== item.text)) return false;
      return b.kind !== 'fact' || canKnow(item.vis, item.knowers, b.character);
    });
  }
  private uncertain(beliefs = this.beliefs()) {
    if (this.character === undefined) return;
    return new Set(beliefs.flatMap(b => b.memId && b.kind !== 'fact' ? [b.memId] : []));
  }
  memories(uncertain = this.uncertain()): MemoryItem[] {
    const items = this.story.memory.visible(this.sourceHead, this.character, uncertain);
    if (!this.snapshot) return items;
    const saved = new Map(this.snapshot.memories);
    const current = new Map(this.story.memory.visible(this.head, this.character, uncertain).map(m => [m.id, memoryVersion(m)]));
    return items.filter(m => saved.get(m.id) === memoryVersion(m) && current.get(m.id) === saved.get(m.id));
  }
  relations() { return this.story.memory.relations(this.sourceHead, this.character, this.snapshot && new Set(this.snapshot.edges)); }

  /** Bulk projection shares one audience calculation for all turns of a long branch. */
  private scenes(uncertain: ReadonlySet<number> | undefined, memories: MemoryItem[]) {
    const { story, head, sourceHead, character } = this;
    const historical = story.memory.readableTurns(sourceHead, character, uncertain);
    const current = sourceHead === head ? historical : story.memory.readableTurns(head, character, uncertain);
    const saved = this.snapshot && new Map(this.snapshot.turns);
    const quotes = new Map<number, Set<string>>();
    for (const m of memories) if (m.quote) {
      const group = quotes.get(m.turn) ?? new Set<string>();
      group.add(m.quote);
      quotes.set(m.turn, group);
    }
    return (scene: NonNullable<ReturnType<Story['turn']>>) => {
      const turn = scene.id;
      const complete = historical.has(turn) && current.has(turn);
      const lines = complete ? [] : [...quotes.get(turn) ?? []].filter(q => scene.prose.includes(q));
      const value = complete ? { turn, depth: scene.depth, action: scene.action, prose: scene.prose, scene: scene.scene } :
        lines.length ? { turn, depth: scene.depth, action: '', prose: lines.join('\n'), scene: {} } : null;
      return saved && (!value || saved.get(turn) !== digest(value)) ? null : value;
    };
  }

  freeze(input: Pick<PerspectiveSnapshot, 'tree' | 'stores' | 'globals' | 'symbols' | 'effective' | 'due'> & {
    beliefs?: CharacterBelief[]; lore?: PerspectiveSnapshot['lore'];
  }): PerspectiveSnapshot {
    const beliefs = input.beliefs ?? this.beliefs();
    const uncertain = this.uncertain(beliefs);
    const memories = this.memories(uncertain);
    const view = this.story.memory.load(this.sourceHead);
    const project = this.scenes(uncertain, memories);
    return structuredClone({
      ...input, head: this.sourceHead, character: this.character, beliefs,
      memories: memories.map(m => [m.id, memoryVersion(m)] as [number, string]),
      edges: view.edges.filter(edge => canReadEdge(edge.vis, this.character)).map(edge => edge.id),
      turns: this.story.history(this.sourceHead).flatMap(t => {
        const scene = project(t);
        return scene ? [[t.id, digest(scene)] as [number, string]] : [];
      }),
      lore: [...this.story.loreEdits(this.sourceHead).map(({ uid, patch }) => ({ uid, patch })), ...input.lore ?? []],
    });
  }

  recallScope(): RecallScope | undefined {
    if (!this.snapshot && this.due === undefined) return;
    const uncertain = this.uncertain();
    const memories = this.memories(uncertain);
    const project = this.scenes(uncertain, memories);
    const edges = this.snapshot?.edges ?? this.story.memory.load(this.sourceHead).edges
      .filter(edge => canReadEdge(edge.vis, this.character)).map(edge => edge.id);
    return {
      uncertain, memories: new Set(memories.map(m => m.id)), edges: new Set(edges),
      turns: new Set(this.story.history(this.sourceHead).filter(t => project(t)).map(t => t.id)),
    };
  }

  /** Raw turns have no sentence-level ACL. For mixed scenes only independently attributed quotes are safe. */
  scene(turn: number) {
    const { story } = this;
    story.db.useBranch(this.sourceHead);
    if (!story.db.one('SELECT 1 FROM chain WHERE id=?', turn)) return null;
    const scene = story.turn(turn);
    if (!scene) return null;
    const uncertain = this.uncertain();
    return this.scenes(uncertain, this.memories(uncertain))(scene);
  }
  passages(query: string, limit?: number) { return this.story.memory.passages(this.sourceHead, query, limit, 0, this.character, this.recallScope()); }
  recall(query: string, limit?: number) {
    return this.story.memory.recall({ action: query, context: '', present: [], head: this.sourceHead, perspective: this.character, limit, investigate: true, scope: this.recallScope() });
  }
  recallAsync(query: string, library: LibraryDB, limit?: number, signal?: AbortSignal) {
    return this.story.memory.recallAsync({ action: query, context: '', present: [], head: this.sourceHead,
      perspective: this.character, limit, investigate: true, scope: this.recallScope(), signal }, library);
  }
  queryCapabilities(catalog: CapabilityCatalog, query: CapabilityQuery, binding: Pick<CapabilityScope, 'task' | 'turnToken'> = {}) {
    const { story, head, sourceHead, character, snapshot } = this;
    const meta = story.db.meta();
    const version = snapshot?.effective?.basePackVersion ?? story.turn(sourceHead)?.info.basePackVersion ?? meta.pack_version;
    if (catalog.effective.packId !== meta.pack_id || catalog.effective.basePackVersion !== version)
      throw new Error('能力目录不属于此故事的活动卡包版本');
    const first = story.db.chain(sourceHead)[0];
    const scene = this.scene(sourceHead)?.scene;
    return queryCapabilities(catalog, query, { ...binding, story: story.id, head, perspective: character, due: this.due,
      effective: snapshot?.effective, opening: first && story.turn(first)?.info.opening || undefined,
      scenes: [scene?.title, scene?.place, scene?.time, ...scene?.present ?? []].filter((s): s is string => !!s) });
  }

  records(pack: LoadedPack) {
    if (this.snapshot?.effective && (pack.manifest.id !== this.snapshot.effective.packId ||
      pack.manifest.version !== this.snapshot.effective.basePackVersion || pack.effective && pack.effective.stamp !== this.snapshot.effective.stamp))
      throw new Error('设定与任务冻结版本不一致');
    const edits = this.snapshot?.lore ?? this.story.loreEdits(this.sourceHead) as { uid: number; patch: LorePatch }[];
    return new Map(effectiveLore(pack.lore, edits, pack.traits).filter(record => loreAudience(record, this.character)).map(record => [record.id, record]));
  }

  /** Only already-open world material, with optional audience metadata from a pack. */
  lore<T extends { id: string; open: boolean; kind: string }>(hits: T[], records: ReadonlyMap<string, LoreRecord>): T[] {
    if (this.character === undefined) return hits;
    return hits.filter(hit => {
      if (!hit.open || hit.kind !== 'world') return false;
      const record = records.get(hit.id);
      return !!record && !record.locked && record.enabled !== false && loreAudience(record, this.character);
    });
  }

  materials() {
    return {
      head: this.head, perspective: this.character, due: this.due, snapshotId: this.time.snapshotId,
      beliefs: this.character === undefined ? this.beliefs() : this.beliefs().map(perceived),
      memories: this.memories(), relations: this.relations(),
    };
  }
}
