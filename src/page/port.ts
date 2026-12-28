/** What the panel hands to a card's page, and what the page hands back. Both sides live on one origin. */
import type { AppApi, AppOp, ArtAsk, Gift, PageBaseline, PageBoot, PageDelta, PageNote, PageRefresh, PageWriteResult } from '../shared/api';
import type { Faces } from '../shared/face';
import type { Persona } from '../shared/persona';

export type Input<K extends AppOp> = Omit<AppApi[K]['in'], 'story'>;
export type PageMode = 'page' | 'view' | 'opening';
export interface PageOperation { baseline: PageBaseline; opId: string }
export interface PageEdits extends PageOperation { changes: PageDelta[]; kind: 'page.state' | 'page.keep' }

/** Omit legacy trees entirely. A host without delta support must not treat an empty placeholder as a replacement. */
export async function writePage(port: PagePort, { kind, ...edit }: PageEdits): Promise<PageWriteResult> {
  if (kind === 'page.state') {
    const input = { ...edit, rev: edit.baseline.rev, by: port.boot.pack.title };
    return port.call(kind, input as Input<'page.state'>);
  }
  const result = await port.call(kind, edit);
  if (!result) throw new Error('未收到变量差量回执，已保留本地操作');
  return result;
}

export function pressPage(port: PagePort, button: string, operation: PageOperation & { scriptId?: string }) {
  const input = { button, ...operation, turnToken: operation.baseline.turnToken };
  return port.call('press', input);
}

/** One face of the icon library, by the name style sheets ask for it. */
export interface IconFace { family: string; weight: string; /** Characters it covers, when not all. */ range: string; file: string; data: Uint8Array<ArrayBuffer> }
/** Library code that has to run inside each frame's own realm, plus the icon fonts as bytes. */
export interface PageLibs { jquery: string; jqueryUi: string; jqueryUiCss: string; touch: string; vue: string; vueRouter: string; faCss: string; icons: IconFace[] }

/** How the player arranged this card's page. Nothing set means the page decides by the room it has. */
export interface PageShape { width?: number | 'full'; /** Buttons kept beside the message box; unset until the player chooses. */ pins?: string[]; open?: boolean; hinted?: boolean }

export interface PageReport { story?: string; effective?: PageBoot['effective']; dynamicViews?: PageBoot['dynamicViews']; missing: string[]; errors: string[]; /** Panels that are on the page right now. */ views: string[]; buttons: { script: string; name: string }[]; ready: boolean }

export interface PagePort {
  boot: PageBoot;
  libs: PageLibs;
  mode: PageMode;
  view: string | null;
  css: string;
  avatars: Faces;
  /** Everyone the player keeps, and which of them this story is told as. */
  people(): { list: Persona[]; now: string; usual: string; faces: Record<string, string> };
  /** Plays on as one of them. */
  playAs(id: string): Promise<boolean>;
  /** Opens the panel's own way of picking who to be. */
  who(): void;
  shape: PageShape;
  /** Remembers how this card's page is arranged. */
  arrange(next: PageShape): void;
  /** What goes along with the next line. */
  tray: Gift[];
  takeBack(gift: Gift): void;
  call<K extends AppOp>(op: K, input: Input<K>): Promise<AppApi[K]['out']>;
  file(name: string): Promise<Uint8Array>;
  /** Where a picture or a sound of the card can be shown from, by its name or its old path; empty when there is none. */
  art(ask: ArtAsk): Promise<string>;
  /** The player's line: staged on the server and handed to the writer. */
  send(action: string, options?: { swipeOf?: number; notes?: PageNote[] }): Promise<void>;
  draft(text: string): void;
  /** A request the card wants a model for; answered by the agent through the task queue, with its real tools. */
  ask(title: string, prompts: { role: string; content: string }[], schema: unknown, signal: AbortSignal, want?: 'text' | 'image' | 'search'): Promise<{ text: string; files: Gift[] }>;
  /** Puts a file on the tray; everything on the tray goes along with the next line or request, whoever sends it. */
  give(file: Blob, name: string): Promise<Gift>;
  /** Something the card offers for download. */
  save(name: string, data: Blob): void;
  /** Local address of something handed over earlier. */
  gift(gift: Gift): Promise<string>;
  show(gift: Gift): void;
  picked(files: File[]): void;
  toast(level: string, text: string): void;
  link(url: string): void;
  copy(text: string): Promise<boolean>;
  /** The story changed through the page: the panel should look again now. */
  touch(): void;
  report(state: PageReport): void;
  failed(reason: string): void;
  attach(handle: PageHandle): void;
}

export interface PageHandle {
  refresh(next: PageRefresh): Promise<void>;
  stamps(): string[];
  /** `null` while the player is looking at something else. */
  focus(mode: PageMode | null, view: string | null): void;
  press(button: string, scriptId?: string): Promise<boolean>;
  style(css: string): void;
  faces(avatars: Faces): void;
  tray(list: Gift[]): void;
  /** More is known about the card's pictures than when the page was painted. */
  art(): void;
  /** The player has written something here that a fresh start would lose. */
  typed(): boolean;
  flush(): Promise<void>;
}

export const PORTS = '__PARADISE_PAGES__';
