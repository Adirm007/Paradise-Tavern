/** An immutable view of the input, built before any overlay changes normalized card objects. */
import { createHash } from 'node:crypto';
import path from 'node:path';
import { parseFragment, type DefaultTreeAdapterMap } from 'parse5';
import { isPlainObject } from '../shared/logic';
import { hostPreset } from '../shared/prompts';
import type { DependencyGraph, ReviewAnnotation, SourceRef } from '../shared/pack';
import type { SourceCard } from './card-reader';
import { currentCache } from './cache';
import { writeChunks } from './trace-store';

type Dict = Record<string, any>;
export interface SourceDocument {
  file: string;
  kind: string;
  format: string;
  main: boolean;
  raw: boolean;
  text: string;
  payload: unknown;
  files: Map<string, Uint8Array>;
  avatar: { data: Uint8Array; mime: string } | null;
}

export interface IndexedSource extends SourceRef {
  /** Raw UTF-16 span in the decoded JSON payload. start/end address the decoded field (or parent). */
  fileStart?: number;
  fileEnd?: number;
  encoding?: 'base64';
  activation?: Dict;
  moduleId?: string;
  language?: string;
}

const digest = (content: string | Uint8Array) => createHash('sha256').update(content).digest('hex');
const segment = (key: string) => key.replace(/~/g, '~0').replace(/\//g, '~1');
const isObject = (value: unknown): value is Dict => value !== null && typeof value === 'object';

function lineLocator(source: string) {
  const starts = [0];
  for (const match of source.matchAll(/\r\n?|\n/g)) starts.push(match.index + match[0].length);
  return (offset: number) => {
    let low = 0;
    let high = starts.length;
    while (low + 1 < high) {
      const mid = Math.floor((low + high) / 2);
      if (starts[mid]! > offset) high = mid;
      else low = mid;
    }
    return { line: low + 1, column: offset - starts[low]! + 1 };
  };
}

/** Token offsets, never indexOf(value) – identical values and escaped characters occur frequently. */
function positions(text: string): Map<string, [number, number]> {
  const out = new Map<string, [number, number]>();
  const stack: { path: string; next: number; key?: string; start: number }[] = [];
  const tokens = /"[^"\\]*(?:\\.[^"\\]*)*"|[{}\[\]:,]|[^\s{}\[\]:,"]+/gy;
  const ws = /\s*/y;
  for (let at = 0; at < text.length;) {
    ws.lastIndex = at;
    ws.exec(text);
    at = ws.lastIndex;
    if (at === text.length) break;
    tokens.lastIndex = at;
    const token = tokens.exec(text)?.[0];
    if (!token) throw new Error('JSON 位置无法解析 @' + at);
    const start = at;
    at = tokens.lastIndex;
    if (token === ',' || token === ':') continue;
    if (token === '}' || token === ']') {
      const frame = stack.pop()!;
      out.set(frame.path, [frame.start, at]);
      continue;
    }
    const parent = stack.at(-1);
    if (parent && parent.next < 0 && parent.key === undefined) {
      parent.key = segment(JSON.parse(token));
      continue;
    }
    const pointer = parent ? parent.path + '/' + (parent.key ?? parent.next++) : '';
    if (parent) parent.key = undefined;
    if (token === '{' || token === '[') stack.push({ path: pointer, start, next: token === '[' ? 0 : -1 });
    else out.set(pointer, token.startsWith('"') ? [start + 1, at - 1] : [start, at]);
  }
  return out;
}

const SIGNS: [string, RegExp][] = [
  ['mvu', /stat_data|display_data|<initvar>|<UpdateVariables?>|<VariableUpdate>|\bMvu\b|registerMvuSchema/i],
  ['xiaobaix', /xb(?:get|set|add|push|del)var|<(?:state|plot-log|varevent)\b|<<taskjs>>/i],
  ['helper', /\b(?:TavernHelper|eventOn|getVariables|updateVariablesWith|triggerSlash|replaceVariables)\b/],
  ['native', /(?:\{\{|\/)(?:get|set|add|inc|dec|flush)(?:global|chat)?var\b|\b(?:get|set)(?:Local|Global)Var\b/i],
  ['ejs', /<%|^@@(?:if|activate|initial_variables)\b/m],
  ['frontend', /<(?:!doctype|html|div|style|script|iframe|button|input|svg)\b|document\.|innerHTML/i],
];
const cardFields: Record<string, string> = {
  first_mes: 'opening', char_greeting: 'opening', description: 'description', char_persona: 'description',
  personality: 'personality', scenario: 'scenario', world_scenario: 'scenario', mes_example: 'example',
  example_dialogue: 'example', system_prompt: 'system', post_history_instructions: 'instruction',
  name: 'character', creator_notes: 'notes', creatorcomment: 'notes',
};

export function indexDocuments(card: SourceCard, docs: SourceDocument[]): IndexedSource[] {
  const cache = currentCache();
  if (cache) return cache.transaction(() => indexInputs(card, docs));
  return indexInputs(card, docs);
}

function indexInputs(card: SourceCard, docs: SourceDocument[]): IndexedSource[] {
  const refs: IndexedSource[] = [];
  const ids = new Set<string>();
  const cache = currentCache();
  const originals = new Map<string, string>();
  const entries = new Map(card.books.flatMap((book) => book.entries.map((entry) => [entry.raw, entry] as const)));
  const scripts = new Map(card.scripts.map((item, index) => [item.raw, { item, moduleId: 's' + (index + 1) }]));
  const regexes = new Map(card.regexes.map((item, index) => [item.raw, { item, id: 'r' + (index + 1) }]));
  const tasks = new Map(card.tasks.filter((item) => item.disabled !== true && String(item.commands ?? '').trim()).map((item, index) => [item, 't' + (index + 1)]));
  const seen = new Map<string, number>();
  for (const doc of docs) {
    const count = (seen.get(doc.file) ?? 0) + 1;
    seen.set(doc.file, count);
    const file = count === 1 ? doc.file : doc.file + '#' + count;
    const offsets = doc.raw ? new Map<string, [number, number]>() : positions(doc.text);
    const locate = lineLocator(doc.text);
    const prompts = new Map<Dict, ReturnType<typeof hostPreset>['items'][number]>();
    const put = (kind: string, pointer: string, title: string, value: string | Uint8Array, extra: Partial<IndexedSource> = {}): IndexedSource => {
      const base = extra.id ?? kind + ':' + file + '#' + pointer;
      let id = base;
      for (let n = 2; ids.has(id); n++) id = base + '~' + n;
      ids.add(id);
      const binary = typeof value !== 'string';
      const hash = digest(value);
      const identity = (binary ? 'b:' : 't:') + hash;
      const saved = originals.get(identity);
      const text = binary ? saved ?? Buffer.from(value).toString('base64') : saved === value ? saved : value;
      if (saved === undefined) originals.set(identity, text);
      const span = offsets.get(pointer);
      const systems = new Set(extra.systems ?? []);
      if (!binary && (kind !== 'extension' || typeof value === 'string' && !/^\s*[[{]/.test(value)) && kind !== 'metadata') for (const [system, sign] of SIGNS) if (sign.test(text)) systems.add(system);
      const ref: IndexedSource = {
        kind, file, title, path: pointer, text, hash, enabled: true, start: 0, end: text.length, bytes: Buffer.byteLength(value),
        ...locate(span?.[0] ?? 0), ...(span && { fileStart: span[0], fileEnd: span[1] }), ...(binary && { encoding: 'base64' as const }),
        ...extra, id, systems: [...systems],
      };
      ref.role ??= binary || kind === 'asset' ? 'resource' :
        kind === 'metadata' || kind === 'order' || (kind === 'extension' && !systems.size && /^\s*[[{]/.test(text)) ? 'structure' : 'content';
      ref.scope ??= extra.activation?.scope ?? (kind === 'lore' ? extra.activation?.book : undefined);
      ref.phase ??= kind === 'opening' ? 'open' : kind === 'script' ? 'load' :
        kind === 'frontend' || kind === 'button' ? 'page' : kind === 'action' ? 'action' :
        kind === 'lore' || kind === 'preset' ? 'prepare' : undefined;
      refs.push(ref);
      return ref;
    };

    function parts(parent: IndexedSource) {
      const text = parent.text!;
      if (parent.encoding || parent.language === 'css') return;
      type Fragment = [kind: string, title: string, start: number, end: number, systems: string[], language?: string];
      const ranges: Fragment[] = [];
      const key = ['parts', parent.hash, parent.kind, parent.language];
      const line = lineLocator(text);
      const counters = new Map<string, number>();
      const fragment = (kind: string, title: string, start: number, end: number, systems: string[], language?: string) => {
        const index = (counters.get(kind) ?? 0) + 1;
        counters.set(kind, index);
        ranges.push([kind, title, start, end, systems, language]);
        return put(kind, parent.path, title, text.slice(start, end), {
          id: parent.id + '/' + kind + ':' + index, parent: parent.id, enabled: parent.enabled,
          language, systems, start, end, ...line(start),
        });
      };
      if (!text.includes('<')) return;
      const prior = cache?.get<Fragment[]>('index', key);
      if (prior) { for (const span of prior) fragment(...span); return; }
      if (parent.kind !== 'script' && parent.kind !== 'function') {
        for (const block of text.matchAll(/<(initvar|state|plot-log|UpdateVariables?|VariableUpdate)\b[^>]*>[\s\S]*?<\/\1\s*>/gi)) {
          fragment('variable', block[1]!, block.index, block.index + block[0].length, [/^(state|plot-log)$/i.test(block[1]!) ? 'xiaobaix' : 'mvu']);
        }
      }
      if (!/<[a-z!][^>]*>/i.test(text) || parent.language === 'js') { cache?.put('index', key, ranges); return; }
      if (parent.kind !== 'frontend' && /<(?:!doctype|html|body|div|span|p|button|input|style|script|img|iframe|svg|form|canvas|section|article|audio|video)\b/i.test(text)) {
        fragment('frontend', 'HTML', 0, text.length, ['frontend'], 'html');
      }
      const nodes: DefaultTreeAdapterMap['node'][] = [parseFragment(text, { sourceCodeLocationInfo: true })];
      for (const node of nodes) {
        if ('childNodes' in node) for (const child of node.childNodes) nodes.push(child);
        if ('content' in node && node.content) nodes.push(node.content);
        if (!('tagName' in node) || !node.sourceCodeLocation) continue;
        const { tagName, sourceCodeLocation: loc } = node;
        if (tagName === 'script' || tagName === 'style') {
          const start = loc.startTag?.endOffset ?? loc.startOffset;
          const end = loc.endTag?.startOffset ?? loc.endOffset;
          if (end > start) fragment('frontend', tagName, start, end, ['frontend'], tagName === 'script' ? 'js' : 'css');
        }
        if (tagName === 'button' || node.attrs.some((attr) => attr.name === 'onclick' || attr.name === 'data-action' || (attr.name === 'role' && attr.value === 'button'))) {
          const title = node.attrs.find((attr) => ['id', 'name', 'data-action'].includes(attr.name))?.value || tagName;
          fragment('button', title, loc.startOffset, loc.endOffset, ['frontend'], 'html');
        }
        for (const attr of node.attrs) {
          const range = loc.attrs?.[attr.name];
          if (!range) continue;
          const raw = text.slice(range.startOffset, range.endOffset);
          const prefix = /^[^=]*=\s*['"]?/.exec(raw);
          if (!prefix) continue;
          const start = range.startOffset + prefix[0].length;
          const end = range.endOffset - (/['"]$/.test(raw) ? 1 : 0);
          if (/^on\w+$/.test(attr.name) || attr.name === 'style') fragment('frontend', attr.name, start, end, ['frontend'], attr.name === 'style' ? 'css' : 'js');
          else if (/^(?:src|srcset|poster|href)$/.test(attr.name)) fragment('asset', attr.name, start, end, ['frontend']);
        }
      }
      cache?.put('index', key, ranges);
    }

    type Cursor = { value: unknown; pointer: string; key: string; owner?: Dict; enabled: boolean; parent?: string; bundle?: string; covered?: boolean };
    const stack: Cursor[] = [{ value: doc.payload, pointer: '', key: '', enabled: true }];
    while (stack.length) {
      const cursor = stack.pop()!;
      const { value, pointer, key, owner } = cursor;
      let { enabled, parent, covered, bundle } = cursor;
      const span = offsets.get(pointer);
      const raw = () => typeof value === 'string' ? value : span ? doc.text.slice(...span) : JSON.stringify(value);
      const add = (kind: string, title = key, extra: Partial<IndexedSource> = {}) => {
        const ref = put(kind, pointer, title, raw(), { enabled, parent, ...extra });
        if (kind === 'extension' && typeof value !== 'string') ref.role = 'structure';
        if (typeof value !== 'string' && kind === 'extension' && !extra.systems) ref.systems = [];
        if (typeof value === 'string' && !['asset', 'metadata'].includes(kind)) parts(ref);
        return ref;
      };
      const top = /^\/(?:data\/)?[^/]+$/.test(pointer);
      const lore = owner && entries.get(owner);
      const script = owner && scripts.get(owner);
      const regex = owner && regexes.get(owner);
      const prompt = owner && prompts.get(owner);
      if (isObject(value)) {
        if (value.enabled === false || value.disabled === true || value.disable === true) enabled = false;
        if (Array.isArray(value.prompts)) {
          for (const item of hostPreset(value).items) prompts.set(value.prompts[item.index], item);
        }
        if (value.definition && (/state/i.test(key) || value.definition.format === 1)) bundle = pointer;
        if (lore && key === 'extensions') enabled = lore.enabled;
        const slot = prompts.get(value);
        if (slot && !Object.hasOwn(value, 'content')) {
          add('preset', slot.name, { enabled: false, systems: ['preset'], activation: { id: slot.id, marker: slot.marker, ordinal: slot.ordinal, slot: slot.slot, role: slot.role } });
          covered = true;
        }
        if (/\/extensions\/[^/]+$/.test(pointer) || (top && key === 'prompt_order')) {
          const ref = add(key === 'prompt_order' ? 'order' : 'extension', key, { systems: bundle ? ['xiaobaix'] : [] });
          parent = ref.id;
          covered = true;
        }
        const helperTuple = Array.isArray(owner) && owner[0] === 'variables' && key === '1';
        if (key === 'variables' || key === 'TavernHelper_characterScriptVariables' || helperTuple || (script && key === 'data')) {
          const scope = script ? 'script' : 'chat';
          parent = add('variable', key, { systems: [/TavernHelper|tavern_helper/i.test(pointer) || script ? 'helper' : 'native'], moduleId: script?.moduleId, activation: { scope } }).id;
          covered = true;
        } else if (bundle && /^\/definition\/(?:initial|schema|openings\/[^/]+|(?:rules|triggers|constraints|actions)\/[^/]+)$/.test(pointer.slice(bundle.length))) {
          const section = pointer.slice(bundle.length).split('/')[2]!;
          const kind = section === 'actions' ? 'action' : ['rules', 'triggers', 'constraints'].includes(section) ? 'rule' : 'variable';
          const title = String(value.title ?? value.id ?? key);
          parent = add(kind, title, { systems: ['xiaobaix'], activation: { section, key } }).id;
          covered = true;
        }
        if (prompt && key === 'extensions') enabled = prompt.enabled;
        if (entries.has(value) && typeof value.content !== 'string') {
          const item = entries.get(value)!;
          add('lore', item.title, { id: 'lore:' + item.id, enabled: item.enabled, activation: { uid: item.uid, book: item.book, keys: item.keys } });
        }
        const rows = Object.entries(value);
        if (!rows.length && !covered) add('metadata', key || file);
        for (let i = rows.length - 1; i >= 0; i--) {
          const [name, child] = rows[i]!;
          stack.push({ value: child, pointer: pointer + '/' + segment(name), key: name, owner: value, enabled, parent, bundle, covered });
        }
        continue;
      }
      if (doc.kind === 'frontend') {
        add('frontend', file, { language: doc.format === 'css' ? 'css' : 'html', systems: ['frontend'] });
      } else if (lore && key === 'content' && typeof value === 'string') {
        const { uid, book, constant, keys, keys2, logic, selective, order, depth, role, slot, group, probability, sticky, cooldown, delay, automation, outlet } = lore;
        const ref = add('lore', lore.title, { id: 'lore:' + lore.id, enabled: lore.enabled,
          activation: { uid, book, constant, keys, keys2, logic, selective, order, depth, role, slot, group, probability, sticky, cooldown, delay, automation, outlet } });
        if (/\[\s*(?:initvar|InitialVariables)\s*\]/i.test(lore.title) || /^@@initial_variables\b/m.test(value)) {
          put('variable', pointer, lore.title, value, { parent: ref.id, id: ref.id + '/initial', enabled: lore.enabled, systems: [/\[\s*initvar/i.test(lore.title) ? 'mvu' : 'native'] });
        }
      } else if ((script || owner?.type === 'script' || /\/(?:scripts|TavernHelper_scripts)\/[^/]+(?:\/value)?\/content$/.test(pointer)) && key === 'content') {
        add('script', script?.item.name ?? String(owner?.name ?? key), { ...(script && { id: 'script:' + script.moduleId, moduleId: script.moduleId, enabled: script.item.enabled }),
          language: 'js', systems: ['helper'], activation: { id: owner?.id, folder: script?.item.folder, buttons: script?.item.buttons } });
      } else if (regex && /^(?:findRegex|find_regex|replaceString|replace_string)$/.test(key)) {
        const { item, id } = regex;
        add('regex', item.name, { id: 'regex:' + id + (key.startsWith('find') ? '/find' : ''), enabled: item.enabled, systems: ['regex'],
          activation: { placement: item.placement, promptOnly: item.promptOnly, markdownOnly: item.markdownOnly, minDepth: item.minDepth, maxDepth: item.maxDepth } });
      } else if (prompt && key === 'content') {
        const { id, ordinal, role, depth, slot, prefill, marker, place } = prompt;
        add('preset', prompt.name, { enabled: prompt.enabled, systems: ['preset'], activation: { id, ordinal, role, depth, slot, prefill, marker, place } });
      } else if (key === 'commands' && /\/tasks\//.test(pointer)) {
        add('task', String(owner?.name ?? key), { systems: ['xiaobaix'], moduleId: owner && tasks.get(owner), activation: { triggerTiming: owner?.triggerTiming, interval: owner?.interval } });
      } else if (bundle && /^\/(?:scripts|functions)\/[^/]+$/.test(pointer.slice(bundle.length))) {
        const fn = pointer.includes('/functions/');
        const index = Object.keys(owner!).filter((name) => String(owner![name] ?? '').trim()).indexOf(key);
        add(fn ? 'function' : 'script', key, { language: 'js', systems: ['xiaobaix'], ...(!fn && index >= 0 && { moduleId: 'b' + (index + 1) }) });
      } else if (/\/(?:alternate_greetings|group_only_greetings)\/[^/]+$/.test(pointer)) {
        const group = pointer.includes('group_only_greetings');
        const ordinal = Object.keys(owner!).indexOf(key) + (group ? 1 : 2);
        add('opening', (group ? '群聊开场 ' : '开场 ') + ordinal, { enabled: doc.main && !group, activation: { group, ordinal }, ...(doc.main && { id: 'opening:' + (group ? 'g' : 'o') + ordinal }) });
      } else if (doc.kind === 'card' && top && Object.hasOwn(cardFields, key)) {
        const kind = cardFields[key]!;
        add(kind, key, { enabled: doc.main, ...(kind === 'opening' && doc.main && { id: 'opening:o1', activation: { ordinal: 1 } }) });
      } else if (key === 'uri' && /\/assets\/[^/]+\/uri$/.test(pointer)) {
        const ref = add('asset', String(owner?.name ?? key), { activation: { type: owner?.type, ext: owner?.ext } });
        if (typeof value === 'string' && /^data:[^,]*;base64,/i.test(value)) {
          const start = value.indexOf(',') + 1;
          put('asset', pointer, ref.title, Buffer.from(value.slice(start), 'base64'), { id: ref.id + '/data', parent: ref.id, start, end: value.length, enabled, ...lineLocator(value)(start) });
        }
      } else if (pointer.endsWith('/depth_prompt/prompt')) {
        add('instruction', 'depth_prompt', { activation: { depth: owner?.depth, role: owner?.role } });
      } else if (typeof value === 'string' && /^(?:html|template|css|style|js|script|javascript)$/i.test(key)) {
        add('frontend', key, { language: /^(css|style)$/i.test(key) ? 'css' : /^(html|template)$/i.test(key) ? 'html' : 'js', systems: ['frontend'] });
      } else if (typeof value === 'string' && /(?:^|\/)assets\//.test(pointer) && /^(?:url|src|data)$/i.test(key)) {
        add('asset', String(owner?.name ?? key));
      } else if (typeof value === 'string' && /^data:[^,]*;base64,/i.test(value)) {
        add('asset', key);
      } else if (!covered || (typeof value === 'string' && SIGNS.some(([, pattern]) => pattern.test(value)))) {
        const activeText = typeof value === 'string' && SIGNS.some(([, pattern]) => pattern.test(value));
        add(pointer.includes('/extensions/') || activeText ? 'extension' : 'metadata', key || file);
      }
    }
    for (const [name, bytes] of doc.files) {
      const language = /\.(?:[cm]?js|html?|css)$/i.test(name) ? (/js$/i.test(name) ? 'js' : /css$/i.test(name) ? 'css' : 'html') : undefined;
      const ref = put('asset', '/files/' + segment(name), name, bytes);
      if (language) {
        const frontend = put('frontend', ref.path, name, Buffer.from(bytes).toString('utf8'), { parent: ref.id, systems: ['frontend'], language });
        parts(frontend);
      }
    }
    if (doc.avatar) put('asset', '/avatar', 'avatar', doc.avatar.data, { activation: { mime: doc.avatar.mime } });
  }
  return refs;
}

/** For callers constructing SourceCard directly, positions address the normalized in-memory document. */
export function buildSourceIndex(card: SourceCard): IndexedSource[] {
  if (card.sources) return card.sources;
  const books = card.books.map((book) => ({ ...book, entries: book.entries.map((entry) => ({
    ...entry, raw: { ...entry.raw, content: entry.content },
  })) }));
  const scripts = card.scripts.map((item) => ({ ...item, raw: { ...item.raw, name: item.name, content: item.content, data: item.data } }));
  const regexes = card.regexes.map((item) => ({ ...item, raw: { ...item.raw, findRegex: item.find, replaceString: item.replace } }));
  const payload = {
    name: card.name, description: card.description, personality: card.personality, scenario: card.scenario,
    first_mes: card.greetings[0] ?? '', alternate_greetings: card.greetings.slice(1), group_only_greetings: card.groupGreetings,
    mes_example: card.examples, system_prompt: card.system, post_history_instructions: card.instruction,
    creator_notes: card.notes, extensions: card.extensions, assets: card.assets.map(({ data: _, ...item }) => item),
    books: books.map((book) => ({ entries: book.entries.map((entry) => entry.raw) })),
    prompts: card.prompts.map((item) => ({ ...item, identifier: item.id })),
    scripts: scripts.map((item) => item.raw), regexes: regexes.map((item) => item.raw), tasks: card.tasks,
  };
  return indexDocuments({ ...card, books, scripts, regexes }, [{ file: path.basename(card.file), kind: 'card', format: card.format, raw: false, main: true, payload,
    text: JSON.stringify(payload), files: new Map(card.assets.flatMap((item) => item.data ? [[item.uri, item.data]] : [])), avatar: card.avatar }]);
}

/** Observation pointers and writer judgements belong to a given review. Project them when
 * reading, so revising a note or rerunning a probe never changes the immutable original. */
export function sourceEvidence(graph?: DependencyGraph, notes: readonly ReviewAnnotation[] = []) {
  const traces = new Map<string, NonNullable<SourceRef['trace']>>();
  if (graph?.traceFile) for (const edge of graph.edges) {
    if (!edge.trace) continue;
    for (const id of [edge.source, edge.from, edge.to]) {
      if (!id) continue;
      const first = traces.get(id);
      if (!first || edge.trace.record < first.record ||
          (edge.trace.record === first.record && (edge.trace.event ?? 0) < (first.event ?? 0))) traces.set(id, edge.trace);
    }
  }
  const accounts = new Map<string, ReviewAnnotation | null>();
  for (const note of notes) {
    if (note.stale || !note.original || (note.kind !== 'fact' && note.kind !== 'observation')) continue;
    // Conflicting accounts stay independent in the ledger.
    for (const id of note.sources) accounts.set(id, accounts.has(id) ? null : note);
  }
  return (ref: SourceRef): SourceRef => {
    const row = { ...ref };
    row.trace ??= traces.get(ref.id);
    const note = accounts.get(ref.id);
    if (note) row.behavior = { original: note.original!, preserved: note.preserve?.join('\n'),
      implementation: note.mechanisms?.join('\n'), unresolved: note.unresolved };
    return row;
  };
}

export function readSource(sources: readonly SourceRef[], id: string, offset = 0, limit?: number) {
  const ref = sources.find((item) => item.id === id);
  if (!ref) throw new Error('找不到来源 ' + id);
  const { text, ...source } = ref;
  if (text === undefined) throw new Error('原文需要从资源文件读取 ' + (ref.rawFile ?? id));
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > text.length) throw new RangeError('offset 超出来源范围');
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit <= 0)) throw new RangeError('limit 应为正整数');
  const end = Math.min(text.length, offset + (limit ?? text.length));
  return { source, text: text.slice(offset, end), total: text.length, offset, end, next: end < text.length ? end : null };
}

// The exact index bytes are part of the gameplay version. Canonicalize one final row
// at a time, including nested metadata and future fields, without reordering arrays.
function sourceFieldOrder(_key: string, value: unknown) {
  return isPlainObject(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value;
}

/** Emit v2 SourceRef[]. Only externalize identical payloads when that saves bytes. The sink
 * must install each content-addressed resource in the same integrity manifest as the index. */
export function* sourceChunks(sources: readonly SourceRef[], resource?: (name: string, data: Uint8Array) => void): Generator<string> {
  const copies = new Map<string, number>();
  const written = new Set<string>();
  if (resource) for (const ref of sources) if (ref.text !== undefined && !ref.encoding)
    copies.set(ref.hash, (copies.get(ref.hash) ?? 0) + 1);
  let block = '[';
  for (const [i, ref] of sources.entries()) {
    let row: SourceRef = ref;
    const count = copies.get(ref.hash) ?? 0;
    if (resource && count > 1 && ref.text !== undefined && !ref.encoding && !/[\ud800-\udfff]/u.test(ref.text)) {
      const rawFile = 'review/raw/' + ref.hash;
      if (Buffer.byteLength(ref.text) * (count - 1) > count * (rawFile.length + 3)) {
        if (!written.has(ref.hash)) {
          resource(rawFile, Buffer.from(ref.text));
          written.add(ref.hash);
        }
        row = { ...ref, text: undefined, rawFile };
      }
    }
    block += (i ? ',' : '') + JSON.stringify(row, sourceFieldOrder);
    if (block.length >= 256 * 1024) { yield block; block = ''; }
  }
  yield block + ']\n';
}

export function writeSourceIndex(file: string, sources: readonly SourceRef[], resource?: (name: string, data: Uint8Array) => void) {
  return writeChunks(file, sourceChunks(sources, resource));
}
