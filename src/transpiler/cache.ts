/** Content-addressed workshop data. Rows from an interrupted build are never a completed index. */
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { deserialize, serialize } from 'node:v8';
import { hashFile } from '../shared/gate';
import type { DependencyGraph, ReviewLedger } from '../shared/evolution';
import type { SourceCard } from './card-reader';
import type { IndexedSource } from './source-index';

export type CacheLayer = 'extract' | 'index' | 'dependency' | 'native' | 'probe' | 'review' | 'enhancement';
const active = new AsyncLocalStorage<CompileCache>();
export const currentCache = () => active.getStore();
const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
const versionFiles = () => {
  const cli = fileURLToPath(import.meta.url);
  const runner = path.resolve(path.dirname(cli), '../server/program-runner.mjs');
  return [process.versions.v8, hashFile(cli), existsSync(runner) ? hashFile(runner) : null];
};

/** Same expansion and order as readCard. File boundaries and names (used for ids) are significant. */
export function fingerprintInputs(inputs: readonly string[]) {
  const files = inputs.flatMap(file => statSync(file).isDirectory()
    ? readdirSync(file).filter(name => /\.(?:png|apng|json|charx|jpe?g|[cm]?js|html?|css)$/i.test(name)).sort().map(name => path.join(file, name))
    : [file]);
  return { files, fingerprint: digest(JSON.stringify(files.map(file => [path.basename(file), hashFile(file)]))) };
}

/** Ignore only bookkeeping on the ledger, never a timestamp or seed in an executable input. */
export function reviewFingerprint(ledger?: ReviewLedger) {
  if (!ledger) return digest('');
  const { updatedAt: _at, ...rest } = ledger;
  const hash = createHash('sha256');
  for (const [key, rows] of Object.entries(rest)) {
    hash.update(JSON.stringify(key));
    if (rows && typeof rows === 'object') {
      hash.update(Array.isArray(rows) ? '[' : '{');
      for (const item of Object.keys(rows)) hash.update(JSON.stringify([item, (rows as Record<string, unknown>)[item]]));
    } else hash.update(JSON.stringify(rows) ?? 'undefined');
    hash.update('\n');
  }
  return hash.digest('hex');
}

/** Include old and new paths: removing a writer, changing an opening and changing a callee
 * can all invalidate observations even after the original edge has disappeared. */
export function affectedBy(changed: Iterable<string>, ...graphs: DependencyGraph[]): Set<string> {
  const outgoing = new Map<string, Set<string>>();
  const add = (a: string, b: string) => {
    let next = outgoing.get(a);
    if (!next) outgoing.set(a, next = new Set());
    next.add(b);
  };
  for (const graph of graphs) for (const edge of graph.edges) {
    add(edge.from, edge.to);
    if ((edge.kind === 'call' || edge.kind === 'reference') && edge.source === edge.from) add(edge.to, edge.from);
  }
  const affected = new Set(changed);
  for (const id of affected) for (const next of outgoing.get(id) ?? []) affected.add(next);
  return affected;
}

type CacheRow = { data: Uint8Array; sha: string };
const unpack = <T>(row: CacheRow): T => {
  if (digest(row.data) !== row.sha) throw new Error('工坊缓存摘要不符 ' + row.sha);
  return deserialize(row.data) as T;
};

/** One database per implementation. Local signatures intentionally do not contain the whole
 * card hash. A new ordered input gets a fresh directory of references to reusable products. */
export class CompileCache {
  readonly root: string;
  readonly stats: Partial<Record<CacheLayer, { hits: number; misses: number }>> = {};
  private readonly db: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();
  constructor(root = process.env.PARADISE_COMPILE_CACHE ?? path.join(tmpdir(), 'paradise-compile'), version: unknown = versionFiles()) {
    this.root = path.join(root, digest(JSON.stringify(['cache-v3', version])));
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path.join(this.root, 'workshop.sqlite'));
    this.db.exec('PRAGMA busy_timeout=30000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;');
    this.db.exec('CREATE TABLE IF NOT EXISTS blocks (layer TEXT, id TEXT, sha TEXT, data BLOB, PRIMARY KEY(layer,id)) WITHOUT ROWID;' +
      'CREATE TABLE IF NOT EXISTS directory (input TEXT, ordinal INTEGER, id TEXT, meta TEXT, body TEXT, PRIMARY KEY(input,ordinal), UNIQUE(input,id)) WITHOUT ROWID;' +
      'CREATE TABLE IF NOT EXISTS catalog (input TEXT PRIMARY KEY, total INTEGER) WITHOUT ROWID;');
  }
  private sql(query: string): StatementSync {
    let stmt = this.statements.get(query);
    if (!stmt) { stmt = this.db.prepare(query); this.statements.set(query, stmt); }
    return stmt;
  }
  scope<T>(fn: () => T) { return active.run(this, fn); }
  close() { this.db.close(); }
  key(value: unknown) { return digest(serialize(value)); }
  private measure(layer: CacheLayer, hit: boolean) {
    const row = this.stats[layer] ??= { hits: 0, misses: 0 };
    hit ? row.hits++ : row.misses++;
  }
  get<T>(layer: CacheLayer, key: unknown): T | undefined {
    const row = this.sql('SELECT sha,data FROM blocks WHERE layer=? AND id=?').get(layer, this.key(key));
    this.measure(layer, !!row);
    return row && unpack<T>(row as CacheRow);
  }
  put<T>(layer: CacheLayer, key: unknown, value: T): T {
    const data = serialize(value);
    this.sql('INSERT OR REPLACE INTO blocks VALUES (?,?,?,?)').run(layer, this.key(key), digest(data), data);
    return value;
  }
  memo<T>(layer: CacheLayer, key: unknown, compute: () => T): T {
    const saved = this.get<T>(layer, key);
    return saved === undefined ? this.put(layer, key, compute()) : saved;
  }
  async run<T>(layer: CacheLayer, key: unknown, compute: () => Promise<T>): Promise<T> {
    const saved = this.get<T>(layer, key);
    return saved === undefined ? this.put(layer, key, await compute()) : saved;
  }
  /** Publish a set of related shards atomically, without holding a lock across any await. */
  transaction<T>(fn: () => T): T {
    if (this.db.isTransaction) return fn();
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); this.db.exec('COMMIT'); return result; }
    catch (error) { if (this.db.isTransaction) this.db.exec('ROLLBACK'); throw error; }
  }
  count(input: string) {
    const row = this.sql('SELECT total FROM catalog WHERE input=?').get(input);
    return row ? Number(row.total) : undefined;
  }
  saveCard(input: string, card: SourceCard) {
    const { sources, ...normalized } = card;
    if (!sources) throw new Error('原件尚未索引');
    this.transaction(() => {
      if (this.count(input) !== undefined) return;
      this.put('extract', input, normalized);
      const insert = this.sql('INSERT INTO directory VALUES(?,?,?,?,?)');
      const store = (v: unknown) => {
        const data = serialize(v), sha = digest(data);
        this.sql("INSERT OR IGNORE INTO blocks VALUES('index',?,?,?)").run(sha, sha, data);
        return sha;
      };
      for (const [i, ref] of sources.entries()) {
        // V8 keeps undefined properties. Reserve the original slot without duplicating
        // the body so rehydration preserves the parser's key order, even for empty text.
        const meta = ref.text === undefined ? ref : { ...ref, text: undefined };
        insert.run(input, i, ref.id, store(meta), ref.text === undefined ? null : store(ref.text));
      }
      this.sql('INSERT INTO catalog VALUES(?,?)').run(input, sources.length);
    });
  }
  *sources(input: string, { id, offset = 0, limit, text = true }: { id?: string; offset?: number; limit?: number; text?: boolean } = {}): Generator<IndexedSource> {
    const query = "SELECT m.data,m.sha" + (text ? ",b.data AS body,b.sha AS signature" : "") +
      " FROM directory d JOIN blocks m ON m.layer='index' AND m.id=d.meta" +
      (text ? " LEFT JOIN blocks b ON b.layer='index' AND b.id=d.body" : "") +
      " WHERE d.input=? AND d.ordinal>=?" + (id ? " AND d.id=?" : "") + " ORDER BY d.ordinal" + (limit ? " LIMIT ?" : "");
    for (const row of this.sql(query).iterate(input, offset, ...(id ? [id] : []), ...(limit ? [limit] : []))) {
      const ref = unpack<IndexedSource>(row as CacheRow);
      if (row.body) ref.text = unpack<string>({ data: row.body as Uint8Array, sha: String(row.signature) });
      else if (!text) delete ref.text;
      yield ref;
    }
  }
  loadCard(input: string): SourceCard {
    const card = this.get<SourceCard>('extract', input);
    if (!card) throw new Error('原件缓存缺失 ' + input);
    card.sources = [...this.sources(input)];
    if (card.sources.length !== this.count(input)) throw new Error('来源索引不完整 ' + input);
    return card;
  }
}

