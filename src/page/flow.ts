/** Sending, waiting, taking a new scene in, and every request that changes the chat. */
import { clone } from '../shared/host-kit';
import { LEGACY_INITIALIZED, MVU_EVENTS } from '../shared/host-events';
import type { PageNote, PageRefresh } from '../shared/api';
import type { CardPage } from './main';
import type { StMessage } from './model';
import { pressPage } from './port';

type Dict = Record<string, any>;
interface Injection { role: PageNote['role']; content: string; depth: number; once: boolean; filter?: () => unknown }

const ROLE: Record<string, PageNote['role']> = { 0: 'system', 1: 'user', 2: 'assistant', system: 'system', user: 'user', assistant: 'assistant' };
const NOTICE = /<(UpdateVariable|VariableUpdate|update|state)>[\s\S]*?<\/\1>|<StatusPlaceHolderImpl\s*\/>|<!--[\s\S]*?-->/gi;

export class Flow {
  readonly injected = new Map<string, Injection>();
  readonly prompts: Dict = {};
  private readonly asks = new Map<string, AbortController>();
  /** Lines the player's side has written that nobody has answered yet. */
  private outbox: StMessage[] = [];
  /** The line on its way to the writer. */
  private sent: StMessage[] = [];
  private sending?: Promise<void>;
  private work: Promise<unknown> = Promise.resolve();

  constructor(private readonly page: CardPage) {
    const { bus, model } = page;
    bus.replayNative = run => model.replayNative(run);
    // Deliver write-side corrections in refresh order. An earlier queued snapshot may
    // have consumed the correction already. A listener can itself await model.flush().
    model.onReconciled = () => {
      this.work = this.work.then(async () => {
        const before = model.takeChange();
        if (before) await this.stateMoved(before);
      }).catch(error => page.fail('状态刷新', error));
    };
    const listed = (id: string, name: string) => page.buttons.get(id)?.some(item => item.name === name);
    bus.buttonOwners = name => page.scripts.filter(script => script.enabled && (
      listed(script.id, name) || script.nativeButtons?.includes(name) ||
      bus.hears(`script:${script.id}`, [`${script.id}_${name}`])
    )).map(script => script.id);
    bus.button = event => {
      for (const script of page.scripts) {
        if (!script.enabled || !event.startsWith(script.id + '_')) continue;
        const button = event.slice(script.id.length + 1);
        // Older packs only marked the entire script native. New packs identify
        // engine handlers individually, including those with no toolbar entry.
        const native = script.nativeButtons?.includes(button) ?? (script.native && listed(script.id, button));
        if (!native) continue;
        if (model.echo) return 'replay';
        const opId = crypto.randomUUID();
        const press = async () => {
          await model.flush();
          const operation = { scriptId: script.id, baseline: { ...model.baseline }, opId };
          const receipt = await pressPage(page.port, button, operation);
          if (receipt.text) page.toast('info', receipt.text);
          await this.pull();
        };
        return { press, pageOnlyCode: script.pageOnlyCode };
      }
    };
  }

  // -- Notes for the writer ---------------------------------------------------------------------------

  inject(id: string, item: Dict, once: boolean): void { if (!String(item.content ?? '').trim()) { this.injected.delete(id); return; } this.injected.set(id, { role: ROLE[item.role] ?? 'system', content: String(item.content), depth: Number(item.depth) || 0, once, ...(typeof item.filter === 'function' ? { filter: item.filter } : {}) }); }
  setPrompt = (key: string, value: string, position: number, depth = 0, _scan = false, role: unknown = 0): void => { this.prompts[key] = { value, position, depth, role }; if (position === -1 || !value) this.injected.delete(key); else this.inject(key, { content: value, depth, role }, false); };
  private async notes(): Promise<PageNote[]> {
    const out: PageNote[] = [];
    for (const [id, item] of this.injected) { if (item.filter && !(await item.filter())) continue; out.push({ id, role: item.role, content: this.page.macros(item.content), depth: item.depth }); }
    return out;
  }

  // -- Writing into the chat -----------------------------------------------------------------------------

  /** The player's side says something; it waits in the chat until the next reply is asked for. */
  async say(line: string, extra: Dict = {}): Promise<StMessage> {
    const { model, chat, bus } = this.page;
    const text = await this.page.gifts.pack(line);
    const message = model.local('user', text, extra.name);
    if (extra.is_hidden) message.is_system = true;
    if (extra.extra) message.extra = clone(extra.extra);
    this.outbox.push(message);
    const id = model.chat.length - 1;
    chat.sync({ reveal: true });
    this.page.port.draft(this.outbox.map((item) => item.mes).join('\n\n'));
    if (extra.data) model.change(false, () => { const head = model.headIndex(); model.putData(head, clone(extra.data)); });
    await bus.emit('message_sent', id);
    await bus.emit('user_message_rendered', id);
    return message;
  }

  async create(list: Dict[], options: Dict = {}): Promise<void> {
    const { page } = this;
    const { model } = page;
    if (options.native && model.muted) return;
    const at = options.insert_at ?? options.insert_before ?? 'end';
    if (at !== 'end' && Number(at) < model.chat.length) {
      // The story itself only grows at its end; a line put in between stays a line on this page.
      page.note('createChatMessages(insert_before)');
      const index = Number(at) < 0 ? Math.max(0, model.chat.length + Number(at)) : Number(at);
      list.forEach((item, order) => { const made = model.local(item.role ?? 'assistant', String(item.message ?? ''), item.name); model.chat.pop(); model.chat.splice(index + order, 0, made); });
      page.chat.renderAll();
      return;
    }
    for (const item of list) {
      const text = String(item.message ?? '');
      if (item.role === 'user') { await this.say(text, item); continue; }
      const action = this.outbox.splice(0).map((message) => message.mes).join('\n\n');
      await model.flush();
      await page.port.call('page.append', { text: item.role === 'system' && item.name ? `**${item.name}**\n\n${text}` : text, ...(action ? { action } : {}), by: page.boot.pack.title });
      page.port.draft('');
      await this.pull();
      if (item.data) model.change(false, () => model.putData(model.headIndex(), clone(item.data)));
    }
    if (options.refresh === 'all') await this.reload();
  }

  /** Changes a message's text for good. */
  async rewrite(index: number, text: string): Promise<void> {
    const { model, port, chat } = this.page;
    const message = model.chat[index];
    if (!message) return;
    message.mes = text;
    message.swipes[message.swipe_id] = text;
    const origin = model.origin.get(message);
    if (!origin) { if (this.outbox.includes(message)) port.draft(this.outbox.map((item) => item.mes).join('\n\n')); chat.sync(); return; }
    if (origin.text === text) return;
    origin.text = text;
    await port.call('page.message', { turn: origin.turn, text, role: origin.role });
    port.touch();
  }

  async remove(ids: number[], refresh: string): Promise<void> {
    const { page } = this;
    const { model, port, bus, chat } = page;
    const doomed = new Set(ids.filter((id) => id >= 0 && id < model.chat.length));
    if (!doomed.size) return;
    const from = Math.min(...doomed);
    const tail = doomed.size === model.chat.length - from;
    if (!tail) {
      page.note('deleteChatMessages(中间楼层)');
      for (const id of [...doomed].sort((a, b) => b - a)) { const [gone] = model.chat.splice(id, 1); if (gone) { this.outbox = this.outbox.filter((item) => item !== gone); const origin = model.origin.get(gone); if (origin) page.hide(origin.turn, origin.role); } }
      chat.renderAll();
    } else {
      const gone = model.chat.splice(from);
      this.outbox = this.outbox.filter((item) => !gone.includes(item));
      const first = gone.map((item) => model.origin.get(item)).find(Boolean);
      if (first) {
        const reply = model.chat.findLast((item) => model.origin.get(item)?.role === 'assistant');
        const back = reply && model.origin.get(reply)!.turn;
        if (!back) { page.toast('info', '开场不能删掉，可以换一个开场或另开新篇'); model.chat.push(...gone); return; }
        await model.flush();
        await port.call('branch', { id: back });
        // A reply taken back leaves the line it answered, ready to be answered again.
        const line = first.role === 'assistant' ? model.chat.findLast((item) => model.origin.get(item)?.turn === first.turn && item.is_user) : undefined;
        await this.pull();
        if (line) { const kept = model.local('user', line.mes); this.outbox.push(kept); port.draft(kept.mes); }
      }
      chat.sync();
    }
    await bus.emit('message_deleted', model.chat.length);
    if (refresh === 'all') await this.reload();
  }

  // -- Asking for the next scene ------------------------------------------------------------------------------

  /** What the message box does: a slash command runs, anything else is said and answered. */
  async submit(text: string): Promise<void> {
    const line = text.trim();
    if (line.startsWith('/')) { await this.page.slash(line); return; }
    if (line) await this.say(line);
    await this.trigger();
  }

  trigger(): Promise<void> {
    if (this.page.model.pending) {
      this.page.toast('info', '上一句还在路上，等这一幕写完再继续');
      return Promise.resolve();
    }
    this.sending ??= this.sendLine().finally(() => { this.sending = undefined; });
    return this.sending;
  }
  private async sendLine(): Promise<void> {
    const { page } = this;
    const line = this.outbox.map((item) => item.mes).join('\n\n').trim() || '继续';
    const held = this.outbox.splice(0);
    this.sent = held;
    chatWaiting(held, true, page);
    try {
      await page.model.flush();
      await page.port.send(line, { notes: await this.notes() });
      page.typed = false;
      for (const [id, item] of this.injected) if (item.once) this.injected.delete(id);
      await this.pull();
    } catch (error) { this.outbox = [...held, ...this.outbox]; this.sent = []; chatWaiting(held, false, page); page.toast('error', `没有送出去：${(error as Error).message}`); }
  }
  async stop(): Promise<boolean> {
    const { model, port } = this.page;
    if (!model.pending) return false;
    await port.call('abort', { token: model.pending.token });
    await this.pull();
    return true;
  }

  // -- Swipes ---------------------------------------------------------------------------------------------------

  async swipe(step: number): Promise<void> {
    const { model, page } = { model: this.page.model, page: this.page };
    const index = model.chat.length - 1;
    const message = model.chat[index];
    if (!message || message.is_user || model.pending) return;
    let next = (message.swipe_id ?? 0) + step;
    if (index === 0) next = (next + message.swipes.length) % message.swipes.length;
    if (next < 0) return;
    if (next < message.swipes.length) { await this.swipeTo(index, next, message.swipes[next]); return; }
    const origin = model.origin.get(message);
    const line = model.chat[index - 1]?.is_user ? model.chat[index - 1]!.mes : '';
    if (origin) { await model.flush(); await page.port.send(line, { swipeOf: origin.turn, notes: await this.notes() }); await this.pull(); }
  }
  async swipeTo(index: number, next: number, text?: string): Promise<void> {
    const { page } = this;
    const { model, port } = page;
    const message = model.chat[index]!;
    const turn = model.turns(message)[next];
    if (index === 0 && model.chat.length > 1) { page.note('setChatMessages(开场之后换开场)'); if (text !== undefined) { message.swipe_id = next; message.mes = text; page.chat.sync(); } return; }
    await model.flush();
    if (index === 0 && page.boot.openings[next]) await port.call('story.opening', { openingId: page.boot.openings[next]! });
    else if (turn) await port.call('branch', { id: turn });
    else if (text !== undefined) { message.swipe_id = next; message.swipes[next] = text; message.mes = text; page.chat.sync(); return; }
    await this.pull();
  }

  // -- Saving what scripts changed by hand ------------------------------------------------------------------------

  async saveChat(): Promise<void> {
    const { model } = this.page;
    for (const [index, message] of model.chat.entries()) {
      const origin = model.origin.get(message);
      if (origin) { if (message.mes !== origin.text) await this.rewrite(index, message.mes); continue; }
      if (this.outbox.includes(message) || this.sent.includes(message)) continue;
      if (index !== model.chat.length - 1 || !message.mes) continue;
      // A line pushed straight into the array.
      model.chat.pop();
      message.swipes ??= [message.mes];
      await this.create([{ role: message.is_user ? 'user' : message.extra?.type === 'narrator' ? 'system' : 'assistant', message: message.mes, name: message.name, data: message.variables?.[0] }]);
    }
    model.saveState();
    model.saveStore();
  }
  keepExtra(index: number): void { const message = this.page.model.chat[index]; const origin = message && this.page.model.origin.get(message); if (origin) this.page.keepExtra(origin.turn, origin.role, message.extra); }
  async cast(value: Dict): Promise<void> { const { model, port } = this.page; const user = typeof value.name === 'string' ? value.name : undefined; const persona = typeof value.description === 'string' ? value.description : undefined; if (user === undefined && persona === undefined) return; await port.call('story.cast', { ...(user !== undefined ? { user } : {}), ...(persona !== undefined ? { persona } : {}) }); Object.assign(model.story, { ...(user !== undefined ? { user } : {}), ...(persona !== undefined ? { persona } : {}) }); port.touch(); }

  // -- Requests a card makes of a model -----------------------------------------------------------------------------

  async ask(config: Dict, raw: boolean): Promise<string | Dict> {
    const { page } = this;
    const { bus, port } = page;
    const id = String(config.generation_id ?? crypto.randomUUID());
    const control = new AbortController();
    this.asks.get(id)?.abort();
    this.asks.set(id, control);
    try {
      const prompts = this.promptsOf(config, raw);
      for (const item of prompts) {
        control.signal.throwIfAborted();
        item.content = await page.gifts.pack(item.content);
      }
      await bus.emit('js_generation_started', id);
      const { text } = await port.ask(String(config.json_schema?.name ?? page.boot.pack.title), prompts, config.json_schema?.value ?? config.json_schema ?? null, control.signal);
      if (config.should_stream) { await bus.emit('js_stream_token_received_fully', text, id); await bus.emit('js_stream_token_received_incrementally', text, id); }
      await bus.emit('js_generation_ended', text, id);
      return config.should_return_reasoning ? { content: text, reasoning: '' } : text;
    } finally { if (this.asks.get(id) === control) this.asks.delete(id); }
  }
  /** Drawing and searching used to need a plug-in and a second service; here they are things the agent simply does. */
  async draw(prompt: string, quiet: boolean): Promise<string> {
    const { page } = this;
    const { text, files } = await page.port.ask('出图', [{ role: 'user', content: `画一张图：\n${prompt || '此刻的场景'}` }], null, new AbortController().signal, 'image');
    const picture = files.find((item) => item.kind === 'image');
    if (!picture) { page.toast('info', text || '这次没有画成'); return ''; }
    page.gifts.note([picture]);
    if (!quiet) await this.create([{ role: 'system', message: `[附件:${picture.name}]` }]);
    return (await page.gifts.url(picture.name)) ?? '';
  }
  async lookUp(query: string): Promise<string> { return (await this.page.port.ask('联网查找', [{ role: 'user', content: `查一查：${query}` }], null, new AbortController().signal, 'search')).text; }
  /** The other generation call in use: components, injections and one user line. */
  callGenerate = async (options: Dict = {}): Promise<Dict> => {
    const list = (options.components?.list ?? []) as (string | Dict)[];
    const names: Record<string, string> = { chatHistory: 'chat_history', charDescription: 'char_description', charPersonality: 'char_personality', scenario: 'scenario', personaDescription: 'persona_description', dialogueExamples: 'dialogue_examples', worldInfoBefore: 'world_info_before', worldInfoAfter: 'world_info_after' };
    const order: unknown[] = list.flatMap((item): unknown[] => (typeof item === 'string' ? (item === 'ALL' || item === 'ALL_PREON' ? ['char_description', 'scenario', 'chat_history'] : names[item] ? [names[item]] : []) : item.content ? [{ role: item.role ?? 'system', content: item.content }] : []));
    const id = crypto.randomUUID();
    options.streaming?.onStart?.(id);
    const result = String(await this.ask({ generation_id: id, ordered_prompts: [...order, 'user_input'], user_input: options.userInput ?? '', injects: options.injections ?? [] }, true));
    options.streaming?.onChunk?.(result, result);
    return { success: true, result, sessionId: id };
  };
  cancel(id: string): boolean { const found = this.asks.get(id); found?.abort(); this.asks.delete(id); return Boolean(found); }
  cancelAll(): boolean { const any = this.asks.size > 0; for (const id of [...this.asks.keys()]) this.cancel(id); return any; }

  private promptsOf(config: Dict, raw: boolean): { role: string; content: string }[] {
    const { page } = this;
    const { model } = page;
    const card = page.cardFields;
    const history = (): { role: string; content: string }[] => {
      const over = config.overrides?.chat_history?.prompts;
      if (over) return over;
      const limit = config.max_chat_history === undefined || config.max_chat_history === 'all' ? Infinity : Number(config.max_chat_history);
      const out: { role: string; content: string }[] = [];
      for (const message of [...model.chat].reverse()) { if (out.length >= limit) break; if (message.is_system) continue; const content = message.mes.replace(NOTICE, '').trim(); if (content) out.push({ role: message.is_user ? 'user' : 'assistant', content }); }
      return out.reverse();
    };
    const fields: Record<string, () => string> = {
      world_info_before: () => '', world_info_after: () => '', persona_description: () => model.story.persona, char_description: () => String(card.description ?? ''), char_personality: () => String(card.personality ?? ''), scenario: () => String(card.scenario ?? ''), dialogue_examples: () => String(card.mes_example ?? ''),
    };
    const user = String(config.user_input ?? '');
    const order: unknown[] = config.ordered_prompts ?? (raw ? ['char_description', 'scenario', 'chat_history', 'user_input'] : ['chat_history', 'user_input']);
    const out: { role: string; content: string }[] = [];
    const add = (role: unknown, content: unknown) => { const text = page.macros(typeof content === 'string' ? content : Array.isArray(content) ? content.map((item) => (typeof item === 'string' ? item : (item as Dict)?.text ?? '')).join('\n') : ''); if (text.trim()) out.push({ role: String(role ?? 'system'), content: text }); };
    for (const item of order) {
      if (item && typeof item === 'object') add((item as Dict).role, (item as Dict).content);
      else if (item === 'chat_history') for (const line of history()) add(line.role, line.content);
      else if (item === 'user_input') add('user', user);
      else if (typeof item === 'string' && fields[item]) add('system', config.overrides?.[item] ?? fields[item]!());
    }
    for (const item of (config.injects ?? []) as Dict[]) add(item.role, item.content);
    if (user && !order.includes('user_input')) add('user', user);
    return out;
  }

  // -- Taking the engine's result in -----------------------------------------------------------------------------------

  /** Fetches the story and applies it as something the page itself caused. */
  async pull(): Promise<void> { const { port } = this.page; const next = await port.call('page.refresh', { known: this.page.stamps() }); await this.refresh(next, true); port.touch(); }
  refresh(next: PageRefresh, own = false): Promise<void> { const run = this.work.then(() => this.take(next, own)); this.work = run.catch((error) => this.page.fail('刷新', error)); return run; }

  private async take(next: PageRefresh, own: boolean): Promise<void> {
    const current = this.page.model.story;
    if (next.story.id !== current.id || next.story.rev < current.rev) return;
    const { user, persona } = this.page.model.story;
    const { boot, frames } = this.page;
    const changedViews = !!next.effective && boot.effective?.viewStamp !== next.effective.viewStamp;
    if (next.effective) boot.effective = next.effective;
    if (next.dynamicViews) boot.dynamicViews = next.dynamicViews;
    else if (changedViews) boot.dynamicViews = [];
    await this.merge(next, own);
    frames.update();
    if (changedViews || next.dynamicViews) this.page.changed();
    if (user !== next.story.user || persona !== next.story.persona) await this.page.bus.emit('persona_changed', this.page.people.now.avatar_id);
  }
  private async merge(next: PageRefresh, own: boolean): Promise<void> {
    const { page } = this;
    const { model, chat, bus } = page;
    const before = model.chat.filter((message) => model.origin.has(message));
    const known = new Map(before.map((message) => [model.origin.get(message)!.stamp, message]));
    const places = new Map(before.map((message) => { const origin = model.origin.get(message)!; return [`${origin.turn}${origin.role}`, message] as const; }));
    const fresh = new Map(next.fresh.map((message) => [message.stamp, message]));
    if (next.order.some((stamp) => !known.has(stamp) && !fresh.has(stamp))) {
      const all = await page.port.call('page.refresh', { known: [] });
      if (all.story.rev !== next.story.rev || all.story.head !== next.story.head) return this.take(all, own);
      if (next.story.rev < model.story.rev) return;
      for (const message of all.fresh) fresh.set(message.stamp, message);
    }
    const waited = model.pending;
    const moved = next.story.rev !== model.story.rev;
    own ||= next.story.rev === model.ownRev && next.story.head === model.story.head && next.pending?.token === waited?.token;
    const held = model.hold();

    const list: StMessage[] = [];
    let edited = false;
    let identityChanged = false;
    for (const stamp of next.order) {
      const old = known.get(stamp);
      if (old) { list.push(old); continue; }
      const message = fresh.get(stamp);
      if (!message || page.hiddenLine(message.turn, message.role)) continue;
      const same = places.get(`${message.turn}${message.role}`);
      if (same) {
        if (same.mes !== message.text) edited = true;
        if (same.name !== message.name || model.origin.get(same)?.face !== message.face) identityChanged = true;
        list.push(model.adopt(message, same));
      } else list.push(page.dress(model.adopt(message)));
    }
    let prefix = 0;
    while (prefix < before.length && prefix < list.length && before[prefix] === list[prefix]) prefix += 1;
    const added = list.slice(prefix);
    const gone = before.length - prefix;

    // The line on its way stays visible until its answer is here.
    if (!next.pending) this.sent = [];
    else if (!this.sent.length && !next.pending.swipe) { const text = next.pending.action; const line = model.local('user', text); model.chat.pop(); this.sent = [line]; }
    const announced = this.sent.length > 0 || waited !== null;
    model.chat.length = 0;
    for (const batch of [list, this.sent, this.outbox]) for (const line of batch) model.chat.push(line);
    const changed = model.accept(next, held);
    // A page-initiated refresh may also carry a concurrent write or an engine side effect.
    // Only suppress an echo when the merged state still matches what the page saw.
    const echo = own && !changed;
    if (identityChanged) chat.faces();
    if (moved) page.books.stale();
    chatWaiting(this.sent, true, page);
    document.body.dataset.generating = String(Boolean(next.pending));

    if (next.pending && !waited) {
      chat.sync({ reveal: true });
      model.beginEcho();
      try { await bus.emit('generation_started', 'normal', {}, false); } finally { model.endEcho(); }
    }
    // answered() already delivers the variable events for a reply or swipe. All other
    // refresh paths share the same change notification after the chat is up to date.
    if (gone && prefix < Math.max(1, before.length - 2)) {
      chat.renderAll();
      await this.changedChat();
    } else if (gone && added.length) {
      const swiped = added.length === gone || (added.length === 1 && gone <= 2);
      chat.sync({ reveal: true });
      if (swiped) {
        const id = list.length - 1;
        model.beginEcho();
        try { await bus.emit('message_swiped', id); } finally { model.endEcho(); }
        await this.answered(id, held.before, waited !== null, false);
        return;
      }
      await this.changedChat();
    } else if (gone) {
      chat.sync();
      await bus.emit('message_deleted', model.chat.length);
    } else if (added.length) {
      let answered = false;
      for (const message of added) {
        const id = model.chat.indexOf(message);
        if (message.is_user) { if (!announced) { chat.sync(); await bus.emit('message_sent', id); await bus.emit('user_message_rendered', id); } continue; }
        await this.answered(id, held.before, waited !== null, true);
        answered = true;
      }
      if (answered) return;
    } else {
      if (waited && !next.pending) { chat.sync(); await bus.emit('generation_stopped'); await bus.emit('generation_ended', model.chat.length); }
      if (edited) chat.sync();
      if (edited && !echo) await bus.emit('message_updated', model.chat.length - 1);
    }
    if (changed) await this.stateMoved(held.before);
  }

  /** The moments a finished reply goes through, in the order card scripts expect them. */
  private async answered(id: number, before: Dict, waited: boolean, reveal: boolean): Promise<void> {
    const { model, chat, bus } = this.page;
    model.beginEcho();
    try {
      await bus.emit('message_received', id, 'normal');
      if (model.framework) {
        const old = this.page.wrap(before);
        const now = model.head;
        await bus.emit(MVU_EVENTS.VARIABLE_UPDATE_STARTED, clone(old), false);
        if (!this.page.validators.pending(now.stat_data ?? {}).length) await bus.emit(MVU_EVENTS.VARIABLE_UPDATE_ENDED, now, old);
        await bus.emit(MVU_EVENTS.BEFORE_MESSAGE_UPDATE, { variables: now, message_content: model.chat[id]?.mes ?? '' });
        if (id === 0) { await bus.emit(MVU_EVENTS.VARIABLE_INITIALIZED, now, 0); await bus.emit(LEGACY_INITIALIZED, now, 0); }
      }
      chat.sync({ reveal });
      await bus.emit('character_message_rendered', id, 'normal');
      if (waited) await bus.emit('generation_ended', model.chat.length);
    } finally { model.endEcho(); }
    this.page.changed();
  }
  private async stateMoved(before: Dict): Promise<void> {
    const { model, bus } = this.page;
    model.beginEcho();
    try {
      if (model.framework && !this.page.validators.pending(model.head.stat_data ?? {}).length) {
        await bus.emit(MVU_EVENTS.VARIABLE_UPDATE_ENDED, model.head, this.page.wrap(before));
      }
    } finally { model.endEcho(); }
  }
  private async changedChat(): Promise<void> { const { bus, chatId, model } = this.page; model.beginEcho(); try { await bus.emit('chat_id_changed', chatId); await bus.emit('chatLoaded', { detail: { id: chatId } }); } finally { model.endEcho(); } this.page.changed(); }
  async reload(): Promise<void> { await this.page.model.flush(); await this.pull(); this.page.chat.renderAll(); await this.changedChat(); }
}

function chatWaiting(list: StMessage[], on: boolean, page: CardPage): void { for (const message of list) page.chat.element(message)?.toggleAttribute('data-waiting', on); }
