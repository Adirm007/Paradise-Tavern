/**
 * Story memory with optional semantic ranking: the agent hands over a few structured lines with each turn, everything
 * else — indexing, linking, supersession, recall, consolidation — is deterministic and branch-scoped.
 */
import type { RecallDiagnostics } from '../shared/evolution';
import { beliefsAt, canKnow, canReadEdge, DIRECTOR, PUBLIC } from './perspective';
import { embeddingScores, memoryProviders, rerankScores, type RetrievalContext } from './memory-providers';
import type { LibraryDB } from './library';
import { estimateTokens, ftsQuery, gramText, normalize, tokenize } from '../shared/text';
import type { Row, SessionDB } from './db';
import { standsAlone } from './people';
import { readingText, type Block } from './prose';

export type MemoryKind = 'event' | 'fact' | 'person' | 'item' | 'place' | 'quest' | 'secret' | 'arc' | 'relation' | 'alias';
export interface MemoryInput {
  kind: MemoryKind; text: string; who?: string[]; place?: string; time?: string; quote?: string; weight?: number; known_by?: string[]; replaces?: number[]; done?: boolean; rel?: string; tags?: string[]; parts?: number[]; facet?: string; src?: string; born?: number;
}
export interface MemoryItem {
  id: number; kind: MemoryKind; text: string; tags: string[]; weight: number; status: 'active' | 'done' | 'archived'; vis: 'open' | 'limited' | 'sealed'; src: string; turn: number; depth: number; place: string; time: string; quote: string; parts: number[]; replaces: number | null;
  who: string[]; knowers: string[]; pinned: boolean; hidden: boolean; edited: boolean;
}
/** One line of a past that arrives whole. Under the same `key`, a later line takes the place of an earlier one; an arc that says where it begins covers the events since. */
export interface Adopted extends MemoryInput { turn: number; key?: string; since?: number }
/** Relations and other names carry no mark of where they came from, so whoever takes them in keeps their numbers. */
export interface Ties { edges: number[]; aliases: number[] }
/** A historical desk may narrow the current projection, never grant access. */
export interface RecallScope {
  memories: ReadonlySet<number>; turns: ReadonlySet<number>; edges: ReadonlySet<number>;
  /** Which factual sources were in doubt at the time, even if corrected later. */
  uncertain?: ReadonlySet<number>;
}
export interface RecallRequest { head: number; action: string; context: string; present: string[]; limit?: number; budget?: number; skip?: ReadonlySet<number>; perspective?: string; investigate?: boolean; signal?: AbortSignal; scope?: RecallScope }
export interface RecallHit { item: MemoryItem; score: number; why: string[] }
export interface PassageHit { turn: number; depth: number; text: string; score: number }
export interface RecallResult { hits: RecallHit[]; passages: PassageHit[]; entities: string[]; mode: 'normal' | 'look-back' | 'idle'; trace: RecallDiagnostics['trace']; diagnostics: RecallDiagnostics; comparisons?: RecallDiagnostics[] }

/** The engine records the full trace locally after constructing the actual response. */
const traces = new WeakMap<RecallResult, RecallDiagnostics>();
export const recallDiagnostics = (found: RecallResult) => traces.get(found) ?? found.diagnostics;
function projectRecall(found: RecallResult, request: RecallRequest, compare = false) {
  if (!request.investigate || compare) return found;
  const full = found.diagnostics;
  traces.set(found, full);
  found.trace = [];
  found.diagnostics = {
    mode: full.mode, head: full.head, perspective: full.perspective, trace: [],
    ...(full.errors?.length ? { errors: full.errors } : {}),
    delivered: full.delivered, estimatedTokens: full.estimatedTokens,
  };
  return found;
}

interface Entity { id: number; name: string; kind: string; aliases: { text: string; guard: string | null }[] }
interface View {
  head: number; depth: number; stamp: string;
  heir: Map<number, number>; contributors: Map<number, number[]>; retired: Map<number, MemoryItem>; disclosed: Set<number>;
  items: Map<number, MemoryItem>; entities: Map<number, Entity>; byName: Map<string, number>; memEntities: Map<number, number[]>;
  unsafeTurns: Set<number>; access: Map<string | undefined, Set<number>>;
  edges: { id: number; vis: string; src: number; dst: number; rel: string; weight: number; note: string; turn: number }[];
}

type Audience = Pick<MemoryItem, 'vis' | 'knowers'>;
function intersect(target: Audience, source: Audience) {
  if (source.vis === 'open' || target.vis === 'sealed') return;
  target.knowers = source.vis === 'sealed' ? [] : target.vis === 'limited'
    ? target.knowers.filter(name => source.knowers.includes(name)) : [...source.knowers];
  target.vis = target.knowers.length ? 'limited' : 'sealed';
}
function sameAudience(left: Audience, right: Audience) {
  return left.vis === right.vis && (left.vis !== 'limited' ||
    left.knowers.length === right.knowers.length && left.knowers.every(name => right.knowers.includes(name)));
}

const KIND_LABEL: Record<MemoryKind, string> = { event: '事件', fact: '设定', person: '人物', item: '物品', place: '地点', quest: '线索', secret: '秘密', arc: '篇章', relation: '关系', alias: '别名' };
const KIND_BY_LABEL: Record<string, MemoryKind> = { 事件: 'event', 剧情: 'event', 纪要: 'event', 设定: 'fact', 事实: 'fact', 人物: 'person', 角色: 'person', 物品: 'item', 道具: 'item', 地点: 'place', 场所: 'place', 线索: 'quest', 任务: 'quest', 伏笔: 'quest', 约定: 'quest', 未决: 'quest', 悬念: 'quest', 目标: 'quest', 承诺: 'quest', 冲突: 'event', 经过: 'event', 规则: 'fact', 势力: 'fact', 秘密: 'secret', 关系: 'relation', 别名: 'alias', 篇章: 'arc', 阶段: 'arc' };
export const kindLabel = (kind: MemoryKind): string => KIND_LABEL[kind] ?? kind;
const LOOK_BACK = /还记得|记不记得|之前|以前|上次|上回|当初|那时|那天|曾经|回忆|回想|往事|第一次|最初|earlier|remember|last time/i;
const IDLE = /^(?:[嗯哦啊唔好的行可以继续然后接着下一步。，.!！?？~～…\s]|ok|okay|go on|continue|next)*$/i;
const PRONOUN = /[他她它]们?|这(?:个|位|件|里|家伙)|那(?:个|位|件|里|家伙)|对方|此人|刚才/;
const WEIGHTS = { tags: 3, gist: 2.2, quote: 1.6, body: 1 };
const RRF = 24;
const KEEP_RECENT = 8;
/** Chapters of these sources were put together by counting, not by reading. */
const COUNTED: readonly string[] = ['import', 'auto'];
const ARC_SIZE = 20;

const clean = (text: unknown): string => String(text ?? '').replace(/\s+/g, ' ').trim();
const list = (value: unknown): string[] => (Array.isArray(value) ? value : value === undefined || value === null || value === '' ? [] : String(value).split(/[,，、/]/)).map(clean).filter(Boolean);
const BLANK_KNOWER = /^(?:无|无人|无人知晓|封存|秘密|保密|仅当事人|当事人|旁白|系统|未知|不明|none|nobody|sealed)$/i;
const KNOWER_NOTE = /^(?<name>.{2,}?)(?:仅觉反常|暗中察觉|有所察觉|心存怀疑|略有怀疑|暗自怀疑|半信半疑|隐约觉察|略知一二|仅知部分|仅知其一|不知全貌|及其同伙|及同伙|等人|怀疑|存疑|察觉|猜疑|猜测|推测)$/;
/** Cleans person/entity names from `who` or `known_by`, splitting semicolons/commas and stripping epistemic notes. */
function cleanEntityName(raw: string): string {
  let name = clean(raw).replace(/^@+/, '').replace(/\s*[（(][^）)]*[）)]\s*$/, '').trim();
  const note = KNOWER_NOTE.exec(name);
  if (note?.groups?.name) name = note.groups.name.trim();
  if (!name || name.length > 24 || BLANK_KNOWER.test(name) || /^\d+$/.test(name) || /[。！？!?\n]/.test(name)) return '';
  return name;
}
function nameList(value: unknown): string[] {
  const raw = Array.isArray(value) ? value.map(clean) : value === undefined || value === null || value === '' ? [] : [String(value)];
  const parts = raw.flatMap((entry) => entry.split(/[,，、/；;]+|\s+(?:和|与|及|and)\s+/i));
  return [...new Set(parts.map(cleanEntityName).filter(Boolean))];
}
const nameKey = (name: string): string => normalize(name).replace(/[\s·・•.\-—_'’"“”「」]/g, '').replace(/(?:先生|小姐|女士|大人|殿下|阁下|同学|老师|前辈)$/u, '') || normalize(name);

function parseLine(source: string): MemoryInput | null {
  const match = /^\s*(?:[-*]\s*)?([\u4e00-\u9fff]{2})(!|！|√)?\s*(?:>\s*#?(\d+(?:\s*,\s*#?\d+)*))?\s*(?:[（(]\s*知情\s*[:：]?\s*([^）)]*)[）)])?\s*[:：]\s*([\s\S]+)$/.exec(source);
  const kind = match ? KIND_BY_LABEL[match[1]!] : undefined;
  // `@12` or `于@56初次兑现` is a scene number, `@阿舟` is somebody in it (never starting with a digit or inside an email).
  const body = (match && kind ? match[5]! : source).replace(/(?<![A-Za-z0-9])@(\d+)(?![\dA-Za-z])/gu, '第 $1 幕');
  const who = nameList([...body.matchAll(/(?<![A-Za-z0-9])@(?!\d)([\p{L}\p{N}·・-]+)/gu)].map((item) => item[1]!));
  const input: MemoryInput = { kind: kind ?? 'event', text: clean(body.replace(/(?<![A-Za-z0-9])@(?!\d)([\p{L}\p{N}·・-]+)/gu, '$1')), ...(who.length ? { who } : {}) };
  // A line without a label it knows is still something that happened; the names in it count all the same.
  if (!match || !kind) return source.trim().length >= 4 ? input : null;
  if (match[2]) input.done = true;
  if (match[3]) input.replaces = match[3].split(',').map((item) => Number(item.replace(/\D/g, '')));
  if (match[4] !== undefined) input.known_by = nameList(match[4]);
  return input;
}

export function readMemoryInput(value: unknown): { items: MemoryInput[]; errors: string[] } {
  const items: MemoryInput[] = [];
  const errors: string[] = [];
  const raw = typeof value === 'string' ? (/^\s*\[/.test(value) ? (() => { try { return JSON.parse(value) as unknown[]; } catch { return value.split('\n'); } })() : value.split('\n')) : Array.isArray(value) ? value : value ? [value] : [];
  for (const entry of raw) {
    if (typeof entry === 'string') { if (!entry.trim()) continue; const parsed = parseLine(entry); if (parsed) items.push(parsed); else errors.push(`看不懂：${entry}`); continue; }
    if (!entry || typeof entry !== 'object') continue;
    const row = entry as Record<string, unknown>;
    const kind = (KIND_LABEL[row.kind as MemoryKind] ? row.kind : KIND_BY_LABEL[clean(row.kind)]) as MemoryKind | undefined;
    const text = clean(row.text ?? row.content ?? row.rel);
    if (!kind) { errors.push(`未知种类 ${clean(row.kind) || '（空）'}，可用：${Object.keys(KIND_LABEL).join(' / ')}`); continue; }
    if (!text) { errors.push(`${KIND_LABEL[kind]}缺少内容`); continue; }
    const numbers = (input: unknown) => (Array.isArray(input) ? input : input === undefined || input === null ? [] : [input]).map((item) => Number(String(item).replace(/\D/g, ''))).filter((item) => item > 0);
    items.push({ kind, text, who: nameList(row.who), place: clean(row.place), time: clean(row.time), quote: clean(row.quote), weight: Math.min(5, Math.max(1, Math.round(Number(row.weight ?? 3)) || 3)), ...(row.known_by !== undefined ? { known_by: nameList(row.known_by) } : {}), replaces: numbers(row.replaces), done: row.done === true, rel: clean(row.rel), tags: list(row.tags), parts: numbers(row.parts), facet: clean(row.facet) });
  }
  return { items, errors };
}

/** Near-identical wording still says something new when a number, a negation or a direction differs. */
const DECISIVE = /\d+(?:\.\d+)?|[零一二三四五六七八九十百千万亿两半]+|[不没无未非别勿莫难]|[上下左右东西南北前后内外]|(?<![\w])(?:not|never|no)(?![\w])/g;
const sameClaim = (a: string, b: string): boolean => { const marks = (text: string) => (normalize(text).match(DECISIVE) ?? []).join(' '); return marks(a) === marks(b); };
const jaccard = (a: ReadonlySet<string>, b: ReadonlySet<string>): number => { let common = 0; for (const item of a) if (b.has(item)) common += 1; return common / Math.max(1, a.size + b.size - common); };

const STOP = /(?<=[。！？!?…][」』”’"）)]*)(?![」』”’"）)。！？!?…])/;
/** Whole sentences. What somebody says is not broken off in the middle, however many stops it has. */
function sentencesOf(text: string): string[] {
  return text.split(/\n+/).flatMap((line) => {
    const out: string[] = [];
    for (const piece of line.split(STOP)) {
      const last = out.at(-1);
      if (last !== undefined && (last.match(/[「『“（(]/g)?.length ?? 0) > (last.match(/[」』”）)]/g)?.length ?? 0)) out[out.length - 1] = last + piece; else out.push(piece);
    }
    return out.map((item) => item.trim()).filter(Boolean);
  });
}
/** The sentences that carry the most names, quotes and turns of events, whole and in order. */
export function keySentences(text: string, names: string[]): string {
  const sentences = sentencesOf(text.replace(/^【[^】]*】$/gm, '').replace(/<\/?[\p{L}_][^<>\n]*>/gu, '')).filter((item) => item.length >= 8);
  const scored = sentences.map((sentence, index) => ({ sentence, index, score: names.filter((name) => sentence.includes(name)).length * 1.5 + (/[「『“]/.test(sentence) ? 0.6 : 0) + (/决定|答应|发现|离开|得到|失去|死|杀|承诺|约定|受伤|告诉|交给|抵达|来到/.test(sentence) ? 1.4 : 0) + (index === 0 || index === sentences.length - 1 ? 0.8 : 0) - Math.max(0, sentence.length - 90) / 60 }));
  const chosen: typeof scored = [];
  let room = 260;
  for (const item of scored.sort((a, b) => b.score - a.score)) { if (chosen.length === 3) break; if (item.sentence.length > room && chosen.length) continue; chosen.push(item); room -= item.sentence.length; }
  const said = chosen.sort((a, b) => a.index - b.index).map((item) => item.sentence).join('');
  return said;
}

export class MemoryStore {
  private view: View | null = null;
  /** Bound by the task desk. Runs inside the same write transaction as a correction. */
  onChange?: (head: number, ids: ReadonlySet<number>) => void;
  constructor(private readonly store: SessionDB) { if (store.upgraded) this.rebuildIndex(); }

  forget(): void { this.view = null; }

  // -- Branch view ----------------------------------------------------------------------------

  load(head: number): View {
    this.store.useBranch(head);
    const stamp = String(this.store.one("SELECT (SELECT COALESCE(MAX(id), 0) FROM mem) || ':' || (SELECT COALESCE(MAX(id), 0) FROM overrides) || ':' || (SELECT COUNT(*) FROM overrides) || ':' || (SELECT COALESCE(MAX(id), 0) FROM edges) || ':' || (SELECT COALESCE(MAX(id), 0) FROM aliases) || ':' || (SELECT COALESCE(MAX(id), 0) FROM knows) || ':' || (SELECT COUNT(*) FROM knows) || ':' || (SELECT COALESCE(MAX(id), 0) FROM character_beliefs) || ':' || (SELECT COUNT(*) FROM mem) AS stamp")!.stamp);
    if (this.view?.head === head && this.view.stamp === stamp) return this.view;
    const entities = new Map<number, Entity>();
    const byName = new Map<string, number>();
    const same = new Map<number, number>();
    const self = (id: number): number => { let at = id; while (same.has(at)) at = same.get(at)!; return at; };
    // One name is one person, whichever turn wrote it down first: an old scene may be gone over long after a newer one.
    for (const row of this.store.all('SELECT e.* FROM entities e JOIN chain c ON c.id = e.born_turn ORDER BY e.id')) {
      const known = byName.get(nameKey(row.name));
      if (known) { same.set(Number(row.id), known); continue; }
      entities.set(Number(row.id), { id: Number(row.id), name: String(row.name), kind: String(row.kind), aliases: [] });
      byName.set(nameKey(row.name), Number(row.id));
    }
    // A stranger who turns out to be someone known becomes that person, on the branches where it came out.
    for (const row of this.store.all('SELECT a.* FROM aliases a JOIN chain c ON c.id = a.born_turn ORDER BY a.id')) {
      const owner = entities.get(self(Number(row.entity_id)));
      if (!owner) continue;
      owner.aliases.push({ text: String(row.alias), guard: row.guard ? String(row.guard) : null });
      if (row.guard) continue;
      const key = nameKey(row.alias);
      const other = entities.get(byName.get(key) ?? -1);
      if (!other) byName.set(key, owner.id);
      else if (other !== owner && nameKey(other.name) === key) {
        same.set(other.id, owner.id);
        entities.delete(other.id);
        owner.aliases.push(...other.aliases);
        for (const [name, id] of byName) if (id === other.id) byName.set(name, owner.id);
      }
    }
    const memEntities = new Map<number, number[]>();
    for (const row of this.store.all('SELECT me.mem_id, me.entity_id FROM mem_ent me JOIN mem m ON m.id = me.mem_id JOIN chain c ON c.id = m.born_turn')) memEntities.set(Number(row.mem_id), [...new Set([...(memEntities.get(Number(row.mem_id)) ?? []), self(Number(row.entity_id))])]);
    const knowers = new Map<number, string[]>();
    for (const row of this.store.all('SELECT k.mem_id, k.entity_id FROM knows k JOIN chain c ON c.id = k.born_turn')) { const name = entities.get(self(Number(row.entity_id)))?.name; if (name) knowers.set(Number(row.mem_id), [...new Set([...(knowers.get(Number(row.mem_id)) ?? []), name])]); }
    const items = new Map<number, MemoryItem>();
    for (const row of this.store.all('SELECT m.*, c.depth AS depth FROM mem m JOIN chain c ON c.id = m.born_turn ORDER BY m.id')) {
      items.set(Number(row.id), {
        id: Number(row.id), kind: (KIND_LABEL[row.kind as MemoryKind] ? row.kind : 'fact') as MemoryKind, text: String(row.text), tags: String(row.cues).split('|').map((item) => item.trim()).filter(Boolean), weight: Number(row.salience), status: row.status === 'done' || row.status === 'archived' ? row.status : 'active',
        vis: row.vis === 'limited' || row.vis === 'sealed' ? row.vis : 'open', src: String(row.src), turn: Number(row.born_turn), depth: Number(row.depth), place: String(row.place), time: String(row.story_time), quote: String(row.quote), parts: JSON.parse(String(row.parts || '[]')), replaces: row.supersedes ? Number(row.supersedes) : null,
        who: (memEntities.get(Number(row.id)) ?? []).map((id) => entities.get(id)?.name ?? '').filter(Boolean), knowers: knowers.get(Number(row.id)) ?? [], pinned: false, hidden: false, edited: false,
      });
    }
    // Project permissions before deciding whether a successor can replace its sources.
    // This also repairs earlier merges whose stored ACL was copied from the first row.
    const heir = new Map<number, number>();
    const contributors = new Map<number, number[]>();
    const explicit = new Set<number>();
    const disclosed = new Set<number>();
    const flags = new Map<number, { pin?: boolean; hide?: boolean }>();
    const editedThrough = new Map<number, number>();
    for (const row of this.store.all("SELECT o.* FROM overrides o JOIN chain c ON c.id = o.born_turn WHERE o.target LIKE 'mem:%' ORDER BY o.id")) {
      const id = Number(/^mem:(\d+)$/.exec(String(row.target))?.[1]);
      // Rewording belongs to that one line: whatever replaced it was either agreed to or came from another branch.
      const item = items.get(id);
      if (!item) continue;
      const payload = row.payload ? JSON.parse(String(row.payload)) as Record<string, any> : {};
      if (row.op === 'pin' || row.op === 'unpin') flags.set(id, { ...flags.get(id), pin: item.pinned = row.op === 'pin' });
      else if (row.op === 'hide' || row.op === 'show') flags.set(id, { ...flags.get(id), hide: item.hidden = row.op === 'hide' });
      else if (row.op === 'edit') { item.text = String(payload.text ?? item.text); item.edited = true; editedThrough.set(id, Number(payload.through ?? Infinity)); item.quote = String(payload.quote ?? ''); item.tags = item.tags.filter(tag => tag.startsWith('面:')); if (Number(payload.weight)) item.weight = Number(payload.weight); }
      else if (row.op === 'vis') {
        if (['open','limited','sealed'].includes(payload.vis)) item.vis = payload.vis;
        if (Array.isArray(payload.knowers)) item.knowers = payload.knowers.map(String);
        explicit.add(id);
        if (payload.source) disclosed.add(id); else disclosed.delete(id);
      }
      else if (row.op === 'status') item.status = payload.status ?? item.status;
    }
    const unsafeTurns = new Set<number>();
    for (const item of items.values()) {
      const parents = [...(item.replaces ? [item.replaces] : []), ...(item.kind === 'arc' ? [] : item.parts)];
      if (!parents.length) continue;
      const sources = parents.map(id => items.get(id)).filter((m): m is MemoryItem => !!m && m.id < item.id);
      if (sources.length !== parents.length || sources.some(m => (editedThrough.get(m.id) ?? 0) >= item.id)) {
        unsafeTurns.add(item.turn);
        items.delete(item.id);
        continue;
      }
      if (!explicit.has(item.id)) for (const m of sources) intersect(item, m);
      if (sources.some(m => !sameAudience(item, m))) {
        // A joint statement cannot erase independently readable claims, in either order.
        contributors.set(item.id, parents);
        if (sources.some(m => m.hidden)) item.hidden = true;
      } else {
        for (const m of sources) heir.set(m.id, item.id);
        const own = flags.get(item.id);
        item.hidden = own?.hide ?? sources.some(m => m.hidden);
        item.pinned = own?.pin ?? sources.some(m => m.pinned);
      }
    }
    for (const item of items.values()) if (item.hidden || item.edited || heir.has(item.id)) unsafeTurns.add(item.turn);
    const retired = new Map<number, MemoryItem>();
    for (const id of heir.keys()) {
      const source = items.get(id);
      if (source) retired.set(id, source);
      items.delete(id);
    }
    for (const [id, parents] of contributors) if (parents.some(p => !items.has(p))) items.delete(id);
    // A summary cannot retain a deleted, superseded or corrected claim. Keep the source
    // events independently searchable. An authored chapter displaces counted ones only here.
    const covered = new Set<number>();
    for (const item of items.values()) if (item.kind === 'arc') {
      if (item.parts.some(id => !items.has(id) || items.get(id)!.hidden || (editedThrough.get(id) ?? 0) >= item.id)) {
        unsafeTurns.add(item.turn);
        items.delete(item.id);
        continue;
      }
      // Summaries inherit the intersection of their sources' audiences, including later permission edits.
      if (!disclosed.has(item.id)) for (const id of item.parts) intersect(item, items.get(id)!);
      if (!COUNTED.includes(item.src) && !item.hidden) for (const id of item.parts) covered.add(id);
    }
    for (const item of items.values()) if (item.kind === 'arc' && COUNTED.includes(item.src) && !item.edited && !item.pinned && item.parts.some(id => covered.has(id))) items.delete(item.id);
    // Finished quests and merged events are marked by later rows of this branch only.
    for (const item of items.values()) for (const part of item.parts) { const member = items.get(part); if (member && !item.hidden && item.kind === 'arc') member.status = 'archived'; }
    const edgeRows = this.store.all('SELECT e.* FROM edges e JOIN chain c ON c.id = e.born_turn ORDER BY e.id');
    const replacedEdges = new Set(edgeRows.map((row) => Number(row.supersedes)).filter(Boolean));
    for (const row of edgeRows) if (replacedEdges.has(Number(row.id))) unsafeTurns.add(Number(row.born_turn));
    const edges = edgeRows.filter((row) => !replacedEdges.has(Number(row.id))).map((row) => ({ id: Number(row.id), vis: String(row.vis), src: self(Number(row.src)), dst: self(Number(row.dst)), rel: String(row.rel), weight: Number(row.weight), note: String(row.note ?? ''), turn: Number(row.born_turn) })).filter((edge) => edge.src !== edge.dst);
    this.view = { head, depth: Number(this.store.one('SELECT MAX(depth) AS depth FROM chain')?.depth ?? 0), stamp, heir, contributors, retired, disclosed, items, entities, byName, memEntities, edges, unsafeTurns, access: new Map() };
    return this.view;
  }

  items(head: number, options: { hidden?: boolean } = {}): MemoryItem[] { return [...this.load(head).items.values()].filter((item) => options.hidden || !item.hidden); }

  /** Project before ranking. Hidden records cannot be hubs, seeds, quotes, or a way into a chapter. */
  visible(head: number, character?: string, uncertain?: ReadonlySet<number>): MemoryItem[] {
    const view = this.load(head);
    const excluded = uncertain ?? new Set(character === undefined ? [] : beliefsAt(this.store, head, character)
      .filter(b => b.memId && b.kind !== 'fact' && !view.items.get(b.memId)?.edited).map(b => b.memId!));
    const visible = new Map<number, MemoryItem>();
    let readable: Set<number> | undefined;
    for (const item of view.items.values()) {
      if (item.hidden || excluded.has(item.id) || !canKnow(item.vis, item.knowers, character)) continue;
      if (!view.disclosed.has(item.id)) {
        if (item.kind === 'arc' && item.parts.some(id => !visible.has(id))) continue;
        if (view.contributors.get(item.id)?.some(id => !visible.has(id))) continue;
      }
      // An automatic excerpt of a mixed scene has no independent audience.
      if (item.src === 'auto' && item.kind === 'event' && !(readable ??= this.readable(view, character, uncertain)).has(item.turn)) continue;
      visible.set(item.id, character === undefined ? item : { ...item, knowers: item.vis === 'limited' ? [character] : [], replaces: null, parts: item.kind === 'arc' ? item.parts.filter(id => visible.has(id)) : [] });
    }
    return [...visible.values()];
  }

  relations(head: number, character?: string, ids?: ReadonlySet<number>) {
    return this.relationRecords(head, character, ids).map(({ id: _id, ...relation }) => relation);
  }
  relationRecords(head: number, character?: string, ids?: ReadonlySet<number>) {
    const view = this.load(head);
    return view.edges.filter(edge => (!ids || ids.has(edge.id)) && canReadEdge(edge.vis, character)).map(edge => ({
      id: edge.id,
      from: view.entities.get(edge.src)?.name ?? '', to: view.entities.get(edge.dst)?.name ?? '', rel: edge.rel, note: edge.note,
    })).filter(edge => edge.from && edge.to);
  }

  /** The raw text is immutable evidence, never a fallback around a memory correction. */
  private readable(view: View, character?: string, atTime?: ReadonlySet<number>): Set<number> {
    const cached = !atTime && view.access.get(character);
    if (cached) return cached;
    this.store.useBranch(view.head);
    const readable = new Set<number>();
    for (const row of this.store.all('SELECT t.id,t.scene FROM turns t JOIN chain c ON c.id=t.id')) {
      if (view.unsafeTurns.has(row.id)) continue;
      if (character === undefined || character === DIRECTOR || (character !== PUBLIC && (JSON.parse(row.scene).present ?? []).includes(character))) readable.add(row.id);
    }
    if (character !== undefined) {
      for (const edge of view.edges) if (!canReadEdge(edge.vis, character)) readable.delete(edge.turn);
      const uncertain = atTime ?? new Set(beliefsAt(this.store, view.head, character).filter(b => b.kind !== 'fact').map(b => b.memId));
      for (const item of view.items.values()) if (uncertain.has(item.id) || !canKnow(item.vis, item.knowers, character)) readable.delete(item.turn);
    }
    if (!atTime) view.access.set(character, readable);
    return readable;
  }

  readableTurns(head: number, character?: string, uncertain?: ReadonlySet<number>): ReadonlySet<number> {
    return this.readable(this.load(head), character, uncertain);
  }
  canReadTurn(head: number, turn: number, character?: string, uncertain?: ReadonlySet<number>): boolean {
    return this.readableTurns(head, character, uncertain).has(turn);
  }

  /** What is remembered of these scenes by now, whoever wrote it down. `standIns` are scenes only their own sentences speak for. */
  tally(turns: ReadonlySet<number>, head: number): { counts: Partial<Record<MemoryKind, number>>; people: number; standIns: number } {
    const view = this.load(head);
    const counts: Partial<Record<MemoryKind, number>> = {};
    const people = new Set<number>();
    const standIns = new Set<number>();
    const count = (kind: MemoryKind, who: readonly number[]) => { counts[kind] = (counts[kind] ?? 0) + 1; for (const id of who) if (view.entities.get(id)?.kind === '人物') people.add(id); };
    for (const item of this.items(head)) if (turns.has(item.turn)) { count(item.kind, view.memEntities.get(item.id) ?? []); if (item.kind === 'event' && item.src === 'auto') standIns.add(item.turn); }
    for (const edge of view.edges) if (turns.has(edge.turn)) count('relation', [edge.src, edge.dst]);
    return { counts, people: people.size, standIns: standIns.size };
  }

  /** Names and aliases found in a text, longest first so that a short alias never fires inside a longer name. */
  mentions(head: number, text: string): Entity[] {
    const view = this.load(head);
    const forms: { form: string; entity: Entity; guard: string | null }[] = [];
    for (const entity of view.entities.values()) { forms.push({ form: normalize(entity.name), entity, guard: null }); for (const alias of entity.aliases) forms.push({ form: normalize(alias.text), entity, guard: alias.guard }); }
    forms.sort((a, b) => b.form.length - a.form.length);
    const source = normalize(text);
    const taken = new Uint8Array(source.length);
    const found = new Map<number, Entity>();
    for (const { form, entity, guard } of forms) {
      if (!form || (form.length === 1 && !/\p{Script=Han}/u.test(form)) || (guard && !source.includes(normalize(guard)))) continue;
      for (let at = source.indexOf(form); at >= 0; at = source.indexOf(form, at + form.length)) {
        if (taken.subarray(at, at + form.length).some(Boolean)) continue;
        if (/^[\w' -]+$/.test(form) && (/\w/.test(source[at - 1] ?? '') || /\w/.test(source[at + form.length] ?? ''))) continue;
        if (!standsAlone(source, at, form.length)) continue;
        taken.fill(1, at, at + form.length);
        found.set(entity.id, entity);
      }
    }
    return [...found.values()];
  }

  /** What the story calls somebody by now, or the name as given when it knows nobody of that name. */
  called(head: number, name: string): string { const view = this.load(head); const id = view.byName.get(nameKey(name)); return (id && view.entities.get(id)?.name) || name; }

  private entity(head: number, turn: number, name: string, kind = '人物'): number {
    const view = this.load(head);
    const known = view.byName.get(nameKey(name));
    if (known) return known;
    const id = this.store.run('INSERT INTO entities (kind, name, born_turn) VALUES (?, ?, ?)', kind, name, turn);
    view.entities.set(id, { id, name, kind, aliases: [] });
    view.byName.set(nameKey(name), id);
    return id;
  }

  // -- Writing --------------------------------------------------------------------------------

  remember(turn: number, inputs: MemoryInput[], context: { place?: string; time?: string; user?: string } = {}): { stored: number[]; notes: string[]; proposals: number[] } {
    const head = turn;
    const report = { stored: [] as number[], notes: [] as string[], proposals: [] as number[] };
    this.store.tx(() => {
      for (const input of inputs) {
        const view = this.load(head);
        if (input.kind === 'alias' && !input.known_by) { this.addAlias(head, turn, input, report.notes); this.forget(); continue; }
        if (input.kind === 'relation') { this.addRelation(head, turn, input, report.notes); this.forget(); continue; }
        const grams = new Set(tokenize(input.text));
        const people = [...new Set([...nameList(input.who), ...(input.who?.length ? [] : this.mentions(head, `${input.text} ${input.quote ?? ''}`).map((item) => item.name))])];
        const ids = people.map((name) => this.entity(head, turn, name, input.kind === 'item' && people.length === 1 ? '物品' : input.kind === 'place' && people.length === 1 ? '地点' : '人物'));
        const linked = (input.replaces ?? []).map(id => this.current(view, id));
        const missing = linked.includes(null);
        const [first, ...rest] = [...new Set(linked.filter((id): id is number => id !== null))];
        let replaces: number | null = first ?? null;
        if (missing) report.notes.push(`#${input.replaces!.filter((_, i) => linked[i] === null).join('、#')} 不在当前分支，无法确认知情范围，已封存`);
        if (!replaces && (input.kind === 'person' || input.kind === 'item' || input.kind === 'place') && input.facet) replaces = [...view.items.values()].find((item) => item.kind === input.kind && item.tags.includes(`面:${input.facet}`) && item.who[0] === people[0])?.id ?? null;
        const near = [...view.items.values()].filter((item) => item.kind === input.kind && !item.hidden && item.id !== replaces && (input.known_by || input.kind === 'secret' ? item.vis !== 'open' && JSON.stringify(item.knowers) === JSON.stringify(input.known_by ?? []) : item.vis === 'open') && item.src !== 'auto').map((item) => ({ item, value: jaccard(grams, new Set(tokenize(item.text))) })).sort((a, b) => b.value - a.value)[0];
        if (near && near.value >= 0.86 && !replaces && !input.done && sameClaim(near.item.text, input.text)) { report.notes.push(`与 #${near.item.id} 内容相同，没有重复记录`); continue; }
        if (near && near.value >= 0.45 && !replaces && input.kind !== 'event' && input.kind !== 'arc') report.notes.push(`与 #${near.item.id} 相近；如果是更新，写成「${KIND_LABEL[input.kind]}>${near.item.id}：…」`);
        const old = replaces ? view.items.get(replaces) : undefined;
        const firm = [replaces, ...rest].map((id) => (id ? view.items.get(id) : undefined)).find((item) => item?.edited || item?.pinned);
        if (old && firm && input.src !== 'user') {
          report.proposals.push(this.store.run('INSERT INTO proposals (mem_id, payload, turn_id, created_at) VALUES (?, ?, ?, ?)', firm.id, JSON.stringify({ ...input, who: people }), turn, Date.now()));
          report.notes.push(`#${firm.id} 是玩家亲手改过或置顶的，新说法已放进待确认，不会直接覆盖`);
          continue;
        }
        const sources = [...(replaces ? [replaces] : []), ...rest, ...(input.kind === 'arc' ? input.parts ?? [] : [])]
          .map(id => view.items.get(id)).filter((m): m is MemoryItem => !!m);
        const knownBy = input.known_by !== undefined ? nameList(input.known_by) : undefined;
        const audience: Audience = {
          vis: knownBy ? (knownBy.length ? 'limited' : 'sealed') :
            input.kind === 'secret' && !sources.some(m => m.vis !== 'open') ? 'sealed' : 'open',
          knowers: [...new Set(knownBy ?? [])],
        };
        for (const source of sources) intersect(audience, source);
        if (missing) { audience.vis = 'sealed'; audience.knowers = []; }
        const { vis, knowers } = audience;
        const tags = [...new Set([...(input.tags ?? []), ...(input.facet ? [`面:${input.facet}`] : [])])];
        const id = this.insert(turn, { ...input, tags, parts: input.kind === 'arc' ? input.parts : rest, weight: input.weight ?? old?.weight ?? 3, place: input.place || (input.kind === 'event' ? context.place : '') || '', time: input.time || (input.kind === 'event' ? context.time : '') || '' }, vis, replaces, [...new Set([...ids, ...[replaces, ...rest].flatMap((item) => (item ? view.memEntities.get(item) ?? [] : []))])]);
        for (const name of knowers) this.store.run('INSERT INTO knows (mem_id, entity_id, born_turn) VALUES (?, ?, ?)', id, this.entity(head, turn, name), turn);
        report.stored.push(id);
        this.forget();
        if (replaces) {
          const changed = this.invalidate([replaces, ...rest], sources.some(m => m.hidden));
          this.onChange?.(head, changed);
        }
      }
    });
    return report;
  }

  /** The line an old number stands for today. */
  private current(view: View, id: number): number | null { let at = id; while (view.heir.has(at)) at = view.heir.get(at)!; return view.items.has(at) ? at : null; }

  private insert(turn: number, input: MemoryInput, vis: string, replaces: number | null, entities: number[]): number {
    const id = this.store.run('INSERT INTO mem (kind, text, cues, salience, status, vis, src, supersedes, born_turn, quote, place, story_time, parts, span_from, span_to) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      input.kind, input.text, (input.tags ?? []).join('|'), input.weight ?? 3, input.done ? 'done' : 'active', vis, input.src ?? 'model', replaces, input.born ?? turn, input.quote ?? '', input.place ?? '', input.time ?? '', JSON.stringify(input.parts ?? []), null, null);
    for (const entity of new Set(entities)) this.store.run('INSERT OR IGNORE INTO mem_ent (mem_id, entity_id) VALUES (?, ?)', id, entity);
    const names = entities.map((entity) => this.store.one('SELECT name FROM entities WHERE id = ?', entity)?.name ?? '').join(' ');
    this.index(id, { tags: `${names} ${(input.tags ?? []).join(' ')} ${input.place ?? ''} ${input.time ?? ''}`, text: input.text, quote: input.quote ?? '' });
    return id;
  }

  private index(id: number, value: { tags: string; text: string; quote: string }): void {
    const [head, ...rest] = value.text.split(/(?<=[。！？!?；;])/);
    this.store.run('INSERT INTO mem_index (rowid, tags, gist, quote, body) VALUES (?, ?, ?, ?, ?)', id, gramText(value.tags), gramText(head ?? ''), gramText(value.quote), gramText(rest.join('')));
    const counts = new Map<string, number>();
    for (const token of [...tokenize(value.tags), ...tokenize(value.text), ...tokenize(value.quote)]) counts.set(token, (counts.get(token) ?? 0) + 1);
    this.store.run('INSERT OR REPLACE INTO vectors (mem_id, v) VALUES (?, ?)', id, JSON.stringify([...counts]));
  }

  private addAlias(head: number, turn: number, input: MemoryInput, notes: string[]): void {
    const [owner, ...rest] = input.who?.length ? input.who : input.text.split(/\s*(?:=|＝|即|又名|也叫|化名)\s*/);
    const names = (rest.length ? rest.join('、') : input.text).split(/[,，、/]/).map(clean).filter((item) => item && item !== owner);
    if (!owner || !names.length) { notes.push('别名要写成「本名=别名1、别名2」'); return; }
    const id = this.entity(head, turn, clean(owner));
    const view = this.load(head);
    for (const name of names) {
      const scoped = /^(.+?)\s*[（(]([^）)]+)[）)]$/.exec(name);
      const alias = scoped ? clean(scoped[1]) : name;
      const guard = (scoped ? clean(scoped[2]) : input.facet) || null;
      const other = view.entities.get(view.byName.get(nameKey(alias)) ?? -1);
      if (other?.id === id) continue;
      // The same alias on two people only counts where the place or topic given with it is mentioned.
      if (other && !guard) notes.push(nameKey(other.name) === nameKey(alias) ? `「${alias}」与 ${view.entities.get(id)?.name ?? owner} 并为一人，此前记在「${alias}」名下的都归过来` : `「${alias}」已经指向 ${other.name}；两人共用时写成「${owner}=${alias}（场合）」`);
      this.store.run('INSERT INTO aliases (entity_id, alias, guard, born_turn) VALUES (?, ?, ?, ?)', id, alias, guard, turn);
    }
  }

  private addRelation(head: number, turn: number, input: MemoryInput, notes: string[]): void {
    let [from, to] = input.who ?? [];
    let rel = input.rel || input.text;
    const arrow = /^(.+?)\s*[-—=]+\s*[\[［(（]?([^\]］)）>→]+?)[\]］)）]?\s*[-—=]*[>→]\s*(.+)$/.exec(input.text);
    const spoken = /^(.{1,24}?)\s*(?:→|->|对|与|和)\s*(.{1,24}?)\s*[:：,，]\s*(.+)$/.exec(input.text);
    if (arrow && (!from || !to)) { from = clean(arrow[1]); rel = clean(arrow[2]); to = clean(arrow[3]); } else if (spoken && !input.rel) { from = clean(spoken[1]); to = clean(spoken[2]); rel = clean(spoken[3]); }
    const froms = nameList(from);
    const tos = nameList(to);
    if (!froms.length || !tos.length) { notes.push('关系需要两个人：who: [甲, 乙]，rel 写甲对乙的关系'); return; }
    const note = input.rel && input.text !== input.rel ? input.text : '';
    const known = input.known_by !== undefined ? nameList(input.known_by) : undefined;
    for (const a of froms) for (const b of tos) {
      if (nameKey(a) === nameKey(b)) continue;
      const src = this.entity(head, turn, a);
      const dst = this.entity(head, turn, b);
      const previous = this.load(head).edges.filter((edge) => edge.src === src && edge.dst === dst);
      const vis = known ? JSON.stringify([...new Set(known)].sort()) : previous.at(-1)?.vis ?? 'open';
      const old = previous.filter(edge => edge.vis === vis).at(-1);
      if (old && old.rel === rel && old.note === note && old.vis === vis) continue;
      this.store.run('INSERT INTO edges (src, rel, dst, weight, supersedes, born_turn, note, vis) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', src, rel, dst, Math.min(1, (input.weight ?? 3) / 5), old?.id ?? null, turn, note, vis);
    }
  }

  /** Raw text stays searchable forever, so nothing depends on how well a turn was summarised. */
  indexTurn(turn: number, action: string, text: string): void {
    const chunks: string[] = [];
    let current = '';
    for (const part of [...(action.trim() ? [`玩家：${action.trim()}`] : []), ...text.split(/\n+/)].map((item) => item.trim()).filter(Boolean)) {
      if (current && current.length + part.length > 300) { chunks.push(current); current = ''; }
      if (part.length > 420) { chunks.push(...(part.match(/[\s\S]{1,300}(?:[。！？!?；;」』”]|$)|[\s\S]{1,300}/g) ?? [part])); continue; }
      current += (current ? '\n' : '') + part;
    }
    if (current) chunks.push(current);
    chunks.forEach((chunk, seq) => { const id = this.store.run('INSERT INTO passages (turn_id, seq, text) VALUES (?, ?, ?)', turn, seq, chunk); this.store.run('INSERT INTO passage_index (rowid, body) VALUES (?, ?)', id, gramText(chunk)); });
  }

  dropTurnIndex(turn: number): void {
    for (const row of this.store.all('SELECT id FROM passages WHERE turn_id = ?', turn)) this.store.run('DELETE FROM passage_index WHERE rowid = ?', Number(row.id));
    this.store.run('DELETE FROM passages WHERE turn_id = ?', turn);
  }

  /** Stand-in when a turn arrives without memory lines: the sentences that carry the most names and quotes. */
  autoEvent(turn: number, text: string, context: { place?: string; time?: string }): number | null {
    const names = this.mentions(turn, text).map((item) => item.name);
    const gist = keySentences(text, names);
    if (!gist) return null;
    const id = this.insert(turn, { kind: 'event', text: gist, weight: 2, src: 'auto', place: context.place ?? '', time: context.time ?? '', tags: [] }, 'open', null, names.map((name) => this.entity(turn, turn, name)));
    this.forget();
    return id;
  }

  /**
   * Takes in a whole past at once, already in order: what a log shows, what its old recaps and tables say. `aliases`
   * are pairs of another name and the full one; `head` is where people the story knows already are looked up.
   */
  adopt(rows: Adopted[], aliases: Iterable<readonly [string, string]> = [], head = 0): { counts: Partial<Record<MemoryKind, number>>; ties: Ties } {
    const known = new Map<string, { id: number; born: number }>();
    const counts: Partial<Record<MemoryKind, number>> = {};
    const ties: Ties = { edges: [], aliases: [] };
    if (head) { const view = this.load(head); const born = new Map(this.store.all('SELECT id, born_turn FROM entities').map((row) => [Number(row.id), Number(row.born_turn)])); for (const [key, id] of view.byName) known.set(key, { id, born: born.get(id) ?? 0 }); }
    const latest = new Map<string, { id: number; turn: number }>();
    const events: { id: number; turn: number }[] = [];
    /** On a branch, a later scene always has the higher number; whoever is only known from later on is written down once more. */
    const person = (name: string, turn: number, kind = '人物'): number => {
      const key = nameKey(name);
      const found = known.get(key);
      if (found && found.born <= turn) return found.id;
      const id = this.store.run('INSERT INTO entities (kind, name, born_turn) VALUES (?, ?, ?)', kind, name, turn);
      known.set(key, { id, born: turn });
      return id;
    };
    this.store.tx(() => {
      for (const { turn, key, since, ...row } of rows) {
        const who = [...new Set((row.who ?? []).map(clean).filter(Boolean))];
        const before = key ? latest.get(key) : undefined;
        if (row.kind === 'relation') {
          if (who.length < 2) continue;
          const id = this.store.run('INSERT INTO edges (src, rel, dst, weight, supersedes, born_turn, note, vis) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', person(who[0]!, turn), row.rel || row.text, person(who[1]!, turn), Math.min(1, (row.weight ?? 3) / 5), before?.id ?? null, turn, row.rel && row.text !== row.rel ? row.text : '', row.known_by ? JSON.stringify(row.known_by) : 'open');
          ties.edges.push(id);
          if (key) latest.set(key, { id, turn });
        } else if (row.kind === 'alias' && !row.known_by) {
          const [full, ...others] = who;
          if (!full) continue;
          for (const other of others) ties.aliases.push(this.store.run('INSERT INTO aliases (entity_id, alias, guard, born_turn) VALUES (?, ?, NULL, ?)', person(full, turn), other, turn));
        } else {
          const kind = row.kind === 'item' ? '物品' : row.kind === 'place' ? '地点' : '人物';
          const parts = row.kind === 'arc' && since !== undefined ? events.filter((item) => item.turn >= since && item.turn <= turn).map((item) => item.id) : [];
          const id = this.insert(turn, { src: 'import', ...row, parts }, row.known_by ? (row.known_by.length ? 'limited' : 'sealed') : row.kind === 'secret' ? 'sealed' : 'open', before?.id ?? null, who.map((name, index) => person(name, turn, index ? '人物' : kind)));
          for (const name of row.known_by ?? []) this.store.run('INSERT INTO knows (mem_id,entity_id,born_turn) VALUES (?,?,?)', id, person(name, turn), turn);
          if (row.kind === 'event') events.push({ id, turn });
          if (key) latest.set(key, { id, turn });
        }
        counts[row.kind] = (counts[row.kind] ?? 0) + (before ? 0 : 1);
      }
      for (const [other, full] of aliases) { const found = known.get(nameKey(full)); if (found && nameKey(other) !== nameKey(full)) ties.aliases.push(this.store.run('INSERT INTO aliases (entity_id, alias, guard, born_turn) VALUES (?, ?, NULL, ?)', found.id, other, found.born)); }
    });
    this.forget();
    return { counts, ties };
  }

  /** Forgets what an import or a stand-in wrote about these turns, unless the player has had a hand in it. Chapters that lose a scene go as well. */
  disown(turns: readonly number[], ties: Ties = { edges: [], aliases: [] }, sources: readonly string[] = ['import', 'auto'], kinds: readonly MemoryKind[] | null = null): number {
    if (!turns.length) return 0;
    const own = new Set(turns);
    const touched = new Set(this.store.all("SELECT target FROM overrides WHERE target LIKE 'mem:%'").map((row) => Number(String(row.target).slice(4))));
    const rows = this.store.all('SELECT id, kind, src, born_turn, supersedes, parts FROM mem').map((row) => ({ id: Number(row.id), kind: String(row.kind), src: String(row.src), turn: Number(row.born_turn), old: Number(row.supersedes ?? 0), parts: JSON.parse(String(row.parts || '[]')) as number[] }));
    const doomed = new Set(rows.filter((row) => own.has(row.turn) && sources.includes(row.src) && row.kind !== 'arc' && (!kinds || kinds.includes(row.kind as MemoryKind)) && !touched.has(row.id)).map((row) => row.id));
    // What a line written since stands on stays, so that the newer one still replaces something.
    for (const row of rows) if (!doomed.has(row.id)) for (const id of [row.old, ...(row.kind === 'arc' ? [] : row.parts)]) doomed.delete(id);
    for (const row of rows) if (row.kind === 'arc' && (sources.includes(row.src) || COUNTED.includes(row.src)) && !touched.has(row.id) && ((!kinds && sources.includes(row.src) && own.has(row.turn)) || row.parts.some((id) => doomed.has(id)))) doomed.add(row.id);
    this.store.tx(() => {
      const changed = this.invalidate([...doomed]);
      doomed.forEach((id) => this.erase(id));
      const born = (table: string, id: number) => own.has(Number(this.store.one(`SELECT born_turn FROM ${table} WHERE id = ?`, id)?.born_turn ?? -1));
      for (const id of ties.edges) if (born('edges', id)) this.store.run('DELETE FROM edges WHERE id = ? AND id NOT IN (SELECT supersedes FROM edges WHERE supersedes IS NOT NULL)', id);
      for (const id of ties.aliases) if (born('aliases', id)) this.store.run('DELETE FROM aliases WHERE id = ?', id);
      // People nothing speaks of any more were only read out of the old text.
      for (const turn of own) this.store.run('DELETE FROM entities WHERE born_turn = ? AND id NOT IN (SELECT entity_id FROM mem_ent) AND id NOT IN (SELECT src FROM edges) AND id NOT IN (SELECT dst FROM edges) AND id NOT IN (SELECT entity_id FROM aliases) AND id NOT IN (SELECT entity_id FROM knows)', turn);
      this.forget();
      if (changed.size) this.onChange?.(this.store.meta().head_turn, changed);
    });
    return doomed.size;
  }

  private invalidate(ids: number[], refresh = false): Set<number> {
    const changed = new Set(ids);
    if (!changed.size) return changed;
    // Members predate their summaries. Walk the DAG once, including summaries of summaries.
    const rows = this.store.all("SELECT id,born_turn,supersedes,parts FROM mem WHERE supersedes IS NOT NULL OR parts!='[]' ORDER BY id");
    for (const row of rows) if (changed.has(row.supersedes) ||
      (JSON.parse(row.parts) as number[]).some(id => changed.has(id))) changed.add(row.id);
    const keys = JSON.stringify([...changed]);
    this.store.run('DELETE FROM mem_embeddings WHERE mem_id IN (SELECT value FROM json_each(?))', keys);
    if (refresh) {
      // An edit is effective at the source's birth. Reproject each descendant at its
      // own birth, so a branch-local replacement never destroys its sibling's index.
      for (const row of this.store.all('SELECT id,born_turn FROM mem WHERE id IN (SELECT value FROM json_each(?)) ORDER BY born_turn', keys)) {
        const item = this.load(row.born_turn).items.get(row.id);
        if (item) this.refreshIndex(item);
        else {
          this.store.run('DELETE FROM mem_index WHERE rowid=?', row.id);
          this.store.run('DELETE FROM vectors WHERE mem_id=?', row.id);
        }
      }
    }
    return changed;
  }

  private erase(id: number): void {
    this.store.run('DELETE FROM mem_index WHERE rowid = ?', id);
    for (const table of ['vectors', 'mem_ent', 'knows', 'proposals']) this.store.run(`DELETE FROM ${table} WHERE mem_id = ?`, id);
    this.store.run('DELETE FROM mem WHERE id = ?', id);
  }

  // -- Player decisions -----------------------------------------------------------------------

  override(head: number, id: number, op: 'pin' | 'unpin' | 'hide' | 'show' | 'edit' | 'vis' | 'status', payload: Record<string, unknown> = {}): MemoryItem {
    const view = this.load(head);
    const item = view.items.get(id) ?? view.retired.get(id);
    if (!item) throw new Error(`#${id} 不在当前分支里`);
    // Bound to the memory's own birth turn, so the decision holds on every branch where the memory exists.
    return this.store.tx(() => {
      this.store.run('INSERT INTO overrides (target, op, payload, born_turn) VALUES (?, ?, ?, ?)', `mem:${id}`, op,
        JSON.stringify(op === 'edit' ? { ...payload, through: this.store.one('SELECT MAX(id) AS id FROM mem')?.id } : payload), item.turn);
      this.forget();
      const updated = this.load(head);
      const effective = updated.items.get(id) ?? updated.retired.get(id)!;
      if (op !== 'pin' && op !== 'unpin') {
        const changed = this.invalidate([id], true);
        this.onChange?.(head, changed);
        this.store.useBranch(head);
        const inspected = this.store.pref<{ diagnostics?: RecallDiagnostics }>('inspect:packet');
        const d = inspected?.diagnostics;
        if (d?.head === head) {
          d.corrected = [...new Set([...(d.corrected ?? []), ...changed])];
          this.store.setPref('inspect:packet', inspected);
        }
      }
      return effective;
    });
  }

  /** A disclosure is a new branch event, never an implicit side effect of a merge. */
  propagate(head: number, id: number, recipients: readonly string[], source: string): void {
    this.store.tx(() => {
      const item = this.load(head).items.get(id);
      if (!item || item.hidden || !source.trim()) throw new Error('传播缺少可见来源或传播依据');
      if (item.vis === 'open') return;
      const knowers = [...new Set([...item.knowers, ...recipients.map(clean).filter(Boolean)])];
      if (knowers.length === item.knowers.length) return;
      this.store.run("INSERT INTO overrides(target,op,payload,born_turn) VALUES (?,'vis',?,?)",
        `mem:${id}`, JSON.stringify({ vis: 'limited', knowers, source }), head);
      this.forget();
      this.onChange?.(head, this.invalidate([id]));
    });
  }

  private refreshIndex(item: MemoryItem): void {
    this.store.run('DELETE FROM mem_index WHERE rowid=?', item.id);
    this.store.run('DELETE FROM vectors WHERE mem_id=?', item.id);
    if (item.hidden) return;
    const names = this.store.all('SELECT e.name FROM mem_ent me JOIN entities e ON e.id=me.entity_id WHERE me.mem_id=?', item.id);
    this.index(item.id, { tags: `${names.map(row => row.name).join(' ')} ${item.tags.join(' ')} ${item.place} ${item.time}`, text: item.text, quote: item.quote });
  }

  proposals(head: number): { id: number; target: MemoryItem; next: MemoryInput; turn: number }[] {
    const view = this.load(head);
    return this.store.all("SELECT p.* FROM proposals p JOIN chain c ON c.id = p.turn_id WHERE p.status = 'pending' ORDER BY p.id").flatMap((row) => { const id = this.current(view, Number(row.mem_id)); return id ? [{ id: Number(row.id), target: view.items.get(id)!, next: JSON.parse(String(row.payload)) as MemoryInput, turn: Number(row.turn_id) }] : []; });
  }

  settleProposal(head: number, id: number, accept: boolean): number | null {
    const found = this.proposals(head).find((item) => item.id === id);
    if (!found) throw new Error('这条待确认已经处理过，或不在当前分支');
    return this.store.tx(() => {
      this.store.run('UPDATE proposals SET status = ? WHERE id = ?', accept ? 'accepted' : 'rejected', id);
      if (!accept) return null;
      const stored = this.remember(head, [{ ...found.next, replaces: [found.target.id, ...found.next.replaces ?? []], src: 'user' }]).stored[0] ?? null;
      this.forget();
      return stored;
    });
  }

  // -- Recall ---------------------------------------------------------------------------------

  recall(request: RecallRequest): RecallResult {
    return projectRecall(this.select(request, this.rank(request)), request);
  }

  async probe(input: { query: string; head: number; perspective?: string; compare?: boolean }, library: LibraryDB): Promise<RecallResult> {
    const request = { head: input.head, action: input.query, context: '', present: [], perspective: input.perspective, investigate: true };
    const found = await this.recallAsync(request, library, input.compare);
    found.diagnostics.investigated = [];
    if (input.compare) {
      const local = found.diagnostics.external?.length ? this.select(request, this.rank(request)) : found;
      const modes = [{ ...local.diagnostics, mode: 'local', investigated: [] as number[] }, ...(found.comparisons ?? [])];
      const services = found.diagnostics.external?.map(e => e.kind).join('+');
      if (services) modes.push({ ...found.diagnostics, mode: services, investigated: [] });
      found.comparisons = modes;
    }
    return found;
  }

  async recallAsync(request: RecallRequest, library: LibraryDB, compare = false): Promise<RecallResult> {
    const config = memoryProviders(library);
    const query = request.action.trim();
    if (!query || (!config.embedding?.enabled && !config.rerank?.enabled)) return projectRecall(this.select(request, this.rank(request)), request, compare);
    const start = performance.now();
    const { head, perspective, signal } = request;
    // The writer can use labelled private material locally. Without an explicit acting
    // character no private material is disclosed to a remote service.
    const items = this.visible(head, perspective ?? PUBLIC, request.scope?.uncertain).filter(m => !request.scope || request.scope.memories.has(m.id));
    const allowed = new Set(items.map(m => m.id));
    const stamp = this.load(head).stamp;
    const branch = this.store.meta().head_turn;
    const current = () => this.store.meta().head_turn === branch && this.load(head).stamp === stamp && (!head || !!this.store.one('SELECT 1 FROM turns WHERE id=?', head)) &&
      JSON.stringify(config) === JSON.stringify(memoryProviders(library));
    const diagnostics: RecallDiagnostics = { mode: '', trace: [], usage: [], errors: [], external: [] };
    const ctx: RetrievalContext = { db: this.store, library, diagnostics, storyId: this.store.meta().session_id, turn: head, current, perspective, signal, allowed };
    const embedding = config.embedding?.enabled && await embeddingScores(ctx, config.embedding, query, items);
    let rank = this.rank(request, embedding || undefined);
    let intermediate: RecallDiagnostics | undefined;
    if (compare && embedding && config.rerank?.enabled) {
      const selected = this.select(request, structuredClone(rank));
      intermediate = { ...selected.diagnostics, mode: 'embedding', investigated: [], ms: performance.now() - start,
        usage: [...diagnostics.usage!], external: [...diagnostics.external!], errors: [...diagnostics.errors!] };
    }
    const candidates = rank.scored.map(hit => hit.item).filter(m => allowed.has(m.id));
    const scores = config.rerank?.enabled && await rerankScores(ctx, config.rerank, query, candidates);
    if (!current()) {
      // A correction made during the request also takes precedence over a response already in flight.
      diagnostics.errors!.push('资料或服务配置已变更，已按最新内容重新本地检索');
      intermediate = undefined;
      rank = this.rank(request);
    } else if (scores) {
      const byId = new Map(rank.scored.map(hit => [hit.item.id, hit]));
      const ids = [...scores.keys()];
      const sorted = ids.map(id => byId.get(id)!);
      const prior = rank.scored.filter(hit => scores.has(hit.item.id)).map(hit => hit.score);
      let at = 0;
      rank.scored = rank.scored.map(hit => {
        if (!scores.has(hit.item.id)) return hit;
        const entry = sorted[at]!;
        // Preserve local-only positions and the local score scale used by diversity selection.
        return { ...entry, why: [...entry.why, 'rerank'], score: prior[at++]! };
      });
      rank.result.trace.push({ channel: 'rerank', ids, scores: [...scores.values()] });
      rank.result.diagnostics.reranked = rank.scored.map(hit => hit.item.id);
    }
    const found = this.select(request, rank);
    if (intermediate && diagnostics.external?.some(s => s.kind === 'rerank')) found.comparisons = [intermediate];
    Object.assign(found.diagnostics, { external: diagnostics.external, errors: diagnostics.errors, usage: diagnostics.usage, ms: performance.now() - start });
    Object.assign(found.diagnostics, { candidates: candidates.length, duplicates: candidates.length - new Set(candidates.map(m => m.text)).size,
      channels: found.trace.map(trace => trace.channel), outboundPerspective: perspective ?? PUBLIC });
    return projectRecall(found, request, compare);
  }

  private rank(request: RecallRequest, semantic?: Map<number, number>) {
    const started = performance.now();
    const view = this.load(request.head);
    const pool = this.visible(request.head, request.perspective, request.scope?.uncertain).filter(m => !request.scope || request.scope.memories.has(m.id));
    const allowed = new Map(pool.map(item => [item.id, item]));
    const edges = view.edges.filter(edge => canReadEdge(edge.vis, request.perspective) && (!request.scope || request.scope.edges.has(edge.id)));
    const people = new Set([...pool.flatMap(item => view.memEntities.get(item.id) ?? []), ...edges.flatMap(edge => [edge.src, edge.dst])]);
    const known = (person: Entity) => people.has(person.id);
    const now = view.depth;
    const direct = this.mentions(request.head, request.action).filter(known);
    const lookBack = LOOK_BACK.test(request.action);
    const idle = IDLE.test(request.action.trim()) && !direct.length;
    // "What about her?" — borrow the people of the last two turns.
    const borrowed = direct.length && !PRONOUN.test(request.action) ? [] : this.mentions(request.head, request.context).filter(known);
    const present = request.present.map((name) => view.entities.get(view.byName.get(nameKey(name)) ?? -1)).filter((item): item is Entity => Boolean(item)).filter(known);
    const seeds = new Map<number, number>();
    direct.forEach((entity) => seeds.set(entity.id, 1));
    borrowed.forEach((entity) => seeds.set(entity.id, Math.max(seeds.get(entity.id) ?? 0, direct.length ? 0.3 : 0.7)));
    present.forEach((entity) => seeds.set(entity.id, Math.max(seeds.get(entity.id) ?? 0, 0.35)));
    const mode = idle ? 'idle' : lookBack ? 'look-back' : 'normal';
    const diagnostics: RecallDiagnostics = { mode, head: request.head, perspective: request.perspective, trace: [], fused: [], reranked: [], selected: [], deduplicated: [], delivered: [], investigated: [], corrected: [], usage: [], external: [], errors: [] };
    Object.assign(diagnostics, { query: request.action.trim() });
    const result: RecallResult = { hits: [], passages: [], entities: [...seeds.keys()].map((id) => view.entities.get(id)!.name), mode, trace: diagnostics.trace, diagnostics };
    const channels: { name: string; weight: number; ranked: number[] }[] = [];
    const add = (name: string, weight: number, scores: Map<number, number>) => {
      const entries = [...scores].filter(([id, value]) => value > 0 && allowed.has(id)).sort((a, b) => b[1] - a[1]);
      if (!entries.length) return;
      const ranked = entries.map(([id]) => id);
      result.trace.push({ channel: name, ids: ranked, scores: entries.map(([, score]) => score) });
      channels.push({ name, weight, ranked });
    };
    const query = tokenize(idle ? request.context : `${request.action} ${borrowed.length ? borrowed.map((item) => item.name).join(' ') : ''}`);
    if (query.length) {
      this.store.useBranch(request.head);
      const rows = this.store.all(`SELECT mem_index.rowid AS id, -bm25(mem_index, ${WEIGHTS.tags}, ${WEIGHTS.gist}, ${WEIGHTS.quote}, ${WEIGHTS.body}) AS score FROM mem_index JOIN mem m ON m.id = mem_index.rowid JOIN chain c ON c.id = m.born_turn WHERE mem_index MATCH ? ORDER BY score DESC`, ftsQuery(query));
      add('文本', 1, new Map(rows.map((row) => [Number(row.id), Number(row.score)])));
      // Concept vector: catches paraphrases that share pieces of words rather than whole phrases.
      const frequency = new Map<string, number>();
      const vectors = this.store.all('SELECT v.mem_id, v.v FROM vectors v JOIN mem m ON m.id = v.mem_id JOIN chain c ON c.id = m.born_turn').filter((row) => allowed.has(Number(row.mem_id))).map((row) => ({ id: Number(row.mem_id), terms: JSON.parse(String(row.v)) as [string, number][] }));
      for (const vector of vectors) for (const [term] of vector.terms) frequency.set(term, (frequency.get(term) ?? 0) + 1);
      const idf = (term: string) => Math.log(1 + vectors.length / (1 + (frequency.get(term) ?? 0)));
      const primary = new Set(query);
      const wanted = new Map<string, number>();
      for (const token of [...query, ...tokenize(request.context)]) wanted.set(token, (wanted.get(token) ?? 0) + (primary.has(token) ? 1 : 0.18));
      const norm = Math.sqrt([...wanted].reduce((sum, [term, count]) => sum + (count * idf(term)) ** 2, 0)) || 1;
      const cosine = new Map<number, number>();
      for (const vector of vectors) { let dot = 0; let size = 0; for (const [term, count] of vector.terms) { const value = count * idf(term); size += value * value; const other = wanted.get(term); if (other) dot += value * other * idf(term); } const value = dot / (norm * (Math.sqrt(size) || 1)); if (value > 0.06) cosine.set(vector.id, value); }
      add('近义', 0.8, cosine);
    }
    if (seeds.size) {
      const uses = new Map<number, number>();
      for (const [id, owners] of view.memEntities) if (allowed.has(id)) for (const owner of owners) uses.set(owner, (uses.get(owner) ?? 0) + 1);
      const rarity = (id: number) => Math.log(1 + allowed.size / (1 + (uses.get(id) ?? 0)));
      const byEntity = new Map<number, number>();
      for (const [id, owners] of view.memEntities) byEntity.set(id, owners.reduce((sum, owner) => sum + (seeds.get(owner) ?? 0) * rarity(owner), 0));
      add('人物', 0.9, byEntity);
      // Two steps through shared memories and relations; hubs pass on less than quiet nodes.
      let heat = new Map(seeds);
      const spread = new Map<number, number>();
      for (let step = 0; step < 2; step += 1) {
        const next = new Map<number, number>();
        for (const edge of edges) for (const [a, b] of [[edge.src, edge.dst], [edge.dst, edge.src]] as const) if (heat.has(a)) next.set(b, (next.get(b) ?? 0) + (heat.get(a)! * (0.35 + edge.weight * 0.4)) / Math.sqrt(1 + (uses.get(b) ?? 0) / 6));
        for (const [id, owners] of view.memEntities) {
          const incoming = owners.reduce((sum, owner) => sum + (heat.get(owner) ?? 0) / Math.sqrt(1 + (uses.get(owner) ?? 1)), 0);
          if (!incoming || !allowed.has(id)) continue;
          spread.set(id, (spread.get(id) ?? 0) + incoming * (step === 0 ? 0.6 : 1));
          for (const owner of owners) if (!heat.has(owner)) next.set(owner, (next.get(owner) ?? 0) + (incoming * 0.25) / Math.sqrt(1 + (uses.get(owner) ?? 0)));
        }
        heat = next;
      }
      add('关联', 0.6, spread);
    }
    if (semantic) add('embedding', 1, semantic);
    const fused = new Map<number, { score: number; why: string[] }>();
    for (const channel of channels) { channel.ranked.forEach((id, rank) => { const entry = fused.get(id) ?? { score: 0, why: [] }; entry.score += channel.weight / (RRF + rank + 1); entry.why.push(channel.name); fused.set(id, entry); }); }
    const scale = [...fused.values()].reduce((max, item) => Math.max(max, item.score), 1e-9);
    const scored = [...fused].map(([id, entry]): RecallHit => {
      const item = allowed.get(id)!;
      const importance = [0.6, 0.7, 0.85, 1, 1.2, 1.45][item.weight] ?? 1;
      const recency = lookBack ? 0 : 0.12 * 0.5 ** ((now - item.depth) / 25);
      const kind = item.kind === 'quest' && item.status === 'active' ? 1.15 : item.kind === 'arc' ? 0.9 : 1;
      return { item, why: entry.why, score: ((entry.score / scale) * importance * kind * (item.status === 'archived' ? (lookBack ? 0.95 : 0.72) : item.status === 'done' ? 0.8 : 1)) + recency };
    }).sort((a, b) => b.score - a.score);
    diagnostics.fused = scored.map(hit => hit.item.id);
    // The freshest events are still in the conversation itself; what the player added by hand never was.
    const fresh = new Set(pool.filter((item) => item.kind === 'event' && item.depth >= now - 1 && item.src !== 'user' && item.src !== 'chat').map((item) => item.id));
    return { scored, fresh, result, lookBack, idle, direct, started };
  }

  private select(request: RecallRequest, rank: ReturnType<MemoryStore['rank']>): RecallResult {
    const { scored, fresh, result, lookBack, idle, direct, started } = rank;
    const limit = request.limit ?? 14;
    const floor = idle ? 0.55 : 0.2;
    const candidates = scored.filter(hit => {
      if (request.skip?.has(hit.item.id) || (!request.investigate && !lookBack && fresh.has(hit.item.id))) {
        result.diagnostics.deduplicated!.push(hit.item.id);
        return false;
      }
      return hit.score >= floor;
    });
    const chosen: (RecallHit & { grams: Set<string> })[] = [];
    let spent = 0;
    const budget = request.budget ?? 1500;
    while (candidates.length && chosen.length < (idle ? Math.min(limit, 4) : limit)) {
      let bestAt = 0;
      let bestValue = -Infinity;
      candidates.forEach((hit, index) => {
        const grams = new Set(tokenize(hit.item.text));
        const overlap = chosen.reduce((most, other) => Math.max(most, jaccard(grams, other.grams)), 0);
        const value = hit.score - (overlap > 0.55 ? 0.78 * hit.score : overlap * 0.35);
        if (value > bestValue) { bestValue = value; bestAt = index; }
      });
      const [next] = candidates.splice(bestAt, 1);
      if (bestValue < floor * 0.6) break;
      const cost = estimateTokens(next!.item.text) + 12;
      if (spent + cost > budget && chosen.length >= 3) continue;
      spent += cost;
      chosen.push({ ...next!, grams: new Set(tokenize(next!.item.text)) });
    }
    result.hits = chosen.map(({ grams: _grams, ...hit }) => hit);
    if (request.investigate || (!idle && (lookBack || result.hits.length < 4))) result.passages = this.passages(request.head, `${request.action} ${direct.map((item) => item.name).join(' ')}`, request.investigate ? request.limit : lookBack ? 4 : 2, request.investigate ? 0 : lookBack ? 1 : 3, request.perspective, request.scope);
    const d = result.diagnostics;
    d.selected = result.hits.map(hit => hit.item.id);
    d.delivered = [...d.selected];
    d.investigated = request.investigate ? [...d.selected] : [];
    d.corrected = result.hits.filter(hit => hit.item.edited || hit.item.replaces).map(hit => hit.item.id);
    d.estimatedTokens = estimateTokens(JSON.stringify({ hits: result.hits, passages: result.passages }));
    d.ms = performance.now() - started;
    return result;
  }

  /** Verbatim text from this branch, for questions that need the exact words. */
  passages(head: number, query: string, limit = 5, skipRecent = 0, perspective?: string, scope?: RecallScope): PassageHit[] {
    const tokens = tokenize(query);
    if (!tokens.length) return [];
    this.store.useBranch(head);
    const deepest = Number(this.store.one('SELECT MAX(depth) AS depth FROM chain')?.depth ?? 0);
    const permission = this.readable(this.load(head), perspective, scope?.uncertain);
    const quotes = new Map<number, Set<string>>();
    if (perspective !== undefined) for (const m of this.visible(head, perspective, scope?.uncertain)) if (m.quote && (!scope || scope.memories.has(m.id))) {
      const visible = quotes.get(m.turn) ?? new Set<string>();
      visible.add(m.quote);
      quotes.set(m.turn, visible);
    }
    const rows = this.store.all('SELECT p.turn_id, p.text, c.depth, -bm25(passage_index) AS score FROM passage_index JOIN passages p ON p.id = passage_index.rowid JOIN chain c ON c.id = p.turn_id WHERE passage_index MATCH ? ORDER BY score DESC', ftsQuery(tokens)).flatMap(row => {
      if (permission.has(row.turn_id) && (!scope || scope.turns.has(row.turn_id))) return [row];
      return [...(quotes.get(row.turn_id) ?? [])].filter(q => String(row.text).includes(q)).map(text => ({ ...row, text }));
    });
    const seen: Set<string>[] = [];
    const best = Number(rows[0]?.score ?? 0);
    const unique = new Set(tokens);
    // One shared word is a coincidence, unless hardly any other passage has it.
    const shared = new Map<string, number>();
    for (const row of rows) for (const token of new Set(tokenize(String(row.text)))) if (unique.has(token)) shared.set(token, (shared.get(token) ?? 0) + 1);
    return rows.filter((row) => Number(row.depth) <= deepest - skipRecent && Number(row.score) >= best * 0.35).flatMap((row): PassageHit[] => {
      const grams = new Set(tokenize(String(row.text)));
      let covered = 0;
      for (const token of unique) if (grams.has(token)) covered += shared.get(token)! <= 2 ? 2 : 1;
      if (covered < Math.min(2, unique.size) || seen.some((other) => jaccard(grams, other) > 0.6)) return [];
      seen.push(grams);
      return [{ turn: Number(row.turn_id), depth: Number(row.depth), text: String(row.text), score: Number(row.score) }];
    }).slice(0, limit);
  }

  // -- Standing knowledge ---------------------------------------------------------------------

  /** What stays true regardless of the current line: chapters so far, open threads, people on stage. */
  briefing(head: number, present: string[], perspective?: string): { arcs: MemoryItem[]; recent: MemoryItem[]; quests: MemoryItem[]; pinned: MemoryItem[]; people: { name: string; aliases: string[]; notes: MemoryItem[] }[]; relations: { from: string; to: string; rel: string; note: string }[] } {
    const view = this.load(head);
    const visible = this.visible(head, perspective);
    const stage = present.map((name) => view.entities.get(view.byName.get(nameKey(name)) ?? -1)).filter((item): item is Entity => Boolean(item));
    const ids = new Set(stage.map((item) => item.id));
    return {
      arcs: visible.filter((item) => item.kind === 'arc').sort((a, b) => a.depth - b.depth), pinned: visible.filter((item) => item.pinned),
      recent: visible.filter((item) => item.kind === 'event').sort((a, b) => a.depth - b.depth || a.id - b.id).slice(-KEEP_RECENT),
      quests: visible.filter((item) => item.kind === 'quest' && item.status === 'active').sort((a, b) => b.weight - a.weight || b.depth - a.depth).slice(0, 14),
      people: stage.map((entity) => ({ name: entity.name, aliases: entity.aliases.map((alias) => alias.text), notes: visible.filter((item) => (item.kind === 'person' || (item.kind === 'fact' && item.weight >= 4)) && view.memEntities.get(item.id)?.includes(entity.id)).sort((a, b) => b.weight - a.weight || b.depth - a.depth).slice(0, 4) })),
      relations: view.edges.filter((edge) => canReadEdge(edge.vis, perspective) && ids.has(edge.src) && (ids.has(edge.dst) || stage.length < 3)).slice(-16).map((edge) => ({ from: view.entities.get(edge.src)?.name ?? '', to: view.entities.get(edge.dst)?.name ?? '', rel: edge.rel, note: edge.note })).filter((edge) => edge.from && edge.to),
    };
  }

  /** Every twenty loose events fold into one chapter line. The originals stay recallable underneath it. */
  consolidate(head: number): number | null {
    const loose = this.visible(head).filter((item) => item.kind === 'event' && item.status === 'active').sort((a, b) => a.depth - b.depth || a.id - b.id);
    if (loose.length < ARC_SIZE + KEEP_RECENT) return null;
    const group = loose.slice(0, ARC_SIZE);
    const gist = (item: MemoryItem) => sentencesOf(item.text)[0] ?? '';
    const key = [...group].sort((a, b) => b.weight - a.weight || a.depth - b.depth).slice(0, 9).sort((a, b) => a.depth - b.depth);
    const people = new Map<string, number>();
    group.forEach((item) => item.who.forEach((name) => people.set(name, (people.get(name) ?? 0) + 1)));
    const cast = [...people].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([name]) => name);
    const places = [...new Set(group.map((item) => item.place).filter(Boolean))].slice(0, 5);
    const times = group.map((item) => item.time).filter(Boolean);
    const text = `${times.length ? `${times[0]}${times.at(-1) !== times[0] ? ` 至 ${times.at(-1)}` : ''}　` : ''}${places.length ? `辗转${places.join('、')}。` : ''}${key.map(gist).join(' ')}`;
    return this.store.tx(() => {
      const view = this.load(head);
      this.invalidate(group.map(item => item.id));
      const id = this.insert(head, { kind: 'arc', text, weight: 4, src: 'auto', parts: group.map((item) => item.id), tags: places, time: times[0] ?? '', place: places[0] ?? '' }, 'open', null, cast.map((name) => view.byName.get(nameKey(name))!).filter(Boolean));
      this.forget();
      return id;
    });
  }

  /** A chapter told by somebody who has read it, for the events between two scenes. Chapters made by counting give way to it. */
  chapter(turn: number, text: string, from: number, src: string): number {
    return this.store.tx(() => {
      const within = (item: MemoryItem) => item.kind === 'event' && item.depth >= from;
      const view = this.load(turn);
      const counted = new Set([...view.items.values()].filter(item => item.kind === 'arc' && COUNTED.includes(item.src) && !item.edited && !item.pinned).flatMap(item => item.parts));
      const group = this.visible(turn).filter(item => within(item) && !item.hidden && (item.status === 'active' || counted.has(item.id)));
      this.invalidate(group.map(item => item.id));
      const who = [...new Set(this.mentions(turn, text).map(item => item.id))];
      const id = this.insert(turn, { kind: 'arc', text, weight: 4, src, parts: group.map((item) => item.id), time: group.find((item) => item.time)?.time ?? '', place: group.find((item) => item.place)?.place ?? '' }, 'open', null, who);
      this.forget();
      return id;
    });
  }

  /** Who stands how to whom, and who has merely been through things together. What nobody on stage knows gives nothing away here. */
  graph(head: number): { nodes: { id: number; name: string; kind: string; uses: number; aliases: string[] }[]; edges: { from: number; to: number; rel: string; note: string; weight: number; told: boolean }[] } {
    const view = this.load(head);
    const uses = new Map<number, number>();
    const tie = (a: number, b: number) => (a < b ? `${a}|${b}` : `${b}|${a}`);
    const told = new Set(view.edges.map((edge) => tie(edge.src, edge.dst)));
    const shared = new Map<string, { from: number; to: number; count: number; last: string }>();
    for (const [id, owners] of view.memEntities) {
      const item = view.items.get(id);
      if (!item || item.hidden) continue;
      for (const owner of owners) uses.set(owner, (uses.get(owner) ?? 0) + 1);
      // A summary retells what was counted already, and a crowd says little about any two people in it.
      if (item.vis === 'sealed' || item.kind === 'arc' || owners.length > 6) continue;
      owners.forEach((from, at) => { for (const to of owners.slice(at + 1)) { const key = tie(from, to); if (from === to || told.has(key)) continue; const pair = shared.get(key) ?? { from, to, count: 0, last: '' }; pair.count += 1; pair.last = item.text; shared.set(key, pair); } });
    }
    return { nodes: [...view.entities.values()].map((item) => ({ id: item.id, name: item.name, kind: item.kind, uses: uses.get(item.id) ?? 0, aliases: item.aliases.map((alias) => alias.text) })), edges: [...view.edges.map((edge) => ({ from: edge.src, to: edge.dst, rel: edge.rel, note: edge.note, weight: edge.weight, told: true })), ...[...shared.values()].map((pair) => ({ from: pair.from, to: pair.to, rel: pair.count > 1 ? `同历 ${pair.count} 事` : '同历一事', note: pair.last, weight: Math.min(3, pair.count), told: false }))] };
  }

  /** Rebuilds derived indexes, e.g. after a file from an older layout was upgraded. */
  rebuildIndex(): void {
    this.store.tx(() => {
      this.store.db.exec("DELETE FROM mem_embeddings; DELETE FROM vectors; DELETE FROM mem_index; DELETE FROM passage_index; DELETE FROM passages;");
      for (const row of this.store.all('SELECT * FROM mem')) { const names = this.store.all('SELECT e.name FROM mem_ent me JOIN entities e ON e.id = me.entity_id WHERE me.mem_id = ?', Number(row.id)).map((item) => item.name).join(' '); this.index(Number(row.id), { tags: `${names} ${String(row.cues).replace(/\|/g, ' ')}`, text: String(row.text), quote: String(row.quote ?? '') }); }
      this.forget();
      const touched = this.store.all("SELECT DISTINCT m.id FROM mem m JOIN overrides o ON o.target='mem:'||m.id");
      this.invalidate(touched.map(row => row.id), true);
      for (const row of this.store.all('SELECT id, action, prose, blocks FROM turns')) { const blocks = JSON.parse(String(row.blocks || '[]')) as Block[]; this.indexTurn(Number(row.id), String(row.action), blocks.length ? readingText(blocks) : String(row.prose)); }
    });
    this.forget();
  }
}

export function describeMemory(item: MemoryItem, present: string[] = []): string {
  const when = [item.time, item.place].filter(Boolean).join('·');
  const secret = item.vis === 'sealed' ? '〔封存：在场者都不知道，不要写破〕' : item.vis === 'limited' ? `〔只有${item.knowers.join('、') || '当事人'}知道${present.some((name) => !item.knowers.includes(name)) ? `；${present.filter((name) => !item.knowers.includes(name)).join('、')}不知情` : ''}〕` : '';
  return `#${item.id} ${kindLabel(item.kind)}${item.status === 'done' ? '·已了结' : ''}${when ? `（${when}）` : ''} ${item.text}${item.quote ? ` 原话：${item.quote}` : ''}${secret}`;
}
