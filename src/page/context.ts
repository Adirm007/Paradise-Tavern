/** `SillyTavern.getContext()` and the page-level things card scripts reach through it: popups, headers, settings, saving. */
import { TAVERN_EVENTS } from '../shared/host-events';
import type { CardPage } from './main';

type Dict = Record<string, any>;

export const POPUP_TYPE = { TEXT: 1, CONFIRM: 2, INPUT: 3, DISPLAY: 4, CROP: 5 } as const;
export const POPUP_RESULT = { AFFIRMATIVE: 1, NEGATIVE: 0, CANCELLED: null, CUSTOM1: 1001, CUSTOM2: 1002, CUSTOM3: 1003, CUSTOM4: 1004, CUSTOM5: 1005, CUSTOM6: 1006, CUSTOM7: 1007, CUSTOM8: 1008, CUSTOM9: 1009 } as const;

export class Popup {
  dlg: HTMLDialogElement; body: HTMLElement; content: HTMLElement; mainInput: HTMLTextAreaElement; okButton: HTMLElement; cancelButton: HTMLElement; closeButton: HTMLElement; buttonControls: HTMLElement;
  result: unknown; value: unknown; lastFocus: Element | null = null;
  inputResults = new Map<string, unknown>();
  private readonly answer: Promise<unknown>;
  private settle!: (value: unknown) => void;

  constructor(content: unknown, readonly type: number = POPUP_TYPE.TEXT, inputValue = '', readonly options: Dict = {}) {
    this.answer = new Promise((resolve) => { this.settle = resolve; });
    const dialog = this.dlg = document.createElement('dialog');
    dialog.className = `popup${options.wide ? ' wide_dialogue_popup' : ''}${options.wider ? ' wider_dialogue_popup' : ''}${options.large ? ' large_dialogue_popup' : ''}${options.transparent ? ' transparent_dialogue_popup' : ''}${options.allowHorizontalScrolling ? ' horizontal_scrolling_dialogue_popup' : ''}${options.leftAlign ? ' left_aligned_dialogue_popup' : ''}`;
    dialog.dataset.id = crypto.randomUUID();
    dialog.innerHTML = '<div class="popup-body"><div class="popup-content"></div><textarea class="popup-input text_pole result-control" rows="1"></textarea><div class="popup-inputs"></div><div class="popup-controls"><div class="popup-button-ok menu_button result-control" data-result="1" tabindex="0"></div><div class="popup-button-cancel menu_button result-control" data-result="0" tabindex="0"></div></div></div><div class="popup-button-close right_menu_button fa-solid fa-circle-xmark" data-result="null" tabindex="0"></div>';
    const find = <T extends HTMLElement>(selector: string) => dialog.querySelector<T>(selector)!;
    this.body = find('.popup-body'); this.content = find('.popup-content'); this.mainInput = find<HTMLTextAreaElement>('.popup-input'); this.okButton = find('.popup-button-ok'); this.cancelButton = find('.popup-button-cancel'); this.closeButton = find('.popup-button-close'); this.buttonControls = find('.popup-controls');
    if (typeof content === 'string') this.content.innerHTML = content;
    else if (content && typeof content === 'object') { const node = (content as Dict).jquery ? (content as Dict).get(0) : content; if (node instanceof Node || (node as Dict)?.nodeType) this.content.append(document.adoptNode(node as Node)); }
    const label = (button: HTMLElement, given: unknown, fallback: string, shown: boolean) => { button.textContent = typeof given === 'string' ? given : fallback; button.style.display = given === false || (!shown && given === undefined) ? 'none' : ''; };
    label(this.okButton, options.okButton, type === POPUP_TYPE.INPUT ? '保存' : type === POPUP_TYPE.CONFIRM ? '是' : '好', type !== POPUP_TYPE.DISPLAY);
    label(this.cancelButton, options.cancelButton, type === POPUP_TYPE.CONFIRM ? '否' : '取消', type === POPUP_TYPE.CONFIRM || type === POPUP_TYPE.INPUT);
    this.closeButton.style.display = type === POPUP_TYPE.DISPLAY ? '' : 'none';
    this.mainInput.style.display = type === POPUP_TYPE.INPUT ? '' : 'none';
    this.mainInput.value = inputValue ?? '';
    this.mainInput.rows = options.rows ?? 1;
    if (options.placeholder) this.mainInput.placeholder = options.placeholder;
    for (const item of (options.customInputs ?? []) as Dict[]) {
      const row = document.createElement('label');
      row.className = 'checkbox_label justifyCenter';
      row.innerHTML = item.type === 'text' || item.type === 'textarea' ? `<span></span><${item.type === 'text' ? 'input' : 'textarea'} class="text_pole">${item.type === 'text' ? '' : '</textarea>'}` : '<input type="checkbox"><span></span>';
      const field = row.querySelector<HTMLInputElement>('input,textarea')!;
      field.id = item.id;
      if (field.type === 'checkbox') field.checked = Boolean(item.defaultState); else field.value = String(item.defaultState ?? '');
      row.querySelector('span')!.textContent = item.label ?? '';
      if (item.tooltip) row.title = item.tooltip;
      find('.popup-inputs').append(row);
    }
    ((options.customButtons ?? []) as (string | Dict)[]).forEach((item, index) => {
      const given: Dict = typeof item === 'string' ? { text: item, result: index + 2 } : item;
      const button = document.createElement('div');
      button.className = `menu_button popup-button-custom result-control ${[given.classes ?? []].flat().join(' ')}`;
      button.tabIndex = 0;
      button.dataset.result = String(given.result ?? '');
      if (given.icon) { const icon = document.createElement('i'); icon.className = `fa-solid ${given.icon}`; button.append(icon, ' '); }
      button.append(given.text ?? '');
      if (given.action) button.addEventListener('click', given.action);
      if (given.appendAtEnd) this.buttonControls.append(button); else this.buttonControls.prepend(button);
    });
    dialog.addEventListener('click', (event) => { const button = (event.target as HTMLElement).closest<HTMLElement>('[data-result]'); if (button && button.dataset.result !== '' && button.style.display !== 'none') void this.complete(button.dataset.result === 'null' ? null : Number(button.dataset.result)); });
    dialog.addEventListener('keydown', (event) => { if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return; const at = event.target as HTMLElement; if (at.dataset.result !== undefined) { at.click(); return; } if ((at === this.mainInput && (options.rows ?? 1) === 1) || at.tagName !== 'TEXTAREA') void this.complete(options.defaultResult ?? 1); });
    dialog.addEventListener('cancel', (event) => { event.preventDefault(); void this.complete(null); });
  }

  async show(): Promise<unknown> {
    this.lastFocus = document.activeElement;
    document.body.append(this.dlg);
    this.dlg.showModal();
    this.options.onOpen?.(this);
    if (this.type === POPUP_TYPE.INPUT) this.mainInput.focus();
    return this.answer;
  }
  async complete(result: unknown): Promise<unknown> {
    const text = this.mainInput.value;
    this.result = result;
    this.value = this.type === POPUP_TYPE.INPUT ? ((result as number) >= 1 ? text : result === 0 ? false : null) : result;
    this.dlg.querySelectorAll<HTMLInputElement>('.popup-inputs input,.popup-inputs textarea').forEach((field) => this.inputResults.set(field.id, field.type === 'checkbox' ? field.checked : field.value));
    if (this.options.onClosing && (await this.options.onClosing(this)) === false) return undefined;
    this.dlg.close();
    this.dlg.remove();
    await this.options.onClose?.(this);
    (this.lastFocus as HTMLElement | null)?.focus?.();
    this.settle(this.value);
    return this.value;
  }
  completeAffirmative() { return this.complete(POPUP_RESULT.AFFIRMATIVE); }
  completeNegative() { return this.complete(POPUP_RESULT.NEGATIVE); }
  completeCancelled() { return this.complete(POPUP_RESULT.CANCELLED); }

  static readonly show = {
    input: async (header: string | null, text = '', value = '', options: Dict = {}) => { const given = await new Popup(heading(header, text), POPUP_TYPE.INPUT, value, options).show(); return given === false || given === null ? null : String(given); },
    confirm: (header: string | null, text = '', options: Dict = {}) => new Popup(heading(header, text), POPUP_TYPE.CONFIRM, '', options).show(),
    text: (header: string | null, text = '', options: Dict = {}) => new Popup(heading(header, text), POPUP_TYPE.TEXT, '', options).show(),
  };
  static readonly util = { popups: [] as Popup[], isPopupOpen: () => document.querySelector('dialog.popup[open]') !== null, getTopmostModalLayer: () => [...document.querySelectorAll<HTMLElement>('dialog[open]')].at(-1) ?? document.body };
}
const heading = (header: string | null, text: string) => `${header ? `<h3>${header}</h3>` : ''}${text ?? ''}`;

export const callGenericPopup = (content: unknown, type: number = POPUP_TYPE.TEXT, value = '', options: Dict = {}) => new Popup(content, type, value, options).show();
const LEGACY = { text: POPUP_TYPE.TEXT, confirm: POPUP_TYPE.CONFIRM, input: POPUP_TYPE.INPUT } as Record<string, number>;
export const callPopup = async (content: unknown, type = 'text', value = '', options: Dict = {}) => { const given = await callGenericPopup(content, LEGACY[type] ?? POPUP_TYPE.TEXT, value, options); return type === 'confirm' ? given === 1 : given; };

const debounce = (fn: () => unknown, wait: number) => { let timer: ReturnType<typeof setTimeout> | undefined; return () => { clearTimeout(timer); timer = setTimeout(() => void fn(), wait); }; };

export class HostContext {
  readonly settings: Dict;
  private saved = '';
  readonly api: Dict;

  constructor(private readonly page: CardPage) {
    const { model } = page;
    const kept = model.store.storage.$settings;
    this.settings = { regex: [], ...(kept ? (JSON.parse(kept) as Dict) : {}) };
    this.saved = JSON.stringify(this.settings);
    const save = async () => { const text = JSON.stringify(this.settings); if (text === this.saved) return; this.saved = text; model.store.storage.$settings = text; model.saveStore(); };
    const saveSoon = debounce(save, 500);
    const chatSoon = debounce(() => page.flow.saveChat(), 700);
    const helper = page.pageHelper;
    const context: Dict = {
      get accountStorage() { return window.localStorage; }, get chat() { return model.chat; }, get name1() { return model.story.user; }, get name2() { return model.story.char; },
      get characterId() { return '0'; }, get this_chid() { return '0'; }, groupId: null, groups: [], onlineStatus: 'Connected', mainApi: 'openai', maxContext: 200_000, menuType: 'chat', tags: [], tagMap: {}, extensionPrompts: page.flow.prompts,
      get characters() { return page.characters; }, get chatId() { return page.chatId; }, get chatMetadata() { return page.metadata; }, extensionSettings: this.settings, chatCompletionSettings: page.completion, get powerUserSettings() { return page.people.settings(); }, textCompletionSettings: {},
      eventSource: page.source, eventTypes: TAVERN_EVENTS, event_types: TAVERN_EVENTS,
      getCurrentChatId: () => page.chatId, getRequestHeaders: () => ({ 'Content-Type': 'application/json' }), getCharacters: async () => undefined, unshallowCharacter: async () => undefined, selectCharacterById: async () => undefined, openCharacterChat: async () => undefined, getOneCharacter: async () => undefined,
      saveChat: () => page.flow.saveChat(), saveChatDebounced: chatSoon, saveMetadata: () => page.saveMetadata(), saveMetadataDebounced: debounce(() => page.saveMetadata(), 500), saveSettingsDebounced: saveSoon, saveSettings: save,
      updateChatMetadata: (value: Dict, reset = false) => { const target = page.metadata; if (reset) for (const key of Object.keys(target)) if (key !== 'variables') delete target[key]; Object.assign(target, value); page.saveMetadata(); },
      substituteParams: (text: string, options: unknown) => page.macros(text, typeof options === 'object' && options ? (options as Dict) : undefined), substituteParamsExtended: (text: string) => page.macros(text), getTokenCount: (text: string) => Math.ceil(String(text).length / 1.6), getTokenCountAsync: async (text: string) => Math.ceil(String(text).length / 1.6), getTextTokens: (_type: unknown, text: string) => [...String(text)].map((ch) => ch.codePointAt(0)),
      addOneMessage: (message: Dict) => { page.chat.sync(); void message; }, deleteLastMessage: () => helper.deleteChatMessages([model.chat.length - 1]), deleteMessage: (id: number) => helper.deleteChatMessages([id]), printMessages: async () => { page.chat.renderAll(); }, clearChat: async () => undefined, reloadCurrentChat: () => page.flow.reload(), updateMessageBlock: (id: number) => page.chat.paint(Number(id), true), appendMediaToMessage: () => undefined, messageFormatting: (text: string, _name: string, _system: boolean, user: boolean, id: number) => page.chat.format(text, Boolean(user), Number(id)), scrollChatToBottom: () => page.chat.bottom(), swipe: { left: () => page.flow.swipe(-1), right: () => page.flow.swipe(1), to: (_event: unknown, side: string) => page.flow.swipe(side === 'left' ? -1 : 1) }, showSwipeButtons: () => page.chat.sync(), hideSwipeButtons: () => undefined,
      generate: () => page.flow.trigger(), Generate: () => page.flow.trigger(), sendStreamingRequest: async () => '', sendGenerationRequest: async () => '', stopGeneration: () => page.flow.stop(), sendSystemMessage: (_type: string, text: string) => helper.createChatMessages([{ role: 'system', message: text ?? '' }]),
      generateRaw: (given: Dict | string, ...rest: unknown[]) => { const config = typeof given === 'string' ? { prompt: given, systemPrompt: rest[3] } : given; const system = config.systemPrompt ? [{ role: 'system', content: String(config.systemPrompt) }] : []; const list = Array.isArray(config.prompt) ? (config.prompt as { role: string; content: string }[]) : [{ role: 'user', content: String(config.prompt ?? '') }]; return page.flow.ask({ ordered_prompts: [...system, ...list], json_schema: config.jsonSchema }, true); },
      generateQuietPrompt: (given: Dict | string) => page.flow.ask(typeof given === 'string' ? { user_input: given } : { user_input: given.quietPrompt, json_schema: given.jsonSchema }, false), setExtensionPrompt: page.flow.setPrompt,
      executeSlashCommandsWithOptions: async (text: string) => { const pipe = await page.slash(text); return { pipe, interrupt: false, isAborted: false, isError: false }; }, executeSlashCommands: async (text: string) => ({ pipe: await page.slash(text) }), registerSlashCommand: (name: string, fn: (...args: unknown[]) => unknown, aliases: string[] = []) => { for (const item of [name, ...aliases]) page.commands.set(item.toLowerCase(), fn); },
      SlashCommandParser: { commands: {}, addCommandObject: (command: Dict) => { for (const item of [command.name, ...(command.aliases ?? [])]) page.commands.set(String(item).toLowerCase(), command.callback); } }, SlashCommand: { fromProps: (props: Dict) => props }, SlashCommandArgument: { fromProps: (props: Dict) => props }, SlashCommandNamedArgument: { fromProps: (props: Dict) => props }, ARGUMENT_TYPE: { STRING: 'string', NUMBER: 'number', RANGE: 'range', BOOLEAN: 'bool', VARIABLE_NAME: 'varname', CLOSURE: 'closure', SUBCOMMAND: 'subcommand', LIST: 'list', DICTIONARY: 'dictionary' },
      registerMacro: (name: string, value: unknown) => { page.named.set(String(name).toLowerCase(), value); }, unregisterMacro: (name: string) => { page.named.delete(String(name).toLowerCase()); }, macros: { register: (name: string, options: Dict) => page.named.set(String(name).toLowerCase(), options.handler ?? options), registry: { unregisterMacro: (name: string) => page.named.delete(String(name).toLowerCase()) } },
      registerFunctionTool: (tool: Dict) => { page.note(`registerFunctionTool(${String(tool?.name)})`); }, unregisterFunctionTool: () => undefined, isToolCallingSupported: () => false, canPerformToolCalls: () => false, ToolManager: { registerFunctionTool: (tool: Dict) => page.note(`registerFunctionTool(${String(tool?.name)})`), unregisterFunctionTool: () => undefined, isToolCallingSupported: () => false, canPerformToolCalls: () => false, tools: [] },
      Popup, POPUP_TYPE, POPUP_RESULT, callGenericPopup, callPopup, showLoader: () => document.body.classList.add('pt-loading'), hideLoader: async () => document.body.classList.remove('pt-loading'), loader: { show: () => document.body.classList.add('pt-loading'), hide: async () => document.body.classList.remove('pt-loading') },
      getThumbnailUrl: (type: string, name?: string) => (type === 'persona' ? page.people.face(name) : page.port.avatars.char), t: (parts: TemplateStringsArray | string, ...values: unknown[]) => (typeof parts === 'string' ? parts : parts.reduce((all, item, index) => all + item + (index < values.length ? String(values[index]) : ''), '')), translate: (text: string) => text, getCurrentLocale: () => 'zh-cn', addLocaleData: () => undefined, isMobile: () => innerWidth < 640, shouldSendOnEnter: () => true, humanizedDateTime: () => new Date().toLocaleString('zh-CN'), timestampToMoment: (value: unknown) => ({ format: () => new Date(value as string).toLocaleString('zh-CN'), valueOf: () => +new Date(value as string) }), uuidv4: () => crypto.randomUUID(),
      loadWorldInfo: async (name: string) => (page.books.has(name) ? { entries: Object.fromEntries((await page.books.get(name)).map((entry) => [entry.uid, { uid: entry.uid, comment: entry.name, content: entry.content, disable: !entry.enabled, constant: entry.strategy.type === 'constant', key: entry.strategy.keys, keysecondary: entry.strategy.keys_secondary.keys, order: entry.position.order, depth: entry.position.depth, probability: entry.probability, extensions: {} }])) } : null),
      saveWorldInfo: async (name: string, data: Dict) => { const live = new Map((await page.books.get(name)).map((entry) => [entry.uid as number, entry])); await page.books.replace(name, Object.values((data.entries ?? {}) as Record<string, Dict>).map((entry) => { const old = live.get(entry.uid); return { ...old, uid: entry.uid, name: entry.comment, content: entry.content, enabled: !entry.disable, strategy: { ...old?.strategy, type: entry.constant ? 'constant' : 'selective', keys: entry.key ?? [], keys_secondary: { logic: 'and_any', keys: entry.keysecondary ?? [] } }, position: { ...old?.position, order: entry.order ?? 100, depth: entry.depth ?? 4 }, probability: entry.probability ?? 100 }; })); },
      reloadWorldInfoEditor: () => undefined, updateWorldInfoList: async () => undefined, convertCharacterBook: (book: Dict) => book, getWorldInfoNames: () => page.books.names(), getWorldInfoPrompt: async () => ({ worldInfoString: '', worldInfoBefore: '', worldInfoAfter: '' }), getCharacterCardFields: () => page.cardFields, renderExtensionTemplateAsync: async () => '', renderExtensionTemplate: () => '', registerDataBankScraper: () => undefined, registerDebugFunction: () => undefined, getExtensionManifest: () => null, openThirdPartyExtensionMenu: () => undefined, importFromExternalUrl: async () => undefined, importTags: async () => undefined,
      writeExtensionField: async (_id: unknown, key: string, value: unknown) => { page.characters[0]!.data.extensions[key] = value; model.store.character.$extensions = { ...(model.store.character.$extensions as Dict | undefined), [key]: value } as never; model.saveStore(); },
      variables: { local: page.variableBag('chat'), global: page.variableBag('global') }, getPresetManager: () => ({ getSelectedPreset: () => '', getSelectedPresetName: () => '', getAllPresets: () => [], getPresetList: () => ({ presets: [], preset_names: {} }), getCompletionPresetByName: () => null, savePreset: async () => undefined }), getChatCompletionModel: () => 'agent', ConnectionManagerRequestService: { getSupportedProfiles: () => [] }, parseReasoningFromString: (text: string) => { const found = /<think(?:ing)?>([\s\S]*?)<\/think(?:ing)?>\s*([\s\S]*)/i.exec(text); return found ? { reasoning: found[1]!.trim(), content: found[2]! } : null; }, activateSendButtons: () => undefined, deactivateSendButtons: () => undefined, saveReply: async () => undefined, extractMessageFromData: (data: Dict) => data?.content ?? data?.choices?.[0]?.message?.content ?? '', symbols: { ignore: Symbol.for('ignore') }, constants: { unset: Symbol.for('unset') },
      libs: page.libs,
    };
    context.getContext = () => context;
    this.api = context;
  }

  /** In frames the namespace carries the context's members directly. */
  get merged(): Dict { return this.api; }
}
