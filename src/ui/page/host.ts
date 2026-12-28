/** Keeps one card page alive for the open story: builds its frame, answers its calls, passes on what changed. */
import { redact } from '../../sandbox/diagnostics';
import CODE from 'inline:../../page/main.ts';
import { PORTS, type PageHandle, type PageMode, type PagePort, type PageReport, type PageShape } from '../../page/port';
import type { AppApi, AppOp, ArtAsk, CardView, EffectivePackMeta, Gift, PageBoot, PageNote, StoryView } from '../../shared/api';
import type { Faces } from '../../shared/face';
import type { Link } from '../bridge/link';
import { BOOT } from '../bridge/link';
import { gather, PIECE } from '../store/media';
import { pageLibs } from './libs';

export interface PageDesk {
  link: Link;
  /** Sends the player's line the same way the panel's own composer does. */
  send(action: string, options: { swipeOf?: number; notes?: PageNote[] }): Promise<void>;
  ask(task: number, story: string): Promise<void>;
  /** What is on the tray right now, by id. */
  tray(): number[];
  takeBack(gift: Gift): Promise<void>;
  /** How the player arranged the page of this card. */
  shape(pack: string): PageShape;
  arrange(pack: string, next: PageShape): void;
  give(file: Blob, name: string, mod?: string, story?: StoryView): Promise<Gift>;
  save(name: string, data: Blob): Promise<void>;
  gift(gift: Gift): Promise<string>;
  readonly art: { look(ask: ArtAsk): Promise<string> };
  show(gift: Gift): void;
  picked(files: File[]): void;
  draft(text: string): void;
  toast(level: string, text: string): void;
  copy(text: string): Promise<boolean>;
  sync(): void;
  changed(): void;
  theme(): string;
  avatars(card: CardView | null): Faces;
  people(): ReturnType<PagePort['people']>;
  playAs(id: string): Promise<boolean>;
  who(): void;
  faces(card: CardView | null): Promise<unknown>;
}

export type PageState = 'off' | 'loading' | 'ready' | 'failed';
const EMPTY: PageReport = { missing: [], errors: [], views: [], buttons: [], ready: false };
const KEEP_BYTES = 24_000_000;

/** File bytes by card version: reloading a page must not fetch megabytes again. */
class FileShelf {
  private readonly held = new Map<string, Promise<Uint8Array>>();
  private bytes = 0;
  constructor(private readonly link: Link) {}
  get(id: string, version: string, name: string, revision = '', reviewVersion?: string): Promise<Uint8Array> {
    const key = JSON.stringify([id, version, reviewVersion, revision, name]);
    const known = this.held.get(key);
    if (known) return known;
    const made = gather((offset) => this.link.call('pack.file', { id, version, reviewVersion, name, offset, limit: PIECE }));
    this.held.set(key, made);
    void made.then((data) => { this.bytes += data.length; for (const [old] of this.held) { if (this.bytes < KEEP_BYTES || old === key) break; const gone = this.held.get(old)!; this.held.delete(old); void gone.then((item) => { this.bytes -= item.length; }); } }, () => this.held.delete(key));
    return made;
  }
}

/** The card may reach only the places it declared, even when another installed card is allowed more. */
export function pagePolicy(card: CardView['csp'], panel: Record<string, string[] | undefined>): { policy: string; blocked: string[] } {
  const allowed = (key: keyof CardView['csp']) => (card[key] ?? []).filter((item) => !Object.keys(panel).length || (panel[key] ?? []).includes(item));
  const blocked = (Object.keys(card) as (keyof CardView['csp'])[]).flatMap((key) => (card[key] ?? []).filter((item) => Object.keys(panel).length > 0 && !(panel[key] ?? []).includes(item)));
  const resource = allowed('resourceDomains').join(' ');
  const connect = allowed('connectDomains').join(' ');
  const frame = allowed('frameDomains').join(' ');
  const line = (name: string, own: string, more: string) => `${name} ${own}${more ? ` ${more}` : ''}`;
  return { blocked: [...new Set(blocked)], policy: ["default-src 'none'", line('script-src', "'unsafe-inline' data: blob:", resource), line('style-src', "'unsafe-inline' data: blob:", resource), line('img-src', 'data: blob:', resource), line('font-src', 'data: blob:', resource), line('media-src', 'data: blob:', resource), line('connect-src', 'data: blob:', [connect, resource].filter(Boolean).join(' ')), line('frame-src', 'data: blob:', frame), 'worker-src blob:'].join('; ') };
}

/** The page's code is handed over as a node's text: written into markup it would need escaping that a script of this size cannot be trusted to survive. */
const CODE_KEY = '__PARADISE_PAGE_CODE__';
const page = (policy: string) => `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy.replace(/"/g, '&quot;')}"><meta name="viewport" content="width=device-width,initial-scale=1"><title>原卡页面</title></head><body><script>{const at=document.createElement('script');at.textContent=parent[${JSON.stringify(CODE_KEY)}];document.body.append(at);at.remove()}</script></body></html>`;

const omitted = (story: StoryView): string[] => Object.values(story.mods ?? {}).flatMap((mod) => {
  const ids = (mod.view as { omitPanels?: string[] } | undefined)?.omitPanels;
  return mod.on && Array.isArray(ids) ? ids : [];
});

export class PageHost {
  readonly box = document.createElement('div');
  state: PageState = 'off';
  report: PageReport = EMPTY;
  blocked: string[] = [];
  problem = '';
  private frame: HTMLIFrameElement | null = null;
  private handle: PageHandle | null = null;
  private key = '';
  private mode: PageMode | null = null;
  private view: string | null = null;
  private round = 0;
  private stamp = '';
  private refreshing: Promise<void> | null = null;
  private stale = false;
  private readonly files: FileShelf;
  private readonly ports: Map<string, PagePort>;

  constructor(private readonly desk: PageDesk) {
    this.files = new FileShelf(desk.link);
    this.box.className = 'pt-page-box';
    (window as unknown as Record<string, string>)[CODE_KEY] = CODE;
    this.ports = ((window as unknown as Record<string, Map<string, PagePort>>)[PORTS] ??= new Map());
  }

  /** Separate the lifetime of the page from the lifetime of revision-bound resources. */
  resource(pack: { id: string; version: string }, name: string, effective?: EffectivePackMeta): Promise<Uint8Array> {
    return this.files.get(pack.id, pack.version, name, effective?.viewStamp ?? effective?.stamp, effective?.reviewVersion);
  }

  static readonly keyOf = (story: StoryView): string => `${story.id}|${story.card?.id}@${story.card?.version}|${omitted(story).join(",")}`;

  /** Brings up the page for this story; a page already up for it is kept as it is. */
  async open(story: StoryView, storyStamp: string): Promise<void> {
    const key = PageHost.keyOf(story);
    if (this.key === key && this.state !== 'failed') return;
    this.close();
    if (!story.card) return;
    this.key = key;
    this.stamp = storyStamp;
    this.state = 'loading';
    this.report = EMPTY;
    this.problem = '';
    this.desk.changed();
    const round = this.round;
    try {
      const [boot] = await Promise.all([this.desk.link.call('page.boot', { story: story.id }), this.desk.faces(story.card)]);
      if (round === this.round) this.mount(story, { ...boot, effective: boot.effective ?? story.effective ?? story.card.effective, dynamicViews: boot.dynamicViews ?? story.dynamicViews ?? story.card.dynamicViews, omitPanels: omitted(story) });
    } catch (error) { if (round === this.round) this.fail((error as Error).message); }
  }

  private mount(story: StoryView, boot: PageBoot): void {
    const round = this.round;
    const name = `pt-page-${crypto.randomUUID().slice(0, 8)}`;
    const { policy, blocked } = pagePolicy(story.card!.csp, BOOT.csp);
    this.blocked = blocked;
    const { desk } = this;
    const { link } = desk;
    const onPage = () => { if (round !== this.round) throw new Error('页面已切换，操作仍属于原故事'); };
    let resources = boot.effective;
    const port: PagePort = {
      boot, libs: pageLibs(), mode: this.mode ?? 'page', view: this.view, css: desk.theme(), avatars: desk.avatars(story.card), people: () => desk.people(), playAs: (id) => desk.playAs(id), who: () => desk.who(), shape: desk.shape(boot.pack.id), arrange: (next) => { port.shape = next; desk.arrange(boot.pack.id, next); }, tray: story.tray, takeBack: (gift) => void desk.takeBack(gift),
      call: <K extends AppOp>(op: K, input: Omit<AppApi[K]['in'], 'story'>) => {
        // PagePort supplies the original baseline, operation and turn. Flushes stay bound to this story.
        return link.call(op, { ...input, story: story.id } as AppApi[K]['in']);
      },
      file: (file) => this.resource(boot.pack, file, resources), art: (ask) => desk.art.look(ask),
      send: (action, options = {}) => { onPage(); return desk.send(action, options); },
      draft: (text) => { if (round === this.round) desk.draft(text); },
      ask: (title, prompts, schema, signal, want) => { onPage(); return this.ask(story.id, title, prompts, schema, signal, want); }, give: (file, name) => desk.give(file, name, undefined, story), save: (name, data) => void desk.save(name, data), gift: (gift) => desk.gift(gift), show: (gift) => desk.show(gift), picked: (files) => desk.picked(files),
      toast: (level, text) => desk.toast(level, text), link: (url) => { void link.open(url).then((done) => { if (!done) desk.toast('warning', `没能打开链接：${url}`); }); }, copy: (text) => desk.copy(text), touch: () => desk.sync(),
      failed: (reason) => { if (round === this.round) this.fail(reason); },
      report: (state) => { if (round !== this.round) return; resources = state.effective ?? resources; this.report = state; if (state.ready && this.state === 'loading') this.state = 'ready'; desk.changed(); },
      attach: (handle) => { if (round !== this.round) return; this.handle = handle; this.worn = ''; this.held = ''; this.faces(desk.avatars(story.card)); handle.focus(this.mode, this.view); if (this.stale) { this.stale = false; void this.refresh(); } },
    };
    this.ports.set(name, port);
    const frame = document.createElement('iframe');
    frame.name = name;
    frame.title = `${boot.pack.title} 的界面`;
    frame.className = 'pt-page-frame';
    frame.allow = 'autoplay; clipboard-write; fullscreen';
    let loads = 0;
    frame.addEventListener('load', () => {
      if (round !== this.round) return;
      loads += 1;
      if (loads === 1) {
        if (!this.handle && !frame.contentWindow) this.fail('当前宿主无法嵌入原卡页面');
        return;
      }
      // The card reloaded its own window: bring it back up from the story as it stands now.
      this.key = '';
      void this.open(story, this.stamp);
    });
    frame.srcdoc = page(policy);
    this.frame = frame;
    this.box.replaceChildren(frame);
  }

  private fail(problem: string): void { this.state = 'failed'; this.problem = problem; this.desk.changed(); }

  private readonly asking = new Map<string, AbortController>();
  stopWaiting(story: string, task: number): void { this.asking.get(JSON.stringify([story, task]))?.abort(); }

  private async ask(story: string, title: string, prompts: { role: string; content: string }[], schema: unknown, signal: AbortSignal, want: 'text' | 'image' | 'search' = 'text'): Promise<{ text: string; files: Gift[] }> {
    signal.throwIfAborted();
    const { task } = await this.desk.link.call('page.ask', { story, title, prompts, schema: (schema ?? null) as never, files: this.desk.tray(), want });
    const key = JSON.stringify([story, task]);
    const control = new AbortController();
    this.asking.set(key, control);
    const cancel = () => void this.desk.link.call('task.cancel', { story, id: task }).then(() => this.desk.sync(), (error: Error) => this.desk.toast('error', error.message));
    if (signal.aborted) cancel();
    signal.addEventListener('abort', cancel, { once: true });
    try {
      signal.throwIfAborted();
      await this.desk.ask(task, story);
      for (let wait = 900; ; wait = Math.min(3000, wait * 1.15)) {
        await new Promise((resolve) => setTimeout(resolve, wait));
        signal.throwIfAborted();
        control.signal.throwIfAborted();
        const answer = await this.desk.link.call('page.answer', { story, task });
        signal.throwIfAborted();
        control.signal.throwIfAborted();
        if (answer.done) return { text: answer.text, files: answer.files };
      }
    } finally { this.asking.delete(key); signal.removeEventListener('abort', cancel); }
  }

  show(mode: PageMode | null, view: string | null): void {
    if (this.mode === mode && this.view === view) return;
    this.mode = mode;
    this.view = view;
    this.handle?.focus(mode, view);
  }

  /** The story moved on: give the page only the messages it has not seen. */
  notice(storyStamp: string): void { if (this.stamp === storyStamp || this.state === 'off') return; this.stamp = storyStamp; if (this.handle) void this.refresh(); else this.stale = true; }
  private async refresh(): Promise<void> {
    if (this.refreshing) { this.stale = true; return; }
    const { handle, round } = this;
    if (!handle) return;
    const story = this.key.split('|')[0]!;
    this.refreshing = (async () => {
      do { this.stale = false; const next = await this.desk.link.call('page.refresh', { story, known: handle.stamps() }); if (round !== this.round) return; await handle.refresh(next); } while (this.stale);
    })().catch((error: Error) => { if (round === this.round) {
      this.stamp = ''; // Retry the same revision on the next sync, even if no other fields changed.
      this.desk.toast('warning', `原卡页面没有跟上 · ${redact(error.message)}`);
    } }).finally(() => { if (round === this.round) this.refreshing = null; });
    await this.refreshing;
  }

  press(button: string, scriptId?: string): Promise<boolean> { return this.handle?.press(button, scriptId) ?? Promise.resolve(false); }
  style(css: string): void { this.handle?.style(css); }
  private worn = '';
  faces(avatars: Faces): void { const next = JSON.stringify(avatars); if (this.handle && next !== this.worn) { this.worn = next; this.handle.faces(avatars); } }
  private drawn = 0;
  /** The library of the card's pictures changed. */
  art(rev: number): void { if (rev !== this.drawn) { this.drawn = rev; this.handle?.art(); } }
  /** Whether a fresh start would lose words the player has written on the page. */
  get typed(): boolean { return this.handle?.typed() ?? false; }
  private held = '';
  /** Keeps what the player is about to hand over in sight on the card's page too. */
  tray(list: Gift[]): void { const next = list.map((gift) => gift.id).join(); if (this.handle && next !== this.held) { this.held = next; this.handle.tray(list); } }
  get live(): boolean { return this.handle !== null; }

  reload(story: StoryView): void { const { stamp } = this; this.close(); void this.open(story, stamp); }
  close(): void {
    void this.handle?.flush().catch((error: Error) => this.desk.toast('warning', `原卡页面的改动未能全部保存 · ${redact(error.message)}`));
    if (this.frame) this.ports.delete(this.frame.name);
    this.round += 1;
    this.refreshing = null; this.frame = null; this.handle = null; this.key = ''; this.state = 'off'; this.report = EMPTY; this.blocked = []; this.stale = false;
    this.box.replaceChildren();
  }
}
