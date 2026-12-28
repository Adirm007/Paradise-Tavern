/** The host's event bus: ordered, awaited one listener after another, and able to forget everything one frame registered. */
export type Listener = (...args: any[]) => unknown;
export interface Owner { id: string; native: boolean }
interface Entry { fn: Listener; once: boolean; owner: Owner | null }

export class EventBus {
  private readonly lists = new Map<string, Entry[]>();
  private readonly fired = new Map<string, unknown[]>();
  /** Events a late listener still hears about. */
  private readonly sticky = new Set(['app_ready']);

  constructor(private readonly fail: (where: string, error: unknown) => void) {}

  /** The page may add or remove buttons and listeners after a message frame loads. */
  buttonOwners?: (name: string) => string[];
  /** Only events backed by an engine button obtain a dispatch step. Other listeners keep their original order. */
  button?: (event: string) => { press: () => Promise<void>; pageOnlyCode?: boolean } | 'replay' | undefined;
  replayNative?: (run: () => Promise<void>) => Promise<void>;

  on(name: string, fn: Listener, where: 'end' | 'first' | 'last' = 'end', once = false, owner: Owner | null = null): { stop: () => void } {
    const key = String(name);
    if (typeof fn !== 'function') return { stop: () => undefined };
    const list = this.lists.get(key) ?? [];
    const kept = where === 'end' ? list : list.filter((item) => item.fn !== fn);
    if (!kept.some((item) => item.fn === fn)) { if (where === 'first') kept.unshift({ fn, once, owner }); else kept.push({ fn, once, owner }); }
    this.lists.set(key, kept);
    const past = this.fired.get(key);
    if (past) {
      if (once) this.off(key, fn);
      void this.run({ fn, once, owner }, key, past);
    }
    return { stop: () => this.off(key, fn) };
  }

  off(name: string, fn: Listener): void { const key = String(name); this.lists.set(key, (this.lists.get(key) ?? []).filter((item) => item.fn !== fn)); }
  clear(name: string, owner?: string): void { this.lists.set(String(name), owner ? (this.lists.get(String(name)) ?? []).filter((item) => item.owner?.id !== owner) : []); }
  forget(owner: string, fn?: Listener): void { for (const [name, list] of this.lists) this.lists.set(name, list.filter((item) => item.owner?.id !== owner || (fn !== undefined && item.fn !== fn))); }
  /** Whether this owner listens for any of the names. */
  hears(owner: string, names: string[]): boolean { return names.some((name) => (this.lists.get(name) ?? []).some((item) => item.owner?.id === owner)); }

  private async run(entry: Entry, name: string, args: unknown[]): Promise<void> {
    try { await entry.fn(...args); } catch (error) { this.fail(`事件 ${name}`, error); }
  }

  async emit(name: string, ...args: unknown[]): Promise<void> {
    let key = String(name);
    // A frame can cache "_name" before the owning script registers. Resolve it
    // before taking the listener snapshot so the press and handlers agree.
    if (key.startsWith('_') && this.buttonOwners) {
      const label = key.slice(1);
      const owners = this.buttonOwners(label);
      if (owners.length > 1) {
        this.fail(`按钮 ${label}`, new Error(`多个启用脚本有同名按钮，请指定脚本编号（${owners.join('、')}）`));
        return;
      }
      if (owners.length === 1) key = owners[0] + key;
    }
    if (this.sticky.has(key)) this.fired.set(key, args);
    const handlers = [...(this.lists.get(key) ?? [])];
    const button = this.button?.(key);
    if (button && button !== 'replay') {
      try { await button.press(); }
      catch (error) { this.fail(`按钮 ${key}`, error); return; }
    }
    for (const entry of handlers) {
      if (entry.once) this.off(key, entry.fn);
      const run = () => this.run(entry, key, args);
      if (button && (button === 'replay' || !button.pageOnlyCode) && entry.owner?.native && this.replayNative) await this.replayNative(run);
      else await run();
    }
  }
}
