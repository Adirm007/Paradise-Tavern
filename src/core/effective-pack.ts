/** Immutable installed card + ordered applications on one branch + the active draft. */
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { formatPath, isPlainObject, parsePath, readPath, type Json } from '../shared/logic';
import type { CardMechanism, EffectivePackMeta, FieldRule, MechanismRevision, StateMapping, ViewManifest } from '../shared/pack';
import { applyOp } from '../shared/state-ops';
import { equalJson, mergeTrees } from '../shared/values';
import type { PackMigration, IncrementalCompiler, EvolutionChange, TurnOpRecord, WorldSchedule, BackgroundTaskRecord } from '../shared/evolution';
import { fieldErrors } from './stage-runner';
import type { LoadedPack } from './packs';
import { flatStore, projectPrimary, rootOf, sameStore, storeRef, storeTree, type ScopedOp, type StateSpace, type StoreRef, type Tree } from './state';
import { stateAddressKey, type StateAddress, type StateStores, type ScheduleInput, type CapabilityEntry } from '../shared/pack';
import { primaryStore } from '../sandbox/protocol';
import type { Staged, Story } from './story';

export interface EffectivePack extends LoadedPack {
  effective: EffectivePackMeta;
  mechanisms: CardMechanism[];
  views: ViewManifest[];
  mappings: StateMapping[];
  revisionByMechanism: Record<string, string>;
}

export const digest = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const bases = new WeakMap<LoadedPack, LoadedPack>();
export const originalPack = (pack: LoadedPack): LoadedPack => bases.get(pack) ?? pack;
type Member = { id: string; memberId?: string; mechanismId?: string; revisionId?: string };
const memberKey = (v: Member) => JSON.stringify([v.mechanismId, v.memberId ?? v.id]);
const union = <T>(old: T[] = [], added: T[] = [], key: (v: T) => string = v => JSON.stringify(v)) =>
  [...new Map([...old, ...added].map(v => [key(v), v])).values()];
const fieldKey = (v: FieldRule, primary: StoreRef) => stateAddressKey({ ...storeRef(v, primary), path: v.path });
const mapKey = (m: StateMapping, primary: StoreRef) => alias(m)
  ? stateAddressKey(endpoint(m, 'from', primary)) : JSON.stringify(m);
const capKey = (v: CapabilityEntry) => JSON.stringify([v.kind, v.mechanismId, v.id, v.address]);

/** A member's public id stays stable once allocated, even if a later mechanism uses the same spelling. */
function registry<T extends Member>(base: T[]) {
  const items = new Map<string, T>();
  const names = new Map<string, string>();
  function add(value: T): T {
    const key = memberKey(value);
    let id = items.get(key)?.id ?? value.id;
    if (names.has(id) && names.get(id) !== key) {
      id = `${value.mechanismId ?? '@card'}::${value.id}`;
      if (names.has(id) && names.get(id) !== key) id = JSON.stringify([id, key]);
      if (names.has(id) && names.get(id) !== key) throw new Error(`成员编号冲突：${id}`);
    }
    const member = { ...value, id };
    names.set(id, key);
    items.set(key, member);
    return member;
  }
  base.forEach(add);
  return { add, all: () => [...items.values()] };
}

export function layerPack(base: LoadedPack, revisions: MechanismRevision[], draft: string[] = []): EffectivePack {
  const root = originalPack(base);
  const { id, version, reviewVersion } = root.manifest;
  const primary = primaryStore(root.state);
  const mechanisms = new Map<string, CardMechanism>();
  const revisionByMechanism: Record<string, string> = Object.create(null);
  const state = { ...root.state };
  const fields = new Map(root.schema.fields.map(v => [fieldKey(v, primary), v]));
  const originalFields = new Set(fields.keys());
  const mappings = new Map([...(root.state.mappings ?? []), ...(root.mappings ?? [])].map(v => [mapKey(v, primary), v]));
  const caps = root.manifest.capabilityIndex;
  const entries = new Map((caps?.entries ?? []).map(v => [capKey(v), v]));
  const bindings: Record<string, string> = { ...caps?.bindings };
  const installed = root.mechanisms ?? [];
  // v2 files may already contain flattened members. Strip one matching copy, leaving native
  // members (including a native member with the very same id) in original order.
  function native<T extends Member>(all: T[], owned: T[]) {
    const groups = new Map<string, T[]>();
    for (const item of owned) groups.set(item.id, [...(groups.get(item.id) ?? []), item]);
    return all.filter(item => {
      const group = groups.get(item.id);
      if (!group?.length) return true;
      const index = group.findIndex(v => item.mechanismId && item.mechanismId === v.mechanismId || equalJson(item, v));
      if (index < 0) return true;
      group.splice(index, 1);
      return false;
    });
  }
  const actions = registry(native(root.actions, installed.flatMap(v => v.actions)));
  const rules = registry(native(root.rules, installed.flatMap(v => v.rules)));
  const programs = registry(native(root.programs, installed.flatMap(v => v.programs)));
  const tasks = registry(native(root.tasks, installed.flatMap(v => v.tasks ?? [])));
  const views = registry(native(root.views ?? [], installed.flatMap(v => v.views ?? [])));
  const schedules = registry<(ScheduleInput & Member)>([]);
  const functions = { ...root.functions };
  const manifests = new Map((root.functionManifest ?? caps?.functions ?? []).map(v => [v.name, v]));
  const owners = new Map<string, string>();
  const ownNames = new Map<string, Map<string, string>>();
  const resolve = (owner: string, kind: string, name: string) => ownNames.get(owner)?.get(JSON.stringify([kind, name])) ?? name;
  const add = (item: CardMechanism, revision?: MechanismRevision) => {
    const owner = item.id;
    const old = mechanisms.get(owner);
    const revisionId = revision?.id;
    if (revision) revisionByMechanism[owner] = revision.id;
    else {
      if (item.initial) state.initial = mergeTrees(structuredClone(item.initial), state.initial);
      if (item.stores) state.stores = mergeTrees(structuredClone(item.stores), state.stores ?? {}) as StateStores;
    }
    const names = ownNames.get(owner) ?? new Map<string, string>();
    ownNames.set(owner, names);
    function bind<T extends Member>(kind: string, value: T, list: ReturnType<typeof registry<T>>, anonymous = false): T {
      const stable = value.memberId ?? (anonymous ? JSON.stringify([revisionId, value.id]) : value.id);
      const actual = list.add({ ...value, mechanismId: owner, memberId: stable, ...(revisionId ? { revisionId } : {}) });
      names.set(JSON.stringify([kind, value.id]), actual.id);
      return actual;
    }
    const action = (name: string) => resolve(owner, 'action', name);
    const boundActions = item.actions.map(a => bind('action', a, actions));
    const boundRules = item.rules.map((r, i) => bind('rule', r, rules, !!revision && !revision.input.rules?.[i]?.id && !r.memberId));
    const boundPrograms = item.programs.map(p => bind('program', p, programs));
    const boundTasks = (item.tasks ?? []).map(t => bind('task', {
      ...t, program: resolve(owner, 'program', t.program), ...(t.action ? { action: action(t.action) } : {}),
    }, tasks));
    const boundViews = (item.views ?? []).map(v => bind('view', { ...v, ...(v.actions ? { actions: v.actions.map(action) } : {}) }, views));
    const boundSchedules = (item.schedules ?? []).map(s => {
      const { id, ...bound } = bind('schedule', { ...s, id: s.key, ...(s.action ? { action: action(s.action) } : {}) }, schedules);
      return { ...bound, key: id };
    });
    for (const [name, code] of Object.entries(item.functions)) {
      const existing = owners.get(name);
      const target = (existing && existing !== owner || !existing && Object.hasOwn(functions, name) && functions[name] !== code)
        ? `${owner}::${name}` : name;
      if (owners.has(target) && owners.get(target) !== owner) throw new Error(`函数名冲突：${target}`);
      owners.set(target, owner);
      names.set(JSON.stringify(['function', name]), target);
      Object.defineProperty(functions, target, { value: code, writable: true, enumerable: true, configurable: true });
      if (revisionId || !manifests.has(target)) manifests.set(target, {
        name: target, file: revisionId ? 'revisions/' + digest(item) + '.json' : 'rules/mechanisms.json',
        sha: createHash('sha256').update(code).digest('hex'), sources: item.sources,
      });
    }
    for (const field of item.fields ?? []) {
      const key = fieldKey(field, primary);
      if (!originalFields.has(key)) fields.set(key, field);
    }
    for (const entry of item.mappings ?? []) mappings.set(mapKey(entry, primary), entry);
    for (const [name, target] of Object.entries(item.bindings ?? {})) {
      const key = Object.hasOwn(bindings, name) && bindings[name] !== target && !old?.bindings?.[name] ? owner + '::' + name : name;
      Object.defineProperty(bindings, key, { value: target, writable: true, enumerable: true, configurable: true });
    }
    const capabilities = (item.capabilities ?? []).map(v => {
      const entry = { ...v, mechanismId: owner, ...(revisionId ? { revisionId } : {}), id: resolve(owner, v.kind, v.id),
        ...(v.invoke ? { invoke: { ...v.invoke, target: resolve(owner, v.kind, v.invoke.target) } } : {}) };
      entries.set(capKey(entry), entry);
      return entry;
    });
    mechanisms.set(owner, {
      ...old, ...item, initial: mergeTrees(structuredClone(old?.initial ?? {}), item.initial ?? {}),
      stores: mergeTrees(structuredClone(old?.stores ?? {}), item.stores ?? {}) as StateStores,
      functions: { ...old?.functions, ...item.functions }, actions: union(old?.actions, boundActions, memberKey),
      rules: union(old?.rules, boundRules, memberKey), programs: union(old?.programs, boundPrograms, memberKey),
      tasks: union(old?.tasks, boundTasks, memberKey), views: union(old?.views, boundViews, memberKey),
      schedules: union(old?.schedules, boundSchedules, v => v.key), beliefs: union(old?.beliefs, item.beliefs),
      cases: union(old?.cases, item.cases?.map(t => t.action ? { ...t, action: action(t.action) } : t), v => v.id),
      bindings: { ...old?.bindings, ...item.bindings }, capabilities: union(old?.capabilities, capabilities, capKey),
      fields: union(old?.fields, item.fields, v => fieldKey(v, primary)), mappings: union(old?.mappings, item.mappings, v => mapKey(v, primary)),
      sources: union(old?.sources, item.sources), dependsOn: union(old?.dependsOn, item.dependsOn),
      deps: { reads: union(old?.deps?.reads, item.deps?.reads), writes: union(old?.deps?.writes, item.deps?.writes) },
    });
  };
  for (const item of installed) add(item);
  for (const revision of revisions) {
    if (revision.basePackVersion !== version || revision.basePackId && revision.basePackId !== id || revision.artifact.id !== revision.mechanismId)
      throw new Error(`修订 ${revision.id} 与基础版本 ${id}@${version} 或机制编号不匹配`);
    add(revision.artifact, revision);
  }
  const ids = revisions.map(item => item.id);
  const dynamic = views.all();
  const context = root.traits.templateContext;
  const symbols = { ...context?.symbols };
  for (const program of programs.all()) for (const name of program.provides)
    if (!Object.hasOwn(symbols, name)) symbols[name] = { kind: 'logic', node: { derived: [name] } };
  const effective = {
    packId: id, basePackVersion: version, reviewVersion, revisions: ids, draft: [...draft],
    stamp: digest([id, version, ids]), viewStamp: digest([id, version, dynamic.map(({ revisionId: _revision, ...view }) => view),
      actions.all().map(a => [a.id, a.title, a.parameters, a.result]), programs.all().map(p => [p.id, p.buttons])]),
  };
  const functionManifest = [...manifests.values()];
  const layer: EffectivePack = {
    ...root, state, schema: { ...root.schema, fields: [...fields.values()] }, functions, effective, functionManifest,
    traits: { ...root.traits, templateContext: { ...context, symbols } },
    manifest: { ...root.manifest, counts: { ...root.manifest.counts, programs: programs.all().length }, capabilityIndex: {
      ...caps, mechanisms: [...mechanisms.keys()], actions: actions.all().map(a => a.id), functions: functionManifest,
      views: dynamic.map(v => v.id), tasks: tasks.all().map(t => t.id), bindings, entries: [...entries.values()],
    } },
    mechanisms: [...mechanisms.values()], revisionByMechanism, mappings: [...mappings.values()], views: dynamic,
    actions: actions.all(), programs: programs.all(), rules: rules.all(), tasks: tasks.all(),
  };
  for (const name of ['sources', 'dependencies', 'review'] as const) {
    const descriptor = Object.getOwnPropertyDescriptor(root, name);
    if (descriptor && !descriptor.enumerable) Object.defineProperty(layer, name, descriptor);
  }
  bases.set(layer, root);
  return layer;
}

/** The disk address never contains a caller-provided mechanism, function or story name. */
export function revisionFile(story: Story, sha: string): string {
  if (!/^[0-9a-f]{64}$/.test(sha)) throw new Error('修订资源地址无效');
  return path.join(story.exchange.dir, 'revisions', sha + '.json');
}

export function readRevision(story: Story, id: string): MechanismRevision {
  const row = story.db.one('SELECT * FROM mechanism_revisions WHERE id = ? AND story_id = ?', id, story.id);
  if (!row) throw new Error(`找不到本故事的修订 ${id}`);
  const saved = JSON.parse(row.artifact);
  let artifact: CardMechanism;
  if (saved.file) {
    const bytes = readFileSync(revisionFile(story, saved.sha));
    if (createHash('sha256').update(bytes).digest('hex') !== saved.sha) throw new Error(`修订 ${id} 的文件校验失败`);
    artifact = JSON.parse(bytes.toString('utf8'));
  } else artifact = saved;
  return {
    id, mechanismId: row.mechanism_id, storyId: row.story_id, baseTurn: row.base_turn, basePackId: row.base_pack_id ?? undefined, basePackVersion: row.base_pack_version,
    parentRevision: row.parent_revision, sources: JSON.parse(row.sources), deps: JSON.parse(row.deps), input: JSON.parse(row.input),
    artifact, mappings: JSON.parse(row.mappings), report: JSON.parse(row.report), status: row.status, createdAt: row.created_at,
  };
}

export function draftRevisions(story: Story, staged: Staged): MechanismRevision[] {
  const live = story.staged(staged.token);
  if (!live || live.base !== staged.base || !['staged', 'begun'].includes(live.status)) return [];
  return (live.draft.revisions ?? []).map((id: string) => {
    const revision = readRevision(story, id);
    if (revision.baseTurn !== live.base || !revision.report.ok) throw new Error(`修订 ${id} 尚不能在这条分支生效`);
    return revision;
  });
}

export function activeRevisions(story: Story, head: number): MechanismRevision[] {
  story.db.useBranch(head);
  return story.db.all(`SELECT a.revision_id FROM revision_activations a JOIN chain c ON c.id = a.born_turn
    WHERE a.story_id = ? AND c.depth >= COALESCE((
      SELECT MAX(b.depth) FROM chain b JOIN turns t ON b.id=t.id WHERE json_type(t.info,'$.packMigration')='object'
    ),0) ORDER BY c.depth, c.id, a.seq`, story.id).map((row) => readRevision(story, row.revision_id));
}

export function effectivePack(base: LoadedPack, story: Story, head = story.head, staged?: Staged | null): EffectivePack {
  const active = activeRevisions(story, head);
  const pending = staged && staged.base === head ? draftRevisions(story, staged) : [];
  return layerPack(base, [...active, ...pending], pending.map((r) => r.id));
}

export const startsWithPath = (path: string[], prefix: string[]) => path.length >= prefix.length && prefix.every((part, i) => path[i] === part);
const alias = (entry: StateMapping) => !entry.mode || entry.mode === 'alias';
const endpoint = (entry: StateMapping, side: 'from' | 'to', primary: StoreRef): StateAddress => ({
  ...storeRef({ system: entry[`${side}System`] ?? entry.system, scope: entry[`${side}Scope`] ?? entry.scope }, primary),
  path: entry[side],
});
const describe = (at: StateAddress) => (at.system ? at.system + '/' + at.scope + ' ' : '') + formatPath(at.path);

/** Longest literal prefix per namespace. Detect cycles even when each hop grows the path. */
export function canonicalAddress(address: StateAddress, mappings: StateMapping[], primary = flatStore): StateAddress {
  let at = address;
  const used = new Set<StateMapping>();
  for (;;) {
    let selected: StateMapping | undefined;
    for (const entry of mappings) {
      if (!alias(entry) || (selected && entry.from.length <= selected.from.length)) continue;
      if (sameStore(at, endpoint(entry, 'from', primary)) && startsWithPath(at.path, entry.from)) selected = entry;
    }
    if (!selected) return at;
    const to = endpoint(selected, 'to', primary);
    if (sameStore(at, to) && equalJson(selected.from, to.path)) return at;
    if (used.has(selected) || !selected.from.length || !to.path.length ||
        sameStore(at, to) && (startsWithPath(selected.from, to.path) || startsWithPath(to.path, selected.from)))
      throw new Error(`状态映射循环或空路径：${describe(address)} → ${describe(at)}`);
    used.add(selected);
    at = { ...to, path: [...to.path, ...at.path.slice(selected.from.length)] };
  }
}

export function canonicalPath(path: string[], mappings: StateMapping[]): string[] {
  return canonicalAddress({ ...flatStore, path }, mappings).path;
}

export function canonicalOp(op: ScopedOp, mappings: StateMapping[], primary = flatStore): ScopedOp {
  const at = canonicalAddress({ ...storeRef(op, primary), path: op.path }, mappings, primary);
  const final = { ...op, ...(sameStore(at, primary) && op.system === undefined && op.scope === undefined ? { path: at.path } : at) };
  if (op.op !== 'move') return final;
  const source = canonicalAddress({ ...storeRef({ system: op.fromSystem, scope: op.fromScope }, storeRef(op, primary)), path: op.from }, mappings, primary);
  return { ...final, op: 'move', from: source.path, ...(!sameStore(source, at) ? { fromSystem: source.system, fromScope: source.scope } : {}) };
}

/** Coalesce mirrored submissions only. Two increments through the same writer remain two increments. */
export function mappedOps(ops: ScopedOp[], mappings: StateMapping[], primary = flatStore): ScopedOp[] {
  if (!mappings.some(alias)) return ops;
  const owners = new Map<string, Map<string, ScopedOp[]>>();
  const key = (op: ScopedOp) => stateAddressKey({ ...storeRef(op, primary), path: op.path });
  const ordered = ops.map((op) => {
    const final = canonicalOp(op, mappings, primary);
    const via = key(op);
    let writers = owners.get(key(final));
    if (!writers) owners.set(key(final), writers = new Map());
    let steps = writers.get(via);
    if (!steps) writers.set(via, steps = []);
    steps.push(final);
    return { final, writers, via };
  });
  for (const writers of owners.values()) {
    let reference: unknown;
    for (const steps of writers.values()) {
      const values = steps.map(({ why: _why, system: _system, scope: _scope, ...op }) => op);
      if (reference && !equalJson(reference, values)) throw new Error(`映射字段有多份不一致的变更：${formatPath(steps[0]!.path)}`);
      reference = values;
    }
  }
  return ordered.filter(({ writers, via }) => writers.keys().next().value === via).map(({ final }) => final);
}

function write(tree: Tree, path: string[], value: unknown) {
  if (equalJson(readPath(tree, path), value)) return;
  applyOp(tree, value === undefined ? { op: 'remove', path } : { op: 'set', path, value: value as Json }, { create: true });
}

/** Project aliases from canonical addresses. Prior snapshots also distinguish removal from a missing default. */
export function syncMappings(tree: Tree, mappings: StateMapping[], before?: Tree, space?: StateSpace, prior?: StateSpace): Tree {
  const primary = space?.primary ?? flatStore;
  const links = mappings.filter(alias).map(entry => {
    const from = endpoint(entry, 'from', primary);
    return { from, to: canonicalAddress(from, mappings, primary) };
  });
  const get = (at: StateAddress) => readPath(rootOf(tree, space, at), at.path);
  const was = (at: StateAddress) => readPath(rootOf(before!, prior ?? space, at), at.path);
  const set = (at: StateAddress, value: unknown) => write(rootOf(tree, space, at, true), at.path, value);
  for (const { from, to } of links) {
    const changed = get(from), current = get(to);
    if (!before) {
      if (current === undefined && changed !== undefined) set(to, changed);
      continue;
    }
    if (equalJson(changed, was(from))) continue;
    if (!equalJson(current, changed) && !equalJson(current, was(to)))
      throw new Error(`同一字段收到冲突的变更：${describe(from)} ↔ ${describe(to)}`);
    set(to, changed);
  }
  for (const { from, to } of links.sort((a, b) => a.from.path.length - b.from.path.length)) set(from, get(to));
  if (space && space.primary.system) projectPrimary(tree, space);
  return tree;
}

/** Copies and moves are one-shot operations. Replay never reapplies a fulfilled migration. */
export function migrateState(source: Tree, mechanism: CardMechanism, mappings: StateMapping[] = mechanism.mappings ?? [], space?: StateSpace): Tree {
  const tree = mergeTrees(structuredClone(mechanism.initial ?? {}), source);
  const primary = space?.primary ?? flatStore;
  if (space && mechanism.stores) {
    space.stores = mergeTrees(structuredClone(mechanism.stores), space.stores) as StateStores;
    const defaults = storeTree(mechanism.stores, primary);
    if (Object.keys(defaults).length) Object.assign(tree, mergeTrees(structuredClone(defaults), tree));
  }
  for (const entry of mechanism.mappings ?? []) {
    if (!entry.from.length || !entry.to.length) throw new Error('映射路径不能为空');
    if (alias(entry)) continue;
    const from = canonicalAddress(endpoint(entry, 'from', primary), mappings, primary);
    const to = canonicalAddress(endpoint(entry, 'to', primary), mappings, primary);
    if (stateAddressKey(from) === stateAddressKey(to)) continue;
    const root = rootOf(tree, space, from);
    const value = readPath(root, from.path);
    if (value === undefined) throw new Error(`迁移来源不存在：${describe(from)}`);
    write(rootOf(tree, space, to, true), to.path, value);
    if (entry.mode === 'move') write(root, from.path, undefined);
  }
  syncMappings(tree, mappings, undefined, space);
  for (const [index, step] of (mechanism.migrate ?? []).entries()) {
    try {
      const previous = mappings.length ? structuredClone(tree) : undefined;
      const prior = mappings.length ? structuredClone(space) : undefined;
      const op = canonicalOp(step, mappings, primary);
      if (op.op === 'move' && (op.fromSystem || op.fromScope)) throw new Error('跨体系移动请使用 move 映射');
      applyOp(rootOf(tree, space, op, true), op, { create: true });
      syncMappings(tree, mappings, previous, space, prior);
    } catch (error) { throw new Error(`${mechanism.id}.migrate[${index}]：${(error as Error).message}`, { cause: error }); }
  }
  return tree;
}

/** Caller snapshots the story and holds the successor transaction. Nothing below writes the old branch. */
export interface MigrationInput {
  from: LoadedPack; to: LoadedPack; baseTurn: number; tree: Tree; stores?: StateStores;
  /** Resolved defaults (for example after player-name substitution), never opening scripts. */
  defaults?: Tree;
  revisions?: MechanismRevision[];
  tasks?: BackgroundTaskRecord[];
  pageWrites?: EvolutionChange[];
  operations?: TurnOpRecord[];
  schedules?: WorldSchedule[];
  draft?: Staged | null;
  worldTime?: number;
  compiler?: IncrementalCompiler;
  signal?: AbortSignal;
}
export interface MigrationResult {
  migration: PackMigration; tree: Tree; stores?: StateStores;
  pack?: EffectivePack;
  revisions: MechanismRevision[];
  revisionIds: Record<string, string>;
  /** Only genuinely new future work is installed on a successor. */
  additions: CardMechanism[];
}

function dependencyTable(pack: EffectivePack) {
  const table = new Map<string, string>();
  const add = (key: string, value: unknown) => table.set(key, digest(value));
  for (const [kind, items] of Object.entries({ action: pack.actions, program: pack.programs, rule: pack.rules, task: pack.tasks, view: pack.views })) {
    for (const item of items) {
      const { revisionId: _revision, ...body } = item as Member;
      add(kind + ':' + item.id, body);
    }
  }
  for (const [name, code] of Object.entries(pack.functions)) add('function:' + name, code);
  const primary = primaryStore(pack.state);
  for (const f of pack.schema.fields) {
    const { note: _note, ...rule } = f;
    const key = fieldKey(f, primary);
    add('store:' + key, rule);
    add(key, rule);
    if (sameStore(storeRef(f, primary), primary)) {
      add('state:' + formatPath(f.path), rule);
      add(formatPath(f.path), rule);
    }
  }
  for (const m of pack.mappings) {
    const address = endpoint(m, 'from', primary);
    add('map:' + stateAddressKey(address), m);
    if (sameStore(address, primary)) add('map:' + formatPath(address.path), m);
  }
  for (const v of pack.mechanisms) add('revision:' + v.id, v.version ?? [v.dependsOn, v.fields, v.mappings, v.bindings, v.functions, v.initial]);
  for (const entry of pack.lore) add('lore:' + entry.id, entry);
  return table;
}

/** Fill only newly introduced defaults, never revive a removed item or overwrite a fulfilled record. */
function extendDefaults(current: Tree, original: Tree, defaults: Tree, open: string[], path: string[] = []) {
  for (const [key, value] of Object.entries(defaults)) {
    const here = [...path, key];
    if (!Object.hasOwn(current, key)) {
      if (!Object.hasOwn(original, key)) applyOp(current, { op: 'set', path: [key], value }, { create: true });
    } else if (isPlainObject(value) && isPlainObject(current[key]) && !open.includes(here.join('.'))) {
      const old = original[key];
      extendDefaults(current[key] as Tree, isPlainObject(old) ? old as Tree : {}, value as Tree, open, here);
    }
  }
}

export async function migratePack(input: MigrationInput): Promise<MigrationResult> {
  const source = originalPack(input.from), target = originalPack(input.to);
  const ref = (p: LoadedPack) => ({ id: p.manifest.id, version: p.manifest.version, reviewVersion: p.manifest.reviewVersion });
  const migration: PackMigration = { from: ref(source), to: ref(target), baseTurn: input.baseTurn, applied: [], retained: [], conflicts: [] };
  const previous = structuredClone(input.revisions ?? []);
  const saved = structuredClone({ tree: input.tree, stores: input.stores, tasks: input.tasks, operations: input.operations,
    pageWrites: input.pageWrites, schedules: input.schedules, draft: input.draft });
  const result: MigrationResult = { migration, tree: structuredClone(saved.tree), stores: structuredClone(saved.stores), revisions: [],
    revisionIds: Object.create(null), additions: [] };
  const conflict = (where: string, message: string, revision?: MechanismRevision) => {
    const resume = `${input.baseTurn}/${where}`;
    migration.conflicts.push({ code: 'migration', where, message, revisionId: revision?.id, source: revision?.sources[0], resume });
    migration.resume ??= resume;
  };
  const rollback = (): MigrationResult => ({ migration, tree: saved.tree, stores: saved.stores, revisions: [], revisionIds: {}, additions: [] });
  if (saved.draft && ['begun','staged'].includes(saved.draft.status)) conflict('draft', '当前草稿仍绑定原版本，请先完成草稿或显式接续');
  for (const op of saved.operations ?? []) if (op.status === 'pending') conflict('operations/' + op.opId, '有尚未完成的操作');
  if (migration.conflicts.length) return rollback();
  try {
    const prior = layerPack(source, previous);
    const old = layerPack(source, []);
    let next = layerPack(target, []);
    const primary = primaryStore(next.state), priorPrimary = primaryStore(old.state);
    const tree = result.tree;
    const space = saved.stores || next.state.stores || old.state.stores || next.mappings.some(m =>
      m.system || m.scope || m.fromSystem || m.fromScope || m.toSystem || m.toScope)
      ? { primary, stores: result.stores ?? {} } : undefined;
    if (!sameStore(primary, priorPrimary)) {
      if (!space || !space.stores[primary.system]?.[primary.scope]) conflict('state.primary', '主体系变化且没有可沿用的目标树');
      else {
        projectPrimary(tree, { ...space, primary: priorPrimary });
        applyOp(tree, { op: 'set', path: [], value: storeTree(space.stores, primary) });
        if (primary.system === 'mvu' && space.stores.native?.chat) tree.$vars = structuredClone(space.stores.native.chat);
      }
    }
    for (const write of saved.pageWrites ?? []) {
      const current = readPath(rootOf(tree, space, write), write.path);
      if (equalJson(current, write.after)) continue;
      if (!equalJson(current, write.before)) { conflict('page/' + formatPath(write.path), '待合并页面的基线已经变化'); continue; }
      const root = rootOf(tree, space, write, true);
      if (write.after === undefined) applyOp(root, { op: 'remove', path: write.path });
      else applyOp(root, { op: 'set', path: write.path, value: write.after }, { create: true });
    }
    // Include accepted page writes in the pre-default snapshot. Defaults cannot win a new alias
    // against a value that the player has already established on either side.
    const established = next.mappings.length || previous.some(v => v.mappings?.length)
      ? structuredClone({ tree, space }) : undefined;
    const priorDefaults = old.state.framework ? { ...old.state.initial, $vars: old.state.locals } : { ...old.state.locals, ...old.state.initial };
    const defaults = input.defaults ?? (next.state.framework ? { ...next.state.initial, $vars: next.state.locals } : { ...next.state.locals, ...next.state.initial });
    extendDefaults(tree, priorDefaults, defaults, old.schema.open);
    if (space) for (const [system, scopes] of Object.entries(next.state.stores ?? {})) for (const [scope, values] of Object.entries(scopes)) {
      if (sameStore({ system, scope }, primary)) continue;
      const root = rootOf(tree, space, { system, scope }, true);
      extendDefaults(root, old.state.stores?.[system]?.[scope] ?? {}, values, []);
    }

    const table = dependencyTable(old), changed = new Set<string>();
    const updated = dependencyTable(next);
    for (const key of new Set([...table.keys(), ...updated.keys()])) if (table.get(key) !== updated.get(key)) changed.add(key);
    const affected = (key: string) => {
      if (changed.has(key)) return true;
      if (key.startsWith('store:') || key.startsWith('[')) return changed.has('map:' + key.replace(/^store:/, ''));
      const name = key.replace(/^(?:state|prepared|before):/, '');
      if (changed.has(name) || changed.has('map:' + name)) return true;
      if (/^[a-z]+:/.test(name)) return false;
      const read = parsePath(name);
      return [...changed].some(item => {
        if (!item.startsWith('state:') && !item.startsWith('map:')) return false;
        const path = parsePath(item.slice(item.indexOf(':') + 1));
        return path.every((v, i) => i >= read.length || read[i] === v || v === '*' || read[i] === '*');
      });
    };
    for (const revision of previous) {
      input.signal?.throwIfAborted();
      const where = 'revisions/' + revision.id;
      if (!revision.report.ok) { conflict(where, '原修订没有可用的试算结果', revision); continue; }
      const deps = new Set([...revision.deps.reads, ...revision.deps.writes, ...(revision.artifact.deps?.reads ?? []),
        ...(revision.artifact.deps?.writes ?? []), ...(revision.input.dependsOn ?? [])]);
      const impacts = [...deps].filter(affected);
      for (const action of revision.artifact.actions) {
        const hit = next.actions.find(v => v.id === action.id);
        if (hit && hit.mechanismId !== revision.mechanismId) conflict(where + '/' + action.id, '新版已将同名动作绑定至其他归属', revision);
      }
      let artifact = revision.artifact;
      if (impacts.length) {
        if (!input.compiler) { conflict(where, '依赖变化，需要重新编译：' + impacts.join('、'), revision); continue; }
        try {
          const context = {
            primary, schema: next.schema.fields, mappings: next.mappings, actions: next.actions, rules: next.rules, functions: next.functions,
            programs: next.programs, tasks: next.tasks, mechanisms: next.mechanisms, views: next.views, resources: next.ui.bundles.map(v => v.key),
            basePackVersion: next.manifest.version, stores: space?.stores, signal: input.signal,
            get sources() { return next.sources; },
          };
          // Recompile declarations only. Old migration steps or opening hooks must never be replayed here.
          artifact = await input.compiler(structuredClone(revision.input), context);
          if (artifact.id !== revision.mechanismId) throw new Error('重编机制身份已变');
          if (!equalJson(artifact, revision.artifact)) {
            changed.add('revision:' + revision.mechanismId);
            for (const action of artifact.actions) changed.add('action:' + action.id);
            for (const name of Object.keys(artifact.functions)) changed.add('function:' + name);
          }
          migration.applied!.push(revision.id);
        } catch (error) { input.signal?.throwIfAborted(); conflict(where, (error as Error).message, revision); continue; }
      } else migration.retained!.push(revision.id);
      const id = randomUUID();
      result.revisionIds[revision.id] = id;
      result.revisions.push({
        ...revision, id, basePackId: migration.to.id, basePackVersion: migration.to.version, baseTurn: input.baseTurn,
        parentRevision: revision.parentRevision && result.revisionIds[revision.parentRevision] || revision.id,
        artifact, mappings: artifact.mappings ?? [], status: 'active', createdAt: Date.now(),
        deps: { reads: union(revision.deps.reads, artifact.deps?.reads), writes: union(revision.deps.writes, artifact.deps?.writes) },
      });
      next = layerPack(target, result.revisions);
    }
    for (const task of saved.tasks ?? []) {
      if (task.cancelled || ['done','cancelled','superseded'].includes(task.status)) continue;
      const where = 'tasks/' + task.id;
      if (task.revisionId && !result.revisionIds[task.revisionId]) conflict(where, '待办依赖的修订不在当前分支');
      if (task.invocation && !next.programs.some(v => v.id === task.invocation!.program)) conflict(where, '回交程序已移除');
      const impacts = [...task.deps.reads, ...task.deps.writes].filter(affected);
      if (task.invocation && changed.has('program:' + task.invocation.program)) impacts.push(task.invocation.program);
      if (impacts.length) conflict(where, '待办仍引用已变更的内容：' + impacts.join('、'));
    }
    for (const op of saved.operations ?? []) {
      if (op.status !== 'done') continue;
      const action = isPlainObject(op.input) && typeof op.input.action === 'string' ? op.input.action : undefined;
      if (!action) continue;
      const oldAction = prior.actions.find(a => a.id === action || a.title === action);
      const replacement = next.actions.find(a => a.id === oldAction?.id);
      if (oldAction && (!replacement || memberKey(replacement) !== memberKey(oldAction)))
        conflict('operations/' + op.opId, '已完成动作的归属变化：' + oldAction.id);
    }
    const existingKeys = new Set([...(saved.schedules ?? []).map(v => v.key), ...prior.mechanisms.flatMap(v => v.schedules?.map(s => s.key) ?? [])]);
    for (const scheduled of saved.schedules ?? []) if (['waiting','pending'].includes(scheduled.status) && scheduled.action &&
        !next.actions.some(v => v.id === scheduled.action)) conflict('schedules/' + scheduled.key, '既有排程的动作已移除');
    const originalMappings = new Map(prior.mappings.map(v => [mapKey(v, priorPrimary), v]));
    const additions = next.mappings.filter(v => {
      const original = originalMappings.get(mapKey(v, primary));
      return !original || stateAddressKey(endpoint(original, 'to', priorPrimary)) !== stateAddressKey(endpoint(v, 'to', primary));
    });
    const linked = new Map<string, { address: StateAddress; value: unknown }>();
    const existing = (at: StateAddress) => established && readPath(rootOf(established.tree, established.space ?? { primary, stores: {} }, at), at.path);
    for (const link of additions) {
      const from = endpoint(link, 'from', primary);
      const to = canonicalAddress(endpoint(link, 'to', primary), next.mappings, primary);
      const value = existing(from), owner = existing(to);
      const key = stateAddressKey(to);
      const reserved = owner !== undefined ? owner : linked.get(key)?.value;
      const incoming = alias(link) ? value : readPath(rootOf(tree, space ?? { primary, stores: {} }, from), from.path);
      if (incoming !== undefined && reserved !== undefined && !equalJson(incoming, reserved)) {
        conflict('mappings/' + describe(from), '两个已建字段的值不同');
      } else if (alias(link) && value !== undefined && owner === undefined) {
        linked.set(key, { address: to, value });
      }
    }
    for (const { address, value } of linked.values()) write(rootOf(tree, space ?? { primary, stores: {} }, address, true), address.path, value);
    if (migration.conflicts.length) return rollback();
    result.tree = migrateState(tree, { id: '@upgrade', title: '@upgrade', actions: [], programs: [], functions: {}, rules: [], mappings: additions }, next.mappings, space);
    result.stores = space?.stores;
    const oldFields = new Map(prior.schema.fields.map(f => [fieldKey(f, priorPrimary), f]));
    for (const field of next.schema.fields) {
      const previousField = oldFields.get(fieldKey(field, primary));
      if (!previousField || field.origin === 'inferred' || previousField.origin === 'inferred') continue;
      if (previousField.type !== field.type && field.type !== 'any' && previousField.type !== 'any' &&
          !(['integer','number'].includes(field.type) && ['integer','number'].includes(previousField.type)) &&
          readPath(rootOf(result.tree, space, field), field.path) !== undefined)
        conflict('fields/' + fieldKey(field, primary), '已建字段类型发生不兼容变更');
    }
    for (const message of fieldErrors(next, {}, result.tree, undefined, space)) conflict('state', message);
    for (const item of next.mechanisms) {
      const prev = prior.mechanisms.find(v => v.id === item.id);
      const schedules = item.schedules?.filter(v => !existingKeys.has(v.key) && (input.worldTime === undefined || v.due > input.worldTime)) ?? [];
      const beliefs = item.beliefs?.filter(v => !prev?.beliefs?.some(w => equalJson(v, w)) &&
        (input.worldTime === undefined || v.learnedAt === undefined || v.learnedAt >= input.worldTime)) ?? [];
      if (schedules.length || beliefs.length) result.additions.push({ ...item, schedules, beliefs });
    }
    if (migration.conflicts.length) return rollback();
    result.pack = next;
    return result;
  } catch (error) {
    input.signal?.throwIfAborted();
    conflict('pack', (error as Error).message);
    return rollback();
  }
}
