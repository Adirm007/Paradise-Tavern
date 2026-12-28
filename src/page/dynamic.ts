/** A revision's optional HTML runs in an opaque frame. Only declared bindings cross its private port. */
import type { CheckRecord, Json } from '../shared/api';

interface Data { resources: Record<string, Json>; fields: Record<string, Json>; data?: Json; actions: string[]; revisionId?: string }
interface Draft {
  fields: [string, string, boolean?][];
  scroll: [string, number, number][];
}
type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
const controls = () => [...document.querySelectorAll<Control>('input:not([type=password],[type=file],[type=hidden]),textarea,select')];
const key = (el: HTMLElement, index: number) => el.id || el.getAttribute('name') || String(index);
function snapshot(): Draft {
  const fields = controls().map((el, i): Draft['fields'][number] => [key(el, i), el.value, el instanceof HTMLInputElement ? el.checked : undefined]);
  const scroll: Draft['scroll'] = [['', scrollX, scrollY]];
  document.querySelectorAll<HTMLElement>('[id]').forEach((el) => { if (el.scrollTop || el.scrollLeft) scroll.push([el.id, el.scrollLeft, el.scrollTop]); });
  return { fields, scroll };
}
function restore(draft: Draft) {
  const entries = [...draft.fields];
  controls().forEach((el, i) => {
    const at = entries.findIndex(([id]) => id === key(el, i));
    if (at < 0) return;
    const [, value, checked] = entries.splice(at, 1)[0];
    el.value = value;
    if (el instanceof HTMLInputElement && checked !== undefined) el.checked = checked;
  });
  requestAnimationFrame(() => draft.scroll.forEach(([id, x, y]) => (id ? document.getElementById(id) : window)?.scrollTo(x, y)));
}
let sequence = 0;
const pending = new Map<number, { resolve: (result: CheckRecord) => void; reject: (error: Error) => void }>();
const ticket = document.currentScript?.getAttribute('data-ticket');
const { port1: channel, port2 } = new MessageChannel();
const bridge = {
  current: undefined as Data | undefined,
  check: async (action: string, params: Json = {}, opId = crypto.randomUUID()) => {
    const id = ++sequence;
    return new Promise<CheckRecord>((resolve, reject) => {
      pending.set(id, { resolve, reject });
      try { channel.postMessage({ kind: 'check', id, action, params, opId }); }
      catch (error) { pending.delete(id); reject(error); }
    });
  },
};
Object.assign(window, { PT: bridge });

function paint(node: HTMLElement, fields: Data['fields']) {
  const path = node.dataset.ptPath!;
  const value = Object.hasOwn(fields, path) ? fields[path] : undefined;
  const text = typeof value === 'string' ? value : JSON.stringify(value) ?? '—';
  if (node instanceof HTMLInputElement && node.type === 'checkbox') node.checked = !!value;
  else if (node instanceof HTMLInputElement && node.type === 'radio') node.checked = node.value === text;
  else if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement || node instanceof HTMLSelectElement) {
    if (node.type !== 'file' && document.activeElement !== node && node.value !== text) node.value = value === undefined ? '' : text;
  } else if (node.textContent !== text) node.textContent = text;
}
function refresh(root: ParentNode) {
  const detail = bridge.current;
  if (!detail) return;
  if (root instanceof HTMLElement && root.hasAttribute('data-pt-path')) paint(root, detail.fields);
  root.querySelectorAll<HTMLElement>('[data-pt-path]').forEach(node => paint(node, detail.fields));
}
document.addEventListener('DOMContentLoaded', () => {
  // A panel may create its bound controls in a refresh listener or mount them later.
  new MutationObserver(records => {
    for (const item of records) {
      if (item.type === 'attributes' && item.target instanceof HTMLElement && item.target.hasAttribute('data-pt-path')) refresh(item.target);
      for (const node of item.addedNodes) if (node instanceof HTMLElement) refresh(node);
    }
  }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-pt-path'] });
  parent.postMessage(ticket, '*', [port2]);
  channel.onmessage = ({ data }) => {
    if (data.kind === 'save') channel.postMessage({ kind: 'draft', draft: snapshot() });
    if (data.kind === 'result') {
      const waiting = pending.get(data.id);
      if (data.error) waiting?.reject(new Error(data.error));
      else waiting?.resolve(data.result);
      pending.delete(data.id);
    }
    if (data.kind !== 'update') return;
    const detail: Data = { resources: bridge.current?.resources ?? {}, ...data.detail };
    bridge.current = detail;
    if (data.draft) restore(data.draft);
    refresh(document);
    dispatchEvent(new CustomEvent('pt:refresh', { detail }));
  };
}, { once: true });
