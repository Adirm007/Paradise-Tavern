/** Frames: one per piece of front-end code in a message, one per card script. Same ids, globals and sizing as on the original host. */
import type { Owner } from './events';
import { inject, moduleText } from './realm';
import type { CardPage } from './main';
import type { CodeFrame } from './render';
import type { IconFace } from './port';
import { TEMPLATE_CLIENT } from './template';

type Win = any;
export interface FrameOwner extends Owner { kind: 'page' | 'message' | 'script'; name: string; message: number | null; script: string | null; view: string | null }
interface Spec { owner: FrameOwner; code: string }

const BASE = '*,*::before,*::after{box-sizing:border-box}html,body{margin:0!important;padding:0;overflow:hidden!important;max-width:100%!important}';

/** `100vh` inside a frame that grows with its content would chase its own tail; it means the reader's window instead. */
function viewportUnits(code: string): string {
  const fix = (value: string) => value.replace(/(\d+(?:\.\d+)?)vh\b/gi, (_all, amount: string) => (Number(amount) === 100 ? 'var(--TH-viewport-height)' : `calc(var(--TH-viewport-height) * ${Number(amount) / 100})`));
  return code
    .replace(/(min-height\s*:\s*)([^;{}"'`]*?\d+(?:\.\d+)?vh)/gi, (_all, head: string, value: string) => head + fix(value))
    .replace(/(\.style\.minHeight\s*=\s*(["'`]))([\s\S]*?vh)(\2)/gi, (_all, head: string, _q, value: string, tail: string) => head + fix(value) + tail)
    .replace(/(setProperty\s*\(\s*(["'])min-height\2\s*,\s*(["'`]))([\s\S]*?vh)(\3\s*\))/gi, (_all, head: string, _q, _p, value: string, tail: string) => head + fix(value) + tail);
}

const modules = (code: string) => code.replace(/(<script\b[^>]*\btype\s*=\s*["']?module["']?[^>]*>)([\s\S]*?)(<\/script>)/gi, (all, open: string, body: string, close: string) => (/\ssrc\s*=/i.test(open) || !body.trim() ? all : open + moduleText(body).replace(/<\/script/gi, '<\\/script') + close));
const page = (body: string, head: string) => `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><script>parent.__PT.enter(window)</script>${head}</head><body>${body}</body></html>`;

const ICONS = /\bfa-(?:solid|regular|brands|[a-z])|\bfa[srb]\b|Font ?Awesome/;
/** Code that brings in more of the page once it runs. */
const FETCHES = /\.load\s*\(|\bfetch\s*\(|\bimport\s*[("'{*\w]|<(?:script|link)\b[^>]*\s(?:src|href)\s*=/;
/** Adds icon faces to a window as bytes. No address is involved, so no policy has a say. */
export function wearIcons(win: Win, faces: readonly IconFace[], wanted: (face: IconFace) => boolean): void {
  for (const face of faces) if (wanted(face)) try { win.document.fonts.add(new win.FontFace(face.family, face.data, { weight: face.weight, display: 'block', ...(face.range ? { unicodeRange: face.range } : {}) })); } catch { /* a window on its way out */ }
}
/** The faces a piece of code can ask for, so a frame decodes one font instead of nineteen. */
const facesFor = (code: string) => (face: IconFace): boolean => (/7/.test(face.family) || code.includes(face.family)) && (face.file === 'solid-900' || !/7/.test(face.family) || (face.file === 'regular-400' ? /\bfa-regular\b|\bfar\b|\bfa-r\b/ : /\bfa-brands\b|\bfab\b|\bfa-b\b/).test(code));

const WIDGETS = ['accordion', 'autocomplete', 'button', 'checkboxradio', 'controlgroup', 'datepicker', 'dialog', 'draggable', 'droppable', 'menu', 'mouse', 'progressbar', 'resizable', 'selectable', 'selectmenu', 'slider', 'sortable', 'spinner', 'tabs', 'tooltip', 'position', 'disableSelection', 'uniqueId', 'switchClass'];

/** Puts a global on a window that is only built when something asks for it. */
export function lazy(win: Win, names: string[], build: () => void): void {
  const drop = () => { for (const name of names) delete win[name]; };
  for (const name of names) Object.defineProperty(win, name, { configurable: true, enumerable: true, get() { drop(); build(); return win[name]; }, set(value) { delete win[name]; win[name] = value; } });
}

export class Frames {
  private readonly specs = new WeakMap<HTMLIFrameElement, Spec>();
  private readonly owners = new WeakMap<object, FrameOwner>();
  readonly live = new Set<HTMLIFrameElement>();
  private readonly watcher: IntersectionObserver;
  private readonly later = new WeakMap<Element, () => void>();

  constructor(private readonly host: CardPage) {
    this.watcher = new IntersectionObserver((entries) => { for (const entry of entries) if (entry.isIntersecting) { this.watcher.unobserve(entry.target); this.later.get(entry.target)?.(); this.later.delete(entry.target); } }, { rootMargin: '1200px 0px' });
    window.addEventListener('resize', () => { for (const frame of this.live) this.viewport(frame); });
  }

  // -- Entering a frame ------------------------------------------------------------------------------

  /** Called by the first script of every frame, before any card code runs. */
  enter = (win: Win): void => {
    const frame = win.frameElement as HTMLIFrameElement | null;
    const spec = frame && this.specs.get(frame);
    if (!frame || !spec) return;
    this.host.equip(win);
    this.owners.set(win, spec.owner);
    this.globals(win, spec.owner);
    this.host.gallery.watch(win);
    win.addEventListener('pagehide', () => { if (this.owners.get(win) === spec.owner) this.host.release(spec.owner); });
    win.addEventListener('error', (event: ErrorEvent) => { if (event.message && !/ResizeObserver loop/.test(event.message)) this.host.fail(spec.owner.name, event.error ?? new Error(event.message)); });
    for (const name of ['pointerdown', 'keydown']) win.addEventListener(name, () => this.host.model.wake(), true);
    win.addEventListener('input', this.host.wrote, true);
    win.addEventListener('unhandledrejection', (event: PromiseRejectionEvent) => this.host.fail(spec.owner.name, event.reason));
    if (spec.owner.kind === 'message') { this.viewport(frame, win); this.icons(win, spec.code); this.host.gifts.listen(win, () => spec.code); win.document.addEventListener('DOMContentLoaded', () => this.measure(frame, win)); }
  };

  private icons(win: Win, code: string): void {
    const { faCss, icons } = this.host.port.libs;
    if (ICONS.test(code)) { wearIcons(win, icons, facesFor(code)); return; }
    if (!FETCHES.test(code)) return;
    // Its markup comes from elsewhere: wait for the first icon to turn up.
    const watch = new win.MutationObserver(() => {
      if (!win.document.querySelector('[class*="fa-"],.fas,.far,.fab')) return;
      watch.disconnect();
      const style = win.document.createElement('style');
      style.textContent = faCss;
      win.document.head.prepend(style);
      wearIcons(win, icons, (face) => /7/.test(face.family));
    });
    watch.observe(win.document, { childList: true, subtree: true });
    win.addEventListener('pagehide', () => watch.disconnect(), { once: true });
  }

  ownerOf(win: Win): FrameOwner | undefined { return this.owners.get(win); }

  globals(win: Win, owner: FrameOwner): void {
    const { host } = this;
    const { libs } = host.port;
    const own = win as Record<string, any>;
    for (const name of ['_', 'YAML', 'showdown', 'toastr', 'z', 'EjsTemplate', 'JSON5', 'DOMPurify']) own[name] = (window as Win)[name];
    if (owner.kind !== 'page') {
      Object.assign(own, { __VUE_OPTIONS_API__: true, __VUE_PROD_DEVTOOLS__: false, __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: false });
      Object.defineProperty(win, 'SillyTavern', { configurable: true, get: () => host.context.merged, set: () => undefined });
      Object.defineProperty(win, 'Mvu', { configurable: true, get: () => ((window as Win).Mvu ? host.mvu(owner) : undefined), set: () => undefined });
      Object.defineProperty(win, 'extension_settings', { configurable: true, get: () => host.context.api.extensionSettings });
    }
    const helper = host.helper(win, owner);
    Object.assign(own, helper);
    own.TavernHelper = helper;
    const command = (text: string) => helper.triggerSlash(/^\s*\//.test(text) ? text : `/${text}`);
    Object.assign(own, { STscript: command, stscript: command, callGenerate: host.flow.callGenerate, CallGenerate: host.flow.callGenerate });
    if (owner.kind !== 'page') { win.document.documentElement.style.setProperty('--xb-user-avatar', `url("${host.port.avatars.user}")`); win.document.documentElement.style.setProperty('--xb-char-avatar', `url("${host.port.avatars.char}")`); inject(win, TEMPLATE_CLIENT); }
    lazy(win, ['Vue'], () => { inject(win, libs.vue); });
    lazy(win, ['VueRouter'], () => { void win.Vue; inject(win, libs.vueRouter); });
    if (owner.kind === 'script') { Object.defineProperty(win, '$', { configurable: true, get: () => (window as Win).$, set(value) { Object.defineProperty(win, '$', { configurable: true, writable: true, value }); } }); Object.defineProperty(win, 'jQuery', { configurable: true, get: () => (window as Win).jQuery, set(value) { Object.defineProperty(win, 'jQuery', { configurable: true, writable: true, value }); } }); return; }
    if (owner.kind === 'message') lazy(win, ['$', 'jQuery'], () => { inject(win, libs.jquery); this.widgets(win); });
  }

  /** jQuery UI joins a window's jQuery the first time one of its widgets is used. */
  widgets(win: Win): void {
    const $ = win.jQuery;
    if (!$?.fn || $.ui) return;
    const { libs } = this.host.port;
    const names = WIDGETS.filter((name) => !(name in $.fn));
    const drop = () => { for (const name of names) delete $.fn[name]; delete $.ui; delete $.widget; delete $.datepicker; };
    const load = () => {
      drop();
      const style = win.document.createElement('style');
      style.dataset.pt = 'jquery-ui';
      style.textContent = libs.jqueryUiCss;
      win.document.head.prepend(style);
      inject(win, libs.jqueryUi);
      inject(win, libs.touch);
    };
    const hook = (target: any, name: string) => Object.defineProperty(target, name, { configurable: true, enumerable: false, get() { load(); return target[name]; }, set(value) { delete target[name]; target[name] = value; } });
    for (const name of names) hook($.fn, name);
    for (const name of ['ui', 'widget', 'datepicker']) hook($, name);
  }

  // -- Sizes ------------------------------------------------------------------------------------------

  private viewport(frame: HTMLIFrameElement, win: Win = frame.contentWindow): void { win?.document?.documentElement?.style.setProperty('--TH-viewport-height', `${window.innerHeight}px`); }
  private measure(frame: HTMLIFrameElement, win: Win): void {
    const { body } = win.document;
    if (!body) return;
    let waiting = false;
    const apply = () => { waiting = false; if (!frame.isConnected) return; const height = body.scrollHeight; if (height > 0 && frame.style.height !== `${height}px`) frame.style.height = `${height}px`; };
    const soon = () => { if (waiting) return; waiting = true; win.requestAnimationFrame(apply); };
    new win.ResizeObserver(soon).observe(body);
    apply();
  }

  // -- Message frames ----------------------------------------------------------------------------------

  private make(spec: Spec, id: string): HTMLIFrameElement {
    const frame = document.createElement('iframe');
    frame.id = id;
    frame.name = id;
    frame.allow = 'fullscreen; autoplay; clipboard-write; clipboard-read';
    frame.setAttribute('allowfullscreen', '');
    frame.setAttribute('frameborder', '0');
    frame.loading = 'eager';
    this.specs.set(frame, spec);
    return frame;
  }

  /** Replaces the code placeholders a message was painted with by live frames. */
  message(index: number, text: HTMLElement, list: CodeFrame[], eager: boolean): void {
    text.querySelectorAll<HTMLElement>('pre[data-pt-code]').forEach((hole, order) => {
      const item = list[Number(hole.dataset.ptCode)];
      if (!item) return;
      const id = `TH-message--${index}--${order}`;
      const owner: FrameOwner = { id, name: id, kind: 'message', native: false, message: index, script: null, view: item.view };
      const box = document.createElement('div');
      box.className = 'TH-render';
      if (item.view) box.dataset.view = item.view;
      hole.replaceWith(box);
      const start = () => {
        const frame = this.make({ owner, code: item.code }, id);
        const code = modules(/min-height|minHeight/i.test(item.code) ? viewportUnits(item.code) : item.code);
        const icons = ICONS.test(code) ? `<style>${this.host.port.libs.faCss}</style>` : '';
        const faces = `<style>${BASE}.user_avatar,.user-avatar,.xb-user-avatar{background-image:url("${this.host.port.avatars.user}")}.char_avatar,.char-avatar,.xb-char-avatar{background-image:url("${this.host.port.avatars.char}")}.xb-avatar,.xb-user-avatar,.xb-char-avatar{display:inline-block;width:36px;height:36px;border-radius:50%;background-size:cover;background-position:center}</style>`;
        frame.addEventListener('load', () => { void this.host.bus.emit('message_iframe_render_ended', id); this.host.changed(); });
        void this.host.bus.emit('message_iframe_render_started', id);
        frame.srcdoc = page(code, faces + icons);
        this.live.add(frame);
        box.replaceChildren(frame);
      };
      if (eager) start(); else { box.style.minHeight = '60px'; this.later.set(box, () => { box.style.minHeight = ''; start(); }); this.watcher.observe(box); }
    });
  }

  clear(holder: Element): void {
    holder.querySelectorAll<HTMLIFrameElement>('iframe').forEach((frame) => { this.live.delete(frame); const owner = frame.contentWindow && this.owners.get(frame.contentWindow); if (owner) this.host.release(owner); });
  }
  /** A state update must not restart a card script, clear its form or move its scroll position. */
  update(): void {
    const { boot, model } = this.host;
    const detail = { effective: boot.effective, dynamicViews: boot.dynamicViews, state: model.tree() };
    const publish = (win: Window) => win.dispatchEvent(new CustomEvent('pt:refresh', { detail }));
    publish(window);
    for (const frame of this.live) if (frame.contentWindow && this.owners.has(frame.contentWindow)) publish(frame.contentWindow);
  }

  // -- Script frames --------------------------------------------------------------------------------------

  script(record: { id: string; title: string; native: boolean }, source: string): Promise<void> {
    const name = `TH-script--${record.title}--${record.id}`;
    const owner: FrameOwner = { id: `script:${record.id}`, name, kind: 'script', native: record.native, message: null, script: record.id, view: null };
    const code = moduleText(source.replace(/^\s*```(?:\w+)?\n([\s\S]*?)\n```\s*$/, '$1'));
    const frame = this.make({ owner, code }, name);
    frame.style.display = 'none';
    return new Promise((resolve) => {
      const done = () => resolve();
      frame.addEventListener('load', () => {
        const inner = frame.contentWindow as Win;
        if (!inner || inner.__pt_code) { done(); return; }
        inner.__pt_code = true;
        const script = inner.document.createElement('script');
        script.type = 'module';
        script.textContent = `${code}\n;window.__pt_done?.();`;
        inner.__pt_done = done;
        script.addEventListener('error', done);
        // Code that does not parse never reaches its last line.
        inner.addEventListener('error', done);
        inner.document.body.append(script);
        script.addEventListener('load', done, { once: true });
      });
      frame.srcdoc = page('', '');
      this.live.add(frame);
      document.body.append(frame);
    });
  }
}
