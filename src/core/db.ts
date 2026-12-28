/** One SQLite file per story. Turns form a tree; everything else hangs off the turn it was born in. */
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, statSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

export type Row = Record<string, any>;

export interface SessionMeta {
  session_id: string; title: string; pack_id: string; pack_version: string;
  head_turn: number; epoch: number; rev: number; est_tokens: number; last_ctx_token: string;
  cfg: Record<string, any>; created_at: number; updated_at: number;
}
export const UNTITLED = '未命名的一卷';
/** Older versions put the file's own number where the title goes; that is not a name. */
export const unnamed = (meta: Pick<SessionMeta, 'session_id' | 'title'>): boolean => !meta.title || meta.title === meta.session_id;
export const titleOf = (meta: Pick<SessionMeta, 'session_id' | 'title'>): string => (unnamed(meta) ? UNTITLED : meta.title);

export const SCHEMA_VERSION = 5;

export interface DatabaseSnapshot { file: string; bytes: number; schemaVersion: number; at: number }
export interface UpgradeOptions {
  /** Synchronous. Throw to leave the original schema in place. */
  beforeUpgrade?: (snapshot: DatabaseSnapshot) => void;
  backupDir?: string;
}

/** SQLite reads a consistent view including committed WAL frames. Never overwrite another backup. */
function snapshot(db: DatabaseSync, destination: string): DatabaseSnapshot {
  const file = path.resolve(destination);
  mkdirSync(path.dirname(file), { recursive: true });
  closeSync(openSync(file, 'wx'));
  try {
    db.prepare('VACUUM INTO ?').run(file);
    const copy = new DatabaseSync(file, { readOnly: true });
    try {
      const checks = copy.prepare('PRAGMA quick_check').all();
      if (checks.length !== 1 || checks[0]?.quick_check !== 'ok') throw new Error(`快照校验失败：${checks.map((row) => row.quick_check).join('、')}`);
      return { file, bytes: statSync(file).size, schemaVersion: Number(copy.prepare('PRAGMA user_version').get()!.user_version), at: Date.now() };
    } finally { copy.close(); }
  } catch (error) {
    unlinkSync(file);
    throw error;
  }
}

/** Called under BEGIN IMMEDIATE. VACUUM needs a separate reader outside the write transaction. */
export function snapshotBeforeUpgrade(file: string, options: UpgradeOptions = {}): DatabaseSnapshot {
  const dir = options.backupDir ?? path.join(path.dirname(file), '.backups');
  const reader = new DatabaseSync(file, { readOnly: true });
  let saved: DatabaseSnapshot;
  try { saved = snapshot(reader, path.join(dir, `${path.basename(file)}.${Date.now()}-${randomUUID()}.db`)); }
  finally { reader.close(); }
  options.beforeUpgrade?.(saved);
  return saved;
}

const TABLES = `
CREATE TABLE IF NOT EXISTS meta (id INTEGER PRIMARY KEY CHECK (id = 1), session_id TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', pack_id TEXT NOT NULL DEFAULT '', pack_version TEXT NOT NULL DEFAULT '',
  head_turn INTEGER NOT NULL DEFAULT 0, epoch INTEGER NOT NULL DEFAULT 1, rev INTEGER NOT NULL DEFAULT 1, est_tokens INTEGER NOT NULL DEFAULT 0, last_ctx_token TEXT NOT NULL DEFAULT '', cfg TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS turns (id INTEGER PRIMARY KEY AUTOINCREMENT, turn_token TEXT UNIQUE, parent_id INTEGER, depth INTEGER NOT NULL DEFAULT 0, swipe INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'committed', action TEXT NOT NULL DEFAULT '', director TEXT,
  blocks TEXT NOT NULL DEFAULT '[]', state TEXT NOT NULL DEFAULT '{}', state_diff TEXT NOT NULL DEFAULT '[]', choices TEXT NOT NULL DEFAULT '[]', recalled_ids TEXT NOT NULL DEFAULT '[]', story_time TEXT NOT NULL DEFAULT '', scene TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL DEFAULT 0,
  prose TEXT NOT NULL DEFAULT '', extra TEXT NOT NULL DEFAULT '', info TEXT NOT NULL DEFAULT '{}');
CREATE INDEX IF NOT EXISTS idx_turns_parent ON turns(parent_id);
CREATE TABLE IF NOT EXISTS staged_actions (turn_token TEXT PRIMARY KEY, epoch INTEGER NOT NULL, base_turn INTEGER NOT NULL, base_rev INTEGER NOT NULL DEFAULT 0, action TEXT NOT NULL, director TEXT, ruling TEXT, idem TEXT, status TEXT NOT NULL DEFAULT 'staged', created_at INTEGER NOT NULL, draft TEXT NOT NULL DEFAULT '{}');
CREATE TABLE IF NOT EXISTS relay_tickets (ticket TEXT PRIMARY KEY, from_epoch INTEGER NOT NULL, base_turn INTEGER NOT NULL, reason TEXT, used INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS entities (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL DEFAULT '人物', name TEXT NOT NULL, lore_id TEXT, born_turn INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS idx_entities_name ON entities(name);
CREATE TABLE IF NOT EXISTS aliases (id INTEGER PRIMARY KEY AUTOINCREMENT, entity_id INTEGER NOT NULL, alias TEXT NOT NULL, guard TEXT, born_turn INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS idx_aliases_alias ON aliases(alias);
CREATE INDEX IF NOT EXISTS idx_aliases_ent ON aliases(entity_id);
CREATE TABLE IF NOT EXISTS edges (id INTEGER PRIMARY KEY AUTOINCREMENT, src INTEGER NOT NULL, rel TEXT NOT NULL, dst INTEGER NOT NULL, weight REAL NOT NULL DEFAULT 0.6, vis TEXT NOT NULL DEFAULT 'open', supersedes INTEGER, born_turn INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '');
CREATE INDEX IF NOT EXISTS idx_edges_src ON edges(src);
CREATE INDEX IF NOT EXISTS idx_edges_dst ON edges(dst);
CREATE TABLE IF NOT EXISTS mem (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, text TEXT NOT NULL, cues TEXT NOT NULL DEFAULT '', salience INTEGER NOT NULL DEFAULT 3, status TEXT NOT NULL DEFAULT 'active', span_from INTEGER, span_to INTEGER, vis TEXT NOT NULL DEFAULT 'open', src TEXT NOT NULL DEFAULT 'model', supersedes INTEGER, born_turn INTEGER NOT NULL DEFAULT 0,
  quote TEXT NOT NULL DEFAULT '', place TEXT NOT NULL DEFAULT '', story_time TEXT NOT NULL DEFAULT '', parts TEXT NOT NULL DEFAULT '[]');
CREATE INDEX IF NOT EXISTS idx_mem_born ON mem(born_turn);
CREATE INDEX IF NOT EXISTS idx_mem_supersedes ON mem(supersedes);
CREATE TABLE IF NOT EXISTS mem_ent (mem_id INTEGER NOT NULL, entity_id INTEGER NOT NULL, PRIMARY KEY (mem_id, entity_id));
CREATE INDEX IF NOT EXISTS idx_mem_ent_entity ON mem_ent(entity_id);
CREATE TABLE IF NOT EXISTS knows (id INTEGER PRIMARY KEY AUTOINCREMENT, mem_id INTEGER NOT NULL, entity_id INTEGER NOT NULL, mode TEXT NOT NULL DEFAULT 'knows', born_turn INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS idx_knows_mem ON knows(mem_id);
CREATE TABLE IF NOT EXISTS overrides (id INTEGER PRIMARY KEY AUTOINCREMENT, target TEXT NOT NULL, op TEXT NOT NULL, payload TEXT, born_turn INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS idx_overrides_target ON overrides(target);
CREATE TABLE IF NOT EXISTS docs_sent (epoch INTEGER NOT NULL, doc_id TEXT NOT NULL, hash TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1, depth INTEGER NOT NULL DEFAULT 0, body TEXT NOT NULL DEFAULT '', PRIMARY KEY (epoch, doc_id));
CREATE TABLE IF NOT EXISTS sealed_notes (id INTEGER PRIMARY KEY AUTOINCREMENT, turn_id INTEGER NOT NULL, chapter TEXT NOT NULL DEFAULT '', author TEXT NOT NULL, attitude_line TEXT NOT NULL, secret_body TEXT NOT NULL, unsealed INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS research_cache (entity_key TEXT PRIMARY KEY, domain TEXT NOT NULL DEFAULT '', summary TEXT NOT NULL, sources TEXT NOT NULL DEFAULT '[]', updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS import_raw (line_no INTEGER PRIMARY KEY, line TEXT NOT NULL, turn_id INTEGER, note TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS prefs (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS lore_edits (id INTEGER PRIMARY KEY AUTOINCREMENT, uid INTEGER NOT NULL, patch TEXT NOT NULL, src TEXT NOT NULL DEFAULT 'user', born_turn INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_lore_edits_uid ON lore_edits(uid);
CREATE TABLE IF NOT EXISTS tasks (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, program TEXT NOT NULL, phase TEXT NOT NULL, turn_id INTEGER NOT NULL, title TEXT NOT NULL DEFAULT '', prompts TEXT NOT NULL, schema TEXT, input TEXT NOT NULL DEFAULT '{}', status TEXT NOT NULL DEFAULT 'open', answer TEXT, created_at INTEGER NOT NULL,
  story_id TEXT NOT NULL DEFAULT '', base_turn INTEGER NOT NULL DEFAULT 0, target_branch INTEGER NOT NULL DEFAULT 0, revision_id TEXT NOT NULL DEFAULT '', deps TEXT NOT NULL DEFAULT '{"reads":[],"writes":[]}', perspective TEXT NOT NULL DEFAULT '', progress TEXT, cancelled INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS idx_tasks_branch ON tasks(story_id, target_branch, status, cancelled);
CREATE TABLE IF NOT EXISTS mechanism_revisions (
  id TEXT PRIMARY KEY, mechanism_id TEXT NOT NULL, parent_revision TEXT, story_id TEXT NOT NULL, base_turn INTEGER NOT NULL, base_pack_version TEXT NOT NULL,
  sources TEXT NOT NULL DEFAULT '[]', deps TEXT NOT NULL DEFAULT '{"reads":[],"writes":[]}', input TEXT NOT NULL, artifact TEXT NOT NULL, mappings TEXT NOT NULL DEFAULT '[]',
  report TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'compiled', created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_revisions_mechanism ON mechanism_revisions(mechanism_id, created_at);
CREATE TABLE IF NOT EXISTS revision_activations (
  story_id TEXT NOT NULL, born_turn INTEGER NOT NULL, seq INTEGER NOT NULL, revision_id TEXT NOT NULL REFERENCES mechanism_revisions(id),
  base_pack_version TEXT NOT NULL, PRIMARY KEY (born_turn, seq), UNIQUE (born_turn, revision_id));
CREATE TABLE IF NOT EXISTS turn_ops (
  turn_token TEXT NOT NULL, op_id TEXT NOT NULL, story_id TEXT NOT NULL, base_turn INTEGER NOT NULL, born_turn INTEGER, seq INTEGER NOT NULL DEFAULT 0, kind TEXT NOT NULL,
  deps TEXT NOT NULL DEFAULT '{"reads":[],"writes":[]}', input TEXT NOT NULL, at INTEGER NOT NULL, random TEXT NOT NULL DEFAULT '[]', changes TEXT NOT NULL DEFAULT '[]',
  receipt TEXT, status TEXT NOT NULL DEFAULT 'pending', PRIMARY KEY (turn_token, op_id));
CREATE INDEX IF NOT EXISTS idx_ops_turn ON turn_ops(born_turn, seq);
CREATE TABLE IF NOT EXISTS world_schedules (
  id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, born_turn INTEGER NOT NULL, due REAL NOT NULL, event TEXT NOT NULL DEFAULT '', action TEXT NOT NULL DEFAULT '',
  params TEXT NOT NULL DEFAULT '{}', perspective TEXT NOT NULL DEFAULT '', revision_id TEXT NOT NULL DEFAULT '', deps TEXT NOT NULL DEFAULT '{"reads":[],"writes":[]}',
  status TEXT NOT NULL DEFAULT 'pending', payload TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_schedules_branch ON world_schedules(born_turn, due, id);
CREATE INDEX IF NOT EXISTS idx_schedules_key ON world_schedules(key, born_turn);
CREATE TABLE IF NOT EXISTS character_beliefs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, born_turn INTEGER NOT NULL, character TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT '', mem_id INTEGER, supersedes INTEGER, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_beliefs_pov ON character_beliefs(character, born_turn, id);
CREATE INDEX IF NOT EXISTS idx_beliefs_born ON character_beliefs(born_turn);
CREATE TABLE IF NOT EXISTS mem_embeddings (
  mem_id INTEGER NOT NULL REFERENCES mem(id) ON DELETE CASCADE, content_hash TEXT NOT NULL, model TEXT NOT NULL, model_version TEXT NOT NULL DEFAULT '',
  vector TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (mem_id, content_hash, model, model_version));
CREATE INDEX IF NOT EXISTS idx_embeddings_content ON mem_embeddings(content_hash, model, model_version);
CREATE TABLE IF NOT EXISTS proposals (id INTEGER PRIMARY KEY AUTOINCREMENT, mem_id INTEGER NOT NULL, payload TEXT NOT NULL, turn_id INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS vectors (mem_id INTEGER PRIMARY KEY, v TEXT NOT NULL);
CREATE VIRTUAL TABLE IF NOT EXISTS mem_index USING fts5(tags, gist, quote, body, content='', contentless_delete=1, tokenize="unicode61 remove_diacritics 0 tokenchars '''.-’'");
CREATE VIRTUAL TABLE IF NOT EXISTS passage_index USING fts5(body, content='', contentless_delete=1, tokenize="unicode61 remove_diacritics 0 tokenchars '''.-’'");
CREATE TABLE IF NOT EXISTS passages (id INTEGER PRIMARY KEY AUTOINCREMENT, turn_id INTEGER NOT NULL, seq INTEGER NOT NULL, text TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_passages_turn ON passages(turn_id);
CREATE TABLE IF NOT EXISTS files (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, mime TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL, size INTEGER NOT NULL DEFAULT 0, path TEXT NOT NULL DEFAULT '', preview TEXT NOT NULL DEFAULT '', url TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', giver TEXT NOT NULL DEFAULT '', token TEXT NOT NULL DEFAULT '', turn_id INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_files_turn ON files(turn_id);
CREATE INDEX IF NOT EXISTS idx_files_token ON files(token);
`;

// Additive v5 layout. Older v5 snapshots used the task input envelope for these fields.
const BINDINGS = [
  ['tasks','due','REAL'], ['tasks','snapshot_id','TEXT'], ['tasks','effective','TEXT'],
  ['tasks','invocation','TEXT'], ['tasks','result_schema','TEXT'], ['tasks','superseded_by','INTEGER'],
  ['turn_ops','pack','TEXT'], ['turn_ops','trigger','TEXT'], ['turn_ops','mechanism_id','TEXT'],
  ['mechanism_revisions','base_pack_id','TEXT'], ['mechanism_revisions','review_version','TEXT'],
  ['revision_activations','base_pack_id','TEXT'], ['revision_activations','review_version','TEXT'],
] as const;

/** Columns added since the first public layout; older files are upgraded in place when opened. */
const ADDED: [string, string, string][] = [
  ['tasks', 'story_id', "TEXT NOT NULL DEFAULT ''"], ['tasks', 'base_turn', 'INTEGER NOT NULL DEFAULT 0'], ['tasks', 'target_branch', 'INTEGER NOT NULL DEFAULT 0'],
  ['tasks', 'revision_id', "TEXT NOT NULL DEFAULT ''"], ['tasks', 'deps', `TEXT NOT NULL DEFAULT '{"reads":[],"writes":[]}'`], ['tasks', 'perspective', "TEXT NOT NULL DEFAULT ''"],
  ['tasks', 'progress', 'TEXT'], ['tasks', 'cancelled', 'INTEGER NOT NULL DEFAULT 0'], ['tasks', 'updated_at', 'INTEGER NOT NULL DEFAULT 0'],
  ['meta', 'pack_version', "TEXT NOT NULL DEFAULT ''"], ['meta', 'last_ctx_token', "TEXT NOT NULL DEFAULT ''"], ['meta', 'created_at', 'INTEGER NOT NULL DEFAULT 0'],
  ['turns', 'turn_token', 'TEXT'], ['turns', 'prose', "TEXT NOT NULL DEFAULT ''"], ['turns', 'extra', "TEXT NOT NULL DEFAULT ''"], ['turns', 'info', "TEXT NOT NULL DEFAULT '{}'"],
  ['staged_actions', 'base_rev', 'INTEGER NOT NULL DEFAULT 0'], ['staged_actions', 'draft', "TEXT NOT NULL DEFAULT '{}'"],
  ['edges', 'note', "TEXT NOT NULL DEFAULT ''"], ['mem', 'quote', "TEXT NOT NULL DEFAULT ''"], ['mem', 'place', "TEXT NOT NULL DEFAULT ''"], ['mem', 'story_time', "TEXT NOT NULL DEFAULT ''"], ['mem', 'parts', "TEXT NOT NULL DEFAULT '[]'"],
  ['import_raw', 'note', "TEXT NOT NULL DEFAULT ''"], ['docs_sent', 'title', "TEXT NOT NULL DEFAULT ''"], ['docs_sent', 'active', 'INTEGER NOT NULL DEFAULT 1'], ['docs_sent', 'depth', 'INTEGER NOT NULL DEFAULT 0'], ['docs_sent', 'body', "TEXT NOT NULL DEFAULT ''"],
];

export class SessionDB {
  readonly db: DatabaseSync;
  /** True when the file came from an older layout and derived indexes must be rebuilt. */
  readonly upgraded: boolean;
  readonly upgradeSnapshot?: DatabaseSnapshot;
  private chainHead = -1;
  private depthOfTx = 0;

  constructor(readonly file: string, options: UpgradeOptions = {}) {
    mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    try {
      this.db.exec('PRAGMA busy_timeout = 6000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY; PRAGMA foreign_keys = ON;');
      const version = () => Number(this.one('PRAGMA user_version')!.user_version);
      const needsUpgrade = () => version() < SCHEMA_VERSION || version() === SCHEMA_VERSION &&
        BINDINGS.some(([table, column]) => !this.one('SELECT 1 FROM pragma_table_info(?) WHERE name=?', table, column));
      if (needsUpgrade()) {
        this.upgradeSnapshot = this.tx(() => {
          // Another process may have completed the migration while this one waited for the writer.
          if (!needsUpgrade()) return;
          const legacy = this.one("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'");
          const saved = legacy ? snapshotBeforeUpgrade(file, options) : undefined;
          if (legacy) for (const [table, column, type] of ADDED) this.addColumn(table, column, type);
          this.db.exec(TABLES);
          for (const [table, column, type] of BINDINGS) this.addColumn(table, column, type);
          if (legacy) {
            this.db.exec(`UPDATE turns SET info=json_set(COALESCE(NULLIF(info,''),'{}'),
              '$.basePackId',(SELECT pack_id FROM meta WHERE id=1),
              '$.basePackVersion',COALESCE(json_extract(NULLIF(info,''),'$.basePackVersion'),(SELECT pack_version FROM meta WHERE id=1)))
              WHERE json_extract(NULLIF(info,''),'$.basePackId') IS NULL;
              UPDATE staged_actions SET draft=json_set(COALESCE(NULLIF(draft,''),'{}'),
              '$.basePackId',COALESCE((SELECT json_extract(info,'$.basePackId') FROM turns WHERE id=base_turn),(SELECT pack_id FROM meta WHERE id=1)))
              WHERE json_extract(NULLIF(draft,''),'$.basePackId') IS NULL;
              UPDATE staged_actions SET draft=json_set(draft,'$.basePackVersion',
                COALESCE((SELECT json_extract(info,'$.basePackVersion') FROM turns WHERE id=base_turn),(SELECT pack_version FROM meta WHERE id=1)))
              WHERE json_extract(draft,'$.basePackVersion') IS NULL;
              UPDATE staged_actions SET draft=json_set(draft,'$.reviewVersion',json_extract(t.info,'$.reviewVersion'))
              FROM turns t WHERE t.id=base_turn AND json_extract(draft,'$.reviewVersion') IS NULL
                AND json_extract(t.info,'$.reviewVersion') IS NOT NULL
                AND json_extract(t.info,'$.basePackId')=json_extract(draft,'$.basePackId')
                AND json_extract(t.info,'$.basePackVersion')=json_extract(draft,'$.basePackVersion');
              UPDATE tasks SET due=COALESCE(due,json_extract(input,'$._taskBinding.due'),CASE WHEN phase='world' THEN json_extract(input,'$.due') END),
                snapshot_id=COALESCE(snapshot_id,json_extract(input,'$._taskBinding.snapshotId')),
                effective=COALESCE(effective,json_extract(input,'$._taskBinding.effective')),
                invocation=COALESCE(invocation,json_extract(input,'$._taskBinding.invocation'),json_extract(input,'$.invocation')),
                result_schema=COALESCE(result_schema,schema),superseded_by=COALESCE(superseded_by,json_extract(input,'$._taskBinding.supersededBy'))
              WHERE json_valid(input);
              UPDATE mechanism_revisions SET base_pack_id=COALESCE((SELECT json_extract(info,'$.basePackId') FROM turns WHERE id=base_turn),(SELECT pack_id FROM meta WHERE id=1))
              WHERE base_pack_id IS NULL;
              UPDATE revision_activations SET base_pack_id=(SELECT base_pack_id FROM mechanism_revisions WHERE id=revision_id)
              WHERE base_pack_id IS NULL;
              UPDATE mechanism_revisions SET review_version=json_extract(t.info,'$.reviewVersion')
              FROM turns t WHERE t.id=base_turn AND review_version IS NULL AND base_pack_version=json_extract(t.info,'$.basePackVersion')
                AND base_pack_id=json_extract(t.info,'$.basePackId');
              UPDATE revision_activations SET review_version=(SELECT review_version FROM mechanism_revisions WHERE id=revision_id)
              WHERE review_version IS NULL;`);
          }
          this.db.exec(`CREATE TRIGGER IF NOT EXISTS revision_binding AFTER INSERT ON mechanism_revisions
            BEGIN UPDATE mechanism_revisions SET
              base_pack_id=COALESCE(NEW.base_pack_id,(SELECT json_extract(info,'$.basePackId') FROM turns WHERE id=NEW.base_turn),(SELECT pack_id FROM meta WHERE id=1)),
              review_version=COALESCE(NEW.review_version,(SELECT json_extract(info,'$.reviewVersion') FROM turns WHERE id=NEW.base_turn AND json_extract(info,'$.basePackVersion')=NEW.base_pack_version))
              WHERE id=NEW.id; END;`);
          // The shelf may perform the migration and immediately close this story.
          // Retain only the local filename so a restored copy cannot link to the original.
          if (saved) this.setPref('engine:upgradeSnapshot', { ...saved, file: path.basename(saved.file) });
          if (legacy) this.db.exec(`UPDATE tasks SET story_id = COALESCE((SELECT session_id FROM meta WHERE id = 1), ''),
            base_turn = turn_id, target_branch = turn_id, updated_at = created_at WHERE story_id = ''`);
          this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
          return saved;
        });
      }
      // Only pre-v4 stories need the legacy prose conversion and FTS rebuild.
      this.upgraded = !!this.upgradeSnapshot && this.upgradeSnapshot.schemaVersion < 4;
      if (!this.upgradeSnapshot) {
        const entry = this.pref<DatabaseSnapshot>('engine:upgradeSnapshot');
        if (typeof entry?.file === 'string' && entry.file === path.basename(entry.file) && entry.file.startsWith(path.basename(file) + '.')) {
          const saved = path.resolve(options.backupDir ?? path.join(path.dirname(file), '.backups'), entry.file);
          if (existsSync(saved)) this.upgradeSnapshot = { ...entry, file: saved };
        }
      }
      this.db.exec('CREATE TEMP TABLE IF NOT EXISTS chain (id INTEGER PRIMARY KEY, depth INTEGER NOT NULL)');
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  /** Standalone database image. The story backup layer also copies attachments and pack resources. */
  snapshot(destination: string): DatabaseSnapshot { return snapshot(this.db, destination); }

  private addColumn(table: string, column: string, type: string): void {
    const columns = this.db.prepare(`PRAGMA table_info(${table})`).all() as Row[];
    if (columns.length && !columns.some((item) => item.name === column)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }

  // -- Queries --------------------------------------------------------------------------------

  all<T = Row>(sql: string, ...args: SQLInputValue[]): T[] { return this.db.prepare(sql).all(...args) as T[]; }
  one<T = Row>(sql: string, ...args: SQLInputValue[]): T | undefined { return this.db.prepare(sql).get(...args) as T | undefined; }
  run(sql: string, ...args: SQLInputValue[]): number { return Number(this.db.prepare(sql).run(...args).lastInsertRowid); }
  changes(sql: string, ...args: SQLInputValue[]): number { return Number(this.db.prepare(sql).run(...args).changes); }

  tx<T>(work: () => T): T {
    if (this.depthOfTx > 0) return work();
    this.db.exec('BEGIN IMMEDIATE');
    this.depthOfTx += 1;
    try {
      const value = work();
      this.db.exec('COMMIT');
      return value;
    } catch (error) {
      this.db.exec('ROLLBACK');
      this.chainHead = -1;
      throw error;
    } finally { this.depthOfTx -= 1; }
  }

  /** Something that may fail without taking the write around it along: only what it did itself is undone. */
  attempt<T>(work: () => T): T {
    if (!this.depthOfTx) return this.tx(work);
    this.db.exec('SAVEPOINT attempt');
    try {
      const value = work();
      this.db.exec('RELEASE attempt');
      return value;
    } catch (error) {
      this.db.exec('ROLLBACK TO attempt; RELEASE attempt');
      this.chainHead = -1;
      throw error;
    }
  }

  // -- Meta -----------------------------------------------------------------------------------

  create(meta: { session_id: string; title: string; pack_id: string; pack_version: string; cfg?: Record<string, unknown> }): void {
    const now = Date.now();
    this.run('INSERT INTO meta (id, session_id, title, pack_id, pack_version, cfg, created_at, updated_at) VALUES (1, ?, ?, ?, ?, ?, ?, ?)', meta.session_id, meta.title, meta.pack_id, meta.pack_version, JSON.stringify(meta.cfg ?? {}), now, now);
  }

  get initialized(): boolean { return Boolean(this.one('SELECT 1 FROM meta WHERE id = 1')); }

  meta(): SessionMeta {
    const row = this.one('SELECT * FROM meta WHERE id = 1');
    if (!row) throw new Error('存档没有初始化');
    return { ...row, cfg: JSON.parse(String(row.cfg || '{}')) } as SessionMeta;
  }

  set(patch: Partial<Omit<SessionMeta, 'session_id'>>): void {
    const entries = Object.entries(patch).filter(([, value]) => value !== undefined);
    if (!entries.length) return;
    this.run(`UPDATE meta SET ${entries.map(([key]) => `${key} = ?`).join(', ')}, updated_at = ? WHERE id = 1`, ...entries.map(([key, value]) => (key === 'cfg' ? JSON.stringify(value) : (value as SQLInputValue))), Date.now());
  }

  /** Marks the story as changed; every open panel notices by comparing revisions. */
  touch(tokens = 0): number {
    this.run('UPDATE meta SET rev = rev + 1, est_tokens = est_tokens + ?, updated_at = ? WHERE id = 1', tokens, Date.now());
    return Number(this.one('SELECT rev FROM meta WHERE id = 1')!.rev);
  }

  /** Counts what the writer has read or written where the story itself stayed as it was. */
  spend(tokens: number): void { this.run('UPDATE meta SET est_tokens = est_tokens + ? WHERE id = 1', tokens); }

  // -- Branch ---------------------------------------------------------------------------------

  /** Loads the ancestor chain of a turn into the temp table every branch-scoped query joins against. */
  useBranch(head: number): void {
    if (this.chainHead === head) return;
    this.db.exec('DELETE FROM chain; INSERT INTO chain (id, depth) VALUES (0, 0)');
    if (head > 0) {
      this.run(`INSERT OR IGNORE INTO chain (id, depth) WITH RECURSIVE up(id, parent_id, depth) AS (
        SELECT id, parent_id, depth FROM turns WHERE id = ? UNION ALL SELECT t.id, t.parent_id, t.depth FROM turns t JOIN up ON t.id = up.parent_id) SELECT id, depth FROM up`, head);
    }
    this.chainHead = head;
  }

  forgetBranch(): void { this.chainHead = -1; }

  /** Turn ids from the first to `head`. */
  chain(head: number): number[] {
    this.useBranch(head);
    return this.all<{ id: number }>('SELECT id FROM chain WHERE id > 0 ORDER BY depth, id').map((row) => Number(row.id));
  }

  // -- Session prefs --------------------------------------------------------------------------

  pref<T = unknown>(key: string): T | undefined {
    const row = this.one('SELECT value FROM prefs WHERE key = ?', key);
    if (!row) return undefined;
    try { return JSON.parse(String(row.value)) as T; } catch { return row.value as T; }
  }

  setPref(key: string, value: unknown): void {
    if (value === undefined || value === null) { this.run('DELETE FROM prefs WHERE key = ?', key); return; }
    this.run('INSERT OR REPLACE INTO prefs (key, value, updated_at) VALUES (?, ?, ?)', key, JSON.stringify(value), Date.now());
  }

  prefs(prefix = ''): Record<string, unknown> {
    return Object.fromEntries(this.all('SELECT key, value FROM prefs WHERE substr(key, 1, ?) = ? ORDER BY key', prefix.length, prefix).map((row) => { try { return [row.key, JSON.parse(row.value)]; } catch { return [row.key, row.value]; } }));
  }

  close(): void { try { this.db.close(); } catch { /* already closed */ } }
}
