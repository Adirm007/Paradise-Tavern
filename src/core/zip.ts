/** Reads zip archives entry by entry, so a gallery of hundreds of megabytes never has to fit into memory. Nothing is ever written under a name an archive chose. */
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';

export interface ZipEntry { name: string; size: number; packed: number; at: number; method: number; locked: boolean }
const strict = new TextDecoder('utf-8', { fatal: true });
const local = new TextDecoder('gb18030');
/** Archives made on a Chinese desktop often hold local names and do not say so. */
const nameOf = (bytes: Buffer, utf8: boolean): string => { try { return strict.decode(bytes); } catch { return utf8 ? bytes.toString('utf8') : local.decode(bytes); } };

export class ZipFile {
  private readonly file: number;
  private readonly size: number;
  constructor(path: string) { this.file = openSync(path, 'r'); this.size = fstatSync(this.file).size; }
  close(): void { closeSync(this.file); }

  private piece(at: number, length: number): Buffer {
    if (at < 0 || length < 0 || at + length > this.size) throw new Error('压缩包不完整');
    const out = Buffer.alloc(length);
    for (let done = 0; done < length;) { const read = readSync(this.file, out, done, length - done, at + done); if (!read) throw new Error('压缩包不完整'); done += read; }
    return out;
  }

  entries(most = 100_000): ZipEntry[] {
    const tail = this.piece(Math.max(0, this.size - 65_557), Math.min(this.size, 65_557));
    const end = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (end < 0 || end + 22 > tail.length) throw new Error('这不是一个 zip 压缩包');
    let [count, length, from] = [tail.readUInt16LE(end + 10), tail.readUInt32LE(end + 12), tail.readUInt32LE(end + 16)];
    if (count === 0xffff || length === 0xffffffff || from === 0xffffffff) {
      if (end < 20 || tail.readUInt32LE(end - 20) !== 0x07064b50) throw new Error('压缩包的目录读不出来');
      const wide = this.piece(Number(tail.readBigUInt64LE(end - 12)), 56);
      [count, length, from] = [Number(wide.readBigUInt64LE(32)), Number(wide.readBigUInt64LE(40)), Number(wide.readBigUInt64LE(48))];
    }
    if (length > 64_000_000) throw new Error('压缩包的目录太大了');
    const list = this.piece(from, length);
    const out: ZipEntry[] = [];
    for (let at = 0; out.length < Math.min(count, most) && at + 46 <= list.length && list.readUInt32LE(at) === 0x02014b50;) {
      const [flags, method, names, extras, notes] = [list.readUInt16LE(at + 8), list.readUInt16LE(at + 10), list.readUInt16LE(at + 28), list.readUInt16LE(at + 30), list.readUInt16LE(at + 32)];
      let [packed, size, start] = [list.readUInt32LE(at + 20), list.readUInt32LE(at + 24), list.readUInt32LE(at + 42)];
      let name = nameOf(list.subarray(at + 46, at + 46 + names), Boolean(flags & 0x800));
      const extra = list.subarray(at + 46 + names, at + 46 + names + extras);
      for (let step = 0; step + 4 <= extra.length;) {
        const [id, wide] = [extra.readUInt16LE(step), extra.readUInt16LE(step + 2)];
        const body = extra.subarray(step + 4, step + 4 + wide);
        if (id === 1) { let next = 0; const take = (value: number) => { if (value !== 0xffffffff || next + 8 > body.length) return value; next += 8; return Number(body.readBigUInt64LE(next - 8)); }; size = take(size); packed = take(packed); start = take(start); }
        if (id === 0x7075 && body.length > 5) name = body.subarray(5).toString('utf8');
        step += 4 + wide;
      }
      if (!/[\\/]$/.test(name)) out.push({ name, size, packed, at: start, method, locked: Boolean(flags & 1) });
      at += 46 + names + extras + notes;
    }
    return out;
  }

  /** One file's bytes; more than `most` of them are refused, whatever the archive claims. */
  read(entry: ZipEntry, most: number): Buffer {
    if (entry.locked) throw new Error('有密码');
    if (entry.size > most || entry.packed > most) throw new Error('太大了');
    const head = this.piece(entry.at, 30);
    if (head.readUInt32LE(0) !== 0x04034b50) throw new Error('压缩包不完整');
    const body = this.piece(entry.at + 30 + head.readUInt16LE(26) + head.readUInt16LE(28), entry.packed);
    if (entry.method === 0) return body;
    if (entry.method !== 8) throw new Error('用了不支持的压缩方式');
    return inflateRawSync(body, { maxOutputLength: most });
  }
}

/** What a file really is, by its first bytes. Only pictures and sounds are known here. */
export function sniff(data: Buffer): { mime: string; ext: string } | null {
  const head = data.subarray(0, 16);
  const text = head.toString('latin1');
  if (head.length < 4) return null;
  if (text.startsWith('\x89PNG')) return { mime: 'image/png', ext: 'png' };
  if (text.startsWith('\xff\xd8\xff')) return { mime: 'image/jpeg', ext: 'jpg' };
  if (text.startsWith('GIF8')) return { mime: 'image/gif', ext: 'gif' };
  if (text.startsWith('RIFF')) return text.slice(8, 12) === 'WEBP' ? { mime: 'image/webp', ext: 'webp' } : text.slice(8, 12) === 'WAVE' ? { mime: 'audio/wav', ext: 'wav' } : null;
  if (text.slice(4, 8) === 'ftyp') {
    const brands = data.toString('latin1', 8, Math.min(data.readUInt32BE(0), 128, data.length));
    if (/avi[fs]/.test(brands)) return { mime: 'image/avif', ext: 'avif' };
    // The same wrapping holds films and songs: a song has something to hear in it and nothing to see.
    const tracks = [...`${data.toString('latin1', 0, 400_000)}${data.toString('latin1', Math.max(400_000, data.length - 400_000))}`.matchAll(/hdlr[\s\S]{8}(soun|vide)/g)].map((found) => found[1]);
    return /M4[AB]/.test(brands) || (tracks.includes('soun') && !tracks.includes('vide')) ? { mime: 'audio/mp4', ext: 'm4a' } : null;
  }
  if (text.startsWith('OggS')) return { mime: 'audio/ogg', ext: 'ogg' };
  if (text.startsWith('fLaC')) return { mime: 'audio/flac', ext: 'flac' };
  if (head[0] === 0xff && (head[1]! & 0xf6) === 0xf0) return { mime: 'audio/aac', ext: 'aac' };
  if (text.startsWith('ID3') || (head[0] === 0xff && (head[1]! & 0xe0) === 0xe0 && (head[1]! & 0x18) !== 0x08 && (head[1]! & 0x06) !== 0)) return { mime: 'audio/mpeg', ext: 'mp3' };
  if (text.startsWith('BM') && data.length > 54 && data.readUInt32LE(2) <= data.length + 16) return { mime: 'image/bmp', ext: 'bmp' };
  if (/^\s*(?:<\?xml[\s\S]{0,400}?)?(?:<!--[\s\S]{0,2000}?-->\s*)?(?:<!DOCTYPE svg[\s\S]{0,400}?>\s*)?<svg[\s>]/i.test(data.subarray(0, 4000).toString('utf8').replace(/^\uFEFF/, ''))) return { mime: 'image/svg+xml', ext: 'svg' };
  return null;
}
