/** Files the player takes away. The host lets no panel download anything, so they are written among the player's other downloads and named by path. */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const FOLDER = '乐园书库';
const SHELL_FOLDERS = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders';
const DOWNLOADS = '{374DE290-123F-4565-9164-39C4925E467B}';

/** Where this system keeps downloads; many players have moved them off the system drive. */
function downloads(): string {
  try {
    if (process.platform === 'win32') {
      const told = execFileSync('reg', ['query', SHELL_FOLDERS, '/v', DOWNLOADS], { encoding: 'utf8', timeout: 2000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
      const moved = /REG_(?:EXPAND_)?SZ\s+(.+)/.exec(told)?.[1]?.trim().replace(/%([^%]+)%/g, (all, name: string) => process.env[name] ?? all);
      if (moved && existsSync(moved)) return moved;
    } else {
      const told = /^XDG_DOWNLOAD_DIR="?([^"\n]+)/m.exec(readFileSync(path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config'), 'user-dirs.dirs'), 'utf8'))?.[1]?.replace(/^\$HOME/, os.homedir());
      if (told && existsSync(told)) return told;
    }
  } catch { /* the usual place, then */ }
  return path.join(os.homedir(), 'Downloads');
}

export class Outbox {
  private readonly made = new Set<string>();
  private at = '';
  constructor(private readonly given = process.env.PARADISE_DOWNLOADS ?? '') {}

  /** The folder everything goes into, made when first needed. */
  folder(): string { this.at ||= this.given || path.join(downloads(), FOLDER); mkdirSync(this.at, { recursive: true }); return this.at; }

  /** Never writes over anything that is already there. */
  put(name: string, data: Buffer): string {
    const clean = path.basename(name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_')).replace(/^\.+|[. ]+$/g, '').slice(-120) || '未命名';
    const { name: stem, ext } = path.parse(clean);
    let file = path.join(this.folder(), clean);
    for (let turn = 2; existsSync(file); turn += 1) file = path.join(this.folder(), `${stem} (${turn})${ext}`);
    writeFileSync(file, data, { flag: 'wx' });
    return this.note(file);
  }
  note(file: string): string { this.made.add(file); return file; }

  /** Opens the folder with the file picked out. Only for files made here. */
  show(file: string): boolean {
    if (!this.made.has(file) || !existsSync(file)) return false;
    const [program, args] = process.platform === 'win32' ? ['explorer.exe', [`/select,"${file}"`]] as const : process.platform === 'darwin' ? ['open', ['-R', file]] as const : ['xdg-open', [path.dirname(file)]] as const;
    spawn(program, [...args], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true }).on('error', () => undefined).unref();
    return true;
  }
}
