/** Causal edges point from a producer to a consumer. Store identity always includes the owner and the path segments. */
import { parseScript } from '../sandbox/module-transform';
import type { SandboxTraceEntry } from '../sandbox/protocol';
import { IFRAME_EVENTS, MVU_EVENTS, TAVERN_EVENTS, phaseOf } from '../shared/host-events';
import { parsePath, type Json } from '../shared/logic';
import type { DependencyEdge, DependencyGraph, DependencyNode, SourceRef, TraceFile, TraceRecord, TraceRef } from '../shared/pack';
import { parseStateInput, readMessageProtocol } from '../shared/state-ops';
import { parseLooseJson, parseTree } from '../shared/values';
import type { SourceCard } from './card-reader';
import { fieldsFromSchema } from './fields';
import { analyzeScopes, childNodes, type Binding, type Node } from './js-scope';
import { blocksReadBy } from './protocol';
import { currentCache, type CompileCache } from './cache';
import { writeChunks, type TraceBlock } from './trace-store';
import { buildSourceIndex, type IndexedSource } from './source-index';
import { splitDecorators, tokenizeTemplate } from './template-compiler';
import { variableSystems } from './variables';
import { expandEvents } from './xiaobaix';

type Store = { system: string; scope: string; path: string[] };
type EdgeInfo = Omit<DependencyEdge, 'from' | 'to' | 'kind'>;
type Use = 'read' | 'write' | 'condition' | 'display' | 'init';
type Dict = Record<string, any>;
const isObject = (x: unknown): x is Dict => Boolean(x && typeof x === 'object');
const variable = (system: string, scope: string, path: string[]): Store => ({ system, scope, path });
const fieldId = ({ system, scope, path }: Store) => 'field:' + JSON.stringify([system, scope, ...path]);
const phase = (name: string) => phaseOf(name) ?? name;

function relationKey(edge: DependencyEdge) {
  const { from, to, kind, phase, system, scope, source, evidence } = edge;
  return JSON.stringify([from, to, kind, phase, system, scope, source, evidence]);
}

// Resolution of forward references (including previous misses) must be rechecked when the
// directory changes. The cached syntax walk need not depend on unrelated chapters.
type Lookup = ['node' | 'fn' | 'book' | 'button' | 'asset', string, ...string[]];
type Shard = {
  lookups: [Lookup, string[]][];
  nodes: DependencyNode[];
  edges: DependencyEdge[];
  unresolved: NonNullable<DependencyGraph['unresolved']>;
};

class Relations {
  readonly nodes = new Map<string, DependencyNode>();
  readonly edges: DependencyEdge[] = [];
  readonly unresolved: NonNullable<DependencyGraph['unresolved']> = [];
  readonly ids = new Set<string>();
  private readonly observed = new Map<string, DependencyEdge>();
  private capture?: Shard;
  private readonly byId = new Map<string, IndexedSource>();
  occurrence?: (edge: DependencyEdge) => void;
  location?: TraceRef;
  readonly modules = new Map<string, string>();
  readonly lore = new Map<string, IndexedSource[]>();
  readonly functions = new Map<string, string>();
  readonly primary: string;
  constructor(readonly sources: readonly IndexedSource[], card: SourceCard) {
    const { system } = variableSystems(card);
    this.primary = system === 'none' ? 'script' : system;
    for (const ref of sources) {
      this.byId.set(ref.id, ref);
      this.node(ref.id, ref.kind, ref.title, { source: ref.id, system: ref.systems?.[0], scope: ref.scope });
      if (ref.moduleId && (ref.kind === 'script' || ref.kind === 'task')) this.modules.set(ref.moduleId, ref.id);
      if (ref.kind === 'function') this.functions.set(ref.title, ref.id);
      if (ref.kind === 'lore') {
        for (const key of new Set([ref.title, String(ref.activation?.uid), ref.id.slice('lore:'.length)])) {
          const list = this.lore.get(key) ?? [];
          list.push(ref);
          this.lore.set(key, list);
        }
      }
    }
  }
  lookup(search: Lookup): string[] {
    const [kind, key, file, parent] = search;
    const hits: string[] = [];
    if (kind === 'node') {
      if (this.byId.has(key)) hits.push(key);
    } else if (kind === 'fn') {
      const id = this.functions.get(key);
      if (id) hits.push(id);
    } else if (kind === 'book') {
      for (const item of this.lore.get(key) ?? []) if (!file || item.activation?.book === file) hits.push(item.id);
    } else {
      const hit = this.sources.find(item => item.kind === kind && item.title === key && item.file === file &&
        (kind === 'asset' ? item.id !== parent : (item.parent ?? '') === parent));
      if (hit) hits.push(hit.id);
    }
    this.capture?.lookups.push([search, hits]);
    return hits;
  }
  analyze(ref: IndexedSource, cache: CompileCache | undefined, compute: () => void) {
    if (!cache || ref.kind === 'metadata' || ref.encoding) return compute();
    const key = JSON.stringify([ref.id, ref.hash, ref.kind, ref.systems, ref.scope, ref.phase, ref.language, ref.file, ref.path,
      ref.title, ref.parent, ref.overrides, ref.activation, ref.moduleId, ref.enabled]);
    const saved = cache.get<Shard>('dependency', key);
    if (saved && saved.lookups.every(([q, ids]) => JSON.stringify(this.lookup(q)) === JSON.stringify(ids))) {
      for (const node of saved.nodes) this.node(node.id, node.kind, node.label, node);
      for (const edge of saved.edges) this.link(edge.from, edge.to, edge.kind, edge);
      for (const issue of saved.unresolved) this.unresolved.push(issue);
      return;
    }
    const shard: Shard = { lookups: [], nodes: [], edges: [], unresolved: [] };
    const start = this.unresolved.length;
    this.capture = shard;
    try { compute(); } finally { this.capture = undefined; }
    shard.unresolved = this.unresolved.slice(start);
    cache.put('dependency', key, shard);
  }
  node(id: string, kind: string, label: string, extra?: Partial<DependencyNode>) {
    if (!this.nodes.has(id)) this.nodes.set(id, { id, kind, label, ...extra });
    if (this.capture) this.capture.nodes.push({ id, kind, label, ...extra });
    return id;
  }
  link(from: string, to: string, kind: DependencyEdge['kind'], info: EdgeInfo) {
    const edge = { from, to, kind, evidence: 'fact' as const, ...info };
    if (this.location) {
      if (this.occurrence) { this.occurrence({ ...edge, trace: this.location }); return; }
      const key = relationKey(edge);
      const previous = this.observed.get(key);
      if (previous) previous.occurrences!++;
      else {
        edge.occurrences = 1;
        edge.trace = this.location;
        this.observed.set(key, edge);
        this.edges.push(edge);
      }
      return;
    }
    this.capture?.edges.push(edge);
    const id = JSON.stringify(edge);
    if (!this.ids.has(id)) { this.edges.push(edge); this.ids.add(id); }
  }
  missing(source: string, message: string, where?: string, code = 'dynamic-dependency') {
    this.unresolved.push({ source, code, message, where });
  }
  use(source: string, store: Store, kind: Use, info: EdgeInfo = {}) {
    const id = this.node(fieldId(store), 'variable', store.path.join('.') || store.scope, store);
    const write = kind === 'write' || kind === 'init';
    const origin = { ...info, source, system: store.system, scope: store.scope };
    this.link(write ? source : id, write ? id : source, kind, origin);
    if (kind === 'condition' || kind === 'display') this.link(id, source, 'read', origin);
    return id;
  }
  event(name: string) {
    return this.node('event:' + name, name.startsWith('button:') ? 'button' : 'event', name, { system: 'helper', scope: 'event' });
  }
  effect(source: string, scope: string, name: string, info: EdgeInfo) {
    const target = this.node('effect:' + JSON.stringify([scope, name]), 'effect', name, { system: 'host', scope });
    this.link(source, target, 'effect', { source, ...info });
  }
  book(source: string, key: string, kind: 'reference' | 'override' | 'read', info: EdgeInfo, book?: string) {
    const list = this.lookup(['book', key, book ?? '']);
    if (list.length !== 1) this.missing(source, list.length ? '世界书引用不唯一 ' + key : '世界书引用未定位 ' + key, info.detail, 'lore-reference');
    for (const item of list) {
      const read = kind === 'read';
      this.link(read ? item : source, read ? source : item, kind, { source, ...info, ...(list.length > 1 && { evidence: 'inference' }) });
    }
  }
  init(source: string, store: Store, value: unknown) {
    const pending: [Store, unknown][] = [[store, value]];
    while (pending.length) {
      const [at, next] = pending.pop()!;
      if (at.path.length) this.use(source, at, 'init', { phase: 'open' });
      if (isObject(next)) for (const [key, child] of Object.entries(next)) {
        if (key !== '$meta') pending.push([{ ...at, path: [...at.path, key] }, child]);
      }
    }
  }
  result(): DependencyGraph { return { nodes: [...this.nodes.values()], edges: this.edges, unresolved: this.unresolved }; }
}

/** Framework data and its presentation cache stay separate, even when the current values coincide. */
function resolve(store: Store, path = store.path): Store {
  if (['message', 'cache', 'state'].includes(store.scope) && /^(stat_data|display_data|delta_data|schema)$/.test(path[0] ?? '')) {
    return variable('mvu', path[0] === 'stat_data' ? 'state' : path[0]!, path.slice(1));
  }
  return { ...store, path };
}

function nativeStore(scope: string, path: string[]): Store {
  const store = resolve(variable('native', scope, path));
  return store.scope === 'local' || store.scope === 'cache' ? { ...store, scope: 'chat' } : store;
}

function declaration(graph: Relations, ref: IndexedSource) {
  const text = ref.text!;
  const system = ref.systems?.[0] ?? 'native';
  const meta = ref.activation;
  const source = ref.id;
  if (meta?.section === 'schema') {
    for (const field of fieldsFromSchema(parseLooseJson(text) ?? null).fields) {
      const store = variable('xiaobaix', 'state', field.path);
      graph.link(source, graph.node(fieldId(store), 'variable', field.path.join('.'), store), 'reference', { source, detail: field.type });
    }
    return;
  }
  const scope = meta?.scope ?? (system === 'native' ? 'chat' : 'state');
  const root = variable(system, scope, scope === 'script' && ref.moduleId ? [ref.moduleId] : []);
  if (/^\s*<(?:initvar|state|plot-log|UpdateVariables?|VariableUpdate)\b/i.test(text)) {
    const parsed = readMessageProtocol(text);
    if (parsed.init) graph.init(source, root, parsed.init);
    for (const op of parsed.ops) {
      if (op.op === 'move') graph.use(source, { ...root, path: op.from }, 'read');
      if (op.op !== 'set') graph.use(source, { ...root, path: op.path }, 'read');
      graph.use(source, { ...root, path: op.path }, ref.parent?.startsWith('opening:') ? 'init' : 'write', { phase: ref.parent?.startsWith('opening:') ? 'open' : 'commit' });
    }
    for (const error of parsed.errors) graph.missing(source, error.message, error.source, 'variable-parse');
    return;
  }
  if (/<initvar>/i.test(text)) return; // The block itself is indexed separately.
  const tree = parseTree(splitDecorators(text).body)?.value;
  if (!tree) { graph.missing(source, '初始树需要在开场求值', ref.path, 'dynamic-initial'); return; }
  if (meta?.section === 'openings') {
    const key = String(tree.opening ?? tree.id ?? meta.key);
    const owner = 'opening:' + (/^o\d+$/.test(key) ? key : 'o' + (Number(key) + 1));
    if (graph.lookup(['node', owner]).length) graph.link(source, owner, 'init', { phase: 'open', source });
    else graph.missing(source, '开场尚未对应 ' + key, ref.path);
    graph.init(source, root, tree.initial ?? tree.init ?? ('ops' in tree ? {} : tree));
    const parsed = parseStateInput(tree.ops);
    for (const op of parsed.ops) graph.use(source, { ...root, path: op.path }, 'write', { phase: 'open' });
    for (const error of parsed.errors) graph.missing(source, error.message, error.source, 'variable-parse');
  } else graph.init(source, root, system === 'mvu' && Object.keys(tree).length === 1 && tree.stat_data ? tree.stat_data : tree);
}

function rule(graph: Relations, ref: IndexedSource) {
  const source = ref.id;
  const value = parseLooseJson(ref.text!);
  const queue = [{ value, condition: false }];
  const info = { source, phase: ref.kind === 'action' ? 'action' : 'commit' };
  for (const entry of queue) {
    const item = entry.value as Dict;
    if (!isObject(item) || 'literal' in item) continue;
    if (typeof item.call === 'string') {
      const target = graph.lookup(['fn', item.call])[0];
      if (target) graph.link(source, target, 'call', info);
      else graph.missing(source, '缺少函数 ' + item.call, ref.path, 'function');
    }
    for (const key of ['get', 'before', 'prepared', 'path', 'set', 'target']) {
      if (!(key in item)) continue;
      const raw = item[key];
      if (typeof raw !== 'string' && (!Array.isArray(raw) || raw.some(isObject))) { graph.missing(source, '路径包含动态表达式', ref.path); continue; }
      const store = variable('xiaobaix', key === 'before' || key === 'prepared' ? key : 'state', parsePath(raw));
      graph.use(source, store, ['path', 'set', 'target'].includes(key) ? 'write' : entry.condition ? 'condition' : 'read', info);
    }
    for (const [key, child] of Object.entries(item)) if (isObject(child) && key !== 'parameters') queue.push({ value: child as Json, condition: entry.condition || ['when', 'requires', 'test'].includes(key) });
  }
}

function markup(graph: Relations, ref: IndexedSource) {
  const source = ref.id;
  const text = ref.text!;
  const phase = ref.kind === 'opening' ? 'open' : ref.kind === 'frontend' || ref.kind === 'regex' ? 'page' : 'prepare';
  const use = (verb: string, store: Store, detail: string) => {
    const write = !/^(?:get|format)$/i.test(verb);
    const info = { phase, detail };
    if (write && !/^set$/i.test(verb)) graph.use(source, store, 'read', info);
    graph.use(source, store, write ? phase === 'open' ? 'init' : 'write' : 'display', info);
  };
  for (const hit of text.matchAll(/\{\{\s*(xb)?(get|set|add|inc|dec|del|format)(?:(global|chat)?var|_(message|chat|global|script|character|preset)_variable)\s*:{1,2}\s*([^:{}]+?)(?=::|\}\})/gi)) {
    const scope = (hit[3] ?? hit[4] ?? 'chat').toLowerCase();
    const path = parsePath(hit[5]!.trim());
    use(hit[2]!, hit[1] ? variable('xiaobaix', 'state', path) : resolve(variable(hit[4] ? 'helper' : 'native', scope, path)), hit[0]);
  }
  for (const hit of text.matchAll(/\/(xb)?(get|set|add|inc|dec|push|del|flush)(global|chat)?var\s+(?:key=)?(?:"([^"]+)"|'([^']+)'|([^\s"'`|;)]+))/gi)) {
    const path = hit[4] ?? hit[5] ?? hit[6]!;
    if (/\$\{|\{\{/.test(path)) { graph.missing(source, '斜杠指令的字段名需要运行后确定', hit[0]); continue; }
    use(hit[2]!, hit[1] ? variable('xiaobaix', 'state', parsePath(path)) : variable('native', hit[3]?.toLowerCase() ?? 'chat', parsePath(path)), hit[0]);
  }
  if (/<varevent\b/i.test(text)) {
    const events = expandEvents(text);
    for (const issue of events.issues) graph.missing(source, issue.message, String(issue.offset), 'event-condition');
    for (const branch of events.blocks.flat()) {
      if (branch.test) for (const hit of branch.test.matchAll(/__cond\.read\(\s*['"`]([^'"`]+)['"`]/g)) graph.use(source, variable('xiaobaix', 'state', parsePath(hit[1]!)), 'condition', { phase, detail: branch.id });
      if (branch.code) {
        graph.link(source, graph.node('module:e1', 'module', 'e1'), 'call', { source, phase: 'commit', detail: branch.id });
        graph.link(graph.event('message_received'), source, 'event', { source, system: 'xiaobaix', phase: 'commit', detail: branch.id });
        javascript(graph, ref, branch.code, 'commit');
      }
    }
  }
  for (const hit of text.matchAll(/<<taskjs>>([\s\S]*?)<<\/taskjs>>/gi)) javascript(graph, ref, hit[1]!, 'commit');
  if (/<%|^@@/m.test(text)) {
    const { lines, body } = splitDecorators(text);
    for (const line of lines) if (line.name === '@@if') javascript(graph, ref, line.value, phase, true);
    const { tokens, error } = tokenizeTemplate(body);
    if (error) graph.missing(source, error.message, String(error.offset), 'template');
    const code = tokens.map((token) => token.kind === 'code' ? token.value : token.kind === 'output' ? '__display(' + token.value + ');' : '').join('\n');
    if (code.trim()) javascript(graph, ref, code, phase);
  }
}

const literal = (node?: Node): string | undefined => node?.type === 'Literal' && node.value != null ? String(node.value) :
  node?.type === 'TemplateLiteral' && !node.expressions.length ? node.quasis[0].value.cooked : undefined;
const prop = (node: Node): string | undefined => node.computed ? literal(node.property) : node.property?.name;
const nameOf = (node: Node) => node.type === 'Identifier' ? node.name as string : prop(node) ?? '';
const option = (node: Node | undefined, key: string) => literal(node?.properties?.find((item: Node) => item.key?.name === key || item.key?.value === key)?.value);
const eventName = (node?: Node): string | undefined => {
  if (!node) return;
  if (node.type === 'CallExpression' && nameOf(node.callee) === 'getButtonEvent' && literal(node.arguments[0])) return 'button:' + literal(node.arguments[0]);
  if (node.type !== 'MemberExpression') return literal(node);
  const table = node.object.name === 'iframe_events' ? IFRAME_EVENTS : node.object.name === 'tavern_events' ? TAVERN_EVENTS : MVU_EVENTS as Record<string, string>;
  return table[prop(node) ?? ''];
};

function javascript(graph: Relations, ref: IndexedSource, code: string, at: string, condition = false) {
  const source = ref.id;
  let program: Node;
  let scopes: ReturnType<typeof analyzeScopes>;
  try { program = parseScript(code); scopes = analyzeScopes(program); }
  catch (error) { graph.missing(source, (error as Error).message, ref.path, 'js-parse'); return; }
  const aliases = new Map<Binding, Store>();
  const host = (opts?: Node): Store => {
    if (opts?.type === 'Identifier') {
      const decl = scopes.target.get(opts)?.decls[0];
      if (decl?.type === 'VariableDeclarator' && decl.init) opts = decl.init;
    }
    const dynamic = opts && (opts.type !== 'ObjectExpression' || opts.properties.some((item: Node) => item.type === 'SpreadElement' || ((item.key?.name ?? literal(item.key)) === 'type' && literal(item.value) === undefined)));
    if (dynamic) graph.missing(source, '变量作用域需要运行后确定', code.slice(opts!.start, opts!.end));
    const scope = option(opts, 'type') ?? (dynamic ? 'unknown:' + source + ':' + opts!.start : 'chat');
    return variable('helper', scope, scope === 'script' ? [option(opts, 'script_id') ?? ref.moduleId ?? source] : []);
  };
  const origin = (node?: Node): Store | undefined => {
    if (!node) return;
    if (node.type === 'ChainExpression' || node.type === 'AwaitExpression') return origin(node.expression ?? node.argument);
    if (node.type === 'Identifier') {
      const binding = scopes.target.get(node);
      if (binding) return aliases.get(binding);
      if (node.name === 'variables') return variable('ejs', 'cache', []);
      if (node.name === 'state' && ref.kind === 'function') return variable('xiaobaix', 'state', []);
      if (/^(stat_data|display_data|delta_data)$/.test(node.name)) return resolve(variable('mvu', 'message', [node.name]));
      if (node.name === 'localStorage') return variable('script', 'storage', []);
    }
    if (node.type === 'CallExpression') {
      const name = nameOf(node.callee);
      if (name === 'getVariables') return host(node.arguments[0]);
      if (/^get(Current)?MvuData$/.test(name)) return variable('mvu', 'message', []);
      if (/^get(?:Local|Global|Message)?var$/i.test(name) && literal(node.arguments[0])) {
        const path = parsePath(literal(node.arguments[0]));
        const scope = /global/i.test(name) ? 'global' : option(node.arguments[1], 'scope') ?? (/local/i.test(name) ? 'local' : 'cache');
        return nativeStore(scope, path);
      }
    }
    if (node.type === 'MemberExpression') {
      const base = origin(node.object);
      if (base) {
        const name = prop(node);
        if (name === undefined) { graph.missing(source, '动态成员访问', code.slice(node.start, node.end)); return; }
        return resolve(base, [...base.path, name]);
      }
    }
  };
  const bind = (pattern: Node | undefined, store: Store | undefined): void => {
    if (!pattern || !store) return;
    if (pattern.type === 'ObjectPattern') for (const item of pattern.properties) {
      const key = item.key?.name ?? literal(item.key);
      if (key !== undefined) bind(item.value, resolve(store, [...store.path, key]));
    }
    const binding = scopes.target.get(pattern);
    if (binding) aliases.set(binding, store);
  };
  type Frame = { node: Node; parent?: Node; phase: string; condition: boolean; display: boolean };
  const stack: Frame[] = [{ node: program, phase: at, condition, display: ref.kind === 'frontend' }];
  while (stack.length) {
    const frame = stack.pop()!;
    const { node, parent } = frame;
    const info = { source, phase: frame.phase, detail: String(node.start) };
    const read = (store: Store) => graph.use(source, store, frame.condition ? 'condition' : frame.display || store.scope === 'display_data' ? 'display' : 'read', info);
    let handler: string | undefined;
    const call = node.type === 'CallExpression' ? nameOf(node.callee) : '';
    const args = node.arguments as Node[] | undefined;
    if (node.type === 'VariableDeclarator') {
      let base = origin(node.init);
      if (node.id.type === 'Identifier' && node.init?.type === 'ObjectExpression') {
        base = variable('script', source + ':local:' + node.start, [node.id.name]);
        for (const item of node.init.properties) {
          const key = item.key?.name ?? literal(item.key);
          if (key !== undefined) graph.use(source, { ...base, path: [...base.path, key] }, 'init', info);
        }
      }
      bind(node.id, base);
    }
    if (node.type === 'MemberExpression' && !(parent?.type === 'MemberExpression' && parent.object === node) && !(parent?.type === 'CallExpression' && parent.callee === node)) {
      const store = origin(node);
      if (store) {
        const write = (parent?.type === 'AssignmentExpression' && parent.left === node) || parent?.type === 'UpdateExpression' || parent?.operator === 'delete';
        if (!write || parent?.operator !== '=') read(store);
        if (write) graph.use(source, store, 'write', info);
      }
    }
    if (call && args) {
      const first = literal(args[0]);
      const target = graph.lookup(['fn', call])[0];
      if (target && !scopes.target.get(node.callee)) graph.link(source, target, 'call', info);
      if (/^(eventOn|eventOnce|eventMakeFirst|eventMakeLast|eventOnButton|eventEmit|eventEmitAndWait|emit|on)$/.test(call)) {
        const name = call === 'eventOnButton' && first ? 'button:' + first : eventName(args[0]);
        if (name) {
          const emitted = /emit/i.test(call);
          const id = graph.event(name);
          if (!emitted) handler = phase(name);
          graph.link(emitted ? source : id, emitted ? id : source, 'event', { ...info, phase: handler ?? frame.phase, detail: call });
          if (name.startsWith('mag_variable_')) {
            bind(args[1]?.params?.[0], variable('mvu', 'message', []));
            bind(args[1]?.params?.[1], variable('mvu', 'before', []));
          }
        } else graph.missing(source, '事件名运行时确定', code.slice(node.start, node.end));
      } else if (call === 'addEventListener') {
        const selector = literal(node.callee.object?.arguments?.[0])?.replace(/^#/, '');
        const button = selector !== undefined ? graph.lookup(['button', selector, ref.file, ref.parent ?? ''])[0] : undefined;
        graph.link(button ?? graph.event('page:' + (first ?? '*') + ':' + (selector ?? source)), source, 'event', { ...info, detail: first });
      } else if (/^(?:getwi|getWorldInfo|activateWorldInfo|getWorldInfoData)$/i.test(call)) {
        const key = literal(args[1]) ?? (args.length < 2 ? first : undefined);
        if (key) graph.book(source, key, 'reference', info, args.length > 1 ? first : undefined);
        else graph.missing(source, '世界书条目名运行时确定', code.slice(node.start, node.end));
      } else if (/^(?:get|set|inc|dec|del|add|insert)(?:Local|Global|Message)?Var$/i.test(call) || call === 'setMvuVariable') {
        const raw = call === 'setMvuVariable' ? literal(args[1]) ?? first : first;
        if (raw === undefined) graph.missing(source, '变量路径运行时确定', code.slice(node.start, node.end));
        else {
          const path = parsePath(raw);
          const scope = option(args.at(-1), 'scope') ?? (/global/i.test(call) ? 'global' : /local/i.test(call) ? 'local' : 'cache');
          const store = call === 'setMvuVariable' ? variable('mvu', 'state', path) :
            ref.systems?.includes('xiaobaix') && /^(getVar|setVar)$/.test(call) ? variable('xiaobaix', 'state', path) :
            nativeStore(scope, path);
          if (!/^(?:set|del)/i.test(call)) read(store);
          if (!/^get/i.test(call)) graph.use(source, store, 'write', info);
        }
      } else if (/^(?:get|set|unset|update|has)$/.test(call) && node.callee.object?.name === '_') {
        const base = origin(args[0]);
        if (base && literal(args[1]) !== undefined) {
          const store = resolve(base, [...base.path, ...parsePath(literal(args[1]))]);
          if (/^(?:get|has|update)$/.test(call)) read(store);
          if (!/^(?:get|has)$/.test(call)) graph.use(source, store, 'write', info);
        } else if (base) graph.missing(source, '动态路径', code.slice(node.start, node.end));
      } else if (/^(?:updateVariablesWith|insertOrAssignVariables|insertVariables|replaceVariables|deleteVariable)$/.test(call)) {
        const store = host(args[1]);
        if (call === 'updateVariablesWith') bind(args[0]?.params?.[0], store);
        else if (args[0]?.type === 'ObjectExpression') for (const item of args[0].properties) {
          const key = item.key?.name ?? literal(item.key);
          if (key !== undefined) graph.use(source, resolve(store, [...store.path, key]), 'write', info);
        }
        graph.use(source, store, 'write', info);
      } else if (/^(?:get|set|remove)Item$/.test(call) && first && node.callee.object?.name === 'localStorage') {
        graph.use(source, variable('script', 'storage', [first]), call === 'getItem' ? 'read' : 'write', info);
      } else if (/^(?:set|replace|update|create|delete)(?:Worldbook|Lorebook)/i.test(call)) {
        graph.effect(source, 'lore', call, info);
      } else if (/^(?:generate|generateRaw|generateQuietPrompt|fetch|triggerSlash|STscript|injectPrompts|sendMessage|setChatMessages?|createChatMessages)$/.test(call)) graph.effect(source, 'host', call, info);
    }
    const children = childNodes(node);
    for (let index = children.length - 1; index >= 0; index--) {
      const child = children[index]!;
      stack.push({ node: child, parent: node, phase: handler ?? frame.phase, condition: frame.condition || node.test === child ||
        node.type === 'LogicalExpression' || (node.type === 'SwitchStatement' && node.discriminant === child),
        display: frame.display || call === '__display' || (node.type === 'AssignmentExpression' && /^(textContent|innerHTML|innerText)$/.test(prop(node.left) ?? '')) });
    }
  }
}

function observe(graph: Relations, probe: TraceBlock, record: number, previous?: string) {
  if (!probe.continuedAt) previous = undefined;
  for (const [step, item] of probe.trace.entries()) {
    graph.location = { record, event: step };
    const name = item.name ?? item.event;
    const source = graph.modules.get(item.moduleId) ?? graph.node(item.moduleId ? 'module:' + item.moduleId : 'phase:' + probe.phase, item.moduleId ? 'module' : 'phase', item.moduleId || probe.phase);
    const info: EdgeInfo = { source, phase: item.event ? phase(item.event) : probe.phase, caseId: probe.caseId,
      evidence: 'observation', detail: (step + (probe.continuedAt ?? 0)) + ' ' + item.event, system: item.system };
    if (item.event && item.moduleId) graph.link(graph.event(item.event), source, 'event', info);
    if (item.kind === 'read' || item.kind === 'write') {
      const system = item.system ?? (item.scope === 'state' ? graph.primary : item.scope === 'storage' ? 'script' : 'helper');
      const scope = !item.system && item.scope === 'state' && system === 'native' ? 'chat' : item.scope;
      const store = item.system ? variable(system, scope, item.path) : resolve(variable(system, scope, item.path));
      graph.use(source, store, item.kind, info);
      if (item.scope === 'lore' && item.path.length) graph.book(source, item.path[0]!, item.kind === 'read' ? 'read' : 'override', info);
    } else if (item.kind === 'lore') {
      graph.book(source, item.path[0]!, 'override', { ...info, detail: item.path.join('.') });
    } else if (item.kind === 'effect') graph.effect(source, item.scope, name, info);
    else {
      const event = graph.event(item.kind === 'button' ? 'button:' + name : name);
      if (item.kind === 'emit') graph.link(source, event, 'event', info);
      else graph.link(event, source, item.kind === 'button' ? 'call' : 'event', info);
      if (item.kind !== 'register') {
        if (previous && previous !== event) graph.link(previous, event, 'order', info);
        previous = event;
      }
    }
  }
  graph.location = undefined;
  return previous;
}

export interface DependencyOptions { traceFile?: TraceFile; cache?: CompileCache }

/** A raw trace is accepted for callers probing one revision. Multi-opening callers pass case-labelled traces. */
export function buildDependencyGraph(card: SourceCard, sources: readonly SourceRef[] = buildSourceIndex(card),
  traces: Iterable<TraceRecord | SandboxTraceEntry> = [], options: DependencyOptions = {}): DependencyGraph {
  const graph = new Relations(sources, card);
  const cache = options.cache ?? currentCache();
  const ordered = new Map<string, IndexedSource[]>();
  const analyze = (ref: IndexedSource) => {
    const source = ref.id;
    const text = ref.text ?? '';
    if (ref.parent && graph.lookup(['node', ref.parent]).length) {
      graph.link(ref.parent, source, ['frontend', 'button', 'asset'].includes(ref.kind) ? 'display' : 'reference', { source });
    }
    for (const target of ref.overrides ?? []) {
      if (graph.lookup(['node', target]).length) graph.link(source, target, 'override', { source });
      else graph.missing(source, '覆盖目标不存在 ' + target);
    }
    if (ref.kind === 'asset' && ref.parent && !ref.encoding) {
      const file = text.replace(/^embedd?ed:\/\//, '');
      const asset = graph.lookup(['asset', file, ref.file, ref.id])[0];
      if (asset) graph.link(asset, source, 'reference', { source });
    }
    if (ref.kind === 'asset' || ref.kind === 'metadata' || ref.kind === 'order' || ref.encoding) return;
    if (ref.kind === 'lore' && ref.activation) {
      const { constant, keys = [], keys2 = [], automation } = ref.activation;
      for (const key of constant ? [] : [...keys, ...keys2]) {
        const node = graph.node('keyword:' + key, 'keyword', key, { system: 'lore' });
        graph.link(node, source, 'condition', { phase: 'prepare', source, detail: JSON.stringify(ref.activation) });
      }
      if (automation) graph.link(graph.event(automation), source, 'event', { source, phase: 'prepare' });
    }
    if (ref.kind === 'variable') { declaration(graph, ref); if (text.includes('<%')) markup(graph, ref); return; }
    if (ref.kind === 'rule' || ref.kind === 'action') { rule(graph, ref); return; }
    if (ref.kind === 'extension' && !ref.systems?.length && /^\s*[[{]/.test(text)) return;
    if (ref.kind === 'extension' && ref.systems?.includes('xiaobaix') && /^\s*[{[]/.test(text)) return;
    if (ref.kind === 'regex' && source.endsWith('/find')) {
      const target = source.slice(0, -5);
      if (graph.lookup(['node', target]).length) graph.link(source, target, 'condition', { source, phase: ref.activation?.promptOnly ? 'prepare' : 'page', detail: text });
      return;
    }
    if (ref.kind === 'frontend' && ref.parent && ref.title === 'HTML') return;
    if (ref.kind === 'task') {
      const name = ref.activation?.triggerTiming ?? 'after_ai';
      graph.link(graph.event(name), source, 'event', { source, system: 'xiaobaix', detail: JSON.stringify(ref.activation) });
    }
    for (const button of ref.activation?.buttons ?? []) graph.link(graph.event('button:' + button.name), source, 'call', { source, phase: 'button', detail: 'declared' });
    if (ref.language === 'js' || ref.kind === 'script' || ref.kind === 'function') {
      javascript(graph, ref, text, ref.kind === 'frontend' ? 'page' : 'load');
      for (const block of blocksReadBy([text])) graph.link(graph.node('block:' + block, 'block', block, { system: 'script' }), source, 'read', { source, phase: 'commit' });
    }
    if (ref.language === 'css') {
      for (const hit of text.matchAll(/url\(\s*['"]?([^)'"]+)['"]?\s*\)/gi)) {
        const asset = graph.node('url:' + hit[1], 'asset', hit[1]!, { system: 'frontend' });
        graph.link(asset, source, 'display', { phase: 'page', source });
      }
    } else markup(graph, ref);
  };
  const index = () => {
    for (const ref of graph.sources) {
      if (ref.kind === 'lore' || ref.kind === 'preset' || ref.kind === 'script') {
        const group = JSON.stringify([ref.kind, ref.kind === 'preset' ? ref.file : ref.activation?.book, ref.activation?.slot]);
        const list = ordered.get(group) ?? [];
        list.push(ref);
        ordered.set(group, list);
      }
      graph.analyze(ref, cache, () => analyze(ref));
    }
  };
  if (cache) cache.transaction(index);
  else index();
  for (const list of ordered.values()) {
    const rank = (ref: IndexedSource) => ref.activation?.ordinal ?? ref.activation?.order ?? 0;
    list.sort((a, b) => rank(a) - rank(b));
    list.forEach((ref, index) => {
      if (index) graph.link(list[index - 1]!.id, ref.id, 'order', { source: ref.id, phase: ref.kind === 'script' ? 'load' : 'prepare' });
    });
  }
  let records = 0, events = 0, previous: string | undefined, raw = 0;
  for (const item of traces) {
    const block: TraceBlock = 'trace' in item ? item : { caseId: 'trace', phase: 'probe', opening: '', trace: [item], continuedAt: raw++ };
    previous = observe(graph, block, records++, previous);
    events += block.trace.length;
  }
  const result = graph.result();
  if (options.traceFile) {
    if (records !== options.traceFile.records || events !== options.traceFile.events) throw new Error('轨迹声明数与输入不符');
    result.traceFile = options.traceFile;
  } else for (const edge of result.edges) delete edge.trace; // Inline v2 has no external reference target.
  return result;
}

/** Replay only the relation projection, never card code. Recovers every occurrence, including
 * case-specific step, details, module and literal path, in the original event order. */
export function* dependencyOccurrences(card: SourceCard, sources: readonly SourceRef[], rows: Iterable<TraceRecord>,
  edges: Iterable<DependencyEdge>) {
  const graph = new Relations(sources, card);
  const wanted = new Set(Array.from(edges, relationKey));
  const hits: DependencyEdge[] = [];
  graph.occurrence = edge => { if (wanted.has(relationKey(edge))) hits.push(edge); };
  let record = 0, previous: string | undefined;
  for (const row of rows) {
    previous = observe(graph, row, record++, previous);
    for (const edge of hits) yield { edge, opening: row.opening, event: row.trace[edge.trace!.event!]! };
    hits.length = graph.unresolved.length = 0;
  }
}

export function* dependencyChunks(graph: DependencyGraph) {
  let buffer = '{';
  for (const name of ['nodes', 'edges', 'unresolved'] as const) {
    const values = graph[name];
    if (!values) continue;
    buffer += (name === 'nodes' ? '' : ',') + JSON.stringify(name) + ':[';
    for (const [index, value] of values.entries()) {
      buffer += (index ? ',' : '') + JSON.stringify(value);
      if (buffer.length >= 256 * 1024) { yield buffer; buffer = ''; }
    }
    buffer += ']';
  }
  if (graph.traceFile) buffer += ',"traceFile":' + JSON.stringify(graph.traceFile);
  yield buffer + '}\n';
}

export function writeDependencyGraph(file: string, graph: DependencyGraph) {
  return writeChunks(file, dependencyChunks(graph));
}

/** Follow causes and consequences independently; never flood through an unrelated sibling of a shared reader. */
export function traceDependency(graph: DependencyGraph, nodeId: string): DependencyGraph {
  if (!graph.nodes.some((item) => item.id === nodeId)) return { nodes: [], edges: [], unresolved: [{ code: 'unknown-node', where: nodeId, message: '依赖节点不存在 ' + nodeId }] };
  const visited = new Set([nodeId]);
  const links = new Set<DependencyEdge>();
  for (const direction of ['from', 'to'] as const) {
    const by = new Map<string, DependencyEdge[]>();
    for (const edge of graph.edges) {
      const list = by.get(edge[direction]) ?? [];
      list.push(edge);
      by.set(edge[direction], list);
    }
    const pending = new Set([nodeId]);
    for (const id of pending) for (const edge of by.get(id) ?? []) {
      const next = direction === 'from' ? edge.to : edge.from;
      visited.add(next);
      links.add(edge);
      if (edge.kind !== 'order') pending.add(next);
    }
  }
  return { nodes: graph.nodes.filter((item) => visited.has(item.id)), edges: [...links], ...(graph.traceFile && { traceFile: graph.traceFile }),
    unresolved: graph.unresolved?.filter((item) => !item.source || visited.has(item.source)) };
}
