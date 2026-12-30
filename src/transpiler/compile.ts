/** Source card → compiled pack: every piece of the card ends up in a file, a rule, or the pending list. */
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, writeFileSync, existsSync, readFileSync, renameSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { TemplateHost } from '../core/template-env';
import { capabilityCatalog, PackStore, type LoadedPack } from '../core/packs';
import { layerPack, mappedOps, syncMappings } from '../core/effective-pack';
import { projectPrimary, rootOf, sameStore, storeRef, storeTree, type ScopedOp } from '../core/state';
import { TextIndex } from '../shared/text';
import { hashFile, insidePack, packVersions } from '../shared/gate';
import { presetBlocks } from '../shared/prompts';
import type { CardMechanism, DependencyGraph, ReviewLedger, TaskProgress } from '../shared/evolution';
import { primaryStore, type SandboxOptions } from '../sandbox/protocol';
import { inspect, isPlainObject, type Json, type LogicNode, type LogicTemplate } from '../shared/logic';
import {
  PACK_FILES, PACK_SPEC, SYSTEM_LABEL, type FieldRule, type LedgerRecord, type LoreRecord, type OpeningRecord, type PackCsp, type PackManifest, type PendingItem, type RegexRecord, type SchemaFile, type SectionRecord, type StateFile, type TaskRecord, type UiFile, type VariableSystem, type VerifyFile,
} from '../shared/pack';
import { layoutOf, layoutWriter, shellResidue, type LayoutRecord } from '../shared/layout';
import { LOOKS, type CardLook } from '../shared/looks';
import { applyOp } from '../shared/state-ops';
import { mergeTrees } from '../shared/values';
import type { SourceCard, SourceEntry } from './card-reader';
import { fieldsFromSchema, mergeFields, pathKey, schemaFromFields } from './fields';
import { detectLibraries, prepareBundle, prepareMarkup, prepareScript, scanOrigins, type FrontNote, type FrontResult } from './frontend';
import type { CompileIssue, SymbolBinding } from './js-frontend';
import type { AffordanceRecord } from '../shared/abilities';
import { DROP_REASONS, overlayDefinitions, type Overlay } from './overlay';
import { adaptSource, blocksReadBy, classifyLore, createRewriter, harvestGuide, stripHostConfig, isStateDump, mapLiteralText, relaysIn, RESIDUE } from './protocol';
import { buildReferenceScenarios, compareWithReference, type ReferenceReport } from './reference';
import { scanPackShells, type ShellFinding } from './audit';
import { findAffordances, findEvidence, mergeAffordances } from './harness';
import { buildSourceIndex, writeSourceIndex } from './source-index';
import { buildDependencyGraph, writeDependencyGraph } from './dependency';
import { readTraces, traceCases, TraceWriter, writeJsonFile } from './trace-store';
import { compileMechanism, MechanismCompileError } from './incremental';
import { mergeReview, readReview, verifyCases, type ReviewSession } from './review';
import { planLook } from './look';
import { compileFind, kindOf, needsOf, planViews, scopeOf } from './regexes';
import { acceptedBySchema, collectScripts, compileScripts, functionManifest, keepsState, type ProbeCoverage, type ScriptPlan, type Scenario } from './scripts';
import { compileExpression, compilePreset, compileText, type CompiledText } from './template-compiler';
import { openingStores, planVariables, readOpening, unwrapPairs, type OpeningPlan } from './variables';

type Tree = Record<string, Json>;

export interface CompileOptions extends SandboxOptions {
  overlay?: Overlay; id?: string; concurrency?: number; log?: (line: string) => void;
  ledger?: ReviewLedger | string; onCase?: (item: ProbeCoverage) => void;
  onTask?: (progress: TaskProgress) => void; scenarios?: Scenario[];
}
export interface CompiledPack {
  manifest: PackManifest; files: Map<string, string | Uint8Array>; pending: PendingItem[];
  ledger: LedgerRecord[]; verify: VerifyFile; reference: ReferenceReport | null;
  review: ReviewSession; coverage: ProbeCoverage[]; traces: ScriptPlan['traces'];
  tracePath?: string; dependencies?: DependencyGraph;
  /** Release the compiler's private staging files if not publishing via writePack. */
  dispose?: () => void;
}

/** Extension keys whose content is compiled elsewhere or belongs to the original host. */
const HANDLED_EXTENSIONS = new Set(['tavern_helper', 'TavernHelper_scripts', 'TavernHelper_characterScriptVariables', 'regex_scripts', 'xiaobaix-tasks', 'depth_prompt', 'world', 'talkativeness', 'fav', 'lwb-state3']);
const HINTS: Record<string, { hint: string; resolve: string }> = {
  'external-symbol': { hint: '模板引用了外部注入的名字。找到给它赋值的脚本，把计算式写成表达式', resolve: 'symbols.<名字>.js / .value / .logic' },
  'missing-entry': { hint: '引用的条目在卡里不存在，补上条目或改写引用', resolve: 'entries.<条目 id>.text' },
  'dynamic-template': { hint: '运行时才拼出来的模板；把可能的分支写成普通条件', resolve: 'entries.<条目 id>.text' },
  'host-api': { hint: '用到了宿主专属接口；改写成变量读写或引擎能力', resolve: 'entries.<条目 id>.text 或 scripts.<脚本 id>.code' },
  syntax: { hint: '原文脚本本身有语法错误；按作者意图修正', resolve: 'entries.<条目 id>.text' },
  residue: { hint: '仍残留单回复变量协议的写法；改成对 state 参数的说明', resolve: 'entries.<条目 id>.text' },
  'init-unparseable': { hint: '把初始变量写成 JSON', resolve: 'state.initial' },
  'regex-invalid': { hint: '正则无法解析；修正表达式', resolve: 'regexes.<正则 id>.find' },
  'reference-mismatch': { hint: '编译结果与原模板引擎输出不一致；改写原文里有歧义的写法', resolve: 'entries.<条目 id>.text' },
  'host-panel-entangled': { hint: '自检面板与功能代码耦合；给出去掉自检后的代码', resolve: 'scripts.<脚本 id>.code 或 regexes.<正则 id>.replace' },
};

const clip = (text: string, size = 220) => text.replace(/\s+/g, ' ').trim().slice(0, size);
const sha = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
const bytes = (data: string | Uint8Array) => (typeof data === 'string' ? Buffer.byteLength(data) : data.byteLength);

export function slugOf(name: string, hash: string): string {
  const slug = name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return slug.length >= 3 ? slug : `card-${hash.slice(0, 8)}`;
}

// Keep Map.get/iteration for API consumers. Publication and hashing never materialize the audit files.
class PackFiles extends Map<string, string | Uint8Array> {
  readonly streamed = new Map<string, string>();
  constructor(readonly scratch: string) { super(); }
  stage(name: string) {
    const file = insidePack(this.scratch, name);
    if (!file) throw new Error('资源路径越出卡包 ' + name);
    super.set(name, '');
    this.streamed.set(name, file);
    return file;
  }
  override set(name: string, data: string | Uint8Array) {
    this.streamed.delete(name);
    return super.set(name, data);
  }
  override get(name: string) {
    const file = this.streamed.get(name);
    return file && this.has(name) ? readFileSync(file, 'utf8') : super.get(name);
  }
  override *entries(): MapIterator<[string, string | Uint8Array]> {
    for (const name of this.keys()) yield [name, this.get(name)!];
  }
  override [Symbol.iterator]() { return this.entries(); }
  override *values(): MapIterator<string | Uint8Array> {
    for (const name of this.keys()) yield this.get(name)!;
  }
  override forEach(callback: (value: string | Uint8Array, key: string, map: Map<string, string | Uint8Array>) => void, self?: unknown) {
    for (const [name, value] of this) callback.call(self, value, name, this);
  }
  digest(name: string) {
    const file = this.streamed.get(name);
    return file ? hashFile(file) : sha(this.get(name)!);
  }
}

const scratchDirs = new Set<string>();
function release(dir: string) {
  if (scratchDirs.has(dir)) {
    rmSync(dir, { recursive: true, force: true });
    scratchDirs.delete(dir);
  }
}
const cleanup = () => { for (const dir of scratchDirs) release(dir); };
const collected = new FinalizationRegistry<string>(release);

/** Card art without the embedded card data. */
export function stripPng(data: Uint8Array): Uint8Array {
  const buffer = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (buffer.length < 16 || buffer.readUInt32BE(0) !== 0x89504e47) return data;
  const parts = [buffer.subarray(0, 8)];
  for (let at = 8; at + 12 <= buffer.length;) {
    const size = buffer.readUInt32BE(at);
    const type = buffer.toString('latin1', at + 4, at + 8);
    if (!/^(?:tEXt|zTXt|iTXt|eXIf|tIME)$/.test(type)) parts.push(buffer.subarray(at, at + 12 + size));
    at += 12 + size;
    if (type === 'IEND') break;
  }
  return Buffer.concat(parts);
}

const plainNotes = (notes: string) => notes.replace(/<br\s*\/?>|<\/(?:p|div|li|h\d)>/gi, '\n').replace(/<(style|script)[\s\S]*?<\/\1>/gi, '').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const HOST_LINE = /酒馆助手|JS-?Slash-?Runner|Tavern\s?Helper|提示词模板|ST-?Prompt-?Template|\bMVU\b|小白X|LittleWhiteBox|SillyTavern|酒馆|扩展|插件|导入(?:本卡|角色卡|世界书)|世界书.*(?:导入|覆盖|绑定)|预设|上下文长度|流式|正则(?:脚本)?.*(?:允许|启用)|刷新页面/i;
const CREDIT_LINE = /作者|署名|授权|致谢|感谢|鸣谢|来源|版权|权利|归属|许可|转载|二创|同人|二次(?:创作|修改)|禁止|商用|license|licen[cs]ed|copyright|©|CC[- ]BY|credits?|thanks/i;
const STEP = /^(?:\d{1,2}|[一二三四五六七八九十]{1,2})\s*[.、)）．:：]|^[-*•·]\s+/;

/** Lines about setting up the old host. A list that is mostly such steps goes as a whole, heading included. */
function hostSteps(lines: string[]): Set<number> {
  const drop = new Set(lines.flatMap((line, index) => (HOST_LINE.test(line) || /换卡|新建聊天/.test(line) ? [index] : [])));
  for (let at = 0; at < lines.length; at += 1) {
    if (!STEP.test(lines[at]!)) continue;
    let end = at;
    while (end < lines.length && (STEP.test(lines[end]!) || (!lines[end] && STEP.test(lines[end + 1] ?? '')))) end += 1;
    const items = Array.from({ length: end - at }, (_, offset) => at + offset).filter((index) => lines[index]);
    if (items.filter((index) => drop.has(index)).length * 2 >= items.length) {
      items.forEach((index) => drop.add(index));
      const heading = lines.slice(0, at).findLastIndex(Boolean);
      if (heading >= 0 && /[:：]$/.test(lines[heading]!)) drop.add(heading);
    }
    at = end;
  }
  return drop;
}

export function splitNotes(notes: string): { description: string; credits: string } {
  const lines = plainNotes(notes).split(/\r?\n/).map((line) => line.trim());
  const credits = lines.filter((line) => line && CREDIT_LINE.test(line));
  const drop = hostSteps(lines);
  const description = lines.filter((line, index) => !drop.has(index) && !CREDIT_LINE.test(line));
  return { description: description.join('\n').replace(/\n{3,}/g, '\n\n').trim(), credits: credits.join('\n') };
}

/** Data keys that including entries pass along; inside the included entry they are ordinary locals. */
function passedNames(bodies: LogicTemplate[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const stack: LogicNode[] = [...bodies];
  while (stack.length) {
    const node = stack.pop()!;
    if (Array.isArray(node)) { node.forEach(child => stack.push(child)); continue; }
    if (!isPlainObject(node)) continue;
    const call = (node as Tree).host as Json[] | undefined;
    if (Array.isArray(call) && call[0] === 'include' && isPlainObject(call[1]) && isPlainObject(call[2])) {
      const id = ((call[1] as Tree).quote as Tree | undefined)?.id;
      const keys = ((call[2] as Tree).obj as Json[] | undefined)?.filter(Array.isArray).map((entry) => (entry as Json[])[0]).filter((key): key is string => typeof key === 'string') ?? [];
      if (typeof id === 'string') { const set = out.get(id) ?? new Set(); keys.forEach((key) => set.add(key)); out.set(id, set); }
    }
    Object.values(node as Tree).forEach(child => stack.push(child));
  }
  return out;
}

/** Placement hints written into entry titles by template extensions. */
function titleDirective(title: string): { flags: string[]; depth: number | null; role: LoreRecord['role'] | null } {
  const flags: string[] = [];
  const render = /\[RENDER:(BEFORE|AFTER)(?::REGEX:[^\]]*)?\]/i.exec(title);
  const generate = /\[GENERATE:(BEFORE|AFTER)(?::REGEX:[^\]]*)?\]/i.exec(title);
  if (render) flags.push(`render_${render[1]!.toLowerCase()}`);
  if (generate) flags.push(`generate_${generate[1]!.toLowerCase()}`);
  const inject = /^\s*@INJECT\s+(.+)$/i.exec(title);
  if (!inject) return { flags, depth: null, role: null };
  const options = Object.fromEntries([...inject[1]!.matchAll(/(\w+)\s*=\s*("[^"]*"|'[^']*'|[^,\s]+)/g)].map((match) => [match[1]!.toLowerCase(), match[2]!.replace(/^["']|["']$/g, '')]));
  const pos = Number(options.pos);
  const role = ['system', 'user', 'assistant'].includes(options.role ?? '') ? (options.role as LoreRecord['role']) : null;
  flags.push('inject');
  return { flags, depth: Number.isFinite(pos) ? (pos < 0 ? -pos - 1 : 999) : options.target === 'user' ? 1 : 0, role };
}

function hostEntry(entry: SourceEntry, content: string): Json {
  return {
    uid: entry.uid, name: entry.title, enabled: entry.enabled, content, probability: entry.probability,
    strategy: { type: entry.constant ? 'constant' : entry.vectorized ? 'vectorized' : 'selective', keys: entry.keys, keys_secondary: { logic: entry.logic === 'not_all' ? 'not_all' : entry.logic, keys: entry.keys2 }, scan_depth: entry.scanDepth ?? 'same_as_global' },
    position: { type: ({ before_char: 'before_character_definition', after_char: 'after_character_definition', before_examples: 'before_example_messages', after_examples: 'after_example_messages', before_note: 'before_author_note', after_note: 'after_author_note', at_depth: 'at_depth', outlet: 'outlet' })[entry.slot], role: entry.role, depth: entry.depth, order: entry.order },
    recursion: { prevent_incoming: entry.excludeRecursion, prevent_outgoing: entry.preventRecursion, delay_until: entry.delayRecursion || null }, effect: { sticky: entry.sticky || null, cooldown: entry.cooldown || null, delay: entry.delay || null }, extra: {},
  } as Json;
}

export async function compileCard(card: SourceCard, options: CompileOptions = {}): Promise<CompiledPack> {
  const dir = mkdtempSync(path.join(tmpdir(), 'pt-compile-'));
  if (!process.listeners('exit').includes(cleanup)) process.once('exit', cleanup);
  scratchDirs.add(dir);
  const files = new PackFiles(dir);
  collected.register(files, dir);
  try { return await compileInto(card, options, files); }
  catch (error) { release(dir); throw error; }
}

async function compileInto(card: SourceCard, options: CompileOptions, files: PackFiles): Promise<CompiledPack> {
  const { signal, onProgress, onCase } = options;
  signal?.throwIfAborted();
  const sources = buildSourceIndex(card);
  const rawOriginal = card;
  const prior = typeof options.ledger === 'string' ? readReview(options.ledger) : options.ledger;
  // Keep the caller's raw card intact for another overlay, or a trial without the additions.
  card = { ...card, sources, greetings: [...card.greetings], regexes: card.regexes.map(v => ({ ...v })),
    scripts: card.scripts.map(v => ({ ...v })), books: card.books.map(book => ({ ...book, entries: book.entries.map(v => ({ ...v })) })) };
  const overlay = options.overlay ?? { spec: 'paradise-overlay/v1' as const };
  const log = options.log ?? (() => undefined);
  const ledger: LedgerRecord[] = [];
  const pending: PendingItem[] = [];
  const checks: VerifyFile['checks'] = [];
  const record = (item: LedgerRecord) => { ledger.push(item); return item; };
  const hold = (code: string, source: PendingItem['source'], message: string, snippet: string, extra: Partial<PendingItem> = {}) => {
    const guide = HINTS[code] ?? { hint: '静态规则无法判断，需要人工给出等价写法', resolve: 'overlay.json' };
    pending.push({ id: `p${pending.length + 1}`, code, source, message, snippet, symbol: null, reads: [], consumers: 1, hint: guide.hint, resolve: guide.resolve.replace(/<(?:条目|正则|脚本) id>/, source.id), ...extra });
  };

  // -- Overlay on the source ------------------------------------------------------------------
  const entries = card.books.flatMap((book) => book.entries);
  const originals = new Map(entries.map(entry => [entry.id, entry.content]));
  const entryPatch = new Map(entries.map((entry) => [entry.id, patchOf(overlay.entries, entry.id, String(entry.uid), entry.title)]));
  for (const entry of entries) { const text = entryPatch.get(entry.id)?.text; if (text !== undefined) entry.content = text; }
  card.regexes.forEach((item, index) => { const patch = patchOf(overlay.regexes, `r${index + 1}`, item.id, item.name); if (patch?.find !== undefined) item.find = patch.find; if (patch?.replace !== undefined) item.replace = patch.replace; });
  card.scripts.forEach((item, index) => {
    const patch = scriptPatch(card, overlay, 's' + (index + 1), item.name);
    if (patch?.code !== undefined) item.content = patch.code;
    if (patch?.drop) item.enabled = false;
  });
  card.greetings.forEach((_text, index) => { const patch = patchOf(overlay.openings, `o${index + 1}`); if (patch?.text !== undefined) card.greetings[index] = patch.text; });

  // -- State ----------------------------------------------------------------------------------
  const plan = planVariables(card);
  // A bundle can define an initial state even for a greeting with no prose.
  while (card.greetings.length < plan.openings.length) card.greetings.push('');
  const primary = primaryStore(plan.state);
  if (overlay.state?.initial) mergeTrees(plan.state.initial, overlay.state.initial);
  for (const issue of plan.issues) if (!(issue.code === 'init-unparseable' && overlay.state?.initial)) hold(issue.code, { ...issue.source, line: 1, column: 1 }, issue.message, issue.snippet);
  log(`变量体系 ${plan.system}${plan.framework ? '（框架树）' : ''}，字段 ${plan.fields.length}`);

  // -- First pass: which names do templates expect from outside -------------------------------
  const resolveEntry = entryLookup(entries);
  const bodies = entries.map(entry => stripHostConfig(entry.title, entry.content));
  const first = bodies.map(text => compileText(text, { variables: plan.mapping, resolveEntry }));
  const presetInput = presetBlocks(card.prompts).map((preset, i) => ({
    ...preset, text: overlay.sections?.['prompt-' + (i + 1)]?.text ?? preset.text,
  }));
  const shared = compilePreset(presetInput, { variables: plan.mapping, resolveEntry,
    shared: new Set(first.flatMap((item) => [...item.definitions])) }).shared;
  const passed = passedNames(first.map((item) => item.body));
  const symbols: Record<string, SymbolBinding> = Object.create(null);
  for (const [name, item] of Object.entries(overlay.symbols ?? {})) {
    if (item.logic !== undefined) symbols[name] = { kind: 'logic', node: item.logic };
    else if (item.js !== undefined) {
      const compiled = compileExpression(item.js, { variables: plan.mapping, resolveEntry, shared });
      compiled.issues.forEach((issue) => hold(issue.code, { kind: 'fragment', id: `symbols.${name}`, title: name, line: issue.line, column: issue.column }, `overlay 里 ${name} 的表达式：${issue.message}`, issue.snippet));
      symbols[name] = { kind: 'logic', node: compiled.node };
    } else symbols[name] = { kind: 'const', value: item.value ?? null };
  }
  const sectionSources = sourceSections(card, presetInput);
  const external = new Set([...first.flatMap((item) => [...item.externals]), ...sectionSources.flatMap((item) => [...compileText(item.source, { variables: plan.mapping, resolveEntry, shared }).externals]), ...card.greetings.flatMap((text) => [...compileText(text, { variables: plan.mapping, resolveEntry, shared }).externals])]);
  const wanted = new Set([...external].filter((name) => !(name in symbols) && ![...passed.values()].some((set) => set.has(name))));

  // -- Front end ------------------------------------------------------------------------------
  const extensionKeys = Object.keys(card.extensions).filter((key) => !HANDLED_EXTENSIONS.has(key) && key !== 'lwb-state3');
  const front = { notes: [] as FrontNote[] };
  const takeFront = (result: Pick<FrontResult, 'notes' | 'issues'>, source: Omit<PendingItem['source'], 'line' | 'column'>) => {
    front.notes.push(...result.notes);
    result.issues.forEach((issue) => hold(issue.code, { ...source, line: issue.line, column: 1 }, issue.message, issue.snippet));
  };
  const greetings = card.greetings.map((text, index) => { const result = prepareMarkup(text, `开场 ${index + 1}`); takeFront(result, { kind: 'opening', id: `o${index + 1}`, title: `开场 ${index + 1}` }); return result.text; });
  const replaces = card.regexes.map((item, index) => { if (item.promptOnly && !item.markdownOnly) return item.replace; const result = prepareMarkup(item.replace, item.name); takeFront(result, { kind: 'regex', id: `r${index + 1}`, title: item.name }); return result.text; });
  const bundles = extensionKeys.map((key) => { const result = prepareBundle(card.extensions[key], key); takeFront(result, { kind: 'extension', id: key, title: key }); return { key, value: result.value, texts: result.texts }; });
  const frontText = [...greetings, ...replaces, ...bundles.flatMap((item) => item.texts)].join('\n');

  // -- Scripts --------------------------------------------------------------------------------
  const openingsRead = greetings.map((text, index) => ({ compiled: compileText(text, { variables: plan.mapping, resolveEntry, shared, symbols }), read: readOpening(text, plan, index) }));
  // A validator and `[value, "note"]` pairs exclude each other: its host would turn every update down. The notes are kept on their own, so the values can be plain.
  if (Object.keys(plan.state.notes).length) {
    const written = [plan.state.initial, ...openingsRead.flatMap((item) => (item.read.init ? [item.read.init] : []))].filter((tree) => Object.keys(tree).length);
    const plain = written.map((tree) => unwrapPairs(tree, plan.state.notes) as Tree);
    const verdict = await acceptedBySchema(card, plan, [...written, ...plain], { signal, onProgress });
    const count = (list: boolean[]) => list.filter(Boolean).length;
    if (verdict && count(verdict.slice(written.length)) > count(verdict.slice(0, written.length))) {
      plan.state.initial = unwrapPairs(plan.state.initial, plan.state.notes) as Tree;
      plan.state.stores![primary.system]![primary.scope] = plan.state.initial;
      for (const { read } of openingsRead) if (read.init) {
        read.init = unwrapPairs(read.init, plan.state.notes) as Tree;
        if (read.stores?.[primary.system]) read.stores[primary.system]![primary.scope] = read.init;
      }
      record({ id: 'state#pairs', kind: 'fragment', title: '变量说明', status: 'merged', target: PACK_FILES.schema, reason: '「[值, 说明]」写法和卡内字段校验互相冲突，会让每次更新都被拒绝；值已还原，说明留在字段表里', before: 0, after: 0 });
    }
  }
  const openingPatch = (read: OpeningPlan, id: string) => patchOpening(read, id, primary, plan.state, overlay);
  const sampleOf = (read: OpeningPlan, id: string, ops: ScopedOp[], dynamic = false) => {
    const stores = openingStores(plan.state.stores ?? {}, read);
    const space = { primary, stores };
    const tree = structuredClone(read.init ?? storeTree(stores, primary));
    if (plan.framework && Object.keys(stores.native?.chat ?? {}).length) tree.$vars = structuredClone(stores.native!.chat!);
    const mappings = plan.state.mappings ?? [];
    syncMappings(tree, mappings, undefined, space);
    for (const [i, op] of mappedOps(ops, mappings, primary).entries()) try {
      applyOp(rootOf(tree, space, op, true), op, { create: !plan.strict || !sameStore(storeRef(op, primary), primary) });
    } catch (error) {
      const message = id + '.ops[' + i + '] ' + (error as Error).message;
      if (dynamic) log(message);
      else hold('opening-op', { kind: 'opening', id, title: id, line: 1, column: 1 }, message, JSON.stringify(op), { resolve: 'openings.' + id + '.text' });
    }
    syncMappings(tree, mappings, undefined, space);
    projectPrimary(tree, space);
    return { id, tree, stores, prose: read.prose };
  };
  const samples = openingsRead.map(({ read, compiled }, i) => {
    const id = 'o' + (i + 1);
    openingPatch(read, id);
    if (compiled.hasScript && !compiled.issues.length && !compiled.includes.size) {
      try {
        const { tree, stores } = sampleOf(read, id, []);
        const host = new TemplateHost({ framework: plan.framework, primary, tree, stores,
          globals: structuredClone(plan.state.globals), user: '玩家', char: card.name, chat: [], lore: [],
          book: card.books[0]?.name ?? '', symbols: {}, card: {}, seed: 'verify', now: 0, signal });
        const text = host.text({ text: greetings[i]!, body: compiled.body });
        const rendered = openingPatch(readOpening(text, plan, i), id);
        if (rendered.errors.length) throw new Error(rendered.errors.join('；'));
        return sampleOf(rendered, id, rendered.ops, true);
      } catch (error) {
        signal?.throwIfAborted();
        log(id + ' 动态开场试读未完成 ' + (error as Error).message);
      }
    }
    return sampleOf(read, id, compiled.hasScript ? read.bundleOps : read.ops);
  });
  if (!samples.length) samples.push(sampleOf(openingPatch(readOpening('', plan), 'o1'), 'o1', []));
  const trees = samples.map(sample => sample.tree);
  // Preserve every opening for probes. Only validate a schema against supplied state.
  const initialSamples = samples.flatMap(({ id, tree }) => {
    const { $vars: _vars, ...rest } = tree;
    const state = plan.framework ? rest : tree;
    return Object.keys(state).length ? [{ id, state }] : [];
  });
  log(`编译脚本 ${card.scripts.length} 个…`);
  const writerTrace = new TraceWriter(files.stage(PACK_FILES.traces));
  let scripts: ScriptPlan;
  try {
    scripts = await compileScripts(card, plan, { rawOriginal, wanted, trees: initialSamples.map(sample => sample.state),
      prose: samples[0]!.prose, frontText, openings: samples, scenarios: options.scenarios, signal, onProgress, onCase,
      onTrace: row => { writerTrace.append(row); } });
  } catch (error) { writerTrace.abort(); throw error; }
  const traceFile = writerTrace.finish();
  log('构建依赖图，轨迹事件 ' + traceFile.events);
  const dependencies = buildDependencyGraph(card, sources, readTraces(writerTrace.file), { traceFile });
  log('依赖图完成，语义边 ' + dependencies.edges.length);
  const evidence = findEvidence(sources, dependencies);
  for (const name of scripts.symbols.keys()) if (!(name in symbols)) symbols[name] = { kind: 'logic', node: { derived: [name] } };
  for (const issue of scripts.issues) {
    if (issue.code === 'slice-mismatch') { record({ id: `${issue.unit.id}#slice`, kind: 'fragment', title: issue.unit.title, status: 'merged', target: null, reason: issue.message, before: 0, after: 0 }); continue; }
    hold(issue.code, { kind: 'script', id: issue.unit.id, title: issue.unit.title, line: issue.line, column: 1 }, issue.message, issue.snippet, { symbol: issue.symbol, resolve: `scripts.${issue.unit.id}.code` });
  }

  // -- Text -----------------------------------------------------------------------------------
  const system: VariableSystem = plan.system === 'none' && scripts.scripts.some((item) => item.program && keepsState(item.program.code)) ? 'script' : plan.system;
  const blocks = blocksReadBy(scripts.scripts.filter((item) => item.program).map((item) => item.program!.code));
  const rewriter = createRewriter(plan.framework, blocks);
  const guides: FieldRule[][] = [];
  const compileSource = (source: string, locals?: Iterable<string>, preset?: CompiledText): CompiledText & { derived: string[] } => {
    const adapted = preset ? { text: source, notes: [] } : adaptSource(source);
    rewriter.notes.push(...adapted.notes);
    const result = preset ?? compileText(adapted.text, { variables: plan.mapping, resolveEntry, shared, symbols, locals: locals ? [...locals] : undefined });
    if (result.kind === 'template') result.body = mapLiteralText(result.body, rewriter.text);
    else result.text = rewriter.text(result.text);
    const derived = new Set<string>();
    for (const [node, asTemplate] of [[result.body, true], ...result.decorators.when.map((item) => [item, false])] as [LogicNode, boolean][]) {
      try { inspect(node, asTemplate).derived.forEach((name) => derived.add(name)); } catch (error) { result.issues.push({ code: 'unsupported', message: (error as Error).message, line: 1, column: 1, snippet: '' }); }
    }
    return Object.assign(result, { derived: [...derived] });
  };
  const literalOf = (body: LogicTemplate) => { const parts: string[] = []; mapLiteralText(body, (text) => { parts.push(text); return text; }); return parts.join(''); };
  const report = (issues: CompileIssue[], source: Omit<PendingItem['source'], 'line' | 'column'>, resolve: string) => {
    const seen = new Set<string>();
    for (const issue of issues) {
      const key = `${issue.code}|${issue.symbol ?? issue.message}`;
      if (seen.has(key)) continue;
      seen.add(key);
      hold(issue.code, { ...source, line: issue.line, column: issue.column }, issue.message, issue.snippet, { symbol: issue.symbol ?? null, consumers: issues.filter((item) => `${item.code}|${item.symbol ?? item.message}` === key).length, ...(issue.code === 'external-symbol' ? { resolve: `symbols.${issue.symbol}` } : { resolve }) });
    }
  };

  const loreSwitches = scripts.scripts.some((item) => item.program?.uses.some((name) => /worldbook|lorebook/i.test(name))) || /(?:update|replace)Worldbook|setLorebookEntries/.test(frontText);
  const lore: LoreRecord[] = [];
  const cases = new Map<string, { record: LoreRecord; source: string; includes: string[]; nativeRewrite?: boolean }>();
  for (const [index, entry] of entries.entries()) {
    const source = { kind: 'lore' as const, id: entry.id, title: entry.title };
    const original = originals.get(entry.id)!;
    const before = original.length;
    const settle = (status: LedgerRecord['status'], reason: string, target: string | null, after = 0) => record({ id: entry.id, kind: 'lore', title: entry.title, status, target, reason, before, after });
    const patch = entryPatch.get(entry.id);
    if (patch?.drop) { settle('superseded', `${DROP_REASONS[patch.drop]}（${patch.note}）`, null); continue; }
    if (plan.absorbed.has(entry.id)) { settle('merged', plan.absorbed.get(entry.id)!, PACK_FILES.state); continue; }
    const body = bodies[index]!;
    if (entry.content.trim() && !body.trim()) { settle('superseded', DROP_REASONS['host-config'], null); continue; }
    if (isStateDump(body)) { settle('superseded', '只转述整棵状态树；引擎的状态通道每回合都带', PACK_FILES.state); continue; }
    const compiled = compileSource(body, passed.get(entry.id));
    const text = compiled.kind === 'template' ? literalOf(compiled.body) : compiled.text;
    const kind = patch?.kind ?? classifyLore(entry.title, entry.content, plan.framework ? undefined : new Set(blocks));
    if (kind === 'state-guide') guides.push(harvestGuide(compiled.kind === 'template' ? compiled.body : compiled.text));
    if (!entry.content.trim() && entry.enabled) settle('reused', '原卡里就是空条目', PACK_FILES.lore);
    const problems = [...compiled.issues];
    const residue = RESIDUE.exec(text);
    if (residue && !problems.length) problems.push({ code: 'residue' as CompileIssue['code'], message: `改写后仍有单回复协议残留：${residue[0]}`, line: 1, column: 1, snippet: text.slice(Math.max(0, residue.index - 80), residue.index + 160) });
    const reachable = entry.enabled || loreSwitches || first.some((item) => item.includes.has(entry.id));
    const locked = problems.length && !reachable ? clip(problems.map((item) => item.message).join('；')) : undefined;
    if (problems.length && reachable) report(problems, source, `entries.${entry.id}.text`);
    const item = loreRecord(entry, kind, compiled, text, compiled.derived, locked);
    lore.push(item);
    const nativeRewrite = patch?.mode === 'native-rewrite';
    if (!compiled.issues.length && (compiled.hasScript || (!nativeRewrite && patch?.text !== undefined && /<%/.test(original)))) {
      const includes = new Set(compiled.includes);
      if (!nativeRewrite && original !== body) for (const target of compileText(original, { variables: plan.mapping, resolveEntry }).includes) includes.add(target);
      cases.set(entry.id, { record: item, source: body, includes: [...includes], ...(nativeRewrite ? { nativeRewrite: true } : {}) });
    }
    if (!entry.content.trim() && entry.enabled) continue;
    const logic = compiled.kind === 'template' || compiled.decorators.when.length > 0;
    const rewriteNote = nativeRewrite ? `原生改写${logic ? '并编译为引擎规则' : ''}（${patch!.note}）` : '';
    settle(problems.length ? (locked ? 'kept-disabled' : 'pending') : !entry.enabled ? 'kept-disabled' : logic || nativeRewrite ? 'compiled' : 'reused', problems.length ? clip(problems[0]!.message) : !entry.enabled ? '原卡里就是关闭的，开关可用' : rewriteNote || (logic ? '条件与模板已编译为引擎规则' : '原文收录'), PACK_FILES.lore, text.length);
  }

  const sections: SectionRecord[] = [];
  const presets = compilePreset(presetInput, { variables: plan.mapping, resolveEntry, shared, symbols }).blocks;
  for (const item of sectionSources) {
    const patch = overlay.sections?.[item.id];
    if (patch?.drop) { record({ id: item.id, kind: item.id.startsWith('prompt-') ? 'prompt' : 'field', title: item.title, status: 'superseded', target: null, reason: `${DROP_REASONS[patch.drop]}（${patch.note}）`, before: item.source.length, after: 0 }); continue; }
    const block = item.id.startsWith('prompt-') ? presets[Number(item.id.slice(7)) - 1] : undefined;
    const compiled = compileSource(patch?.text ?? item.source, undefined, block?.compiled);
    if (compiled.issues.length) report(compiled.issues, { kind: 'field', id: item.id, title: item.title }, `sections.${item.id}.text`);
    const text = compiled.kind === 'template' ? literalOf(compiled.body) : compiled.text;
    sections.push({ id: item.id, title: item.title, role: item.role, depth: item.depth, text, body: compiled.kind === 'template' ? compiled.body : null, derived: compiled.derived,
      ...(block && { preset: block.preset }) });
    record({ id: item.id, kind: item.id.startsWith('prompt-') ? 'prompt' : 'field', title: item.title, status: compiled.issues.length ? 'pending' : compiled.kind === 'template' ? 'compiled' : 'reused', target: PACK_FILES.sections, reason: compiled.kind === 'template' ? '宏与条件已编译' : '原文收录', before: item.source.length, after: text.length });
  }

  // -- Replacement rules, panels, openings ----------------------------------------------------
  const regexes: (RegexRecord & { body: string })[] = card.regexes.map((item, index) => {
    const id = `r${index + 1}`;
    const patch = patchOf(overlay.regexes, id, item.id, item.name);
    const body = replaces[index]!;
    const kind = kindOf(body);
    const scope = scopeOf(item);
    const { error } = compileFind(item.find);
    if (error && item.enabled) hold('regex-invalid', { kind: 'regex', id, title: item.name, line: 1, column: 1 }, `正则无法解析：${error}`, item.find);
    const file = body.length > 1200 ? `ui/regexes/${id}.txt` : null;
    if (file) files.set(file, body);
    record({ id, kind: 'regex', title: item.name, status: patch?.drop ? 'superseded' : error && item.enabled ? 'pending' : item.enabled ? (scope === 'prompt' ? 'compiled' : 'reused') : 'kept-disabled', target: file ?? PACK_FILES.regexes, reason: patch?.drop ? `${DROP_REASONS[patch.drop]}（${patch.note}）` : !item.enabled ? '原卡里就是关闭的' : ({ display: '显示层替换', prompt: '编入回合包的历史正文整理', both: '显示与历史正文都作用', store: '落盘前整理正文' })[scope], before: item.replace.length, after: body.length });
    return { id, title: item.name, find: item.find, replace: file ? '' : body, file, trim: item.trim, placement: item.placement, enabled: item.enabled && !patch?.drop && !error, scope, minDepth: item.minDepth, maxDepth: item.maxDepth, substitute: item.substitute, kind, needs: needsOf(body, extensionKeys), body };
  });
  const openings: OpeningRecord[] = card.greetings.map((_text, index) => {
    const id = `o${index + 1}`;
    const raw = greetings[index]!;
    const { compiled, read } = { compiled: compileText(raw, { variables: plan.mapping, resolveEntry, shared, symbols }), read: openingsRead[index]!.read };
    const facts = openingFacts(raw);
    const title = patchOf(overlay.openings, id)?.title ?? openingTitle(raw, read.prose, index, facts);
    if (compiled.issues.length) report(compiled.issues, { kind: 'opening', id, title }, `openings.${id}.text`);
    if (!compiled.hasScript) read.errors.forEach((message) => hold('opening-protocol', { kind: 'opening', id, title, line: 1, column: 1 }, '开场里的变量写法无法解析：' + message, '', { resolve: 'openings.' + id + '.text' }));
    const prose = read.prose.replace(/```[\s\S]*?```/g, '').replace(/<(style|script)\b[\s\S]*?<\/\1>/gi, '').trim();
    const bare = prose.replace(/<[^>]*>|\[[^\]\n]{2,40}\]/g, '').trim();
    // A greeting that is nothing but a mark is a mount point: either a display rule or one of the card's page scripts fills it.
    const mounted = !bare && Boolean(raw.trim()) && card.scripts.some((item) => item.enabled);
    const panel = mounted || regexes.some((item) => item.enabled && item.kind === 'panel' && item.scope !== 'prompt' && compileFind(item.find).regex?.test(raw)) || /<(?:!doctype|html|script|iframe)\b/i.test(raw);
    record({ id, kind: 'opening', title, status: compiled.issues.length ? 'pending' : compiled.hasScript ? 'compiled' : 'reused', target: PACK_FILES.openings, reason: panel ? '由原卡界面呈现，自定义入口完整保留' : '原文收录，变量改为初始状态', before: card.greetings[index]!.length, after: raw.length });
    return { id, title, raw, body: compiled.hasScript ? compiled.body : null, prose: bare ? prose : '', init: read.init, ops: read.ops as unknown as Json[],
      ...(read.stores && { stores: read.stores, storeMode: read.storeMode }),
      ...(read.bundleOps.length && { bundleOps: read.bundleOps as unknown as Json[] }), panel: panel && bare.length < 200, ...(facts.length ? { facts } : {}) };
  });
  card.groupGreetings.forEach((text, index) => record({ id: `g${index + 1}`, kind: 'opening', title: `群聊开场 ${index + 1}`, status: 'kept-disabled', target: 'ui/card.json', reason: '群聊专用，单人剧情不出现', before: text.length, after: text.length }));
  if (!openings.length) openings.push({ id: 'o1', title: '自由开局', raw: '', body: null, prose: '', init: null, ops: [], panel: false });

  // -- Scripts and data -----------------------------------------------------------------------
  const uiScripts: UiFile['scripts'] = [];
  const frameworks = new Set<string>();
  for (const item of scripts.scripts) {
    const patch = scriptPatch(card, overlay, item.unit.id, item.unit.title);
    if (patch?.drop) { record({ id: item.unit.id, kind: item.unit.origin === 'task' ? 'task' : 'script', title: item.unit.title, status: 'superseded', target: null, reason: `${DROP_REASONS[patch.drop]}（${patch.note}）`, before: item.unit.code.length, after: 0 }); continue; }
    if (item.program) files.set(item.program.file, item.program.code);
    if (item.page || !item.unit.enabled) {
      const file = `ui/scripts/${item.unit.id}.js`;
      const result = prepareScript(item.pageOnlyCode ? item.layers!.pageCode : item.unit.code, item.unit.title);
      takeFront(result, { kind: 'script', id: item.unit.id, title: item.unit.title });
      files.set(file, result.text);
      uiScripts.push({ id: item.unit.id, title: item.unit.title, file, enabled: item.unit.enabled, buttons: item.unit.buttons,
        data: item.unit.data, needs: needsOf(result.text, extensionKeys), nativeButtons: item.nativeButtons, pageOnlyCode: item.pageOnlyCode,
        native: !item.pageOnlyCode && (Boolean(item.program) || item.roles.has('framework')) });
      if (item.roles.has('framework')) frameworks.add(file);
      item.target ??= file;
    }
    record({ id: item.unit.id, kind: item.unit.origin === 'task' ? 'task' : 'script', title: item.unit.title, status: pending.some((entry) => entry.source.kind === 'script' && entry.source.id === item.unit.id) ? 'pending' : item.status, target: item.target, reason: item.reason, before: item.unit.code.length, after: item.program?.bytes ?? (item.page ? item.unit.code.length : 0) });
  }
  const programs = scripts.scripts.filter((item) => item.program && files.has(item.program.file)).map((item) => { const { code: _code, ...rest } = item.program!; return rest; });
  const tasks: TaskRecord[] = programs.filter((item) => item.uses.some((name) => /^generate/.test(name))).map((item) => ({ id: `task-${item.id}`, title: item.title, program: item.id, phases: item.phases, note: '原卡在后台另起一次生成；这里登记为任务，由你或委派的子代理给出答案后再结算' }));
  const pageText = [frontText, ...uiScripts.filter((item) => item.enabled && !frameworks.has(item.file)).map((item) => files.get(item.file) as string)];
  for (const item of bundles) {
    const file = 'ui/bundles/' + sha(JSON.stringify(item.key)) + '.json.gz';
    const json = JSON.stringify(item.value);
    files.set(file, gzipSync(json, { level: 9 }));
    const used = regexes.some((entry) => entry.needs.includes(item.key)) || uiScripts.some((entry) => entry.needs.includes(item.key));
    record({ id: item.key, kind: 'extension', title: item.key, status: 'reused', target: file, reason: used ? '原卡界面的数据包，按需载入' : '随包保存，界面读取时可用', before: json.length, after: json.length });
  }
  for (const key of Object.keys(card.extensions)) if (HANDLED_EXTENSIONS.has(key)) record({ id: key, kind: 'extension', title: key, status: 'merged', target: null, reason: key === 'world' || key === 'talkativeness' || key === 'fav' ? '宿主绑定信息，包内世界书已直接关联' : '内容已逐条编译', before: 0, after: 0 });

  // -- Assets ---------------------------------------------------------------------------------
  const assets: UiFile['assets'] = [];
  let avatar: string | null = null;
  if (card.avatar) {
    avatar = `assets/cover.${({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif' } as Record<string, string>)[card.avatar.mime] ?? 'png'}`;
    files.set(avatar, stripPng(card.avatar.data));
  }
  card.assets.forEach((item, index) => {
    if (!item.data) { record({ id: `a${index + 1}`, kind: 'asset', title: item.name || item.uri, status: 'reused', target: null, reason: /^https?:/.test(item.uri) ? '外部素材，按原地址载入' : '随卡声明的默认素材', before: 0, after: 0 }); return; }
    const file = `assets/${index + 1}-${(item.name || item.type).replace(/[^\p{L}\p{N}._-]+/gu, '_').slice(0, 60)}.${item.ext || 'bin'}`;
    files.set(file, item.data);
    assets.push({ name: item.name, kind: item.type, file, mime: mimeOf(item.ext) });
    record({ id: `a${index + 1}`, kind: 'asset', title: item.name || file, status: 'reused', target: file, reason: '原样收录', before: item.data.byteLength, after: item.data.byteLength });
  });

  // -- Origins, views, schema -----------------------------------------------------------------
  const origins = scanOrigins([...pageText, ...(overlay.mechanisms ?? []).flatMap(m =>
    Array.isArray(m?.views) ? m.views.flatMap(v => typeof v?.html === 'string' ? [v.html] : []) : []),
    ...lore.filter((item) => /https?:\/\//.test(item.text)).map((item) => item.text)]);
  const csp: PackCsp = { resourceDomains: [], connectDomains: [], frameDomains: [], baseUriDomains: [] };
  for (const key of Object.keys(csp) as (keyof PackCsp)[]) csp[key] = [...new Set([...origins.csp[key], ...(overlay.csp?.[key] ?? [])])].sort();
  const views = planViews(regexes, greetings);
  const template = card.extensions['xiaobaix-template'] as { enabled?: boolean; template?: string } | undefined;
  if (template?.enabled && template.template) views.push({ id: `v${views.length + 1}`, role: 'message', title: '沉浸式模板', token: null, regex: null, needs: ['xiaobaix-template'] });
  const ui: UiFile = { views, scripts: uiScripts, bundles: bundles.map((item) => {
    const file = 'ui/bundles/' + sha(JSON.stringify(item.key)) + '.json.gz';
    return { key: item.key, file, bytes: bytes(files.get(file)!) };
  }), libraries: detectLibraries(pageText), media: origins.media, assets };
  const declared = scripts.schema?.jsonSchema ? fieldsFromSchema(scripts.schema.jsonSchema) : { fields: [], open: [] };
  const ranges: FieldRule[] = (scripts.schema?.ranges ?? []).map((item) => ({ path: item.path, type: item.integer ? 'integer' : 'number', min: item.min, max: item.max, origin: 'schema' }));
  const scopedFields = (fields: FieldRule[]) => fields.map(v => ({ ...v, ...storeRef(v, primary) }));
  const baseFields = mergeFields(plan.fields, ...guides.map(scopedFields), scopedFields(declared.fields), scopedFields(ranges));
  const state: StateFile = { ...plan.state, system };
  const mechanisms: CardMechanism[] = [];
  const definitions = overlayDefinitions(overlay);
  const baseFunctions: Record<string, string> = Object.create(null);
  for (const bundle of plan.bundles) for (const [name, code] of Object.entries(bundle.functions)) {
    if (Object.hasOwn(baseFunctions, name) && baseFunctions[name] !== code) {
      hold('conflict', { kind: 'extension', id: bundle.name, title: bundle.name, line: 1, column: 1 }, '函数名冲突 ' + name, name);
    } else baseFunctions[name] = code;
  }
  // All definitions can reference the functions of a later member of the same delivery.
  const functions = Object.fromEntries([baseFunctions, ...definitions.map(v => v?.functions ?? {})].flatMap(v => Object.entries(v)));
  const memberActions = [...plan.actions, ...definitions.flatMap(v => Array.isArray(v?.actions)
    ? v.actions.filter(Boolean).map(a => ({ ...a, mechanismId: v.id, memberId: a.memberId ?? a.id })) : [])];
  const memberPrograms = [...programs, ...definitions.flatMap(v => Array.isArray(v?.scripts)
    ? v.scripts.filter(Boolean).map(p => ({ id: p.id, mechanismId: v.id, memberId: p.memberId ?? p.id })) : [])];
  const memberTasks = [...tasks, ...definitions.flatMap(v => Array.isArray(v?.tasks)
    ? v.tasks.filter(Boolean).map(t => ({ ...t, mechanismId: v.id, memberId: t.memberId ?? t.id })) : [])];
  const memberViews = [...views, ...definitions.flatMap(v => Array.isArray(v?.views)
    ? v.views.filter(Boolean).map(w => ({ ...w, mechanismId: v.id, memberId: w.memberId ?? w.id })) : [])];
  const seenCases = new Set<string>();
  const locations = new Map<string, string>();
  const fnOwners = new Map(Object.keys(baseFunctions).map(name => [name, '原卡']));
  for (const [i, definition] of definitions.entries()) {
    signal?.throwIfAborted();
    const location = definition?.id === '@overlay' ? '' : 'mechanisms[' + (i - (definitions[0]?.id === '@overlay' ? 1 : 0)) + '].';
    try {
      if (mechanisms.some(m => m.id === definition?.id)) throw new MechanismCompileError([{ code: 'conflict', where: 'id', message: '重复机制 ' + definition.id }]);
      for (const name of Object.keys(definition?.functions ?? {})) {
        if (fnOwners.has(name)) throw new MechanismCompileError([{ code: 'conflict', where: 'functions.' + name, message: '函数已由 ' + fnOwners.get(name) + ' 定义' }]);
      }
      const mechanism = await compileMechanism(definition, {
        schema: baseFields, sources, functions, mechanisms, signal, onProgress: options.onTask, primary,
        actions: memberActions, programs: memberPrograms, rules: plan.rules, tasks: memberTasks, views: memberViews,
        state: state.initial, mappings: state.mappings, stores: state.stores, files: files.keys(), resources: ui.bundles.map(v => v.key),
        frontend: { variables: plan.mapping, resolveEntry, shared, symbols },
      });
      for (const test of mechanism.cases ?? []) if (seenCases.has(test.id))
        throw new MechanismCompileError([{ code: 'conflict', where: 'cases.' + test.id, message: '重复用例 ' + test.id }]);
      for (const test of mechanism.cases ?? []) seenCases.add(test.id);
      for (const name of Object.keys(mechanism.functions)) fnOwners.set(name, mechanism.id);
      locations.set(mechanism.id, location);
      mechanisms.push(mechanism);
      record({ id: mechanism.id, kind: 'fragment', title: mechanism.title, status: 'compiled', target: PACK_FILES.mechanisms,
        reason: '机制定义与绑定', before: bytes(JSON.stringify(definition)), after: bytes(JSON.stringify(mechanism)) });
    } catch (error) {
      signal?.throwIfAborted();
      if (!(error instanceof MechanismCompileError)) throw error;
      for (const item of error.issues) {
        const where = location + item.where;
        hold(item.code ?? 'mechanism', { kind: 'fragment', id: where, title: definition?.id ?? where, line: item.line ?? 1,
          column: item.column ?? 1 }, item.message, item.source ?? '', { resolve: where });
      }
    }
  }
  const fields = mergeFields(baseFields, scopedFields(mechanisms.find(m => m.id === '@overlay')?.fields ?? []));
  const primaryFields = fields.filter(v => sameStore(storeRef(v, primary), primary));
  const schema: SchemaFile = { jsonSchema: scripts.schema?.jsonSchema ?? plan.bundles.find(b => sameStore(b, primary))?.schema ?? (primaryFields.length ? schemaFromFields(primaryFields) : null), fields, open: [...new Set([...plan.open, ...declared.open])], strict: plan.strict };
  const rules = [...plan.rules, ...mechanisms.flatMap(v => v.rules)];
  const actions = [...plan.actions, ...mechanisms.flatMap(v => v.actions)];
  const dynamicViews = mechanisms.flatMap(v => v.views ?? []);
  const allTasks = [...tasks, ...mechanisms.flatMap(v => v.tasks ?? [])];
  const extensionPrograms = mechanisms.flatMap(v => v.programs);
  for (const item of extensionPrograms) files.set(item.file, item.code);
  const allPrograms = [...programs, ...extensionPrograms.map(({ code: _code, ...record }) => record)];
  // A forward declaration is not a usable target if its owner failed to compile.
  if (definitions.length !== mechanisms.length) {
    const actionIds = new Set(actions.map(a => a.id));
    const programIds = new Set(allPrograms.map(p => p.id));
    for (const m of mechanisms) {
      const missing = (suffix: string, ref: string, kind: '动作' | '模块' = '动作') => {
        if ((kind === '动作' ? actionIds : programIds).has(ref)) return;
        const where = locations.get(m.id) + suffix;
        hold('reference', { kind: 'fragment', id: where, title: m.id, line: 1, column: 1 },
          kind + '未编译成功 ' + ref, ref, { resolve: where });
      };
      for (const view of m.views ?? []) view.actions?.forEach((id, i) => missing('views.' + view.id + '.actions[' + i + ']', id));
      for (const task of m.tasks ?? []) {
        if (task.action) missing('tasks.' + task.id + '.action', task.action);
        missing('tasks.' + task.id + '.program', task.program, '模块');
      }
      for (const s of m.schedules ?? []) if (s.action) missing('schedules.' + s.key + '.action', s.action);
      for (const test of m.cases ?? []) {
        if (test.action && !actions.some(a => a.title === test.action)) missing('cases.' + test.id + '.action', test.action);
        test.steps?.forEach((step, i) => { if (step.action) missing('cases.' + test.id + '.steps[' + i + '].action', step.action); });
      }
    }
  }
  const functionFiles = functionManifest(baseFunctions);
  const codes = new Map(functionFiles.map(v => [v.name, baseFunctions[v.name]!]));
  for (const m of mechanisms) for (const item of functionManifest(m.functions)) {
    functionFiles.push(item);
    codes.set(item.name, m.functions[item.name]!);
  }
  for (const item of functionFiles) files.set(item.file, codes.get(item.name)!);
  const affordances = mergeAffordances(findAffordances(sources, allTasks, evidence), overlay.agent);
  const templateContext = { symbols, shared: [...shared], locals: Object.fromEntries([...passed].map(([id, names]) => [id, [...names]])) };

  // -- How one reply was laid out ---------------------------------------------------------------
  const layout: LayoutRecord = { ...layoutOf({ sections, lore, openings, regexes, programs: scripts.scripts.flatMap((item) => (item.program && files.has(item.program.file) ? [item.program.code] : [])), blocks, relays: [...entries.map((item) => item.content), ...sectionSources.map((item) => item.source)].flatMap(relaysIn) }), ...overlay.layout };
  layout.parts = layout.parts.map((item) => ({ ...item, title: item.title || item.name }));
  const writer = layoutWriter(layout);
  // Templates only show their tags whole once they are filled in; those are rewritten when they are handed out.
  for (const item of [...lore, ...sections]) if (!item.body) item.text = writer.text(item.text);
  if (layout.frame || layout.parts.length) record({ id: 'layout', kind: 'fragment', title: '一条回复的分块标签', status: 'compiled', target: PACK_FILES.layout, reason: `外壳由引擎代写${layout.parts.length ? `，另有 ${layout.parts.length} 项改成提交参数` : ''}；相关说明改写 ${writer.notes.length} 处`, before: 0, after: 0 });

  // -- Verification ---------------------------------------------------------------------------
  const allRecords = [...lore, ...sections.map((item) => ({ ...item, when: [] as LogicNode[] }))];
  let renders = 0;
  const failures: string[] = [];
  const wrapped: string[] = [];
  const base = scripts.symbolSamples.length ? scripts.symbolSamples : [{}];
  for (const [index, tree] of trees.entries()) {
    signal?.throwIfAborted();
    const host = new TemplateHost({ framework: plan.framework, primary, stores: structuredClone(samples[index]!.stores), tree: structuredClone(tree), globals: structuredClone(state.globals), user: '玩家', char: card.name, chat: [], lore, book: card.books[0]?.name ?? '', symbols: structuredClone(base[index % base.length]!), card: {}, seed: 'verify', now: 0, signal });
    for (const item of allRecords) {
      if ('locked' in item && item.locked || 'preset' in item && item.preset?.on === false) continue;
      renders += 1;
      try { if ('when' in item) host.when(item); const left = shellResidue(layout, writer.text(host.text(item))); if (left && !wrapped.includes(item.title)) wrapped.push(item.title); }
      catch (error) { failures.push(item.title + '：' + (error as Error).message); }
    }
  }
  const held = new Set(pending.filter((item) => item.source.kind === 'lore').map((item) => item.source.title));
  const realFailures = failures.filter((item) => ![...held].some((title) => item.startsWith(`${title}：`)));
  checks.push({ name: '模板求值', ok: realFailures.length === 0, detail: realFailures.length ? realFailures.join('；') : renders + ' 次渲染无异常' });
  if (layout.shells.length) checks.push({ name: '分块标签不再交给主笔', ok: !wrapped.length, detail: wrapped.length ? '仍要求套标签：' + wrapped.join('、') : '外壳 ' + layout.shells.map(name => '<' + name + '>').join(' ') + ' 由引擎代写' });
  let reference: ReferenceReport | null = null;
  if (cases.size) {
    const list = [...cases.values()];
    const scenarios = buildReferenceScenarios({ trees, stores: samples.map(v => v.stores), primary, symbols: base, globals: state.globals, framework: plan.framework, bodies: list.map((item) => item.record.body ?? []) });
    // Text rewriting changes wording on purpose, so the comparison uses the logic as compiled, before it.
    const raw = new Map(list.map((item) => { const again = compileText(item.source, { variables: plan.mapping, resolveEntry, shared, symbols, locals: passed.has(item.record.id) ? [...passed.get(item.record.id)!] : undefined }); return [item.record.id, { ...item, record: { ...item.record, text: again.text, body: again.kind === 'template' ? again.body : null } }]; }));
    const plainLore = entries.map((entry, index) => raw.get(entry.id)?.record ?? ({ ...(lore.find((item) => item.id === entry.id) ?? { id: entry.id, title: entry.title, uid: entry.uid, when: [], enabled: entry.enabled, slot: entry.slot, outlet: entry.outlet, order: entry.order, keys: [], keys2: [], constant: false, depth: 0 }), text: first[index]!.text, body: first[index]!.kind === 'template' ? first[index]!.body : null } as LoreRecord));
    const everything = new Map<string, { record: LoreRecord; source: string; includes: string[] }>([...entries.map((entry, index): [string, { record: LoreRecord; source: string; includes: string[] }] => [entry.id, { record: plainLore[index]!, source: entry.content, includes: [...first[index]!.includes] }]), ...raw]);
    reference = await compareWithReference([...raw.values()], everything, { framework: plan.framework, scenarios, lore: plainLore, book: card.books[0]?.name ?? '', originals, signal, onProgress });
    for (const item of reference.differences) hold('reference-mismatch', { kind: 'lore', id: item.id, title: item.title, line: 1, column: 1 }, `第 ${item.scenario + 1} 组状态下输出不同。原模板：「${clip(item.expected, 90)}」；编译后：「${clip(item.actual, 90)}」`, item.expected);
    checks.push({ name: '与原模板引擎逐字对照',
      ok: !reference.error && !reference.differences.length && !reference.targetFailed && !reference.bothFailed,
      detail: [reference.error, reference.same + ' 次对照一致', reference.differences.length + ' 次差异',
        'targetFailed ' + reference.targetFailed, 'originalFailed ' + reference.originalFailed,
        'bothFailed ' + reference.bothFailed, 'untested ' + reference.untested].filter(Boolean).join('，') });
  }
  const counts = { equal: 0, different: 0, source_error: 0, target_error: 0, both_error: 0, uncovered: 0 };
  for (const item of scripts.coverage) counts[item.status]++;
  checks.push({ name: '原卡脚本编译', ok: !scripts.issues.some(v => v.code !== 'slice-mismatch'),
    detail: programs.length + ' 个原卡规则模块，探针对照 ' + Object.entries(counts).map(([k, v]) => k + ' ' + v).join('，') });
  if (scripts.schema) {
    const bad = scripts.schema.samples.flatMap((item, index) => item.ok ? [] : [initialSamples[index]?.id + ' ' + item.issues.join('；')]);
    checks.push({ name: '初始状态通过字段校验', ok: bad.length === 0, detail: bad.length ? bad.join('\n') : scripts.schema.samples.length + ' 份初始状态通过' });
  }
  checks.push({ name: '开场可用', ok: openings.every(item => item.raw || item.init || item.stores || item.ops.length || openings.length === 1),
    detail: openings.length + ' 个开场，' + openings.filter(item => item.panel).length + ' 个由面板进入' });

  // -- Files ----------------------------------------------------------------------------------
  const { description, credits } = splitNotes(card.notes);
  const look = planLook({ name: card.name, tags: card.tags, description, openings: openings.map((item) => item.prose).filter(Boolean), texts: [...sections.map((item) => item.text), ...lore.filter((item) => item.enabled && item.kind === 'world').map((item) => `${item.title}\n${item.text}`)], state: state.initial }, overlay.look);
  for (const note of front.notes) if (note.what === 'host-panel' || note.what === 'host-function' || note.what === 'host-menu') record({ id: `f${ledger.length}`, kind: 'fragment', title: clip(note.snippet, 80), status: 'superseded', target: null, reason: `${DROP_REASONS['host-check']}（${note.where}）`, before: 0, after: 0 });
  const json = (value: unknown) => `${JSON.stringify(value)}\n`;
  const lines = (list: unknown[]) => list.map((item) => JSON.stringify(item)).join('\n') + (list.length ? '\n' : '');
  files.set(PACK_FILES.sections, json(sections));
  files.set(PACK_FILES.openings, json(openings));
  files.set(PACK_FILES.lore, lines(lore));
  files.set(PACK_FILES.state, json(state));
  files.set(PACK_FILES.schema, json(schema));
  files.set(PACK_FILES.rules, json(rules));
  files.set(PACK_FILES.actions, json(actions));
  files.set(PACK_FILES.programs, json(allPrograms));
  files.set(PACK_FILES.tasks, json(allTasks));
  log('分块写入来源、依赖与运行观察');
  writeSourceIndex(files.stage(PACK_FILES.sources), sources, (name, data) => files.set(name, data));
  writeDependencyGraph(files.stage(PACK_FILES.dependencies), dependencies);
  // Case definitions and receipts belong to the review snapshot, never to executable rules.
  files.set(PACK_FILES.mechanisms, json(mechanisms.map(({ cases: _cases, ...runtime }) => runtime)));
  files.set(PACK_FILES.functions, json(functionFiles));
  files.set(PACK_FILES.templateContext, json(templateContext));
  files.set(PACK_FILES.views, json(dynamicViews));
  writeJsonFile(files.stage(PACK_FILES.evidence), evidence);
  writeJsonFile(files.stage(PACK_FILES.probes), { coverage: scripts.coverage, traceFile, issues: scripts.issues.map(({ unit, ...issue }) => ({ ...issue, id: unit.id })),
    layers: scripts.scripts.map(({ unit, layers, nativeButtons, pageOnlyCode }) => ({
      id: unit.id, fragments: layers?.fragments, native: layers?.native, nativeButtons, pageOnlyCode,
    })) });
  writeJsonFile(files.stage(PACK_FILES.reference), reference);
  files.set(PACK_FILES.agent, json(affordances));
  files.set(PACK_FILES.layout, json(layout));
  files.set(PACK_FILES.regexes, json(regexes.map(({ body: _body, ...rest }) => rest)));
  files.set(PACK_FILES.ui, json(ui));
  files.set(PACK_FILES.look, json(look));
  files.set(PACK_FILES.card, json({ name: card.name, description: card.description, personality: card.personality, scenario: card.scenario, mes_example: card.examples, system_prompt: card.system, post_history_instructions: card.instruction, creator: card.creator, character_version: card.version, tags: card.tags, creator_notes: card.notes, group_only_greetings: card.groupGreetings, book: card.books[0]?.name ?? '' }));
  files.set(PACK_FILES.worldbook, gzipSync(JSON.stringify(entries.map((entry) => hostEntry(entry, entry.content))), { level: 9 }));
  files.set(PACK_FILES.ledger, lines(ledger));
  files.set(PACK_FILES.pending, json(pending));
  const verify: VerifyFile = { ok: checks.every((item) => item.ok) && pending.length === 0, checks };
  files.set(PACK_FILES.verify, json(verify));

  const id = options.id ?? slugOf(card.name, card.hash);
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new Error('包 id 只能用小写字母、数字与连字符');
  const manifest: PackManifest = {
    spec: PACK_SPEC, id, version: card.hash, title: card.name, creator: card.creator, description, credits, tags: card.tags, cast: { user: '{{user}}', char: card.name },
    source: { format: card.format, hash: card.hash, cardVersion: card.version, files: [...new Set([path.basename(card.file), ...sources.map(s => s.file)])] },
    builtWith: 'paradise-transpile', builtAt: new Date().toISOString(), state: { system, framework: plan.framework, blocks }, avatar, accent: null,
    counts: { lore: lore.length, constant: lore.filter((item) => item.enabled && item.constant).length, conditional: lore.filter((item) => item.when.length).length, templates: lore.filter((item) => item.body).length, regexes: regexes.length, scripts: card.scripts.length, programs: allPrograms.length, openings: openings.length, media: origins.media.filter((item) => item.kind !== 'other' && item.kind !== 'script').length + assets.length },
    capabilities: [...new Set([...views.map((item) => item.role), ...(uiScripts.some((item) => item.enabled) ? ['page-scripts'] : []),
      ...(allTasks.length ? ['tasks'] : []), ...(actions.length ? ['actions'] : []), ...(dynamicViews.length ? ['views'] : []),
      ...(mechanisms.length ? ['mechanisms'] : []), ...origins.media.map((item) => item.kind).filter((kind) => ['image', 'audio', 'video', 'font'].includes(kind))])], csp,
    capabilityIndex: {
      mechanisms: mechanisms.map(m => m.id), actions: actions.map(v => v.id), tasks: allTasks.map(v => v.id),
      functions: functionFiles, views: dynamicViews.map(v => v.id), sourceCount: sources.length,
      bindings: Object.fromEntries(mechanisms.flatMap(m => Object.entries(m.bindings ?? {}))),
    },
  };
  const basePack: LoadedPack = {
    dir: '', manifest, sections, openings, lore, state, schema, rules: plan.rules, actions: plan.actions, tasks,
    programs: programs.map(v => ({ ...v, code: String(files.get(v.file)) })), functions: baseFunctions, mechanisms, regexes, ui,
    card: JSON.parse(String(files.get(PACK_FILES.card))), affordances, look, layout, traits: { ...manifest.state, layout, templateContext },
    byId: new Map(lore.map(v => [v.id, v])), byUid: new Map(lore.map(v => [v.uid, v])),
    index: () => {
      const index = new TextIndex();
      for (const item of lore) index.add(item.id, [{ text: item.title, weight: 3 }, { text: item.keys.join(' '), weight: 2.4 }, { text: item.text, weight: 1 }]);
      return index;
    },
    worldbook: () => entries.map(entry => hostEntry(entry, entry.content)),
  };
  // The same registry feeds cold-start discovery and runtime revisions.
  manifest.capabilityIndex = capabilityCatalog(layerPack(basePack, [])).index;
  const digests: Record<string, string> = Object.create(null);
  for (const name of [...files.keys()].sort()) digests[name] = files.digest(name);
  manifest.version = packVersions(manifest, digests).version;
  const binding = { id, version: manifest.version };
  log('固定玩法版本 ' + binding.version);
  const review = mergeReview(sources, dependencies, prior, { cases: mechanisms.flatMap(m => m.cases ?? []) }, {
    pack: binding, mechanisms,
  });
  const pack: CompiledPack = {
    manifest, files, pending, ledger, verify, reference, review, coverage: scripts.coverage, dependencies,
    get tracePath() { return files.streamed.get(PACK_FILES.traces); },
    get traces() { return [...traceCases(readTraces(this.tracePath!))] as ScriptPlan['traces']; },
    dispose: () => release(files.scratch),
  };
  const shellFindings = scanPackShells([
    ...regexes.filter((item) => item.enabled).map((item) => ({ where: `regex:${item.id}`, title: item.title, code: item.body, framework: plan.framework })),
    ...uiScripts.filter((item) => item.enabled).map((item) => ({ where: `script:${item.id}`, title: item.title, code: String(files.get(item.file) ?? ''), framework: plan.framework })),
    ...dynamicViews.map((item) => ({ where: `view:${item.id}`, title: item.title, code: item.html ?? (item.file ? String(files.get(item.file) ?? '') : ''), framework: plan.framework })),
  ]);
  function seal() {
    signal?.throwIfAborted();
    writeJsonFile(files.stage(PACK_FILES.review), pack.review);
    digests[PACK_FILES.review] = files.digest(PACK_FILES.review);
    const versions = packVersions(manifest, digests);
    if (versions.version !== binding.version) throw new Error('试跑期间玩法版本发生变化');
    Object.assign(manifest, versions);
    files.set(PACK_FILES.manifest, json(manifest));
    files.set(PACK_FILES.report, reportOf(manifest, ledger, pending, verify, front.notes, origins.dynamic, affordances, look, layout, shellFindings)
      + '\n## 理解与玩法增强\n\n' + pack.review.progress.phase + '，已读 ' + pack.review.progress.read + '/' + pack.review.progress.total + '。' + pack.review.progress.detail
      + '\n\n审读版本 ' + versions.reviewVersion + '。审读台账见 ' + PACK_FILES.review + '。原模板、脚本和结构线索分别见 review/reference.json、review/probes.json 和 review/evidence.json。\n');
    for (const name of [PACK_FILES.manifest, PACK_FILES.report]) digests[name] = files.digest(name);
    files.set(PACK_FILES.integrity, json({ algorithm: 'sha256', files: digests }));
  }
  if (review.cases.length) {
    // Install a gate-valid snapshot in a private library. The final seal changes audit data only.
    let installed: LoadedPack | undefined;
    if (verify.ok) {
      seal();
      const store = new PackStore(path.join(files.scratch, 'library'));
      const attempt = store.install(publishPack(pack, path.join(files.scratch, 'candidate')));
      if (!attempt.dir) throw new Error('隔离安装校验失败 ' + JSON.stringify(attempt.report.problems));
      installed = store.load(id, binding.version);
    }
    const sourceIds = new Map<string, string[]>();
    for (const ref of sources) {
      if (!ref.enabled) continue;
      const key = ref.moduleId ? 'script:' + ref.moduleId :
        ref.kind === 'preset' ? 'preset:' + ref.activation?.id : 'section:' + ref.kind;
      if (!sourceIds.has(key)) sourceIds.set(key, []);
      sourceIds.get(key)!.push(ref.id);
    }
    const results = await verifyCases(basePack, review.cases, { samples, signal, onProgress, installed, sourceIds,
      rawOriginal: sourceWorld(rawOriginal, basePack), overlaid: sourceWorld(card, basePack, overlay),
      sourceHash: key => review.coverage[key]?.hash, onCase: v => log('预测对照 ' + v.id + ' ' + v.result?.status) });
    pack.review = mergeReview(sources, dependencies, review, { cases: results }, { pack: binding, mechanisms });
  }
  seal();
  log(`待编译项 ${pending.length}，校验 ${checks.filter((item) => item.ok).length}/${checks.length}`);
  return pack;
}

function patchOf<T>(map: Record<string, T> | undefined, ...keys: string[]): T | undefined {
  return keys.map(key => map?.[key]).find(item => item !== undefined);
}

function scriptPatch(card: SourceCard, overlay: Overlay | undefined, id: string, title: string) {
  const source = /^s\d+$/.test(id) && card.scripts[Number(id.slice(1)) - 1];
  return patchOf(overlay?.scripts, id, ...(source ? [source.id] : []), title);
}

function patchOpening(read: OpeningPlan, id: string, primary: ReturnType<typeof primaryStore>, state: StateFile, overlay?: Overlay) {
  const patch = overlay?.openings?.[id];
  if (patch?.stores) {
    read.storeMode = patch.storeMode ?? read.storeMode ?? 'merge';
    read.stores = openingStores(read.stores ?? {}, { stores: patch.stores, storeMode: read.storeMode });
    if (read.stores[primary.system]?.[primary.scope]) {
      read.init = storeTree(openingStores(state.stores ?? {}, read), primary);
    }
  }
  return read;
}

function sourceSections(card: SourceCard, presetInput: ReturnType<typeof presetBlocks>) {
  const sectionSources: { id: string; title: string; role: SectionRecord['role']; depth: number; source: string }[] = [
    { id: 'description', title: '角色设定', role: 'persona' as const, depth: 0, source: card.description }, { id: 'personality', title: '性格', role: 'persona' as const, depth: 0, source: card.personality }, { id: 'scenario', title: '情景', role: 'scenario' as const, depth: 0, source: card.scenario },
    { id: 'system', title: '写作总则', role: 'style' as const, depth: 0, source: card.system }, { id: 'instruction', title: '收尾要求', role: 'contract' as const, depth: 0, source: card.instruction }, { id: 'examples', title: '对白示例', role: 'examples' as const, depth: 0, source: card.examples },
    ...(card.depthPrompt?.text ? [{ id: 'depth', title: '贴近正文的提醒', role: 'depth' as const, depth: card.depthPrompt.depth, source: card.depthPrompt.text }] : []),
    ...presetInput.map((item, index) => ({ id: `prompt-${index + 1}`, title: item.title || `预设 ${index + 1}`, role: (item.depth == null ? 'style' : 'depth') as SectionRecord['role'], depth: item.depth ?? 0, source: item.text })),
  ].filter((item) => item.source.trim() || item.id.startsWith('prompt-'));
  return sectionSources;
}

function loreRecord(entry: SourceEntry, kind: LoreRecord['kind'], compiled: CompiledText, text: string, derived: string[], locked?: string): LoreRecord {
  const directive = titleDirective(entry.title);
  const flags = [...compiled.decorators.flags, ...directive.flags, ...(entry.vectorized ? ['vector'] : [])];
  const always = flags.includes('activate') || flags.includes('always_enabled') || flags.some((flag) => flag.startsWith('generate_'));
  return {
    id: entry.id, uid: entry.uid, book: entry.book, title: entry.title, kind, enabled: entry.enabled, constant: entry.constant || always, keys: entry.keys, keys2: entry.selective ? entry.keys2 : [], logic: entry.logic,
    slot: directive.depth !== null ? 'at_depth' : entry.slot, depth: directive.depth ?? entry.depth, role: directive.role ?? entry.role, order: entry.order, probability: entry.probability, group: entry.group, groupWeight: entry.groupWeight, groupOverride: entry.groupOverride,
    sticky: entry.sticky, cooldown: entry.cooldown, delay: entry.delay, scanDepth: entry.scanDepth, caseSensitive: entry.caseSensitive, wholeWords: entry.wholeWords, excludeRecursion: entry.excludeRecursion, preventRecursion: entry.preventRecursion, delayUntilRecursion: entry.delayRecursion,
    when: compiled.decorators.when, flags, outlet: entry.outlet, text, body: compiled.kind === 'template' ? compiled.body : null, derived, ...(locked ? { locked } : {}),
  };
}

function entryLookup(entries: SourceEntry[]) {
  const byTitle = new Map<string, string>();
  for (const entry of [...entries].reverse()) {
    byTitle.set(String(entry.uid), entry.id);
    byTitle.set(entry.title, entry.id);
    byTitle.set(`${entry.book}\u0000${entry.title}`, entry.id);
  }
  return (title: string, book: string | null) => (book ? byTitle.get(`${book}\u0000${title}`) : undefined) ?? byTitle.get(title) ?? null;
}

/** Rebuild author-state and unsliced modules on each side, independently of the shipped rules. */
function sourceWorld(card: SourceCard, native: LoadedPack, overlay?: Overlay): LoadedPack {
  const plan = planVariables(card);
  if (overlay?.state?.initial) mergeTrees(plan.state.initial, overlay.state.initial);
  const programs = collectScripts(card, plan).filter(u => u.enabled &&
    !scriptPatch(card, overlay, u.id, u.title)?.drop
  ).map((unit): LoadedPack['programs'][number] => ({
    id: unit.id, title: unit.title, file: unit.id, code: unit.code, bytes: bytes(unit.code),
    phases: ['open', 'prepare', 'button', 'commit'], schema: false, buttons: unit.buttons.map(v => v.name),
    events: [], uses: [], provides: [], silentPage: false, verified: { runs: 0, equal: false, sliced: false },
    source: { script: unit.title, bytes: bytes(unit.code), sha: sha(unit.code) },
  }));
  const entries = card.books.flatMap(b => b.entries);
  const context = { variables: plan.mapping, resolveEntry: entryLookup(entries) };
  const bodies = entries.map(entry => compileText(stripHostConfig(entry.title, entry.content), context));
  const inputs = presetBlocks(card.prompts).map((p, i) => ({ ...p, text: overlay?.sections?.['prompt-' + (i + 1)]?.text ?? p.text }));
  const symbols = overlay ? native.traits.templateContext?.symbols : undefined;
  const preset = compilePreset(inputs, { ...context, symbols, shared: new Set(bodies.flatMap(v => [...v.definitions])) });
  const options = { ...context, shared: preset.shared, symbols };
  const passed = passedNames(bodies.map(v => v.body));
  const blocks = blocksReadBy(programs.map(item => item.code));
  const state = { system: plan.system, framework: plan.framework, blocks };
  const sections = sourceSections(card, inputs).flatMap(({ source, ...record }): SectionRecord[] => {
    const patch = overlay?.sections?.[record.id];
    if (patch?.drop) return [];
    const block = record.id.startsWith('prompt-') ? preset.blocks[Number(record.id.slice(7)) - 1] : undefined;
    const text = block?.compiled ?? compileText(patch?.text ?? source, options);
    return [{ ...record, text: text.text, body: text.kind === 'template' ? text.body : null, derived: [], ...(block && { preset: block.preset }) }];
  });
  const lore = entries.flatMap((entry): LoreRecord[] => {
    const patch = patchOf(overlay?.entries, entry.id, String(entry.uid), entry.title);
    if (patch?.drop || plan.absorbed.has(entry.id)) return [];
    const source = stripHostConfig(entry.title, entry.content);
    if (entry.content.trim() && !source.trim()) return [];
    const compiled = compileText(source, { ...options, locals: [...(passed.get(entry.id) ?? [])] });
    const kind = patch?.kind ?? classifyLore(entry.title, entry.content, plan.framework ? undefined : new Set(blocks));
    return [loreRecord(entry, kind, compiled, compiled.text, [])];
  });
  const regexes = card.regexes.map((item, index) => {
    const id = 'r' + (index + 1);
    const patch = patchOf(overlay?.regexes, id, item.id, item.name);
    return { ...native.regexes[index]!, id, find: item.find, replace: item.replace, body: item.replace, file: null,
      enabled: item.enabled && !patch?.drop, scope: scopeOf(item), kind: kindOf(item.replace) };
  });
  const openings = Array.from({ length: Math.max(1, plan.openings.length, card.greetings.length) }, (_, i): OpeningRecord => {
    const raw = card.greetings[i] ?? '';
    const read = patchOpening(readOpening(raw, plan, i), 'o' + (i + 1), primaryStore(plan.state), plan.state, overlay);
    const compiled = compileText(raw, options);
    return { id: 'o' + (i + 1), title: '', raw, body: compiled.hasScript ? compiled.body : null, prose: read.prose, panel: false,
      init: read.init, stores: read.stores, storeMode: read.storeMode, ops: read.ops as unknown as Json[], bundleOps: read.bundleOps as unknown as Json[] };
  });
  return { ...native, manifest: { ...native.manifest, state }, sections, regexes,
    traits: { ...native.traits, ...state, templateContext: { symbols: symbols ?? {}, shared: [...preset.shared],
      locals: Object.fromEntries([...passed].map(([id, names]) => [id, [...names]])) } },
    state: plan.state, openings, programs, rules: plan.rules, actions: plan.actions, mechanisms: [], tasks: [],
    functions: Object.fromEntries(plan.bundles.flatMap(b => Object.entries(b.functions))), mappings: plan.state.mappings,
    schema: { fields: plan.fields, jsonSchema: null, strict: plan.strict, open: plan.open }, lore,
    byId: new Map(lore.map(v => [v.id, v])), byUid: new Map(lore.map(v => [v.uid, v])),
    worldbook: () => entries.map(v => hostEntry(v, v.content)) };
}

const mimeOf = (ext: string) => ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', svg: 'image/svg+xml', mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', m4a: 'audio/mp4', mp4: 'video/mp4', webm: 'video/webm', woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf', json: 'application/json' })[ext.toLowerCase()] ?? 'application/octet-stream';

/** Facts an opening states about itself in a leading tag: `<opening place="…" event="…"/>`. */
export function openingFacts(raw: string): { name: string; value: string }[] {
  const tag = /^\s*<([\p{L}_][\p{L}\p{N}_-]*)\s+([^<>]*?)\/?>/u.exec(raw);
  if (!tag || /^(?:div|p|span|img|section|style|script|iframe|html|body|a|br|center|font|details|table)$/i.test(tag[1]!)) return [];
  return [...tag[2]!.matchAll(/([\p{L}\p{N}_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu)].map((match) => ({ name: match[1]!, value: (match[2] ?? match[3] ?? '').trim() })).filter((item) => item.value);
}

const FACT_TITLE = /^(?:title|标题|名称|name|事件|event|章节|chapter)$/i;
function openingTitle(raw: string, prose: string, index: number, facts: { name: string; value: string }[]): string {
  const stated = facts.find((item) => FACT_TITLE.test(item.name))?.value ?? facts.find((item) => /^id$/i.test(item.name) && !/^\d+$/.test(item.value))?.value;
  const named = facts.length ? undefined : /<(?:开局|开场|opening|scene)\s*[:：\s]\s*["']?([^"'=/>\n]{2,30})["']?\s*\/?>/i.exec(raw)?.[1];
  const text = prose.replace(/^\s*<[^<>]*\/>\s*/, '');
  const heading = /^\s*(?:#{1,4}\s*|【|「|『|\*\*)([^\n#*】」』]{2,30})/m.exec(text)?.[1];
  const line = text.split('\n').map((item) => item.replace(/<[^>]*>|[*_`#]/g, '').trim()).find((item) => item.length >= 2);
  const token = /^\s*[[<【]\s*([^\]>】\n/]{2,24}?)\s*\/?\s*[\]>】]\s*$/.exec(raw.replace(/<(UpdateVariable|initvar)[\s\S]*?<\/\1>/gi, '').trim())?.[1];
  return (stated ?? named ?? token ?? heading ?? (line ? (line.length > 22 ? `${line.slice(0, 22)}…` : line) : null) ?? `开场 ${index + 1}`).trim();
}

function reportOf(manifest: PackManifest, ledger: LedgerRecord[], pending: PendingItem[], verify: VerifyFile, notes: FrontNote[], dynamic: string[], affordances: AffordanceRecord[], look: CardLook, layout: LayoutRecord, shellFindings: ShellFinding[] = []): string {
  const names: Record<LedgerRecord['status'], string> = { reused: '原样复用', compiled: '编译为规则', 'kept-disabled': '保留（原卡已关闭）', superseded: '由原生机制取代', merged: '并入状态', pending: '待编译' };
  const kinds: Record<LedgerRecord['kind'], string> = { lore: '世界书', regex: '正则', script: '脚本', opening: '开场', field: '角色字段', extension: '扩展数据', prompt: '预设', task: '任务', asset: '素材', fragment: '片段' };
  const cell = (kind: LedgerRecord['kind'], status: LedgerRecord['status']) => ledger.filter((item) => item.kind === kind && item.status === status).length || '';
  const used = (Object.keys(kinds) as LedgerRecord['kind'][]).filter((kind) => ledger.some((item) => item.kind === kind));
  const statuses = Object.keys(names) as LedgerRecord['status'][];
  const gone = ledger.filter((item) => item.status === 'superseded');
  return [
    `# ${manifest.title} · 编译报告`, '', `包 \`${manifest.id}\` ${manifest.version} · 来源 ${manifest.source.format} · 变量体系 ${SYSTEM_LABEL[manifest.state.system]}`, '',
    '## 去向', '', `| 类别 | ${statuses.map((item) => names[item]).join(' | ')} |`, `|---|${statuses.map(() => '--:').join('|')}|`, ...used.map((kind) => `| ${kinds[kind]} | ${statuses.map((status) => cell(kind, status)).join(' | ')} |`), '',
    '## 校验', '', ...verify.checks.map((item) => `- ${item.ok ? '通过' : '未通过'}：${item.name}（${item.detail}）`), '',
    '## 由原生机制取代的内容', '', ...(gone.length ? gone.map((item) => `- ${kinds[item.kind]}「${item.title}」：${item.reason}`) : ['- 无']), '',
    '## 交给 Agent 真的去做', '', ...(affordances.length ? affordances.map((item) => `- **${item.title}**（见 ${item.source.join('、') || '补充说明'}）：原卡${item.was || '没有对应做法'}；现在${item.now}`) : ['- 本卡没有特别标出的地方，通用能力照常可用']), '',
    '## 一条回复怎么分开', '',
    ...(layout.shells.length ? [`- 外壳 ${layout.shells.map((name) => `\`<${name}>\``).join(' ')}：主笔只交干净正文，原卡界面要用时由引擎套回。`] : []),
    ...(layout.parts.length ? [`- 分开交的几项：${layout.parts.map((item) => `\`${item.name}\`${item.title === item.name ? '' : `（${item.title}）`}`).join('、')}。`] : []),
    ...(layout.marks.length ? [`- 留在正文里的演出记号，或原卡认得、但没有要求写的块：${layout.marks.map((name) => `\`${name}\``).join('、')}。`] : []),
    ...(layout.relays?.length ? [`- 转述整份变量的块 ${layout.relays.map((name) => `\`<${name}>\``).join(' ')}：由回合包里的【状态】代替，提到它的说明已经改称。`] : []),
    ...(layout.shells.length || layout.parts.length || layout.marks.length ? [] : ['- 本卡的回复只有正文。']), '',
    '## 专属装帧', '', `- ${LOOKS[look.base].name}：${LOOKS[look.base].line}。${look.why}。封印字「${look.emblem}」${look.tagline ? `，题词「${look.tagline}」` : ''}；配色取自封面，自带舞台与状态栏按它呈现。`, '',
    '## 待编译', '', ...(pending.length ? pending.map((item) => `- **${item.id}** ${kinds[item.source.kind]}「${item.source.title}」第 ${item.source.line} 行：${item.message}。补法：\`${item.resolve}\``) : ['- 无']), '',
    '## 前端壳子与运行态体检', '',
    ...(shellFindings.length
      ? [
          ...shellFindings.slice(0, 12).map((item) => `- [${item.severity}] \`${item.where}\`「${item.title}」：${item.message}`),
          ...(shellFindings.length > 12 ? [`- 其余 ${shellFindings.length - 12} 条请运行 \`transpile audit <pack>\` 查看完整报告`] : []),
        ]
      : ['- 未检出不可运行的旧宿主私有接口、残留安装提示或超大未拆包载荷']), '',
    '## 外部域名', '', ...(['resourceDomains', 'connectDomains', 'frameDomains'] as const).map((key) => `- ${({ resourceDomains: '素材', connectDomains: '数据请求', frameDomains: '内嵌页面' })[key]}：${manifest.csp[key].join('、') || '无'}`), ...(dynamic.length ? [`- 运行时拼接的地址 ${dynamic.length} 处，若有素材载入失败，可在卡包设置里补充域名`] : []), '',
    ...(notes.some((item) => item.what === 'dynamic-code') ? ['> 界面脚本里有动态求值写法（`eval` / `new Function`），面板环境不提供；原脚本自带的替代路径会接手。', ''] : []),
  ].join('\n');
}

export function writePack(pack: CompiledPack, root: string): string {
  const dir = publishPack(pack, root);
  if (pack.files instanceof PackFiles) {
    for (const name of pack.files.streamed.keys()) pack.files.streamed.set(name, path.join(dir, name));
    pack.dispose?.();
  }
  return dir;
}

function publishPack(pack: CompiledPack, root: string): string {
  const { id, version, reviewVersion } = pack.manifest;
  const parent = insidePack(root, id);
  let dir = parent && insidePack(parent, version);
  if (!parent || !dir) throw new Error('卡包路径无效');
  if (existsSync(dir) && reviewVersion) {
    const first = JSON.parse(readFileSync(path.join(dir, PACK_FILES.manifest), 'utf8')) as PackManifest;
    if (first.reviewVersion !== reviewVersion) {
      const sibling = insidePack(parent, '.reviews/' + version + '/' + reviewVersion);
      if (!sibling) throw new Error('审读快照路径无效');
      dir = sibling;
    }
  }
  const files = pack.files;
  if (existsSync(dir)) {
    for (const name of files.keys()) {
      if (name === PACK_FILES.integrity || name === PACK_FILES.manifest) continue;
      const file = insidePack(dir, name);
      if (!file || !existsSync(file) || hashFile(file) !== (files instanceof PackFiles ? files.digest(name) : sha(files.get(name)!)))
        throw new Error('同版卡包的内容已被改动，保留现有文件 ' + dir);
    }
    return dir;
  }
  mkdirSync(path.dirname(dir), { recursive: true });
  const staging = mkdtempSync(path.join(parent, '.c-'));
  try {
    for (const name of files.keys()) {
      const file = insidePack(staging, name);
      if (!file) throw new Error('资源路径越出卡包 ' + name);
      mkdirSync(path.dirname(file), { recursive: true });
      const source = files instanceof PackFiles && files.streamed.get(name);
      if (source) copyFileSync(source, file);
      else writeFileSync(file, files.get(name)!);
    }
    renameSync(staging, dir);
  } finally {
    if (insidePack(parent, path.basename(staging)) === staging && existsSync(staging)) rmSync(staging, { recursive: true, force: true });
  }
  return dir;
}

export { pathKey };
