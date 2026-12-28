/**
 * Hard gate in front of the library. Compiler and server run the same checks from the files themselves; nothing
 * the pack says about itself is taken on trust.
 */
import { createHash } from 'node:crypto';
import { closeSync, existsSync, openSync, readFileSync, readdirSync, readSync, statSync } from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { inspect, isPlainObject, type Json, type LogicNode } from './logic';
import { equalJson } from './values';
import { BEHAVIOR_BASELINES, verifiedRun, type TraceRecord, type BehaviorCase, type CardMechanism, type DependencyEdge, type DependencyNode, type FunctionManifest,
  type ReviewAnnotation, type ReviewLedger, type ReviewProgress, type SourceRef, type StateMapping, type TraceFile, type TraceRef, type ViewManifest } from './evolution';
import { PACK_FILES, PACK_SPEC, type ActionRecord, type IntegrityFile, type LedgerRecord, type LoreRecord, type OpeningRecord, type PackManifest, type PendingItem, type ProgramRecord, type RegexRecord, type RuleRecord, type SchemaFile, type SectionRecord, type StateFile, type TaskRecord, type UiFile, type VerifyFile } from './pack';

export interface GateProblem { code: string; where: string; message: string }
export interface GateReport { ok: boolean; id: string | null; version: string | null; reviewVersion?: string; title: string | null; problems: GateProblem[]; pending: PendingItem[]; checked: number; review?: ReviewProgress; traceFile?: TraceFile }
type Fail = (code: string, where: string, message: string) => void;

/** The same buffer is consumed synchronously, independent of the total file size. */
function* chunks(file: string) {
  const buffer = Buffer.allocUnsafe(128 * 1024);
  const fd = openSync(file, 'r');
  try {
    for (;;) {
      const n = readSync(fd, buffer, 0, buffer.length, null);
      if (!n) return;
      yield buffer.subarray(0, n);
    }
  } finally { closeSync(fd); }
}

export function hashFile(file: string): string {
  const hash = createHash('sha256');
  for (const chunk of chunks(file)) hash.update(chunk);
  return hash.digest('hex');
}

// Exclude only reserved audit resources. An arbitrary file (including a new kind of script)
// contributes to gameplay unless explicitly classified here.
const AUDIT_FILES = new Set<string>([PACK_FILES.review, PACK_FILES.dependencies, PACK_FILES.traces, PACK_FILES.probes,
  PACK_FILES.evidence, PACK_FILES.reference, PACK_FILES.ledger, PACK_FILES.pending, PACK_FILES.verify]);

/** Hash the already-computed integrity digests, in stable name order, before emitting pack.json and REPORT.md. */
export function packVersions(manifest: PackManifest, files: IntegrityFile['files']): { version: string; reviewVersion: string } {
  const gameplay = createHash('sha256'), review = createHash('sha256');
  const { version: _version, reviewVersion: _review, builtAt: _builtAt, builtWith: _builtWith, capabilityIndex, ...content } = manifest;
  const { sources: _sources, sourceCount: _count, ...capabilities } = capabilityIndex ?? {};
  // Canonicalize manifest keys, retaining array order (including trigger order).
  gameplay.update(JSON.stringify({ ...content, capabilityIndex: capabilities }, (_, value) =>
    isPlainObject(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value));
  for (const name of Object.keys(files).sort()) {
    if (name === PACK_FILES.manifest || name === PACK_FILES.integrity || name === PACK_FILES.report) continue;
    (AUDIT_FILES.has(name) ? review : gameplay).update(JSON.stringify([name, files[name]]));
  }
  const prefix = /\d+(?:\.\d+)*/.exec(manifest.source.cardVersion || manifest.title)?.[0] ?? '1.0';
  const version = prefix + '-' + gameplay.digest('hex');
  return { version, reviewVersion: review.update(version).digest('hex') };
}

function* decoded(file: string) {
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  for (const chunk of chunks(file)) yield decoder.decode(chunk, { stream: true });
  const tail = decoder.decode();
  if (tail) yield tail;
}

/** JSONL can end between any two bytes, including in a Unicode character or without a final LF. */
export function* readJsonLines<T>(file: string): Generator<T> {
  let tail = '', line = 0;
  const parse = (row: string) => {
    try { return JSON.parse(row) as T; }
    catch (error) { throw new Error(`${file} 第 ${line} 行：${(error as Error).message}`); }
  };
  for (const chunk of decoded(file)) {
    let start = 0, end: number;
    while ((end = chunk.indexOf('\n', start)) !== -1) {
      const row = tail + chunk.slice(start, end);
      line++;
      if (row.trim()) yield parse(row);
      tail = '';
      start = end + 1;
    }
    tail += chunk.slice(start);
  }
  if (tail.trim()) { line++; yield parse(tail); }
}

/** Frame one member at a time in the existing v2 JSON arrays/objects. JSON.parse checks
 * each complete member. No second string or object graph the size of dependencies.json is needed. */
class JsonCursor {
  private text = '';
  private pos = 0;
  constructor(private readonly input: Generator<string>) {}

  private peek(): string {
    while (this.pos >= this.text.length) {
      const next = this.input.next();
      if (next.done) return '';
      this.text = next.value;
      this.pos = 0;
    }
    return this.text[this.pos]!;
  }

  private at(token: string) {
    while (/[ \t\n\r]/.test(this.peek())) this.pos++;
    if (this.peek() !== token) return false;
    this.pos++;
    return true;
  }

  private take(token: string) {
    if (!this.at(token)) throw new SyntaxError(`JSON 缺少${token || '结束符'}`);
  }

  value<T>(): T {
    let raw = '', depth = 0, quoted = false, escape = false;
    while (this.peek()) {
      const start = this.pos;
      for (; this.pos < this.text.length; this.pos++) {
        const c = this.text[this.pos];
        if (escape) { escape = false; continue; }
        if (quoted && c === '\\') { escape = true; continue; }
        if (c === '"') { quoted = !quoted; continue; }
        if (quoted) continue;
        if (!depth && (c === ',' || c === ':' || c === '}' || c === ']')) {
          return JSON.parse(raw + this.text.slice(start, this.pos)) as T;
        }
        if (c === '{' || c === '[') depth++;
        if (c === '}' || c === ']') depth--;
      }
      raw += this.text.slice(start);
    }
    throw new SyntaxError('JSON 意外结束');
  }

  *array<T>(): Generator<T> {
    this.take('[');
    if (this.at(']')) return;
    do { yield this.value<T>(); } while (this.at(','));
    this.take(']');
  }

  *keys(): Generator<string> {
    this.take('{');
    if (this.at('}')) return;
    do {
      const key = this.value<string>();
      if (typeof key !== 'string') throw new SyntaxError('JSON 对象键必须是字符串');
      this.take(':');
      yield key;
    } while (this.at(','));
    this.take('}');
  }

  end() { this.take(''); }
}

function scanJson(file: string, scan: (cursor: JsonCursor) => void, fail: Fail) {
  const input = decoded(file), cursor = new JsonCursor(input);
  try { scan(cursor); cursor.end(); }
  catch (error) { fail('unreadable', path.basename(file), (error as Error).message); }
  finally { input.return(undefined); }
}

export const RESIDUE_IN_PACK = /<\/?(?:UpdateVariable|VariableUpdate|JSONPatch|json_?patch|plot-log)>|<StatusPlaceHolderImpl|\{\{(?:format|get)_(?:message|chat)_variable::|\{\{xbgetvar|(?<![\w.])_\.(?:set|insert|assign|remove)\(\s*['"]/i;
const SAFE_ID = /^[a-z0-9][a-z0-9-]*$/;
const SAFE_VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]*$/;
const ORIGIN = /^(?:https?|wss?):\/\/[a-z0-9.-]+(?::\d{2,5})?$/;

/** Resolves a pack-relative path and refuses anything that leaves the pack. */
export function insidePack(root: string, name: string): string | null {
  if (!name || path.isAbsolute(name) || /(?:^|[\\/])\.\.(?:[\\/]|$)|\0/.test(name)) return null;
  const file = path.resolve(root, name);
  const relative = path.relative(path.resolve(root), file);
  return relative && !relative.startsWith('..') && !path.isAbsolute(relative) ? file : null;
}

export function listFiles(root: string, prefix = ''): string[] {
  return readdirSync(path.join(root, prefix), { withFileTypes: true }).flatMap((item) => {
    const name = prefix ? `${prefix}/${item.name}` : item.name;
    if (item.isSymbolicLink()) return [`${name}@symlink`];
    return item.isDirectory() ? listFiles(root, name) : [name];
  });
}

export function checkPack(root: string): GateReport {
  const problems: GateProblem[] = [];
  const fail = (code: string, where: string, message: string) => { problems.push({ code, where, message }); };
  const report: GateReport = { ok: false, id: null, version: null, title: null, problems, pending: [], checked: 0 };
  try {
    return validatePack(root, report, fail);
  } catch (error) {
    fail('structure', root, (error as Error).message);
    return report;
  }
}

function validatePack(root: string, report: GateReport, fail: Fail) {
  const { problems } = report;
  if (!existsSync(path.join(root, PACK_FILES.manifest))) { fail('missing', PACK_FILES.manifest, '不是编译后的卡包'); return report; }
  const present = new Set(listFiles(root));
  for (const name of present) if (name.endsWith('@symlink')) fail('reference', name, '包内资源不能是符号链接');
  if (problems.length) return report;
  const json = <T,>(name: string): T | null => {
    try {
      const value = JSON.parse(readFileSync(path.join(root, name), 'utf8'));
      if (value === null) fail('structure', name, '文件内容为 null');
      return value as T;
    } catch (error) { fail('unreadable', name, (error as Error).message); return null; }
  };
  function* rows<T>(name: string) {
    try { yield* readJsonLines<T>(path.join(root, name)); }
    catch (error) { fail('unreadable', name, (error as Error).message); }
  }

  const manifest = json<PackManifest>(PACK_FILES.manifest);
  if (!manifest) return report;
  Object.assign(report, { id: manifest.id, version: manifest.version, title: manifest.title });
  if (manifest.spec !== PACK_SPEC) { fail('spec', PACK_FILES.manifest, `格式 ${String(manifest.spec)} 已停用，请用当前编译器重新编译原卡`); return report; }
  if (!SAFE_ID.test(manifest.id)) fail('id', PACK_FILES.manifest, '包 id 只能用小写字母、数字与连字符');
  if (!SAFE_VERSION.test(manifest.version)) fail('version', PACK_FILES.manifest, '版本号含非法字符');
  for (const [key, list] of Object.entries(manifest.csp ?? {})) for (const origin of list as string[]) if (!ORIGIN.test(origin)) fail('csp', PACK_FILES.manifest, `${key} 里的 ${origin} 不是合法来源`);

  // -- Integrity ------------------------------------------------------------------------------
  const integrity = json<IntegrityFile>(PACK_FILES.integrity);
  if (integrity) {
    if (integrity.algorithm !== 'sha256' || !isPlainObject(integrity.files)) {
      fail('integrity', PACK_FILES.integrity, '完整性清单需要 sha256 与文件摘要表');
      return report;
    }
    for (const [name, hash] of Object.entries(integrity.files)) {
      const file = insidePack(root, name);
      if (!file || !present.has(name)) { fail('missing', name, '清单里有，包里没有'); continue; }
      report.checked += 1;
      if (hashFile(file) !== hash) fail('hash', name, '内容与编译时不一致');
    }
    for (const name of present) if (name !== PACK_FILES.integrity && !Object.hasOwn(integrity.files, name)) fail('extra', name, '不在完整性清单里');
    if (manifest.reviewVersion !== undefined) {
      const versions = packVersions(manifest, integrity.files);
      if (versions.version !== manifest.version) fail('version', PACK_FILES.manifest, '玩法内容与版本不符');
      if (versions.reviewVersion !== manifest.reviewVersion) fail('review', PACK_FILES.manifest, '审读快照与版本不符');
      report.reviewVersion = manifest.reviewVersion;
    }
  }

  // -- Pending / verification / ledger --------------------------------------------------------
  report.pending = json<PendingItem[]>(PACK_FILES.pending) ?? [];
  if (report.pending.length) fail('pending', PACK_FILES.pending, `还有 ${report.pending.length} 项没有编译完成`);
  const verify = json<VerifyFile>(PACK_FILES.verify);
  verify?.checks.filter((item) => !item.ok).forEach((item) => fail('verify', item.name, item.detail));
  if (verify && !verify.checks.length) fail('verify', PACK_FILES.verify, '没有任何校验记录');
  let ledgerCount = 0;
  for (const item of rows<LedgerRecord>(PACK_FILES.ledger)) {
    ledgerCount++;
    if (item.status === 'pending') fail('ledger', item.kind + ':' + item.id, '「' + item.title + '」仍待编译');
    if (item.status === 'superseded' && !item.reason) fail('ledger', `${item.kind}:${item.id}`, `「${item.title}」被取代却没写依据`);
  }
  if (!ledgerCount) fail('ledger', PACK_FILES.ledger, '没有去向台账');

  // -- Content and references -----------------------------------------------------------------
  const sections = json<SectionRecord[]>(PACK_FILES.sections) ?? [];
  const openings = json<OpeningRecord[]>(PACK_FILES.openings) ?? [];
  const programs = json<ProgramRecord[]>(PACK_FILES.programs) ?? [];
  const regexes = json<RegexRecord[]>(PACK_FILES.regexes) ?? [];
  const ui = json<UiFile>(PACK_FILES.ui);
  const rules = json<RuleRecord[]>(PACK_FILES.rules) ?? [];
  const actions = json<ActionRecord[]>(PACK_FILES.actions) ?? [];
  const tasks = json<TaskRecord[]>(PACK_FILES.tasks) ?? [];
  const schema = json<SchemaFile>(PACK_FILES.schema);
  const state = json<StateFile>(PACK_FILES.state);
  if (state && !isPlainObject(state.initial)) fail('state', PACK_FILES.state, '初始状态必须是对象');
  if (schema && !Array.isArray(schema.fields)) fail('schema', PACK_FILES.schema, '缺少字段规则');
  if (!openings.length) fail('openings', PACK_FILES.openings, '没有开场');
  const ids = new Set<string>();
  const includes = new Map<string, Set<string>>();
  const provided = new Set(programs.flatMap((item) => item.provides));
  const checkLogic = (node: LogicNode | null | undefined, where: string, asTemplate: boolean) => {
    if (node === null || node === undefined) return;
    try {
      const use = inspect(node, asTemplate);
      for (const name of use.derived) if (!provided.has(name)) fail('symbol', where, `需要外部值 ${name}，但没有模块提供`);
      for (const id of includesOf(node)) if (!ids.has(id)) {
        if (!includes.has(id)) includes.set(id, new Set());
        includes.get(id)!.add(where);
      }
    } catch (error) { fail('logic', where, (error as Error).message); }
  };
  for (const item of rows<LoreRecord>(PACK_FILES.lore)) {
    if (ids.has(item.id)) fail('lore', PACK_FILES.lore, '条目 id 重复 ' + item.id);
    ids.add(item.id);
    includes.delete(item.id);
    if (item.locked) continue;
    const where = `世界书「${item.title}」`;
    item.when.forEach((node) => checkLogic(node, where, false));
    checkLogic(item.body, where, true);
    if (RESIDUE_IN_PACK.test(item.text)) fail('residue', where, '仍有单回复变量协议');
    if (/<%[-_=#]?[\s\S]*?%>/.test(item.text)) fail('residue', where, '仍有未编译的模板标签');
  }
  for (const item of sections) { checkLogic(item.body, `设定「${item.title}」`, true); if (RESIDUE_IN_PACK.test(item.text) || /<%[-_=#]?[\s\S]*?%>/.test(item.text)) fail('residue', `设定「${item.title}」`, '仍有宿主协议或模板标签'); }
  openings.forEach((item) => checkLogic(item.body, `开场「${item.title}」`, true));
  for (const item of rules) { checkLogic(item.when, `规则「${item.title}」`, false); item.effects.forEach((effect) => checkLogic(effect.value, `规则「${item.title}」`, false)); }
  for (const item of actions) { item.requires.forEach((need) => checkLogic(need.test, `动作「${item.title}」`, false)); item.effects.forEach((effect) => checkLogic(effect.value, `动作「${item.title}」`, false)); }
  const need = (name: string | null | undefined, where: string) => {
    const file = name ? insidePack(root, name) : null;
    if (!file || !existsSync(file) || !statSync(file).isFile()) fail('reference', where, `缺少文件 ${name ?? '（空）'}`);
    else if (manifest.reviewVersion !== undefined && name && (AUDIT_FILES.has(name) ||
      [PACK_FILES.integrity, PACK_FILES.manifest, PACK_FILES.report].some(reserved => reserved === name) || !present.has(name))) {
      fail('reference', where, '运行资源必须纳入玩法版本 ' + name);
    }
  };
  programs.forEach((item) => { need(item.file, `模块「${item.title}」`); if (!item.verified?.equal && item.verified?.sliced) fail('verify', `模块「${item.title}」`, '裁剪后的结果没有与原脚本核对一致'); });
  tasks.forEach((item) => { if (!programs.some((program) => program.id === item.program)) fail('reference', `任务「${item.title}」`, '对应的模块不存在'); });
  regexes.forEach((item) => { if (item.file) need(item.file, `正则「${item.title}」`); });
  if (manifest.avatar) need(manifest.avatar, '封面');
  need(PACK_FILES.worldbook, '世界书原文');
  if (ui) {
    ui.scripts.forEach((item) => need(item.file, `界面脚本「${item.title}」`));
    ui.assets.forEach((item) => need(item.file, `素材「${item.name}」`));
    const keys = new Set(ui.bundles.map((item) => item.key));
    for (const item of ui.bundles) { need(item.file, `数据包「${item.key}」`); const file = insidePack(root, item.file); if (file && existsSync(file)) try { JSON.parse(gunzipSync(readFileSync(file)).toString('utf8')); } catch (error) { fail('unreadable', item.file, (error as Error).message); } }
    for (const item of [...ui.scripts, ...ui.views, ...regexes]) item.needs.filter((key) => !keys.has(key)).forEach((key) => fail('reference', `界面「${item.title}」`, `需要的数据包 ${key} 不在包里`));
    ui.views.forEach((item) => { if (item.regex && !regexes.some((regex) => regex.id === item.regex)) fail('reference', `视图「${item.title}」`, '对应的正则不存在'); });
  }
  // Review completeness never enters technical readiness. Check the structure and links of a published snapshot.
  const index = manifest.capabilityIndex;
  const optional = <T,>(name: string, fallback: T): T => {
    if (!index && !present.has(name)) return fallback;
    return json<T>(name) ?? fallback;
  };
  const unique = (where: string, list: string[]) => {
    const set = new Set<string>();
    for (const id of list) addId(set, id, where, fail);
    return set;
  };
  const sourceIds = checkEvidence(root, present, manifest, integrity, report, fail, need);
  const context = optional<{ symbols?: Record<string, { kind: string; node?: LogicNode }>; shared?: string[]; locals?: Record<string, string[]> } | null>(PACK_FILES.templateContext, null);
  if (context) {
    const names = (v: unknown) => Array.isArray(v) && v.every(k => typeof k === 'string');
    if (!names(context.shared ?? []) || !isPlainObject(context.locals ?? {}) || !Object.values(context.locals ?? {}).every(names) ||
        !isPlainObject(context.symbols ?? {})) fail('context', PACK_FILES.templateContext, '模板公共符号或传参列表无效');
    for (const [name, binding] of Object.entries(context.symbols ?? {})) {
      if (binding.kind === 'logic' && binding.node !== undefined) checkLogic(binding.node, name, false);
      else if (binding.kind !== 'const' || !('value' in binding)) fail('context', PACK_FILES.templateContext, '符号绑定无效 ' + name);
    }
  }
  const functions = optional<FunctionManifest[]>(PACK_FILES.functions, []);
  unique(PACK_FILES.functions, functions.map(v => v.name));
  unique(PACK_FILES.functions, functions.map(v => v.file.toLowerCase()));
  const functionByName = new Map(functions.map(v => [v.name, v]));
  for (const fn of functions) {
    need(fn.file, '函数 ' + fn.name);
    if (fn.sha && integrity?.files[fn.file] !== fn.sha) fail('hash', fn.file, '函数摘要不符 ' + fn.name);
  }
  const mechanisms = optional<CardMechanism[]>(PACK_FILES.mechanisms, []);
  const views = optional<ViewManifest[]>(PACK_FILES.views, []);
  const mechanismIds = unique(PACK_FILES.mechanisms, mechanisms.map(v => v.id));
  const actionIds = unique(PACK_FILES.actions, actions.map(v => v.id));
  const taskIds = unique(PACK_FILES.tasks, tasks.map(v => v.id));
  const viewIds = unique(PACK_FILES.views, views.map(v => v.id));
  const ruleIds = unique(PACK_FILES.rules, rules.map(v => v.id));
  const programIds = unique(PACK_FILES.programs, programs.map(v => v.id));
  const checkAction = (id: string, where: string) => {
    if (!actionIds.has(id)) fail('reference', where, '找不到动作 ' + id);
  };
  const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(p => typeof p === 'string');
  const checkStores = (stores: StateFile['stores'], where: string) => {
    if (stores === undefined) return;
    if (!isPlainObject(stores)) { fail('state', where, '缺少变量体系树'); return; }
    for (const [system, scopes] of Object.entries(stores)) {
      if (!system || !isPlainObject(scopes)) { fail('state', where, '变量体系或作用域无效 ' + system); continue; }
      for (const [scope, tree] of Object.entries(scopes)) {
        if (!scope || !isPlainObject(tree)) fail('state', where, '变量树无效 ' + JSON.stringify([system, scope]));
      }
    }
  };
  const checkMapping = (mapping: StateMapping, where: string) => {
    if (!strings(mapping.from) || !mapping.from.length || !strings(mapping.to) || !mapping.to.length)
      fail('mapping', where, '映射路径需要字面路径段');
    for (const name of ['fromSystem', 'fromScope', 'toSystem', 'toScope'] as const) {
      if (mapping[name] !== undefined && (typeof mapping[name] !== 'string' || !mapping[name])) fail('mapping', where, '映射缺少有效的 ' + name);
    }
    if (mapping.mode !== undefined && !['alias', 'copy', 'move'].includes(mapping.mode)) fail('mapping', where, '未知映射方式 ' + mapping.mode);
  };
  checkStores(state?.stores, PACK_FILES.state);
  for (const item of state?.mappings ?? []) checkMapping(item, PACK_FILES.state);
  for (const item of openings) checkStores(item.stores, item.id);
  for (const task of tasks) if (task.action !== undefined) checkAction(task.action, task.id);
  for (const view of views) {
    if (view.file) need(view.file, '视图 ' + view.id);
    if (view.mechanismId && !mechanismIds.has(view.mechanismId)) fail('reference', view.id, '找不到机制 ' + view.mechanismId);
    for (const action of view.actions ?? []) checkAction(action, view.id);
    for (const key of view.needs ?? []) if (!ui?.bundles.some(v => v.key === key)) fail('reference', view.id, '找不到数据包 ' + key);
  }
  const records = { actions, rules, programs, tasks, views };
  const members = Object.fromEntries(Object.entries(records).map(([k, list]) => [k, new Map(list.map(v => [v.id, v] as const))]));
  for (const m of mechanisms) {
    if (![m.actions, m.rules, m.programs].every(Array.isArray) || !isPlainObject(m.functions)) fail('mechanism', m.id, '缺少动作、规则、程序或函数表');
    for (const key of ['actions', 'rules', 'tasks', 'views', 'programs'] as const) {
      for (const item of m[key] ?? []) {
        const { code, ...record } = item as typeof item & { code?: string };
        if (!equalJson(members[key]?.get(item.id), record)) fail('reference', m.id, key + ' 成员与资源不符 ' + item.id);
        if (key === 'programs' && (typeof code !== 'string' || !('file' in item) || !item.file ||
          integrity?.files[item.file] !== createHash('sha256').update(code).digest('hex'))) fail('hash', m.id, '程序源码不符 ' + item.id);
      }
    }
    for (const [name, code] of Object.entries(m.functions)) {
      const fn = functionByName.get(name);
      if (!fn || integrity?.files[fn.file] !== createHash('sha256').update(code).digest('hex')) fail('hash', m.id, '函数源码不符 ' + name);
    }
    for (const schedule of m.schedules ?? []) {
      if (schedule.action) checkAction(schedule.action, m.id);
      if (schedule.when !== undefined) checkLogic(schedule.when, m.id, false);
    }
    checkStores(m.stores, m.id);
    for (const mapping of m.mappings ?? []) checkMapping(mapping, m.id);
  }
  if (index) {
    for (const [key, set] of Object.entries({ mechanisms: mechanismIds, actions: actionIds, views: viewIds, tasks: taskIds, sources: sourceIds })) {
      const list = index[key as 'mechanisms' | 'actions' | 'tasks' | 'views' | 'sources'];
      if (key === 'sources' && list === undefined) continue;
      if (!Array.isArray(list) || set.size !== list.length || list.some(v => !set.has(v)) || new Set(list).size !== set.size)
        fail('index', PACK_FILES.manifest, '能力索引与资源不符 ' + key);
    }
    if (!equalJson(index.functions, functions)) fail('index', PACK_FILES.manifest, '函数索引与资源不符');
    if (index.sourceCount !== undefined && index.sourceCount !== sourceIds.size) fail('index', PACK_FILES.manifest, '来源数量与目录不符');
    const openingIds = new Set(openings.map(v => v.id));
    const targets = {
      mechanism: mechanismIds, action: actionIds, program: programIds, rule: ruleIds, task: taskIds, source: sourceIds,
      view: new Set([...viewIds, ...(ui?.views ?? []).map(v => v.id)]),
      function: new Set(functionByName.keys()), binding: new Set(Object.keys(index.bindings ?? {})),
      schedule: new Set(mechanisms.flatMap(m => m.schedules?.map(s => s.key) ?? [])),
    };
    for (const entry of index.entries ?? []) {
      const target = Object.hasOwn(targets, entry.kind) ? targets[entry.kind as keyof typeof targets] : undefined;
      if (!entry.id || typeof entry.id !== 'string' || (target ? !target.has(entry.id) : !['belief', 'initial', 'mapping', 'field'].includes(entry.kind)))
        fail('index', PACK_FILES.manifest, '能力没有对应资源 ' + entry.kind + '/' + entry.id);
      if (entry.mechanismId && !mechanismIds.has(entry.mechanismId)) fail('reference', entry.id, '找不到机制 ' + entry.mechanismId);
      if (entry.invoke?.via === 'rp_check') checkAction(entry.invoke.target, entry.id);
      if (entry.address && (!entry.address.system || !entry.address.scope || !strings(entry.address.path)))
        fail('index', entry.id, '变量地址需要体系、作用域与字面路径');
      for (const key of ['openings', 'scenes', 'triggers', 'conditions', 'objects', 'relations', 'effects', 'perspectives', 'destinations', 'sourceIds'] as const) {
        if (entry[key] !== undefined && !strings(entry[key])) fail('index', entry.id, '能力字段无效 ' + key);
      }
      for (const id of entry.openings ?? []) if (!openingIds.has(id)) fail('reference', entry.id, '找不到开场 ' + id);
      for (const id of entry.sourceIds ?? []) if (!sourceIds.has(id)) fail('reference', entry.id, '找不到来源 ' + id);
    }
  }
  for (const [id, locations] of includes) for (const where of locations) fail('include', where, `引用的条目 ${id} 不在包里`);
  report.ok = problems.length === 0;
  return report;
}

type SourceVersion = { hash: string; length?: number; covered?: boolean };

function addId(ids: Set<string>, id: string, where: string, fail: Fail) {
  if (typeof id !== 'string' || !id || ids.has(id)) fail('duplicate', where, '标识为空或重复 ' + id);
  ids.add(id);
}

/** The gate retains only ids, lengths and digests across source/graph/ledger files. */
function checkEvidence(root: string, present: Set<string>, manifest: PackManifest, integrity: IntegrityFile | null, report: GateReport,
  fail: Fail, need: (name: string, where: string) => void) {
  const { dependencies, sources, review, traces } = PACK_FILES;
  const required = (name: string) => manifest.capabilityIndex || present.has(name);
  const nodeIds = new Set<string>(), missing = new Set<string>();
  const traceEnds = new Map<number, number>();
  const linkTrace = (ref: TraceRef | undefined, where: string) => {
    if (ref === undefined) return;
    const { record, event = 0, count = ref.event === undefined ? 0 : 1 } = ref;
    if (![record, event, count].every(n => Number.isSafeInteger(n) && n >= 0)) {
      fail('trace', where, '轨迹位置无效');
      return;
    }
    traceEnds.set(record, Math.max(traceEnds.get(record) ?? 0, event + count));
  };
  let stream: TraceFile | undefined;
  if (required(dependencies)) scanJson(path.join(root, dependencies), cursor => {
    const keys = new Set<string>();
    for (const key of cursor.keys()) {
      addId(keys, key, dependencies, fail);
      if (key === 'nodes') {
        for (const node of cursor.array<DependencyNode>()) {
          addId(nodeIds, node.id, dependencies, fail);
          missing.delete(node.id);
        }
      } else if (key === 'edges') {
        for (const edge of cursor.array<DependencyEdge>()) {
          if (!nodeIds.has(edge.from)) missing.add(edge.from);
          if (!nodeIds.has(edge.to)) missing.add(edge.to);
          linkTrace(edge.trace, dependencies);
        }
      } else if (key === 'traceFile') stream = cursor.value<TraceFile>();
      else if (key === 'unresolved') { for (const _ of cursor.array()) { /* parsed one issue at a time */ } }
      else cursor.value();
    }
    if (!keys.has('nodes') || !keys.has('edges')) fail('structure', dependencies, '缺少依赖节点或边');
    for (const id of missing) fail('reference', dependencies, '缺少依赖节点 ' + id);
  }, fail);

  const sourceIds = new Set<string>(), versions = new Map<string, SourceVersion>(), parents = new Set<string>();
  if (required(sources)) scanJson(path.join(root, sources), cursor => {
    for (const s of cursor.array<SourceRef>()) {
      addId(sourceIds, s.id, sources, fail);
      if (!nodeIds.has(s.id)) fail('reference', sources, '来源缺少节点 ' + s.id);
      if (s.parent) parents.add(s.parent);
      if (s.rawFile) need(s.rawFile, s.id);
      if (s.text !== undefined) {
        const actual = createHash('sha256').update(s.text, s.encoding === 'base64' ? 'base64' : 'utf8').digest('hex');
        if (actual !== s.hash) fail('hash', sources, '原始材料摘要不符 ' + s.id);
      } else if (!s.rawFile || s.hash !== integrity?.files[s.rawFile]) fail('hash', sources, '来源缺少原文或摘要不符 ' + s.id);
      linkTrace(s.trace, sources);
      versions.set(s.id, { hash: s.hash, length: s.text?.length ?? s.bytes });
    }
    for (const id of parents) if (!sourceIds.has(id)) fail('reference', sources, '缺少父来源 ' + id);
  }, fail);
  nodeIds.clear();

  if (required(review)) scanJson(path.join(root, review), cursor => {
    const keys = new Set<string>(), annotations = new Set<string>(), cases = new Set<string>();
    let read = 0, verified = 0;
    for (const key of cursor.keys()) {
      addId(keys, key, review, fail);
      if (key === 'coverage') {
        for (const id of cursor.keys()) {
          const row = cursor.value<ReviewLedger['coverage'][string]>(), source = versions.get(id);
          if (row.complete && !row.stale) read++;
          if (!source || source.covered || source.hash !== row.hash || !Array.isArray(row.ranges) ||
              row.ranges.some(([a, b]) => !Number.isSafeInteger(a) || !Number.isSafeInteger(b) ||
                a < 0 || b < a || (source.length !== undefined && b > source.length))) {
            fail('review', review, '覆盖记录与来源不匹配 ' + id);
          }
          if (source) source.covered = true;
        }
      } else if (key === 'annotations') {
        for (const item of cursor.array<ReviewAnnotation>()) {
          addId(annotations, item.id, review, fail);
          if (!['fact', 'observation', 'inference', 'design'].includes(item.kind) || !Array.isArray(item.sources))
            fail('review', review, '结论类别或依据无效 ' + item.id);
        }
      } else if (key === 'cases') {
        for (const item of cursor.array<BehaviorCase>()) {
          addId(cases, item.id, review, fail);
          for (const run of item.runs ?? []) {
            if (!BEHAVIOR_BASELINES.includes(run.baseline) || run.caseId !== item.id || !Array.isArray(run.observations))
              fail('review', review, '运行记录与对照用例不符 ' + item.id);
            for (const observation of run.observations) linkTrace(observation.trace, review);
          }
          if (verifiedRun(item, manifest, id => versions.get(id)?.hash)) verified++;
        }
      } else if (key === 'progress') report.review = cursor.value<ReviewProgress>();
      else if (['questions', 'conflicts', 'links', 'queue', 'staleCases', 'resolved', 'subjective'].includes(key)) {
        for (const _ of cursor.array()) { /* validate, release and continue */ }
      } else if (key === 'context') {
        for (const _ of cursor.keys()) cursor.value();
      } else cursor.value();
    }
    const progress = report.review;
    if (!progress || !['coverage', 'annotations', 'cases', 'questions', 'conflicts'].every(k => keys.has(k))) {
      fail('review', review, '缺少进度、覆盖、结论、问题、分歧或对照记录');
      return;
    }
    for (const [id, source] of versions) if (!source.covered) fail('review', review, '缺少覆盖记录 ' + id);
    if (progress.total !== sourceIds.size || progress.read !== read) fail('review', review, '进度计数与覆盖记录不符');
    if ((progress.engineVerified !== undefined && progress.engineVerified !== verified) ||
        (manifest.reviewVersion !== undefined && progress.verified !== undefined && progress.verified !== verified))
      fail('review', review, '引擎实跑计数与有效预测、执行记录或来源不符');
  }, fail);

  if (stream !== undefined && (!stream || stream.file !== traces)) fail('trace', dependencies, '轨迹文件定位无效');
  if (present.has(traces)) {
    let records = 0, events = 0;
    try {
      for (const row of readJsonLines<TraceRecord>(path.join(root, traces))) {
        if (!row || typeof row.caseId !== 'string' || typeof row.opening !== 'string' || typeof row.phase !== 'string' ||
            !Array.isArray(row.trace) || row.trace.some(e => !e || ![e.kind, e.moduleId, e.event, e.scope].every(v => typeof v === 'string')
              || !Array.isArray(e.path) || e.path.some(p => typeof p !== 'string'))) {
          fail('trace', traces, '轨迹结构无效，记录 ' + records);
        } else {
          if ((traceEnds.get(records) ?? 0) > row.trace.length) fail('trace', traces, '事件位置越界，记录 ' + records);
          events += row.trace.length;
        }
        traceEnds.delete(records++);
      }
    } catch (error) { fail('unreadable', traces, (error as Error).message); }
    if (stream && (stream.records !== records || stream.events !== events)) fail('trace', traces, '记录数或事件数与依赖图不符');
    report.traceFile = { file: traces, records, events };
  } else if (stream) fail('missing', traces, '依赖图引用的轨迹不存在');
  for (const record of traceEnds.keys()) fail('trace', traces, '缺少轨迹记录 ' + record);
  return sourceIds;
}

function includesOf(root: LogicNode): Set<string> {
  const out = new Set<string>();
  const stack = [root];
  while (stack.length) {
    const node = stack.pop()!;
    if (Array.isArray(node)) { node.forEach(v => stack.push(v)); continue; }
    if (!isPlainObject(node) || 'quote' in node) continue;
    const call = (node as Record<string, Json>).host;
    if (Array.isArray(call) && call[0] === 'include' && isPlainObject(call[1])) { const id = ((call[1] as Record<string, Json>).quote as Record<string, Json> | undefined)?.id; if (typeof id === 'string') out.add(id); }
    Object.values(node as Record<string, Json>).forEach(v => stack.push(v));
  }
  return out;
}
