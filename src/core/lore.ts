/** Which lore is in force this turn: constants, keyword hits, recursion, groups, timing — and how it reads. */
import { inspect, isPlainObject, type Json } from '../shared/logic';
import { layoutWriter, uncover, type LayoutRecord } from '../shared/layout';
import type { LoreRecord, PackManifest } from '../shared/pack';
import type { SymbolBinding } from '../transpiler/js-frontend';
import { compileText } from '../transpiler/template-compiler';
import { createMapping } from '../transpiler/variables';
import { adaptSource, createRewriter, mapLiteralText, PROTOCOL_WORDS } from '../transpiler/protocol';
import { rollDice, seededRandom, TemplateHost } from './template-env';

export type LorePatch = Partial<Pick<LoreRecord, 'enabled' | 'constant' | 'keys' | 'keys2' | 'order' | 'depth' | 'title' | 'probability'>> & { content?: string; removed?: boolean; added?: boolean };
export interface ActiveLore { record: LoreRecord; text: string; why: 'constant' | 'keyword' | 'recursion' | 'sticky' | 'activated' }
/** What reading an entry depends on: how the card keeps its variables, and how it lays out a reply. */
export type LoreTraits = PackManifest['state'] & { layout: LayoutRecord; templateContext?: {
  symbols?: Record<string, SymbolBinding>; shared?: string[]; locals?: Record<string, string[]>;
} };
export interface LoreHistory { depth: number; ids: string[] }

export interface EditIssue { code: string; line: number; column: number; message: string }
export type EditedLore = LoreRecord & { candidate?: LorePatch; issues?: string[]; diagnostics?: EditIssue[] };
type CompiledEdit = Pick<LoreRecord, 'text' | 'body' | 'when' | 'flags' | 'derived'> & { issues: string[]; diagnostics: EditIssue[] };

/** A failed candidate is never executable. effectiveLore keeps the last good text and conditions. */
export function compileEdit(content: string, traits: LoreTraits, titles: (title: string, book: string | null) => string | null, id?: string): CompiledEdit {
  const { framework, blocks, templateContext } = traits;
  const rewriter = createRewriter(framework, blocks);
  const result = compileText(adaptSource(content).text, {
    variables: createMapping(framework), resolveEntry: titles, shared: new Set(templateContext?.shared),
    symbols: templateContext?.symbols, locals: id ? templateContext?.locals?.[id] : undefined,
  });
  const diagnostics: EditIssue[] = result.issues.map(({ code, line, column, message }) => ({ code, line, column, message }));
  const derived = new Set<string>();
  const parts: string[] = [];
  const body = result.kind === 'template' ? mapLiteralText(result.body, (text) => {
    const value = rewriter.text(text); parts.push(value); return value;
  }) : null;
  try {
    if (body) inspect(body, true).derived.forEach((key) => derived.add(key));
    for (const condition of result.decorators.when) inspect(condition).derived.forEach((key) => derived.add(key));
  } catch (error) { diagnostics.push({ code: 'logic', line: 1, column: 1, message: (error as Error).message }); }
  return {
    text: body ? parts.join('') : rewriter.text(result.text), body,
    when: diagnostics.length ? [false, ...result.decorators.when] : result.decorators.when,
    flags: [...result.decorators.flags], derived: [...derived], diagnostics,
    issues: diagnostics.map((issue) => `第 ${issue.line} 行第 ${issue.column} 列：${issue.message}`),
  };
}

const writers = new WeakMap<LayoutRecord, { touches(value: string): boolean; text(value: string): string; known: Map<string, string> }>();
/** Advice as the writing agent reads it: the pieces of a reply are arguments, not tags. Works on finished text, because a template only shows its tags whole once it is filled in. */
export function plainWording(source: string, layout: LayoutRecord): string {
  // `<START>` and its like only told a host where one sample dialogue ends and the next begins.
  const text = uncover(layout, /<(?:START|END)>/.test(source) ? source.replace(/^[ \t]*<END>[ \t]*\n?/gm, '').replace(/^\s*<START>[ \t]*\n?/, '').replace(/^[ \t]*<START>[ \t]*$/gm, '———') : source);
  let writer = writers.get(layout);
  if (!writer) writers.set(layout, (writer = { ...layoutWriter(layout), known: new Map() }));
  if (!writer.touches(text)) return text;
  const known = writer.known.get(text);
  if (known !== undefined) return known;
  const value = writer.text(text);
  if (writer.known.size > 200) writer.known.clear();
  writer.known.set(text, value);
  return value;
}

const spoken = new Map<string, string>();
/** Text a card's own scripts or panels produce while the story runs. It is written for a single reply, like the rest of the card was. */
export function nativeWording(text: string, traits: LoreTraits): string {
  if (!PROTOCOL_WORDS.test(text)) return plainWording(text, traits.layout);
  const key = `${traits.framework}|${traits.blocks}|${text}`;
  const known = spoken.get(key);
  if (known !== undefined) return plainWording(known, traits.layout);
  const value = createRewriter(traits.framework, traits.blocks).text(adaptSource(text).text);
  if (spoken.size > 60) spoken.clear();
  spoken.set(key, value);
  return plainWording(value, traits.layout);
}

/** Card lore with this story's edits applied, oldest edit first. */
export function effectiveLore(lore: LoreRecord[], edits: { uid: number; patch: LorePatch }[], traits: LoreTraits): EditedLore[] {
  if (!edits.length) return lore;
  const records = new Map<number, EditedLore>(lore.map((item) => [item.uid, item]));
  const removed = new Set<number>();
  const titles = new Map<string, string>();
  for (const item of [...lore].reverse()) {
    titles.set(item.title, item.id); titles.set(String(item.uid), item.id); titles.set(`${item.book}\u0000${item.title}`, item.id);
  }
  for (const { uid, patch } of edits) {
    const id = records.get(uid)?.id ?? `x${uid}`;
    titles.set(String(uid), id);
    if (patch.title) titles.set(patch.title, id);
  }
  const resolve = (title: string, book: string | null) => (book ? titles.get(`${book}\u0000${title}`) : undefined) ?? titles.get(title) ?? null;
  for (const { uid, patch } of edits) {
    if (patch.removed) { removed.add(uid); continue; }
    const { content, removed: _removed, added: _added, ...rest } = patch;
    const record = records.get(uid);
    if (!record && content === undefined) continue;
    const item: EditedLore = record ?? {
      id: `x${uid}`, uid, book: '', title: `自定义条目 ${uid}`, kind: 'world', enabled: true, constant: false, keys: [], keys2: [], logic: 'and_any', slot: 'before_char', depth: 4, role: 'system', order: 100, probability: 100, group: [], groupWeight: 100, groupOverride: false,
      sticky: 0, cooldown: 0, delay: 0, scanDepth: null, caseSensitive: null, wholeWords: null, excludeRecursion: false, preventRecursion: false, delayUntilRecursion: 0, outlet: '', derived: [], text: '', body: null, flags: [], when: [false],
    };
    const compiled = content === undefined ? undefined : compileEdit(content, traits, resolve, item.id);
    if (compiled?.issues.length) {
      records.set(uid, { ...item, ...(!record ? { locked: compiled.issues.join('；'), enabled: false } : {}),
        candidate: patch, diagnostics: compiled.diagnostics, issues: compiled.issues });
      continue;
    }
    if (_removed === false || _added) removed.delete(uid);
    const restored = item.locked && item.candidate ? { enabled: item.candidate.enabled ?? true } : {};
    records.set(uid, { ...item, ...(compiled ? restored : {}), ...rest, ...(compiled ? { ...compiled, locked: undefined, candidate: undefined } : {}) });
  }
  return [...records.values()].filter((record) => !removed.has(record.uid));
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function keyMatches(key: string, text: string, record: Pick<LoreRecord, 'caseSensitive' | 'wholeWords'>): boolean {
  const raw = key.trim();
  if (!raw) return false;
  const pattern = /^\/([\s\S]+)\/([a-z]*)$/i.exec(raw);
  if (pattern) return new RegExp(pattern[1]!, pattern[2]!.replace(/g/g, '')).test(text);
  const haystack = record.caseSensitive ? text : text.toLowerCase();
  const needle = record.caseSensitive ? raw : raw.toLowerCase();
  if (record.wholeWords !== false && /^[\w'-]+$/.test(needle) && needle.length > 1) return new RegExp(`(?:^|[^\\w])${escape(needle)}(?:$|[^\\w])`).test(haystack);
  return haystack.includes(needle);
}

function hit(record: LoreRecord, text: string, expand: (value: string) => string): boolean {
  if (!record.keys.some((key) => keyMatches(expand(key), text, record))) return false;
  if (!record.keys2.length) return true;
  const matches = record.keys2.map((key) => keyMatches(expand(key), text, record));
  switch (record.logic) {
    case 'and_all': return matches.every(Boolean);
    case 'not_all': return !matches.every(Boolean);
    case 'not_any': return !matches.some(Boolean);
    default: return matches.some(Boolean);
  }
}

export interface LoreRequest {
  lore: LoreRecord[]; host: TemplateHost;
  /** Newest first; the player's current line comes first. */
  messages: string[];
  /** Extra text that takes part in matching: program notes and activation keywords. */
  scan: string[];
  scanDepth: number; depth: number; history: LoreHistory[]; seed: string; user: string; char: string;
}

const TURNS = (messages: number) => Math.ceil(messages / 2);

export function activateLore(request: LoreRequest): { active: ActiveLore[]; errors: string[]; triggered: string[] } {
  const { host, history, depth } = request;
  const errors = request.lore.flatMap((entry: EditedLore) => (entry.issues ?? []).map((message) => `${entry.title} [${entry.id}]：${message}`));
  const active = new Map<string, ActiveLore>();
  const random = seededRandom(`${request.seed}|lore`);
  const expand = (value: string) => value.replace(/\{\{user\}\}/gi, request.user).replace(/\{\{char\}\}/gi, request.char);
  const pool = request.lore.filter((record) => record.enabled && !record.locked && !record.flags.includes('dont_activate') && !record.flags.some((flag) => flag.startsWith('render_')) && record.slot !== 'outlet');
  const lastSeen = new Map<string, number>();
  for (const item of history) for (const id of item.ids) lastSeen.set(id, Math.max(lastSeen.get(id) ?? -1, item.depth));
  const windowText = (record: LoreRecord) => [...request.messages.slice(0, Math.max(1, record.scanDepth ?? request.scanDepth)), ...request.scan].join('\n');
  const allowed = (record: LoreRecord): boolean => { try { return host.when(record); } catch (error) { errors.push(`${record.title}：${(error as Error).message}`); return false; } };
  const timing = (record: LoreRecord): 'sticky' | 'blocked' | null => {
    const seen = lastSeen.get(record.id);
    if (record.delay && depth < TURNS(record.delay)) return 'blocked';
    if (seen === undefined) return null;
    const gap = depth - seen;
    if (record.sticky && gap <= TURNS(record.sticky)) return 'sticky';
    if (record.cooldown && gap <= TURNS(record.sticky) + TURNS(record.cooldown)) return 'blocked';
    return null;
  };
  const chance = (record: LoreRecord) => record.probability >= 100 || rollDice('1d100', random) <= record.probability;
  const take = (record: LoreRecord, why: ActiveLore['why']): boolean => {
    if (active.has(record.id) || !allowed(record)) return false;
    try {
      const text = host.text(record).trim();
      active.set(record.id, { record, text, why });
      return true;
    } catch (error) { errors.push(`${record.title}：${(error as Error).message}`); return false; }
  };

  const matches = (record: LoreRecord, text: string) => {
    try { return hit(record, text, expand); }
    catch (error) { errors.push(`${record.title} [${record.id}]：${(error as Error).message}`); return false; }
  };
  const fresh: string[] = [];
  for (const record of pool) {
    if (record.constant) { if (chance(record)) take(record, 'constant'); continue; }
    if (record.delayUntilRecursion) continue;
    const state = timing(record);
    if (state === 'blocked') continue;
    if (state === 'sticky') { take(record, 'sticky'); continue; }
    if (matches(record, windowText(record)) && chance(record) && take(record, 'keyword')) fresh.push(record.id);
  }
  // Templates may switch further entries on while they render.
  const pull = () => { for (const [id] of host.activated) { const record = request.lore.find((item) => item.id === id); if (record && !active.has(id)) take(record, 'activated'); } };
  pull();
  // Monotone expansion: each id can enter active only once, including activation by templates.
  // A repeated frontier cannot enable another entry and must not reroll its probability.
  for (let level = 1; ; level++) {
    host.input.signal?.throwIfAborted();
    const previous = active.size;
    const spoken = [...active.values()].filter((item) => !item.record.preventRecursion).map((item) => item.text).join('\n') + host.keywords.join('\n');
    for (const record of pool) {
      if (active.has(record.id) || record.constant || record.excludeRecursion || record.delayUntilRecursion > level || timing(record) === 'blocked') continue;
      if (matches(record, spoken) && chance(record) && take(record, 'recursion')) fresh.push(record.id);
    }
    pull();
    if (previous === active.size) break;
  }

  // One entry per group: explicit priority first, otherwise a weighted draw.
  const groups = new Map<string, ActiveLore[]>();
  for (const item of active.values()) for (const name of item.record.group) groups.set(name, [...(groups.get(name) ?? []), item]);
  for (const members of groups.values()) {
    const present = members.filter((item) => active.has(item.record.id));
    if (present.length < 2) continue;
    const sticky = present.find((item) => item.why === 'sticky');
    const override = present.filter((item) => item.record.groupOverride).sort((a, b) => b.record.order - a.record.order)[0];
    let winner = sticky ?? override;
    if (!winner) {
      let draw = random() * present.reduce((sum, item) => sum + Math.max(1, item.record.groupWeight), 0);
      winner = present.find((item) => (draw -= Math.max(1, item.record.groupWeight)) <= 0) ?? present[0]!;
    }
    for (const item of present) if (item !== winner) active.delete(item.record.id);
  }
  const order = { before_char: 0, after_char: 1, before_examples: 2, after_examples: 3, before_note: 4, after_note: 5, at_depth: 6, outlet: 7 } as Record<string, number>;
  const list = [...active.values()].filter((item) => item.text).sort((a, b) => (order[a.record.slot] ?? 9) - (order[b.record.slot] ?? 9) || b.record.depth - a.record.depth || a.record.order - b.record.order);
  return { active: list, errors, triggered: fresh.filter((id) => active.has(id)) };
}

/** Page scripts describe entries in the host's vocabulary; the engine keeps its own. */
export function patchFromHost(entry: Record<string, any>, original: Record<string, any> | null): LorePatch {
  const patch: LorePatch = {};
  const strategy = isPlainObject(entry.strategy) ? (entry.strategy as Record<string, any>) : null;
  if (typeof entry.enabled === 'boolean') patch.enabled = entry.enabled;
  if (typeof entry.disable === 'boolean') patch.enabled = !entry.disable;
  if (typeof entry.name === 'string' && entry.name !== original?.name) patch.title = entry.name;
  if (typeof entry.comment === 'string' && entry.comment !== original?.name) patch.title = entry.comment;
  if (typeof entry.content === 'string' && entry.content !== original?.content) patch.content = entry.content;
  if (strategy?.type) patch.constant = strategy.type === 'constant';
  else if (typeof entry.constant === 'boolean') patch.constant = entry.constant;
  const strings = (value: unknown): string[] | undefined => (Array.isArray(value) ? value.map((item) => (item instanceof RegExp ? String(item) : isPlainObject(item) ? '' : String(item))).filter(Boolean) : undefined);
  const keys = strings(strategy?.keys ?? entry.keys ?? entry.key);
  const keys2 = strings(strategy?.keys_secondary?.keys ?? entry.keysecondary);
  if (keys) patch.keys = keys;
  if (keys2) patch.keys2 = keys2;
  if (typeof entry.probability === 'number') patch.probability = entry.probability;
  if (isPlainObject(entry.position)) { const position = entry.position as Record<string, any>; if (typeof position.order === 'number') patch.order = position.order; if (typeof position.depth === 'number') patch.depth = position.depth; }
  if (typeof entry.order === 'number') patch.order = entry.order;
  return patch;
}

export const hostEntryJson = (value: Json): Record<string, any> => value as Record<string, any>;
