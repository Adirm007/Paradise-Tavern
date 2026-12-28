/** Things handed over during a story: pictures, files and links the player gives, and what characters hand back. */
import { copyFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { constants } from 'node:buffer';
import type { SessionDB, Row } from './db';

export type GiftKind = 'image' | 'audio' | 'video' | 'text' | 'file' | 'link';
export interface GiftDelivery { direct: boolean; mode: 'reference' | 'preview' | 'original' | 'link'; reason?: string }
export interface Gift { delivery?: GiftDelivery; id: number; name: string; mime: string; kind: GiftKind; size: number; path: string; url: string; note: string; /** Empty when the player gave it. */ giver: string; token: string; turn: number; preview: boolean; at: number }
export interface GivenBack { path?: string; url?: string; name?: string; from?: string; note?: string }

const TEXT_CHARS = 6000;
const MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml', bmp: 'image/bmp', mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', m4a: 'audio/mp4', flac: 'audio/flac', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
  pdf: 'application/pdf', zip: 'application/zip', html: 'text/html', htm: 'text/html', md: 'text/markdown', txt: 'text/plain', csv: 'text/csv', json: 'application/json', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
const TEXTUAL = /^(?:text\/|application\/(?:json|xml|javascript|x-yaml|toml))|\.(?:txt|md|markdown|csv|tsv|json|jsonl|ya?ml|toml|ini|cfg|log|srt|lrc|xml|html?|css|[cm]?[jt]sx?|py|rb|go|rs|java|kt|cs|c|h|cpp|hpp|sh|ps1|bat|sql|lua|tex)$/i;
const extension = (name: string) => /\.([a-z0-9]{1,8})$/i.exec(name)?.[1]?.toLowerCase() ?? '';
export const mimeOf = (name: string, given = ''): string => given || MIME[extension(name)] || (TEXTUAL.test(name) ? 'text/plain' : 'application/octet-stream');
const kindOf = (name: string, mime: string): GiftKind => (/^image\//.test(mime) ? 'image' : /^audio\//.test(mime) ? 'audio' : /^video\//.test(mime) ? 'video' : TEXTUAL.test(mime) || TEXTUAL.test(name) ? 'text' : 'file');
const safeName = (name: string) => path.basename(name.replace(/\\/g, '/')).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim() || 'file';
const sized = (bytes: number) => (bytes < 1024 ? `${bytes} B` : bytes < 1_048_576 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1_048_576).toFixed(1)} MB`);
const URLS = /https?:\/\/[^\s<>"'`，。！？；、（）()【】「」『』[\]{}|\\^]+/g;

export class Exchange {
  constructor(private readonly db: SessionDB, readonly dir: string) {}

  private read = (row: Row): Gift => ({ delivery: this.db.pref<GiftDelivery>(`file:delivery:${row.id}`), id: Number(row.id), name: String(row.name), mime: String(row.mime), kind: row.kind as GiftKind, size: Number(row.size), path: row.path ? path.join(this.dir, String(row.path)) : '', url: String(row.url), note: String(row.note), giver: String(row.giver), token: String(row.token), turn: Number(row.turn_id), preview: Boolean(row.preview), at: Number(row.created_at) });
  private list(where: string, ...args: (string | number)[]): Gift[] { return this.db.all(`SELECT * FROM files WHERE ${where} ORDER BY id`, ...args).map(this.read); }

  /** Two things of the same name in one story would be indistinguishable in the text that mentions them. */
  private unique(name: string): string { const taken = new Set(this.db.all('SELECT name FROM files').map((row) => String(row.name))); if (!taken.has(name)) return name; const ext = extension(name); const stem = ext ? name.slice(0, -ext.length - 1) : name; for (let count = 2; ; count += 1) { const next = `${stem}-${count}${ext ? `.${ext}` : ''}`; if (!taken.has(next)) return next; } }
  private insert(row: { name: string; mime: string; kind: GiftKind; size: number; url?: string; note?: string; giver?: string; token?: string; turn?: number }): Gift {
    const id = this.db.run('INSERT INTO files (name, mime, kind, size, url, note, giver, token, turn_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', row.name, row.mime, row.kind, row.size, row.url ?? '', row.note ?? '', row.giver ?? '', row.token ?? '', row.turn ?? 0, Date.now());
    return this.get(id)!;
  }
  get(id: number): Gift | null { return this.list('id = ?', id)[0] ?? null; }
  /** By the name it goes by in the text, with or without its ending. */
  named(name: string): Gift | null { return name ? this.list('name = ?', name).at(-1) ?? this.list("substr(name, 1, ?) = ? AND instr(substr(name, ?), '.') = 0", name.length + 1, `${name}.`, name.length + 2).at(-1) ?? null : null; }

  put(input: { name: string; mime?: string; data: Buffer; note?: string; preview?: Buffer | null }): Gift {
    if (!input.data.length) throw new Error('这个文件是空的');
    mkdirSync(this.dir, { recursive: true });
    const name = this.unique(safeName(input.name));
    const mime = mimeOf(name, input.mime);
    return this.storeFile(() => this.insert({ name, mime, kind: kindOf(name, mime), size: input.data.length, note: input.note }),
      (file) => writeFileSync(file, input.data), input.preview);
  }

  /** A failed copy rolls back just this attachment, even inside the turn transaction. */
  private storeFile(insert: () => Gift, save: (file: string) => void, image?: Buffer | null): Gift {
    return this.db.attempt(() => {
      const gift = insert();
      let file = `${gift.id}-${gift.name}`;
      const preview = image?.length ? `${gift.id}-preview.jpg` : '';
      try {
        try { save(path.join(this.dir, file)); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENAMETOOLONG') throw error;
          file = `${gift.id}.${extension(gift.name) || 'bin'}`;
          save(path.join(this.dir, file));
        }
        if (preview) writeFileSync(path.join(this.dir, preview), image!);
        this.db.run('UPDATE files SET path = ?, preview = ? WHERE id = ?', file, preview, gift.id);
        return this.get(gift.id)!;
      } catch (error) {
        for (const name of [file, preview]) if (name && existsSync(path.join(this.dir, name))) rmSync(path.join(this.dir, name), { force: true });
        throw error;
      }
    });
  }

  /** A file the writer made or found is copied in, so the story keeps it whatever happens to the original. */
  adopt(input: GivenBack, giver: string, turn: number, token = ''): Gift {
    if (input.url && !input.path) { if (!/^https?:\/\//i.test(input.url)) throw new Error('链接要以 http 开头'); return this.insert({ name: input.name || input.url, mime: '', kind: 'link', size: 0, url: input.url, note: input.note, giver, turn, token }); }
    const source = String(input.path ?? '').trim().replace(/^file:\/{2,3}(?=[A-Za-z]:|\/)/i, '').replace(/^"|"$/g, '');
    if (!path.isAbsolute(source)) throw new Error('path 要写绝对路径');
    if (!existsSync(source) || !statSync(source).isFile()) throw new Error('这个文件不存在');
    const { size } = statSync(source);
    if (!size) throw new Error('文件是空的');
    mkdirSync(this.dir, { recursive: true });
    const wanted = safeName(input.name || path.basename(source));
    const name = this.unique(extension(wanted) || !extension(source) ? wanted : `${wanted}.${extension(source)}`);
    const mime = mimeOf(name);
    return this.storeFile(() => this.insert({ name, mime, kind: kindOf(name, mime), size, note: input.note, giver, turn, token }),
      (file) => copyFileSync(source, file));
  }

  /** Ready to go with the player's next line. */
  tray(): Gift[] { return this.list("token = '' AND turn_id = 0 AND giver = ''"); }
  /** Handed back through a request of the interface, not tied to a scene. What a plugin keeps for itself is shown by the plugin. */
  loose(): Gift[] { return this.list("turn_id = 0 AND giver <> '' AND token NOT LIKE 'mod:%'"); }
  /** Everything a plugin keeps, under the mark it gave. */
  kept(mod: string): Gift[] { return this.of(`mod:${mod}`); }
  /** Takes things out of the tray, or off a scene, for a plugin to show in its own place. */
  keep(ids: number[], mod: string): void { for (const id of ids) this.db.run("UPDATE files SET token = ?, turn_id = 0 WHERE id = ? AND token NOT LIKE 'mod:%'", `mod:${mod}`, id); }
  /** Puts what was chosen, and any address written in the line itself, on this token. */
  attach(ids: number[], token: string, line: string, own: string[] = []): Gift[] {
    const waiting = new Set(this.tray().map((item) => item.id));
    for (const id of ids) if (waiting.has(id)) this.db.run('UPDATE files SET token = ? WHERE id = ?', token, id);
    const bare = line.replace(/<[^>]*>/g, ' ');
    const links = [...new Set([...bare.matchAll(URLS)].map((match) => match[0].replace(/[.,;:!?…]+$/, '')))].filter((url) => !own.some((origin) => url.startsWith(origin)));
    const present = new Set(this.of(token).map((gift) => gift.url));
    for (const url of links) if (!present.has(url)) this.insert({ name: url, mime: '', kind: 'link', size: 0, url, token });
    return this.of(token);
  }
  of(token: string): Gift[] { return token ? this.list('token = ?', token) : []; }
  land(token: string, turn: number): void { this.db.run("UPDATE files SET turn_id = ? WHERE token = ? AND giver = ''", turn, token); }
  /** Writing the same scene again hands the same things over again. */
  repeat(turn: number, token: string): void { this.db.run("INSERT INTO files (name, mime, kind, size, path, preview, url, note, giver, token, turn_id, created_at) SELECT name, mime, kind, size, path, preview, url, note, '', ?, 0, created_at FROM files WHERE turn_id = ? AND giver = ''", token, turn); }
  /** A line that was taken back returns its things to the tray. */
  release(token: string): void { this.db.run("DELETE FROM files WHERE token = ? AND turn_id = 0 AND (kind = 'link' OR path IN (SELECT path FROM files WHERE turn_id > 0))", token); this.db.run("UPDATE files SET token = '' WHERE token = ? AND turn_id = 0", token); }
  byTurn(ids: number[]): Map<number, Gift[]> { const out = new Map<number, Gift[]>(); for (let at = 0; at < ids.length; at += 400) { const part = ids.slice(at, at + 400); for (const gift of this.list(`turn_id IN (${part.map(() => '?').join(',')})`, ...part)) out.set(gift.turn, [...(out.get(gift.turn) ?? []), gift]); } return out; }

  page(token: string, offset = 0, limit?: number) {
    const all = this.of(token);
    const start = Math.max(0, Math.trunc(offset));
    const items = all.slice(start, limit === undefined ? undefined : start + Math.max(0, Math.trunc(limit)));
    return { items, total: all.length, next: start + items.length < all.length ? start + items.length : null };
  }

  chunk(id: number, offset: number, limit: number, preview = false): { data: Buffer; size: number; next: number | null } {
    const row = this.db.one('SELECT path, preview FROM files WHERE id = ?', id);
    const name = String((preview && row?.preview) || row?.path || '');
    const file = path.join(this.dir, name);
    if (!name || !existsSync(file)) throw new Error('这个文件已经不在了');
    const { size } = statSync(file);
    const handle = openSync(file, 'r');
    try {
      const start = Math.min(size, Math.max(0, Math.trunc(offset)));
      const data = Buffer.alloc(Math.max(0, Math.min(Math.trunc(limit), size - start)));
      let length = 0;
      while (length < data.length) {
        const received = readSync(handle, data, length, data.length - length, start + length);
        if (!received) throw new Error(`读取文件时意外结束，位置 ${start + length}/${size}`);
        length += received;
      }
      return { data, size, next: start + length < size ? start + length : null };
    } finally { closeSync(handle); }
  }
  drop(id: number): void { const row = this.db.one("SELECT path, preview FROM files WHERE id = ? AND turn_id = 0 AND token = ''", id); if (!row) throw new Error('已经送出去的东西收不回来了'); for (const name of [row.path, row.preview]) if (name) rmSync(path.join(this.dir, String(name)), { force: true }); this.db.run('DELETE FROM files WHERE id = ?', id); }

  /** References survive hosts that only accept a subset of images. Mark only the actual result. */
  markDelivery(gifts: Gift[], shown: ReadonlySet<number>): void {
    this.db.tx(() => {
      for (const gift of gifts) {
        const direct = gift.kind === 'image' && shown.has(gift.id);
        const delivery: GiftDelivery = { direct, mode: gift.kind === 'link' ? 'link' : direct ? (gift.preview ? 'preview' : 'original') : 'reference' };
        if (!direct && gift.kind === 'image') delivery.reason = existsSync(gift.path) ? '未在本次结果中直送，可分段读取原文件' : '原文件缺失';
        this.db.setPref(`file:delivery:${gift.id}`, delivery);
      }
    });
  }

  picture(gift: Gift): { data: string; mimeType: string } | null {
    if (gift.kind !== 'image') return null;
    const row = this.db.one('SELECT path, preview FROM files WHERE id = ?', gift.id)!;
    const file = path.join(this.dir, String(row.preview || row.path));
    const mimeType = row.preview ? 'image/jpeg' : gift.mime;
    if (!existsSync(file) || Math.ceil(statSync(file).size / 3) * 4 > constants.MAX_STRING_LENGTH || !/^image\/(?:png|jpeg|webp|gif)$/.test(mimeType)) return null;
    return { data: readFileSync(file).toString('base64'), mimeType };
  }

  describe(gifts: Gift[], shown: ReadonlySet<number>): string {
    return gifts.map((gift) => {
      const label = { image: '图片', audio: '音频', video: '视频', text: '文本', file: '文件', link: '链接' }[gift.kind];
      const note = gift.note ? `（玩家备注：${gift.note}）` : '';
      if (gift.kind === 'link') return `- 链接 ${gift.url}${note}：用读取网页的工具打开看过再写；打不开就如实写成打不开`;
      const head = `- ${label}「${gift.name}」${sized(gift.size)}${note}`;
      if (gift.kind === 'image') return `${head}：${shown.has(gift.id) ? '画面已附在本次结果里，看不到时打开' : '用查看文件的工具打开'} ${gift.path}`;
      if (gift.kind !== 'text') return `${head}：用查看文件的工具打开 ${gift.path}${gift.kind === 'file' ? '' : '；确实无法播放时，只按文件名与备注来写，不编造内容'}`;
      const text = readFileSync(gift.path, 'utf8').replace(/\r\n/g, '\n').trim();
      return text.length <= TEXT_CHARS ? `${head}，全文：\n<<<\n${text}\n>>>` : `${head}，太长，全文在 ${gift.path}，开头如下：\n<<<\n${text.slice(0, 1500)}\n>>>`;
    }).join('\n');
  }
}
