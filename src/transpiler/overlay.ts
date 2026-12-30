/**
 * Decisions for whatever static compilation cannot settle on its own. The compiler reports each open point
 * with the overlay field that answers it; the answers live beside the card, never inside this repository.
 */
import { isLook, LOOK_IDS, type CardLook } from '../shared/looks';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { ABILITIES } from '../shared/abilities';
import { isPlainObject, type Json } from '../shared/logic';
import type { AffordancePatch } from './harness';
import type { LayoutRecord } from '../shared/layout';
import type { ActionDefinition, FieldRule, LoreKind, MechanismDefinition, StateStores, StateMapping, CapabilityEntry, PackCsp, RuleDefinition } from '../shared/pack';

/** The only grounds on which card material may be left out. */
export const DROP_REASONS = {
  'host-recap': '宿主侧总结 / 记忆压缩，由引擎记忆承担', 'host-flicker': '宿主流式刷新补丁', 'host-check': '宿主扩展安装提示或环境自检',
  'host-config': '宿主扩展自身的设置', 'native-equivalent': '引擎已有等价的原生机制',
} as const;
export type DropReason = keyof typeof DROP_REASONS;

/** Written in plain expressions: `state` is the current tree, `before` the one this turn began with, `params` an action's arguments. */
export type OverlayRule = RuleDefinition;
export type OverlayAction = ActionDefinition;

export interface Overlay {
  spec: 'paradise-overlay/v1';
  /** Names templates expect from outside: a JS expression (compiled like card code), a constant, or a logic node. */
  symbols?: Record<string, { js?: string; value?: Json; logic?: Json }>;
  /** By entry id, uid or exact title. `text` is card-template source and goes through the same compiler. Set `mode: "native-rewrite"` with `note` when intentionally replacing a legacy host protocol entry with native rules. */
  entries?: Record<string, { text?: string; kind?: LoreKind; drop?: DropReason; mode?: 'native-rewrite'; note?: string }>;
  sections?: Record<string, { text?: string; drop?: DropReason; note?: string }>;
  openings?: Record<string, { text?: string; title?: string; note?: string; stores?: StateStores; storeMode?: 'merge' | 'replace' }>;
  regexes?: Record<string, { find?: string; replace?: string; drop?: DropReason; note?: string }>;
  scripts?: Record<string, { code?: string; drop?: DropReason; note?: string }>;
  state?: { initial?: Record<string, Json>; fields?: FieldRule[]; stores?: StateStores; mappings?: StateMapping[] };
  stores?: StateStores;
  mappings?: StateMapping[];
  capabilities?: CapabilityEntry[];
  bindings?: Record<string, string>;
  rules?: OverlayRule[];
  actions?: OverlayAction[];
  mechanisms?: MechanismDefinition[];
  csp?: Partial<PackCsp>;
  /** Where the writing agent should use a real ability; entries with a known id refine what the scan found, `drop` removes one. */
  agent?: AffordancePatch[];
  /** The card's own dress for the built-in stage: style, colours, seal, tagline, status blocks, extra CSS. */
  look?: Partial<CardLook>;
  /** How the card lays out one whole reply, when the scan misread it. Each key given here replaces what was found. */
  layout?: Partial<LayoutRecord>;
}

const SECTIONS = ['symbols', 'entries', 'sections', 'openings', 'regexes', 'scripts', 'state', 'stores', 'mappings', 'bindings', 'capabilities', 'rules', 'actions', 'mechanisms', 'csp', 'agent', 'look', 'layout'];

const readJson = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));

/** Resolve workshop files only when the caller explicitly supplies an overlay or definition file. */
function withResources(value: unknown, base: string): MechanismDefinition {
  if (!isPlainObject(value)) throw new Error('机制定义需要 JSON 对象');
  const definition = structuredClone(value) as unknown as MechanismDefinition;
  const load = (file: string) => readFileSync(path.resolve(base, file), 'utf8');
  for (const [key, item] of Object.entries(definition.functions ?? {}) as [string, unknown][]) {
    if (isPlainObject(item) && typeof item.file === 'string') definition.functions![key] = load(item.file);
  }
  for (const item of definition.scripts ?? []) {
    if ('file' in item && typeof item.file === 'string' && item.code === undefined) {
      item.code = load(item.file);
      delete item.file;
    }
  }
  for (const key of ['stores','mappings','bindings','capabilities','initial','fields','rules','actions','tasks','schedules','beliefs','views','cases'] as const) {
    const item: unknown = definition[key];
    if (isPlainObject(item) && typeof item.file === 'string' && Object.keys(item).length === 1)
      Object.assign(definition, { [key]: readJson(path.resolve(base, item.file)) });
  }
  if (Array.isArray(definition.views)) for (const view of definition.views) {
    if (view?.html !== undefined || typeof view?.file !== 'string') continue;
    const file = path.resolve(base, view.file);
    if (existsSync(file)) {
      view.html = readFileSync(file, 'utf8');
      delete view.file;
    }
  }
  return definition;
}

export function readMechanism(file: string): MechanismDefinition {
  return withResources(readJson(file), path.dirname(path.resolve(file)));
}

export function readOverlay(file: string): Overlay {
  const value = readJson(file);
  const base = path.dirname(path.resolve(file));
  if (!isPlainObject(value) || value.spec !== 'paradise-overlay/v1') throw new Error('overlay 需要 "spec": "paradise-overlay/v1"');
  const unknown = Object.keys(value).filter((key) => key !== 'spec' && !SECTIONS.includes(key));
  if (unknown.length) throw new Error(`overlay 含未知字段：${unknown.join('、')}`);
  const refs = (container: Record<string, unknown>, names: string[]) => {
    for (const name of names) {
      const item = container[name];
      if (isPlainObject(item) && typeof item.file === 'string' && Object.keys(item).length === 1)
        container[name] = readJson(path.resolve(base, item.file));
    }
  };
  refs(value, SECTIONS);
  if (isPlainObject(value.state)) refs(value.state, ['stores','initial','fields','mappings']);
  for (const section of ['entries', 'sections', 'regexes', 'scripts'] as const) {
    for (const [key, item] of Object.entries((value[section] ?? {}) as Record<string, { drop?: string; note?: string }>)) {
      if (item.drop !== undefined && !(item.drop in DROP_REASONS)) throw new Error(`overlay.${section}["${key}"].drop 只能是 ${Object.keys(DROP_REASONS).join(' / ')}`);
      if (item.drop !== undefined && !item.note?.trim()) throw new Error(`overlay.${section}["${key}"] 取消一项内容时必须在 note 写明依据`);
    }
  }
  for (const key of ['entries','sections','openings','scripts'] as const) {
    for (const item of Object.values(value[key] ?? {})) if (isPlainObject(item)) {
      const field = key === 'scripts' ? 'code' : 'text';
      if (typeof item.file === 'string' && item[field] === undefined) {
        item[field] = readFileSync(path.resolve(base, item.file), 'utf8');
        delete item.file;
      }
      if (key === 'openings') refs(item, ['stores']);
    }
  }
  for (const [key, item] of Object.entries((value.entries ?? {}) as Record<string, { text?: string; mode?: string; note?: string }>)) {
    if (item.mode !== undefined && item.mode !== 'native-rewrite') throw new Error(`overlay.entries["${key}"].mode 只能是 native-rewrite`);
    if (item.mode === 'native-rewrite') {
      if (item.text === undefined) throw new Error(`overlay.entries["${key}"] 使用 native-rewrite 时必须提供改写后的 text 或 file`);
      if (!item.note?.trim()) throw new Error(`overlay.entries["${key}"] 使用 native-rewrite 时必须在 note 写明原生改写依据`);
    }
  }
  for (const [index, item] of ((value.agent ?? []) as unknown as AffordancePatch[]).entries()) {
    if (!item?.id) throw new Error(`overlay.agent[${index}] 缺 id`);
    if (item.ability && item.ability !== 'exchange' && !ABILITIES.some((known) => known.id === item.ability)) throw new Error(`overlay.agent[${index}].ability 只能是 exchange / ${ABILITIES.map((known) => known.id).join(' / ')}`);
  }
  const look = value.look as Partial<CardLook> | undefined;
  if (look) {
    const known = ['base', 'accent', 'accent2', 'emblem', 'tagline', 'motif', 'hud', 'css', 'why'];
    const odd = Object.keys(look).filter((key) => !known.includes(key));
    if (odd.length) throw new Error(`overlay.look 含未知字段：${odd.join('、')}`);
    if (look.base !== undefined && !isLook(look.base)) throw new Error(`overlay.look.base 只能是 ${LOOK_IDS.join(' / ')}`);
    for (const key of ['accent', 'accent2'] as const) if (look[key] && !/^#[0-9a-f]{6}$/i.test(look[key])) throw new Error(`overlay.look.${key} 要写成 #rrggbb`);
    if (look.hud && !(Array.isArray(look.hud) && look.hud.every((item) => item && typeof item.title === 'string' && Array.isArray(item.paths)))) throw new Error('overlay.look.hud 每项要有 title 和 paths');
  }
  const layout = value.layout as Partial<LayoutRecord> | undefined;
  if (layout) {
    const odd = Object.keys(layout).filter((key) => !['frame', 'shells', 'parts', 'marks'].includes(key));
    if (odd.length) throw new Error(`overlay.layout 含未知字段：${odd.join('、')}`);
    if (layout.frame && !layout.frame.includes('{{prose}}')) throw new Error('overlay.layout.frame 里要有 {{prose}}，标出正文的位置');
    if (layout.parts && !(Array.isArray(layout.parts) && layout.parts.every((item) => item?.name && ['head', 'before', 'after'].includes(item.where)))) throw new Error('overlay.layout.parts 每项要有 name 和 where（head / before / after）');
  }
  const overlay = value as unknown as Overlay;
  if (value.mechanisms !== undefined) {
    if (!Array.isArray(value.mechanisms)) throw new Error('overlay.mechanisms 需要定义数组');
    overlay.mechanisms = value.mechanisms.map(item =>
      isPlainObject(item) && typeof item.file === 'string' && !('id' in item)
        ? readMechanism(path.resolve(base, item.file)) : withResources(item, base));
  }
  return overlay;
}

/** Legacy shorthand is normalized at the boundary. It has no separate expression compiler. */
export function overlayDefinitions(overlay: Overlay): MechanismDefinition[] {
  const result: MechanismDefinition[] = [];
  const { state, stores, mappings, capabilities, bindings, rules, actions } = overlay;
  if (state || stores || mappings || capabilities || bindings || rules?.length || actions?.length) {
    const combined = structuredClone(state?.stores ?? {});
    for (const [system, scopes] of Object.entries(stores ?? {})) {
      if (!Object.hasOwn(combined, system)) Object.defineProperty(combined, system, { value: {}, enumerable: true });
      for (const [scope, tree] of Object.entries(scopes)) {
        if (Object.hasOwn(combined[system]!, scope)) throw new Error('overlay 多处定义变量树 ' + JSON.stringify([system, scope]));
        Object.defineProperty(combined[system]!, scope, { value: structuredClone(tree), enumerable: true });
      }
    }
    result.push({ id: '@overlay', ...state, rules, actions, bindings, capabilities,
      ...((stores || state?.stores) && { stores: combined }),
      ...((mappings || state?.mappings) && { mappings: [...(state?.mappings ?? []), ...(mappings ?? [])] }) });
  }
  return [...result, ...(overlay.mechanisms ?? [])];
}
