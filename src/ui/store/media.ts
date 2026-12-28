/** Turns bytes held by the server into addresses the page can show, once each. */
import type { AssetRecord, Gift } from '../../shared/api';
import type { Link } from '../bridge/link';
import { paletteOf, type Palette } from '../theme/colour';

export const PIECE = 480_000;
export const encode = (bytes: Uint8Array): string => { let text = ''; for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000)); return btoa(text); };
export const decode = (text: string): Uint8Array<ArrayBuffer> => { const raw = atob(text); const out = new Uint8Array(raw.length); for (let at = 0; at < raw.length; at += 1) out[at] = raw.charCodeAt(at); return out; };
type Piece = (offset: number) => Promise<{ data: string; size: number }>;
export async function gather(read: Piece): Promise<Uint8Array<ArrayBuffer>> {
  const first = await read(0);
  const head = decode(first.data);
  if (head.length >= first.size) return head;
  const out = new Uint8Array(first.size);
  out.set(head);
  for (let at = head.length; at < first.size;) {
    const part = await read(at);
    const chunk = decode(part.data);
    if (!chunk.length || part.size !== first.size) throw new Error(`文件在第 ${at} 字节处中断或已更改，请重新读取`);
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', svg: 'image/svg+xml' };
export const loadImage = (url: string): Promise<HTMLImageElement> => new Promise((resolve, reject) => { const image = new Image(); image.onload = () => resolve(image); image.onerror = () => reject(new Error('图片打不开')); image.src = url; });
export async function shrink(source: Blob, width: number, height: number, quality = 0.86, type = 'image/webp'): Promise<Blob> {
  const url = URL.createObjectURL(source);
  try {
    const image = await loadImage(url);
    const scale = Math.min(1, width / image.naturalWidth, height / image.naturalHeight);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale)); canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('图片转换失败'))), type, quality));
  } finally { URL.revokeObjectURL(url); }
}
export const dataUrl = (blob: Blob): Promise<string> => new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(reader.error ?? new Error('读取失败')); reader.readAsDataURL(blob); });

export interface Cover { url: string; palette: Palette | null }

export class MediaShelf {
  private readonly kept = new Map<string, Promise<unknown>>();
  constructor(private readonly link: Link, private readonly known: () => AssetRecord[]) {}

  private once<T>(key: string, make: () => Promise<T>): Promise<T> {
    const held = this.kept.get(key) as Promise<T> | undefined;
    if (held) return held;
    const made = make();
    this.kept.set(key, made);
    made.catch(() => this.kept.delete(key));
    return made;
  }

  /** Cover art, shown small everywhere: a reduced copy is kept on the server so a shelf of cards opens at once. */
  cover(id: string, version: string, file: string): Promise<Cover> {
    return this.once(`cover|${id}@${version}`, async () => {
      const owner = `table:cover.${id}.${version}`.replace(/[^\p{L}\p{N}._:-]/gu, '_').slice(0, 104);
      const small = this.known().find((item) => item.owner === owner);
      let blob: Blob;
      if (small) blob = new Blob([await this.bytes(small.id)], { type: small.mime });
      else {
        const type = MIME[file.split('.').pop()!.toLowerCase()] ?? 'image/png';
        const full = new Blob([await gather((offset) => this.link.call('pack.file', { id, version, name: file, offset, limit: PIECE }))], { type });
        blob = await shrink(full, 900, 1350).catch(() => full);
        if (blob !== full) void this.link.upload(blob, 'cover.webp').then((upload) => this.link.call('asset.add', { owner, upload, name: 'cover.webp', mime: blob.type })).catch(() => undefined);
      }
      const url = URL.createObjectURL(blob);
      const image = await loadImage(url);
      return { url, palette: paletteOf(image, image.naturalWidth, image.naturalHeight) };
    });
  }

  private bytes(id: string): Promise<Uint8Array<ArrayBuffer>> { return gather((offset) => this.link.call('asset.get', { id, offset, limit: PIECE })); }
  asset(id: string): Promise<{ blob: Blob; url: string }> { return this.once(`asset|${id}`, async () => { const type = this.known().find((item) => item.id === id)?.mime ?? (await this.link.call('asset.get', { id, offset: 0, limit: 1 })).mime; const blob = new Blob([await this.bytes(id)], { type }); return { blob, url: URL.createObjectURL(blob) }; }); }
  gift(story: string, gift: Gift): Promise<{ blob: Blob; url: string }> { return this.once(`gift|${story}|${gift.id}`, async () => { const blob = new Blob([await gather((offset) => this.link.call('file.get', { story, id: gift.id, offset, limit: PIECE }))], { type: gift.mime || 'application/octet-stream' }); return { blob, url: URL.createObjectURL(blob) }; }); }
  font(name: string): Promise<Uint8Array<ArrayBuffer>> { return this.once(`font|${name}`, () => gather((offset) => this.link.call('font.get', { name, offset }))); }
}
