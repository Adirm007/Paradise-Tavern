// Single Source of Truth for Paradise Tavern (乐园书库) runtime data paths
// Priority: --data-dir CLI arg -> PARADISE_DATA_DIR env -> PLUGIN_DATA env -> ~/.paradise-tavern/locator.json
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const LOCATOR_DIR = path.join(os.homedir(), '.paradise-tavern');
export const LOCATOR_FILE = path.join(LOCATOR_DIR, 'locator.json');

export interface LocatorRecord {
  data_dir: string;
  packs_dir: string;
  sessions_dir: string;
  updated_at: number;
  pid: number;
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

export function readLocator(): LocatorRecord | null {
  if (!fs.existsSync(LOCATOR_FILE)) return null;
  try {
    const rec = JSON.parse(fs.readFileSync(LOCATOR_FILE, 'utf8')) as LocatorRecord;
    if (rec?.data_dir && !rec.data_dir.includes('${')) return rec;
  } catch {
    // ignore corrupt locator
  }
  return null;
}

export function writeLocator(dataDir: string): LocatorRecord {
  const resolved = assertValidPath(dataDir, 'writeLocator');
  const rec: LocatorRecord = {
    data_dir: resolved,
    packs_dir: path.join(resolved, 'packs'),
    sessions_dir: path.join(resolved, 'sessions'),
    updated_at: Date.now(),
    pid: process.pid,
  };
  fs.mkdirSync(LOCATOR_DIR, { recursive: true });
  const tmp = `${LOCATOR_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(rec, null, 2), 'utf8');
  fs.renameSync(tmp, LOCATOR_FILE);
  return rec;
}

export function resolveDataDir(options: { argv?: string[]; allowFallback?: boolean } = {}): string {
  const argv = options.argv ?? process.argv;
  const fromCli = getCliFlag(argv, '--data-dir') || getCliFlag(argv, '--data_dir');
  if (fromCli) return assertValidPath(fromCli, '--data-dir');

  const fromEnv = process.env.PARADISE_DATA_DIR || process.env.PARADISE_TAVERN_DATA_DIR || process.env.PLUGIN_DATA;
  if (fromEnv && !fromEnv.includes('${')) return assertValidPath(fromEnv, 'env');

  const loc = readLocator();
  if (loc?.data_dir) return assertValidPath(loc.data_dir, 'locator.json');

  if (options.allowFallback) {
    return path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'paradise-tavern');
  }
  throw new Error(
    'Unable to resolve Paradise Tavern data_dir: provide --data-dir, set PARADISE_DATA_DIR, or start the MCP Server once to initialize ~/.paradise-tavern/locator.json.'
  );
}
