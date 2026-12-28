/** Observe script-facing views. Serialisation, cloning and framework bookkeeping are not script reads. */
import type { SandboxTraceEntry } from './protocol';
import { diffState, storeTree, type StoreRef, type Tree } from '../core/state';
import type { StateStores } from '../shared/pack';
import { redact } from './diagnostics';

type Dict = Record<string, any>;
type Kind = SandboxTraceEntry['kind'];
type Location = { system?: string; scope: string; path: string[] };
type Origin = (path: string[]) => Location;

/** The reference VM and the compiled host operate on independent snapshots. Return only
 * observable changes, not a copy of a card's entire state per template invocation. */
export function templateFrame(scenario: {
  state: Tree; locals: Tree; globals: Tree; stores?: StateStores; primary?: StoreRef;
}, framework: boolean) {
  const primary = scenario.primary ?? (framework ? { system: 'mvu', scope: 'state' } : { system: 'native', scope: 'chat' });
  const stores = structuredClone(scenario.stores ?? {});
  const globals = structuredClone(scenario.globals);
  const tree = structuredClone(scenario.state);
  if (framework) tree.$vars = structuredClone(scenario.locals);
  storeTree(stores, { system:'native', scope:'global' }, true);
  stores.native!.global = globals;
  const space = { stores, primary };
  const before = structuredClone({ tree, space });
  const changes = () => diffState(before.tree, tree, before.space, space).sort((a, b) => {
    const key = (v: typeof a) => JSON.stringify([v.system, v.scope, v.path]);
    return key(a).localeCompare(key(b));
  });
  return { tree, globals, space, changes };
}

export class BehaviourTrace {
  enabled = false;
  readonly entries: SandboxTraceEntry[] = [];
  private readonly targets = new WeakMap<object, object>();
  private readonly views = new WeakMap<object, Map<string, object>>();


  constructor(private current: () => Pick<SandboxTraceEntry, 'moduleId' | 'event'>) {}

  record = (kind: Kind, scope: string, path: string[], name?: string, system?: string) => {
    if (!this.enabled) return;
    const { moduleId, event } = this.current();
    const entry = { kind, moduleId: redact(moduleId), event: redact(event), scope, path, ...(system !== undefined && { system }), ...(name !== undefined && { name: redact(String(name)) }) };
    // Repeated accesses are distinct observations. Compression belongs to the graph writer.
    this.entries.push(entry);
  };

  raw<T>(value: T): T {
    return (this.targets.get(value as object) ?? value) as T;
  }

  /** A detached getVariables copy cannot write to the host. A live listener argument can. */
  view<T extends Dict>(value: T, origin: Origin, live = false, prefix: string[] = []): T {
    if (!this.enabled || !value || typeof value !== 'object') return value;
    const raw = this.raw(value);
    const variants = this.views.get(raw) ?? new Map();
    const key = JSON.stringify([origin(prefix), live]);
    if (variants.has(key)) return variants.get(key) as T;
    const access = (kind: Kind, prop: string | symbol) => {
      if (typeof prop !== 'string' || (!Object.hasOwn(raw, prop) && (prop === 'then' || prop === 'toJSON' || prop in raw))) return;
      const { system, scope, path } = origin([...prefix, prop]);
      this.record(kind, scope, path, undefined, system);
    };
    const proxy = new Proxy(raw, {
      get: (target, prop, receiver) => {
        const child = Reflect.get(target, prop, receiver);
        access('read', prop);
        if (typeof prop !== 'string' || !Object.hasOwn(raw, prop) || !child || typeof child !== 'object') return child;
        const desc = Object.getOwnPropertyDescriptor(target, prop);
        if (desc && !desc.configurable && !desc.writable) return child;
        return this.view(child, origin, live, [...prefix, prop]);
      },
      has: (target, prop) => { access('read', prop); return Reflect.has(target, prop); },
      ownKeys: (target) => {
        const { system, scope, path } = origin(prefix);
        this.record('read', scope, path, undefined, system);
        return Reflect.ownKeys(target);
      },
      set: (target, prop, next) => {
        const ok = Reflect.set(target, prop, this.raw(next));
        if (live && ok) access('write', prop);
        return ok;
      },
      deleteProperty: (target, prop) => {
        const ok = Reflect.deleteProperty(target, prop);
        if (live && ok) access('write', prop);
        return ok;
      },
    });
    variants.set(key, proxy);
    this.views.set(raw, variants);
    this.targets.set(proxy, raw);
    return proxy;
  }

  /** A replacement can change or remove nested fields without touching a live proxy. */
  changes(before: unknown, after: unknown, origin: Origin, prefix: string[] = []): void {
    if (!this.enabled || before === after) return;
    const a = before && typeof before === 'object' ? this.raw(before) as Dict : undefined;
    const b = after && typeof after === 'object' ? this.raw(after) as Dict : undefined;
    if (!a || !b || Array.isArray(a) !== Array.isArray(b)) {
      const { system, scope, path } = origin(prefix);
      this.record('write', scope, path, undefined, system);
    }
    if (a || b) {
      for (const key of new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])) {
        this.changes(a?.[key], b?.[key], origin, [...prefix, key]);
      }
    }
  }
}
