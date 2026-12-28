/**
 * Card containers → one normalized source model.
 *
 * Reads PNG/APNG (tEXt, zTXt, iTXt; V2 and V3 payloads, embedded V3 assets), CharX archives (also when the
 * archive is appended to a picture), plain JSON cards of every spec version, and the loose companions people
 * ship beside a card: world books, presets, regex files and helper scripts.
 */
import { createHash } from 'node:crypto';
import { readFileSync, statSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { unzipSync } from 'fflate';
import { isPlainObject, type Json } from '../shared/logic';
import { toJson } from '../shared/values';
import { hostPreset, hostRegexes, type HostRegex, type PromptPlacement } from '../shared/prompts';
import { indexDocuments, type IndexedSource, type SourceDocument } from './source-index';
export { buildSourceIndex, readSource } from './source-index';

type Dict = Record<string, unknown>;

export type LoreSlot =
  | 'before_char' | 'after_char' | 'before_examples' | 'after_examples' | 'before_note' | 'after_note' | 'at_depth' | 'outlet';

export interface SourceEntry {
  /** Stable id inside the compiled pack. */
  id: string;
  uid: number;
  book: string;
  title: string;
  content: string;
  enabled: boolean;
  constant: boolean;
  selective: boolean;
  keys: string[];
  keys2: string[];
  logic: 'and_any' | 'and_all' | 'not_all' | 'not_any';
  slot: LoreSlot;
  depth: number;
  role: 'system' | 'user' | 'assistant';
  order: number;
  probability: number;
  group: string[];
  groupWeight: number;
  groupOverride: boolean;
  sticky: number;
  cooldown: number;
  delay: number;
  scanDepth: number | null;
  caseSensitive: boolean | null;
  wholeWords: boolean | null;
  excludeRecursion: boolean;
  preventRecursion: boolean;
  delayRecursion: number;
  vectorized: boolean;
  outlet: string;
  automation: string;
  raw: Dict;
}

export interface SourceBook {
  name: string;
  scanDepth: number | null;
  recursive: boolean;
  entries: SourceEntry[];
}

export interface SourceRegex extends HostRegex { raw?: Dict }

export interface SourceScript {
  raw?: Dict;
  id: string;
  name: string;
  info: string;
  content: string;
  enabled: boolean;
  folder: string;
  buttons: { name: string; visible: boolean }[];
  data: Record<string, Json>;
}

export interface SourceAsset {
  type: string;
  name: string;
  uri: string;
  ext: string;
  data: Uint8Array | null;
}

export interface SourcePrompt extends PromptPlacement {
  place?: 'base' | 'turn';
  id: string;
  name: string;
  content: string;
  role: string;
  enabled: boolean;
  depth: number | null;
}

export interface SourceCard {
  sources?: IndexedSource[];
  format: string;
  hash: string;
  file: string;
  name: string;
  version: string;
  creator: string;
  notes: string;
  tags: string[];
  description: string;
  personality: string;
  scenario: string;
  examples: string;
  system: string;
  instruction: string;
  greetings: string[];
  groupGreetings: string[];
  depthPrompt: { text: string; depth: number; role: string } | null;
  books: SourceBook[];
  regexes: SourceRegex[];
  scripts: SourceScript[];
  prompts: SourcePrompt[];
  tasks: Dict[];
  extensions: Dict;
  assets: SourceAsset[];
  avatar: { data: Uint8Array; mime: string } | null;
  warnings: string[];
}

export class CardReadError extends Error {}

const text = (value: unknown): string => (typeof value === 'string' ? value : value === null || value === undefined ? '' : String(value));
const dict = (value: unknown): Dict => (isPlainObject(value) ? value : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : isPlainObject(value) ? Object.values(value) : []);
/** `Number(null)` is 0, which silently turns "not set" into id/depth zero. Only accept real numerals. */
const number = (value: unknown): number | null => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  return null;
};
const bool = (value: unknown, fallback = false): boolean => (typeof value === 'boolean' ? value : fallback);
const tri = (value: unknown): boolean | null => (typeof value === 'boolean' ? value : null);

// ---------------------------------------------------------------------------------------------
// Containers

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function readPngText(buffer: Buffer): Map<string, string> {
  const out = new Map<string, string>();
  let offset = 8;
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('latin1', offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;
    if (type === 'IEND') break;
    if (type !== 'tEXt' && type !== 'zTXt' && type !== 'iTXt') continue;
    const zero = data.indexOf(0);
    if (zero < 0) continue;
    const keyword = data.toString('latin1', 0, zero);
    if (type === 'tEXt') out.set(keyword, data.toString('latin1', zero + 1));
    else if (type === 'zTXt') out.set(keyword, inflateSync(data.subarray(zero + 2)).toString('latin1'));
    else {
      const compressed = data[zero + 1] === 1;
      let cursor = zero + 3;
      cursor = data.indexOf(0, cursor) + 1;
      cursor = data.indexOf(0, cursor) + 1;
      const body = data.subarray(cursor);
      out.set(keyword, (compressed ? inflateSync(body) : body).toString('utf8'));
    }
  }
  return out;
}

function decodePayload(raw: string): string {
  const trimmed = raw.trim();
  const source = trimmed.startsWith('{') ? trimmed : Buffer.from(trimmed, 'base64').toString('utf8');
  return source;
}

function sniffImage(buffer: Uint8Array): string {
  const head = Buffer.from(buffer.subarray(0, 12));
  if (head.subarray(0, 8).equals(PNG_MAGIC)) return 'image/png';
  if (head[0] === 0xff && head[1] === 0xd8) return 'image/jpeg';
  if (head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (head.toString('latin1', 0, 3) === 'GIF') return 'image/gif';
  return 'application/octet-stream';
}

interface Container {
  format: string;
  payload: unknown;
  text: string;
  files: Map<string, Uint8Array>;
  avatar: { data: Uint8Array; mime: string } | null;
}

function openContainer(buffer: Buffer, file: string): Container {
  if (buffer.subarray(0, 8).equals(PNG_MAGIC)) {
    const chunks = readPngText(buffer);
    const files = new Map<string, Uint8Array>();
    for (const [key, value] of chunks) {
      const asset = /^chara-ext-asset_:?(.+)$/.exec(key);
      if (asset) files.set(`__asset:${asset[1]}`, Buffer.from(value, 'base64'));
    }
    const raw = chunks.get('ccv3') ?? chunks.get('chara');
    if (raw) {
      const text = decodePayload(raw);
      return { format: chunks.has('ccv3') ? 'png/v3' : 'png/v2', text, payload: JSON.parse(text.replace(/^\uFEFF/, '')), files, avatar: { data: buffer, mime: 'image/png' } };
    }
  }
  const zipAt = buffer.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  if (zipAt >= 0 && buffer.includes(Buffer.from([0x50, 0x4b, 0x05, 0x06]))) {
    const entries = unzipSync(buffer.subarray(zipAt));
    const card = entries['card.json'];
    if (card) {
      const files = new Map(Object.entries(entries).filter(([name]) => name !== 'card.json' && !name.endsWith('/')));
      return {
        format: 'charx', text: Buffer.from(card).toString('utf8'), payload: JSON.parse(Buffer.from(card).toString('utf8').replace(/^\uFEFF/, '')), files,
        avatar: zipAt > 0 && sniffImage(buffer) !== 'application/octet-stream' ? { data: buffer.subarray(0, zipAt), mime: sniffImage(buffer) } : null,
      };
    }
  }
  if (buffer.subarray(0, 8).equals(PNG_MAGIC)) throw new CardReadError(`图片里没有角色卡数据：${path.basename(file)}`);
  try {
    return { format: 'json', text: buffer.toString('utf8'), payload: JSON.parse(buffer.toString('utf8').replace(/^\uFEFF/, '')), files: new Map(), avatar: null };
  } catch (error) {
    throw new CardReadError(`无法识别的卡文件：${path.basename(file)}（${(error as Error).message}）`);
  }
}

// ---------------------------------------------------------------------------------------------
// Lore

const NUMERIC_SLOTS: LoreSlot[] = ['before_char', 'after_char', 'before_note', 'after_note', 'at_depth', 'before_examples', 'after_examples', 'outlet'];
const TEXT_SLOTS: Record<string, LoreSlot> = {
  before_char: 'before_char', after_char: 'after_char', before_character_definition: 'before_char', after_character_definition: 'after_char',
  before_example_messages: 'before_examples', after_example_messages: 'after_examples', before_author_note: 'before_note', after_author_note: 'after_note',
  at_depth: 'at_depth', at_depth_as_system: 'at_depth', at_depth_as_user: 'at_depth', at_depth_as_assistant: 'at_depth', outlet: 'outlet',
};
const LOGICS = ['and_any', 'not_all', 'not_any', 'and_all'] as const;
const ROLES = ['system', 'user', 'assistant'] as const;

function readEntry(rawValue: unknown, index: number, book: string): SourceEntry {
  const raw = dict(rawValue);
  const ext = dict(raw.extensions);
  const pick = (...names: string[]): unknown => {
    for (const name of names) {
      if (ext[name] !== undefined && ext[name] !== null) return ext[name];
      if (raw[name] !== undefined && raw[name] !== null) return raw[name];
    }
    return undefined;
  };
  const position = pick('position');
  const slot: LoreSlot = typeof position === 'number' ? NUMERIC_SLOTS[position] ?? 'after_char' : TEXT_SLOTS[text(position)] ?? 'after_char';
  const role = pick('role');
  const logic = pick('selectiveLogic', 'selective_logic');
  const groups = text(pick('group')).split(',').map((item) => item.trim()).filter(Boolean);
  const uid = number(raw.id) ?? number(raw.uid) ?? index;
  const useProbability = pick('useProbability', 'use_probability');
  const delayRecursion = pick('delay_until_recursion', 'delayUntilRecursion');
  return {
    id: '',
    uid,
    book,
    title: text(raw.comment) || text(raw.name) || list(raw.keys ?? raw.key).map(text).filter(Boolean).join('、') || `条目 ${uid}`,
    content: text(raw.content),
    enabled: raw.enabled !== undefined ? raw.enabled !== false : raw.disable !== true,
    constant: bool(raw.constant),
    selective: bool(raw.selective),
    keys: list(raw.keys ?? raw.key).map(text).filter((key) => key.trim() !== ''),
    keys2: list(raw.secondary_keys ?? raw.keysecondary).map(text).filter((key) => key.trim() !== ''),
    logic: typeof logic === 'number' ? LOGICS[logic] ?? 'and_any' : (LOGICS as readonly string[]).includes(text(logic)) ? (logic as SourceEntry['logic']) : 'and_any',
    slot,
    depth: number(pick('depth')) ?? 4,
    role: typeof role === 'number' ? ROLES[role] ?? 'system' : (ROLES as readonly string[]).includes(text(role)) ? (role as SourceEntry['role']) : text(position).endsWith('_user') ? 'user' : text(position).endsWith('_assistant') ? 'assistant' : 'system',
    order: number(raw.insertion_order) ?? number(raw.order) ?? 100,
    probability: useProbability === false ? 100 : number(pick('probability')) ?? 100,
    group: groups,
    groupWeight: number(pick('group_weight', 'groupWeight')) ?? 100,
    groupOverride: bool(pick('group_override', 'groupOverride')),
    sticky: number(pick('sticky')) ?? 0,
    cooldown: number(pick('cooldown')) ?? 0,
    delay: number(pick('delay')) ?? 0,
    scanDepth: number(pick('scan_depth', 'scanDepth')),
    caseSensitive: tri(pick('case_sensitive', 'caseSensitive')),
    wholeWords: tri(pick('match_whole_words', 'matchWholeWords')),
    excludeRecursion: bool(pick('exclude_recursion', 'excludeRecursion')),
    preventRecursion: bool(pick('prevent_recursion', 'preventRecursion')),
    delayRecursion: delayRecursion === true ? 1 : number(delayRecursion) ?? 0,
    vectorized: bool(pick('vectorized')),
    outlet: text(pick('outlet_name', 'outletName')),
    automation: text(pick('automation_id', 'automationId')),
    raw,
  };
}

export function readBook(value: unknown, fallbackName: string): SourceBook {
  const raw = dict(value);
  const name = text(raw.name) || fallbackName;
  return {
    name,
    scanDepth: number(raw.scan_depth) ?? number(raw.scanDepth),
    recursive: raw.recursive_scanning !== undefined ? bool(raw.recursive_scanning) : true,
    entries: list(raw.entries).map((entry, index) => readEntry(entry, index, name)),
  };
}

/** Ids must survive duplicate or missing uids: the first keeps the plain number, later ones get a suffix. */
function assignEntryIds(books: SourceBook[], warnings: string[]): void {
  const used = new Set<string>();
  books.forEach((book, bookIndex) => {
    const prefix = bookIndex === 0 ? '' : `b${bookIndex}-`;
    let duplicates = 0;
    for (const entry of book.entries) {
      let id = `${prefix}${entry.uid}`;
      if (used.has(id)) {
        duplicates += 1;
        let extra = 2;
        while (used.has(`${id}~${extra}`)) extra += 1;
        id = `${id}~${extra}`;
      }
      used.add(id);
      entry.id = id;
    }
    if (duplicates) warnings.push(`世界书「${book.name}」有 ${duplicates} 个重复编号，已另行编号保留全部条目`);
  });
}

// ---------------------------------------------------------------------------------------------
// Regexes, scripts, presets

// Raw identity is needed only while locating a row in the original JSON, not in normalized exports.
function locatedRegex(rule: HostRegex, raw: unknown): SourceRegex {
  return Object.defineProperty(rule, 'raw', { value: dict(raw), enumerable: false });
}

export function readRegexes(value: unknown): SourceRegex[] {
  const rows = list(value);
  return hostRegexes(rows).map((rule, index) => locatedRegex(rule, rows[index]));
}

function readScriptTree(value: unknown, folder: string, folderEnabled: boolean, out: SourceScript[]): void {
  for (const item of list(value)) {
    const raw = dict(item);
    const body = isPlainObject(raw.value) ? dict(raw.value) : raw;
    if (raw.type === 'folder') {
      const children = Array.isArray(raw.value) ? raw.value : raw.scripts ?? body.scripts;
      readScriptTree(children, [folder, text(raw.name)].filter(Boolean).join('/'), folderEnabled && raw.enabled !== false, out);
      continue;
    }
    const button = dict(body.button);
    out.push({
      raw: body,
      id: text(body.id) || `script-${out.length}`,
      name: text(body.name) || `脚本 ${out.length + 1}`,
      info: text(body.info),
      content: text(body.content),
      enabled: folderEnabled && (body.enabled ?? raw.enabled) !== false,
      folder,
      buttons: (button.enabled === false ? [] : list(button.buttons ?? body.buttons)).map((entry) => ({ name: text(dict(entry).name), visible: dict(entry).visible !== false })).filter((entry) => entry.name),
      data: dict(toJson(body.data)) as Record<string, Json>,
    });
  }
}

export function readScripts(extensions: Dict): { scripts: SourceScript[]; variables: Record<string, Json> } {
  const scripts: SourceScript[] = [];
  let variables: Record<string, Json> = {};
  const take = (value: unknown): void => {
    if (Array.isArray(value) && value.every((item) => Array.isArray(item) && item.length === 2 && typeof item[0] === 'string')) {
      take(Object.fromEntries(value as [string, unknown][]));
      return;
    }
    const raw = dict(value);
    if (raw.scripts !== undefined) readScriptTree(raw.scripts, '', true, scripts);
    if (isPlainObject(raw.variables)) variables = { ...variables, ...(toJson(raw.variables) as Record<string, Json>) };
  };
  for (const key of ['tavern_helper', 'TavernHelper']) if (extensions[key] !== undefined) take(extensions[key]);
  if (Array.isArray(extensions.TavernHelper_scripts)) readScriptTree(extensions.TavernHelper_scripts, '', true, scripts);
  if (isPlainObject(extensions.TavernHelper_characterScriptVariables)) variables = { ...variables, ...(toJson(extensions.TavernHelper_characterScriptVariables) as Record<string, Json>) };
  const seen = new Set<string>();
  return {
    scripts: scripts.filter((script) => {
      const key = JSON.stringify([script.id, script.content, script.folder, script.enabled, script.buttons, script.data]);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }),
    variables,
  };
}

function applyPreset(card: SourceCard, preset: Dict): void {
  const result = hostPreset(preset);
  for (const prompt of result.prompts) card.prompts.push(prompt);
  const raw = list(dict(preset.extensions).regex_scripts ?? preset.regex_scripts);
  result.regexes.forEach((item, index) => card.regexes.push(locatedRegex(item, raw[index])));
}

// ---------------------------------------------------------------------------------------------
// Assembly

type FileKind = 'card' | 'book' | 'preset' | 'regex' | 'script' | 'frontend' | 'unknown';

function kindOf(payload: unknown): FileKind {
  if (Array.isArray(payload)) return payload.some((item) => 'findRegex' in dict(item) || 'find_regex' in dict(item)) ? 'regex' :
    payload.some((item) => /^(?:script|folder)$/.test(text(dict(item).type))) ? 'script' : 'unknown';
  const raw = dict(payload);
  if (raw.type === 'script' || raw.type === 'folder' || (typeof raw.content === 'string' && ('button' in raw || 'info' in raw))) return 'script';
  if ('findRegex' in raw || 'find_regex' in raw) return 'regex';
  if (isPlainObject(raw.data) || typeof raw.first_mes === 'string' || typeof raw.char_greeting === 'string') return 'card';
  if (Array.isArray(raw.prompts)) return 'preset';
  if (raw.entries !== undefined) return 'book';
  if (typeof raw.description === 'string' || typeof raw.char_persona === 'string' || 'character_book' in raw) return 'card';
  return 'unknown';
}

function emptyCard(file: string, format: string, hash: string): SourceCard {
  return {
    format, hash, file, name: path.basename(file).replace(/\.[^.]+$/, ''), version: '', creator: '', notes: '', tags: [], description: '', personality: '',
    scenario: '', examples: '', system: '', instruction: '', greetings: [], groupGreetings: [], depthPrompt: null, books: [], regexes: [], scripts: [],
    prompts: [], tasks: [], extensions: {}, assets: [], avatar: null, warnings: [],
  };
}

function applyCard(card: SourceCard, container: Container): void {
  const top = dict(container.payload);
  const data = isPlainObject(top.data) ? dict(top.data) : top;
  const extensions = dict(data.extensions);
  card.name = text(data.name) || text(top.name) || card.name;
  card.version = text(data.character_version);
  card.creator = text(data.creator);
  card.notes = text(data.creator_notes) || text(top.creatorcomment);
  card.tags = list(data.tags).map(text).filter(Boolean);
  card.description = text(data.description) || text(top.char_persona);
  card.personality = text(data.personality);
  card.scenario = text(data.scenario) || text(top.world_scenario);
  card.examples = text(data.mes_example) || text(top.example_dialogue);
  card.system = text(data.system_prompt);
  card.instruction = text(data.post_history_instructions);
  const first = text(data.first_mes) || text(top.char_greeting);
  card.greetings = [first, ...list(data.alternate_greetings).map(text)];
  if (card.greetings.length === 1 && !card.greetings[0]!.trim()) card.greetings = [];
  card.groupGreetings = list(data.group_only_greetings).map(text).filter((greeting) => greeting.trim() !== '');
  const depth = dict(extensions.depth_prompt);
  if (text(depth.prompt).trim()) card.depthPrompt = { text: text(depth.prompt), depth: number(depth.depth) ?? 4, role: text(depth.role) || 'system' };
  if (data.character_book !== undefined && data.character_book !== null) card.books.push(readBook(data.character_book, text(extensions.world) || `${card.name} 世界书`));
  if (Array.isArray(data.prompts)) applyPreset(card, data);
  else card.regexes.push(...readRegexes(extensions.regex_scripts));
  if (Array.isArray(dict(extensions.preset).prompts)) applyPreset(card, dict(extensions.preset));
  const { scripts, variables } = readScripts(extensions);
  card.scripts.push(...scripts);
  card.tasks = list(dict(extensions['xiaobaix-tasks']).tasks).map(dict);
  card.extensions = { ...extensions, ...(Object.keys(variables).length ? { __helper_variables: variables } : {}) };
  card.avatar = container.avatar;
  for (const item of list(data.assets)) {
    const raw = dict(item);
    const uri = text(raw.uri);
    const local = uri.startsWith('embeded://') || uri.startsWith('embedded://') ? uri.replace(/^embedd?ed:\/\//, '') : uri;
    const bytes = container.files.get(local) ?? container.files.get(uri) ?? decodeDataUri(uri);
    card.assets.push({ type: text(raw.type) || 'other', name: text(raw.name), uri, ext: text(raw.ext).toLowerCase(), data: bytes ?? null });
    if (!bytes && uri && !/^(?:https?:|ccdefault:)/i.test(uri)) card.warnings.push(`素材「${text(raw.name)}」指向的内嵌文件不存在：${uri}`);
  }
  if (!card.avatar) {
    const icon = card.assets.find((asset) => asset.type === 'icon' && asset.data) ?? null;
    if (icon?.data) card.avatar = { data: icon.data, mime: sniffImage(icon.data) };
  }
}

function decodeDataUri(uri: string): Uint8Array | undefined {
  const match = /^data:[^,]*;base64,([\s\S]+)$/.exec(uri);
  return match ? Buffer.from(match[1]!, 'base64') : undefined;
}

function expandInputs(input: string): string[] {
  if (!statSync(input).isDirectory()) return [input];
  return readdirSync(input).filter((name) => /\.(?:png|apng|json|charx|jpe?g|[cm]?js|html?|css)$/i.test(name)).sort().map((name) => path.join(input, name));
}

/** Reads a main card plus any companion files. The first card found is the main one. */
export function readCard(inputs: string | string[]): SourceCard {
  const files = (Array.isArray(inputs) ? inputs : [inputs]).flatMap(expandInputs);
  if (files.length === 0) throw new CardReadError('没有可读取的卡文件');
  const hash = createHash('sha256');
  let card: SourceCard | null = null;
  const documents: SourceDocument[] = [];
  const extras: { kind: FileKind; container: Container; file: string }[] = [];
  for (const file of files) {
    const buffer = readFileSync(file);
    hash.update(buffer);
    const raw = /\.(?:[cm]?js|html?|css|txt|md)$/i.test(file);
    const source = raw ? buffer.toString('utf8') : '';
    const format = path.extname(file).slice(1).toLowerCase();
    const container: Container = raw ? { format, text: source, payload:
      /js$/.test(format) ? { type: 'script', name: path.basename(file, path.extname(file)), content: source } :
      /^(?:txt|md)$/.test(format) ? { description: source } : { content: source }, files: new Map(), avatar: null } : openContainer(buffer, file);
    const kind = /^(?:html?|css)$/.test(format) ? 'frontend' : kindOf(container.payload);
    documents.push({ ...container, kind, raw, main: kind === 'card' && !card, file: path.basename(file) });
    if (kind === 'card' && !card) {
      card = emptyCard(file, container.format, '');
      applyCard(card, container);
    } else if (kind === 'unknown') throw new CardReadError(`不是角色卡、世界书、预设、正则或脚本：${path.basename(file)}`);
    else extras.push({ kind, container, file });
  }
  card ??= emptyCard(files[0]!, 'companion', '');
  for (const { kind, container, file } of extras) {
    const base = path.basename(file).replace(/\.[^.]+$/, '');
    if (kind === 'book') card.books.push(readBook(container.payload, base));
    else if (kind === 'preset') {
      applyPreset(card, dict(container.payload));
    } else if (kind === 'regex') card.regexes.push(...readRegexes(Array.isArray(container.payload) ? container.payload : [container.payload]));
    else if (kind === 'script') readScriptTree(Array.isArray(container.payload) ? container.payload : [container.payload], '', true, card.scripts);
    else if (kind === 'card') {
      const other = emptyCard(file, container.format, '');
      applyCard(other, container);
      card.books.push(...other.books);
      card.regexes.push(...other.regexes);
      card.scripts.push(...other.scripts);
      card.warnings.push(`「${other.name}」作为附属卡并入：只取它的世界书、正则与脚本`);
    }
  }
  card.hash = hash.digest('hex');
  assignEntryIds(card.books, card.warnings);
  card.sources = indexDocuments(card, documents);
  return card;
}
