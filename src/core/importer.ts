/**
 * Old chat logs (one JSON object per line) → a story with every branch, variable snapshot and line kept, its text freed
 * of what only the old host needed, and a memory that reaches back to the first scene.
 *
 * Reads the three variable systems the original host is used with: framework snapshots per message, second-system
 * records and checkpoints, and plain chat variables. Every line stays in `import_raw` as it was, so the same log can be
 * gone over again later without the file.
 */
import { isPlainObject, parsePath, type Json } from '../shared/logic';
import { fillNames, type RewriteNames } from '../shared/rewrite';
import { applyOp, nativeValue, readMessageProtocol, type StateOp } from '../shared/state-ops';
import { toJson } from '../shared/values';
import { baseTree } from './compose';
import { Courier } from './courier';
import { readProse } from './cues';
import type { Row } from './db';
import { digestOf } from './digest';
import { keySentences, type Adopted, type MemoryKind, type Ties } from './memory';
import { pieces, readKept, readRecap, sharper, sharpest, standingList, whereabouts, type Kept, type KeptEvent, type KeptNote } from './old-memory';
import type { LoadedPack } from './packs';
import { turnDoc } from './packet';
import { peopleOf, whoIn } from './people';
import { PANEL_MARK, readingText, takeAsides, type Block } from './prose';
import { readChoices, readReply } from './reply';
import { diffTrees, type Tree } from './state';
import type { Choice, Scene, Story, TurnInfo } from './story';
import { painter, surveyLog, tidyAction, tidyReply, verbatim, type Habits, type Named, type Tidied, type TidyMark, type TidyWishes } from './tidy';

type Dict = Record<string, any>;
interface HostMessage { name?: string; is_user?: boolean; is_system?: boolean; send_date?: string | number; mes?: string; swipes?: unknown[]; swipe_id?: number; swipe_info?: Dict[]; variables?: unknown; extra?: Dict }
interface RawLine { line: number; raw: string }
interface LogLine extends RawLine { value: HostMessage }
export interface ChatLog { header: Dict | null; messages: LogLine[]; broken: { line: number; raw: string; why: string }[]; lines: RawLine[] }

/** What was left out of the old text, and what the story remembers of it from the start. */
export interface TidyReport { before: number; after: number; marks: TidyMark[]; /** Scenes reworded by hand since, left as they are. */ untouched: number }
export interface OldMemoryReport { counts: Partial<Record<MemoryKind, number>>; people: number; /** Scenes nobody had written about; their own key sentences stand in. */ standIns: number; sources: { name: string; count: number }[] }
export interface ImportReport { lines: number; turns: number; branches: number; snapshots: number; replayed: number; spared: number; draft: string; user: string; char: string; notes: string[]; tidy: TidyReport; memory: OldMemoryReport; /** The standing note that came along. */ standing: string }

/** Messages the host writes about itself; everything else in a log is story. */
const HOST_TYPES = new Set(['help', 'welcome', 'empty', 'macros', 'slash_commands', 'formatting', 'hotkeys', 'generic', 'assistant_note', 'assistant_message', 'welcome_prompt']);
const RECORD = 'LittleWhiteBox_state2';

// -- Reading the file --------------------------------------------------------------------------------

function readRows(rows: RawLine[]): ChatLog {
  const out: ChatLog = { header: null, messages: [], broken: [], lines: rows };
  for (const row of rows) {
    let value: unknown;
    try { value = JSON.parse(row.raw); } catch (error) { out.broken.push({ ...row, why: `不是完整的 JSON：${(error as Error).message.slice(0, 80)}` }); continue; }
    if (!isPlainObject(value)) { out.broken.push({ ...row, why: '不是一条消息' }); continue; }
    const item = value as Dict;
    if (item.mes === undefined && !Array.isArray(item.swipes) && (item.chat_metadata || item.user_name !== undefined || item.character_name !== undefined || item.create_date)) { out.header ??= item; continue; }
    if (item.mes === undefined && typeof (item.content ?? item.message) === 'string') Object.assign(item, { mes: item.content ?? item.message, is_user: item.is_user ?? item.role === 'user', is_system: item.is_system ?? item.role === 'system' });
    if (typeof item.mes !== 'string' && !Array.isArray(item.swipes)) { out.broken.push({ ...row, why: '没有正文' }); continue; }
    out.messages.push({ ...row, value: item as HostMessage });
  }
  return out;
}

export function readChatLog(text: string): ChatLog {
  const source = text.replace(/^\uFEFF/, '');
  let rows = source.split(/\r?\n/).map((raw, index) => ({ line: index + 1, raw })).filter((item) => item.raw.trim());
  if (/^\s*[[{]/.test(source) && rows.length > 1 && !/^\s*\{.*\}\s*$/.test(rows[0]!.raw)) {
    // A single pretty-printed JSON document instead of one object per line.
    try { const whole = JSON.parse(source) as Dict | Dict[]; const list = Array.isArray(whole) ? whole : (whole.messages ?? whole.chat ?? whole.history); if (Array.isArray(list)) rows = [...(Array.isArray(whole) ? [] : [{ ...whole, messages: undefined, chat: undefined, history: undefined }]), ...list].map((item, index) => ({ line: index + 1, raw: JSON.stringify(item) })); } catch { /* read line by line below */ }
  }
  return readRows(rows);
}

function dateOf(value: unknown): number | undefined {
  if (typeof value === 'number') return value > 1e11 ? value : value > 1e9 ? value * 1000 : undefined;
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const parts = /^(\d{4})-(\d{1,2})-(\d{1,2})\s*@\s*(\d{1,2})h\s*(\d{1,2})m(?:\s*(\d{1,2})s)?/.exec(value);
  if (parts) return new Date(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]), Number(parts[4]), Number(parts[5]), Number(parts[6] ?? 0)).getTime();
  const time = Date.parse(value.replace(/(\d)(am|pm)\b/i, '$1 $2'));
  return Number.isFinite(time) ? time : undefined;
}

/** `{ 年: 500, 月: 3, 日: 1, 时段: "白天" }` is one date, not four loose values. */
function clockIn(tree: Tree): string {
  const pick = (pattern: RegExp): string => { for (const [key, value] of Object.entries(tree)) if (pattern.test(key) && (typeof value === 'number' || (typeof value === 'string' && value.trim()))) return String(value).trim(); return ''; };
  const unit = (text: string, sign: string) => (/^\d+$/.test(text) ? `${text}${sign}` : text);
  const date = [unit(pick(/^(?:年份?|year)$/i), '年'), unit(pick(/^(?:月份?|month)$/i), '月'), unit(pick(/^(?:日期?|天|day|date)$/i), '日')].join('');
  const [hour, minute] = [pick(/^(?:小?时|时辰|hour)$/i), pick(/^(?:分钟?|minute)$/i)];
  return [date, /^\d{1,2}$/.test(hour) ? `${hour}:${(/^\d+$/.test(minute) ? minute : '0').padStart(2, '0')}` : hour, pick(/^(?:时段|时刻|时间|period|phase|time)$/i), pick(/^(?:星期|周|weekday)$/i)].filter(Boolean).join(' ');
}

/** Where and when, read from state fields with the usual names. */
export function sceneFromState(tree: Tree): Scene {
  const join = (value: Json | undefined, clock: boolean): string => (typeof value === 'string' ? value : typeof value === 'number' ? String(value) : Array.isArray(value) ? join(value[0], clock) : isPlainObject(value) ? (clock && clockIn(value as Tree)) || Object.values(value as Tree).map((item) => join(item, clock)).filter(Boolean).slice(0, 4).join(' ') : '');
  const find = (pattern: RegExp, clock = false): string => {
    let level: Tree[] = [tree];
    for (let depth = 0; depth < 3; depth += 1) {
      for (const node of level) for (const [key, value] of Object.entries(node)) if (pattern.test(key)) { const text = join(value, clock).trim(); if (text && text.length < 60) return text; }
      level = level.flatMap((node) => Object.entries(node).filter(([key]) => !key.startsWith('$')).map(([, value]) => value)).filter((value): value is Tree => isPlainObject(value)).slice(0, 60);
    }
    return '';
  };
  const time = [...new Set([find(/^(?:当前)?(?:日期|年月日|date)$/i, true), find(/^(?:当前)?(?:时间|时刻|时段|time)$/i, true)].filter(Boolean))].join(' ');
  const place = find(/^(?:当前|所在)?(?:地点|位置|场所|场景|所在地|location|place)$/i);
  return { ...(time ? { time } : {}), ...(place ? { place } : {}) };
}

// -- Variables ---------------------------------------------------------------------------------------

/** Per-swipe variable slot, whichever way the host stored it. */
function slotOf(message: HostMessage, swipe: number): Dict | null {
  const bag = message.variables as Dict | Dict[] | undefined;
  if (!bag || typeof bag !== 'object') return null;
  const slot = Array.isArray(bag) ? bag[swipe] : bag[String(swipe)] ?? (swipe === (message.swipe_id ?? 0) && !('0' in bag) ? bag : null);
  return isPlainObject(slot) && Object.keys(slot).length ? (slot as Dict) : null;
}

/** Recorded operations of the second variable system, one message or swipe at a time. */
function recordOps(record: unknown): StateOp[] {
  const entries = isPlainObject(record) && Array.isArray((record as Dict).entries) ? ((record as Dict).entries as Dict[]) : isPlainObject(record) && Array.isArray((record as Dict).ops) ? [record as Dict] : [];
  return entries.flatMap((entry) => (Array.isArray(entry.ops) ? (entry.ops as Dict[]) : [])).flatMap((op): StateOp[] => {
    const path = Array.isArray(op.path) ? op.path.map(String) : parsePath(String(op.path ?? ''));
    if (!path.length) return [];
    const value = toJson(op.value ?? op.delta ?? null);
    switch (op.op) {
      case 'set': return [{ op: 'set', path, value }];
      case 'inc': return [{ op: 'inc', path, value: Number(op.delta ?? op.value) || 0 }];
      case 'push': return (Array.isArray(value) ? value : [value]).map((item) => ({ op: 'insert' as const, path, key: null, value: item }));
      case 'pop': return (Array.isArray(value) ? value : [value]).map((item) => ({ op: 'pull' as const, path, value: item }));
      case 'del': return [{ op: 'remove', path }];
      default: return [];
    }
  });
}

const variablesOf = (value: unknown): Tree => (isPlainObject(value) ? Object.fromEntries(Object.entries(value as Dict).filter(([key]) => !/^LWB_/.test(key)).map(([key, item]) => [key, typeof item === 'string' ? nativeValue(item) : toJson(item)])) : {});
/** Plain variables live beside a framework's own tree, or are the whole of it when there is none. */
const placed = (pack: LoadedPack, tree: Tree, incoming: Tree): Tree => (pack.manifest.state.framework ? { ...tree, $vars: { ...((tree.$vars as Tree) ?? {}), ...incoming } } : { ...tree, ...incoming });

// -- One log, read once as a whole -------------------------------------------------------------------

const typeOf = (message: HostMessage) => String(message.extra?.type ?? '');
const tells = (message: HostMessage) => !message.is_user && !HOST_TYPES.has(typeOf(message)) && typeOf(message) !== 'comment';
function swipesOf(message: HostMessage): { texts: string[]; active: number } {
  const texts = (message.swipes?.length ? message.swipes : [message.mes ?? '']).map((item) => String(item ?? ''));
  const active = Math.min(texts.length - 1, Math.max(0, Number(message.swipe_id) || 0));
  if (message.mes !== undefined) texts[active] = message.mes;
  return { texts, active };
}

type Protocol = ReturnType<typeof readMessageProtocol>;
interface Study { log: ChatLog; metadata: Dict; cast: RewriteNames; habits: Habits; kept: Kept; read: Map<string, Protocol> }

function study(pack: LoadedPack, log: ChatLog, known: { user?: unknown; char?: unknown }, wishes: TidyWishes): Study {
  const metadata = (log.header?.chat_metadata ?? {}) as Dict;
  const named = (value: unknown) => (typeof value === 'string' && value.trim() && value !== 'unused' ? value.trim() : '');
  const user = named(log.messages.find((item) => item.value.is_user && named(item.value.name))?.value.name) || named(log.header?.user_name) || named(known.user) || '玩家';
  const char = named(log.header?.character_name) || named(log.messages.find((item) => !item.value.is_user && !item.value.is_system && named(item.value.name))?.value.name) || named(known.char) || pack.manifest.cast.char || pack.manifest.title;
  const cast = { user, char };
  const read = new Map<string, Protocol>();
  for (const { line, value } of log.messages) if (tells(value)) swipesOf(value).texts.forEach((text, swipe) => read.set(`${line}:${swipe}`, readMessageProtocol(text)));
  const habits = surveyLog({
    layout: pack.layout, replies: [...read.values()].map((item) => item.text), greetings: pack.openings.map((item) => readMessageProtocol(item.raw).text), paint: painter(pack.regexes, cast), reads: pack.manifest.state.blocks,
    commented: pack.regexes.some((rule) => rule.enabled && rule.kind !== 'hide' && rule.find.includes('<!--')), wishes,
  });
  const kept = readKept(log.messages.map(({ line, value }) => ({ line, value, reply: tells(value) })), metadata, user);
  return { log, metadata, cast, habits, kept, read };
}

interface OldScene {
  kind: 'scene'; line: number; swipe: number; active: boolean; last: boolean; source: string; asked: number[]; action: string; /** The same without any unwrapping, as earlier versions took it over. */ plain: string;
  prose: string; blocks: Block[]; extra: string; choices: Choice[]; recaps: Named[]; before: Tree; state: Tree; scene: Scene; info: TurnInfo; at: number | undefined;
}
interface OldRemark { kind: 'remark'; line: number; note: string; text: string }
interface Counted { snapshots: number; replayed: number; /** Replies the cleaning would have cost a word. */ spared: number }

/** A sharper way to say the same moment, wherever the log has one. */
const settled = (time: string, same: readonly string[], since: readonly string[] = []): string => { const best = sharpest(time, same, since); return best.length < 60 ? best : time; };

/** The log scene by scene, each version of a reply with the state it left behind. */
function* walk(pack: LoadedPack, { log, metadata, cast, habits, kept, read }: Study, count: Counted): Generator<OldScene | OldRemark, { asked: { line: number; text: string }[]; finale: Tree }> {
  const framework = pack.manifest.state.framework;
  const box = (metadata.extensions?.LittleWhiteBox ?? {}) as Dict;
  const floorOps = isPlainObject(box.stateLogV2?.floors) ? (box.stateLogV2.floors as Dict) : {};
  const checkpoints = new Map<number, Tree>();
  const points = box.stateCkptV2?.points;
  if (Array.isArray(points)) points.forEach((point: Dict) => { if (Number.isInteger(point?.floor)) checkpoints.set(point.floor, variablesOf(point.variables ?? point.vars)); });
  else if (isPlainObject(points)) Object.entries(points as Dict).forEach(([floor, point]) => checkpoints.set(Number(floor), variablesOf((point as Dict)?.vars ?? (point as Dict)?.variables)));

  // A log usually starts with one of the card's own greetings; recognising it brings its panel back with it. Frameworks
  // add their own marks to that message, so without an exact match the words alone decide.
  const forms = [(text: string) => text.replace(/\s+/g, ''), (text: string) => readMessageProtocol(text).text.replace(PANEL_MARK, '').replace(/\s+/g, '')];
  const greetings = forms.map((form) => pack.openings.flatMap((opening) => [opening.raw, fillNames(opening.raw, cast)].map((text) => [form(text), opening] as const)));
  const greeting = (text: string) => forms.reduce<(typeof pack.openings)[number] | undefined>((found, form, index) => { const wanted = found ? '' : form(text); return found ?? (wanted ? greetings[index]!.find(([known]) => known === wanted)?.[1] : undefined); }, undefined);

  let state = baseTree(pack, cast);
  let begun = false;
  let asked: { line: number; text: string; plain: string }[] = [];
  const replies = log.messages.filter((item) => tells(item.value)).map((item) => item.line);
  for (const [floor, { line, value: message }] of log.messages.entries()) {
    const type = typeOf(message);
    if (message.is_user) {
      const source = String(message.mes ?? '');
      const said = readMessageProtocol(source);
      asked.push({ line, text: tidyAction(said.ops.length ? said.text : source), plain: said.ops.length ? said.text : source.trim() });
      for (const op of said.ops) try { applyOp(state, op, { create: true }); } catch { /* a macro aimed at a field this card never had */ }
      continue;
    }
    if (HOST_TYPES.has(type)) { yield { kind: 'remark', line, note: '宿主自己的提示，不属于故事', text: '' }; continue; }
    if (type === 'comment') { yield { kind: 'remark', line, note: '注释', text: String(message.mes ?? '') }; continue; }

    const { texts, active } = swipesOf(message);
    const before = state;
    for (const [swipe, source] of texts.entries()) {
      const told = read.get(`${line}:${swipe}`)!;
      const slot = slotOf(message, swipe);
      const holder = (swipe === active ? message.extra : message.swipe_info?.[swipe]?.extra) as Dict | undefined;
      const snapshot = isPlainObject(slot?.stat_data) ? (toJson(slot!.stat_data) as Tree) : null;
      let next = structuredClone(before);
      if (snapshot && Object.keys(snapshot).length) { const vars = next.$vars; next = { ...(framework ? {} : next), ...snapshot, ...(framework && vars ? { $vars: vars } : {}) }; count.snapshots += 1; }
      else {
        const recorded = recordOps(holder?.[RECORD] ?? (swipe === active ? floorOps[String(floor)] : null));
        const ops = recorded.length ? recorded : told.ops;
        if (told.init && !begun) next = { ...(framework && next.$vars ? { $vars: next.$vars } : {}), ...(told.init as Tree) };
        for (const op of ops) try { applyOp(next, op, { create: true }); } catch { /* the original host skipped it as well */ }
        if (ops.length || told.init) count.replayed += 1;
        const loose = slot ? variablesOf(Object.fromEntries(Object.entries(slot).filter(([key]) => !/^(?:stat_data|display_data|delta_data|schema|initialized_lorebooks|snapshot)$/.test(key)))) : {};
        if (Object.keys(loose).length) next = placed(pack, next, loose);
      }
      const mark = swipe === active ? checkpoints.get(floor) : undefined;
      if (mark) { next = placed(pack, next, mark); count.snapshots += 1; }

      const opening = begun ? undefined : greeting(source);
      const tidied = opening ? openingOf(pack, opening.panel ? { prose: opening.prose } : { raw: source }) : taken(habits, told.text, count);
      const prose = fillNames(tidied.prose, cast);
      const parts = Object.fromEntries(Object.entries(tidied.parts).map(([name, text]) => [name, fillNames(text, cast)]));
      const blocks = readProse(pack, cast, prose);
      const scene = sceneFromState(next);
      const around = whereabouts([...tidied.clues, ...Object.values(tidied.parts)]);
      const recap = (swipe === active ? kept.scenes.get(line) : undefined) ?? tidied.recaps.map((item) => readRecap(item.text)).find((item) => item.time || item.place);
      const spot = blocks.find((block) => block.t === 'scene')?.text;
      // The next scene mostly begins at the very moment this one ends.
      const onward = kept.scenes.get(replies[replies.indexOf(line) + 1] ?? 0)?.time ?? '';
      const time = settled(scene.time || around.endTime || recap?.time || '', [around.endTime, around.time, recap?.time ?? '', onward], [around.time, recap?.time ?? '']);
      const place = scene.place || around.endPlace || recap?.place || (spot ?? '').slice(0, 60);
      const present = [...new Set(blocks.flatMap((block) => (block.who ? [block.who] : [])))];
      yield {
        kind: 'scene', line, swipe, active: swipe === active, last: swipe === texts.length - 1, source, asked: asked.map((item) => item.line), action: asked.map((item) => item.text).filter(Boolean).join('\n\n'), plain: asked.map((item) => item.plain).filter(Boolean).join('\n\n'),
        prose, blocks, extra: tidied.extra, choices: readChoices(tidied.choices), recaps: tidied.recaps, before, state: next, scene: { ...(time ? { time } : {}), ...(place ? { place } : {}), ...(present.length ? { present } : {}) }, at: dateOf(message.swipe_info?.[swipe]?.send_date ?? message.send_date),
        info: {
          imported: { from: line, swipe, ...(message.name ? { name: message.name } : {}), ...(message.send_date ? { date: String(message.send_date) } : {}) },
          // Its own page needs a greeting as it was written; so does a reply nothing readable is left of.
          ...(opening ? { raw: source, opening: opening.id, panel: opening.panel } : !prose.trim() && !tidied.extra ? { raw: source } : {}),
          ...(Object.keys(parts).length ? { parts } : {}), ...(tidied.asides.length ? { asides: tidied.asides } : {}), ...(type === 'narrator' ? { label: '旁白' } : {}),
        },
      };
      if (swipe === active) state = next;
    }
    begun = true;
    asked = [];
  }
  return { asked, finale: variablesOf(metadata.variables) };
}

/** A reply freed of its wrapping. Should the cut ever not be the original word for word, only the shells come off. */
function taken(habits: Habits, text: string, count: Counted): Tidied {
  const tidied = tidyReply(habits, text);
  if (verbatim(text, tidied.prose)) return tidied;
  count.spared += 1;
  const { prose, asides } = takeAsides(text);
  return { ...tidied, prose, asides };
}
function openingOf(pack: LoadedPack, given: { prose: string } | { raw: string }): Tidied {
  const read = 'raw' in given ? readReply(pack.layout, given.raw) : null;
  return { prose: read?.prose ?? ('prose' in given ? given.prose : ''), parts: read?.parts ?? {}, asides: read?.asides ?? [], recaps: [], extra: '', choices: '', clues: [] };
}

// -- What the story remembers ------------------------------------------------------------------------

interface Told { turn: number; line: number; text: string; speakers: string[]; scene: Scene; recaps: Named[] }
const toldOf = (turn: number, scene: Pick<OldScene, 'line' | 'recaps' | 'scene'>, blocks: Block[]): Told => ({ turn, line: scene.line, text: readingText(blocks), speakers: blocks.flatMap((block) => (block.t === 'say' && block.who ? [block.who] : [])), scene: scene.scene, recaps: scene.recaps });

/** Words of the card that may be somebody's name: titles and keys of its entries, fields of its state. */
function hintsOf(pack: LoadedPack, tree: Tree): Set<string> {
  const out = new Set<string>();
  const add = (word: string) => { const name = word.replace(/[（(【[].*$/, '').trim(); if (name.length >= 2 && name.length <= 14) out.add(name); };
  for (const record of pack.lore) { record.title.split(/[\s:：|｜/、,，\-—_]+/).forEach(add); record.keys.forEach(add); }
  const visit = (node: Json, depth: number) => { if (depth < 5 && isPlainObject(node)) for (const [key, value] of Object.entries(node as Tree)) if (!key.startsWith('$')) { add(key); visit(value, depth + 1); } };
  visit(tree, 0);
  return out;
}

/** Longest line of memory; a longer telling is cut at the ends of its sentences. */
const LINE = 420;
/** How many scenes back a row of a table may speak for. */
const REACH = 8;

/**
 * Fills the memory from the first scene on. What the old chat wrote down itself goes first; a scene nobody wrote about
 * keeps its own key sentences until somebody reads it.
 */
function recollect(story: Story, pack: LoadedPack, { kept, cast }: Study, told: Told[], sides: Told[]): { memory: OldMemoryReport; ties: Ties } {
  if (!told.length) return { memory: { counts: {}, people: 0, standIns: 0, sources: [] }, ties: { edges: [], aliases: [] } };
  const end = told.at(-1)!;
  const settle = standingList();
  const recaps = new Map(told.map((item) => [item, item.recaps.map((recap) => ({ name: recap.name, ...readRecap(recap.text) }))] as const));
  const people = peopleOf({ turns: told, user: cast.user, char: cast.char, told: [...kept.names, ...[...recaps.values()].flat().flatMap((recap) => [...recap.who, ...recap.notes.flatMap((note) => note.who ?? [])])], hints: hintsOf(pack, story.state(end.turn)) });
  const full = (name: string) => people.forms.get(name) ?? name;
  const cited = (who: readonly string[] | undefined, text: string) => [...new Set([...(who ?? []).map(full), ...whoIn(text, people)])];
  const at = (line: number): Told => told.findLast((item) => item.line <= line) ?? told[0]!;
  const rows: (Adopted & { order: number })[] = [];
  const spoken = new Set<Told>();

  const event = (scene: Told, said: Pick<KeptEvent, 'text' | 'time' | 'place' | 'who' | 'quote'> & { weight?: number }) => {
    spoken.add(scene);
    pieces(said.text, LINE).forEach((text, index) => rows.push({ order: 0, turn: scene.turn, kind: 'event', text, time: settled(said.time || scene.scene.time || '', [scene.scene.time ?? '']), place: said.place || scene.scene.place || '', who: cited(index ? [] : said.who, text), ...(said.quote && !index ? { quote: said.quote } : {}), weight: said.weight ?? 3 }));
  };
  const note = ({ line, key, input }: KeptNote) => {
    const scene = at(line);
    const when = input.kind === 'event' ? { time: input.time || scene.scene.time || '', place: input.place || scene.scene.place || '' } : {};
    rows.push({ order: 1, ...input, ...when, turn: scene.turn, key, who: input.kind === 'alias' ? input.who : input.kind === 'relation' ? (input.who ?? []).map(full) : cited(input.who, input.text) });
  };

  for (const scene of told) {
    const found = recaps.get(scene)!;
    // What was noted down about a page with nothing on it says only that.
    const own = scene.text.trim() || found.length ? kept.scenes.get(scene.line) : undefined;
    const best = own ?? found.filter((item) => item.text.length >= 12).sort((a, b) => b.text.length - a.text.length)[0];
    if (best) event(scene, { ...best, time: sharper(best.time, found.map((item) => item.time).reduce(sharper, '')), place: best.place || found.find((item) => item.place)?.place || '' });
    for (const item of found) if (item.notes.length) settle(item.name, scene.line, item.notes).forEach(note);
  }
  const before = new Map<string, number>();
  for (const item of kept.events) {
    const scene = at(item.line);
    event(scene, item);
    // A row of a table tells of the scenes since the row before it.
    const to = told.indexOf(scene);
    const from = item.since === undefined ? Math.max(before.get(item.source) ?? 0, to - REACH) : told.indexOf(at(item.since));
    before.set(item.source, to + 1);
    for (const other of told.slice(from, to)) spoken.add(other);
  }
  kept.notes.forEach(note);
  kept.digests.forEach((item) => { const scene = at(item.line); rows.push({ order: 2, turn: scene.turn, kind: 'arc', text: item.text, key: `digest:${item.source}`, since: told[0]!.turn, who: whoIn(item.text, people), time: '', weight: 4 }); });
  let standIns = 0;
  for (const scene of told) {
    if (spoken.has(scene)) continue;
    const text = keySentences(scene.text, [...people.names, ...people.forms.keys()]);
    if (!text) continue;
    standIns += 1;
    rows.push({ order: 0, turn: scene.turn, kind: 'event', text, time: scene.scene.time ?? '', place: scene.scene.place ?? '', who: cited([], text), weight: 2, src: 'auto' });
  }
  const order = new Map(told.map((item, index) => [item.turn, index]));
  rows.sort((a, b) => order.get(a.turn)! - order.get(b.turn)! || a.order - b.order);
  const { counts, ties } = story.memory.adopt(rows.map(({ order: _order, ...row }) => row), people.forms, story.head);

  // A novel marks nobody as speaking; whoever its last lines are about is there.
  for (const scene of told) if (!scene.scene.present?.length) { const present = whoIn(scene.text.slice(-1200), people).filter((name) => name !== cast.user); if (present.length) story.setScene(scene.turn, { ...scene.scene, present }); }
  for (const side of sides) story.memory.autoEvent(side.turn, side.text, side.scene);
  for (const tip of new Set([end.turn, story.leaf(end.turn), story.head])) while (story.memory.consolidate(tip)) { /* fold the long past into chapters */ }
  return { memory: { counts, people: people.names.length, standIns, sources: kept.sources.map(({ name, count }) => ({ name, count })).concat(inText(recaps)) }, ties };
}
function inText(recaps: Map<Told, { name: string }[]>): { name: string; count: number }[] {
  const seen = new Map<string, number>();
  for (const list of recaps.values()) for (const { name } of list) seen.set(name, (seen.get(name) ?? 0) + 1);
  return [...seen].map(([name, count]) => ({ name: `正文里的「${name}」`, count }));
}

// -- In, and over again ------------------------------------------------------------------------------

/** What the player told the old host to keep in mind all through this chat. */
function standingOf({ metadata, kept, cast }: Study): string {
  const said = (value: unknown) => (typeof value === 'string' ? fillNames(value, cast).trim() : '');
  return [kept.standing, said(metadata.scenario), said(metadata.system_prompt)].map((text) => fillNames(text, cast).trim()).filter(Boolean).join('\n\n');
}

function remarks(study: Study, spared: number): string[] {
  const { log, metadata } = study;
  const notes: string[] = [];
  if (spared) notes.push(`${spared} 条回复照着清理会碰到正文，只拆了外壳，其余原样留着`);
  if (log.broken.length) notes.push(`${log.broken.length} 行读不出来（第 ${log.broken.map((item) => item.line).join('、')} 行），原文仍保存在存档里`);
  if (metadata.world_info) notes.push(`旧聊天另外绑定过世界书「${String(metadata.world_info)}」，它不在存档文件里；需要的话把里面的内容写进设定库`);
  if (log.messages.some((item) => item.value.extra?.image || item.value.extra?.media)) notes.push('旧存档里的图片附件存放在原程序目录，没有随聊天记录导出');
  return notes;
}
const blank = (study: Study): ImportReport => ({ lines: study.log.lines.length, turns: 0, branches: 0, snapshots: 0, replayed: 0, spared: 0, draft: '', user: study.cast.user, char: study.cast.char, notes: [], tidy: { before: 0, after: 0, marks: study.habits.marks, untouched: 0 }, memory: { counts: {}, people: 0, standIns: 0, sources: [] }, standing: '' });
const record = (story: Story, report: ImportReport, ties: Ties) => { story.db.setPref('import:report', report); story.db.setPref('import:ties', ties); };
/** The account of how a story came in, with what it remembers of those scenes today: that grows once somebody has read them. */
export function importReport(story: Story): ImportReport | null {
  const report = story.db.pref<ImportReport>('import:report');
  if (!report) return null;
  const old = new Set(story.history(story.head).filter((turn) => turn.info.imported).map((turn) => turn.id));
  return { ...report, memory: { ...report.memory, ...story.memory.tally(old, story.head) } };
}

export function importChat(story: Story, pack: LoadedPack, text: string, wishes: TidyWishes = {}): ImportReport {
  const log = readChatLog(text);
  if (!log.messages.some((item) => !item.value.is_user && (item.value.mes || item.value.swipes?.length))) throw new Error('这份存档里没有任何可读的回复，请确认选的是聊天记录 .jsonl 文件');
  const { cfg } = story.db.meta();
  const old = study(pack, log, cfg, wishes);
  const report = blank(old);
  const told: Told[] = [];
  const sides: Told[] = [];
  const filed: { line: number; turn: number; note: string }[] = [];

  story.db.tx(() => {
    let parent = 0;
    let chosen = 0;
    const steps = walk(pack, old, report);
    let step = steps.next();
    for (; !step.done; step = steps.next()) {
      const item = step.value;
      if (item.kind === 'remark') {
        filed.push({ line: item.line, turn: parent, note: item.note });
        if (item.text && parent) story.setInfo(parent, { asides: [...(story.turn(parent)!.info.asides ?? []), { name: item.note, text: item.text }] });
        continue;
      }
      const id = story.insertTurn({ parent, action: item.action, prose: item.prose, extra: item.extra, blocks: item.blocks, state: item.state, changes: parent ? diffTrees(item.before, item.state, 'card') : [], choices: item.choices, scene: item.scene, info: item.info, at: item.at });
      if (item.active) { chosen = id; told.push(toldOf(id, item, item.blocks)); report.tidy.before += item.source.length; report.tidy.after += item.prose.length; } else { report.branches += 1; if (!item.info.opening) sides.push(toldOf(id, item, item.blocks)); }
      if (!item.last) continue;
      for (const line of [...item.asked, item.line]) filed.push({ line, turn: chosen, note: '' });
      parent = chosen;
      report.turns += 1;
    }
    const { asked, finale } = step.value;
    // Plain chat variables only exist as one final snapshot; it belongs to the newest turn.
    if (parent && Object.keys(finale).length) { story.setState(parent, placed(pack, story.state(parent), finale)); report.snapshots += 1; if (!pack.manifest.state.framework) report.notes.push('原生变量在旧存档里只留有最后的数值，已放在最新一幕；更早的幕按正文里的记录推算'); }

    report.draft = asked.map((item) => item.text).filter(Boolean).join('\n\n');
    asked.forEach((item) => filed.push({ line: item.line, turn: 0, note: '还没有得到回应的行动，已放进输入框' }));
    log.broken.forEach((item) => filed.push({ line: item.line, turn: 0, note: item.why }));
    const where = new Map(filed.map((item) => [item.line, item]));
    for (const row of log.lines) { const item = where.get(row.line); story.db.run('INSERT OR REPLACE INTO import_raw (line_no, line, turn_id, note) VALUES (?, ?, ?, ?)', row.line, row.raw, item?.turn || null, item?.note ?? (log.header && !item ? '存档头' : '')); }
    report.standing = standingOf(old);
    story.db.set({ head_turn: parent, cfg: { ...cfg, ...old.cast, imported: true, ...(report.standing ? { note: report.standing } : {}), ...(Object.keys(wishes).length ? { tidy: wishes } : {}) } });
    if (report.draft) story.db.setPref('ui:draft', report.draft);
    const { memory, ties } = recollect(story, pack, old, told, sides);
    report.memory = memory;
    report.notes.push(...remarks(old, report.spared));
    record(story, report, ties);
    story.db.touch();
  });
  return report;
}

/**
 * Goes over a story brought in earlier once more, from the lines kept with it: the text is freed of what only the old
 * host needed and the past remembered anew. Scenes keep their places and their state, what was played or written down
 * since stays, and a scene somebody has reworded is left alone.
 */
export function tidyAgain(story: Story, pack: LoadedPack, wishes: TidyWishes): ImportReport {
  const log = readRows(story.db.all<Row>('SELECT line_no, line FROM import_raw ORDER BY line_no').map((row) => ({ line: Number(row.line_no), raw: String(row.line) })));
  if (!log.messages.length) throw new Error('这段故事没有留下旧档原文，没法再整理一遍');
  const { cfg, head_turn: head, epoch } = story.db.meta();
  const old = study(pack, log, cfg, wishes);
  // Whatever the old log calls the player, this story has its own say by now.
  if (cfg.user) old.cast = { user: String(cfg.user), char: String(cfg.char || old.cast.char) };
  const report = blank(old);
  const turns = new Map<string, number>();
  let played = false;
  for (const row of story.db.all('SELECT id, swipe, info FROM turns')) { const info = JSON.parse(String(row.info || '{}')) as TurnInfo; if (info.imported) turns.set(`${info.imported.from}:${info.imported.swipe ?? Number(row.swipe)}`, Number(row.id)); if (!info.imported || info.edits?.length) played = true; }
  const told: Told[] = [];
  const sides: Told[] = [];
  const courier = new Courier(story.db, epoch);

  story.db.tx(() => {
    const steps = walk(pack, old, report);
    let step = steps.next();
    let newest = 0;
    for (; !step.done; step = steps.next()) {
      const item = step.value;
      if (item.kind === 'remark') continue;
      const id = turns.get(`${item.line}:${item.swipe}`);
      const turn = id ? story.turn(id) : null;
      if (!turn) continue;
      // A scene that is no longer the original word for word has been reworded by somebody.
      const own = Boolean(turn.info.touched) || (!item.info.opening && !verbatim(fillNames(item.source, old.cast), turn.prose));
      if (own) report.tidy.untouched += 1;
      else {
        const { raw, parts, asides, opening, panel, label, imported } = item.info;
        const remark = turn.info.asides?.filter((aside) => aside.name === '注释') ?? [];
        story.rewrite(turn.id, { prose: item.prose, blocks: item.blocks, extra: item.extra, ...(turn.action === item.plain ? { action: item.action } : {}) });
        const beside = [...(asides ?? []), ...remark];
        story.setInfo(turn.id, { raw, parts, asides: beside.length ? beside : undefined, imported, ...(opening ? { opening, panel: turn.info.panel ?? panel } : {}), ...(label ? { label } : {}) });
        story.setScene(turn.id, { ...item.scene, ...(turn.scene.title ? { title: turn.scene.title } : {}) });
        if (!played) story.setState(turn.id, item.state);
        // The writer has read this scene already; it says the same as before.
        if (courier.knows(`turn:${turn.id}`)) courier.mark([turnDoc(story.turn(turn.id)!)]);
      }
      if (item.active) { newest = turn.id; report.turns += 1; report.tidy.before += item.source.length; report.tidy.after += own ? turn.prose.length : item.prose.length; }
      (item.active ? told : item.info.opening ? [] : sides).push(toldOf(turn.id, item, own ? turn.blocks : item.blocks));
    }
    const { finale } = step.value;
    if (newest && !played && Object.keys(finale).length) story.setState(newest, placed(pack, story.state(newest), finale));
    report.standing = standingOf(old);
    const { tidy: _tidy, ...rest } = cfg;
    story.db.set({ head_turn: head, cfg: { ...rest, imported: true, ...(rest.note === undefined && report.standing ? { note: report.standing } : {}), ...(Object.keys(wishes).length ? { tidy: wishes } : {}) } });
    const ties = story.db.pref<Ties>('import:ties') ?? { edges: [], aliases: [] };
    report.notes.push(...remarks(old, report.spared));
    // Once somebody has read these scenes, what they wrote down is worth more than the old recaps.
    if (digestOf(story)?.sittings.some((item) => item.done)) { report.memory = story.db.pref<ImportReport>('import:report')?.memory ?? report.memory; record(story, report, ties); }
    else { story.memory.disown([...turns.values()], ties); const fresh = recollect(story, pack, old, told, sides); report.memory = fresh.memory; record(story, report, fresh.ties); }
    story.db.touch();
  });
  return report;
}
