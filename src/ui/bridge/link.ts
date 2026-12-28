/** The panel's line to the host application and, through it, to the local server. */
import { App, applyDocumentTheme } from '@modelcontextprotocol/ext-apps';
import { APP_TOOL, type AppApi, type AppResult } from '../../shared/api';
import { encode } from '../store/media';

export interface PanelBoot { build: string; csp: Record<string, string[] | undefined> }
declare global { interface Window { __PT_BOOT__?: PanelBoot | string } }
export const BOOT: PanelBoot = typeof window.__PT_BOOT__ === 'object' ? window.__PT_BOOT__ : { build: 'dev', csp: {} };

export class LinkDown extends Error {}
const PIECE = 900_000;

type Input<K extends keyof AppApi> = AppApi[K]['in'];
type Output<K extends keyof AppApi> = AppApi[K]['out'];

export class Link {
  private readonly app = new App({ name: 'paradise-tavern', version: '1' }, {}, { autoResize: false });
  /** Resolves once the handshake is over, one way or the other; nothing may be asked before that. */
  private opened: () => void = () => undefined;
  private readonly open_ = new Promise<void>((resolve) => { this.opened = resolve; });
  onContext: ((context: Record<string, unknown>) => void) | null = null;
  /** The host shows this panel because a tool named a story. */
  onStory: ((id: string | null) => void) | null = null;

  async connect(): Promise<void> {
    const { app } = this;
    app.ontoolinput = () => undefined;
    app.ontoolresult = (result) => { const story = (result.structuredContent as { story?: string | null } | undefined)?.story; this.onStory?.(story ?? null); };
    app.onhostcontextchanged = (context) => { if (context.theme) applyDocumentTheme(context.theme); this.onContext?.(context as Record<string, unknown>); };
    try { await Promise.race([app.connect(), new Promise((_resolve, reject) => { setTimeout(() => reject(new LinkDown('宿主没有回应，请关掉这个面板再打开一次')), 15_000); })]); } finally { this.opened(); }
    const context = app.getHostContext();
    if (context?.theme) applyDocumentTheme(context.theme);
    if (context) this.onContext?.(context as Record<string, unknown>);
  }

  /** Global views belong to no conversation, so there is nobody to hand a line to. */
  get canSpeak(): boolean { return Boolean(this.app.getHostCapabilities()?.message); }

  private async raw(op: string, args: unknown): Promise<AppResult> {
    await this.open_;
    const reply = await this.app.callServerTool({ name: APP_TOOL, arguments: { op, args: args as Record<string, unknown> } }).catch((error: Error) => { throw new LinkDown(`与本地服务的连接断了：${error.message}`); });
    const answer = reply.structuredContent as AppResult | undefined;
    if (answer) return answer;
    const text = (reply.content as { type: string; text?: string }[] | undefined)?.map((item) => item.text ?? '').join('\n') ?? '';
    throw new LinkDown(text || '本地服务没有给出答复');
  }

  async call<K extends keyof AppApi>(op: K, input: Input<K>): Promise<Output<K>> {
    const answer = await this.raw(op, input);
    if (!answer.ok) throw new Error(answer.error);
    if (!('parts' in answer)) return answer.data as Output<K>;
    const { id, count } = answer.parts;
    const parts: string[] = [];
    for (let index = 0; index < count; index++) parts.push(await this.call('part', { id, index }));
    return JSON.parse(parts.join('')) as Output<K>;
  }

  async upload(file: Blob, name: string, progress?: (done: number) => void): Promise<string> {
    const id = `up-${crypto.randomUUID().slice(0, 13)}`;
    const total = Math.max(1, Math.ceil(file.size / PIECE));
    for (let index = 0; index < total; index++) {
      const bytes = new Uint8Array(await file.slice(index * PIECE, (index + 1) * PIECE).arrayBuffer());
      await this.call('upload', { id, index, total, name, data: encode(bytes) });
      progress?.((index + 1) / total);
    }
    return id;
  }

  /** Says a short line in the owning conversation. False when the host refused or there is no conversation. */
  async say(text: string, fresh = false): Promise<boolean> {
    if (!this.canSpeak) return false;
    try { const reply = await this.app.sendMessage({ role: 'user', content: [{ type: 'text', text }], ...(fresh ? { _meta: { 'com.google.antigravity/message': { target: 'new' } } } : {}) }); return !reply.isError; } catch { return false; }
  }
  async open(url: string): Promise<boolean> { try { const reply = await this.app.openLink({ url }); return !reply.isError; } catch { return false; } }
  /** Shows a local file in the host's own viewer; false when the host has none. */
  async reveal(path: string): Promise<boolean> {
    const uri = `file:///${path.replace(/\\/g, '/').replace(/^\/+/, '').split('/').map((part, index) => (index === 0 && /^[A-Za-z]:$/.test(part) ? part : encodeURIComponent(part))).join('/')}`;
    try { const reply = await (this.app as unknown as { request(message: unknown, schema: unknown): Promise<{ isError?: boolean }> }).request({ method: 'com.google.antigravity/toggle-aux-pane', params: { tabType: 'fileView', uri } }, { parse: (value: unknown) => value, safeParse: (value: unknown) => ({ success: true, data: value }) }); return !reply?.isError; } catch { return false; }
  }
}
