/** Works out where a card keeps its state and what that state starts as. */
import { primaryStore } from '../sandbox/protocol';
import { sameStore, storeRef, storeTree, type ScopedOp, type StoreRef } from '../core/state';
import { isPlainObject, formatPath, parsePath, type Json, type LogicTemplate } from '../shared/logic';
import type { StateStores, StateMapping, FieldRule, StateFile, VariableSystem, RuleRecord, ActionRecord } from '../shared/pack';
import { INITVAR_BLOCK, readMessageProtocol, parseNativeWrites, applyOp } from '../shared/state-ops';
import { mergeTrees, parseTree } from '../shared/values';
import type { SourceCard, SourceEntry } from './card-reader';
import { fieldFromDirective, fieldsFromSample, fieldsFromSchema, mergeFields } from './fields';
import type { VariableMapping } from './js-frontend';
import { compileText, splitDecorators } from './template-compiler';
import { readStateBundles, type StateBundle } from './xiaobaix';

export interface PlanIssue {
  code: string;
  source: { kind: 'lore' | 'opening' | 'extension'; id: string; title: string };
  message: string;
  snippet: string;
}

export interface VariablePlan {
  system: VariableSystem;
  framework: boolean;
  mapping: VariableMapping;
  state: StateFile;
  fields: FieldRule[];
  open: string[];
  strict: boolean;
  rules: RuleRecord[];
  actions: ActionRecord[];
  bundle: StateBundle | null;
  bundles: StateBundle[];
  openings: OpeningPlan[];
  /** Lore entries fully absorbed into the state plan. */
  absorbed: Map<string, string>;
  issues: PlanIssue[];
}

const INIT_TITLE = /\[\s*initvar\s*\]/i;
const NATIVE_INIT_TITLE = /\[InitialVariables\]/;
const FRAMEWORK_SIGNS = /stat_data|<initvar>|<UpdateVariable>|<VariableUpdate>|registerMvuSchema|\bMvu\b|_\.set\(\s*['"]/i;
const XIAOBAIX_SIGNS = /<plot-log\b|\{\{xbgetvar|<varevent\b|\/xb(?:set|get|add|push|del)var\b|<state>\s*\n?\s*\$?[\w\u4e00-\u9fff]/;
const NATIVE_SIGNS = /\{\{(?:set|get|add|inc|dec)(?:global)?var::|\b(?:get|set|inc|dec)(?:Local|Global)?[vV]ar\(|\/(?:set|get|add|flush)(?:global|chat)?var\b/;

/** Keys of the framework tree resolve to the state root, everything else to the local variable drawer. */
export function createMapping(framework: boolean, primary = primaryStore({framework, system: 'native'})): VariableMapping {
  return {
    resolve(key, scope) {
      const path = parsePath(key);
      if (path.length === 0 || !['cache','message','local','chat'].includes(scope)) return null;
      if (!framework) return primary.system === 'native' || scope === 'cache' ? path : null;
      if (path[0] === 'stat_data' && scope !== 'local') return path.slice(1);
      if (path[0] === 'display_data' && scope !== 'local') return null;
      if (path[0] === 'delta_data' || path[0] === 'schema') return null;
      return scope === 'local' || scope === 'chat' ? ['$vars', ...path] : null;
    },
  };
}

const allText = (card: SourceCard): string[] => [
  card.description, card.personality, card.scenario, card.examples, card.system, card.instruction, ...card.greetings, ...card.groupGreetings, card.depthPrompt?.text ?? '',
  ...card.books.flatMap((book) => book.entries.map((entry) => `${entry.title}\n${entry.content}`)), ...card.regexes.map((item) => `${item.find}\n${item.replace}`), ...card.scripts.map((item) => item.content), ...card.prompts.map((item) => item.content),
];

interface MetaHarvest { fields: FieldRule[]; open: string[]; used: boolean }

/** Removes the framework's inline metadata from a tree and turns it into field rules. */
function harvestMeta(node: Json, path: string[], out: MetaHarvest, notes: Record<string, string>, inherited: boolean): Json {
  if (Array.isArray(node)) {
    let items = node;
    let extensible = inherited;
    const head = items[0];
    if (isPlainObject(head) && (head as Record<string, Json>).$arrayMeta === true) {
      out.used = true;
      const meta = (head as Record<string, Json>).$meta;
      extensible = isPlainObject(meta) ? (meta as Record<string, Json>).extensible === true || inherited : inherited;
      items = items.slice(1);
    }
    if (items.includes('$__META_EXTENSIBLE__$')) {
      out.used = true;
      extensible = true;
      items = items.filter((item) => item !== '$__META_EXTENSIBLE__$');
    }
    if (extensible) out.open.push(formatPath(path));
    if (items.length === 2 && typeof items[1] === 'string' && !Array.isArray(items[0]) && !isPlainObject(items[0]) && (typeof items[0] !== 'string' || items[1].length > 6)) {
      notes[formatPath(path)] = items[1];
      return items;
    }
    return items.map((item, index) => harvestMeta(item, [...path, String(index)], out, notes, extensible && inherited));
  }
  if (!isPlainObject(node)) return node;
  const dict = node as Record<string, Json>;
  let open = inherited;
  let recursive = inherited;
  if (isPlainObject(dict.$meta)) {
    out.used = true;
    const meta = dict.$meta as Record<string, Json>;
    recursive = meta.recursiveExtensible === true || (inherited && meta.extensible !== false);
    open = meta.extensible === true || recursive;
    for (const key of Array.isArray(meta.required) ? meta.required : []) out.fields.push({ path: [...path, String(key)], type: 'any', origin: 'meta', note: '必备字段，不能删除' });
  }
  if (open) out.open.push(formatPath(path));
  const next: Record<string, Json> = {};
  for (const [key, value] of Object.entries(dict)) if (key !== '$meta') next[key] = harvestMeta(value, [...path, key], out, notes, recursive);
  return next;
}

function initSource(entry: SourceEntry): string {
  const body = splitDecorators(entry.content).body;
  INITVAR_BLOCK.lastIndex = 0;
  const wrapped = [...body.matchAll(INITVAR_BLOCK)].map((match) => match[2]!.trim());
  return wrapped.length ? wrapped.join('\n') : body.trim();
}

/** `[value, "what it means"]` → value, for the paths known to be written that way. */
export function unwrapPairs(tree: Json, notes: Record<string, string>, path: string[] = []): Json {
  if (Array.isArray(tree)) return notes[formatPath(path)] !== undefined && tree.length === 2 ? tree[0]! : tree.map((item, index) => unwrapPairs(item, notes, [...path, String(index)]));
  return isPlainObject(tree) ? Object.fromEntries(Object.entries(tree as Record<string, Json>).map(([key, item]) => [key, unwrapPairs(item, notes, [...path, key])])) : tree;
}

const unwrapRoot = (tree: Record<string, Json>): Record<string, Json> => (Object.keys(tree).length === 1 && isPlainObject(tree.stat_data) ? (tree.stat_data as Record<string, Json>) : tree);

export function variableSystems(card: SourceCard) {
  const entries = card.books.flatMap((book) => book.entries);
  const inits = entries.filter((entry) => INIT_TITLE.test(entry.title));
  const texts = allText(card);
  const bundles = readStateBundles(card);
  const bundle = bundles.find(v => v.system === 'xiaobaix' && v.scope === 'state') ?? bundles[0] ?? null;
  const framework = inits.length > 0 || bundles.some(b => b.system === 'mvu' && b.scope === 'state') || texts.some((text) => FRAMEWORK_SIGNS.test(text) && (!bundle || /stat_data|<initvar>|registerMvuSchema|\bMvu\b/i.test(text)));
  const xiaobaix = bundles.some(b => b.system === 'xiaobaix') || card.tasks.length > 0 || texts.some((text) => XIAOBAIX_SIGNS.test(text));
  const native = entries.some((entry) => NATIVE_INIT_TITLE.test(entry.title) || /^(?:@@initial_variables)\b/m.test(entry.content)) || texts.some((text) => NATIVE_SIGNS.test(text));
  const system: VariableSystem = framework ? 'mvu' : xiaobaix ? 'xiaobaix' : native ? 'native' : 'none';
  return { entries, inits, bundle, bundles, framework, xiaobaix, native, system };
}

export function planVariables(card: SourceCard): VariablePlan {
  const { entries, inits, bundle, bundles, framework, xiaobaix, system } = variableSystems(card);
  const primary = primaryStore({ framework, system });
  const mapping = createMapping(framework, primary);
  const stores: StateStores = {};
  const mappings: StateMapping[] = [];
  const native = { system: 'native', scope: 'chat' };
  const xb = { system: 'xiaobaix', scope: 'state' };
  const issues: PlanIssue[] = [];
  const absorbed = new Map<string, string>();
  const state: StateFile = { system, framework, stores, mappings,
    initial: storeTree(stores, primary, true),
    locals: sameStore(primary, native) ? {} : storeTree(stores, native, true),
    globals: storeTree(stores, { system: 'native', scope: 'global' }, true), notes: {}, templates: [] };
  const meta: MetaHarvest = { fields: [], open: [], used: false };

  const takeTree = (source: string, origin: PlanIssue['source'], target: Record<string, Json>): boolean => {
    if (!source.trim()) return true;
    if (/<%|\{\{(?!user\}\}|char\}\})/i.test(source)) {
      const compiled = compileText(source, { variables: mapping });
      if (compiled.issues.length) {
        issues.push(...compiled.issues.map((issue) => ({ code: issue.code, source: origin, message: `初始变量是模板，且有无法编译的写法：${issue.message}`, snippet: issue.snippet })));
        return false;
      }
      if (compiled.kind === 'template') { state.templates.push({ source: origin.title, body: compiled.body as LogicTemplate }); return true; }
      return takeTree(compiled.text, origin, target);
    }
    const tree = parseTree(source);
    if (!tree) {
      issues.push({ code: 'init-unparseable', source: origin, message: '初始变量既不是 JSON / JSON5，也不是 YAML 或 TOML', snippet: source });
      return false;
    }
    if (framework && target === state.initial) {
      const value = tree.value;
      const root = isPlainObject(value.stat_data) ? value.stat_data : unwrapRoot(value);
      if (isPlainObject(value.stat_data)) {
        for (const [name, scope] of [['display_data', 'display'], ['delta_data', 'delta']] as const) {
          if (isPlainObject(value[name])) mergeTrees(storeTree(stores, {system:'mvu', scope}, true), value[name] as Record<string, Json>);
        }
        const extra = Object.fromEntries(Object.entries(value).filter(([k]) => !['stat_data','display_data','delta_data'].includes(k)));
        if (Object.keys(extra).length) mergeTrees(storeTree(stores, {system:'helper',scope:'message'}, true), extra);
      }
      mergeTrees(target, harvestMeta(root as Json, [], meta, state.notes, false) as Record<string, Json>);
    } else mergeTrees(target, tree.value);
    return true;
  };

  for (const entry of inits) if (takeTree(initSource(entry), { kind: 'lore', id: entry.id, title: entry.title }, state.initial)) absorbed.set(entry.id, '初始变量');
  for (const entry of entries) {
    const flagged = splitDecorators(entry.content).lines.some((line) => line.name === '@@initial_variables');
    if (!NATIVE_INIT_TITLE.test(entry.title) && !flagged) continue;
    if (takeTree(initSource(entry), { kind: 'lore', id: entry.id, title: entry.title }, storeTree(stores, native, true))) absorbed.set(entry.id, '初始变量');
  }
  const helper = isPlainObject(card.extensions.tavern_helper) ? (card.extensions.tavern_helper as Record<string, unknown>) : isPlainObject(card.extensions.TavernHelper_characterScriptVariables) ? { variables: card.extensions.TavernHelper_characterScriptVariables } : {};
  const locals = card.extensions.__helper_variables ?? helper.variables;
  if (isPlainObject(locals)) mergeTrees(storeTree(stores, native, true), structuredClone(locals) as Record<string, Json>);
  for (const [i, script] of card.scripts.entries()) if (Object.keys(script.data ?? {}).length)
    mergeTrees(storeTree(stores, { system: 'helper', scope: 'script:s' + (i + 1) }, true), structuredClone(script.data));

  const directives: FieldRule[] = [];
  const declared: { fields: FieldRule[]; open: string[] } = { fields: [], open: [] };
  const importStores = (input: unknown, id: string) => {
    if (!isPlainObject(input)) { issues.push({ source: { kind: 'extension', id, title: id }, code: 'stores', message: '变量存储应为体系和作用域对象', snippet: id }); return; }
    for (const [system, scopes] of Object.entries(input)) {
      if (!isPlainObject(scopes)) { issues.push({ source: { kind: 'extension', id, title: id }, code: 'stores', message: '变量体系缺少作用域 ' + system, snippet: system }); continue; }
      for (const [scope, value] of Object.entries(scopes)) {
        if (!isPlainObject(value)) { issues.push({ source: { kind: 'extension', id, title: id }, code: 'stores', message: '作用域需要变量树 ' + JSON.stringify([system,scope]), snippet: scope }); continue; }
        mergeTrees(storeTree(stores, {system,scope}, true), structuredClone(value) as Record<string, Json>);
      }
    }
  };
  if (card.extensions.stores) importStores(card.extensions.stores, 'stores');
  const importMappings = (value: unknown, id: string) => {
    if (value === undefined) return;
    const path = (segments: unknown) => Array.isArray(segments) && segments.length && segments.every(s => typeof s === 'string');
    const list = Array.isArray(value) ? value : [value];
    for (const [index, entry] of list.entries()) {
      if (Array.isArray(value) && isPlainObject(entry) && path(entry.from) && path(entry.to) &&
        (entry.mode === undefined || ['alias','copy','move'].includes(String(entry.mode))) &&
        ['system','scope','fromSystem','fromScope','toSystem','toScope'].every(
          key => entry[key] === undefined || typeof entry[key] === 'string' && entry[key]))
        mappings.push(structuredClone(entry) as unknown as StateMapping);
      else issues.push({ source:{kind:'extension',id,title:id}, code:'state-bundle',
        message:'变量映射需要有效的体系、作用域和字面路径段 mappings[' + index + ']', snippet:JSON.stringify(entry) });
    }
  };
  importMappings(card.extensions.mappings, 'mappings');
  for (const b of bundles) {
    importStores(b.stores, b.name);
    const { system, scope } = b;
    const target = storeTree(stores, b, true);
    mergeTrees(target, structuredClone(b.initial));
    importMappings(b.mappings, b.name);
    const schema = fieldsFromSchema(b.schema);
    declared.fields.push(...schema.fields.map(f => ({ ...f, system, scope })));
    if (sameStore(primary, b)) declared.open.push(...schema.open);
    b.issues.forEach((issue) => issues.push({ code: 'state-bundle', source: { kind: 'extension', id: 'state-bundle', title: b.name }, message: issue.where + '：' + issue.message, snippet: issue.snippet }));
  }
  if (xiaobaix) {
    // Guard tokens written next to keys in the greeting's log blocks are standing rules of the card.
    for (const text of [...card.greetings, ...card.groupGreetings]) {
      for (const match of text.matchAll(/^[ \t]*((?:\$[^\s:]+[ \t]+)+)([^\s:][^:\n]*?)\s*:/gm)) {
        const rule = fieldFromDirective(parsePath(match[2]!.trim()), match[1]!.trim().split(/\s+/));
        if (rule) directives.push({ ...rule, ...xb });
      }
    }
  }
  for (const group of ['actions', 'rules'] as const) {
    const owners = new Map<string, string>();
    for (const b of bundles) for (const member of b[group]) {
      if (owners.has(member.id)) issues.push({ source:{kind:'extension',id:b.name,title:b.name},
        code:'state-bundle', message: group + '.' + member.id + ' 与 ' + owners.get(member.id) + ' 的标识冲突', snippet:member.id });
      owners.set(member.id,b.name);
    }
  }
  const samples = storeFields(stores);
  const openings: OpeningPlan[] = [];
  const context = { state, bundle, bundles };
  const indices = new Set([...card.greetings.keys(), ...bundles.flatMap(b => Object.keys(b.openings).map(Number))]);
  for (const index of indices) {
    const text = card.greetings[index] ?? '';
    const parsed = readMessageProtocol(text);
    if (parsed.declared) harvestMeta(parsed.declared, [], meta, state.notes, false);
    const opening = openingPlan(parsed, context, index, text);
    openings[index] = opening;
    if (opening.stores) samples.push(...storeFields(opening.stores));
    for (const op of opening.ops) if (op.op === 'set' && op.path.length) {
      for (const field of fieldsFromSample({ value: op.value })) samples.push({ ...field, system: op.system ?? primary.system, scope: op.scope ?? primary.scope, path: [...op.path, ...field.path.slice(1)] });
    }
  }
  return {
    system, framework, mapping, state, bundle, bundles, openings, absorbed, issues,
    fields: mergeFields(samples, meta.fields.map(field => ({ ...field, ...primary })), directives, declared.fields), open: [...new Set([...meta.open, ...declared.open])], strict: meta.used || bundles.some(b => sameStore(primary,b) && Boolean(b.schema)),
    rules: bundles.flatMap(b => b.rules), actions: bundles.flatMap(b => b.actions),
  };
}

function storeFields(stores: StateStores): FieldRule[] {
  return Object.entries(stores).flatMap(([system, scopes]) => Object.entries(scopes).flatMap(([scope, tree]) =>
    fieldsFromSample(tree).map(field => ({ ...field, system, scope }))));
}

/** A replacement is scoped to the addresses supplied by that opening. Preserve every unrelated tree. */
export interface OpeningPlan {
  init: Record<string, Json> | null;
  stores?: StateStores;
  storeMode?: 'replace' | 'merge';
  ops: ScopedOp[];
  prose: string;
  errors: string[];
  bundleOps: ScopedOp[];
}

type OpeningContext = Pick<VariablePlan, 'state' | 'bundle'> & Partial<Pick<VariablePlan, 'bundles'>>;

export function openingStores(base: StateStores, opening?: Pick<OpeningPlan, 'stores' | 'storeMode'>): StateStores {
  const result = structuredClone(base);
  for (const [system, scopes] of Object.entries(opening?.stores ?? {})) for (const [scope, values] of Object.entries(scopes)) {
    const tree = storeTree(result, { system, scope }, true);
    if (opening?.storeMode === 'replace') applyOp(tree, { op: 'set', path: [], value: structuredClone(values) });
    else mergeTrees(tree, structuredClone(values));
  }
  return result;
}

function openingPlan(parsed: ReturnType<typeof readMessageProtocol>, plan?: OpeningContext, index = 0, text = ''): OpeningPlan {
  const primary = plan && primaryStore(plan.state);
  const bundleOps: ScopedOp[] = [];
  const errors = parsed.errors.map((error) => error.message + '：' + error.source);
  const stores: StateStores = {};
  let storeMode: OpeningPlan['storeMode'] = 'merge';
  let init = parsed.init;
  const declare = (where: StoreRef, value: Record<string, Json>, replace: boolean) => {
    const target = storeTree(stores, where, true);
    if (replace) {
      storeMode = 'replace';
      applyOp(target, { op: 'set', path: [], value: structuredClone(value) });
    } else {
      if (!Object.keys(target).length && plan?.state.stores) mergeTrees(target, structuredClone(storeTree(plan.state.stores, where)));
      mergeTrees(target, structuredClone(value));
    }
    if (primary && sameStore(primary, where)) init = target;
  };
  for (const b of plan?.bundles ?? (plan?.bundle ? [plan.bundle] : [])) {
    const initial = b.openings[index];
    if (!initial) continue;
    const replace = b.storeModes[index] === 'replace';
    const clean = harvestMeta(initial, [], { fields: [], open: [], used: false }, {}, false);
    declare(b, clean as Record<string, Json>, replace);
    for (const [system, scopes] of Object.entries(b.openingStores[index] ?? {})) for (const [scope, tree] of Object.entries(scopes))
      declare({ system, scope }, tree, replace);
    for (const op of b.openingOps[index] ?? []) bundleOps.push({ ...structuredClone(op), ...storeRef(op,b) });
  }
  if (primary && parsed.init) declare(primary, parsed.init, true);
  const ops: ScopedOp[] = [...parsed.ops];
  if (plan?.state.stores && primary) {
    // readMessageProtocol emits calls/patches, then XB blocks, then chat macros in that order.
    const visible = text.replace(/<(think|thinking|reasoning|analysis|thought)>[\s\S]*?<\/\1>/gi, block => ' '.repeat(block.length));
    const native = parseNativeWrites(visible.replace(INITVAR_BLOCK, ''));
    const chatOffset = ops.length - native.ops.length;
    const xbCount = parsed.dialects.has('plot-log') || parsed.dialects.has('state')
      ? readMessageProtocol(visible.replace(/<(plot-log|state)\b[^>]*>[\s\S]*?<\/\1>/gi, '')).ops.length : ops.length;
    for (let i = 0; i < ops.length; i++) {
      const where = i >= chatOffset ? { system: 'native', scope: 'chat' } :
        i >= xbCount - native.ops.length ? { system: 'xiaobaix', scope: 'state' } : primary;
      ops[i] = { ...ops[i]!, ...where };
    }
    for (const op of native.globals) ops.push({ ...op, system: 'native', scope: 'global' });
  }
  return { init, ...(Object.keys(stores).length && { stores, storeMode }), ops: [...bundleOps, ...ops], bundleOps, prose: parsed.text, errors };
}

export function readOpening(text: string, plan?: OpeningContext, index = 0): OpeningPlan {
  return openingPlan(readMessageProtocol(text), plan, index, text);
}
