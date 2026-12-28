/** The card's pictures and sounds, by address and by name. What is wanted in one breath goes out as one question; every address is tried once, and where none opens nothing is shown. */
import type { ArtAsk, OfCard } from '../../shared/api';
import { artKey, kindOf } from '../../shared/art';
import type { Link } from '../bridge/link';
import { encode, gather, loadImage, PIECE, shrink } from './media';

/** How long names are gathered before they are asked for together. */
const BREATH = 30;
/** Below this a picture is its own reduced copy. */
const SMALL = 40_000;
const SIDE = 288;
/** What did not open may do so later: a site that was down, a network that was gone. */
const SULK = 5 * 60_000;
/** How long to wait with a question nobody answered. */
const AGAIN = 4000;

const seatKey = ({ name, use, who }: ArtAsk): string => [use, artKey(who ?? ''), artKey(name)].join('|');
const playable = (url: string, film: boolean): Promise<string> => new Promise((resolve, reject) => { const at = document.createElement(film ? 'video' : 'audio'); at.preload = 'metadata'; at.onloadedmetadata = () => resolve(url); at.onerror = () => reject(new Error(film ? '影像打不开' : '声音打不开')); at.src = url; });

/** One name somebody wants: what is known of it now, and who still waits to hear. */
interface Seat { ask: ArtAsk; url: string; known: boolean; waiting: ((url: string) => void)[] }
export interface Opening { /** Whose shelf an address of ours lies on; the open story's card when left out. */ of?: OfCard; /** A reduced copy will do. */ small?: boolean; sound?: boolean }

export class ArtShelf {
  private readonly urls = new Map<string, Promise<string>>();
  private readonly seats = new Map<string, Seat>();
  private readonly wanted = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private story = '';
  private rev = 0;
  private timer = 0;
  /** Addresses that were on the page and turned out to show nothing, for a while. Replaced whenever it changes. */
  lost: ReadonlySet<string> = new Set();

  constructor(private readonly link: Link) {}

  readonly subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private say(): void { for (const listener of [...this.listeners]) listener(); }
  lose(url: string): void {
    if (!url || this.lost.has(url)) return;
    this.lost = new Set([...this.lost, url]);
    setTimeout(() => { if (this.lost.has(url)) { this.lost = new Set([...this.lost].filter((item) => item !== url)); this.say(); } }, SULK);
    this.say();
  }

  // -- By address -----------------------------------------------------------------------------------------

  /** Something the page can show. Rejects when nothing opens there. */
  open(src: string, { of = { story: this.story }, small = false, sound = false }: Opening = {}): Promise<string> {
    if (/^(?:blob|data):/i.test(src)) return Promise.resolve(src);
    const far = /^https?:/i.test(src);
    // Only what lies in a card file needs to be told apart by card: the other names of ours say what they hold.
    const key = [small && !far ? 'small' : '', src.startsWith('pack:') ? of.story ?? of.packId : '', src].join('|');
    const known = this.urls.get(key);
    if (known) return known;
    const film = kindOf(src) === 'video';
    const made = far ? (sound || film ? playable(src, film) : loadImage(src).then(() => src)) : this.fetch(src, of, small);
    this.urls.set(key, made);
    made.catch(() => { setTimeout(() => this.urls.delete(key), SULK); });
    return made;
  }
  private async fetch(src: string, of: OfCard, small: boolean): Promise<string> {
    let head: { mime: string; thin?: true } | undefined;
    const bytes = await gather(async (offset) => { const part = await this.link.call('art.get', { ...of, src, offset, limit: PIECE, ...(small ? { small } : {}) }); head ??= part; return part; });
    let blob = new Blob([bytes], { type: head!.mime });
    if (small && !head!.thin && bytes.length > SMALL && blob.type.startsWith('image/')) {
      const thin = await shrink(blob, SIDE, SIDE).catch(() => blob);
      if (thin.size < blob.size) { blob = thin; if (src.startsWith('art:')) void thin.arrayBuffer().then((data) => this.link.call('art.small', { src, data: encode(new Uint8Array(data)) })).catch(() => undefined); }
    }
    return URL.createObjectURL(blob);
  }
  /** The first of several addresses that opens. */
  async first(srcs: readonly string[], how?: Opening): Promise<{ url: string; src: string | null }> {
    for (const src of srcs) try { return { url: await this.open(src, how), src }; } catch { /* the next one, then */ }
    return { url: '', src: null };
  }
  /** Says how a guess turned out, so the right address comes first from now on. */
  tell(src: string | null, ask?: ArtAsk, of: OfCard = { story: this.story }): void { if (of.story || of.packId) void this.link.call('art.tried', { ...of, tries: [{ src, ...(ask ? { ask } : {}) }] }).catch(() => undefined); }

  // -- By name --------------------------------------------------------------------------------------------------

  /** Empty until it is there, and for good when there is none. */
  peek(ask: ArtAsk): string { return this.seats.get(seatKey(ask))?.url ?? ''; }
  want(ask: ArtAsk): void {
    const key = seatKey(ask);
    if (!this.story || !artKey(ask.name) || this.seats.has(key)) return;
    this.seats.set(key, { ask, url: '', known: false, waiting: [] });
    this.gather([key]);
  }
  /** The same for whoever can wait. */
  look(ask: ArtAsk): Promise<string> {
    this.want(ask);
    const seat = this.seats.get(seatKey(ask));
    return !seat || seat.known ? Promise.resolve(seat?.url ?? '') : new Promise((resolve) => { seat.waiting.push(resolve); });
  }
  private gather(keys: Iterable<string>): void { for (const key of keys) this.wanted.add(key); if (!this.timer && this.wanted.size) this.timer = window.setTimeout(() => { this.timer = 0; void this.breathe(); }, BREATH); }
  private async breathe(): Promise<void> {
    const { story, rev } = this;
    const keys = [...this.wanted].slice(0, 400);
    for (const key of keys) this.wanted.delete(key);
    this.gather([]);
    const seats = keys.flatMap((key) => this.seats.get(key) ?? []);
    if (!seats.length) return;
    const found = await this.link.call('art.find', { story, asks: seats.map((seat) => seat.ask) }).catch(() => null);
    if (!found) {
      // Nobody answered: what is on the page stays there, and the question is put once more in a while.
      for (const seat of seats) for (const tell of seat.waiting.splice(0)) tell(seat.url);
      setTimeout(() => { if (story === this.story) this.gather(keys); }, AGAIN);
      return;
    }
    await Promise.all(seats.map(async (seat, index) => {
      const hit = found[index];
      const { url, src } = hit ? await this.first(hit.src, { sound: seat.ask.use === 'sound' }) : { url: '', src: null };
      const here = story === this.story;
      if (here && hit && (hit.guessed || (src && src !== hit.src[0]))) this.tell(src, hit.guessed ? seat.ask : undefined);
      // More became known meanwhile: the answer to the question put since then is the one that counts.
      if (here && rev !== this.rev) return;
      seat.known = true;
      for (const tell of seat.waiting.splice(0)) tell(url);
      if (here && seat.url !== url) { seat.url = url; this.say(); }
    }));
  }

  /** Called whenever the story was looked at. Another story starts afresh; anything new about its pictures has every name asked for once more, and whoever asks meanwhile waits for that answer. */
  follow(story: string, rev: number): void {
    if (story !== this.story) { for (const { waiting } of this.seats.values()) for (const tell of waiting) tell(''); this.seats.clear(); this.wanted.clear(); this.lost = new Set(); this.story = story; this.rev = rev; this.say(); return; }
    if (rev === this.rev) return;
    this.rev = rev;
    for (const seat of this.seats.values()) seat.known = false;
    this.gather(this.seats.keys());
  }
}
