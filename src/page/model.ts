/**
 * The page's copy of the story. Card code reads and changes it at will; real changes are written back in small
 * batches, and whatever a rule module repeats after the engine already ran it is set aside.
 */
import { applyOp } from '../shared/state-ops';
import type { Tree } from '../core/state';
import { readPath, isPlainObject, type Json } from '../shared/logic';
import type { StateStores } from '../shared/pack';
import { clone } from '../shared/host-kit';
import type { PageBaseline, PageBoot, PageDelta, PageMessage, PagePending, PageRefresh, PageWriteResult, Gift } from '../shared/api';
import { monogram } from '../shared/face';
import { equalJson } from '../shared/values';
import { writePage, type PageEdits, type PagePort } from './port';

type Lane = PageEdits['kind'];
interface Held { local: Tree; before: Tree; dirty: boolean; kept: Tree; keepDirty: boolean }
interface Sent { edit: PageEdits; value: Tree; generation: number; predicted: PageDelta[] }

/** The old display diff normalizes absence to null. Wire deltas must keep those cases distinct. */
export function pageDeltas(before: Tree, after: Tree, system?: string, scope?: string): PageDelta[] {
  const result: PageDelta[] = [];
  const visit = (a: Json | undefined, b: Json | undefined, path: string[]) => {
    if (a === b) return;
    if (isPlainObject(a) && isPlainObject(b)) {
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
        visit(Object.hasOwn(a, key) ? a[key] as Json : undefined, Object.hasOwn(b, key) ? b[key] as Json : undefined, [...path, key]);
      }
      return;
    }
    // A length change is one structural edit. Independent edits within a stable list still merge.
    if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) {
      a.forEach((item, i) => visit(item, b[i], [...path, String(i)]));
      return;
    }
    result.push({ path, ...(system !== undefined && { system }), ...(scope !== undefined && { scope }),
      ...(a !== undefined && { before: clone(a) }), ...(b !== undefined && { after: clone(b) }) });
  };
  visit(before, after, []);
  return result;
}

function keepChanges(before: Tree, after: Tree) {
  const changes: PageDelta[] = [];
  const collect = (path: string[], system?: string, scope?: string) => {
    const edits = pageDeltas((readPath(before, path) ?? {}) as Tree, (readPath(after, path) ?? {}) as Tree, system, scope);
    for (const edit of edits) changes.push(edit);
  };
  const keys = (...path: string[]) => new Set([before, after].flatMap(tree => Object.keys(readPath(tree, path) ?? {})));
  collect(['globals'], 'native', 'global');
  collect(['character'], 'helper', 'character');
  for (const key of keys('script')) collect(['script', key], 'helper', 'script:' + key);
  for (const system of keys('stores')) for (const scope of keys('stores', system)) collect(['stores', system, scope], system, scope);
  collect(['storage']);
  for (const edit of changes) if (edit.system === undefined) edit.path.unshift('storage');
  return changes;
}

function stateChanges(before: Tree, after: Tree, framework: boolean): PageDelta[] {
  if (!framework) return pageDeltas(before, after);
  const { $vars: beforeVars, ...beforeState } = before;
  const { $vars: afterVars, ...afterState } = after;
  const changes = pageDeltas(beforeState, afterState);
  const aVars = isPlainObject(beforeVars) ? beforeVars as Tree : {};
  const bVars = isPlainObject(afterVars) ? afterVars as Tree : {};
  for (const edit of pageDeltas(aVars, bVars, 'native', 'chat')) changes.push(edit);
  return changes;
}

function localPath(kind: Lane, { path, system, scope }: PageDelta, framework = false): string[] {
  if (kind === 'page.state') return framework && system === 'native' && scope === 'chat' ? ['$vars', ...path] : path;
  if (system === undefined || scope === undefined) return path;
  if (system === 'native' && scope === 'global') return ['globals', ...path];
  if (system === 'helper' && scope === 'character') return ['character', ...path];
  if (system === 'helper' && scope.startsWith('script:')) return ['script', scope.slice(7), ...path];
  return ['stores', system, scope, ...path];
}
const compare = (kind: Lane, before: Tree, after: Tree, framework = false) =>
  kind === 'page.state' ? stateChanges(before, after, framework) : keepChanges(before, after);
const sameContext = (a: PageBaseline, b: PageBaseline) => a.story === b.story && a.head === b.head && a.turnToken === b.turnToken;
const operation = (kind: Lane, baseline: PageBaseline, changes: PageDelta[]): PageEdits => ({ kind, baseline: { ...baseline }, changes, opId: crypto.randomUUID() });


export interface StMessage {
  name: string; is_user: boolean; is_system: boolean; send_date: string; mes: string; swipe_id: number; swipes: string[]; swipe_info: Record<string, any>[]; variables: Record<string, any>[]; extra: Record<string, any>; force_avatar?: string;
}
interface Origin { stamp: string; turn: number; role: 'user' | 'assistant'; text: string; swipe: number; turns: number[]; files: Gift[]; face?: string }

export class PageModel {
  readonly chat: StMessage[] = [];
  /** Where each message came from; local ones have no entry until the server knows them. */
  readonly origin = new WeakMap<StMessage, Origin>();
  story: PageBoot['story'];
  globals: Tree;
  store: PageBoot['store'];
  vars: Tree;
  pending: PagePending | null;
  /** The engine's turn events are being replayed: rule modules only repeat what already happened. */
  echo = false;
  private truth: Tree;
  private kept: Tree;
  stores: StateStores;
  baseline: PageBaseline;
  readonly unmerged: PageEdits[] = [];
  private generation = 0;
  /** Write reconciliation can update the visible state outside Flow's refresh queue. */
  private unreported?: Tree;
  onReconciled?: () => void;
  private readonly inFlight = new Map<Lane, Sent>();
  private readonly queued: Record<Lane, number> = { 'page.state': 0, 'page.keep': 0 };
  private echoBase?: Tree;
  private detached: Tree = {};
  private own: { tree: Tree; next: Tree }[] = [];
  private stateTimer: ReturnType<typeof setTimeout> | undefined;
  private keepTimer: ReturnType<typeof setTimeout> | undefined;
  private lastErrorToast?: { text: string; at: number };
  /** Only an uninterrupted local write can identify its revision as an echo. */
  ownRev = -1;
  private work: Promise<unknown> = Promise.resolve();
  readonly framework: boolean;

  constructor(readonly boot: PageBoot, private readonly port: PagePort, private readonly fail: (where: string, error: unknown) => void) {
    this.framework = boot.pack.framework;
    this.story = boot.story;
    this.baseline = this.location(boot);
    this.globals = clone(boot.globals);
    this.store = clone(boot.store);
    this.stores = clone(boot.stores ?? boot.store.stores ?? {});
    this.linkStores();
    this.pending = boot.pending;
    this.truth = clone(boot.state);
    this.vars = this.framework ? (clone((boot.state.$vars ?? {}) as Tree)) : {};
    for (const message of boot.chat) this.chat.push(this.adopt(message));
    this.place(clone(this.truth));
    this.kept = this.keepTree();
  }

  // -- Messages ---------------------------------------------------------------------------------------

  adopt(message: PageMessage, into?: StMessage): StMessage {
    const swipes = [...message.swipes];
    const fresh: StMessage = {
      name: message.name, is_user: message.role === 'user', is_system: false, send_date: new Date(message.at).toISOString(), mes: message.text, swipe_id: message.swipe, swipes, swipe_info: swipes.map(() => ({})), variables: swipes.map((_text, index) => (index === message.swipe && message.data ? clone(message.data) : {})), extra: {},
    };
    const target = into ? Object.assign(into, fresh, { extra: into.extra, is_system: into.is_system }) : fresh;
    this.origin.set(target, { stamp: message.stamp, turn: message.turn, role: message.role, text: message.text, swipe: message.swipe, turns: message.turns, files: message.files, ...(message.face === undefined ? {} : { face: message.face }) });
    return target;
  }
  local(role: 'user' | 'assistant' | 'system', text: string, name?: string): StMessage {
    const message: StMessage = { name: name ?? (role === 'user' ? this.story.user : this.story.char), is_user: role === 'user', is_system: false, send_date: new Date().toISOString(), mes: text, swipe_id: 0, swipes: [text], swipe_info: [{}], variables: [{}], extra: role === 'system' ? { type: 'narrator' } : {} };
    this.chat.push(message);
    return message;
  }
  /** The picture beside a line: whoever said it, even when the player has been someone else since. */
  faceOf(message: StMessage): string { const { avatars } = this.port; if (message.force_avatar) return message.force_avatar; if (!message.is_user) return avatars.char; const face = this.origin.get(message)?.face; return face === undefined ? avatars.user : avatars.people[face] || monogram(message.name); }
  filesOf(message: StMessage): Gift[] { return this.origin.get(message)?.files ?? []; }
  turns(message: StMessage): number[] { return this.origin.get(message)?.turns ?? []; }
  turnOf(index: number): number { const message = this.chat[index]; return (message && this.origin.get(message)?.turn) || 0; }

  /** The newest message that carries variables; a line still waiting for its reply has none of its own. */
  headIndex(): number { for (let at = this.chat.length - 1; at >= 0; at -= 1) if (this.origin.get(this.chat[at]!)?.role === 'assistant') return at; return Math.max(0, this.chat.length - 1); }
  private slot(index: number): { message: StMessage; swipe: number } | null { const message = this.chat[index]; if (!message) return null; if (!Array.isArray(message.variables)) message.variables = message.swipes.map((_item, at) => (message.variables as unknown as Record<number, any>)?.[at] ?? {}); return { message, swipe: message.swipe_id ?? 0 }; }
  dataAt(index: number): Record<string, any> {
    const slot = this.slot(index);
    if (!slot) return {};
    const own = slot.message.variables[slot.swipe];
    return own && (Object.keys(own).length || !slot.message.is_user) ? own : index > 0 ? this.dataAt(index - 1) : own ?? {};
  }
  get head(): Record<string, any> { return this.chat.length ? this.dataAt(this.headIndex()) : this.detached; }

  /** The whole state tree as the engine keeps it. */
  tree(): Tree {
    const head = this.head;
    if (!this.framework) return head as Tree;
    const state = (head.stat_data ?? {}) as Tree;
    return Object.keys(this.vars).length || this.truth.$vars !== undefined ? { ...state, $vars: this.vars } : state;
  }

  // -- Writing ------------------------------------------------------------------------------------------

  /** Rule modules stay quiet for a moment after a turn: what they do on a timer the engine has done already. */
  private quietUntil = 0;
  hush(ms: number): void { this.quietUntil = performance.now() + ms; }
  /** The player touched something: whatever runs now is meant. */
  wake(): void { this.quietUntil = 0; }
  private nativeReplay = 0;
  get muted(): boolean { return this.echo || this.nativeReplay > 0 || performance.now() < this.quietUntil; }
  async replayNative(run: () => Promise<void>) {
    this.nativeReplay++;
    try { await run(); } finally { this.nativeReplay--; }
  }

  /** Runs a change to state. During a replay, a rule module's change is shown to it but never sent. */
  change(native: boolean, apply: () => void): void {
    if (native && this.muted) { if (this.echo) apply(); return; }
    if (!this.echo) { apply(); this.saveState(); return; }
    const tree = clone(this.tree());
    apply();
    this.own.push({ tree, next: clone(this.tree()) });
  }
  putData(index: number, value: Record<string, any>): void { const slot = this.slot(index); if (slot) slot.message.variables[slot.swipe] = value; else if (!this.chat.length) this.detached = value; }

  saveState(): void { clearTimeout(this.stateTimer); this.stateTimer = setTimeout(() => void this.flushState(), 140); }
  saveStore(native = false): void {
    if (native && this.muted) return;
    clearTimeout(this.keepTimer);
    this.keepTimer = setTimeout(() => void this.flushStore(), 400);
  }

  /** Globals and script tables have legacy projections. Compare each real address only once. */
  private keepTree(): Tree {
    const stores = clone(this.stores);
    if (stores.native) delete stores.native.global;
    if (stores.helper) {
      delete stores.helper.character;
      for (const scope of Object.keys(stores.helper)) if (scope.startsWith('script:')) delete stores.helper[scope];
    }
    return clone({ globals: this.globals, character: this.store.character, script: this.store.script, storage: this.store.storage, stores });
  }

  private placeKeep(tree: Tree) {
    this.globals = tree.globals as Tree;
    this.store.character = tree.character as Tree;
    this.store.script = tree.script as PageBoot['store']['script'];
    this.store.storage = tree.storage as Record<string, string>;
    this.stores = tree.stores as StateStores;
    this.linkStores();
  }
  private linkStores() {
    (this.stores.native ??= {}).global = this.globals;
    const helper = this.stores.helper ??= {};
    helper.character = this.store.character;
    for (const [id, data] of Object.entries(this.store.script)) helper['script:' + id] = data;
    this.store.stores = this.stores;
  }
  private location(next: PageBoot | PageRefresh): PageBaseline {
    const { story, pending, baseline, effective } = next;
    const turnToken = baseline?.turnToken ?? pending?.token;
    const stamp = baseline?.stamp ?? effective?.stamp;
    return { story: story.id, head: story.head, rev: story.rev, page: baseline?.page ?? this.baseline?.page ?? crypto.randomUUID(),
      ...(turnToken && { turnToken }), ...(stamp && { stamp }) };
  }
  private enqueue(kind: Lane): Promise<void> {
    this.queued[kind]++;
    const run = this.work.then(() => this.write(kind)).finally(() => { this.queued[kind]--; });
    return this.work = run.catch(error => {
      this.fail(kind === 'page.state' ? '状态写回' : '变量保存', error);
      const text = '已保留未写入的操作：' + (error as Error).message;
      const now = Date.now();
      if (!this.lastErrorToast || this.lastErrorToast.text !== text || now - this.lastErrorToast.at > 2500) {
        this.lastErrorToast = { text, at: now };
        this.port.toast('error', text);
      }
    });
  }
  private flushState() {
    clearTimeout(this.stateTimer);
    this.stateTimer = undefined;
    return this.enqueue('page.state');
  }
  private flushStore() {
    clearTimeout(this.keepTimer);
    this.keepTimer = undefined;
    return this.enqueue('page.keep');
  }
  async flush(): Promise<void> {
    if (this.stateTimer !== undefined || this.inFlight.has('page.state')) await this.flushState();
    if (this.keepTimer !== undefined || this.inFlight.has('page.keep')) await this.flushStore();
    await this.work;
  }

  private async write(kind: Lane): Promise<void> {
    const state = kind === 'page.state';
    const attempted = new Set<string>();
    for (;;) {
      const value = state ? clone(this.echoBase ?? this.tree()) : this.keepTree();
      const changes = compare(kind, state ? this.truth : this.kept, value, this.framework);
      const retry = this.inFlight.get(kind);
      if (!changes.length && !retry) return;
      const sent = retry ?? { edit: operation(kind, this.baseline, changes), value, generation: this.generation, predicted: changes };
      if (!sameContext(sent.edit.baseline, this.baseline)) {
        this.retain(sent.edit);
        this.inFlight.delete(kind);
        continue;
      }
      const signature = JSON.stringify([sent.edit.baseline, sent.edit.changes]);
      if (attempted.has(signature)) {
        this.retain(sent.edit);
        return;
      }
      attempted.add(signature);
      this.inFlight.set(kind, sent);
      let result: PageWriteResult;
      try {
        result = await writePage(this.port, sent.edit);
      } catch (error) {
        this.inFlight.delete(kind);
        this.dropPrediction(sent);
        throw error;
      }
      if (result.conflicts?.length || result.refresh) {
        const known = this.chat.flatMap(message => this.origin.get(message)?.stamp ?? []);
        const latest = await this.port.call('page.refresh', { known });
        // A different branch owns a different message list. Flow adopts that list at its next sync.
        if (sameContext(this.baseline, this.location(latest)) && latest.story.rev >= this.story.rev) {
          const held = this.hold();
          if (state) held.dirty = true; else held.keepDirty = true;
          if (this.accept(latest, held)) this.reportChange(held.before);
          // A racing refresh may already have shown a divergent value. Only the receipt
          // can distinguish a rejected edit from a successful edit superseded on the server.
          const rejected = result.conflicts?.filter(change => {
            const path = localPath(kind, change, this.framework);
            const now = readPath(state ? this.truth : this.kept, path);
            return !equalJson(now, change.before) && !equalJson(now, change.after);
          });
          if (rejected?.length) this.retain({ ...sent.edit, changes: rejected });
          this.inFlight.delete(kind);
        } else {
          this.inFlight.delete(kind);
          this.retain({ ...sent.edit, changes: result.conflicts?.length ? result.conflicts : sent.edit.changes });
          this.port.touch();
          return;
        }
        this.port.touch();
        continue;
      }
      this.inFlight.delete(kind);
      const from = sent.edit.baseline;
      if (!sameContext(from, this.baseline)) {
        this.port.touch();
        return;
      }
      if (result.rev <= this.story.rev) {
        // A snapshot of this revision (or a newer one) already includes the settlement.
        this.dropPrediction(sent);
        this.port.touch();
        continue;
      }
      const uninterrupted = sent.generation === this.generation && result.rev === from.rev + 1;
      if (uninterrupted) {
        if (state) this.truth = sent.value;
        else this.kept = sent.value;
      } else {
        // A receipt confirms paths, not the rest of the tree. Preserve any newer snapshot and
        // leave subsequent local edits relative to the values the server just acknowledged.
        const base = state ? this.truth : this.kept;
        const confirmed = sent.edit.changes.filter(change => equalJson(readPath(base, localPath(kind, change, this.framework)), change.before));
        this.rebase({ ...sent.edit, changes: confirmed }, base);
      }
      this.story = { ...this.story, rev: result.rev };
      this.baseline = { ...this.baseline, rev: result.rev };
      this.ownRev = uninterrupted ? result.rev : -1;
      if (!uninterrupted) this.port.touch();
      if (!retry && sent.generation === this.generation) return;
    }
  }

  /** A later server edit can even restore the original value while the receipt is in
   * transit. Drop only predictions still shown verbatim, never a later user edit. */
  private dropPrediction({ edit, predicted }: Sent) {
    if (!predicted.length) return;
    const state = edit.kind === 'page.state';
    const base = state ? this.truth : this.kept;
    const local = state ? this.echoBase ?? this.tree() : this.keepTree();
    const changes: PageDelta[] = [];
    for (const change of predicted) {
      const path = localPath(edit.kind, change, this.framework);
      if (equalJson(readPath(base, path), change.before) && equalJson(readPath(local, path), change.after)) {
        changes.push({ ...change, before: change.after, after: change.before });
      }
    }
    if (!changes.length) return;
    const tree = clone(local);
    this.rebase({ ...edit, changes }, tree);
    if (state) {
      if (this.echo) this.echoBase = clone(tree);
      this.place(tree);
      this.reportChange(local);
    } else this.placeKeep(tree);
  }

  /** Rebase only where the path still has its observed value. A divergent server value is never overwritten. */
  private rebase(edit: PageEdits, tree: Tree, original?: Tree) {
    const conflicts: PageDelta[] = [];
    if (!sameContext(edit.baseline, this.baseline)) {
      this.retain(edit);
      return;
    }
    for (const change of edit.changes) {
      const path = localPath(edit.kind, change, this.framework);
      const current = readPath(tree, path);
      if (equalJson(current, change.after)) continue;
      if (!equalJson(current, change.before)) { conflicts.push(change); continue; }
      // An absent leaf is ambiguous if the original parent was removed or changed type remotely.
      const parent = path.slice(0, -1);
      if (original && change.before === undefined && parent.length) {
        const was = readPath(original, parent);
        const now = readPath(tree, parent);
        if ((was !== undefined && now === undefined) || now === null || (now !== undefined && Array.isArray(was) !== Array.isArray(now))) {
          conflicts.push(change);
          continue;
        }
      }
      try {
        applyOp(tree, change.after === undefined ? { op: 'remove', path } : { op: 'set', path, value: change.after }, { create: true });
      } catch (error) {
        conflicts.push(change);
        this.fail('页面变更重放', error);
      }
    }
    if (conflicts.length) this.retain({ ...edit, changes: conflicts });
  }
  private retain(edit: PageEdits) {
    if (!edit.changes.length || this.unmerged.some(prev => sameContext(prev.baseline, edit.baseline) && prev.kind === edit.kind && equalJson(prev.changes, edit.changes))) return;
    this.unmerged.push(edit);
    this.port.toast('warning', '已保留该分支尚未合并的修改：' + edit.changes.map(change => JSON.stringify(change.path)).join('、'));
  }

  // -- Coming back from the engine --------------------------------------------------------------------------

  private reportChange(before: Tree) {
    this.unreported ??= before;
    this.onReconciled?.();
  }
  takeChange(): Tree | undefined {
    const before = this.unreported;
    this.unreported = undefined;
    return before;
  }

  beginEcho(): void { this.echoBase = clone(this.tree()); this.echo = true; this.own = []; }
  /** Puts the engine's result back and lays the page's own edits over it. */
  endEcho(): void {
    if (!this.echo) return;
    this.echo = false;
    const own = this.own.splice(0);
    const tree = this.echoBase ?? clone(this.truth);
    this.echoBase = undefined;
    for (const { tree: before, next } of own) {
      for (const { path, after } of pageDeltas(before, next)) {
        try { applyOp(tree, after === undefined ? { op: 'remove', path } : { op: 'set', path, value: after }, { create: true }); }
        catch (error) { this.fail('事件写入', error); }
      }
    }
    this.place(tree);
    this.hush(2500);
    if (own.length) this.saveState();
  }
  private place(tree: Tree): void {
    const index = this.headIndex();
    if (!this.framework) { this.putData(index, tree); return; }
    const { $vars, ...state } = tree;
    this.vars = ($vars ?? {}) as Tree;
    const head = this.dataAt(index);
    this.putData(index, { ...head, stat_data: state, display_data: equalJson(head.stat_data, state) ? head.display_data ?? clone(state) : clone(state), delta_data: head.delta_data ?? {} });
  }

  /** What the page holds right now, taken before new messages replace the old ones. */
  hold(): Held {
    const local = clone(this.echoBase ?? this.tree());
    return { local, before: this.unreported ?? local, dirty: this.stateTimer !== undefined || !!this.queued['page.state'] || this.inFlight.has('page.state'),
      kept: this.keepTree(), keepDirty: this.keepTimer !== undefined || !!this.queued['page.keep'] || this.inFlight.has('page.keep') };
  }

  /** A snapshot can contain the in-flight edit before its receipt arrives. Compare follow-up
   * edits (including an undo) against the values already observed on the server. */
  private outstanding(kind: Lane, previous: PageBaseline, base: Tree, local: Tree, latest: Tree) {
    const sent = this.inFlight.get(kind);
    if (sent && sameContext(sent.edit.baseline, previous) && sameContext(previous, this.baseline)) {
      const observed: PageDelta[] = [];
      // Once the server has moved a path, a later edit to the same value is a new action.
      sent.predicted = sent.predicted.filter(change => {
        const path = localPath(kind, change, this.framework);
        const now = readPath(latest, path);
        if (equalJson(now, change.before)) return true;
        if (equalJson(now, change.after) || equalJson(readPath(local, path), change.after)) observed.push(change);
        return false;
      });
      if (observed.length) {
        base = clone(base);
        this.rebase({ ...sent.edit, changes: observed }, base);
      }
    }
    return operation(kind, previous, compare(kind, base, local, this.framework));
  }

  accept(next: PageRefresh, held: Held): boolean {
    const { local, dirty, kept, keepDirty } = held;
    const previous = this.baseline;
    const base = this.truth;
    const oldKeep = this.kept;
    const edits: PageEdits[] = [];
    // Pending edits belong to a branch. Only revisit a conflict after its baseline actually advances.
    const waiting = this.unmerged.splice(0);
    const location = this.location(next);
    for (const edit of waiting) {
      if (sameContext(edit.baseline, location) && !equalJson(this.baseline, location)) edits.push(edit);
      else this.unmerged.push(edit);
    }
    this.generation++;
    if (!sameContext(previous, location) || previous.rev !== location.rev) this.ownRev = -1;
    this.story = next.story;
    this.pending = next.pending;
    this.baseline = location;
    this.truth = clone(next.state);
    this.globals = clone(next.globals);
    this.store = clone(next.store);
    this.stores = clone(next.stores ?? next.store.stores ?? {});
    this.linkStores();
    this.kept = this.keepTree();
    if (dirty) edits.push(this.outstanding('page.state', previous, base, local, this.truth));
    if (keepDirty) edits.push(this.outstanding('page.keep', previous, oldKeep, kept, this.kept));
    const tree = clone(this.truth);
    const keep = clone(this.kept);
    for (const edit of edits) {
      const state = edit.kind === 'page.state';
      this.rebase(edit, state ? tree : keep, state ? base : oldKeep);
    }
    if (this.echo) this.echoBase = clone(tree);
    this.place(tree);
    this.placeKeep(keep);
    if (!equalJson(this.truth, tree) && !this.inFlight.has('page.state')) this.saveState();
    if (!equalJson(this.kept, keep) && !this.inFlight.has('page.keep')) this.saveStore();
    const remote = this.unreported !== undefined || !equalJson(base, next.state);
    this.unreported = undefined;
    return remote && !equalJson(held.before, tree);
  }
}
