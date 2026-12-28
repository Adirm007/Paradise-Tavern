/**
 * Compiler-only: runs original card templates on a real template engine inside the sandbox, so compiled logic can
 * be compared with what the author's text actually produced.
 */
import ejs from 'ejs';
import { CONDITION_TOOLS } from '../shared/conditions';
import { parsePath, readPath, type Json } from '../shared/logic';
import { templateFrame } from './trace';
import { rootOf, storeRef, type StoreRef } from '../core/state';
import type { StateStores } from '../shared/pack';
import { redact } from './diagnostics';

type Dict = Record<string, any>;
export interface ReferenceCase { id: string; source: string }
export interface ReferenceScenario { stores?: StateStores; primary?: StoreRef; state: Dict; locals: Dict; globals: Dict; symbols: Dict; user: string; char: string; lastUser: string; lastChar: string }
export interface ReferenceRequest { cases: ReferenceCase[]; sources: Record<string, string>; titles: Record<string, string>; framework: boolean; scenarios: ReferenceScenario[] }

const DECORATORS = /^(?:@@(?!@)[A-Za-z_]+[^\n]*\n)+/;

(globalThis as Dict).__reference = (json: string): Json => {
  const request = JSON.parse(json) as ReferenceRequest;
  const compiled = new Map<string, ((data: Dict) => string) | Error>();
  const compile = (source: string) => {
    let entry = compiled.get(source);
    if (!entry) {
      try { entry = ejs.compile(source, { escape: (value: unknown) => value, outputFunctionName: 'print', client: true } as Dict) as unknown as (data: Dict) => string; } catch (error) { entry = error as Error; }
      compiled.set(source, entry);
    }
    if (entry instanceof Error) throw entry;
    return entry;
  };
  return request.scenarios.map((scenario) => Object.fromEntries(request.cases.map((item) => {
    const { tree, globals, space, changes } = templateFrame(scenario, request.framework);
    const state = tree;
    if (request.framework) Object.defineProperty(tree, '$vars', { enumerable: false });
    const display = space.stores.mvu?.display ?? state;
    const own = () => rootOf(tree, space, { system: 'native', scope: 'chat' }, true);
    const cache = () => ({ ...globals, ...own(), ...(request.framework && { stat_data: state, display_data: display }) });
    const place = (key: string, options: any, reading = false) => {
      const path = parsePath(key);
      const scope = typeof options === 'object' ? options?.scope ?? options?.outscope : options;
      if (options?.system) {
        const ref = storeRef({ system: options.system, scope }, space.primary);
        return { root: rootOf(tree, space, ref, !reading), path };
      }
      if (scope === 'global') return { root: globals, path };
      if (request.framework && scope !== 'local' && (path[0] === 'stat_data' || path[0] === 'display_data'))
        return { root: path[0] === 'display_data' ? display : state, path: path.slice(1) };
      return { root: reading && scope !== 'local' ? cache() : own(), path };
    };
    const read = (key: string, options: any) => {
      const { root, path } = place(key, options, true);
      return path.length ? readPath(root, path) : root;
    };
    const lodash = (globalThis as Dict)._;
    const write = (key: string, options: any, change: (current: any) => any) => { const { root, path } = place(key, options); const next = change(readPath(root, path)); lodash.set(root, path, next); return next; };
    const stack = new Set<string>();
    const include = (first: any, second?: any, third?: any): string => {
      const data = second && typeof second === 'object' ? second : third;
      const title = typeof second === 'string' ? second : String(first);
      const id = request.titles[title];
      const source = id === undefined ? '' : request.sources[id] ?? '';
      const key = JSON.stringify([id, data, state, globals, own(), space.stores, shared]);
      if (stack.has(key)) throw new Error(`模板循环引用：${title}`);
      stack.add(key);
      try { return compile(source.replace(DECORATORS, ''))({ ...context, ...(data ?? {}) }); } finally { stack.delete(key); }
    };
    const shared: Dict = {};
    const context: Dict = {
      ...structuredClone(scenario.symbols), __cond: CONDITION_TOOLS, _: lodash, variables: cache(), userName: scenario.user, charName: scenario.char, assistantName: scenario.char, lastUserMessage: scenario.lastUser, lastCharMessage: scenario.lastChar,
      runType: 'generate', isDryRun: false, generateType: 'normal', lastUserMessageId: 1, lastCharMessageId: 0, lastMessageId: 1, message_id: 1, is_user: false, is_system: false, is_last: true,
      Mvu: { isDuringExtraAnalysis: () => false, getMvuData: () => ({ stat_data: state, display_data: display, delta_data: {}, schema: {} }) }, window: { Mvu: { isDuringExtraAnalysis: () => false, getMvuData: () => ({ stat_data: state }) } },
      getvar: (key: string, options: any = {}) => { const value = read(key, options); return value === undefined ? options?.defaults : value; },
      setvar: (key: string, value: unknown, options?: any) => write(key, options, () => value),
      incvar: (key: string, by = 1, options?: any) => write(key, options, (current) => (Number(current ?? options?.defaults ?? 0) || 0) + Number(by)),
      decvar: (key: string, by = 1, options?: any) => write(key, options, (current) => (Number(current ?? options?.defaults ?? 0) || 0) - Number(by)),
      delvar: (key: string, _index?: unknown, options?: any) => { const { root, path } = place(key, options); lodash.unset(root, path); },
      getwi: include, getWorldInfo: include, parseJSON: (text: string) => { try { return JSON.parse(text); } catch { return undefined; } },
      define: (name: string, value: unknown) => { lodash.set(shared, name, value); lodash.set(context, name, value); return value; },
    };
    let answer;
    try { answer = { ok: true, text: compile(item.source.replace(DECORATORS, ''))(context) }; }
    catch (error) { answer = { ok: false, text: redact(String((error as Error)?.message ?? error).split('\n').at(-1)!) }; }
    if (request.framework) Object.defineProperty(tree, '$vars', { enumerable: true });
    return [item.id, { ...answer, changes: changes() }];
  }))) as unknown as Json;
};
