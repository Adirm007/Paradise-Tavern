/**
 * Remembers what the agent already has in front of it. Within one conversation epoch every document travels once;
 * afterwards only additions, line changes and withdrawals do.
 */
import { createHash } from 'node:crypto';
import type { SessionDB } from './db';

export interface Doc { id: string; title: string; text: string; label?: string }
export interface Parcel { doc: Doc; text: string; mode: 'full' | 'patch' }
export interface Delivery { parcels: Parcel[]; back: string[]; gone: { id: string; title: string }[]; known: number }

const digest = (text: string) => createHash('sha1').update(text).digest('hex').slice(0, 16);

/** Minimal line patch, or null when rewriting the document is the shorter way to say it. */
export function linePatch(before: string, after: string): string | null {
  const a = before.split('\n');
  const b = after.split('\n');
  if (a.length > 1200 || b.length > 1200) return null;
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
  const left = a.slice(head, a.length - tail);
  const right = b.slice(head, b.length - tail);
  if (left.length * right.length > 400_000) return null;
  const table = Array.from({ length: left.length + 1 }, () => new Uint16Array(right.length + 1));
  for (let i = left.length - 1; i >= 0; i -= 1) for (let j = right.length - 1; j >= 0; j -= 1) table[i]![j] = left[i] === right[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
  const out: string[] = [];
  for (let i = 0, j = 0; i < left.length || j < right.length;) {
    if (i < left.length && j < right.length && left[i] === right[j]) { i += 1; j += 1; } else if (j < right.length && (i === left.length || table[i]![j + 1]! >= table[i + 1]![j]!)) { if (right[j]!.trim()) out.push(`+ ${right[j]}`); j += 1; } else { if (left[i]!.trim()) out.push(`- ${left[i]}`); i += 1; }
  }
  const text = out.join('\n');
  return text.length < after.length * 0.55 ? text : null;
}

export class Courier {
  private readonly sent = new Map<string, { hash: string; title: string; active: boolean; body: string }>();
  constructor(private readonly db: SessionDB, readonly epoch: number) {
    for (const row of db.all('SELECT doc_id, hash, title, active, body FROM docs_sent WHERE epoch = ?', epoch)) this.sent.set(String(row.doc_id), { hash: String(row.hash), title: String(row.title), active: Boolean(row.active), body: String(row.body) });
  }

  knows(id: string, text?: string): boolean { const entry = this.sent.get(id); return Boolean(entry) && (text === undefined || entry!.hash === digest(text)); }

  /** What to say about this set of documents; ids sharing `scope` that are missing from it count as withdrawn. */
  compare(docs: Doc[], scope: string[]): Delivery {
    const out: Delivery = { parcels: [], back: [], gone: [], known: 0 };
    const present = new Set<string>();
    for (const doc of docs) {
      if (!doc.text.trim() || present.has(doc.id)) continue;
      present.add(doc.id);
      const before = this.sent.get(doc.id);
      if (!before) { out.parcels.push({ doc, text: doc.text, mode: 'full' }); continue; }
      if (before.hash === digest(doc.text)) { out.known += 1; if (!before.active) out.back.push(doc.title); continue; }
      const patch = before.body ? linePatch(before.body, doc.text) : null;
      out.parcels.push(patch ? { doc, text: patch, mode: 'patch' } : { doc, text: doc.text, mode: 'full' });
    }
    for (const [id, entry] of this.sent) if (entry.active && !present.has(id) && scope.some((prefix) => id.startsWith(prefix))) out.gone.push({ id, title: entry.title });
    return out;
  }

  mark(docs: Doc[], keepBody = true): void {
    for (const doc of docs) {
      const entry = { hash: digest(doc.text), title: doc.title, active: true, body: keepBody ? doc.text : '' };
      this.sent.set(doc.id, entry);
      this.db.run('INSERT OR REPLACE INTO docs_sent (epoch, doc_id, hash, title, active, body) VALUES (?, ?, ?, ?, 1, ?)', this.epoch, doc.id, entry.hash, doc.title, entry.body);
    }
  }

  /** Records which of the documents in scope are in force right now. */
  settle(active: Iterable<string>, scope: string[]): void {
    const now = new Set(active);
    for (const [id, entry] of this.sent) {
      if (!scope.some((prefix) => id.startsWith(prefix)) || entry.active === now.has(id)) continue;
      entry.active = now.has(id);
      this.db.run('UPDATE docs_sent SET active = ? WHERE epoch = ? AND doc_id = ?', entry.active ? 1 : 0, this.epoch, id);
    }
  }

  /** The conversations plugins keep for themselves count downwards from zero; they are left alone. */
  forgetOlder(): void { this.db.run('DELETE FROM docs_sent WHERE epoch > 0 AND epoch < ?', this.epoch); }
}

/** Packs parts into pages; a part longer than a page is split at line breaks. */
export function paginate(parts: { text: string; docs: Doc[] }[], size: number): { text: string; docs: Doc[] }[] {
  const pages: { text: string; docs: Doc[] }[] = [];
  let page = { text: '', docs: [] as Doc[] };
  const flush = () => { if (page.text.trim()) pages.push(page); page = { text: '', docs: [] }; };
  for (const part of parts) {
    if (!part.text.trim()) continue;
    if (page.text && page.text.length + part.text.length > size) flush();
    let rest = part.text;
    while (rest.length > size) {
      const cut = Math.max(rest.lastIndexOf('\n', size), Math.floor(size * 0.6));
      page.text += (page.text ? '\n\n' : '') + rest.slice(0, cut);
      rest = rest.slice(cut);
      flush();
    }
    page.text += (page.text ? '\n\n' : '') + rest;
    page.docs.push(...part.docs);
  }
  flush();
  return pages;
}
