/** Pictures and files in the chat: what the player hands over from any of the card's panels, and what characters hand back. */
import type { Gift } from '../shared/api';
import type { CardPage } from './main';
import { blobOf } from './realm';

const ADDRESS = /gift:\/\/([^\s"'<>()[\]{}|\\,，。；]+)/g;
const TOKEN = /\[(?:附件|图片附件|文件附件)[:：]\s*([^\]\n]+)\]/g;
const DATA = /data:([\w.+-]+\/[\w.+-]+)(?:;[\w=.+-]+)*;base64,([A-Za-z0-9+/=]+)/g;
const HELD = /blob:[^\s"'<>()\\]+/g;
const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg', 'audio/mpeg': 'mp3', 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/wav': 'wav', 'video/mp4': 'mp4', 'application/pdf': 'pdf', 'text/plain': 'txt' };
const ICON: Record<Gift['kind'], string> = { image: 'fa-image', audio: 'fa-file-audio', video: 'fa-file-video', text: 'fa-file-lines', file: 'fa-file', link: 'fa-link' };

const BOXES = 'textarea,input:not([type]),input[type="text"],input[type="search"],[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"]';

/** Types into a box the way a person would, so the card's own listeners notice. */
function write(box: any, text: string): void {
  const { Event: Made } = box.ownerDocument.defaultView;
  if (typeof box.value === 'string') {
    const [from, to] = [box.selectionStart ?? box.value.length, box.selectionEnd ?? box.value.length];
    const next = box.value.slice(0, from) + text + box.value.slice(to);
    // Frameworks watch the property itself and ignore a plain assignment.
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), 'value')!.set!.call(box, next);
    box.setSelectionRange?.(from + text.length, from + text.length);
  } else box.append(text);
  box.dispatchEvent(new Made('input', { bubbles: true }));
}

export class Gifts {
  private readonly known = new Map<string, Gift>();
  private readonly urls = new Map<string, string>();
  private readonly asked = new Map<string, Promise<string | null>>();
  private listed: Promise<void> | null = null;
  constructor(private readonly page: CardPage) {}

  note(list: readonly Gift[]): void { for (const gift of list) this.known.set(gift.name, gift); }
  private clean(name: string): string { try { return decodeURIComponent(name).trim(); } catch { return name.trim(); } }

  /** The picture's address in this window. A trailing name keeps card code that looks at file endings happy. */
  async url(name: string): Promise<string | null> {
    const key = this.clean(name);
    const held = this.asked.get(key);
    if (held) return held;
    const made = (async () => {
      if (!this.known.has(key)) await (this.listed ??= this.page.port.call('files', {}).then((list) => this.note(list)));
      const gift = this.known.get(key);
      if (!gift) return null;
      if (gift.kind === 'link') return gift.url;
      const url = `${await this.page.port.gift(gift)}#/${encodeURIComponent(gift.name)}`;
      this.urls.set(key, url);
      return url;
    })().catch((error) => { this.asked.delete(key); this.page.fail(`附件 ${key}`, error); return null; });
    this.asked.set(key, made);
    return made;
  }

  /** Fills in `gift://name` wherever a card's own format carries an address; what is not loaded yet repaints when it is. */
  resolve(text: string): string {
    if (!text.includes('gift://')) return text;
    return text.replace(ADDRESS, (all, name: string) => { const key = this.clean(name); const url = this.urls.get(key); if (url) return url; void this.url(key).then((found) => { if (found) this.page.chat.sync(); }); return all; });
  }

  /** Marks that stand for a file become slots the rendered message fills. */
  slots(text: string): { text: string; named: Set<string> } {
    const named = new Set<string>();
    if (!text.includes('[')) return { text, named };
    return { text: text.replace(TOKEN, (_all, name: string) => { named.add(this.clean(name)); return `<span class="pt-gift" data-gift="${name.trim().replace(/"/g, '&quot;')}"></span>`; }), named };
  }
  dress(holder: HTMLElement, body: HTMLElement, files: readonly Gift[], named: ReadonlySet<string>, source: string): void {
    this.note(files);
    body.querySelectorAll<HTMLElement>('[data-gift]').forEach((slot) => { void this.fill(slot, this.clean(slot.dataset.gift!)); });
    holder.querySelector(':scope .pt-gifts')?.remove();
    const rest = files.filter((gift) => !named.has(gift.name) && !(gift.kind === 'link' && source.includes(gift.url)) && !source.includes(`gift://${gift.name}`));
    if (!rest.length) return;
    const tray = document.createElement('div');
    tray.className = 'pt-gifts';
    for (const gift of rest) { const slot = document.createElement('span'); slot.className = 'pt-gift'; tray.append(slot); void this.fill(slot, gift.name); }
    body.after(tray);
  }
  private async fill(slot: HTMLElement, name: string): Promise<void> {
    let gift = this.known.get(name);
    if (!gift) { await this.url(name); gift = this.known.get(name); }
    if (!gift) { slot.textContent = `［附件：${name}］`; return; }
    const found = gift;
    slot.dataset.kind = found.kind;
    if (found.kind === 'image') { const image = document.createElement('img'); image.alt = found.note || found.name; const url = await this.url(name); if (url) image.src = url; slot.replaceChildren(image); }
    else { const icon = document.createElement('i'); icon.className = `fa-solid ${ICON[found.kind]}`; const label = document.createElement('span'); label.textContent = found.name; slot.replaceChildren(icon, label); }
    slot.tabIndex = 0;
    slot.title = found.note || found.name;
    slot.onclick = () => (found.kind === 'link' ? this.page.port.link(found.url) : this.page.port.show(found));
  }

  // -- Handing things over, from whatever box the player happens to be typing in -------------------------

  /** Files go on the tray. Put into one of the card's own boxes, each leaves a mark where it was put, so the line it is sent with says where it belongs. */
  async hand(files: readonly File[], box: HTMLElement | null): Promise<void> {
    for (const file of files) try { const gift = await this.page.port.give(file, file.name || `图片.${EXT[file.type] ?? 'png'}`); this.note([gift]); if (box?.isConnected) write(box, `[附件:${gift.name}]`); } catch (error) { this.page.toast('error', `没有递上：${(error as Error).message}`); }
  }
  /** A card that takes files itself keeps doing so: `code` is what runs in that window, and tells. */
  listen(win: any, code: () => string): void {
    const own = (target: any): HTMLElement | null => { const box = target?.closest?.(BOXES) as HTMLElement | null; return box && box.id !== 'send_textarea' ? box : null; };
    const handled = (event: Event, pattern: RegExp) => event.defaultPrevented || ((event.target as Element | null)?.id !== 'send_textarea' && pattern.test(code()));
    win.addEventListener('paste', (event: ClipboardEvent) => { const files = [...(event.clipboardData?.files ?? [])]; if (!files.length || handled(event, /["'`]paste["'`]|\bonpaste\b/)) return; event.preventDefault(); void this.hand(files, own(event.target)); });
    win.addEventListener('dragover', (event: DragEvent) => { if (!event.defaultPrevented && event.dataTransfer?.types.includes('Files')) event.preventDefault(); });
    win.addEventListener('drop', (event: DragEvent) => { const files = [...(event.dataTransfer?.files ?? [])]; if (!files.length || handled(event, /["'`]drop["'`]|\bondrop\b/)) return; event.preventDefault(); void this.hand(files, own(event.target)); });
  }
  /** What goes along with the next line stays in sight until it has gone. */
  hold(list: readonly Gift[]): void {
    const at = document.getElementById('pt-hand');
    if (!at) return;
    this.note(list);
    const chips = document.createDocumentFragment();
    for (const gift of list) {
      const chip = document.createElement('span');
      const face = document.createElement('span');
      const drop = document.createElement('button');
      chip.className = 'pt-held';
      face.className = 'pt-gift';
      drop.type = 'button';
      drop.className = 'fa-solid fa-xmark';
      drop.title = '不递了';
      drop.addEventListener('click', () => this.page.port.takeBack(gift));
      void this.fill(face, gift.name);
      chip.append(face, drop);
      chips.append(chip);
    }
    at.replaceChildren(chips);
  }

  /** Takes raw file data out of a line on its way to the writer: the file itself goes along, the line keeps a short address. */
  async pack(text: string): Promise<string> {
    if (!text.includes('data:') && !text.includes('blob:')) return text;
    const pieces: string[] = [];
    let at = 0;
    const give = async (blob: Blob) => { const kind = blob.type.split('/')[0]; const gift = await this.page.port.give(blob, `${({ image: '图片', audio: '语音', video: '视频' } as Record<string, string>)[kind ?? ''] ?? '文件'}.${EXT[blob.type] ?? blob.type.split('/')[1]?.replace(/\W.*$/, '') ?? 'bin'}`); this.note([gift]); pieces.push(`gift://${encodeURIComponent(gift.name)}`); };
    // Preserve encounter order and repeated occurrences, including mixed data: and blob: attachments.
    for (const match of text.matchAll(new RegExp(`${DATA.source}|${HELD.source}`, 'g'))) {
      const all = match[0];
      pieces.push(text.slice(at, match.index));
      at = match.index + all.length;
      if (match[2]) {
        const raw = atob(match[2].replace(/=+$/, ''));
        await give(new Blob([Uint8Array.from(raw, (char) => char.charCodeAt(0))], { type: match[1] }));
      } else {
        const src = all.split('#')[0]!;
        const own = [...this.urls].find(([, url]) => src === url.split('#')[0]);
        if (own) { pieces.push(`gift://${encodeURIComponent(own[0])}`); continue; }
        const blob = blobOf(src);
        if (blob) await give(blob);
        else { pieces.push(all); this.page.toast('warning', '一项临时附件已无法读取，原引用仍保留在文中。'); }
      }
    }
    pieces.push(text.slice(at));
    return pieces.join('');
  }
}
