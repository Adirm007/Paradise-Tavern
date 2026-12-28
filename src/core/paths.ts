// Single Source of Truth for Paradise Tavern (乐园书库) runtime data paths
// Priority: --data-dir CLI arg -> PARADISE_DATA_DIR env -> non-volatile PLUGIN_DATA env -> non-volatile locator.json -> ~/.paradise-tavern/data
// Antigravity clears ~/.gemini/antigravity/plugin_data/<plugin> on account switch / sign-out, so host plugin_data paths are never used as persistent storage.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const locatorDir = (): string => path.join(os.homedir(), '.paradise-tavern');
export const locatorFile = (): string => path.join(locatorDir(), 'locator.json');
export const defaultDataDir = (): string => path.join(locatorDir(), 'data');
export const legacyPluginDataDir = (): string => path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'paradise-tavern');

export const LOCATOR_DIR = locatorDir();
export const LOCATOR_FILE = locatorFile();
export const DEFAULT_DATA_DIR = defaultDataDir();

const MIGRATION_MARKER = '.migrated-from-plugin-data.json';

export interface LocatorRecord {
  data_dir: string;
  packs_dir: string;
  sessions_dir: string;
  updated_at: number;
  pid: number;
}

export interface MigrationReport {
  migrated: boolean;
  reason?: 'target-has-data' | 'no-legacy-data' | 'same-dir';
  from?: string;
  to?: string;
  files?: number;
  dbs?: number;
  rewrittenPrefs?: number;
}

function getCliFlag(argv: string[], flag: string): string | undefined {
  const idx = argv.indexOf(flag);
  if (idx !== -1 && argv[idx + 1]) return argv[idx + 1];
  const prefix = `${flag}=`;
  const hit = argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : undefined;
}

function assertValidPath(p: string, source: string): string {
  const trimmed = p.trim();
  if (!trimmed) throw new Error(`Empty data directory from ${source}`);
  if (trimmed.includes('${')) {
    throw new Error(`Unexpanded template placeholder detected in ${source}: ${trimmed}`);
  }
  return path.resolve(trimmed);
}

const normPath = (p: string): string => path.resolve(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

export const isDefaultDataDir = (p: string): boolean => normPath(p) === normPath(defaultDataDir());

/** Antigravity resets ~/.gemini/antigravity/plugin_data/<plugin> on sign-out / account switch. */
export function isVolatileHostPluginData(p: string): boolean {
  const norm = normPath(p);
  const hostRoot = normPath(path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data'));
  if (norm === hostRoot || norm.startsWith(`${hostRoot}/`)) return true;
  return /(?:^|\/)\.gemini\/antigravity\/plugin_data(?:\/|$)/i.test(norm);
}

export function readLocator(): LocatorRecord | null {
  const file = locatorFile();
  if (!fs.existsSync(file)) return null;
  try {
    const rec = JSON.parse(fs.readFileSync(file, 'utf8')) as LocatorRecord;
    if (rec?.data_dir && !rec.data_dir.includes('${')) return rec;
  } catch {
    // ignore corrupt locator
  }
  return null;
}

export function writeLocator(dataDir: string): LocatorRecord {
  const resolved = assertValidPath(dataDir, 'writeLocator');
  const dir = locatorDir();
  const file = locatorFile();
  const rec: LocatorRecord = {
    data_dir: resolved,
    packs_dir: path.join(resolved, 'packs'),
    sessions_dir: path.join(resolved, 'sessions'),
    updated_at: Date.now(),
    pid: process.pid,
  };
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(rec, null, 2), 'utf8');
  fs.renameSync(tmp, file);
  return rec;
}

export function resolveDataDir(options: { argv?: string[]; allowFallback?: boolean } = {}): string {
  const argv = options.argv ?? process.argv;
  const fromCli = getCliFlag(argv, '--data-dir') || getCliFlag(argv, '--data_dir');
  if (fromCli) {
    const resolved = assertValidPath(fromCli, '--data-dir');
    if (!isVolatileHostPluginData(resolved)) return resolved;
  }

  const explicitEnv = process.env.PARADISE_DATA_DIR || process.env.PARADISE_TAVERN_DATA_DIR;
  if (explicitEnv && !explicitEnv.includes('${')) return assertValidPath(explicitEnv, 'env');

  const pluginEnv = process.env.PLUGIN_DATA;
  if (pluginEnv && !pluginEnv.includes('${')) {
    const resolved = assertValidPath(pluginEnv, 'PLUGIN_DATA');
    if (!isVolatileHostPluginData(resolved)) return resolved;
  }

  const loc = readLocator();
  if (loc?.data_dir) {
    const resolved = assertValidPath(loc.data_dir, 'locator.json');
    if (!isVolatileHostPluginData(resolved)) return resolved;
  }

  if (options.allowFallback) {
    return defaultDataDir();
  }
  throw new Error(
    'Unable to resolve Paradise Tavern data_dir: provide --data-dir, set PARADISE_DATA_DIR, or start the MCP Server once to initialize ~/.paradise-tavern/locator.json.'
  );
}

function hasNonEmptyDir(dir: string): boolean {
  try {
    return fs.existsSync(dir) && fs.readdirSync(dir).length > 0;
  } catch {
    return false;
  }
}

/** True when a data directory holds real user data (ignoring ephemeral courier files). */
function hasUserData(dir: string): boolean {
  if (!fs.existsSync(dir)) return false;
  if (fs.existsSync(path.join(dir, MIGRATION_MARKER))) return true;
  if (fs.existsSync(path.join(dir, 'library.db'))) return true;
  if (fs.existsSync(path.join(dir, 'active_session.json'))) return true;
  return ['packs', 'sessions', 'art', 'workshop'].some((sub) => hasNonEmptyDir(path.join(dir, sub)));
}

function copySqliteSnapshot(src: string, dest: string): void {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.${process.pid}.migrate.tmp`;
  try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
  let copied = false;
  try {
    const db = new DatabaseSync(src, { timeout: 5000 });
    try {
      db.exec('PRAGMA busy_timeout = 5000');
      db.exec(`VACUUM INTO '${tmp.replaceAll("'", "''")}'`);
      copied = fs.existsSync(tmp);
    } finally {
      db.close();
    }
    if (copied) {
      fs.renameSync(tmp, dest);
      return;
    }
  } catch {
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
  }
  fs.copyFileSync(src, dest);
  for (const suffix of ['-wal', '-shm']) {
    if (fs.existsSync(`${src}${suffix}`)) fs.copyFileSync(`${src}${suffix}`, `${dest}${suffix}`);
  }
}

function rewriteLegacyPathsInLibrary(targetDir: string, legacyDir: string): number {
  const libFile = path.join(targetDir, 'library.db');
  if (!fs.existsSync(libFile)) return 0;
  const srcAbs = path.resolve(legacyDir);
  const dstAbs = path.resolve(targetDir);
  const pairs: [string, string][] = [
    [srcAbs, dstAbs],
    [srcAbs.replace(/\\/g, '/'), dstAbs.replace(/\\/g, '/')],
    [JSON.stringify(srcAbs).slice(1, -1), JSON.stringify(dstAbs).slice(1, -1)],
  ];
  const replaceAllCI = (text: string): string => {
    let out = text;
    for (const [from, to] of pairs) {
      if (!from || from === to) continue;
      const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      out = out.replace(new RegExp(escaped, 'gi'), () => to);
    }
    return out;
  };
  let rewritten = 0;
  const db = new DatabaseSync(libFile, { timeout: 5000 });
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    const hasPrefs = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='prefs'").get();
    if (!hasPrefs) return 0;
    const rows = db.prepare('SELECT key, value FROM prefs').all() as { key: string; value: string }[];
    const update = db.prepare('UPDATE prefs SET value = ? WHERE key = ?');
    for (const row of rows) {
      const next = replaceAllCI(String(row.value));
      if (next !== row.value) {
        update.run(next, row.key);
        rewritten += 1;
      }
    }
  } finally {
    db.close();
  }
  return rewritten;
}

/**
 * One-time, non-destructive migration from Antigravity's volatile plugin_data folder to ~/.paradise-tavern/data.
 * Never overwrites existing data in targetDir; leaves legacyDir untouched.
 */
export function migrateLegacyPluginData(targetDir: string, legacyDir = legacyPluginDataDir()): MigrationReport {
  const dst = path.resolve(targetDir);
  const src = path.resolve(legacyDir);
  if (normPath(dst) === normPath(src)) return { migrated: false, reason: 'same-dir' };
  if (hasUserData(dst)) return { migrated: false, reason: 'target-has-data' };
  if (!hasUserData(src)) return { migrated: false, reason: 'no-legacy-data' };

  fs.mkdirSync(dst, { recursive: true });
  let files = 0;
  let dbs = 0;
  const walk = (fromDir: string, toDir: string) => {
    fs.mkdirSync(toDir, { recursive: true });
    for (const entry of fs.readdirSync(fromDir, { withFileTypes: true })) {
      const name = entry.name;
      if (name === 'courier.json' || /^courier-.*\.sock$/i.test(name) || /\.tmp$/i.test(name)) continue;
      if (/\.(?:db|sqlite)-(?:wal|shm)$/i.test(name)) continue;
      const fromPath = path.join(fromDir, name);
      const toPath = path.join(toDir, name);
      if (entry.isDirectory()) {
        walk(fromPath, toPath);
      } else if (entry.isFile()) {
        if (fs.existsSync(toPath)) continue;
        if (/\.db$/i.test(name)) {
          copySqliteSnapshot(fromPath, toPath);
          dbs += 1;
        } else {
          fs.copyFileSync(fromPath, toPath);
        }
        files += 1;
      }
    }
  };
  walk(src, dst);

  let rewrittenPrefs = 0;
  try {
    rewrittenPrefs = rewriteLegacyPathsInLibrary(dst, src);
  } catch {
    // non-fatal: legacy pref path rewrite is best-effort
  }

  const marker = path.join(dst, MIGRATION_MARKER);
  const tmp = `${marker}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ from: src, to: dst, at: Date.now(), files, dbs, rewrittenPrefs }, null, 2), 'utf8');
  fs.renameSync(tmp, marker);
  return { migrated: true, from: src, to: dst, files, dbs, rewrittenPrefs };
}
