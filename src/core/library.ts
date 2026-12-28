/** Data that outlives any single story: preferences, themes, card-wide variables. */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { redact } from '../sandbox/diagnostics';
import { resolveLiveEvolution, type ResearchKind, type ResearchProvenance, type UsageLedger } from '../shared/evolution';
import type { Persona } from '../shared/persona';
import type { PromptPreset } from '../shared/prompts';
import { Aides } from './aides';
import { snapshotBeforeUpgrade, type DatabaseSnapshot, type UpgradeOptions } from './db';
import { Writers } from './writers';

export interface ResearchNote extends Partial<ResearchProvenance> {
  key: string; summary: string; sources: string[]; updated_at: number; savedAt: number; verified: boolean;
}
export interface ResearchScope { version?: string; storyId?: string; chain?: readonly number[] }
export interface StoredTheme { id: string; name: string; updated_at: number; data: Record<string, unknown> }

/** A picture, font or sound the player brought in for a theme or a portrait. */
export interface AssetRecord { id: string; owner: string; name: string; mime: string; size: number }
export const ASSET_BYTES = 30_000_000;

const RESEARCH = `CREATE TABLE IF NOT EXISTS research (
  pack_id TEXT NOT NULL, key TEXT NOT NULL, summary TEXT NOT NULL, sources TEXT NOT NULL DEFAULT '[]', updated_at INTEGER NOT NULL,
  kind TEXT NOT NULL DEFAULT '', version TEXT NOT NULL DEFAULT '', checked_at INTEGER, conflicts TEXT NOT NULL DEFAULT '[]',
  story_id TEXT NOT NULL DEFAULT '', born_turn INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (pack_id, key, kind, version, story_id, born_turn))`;

const ledgerColumns = {
  category: 'TEXT', reusable: 'INTEGER', merged: 'INTEGER', local: 'INTEGER', root_job_id: 'TEXT',
  attempt_id: 'TEXT', revision_id: 'TEXT', op_id: 'TEXT', bytes: 'INTEGER',
};
/** No request bodies, headers, raw responses or credentials belong to a usage entry. */
const USAGE = `CREATE TABLE IF NOT EXISTS api_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT, story_id TEXT, turn_id INTEGER, request_id TEXT,
  service TEXT NOT NULL, model TEXT NOT NULL, at INTEGER NOT NULL, ms INTEGER NOT NULL, ok INTEGER NOT NULL,
  estimated_tokens INTEGER, input_tokens INTEGER, output_tokens INTEGER, total_tokens INTEGER,
  cost REAL, currency TEXT, error TEXT, ${Object.entries(ledgerColumns).map(([key, type]) => key + ' ' + type).join(', ')});
  CREATE INDEX IF NOT EXISTS idx_usage_story ON api_usage(story_id, turn_id, at);`;

export class LibraryDB {
  readonly db: DatabaseSync;
  readonly writers: Writers;
  readonly aides: Aides;
  readonly upgradeSnapshot?: DatabaseSnapshot;
  constructor(dataDir: string, options: UpgradeOptions = {}) {
    mkdirSync(dataDir, { recursive: true });
    const file = path.join(dataDir, 'library.db');
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA busy_timeout = 6000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; BEGIN IMMEDIATE');
    try {
      const columns = this.db.prepare('PRAGMA table_info(research)').all();
      const usage = this.db.prepare('PRAGMA table_info(api_usage)').all();
      const missing = Object.entries(ledgerColumns).filter(([name]) => usage.length && !usage.some(col => col.name === name));
      if (missing.length || columns.length && !columns.some(column => column.name === 'kind')) {
        this.upgradeSnapshot = snapshotBeforeUpgrade(file, options);
      }
      for (const [name, type] of missing) this.db.exec(`ALTER TABLE api_usage ADD COLUMN ${name} ${type}`);
      if (columns.length && !columns.some((column) => column.name === 'kind')) {
        // Widen the key so a session fact or adaptation cannot overwrite a public source.
        this.db.exec(`ALTER TABLE research RENAME TO research_legacy;
          ${RESEARCH};
          INSERT INTO research (pack_id, key, summary, sources, updated_at)
            SELECT pack_id, key, summary, sources, updated_at FROM research_legacy;
          DROP TABLE research_legacy;`);
      }
      this.db.exec(`
      CREATE TABLE IF NOT EXISTS prefs (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS themes (id TEXT PRIMARY KEY, name TEXT NOT NULL, data TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS assets (id TEXT PRIMARY KEY, owner TEXT NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL, data BLOB NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS prompts (id TEXT PRIMARY KEY, name TEXT NOT NULL, data TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS personas (id TEXT PRIMARY KEY, name TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS globals (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      ${RESEARCH};
      ${USAGE}
      CREATE TABLE IF NOT EXISTS tokens (token TEXT PRIMARY KEY, session_id TEXT NOT NULL, created_at INTEGER NOT NULL);
      COMMIT;`);
    } catch (error) {
      this.db.exec('ROLLBACK');
      this.db.close();
      throw error;
    }
    this.writers = new Writers(this.db);
    this.aides = new Aides(this.db);
    // Before there was a shelf of people, one name and one description were kept as settings.
    if (!this.pref('moved.personas')) {
      const [name, text] = [this.pref<string>('player.name'), this.pref<string>('ui.persona')];
      if (name && !this.personas().length) { this.savePersona({ id: 'me-first', name, note: '', text: text ?? '', face: '' }); this.setPref('persona.default', 'me-first'); }
      this.setPref('ui.persona', null);
      this.setPref('moved.personas', true);
    }
  }

  pref<T = unknown>(key: string): T | undefined {
    const row = this.db.prepare('SELECT value FROM prefs WHERE key = ?').get(key) as { value: string } | undefined;
    if (!row) return undefined;
    try { return JSON.parse(row.value) as T; } catch { return undefined; }
  }

  setPref(key: string, value: unknown): void {
    if (value === undefined || value === null) this.db.prepare('DELETE FROM prefs WHERE key = ?').run(key);
    else this.db.prepare('INSERT OR REPLACE INTO prefs (key, value, updated_at) VALUES (?, ?, ?)').run(key, JSON.stringify(value), Date.now());
  }

  liveEvolution(storySetting?: unknown) {
    return resolveLiveEvolution(this.pref('liveEvolution'), storySetting);
  }
  setLiveEvolution(global: boolean) {
    if (typeof global !== 'boolean') throw new Error('书库实验开关需要布尔值');
    this.setPref('liveEvolution', global);
    return this.liveEvolution();
  }
  /** Include actual values: an off/on transition may occur within one timestamp tick. */
  libraryStamp(view: unknown = this.prefs()): string {
    return createHash('sha256').update(JSON.stringify([this.liveEvolution(), view])).digest('hex');
  }

  prefs(prefix = ''): Record<string, unknown> {
    const rows = this.db.prepare('SELECT key, value FROM prefs WHERE substr(key, 1, ?) = ? ORDER BY key').all(prefix.length, prefix) as { key: string; value: string }[];
    return Object.fromEntries(rows.map((row) => { try { return [row.key, JSON.parse(row.value)]; } catch { return [row.key, row.value]; } }));
  }

  themes(): StoredTheme[] {
    return (this.db.prepare('SELECT * FROM themes ORDER BY updated_at DESC').all() as Record<string, any>[]).map((row) => ({ id: row.id, name: row.name, updated_at: Number(row.updated_at), data: JSON.parse(row.data) }));
  }

  saveTheme(id: string, name: string, data: Record<string, unknown>): void {
    this.db.prepare('INSERT OR REPLACE INTO themes (id, name, data, updated_at) VALUES (?, ?, ?, ?)').run(id, name, JSON.stringify(data), Date.now());
  }

  deleteTheme(id: string): boolean { this.db.prepare('DELETE FROM assets WHERE owner = ?').run(`theme:${id}`); return Number(this.db.prepare('DELETE FROM themes WHERE id = ?').run(id).changes) > 0; }

  assets(): AssetRecord[] { return (this.db.prepare('SELECT id, owner, name, mime, length(data) AS size FROM assets ORDER BY created_at, id').all() as Record<string, any>[]).map((row) => ({ id: row.id, owner: row.owner, name: row.name, mime: row.mime, size: Number(row.size) })); }
  addAsset(asset: Omit<AssetRecord, 'size'>, data: Uint8Array): void { this.db.prepare('INSERT OR REPLACE INTO assets (id, owner, name, mime, data, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(asset.id, asset.owner, asset.name, asset.mime, data, Date.now()); }
  asset(id: string, offset: number, limit: number): { data: Buffer; size: number; mime: string } | null { const row = this.db.prepare('SELECT substr(data, ?, ?) AS part, length(data) AS size, mime FROM assets WHERE id = ?').get(offset + 1, limit, id) as Record<string, any> | undefined; return row ? { data: Buffer.from(row.part as Uint8Array), size: Number(row.size), mime: row.mime } : null; }
  deleteAsset(id: string): void { this.db.prepare('DELETE FROM assets WHERE id = ?').run(id); }

  // -- The player's standing instructions --------------------------------------------------------

  prompts(): PromptPreset[] { return (this.db.prepare('SELECT * FROM prompts ORDER BY updated_at DESC').all() as Record<string, any>[]).map((row) => ({ ...(JSON.parse(row.data) as PromptPreset), id: row.id, name: row.name })); }
  prompt(id: string): PromptPreset | null { const row = this.db.prepare('SELECT * FROM prompts WHERE id = ?').get(id) as Record<string, any> | undefined; return row ? { ...(JSON.parse(row.data) as PromptPreset), id: row.id, name: row.name } : null; }
  savePrompt(preset: PromptPreset): void { this.db.prepare('INSERT OR REPLACE INTO prompts (id, name, data, updated_at) VALUES (?, ?, ?, ?)').run(preset.id, preset.name, JSON.stringify({ note: preset.note, blocks: preset.blocks, ...(preset.regexes?.length ? { regexes: preset.regexes } : {}) }), Date.now()); }
  deletePrompt(id: string): void { this.db.prepare('DELETE FROM prompts WHERE id = ?').run(id); if (this.pref('prompt.active') === id) this.setPref('prompt.active', null); }

  // -- Who the player plays as --------------------------------------------------------------------

  personas(): Persona[] { return (this.db.prepare('SELECT * FROM personas ORDER BY created_at, id').all() as Record<string, any>[]).map((row) => ({ ...(JSON.parse(row.data) as Persona), id: row.id, name: row.name })); }
  persona(id: string): Persona | null { const row = this.db.prepare('SELECT * FROM personas WHERE id = ?').get(id) as Record<string, any> | undefined; return row ? { ...(JSON.parse(row.data) as Persona), id: row.id, name: row.name } : null; }
  savePersona({ id, name, note, text, face }: Persona): void {
    const old = this.persona(id);
    this.db.prepare('INSERT INTO personas (id, name, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, data = excluded.data, updated_at = excluded.updated_at').run(id, name, JSON.stringify({ note, text, face }), Date.now(), Date.now());
    if (old?.face && old.face !== face) this.deleteAsset(old.face);
  }
  deletePersona(id: string): void { const old = this.persona(id); this.db.prepare('DELETE FROM personas WHERE id = ?').run(id); if (old?.face) this.deleteAsset(old.face); for (const [key, value] of Object.entries(this.prefs('persona.'))) if (value === id) this.setPref(key, null); }
  /** The one a new story of this card starts with, unless another is picked. */
  usualPersona(packId = ''): Persona | null { for (const key of [`persona.card:${packId}`, 'persona.default']) { const found = this.persona(this.pref<string>(key) ?? ''); if (found) return found; } return null; }

  // -- Research: public sources, card adaptations and branch-local facts -------------------------

  research(packId: string, scope: ResearchScope = {}): ResearchNote[] {
    const chain = new Set(scope.chain);
    if (scope.storyId && scope.chain) chain.add(0);
    const rows = this.db.prepare(`SELECT * FROM research WHERE pack_id = ? AND (kind != 'session' OR story_id = ?)
      AND (version = '' OR ? IS NULL OR version = ?) ORDER BY updated_at DESC, rowid DESC`)
      .all(packId, scope.storyId ?? '', scope.version ?? null, scope.version ?? null);
    return rows.filter(row => row.kind !== 'session' || (scope.storyId && chain.has(Number(row.born_turn)))).map(row => {
      const sources = JSON.parse(String(row.sources)) as string[];
      const savedAt = Number(row.updated_at);
      const verified = Boolean(row.kind && sources.some(s => s.trim()) && row.checked_at != null);
      return {
        key: String(row.key), summary: String(row.summary), sources, updated_at: savedAt, savedAt, verified,
        ...(row.kind ? { kind: row.kind as ResearchKind } : {}), version: String(row.version), conflicts: JSON.parse(String(row.conflicts)),
        ...(verified ? { checkedAt: Number(row.checked_at) } : {}),
        ...(row.kind === 'session' ? { storyId: String(row.story_id), bornTurn: Number(row.born_turn) } : {}),
      };
    });
  }

  saveResearch(packId: string, key: string, summary: string, sources: string[], provenance: Partial<ResearchProvenance> = {}): void {
    const local = provenance.kind === 'session';
    if (provenance.kind != null && !['session','public','adaptation'].includes(provenance.kind)) throw new Error('考据来源类别无效');
    if (local && (!provenance.storyId?.trim() || !Number.isSafeInteger(provenance.bornTurn) || provenance.bornTurn! < 0)) throw new Error('本局考据缺少故事编号或生效幕');
    if (provenance.checkedAt != null && !Number.isFinite(provenance.checkedAt)) throw new Error('核实时间无效');
    const references = [...new Set(sources.map(s => s.trim()).filter(Boolean))];
    const checkedAt = provenance.kind && references.length ? provenance.checkedAt : undefined;
    this.db.prepare(`INSERT OR REPLACE INTO research
      (pack_id, key, summary, sources, updated_at, kind, version, checked_at, conflicts, story_id, born_turn)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(packId, key, summary, JSON.stringify(references), Date.now(),
      provenance.kind ?? '', provenance.version ?? '', checkedAt ?? null, JSON.stringify(provenance.conflicts ?? []),
      local ? provenance.storyId! : '', local ? provenance.bornTurn! : 0);
  }

  deleteResearch(packId: string, key: string, provenance: Partial<ResearchProvenance> = {}): void {
    this.db.prepare('DELETE FROM research WHERE pack_id = ? AND key = ? AND kind = ? AND version = ? AND story_id = ? AND born_turn = ?')
      .run(packId, key, provenance.kind ?? '', provenance.version ?? '', provenance.storyId ?? '', provenance.bornTurn ?? 0);
  }

  // -- Service measurements. NULL means unreported, including for a successful request. -----------

  recordUsage(entry: UsageLedger, secrets: readonly string[] = []): void {
    const clean = (value: string) => redact(secrets.reduce((text, secret) => secret ? text.replaceAll(secret, '***') : text, value));
    const label = (value?: string) => value == null ? null : clean(value);
    const flag = (value?: boolean) => value == null ? null : Number(value);
    this.db.prepare(`INSERT INTO api_usage
      (story_id, turn_id, request_id, service, model, at, ms, ok, estimated_tokens, input_tokens, output_tokens, total_tokens, cost, currency, error,
       category,reusable,merged,local,root_job_id,attempt_id,revision_id,op_id,bytes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      entry.storyId == null ? null : clean(entry.storyId), entry.turn ?? null, entry.requestId == null ? null : clean(entry.requestId),
      clean(entry.service), clean(entry.model), entry.at, entry.ms, Number(entry.ok),
      entry.estimatedTokens ?? null, entry.inputTokens ?? null, entry.outputTokens ?? null, entry.totalTokens ?? null,
      entry.cost ?? null, label(entry.currency), label(entry.error), label(entry.category), flag(entry.reusable), flag(entry.merged),
      flag(entry.local), label(entry.rootJobId), label(entry.attemptId), label(entry.revisionId), label(entry.opId), entry.bytes ?? null);
  }

  usage(storyId?: string, turn?: number): UsageLedger[] {
    const where = storyId === undefined ? '' : ' WHERE story_id = ?' + (turn === undefined ? '' : ' AND turn_id = ?');
    const rows = this.db.prepare(`SELECT * FROM api_usage${where} ORDER BY at, id`)
      .all(...(storyId === undefined ? [] : turn === undefined ? [storyId] : [storyId, turn]));
    return rows.map((row) => ({
      service: row.service as UsageLedger['service'], model: String(row.model), at: Number(row.at), ms: Number(row.ms), ok: Boolean(row.ok),
      ...(row.category == null ? {} : { category: row.category as UsageLedger['category'] }),
      ...(row.reusable == null ? {} : { reusable: Boolean(row.reusable) }),
      ...(row.merged == null ? {} : { merged: Boolean(row.merged) }),
      ...(row.local == null ? {} : { local: Boolean(row.local) }),
      ...(row.bytes == null ? {} : { bytes: Number(row.bytes) }),
      ...(row.root_job_id == null ? {} : { rootJobId: String(row.root_job_id) }),
      ...(row.attempt_id == null ? {} : { attemptId: String(row.attempt_id) }),
      ...(row.revision_id == null ? {} : { revisionId: String(row.revision_id) }),
      ...(row.op_id == null ? {} : { opId: String(row.op_id) }),
      ...(row.story_id == null ? {} : { storyId: String(row.story_id) }),
      ...(row.turn_id == null ? {} : { turn: Number(row.turn_id) }),
      ...(row.request_id == null ? {} : { requestId: String(row.request_id) }),
      ...(row.estimated_tokens == null ? {} : { estimatedTokens: Number(row.estimated_tokens) }),
      ...(row.input_tokens == null ? {} : { inputTokens: Number(row.input_tokens) }),
      ...(row.output_tokens == null ? {} : { outputTokens: Number(row.output_tokens) }),
      ...(row.total_tokens == null ? {} : { totalTokens: Number(row.total_tokens) }),
      ...(row.cost == null ? {} : { cost: Number(row.cost) }),
      ...(row.currency == null ? {} : { currency: String(row.currency) }),
      ...(row.error == null ? {} : { error: String(row.error) }),
    }));
  }

  // -- Turn tokens: which story a token belongs to, whatever the player has open right now ---------

  bindToken(token: string, sessionId: string): void {
    this.db.prepare('INSERT OR REPLACE INTO tokens (token, session_id, created_at) VALUES (?, ?, ?)').run(token, sessionId, Date.now());
  }

  sessionOf(token: string): string | null { return ((this.db.prepare('SELECT session_id FROM tokens WHERE token = ?').get(token) as { session_id: string } | undefined)?.session_id) ?? null; }

  globals(): Record<string, any> {
    return Object.fromEntries((this.db.prepare('SELECT key, value FROM globals').all() as { key: string; value: string }[]).map((row) => [row.key, JSON.parse(row.value)]));
  }

  setGlobals(next: Record<string, unknown>): void {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('DELETE FROM globals').run();
      const insert = this.db.prepare('INSERT INTO globals (key, value) VALUES (?, ?)');
      for (const [key, value] of Object.entries(next)) if (value !== undefined) insert.run(key, JSON.stringify(value));
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  close(): void { try { this.db.close(); } catch { /* already closed */ } }
}
