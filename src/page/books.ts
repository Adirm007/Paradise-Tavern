/** Lore books as card scripts see them. The card's own book lives in the engine; extra ones a script makes live with the story. */
import { clone } from '../shared/host-kit';
import { equalJson } from '../shared/values';
import type { CardPage } from './main';

type Dict = Record<string, any>;
interface Binding { additional: string[]; chat: string | null; global: string[] }

const defaults = (): Dict => ({
  name: '新条目', enabled: true, strategy: { type: 'constant', keys: [], keys_secondary: { logic: 'and_any', keys: [] }, scan_depth: 'same_as_global' }, position: { type: 'at_depth', role: 'system', depth: 4, order: 100 }, content: '',
  probability: 100, recursion: { prevent_incoming: true, prevent_outgoing: true, delay_until: null }, effect: { sticky: null, cooldown: null, delay: null }, extra: {},
});
const pattern = (key: unknown) => { const found = typeof key === 'string' ? /^\/([\s\S]+)\/([a-z]*)$/i.exec(key) : null; if (!found) return key; try { return new RegExp(found[1]!, found[2]); } catch { return key; } };
const written = (key: unknown) => (typeof key === 'object' && key ? String(key) : key);
const opened = (entry: Dict): Dict => { const copy = clone(entry); copy.strategy.keys = (copy.strategy.keys ?? []).map(pattern); copy.strategy.keys_secondary.keys = (copy.strategy.keys_secondary?.keys ?? []).map(pattern); return copy; };
function closed(entry: Dict): Dict {
  const base = defaults();
  const strategy = { ...base.strategy, ...entry.strategy, keys: (entry.strategy?.keys ?? []).map(written), keys_secondary: { ...base.strategy.keys_secondary, ...entry.strategy?.keys_secondary, keys: (entry.strategy?.keys_secondary?.keys ?? []).map(written) } };
  return clone({ ...base, ...entry, strategy, position: { ...base.position, ...entry.position }, recursion: { ...base.recursion, ...entry.recursion }, effect: { ...base.effect, ...entry.effect } });
}

/** Extra books that are bound to the card sit in the engine beside the main one, far above its own numbers. */
const FAR = 5_000_000;
const room = (name: string) => { let hash = 2166136261; for (const ch of name) hash = Math.imul(hash ^ ch.codePointAt(0)!, 16777619) >>> 0; return FAR + (hash % 4000) * 10_000; };

export class Books {
  readonly main: string;
  private loaded: Promise<Dict[]> | null = null;

  constructor(private readonly page: CardPage) { this.main = String(page.boot.card.book || page.boot.card.name || page.boot.pack.title); }

  private get extra(): Record<string, Dict[]> { return (this.page.model.store.character.$books ??= {}) as unknown as Record<string, Dict[]>; }
  get bound(): Binding { return { additional: [], chat: null, global: [], ...(this.page.model.store.character.$bound as unknown as Partial<Binding> | undefined) }; }
  names(): string[] { return [this.main, ...Object.keys(this.extra)]; }
  has(name: string): boolean { return name === this.main || name in this.extra; }
  stale(): void { this.loaded = null; }

  private load(): Promise<Dict[]> {
    const made = this.loaded ?? (this.page.port.call('page.book', {}) as Promise<unknown> as Promise<Dict[]>).then((list) => list.filter((entry) => Number(entry.uid) < FAR));
    this.loaded = made;
    made.catch(() => { if (this.loaded === made) this.loaded = null; });
    return made;
  }
  private async raw(name: string): Promise<Dict[]> {
    if (name === this.main) return this.load();
    const found = this.extra[name];
    if (!found) throw new Error(`未能找到世界书 '${name}'`);
    return found;
  }
  async get(name: string): Promise<Dict[]> { return (await this.raw(name)).map(opened); }

  async replace(name: string, entries: Dict[], native = false): Promise<Dict[]> {
    const live = await this.raw(name);
    const used = new Set<number>();
    const taken = new Set(entries.map((entry) => Number(entry.uid)).filter(Number.isInteger));
    let free = 0;
    const next = entries.map((entry) => {
      let uid = Number(entry.uid);
      if (!Number.isInteger(uid) || entry.uid === null || used.has(uid)) { while (taken.has(free) || used.has(free)) free += 1; uid = free; }
      used.add(uid);
      return closed({ ...entry, uid });
    });
    const known = new Map(live.map((entry) => [entry.uid as number, entry]));
    const changed = next.filter((entry) => !equalJson(known.get(entry.uid), entry));
    const removed = live.filter((entry) => !used.has(entry.uid)).map((entry) => entry.uid as number);
    if (!changed.length && !removed.length) return next.map(opened);
    if (name === this.main) {
      this.loaded = Promise.resolve(next);
      if (!(native && this.page.model.echo)) await this.page.port.call('page.lore', { entries: changed, removed, by: this.page.boot.pack.title } as never);
    } else {
      this.extra[name] = next;
      this.page.model.saveStore(native);
      await this.mirror(name, changed, removed, native);
    }
    void this.page.bus.emit('worldinfo_updated', name, { entries: Object.fromEntries(next.map((entry) => [entry.uid, entry])) });
    return next.map(opened);
  }

  async create(name: string, entries: Dict[] = [], native = false): Promise<boolean> {
    const fresh = !this.has(name);
    if (fresh) { this.extra[name] = []; this.page.model.saveStore(native); }
    await this.replace(name, entries, native);
    return fresh;
  }
  async remove(name: string, native = false): Promise<boolean> {
    if (name === this.main || !this.has(name)) return false;
    await this.mirror(name, [], (this.extra[name] ?? []).map((entry) => entry.uid as number), native);
    delete this.extra[name];
    const { additional, chat, global } = this.bound;
    this.put({ additional: additional.filter((item) => item !== name), chat: chat === name ? null : chat, global: global.filter((item) => item !== name) }, native);
    return true;
  }

  private put(next: Binding, native: boolean): void { this.page.model.store.character.$bound = next as never; this.page.model.saveStore(native); }
  async bind(patch: Partial<Binding>, native = false): Promise<void> {
    const all = (value: Binding) => new Set([...value.additional, value.chat, ...value.global].filter((item): item is string => Boolean(item) && item !== this.main));
    const before = all(this.bound);
    this.put({ ...this.bound, ...patch }, native);
    const after = all(this.bound);
    for (const name of after) if (!before.has(name) && this.extra[name]) await this.mirror(name, this.extra[name]!, [], native, true);
    for (const name of before) if (!after.has(name) && this.extra[name]) await this.mirror(name, [], this.extra[name]!.map((entry) => entry.uid as number), native, true);
  }
  private async mirror(name: string, changed: Dict[], removed: number[], native: boolean, force = false): Promise<void> {
    const { additional, chat, global } = this.bound;
    if ((!force && !additional.includes(name) && chat !== name && !global.includes(name)) || (native && this.page.model.echo) || (!changed.length && !removed.length)) return;
    const base = room(name);
    await this.page.port.call('page.lore', { entries: changed.map((entry) => ({ ...entry, uid: base + entry.uid })), removed: removed.map((uid) => base + uid), by: this.page.boot.pack.title } as never);
  }
}
