/**
 * Host behaviour that card scripts can observe the same way in both places they run: the rule sandbox and the
 * card's own page. Variable helpers, the variable framework's facade, macros and lore entry shapes live here once.
 */
import { MVU_EVENTS } from './host-events';
import { parsePath, type Json } from './logic';
import { readVariable, slashText, writeVariable } from './slash';
import { dumpYaml, indexedYaml } from './values';
import { applyOp, readMessageProtocol, type StateOp } from './state-ops';
import { fillMessageMacros, type MacroWorld } from './host-macros';

type Dict = Record<string, any>;
/** The lodash functions used here; each realm passes its own copy so values keep the right prototypes. */
export interface Tools { mergeWith: (...args: any[]) => any; unset: (object: any, path: any) => boolean; get: (object: any, path: any, fallback?: any) => any; set: (object: any, path: any, value: any) => any }

export const clone = <T>(value: T): T => (value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T));

export interface VariableTable { get(): Dict; put(value: Dict): void }

export function variableApi(tools: Tools, table: (option?: Dict) => VariableTable) {
  const overwrite = (target: Dict, source: Dict): Dict => tools.mergeWith(target, source, (_a: unknown, b: unknown) => (Array.isArray(b) ? b : undefined));
  const getVariables = (option?: Dict): Dict => clone(table(option).get()) ?? {};
  const replaceVariables = (value: Dict, option?: Dict): void => { table(option).put(clone(value) ?? {}); };
  const updateVariablesWith = (updater: (value: Dict) => any, option?: Dict): any => {
    const result = updater(getVariables(option));
    if (result && typeof result.then === 'function') return result.then((value: Dict) => { replaceVariables(value, option); return value; });
    replaceVariables(result, option);
    return result;
  };
  return {
    overwrite, getVariables, replaceVariables, updateVariablesWith,
    insertOrAssignVariables: (value: Dict, option?: Dict): any => updateVariablesWith((old) => overwrite(old, clone(value)), option),
    insertVariables: (value: Dict, option?: Dict): any => updateVariablesWith((old) => overwrite(clone(value), old), option),
    deleteVariable: (path: string, option?: Dict): any => {
      let done = false;
      const variables = updateVariablesWith((old) => { done = tools.unset(old, path); return old; }, option);
      return { variables, delete_occurred: done };
    },
  };
}

// -- Validators the card registers for its state tree -------------------------------------------------------

export type ZodLike = { safeParse(value: unknown): { success: boolean; data?: unknown; error?: { issues: { path: (string | number)[]; message: string }[] } } };

export class Validators {
  readonly list: (() => ZodLike)[] = [];
  readonly register = (schema: ZodLike | (() => ZodLike)): void => {
    this.list.push(typeof schema === 'function' && typeof (schema as unknown as ZodLike).safeParse !== 'function' ? (schema as () => ZodLike) : () => schema as ZodLike);
  };

  /** `wrong` holds the issues about values that are there; the rest of `issues` is about values nobody has written yet. */
  parse(state: Dict): { ok: boolean; value: Dict; issues: string[]; wrong: string[] } {
    let value: Dict = state;
    for (const build of this.list) {
      let result: ReturnType<ZodLike['safeParse']>;
      try { result = build().safeParse(clone(value)); } catch (error) { const issue = String((error as Error).message ?? error); return { ok: false, value: state, issues: [issue], wrong: [issue] }; }
      if (!result.success) {
        const found = (result.error?.issues ?? []).map((issue) => ({ text: `${issue.path.join('.') || '根'}：${issue.message}`, there: issue.path.reduce<unknown>((node, key) => (node === null || node === undefined ? undefined : (node as Dict)[String(key)]), value) !== undefined }));
        return { ok: false, value: state, issues: found.map((item) => item.text), wrong: found.filter((item) => item.there).map((item) => item.text) };
      }
      value = clone(result.data as Dict);
    }
    return { ok: true, value, issues: [], wrong: [] };
  }

  /** A greeting without initial variables can be populated across several turns. */
  pending(state: Dict): string[] {
    const parsed = this.parse(state);
    return parsed.wrong.length ? [] : parsed.issues;
  }
}

// -- Variable framework facade --------------------------------------------------------------------------------

const toCommand = (op: StateOp): Dict => {
  const path = op.path.join('.');
  const reason = op.why ?? '';
  const literal = (value: unknown) => JSON.stringify(value);
  if (op.op === 'set') return { type: 'set', full_match: '', args: [path, literal(op.value)], reason };
  if (op.op === 'inc') return { type: 'add', full_match: '', args: [path, String(op.value)], reason };
  if (op.op === 'insert') return { type: 'insert', full_match: '', args: op.key === null ? [path, literal(op.value)] : [path, literal(op.key), literal(op.value)], reason };
  if (op.op === 'move') return { type: 'move', full_match: '', args: [op.from.join('.'), path], reason };
  if (op.op === 'pull') return { type: 'delete', full_match: '', args: [path, literal(op.value)], reason };
  return { type: 'delete', full_match: '', args: [path], reason };
};
const fromCommand = (command: Dict): StateOp[] => {
  const [path = '', ...rest] = command.args as string[];
  const name = command.type === 'delete' ? 'remove' : command.type;
  return readMessageProtocol(`_.${name}(${[JSON.stringify(path), ...rest].join(', ')});//${command.reason ?? ''}`).ops;
};

export interface FrameworkHost {
  tools: Tools;
  validators: Validators;
  emit(name: string, ...args: unknown[]): Promise<void>;
  getVariables(option?: Dict): Dict;
  replaceVariables(value: Dict, option?: Dict): void;
  current(): Dict;
  setCurrent(value: Dict): void;
  accepted?(): void;
  pending?(issues: string[]): void;
  rejected?(op: StateOp, reason: string): void;
}

export function frameworkApi(host: FrameworkHost) {
  const { tools, validators, emit } = host;

  /** One round of update commands with the events the framework fires around it. */
  const applyCommands = async (data: Dict, ops: StateOp[], message: string, record: boolean): Promise<Dict> => {
    const before = clone(data);
    let variables: Dict = clone(data);
    variables.stat_data ??= {};
    await emit(MVU_EVENTS.VARIABLE_UPDATE_STARTED, variables);
    const commands = ops.map(toCommand);
    const original = JSON.stringify(commands);
    await emit(MVU_EVENTS.COMMAND_PARSED, variables, commands, message);
    // Submitted changes were checked against the field table before they got here; commands a script rewrote were not.
    const untouched = JSON.stringify(commands) === original;
    const effective = untouched ? ops : commands.flatMap(fromCommand);
    // A story can open before its variables exist. Until the tree is whole, a change is judged by the values it writes, not by the ones still missing.
    const start = validators.parse(variables.stat_data);
    let whole = start.ok && Object.keys(variables.stat_data).length > 0;
    let known = new Set(start.wrong);
    for (const op of effective) {
      const trial = clone(variables.stat_data);
      try {
        applyOp(trial, op, { create: !whole || (record && untouched) });
        const parsed = validators.parse(trial);
        const against = whole ? parsed.issues : parsed.wrong.filter((issue) => !known.has(issue));
        if (against.length) throw new Error(against.join('；'));
        known = new Set(parsed.wrong);
        whole ||= parsed.ok && validators.list.length > 0;
        variables = { ...variables, stat_data: parsed.value };
        if (record) host.accepted?.();
      } catch (error) {
        if (record) host.rejected?.(op, String((error as Error).message ?? error));
      }
    }
    if (!whole) {
      const pending = validators.pending(variables.stat_data);
      if (pending.length) {
        host.pending?.(pending);
        return variables;
      }
    }
    await emit(MVU_EVENTS.VARIABLE_UPDATE_ENDED, variables, before);
    const settled = validators.parse(variables.stat_data);
    if (settled.ok) variables.stat_data = settled.value;
    return variables;
  };

  const bag = (category?: string) => (category === 'display' ? 'display_data' : category === 'delta' ? 'delta_data' : 'stat_data');
  const Mvu = {
    events: MVU_EVENTS,
    getMvuData: (option?: Dict) => host.getVariables(option ?? { type: 'message' }),
    replaceMvuData: async (data: Dict, option?: Dict) => { host.replaceVariables(data, option ?? { type: 'message' }); },
    parseMessage: async (message: string, data: Dict) => applyCommands(data, readMessageProtocol(String(message)).ops, String(message), false),
    getCurrentMvuData: () => clone(host.current()),
    replaceCurrentMvuData: async (data: Dict) => { host.setCurrent(clone(data)); },
    reloadInitVar: async () => false,
    setMvuVariable: async (data: Dict, path: string, value: unknown) => { tools.set(data.stat_data ??= {}, parsePath(path), value); return true; },
    getMvuVariable: (data: Dict, path: string, option: Dict = {}) => tools.get(data?.[bag(option.category)], parsePath(path), option.default_value),
    getRecordFromMvuData: (data: Dict, category: string) => data?.[bag(category)] ?? {},
    isDuringExtraAnalysis: () => false,
    invokeExtraModelWithStrategy: async () => null,
  };
  return { applyCommands, Mvu };
}

// -- Macros -----------------------------------------------------------------------------------------------------

export interface MacroHost extends MacroWorld { table(type: 'chat' | 'global'): VariableTable; xb?(): VariableTable }

/** Expands `{{…}}` the way the host does at run time, variable macros included. */
export function expandMacros(text: string, host: MacroHost): string {
  const vars = (name: string) => (name.startsWith('xb') && host.xb ? host.xb() : host.table(name.includes('global') ? 'global' : 'chat'));
  const change = (name: string, path: string, next: (old: Json | undefined) => Json) => { const target = vars(name); const all = target.get() as Record<string, Json>; const value = next(readVariable(all, path)); writeVariable(all, path, value); target.put(all); return value; };
  const number = (value: unknown) => Number(value) || 0;
  return fillMessageMacros(text, host, (name, [path = '', value = '']) => {
    switch (name) {
      case 'getvar': case 'getglobalvar': case 'xbgetvar': return slashText(readVariable(vars(name).get() as Record<string, Json>, path));
      case 'xbgetvar_yaml': return dumpYaml(readVariable(vars(name).get() as Record<string, Json>, path));
      case 'xbgetvar_yaml_idx': return indexedYaml(readVariable(vars(name).get() as Record<string, Json>, path));
      case 'setvar': case 'setglobalvar': change(name, path, () => value); return '';
      case 'addvar': case 'addglobalvar': change(name, path, (old) => (Number.isFinite(Number(value)) && Number.isFinite(Number(old ?? 0)) ? number(old) + Number(value) : `${slashText(old)}${value}`)); return '';
      case 'incvar': case 'incglobalvar': return String(change(name, path, (old) => number(old) + 1));
      case 'decvar': case 'decglobalvar': return String(change(name, path, (old) => number(old) - 1));
      default: return undefined;
    }
  });
}

// -- Lore entries ---------------------------------------------------------------------------------------------------

/** Current entry shape → the older one some scripts still ask for. */
export const toLorebookEntry = (entry: Dict): Dict => ({
  uid: entry.uid, display_index: entry.uid, comment: entry.name, enabled: entry.enabled, type: entry.strategy?.type ?? 'selective', position: entry.position?.type ?? 'after_character_definition',
  depth: entry.position?.depth ?? null, order: entry.position?.order ?? 100, probability: entry.probability ?? 100, keys: [...(entry.strategy?.keys ?? [])], logic: entry.strategy?.keys_secondary?.logic ?? 'and_any', filters: [...(entry.strategy?.keys_secondary?.keys ?? [])], content: entry.content,
  key: (entry.strategy?.keys ?? []).join(','), filter: (entry.strategy?.keys_secondary?.keys ?? []).join(','),
});
/** Fields of an older-shaped entry, written back in the current shape. */
export const fromLorebookEntry = (entry: Dict): Dict => ({
  ...(entry.uid !== undefined ? { uid: entry.uid } : {}), ...(entry.comment !== undefined || entry.name !== undefined ? { name: entry.name ?? entry.comment } : {}), ...(entry.enabled !== undefined ? { enabled: entry.enabled } : {}), ...(entry.content !== undefined ? { content: entry.content } : {}), ...(entry.probability !== undefined ? { probability: entry.probability } : {}),
  strategy: { ...(entry.type ? { type: entry.type } : {}), ...(entry.keys ? { keys: entry.keys } : {}), ...(entry.filters || entry.logic ? { keys_secondary: { logic: entry.logic ?? 'and_any', keys: entry.filters ?? [] } } : {}) },
  position: { ...(typeof entry.position === 'string' ? { type: entry.position } : {}), ...(entry.depth !== undefined && entry.depth !== null ? { depth: entry.depth } : {}), ...(entry.order !== undefined ? { order: entry.order } : {}) },
});
