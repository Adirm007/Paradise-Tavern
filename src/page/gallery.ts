/** The card's pictures on its own page: for scripts that ask a gallery for them, for prose that only names them, and for paths of the old host that open nowhere here. What does show up is remembered together with the words beside it. */
import type { ArtFound, ArtRow, Sight } from '../shared/api';
import { kindOf, mimeFor, stepsOf, useOf } from '../shared/art';
import type { CardPage } from './main';

type Win = any;
type Dict = Record<string, any>;
const MARK = /\$\{\s*([^${}\n]{1,80}?)\s*\}/;
const NAME = /^[\p{L}\p{N}][\p{L}\p{N}·・•\- ]{0,15}$/u;
/** Icons and spacers are nobody's picture. */
const TINY = 24;
const REST = 1500;

interface Info { character: string; relativePath: string; fileName: string; baseName: string; mimeType: string; size: number }

export class Gallery {
  private readonly tried = new WeakMap<Element, string>();
  private readonly seen = new Set<string>();
  private sights: Sight[] = [];
  private timer = 0;
  private listed: Promise<ArtRow[]> | null = null;
  constructor(private readonly page: CardPage) {}

  // -- By name, for the card's scripts ---------------------------------------------------------------------

  /** An address every window of this page can show, or null. */
  async url(name: string, use: 'picture' | 'sound' = 'picture'): Promise<string | null> { return (name.trim() && await this.page.port.art({ name, use })) || null; }
  private info({ path, mime, size, name, who, src }: Pick<ArtRow, 'path' | 'mime' | 'size' | 'name' | 'who' | 'src'>): Info {
    const relativePath = path || stepsOf(src[0] ?? '').at(-1) || name || who;
    const fileName = relativePath.split('/').at(-1)!;
    return { character: this.page.cardName, relativePath, fileName, baseName: fileName.replace(/\.[^.]+$/, ''), mimeType: mime || mimeFor(fileName), size };
  }
  private list(): Promise<ArtRow[]> {
    return this.listed ??= (async () => {
      const rows: ArtRow[] = [];
      for (let offset = 0, total = 1; offset < total; offset += 200) { const part = await this.page.port.call('art.list', { offset, limit: 200 }); rows.push(...part.items); total = part.total; }
      return rows.filter((row) => row.use !== 'sound');
    })().catch((error) => { this.listed = null; this.page.fail('图库', error); return []; });
  }
  private async found(name: string): Promise<ArtFound | null> { return (await this.page.port.call('art.find', { asks: [{ name, use: 'picture' }] }))[0] ?? null; }
  /** The documented interface of a gallery extension: only this card's pictures, and never an exception. */
  readonly gremlin: Dict = {
    version: '1.4.0', isAvailable: () => true, getCurrentCharacterName: () => this.page.cardName,
    listImages: async (character?: string | null) => (this.own(character) ? (await this.list()).map((row) => this.info(row)) : []),
    getImageInfo: async (character: string, path: string) => { const found = this.own(character) ? await this.found(String(path)).catch(() => null) : null; return found && this.info(found); },
    getImageUrl: async (character: string, path: string) => (this.own(character) ? this.url(String(path)) : null),
    getImageUrlByName: async (name: string) => this.url(String(name)),
    findImage: async (name: string) => { const found = await this.found(String(name)).catch(() => null); const url = found && await this.url(String(name)); return url ? { info: this.info(found!), url } : null; },
    // Addresses are shared by everything that shows the same picture, so nobody takes one back.
    revokeUrl: () => undefined, clearCache: () => { this.listed = null; },
  };
  private own(character?: string | null): boolean { return !character || character === this.page.cardName; }

  // -- In the prose ----------------------------------------------------------------------------------------------

  /** `${名字}` in a painted message becomes the picture it calls, or nothing. Code keeps its own. */
  dress(body: HTMLElement): void {
    if (!body.textContent?.includes('${')) return;
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT, (node) => (node.parentElement?.closest('script,style,pre,code,textarea') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT));
    const nodes: Text[] = [];
    while (walker.nextNode()) nodes.push(walker.currentNode as Text);
    for (const node of nodes) {
      const parts = node.data.split(new RegExp(MARK, 'g'));
      if (parts.length > 1) node.replaceWith(...parts.map((part, index) => (index % 2 ? this.slot(part) : part)));
    }
  }
  /** Stays where it is without taking room while there is nothing to show. */
  private slot(name: string): HTMLElement {
    const slot = document.createElement('span');
    slot.className = 'pt-art';
    slot.dataset.name = name;
    void this.fill(slot);
    return slot;
  }
  private async fill(slot: HTMLElement): Promise<void> {
    const name = slot.dataset.name!;
    const url = await this.url(name).catch(() => null);
    if (!url || slot.firstChild) return;
    const image = document.createElement('img');
    image.alt = name;
    image.src = url;
    slot.append(image);
  }
  /** What led nowhere before is asked for once more. */
  again(): void {
    this.listed = null;
    for (const slot of document.querySelectorAll<HTMLElement>('.pt-art:empty')) void this.fill(slot);
    for (const image of document.querySelectorAll<HTMLImageElement>('img.pt-gone')) { this.tried.delete(image); image.classList.remove('pt-gone'); image.setAttribute('src', image.getAttribute('src')!); }
  }

  // -- What loads and what does not -------------------------------------------------------------------------------

  /** Follows one window: a picture or sound that does not open is looked up by where it lay, one that does is remembered with what it is called. */
  watch(win: Win): void {
    win.addEventListener('error', (event: Event) => { const at = event.target as HTMLElement | null; if (at && /^(?:IMG|AUDIO|VIDEO)$/.test(at.tagName ?? '')) this.mend(win, at, event); }, true);
    win.addEventListener('load', (event: Event) => { const at = event.target as HTMLImageElement | null; if (at?.tagName === 'IMG' && at.naturalWidth >= TINY) this.note(win, at, at.currentSrc || at.src); }, true);
    win.addEventListener('load', () => win.setTimeout(() => this.walls(win), REST));
  }
  private mend(win: Win, at: HTMLElement, event: Event): void {
    const src = at.getAttribute('src') ?? '';
    if (!src || /^(?:data|blob):/i.test(src) || this.tried.get(at) === src) return;
    this.tried.set(at, src);
    // The card's own answer to a missing picture waits until it is certain that there is none.
    event.stopImmediatePropagation();
    const steps = stepsOf(src);
    const far = /^(?:https?:)?\/\//i.test(src);
    const name = far ? steps.at(-1) ?? '' : steps.join('/');
    void (kindOf(src) || name ? this.url(name, at.tagName === 'AUDIO' ? 'sound' : 'picture') : Promise.resolve(null)).catch(() => null).then((url) => {
      if (at.getAttribute('src') !== src) return;
      if (url && url !== src) { at.setAttribute('src', url); return; }
      if (!far && at.tagName === 'IMG' && at.closest('.mes_text')) at.classList.add('pt-gone');
      at.dispatchEvent(new win.Event('error'));
    });
  }

  /** Pictures hung as backgrounds tell nobody when they arrive. */
  private walls(win: Win): void {
    for (const at of [...win.document.querySelectorAll('[style*="url("]')] as HTMLElement[]) {
      const src = /url\(\s*["']?(https?:[^"')]+)/i.exec(at.style.backgroundImage)?.[1];
      if (!src || this.seen.has(src)) continue;
      const image = new win.Image() as HTMLImageElement;
      image.onload = () => { if (image.naturalWidth >= TINY) this.note(win, at, src); };
      image.src = src;
    }
  }
  /** Keeps where a picture lies and what it was called there. The mapping goes to the local library and nowhere else. */
  private note(win: Win, at: HTMLElement, src: string): void {
    if (!/^https?:/i.test(src) || this.seen.has(src) || at.closest('.mesAvatarWrapper')) return;
    this.seen.add(src);
    const words = [at, at.parentElement, at.parentElement?.parentElement].flatMap((item) => (item ? [String(item.getAttribute?.('class') ?? ''), item.id] : [])).join(' ').replace(/\bcustom-/g, '').replace(/\s+/g, ' ').trim();
    const labels = [at.getAttribute('alt'), at.title, at.getAttribute('aria-label'), at.dataset.name, at.dataset.id].map((label) => label?.trim() ?? '').filter((label) => label && label.length <= 60);
    const round = this.round(win, at);
    // A face is told by the name beside it; the words beside any other picture may be about anything.
    const beside = round || useOf(words) === 'face' ? this.beside(at) : '';
    const about = round ? `${words} avatar` : words;
    this.sights.push({ src, labels: [...new Set([...labels, ...(beside ? [beside] : [])])], ...(about ? { about } : {}) });
    if (!this.timer) this.timer = window.setTimeout(() => this.send(), REST);
  }
  private round(win: Win, at: HTMLElement): boolean {
    const box = at.getBoundingClientRect();
    if (!box.width || box.width > 132 || Math.abs(box.width - box.height) > box.width * 0.2) return false;
    return [at, at.parentElement].some((item) => { const radius = item ? win.getComputedStyle(item).borderTopLeftRadius as string : ''; return radius.endsWith('%') ? parseFloat(radius) >= 40 : parseFloat(radius) >= box.width * 0.4; });
  }
  /** The first words near it, when they look like a name. */
  private beside(at: HTMLElement): string {
    for (let up = at.parentElement, step = 0; up && step < 3; up = up.parentElement, step += 1) {
      const walker = up.ownerDocument.createTreeWalker(up, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) { const text = (walker.currentNode as Text).data.trim(); if (text) return NAME.test(text) ? text : ''; }
    }
    return '';
  }
  private send(): void {
    this.timer = 0;
    const sights = this.sights.splice(0);
    for (let from = 0; from < sights.length; from += 100) void this.page.port.call('art.seen', { sights: sights.slice(from, from + 100) }).catch((error) => this.page.fail('素材登记', error));
  }
}

/** Galleries a card's scripts may look for, by the name they go by. Another one takes another line. */
export const GALLERIES: Record<string, (gallery: Gallery) => Dict> = { IllustrationGremlin: (gallery) => gallery.gremlin };
