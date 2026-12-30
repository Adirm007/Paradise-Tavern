/** Installed card packs. Versions are immutable: a story keeps the exact version it was opened with. */
import { createHash, randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, openSync, readSync, closeSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { checkPack, insidePack, readJsonLines, type GateReport } from '../shared/gate';
import { layoutOf, type LayoutRecord } from '../shared/layout';
import type { Json } from '../shared/logic';
import { PACK_FILES, PACK_SPEC, type ActionRecord, type LoreRecord, type OpeningRecord, type PackManifest, type ProgramRecord, type RegexRecord, type RuleRecord, type SchemaFile, type SectionRecord, type StateFile, type TaskRecord, type UiFile } from '../shared/pack';
import { TextIndex } from '../shared/text';
import type { CardMechanism, DependencyGraph, EffectivePackMeta, FunctionManifest, ReviewLedger, SourceRef, StateMapping, ViewManifest } from '../shared/evolution';
import type { CapabilityCatalog, CapabilityEntry, CapabilityIndex, TraceRecord, DependencyNode, DependencyEdge, EvolutionIssue } from '../shared/evolution';
import { readArrayField, readJsonArray, readJsonFields, readJsonRange, readTraces, type ByteRange } from '../transpiler/trace-store';
import { layerPack, originalPack } from './effective-pack';
import type { LoreTraits } from './lore';

export interface PackSummary { id: string; version: string; reviewVersion?: string; versions: string[]; title: string; creator: string; description: string; credits: string; tags: string[]; avatar: string | null; counts: PackManifest['counts'] | null; capabilities: string[]; system: string; usable: boolean; note: string; installedAt: number; csp: PackManifest['csp'] | null }

import type { AffordanceRecord } from '../shared/abilities';
import type { CardLook } from '../shared/looks';

export interface LoadedPack {
  mechanisms?: CardMechanism[]; views?: ViewManifest[]; mappings?: StateMapping[]; functionManifest?: FunctionManifest[];
  effective?: EffectivePackMeta; revisionByMechanism?: Record<string, string>;
  sources?: SourceRef[]; dependencies?: DependencyGraph; review?: ReviewLedger;
  dir: string; manifest: PackManifest; sections: SectionRecord[]; openings: OpeningRecord[]; lore: LoreRecord[]; state: StateFile; schema: SchemaFile; rules: RuleRecord[]; actions: ActionRecord[];
  programs: (ProgramRecord & { code: string })[]; functions: Record<string, string>; tasks: TaskRecord[]; regexes: RegexRecord[]; ui: UiFile; card: Record<string, Json>; affordances: AffordanceRecord[]; look: CardLook | null; layout: LayoutRecord; traits: LoreTraits;
  byId: Map<string, LoreRecord>; byUid: Map<number, LoreRecord>; index: () => TextIndex; worldbook: () => Json[];
}

const read = (dir: string, name: string) => readFileSync(path.join(dir, name), 'utf8');

/** Keep offsets, not parsed card bodies. This also indexes old, pretty-printed source arrays. */
class DiskSources {
  private readonly ranges = new Map<string, ByteRange>();
  private complete = false;
  constructor(readonly dir: string, readonly file = path.join(dir, PACK_FILES.sources)) {}
  private materialize(row: SourceRef) {
    if (row.text === undefined && row.rawFile) {
      const file = insidePack(this.dir, row.rawFile);
      if (!file) throw new Error('原件路径越界 ' + row.id);
      const bytes = readFileSync(file);
      if (createHash('sha256').update(bytes).digest('hex') !== row.hash) throw new Error('原件摘要不符 ' + row.id);
      row.text = bytes.toString(row.encoding === 'base64' ? 'base64' : 'utf8');
    }
    return immutable(row);
  }
  *[Symbol.iterator](): Generator<SourceRef> {
    if (existsSync(this.file)) for (const { value, range } of readJsonArray<SourceRef>(this.file)) {
      this.ranges.set(value.id, range);
      yield this.materialize(value);
    }
    this.complete = true;
  }
  get(id: string): SourceRef | undefined {
    if (!this.complete) {
      if (existsSync(this.file)) for (const { value, range } of readJsonArray<SourceRef>(this.file)) this.ranges.set(value.id, range);
      this.complete = true;
    }
    const range = this.ranges.get(id);
    return range && this.materialize(readJsonRange(this.file, range));
  }
}
const directories = new WeakMap<LoadedPack, DiskSources>();
const catalogs = new WeakMap<LoadedPack, CapabilityCatalog>();

/** Local access only. Exposure to an agent goes through the story/task perspective first. */
export function packSource(pack: LoadedPack, id: string): SourceRef | undefined {
  const disk = directories.get(originalPack(pack));
  return disk ? disk.get(id) : pack.sources?.find(v => v.id === id);
}

export function packTraces(pack: LoadedPack): Iterable<TraceRecord> {
  const file = path.join(pack.dir, PACK_FILES.traces);
  if (existsSync(file)) return readTraces(file);
  const probes = path.join(pack.dir, PACK_FILES.probes);
  return existsSync(probes) ? readArrayField<TraceRecord>(probes, 'traces') : [];
}

export function packReviewProgress(pack: LoadedPack) {
  const file = path.join(pack.dir, PACK_FILES.review);
  return existsSync(file) ? readJsonFields<ReviewLedger>(file, ['progress']).progress : pack.review?.progress;
}

/** Explicit capability descriptions (including restrictions) win. Derive missing declarations
 * from the resolved, version-specific members, without embedding their code or initial values. */
function catalogIndex(pack: LoadedPack): CapabilityIndex {
  const index = pack.manifest.capabilityIndex;
  const mechanisms = new Map((pack.mechanisms ?? []).map(m => [m.id, m]));
  const entries = [...(index?.entries ?? [])];
  const key = (v: CapabilityEntry) => JSON.stringify([v.kind, v.id]);
  const known = new Set(entries.map(key));
  const subjects = new Map(entries.filter(v => v.kind === 'mechanism').map(v => [v.id, v]));
  const add = (v: CapabilityEntry) => {
    if (known.has(key(v))) return;
    const owner = v.mechanismId && mechanisms.get(v.mechanismId);
    const revisionId = v.revisionId ?? (owner ? pack.revisionByMechanism?.[owner.id] : undefined);
    const binding = owner ? subjects.get(owner.id) : undefined;
    const entry = { ...v, ...(revisionId && { revisionId }),
      ...(owner && !v.sourceIds && owner.sources && { sourceIds: owner.sources }) };
    // Generated entries may narrow a mechanism's visibility, never widen it.
    for (const field of ['perspectives', 'openings', 'scenes'] as const) {
      const inherited = binding?.[field];
      if (!inherited?.length || field === 'perspectives' && inherited.includes('@public')) continue;
      const declared = entry[field];
      entry[field] = !declared?.length || field === 'perspectives' && declared.includes('@public')
        ? inherited : inherited.filter(value => declared.includes(value));
      if (!entry[field]!.length) return;
    }
    entries.push(entry);
    if (v.kind === 'mechanism') subjects.set(v.id, entry);
    known.add(key(v));
  };
  for (const m of mechanisms.values()) for (const entry of m.capabilities ?? []) add({ ...entry, mechanismId: m.id });
  for (const m of mechanisms.values()) {
    const mechanismId = m.id;
    add({ kind: 'mechanism', id: m.id, mechanismId, title: m.title, description: m.description });
    for (const [i, b] of (m.beliefs ?? []).entries()) add({ kind: 'belief', id: JSON.stringify([m.id, i]), mechanismId, perspectives: [b.character] });
    for (const s of m.schedules ?? []) add({ kind: 'schedule', id: s.key, mechanismId, triggers: s.event ? [s.event] : [],
      effects: s.action ? [s.action] : [], perspectives: s.perspective ? [s.perspective] : undefined });
    if (m.initial || m.stores) add({ kind: 'initial', id: m.id, mechanismId });
  }
  for (const a of pack.actions) add({ kind: 'action', id: a.id, mechanismId: a.mechanismId, revisionId: a.revisionId,
    title: a.title, description: a.description, parameters: a.parameters, result: a.result, invoke: { via: 'rp_check', target: a.id },
    effects: a.effects.map(v => JSON.stringify(v.path)) });
  for (const p of pack.programs) add({ kind: 'program', id: p.id, mechanismId: p.mechanismId, title: p.title,
    triggers: [...p.phases, ...p.events, ...p.buttons], effects: p.provides });
  for (const r of pack.rules) add({ kind: 'rule', id: r.id, mechanismId: r.mechanismId, title: r.title, triggers: [r.phase],
    effects: r.effects.map(v => JSON.stringify(v.path)) });
  for (const t of pack.tasks) add({ kind: 'task', id: t.id, mechanismId: t.mechanismId, title: t.title, triggers: t.phases,
    parameters: t.parameters, result: t.result, perspectives: t.perspective ? [t.perspective] : undefined });
  for (const v of pack.views ?? []) add({ kind: 'view', id: v.id, mechanismId: v.mechanismId, revisionId: v.revisionId,
    title: v.title, objects: v.paths, effects: v.actions });
  const functions = pack.functionManifest ?? index?.functions ?? Object.keys(pack.functions).map(name => ({ name, file: 'rules/functions/' + name + '.js' } as FunctionManifest));
  for (const f of functions) add({ kind: 'function', id: f.name, sourceIds: f.sources, parameters: f.parameters, result: f.result });
  for (const [id, target] of Object.entries(index?.bindings ?? {})) add({ kind: 'binding', id, destinations: [target] });
  const system = pack.state.system;
  const address = (path: string[], owner: string = system, scope = owner === 'native' ? 'chat' : 'state') => ({ system: owner, scope, path });
  for (const f of pack.schema.fields) {
    const at = address(f.path, f.system, f.scope);
    add({ kind: 'field', id: JSON.stringify([at.system, at.scope, at.path]), address: at });
  }
  for (const m of pack.mappings ?? pack.state.mappings ?? []) {
    const from = address(m.from, m.fromSystem ?? m.system, m.fromScope ?? m.scope);
    const to = address(m.to, m.toSystem, m.toScope);
    add({ kind: 'mapping', id: JSON.stringify([from, to]), address: from, destinations: [JSON.stringify(to)] });
  }
  return { entries, mechanisms: [...mechanisms.keys()], actions: pack.actions.map(v => v.id), functions,
    views: (pack.views ?? []).map(v => v.id), tasks: pack.tasks.map(v => v.id),
    sourceCount: index?.sourceCount ?? index?.sources?.length, bindings: index?.bindings };
}

export function capabilityCatalog(pack: LoadedPack): CapabilityCatalog {
  const cached = catalogs.get(pack);
  if (cached) return cached;
  const { id, version, reviewVersion } = pack.manifest;
  const catalog: CapabilityCatalog = {
    effective: pack.effective ?? { packId: id, basePackVersion: version, reviewVersion, revisions: [], stamp: id + '@' + version },
    index: catalogIndex(pack), sources: directories.get(originalPack(pack)) ?? pack.sources ?? [],
  };
  Object.defineProperty(catalog, 'dependencies', { get: () => pack.dependencies });
  catalogs.set(pack, catalog);
  return catalog;
}

/** Non-enumerable accessors survive layerPack without being read by spread, freeze or JSON.
 * Explicit legacy reads can share a value while in use without pinning the whole audit to the LRU. */
function attachAudit(pack: LoadedPack) {
  const disk = new DiskSources(pack.dir);
  directories.set(pack, disk);
  function lazy<T extends object>(name: keyof LoadedPack, create: () => T | undefined) {
    let ref: WeakRef<T> | undefined;
    Object.defineProperty(pack, name, { get() {
      let value = ref?.deref();
      if (!value) {
        value = create();
        if (value) ref = new WeakRef(immutable(value));
      }
      return value;
    } });
  }
  lazy('sources', () => [...disk]);
  lazy('dependencies', (): DependencyGraph | undefined => {
    const file = path.join(pack.dir, PACK_FILES.dependencies);
    if (!existsSync(file)) return;
    return { nodes: [...readArrayField<DependencyNode>(file, 'nodes')], edges: [...readArrayField<DependencyEdge>(file, 'edges')],
      unresolved: [...readArrayField<EvolutionIssue>(file, 'unresolved')], ...readJsonFields<DependencyGraph>(file, ['traceFile']) };
  });
  lazy('review', (): ReviewLedger | undefined => existsSync(path.join(pack.dir, PACK_FILES.review)) ? JSON.parse(read(pack.dir, PACK_FILES.review)) : undefined);
}
/** Share static card data safely, including the two lookup maps. Lazy indexes stay private. */
function immutable<T>(root: T): T {
  const pending: unknown[] = [root];
  while (pending.length) {
    const value = pending.pop();
    if (!value || typeof value !== 'object' || Object.isFrozen(value)) continue;
    if (value instanceof Map) {
      for (const op of ['set', 'clear', 'delete']) Object.defineProperty(value, op, { value() { throw new TypeError('共享卡包只读'); } });
    } else for (const child of Object.values(value)) pending.push(child);
    Object.freeze(value);
  }
  return root;
}
const compareVersions = (a: string, b: string) => {
  const parts = (value: string) => (value.split('-')[0] ?? '').split('.').map(Number);
  const [left, right] = [parts(a), parts(b)];
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) { const gap = (left[index] || 0) - (right[index] || 0); if (gap) return gap; }
  return 0;
};

/** Loads an already-compiled pack directory directly (shared by PackStore and CLI audit). */
export function loadPackDir(dir: string, options: { reviewVersion?: string } = {}): LoadedPack {
  const json = <T,>(name: string): T => { try { return JSON.parse(read(dir, name)) as T; } catch (error) { throw new Error(`卡包文件 ${name} 读不出来：${(error as Error).message}`); } };
  const manifest = json<PackManifest>(PACK_FILES.manifest);
  if (manifest.spec !== PACK_SPEC) throw new Error(`「${manifest.title ?? path.basename(dir)}」由旧版编译器生成，请用原卡重新编译`);
  if (options.reviewVersion && manifest.reviewVersion !== options.reviewVersion) throw new Error('审读版本不符 ' + options.reviewVersion);
  const lore = [...readJsonLines<LoreRecord>(path.join(dir, PACK_FILES.lore))];
  const regexes = json<RegexRecord[]>(PACK_FILES.regexes).map((item) => (item.file ? { ...item, replace: read(dir, item.file) } : item));
  const functionsDir = path.join(dir, 'rules/functions');
  const optional = <T,>(name: string, fallback: T) => existsSync(path.join(dir, name)) ? json<T>(name) : fallback;
  const functionManifest = optional<FunctionManifest[] | undefined>(PACK_FILES.functions, manifest.capabilityIndex?.functions);
  const functions = functionManifest ? Object.fromEntries(functionManifest.map(({ name, file, sha }) => {
    const local = insidePack(dir, file);
    if (!local) throw new Error(`函数「${name}」文件不在卡包内：${file}`);
    const code = readFileSync(local, 'utf8');
    if (sha && createHash('sha256').update(code).digest('hex') !== sha) throw new Error(`函数「${name}」校验失败：${file}`);
    return [name, code];
  })) : existsSync(functionsDir) ? Object.fromEntries(readdirSync(functionsDir).filter((name) => name.endsWith('.js')).map((name) => [name.replace(/\.js$/, ''), read(functionsDir, name)])) : {};
  if (functionManifest && Object.keys(functions).length !== functionManifest.length) throw new Error('卡包函数清单中存在重复原名');
  let index: TextIndex | null = null;
  let book: Json[] | null = null;
  const programs = json<ProgramRecord[]>(PACK_FILES.programs).map((item) => ({ ...item, code: read(dir, item.file) }));
  const [sections, openings] = [json<SectionRecord[]>(PACK_FILES.sections), json<OpeningRecord[]>(PACK_FILES.openings)];
  // Cards bound before the layout was worked out at compile time get it here, so nobody has to bind them again.
  const layout = existsSync(path.join(dir, PACK_FILES.layout)) ? json<LayoutRecord>(PACK_FILES.layout) : layoutOf({ sections, lore, openings, regexes, programs: programs.map((item) => item.code), blocks: manifest.state.blocks });
  const pack: LoadedPack = {
    dir, manifest, lore, regexes, sections, openings, programs, layout, traits: { ...manifest.state, layout }, state: json(PACK_FILES.state), schema: json(PACK_FILES.schema), rules: json(PACK_FILES.rules), actions: json(PACK_FILES.actions), tasks: json(PACK_FILES.tasks), ui: json(PACK_FILES.ui), card: json(PACK_FILES.card),
    affordances: existsSync(path.join(dir, PACK_FILES.agent)) ? json<AffordanceRecord[]>(PACK_FILES.agent) : [],
    look: existsSync(path.join(dir, PACK_FILES.look)) ? json<CardLook>(PACK_FILES.look) : null,
    functions, functionManifest, mechanisms: optional(PACK_FILES.mechanisms, []), views: optional(PACK_FILES.views, []),
    byId: new Map(lore.map((item) => [item.id, item])), byUid: new Map(lore.map((item) => [item.uid, item])),
    index: () => { if (!index) { index = new TextIndex(); for (const item of lore) index.add(item.id, [{ text: item.title, weight: 3 }, { text: item.keys.join(' '), weight: 2.4 }, { text: item.text, weight: 1 }]); immutable(index); } return index; },
    worldbook: () => (book ??= immutable(JSON.parse(gunzipSync(readFileSync(path.join(dir, PACK_FILES.worldbook))).toString('utf8')) as Json[])),
  };
  pack.traits.templateContext = optional('rules/template-context.json', undefined);
  attachAudit(pack);
  return immutable(layerPack(immutable(pack), []));
}

export class PackStore {
  private readonly cache = new Map<string, LoadedPack>();
  constructor(readonly root: string) { mkdirSync(root, { recursive: true }); }

  private dirs(id: string): string[] {
    const base = path.join(this.root, id);
    if (!existsSync(base)) return [];
    return readdirSync(base, { withFileTypes: true }).filter((item) => item.isDirectory() && !item.name.startsWith('.') && existsSync(path.join(base, item.name, PACK_FILES.manifest))).map((item) => item.name)
      .sort((a, b) => compareVersions(b, a) || statSync(path.join(base, b, PACK_FILES.manifest)).mtimeMs - statSync(path.join(base, a, PACK_FILES.manifest)).mtimeMs);
  }

  list(): PackSummary[] {
    return readdirSync(this.root, { withFileTypes: true }).filter((item) => item.isDirectory() && !item.name.startsWith('.')).flatMap((item): PackSummary[] => {
      const versions = this.dirs(item.name);
      if (!versions.length) return [];
      const current = versions.find((version) => { try { return (JSON.parse(read(path.join(this.root, item.name, version), PACK_FILES.manifest)) as PackManifest).spec === PACK_SPEC; } catch { return false; } }) ?? versions[0]!;
      const dir = this.dir(item.name, current) ?? path.join(this.root, item.name, current);
      const installedAt = statSync(path.join(dir, PACK_FILES.manifest)).mtimeMs;
      try {
        const manifest = JSON.parse(read(dir, PACK_FILES.manifest)) as PackManifest & { name?: string };
        const usable = manifest.spec === PACK_SPEC;
        return [{ id: item.name, version: current, reviewVersion: manifest.reviewVersion, versions, title: manifest.title ?? manifest.name ?? item.name, creator: manifest.creator ?? '', description: usable ? manifest.description : '', credits: usable ? manifest.credits : '', tags: Array.isArray(manifest.tags) ? manifest.tags : [], avatar: usable ? manifest.avatar : null, counts: usable ? manifest.counts : null, capabilities: usable ? manifest.capabilities : [], system: usable ? manifest.state.system : '', usable, note: usable ? '' : '由旧版编译器生成，请用原卡重新编译后再开新局', installedAt, csp: usable ? manifest.csp : null }];
      } catch (error) {
        return [{ id: item.name, version: current, versions, title: item.name, creator: '', description: '', credits: '', tags: [], avatar: null, counts: null, capabilities: [], system: '', usable: false, note: `卡包清单损坏：${(error as Error).message}`, installedAt, csp: null }];
      }
    }).sort((a, b) => Number(b.usable) - Number(a.usable) || b.installedAt - a.installedAt);
  }

  latest(id: string): string | null { return this.list().find((item) => item.id === id && item.usable)?.version ?? null; }

  private reviews(id: string, version: string) { return path.join(this.root, id, '.reviews', version); }

  reviewVersions(id: string, version: string): string[] {
    if (!this.dir(id, version)) return [];
    const base = path.join(this.root, id, version);
    const first = (JSON.parse(read(base, PACK_FILES.manifest)) as PackManifest).reviewVersion;
    const folder = this.reviews(id, version);
    const others = existsSync(folder) ? readdirSync(folder).filter(name => /^[a-f0-9]{64}$/.test(name) && existsSync(path.join(folder, name, PACK_FILES.manifest))) : [];
    return first ? [first, ...others] : others;
  }

  dir(id: string, version: string, reviewVersion?: string): string | null {
    if (!/^[\p{L}\p{N}][\p{L}\p{N}._-]*$/u.test(id) || !/^[0-9A-Za-z][0-9A-Za-z.+-]*$/.test(version)) return null;
    const dir = path.join(this.root, id, version);
    if (!existsSync(path.join(dir, PACK_FILES.manifest))) return null;
    const reviews = this.reviews(id, version);
    if (reviewVersion === undefined) {
      if (!existsSync(path.join(reviews, 'current'))) return dir;
      reviewVersion = read(reviews, 'current').trim();
    }
    if (!/^[a-f0-9]{64}$/.test(reviewVersion)) return null;
    const other = path.join(reviews, reviewVersion);
    if (existsSync(path.join(other, PACK_FILES.manifest))) return other;
    const first = (JSON.parse(read(dir, PACK_FILES.manifest)) as PackManifest).reviewVersion;
    return first === reviewVersion ? dir : null;
  }

  /** Missing or damaged packs are errors the player sees, never a silent switch to another version. */
  load(id: string, version: string, reviewVersion?: string): LoadedPack {
    const dir = this.dir(id, version, reviewVersion);
    const key = `${id}@${version}/${dir}`;
    const cached = this.cache.get(key);
    if (cached) return cached;
    if (!dir) throw new Error(`书库里没有「${id}」的 ${version} 版。可以在面板里重新装订原卡，或把这段故事换到书架上现有的版本`);
    const shared = loadPackDir(dir, { reviewVersion });
    if (this.cache.size > 4) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(key, shared);
    return shared;
  }

  install(source: string): { report: GateReport; dir: string | null; already: boolean } {
    const report = checkPack(source);
    if (!report.ok || !report.id || !report.version) return { report, dir: null, already: false };
    const first = path.join(this.root, report.id, report.version);
    const reviews = this.reviews(report.id, report.version);
    const revision = report.reviewVersion;
    // Keep the original v2 directory intact. Sibling snapshots are standalone gate-valid packs,
    // never unlisted files under the original integrity root.
    const target = revision && existsSync(first) ? this.dir(report.id, report.version, revision) ?? path.join(reviews, revision) : first;
    const fingerprint = (dir: string) => createHash('sha256').update(readFileSync(path.join(dir, PACK_FILES.integrity))).digest('hex');
    if (existsSync(target)) {
      if (path.resolve(target) === path.resolve(source) || fingerprint(target) === fingerprint(source)) return { report, dir: target, already: true };
      // The version carries a content digest, so this only differs in build time or was tampered with.
      const existing = checkPack(target);
      if (existing.ok) return { report, dir: target, already: true };
      report.problems.push({ code: 'exists', where: report.version, message: '书库里同版本的卡包已损坏，请先在书库中移除它' });
      report.ok = false;
      return { report, dir: null, already: false };
    }
    const staging = path.join(this.root, '.staging-' + randomUUID());
    try {
      cpSync(source, staging, { recursive: true, errorOnExist: true });
      const copied = checkPack(staging);
      if (!copied.ok) return { report: copied, dir: null, already: false };
      if (copied.id !== report.id || copied.version !== report.version || copied.reviewVersion !== revision) throw new Error('复制期间卡包版本发生变化');
      mkdirSync(path.dirname(target), { recursive: true });
      renameSync(staging, target);
      if (target !== first && revision) {
        const pointer = path.join(reviews, '.' + randomUUID());
        try {
          writeFileSync(pointer, revision, { flag: 'wx' });
          renameSync(pointer, path.join(reviews, 'current'));
        } finally { rmSync(pointer, { force: true }); }
      }
    } finally { if (existsSync(staging)) rmSync(staging, { recursive: true, force: true }); }
    return { report, dir: target, already: false };
  }

  remove(id: string, version?: string): string[] {
    if (!/^[\p{L}\p{N}][\p{L}\p{N}._-]*$/u.test(id)) throw new Error('无效卡包编号');
    const versions = this.dirs(id).filter((item) => version === undefined || item === version);
    for (const item of versions) {
      for (const key of this.cache.keys()) if (key.startsWith(`${id}@${item}/`)) this.cache.delete(key);
      rmSync(path.join(this.root, id, item), { recursive: true, force: true });
      rmSync(this.reviews(id, item), { recursive: true, force: true });
    }
    const base = path.join(this.root, id);
    const reviews = path.join(base, '.reviews');
    if (existsSync(reviews) && !readdirSync(reviews).length) rmSync(reviews, { recursive: true });
    if (existsSync(base) && !readdirSync(base).length) rmSync(base, { recursive: true, force: true });
    return versions;
  }

  /** Slice of a pack file, for the app's chunked loader. */
  chunk(id: string, version: string, name: string, offset: number, limit: number, reviewVersion?: string): { data: Buffer; size: number } {
    const dir = this.dir(id, version, reviewVersion);
    const file = dir ? insidePack(dir, name) : null;
    if (!file || !existsSync(file) || !statSync(file).isFile()) throw new Error(`卡包里没有 ${name}`);
    const size = statSync(file).size;
    const start = Math.max(0, Math.min(size, Math.floor(offset)));
    const data = Buffer.alloc(Math.max(0, Math.min(limit, size - start)));
    const handle = openSync(file, 'r');
    try {
      let length = 0;
      while (length < data.length) {
        const received = readSync(handle, data, length, data.length - length, start + length);
        if (!received) throw new Error(`卡包文件 ${name} 读取时意外结束，位置 ${start + length}/${size}`);
        length += received;
      }
    } finally { closeSync(handle); }
    return { data, size };
  }
}
