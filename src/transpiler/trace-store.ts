/** Byte offsets are local indexes. Persisted references always use zero-based record/event numbers. */
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readSync, renameSync, rmSync, writeSync } from 'node:fs';
import path from 'node:path';
import { readJsonLines } from '../shared/gate';
import { PACK_FILES, type TraceFile, type TraceRecord, type TraceRef } from '../shared/pack';

// I/O granularity only. An indivisible event may be larger, and no row/event is discarded.
const blockBytes = 256 * 1024;
export interface WrittenFile { file: string; hash: string; bytes: number }

class Output {
  private fd: number;
  private readonly temp: string;
  private readonly sha = createHash('sha256');
  private bytes = 0;
  constructor(readonly file: string) {
    mkdirSync(path.dirname(file), { recursive: true });
    this.temp = path.join(path.dirname(file), '.' + randomUUID() + '.part');
    this.fd = openSync(this.temp, 'wx');
  }
  write(text: string) {
    const data = Buffer.from(text);
    for (let at = 0; at < data.length;) {
      const n = writeSync(this.fd, data, at);
      if (!n) throw new Error('写入未推进 ' + this.file);
      at += n;
    }
    this.sha.update(data);
    this.bytes += data.length;
  }
  finish(): WrittenFile {
    closeSync(this.fd);
    this.fd = -1;
    renameSync(this.temp, this.file);
    return { file: this.file, bytes: this.bytes, hash: this.sha.digest('hex') };
  }
  abort() {
    if (this.fd >= 0) closeSync(this.fd);
    this.fd = -1;
    rmSync(this.temp, { force: true });
  }
}

/** An explicitly streamed JSON array. Plain objects and maps retain their normal JSON semantics. */
export class JsonSequence<T> {
  constructor(readonly rows: Iterable<T>) {}
}

/** Stream a JSON payload without accumulating a serialized copy of its arrays or dictionaries. */
export function* jsonChunks(value: unknown): Generator<string> {
  let buffer = '';
  function* visit(v: unknown): Generator<string> {
    if (Array.isArray(v) || v instanceof JsonSequence) {
      buffer += '[';
      let first = true;
      for (const row of v instanceof JsonSequence ? v.rows : v) {
        if (!first) buffer += ',';
        first = false;
        yield* visit(row);
      }
      buffer += ']';
    } else if (v && typeof v === 'object' && !('toJSON' in v)) {
      buffer += '{';
      let first = true;
      for (const key of Object.keys(v)) {
        const child = (v as Record<string, unknown>)[key];
        if (child === undefined || typeof child === 'function' || typeof child === 'symbol') continue;
        buffer += (first ? '' : ',') + JSON.stringify(key) + ':';
        first = false;
        yield* visit(child);
      }
      buffer += '}';
    } else buffer += JSON.stringify(v) ?? 'null';
    if (buffer.length >= blockBytes) { yield buffer; buffer = ''; }
  }
  yield* visit(value);
  yield buffer + '\n';
}

export function writeChunks(file: string, chunks: Iterable<string>): WrittenFile {
  const out = new Output(file);
  try {
    for (const chunk of chunks) out.write(chunk);
    return out.finish();
  } catch (error) { out.abort(); throw error; }
}
export function writeJsonFile(file: string, value: unknown) { return writeChunks(file, jsonChunks(value)); }

export type TraceBlock = TraceRecord & { /** Event offset within the original case, absent on the first row. */ continuedAt?: number };

export class TraceWriter {
  private readonly out: Output;
  private records = 0;
  private events = 0;
  written?: WrittenFile;
  constructor(readonly file: string) { this.out = new Output(file); }
  append(row: TraceBlock): TraceRef {
    const first = this.records;
    const { trace, continuedAt = 0, ...meta } = row;
    let start = 0;
    let page: string[] = [], bytes = 0;
    const flush = () => {
      const offset = continuedAt + start;
      const prefix = JSON.stringify(offset ? { ...meta, continuedAt: offset } : meta);
      this.out.write(prefix.slice(0, -1) + ',"trace":[' + page.join(',') + ']}\n');
      this.records++;
      start += page.length;
      this.events += page.length;
      page = [];
      bytes = 0;
    };
    try {
      for (const event of trace) {
        const text = JSON.stringify(event);
        const size = Buffer.byteLength(text) + 1;
        if (bytes && bytes + size > blockBytes) flush();
        page.push(text);
        bytes += size;
      }
      flush(); // Empty probes are still records.
      return { record: first };
    } catch (error) { this.abort(); throw error; }
  }
  finish(): TraceFile {
    try {
      this.written ??= this.out.finish();
      return { file: PACK_FILES.traces, records: this.records, events: this.events };
    } catch (error) { this.abort(); throw error; }
  }
  abort() { if (!this.written) this.out.abort(); }
}

export function writeTraces(file: string, rows: Iterable<TraceRecord>): TraceFile {
  const writer = new TraceWriter(file);
  try { for (const row of rows) writer.append(row); return writer.finish(); }
  catch (error) { writer.abort(); throw error; }
}

export function readTraces(file: string) { return readJsonLines<TraceBlock>(file); }

/** Compatibility for consumers explicitly asking for the original unsplit probes. */
export function* traceCases(blocks: Iterable<TraceBlock>): Generator<TraceRecord> {
  let current: TraceRecord | undefined;
  for (const { continuedAt, ...block } of blocks) {
    if (!continuedAt) {
      if (current) yield current;
      current = { ...block, trace: [...block.trace] };
    } else {
      if (!current || current.trace.length !== continuedAt || current.caseId !== block.caseId ||
          current.opening !== block.opening || current.phase !== block.phase) throw new Error('轨迹分段不连续 ' + block.caseId);
      for (const event of block.trace) current.trace.push(event);
    }
  }
  if (current) yield current;
}

export type ByteRange = { start: number; end: number };
function rangeValue<T>(fd: number, { start, end }: ByteRange): T {
  const raw = Buffer.allocUnsafe(end - start);
  for (let at = 0; at < raw.length;) {
    const count = readSync(fd, raw, at, raw.length - at, start + at);
    if (!count) throw new Error('读取 JSON 时文件提前结束 @' + (start + at));
    at += count;
  }
  return JSON.parse(raw.toString('utf8')) as T;
}
export function readJsonRange<T>(file: string, range: ByteRange): T {
  const fd = openSync(file, 'r');
  try { return rangeValue(fd, range); } finally { closeSync(fd); }
}

/** Locate siblings in v2 JSON (including pretty-printed old files). JSON punctuation is ASCII.
 * Only requested members are decoded. The scanner also works across escaped quotes and UTF-8 boundaries. */
function* members(fd: number, object: boolean, span?: ByteRange): Generator<ByteRange & { key?: string }> {
  const data = Buffer.allocUnsafe(blockBytes);
  let depth = 0, quoted = false, escaped = false, start = -1, key: string | undefined;
  let at = span?.start ?? 0, closed = false, comma = false;
  for (;;) {
    const received = readSync(fd, data, 0, span ? Math.min(span.end - at, data.length) : data.length, at);
    if (!received) break;
    for (let i = 0; i < received; i++) {
      const c = data[i]!, pos = at + i;
      if (quoted) {
        if (escaped) escaped = false;
        else if (c === 92) escaped = true;
        else if (c === 34) quoted = false;
        continue;
      }
      if (c === 32 || c === 9 || c === 10 || c === 13) continue;
      if (!pos && data.subarray(0, 3).equals(Buffer.from([239, 187, 191]))) { i += 2; continue; }
      if (!depth) {
        if (closed || c !== (object ? 123 : 91)) throw new Error('JSON 根结构无效 @' + pos);
        depth++;
        continue;
      }
      if (depth === 1 && object && c === 58) {
        if (key !== undefined || start < 0) throw new Error('JSON 字段无效 @' + pos);
        key = rangeValue<string>(fd, { start, end: pos });
        if (typeof key !== 'string') throw new Error('JSON 键无效 @' + pos);
        start = -1;
      } else if (depth === 1 && (c === 44 || c === 125 || c === 93)) {
        if (c !== 44 && c !== (object ? 125 : 93)) throw new Error('JSON 括号不匹配 @' + pos);
        if (start !== -1 && (!object || key !== undefined)) yield { key, start, end: pos };
        else if (comma || start !== -1 || key !== undefined || c === 44) throw new Error('JSON 成员缺失 @' + pos);
        key = undefined;
        start = -1;
        comma = c === 44;
        if (!comma) { closed = true; depth--; }
      } else {
        if (start < 0) start = pos;
        if (c === 34) quoted = true;
        else if (c === 91 || c === 123) depth++;
        else if (c === 93 || c === 125) depth--;
      }
    }
    at += received;
  }
  if (!closed) throw new Error('JSON 文件不完整 @' + at);
}

export function* readJsonArray<T>(file: string): Generator<{ value: T; range: ByteRange }> {
  const fd = openSync(file, 'r');
  try { for (const range of members(fd, false)) yield { range, value: rangeValue<T>(fd, range) }; }
  finally { closeSync(fd); }
}

export function* readArrayField<T>(file: string, key: string): Generator<T> {
  const fd = openSync(file, 'r');
  try {
    for (const field of members(fd, true)) if (field.key === key) {
      for (const range of members(fd, false, field)) yield rangeValue<T>(fd, range);
      return;
    }
  } finally { closeSync(fd); }
}

/** Locate entries in a named table without decoding their payloads. The caller binds this
 * byte index to the digest of that exact file, so even whitespace changes invalidate it. */
export function* jsonTableRanges(file: string, tables: Record<string, 'object' | 'array'>) {
  const fd = openSync(file, 'r');
  try {
    for (const { key, start, end } of members(fd, true)) if (key && Object.hasOwn(tables, key)) {
      for (const range of members(fd, tables[key] === 'object', { start, end })) yield { table: key, ...range };
    }
  } finally { closeSync(fd); }
}

export function readJsonFields<T>(file: string, keys: readonly (keyof T & string)[]): Partial<T> {
  const fd = openSync(file, 'r');
  const wanted = new Set<string>(keys);
  const values: [string, unknown][] = [];
  try {
    for (const range of members(fd, true)) if (wanted.has(range.key!)) {
      values.push([range.key!, rangeValue(fd, range)]);
      wanted.delete(range.key!);
      if (!wanted.size) break;
    }
    return Object.fromEntries(values) as Partial<T>;
  } finally { closeSync(fd); }
}

export class TraceReader {
  private readonly lines: ByteRange[] = [];
  private offset = 0;
  constructor(readonly file: string) {}
  [Symbol.iterator]() { return readTraces(this.file); }
  /** Read only as far as the requested row. Retain byte ranges, never the previous events. */
  read({ record, event, count }: TraceRef): TraceBlock {
    if (!Number.isSafeInteger(record) || record < 0) throw new RangeError('无效轨迹记录号');
    const fd = openSync(this.file, 'r');
    try {
      if (!this.lines[record]) {
        const data = Buffer.allocUnsafe(blockBytes);
        let start = -1;
        while (!this.lines[record]) {
          const bytes = readSync(fd, data, 0, data.length, this.offset);
          if (!bytes) {
            if (start >= 0) this.lines.push({ start, end: this.offset });
            break;
          }
          for (let i = 0; i < bytes; i++) {
            const c = data[i]!;
            if (c === 10) {
              if (start >= 0) this.lines.push({ start, end: this.offset + i });
              start = -1;
              if (this.lines[record]) { this.offset += i + 1; break; }
            } else if (start < 0 && c !== 13 && c !== 9 && c !== 32) start = this.offset + i;
          }
          if (!this.lines[record]) this.offset += bytes;
        }
      }
      const range = this.lines[record];
      if (!range) throw new RangeError('找不到轨迹记录 ' + record);
      const row = rangeValue<TraceBlock>(fd, range);
      if (event === undefined && count === undefined) return row;
      const at = event ?? 0, n = count ?? 1;
      if (!Number.isSafeInteger(at) || at < 0 || !Number.isSafeInteger(n) || n <= 0 || at + n > row.trace.length)
        throw new RangeError('轨迹事件越界 ' + record + '/' + at);
      return { ...row, trace: row.trace.slice(at, at + n) };
    } finally { closeSync(fd); }
  }
}

