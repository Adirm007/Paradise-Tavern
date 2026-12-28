/**
 * Makes a frame feel like a host frame under the panel's content policy. The policy refuses `eval`, blob scripts and
 * blob frames, so those requests are answered with inline equivalents; browser storage is a view on the story's own.
 */
import { transformModule } from '../sandbox/module-transform';

type Win = any;
type Dict = Record<string, any>;

export interface RealmHost {
  readonly storage: Record<string, string>;
  kept(): void;
  /** Modules served from inside: null when the address should be fetched as written. */
  builtin(win: Win, specifier: string): Dict | null;
  source(code: string): Dict | null;
  toast(level: string, text: string): void;
  link(url: string): void;
  copy(text: string): Promise<boolean>;
  dialog(kind: 'confirm' | 'prompt', text: string, value: string): Promise<string | null>;
  /** The player chose files in one of the card's own pickers. */
  picked(files: File[]): void;
  /** The card offers something for download. */
  save(name: string, data: Blob): void;
  fail(where: string, error: unknown): void;
}

const blobs = new Map<string, Blob>();
export const blobOf = (url: string): Blob | undefined => blobs.get(url);
let serial = 0;

const isInline = (url: string) => /^(?:blob|data):/i.test(url);
function dataText(url: string): { type: string; bytes: Uint8Array } | null {
  const match = /^data:([^,;]*)((?:;[^,;]*)*),([\s\S]*)$/i.exec(url);
  if (!match) return null;
  if (/;\s*base64/i.test(match[2]!)) { const raw = atob(match[3]!.replace(/\s/g, '')); return { type: match[1] || 'text/plain', bytes: Uint8Array.from(raw, (ch) => ch.charCodeAt(0)) }; }
  let text = match[3]!;
  try { text = decodeURIComponent(text); } catch { /* already plain */ }
  return { type: match[1] || 'text/plain', bytes: new TextEncoder().encode(text) };
}
async function inlineText(url: string): Promise<string | null> {
  const data = dataText(url);
  if (data) return new TextDecoder().decode(data.bytes);
  const blob = blobs.get(url);
  return blob ? blob.text() : null;
}

/** Runs classic code in a window right now. Returns false when it did not parse. */
export function inject(win: Win, code: string): boolean {
  const { document } = win;
  const mark = `__pt_ran_${++serial}`;
  const script = document.createElement('script');
  script.textContent = `window.${mark}=1;${code}`;
  (document.head ?? document.documentElement).appendChild(script);
  script.remove();
  const ran = Boolean(win[mark]);
  delete win[mark];
  return ran;
}

export function runModule(win: Win, code: string): Promise<Dict> {
  return new Promise((resolve, reject) => {
    const slot = `__pt_mod_${++serial}`;
    win[slot] = { resolve: (value: Dict) => { delete win[slot]; resolve(value ?? {}); }, reject: (error: unknown) => { delete win[slot]; reject(error); } };
    let body: string;
    try { body = transformModule(code).code; } catch (error) { delete win[slot]; reject(error); return; }
    if (!inject(win, `(async()=>{"use strict";${body}\n})().then(window.${slot}.resolve,window.${slot}.reject);`)) { delete win[slot]; reject(new SyntaxError('模块代码没有通过解析')); }
  });
}

const STATIC = /(?:^|[;\n}{)]|\*\/)\s*(?:import\s*(?:["']|[\w$*{][^;'"()]*\bfrom\s*["'])|export\s+(?:default|const|let|var|function|class|async|\{|\*))/;
/** A module script's text with static imports sent through the loader; everything else is left exactly as written. */
export function moduleText(code: string): string {
  if (!STATIC.test(code)) return code;
  try { return transformModule(code).body; } catch { return code; }
}

function storageView(host: RealmHost, box: () => Record<string, string>, persist: boolean): Storage {
  const keys = () => Object.keys(box()).filter((key) => !key.startsWith('$'));
  const has = (key: string) => Object.prototype.hasOwnProperty.call(box(), key);
  const api: Dict = {
    getItem: (key: string) => (has(String(key)) ? box()[String(key)]! : null),
    setItem: (key: string, value: unknown) => { if (box()[String(key)] === String(value)) return; box()[String(key)] = String(value); if (persist) host.kept(); },
    removeItem: (key: string) => { if (!has(String(key))) return; delete box()[String(key)]; if (persist) host.kept(); },
    clear: () => { keys().forEach((key) => delete box()[key]); if (persist) host.kept(); }, key: (index: number) => keys()[index] ?? null,
  };
  return new Proxy(api, {
    get: (target, key) => (key === 'length' ? keys().length : typeof key === 'string' && key in target ? target[key] : typeof key === 'string' && has(key) ? box()[key] : undefined),
    set: (_target, key, value) => { api.setItem(String(key), value); return true; }, deleteProperty: (_target, key) => { api.removeItem(String(key)); return true; }, has: (_target, key) => has(String(key)) || key in api,
    ownKeys: () => keys(), getOwnPropertyDescriptor: (_target, key) => (typeof key === 'string' && has(key) ? { enumerable: true, configurable: true, writable: true, value: box()[key] } : undefined),
  }) as unknown as Storage;
}

const session: Record<string, string> = {};
const allowed = new Set<string>();
const typed = new Map<string, string>();

/** Puts every stand-in onto one window. Safe to call once per realm, before any of its scripts run. */
export function equip(win: Win, host: RealmHost): void {
  if (win.__pt_ready) return;
  Object.defineProperty(win, '__pt_ready', { value: true });
  const define = (name: string, value: unknown) => { try { Object.defineProperty(win, name, { value, configurable: true, writable: true }); } catch { /* a browser that will not let go of it */ } };
  const { document } = win;
  // Embedded pages may not register `unload`; `pagehide` fires at the same moment.
  const listen = win.addEventListener;
  define('addEventListener', function (this: unknown, type: string, ...rest: unknown[]) { return listen.call(this ?? win, type === 'unload' ? 'pagehide' : type, ...rest); });
  document.addEventListener('change', (event: any) => { const { target } = event; if (target?.type === 'file' && target.files?.length && !target.dataset?.ptOwn) host.picked([...target.files]); }, true);

  define('localStorage', storageView(host, () => host.storage, true));
  define('sessionStorage', storageView(host, () => session, false));

  // -- Blob and data addresses --------------------------------------------------------------------
  const make = win.URL.createObjectURL.bind(win.URL);
  const drop = win.URL.revokeObjectURL.bind(win.URL);
  win.URL.createObjectURL = (object: Blob) => { const url = make(object) as string; if (typeof object?.text === 'function') blobs.set(url, object); return url; };
  win.URL.revokeObjectURL = (url: string) => { win.setTimeout(() => { blobs.delete(url); drop(url); }, 20_000); };

  // -- Downloads: the host blocks them, so what a card offers is written down by the server instead --------
  const keep = (link: HTMLAnchorElement): boolean => {
    const { href } = link;
    if (!link.hasAttribute('download') || !isInline(href)) return false;
    const data = dataText(href);
    const blob = blobs.get(href) ?? (data ? new Blob([data.bytes as Uint8Array<ArrayBuffer>], { type: data.type }) : null);
    if (!blob) return false;
    host.save(link.download || '未命名', blob);
    return true;
  };
  document.addEventListener('click', (event: MouseEvent) => { const link = (event.target as Element | null)?.closest?.('a[download]') as HTMLAnchorElement | null; if (link && !event.defaultPrevented && keep(link)) event.preventDefault(); });
  // Most cards press a link that was never put on the page, where no listener hears it.
  const anchor = win.HTMLAnchorElement.prototype;
  const press = win.HTMLElement.prototype.click;
  anchor.click = function (this: HTMLAnchorElement) { if (this.isConnected || !keep(this)) press.call(this); };
  const send = win.EventTarget.prototype.dispatchEvent;
  anchor.dispatchEvent = function (this: HTMLAnchorElement, event: Event) { return event.type === 'click' && !this.isConnected && keep(this) ? true : send.call(this, event); };

  const settle = (element: Element, ok: boolean) => element.dispatchEvent(new win.Event(ok ? 'load' : 'error'));
  const connected = async (element: Element) => { for (let round = 0; round < 600 && !element.isConnected; round += 1) await new Promise((resolve) => setTimeout(resolve, 16)); return element.isConnected; };
  const fill = async (element: any, url: string) => {
    const text = await inlineText(url);
    if (text === null) { settle(element, false); return; }
    if (element.tagName === 'IFRAME') { element.srcdoc = text; return; }
    if (!(await connected(element))) return;
    if (element.tagName === 'LINK') { const style = document.createElement('style'); style.textContent = text; element.after(style); settle(element, true); return; }
    if (/module/i.test(element.type)) { importer(win, host)(url).then(() => settle(element, true), (error) => { host.fail('模块脚本', error); settle(element, false); }); return; }
    element.textContent = text;
    settle(element, true);
  };
  const reroute = (type: string, property: string) => {
    const proto = win[type]?.prototype;
    const native = proto && Object.getOwnPropertyDescriptor(proto, property);
    if (!native?.set) return;
    const held = new WeakMap<object, string>();
    Object.defineProperty(proto, property, {
      configurable: true, enumerable: native.enumerable, get() { return held.get(this) ?? native.get!.call(this); },
      set(value: unknown) { const url = String(value); if (!isInline(url) || (type === 'HTMLLinkElement' && !/stylesheet/i.test(this.rel))) { held.delete(this); native.set!.call(this, value); return; } held.set(this, url); void fill(this, url); },
    });
  };
  reroute('HTMLScriptElement', 'src'); reroute('HTMLIFrameElement', 'src'); reroute('HTMLLinkElement', 'href');
  const setAttribute = win.Element.prototype.setAttribute;
  win.Element.prototype.setAttribute = function (this: any, name: string, value: string) { if (isInline(String(value)) && ((/^src$/i.test(name) && /^(?:SCRIPT|IFRAME)$/.test(this.tagName)) || (/^href$/i.test(name) && this.tagName === 'LINK'))) { this[name.toLowerCase()] = value; return; } setAttribute.call(this, name, value); };
  new win.MutationObserver((records: MutationRecord[]) => { for (const record of records) for (const node of record.addedNodes as unknown as any[]) { const list = node.nodeType !== 1 ? [] : [node, ...node.querySelectorAll('iframe[src^="blob:"],link[href^="blob:"]')]; for (const item of list) if ((item.tagName === 'IFRAME' && /^blob:/.test(item.getAttribute('src') ?? '')) || (item.tagName === 'LINK' && /^blob:/.test(item.getAttribute('href') ?? ''))) { const url = item.getAttribute('src') ?? item.getAttribute('href'); item.removeAttribute(item.tagName === 'IFRAME' ? 'src' : 'href'); void fill(item, url); } } }).observe(document, { childList: true, subtree: true });

  const nativeFetch = win.fetch?.bind(win);
  const here = win.parent.location.origin;
  win.fetch = async (input: any, init?: RequestInit) => {
    const url = String(input?.url ?? input);
    const data = dataText(url);
    if (data) return new win.Response(data.bytes, { headers: { 'content-type': data.type } });
    const blob = blobs.get(url);
    if (blob) return new win.Response(blob, { headers: { 'content-type': blob.type } });
    // Paths on the host's own server have nothing behind them here; answering at once lets the card try its next source.
    if (!/^https?:\/\//i.test(url) || url.startsWith(`${here}/`)) return new win.Response('', { status: 404, statusText: 'Not Found' });
    return nativeFetch(input, init);
  };

  // -- Code from text -------------------------------------------------------------------------------
  const build = (names: string[], body: string): unknown => {
    const slot = `__pt_fn_${++serial}`;
    if (!inject(win, `window.${slot}=function anonymous(${names.join(',')}\n){\n${body}\n};`)) throw new win.SyntaxError('代码没有通过解析');
    const made = win[slot];
    delete win[slot];
    return made;
  };
  const NativeFunction = win.Function;
  const compile = (args: unknown[]) => build(args.slice(0, -1).map(String), String(args.at(-1) ?? ''));
  define('Function', new Proxy(NativeFunction, { apply: (_target, _self, args) => compile(args), construct: (_target, args) => compile(args) as object }));
  define('eval', (code: unknown) => {
    if (typeof code !== 'string') return code;
    const slot = `__pt_eval_${++serial}`;
    try { if (inject(win, `window.${slot}=(${code}\n);`)) return win[slot]; } finally { delete win[slot]; }
    if (!inject(win, code)) throw new win.SyntaxError('代码没有通过解析');
    return undefined;
  });
  for (const name of ['setTimeout', 'setInterval']) { const native = win[name].bind(win); define(name, (fn: unknown, ...rest: unknown[]) => native(typeof fn === 'string' ? () => { inject(win, fn); } : fn, ...rest)); }

  define('Worker', class InlineWorker extends win.EventTarget {
    onmessage: ((event: MessageEvent) => void) | null = null;
    onerror: ((event: Event) => void) | null = null;
    private frame: any = null;
    private queue: unknown[] = [];
    private live: any = null;
    constructor(url: string) { super(); void inlineText(String(url)).then((code) => { if (code === null) { this.onerror?.(new win.Event('error')); return; } this.start(code); }); }
    private start(code: string) {
      this.frame = document.createElement('iframe');
      this.frame.style.display = 'none';
      document.documentElement.appendChild(this.frame);
      const inner = this.frame.contentWindow;
      equip(inner, host);
      const deliver = (data: unknown) => { const event = new win.MessageEvent('message', { data }); this.onmessage?.(event); (this as unknown as EventTarget).dispatchEvent(event); };
      inner.postMessage = (data: unknown) => win.setTimeout(() => deliver(data));
      inner.importScripts = () => undefined;
      this.live = inner;
      inject(inner, code);
      this.queue.splice(0).forEach((data) => this.postMessage(data));
    }
    postMessage(data: unknown) { if (!this.live) { this.queue.push(data); return; } const inner = this.live; win.setTimeout(() => { const event = new inner.MessageEvent('message', { data }); inner.onmessage?.(event); inner.dispatchEvent(event); }); }
    terminate() { this.frame?.remove(); this.live = null; }
  });

  // -- Questions to the player -------------------------------------------------------------------------
  const replay = () => { const target = win.event?.target; return target && typeof target.click === 'function' ? () => { if (target.isConnected) target.click(); } : null; };
  define('alert', (text: unknown) => host.toast('info', String(text ?? '')));
  // The frame may not open modal windows, so the answer is collected in the page and the click that asked is played again.
  define('confirm', (text: unknown) => {
    const key = String(text ?? '');
    if (allowed.delete(key)) return true;
    const again = replay();
    void host.dialog('confirm', key, '').then((answer) => { if (answer === null) return; allowed.add(key); again?.(); win.setTimeout(() => allowed.delete(key), 1500); });
    return false;
  });
  define('prompt', (text: unknown, value: unknown = '') => {
    const key = String(text ?? '');
    if (typed.has(key)) { const answer = typed.get(key)!; typed.delete(key); return answer; }
    const again = replay();
    void host.dialog('prompt', key, String(value ?? '')).then((answer) => { if (answer === null) return; typed.set(key, answer); again?.(); win.setTimeout(() => typed.delete(key), 1500); });
    return null;
  });
  define('open', (url: unknown) => { if (/^https?:/i.test(String(url))) host.link(String(url)); return null; });
  const clipboard = win.navigator.clipboard;
  try { Object.defineProperty(win.navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { if (!(await host.copy(String(text)))) throw new win.DOMException('复制被拒绝', 'NotAllowedError'); }, readText: () => (clipboard ? clipboard.readText() : Promise.reject(new win.DOMException('不可用', 'NotAllowedError'))), write: (items: unknown) => (clipboard ? clipboard.write(items) : Promise.reject(new win.DOMException('不可用', 'NotAllowedError'))) } }); } catch { /* the native one stays */ }
  win.document.addEventListener('click', (event: any) => { const anchor = event.target?.closest?.('a[href]'); if (anchor && /^https?:/i.test(anchor.href) && !event.defaultPrevented) { event.preventDefault(); host.link(anchor.href); } });

  define('__import', importer(win, host));
  inject(win, 'window.__pt_import=(url)=>import(url);');
}

const loaded = new WeakMap<object, Map<string, Promise<Dict>>>();
/** `import()` as card code sees it. */
export function importer(win: Win, host: RealmHost): (specifier: unknown) => Promise<Dict> {
  return (specifier) => {
    const name = String(specifier);
    const cache = loaded.get(win) ?? new Map<string, Promise<Dict>>();
    loaded.set(win, cache);
    const known = cache.get(name);
    if (known) return known;
    const load = async (): Promise<Dict> => {
      if (isInline(name)) { const code = await inlineText(name); if (code === null) throw new Error('模块地址已经失效'); return host.source(code) ?? runModule(win, code); }
      return host.builtin(win, name) ?? (win.__pt_import(name) as Promise<Dict>);
    };
    const made = load();
    cache.set(name, made);
    made.catch(() => cache.delete(name));
    return made;
  };
}
