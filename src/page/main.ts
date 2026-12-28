/** The card's own page: its panels, its scripts and the chat they were written for, over the story kept by the engine. */
import DOMPurify from 'dompurify';
import jquery from 'jquery';
import JSON5 from 'json5';
import lodash from 'lodash';
import showdown from 'showdown';
import toastr from 'toastr';
import toastrCss from 'toastr/build/toastr.css';
import * as YAML from 'yaml';
import * as zod from 'zod';
import { clone, expandMacros, frameworkApi, Validators, variableApi, type VariableTable } from '../shared/host-kit';
import { LEGACY_INITIALIZED, MVU_EVENTS, TAVERN_EVENTS } from '../shared/host-events';
import type { PageBoot } from '../shared/api';
import type { RegexRecord, UiFile } from '../shared/pack';
import type { RewriteNames } from '../shared/rewrite';
import { readVariable, runSlash, slashText, type SlashCall } from '../shared/slash';
import { dumpYaml, indexedYaml } from '../shared/values';
import { AudioDecks } from './audio';
import { Books } from './books';
import { ChatView } from './chat';
import { HostContext, Popup, POPUP_RESULT, POPUP_TYPE, callGenericPopup, callPopup } from './context';
import { EventBus, type Listener } from './events';
import { Flow } from './flow';
import { Frames, wearIcons, type FrameOwner } from './frames';
import { helperFor } from './helper';
import { PageModel, type StMessage } from './model';
import { People } from './people';
import pageCss from './page.css';
import { PORTS, type PageHandle, type PageMode, type PagePort } from './port';
import { GALLERIES, Gallery } from './gallery';
import { Gifts } from './gifts';
import { equip, inject, type RealmHost } from './realm';
import { Formatter } from './render';
import { fillHoles, isPageTemplate, readHoles, TEMPLATE_KEY, templateFor, type TemplateSettings } from './template';

type Dict = Record<string, any>;
type Win = any;

const PAGE: FrameOwner = { id: 'page', name: 'page', kind: 'page', native: false, message: null, script: null, view: null };
const FRAMEWORK_MARK = /VARIABLE_UPDATE_ENDED\s*[:=]\s*["']mag_variable_update_ended["']/;
const isOn = (text: string) => /^(?:1|on|true|yes)$/i.test(text.trim());

/** Runs a template in the window that asked for it. The policy forbids building functions from text, so the text goes through a script element. */
async function runTemplate(win: Win, source: string, scope: Dict): Promise<string> {
  let body = 'let __o="";const print=(...a)=>{__o+=a.join("")};const __e=(v)=>{if(v!==undefined&&v!==null)__o+=String(v)};const __x=(v)=>__e(String(v??"").replace(/[&<>"\']/g,(c)=>"&#"+c.charCodeAt(0)+";"));with(__c){';
  let at = 0;
  for (const match of source.matchAll(/<%([_=\-#%]?)([\s\S]*?)([_-]?)%>(\n?)/g)) {
    const [all, kind, code, tail, line] = match;
    let text = source.slice(at, match.index);
    if (kind === '_') text = text.replace(/[ \t]*$/, '');
    if (text) body += `__o+=${JSON.stringify(text)};`;
    at = match.index! + all.length;
    if (kind === '%') body += `__o+=${JSON.stringify(`<%${code}${tail}%>`)};`;
    else if (kind === '=') body += `__x(${code}\n);`;
    else if (kind === '-') body += `__e(${code}\n);`;
    else if (kind !== '#') body += `${code}\n`;
    if (line && !tail) body += '__o+="\\n";';
  }
  body += `__o+=${JSON.stringify(source.slice(at))};}return __o;`;
  const slot = `__pt_tpl_${Math.random().toString(36).slice(2)}`;
  if (!inject(win, `window.${slot}=async function(__c){${body}};`)) throw new SyntaxError('模板没有通过解析');
  const run = win[slot];
  delete win[slot];
  return run(scope);
}

export class CardPage {
  readonly boot: PageBoot;
  readonly bus: EventBus;
  readonly model: PageModel;
  readonly books: Books;
  readonly frames: Frames;
  readonly chat: ChatView;
  readonly flow: Flow;
  readonly people = new People(this);
  readonly audio: AudioDecks;
  readonly gifts: Gifts;
  readonly gallery = new Gallery(this);
  /** The player has written something here and not sent it. */
  typed = false;
  readonly wrote = (event: Event): void => { if (event.isTrusted) this.typed = true; };
  readonly pageHelper: Dict;
  readonly context: HostContext;
  readonly validators = new Validators();
  readonly scripts: UiFile['scripts'];
  readonly buttons = new Map<string, { name: string; visible: boolean }[]>();
  readonly info = new Map<string, string>();
  readonly commands = new Map<string, (...args: any[]) => unknown>();
  readonly named = new Map<string, unknown>();
  readonly macroLikes: { regex: RegExp; replace: (...args: any[]) => string; owner: string }[] = [];
  readonly completion: Dict = { openai_max_context: 200_000, openai_max_tokens: 8192, stream_openai: false, temp_openai: 1, chat_completion_source: 'agent' };
  readonly libs: Dict = { lodash, YAML, yaml: YAML, JSON5, showdown, DOMPurify, Fuse: undefined, hljs: undefined, localforage: { getItem: async (key: string) => { const held = window.localStorage.getItem(`$lf:${key}`); return held === null ? null : JSON.parse(held); }, setItem: async (key: string, value: unknown) => { window.localStorage.setItem(`$lf:${key}`, JSON.stringify(value)); return value; }, removeItem: async (key: string) => window.localStorage.removeItem(`$lf:${key}`) } };
  format: Formatter;
  rules: RegexRecord[];
  characters: Dict[] = [];
  /** Everything the card's scripts say, once they are loaded. */
  scriptCode = '';
  private readonly missing = new Set<string>();
  private readonly errors: string[] = [];
  private readonly facades = new Map<string, Dict>();
  private readonly realm: RealmHost;
  private readonly meta: Dict;
  private ready = false;
  private mode: PageMode | null;
  private view: string | null;
  private reporting: ReturnType<typeof setTimeout> | undefined;
  readonly builtin: Dict;

  constructor(readonly port: PagePort) {
    const boot = this.boot = port.boot;
    this.mode = port.mode;
    this.view = port.view;
    this.bus = new EventBus((where, error) => this.fail(where, error));
    this.model = new PageModel(boot, port, (where, error) => this.fail(where, error));
    this.rules = boot.regexes.map((item) => ({ ...item }));
    const kept = this.model.store.character.$regexes as unknown as RegexRecord[] | undefined;
    if (kept) this.rules = kept;
    this.format = new Formatter(this.rules, boot.ui.views, () => this.names(), this.boot.omitPanels);
    this.scripts = boot.ui.scripts;
    for (const script of this.scripts) if (script.enabled) this.buttons.set(script.id, script.buttons.map((item) => ({ ...item })));
    this.books = new Books(this);
    this.frames = new Frames(this);
    this.chat = new ChatView(this);
    this.flow = new Flow(this);
    this.audio = new AudioDecks(this);
    this.gifts = new Gifts(this);
    this.meta = this.metadataOf();
    const page = this;
    this.realm = {
      get storage() { return page.model.store.storage; }, kept: () => page.model.saveStore(), builtin: (win, name) => page.module(win, name), source: (code) => (/registerMvuSchema/.test(code) && /export\s*\{/.test(code) ? { registerMvuSchema: page.validators.register } : boot.pack.framework && FRAMEWORK_MARK.test(code) ? {} : null),
      toast: (level, text) => { page.toast(level, text); }, link: (url) => port.link(url), copy: (text) => port.copy(text), picked: (files) => port.picked(files), save: (name, data) => port.save(name, data), fail: (where, error) => page.fail(where, error),
      dialog: async (kind, text, value) => { const body = document.createElement('div'); body.textContent = text; body.style.whiteSpace = 'pre-wrap'; const given = await new Popup(body, kind === 'confirm' ? POPUP_TYPE.CONFIRM : POPUP_TYPE.INPUT, value).show(); return kind === 'confirm' ? (given === 1 ? '1' : null) : typeof given === 'string' ? given : null; },
    };
    this.builtin = {
      duringGenerating: () => Boolean(this.model.pending), saveSettings: async () => this.context.api.saveSettings(), uuidv4: () => crypto.randomUUID(), renderMarkdown: (text: string) => this.format.render(text).html, copyText: (text: string) => { void port.copy(text); }, reloadChatWithoutEvents: async () => { this.chat.renderAll(); }, reloadAndRenderChatWithoutEvents: async () => { this.chat.renderAll(); }, reloadEditor: () => undefined, reloadEditorDebounced: () => undefined, renderPromptManager: () => undefined, renderPromptManagerDebounced: () => undefined, promptManager: null, addOneMessage: () => this.chat.sync(), getImageTokenCost: async () => 0, getVideoTokenCost: async () => 0,
      parseRegexFromString: (text: string) => { const found = /^\/([\s\S]+)\/([a-z]*)$/i.exec(text); try { return found ? new RegExp(found[1]!, found[2]) : null; } catch { return null; } },
    };
    this.pageHelper = helperFor(this, window, PAGE);
    this.context = new HostContext(this);
    this.pageHelper._th_impl.writeExtensionField = this.context.api.writeExtensionField;
  }

  // -- Who and what ---------------------------------------------------------------------------------------

  names(): RewriteNames { return { user: this.model.story.user, char: this.model.story.char }; }
  get cardName(): string { return String(this.boot.card.name || this.boot.pack.title); }
  get chatId(): string { return `${this.model.story.title || this.cardName} - ${this.model.story.id}`; }
  get metadata(): Dict { return this.meta; }
  get cardFields(): Dict { const { card } = this.boot; return { ...card, mesExamples: card.mes_example, system: card.system_prompt, jailbreak: card.post_history_instructions, persona: this.model.story.persona }; }
  viewRole(id: string | null): string { return this.boot.ui.views.find((view) => view.id === id)?.role ?? ''; }
  stamps(): string[] { return this.model.chat.flatMap((message) => this.model.origin.get(message)?.stamp ?? []); }
  wrap(tree: Dict): Dict { if (!this.model.framework) return tree; const { $vars: _own, ...state } = tree; return { stat_data: state, display_data: state, delta_data: {} }; }

  private metadataOf(): Dict {
    const { model } = this;
    const held = model.store.storage.$metadata;
    const meta: Dict = { tainted: true, integrity: model.story.id, ...(held ? (JSON.parse(held) as Dict) : {}) };
    Object.defineProperty(meta, 'variables', { configurable: true, enumerable: true, get: () => this.table({ type: 'chat' }, PAGE).get(), set: (value: Dict) => { this.table({ type: 'chat' }, PAGE).put(value ?? {}); } });
    return meta;
  }
  saveMetadata(): void { const { variables: _own, ...rest } = this.meta; const text = JSON.stringify(rest); if (text !== this.model.store.storage.$metadata) { this.model.store.storage.$metadata = text; this.model.saveStore(); } this.model.saveState(); }

  private characterOf(): Dict {
    const { card } = this.boot;
    const data: Dict = {
      ...clone(card), alternate_greetings: clone(this.boot.chat[0]?.swipes.slice(1) ?? []), first_mes: this.boot.chat[0]?.swipes[0] ?? '', character_version: this.boot.pack.version, character_book: { name: this.books.main, entries: [] },
      extensions: { world: this.books.main, talkativeness: '0.5', fav: false, tavern_helper: { scripts: this.scripts.map((item) => ({ type: 'script', id: item.id, name: item.title, enabled: item.enabled, content: '', button: { enabled: true, buttons: item.buttons }, data: item.data })), variables: clone(this.model.store.character) }, regex_scripts: this.boot.regexes.map((item) => ({ id: item.id, scriptName: item.title, findRegex: item.find, replaceString: item.replace, trimStrings: item.trim, placement: item.placement, disabled: !item.enabled, markdownOnly: item.scope === 'display' || item.scope === 'both', promptOnly: item.scope === 'prompt' || item.scope === 'both', runOnEdit: true, substituteRegex: item.substitute, minDepth: item.minDepth, maxDepth: item.maxDepth })), ...(this.model.store.character.$extensions as Dict | undefined) },
    };
    return { name: this.cardName, avatar: 'card.png', chat: this.chatId, create_date: '', shallow: false, description: data.description ?? '', personality: data.personality ?? '', scenario: data.scenario ?? '', first_mes: data.first_mes, mes_example: data.mes_example ?? '', data };
  }

  // -- Problems and messages to the player ---------------------------------------------------------------------

  note(name: string): void { if (!this.missing.has(name)) { this.missing.add(name); this.changed(); } }
  fail(where: string, error: unknown): void { const text = `${where}：${String((error as Error)?.message ?? error)}`; if (!this.errors.includes(text)) { this.errors.push(text); console.error(`[${where}]`, error); this.changed(); } }
  toast(level: string, text: unknown, title?: unknown, options?: Dict): any {
    const kind = (['info', 'success', 'warning', 'error'].includes(level) ? level : 'info') as 'info';
    if (this.mode === null) { this.port.toast(kind, `${title ? `${String(title)}：` : ''}${String(text ?? '').replace(/<[^>]+>/g, ' ').trim()}`); return jquery('<div>'); }
    return (toastr as Dict).$show[kind](text, title, options);
  }

  // -- Variables ---------------------------------------------------------------------------------------------------

  private hasStores(): boolean { return this.boot.stores !== undefined || this.boot.store.stores !== undefined; }
  private primaryStoreRef(): { system: string; scope: string } {
    if (this.model.framework) return { system: 'mvu', scope: 'state' };
    return ['native', 'script', 'none'].includes(this.boot.pack.system)
      ? { system: 'native', scope: 'chat' }
      : { system: this.boot.pack.system, scope: 'state' };
  }
  private xbOption(): Dict {
    return this.hasStores() ? { system: 'xiaobaix', scope: 'state' } : { type: 'chat' };
  }
  private xbTable(owner: FrameOwner = PAGE): VariableTable {
    return this.table(this.xbOption(), owner);
  }
  private storeBag(system: string, scope: string, owner: FrameOwner): VariableTable {
    const { model } = this;
    const { native } = owner;
    const ensure = () => {
      if (!Object.hasOwn(model.stores, system)) Object.defineProperty(model.stores, system, { value: {}, configurable: true, enumerable: true, writable: true });
      const scopes = model.stores[system]!;
      if (!Object.hasOwn(scopes, scope)) Object.defineProperty(scopes, scope, { value: {}, configurable: true, enumerable: true, writable: true });
      return scopes;
    };
    return {
      get: () => ensure()[scope]!,
      put: (value) => {
        if (native && model.muted) { if (!model.echo) return; ensure()[scope] = value; return; }
        ensure()[scope] = value;
        model.saveStore(native);
      },
    };
  }

  table = (option: Dict = { type: 'chat' }, owner: FrameOwner = PAGE): VariableTable => {
    const { model } = this;
    const { native } = owner;
    if (option?.system) {
      const system = String(option.system);
      const rawScope = option.scope ? String(option.scope) : system === 'native' ? 'chat' : 'state';
      const scope = system === 'native' && rawScope === 'local' ? 'chat' : rawScope;
      if (system === 'native' && scope === 'global') return this.table({ type: 'global' }, owner);
      if (system === 'helper' && scope === 'character') return this.table({ type: 'character' }, owner);
      if (system === 'helper' && scope.startsWith('script:')) return this.table({ type: 'script', script_id: scope.slice(7) }, owner);
      const primary = this.primaryStoreRef();
      if (system === primary.system && scope === primary.scope) {
        if (model.framework) {
          return {
            get: () => ((model.head.stat_data ??= {}) as Dict),
            put: (value) => model.change(native, () => { const head = clone(model.head); head.stat_data = value; model.putData(model.headIndex(), head); }),
          };
        }
        return { get: () => model.head, put: (value) => model.change(native, () => model.putData(model.headIndex(), value)) };
      }
      if (model.framework && system === 'native' && scope === 'chat') {
        return { get: () => model.vars, put: (value) => model.change(native, () => { model.vars = value; }) };
      }
      return this.storeBag(system, scope, owner);
    }
    const type = option?.type ?? 'chat';
    const bag = (holder: Record<string, any>, key: string, fallback: () => Dict = () => ({})): VariableTable => ({ get: () => (holder[key] ??= fallback()), put: (value) => { if (native && model.muted) { if (!model.echo) return; holder[key] = value; return; } holder[key] = value; model.saveStore(native); } });
    if (type === 'message') {
      const id = option.message_id;
      const given = id === undefined || id === 'latest' ? null : Number(id) < 0 ? model.chat.length + Number(id) : Number(id);
      const index = given === null || given >= model.headIndex() ? model.headIndex() : given;
      if (index !== model.headIndex()) return { get: () => model.dataAt(index), put: (value) => { model.putData(index, value); this.note('replaceVariables(旧楼层)'); } };
      return { get: () => model.head, put: (value) => model.change(native, () => model.putData(model.headIndex(), value)) };
    }
    if (type === 'chat') {
      const primary = this.primaryStoreRef();
      if (this.hasStores() && !model.framework && (primary.system !== 'native' || primary.scope !== 'chat')) {
        return this.storeBag('native', 'chat', owner);
      }
      return { get: () => (model.framework ? model.vars : model.head), put: (value) => model.change(native, () => { if (model.framework) model.vars = value; else model.putData(model.headIndex(), value); }) };
    }
    if (type === 'global') return { get: () => model.globals, put: (value) => { if (native && model.muted) return; model.globals = value; model.saveStore(native); } };
    if (type === 'character') return { get: () => Object.fromEntries(Object.entries(model.store.character).filter(([key]) => !key.startsWith('$'))), put: (value) => { if (native && model.muted) return; const own = Object.fromEntries(Object.entries(model.store.character).filter(([key]) => key.startsWith('$'))); model.store.character = { ...value, ...own } as never; model.saveStore(native); } };
    if (type === 'script') { const id = String(option.script_id ?? owner.script ?? ''); return bag(model.store.script, id, () => clone(this.scripts.find((item) => item.id === id)?.data ?? {}) as Dict); }
    if (type === 'preset') return bag(model.store.script, '$preset');
    if (type === 'extension') return bag(this.context.settings, String(option.extension_id ?? ''));
    this.note(`getVariables(${String(type)})`);
    return { get: () => ({}), put: () => undefined };
  };
  variableBag(scope: 'chat' | 'global'): Dict { const api = variableApi(lodash, (option) => this.table(option)); return { get: (name: string) => lodash.get(this.table({ type: scope }).get(), name) ?? '', set: (name: string, value: unknown) => { api.insertOrAssignVariables({ [name]: value }, { type: scope }); return value; }, add: (name: string, value: unknown) => { const old = this.table({ type: scope }).get()[name]; const next = Number.isFinite(Number(old ?? 0)) && Number.isFinite(Number(value)) ? Number(old ?? 0) + Number(value) : `${old ?? ''}${String(value)}`; api.insertOrAssignVariables({ [name]: next }, { type: scope }); return next; }, inc: (name: string) => this.variableBag(scope).add(name, 1), dec: (name: string) => this.variableBag(scope).add(name, -1), del: (name: string) => { api.deleteVariable(name, { type: scope }); return ''; }, has: (name: string) => name in this.table({ type: scope }).get() }; }

  /** The variable framework's functions, bound to whoever calls them. */
  mvu(owner: FrameOwner): Dict {
    const known = this.facades.get(owner.id);
    if (known) return known;
    const api = variableApi(lodash, (option) => this.table(option, owner));
    const { Mvu } = frameworkApi({ tools: lodash, validators: this.validators, emit: (name, ...args) => this.bus.emit(name, ...args),
      pending: issues => this.toast('warning', '开场状态待补齐。' + issues.join('；')),
      getVariables: api.getVariables, replaceVariables: api.replaceVariables, current: () => this.model.head, setCurrent: (value) => this.table({ type: 'message' }, owner).put(value) });
    this.facades.set(owner.id, Mvu);
    return Mvu;
  }

  // -- Macros and slash commands --------------------------------------------------------------------------------------

  /** Holes this page fills itself: registered patterns and the helper's variable macros. */
  pageMacros(text: string, context: Dict): string {
    let out = text;
    if (out.includes('{{')) {
      const pick = (type: string, path: string) => { const data = this.table({ type, ...(type === 'message' && context.message_id !== undefined ? { message_id: context.message_id } : {}) }).get(); return path ? lodash.get(data, lodash.unescape(path)) : data; };
      const tidy = (value: unknown): unknown => (Array.isArray(value) ? value.map(tidy) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).filter(([key]) => !key.startsWith('$')).map(([key, item]) => [key, tidy(item)])) : value);
      out = out.replace(/^(.*?)\{\{format_(message|chat|character|preset|global)_variable::(.*?)\}\}/gim, (_all, lead: string, type: string, path: string) => { const value = tidy(pick(type, path)); return lead + (typeof value === 'string' ? value : YAML.stringify(value ?? null, { blockQuote: 'literal' }).trimEnd()).replaceAll('\n', `\n${' '.repeat(lead.length)}`); });
      out = out.replace(/\{\{get_(message|chat|character|preset|global)_variable::(.*?)\}\}/gi, (_all, type: string, path: string) => { const value = tidy(pick(type, path)); return typeof value === 'string' ? value : JSON.stringify(value ?? null); });
    }
    if (context.message_id !== undefined && out.includes('{{')) out = this.floorMacros(out, Number(context.message_id));
    for (const item of this.macroLikes) { item.regex.lastIndex = 0; try { out = out.replace(item.regex, (...args: any[]) => item.replace(context, ...args)); } catch (error) { this.fail('自定义宏', error); } }
    return out;
  }
  /** What the host would fill in on a message's way to the screen. Every floor keeps the values it had then, and nothing is written from here. */
  private floorMacros(text: string, index: number): string {
    const { model } = this;
    const at = index >= 0 && index < model.chat.length ? index : model.headIndex();
    const sent = new Date(model.chat[at]?.send_date ?? Date.now());
    const clock: Record<string, () => string> = { time: () => sent.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }), date: () => sent.toLocaleDateString('zh-CN'), weekday: () => sent.toLocaleDateString('zh-CN', { weekday: 'long' }), isotime: () => sent.toTimeString().slice(0, 5), isodate: () => sent.toISOString().slice(0, 10), lastmessageid: () => String(model.chat.length - 1), newline: () => '\n', noop: () => '' };
    return text.replace(/\{\{(getvar|getglobalvar|xbgetvar(?:_yaml(?:_idx)?)?)::([^{}]*)\}\}/gi, (_all, name: string, path: string) => {
      const kind = name.toLowerCase();
      const source = kind === 'getglobalvar'
        ? model.globals
        : kind.startsWith('xbgetvar')
          ? (at === model.headIndex() || this.boot.pack.system !== 'xiaobaix' ? this.xbTable().get() : model.dataAt(at))
          : (at === model.headIndex() ? this.table({ type: 'chat' }).get() : model.framework ? model.vars : this.hasStores() && this.boot.pack.system === 'xiaobaix' ? this.table({ type: 'chat' }).get() : model.dataAt(at));
      const value = readVariable(source as never, path.trim());
      return kind.endsWith('_idx') ? indexedYaml(value) : kind.endsWith('_yaml') ? dumpYaml(value) : slashText(value);
    }).replace(/\{\{(\w+)\}\}/g, (all, name: string) => clock[name.toLowerCase()]?.() ?? all);
  }
  macros(text: string, options: Dict = {}): string {
    let out = String(text ?? '');
    if (!out.includes('{{') && !out.includes('<')) return out;
    const { user, char } = this.names();
    const [me, other] = [options.name1Override ?? user, options.name2Override ?? char];
    out = this.pageMacros(out, {});
    const custom = (source: string) => source.replace(/\{\{([\w-]+)((?:::[^{}]*)*)\}\}/g, (all, name: string, rest: string) => { const held = this.named.get(name.toLowerCase()) ?? options.dynamicMacros?.[name]; if (held === undefined) return all; const args = rest.split('::').slice(1); try { return String(typeof held === 'function' ? held(...args) : held); } catch (error) { this.fail(`宏 ${name}`, error); return ''; } });
    if (this.named.size || options.dynamicMacros) out = custom(out);
    out = expandMacros(out, { user: me, char: other, random: Math.random, messages: () => this.model.chat.map((message) => ({ role: message.is_user ? 'user' : 'assistant', text: message.mes })), table: (type) => this.table({ type }), xb: () => this.xbTable() });
    const card = this.boot.card;
    const simple: Record<string, () => string> = { description: () => String(card.description ?? ''), personality: () => String(card.personality ?? ''), scenario: () => String(card.scenario ?? ''), persona: () => this.model.story.persona, mesexamples: () => String(card.mes_example ?? ''), charversion: () => this.boot.pack.version, time: () => new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }), date: () => new Date().toLocaleDateString('zh-CN'), weekday: () => new Date().toLocaleDateString('zh-CN', { weekday: 'long' }), isotime: () => new Date().toTimeString().slice(0, 5), isodate: () => new Date().toISOString().slice(0, 10), input: () => (document.getElementById('send_textarea') as HTMLTextAreaElement | null)?.value ?? '', model: () => 'agent', idle_duration: () => '刚刚' };
    return out.replace(/\{\{(\w+)\}\}/g, (all, name: string) => simple[name.toLowerCase()]?.() ?? all).replace(/<USER>/g, () => me).replace(/<(?:BOT|CHAR)>/g, () => other);
  }

  slash(source: string, owner: FrameOwner = PAGE): Promise<string> {
    const api = variableApi(lodash, (option) => this.table(option, owner));
    const xbOpt = this.xbOption();
    return runSlash(String(source), {
      read: (scope) => this.table({ type: scope }, owner).get() as never, write: (scope, change) => { api.updateVariablesWith((all) => { change(all as never); return all; }, { type: scope }); },
      xb: { read: () => this.table(xbOpt, owner).get() as never, write: (_scope, change) => { api.updateVariablesWith((all) => { change(all as never); return all; }, xbOpt); } },
      macros: (text) => this.macros(text), random: Math.random, wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)), run: (call) => this.command(call, owner), unknown: (name) => { this.note(`/${name}`); },
    });
  }
  private async command({ name, named, text }: SlashCall, owner: FrameOwner): Promise<string | undefined> {
    const { flow, chat, model, books } = this;
    const given = this.commands.get(name);
    if (given) return slashText(await given(named, text));
    const quiet = owner.native && model.muted;
    const helper = this.pageHelper;
    const at = (value: string) => { const id = Number(this.macros(value || '{{lastMessageId}}')); return id < 0 ? model.chat.length + id : id; };
    const range = (value: string) => { const pair = /^(-?\d+)\s*-\s*(-?\d+)$/.exec(value.trim()); const [a, b] = pair ? [at(pair[1]!), at(pair[2]!)] : [at(value), at(value)]; return Array.from({ length: Math.max(0, b - a + 1) }, (_item, index) => a + index); };
    const bookName = () => (named.file ? (books.has(named.file) ? named.file : books.main) : books.main);
    const FIELDS: Record<string, (entry: Dict) => unknown> = { content: (entry) => entry.content, comment: (entry) => entry.name, key: (entry) => entry.strategy.keys.join(', '), keysecondary: (entry) => entry.strategy.keys_secondary.keys.join(', '), order: (entry) => entry.position.order, depth: (entry) => entry.position.depth, constant: (entry) => entry.strategy.type === 'constant', disable: (entry) => !entry.enabled };
    switch (name) {
      case 'send': if (!quiet) await flow.say(text); return '';
      case 'sys': case 'nar': case 'sendas': case 'comment': if (!quiet) await flow.create([{ role: name === 'sendas' ? 'assistant' : 'system', message: text, ...(named.name ? { name: named.name } : {}) }], {}); return '';
      case 'trigger': case 'continue': case 'regenerate': if (quiet) return ''; if (name === 'regenerate') { const last = model.chat.at(-1); if (last && !last.is_user) { last.swipe_id = last.swipes.length - 1; await flow.swipe(1); return ''; } } await flow.trigger(); return '';
      case 'stop': case 'generate-stop': await flow.stop(); return '';
      case 'echo': this.toast(/warn|error|success/.exec(named.severity ?? '')?.[0].replace('warn', 'warning') ?? 'info', text, named.title); return text;
      case 'popup': { const result = await callGenericPopup(text, POPUP_TYPE.TEXT, '', { wide: isOn(named.wide ?? ''), large: isOn(named.large ?? ''), ...(named.okButton ? { okButton: named.okButton } : {}) }); return isOn(named.result ?? '') ? slashText(result) : text; }
      case 'input': case 'prompt': return slashText(await callGenericPopup(text, POPUP_TYPE.INPUT, named.default ?? '', { rows: Number(named.rows) || 1 }));
      case 'buttons': { const labels = (() => { try { return JSON.parse(named.labels ?? '[]') as string[]; } catch { return []; } })(); const popup = new Popup(text, POPUP_TYPE.TEXT, '', { okButton: '取消', customButtons: labels.map((label, index) => ({ text: label, result: index + 2 })) }); const result = Number(await popup.show()); return labels[result - 2] ?? ''; }
      case 'inject': flow.inject(named.id ?? `slash-${text.length}`, { content: text, depth: Number(named.depth ?? 4), role: named.role ?? 'system' }, isOn(named.ephemeral ?? '')); return '';
      case 'flushinject': case 'flushinjects': { const id = (named.id ?? text).trim(); if (id) flow.injected.delete(id); else flow.injected.clear(); return ''; }
      case 'listinjects': return JSON.stringify(Object.fromEntries([...flow.injected].map(([id, item]) => [id, { value: item.content, depth: item.depth, role: item.role }])));
      case 'gen': case 'genraw': case 'sysgen': return quiet ? '' : String(await flow.ask({ user_input: text, ...(named.system ? { ordered_prompts: [{ role: 'system', content: named.system }, 'user_input'] } : {}) }, name === 'genraw'));
      case 'sd': case 'img': case 'image': case 'imagine': case 'draw': return quiet ? '' : flow.draw(text, isOn(named.quiet ?? ''));
      case 'websearch': case 'search-web': return quiet ? '' : flow.lookUp(text);
      case 'setinput': { const box = document.getElementById('send_textarea') as HTMLTextAreaElement; box.value = text; box.dispatchEvent(new Event('input', { bubbles: true })); return text; }
      case 'messages': return range(text || '0-{{lastMessageId}}').flatMap((id) => { const message = model.chat[id]; return message && (!named.role || named.role === (message.is_user ? 'user' : 'assistant')) ? [named.names === 'off' ? message.mes : `${message.name}: ${message.mes}`] : []; }).join('\n\n');
      case 'hide': case 'unhide': for (const id of range(text)) { const message = model.chat[id]; if (message) message.is_system = name === 'hide'; } chat.sync(); return '';
      case 'cut': await flow.remove(range(text), 'affected'); return '';
      case 'del': { const count = Number(text) || 1; await flow.remove(Array.from({ length: count }, (_item, index) => model.chat.length - 1 - index), 'affected'); return ''; }
      case 'swipes-swipe': case 'swipe': await flow.swipe(named.direction === 'left' || text === 'left' ? -1 : 1); return '';
      case 'chat-reload': await flow.reload(); return '';
      case 'chat-render': chat.renderAll(); return '';
      case 'chat-manager': case 'chat-jump': return '';
      case 'persona-set': case 'persona': case 'name': if (text) await this.people.become(text, named.mode !== 'temp'); return this.model.story.user;
      case 'bg': { if (!text) return ''; document.getElementById('bg1')!.style.backgroundImage = `url("${text}")`; return text; }
      case 'sound': this.audio.api.playAudio('ambient', { url: text }); return '';
      case 'audioplay': this.audio.api.audioPlay(named as never); return '';
      case 'audioselect': this.audio.api.audioSelect(named as never, text); return '';
      case 'audioimport': this.audio.api.audioImport(named as never, text); return '';
      case 'audiomode': this.audio.api.audioMode(named as never); return '';
      case 'audioenable': this.audio.api.audioEnable(named as never); return '';
      case 'event-emit': await this.bus.emit(named.event ?? text, ...(named.data !== undefined ? [named.data] : [])); return named.event ?? text;
      case 'getcharbook': case 'getcharlore': return books.main;
      case 'getchatbook': case 'getchatlore': return books.bound.chat ?? '';
      case 'getglobalbooks': return JSON.stringify(books.bound.global);
      case 'world': { const next = new Set(books.bound.global); if (text) { if (named.state === 'off' || (named.state === 'toggle' && next.has(text))) next.delete(text); else next.add(text); } else if (named.state === 'off') next.clear(); await books.bind({ global: [...next].filter((item) => item !== books.main) }, owner.native); return ''; }
      case 'getentryfield': { const entry = (await books.get(bookName())).find((item) => String(item.uid) === (named.uid ?? text).trim()); return entry ? slashText(FIELDS[named.field ?? 'content']?.(entry)) : ''; }
      case 'setentryfield': { const list = () => text.split(/[,，]/).map((item) => item.trim()).filter(Boolean); await helper.updateWorldbookWith(bookName(), (all: Dict[]) => all.map((entry) => { if (String(entry.uid) !== named.uid) return entry; switch (named.field ?? 'content') { case 'disable': entry.enabled = !isOn(text); break; case 'constant': entry.strategy.type = isOn(text) ? 'constant' : 'selective'; break; case 'key': entry.strategy.keys = list(); break; case 'keysecondary': entry.strategy.keys_secondary.keys = list(); break; case 'comment': entry.name = text; break; case 'order': entry.position.order = Number(text); break; case 'depth': entry.position.depth = Number(text); break; default: entry.content = text; } return entry; })); return ''; }
      case 'findentry': { const field = FIELDS[named.field ?? 'key'] ?? FIELDS.key!; const all = await books.get(bookName()); const found = all.find((entry) => slashText(field(entry)) === text) ?? all.find((entry) => slashText(field(entry)).toLowerCase().includes(text.toLowerCase())); return found ? String(found.uid) : ''; }
      case 'createentry': { const made = await helper.createWorldbookEntries(bookName(), [{ name: named.key ?? '新条目', content: text, strategy: { type: 'selective', keys: named.key ? [named.key] : [] } }]); return String(made.new_entries[0]?.uid ?? ''); }
      case 'is-mobile': return String(innerWidth < 640);
      case 'qr': case 'qr-chat-set': case 'expression-set': case 'sprite': case 'lockbg': case 'unlockbg': case 'theme': case 'model': case 'preset': case 'api': this.note(`/${name}`); return '';
      default: return undefined;
    }
  }

  // -- Modules served from inside ----------------------------------------------------------------------------------------

  private module(win: Win, specifier: string): Dict | null {
    const name = specifier.toLowerCase();
    const major = (library: string) => Number(new RegExp(`(?:^|/)${library}@[\\^~]?(\\d+)`).exec(name)?.[1] ?? NaN);
    const has = (library: string) => new RegExp(`(?:^|/)${library}(?:@[\\w.^~-]+)?(?:[/?+]|$)`).test(name);
    if (/mvu_zod/.test(name)) return { registerMvuSchema: this.validators.register };
    if (this.boot.pack.framework && /magvarupdate|\/mvu[^/]*\.js$/.test(name)) return {};
    if (has('zod') && !(major('zod') < 4)) return { ...zod, z: zod, default: zod };
    if (has('lodash') || has('lodash-es')) return { ...lodash, default: lodash };
    if (has('js-yaml')) return { load: (text: string) => YAML.parse(text), dump: (value: unknown) => YAML.stringify(value), default: { load: (text: string) => YAML.parse(text), dump: (value: unknown) => YAML.stringify(value) } };
    if (has('yaml')) return { ...YAML, default: YAML };
    if (has('json5')) return { ...JSON5, default: JSON5 };
    if (has('klona')) return { klona: lodash.cloneDeep, default: lodash.cloneDeep };
    if (has('jquery') && !(major('jquery') < 3)) return { default: win.$, jQuery: win.$, $: win.$ };
    if (has('toastr')) return { ...(window as Win).toastr, default: (window as Win).toastr };
    if (has('showdown')) return { ...showdown, default: showdown };
    if (has('dompurify')) return { default: DOMPurify };
    if ((has('vue') || /\/vue\.[\w.-]*js$/.test(name)) && !(major('vue') < 3)) return { ...win.Vue, default: win.Vue };
    if (has('vue-router') && !(major('vue-router') < 4)) return { ...win.VueRouter, default: win.VueRouter };
    return null;
  }

  // -- Housekeeping -----------------------------------------------------------------------------------------------------------

  equip(win: Win): void { equip(win, this.realm); }
  helper(win: Win, owner: FrameOwner): Dict { return owner.kind === 'page' ? this.pageHelper : helperFor(this, win, owner); }
  release(owner: FrameOwner): void { this.bus.forget(owner.id); lodash.remove(this.macroLikes, (item) => item.owner === owner.id); this.facades.delete(owner.id); }
  setRules(next: RegexRecord[]): void { this.rules = next; this.format = new Formatter(next, this.boot.ui.views, () => this.names(), this.boot.omitPanels); this.model.store.character.$regexes = clone(next) as never; this.model.saveStore(); this.chat.sync(); this.changed(); }
  hide(turn: number, role: string): void { const list = new Set((this.model.store.character.$hidden as string[] | undefined) ?? []); list.add(`${turn}${role}`); this.model.store.character.$hidden = [...list]; this.model.saveStore(); }
  hiddenLine(turn: number, role: string): boolean { return ((this.model.store.character.$hidden as string[] | undefined) ?? []).includes(`${turn}${role}`); }
  keepExtra(turn: number, role: string, extra: Dict): void { const all = (this.model.store.character.$extra ??= {}) as Dict; if (Object.keys(extra).length) all[`${turn}${role}`] = clone(extra); else delete all[`${turn}${role}`]; this.model.saveStore(); }
  dress(message: StMessage): StMessage { const origin = this.model.origin.get(message)!; const held = (this.model.store.character.$extra as Dict | undefined)?.[`${origin.turn}${origin.role}`]; if (held) { message.extra = clone(held); message.swipe_info[message.swipe_id] = message.extra; } return message; }
  /** Listeners added through the shared emitter still belong to the frame whose code wrote them. */
  private ownerOf(fn: Listener): FrameOwner { for (const frame of this.frames.live) { const inner = frame.contentWindow as Win; try { if (inner && fn instanceof inner.Object) return this.frames.ownerOf(inner) ?? PAGE; } catch { /* a frame on its way out */ } } return PAGE; }
  readonly source: Dict = {
    events: {}, on: (name: string, fn: Listener) => { this.bus.on(name, fn, 'end', false, this.ownerOf(fn)); }, once: (name: string, fn: Listener) => { this.bus.on(name, fn, 'end', true, this.ownerOf(fn)); }, makeLast: (name: string, fn: Listener) => { this.bus.on(name, fn, 'last', false, this.ownerOf(fn)); }, makeFirst: (name: string, fn: Listener) => { this.bus.on(name, fn, 'first', false, this.ownerOf(fn)); },
    off: (name: string, fn: Listener) => this.bus.off(name, fn), removeListener: (name: string, fn: Listener) => this.bus.off(name, fn), emit: (name: string, ...args: unknown[]) => this.bus.emit(name, ...args), emitAndWait: (name: string, ...args: unknown[]) => { void this.bus.emit(name, ...args); },
  };

  // -- What the panel sees ---------------------------------------------------------------------------------------------------------

  changed(): void {
    if (this.reporting !== undefined) return;
    this.reporting = setTimeout(() => {
      this.reporting = undefined;
      this.applyFocus();
      const views = this.boot.ui.views.filter((view) => this.places(view.id).length).map((view) => view.id);
      this.port.report({ story: this.model.story.id, effective: this.boot.effective, dynamicViews: this.boot.dynamicViews, missing: [...this.missing], errors: [...this.errors], views, buttons: this.scripts.filter((item) => item.enabled).flatMap((item) => (this.buttons.get(item.id) ?? []).filter((button) => button.visible).map((button) => ({ script: item.title, name: button.name }))), ready: this.ready });
    }, 80);
  }
  private places(view: string): HTMLElement[] { return [...this.chat.root.querySelectorAll<HTMLElement>(`[data-view~="${CSS.escape(view)}"]`)]; }
  applyFocus(): void {
    const root = document.documentElement;
    if (this.mode) root.dataset.mode = this.mode;
    const target = this.mode && this.mode !== 'page' && this.view ? this.places(this.view).at(-1) : undefined;
    const marked = [...document.querySelectorAll<HTMLElement>('[data-focus]')];
    const path: HTMLElement[] = [];
    for (let at = target?.parentElement; target && at && at !== this.chat.root; at = at.parentElement) path.push(at);
    for (const item of marked) if (item !== target && !path.includes(item)) delete item.dataset.focus;
    if (target) { target.dataset.focus = 'view'; path.forEach((item) => { item.dataset.focus = 'path'; }); }
    root.toggleAttribute('data-focused', Boolean(target));
  }
  focus(mode: PageMode | null, view: string | null): void { this.mode = mode; this.view = view; if (mode) this.applyFocus(); }
  style(css: string): void { document.getElementById('custom-style')!.textContent = css; }
  async press(name: string, scriptId?: string): Promise<boolean> {
    const owners = this.bus.buttonOwners?.(name) ?? [];
    if (scriptId ? !owners.includes(scriptId) : !owners.length) return false;
    this.model.wake();
    // An ambiguous press is handled here too. Falling back to an unscoped
    // engine press from the stage would run every script with this label.
    await this.bus.emit(`${scriptId || ''}_${name}`);
    return true;
  }

  // -- Start -----------------------------------------------------------------------------------------------------------------------------

  private async text(name: string): Promise<string> { return new TextDecoder().decode(await this.port.file(name)); }
  private async bundle(file: string): Promise<unknown> { const stream = new Blob([(await this.port.file(file)) as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip')); return JSON.parse(await new Response(stream).text()); }

  private globals(): void {
    const own = window as Win;
    const plain = toastr as Dict;
    const show = Object.fromEntries(['info', 'success', 'warning', 'error'].map((level) => [level, plain[level].bind(plain)]));
    Object.assign(plain, { $show: show }, Object.fromEntries(['info', 'success', 'warning', 'error'].map((level) => [level, (text: unknown, title?: unknown, options?: Dict) => this.toast(level, text, title, options)])));
    plain.options = { closeButton: false, progressBar: true, timeOut: 4000, extendedTimeOut: 8000, positionClass: 'toast-top-center', escapeHtml: false };
    Object.assign(own, { $: jquery, jQuery: jquery, _: lodash, YAML, showdown, toastr: plain, z: zod, JSON5, DOMPurify, Popup, POPUP_TYPE, POPUP_RESULT, callGenericPopup, callPopup });
    const template = {
      evalTemplate: (code: string, scope: Dict = {}) => runTemplate(own, this.macros(code), scope.__ready ? scope : this.templateScope(scope)), prepareContext: async (extra: Dict = {}) => this.templateScope(extra), compileTemplate: async (code: string) => (scope: Dict) => runTemplate(own, code, scope), getSyntaxErrorInfo: async () => '', allVariables: () => this.pageHelper.getAllVariables(),
      saveVariables: async () => this.model.saveState(), refreshWorldInfo: async () => this.books.stale(), setFeatures: () => undefined, getFeatures: () => ({ enabled: true }), resetFeatures: () => undefined, defines: {}, initialVariables: {},
    };
    own.EjsTemplate = template;
    own.SillyTavern = { libs: this.libs, getContext: () => this.context.api };
    if (this.boot.pack.framework) own.Mvu = this.mvu(PAGE);
    this.equip(own);
    this.frames.globals(own, PAGE);
    this.frames.widgets(own);
    Object.assign(own, { chat: this.model.chat, chat_metadata: this.meta, eventSource: this.source, event_types: TAVERN_EVENTS, extension_settings: this.context.settings, characters: this.characters, this_chid: '0', is_send_press: false });
    Object.defineProperties(own, { name1: { configurable: true, get: () => this.model.story.user }, name2: { configurable: true, get: () => this.model.story.char } });
    for (const name of ['saveChatConditional', 'saveChatDebounced', 'saveSettingsDebounced', 'reloadCurrentChat', 'Generate', 'addOneMessage', 'messageFormatting', 'substituteParams', 'getRequestHeaders', 'getThumbnailUrl']) own[name] = this.context.api[name === 'saveChatConditional' ? 'saveChat' : name];
    own.__PT = { enter: this.frames.enter };
    for (const [name, open] of Object.entries(GALLERIES)) own[name] = open(this.gallery);
    this.gallery.watch(own);
    window.addEventListener('message', (event) => void this.message(event));
    for (const name of ['pointerdown', 'keydown']) window.addEventListener(name, () => this.model.wake(), true);
    window.addEventListener('input', this.wrote, true);
    window.addEventListener('error', (event) => { if (event.message && !/ResizeObserver loop/.test(event.message)) this.fail('页面', event.error ?? new Error(event.message)); });
    window.addEventListener('unhandledrejection', (event) => this.fail('页面', event.reason));
  }
  private templateScope(extra: Dict): Dict {
    const at = (option: Dict) => this.table(option.system ? { system: option.system, scope: option.scope } : { type: option.scope === 'local' ? 'chat' : option.scope ?? 'chat' });
    const read = (path: string, option: Dict = {}) => { const all = option.system || option.scope ? at(option).get() : this.pageHelper.getAllVariables(); return lodash.get(all, path, option.defaults); };
    const write = (path: string, value: unknown, option: Dict = {}) => { const target = option.system ? at(option) : this.table({ type: option.scope === 'global' ? 'global' : option.scope === 'message' ? 'message' : 'chat' }); const all = clone(target.get()); lodash.set(all, path, value); target.put(all); return value; };
    return { __ready: true, _: lodash, $: jquery, SillyTavern: this.context.api, variables: this.pageHelper.getAllVariables(), user: this.names().user, char: this.names().char, userName: this.names().user, charName: this.names().char, assistantName: this.names().char, lastMessageId: this.model.chat.length - 1, lastUserMessage: this.macros('{{lastUserMessage}}'), lastCharMessage: this.macros('{{lastCharMessage}}'), chatId: this.chatId, getvar: read, setvar: write, getVar: read, setVar: write, incvar: (path: string, by = 1, option: Dict = {}) => write(path, (Number(read(path, option)) || 0) + by, option), decvar: (path: string, by = 1, option: Dict = {}) => write(path, (Number(read(path, option)) || 0) - by, option), getGlobalVar: (path: string) => read(path, { scope: 'global' }), setGlobalVar: (path: string, value: unknown) => write(path, value, { scope: 'global' }), getLocalVar: (path: string) => read(path, { scope: 'chat' }), setLocalVar: (path: string, value: unknown) => write(path, value), getMessageVar: (path: string) => read(path, { scope: 'message' }), execute: (text: string) => this.slash(text), getwi: async (first: string, second?: string) => { const key = second ?? first; const all = await this.books.get(second && this.books.has(first) ? first : this.books.main); return all.find((entry) => entry.name === key || String(entry.uid) === String(key))?.content ?? ''; }, getchr: async () => String(this.boot.card.description ?? ''), ...extra };
  }
  /** Frames of the other helper family speak through messages. */
  private async message(event: MessageEvent): Promise<void> {
    const data = event.data as Dict | null;
    if (!data || typeof data !== 'object' || data.source === 'xiaobaix-host') return;
    const reply = (value: Dict) => (event.source as Window | null)?.postMessage({ source: 'xiaobaix-host', id: data.id, ...value }, '*');
    if (data.type === 'runCommand' && data.id) { try { reply({ type: 'commandResult', result: await this.slash(String(data.command)) }); } catch (error) { reply({ type: 'commandError', error: String((error as Error).message) }); } }
    else if (data.type === 'getAvatars') reply({ type: 'avatars', urls: this.port.avatars });
    else if (data.type === 'generateRequest' && data.id) { const streaming = Boolean(data.options?.streaming); try { reply({ type: streaming ? 'generateStreamComplete' : 'generateResult', result: await this.flow.callGenerate({ ...data.options, streaming: undefined }) }); } catch (error) { reply({ type: streaming ? 'generateStreamError' : 'generateError', error: { code: 'API_ERROR', message: String((error as Error).message) } }); } }
  }

  /** A reply shown through the card's own message template, when it has one. */
  template(text: string, index: number): { text: string; page: boolean } | null {
    const settings = templateFor(this.characters[0]?.data.extensions[TEMPLATE_KEY] as TemplateSettings | undefined, index, this.model.chat.length);
    if (!settings) return null;
    const filled = this.macros(fillHoles(settings.template!, readHoles(text, settings)));
    return { text: filled, page: isPageTemplate(filled) };
  }

  async start(): Promise<void> {
    const { boot, model, bus, port } = this;
    const css = (text: string, id: string) => { const node = document.createElement('style'); node.id = id; node.textContent = text; document.head.append(node); };
    css(port.libs.faCss, 'fontawesome'); css(toastrCss, 'toastr-style'); css(pageCss, 'page-style'); css(port.css, 'custom-style');
    wearIcons(window, port.libs.icons, (face) => /7/.test(face.family));
    this.characters.push(this.characterOf());
    this.globals();
    await Promise.all(this.rules.filter((rule) => rule.file && !rule.replace).map(async (rule) => { rule.replace = await this.text(rule.file!); rule.file = null; }));
    this.format = new Formatter(this.rules, boot.ui.views, () => this.names(), this.boot.omitPanels);
    const { extensions } = this.characters[0]!.data;
    extensions.regex_scripts.forEach((item: Dict) => { item.replaceString ||= this.rules.find((rule) => rule.id === item.id)?.replace ?? ''; });
    const wanted = new Set([TEMPLATE_KEY, ...boot.ui.views.flatMap((view) => view.needs), ...boot.dynamicViews?.flatMap((view) => view.needs ?? []) ?? [], ...this.rules.filter((rule) => rule.enabled).flatMap((rule) => rule.needs), ...this.scripts.filter((script) => script.enabled).flatMap((script) => script.needs)]);
    const bring = async (item: UiFile['bundles'][number]) => { try { if (extensions[item.key] === undefined) extensions[item.key] = await this.bundle(item.file); } catch (error) { this.fail(`数据 ${item.key}`, error); } };
    const sources = this.scripts.filter((script) => script.enabled).map(async (script) => ({ script, code: await this.text(script.file) }));
    await Promise.all(boot.ui.bundles.filter((item) => wanted.has(item.key)).map(bring));

    this.chat.build();
    this.chat.drawButtons();
    for (const message of model.chat) this.dress(message);
    if ((model.store.character.$hidden as string[] | undefined)?.length) {
      const visible = model.chat.filter((message) => { const origin = model.origin.get(message)!; return !this.hiddenLine(origin.turn, origin.role); });
      model.chat.length = 0;
      for (const message of visible) model.chat.push(message);
    }
    model.beginEcho();
    port.attach(this.handle);
    this.chat.renderAll();
    try {
      const loaded = await Promise.all(sources);
      this.scriptCode = loaded.map((item) => item.code).join('\n');
      // Scripts look themselves up in the card to tell whether they are still the installed version.
      const listed = this.characters[0]!.data.extensions.tavern_helper.scripts as Dict[];
      for (const { script, code } of loaded) { const item = listed.find((entry) => entry.id === script.id); if (item) item.content = code; }
      if (loaded.some((item) => /character_book/.test(item.code)) || this.rules.some((rule) => /character_book/.test(rule.replace))) this.characters[0]!.data.character_book.entries = (await this.books.get(this.books.main)).map((entry) => ({ id: entry.uid, keys: entry.strategy.keys.map(String), secondary_keys: entry.strategy.keys_secondary.keys.map(String), comment: entry.name, content: entry.content, constant: entry.strategy.type === 'constant', selective: true, insertion_order: entry.position.order, enabled: entry.enabled, position: 'after_char', extensions: {} }));
      await Promise.all(loaded.map((item) => this.frames.script(item.script, item.code)));
      await bus.emit('app_ready');
      if (model.framework) { await bus.emit('global_Mvu_initialized'); if (model.chat.length === 1) { await bus.emit(MVU_EVENTS.VARIABLE_INITIALIZED, model.head, 0); await bus.emit(LEGACY_INITIALIZED, model.head, 0); } }
    } finally { model.endEcho(); }
    this.ready = true;
    document.body.dataset.generating = String(Boolean(model.pending));
    this.changed();
    void Promise.all(boot.ui.bundles.filter((item) => !wanted.has(item.key)).map(bring));
    // Older family names matter only to styles a card wrote by hand; they can wait until everything stands.
    setTimeout(() => wearIcons(window, port.libs.icons, (face) => !/7/.test(face.family)), 600);
  }

  readonly handle: PageHandle = {
    refresh: (next) => this.flow.refresh(next), stamps: () => this.stamps(), focus: (mode, view) => this.focus(mode, view), press: (button, scriptId?: string) => this.press(button, scriptId), style: (css) => this.style(css), faces: (avatars) => { this.port.avatars = avatars; this.chat.faces(); }, tray: (list) => { this.port.tray = list; this.gifts.hold(list); }, art: () => this.gallery.again(), typed: () => this.typed, flush: () => this.model.flush(),
  };
}

const port = ((window.parent as Win)[PORTS] as Map<string, PagePort> | undefined)?.get(window.name);
if (port) {
  const page = new CardPage(port);
  page.start().catch((error) => { page.fail('启动', error); port.failed(`原卡页面没有启动：${(error as Error).message}`); });
}
