/** One definition language for card overlays, isolated trials and story revisions. */
import { parseFragment } from 'parse5';
import { createHash } from 'node:crypto';
import { fromJSONSchema, z } from 'zod';
import { FieldIndex, sameStore, storeRef } from '../core/state';
import { canonicalAddress, migrateState } from '../core/effective-pack';
import { parseScript } from '../sandbox/module-transform';
import { phaseOf, type Phase } from '../shared/host-events';
import { formatPath, inspect, isForbiddenKey, isPlainObject, parsePath, readPath, type Json, type LogicNode } from '../shared/logic';
import type {
  ActionRecord, CardMechanism, EvolutionIssue, FieldRule, IncrementalContext, MechanismDefinition,
  ProgramRecord, RuleRecord, ScriptDefinition,
} from '../shared/pack';
import { type StateAddress, type StateMapping } from '../shared/pack';
import { equalJson } from '../shared/values';
import { fieldsFromSample, fieldKey } from './fields';
import type { FrontendOptions, SymbolBinding } from './js-frontend';
import { analyzeScopes, childNodes, type Node } from './js-scope';
import { partitionScript, sliceScript } from './slice';
import { compileExpression } from './template-compiler';
import { createMapping } from './variables';

const id = z.string().refine(v => !!v.trim(), '缺少非空标识或内容');
const strings = z.array(z.string());
const segment = z.string().refine(v => !isForbiddenKey(v), '无效的字段名');
const path = z.array(segment).nonempty();
const json = z.json();
const tree = z.record(z.string(), json);
const phase = z.enum(['open', 'prepare', 'commit', 'button']);
const stores = z.record(segment, z.record(segment, tree));
const address = { system: id.optional(), scope: id.optional() };
const member = { memberId: id.optional() };
const capability = z.strictObject({
  kind: z.enum(['mechanism','action','function','program','rule','task','schedule','belief','view','field','mapping','binding','initial','source']),
  id, title: z.string().optional(), description: z.string().optional(), mechanismId: id.optional(), revisionId: id.optional(),
  address: z.strictObject({ system: id, scope: id, path: z.array(segment) }).optional(),
  openings: strings.optional(), scenes: strings.optional(), triggers: strings.optional(), conditions: strings.optional(),
  objects: strings.optional(), relations: strings.optional(), effects: strings.optional(), perspectives: strings.optional(),
  parameters: json.optional(), result: json.optional(), invoke: z.strictObject({ via: id, target: id }).optional(),
  destinations: strings.optional(), sourceIds: strings.optional(),
});
const field = z.strictObject({
  ...address,
  path, type: z.enum(['number', 'integer', 'string', 'boolean', 'array', 'object', 'any']),
  min: z.number().nullish(), max: z.number().nullish(), step: z.number().nullish(), values: z.array(json).optional(),
  nullable: z.boolean().optional(), readonly: z.boolean().optional(), note: z.string().optional(),
  origin: z.enum(['schema', 'guide', 'meta', 'directive', 'inferred']).default('directive'),
});
const why = z.string().optional();
const migration = z.discriminatedUnion('op', [
  z.strictObject({ ...address, op: z.literal('set'), path: z.array(segment), value: json, why }),
  z.strictObject({ ...address, op: z.literal('inc'), path, value: z.number(), why }),
  z.strictObject({ ...address, op: z.literal('insert'), path, key: z.union([segment, z.number(), z.null()]), value: json, why }),
  z.strictObject({ ...address, op: z.literal('remove'), path, why }),
  z.strictObject({ ...address, op: z.literal('pull'), path, value: json, why }),
  z.strictObject({ ...address, op: z.literal('move'), path, from: path, why }),
]);
const set = z.record(id, id).optional();
const action = z.strictObject({
  ...member, ...address,
  id, title: id, description: z.string().optional(), params: z.record(z.string(), z.string()).optional(),
  parameters: json.optional(), result: json.optional(), set,
  requires: z.array(z.strictObject({ test: id, message: z.string() })).optional(),
});
const rule = z.strictObject({
  ...member, ...address,
  id: id.optional(), title: id, kind: z.enum(['derive', 'correct', 'constraint', 'trigger']), phase: phase.optional(),
  when: id.optional(), set, message: z.string().optional(),
});
const script = z.strictObject({
  ...member,
  id, title: z.string().optional(), code: id, phases: z.array(phase).optional(), events: strings.optional(),
  buttons: strings.optional(), schema: z.boolean().optional(),
});
const task = z.strictObject({
  ...member, mechanismId: id.optional(), action: id.optional(),
  id, title: id, program: id, phases: z.array(phase), note: z.string(), perspective: z.string().optional(),
  parameters: json.optional(), result: json.optional(),
});
const view = z.strictObject({
  ...member,
  id, title: id, paths: strings.optional(), actions: strings.optional(), html: z.string().optional(), file: id.optional(),
  needs: strings.optional(), data: json.optional(), mechanismId: id.optional(), revisionId: id.optional(),
});
const deps = z.strictObject({ reads: strings, writes: strings, versions: z.record(z.string(), z.string()).optional() });
const schedule = z.strictObject({
  key: id, due: z.number(), action: id.optional(), event: id.optional(), params: json.optional(), when: json.optional(),
  perspective: z.string().optional(), revisionId: id.optional(), deps: deps.optional(), payload: json.optional(),
});
const belief = z.strictObject({
  character: id, kind: z.enum(['fact', 'hearsay', 'inference', 'false_belief']), text: id, source: z.string().optional(),
  learnedAt: z.number().optional(), via: strings.optional(), memId: z.number().int().optional(), supersedes: z.number().int().optional(),
});
const issueSchema = z.object({
  message: z.string(), code: z.string().optional(), where: z.string().optional(), source: z.string().optional(),
  line: z.number().optional(), column: z.number().optional(), revisionId: z.string().optional(), resume: z.string().optional(),
});
export const behaviorSchema = z.strictObject({
  id, title: z.string().optional(), sources: strings.optional(), opening: id.optional(), before: tree.optional(),
  action: id.optional(), params: json.optional(), phase: phase.optional(), event: id.optional(), perspective: z.string().optional(),
  variant: json.optional(), expected: json.optional(), unchanged: strings.optional(), changed: strings.optional(),
  seed: z.union([z.string(), z.number()]).optional(), now: z.number().optional(),
  steps: z.array(z.strictObject({ phase: id, action: id.optional(), event: id.optional(), params: json.optional(),
    perspective: id.optional(), worldTime: z.number().optional(), opId: id.optional() })).optional(),
  prediction: z.string().optional(), result: z.strictObject({
    status: z.enum(['equal', 'different', 'source_error', 'target_error', 'both_error', 'uncovered']),
    baseline: json.optional(), actual: json.optional(), errors: z.array(issueSchema).optional(),
  }).optional(),
});
const definitionSchema = z.strictObject({
  id, title: z.string().optional(), description: z.string().optional(), sources: strings.optional(), dependsOn: strings.optional(),
  initial: tree.optional(), stores: stores.optional(), bindings: z.record(id, id).optional(), capabilities: z.array(capability).optional(), fields: z.array(field).optional(),
  mappings: z.array(z.strictObject({ from: path, to: path, mode: z.enum(['alias', 'copy', 'move']).optional(),
    ...address, fromSystem: id.optional(), fromScope: id.optional(), toSystem: id.optional(), toScope: id.optional(), source: z.string().optional() })).optional(),
  migrate: z.array(migration).optional(), actions: z.array(action).optional(), rules: z.array(rule).optional(),
  functions: z.record(id, id).optional(), scripts: z.array(script).optional(), tasks: z.array(task).optional(),
  views: z.array(view).optional(), cases: z.array(behaviorSchema).optional(), schedules: z.array(schedule).optional(),
  beliefs: z.array(belief).optional(),
});

export class MechanismCompileError extends Error {
  readonly issue: EvolutionIssue;
  constructor(readonly issues: EvolutionIssue[]) {
    super(issues.map(v => v.where + ' · ' + v.message).join('\n'));
    this.name = 'MechanismCompileError';
    this.issue = issues[0]!;
    const { message: _message, ...location } = this.issue;
    Object.assign(this, location);
  }
}

export interface MechanismContext extends IncrementalContext {
  /** The full-card compiler can also supply its original host mapping and template bindings. */
  frontend?: FrontendOptions;
  fields?: FieldRule[];
  primary?: Pick<StateAddress, 'system' | 'scope'>;
  resources?: Iterable<string>;
  files?: Iterable<string>;
  actions?: Pick<ActionRecord, 'id' | 'title' | 'memberId' | 'mechanismId'>[];
  programs?: Pick<ProgramRecord, 'id' | 'memberId' | 'mechanismId'>[];
}

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const describe = (e: unknown) => e instanceof Error ? e.message : String(e);
function program(item: ScriptDefinition, owner: string, original = item.code): CardMechanism['programs'][number] {
  // Analyze the registrations but retain the entire module, including dynamic listeners.
  const analysis = sliceScript(item.code, { keepEvent: () => true });
  const events = [...new Set([...(item.events ?? []), ...analysis.events.map(v => v.name)])];
  const buttons = [...new Set([...(item.buttons ?? []), ...events.filter(v => v.startsWith('button:')).map(v => v.slice(7))])];
  const phases = new Set<Phase>(item.phases);
  if (!item.phases?.length) {
    for (const name of events) {
      const target = phaseOf(name);
      if (target && target !== 'page') phases.add(target);
    }
    if (!phases.size && !buttons.length) phases.add('commit');
  }
  if (buttons.length) phases.add('button');
  const bytes = Buffer.byteLength(item.code);
  return {
    id: item.id, title: item.title ?? item.id, mechanismId: owner, memberId: item.memberId ?? item.id, code: item.code,
    file: 'rules/modules/' + sha(JSON.stringify([owner, item.id])) + '.js', phases: [...phases], events, buttons,
    provides: analysis.provides, uses: analysis.hosts, schema: item.schema ?? false, silentPage: false, bytes,
    source: { script: item.id, bytes: Buffer.byteLength(original), sha: sha(original) }, verified: { runs: 0, equal: false, sliced: false },
  };
}

/** The revision panel has a private PT bridge. Read actual attribute and call
 * sites rather than searching through examples, comments or unrelated strings. */
function panelUsage(html: string) {
  const paths = new Set<string>(), actions = new Set<string>(), hosts = new Set<string>();
  const queue = [...parseFragment(html).childNodes];
  while (queue.length) {
    const node = queue.pop()!;
    if (!('tagName' in node)) continue;
    for (const a of node.attrs) if (a.name === 'data-pt-path') paths.add(a.value);
    if (node.tagName !== 'script') { queue.push(...node.childNodes); continue; }
    const type = node.attrs.find(a => a.name === 'type')?.value;
    if (type && type !== 'module' && !/(?:java|ecma)script/i.test(type)) continue;
    const code = node.childNodes.map(n => 'value' in n ? n.value : '').join('');
    const ast = parseScript(code);
    const info = analyzeScopes(ast);
    for (const name of info.globals) if (/^(?:eventOn|eventOnce|eventOnButton|getButtonEvent|Mvu|TavernHelper|SillyTavern|getVariables|replaceVariables|updateVariablesWith|insertOrAssignVariables|triggerSlash)$/.test(name)) hosts.add(name);
    const stack: Node[] = [ast];
    while (stack.length) {
      const part = stack.pop()!;
      stack.push(...childNodes(part));
      if (part.type !== 'CallExpression' || part.callee.type !== 'MemberExpression') continue;
      const call = part.callee;
      const base = call.object;
      if ((call.computed ? call.property.value : call.property.name) !== 'check') continue;
      const pt = base.type === 'Identifier' ? base.name === 'PT' && info.target.get(base) === null :
        base.type === 'MemberExpression' && ['window','globalThis'].includes(base.object.name) && base.property.name === 'PT' &&
        info.target.get(base.object) === null;
      if (pt && typeof part.arguments[0]?.value === 'string') actions.add(part.arguments[0].value);
    }
  }
  return { paths, actions, hosts };
}

/** Direct calls use the very same sandbox host as calls compiled from a state bundle. */
export function functionSymbols(names: Iterable<string>): Record<string, SymbolBinding> {
  return Object.fromEntries([...names].map(name => [name, { kind: 'logic', node: {
    fn: [[{ '...': 'args' }], { host: ['program', name, { spread: { local: 'args' } }] }],
  } }]));
}

function checkInitial(rule: FieldRule, initial: Record<string, Json>, error: (msg: string) => void) {
  if (rule.min != null && rule.max != null && rule.min > rule.max) error('字段下限高于上限');
  if (rule.origin === 'inferred') return;
  const queue: [unknown, number][] = [[initial, 0]];
  while (queue.length) {
    const [value, index] = queue.pop()!;
    if (index < rule.path.length) {
      const key = rule.path[index]!;
      if (key === '*' && value && typeof value === 'object') {
        for (const v of Object.values(value)) queue.push([v, index + 1]);
      } else queue.push([readPath(value, [key]), index + 1]);
      continue;
    }
    if (value === undefined || (value === null && rule.nullable)) continue;
    const valid = rule.type === 'any' || (rule.type === 'integer' ? Number.isInteger(value)
      : rule.type === 'object' ? isPlainObject(value) : rule.type === 'array' ? Array.isArray(value) : typeof value === rule.type);
    if (!valid) error('初始值需要 ' + rule.type);
    if (typeof value === 'number' && (value < (rule.min ?? -Infinity) || value > (rule.max ?? Infinity))) error('初始值超出字段范围');
    if (rule.values?.length && !rule.values.some(v => equalJson(v, value))) error('初始值不在可选值中');
  }
}

export async function compileMechanism(input: MechanismDefinition, context: MechanismContext = {}): Promise<CardMechanism> {
  try {
    return compileDefinition(input, context);
  } catch (error) {
    if (error instanceof MechanismCompileError) throw error;
    throw new MechanismCompileError([{ code: context.signal?.aborted ? 'cancelled' : 'definition',
      message: describe(error), where: 'definition', resume: 'definition', source: input?.sources?.[0] }]);
  }
}

function compileDefinition(input: MechanismDefinition, context: MechanismContext): CardMechanism {
  const issues: EvolutionIssue[] = [];
  const source = Array.isArray(input?.sources) ? input.sources[0] : undefined;
  const ref = source ? context.sources?.find(v => v.id === source) : undefined;
  const fail = (where: string, message: string, code = 'definition', loc?: { line: number; column: number }) => {
    issues.push({ code, message, where, resume: where, ...(source && { source }),
      line: loc?.line ?? ref?.line ?? 1, column: loc?.column ?? ref?.column ?? 1 });
  };
  const step = (where: string) => {
    if (context.signal?.aborted) {
      fail(where, '编译已中止', 'cancelled');
      throw new MechanismCompileError(issues);
    }
    context.onProgress?.({ phase: 'compile', detail: where, checkpoint: { mechanism: input?.id ?? '', resume: where } });
  };
  step('definition');
  const parsed = definitionSchema.safeParse(input);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) fail(issue.path.join('.') || 'definition', issue.message);
    throw new MechanismCompileError(issues);
  }
  const def = parsed.data;
  const { actions = [], rules = [], scripts = [], functions = {}, ...rest } = def;
  const previous = context.mechanisms ?? [];
  const reads = new Set<string>(), writes = new Set<string>();
  const unique = (list: string[], where: string) => {
    const seen = new Set<string>();
    list.forEach((name, i) => {
      if (seen.has(name)) fail(where + '[' + i + ']', '重复的标识 ' + name, 'duplicate');
      seen.add(name);
    });
  };
  const capture = <T>(where: string, work: () => T, code = 'definition'): T | undefined => {
    try { return work(); } catch (e) {
      const loc = (e as { loc?: { line: number; column: number } }).loc;
      fail(where, describe(e), code, loc && { line: loc.line, column: loc.column + 1 });
    }
  };
  step('fields');
  const primary = context.primary ?? { system: '', scope: '' };
  type Location = { path: string[]; system?: string; scope?: string };
  const addressOf = (v: Location): StateAddress => ({ ...storeRef(v, primary), path: v.path });
  const keyOf = (v: Location) => fieldKey(addressOf(v));
  const dependency = (v: Location) => v.system || v.scope ? keyOf(v) : formatPath(v.path);
  const fields: FieldRule[] = [...(def.fields ?? [])];
  const own = new Set(fields.map(keyOf));
  unique(fields.map(keyOf), 'fields');
  const baseFields = [...(context.schema ?? context.fields ?? []), ...previous.flatMap(m => m.fields ?? [])];
  const inherited = new Set(baseFields.map(keyOf));
  const infer = (tree: Record<string, Json>, system?: string, scope?: string) => {
    for (const field of fieldsFromSample(tree)) {
      const inferred = system ? { ...field, system, scope } : field;
      const key = keyOf(inferred);
      writes.add(dependency(inferred));
      if (!own.has(key) && !inherited.has(key)) { fields.push(inferred); own.add(key); }
    }
  };
  infer(def.initial ?? {});
  for (const [system, scopes] of Object.entries(def.stores ?? {}))
    for (const [scope, tree] of Object.entries(scopes)) infer(tree, system, scope);
  const initialOf = (v: Location) => {
    const { system, scope } = addressOf(v);
    return def.stores?.[system]?.[scope] ?? (system === primary.system && scope === primary.scope ? def.initial : undefined);
  };
  fields.forEach((v, i) => checkInitial(v, initialOf(v) ?? {}, reason => fail('fields[' + i + ']', dependency(v) + ' · ' + reason, 'field')));
  for (const v of baseFields) {
    const tree = initialOf(v);
    if (!tree || !v.path.length || (v.path[0] !== '*' && !Object.hasOwn(tree, v.path[0]!))) continue;
    checkInitial(v, tree, reason => fail('initial.' + dependency(v), reason, 'field'));
  }
  const end = (m: StateMapping, side: 'from' | 'to') => ({
    path: m[side], system: m[side === 'from' ? 'fromSystem' : 'toSystem'] ?? m.system,
    scope: m[side === 'from' ? 'fromScope' : 'toScope'] ?? m.scope,
  });
  const inheritedMappings = [...(context.mappings ?? []), ...previous.flatMap(m => m.mappings ?? [])];
  const mappings = new Map(inheritedMappings.map(m => [keyOf(end(m, 'from')), m]));
  unique((def.mappings ?? []).map(m => keyOf(end(m, 'from'))), 'mappings');
  for (const m of def.mappings ?? []) {
    const from = end(m, 'from'), to = end(m, 'to');
    mappings.set(keyOf(from), m);
    reads.add(dependency(from));
    writes.add(dependency(to));
    if (!m.mode || m.mode === 'alias') { reads.add(dependency(to)); writes.add(dependency(from)); }
    if (m.mode === 'move') writes.add(dependency(from));
  }
  const links = [...mappings.values()];
  for (const [i, m] of (def.mappings ?? []).entries()) {
    capture('mappings[' + i + ']', () => canonicalAddress(addressOf(end(m, 'from')), links, primary), 'mapping');
  }
  for (const [i, op] of (def.migrate ?? []).entries()) {
    if (!op.path.length && op.op === 'set' && !isPlainObject(op.value)) fail('migrate[' + i + ']', '根状态必须是对象');
    if (op.op === 'move') {
      const from = dependency({ ...op, path: op.from });
      reads.add(from);
      writes.add(from);
    }
    if (op.op !== 'set') reads.add(dependency(op));
    writes.add(dependency(op));
  }

  step('functions');
  for (const [name, code] of Object.entries(functions)) {
    const where = 'functions.' + name;
    const expression = code.replace(/;\s*$/, '');
    const ast = capture(where, () => parseScript('(' + expression + '\n)'), 'syntax');
    if (ast && !['FunctionExpression', 'ArrowFunctionExpression'].includes(ast.body[0]?.expression?.type)) {
      fail(where, '函数源码应为函数表达式', 'function');
    }
    functions[name] = expression;
  }
  const available = new Set([...Object.keys(context.functions ?? {}), ...previous.flatMap(m => Object.keys(m.functions)), ...Object.keys(functions)]);
  const frontend: FrontendOptions = {
    variables: createMapping(false), ...context.frontend,
    symbols: {
      ...functionSymbols(available), ...context.frontend?.symbols,
      state: { kind: 'logic', node: { path: [] } }, before: { kind: 'logic', node: { ctx: 'before' } },
      prepared: { kind: 'logic', node: { ctx: 'prepared' } }, program: { kind: 'logic', node: { hostref: 'program' } },
    }, locals: ['params'],
  };
  const analyze = (node: LogicNode, where: string) => {
    const usage = capture(where, () => inspect(node), 'logic');
    if (usage) {
      for (const p of usage.paths) reads.add(formatPath(p));
      for (const name of usage.derived) reads.add('symbol:' + name);
      if (usage.host.has('program')) {
        const queue = [node];
        while (queue.length) {
          const part = queue.pop()!;
          if (!part || typeof part !== 'object') continue;
          if (!Array.isArray(part)) {
            if ('quote' in part) continue;
            const call = Array.isArray(part.apply) ? part.apply : [];
            const name = Array.isArray(part.host) && part.host[0] === 'program' ? part.host[1]
              : isPlainObject(call[0]) && call[0].hostref === 'program' && Array.isArray(call[1]) ? call[1][0] : undefined;
            if (typeof name === 'string') {
              reads.add('function:' + name);
              if (!available.has(name)) fail(where, '函数没有源码 ' + name, 'reference');
            }
          }
          for (const child of Object.values(part)) queue.push(child);
        }
      }
    }
    return node;
  };
  const compile = (js: string, where: string): LogicNode => {
    const outcome = capture(where, () => compileExpression(js, frontend), 'expression');
    if (!outcome) return null;
    for (const issue of outcome.issues) fail(where, issue.message, issue.code, issue);
    return analyze(outcome.node, where);
  };
  const effects = (set: Record<string, string> | undefined, where: string) => Object.entries(set ?? {}).map(([key, js]) => {
    const path = parsePath(key);
    const at = where + '.set[' + JSON.stringify(key) + ']';
    if (!path.length || path.some(isForbiddenKey)) fail(at, '无效的赋值路径', 'path');
    writes.add(formatPath(path));
    return { path, value: compile(js, at) };
  });
  const schema = (value: Json | undefined, where: string) => {
    if (value === undefined) return;
    if (!isPlainObject(value)) { fail(where, '需要 JSON Schema 对象', 'schema'); return; }
    capture(where, () => fromJSONSchema(value), 'schema');
  };
  // A callable name is public. Never silently capture another mechanism's binding.
  type Member = { id: string; mechanismId?: string; memberId?: string };
  const checkMembers = (kind: string, members: Member[], existing: Member[]) => {
    const byId = new Map(existing.map(v => [v.id, v]));
    const byMember = new Map(existing.filter(v => v.mechanismId === def.id).map(v => [v.memberId ?? v.id, v]));
    unique(members.map(m => m.memberId ?? m.id), kind + '.memberId');
    for (const m of members) {
      const was = byId.get(m.id);
      const stable = byMember.get(m.memberId ?? m.id);
      if (was && (was.mechanismId !== def.id || (was.memberId ?? was.id) !== (m.memberId ?? m.id))) {
        fail(kind + '.' + m.id, '标识 ' + m.id + ' 已由 ' + (was.mechanismId ?? '原卡') + ' 使用', 'conflict');
      } else if (stable && stable.id !== m.id) {
        fail(kind + '.' + m.id, '成员 ' + m.memberId + ' 已绑定 ' + stable.id, 'conflict');
      }
    }
  };
  const prior = (kind: 'actions' | 'rules' | 'tasks' | 'views' | 'programs'): Member[] =>
    [...(context[kind] ?? []).filter(v => !(input[kind === 'programs' ? 'scripts' : kind] as unknown[] | undefined)?.includes(v)), ...previous.flatMap(m => (m[kind] ?? []).map(v => ({ ...v, mechanismId: m.id })))];
  const location = ({ system, scope }: { system?: string; scope?: string }) =>
    ({ ...(system && { system }), ...(scope && { scope }) });
  unique(actions.map(a => a.id), 'actions');
  const compiledActions: ActionRecord[] = actions.map(a => {
    const where = 'actions.' + a.id;
    step(where);
    schema(a.parameters, where + '.parameters');
    schema(a.result, where + '.result');
    return {
      id: a.id, memberId: a.memberId ?? a.id, ...location(a), title: a.title, description: a.description ?? '', mechanismId: def.id,
      parameters: a.parameters ?? { type: 'object', properties: Object.fromEntries(Object.entries(a.params ?? {}).map(([k, description]) => [k, { description }])) },
      ...(a.result !== undefined && { result: a.result }),
      requires: (a.requires ?? []).map((r, i) => ({ test: compile(r.test, where + '.requires[' + i + '].test'), message: r.message })),
      effects: effects(a.set, where),
    };
  });
  checkMembers('actions', compiledActions, prior('actions'));
  const taken = new Set([...prior('rules').map(v => v.id), ...rules.flatMap(v => v.id ? [v.id] : [])]);
  const anonymous = (rule: typeof rules[number]) => {
    const base = def.id + '/rule/' + (rule.memberId ?? sha(JSON.stringify(rule)));
    let name = base;
    if (!rule.memberId) {
      let occurrence = 1;
      while (taken.has(name)) name = base + '/' + ++occurrence;
    }
    taken.add(name);
    return name;
  };
  const compiledRules: RuleRecord[] = rules.map((r, i) => {
    const where = 'rules[' + i + ']';
    step(where);
    const id = r.id ?? anonymous(r);
    return {
      id, memberId: r.memberId ?? id, mechanismId: def.id, ...location(r), kind: r.kind, title: r.title, phase: r.phase ?? 'commit',
      when: r.when === undefined ? null : compile(r.when, where + '.when'), effects: effects(r.set, where),
      ...(r.message !== undefined && { message: r.message }),
    };
  });
  unique(compiledRules.map(r => r.id), 'rules');
  checkMembers('rules', compiledRules, prior('rules'));
  unique(scripts.map(s => s.id), 'scripts');
  const programs: CardMechanism['programs'] = [];
  for (const s of scripts) {
    const where = 'scripts.' + s.id;
    step(where);
    const split = capture(where + '.code', () => partitionScript(s.code, false, false), 'syntax');
    if (!split) continue;
    if (split.pageCode) {
      const html = '<script type="module">' + split.pageCode.replace(/<\/script/gi, '<\\/script') + '</script>';
      const usage = capture(where + '.code', () => panelUsage(html), 'syntax');
      const id = def.id + '/panel/' + (s.memberId ?? s.id);
      (def.views ??= []).push({ id, title: s.title ?? s.id, html, paths: [...(usage?.paths ?? [])], actions: [...(usage?.actions ?? [])] });
      rest.views = def.views;
      if (!split.fragments.some(f => f.layer !== 'page')) continue;
    }
    const result = capture(where + '.code', () => program({ ...s, code:split.ruleCode }, def.id, s.code), 'syntax');
    if (result) programs.push(result);
  }

  checkMembers('scripts', programs, prior('programs'));
  step('bindings');
  for (const kind of ['views', 'tasks'] as const) {
    for (const member of def[kind] ?? []) {
      if (member.mechanismId && member.mechanismId !== def.id) fail(kind + '.' + member.id + '.mechanismId', '归属与当前机制不一致', 'conflict');
      member.mechanismId = def.id;
      member.memberId ??= member.id;
    }
    checkMembers(kind, def[kind] ?? [], prior(kind));
  }
  const sourceIds = new Set<string>();
  let sourceLoaded = false;
  const loadSources = () => {
    if (!sourceLoaded) {
      for (const source of context.sources ?? []) sourceIds.add(source.id);
      sourceLoaded = true;
    }
  };
  const checkSources = (ids: string[] = [], where: string) => ids.forEach((id, i) => {
    loadSources();
    if (context.sources && !sourceIds.has(id)) fail(where + '[' + i + ']', '找不到来源 ' + id, 'reference');
    reads.add('source:' + id);
  });
  checkSources(def.sources, 'sources');
  const resources = context.resources && new Set(context.resources);
  const files = context.files && new Set(context.files);
  const index = new FieldIndex([...baseFields, ...fields], primary);
  const declaredWrites = new Set<string>();
  for (const owner of [...compiledActions, ...compiledRules, ...(context.rules ?? []), ...(context.actions ?? []),
    ...previous.flatMap(m => [...m.actions, ...m.rules])]) {
    const item = owner as RuleRecord | ActionRecord;
    for (const effect of item.effects ?? []) declaredWrites.add(keyOf({ ...item, path: effect.path.map(String) }));
  }
  for (const item of def.migrate ?? []) declaredWrites.add(keyOf(item));
  const knownField = (slot: Location): boolean => {
    const at = addressOf(slot);
    if (index.known(at) || declaredWrites.has(keyOf(at))) return true;
    const value = sameStore(at, primary) ? context.state : undefined;
    return [value, context.stores?.[at.system]?.[at.scope], initialOf(at)].some(v => v && readPath(v, at.path) !== undefined);
  };
  const validateField = (slot: Location, where: string) => {
    if (knownField(slot)) return;
    const final = capture(where, () => canonicalAddress(addressOf(slot), links, primary), 'mapping');
    if (final && !knownField(final)) fail(where, '找不到字段 ' + dependency(slot), 'reference');
  };
  const actionIds = new Set([...(context.actions ?? []), ...previous.flatMap(m => m.actions), ...compiledActions].map(a => a.id));
  const programIds = new Set([...(context.programs ?? []), ...previous.flatMap(m => m.programs), ...programs].map(p => p.id));
  const checkAction = (name: string, where: string) => {
    if (!actionIds.has(name)) fail(where, '找不到动作 ' + name, 'reference');
    reads.add('action:' + name);
  };
  for (const group of ['tasks', 'views', 'cases'] as const) unique((def[group] ?? []).map(v => v.id), group);
  for (const task of def.tasks ?? []) {
    const where = 'tasks.' + task.id;
    schema(task.parameters, where + '.parameters');
    schema(task.result, where + '.result');
    if (task.action) checkAction(task.action, where + '.action');
    if (!programIds.has(task.program)) fail(where + '.program', '找不到模块 ' + task.program, 'reference');
    reads.add('program:' + task.program);
  }
  for (const view of def.views ?? []) {
    const where = 'views.' + view.id;
    view.mechanismId = def.id;
    if (view.html) {
      const usage = capture(where + '.html', () => panelUsage(view.html!), 'syntax');
      for (const name of usage?.actions ?? []) if (!view.actions?.includes(name))
        fail(where + '.html', 'PT.check 引用未绑定的动作 ' + name, 'reference');
      for (const path of usage?.paths ?? []) if (!view.paths?.includes(path))
        fail(where + '.html', 'data-pt-path 引用未绑定的字段 ' + path, 'reference');
      for (const host of usage?.hosts ?? [])
        fail(where + '.html', '独立视图没有原卡宿主接口 ' + host + '，请将宿主调用保留在规则模块或用 PT 绑定', 'host-api');
    }
    view.actions?.forEach((name, i) => checkAction(name, where + '.actions[' + i + ']'));
    if (resources) view.needs?.forEach((name, i) => {
      if (!resources.has(name)) fail(where + '.needs[' + i + ']', '找不到资源 ' + name, 'reference');
    });
    view.paths?.forEach((p, i) => {
      reads.add(p);
      const at = where + '.paths[' + i + ']';
      const path = parsePath(p);
      if (!path.length || path.some(isForbiddenKey)) fail(at, '无效的视图字段 ' + p, 'reference');
      else if (context.state || context.schema || context.fields || context.stores) validateField({ path }, at);
    });
    if (view.file && files && !files.has(view.file)) fail(where + '.file', '找不到视图文件 ' + view.file, 'reference');
    if (view.file && /^(?:[\\/]|[a-z]:)|(?:^|[\\/])\.\.(?:[\\/]|$)|\0/i.test(view.file)) fail(where + '.file', '资源应为卡包内相对路径', 'reference');
  }
  for (const test of def.cases ?? []) {
    checkSources(test.sources, 'cases.' + test.id + '.sources');
    test.steps?.forEach((step, i) => { if (step.action) checkAction(step.action, 'cases.' + test.id + '.steps[' + i + '].action'); });
    if (test.action && !actionIds.has(test.action) && ![...(context.actions ?? []), ...previous.flatMap(m => m.actions), ...compiledActions].some(a => a.title === test.action)) {
      fail('cases.' + test.id + '.action', '找不到动作 ' + test.action, 'reference');
    }
    for (const key of test.changed ?? []) if (test.unchanged?.includes(key)) fail('cases.' + test.id, '同一路径不能同时应变和不变 ' + key, 'case');
  }
  unique((def.schedules ?? []).map(v => v.key), 'schedules');
  for (const item of def.schedules ?? []) {
    const where = 'schedules.' + item.key;
    if (item.action) checkAction(item.action, where + '.action');
    if (item.when !== undefined) {
      item.when = typeof item.when === 'string' ? compile(item.when, where + '.when') : analyze(item.when, where + '.when');
    }
  }
  const bindings = { ...Object.fromEntries((def.mappings ?? []).map(m => [dependency(end(m, 'from')), dependency(end(m, 'to'))])), ...def.bindings };
  const known: Record<string, Set<string>> = {
    action: actionIds, program: programIds, function: available, source: sourceIds,
    mechanism: new Set([def.id, ...previous.map(m => m.id)]),
    rule: new Set([...prior('rules'), ...compiledRules].map(v => v.id)),
    task: new Set([...prior('tasks'), ...(def.tasks ?? [])].map(v => v.id)),
    view: new Set([...prior('views'), ...(def.views ?? [])].map(v => v.id)),
    schedule: new Set([...previous, def].flatMap(m => m.schedules?.map(s => s.key) ?? [])),
    binding: new Set([...previous.flatMap(m => Object.keys(m.bindings ?? {})), ...Object.keys(bindings)]),
    field: new Set([...baseFields, ...fields].map(dependency)),
  };
  for (const field of [...baseFields, ...fields]) {
    known.field!.add(keyOf(field));
    if (sameStore(addressOf(field),primary)) known.field!.add(formatPath(field.path));
  }
  const checkRef = (ref: string, where: string, strict: boolean) => {
    const colon = ref.indexOf(':');
    const group = colon < 0 ? undefined : known[ref.slice(0, colon)];
    if (group === sourceIds) loadSources();
    const value = ref.slice(colon + 1);
    const exists = group instanceof Set ? group.has(value) || group === known.field && knownField({path:parsePath(value)}) :
      !strict || Object.values(known).some(list => list.has(ref)) || readPath(context.state, parsePath(ref)) !== undefined;
    if (!exists) fail(where, '找不到依赖 ' + ref, 'reference');
    reads.add(ref);
  };
  for (const item of def.schedules ?? []) if (item.deps) {
    for (const kind of ['reads','writes'] as const) item.deps[kind].forEach((dep, i) => {
      checkRef(dep, 'schedules.' + item.key + '.deps.' + kind + '[' + i + ']', false);
      if (kind === 'writes') writes.add(dep);
    });
  }
  def.dependsOn?.forEach((dep, i) => checkRef(dep, 'dependsOn[' + i + ']', true));
  for (const [name, value] of Object.entries(def.bindings ?? {})) checkRef(value, 'bindings.' + name, false);
  for (const [i, entry] of (def.capabilities ?? []).entries()) {
    const where = 'capabilities[' + i + ']';
    checkSources(entry.sourceIds, where + '.sourceIds');
    entry.mechanismId ??= def.id;
    if (entry.address) validateField(entry.address, where + '.address');
    if (entry.invoke) {
      const kind = ['rp_check', 'check'].includes(entry.invoke.via) ? 'action' : entry.invoke.via;
      checkRef(kind + ':' + entry.invoke.target, where + '.invoke.target', false);
    } else if (Object.hasOwn(known, entry.kind) && !entry.address) checkRef(entry.kind + ':' + entry.id, where + '.id', true);
    schema(entry.parameters, where + '.parameters');
    schema(entry.result, where + '.result');
  }
  if (issues.length) throw new MechanismCompileError(issues);
  const artifact: CardMechanism = {
    ...rest, title: def.title ?? previous.find(m => m.id === def.id)?.title ?? def.id, fields, functions, programs,
    actions: compiledActions, rules: compiledRules, deps: { reads: [...reads], writes: [...writes] },
    bindings,
  };
  // Whole cards have multiple possible opening trees. A live revision has one authoritative snapshot.
  if (context.state && (def.migrate?.length || def.mappings?.length)) {
    capture('migrate', () => migrateState(context.state!, artifact, links, { primary, stores: structuredClone(context.stores ?? {}) }), 'migration');
    if (issues.length) throw new MechanismCompileError(issues);
  }
  step('complete');
  return artifact;
}
