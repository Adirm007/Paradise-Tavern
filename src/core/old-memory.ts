/**
 * What an old chat already remembered by itself: recaps filed with its messages, tables kept row by row, a digest of
 * the story so far, a standing note. Read by shape rather than by product, so the next extension of the kind is
 * understood as well.
 */
import { isPlainObject } from '../shared/logic';
import { tokenize } from '../shared/text';
import type { MemoryInput, MemoryKind } from './memory';

type Dict = Record<string, any>;
export interface OldMessage { line: number; value: Dict; reply: boolean }
export interface Recap { text: string; time: string; place: string; who: string[]; quote: string; notes: MemoryInput[] }
/** Something the old chat wrote down, at the line of the log it was written at. */
export interface KeptEvent { line: number; text: string; time: string; place: string; who: string[]; quote: string; source: string; weight?: number; /** Where the stretch it tells about begins; the scenes in between need no stand-in. */ since?: number }
/** A line that may be reworded later on; `key` says which one it is. */
export interface KeptNote { line: number; key: string; input: MemoryInput; source: string }
export interface Kept { scenes: Map<number, KeptEvent>; events: KeptEvent[]; notes: KeptNote[]; digests: KeptEvent[]; standing: string; names: string[]; sources: { name: string; count: number; chars: number }[] }

const str = (value: unknown): string => (typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '');
const flat = (text: string): string => text.replace(/<[^<>]*>/g, ' ').replace(/\*\*|__/g, '').replace(/\s+/g, ' ').trim();
/** Signs that only decorate a clock or a place. */
const bare = (text: string): string => text.replace(/[\p{So}\p{Sk}\uFE0F]+/gu, ' ').replace(/\s+/g, ' ').trim();
const people = (text: unknown): string[] => (Array.isArray(text) ? text.map(str) : str(text).split(/[,，、/;；&]|\s(?:and|和|与)\s/)).map((item) => item.replace(/[（(【[].*$/, '').trim()).filter((item) => item && item.length <= 16);
const EMPTY = /^(?:|无|暂无|没有|未知|不明|待定|空|-+|—+|\/|n\/?a|null|none|undefined|unknown)$/i;

// -- When and where ---------------------------------------------------------------------------------

const CLOCK = /\d{2,4}\s*[年/.-]\s*\d{1,2}(?:\s*[月/.-]\s*\d{1,2}\s*[日号]?)?|\d{1,4}\s*年|\d{1,2}\s*月\s*\d{1,2}\s*[日号]?|\d{1,2}\s*[:：]\s*\d{2}|[\d一二三四五六七八九十]+\s*[点时](?:\s*[\d一二三四五六七八九十半]+\s*分?)?|凌晨|清晨|早晨|早上|上午|正午|中午|午后|下午|傍晚|黄昏|夜晚|深夜|午夜|第\s*[\d一二三四五六七八九十百]+\s*[天日夜]|星期.|周[一二三四五六日末]|[子丑寅卯辰巳午未申酉戌亥]时|\b(?:morning|noon|afternoon|evening|night|dawn|dusk|midnight)\b/iu;
const WEATHER = /天气|气温|℃|°C|weather|^(?:晴|雨|雪|阴|多云|雾|风)/i;
const precision = (time: string): number => (/\d{3,4}\s*[年/.-]/.test(time) ? 1 : 0) + (/月|\d[/.-]\d{1,2}[/.-]\d|第.{1,5}[天日]/.test(time) ? 2 : 0) + (/\d\s*[:：点时]/.test(time) ? 2 : CLOCK.test(time) ? 1 : 0);
const hour = (time: string): string => /(\d{1,2})\s*[:：]\s*(\d{2})/.exec(time)?.slice(1).join(':') ?? '';

export interface Whereabouts { time: string; place: string; endTime: string; endPlace: string }
/** Reads clocks and places out of the short lines that stood around a scene. */
export function whereabouts(lines: readonly string[]): Whereabouts {
  const times: string[] = [];
  const places: string[] = [];
  for (const line of lines) {
    if (line.length > 240) continue;
    // `地点：甲 → 乙` says only once what both of them are.
    let lead = false;
    for (const half of flat(line).replace(/[*_`#>]+/g, ' ').replace(/\p{Extended_Pictographic}|\uFE0F/gu, ' ').split(/\s*(?:→|⇒|=>|->|~>)\s*/)) {
      let [time, place] = ['', ''];
      const pieces = half.split(/\s*[｜|]\s*/).flatMap((part) => (CLOCK.test(part) ? part.split(/\s+·\s+/) : [part])).map((item) => item.replace(/^[\s:：【[]+|[\s】\]]+$/g, '')).filter(Boolean);
      for (const piece of pieces) {
        const mark = /^(起始?|止|开始|结束|始|终|(?:当前)?(?:时间|日期|时刻)|time|date|(?:当前)?(?:地点|位置|场景|所在地)|place|location|where|when)\s*[:：]\s*(.+)$/i.exec(piece);
        const words = (mark?.[2] ?? piece).trim();
        if (WEATHER.test(words) || WEATHER.test(piece)) continue;
        const spot: boolean = mark ? /地|位|场|place|loc|where/i.test(mark[1]!) : lead && pieces.length === 1;
        lead = spot && pieces.length === 1;
        if (spot) place ||= words;
        else if (!time && words.length <= 40 && CLOCK.test(words) && (mark || pieces.length > 1 || words.replace(CLOCK, '').length < 12)) time = words;
        else if (time && !place && words.length <= 60 && !/[。！？!?，]/.test(words)) place = words;
      }
      if (time) times.push(time);
      if (place) places.push(place);
    }
  }
  const [first = '', last = ''] = [times[0], times.at(-1)];
  const finer = (time: string) => times.filter((item) => hour(item) && hour(item) === hour(time)).sort((a, b) => precision(b) - precision(a))[0] ?? time;
  return { time: finer(first), endTime: finer(last), place: places[0] ?? '', endPlace: places.at(-1) ?? '' };
}
/** The more telling of two ways to say when; the first one wins a draw. */
export const sharper = (a: string, b: string): string => (!a || (b && precision(b) > precision(a)) ? b : a);
const DAY = /^\D{0,4}(\d{2,4}\s*[年/.-]\s*\d{1,2}\s*[月/.-]\s*\d{1,2}(?:\s*[日号])?)/;
const minutes = (time: string): number => { const [h, m] = hour(time).split(':').map(Number); return (h ?? 0) * 60 + (m ?? 0); };
/** The most telling way to say one moment. `same` say it in other words; `since` is when the scene began, which gives away the day of a clock that tells none. */
export function sharpest(time: string, same: readonly string[], since: readonly string[] = []): string {
  const best = same.filter((item) => item && (!hour(time) || hour(item) === hour(time))).reduce(sharper, time);
  if (!hour(best) || DAY.test(best)) return best;
  const day = since.find((item) => DAY.test(item) && hour(item) && minutes(item) <= minutes(best));
  return day ? `${DAY.exec(day)![1]!.replace(/\s+/g, '')} ${hour(best)}` : best;
}

// -- One recap --------------------------------------------------------------------------------------

type Field = 'time' | 'place' | 'who' | 'text' | 'quote' | 'skip';
const FIELDS: [RegExp, Field][] = [
  [/^(?:time(?:line)?|when|date|(?:故事|当前)?(?:时间|日期|时刻)|时间跨度|时间线)$/i, 'time'], [/^(?:scene|place|location|where|(?:当前)?(?:地点|场景|位置|场所))$/i, 'place'],
  [/^(?:who|characters?|participants?|cast|人物|角色|(?:出场|在场|涉及|登场)(?:人物|角色)|参与者?)$/i, 'who'], [/^(?:plot|summary|events?|recap|content|story|what|text|剧情|事件|摘要|总结|小结|概要|梗概|经过|纪要|内容|(?:剧情|正文|本轮|本章)(?:摘要|总结|概要|梗概)|主要(?:事件|剧情))$/i, 'text'],
  [/^(?:quotes?|dialogue|重要对话|原话|金句)$/i, 'quote'], [/^(?:serial|no|id|index|编号|序号|楼层|weather|天气|字数|words?|version|title|标题)$/i, 'skip'],
];
const fieldOf = (name: string): Field | undefined => FIELDS.find(([pattern]) => pattern.test(name.trim()))?.[1];
const KEYED = /^\s*(?:[-*•◆]\s*)?[*_"「【]*([^\s:：*"」】]{1,12})[*_"」】]*\s*[:：]\s*(.*)$/;
const SECTIONS: [RegExp, MemoryKind][] = [[/约束|悬|未[决了解]|线索|伏笔|任务|目标|待办|约定|quest|thread|todo|pending/i, 'quest'], [/态势|状态|人物|角色|焦点|心情|character|status/i, 'person'], [/设定|规则|世界观|设施|情报|fact|rule|lore/i, 'fact']];

/** Cuts a long text at the ends of sentences. */
export function pieces(text: string, size: number): string[] {
  if (text.length <= size) return text ? [text] : [];
  const out: string[] = [];
  let current = '';
  for (const part of text.match(/[^。！？!?；;\n]+(?:[。！？!?；;]+[」』”’"）)]*|\n+|$)/g) ?? [text]) {
    if (current && current.length + part.length > size) { out.push(current.trim()); current = ''; }
    current += part;
    while (current.length > size * 1.4) { out.push(current.slice(0, size)); current = current.slice(size); }
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

export function readRecap(source: string): Recap {
  const out: Recap = { text: '', time: '', place: '', who: [], quote: '', notes: [] };
  const text = source.replace(/<!--[\s\S]*?-->/g, '').replace(/^\s*```[^\n]*\n|\n?\s*```\s*$/g, '').trim();
  if (/^[{[]/.test(text)) try { const value = JSON.parse(text) as unknown; const rows = (Array.isArray(value) ? value : [value]).filter(isPlainObject) as Dict[]; if (rows.length) return readRecap(rows.map((row) => Object.entries(row).map(([key, item]) => `${key}: ${typeof item === 'string' ? item : Array.isArray(item) ? item.map(str).filter(Boolean).join('、') : str(item)}`).join('\n')).join('\n')); } catch { /* words that merely start with a bracket */ }
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
  // `when｜where｜what happened`
  if (lines.length < 3) {
    const [when = '', where = '', ...rest] = (lines[0] ?? '').split(/\s*[｜|]\s*/);
    if (rest.length && when.length <= 40 && where.length <= 60 && CLOCK.test(when)) return { ...out, time: bare(when), place: bare(where), text: flat([rest.join('｜'), ...lines.slice(1)].join(' ')) };
  }
  const keyed = lines.map((line) => { const match = KEYED.exec(line); const field = match && fieldOf(match[1]!); return field ? { field, value: match[2]! } : null; });
  if (keyed.some((item) => item?.field === 'text') || keyed.filter(Boolean).length > 1) {
    const told: Record<Field, string[]> = { time: [], place: [], who: [], text: [], quote: [], skip: [] };
    let at: Field = 'text';
    lines.forEach((line, index) => { const own = keyed[index]; if (own) at = own.field; told[at].push(own ? own.value : line); });
    return { ...out, time: bare(flat(told.time.join(' '))), place: bare(flat(told.place.join('、'))), who: people(told.who.join('、')), quote: flat(told.quote.join(' ')), text: flat(told.text.join(' ')) };
  }
  // A list of standing matters, filed under headings, says one thing a line.
  const bullets = lines.filter((line) => /^[-*•◆]\s*\S/.test(line));
  if (bullets.length > 1 && bullets.join('').length > text.length * 0.5) {
    let kind: MemoryKind = 'event';
    for (const line of lines) {
      const said = flat(line.replace(/^[-*•◆]\s*/, ''));
      if (!/^[-*•◆]\s*\S/.test(line)) { kind = SECTIONS.find(([pattern]) => pattern.test(line))?.[1] ?? 'event'; continue; }
      if (said.length < 8) continue;
      const owner = /^([^：:，。\s[【]{1,14})[：:]/.exec(said)?.[1];
      out.notes.push({ kind: kind === 'person' && !owner ? 'fact' : kind, text: said, weight: 2, ...(owner && kind === 'person' ? { who: [owner] } : {}) });
    }
    return out;
  }
  return { ...out, text: flat(text) };
}

/** A list of standing matters is written out anew each time. The same matter keeps its key, and an open one that is no longer listed has been settled. */
export function standingList(): (name: string, line: number, notes: MemoryInput[]) => KeptNote[] {
  const open = new Map<string, MemoryInput>();
  let next = 0;
  return (name, line, notes) => {
    const out: KeptNote[] = [];
    const now = new Set<string>();
    for (const input of notes) {
      const shelf = `list:${name}:${input.kind}:`;
      const about = input.kind === 'quest' ? undefined : input.who?.[0] ?? /^[[【]\s*([^｜|\]】]{1,24})/.exec(input.text)?.[1]?.trim();
      const key = about && !now.has(shelf + about) ? shelf + about : [...open].find(([other, old]) => other.startsWith(shelf) && !now.has(other) && !old.done && share(old.text, input.text) >= 0.5)?.[0] ?? `${shelf}#${(next += 1)}`;
      now.add(key);
      if (open.get(key)?.text === input.text) continue;
      open.set(key, input);
      out.push({ line, key, input, source: name });
    }
    for (const [key, input] of open) if (key.startsWith(`list:${name}:quest:`) && !now.has(key) && !input.done) { const done = { ...input, done: true }; open.set(key, done); out.push({ line, key, input: done, source: name }); }
    return out;
  };
}

// -- Tables -----------------------------------------------------------------------------------------

interface Sheet { uid: string; name: string; head: string[]; rows: Map<string, string[]> }
const parsed = (value: unknown): unknown => { if (typeof value !== 'string' || !/^\s*[[{]/.test(value)) return value; try { return JSON.parse(value); } catch { return value; } };
/** Copies an extension keeps in case something goes wrong; they tell of no other time than their own. */
const SPARE = /backup|audit|recover|transition|manifest|vector|config|guide|seed|template|history/i;

function sheetOf(row: Dict, uid: string): Sheet | null {
  const name = str(row.name ?? row.tableName ?? row.title);
  const grid = [row.content, row.rows, row.data].find((item) => Array.isArray(item) && item.some(Array.isArray)) as unknown[][] | undefined;
  if (!name || !grid) return null;
  const given = Array.isArray(row.columns) ? row.columns : Array.isArray(row.headers) ? row.headers : null;
  const head = (given ?? grid[0] ?? []).map(str);
  // The first column of some tables only numbers the rows.
  const numbered = !given && (!head[0] || /^(?:row_?id|id|#|序号|行号)$/i.test(head[0]));
  const rows = new Map<string, string[]>();
  for (const [index, cells] of (given ? grid : grid.slice(1)).entries()) if (Array.isArray(cells)) rows.set(numbered && str(cells[0]) ? str(cells[0]) : `#${index}`, (numbered ? cells.slice(1) : cells).map(str));
  return { uid: str(row.uid) || uid || name, name, head: numbered ? head.slice(1) : head, rows };
}
function sheetsIn(source: unknown, out: Sheet[] = [], key = '', depth = 0): Sheet[] {
  const value = parsed(source);
  if (depth > 6 || !value || typeof value !== 'object') return out;
  if (Array.isArray(value)) { value.forEach((item) => { if (item && typeof item === 'object') sheetsIn(item, out, key, depth + 1); }); return out; }
  const sheet = sheetOf(value as Dict, key);
  if (sheet) { out.push(sheet); return out; }
  for (const [name, item] of Object.entries(value as Dict)) if (!SPARE.test(name)) sheetsIn(item, out, name, depth + 1);
  return out;
}
interface Delta { uid: string; id: string; cells: string[] | null }
function deltasIn(source: unknown, out: Delta[] = [], key = '', depth = 0): Delta[] {
  const value = parsed(source);
  if (depth > 6 || !isPlainObject(value)) return out;
  const row = value as Dict;
  if (Array.isArray(row.rowDeltas)) { for (const item of row.rowDeltas as Dict[]) out.push({ uid: str(row.sheetUid) || key, id: str(item.row_id), cells: item.op === 'delete' || !Array.isArray(item.cells) ? null : item.cells.slice(1).map(str) }); return out; }
  for (const [name, item] of Object.entries(row)) if (!SPARE.test(name)) deltasIn(item, out, name, depth + 1);
  return out;
}

/** The tables as they stood after every message that touched them. */
function frames(messages: OldMessage[], metadata: Dict): { line: number; sheets: Sheet[] }[] {
  const out: { line: number; sheets: Sheet[] }[] = [];
  const cells = new Map<string, Map<string, string>>();
  const titles = new Map<string, string>();
  if (Array.isArray(metadata.sheets)) for (const sheet of metadata.sheets as Dict[]) { titles.set(str(sheet.uid), str(sheet.name)); cells.set(str(sheet.uid), new Map((Array.isArray(sheet.cellHistory) ? sheet.cellHistory as Dict[] : []).map((cell) => [str(cell.uid), str(cell.data?.value)]))); }
  const now = new Map<string, Sheet>();
  for (const { line, value } of messages) {
    let touched = false;
    const holders = [value, ...(isPlainObject(value.extra) ? [value.extra as Dict] : [])].flatMap((holder) => Object.entries(holder).filter(([key, item]) => item && /table|sheet|database|TavernDB|表格|数据表/i.test(key) && !SPARE.test(key)));
    for (const [key, item] of holders) {
      if (key === 'hash_sheets' && isPlainObject(item)) {
        for (const [uid, grid] of Object.entries(item as Dict)) {
          const known = cells.get(uid);
          if (!known || !Array.isArray(grid) || !titles.get(uid)) continue;
          const [head = [], ...rows] = (grid as unknown[]).filter(Array.isArray) as string[][];
          now.set(uid, { uid, name: titles.get(uid)!, head: head.slice(1).map((cell) => known.get(cell) ?? ''), rows: new Map(rows.map((row) => [row[0]!, row.slice(1).map((cell) => known.get(cell) ?? '')])) });
          touched = true;
        }
        continue;
      }
      for (const sheet of sheetsIn(item, [], key)) { now.set(sheet.uid, sheet); touched = true; }
      for (const { uid, id, cells: next } of deltasIn(item, [], key)) { const sheet = now.get(uid); if (!sheet || !id) continue; const rows = new Map(sheet.rows); if (next) rows.set(id, next); else rows.delete(id); now.set(uid, { ...sheet, rows }); touched = true; }
    }
    if (touched) out.push({ line, sheets: [...now.values()] });
  }
  return out;
}

const ROLES: [RegExp, MemoryKind | 'now'][] = [
  [/时空|全局|当前|选项|状态栏|实时|现场|options?|current|global/i, 'now'], [/大纲|篇章|章节|outline|\barcs?\b|chapter/i, 'arc'], [/关系|社交|好感|relation|social/i, 'relation'], [/任务|约定|命令|线索|伏笔|目标|悬念|quest|task|promise/i, 'quest'],
  [/事件|纪要|总结|摘要|历史|剧情|经历|大事|日志|event|summar|history|log/i, 'event'], [/物品|道具|背包|装备|财产|收藏|item|inventory|equip/i, 'item'], [/技能|能力|魔法|法术|功法|skill|abilit|spell/i, 'fact'], [/角色|人物|主角|配角|npc|队友|character|people/i, 'person'], [/地点|场所|地图|据点|location|place|map/i, 'place'],
];
const COLUMNS = {
  skip: /编码|索引|序号|^id$|row_?id|\bindex\b|\bcode\b/i, time: /日期|时间|时刻|跨度|时限|\b(?:date|time)\b/i, place: /地点|位置|场所|\b(?:location|place)\b/i, quote: /对话|原话|台词|quote/i, state: /进度|状态|是否|status|progress/i,
  text: /简述|描述|纪要|大纲|内容|经过|事件|概要|摘要|详情|说明|text|summary|description|content/i, name: /姓名|名称|名字|[色物品务能点]名|^名$|\bname\b|^角色$|^人物$|^任务$|^物品$|^地点$|title/i, who: /角色|人物|参与|拥有|持有|发布者|对象|who|owner|character/i,
};
const DONE = /(?:已|全部)?(?:完成|达成|结束|了结|解决)|done|complete|finished/i;

function rowInput(sheet: Sheet, role: MemoryKind, cells: string[], user: string): MemoryInput | null {
  const filled = sheet.head.map((head, index) => ({ head: head || `第 ${index + 1} 栏`, text: flat((cells[index] ?? '').replace(/<user>|\{\{user\}\}/gi, user)) })).filter((item) => !EMPTY.test(item.text) && !COLUMNS.skip.test(item.head));
  if (!filled.length) return null;
  const take = (pattern: RegExp) => filled.filter((item) => pattern.test(item.head));
  const rest = (...used: { head: string }[]) => filled.filter((item) => !used.includes(item)).map((item) => (sheet.head.length > 2 ? `${item.head.replace(/<user>|\{\{user\}\}/gi, user)}：${item.text}` : item.text)).join('；');
  if (role === 'event' || role === 'arc') {
    const [time, place, quote] = [take(COLUMNS.time)[0], role === 'event' ? take(COLUMNS.place)[0] : undefined, take(COLUMNS.quote)[0]];
    const texts = take(COLUMNS.text).filter((item) => item !== time && item !== place && item !== quote);
    const who = take(COLUMNS.who).filter((item) => !texts.includes(item));
    const text = texts.length ? texts.map((item) => item.text).join('；') : rest(...[time, place, quote].filter((item) => item !== undefined));
    return text ? { kind: role, text, ...(time ? { time: time.text } : {}), ...(place ? { place: place.text } : {}), ...(quote ? { quote: quote.text } : {}), ...(who.length ? { who: who.flatMap((item) => people(item.text)) } : {}), weight: role === 'arc' ? 4 : 3 } : null;
  }
  const name = take(COLUMNS.name)[0] ?? filled[0]!;
  if (role === 'relation') {
    const [from, to] = [name, take(COLUMNS.who).find((item) => item !== name)];
    const rel = rest(from, ...(to && to.text.length <= 16 ? [to] : []));
    return rel ? { kind: 'relation', text: rel, rel: rel, who: [people(from.text)[0] ?? from.text, to && to.text.length <= 16 ? people(to.text)[0] ?? to.text : user] } : null;
  }
  const said = rest(name);
  if (role === 'quest') { const state = take(COLUMNS.state).map((item) => item.text).join(' '); return { kind: 'quest', text: said ? `${name.text}：${said}` : name.text, ...(DONE.test(state) && !/未|没|尚|否/.test(state) ? { done: true } : {}), weight: 3 }; }
  if (!said && role !== 'item') return null;
  return { kind: role, text: said ? `${name.text}：${said}` : name.text, ...(role === 'fact' ? {} : { who: [role === 'person' ? people(name.text)[0] ?? name.text : name.text] }), weight: 3 };
}

/** What the tables say, row by row, whenever a row changed. */
function fromTables(messages: OldMessage[], metadata: Dict, user: string, note: (name: string, text: string) => void): { events: KeptEvent[]; notes: KeptNote[]; names: string[] } {
  const events: KeptEvent[] = [];
  const notes: KeptNote[] = [];
  const names: string[] = [];
  const last = new Map<string, { text: string; input: MemoryInput }>();
  for (const { line, sheets } of frames(messages, metadata)) {
    const present = new Set<string>();
    for (const sheet of sheets) {
      const role = ROLES.find(([pattern]) => pattern.test(sheet.name))?.[1] ?? 'fact';
      if (role === 'now') continue;
      const source = `表格「${sheet.name}」`;
      for (const [id, cells] of sheet.rows) {
        const input = rowInput(sheet, role, cells, user);
        if (!input) continue;
        // Unnumbered rows move up when one above them goes; what they are about stays.
        const key = `${sheet.uid}:${id.startsWith('#') && role !== 'event' ? (input.who?.join('|') ?? input.text.split('：')[0]) : id}`;
        present.add(key);
        const text = JSON.stringify(input);
        if (last.get(key)?.text === text) continue;
        const first = !last.has(key);
        last.set(key, { text, input });
        if (role === 'person' || role === 'relation' || role === 'event') names.push(...(input.who ?? []));
        if (first) note(source, input.text);
        if (role === 'event' && first) events.push({ line, text: input.text, time: input.time ?? '', place: input.place ?? '', who: input.who ?? [], quote: input.quote ?? '', weight: 3, source });
        else if (role !== 'event') notes.push({ line, key, input, source });
      }
    }
    for (const [key, { input }] of last) if (!present.has(key) && (input.kind === 'quest' || input.kind === 'item') && !input.done) { const next = { ...input, done: true }; last.set(key, { text: JSON.stringify(next), input: next }); notes.push({ line, key, input: next, source: '表格' }); }
  }
  return { events, notes, names };
}

// -- A second system's own chronicle -----------------------------------------------------------------

const FLOORS = /\s*[（(]\s*#(\d+)(?:\s*[-–—~]\s*#?(\d+))?\s*[)）]\s*/;
function fromChronicle(store: Dict, lineOf: (floor: number) => number, lastLine: number, note: (name: string, text: string) => void): { events: KeptEvent[]; notes: KeptNote[]; names: string[] } {
  const out = { events: [] as KeptEvent[], notes: [] as KeptNote[], names: [] as string[] };
  const book = (isPlainObject(store.json) ? store.json : store) as Dict;
  const source = '故事总结';
  const end = Number.isInteger(store.lastSummarizedMesId) ? lineOf(store.lastSummarizedMesId) : lastLine;
  const add = (key: string, input: MemoryInput) => { out.notes.push({ line: end, key: `book:${key}`, input, source }); note(source, input.text); };
  for (const event of (Array.isArray(book.events) ? book.events : []) as Dict[]) {
    const summary = str(event.summary ?? event.text ?? event.description);
    if (!summary) continue;
    const floors = FLOORS.exec(summary);
    const who = people(event.participants ?? event.characters);
    const [from, to] = floors ? [Number(floors[1]), Number(floors[2] ?? floors[1])] : [NaN, NaN];
    out.names.push(...who);
    out.events.push({ line: floors ? lineOf(to) : end, ...(floors ? { since: lineOf(from) } : {}), text: flat(`${str(event.title) ? `${str(event.title)}：` : ''}${summary.replace(FLOORS, '')}`), time: str(event.timeLabel ?? event.time), place: str(event.place ?? event.location), who, quote: '', weight: 3, source });
    note(source, summary);
  }
  for (const arc of (Array.isArray(book.arcs) ? book.arcs : []) as Dict[]) { const name = str(arc.name); const text = [str(arc.trajectory), ...(Array.isArray(arc.moments) ? arc.moments.map((item: unknown) => (isPlainObject(item) ? str((item as Dict).text) : str(item))) : [])].filter(Boolean).join('；'); if (name && text) { out.names.push(name); add(`arc:${name}`, { kind: 'person', text: `${name}：${flat(text)}`, who: [name], weight: 4 }); } }
  for (const tie of (Array.isArray(book.characters?.relationships) ? book.characters.relationships : []) as Dict[]) { const [from, to, rel] = [str(tie.from), str(tie.to), [str(tie.label ?? tie.rel), str(tie.trend)].filter(Boolean).join('，')]; if (from && to && rel) { out.names.push(from, to); add(`tie:${from}:${to}`, { kind: 'relation', text: rel, rel, who: [from, to] }); } }
  for (const [index, fact] of ((Array.isArray(book.facts) ? book.facts : []) as Dict[]).entries()) {
    const [s, p, o] = [str(fact.s ?? fact.subject ?? fact.人物名字 ?? fact.name), str(fact.p ?? fact.predicate ?? fact.种类 ?? fact.type), str(fact.o ?? fact.object ?? fact.描述 ?? fact.value)];
    if (!s || !o || fact.retracted) continue;
    const toward = /^对(.{1,14}?)的(?:看法|态度|感情|关系|印象)$/.exec(p)?.[1];
    add(`fact:${s}:${p || index}`, toward ? { kind: 'relation', text: o, rel: o, who: [s, toward] } : { kind: 'fact', text: flat(p ? `${s}的${p}：${o}` : `${s}：${o}`), weight: 3 });
  }
  const aliases = book.characterAliases;
  const pairs = Array.isArray(aliases) ? (aliases as Dict[]).map((item) => [str(item.name ?? item.main), item.aliases ?? item.alias] as const) : isPlainObject(aliases) ? Object.entries(aliases as Dict) : [];
  for (const [name, list] of pairs) { const others = people(list).filter((item) => item !== name); if (name && others.length) add(`alias:${name}`, { kind: 'alias', text: others.join('、'), who: [name, ...others] }); }
  return out;
}

// -- Everything together ----------------------------------------------------------------------------

const FILED = /memor|summar|recap|digest|synopsis|leaf|总结|小结|摘要|纪要|记忆|回顾/i;
const TOLD = /^(?:text|memory|summary|content|digest|recap|摘要|总结|内容)$/i;
const OTHER = /reason|think|display|translat|title|bias|token|model|\bapi\b|prompt|setting|config/i;
const LABELS: [RegExp, string][] = [[/^memory$/i, '自带的总结'], [/qvink|summar/i, '逐条总结']];
const labelOf = (key: string): string => LABELS.find(([pattern]) => pattern.test(key))?.[1] ?? `逐条小结「${key}」`;
const share = (a: string, b: string): number => { const [x, y] = [new Set(tokenize(a.slice(0, 1500))), new Set(tokenize(b.slice(0, 3000)))]; let both = 0; for (const item of x) if (y.has(item)) both += 1; return both / Math.max(1, x.size); };

export function readKept(messages: OldMessage[], metadata: Dict, user: string): Kept {
  const tally = new Map<string, { count: number; chars: number }>();
  const note = (name: string, text: string) => { const entry = tally.get(name) ?? { count: 0, chars: 0 }; entry.count += 1; entry.chars += text.length; tally.set(name, entry); };
  const out: Kept = { scenes: new Map(), events: [], notes: [], digests: [], standing: str(metadata.note_prompt), names: [], sources: [] };
  const lastLine = messages.at(-1)?.line ?? 0;
  const replies = messages.filter((item) => item.reply).length;

  // -- Filed with each message
  const filed = new Map<string, { line: number; reply: boolean; text: string; time: string; place: string; who: string[] }[]>();
  for (const { line, value, reply } of messages) {
    if (!isPlainObject(value.extra)) continue;
    for (const [key, item] of Object.entries(value.extra as Dict)) {
      if (OTHER.test(key) || !item) continue;
      const row = isPlainObject(item) ? (item as Dict) : null;
      const told = row ? Object.entries(row).find(([name, text]) => TOLD.test(name) && str(text).length >= 8) : undefined;
      const text = typeof item === 'string' ? (FILED.test(key) ? item.trim() : '') : told && !row!.error && (FILED.test(key) || /memory|summary|digest|recap|摘要|总结/i.test(told[0])) ? str(told[1]) : '';
      if (text.length < 8) continue;
      const list = filed.get(key) ?? [];
      filed.set(key, list);
      list.push({ line, reply, text, time: str(row?.timeStart ?? row?.time ?? row?.date), place: str(row?.place ?? row?.location), who: people(row?.characters ?? row?.participants ?? []) });
    }
  }
  for (const [key, list] of filed) {
    // One text that keeps growing tells the whole story so far; many different ones tell a scene each.
    const again = list.slice(1).map((item, index) => share(list[index]!.text, item.text));
    const mean = list.reduce((sum, item) => sum + item.text.length, 0) / list.length;
    // Scenes told in the same few words are alike as well, but they do not get longer and longer.
    const grows = again.length > 1 && again.reduce((sum, item) => sum + item, 0) / again.length >= 0.5 && list.at(-1)!.text.length >= Math.max(200, list[0]!.text.length * 1.5);
    const rolling = /^memory$/i.test(key) || (list.length < replies * 0.34 && mean >= 300) || grows;
    const settle = standingList();
    for (const item of list) {
      // A line about what the player said is told again by the reply to it.
      if (!rolling && !item.reply) continue;
      note(labelOf(key), item.text);
      if (rolling) { out.digests.push({ line: item.line, text: item.text, time: '', place: '', who: [], quote: '', source: labelOf(key) }); continue; }
      const recap = readRecap(item.text);
      const known = out.scenes.get(item.line);
      const event: KeptEvent = { line: item.line, text: recap.text, time: item.time || recap.time, place: item.place || recap.place, who: item.who.length ? item.who : recap.who, quote: recap.quote, source: labelOf(key) };
      if (event.text && (!known || known.text.length < event.text.length)) out.scenes.set(item.line, event);
      out.names.push(...event.who);
      out.notes.push(...settle(labelOf(key), item.line, recap.notes));
    }
  }

  // -- Kept for the whole chat
  const lines = messages.map((item) => item.line);
  const chronicle = metadata.extensions?.LittleWhiteBox?.storySummary;
  for (const part of [fromTables(messages, metadata, user, note), ...(isPlainObject(chronicle) ? [fromChronicle(chronicle as Dict, (floor) => lines[Math.min(lines.length - 1, Math.max(0, floor))] ?? lastLine, lastLine, note)] : [])]) { out.events.push(...part.events); out.notes.push(...part.notes); out.names.push(...part.names); }
  for (const [key, item] of Object.entries(metadata)) if (typeof item === 'string' && FILED.test(key) && !OTHER.test(key) && item.trim().length >= 40) { out.digests.push({ line: lastLine, text: item.trim(), time: '', place: '', who: [], quote: '', source: labelOf(key) }); note(labelOf(key), item); }
  out.names = [...new Set(out.names)];
  out.sources = [...tally].map(([name, item]) => ({ name, ...item })).sort((a, b) => b.chars - a.chars);
  return out;
}
