/** Archives and pictures made on the spot, for whoever tests bringing a gallery along. */
import { deflateRawSync } from 'node:zlib';
import { cover } from './cards.ts';

export const paint = (seed: number, size = 32): Buffer => cover([60 + seed * 23 % 150, 90 + seed * 41 % 120, 80 + seed * 67 % 140], [255, 240, 200], seed, size, size);
/** A quarter of a second of silence. */
export const hush = (): Buffer => { const count = 2000; const out = Buffer.alloc(44 + count); out.write('RIFF', 0); out.writeUInt32LE(36 + count, 4); out.write('WAVEfmt ', 8); out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22); out.writeUInt32LE(8000, 24); out.writeUInt32LE(8000, 28); out.writeUInt16LE(1, 32); out.writeUInt16LE(8, 34); out.write('data', 36); out.writeUInt32LE(count, 40); out.fill(128, 44); return out; };

/** A name the way a Chinese desktop writes it into an archive, without saying so. */
export const localName = (name: string): Buffer => {
  const read = new TextDecoder('gb18030');
  const bytes = new Map<string, Buffer>();
  for (let high = 0xb0; high < 0xf8; high += 1) for (let low = 0xa1; low < 0xff; low += 1) { const pair = Buffer.from([high, low]); bytes.set(read.decode(pair), pair); }
  return Buffer.concat([...name].map((char) => (char < '\u0080' ? Buffer.from(char) : bytes.get(char)!)));
};

export interface Packed { name: string | Buffer; data: Buffer; /** Whether the archive says that its names are UTF-8. */ said?: boolean; stored?: boolean; locked?: boolean; /** What the archive claims the size to be. */ claims?: number }
/** A zip archive, with the freedoms real ones take. */
export function zipOf(files: Packed[]): Buffer {
  const bodies: Buffer[] = [];
  const list: Buffer[] = [];
  let at = 0;
  for (const { name, data, said = true, stored = false, locked = false, claims } of files) {
    const title = typeof name === 'string' ? Buffer.from(name) : name;
    const body = stored ? data : deflateRawSync(data);
    const flags = (said ? 0x800 : 0) | (locked ? 1 : 0);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(flags, 6); head.writeUInt16LE(stored ? 0 : 8, 8); head.writeUInt32LE(body.length, 18); head.writeUInt32LE(claims ?? data.length, 22); head.writeUInt16LE(title.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(20, 4); entry.writeUInt16LE(20, 6); entry.writeUInt16LE(flags, 8); entry.writeUInt16LE(stored ? 0 : 8, 10); entry.writeUInt32LE(body.length, 20); entry.writeUInt32LE(claims ?? data.length, 24); entry.writeUInt16LE(title.length, 28); entry.writeUInt32LE(at, 42);
    bodies.push(head, title, body);
    list.push(entry, title);
    at += head.length + title.length + body.length;
  }
  const directory = Buffer.concat(list);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...bodies, directory, end]);
}
