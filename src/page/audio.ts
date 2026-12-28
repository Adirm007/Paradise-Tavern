/** The two playlists card scripts can drive: music and ambience. */
import { clone } from '../shared/host-kit';
import type { CardPage } from './main';

type Track = { title: string; url: string };
type Mode = 'repeat_one' | 'repeat_all' | 'shuffle' | 'play_one_and_stop';
interface Settings { enabled: boolean; mode: Mode; muted: boolean; volume: number }
export type Channel = 'bgm' | 'ambient';

const titled = (track: { title?: string; url: string }): Track => ({ title: track.title || track.url.split('/').at(-1)?.split('.').at(0) || track.url, url: track.url });

class Deck {
  list: Track[] = [];
  settings: Settings = { enabled: true, mode: 'repeat_all', muted: false, volume: 50 };
  private element: HTMLAudioElement | null = null;
  private wanted = false;

  constructor(private readonly page: CardPage) {}
  get src(): string { return this.element?.getAttribute('src') ?? ''; }
  get state() { const at = this.element; return { src: this.src, title: this.list.find((item) => item.url === this.src)?.title ?? '', playing: Boolean(at && !at.paused), progress: at && at.duration ? (at.currentTime / at.duration) * 100 : 0 }; }

  private get player(): HTMLAudioElement {
    if (this.element) return this.element;
    const made = this.element = new Audio();
    made.addEventListener('ended', () => this.next());
    made.addEventListener('error', () => { if (this.src) this.page.fail('音频', new Error(`放不出 ${this.src.slice(0, 160)}`)); });
    return made;
  }
  apply(): void { const at = this.player; at.volume = Math.min(1, Math.max(0, this.settings.volume / 100)); at.muted = this.settings.muted; if (!this.settings.enabled) at.pause(); else if (this.wanted && at.paused && this.src) this.start(); }
  private start(): void {
    this.wanted = true;
    if (!this.settings.enabled) return;
    this.player.play().catch(() => { const again = () => { document.removeEventListener('pointerdown', again, true); if (this.wanted) void this.player.play().catch(() => undefined); }; document.addEventListener('pointerdown', again, true); });
  }
  play(track?: { title?: string; url: string }): void {
    if (track) {
      const made = titled(track);
      const old = this.list.find((item) => item.title === made.title || item.url === made.url);
      if (old) Object.assign(old, made); else this.list.push(made);
      if (this.src !== made.url) this.player.src = made.url; else this.player.currentTime = 0;
    } else if (!this.src && this.list[0]) this.player.src = this.list[0].url;
    this.apply();
    if (this.src) this.start();
  }
  pause(): void { this.wanted = false; this.element?.pause(); }
  private next(): void {
    const { mode } = this.settings;
    if (mode === 'play_one_and_stop' || !this.list.length) { this.wanted = false; return; }
    const at = this.list.findIndex((item) => item.url === this.src);
    const pick = mode === 'repeat_one' ? at : mode === 'shuffle' ? Math.floor(Math.random() * this.list.length) : (at + 1) % this.list.length;
    this.play(this.list[Math.max(0, pick)]);
  }
}

export class AudioDecks {
  private readonly decks: Record<Channel, Deck>;
  constructor(private readonly page: CardPage) {
    this.decks = { bgm: new Deck(page), ambient: new Deck(page) };
    const kept = page.model.store.character.$audio as unknown as Partial<Record<Channel, { list: Track[]; settings: Settings }>> | undefined;
    for (const name of ['bgm', 'ambient'] as const) { const held = kept?.[name]; if (held) { this.decks[name].list = clone(held.list ?? []); Object.assign(this.decks[name].settings, held.settings); } }
  }
  private at(type: unknown): Deck { return this.decks[type === 'ambient' ? 'ambient' : 'bgm']; }
  private keep(): void { this.page.model.store.character.$audio = clone({ bgm: { list: this.decks.bgm.list, settings: this.decks.bgm.settings }, ambient: { list: this.decks.ambient.list, settings: this.decks.ambient.settings } }) as never; this.page.model.saveStore(); }

  readonly api = {
    playAudio: (type: Channel, track: { title?: string; url: string }) => { this.at(type).play(track); this.keep(); }, pauseAudio: (type: Channel) => this.at(type).pause(),
    getAudioList: (type: Channel) => clone(this.at(type).list), replaceAudioList: (type: Channel, list: { title?: string; url: string }[]) => { this.at(type).list = list.map(titled); this.keep(); }, appendAudioList: (type: Channel, list: { title?: string; url: string }[]) => { this.at(type).list.push(...list.map(titled)); this.keep(); },
    getAudioSettings: (type: Channel) => ({ ...this.at(type).settings }), setAudioSettings: (type: Channel, patch: Partial<Settings>) => { const deck = this.at(type); Object.assign(deck.settings, patch, patch.volume === undefined ? {} : { volume: Math.min(100, Math.max(0, patch.volume)) }); deck.apply(); this.keep(); }, getCurrentAudio: (type: Channel) => this.at(type).state,
    // The older names take one options object.
    audioPlay: (args: { type?: Channel; play?: string | boolean } = {}) => { if (String(args.play ?? 'true') === 'false') this.at(args.type).pause(); else this.at(args.type).play(); }, audioEnable: (args: { type?: Channel; state?: string } = {}) => { this.at(args.type).settings.enabled = String(args.state ?? 'true') !== 'false'; this.at(args.type).apply(); this.keep(); },
    audioImport: (args: { type?: Channel; play?: string }, url: string) => { const list = String(url).split(',').map((item) => item.trim()).filter(Boolean).map((item) => titled({ url: item })); this.at(args.type).list.push(...list); if (String(args.play ?? 'true') !== 'false' && list[0]) this.at(args.type).play(list[0]); this.keep(); }, audioSelect: (args: { type?: Channel }, url: string) => { this.at(args.type).play({ url: String(url).trim() }); this.keep(); },
    audioMode: (args: { type?: Channel; mode?: string } = {}) => { const names: Record<string, Mode> = { repeat: 'repeat_all', random: 'shuffle', single: 'repeat_one', stop: 'play_one_and_stop' }; this.at(args.type).settings.mode = names[args.mode ?? ''] ?? (args.mode as Mode) ?? 'repeat_all'; this.keep(); },
  };
}
