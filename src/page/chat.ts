/** The message list, the message box and the button bar, built with the ids and classes card code looks for. */
import type { CardPage } from './main';
import type { StMessage } from './model';
import { Shape } from './shape';
import { Tools } from './tools';

const STEP = 20;
const SHELL = `
<div id="bg1"></div><div id="bg_custom"></div>
<div id="top-bar"></div><div id="top-settings-holder"></div><div id="left-nav-panel"></div><div id="right-nav-panel"></div><div id="WorldInfo"></div><div id="rm_extensions_block"><div id="extensions_settings"></div><div id="extensions_settings2"></div></div>
<div id="sheld"><div id="sheldheader"></div>
<div id="chat"><button id="pt-earlier" type="button" hidden>显示更早的楼层</button></div>
<div id="form_sheld"><div id="dialogue_del_mes"></div>
<div id="send_form" class="no-connection-text">
<div id="pt-tools-head"><b>卡片工具</b><small>都是原卡自己带来的按钮</small><button type="button" data-do="pin">固定常用</button><button type="button" data-do="close" class="fa-solid fa-chevron-down" title="收起"></button></div>
<div id="qr--bar"></div>
<div id="pt-pins" role="toolbar" aria-label="固定的卡片工具"></div><div id="pt-hand" aria-label="随下一句递出"></div>
<div id="nonQRFormItems"><div id="leftSendForm" class="alignContentCenter"><div id="options_button" class="fa-solid fa-bars interactable" title="选项" tabindex="0"></div><div id="extensionsMenuButton" class="fa-solid fa-magic-wand-sparkles interactable" title="扩展菜单" tabindex="0"></div><label id="attachFile" class="fa-solid fa-paperclip interactable" title="递一张图或一个文件，对方会真的看" tabindex="0"><input type="file" multiple hidden data-pt-own="1"></label><div id="pt-tools" class="fa-solid fa-toolbox interactable" role="button" title="卡片工具" tabindex="0" hidden></div></div>
<textarea id="send_textarea" name="text" class="mdHotkeys" rows="1" autocomplete="off" placeholder="写下你要做的事"></textarea>
<div id="rightSendForm" class="alignContentCenter"><div id="mes_stop" class="mes_stop interactable" title="收回这句话" tabindex="0"><i class="fa-solid fa-circle-stop"></i></div><div id="mes_continue" class="fa-fw fa-solid fa-arrow-right interactable" title="让故事继续" tabindex="0"></div><div id="send_but" class="fa-solid fa-paper-plane interactable" title="送出" tabindex="0"></div></div></div>
</div></div></div>
<div id="options" class="options-content"><a id="pt-who"><i class="fa-lg fa-solid fa-masks-theater"></i> <span>换个身份</span></a><a id="option_regenerate"><i class="fa-lg fa-solid fa-repeat"></i> <span>重写这一幕</span></a><a id="option_continue"><i class="fa-lg fa-solid fa-arrow-right"></i> <span>让故事继续</span></a><a id="option_delete_mes"><i class="fa-lg fa-solid fa-trash-can"></i> <span>退回上一幕</span></a></div>
<div id="extensionsMenu" class="options-content list-group"></div>
<div id="movingDivs"></div><div id="loader"></div>`;

const time = (at: string) => { const date = new Date(at); return Number.isNaN(+date) ? '' : date.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }); };

export class ChatView {
  root!: HTMLElement;
  private readonly elements = new Map<StMessage, HTMLElement>();
  private readonly painted = new WeakMap<HTMLElement, string>();
  private from = 0;

  constructor(private readonly page: CardPage) {}

  build(): void {
    const { page } = this;
    document.body.innerHTML = SHELL;
    this.root = document.getElementById('chat')!;
    new Shape(page).build();
    new Tools(page).build();
    page.gifts.hold(page.port.tray);
    const box = document.getElementById('send_textarea') as HTMLTextAreaElement;
    const send = () => { const text = box.value; box.value = ''; box.dispatchEvent(new Event('input', { bubbles: true })); void page.flow.submit(text); };
    const press = (id: string, act: () => unknown) => { const at = document.getElementById(id)!; at.addEventListener('click', () => { act(); }); at.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); at.click(); } }); };
    press('send_but', send);
    press('mes_continue', () => page.flow.trigger());
    press('mes_stop', () => page.flow.stop());
    press('pt-who', () => page.port.who());
    press('option_regenerate', () => { const last = page.model.chat.at(-1); if (last) { last.swipe_id = last.swipes.length - 1; void page.flow.swipe(1); } });
    press('option_continue', () => page.flow.trigger());
    press('option_delete_mes', () => { const last = page.model.chat.length - 1; if (last > 0) void page.flow.remove(page.model.chat[last]!.is_user || !page.model.chat[last - 1]?.is_user ? [last] : [last - 1, last], 'affected'); });
    for (const [button, menu] of [['options_button', 'options'], ['extensionsMenuButton', 'extensionsMenu']] as const) press(button, () => { const at = document.getElementById(menu)!; const open = !at.classList.contains('openDrawer'); document.querySelectorAll('.options-content').forEach((item) => item.classList.remove('openDrawer')); at.classList.toggle('openDrawer', open); const from = document.getElementById(button)!.getBoundingClientRect(); Object.assign(at.style, { left: `${Math.max(8, Math.min(from.left, innerWidth - at.offsetWidth - 8))}px`, right: 'auto', bottom: `${innerHeight - from.top + 8}px` }); });
    document.addEventListener('click', (event) => { if (!(event.target as Element).closest('#options_button,#extensionsMenuButton')) document.querySelectorAll('.options-content').forEach((item) => item.classList.remove('openDrawer')); });
    box.addEventListener('keydown', (event) => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); send(); } });
    box.addEventListener('input', () => { page.port.draft(box.value); });
    const picker = document.querySelector<HTMLInputElement>('#attachFile input')!;
    picker.addEventListener('change', () => { void page.gifts.hand([...picker.files!], null); picker.value = ''; });
    page.gifts.listen(window, () => page.scriptCode);
    document.getElementById('pt-earlier')!.addEventListener('click', () => this.earlier());
    this.root.addEventListener('click', (event) => {
      const at = event.target as Element;
      const holder = at.closest<HTMLElement>('.mes');
      if (!holder) return;
      const index = Number(holder.getAttribute('mesid'));
      if (at.closest('.swipe_right')) void page.flow.swipe(1);
      else if (at.closest('.swipe_left')) void page.flow.swipe(-1);
      else if (at.closest('.mes_copy')) void page.port.copy(page.model.chat[index]?.mes ?? '').then((done) => page.toast(done ? 'success' : 'warning', done ? '已复制这一层的原文' : '浏览器没有给复制权限'));
      else if (at.closest('.mes_edit')) this.edit(holder, index);
    });
  }

  element(message: StMessage): HTMLElement | undefined { return this.elements.get(message); }
  at(index: number): HTMLElement | undefined { const message = this.page.model.chat[index]; return message && this.elements.get(message); }
  /** How far a message is from the newest one, hidden lines aside. */
  depth(index: number): number | undefined { const { chat } = this.page.model; if (chat[index]?.is_system) return undefined; let depth = 0; for (let at = chat.length - 1; at > index; at -= 1) if (!chat[at]!.is_system) depth += 1; return depth; }

  private make(message: StMessage): HTMLElement {
    const holder = document.createElement('div');
    holder.className = 'mes';
    holder.innerHTML = '<div class="for_checkbox"></div><input type="checkbox" class="del_checkbox"><div class="mesAvatarWrapper"><div class="avatar"><img alt=""></div><div class="mesIDDisplay"></div><div class="mes_timer"></div><div class="tokenCounterDisplay"></div></div><div class="swipe_left fa-solid fa-chevron-left" title="上一个版本"></div><div class="mes_block"><div class="ch_name flex-container justifySpaceBetween"><div class="flex-container flex1 alignItemsBaseline"><span class="name_text"></span><i class="mes_ghost fa-solid fa-ghost"></i><small class="timestamp"></small></div><div class="mes_buttons"><div class="mes_button mes_copy fa-solid fa-copy" title="复制原文" tabindex="0"></div><div class="mes_button mes_edit fa-solid fa-pencil" title="修改" tabindex="0"></div></div></div><details class="mes_reasoning_details"><div class="mes_reasoning"></div></details><div class="mes_text"></div><div class="mes_media_wrapper"></div><div class="mes_file_wrapper"></div><div class="mes_bias"></div></div><div class="flex-container swipeRightBlock flexFlowColumn flexNoGap"><div class="swipe_right fa-solid fa-chevron-right" title="下一个版本"></div><div class="swipes-counter"></div></div>';
    this.elements.set(message, holder);
    return holder;
  }

  private head(message: StMessage, holder: HTMLElement, index: number): void {
    const set = (name: string, value: string) => { if (holder.getAttribute(name) !== value) holder.setAttribute(name, value); };
    set('mesid', String(index)); set('ch_name', message.name); set('is_user', String(message.is_user)); set('is_system', String(Boolean(message.is_system))); set('swipeid', String(message.swipe_id ?? 0)); set('timestamp', time(message.send_date)); if (message.extra?.type) set('type', String(message.extra.type));
    const image = holder.querySelector<HTMLImageElement>('.avatar img')!;
    const face = this.page.model.faceOf(message);
    if (image.getAttribute('src') !== face) image.src = face;
    const text = (selector: string, value: string) => { const node = holder.querySelector(selector)!; if (node.textContent !== value) node.textContent = value; };
    text('.name_text', message.name); text('.mesIDDisplay', `#${index}`); text('.timestamp', time(message.send_date)); text('.swipes-counter', `${(message.swipe_id ?? 0) + 1}\u200b/\u200b${message.swipes?.length ?? 1}`);
    const last = index === this.page.model.chat.length - 1;
    holder.classList.toggle('last_mes', last);
    holder.toggleAttribute('data-swipes', last && !message.is_user && (index > 0 || (message.swipes?.length ?? 1) > 1));
  }

  /** Someone was given another picture: change it where it already hangs. */
  faces(): void { this.page.model.chat.forEach((message, index) => { const holder = this.elements.get(message); if (holder) this.head(message, holder, index); }); }

  /** Display text of a message after the card's rules and this page's own macros. */
  private shown(index: number): { text: string; views: string[] } {
    const { page } = this;
    const message = page.model.chat[index]!;
    const out = page.format.shown(page.gifts.resolve(message.mes), message.is_user, this.depth(index));
    const dressed = message.is_user || message.is_system ? null : page.template(message.mes, index);
    if (dressed) return { text: dressed.page ? `\n\n\`\`\`\`\`\`html\n<body data-pt-template></body>${dressed.text}\n\`\`\`\`\`\`\n` : dressed.text, views: out.views };
    return { text: page.pageMacros(out.text, { message_id: index, role: message.is_user ? 'user' : 'assistant' }), views: out.views };
  }

  /** Repaints one message when what it would show has changed. */
  paint(index: number, force = false): boolean {
    const { page } = this;
    const message = page.model.chat[index];
    const holder = message && this.elements.get(message);
    if (!message || !holder) return false;
    this.head(message, holder, index);
    const { text, views } = this.shown(index);
    if (!force && this.painted.get(holder) === text) return false;
    this.painted.set(holder, text);
    const body = holder.querySelector<HTMLElement>('.mes_text')!;
    page.frames.clear(body);
    const marked = page.gifts.slots(text);
    const { html, frames } = page.format.render(marked.text);
    body.innerHTML = html;
    page.gifts.dress(holder, body, page.model.filesOf(message), marked.named, message.mes);
    page.gallery.dress(body);
    const mine = page.boot.ui.views.filter((view) => view.regex && views.includes(view.regex)).map((view) => view.id);
    body.dataset.view = mine.filter((id) => !frames.some((item) => item.view === id)).join(' ');
    body.querySelectorAll('script').forEach((item) => item.remove());
    page.frames.message(index, body, frames, (this.depth(index) ?? 0) < 4);
    return true;
  }
  async refresh(index: number): Promise<void> { const message = this.page.model.chat[index]; if (!message || !this.elements.has(message)) return; this.paint(index, true); this.page.changed(); await this.page.bus.emit(message.is_user ? 'user_message_rendered' : 'character_message_rendered', index); }
  format(text: string, user: boolean, index: number): string { const { page } = this; const out = page.format.shown(text, user, index >= 0 ? this.depth(index) : undefined); return page.format.render(page.pageMacros(out.text, { message_id: index })).html; }

  /** Lines the list up with the chat, newest first, touching only what differs. */
  sync(options: { reveal?: boolean } = {}): void {
    const { model } = this.page;
    const { chat } = model;
    if (this.from > chat.length - 1) this.from = Math.max(0, chat.length - STEP);
    const live = new Set(chat.slice(this.from));
    for (const [message, holder] of this.elements) if (!live.has(message)) { this.page.frames.clear(holder); holder.remove(); this.elements.delete(message); }
    let next: ChildNode | null = null;
    const made: number[] = [];
    for (let index = chat.length - 1; index >= this.from; index -= 1) {
      const message = chat[index]!;
      const holder = this.elements.get(message) ?? (made.push(index), this.make(message));
      if (holder.parentNode !== this.root || holder.nextSibling !== next) this.root.insertBefore(holder, next);
      next = holder;
    }
    for (let index = chat.length - 1; index >= this.from; index -= 1) this.paint(index);
    document.getElementById('pt-earlier')!.hidden = this.from === 0;
    this.page.applyFocus();
    if (options.reveal && made.length) this.reveal(Math.min(...made));
  }
  renderAll(): void {
    for (const holder of this.elements.values()) { this.page.frames.clear(holder); holder.remove(); }
    this.elements.clear();
    this.from = Math.max(0, this.page.model.chat.length - STEP);
    this.sync();
    this.bottom();
  }
  private earlier(): void { const top = this.root.scrollHeight - this.root.scrollTop; this.from = Math.max(0, this.from - STEP); this.sync(); this.root.scrollTop = this.root.scrollHeight - top; void this.page.bus.emit('more_messages_loaded'); }

  bottom(): void { this.root.scrollTop = this.root.scrollHeight; }
  /** A new scene is read from its first line, not its last. */
  private reveal(index: number): void { const holder = this.at(index); if (!holder) return; const top = holder.offsetTop - this.root.offsetTop; this.root.scrollTo({ top: holder.offsetHeight > this.root.clientHeight ? top : this.root.scrollHeight, behavior: 'smooth' }); }

  private edit(holder: HTMLElement, index: number): void {
    const { page } = this;
    const message = page.model.chat[index];
    const body = holder.querySelector<HTMLElement>('.mes_text')!;
    if (!message || holder.querySelector('.edit_textarea')) return;
    const box = document.createElement('textarea');
    box.className = 'edit_textarea text_pole';
    box.value = message.mes;
    box.style.cssText = `min-height:${Math.min(420, Math.max(120, body.offsetHeight))}px;resize:vertical`;
    const row = document.createElement('div');
    row.className = 'flex-container';
    row.innerHTML = '<div class="menu_button mes_edit_done">保存</div><div class="menu_button mes_edit_cancel">放弃</div>';
    body.hidden = true;
    body.after(box, row);
    box.focus();
    const close = () => { box.remove(); row.remove(); body.hidden = false; };
    row.querySelector('.mes_edit_cancel')!.addEventListener('click', close);
    row.querySelector('.mes_edit_done')!.addEventListener('click', () => { const text = box.value; close(); if (text === message.mes) return; void page.flow.rewrite(index, text).then(async () => { this.paint(index, true); page.changed(); await page.bus.emit('message_edited', index); await page.bus.emit('message_updated', index); }, (error) => page.toast('error', `没有改成：${(error as Error).message}`)); });
  }

  // -- Buttons card scripts add --------------------------------------------------------------------------------

  drawButtons(): void {
    const bar = document.getElementById('qr--bar')!;
    bar.querySelectorAll('.th-button').forEach((item) => item.remove());
    for (const script of this.page.scripts) {
      const list = (this.page.buttons.get(script.id) ?? []).filter((item) => item.visible);
      if (!script.enabled || !list.length) continue;
      const set = document.createElement('div');
      set.className = 'qr--buttons th-button';
      set.id = `script_container_${script.id}`;
      set.dataset.title = script.title;
      for (const item of list) { const button = document.createElement('div'); button.className = 'qr--button menu_button interactable'; button.id = `${script.id}_${item.name}`; button.tabIndex = 0; button.setAttribute('script_id', script.id); button.textContent = item.name; button.addEventListener('click', () => { this.page.model.wake(); void this.page.bus.emit(`${script.id}_${item.name}`); }); set.append(button); }
      bar.append(set);
    }
  }
}
