/**
 * Differential check: the author's original templates run on a real template engine (sandboxed), the compiled
 * logic runs on ours, and both must print the same text for states chosen to reach as many branches as possible.
 */
import BOOT from 'inline:../sandbox/reference-boot.ts';
import { templateFrame } from '../sandbox/trace';
import type { Change, StoreRef } from '../core/state';
import type { StateStores } from '../shared/pack';
import { equalJson } from '../shared/values';
import { TemplateHost } from '../core/template-env';
import { emptyWorld, runSandbox } from '../sandbox/host';
import type { ReferenceRequest, ReferenceScenario } from '../sandbox/reference-boot';
import { isPlainObject, type Json, type LogicNode, type LogicTemplate } from '../shared/logic';
import type { SandboxOptions } from '../sandbox/protocol';
import type { LoreRecord, VerificationStatus } from '../shared/pack';
import { applyOp } from '../shared/state-ops';
import { expandEvents, hasEvents } from './xiaobaix';

type Tree = Record<string, Json>;
interface Target { root: 'state' | 'symbol'; path: string[] }

export interface ReferenceCaseInput { record: LoreRecord; source: string; original?: string; includes: string[]; nativeRewrite?: boolean }
interface Observation { ok: boolean; text: string; changes: Change[] }
type Answers = Record<string, Observation>[];
export interface ReferenceResult {
  id: string; title: string; scenario: number; status: VerificationStatus;
  expected?: string; actual?: string; reason?: string;
  expectedChanges?: Change[]; actualChanges?: Change[];
  source?: 'rawOriginal' | 'overlaid'; target?: 'overlaid' | 'slicedOrNative'; environment?: string;
}
export interface ReferenceReport {
  compared: number; same: number; skipped: number; bothFailed: number; originalFailed: number; targetFailed: number;
  noSample: number; untested: number; scenarios: number; results: ReferenceResult[];
  differences: { id: string; title: string; scenario: number; expected: string; actual: string }[];
  error: string | null;
  comparisons?: ReferenceResult[];
}

const HARNESS_SAFE = /\b(?:getchar|getChara|getchr|getpreset|getprp|getqr|getQuickReply|activewi|activateWorldInfo\w*|getWorldInfoData|getChatMessages?|matchChatMessages|injectPrompt|getPromptsInjected|hasPromptsInjected|patchVariables|jsonPatch|insvar|insert(?:Local|Global|Message)Var|(?:get|set|inc|dec|del)(?:Local|Global|Message)Var|selectActivatedEntries|Math\.random|Date|new\s+Date)\b/;

/** Values each compared path is tested against, so scenarios can visit the branches they guard. */
export function harvestComparisons(bodies: LogicNode[]): Map<string, { target: Target; values: Json[] }> {
  const found = new Map<string, { target: Target; values: Json[] }>();
  for (const body of bodies) {
    const aliases = new Map<string, Target>();
    const targetOf = (node: LogicNode | undefined): Target | null => {
      if (!isPlainObject(node)) return null;
      const dict = node as Tree;
      const [op] = Object.keys(dict);
      const arg = dict[op!] as any;
      switch (op) {
        case 'path': return Array.isArray(arg) && arg.length && arg.every((item) => typeof item === 'string' || typeof item === 'number') ? { root: 'state', path: arg.map(String) } : null;
        case 'derived': return { root: 'symbol', path: [String(Array.isArray(arg) ? arg[0] : arg)] };
        case 'local': return aliases.get(String(arg)) ?? null;
        case 'get': case 'get?': { const base = targetOf(arg[0]); return base && (typeof arg[1] === 'string' || typeof arg[1] === 'number') ? { ...base, path: [...base.path, String(arg[1])] } : null; }
        case '??': case 'or': case 'chain': case 'text': return targetOf(Array.isArray(arg) ? arg[0] : arg);
        default: return null;
      }
    };
    const add = (target: Target | null, values: Json[]) => {
      if (!target) return;
      const key = `${target.root}:${target.path.join('\u0000')}`;
      const entry = found.get(key) ?? { target, values: [] };
      for (const value of values) if (!entry.values.some((item) => item === value)) entry.values.push(value);
      found.set(key, entry);
    };
    const visit = (node: LogicNode | undefined): void => {
      if (Array.isArray(node)) { node.forEach(visit); return; }
      if (!isPlainObject(node)) return;
      const dict = node as Tree;
      const [op] = Object.keys(dict);
      const arg = dict[op!] as any;
      if (op === 'quote') return;
      if (op === 'let' && typeof arg?.[1] === 'string') { const target = targetOf(arg[2]); if (target) aliases.set(arg[1], target); }
      if (['===', '==', '!==', '!=', '<', '<=', '>', '>='].includes(op!) && Array.isArray(arg)) {
        for (const [side, other] of [[arg[0], arg[1]], [arg[1], arg[0]]]) {
          if (other !== null && typeof other === 'object') continue;
          add(targetOf(side), typeof other === 'number' && /[<>]/.test(op!) ? [other - 1, other, other + 1] : [other]);
        }
      }
      if (op === 'switch') { const target = targetOf(arg[0]); add(target, (arg[1] as any[]).map((item) => item[0]).filter((item) => item === null || typeof item !== 'object')); }
      if (op === '!' || op === 'if' || op === 'and' || op === 'or') { const target = targetOf(Array.isArray(arg) ? arg[0] : arg); if (target) add(target, [true, false]); }
      Object.values(dict).forEach(visit);
    };
    visit(body);
  }
  return found;
}

export function buildReferenceScenarios(input: { trees: Tree[]; symbols: Tree[]; globals: Tree; stores?: StateStores | StateStores[]; primary?: StoreRef; framework: boolean; bodies: LogicNode[]; count?: number }): ReferenceScenario[] {
  if (!input.trees.length && !input.symbols.length && !input.count) return [];
  const choices = [...harvestComparisons(input.bodies).values()].filter((item) => item.values.length);
  const widest = choices.reduce((most, item) => Math.max(most, item.values.length + 1), 1);
  const originals = Math.max(input.trees.length, input.symbols.length, 1);
  const count = Math.max(input.count ?? 0, originals + (choices.length ? widest : 0));
  return Array.from({ length: count }, (_, index) => {
    const { $vars, ...state } = structuredClone(input.trees[index % Math.max(1, input.trees.length)] ?? {});
    const symbols = structuredClone(input.symbols[index % Math.max(1, input.symbols.length)] ?? {});
    const sampleErrors: string[] = [];
    const locals: Tree = isPlainObject($vars) ? $vars as Tree : {};
    if (index >= originals) {
      choices.forEach(({ target, values }, position) => {
        const pick = values[(index + position * 7) % (values.length + 1)];
        if (pick === undefined) return;
        const local = target.root === 'state' && input.framework && target.path[0] === '$vars';
        const path = local ? target.path.slice(1) : target.path;
        const root = local ? locals : target.root === 'state' ? state : symbols;
        try { applyOp(root, { op: 'set', path, value: pick }, { create: true }); }
        catch (error) { sampleErrors.push((error as Error).message); }
      });
    }
    const stores = Array.isArray(input.stores) ? input.stores[index % input.stores.length] : input.stores;
    return { stores, primary: input.primary, ...(sampleErrors.length && { sampleErrors }), state, locals, globals: structuredClone(input.globals), symbols, user: '玩家', char: '叙述者', lastUser: '我推开门，走进去看看。', lastChar: '门后传来脚步声。' };
  });
}

const simpleMacros = (text: string) => (hasEvents(text) ? expandEvents(text).text : text).replace(/\{\{user\}\}/gi, '玩家').replace(/\{\{char\}\}/gi, '叙述者');

export async function compareWithReference(cases: ReferenceCaseInput[], all: Map<string, ReferenceCaseInput>, input: SandboxOptions & {
  framework: boolean; scenarios: ReferenceScenario[]; lore: LoreRecord[]; book: string; originals?: ReadonlyMap<string, string>;
}): Promise<ReferenceReport> {
  const report: ReferenceReport = { compared: 0, same: 0, skipped: 0, bothFailed: 0, originalFailed: 0, targetFailed: 0,
    noSample: 0, untested: 0, scenarios: input.scenarios.length, differences: [], results: [], error: null };
  // The baseline also covers transitive includes, including entries whose patched text is now literal.
  const original = (item: ReferenceCaseInput) => input.originals?.get(item.record.id) ?? item.original ?? item.source;
  const unavailable = (item: ReferenceCaseInput, baseline = original): string | undefined => {
    if (!input.scenarios.length) return '没有状态样本';
    const pending = [item];
    const seen = new Set<string>();
    for (const entry of pending) {
      if (seen.has(entry.record.id)) continue;
      seen.add(entry.record.id);
      const source = baseline(entry);
      if (HARNESS_SAFE.test(source) || /\{\{/.test(simpleMacros(source))) return `条目 ${entry.record.id} 需要宿主数据或未解析的宏`;
      for (const id of entry.includes) {
        const next = all.get(id);
        if (!next) return `没有找到引用条目 ${id}`;
        pending.push(next);
      }
    }
  };
  const uncovered = ({ record }: ReferenceCaseInput, reason: string, scenario = -1) => {
    report.results.push({ id: record.id, title: record.title, scenario, status: 'uncovered', reason });
    report.untested++;
    if (scenario < 0) report.skipped++;
    if (!input.scenarios.length) report.noSample++;
  };
  const errors: string[] = [];
  const revised = (item: ReferenceCaseInput) => item.source;
  const hasOverlay = [...all.values(), ...cases].some(item => original(item) !== item.source);
  const rawCases = cases.filter(item => !item.nativeRewrite && !unavailable(item));
  const revisedCases = hasOverlay ? cases.filter(item => !unavailable(item, revised)) : rawCases;
  const evaluate = async (usable: ReferenceCaseInput[], baseline: typeof original, side: string): Promise<Answers> => {
    if (!usable.length) return [];
    const request: ReferenceRequest = {
      framework: input.framework, scenarios: input.scenarios, cases: usable.map(item => ({ id: item.record.id, source: simpleMacros(baseline(item)) })),
      sources: Object.fromEntries([...all].map(([id, item]) => [id, simpleMacros(baseline(item))])),
      titles: Object.fromEntries([...all].reverse().flatMap(([id, item]) => [[item.record.title, id], [String(item.record.uid), id]])),
    };
    const result = await runSandbox({
      modules: [{ id: 'reference', code: `const result = __reference(${JSON.stringify(JSON.stringify(request))}); eventOn('prompt_template_prepare', (context) => { context.__reference = result; });` }],
      world: emptyWorld(), events: [{ kind: 'symbols', context: {} }], boot: [BOOT], allowEval: true, dryRun: true,
    }, { signal: input.signal, onProgress: input.onProgress });
    input.signal?.throwIfAborted();
    const answers = result.symbols.__reference as unknown as Answers | undefined;
    for (const issue of result.errors) errors.push(side + ' ' + issue.message);
    if (!result.ok || !answers) errors.push(side + ' ' + (result.error ?? '参照引擎没有返回结果'));
    return answers ?? [];
  };
  const raw = await evaluate(rawCases, original, 'rawOriginal');
  const patched = hasOverlay ? await evaluate(revisedCases, revised, 'overlaid') : raw;
  const comparisons: ReferenceResult[] = report.comparisons = [];
  for (const item of cases) {
    const { id, title, nativeRewrite } = { id: item.record.id, title: item.record.title, nativeRewrite: Boolean(item.nativeRewrite) };
    const rawReason = nativeRewrite ? undefined : unavailable(item);
    const overlayReason = hasOverlay || nativeRewrite ? unavailable(item, revised) : rawReason;
    if (!nativeRewrite && rawReason) uncovered(item, rawReason);
    if (nativeRewrite && overlayReason) { uncovered(item, overlayReason); continue; }
    if (!nativeRewrite && rawReason && overlayReason) continue;
    input.scenarios.forEach((scenario, index) => {
      const sampleErrors = (scenario as ReferenceScenario & { sampleErrors?: string[] }).sampleErrors;
      if (sampleErrors?.length) { if (!rawReason) uncovered(item, sampleErrors.join('；'), index); return; }
      const frame = templateFrame(scenario, input.framework);
      let ok = true, text = '';
      try {
        const host = new TemplateHost({ framework: input.framework, tree: frame.tree, globals: frame.globals, ...frame.space,
          user: scenario.user, char: scenario.char, chat: [{ role: 'assistant', text: scenario.lastChar }, { role: 'user', text: scenario.lastUser }],
          lore: input.lore, book: input.book, symbols: structuredClone(scenario.symbols) as Tree, card: {}, seed: 'reference', now: 0 });
        text = host.text({ text: item.record.text, body: item.record.body as LogicTemplate | null });
      } catch (error) { ok = false; text = error instanceof Error ? error.message : String(error); }
      const actual = { ok, text, changes: frame.changes() };
      const compare = (source: 'rawOriginal' | 'overlaid', target: 'overlaid' | 'slicedOrNative',
        left: Observation | undefined, right: Observation | undefined, reason?: string): ReferenceResult => {
        const environment = target === 'overlaid' ? 'isolated EJS → isolated EJS' : 'isolated EJS → TemplateHost';
        const base = { id, title, scenario: index, source, target, environment };
        if (reason || !left || !right) {
          if (!reason) {
            reason = [source, target, id, index, '参照引擎未返回结果'].join(' ');
            errors.push(reason);
          }
          return { ...base, status:'uncovered', reason };
        }
        const changed = !equalJson(left.changes, right.changes);
        const status: VerificationStatus = !left.ok ? !right.ok ? 'both_error' : 'source_error' :
          !right.ok ? 'target_error' : left.text === right.text && !changed ? 'equal' : 'different';
        return { ...base, status, expected:left.text, actual:right.text,
          ...(changed && { reason:'变量写入差异', expectedChanges:left.changes, actualChanges:right.changes }) };
      };
      const first = raw[index]?.[id], second = patched[index]?.[id];
      if (hasOverlay && !nativeRewrite) comparisons.push(compare('rawOriginal', 'overlaid', first, second, rawReason ?? overlayReason));
      const overlaidCheck = compare('overlaid', 'slicedOrNative', second, actual, overlayReason);
      comparisons.push(overlaidCheck);
      if (!nativeRewrite && rawReason) return;
      const summary = nativeRewrite ? overlaidCheck : compare('rawOriginal', 'slicedOrNative', first, actual);
      if (summary.status === 'uncovered') { uncovered(item, summary.reason!, index); return; }
      report.compared++;
      report.results.push(summary);
      switch (summary.status) {
        case 'equal': report.same++; break;
        case 'both_error': report.bothFailed++; break;
        case 'source_error': report.originalFailed++; break;
        case 'target_error': report.targetFailed++; break;
        case 'different': report.differences.push({ id, title, scenario: index, expected: summary.expected!, actual: text }); break;
      }
    });
  }
  report.error = errors.length ? errors.join('\n') : null;
  return report;
}
