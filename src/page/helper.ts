/** The helper API every frame gets. Each frame has its own copy, bound to who it is, so listeners and variables find their owner. */
import lodash from 'lodash';
import { clone, fromLorebookEntry, toLorebookEntry, variableApi } from '../shared/host-kit';
import { IFRAME_EVENTS, TAVERN_EVENTS } from '../shared/host-events';
import type { RegexRecord } from '../shared/pack';
import { applyRule, PLACEMENT, selectRules } from '../shared/rewrite';
import type { Listener } from './events';
import type { FrameOwner } from './frames';
import type { CardPage } from './main';
import type { StMessage } from './model';

type Dict = Record<string, any>;
type Win = any;

const PLACES: [string, number][] = [['user_input', PLACEMENT.user], ['ai_output', PLACEMENT.reply], ['slash_command', PLACEMENT.slash], ['world_info', PLACEMENT.lore], ['reasoning', PLACEMENT.reasoning]];
const toTavernRegex = (rule: RegexRecord): Dict => ({
  id: rule.id, script_name: rule.title, enabled: rule.enabled, scope: 'character', find_regex: rule.find, replace_string: rule.replace, trim_strings: [...rule.trim], source: Object.fromEntries(PLACES.map(([name, place]) => [name, rule.placement.includes(place)])),
  destination: { display: rule.scope === 'display' || rule.scope === 'both', prompt: rule.scope === 'prompt' || rule.scope === 'both' }, run_on_edit: true, min_depth: rule.minDepth, max_depth: rule.maxDepth,
});
const fromTavernRegex = (value: Dict, old: RegexRecord | undefined): RegexRecord => ({
  id: value.id ?? crypto.randomUUID(), title: value.script_name ?? old?.title ?? '正则', find: value.find_regex ?? old?.find ?? '', replace: value.replace_string ?? old?.replace ?? '', file: null, trim: Array.isArray(value.trim_strings) ? value.trim_strings : typeof value.trim_strings === 'string' ? value.trim_strings.split('\n').filter(Boolean) : old?.trim ?? [], placement: value.source ? PLACES.filter(([name]) => value.source[name]).map(([, place]) => place) : old?.placement ?? [2],
  enabled: value.enabled !== false, scope: value.destination ? (value.destination.display ? (value.destination.prompt ? 'both' : 'display') : value.destination.prompt ? 'prompt' : 'store') : old?.scope ?? 'display', minDepth: value.min_depth ?? null, maxDepth: value.max_depth ?? null, substitute: old?.substitute ?? 0, kind: old?.kind ?? 'rewrite', needs: old?.needs ?? [],
});

const PROMPT_ORDER = ['world_info_before', 'persona_description', 'char_description', 'char_personality', 'scenario', 'world_info_after', 'dialogue_examples', 'chat_history', 'user_input'];
const PRESET: Dict = { settings: { max_context: 200_000, max_completion_tokens: 8192, reply_count: 1, should_stream: false, temperature: 1, frequency_penalty: 0, presence_penalty: 0, top_p: 1, repetition_penalty: 1, min_p: 0, top_k: 0, top_a: 0, seed: -1, squash_system_messages: false, reasoning_effort: 'auto', request_thoughts: true, request_images: false, enable_function_calling: false, enable_web_search: false, allow_sending_images: 'auto', allow_sending_videos: false, character_name_prefix: 'none', wrap_user_messages_in_quotes: false }, prompts: [], prompts_unused: [], extensions: {} };
const MARKS = ['worldInfoBefore', 'personaDescription', 'charDescription', 'charPersonality', 'scenario', 'worldInfoAfter', 'dialogueExamples', 'chatHistory'];

/** Host upkeep that has no counterpart here: the call is written down and answered as refused, never as done. */
const ABSENT = ['createCharacter', 'createOrReplaceCharacter', 'deleteCharacter', 'installExtension', 'uninstallExtension', 'reinstallExtension', 'updateExtension', 'importRawCharacter', 'importRawPreset', 'importRawChat', 'createPreset', 'createOrReplacePreset', 'deletePreset', 'renamePreset', 'replacePreset', 'updatePresetWith', 'setPreset', 'createPersona', 'deletePersona', 'updateTavernHelper', 'updateFrontendVersion', 'rotateChatMessages'];

export function helperFor(page: CardPage, win: Win, owner: FrameOwner): Dict {
  const { model, bus, books, flow, chat, frames } = page;
  const { native } = owner;
  const last = () => model.chat.length - 1;
  const place = (id: unknown) => { const value = Number(id); return value < 0 ? model.chat.length + value : value; };
  const roleOf = (message: StMessage) => (message.extra?.type === 'narrator' ? 'system' : message.is_user ? 'user' : 'assistant');
  const scriptId = owner.script ?? '';
  const script = () => page.scripts.find((item) => item.id === scriptId);
  const { getVariables, replaceVariables, updateVariablesWith, insertOrAssignVariables, insertVariables, deleteVariable, overwrite } = variableApi(lodash, (option) => page.table(option, owner));

  // -- Messages -------------------------------------------------------------------------------------
  const rangeOf = (range: unknown): [number, number] => {
    const text = page.macros(String(range)).trim();
    const pair = /^(-?\d+)\s*-\s*(-?\d+)$/.exec(text);
    const [a, b] = pair ? [place(pair[1]), place(pair[2])] : [place(text), place(text)];
    if (!Number.isFinite(a) || !Number.isFinite(b)) throw new Error(`提供的消息范围 range 无效: ${String(range)}`);
    return [Math.max(0, Math.min(a!, b!)), Math.min(last(), Math.max(a!, b!))];
  };
  const getChatMessages = (range: unknown, option: Dict = {}): Dict[] => {
    const [from, to] = rangeOf(range);
    const out: Dict[] = [];
    for (let id = from; id <= to; id += 1) {
      const message = model.chat[id];
      if (!message) continue;
      const role = roleOf(message);
      if (option.role && option.role !== 'all' && option.role !== role) continue;
      if (option.hide_state && option.hide_state !== 'all' && (option.hide_state === 'hidden') !== Boolean(message.is_system)) continue;
      const swipe = message.swipe_id ?? 0;
      const swipes = message.swipes ?? [message.mes];
      const datas = swipes.map((_text, at) => (at === swipe ? model.dataAt(id) : message.variables?.[at]) ?? {});
      const infos = swipes.map((_text, at) => message.swipe_info?.[at] ?? {});
      const base = { message_id: id, name: message.name, role, is_hidden: Boolean(message.is_system) };
      out.push(option.include_swipes ?? option.include_swipe ? { ...base, swipe_id: swipe, swipes, swipes_data: datas, swipes_info: infos } : { ...base, message: message.mes, data: datas[swipe] ?? {}, extra: Object.keys(infos[swipe] ?? {}).length ? infos[swipe] : message.extra ?? {}, swipe_id: swipe, swipes, swipes_data: datas });
    }
    return clone(out);
  };

  const setChatMessages = async (list: Dict[], options: Dict = {}): Promise<void> => {
    const touched = new Set<number>();
    for (const item of list) {
      const id = place(item.message_id);
      const message = model.chat[id];
      if (!message) continue;
      touched.add(id);
      if (item.name !== undefined) message.name = item.name;
      if (item.is_hidden !== undefined) message.is_system = Boolean(item.is_hidden);
      const swiped = !('message' in item) && !('data' in item) && (item.swipe_id !== undefined || item.swipes !== undefined || item.swipes_data !== undefined || item.swipes_info !== undefined);
      if (swiped) {
        const swipes: string[] = item.swipes ?? message.swipes;
        const next = lodash.clamp(item.swipe_id ?? message.swipe_id ?? 0, 0, Math.max(0, swipes.length - 1));
        if (item.swipes_info) { message.swipe_info = clone(item.swipes_info); message.extra = { ...(message.swipe_info[next] ?? {}) }; }
        if (next !== message.swipe_id) await flow.swipeTo(id, next, swipes[next]);
        else if (swipes[next] !== undefined && swipes[next] !== message.mes) await flow.rewrite(id, swipes[next]!);
        const data = item.swipes_data?.[next];
        if (data) model.change(native, () => model.putData(id, clone(data)));
        if (item.swipes) for (const [at, text] of swipes.entries()) if (at !== next) message.swipes[at] = text;
      } else {
        if (item.message !== undefined && item.message !== message.mes) { if (native && model.echo) { message.mes = String(item.message); message.swipes[message.swipe_id] = message.mes; } else await flow.rewrite(id, String(item.message)); }
        if (item.data !== undefined) model.change(native, () => model.putData(id, clone(item.data)));
        if (item.extra !== undefined) { message.extra = clone(item.extra); message.swipe_info[message.swipe_id] = message.extra; flow.keepExtra(id); }
      }
    }
    if (options.refresh === 'all') await flow.reload();
    else if (options.refresh !== 'none') for (const id of [...touched].sort((a, b) => a - b)) await chat.refresh(id);
  };

  // -- Lore ------------------------------------------------------------------------------------------
  const pickBook = (name: unknown) => (name === undefined || name === null || name === 'current' ? books.main : String(name));
  const updateWorldbookWith = async (name: string, updater: (entries: Dict[]) => any) => books.replace(pickBook(name), await updater(await books.get(pickBook(name))), native);
  const lorebook = async (name: string) => (await books.get(pickBook(name))).map(toLorebookEntry);
  const merge = (old: Dict | undefined, entry: Dict): Dict => { const next = fromLorebookEntry(entry); return lodash.mergeWith(clone(old ?? {}), next, (_a: unknown, b: unknown) => (Array.isArray(b) ? b : undefined)); };
  const replaceLorebook = async (name: string, entries: Dict[]) => { const live = new Map((await books.get(pickBook(name))).map((entry) => [entry.uid, entry])); await books.replace(pickBook(name), entries.map((entry) => merge(live.get(entry.uid), entry)), native); };
  const createLorebookEntries = async (name: string, entries: Dict[]) => { const before = await books.get(pickBook(name)); const known = new Set(before.map((entry) => entry.uid)); const after = await books.replace(pickBook(name), [...before, ...entries.map((entry) => { const made = merge(undefined, entry); delete made.uid; return made; })], native); return { entries: after.map(toLorebookEntry), new_uids: after.filter((entry) => !known.has(entry.uid)).map((entry) => entry.uid) }; };

  // -- Buttons ------------------------------------------------------------------------------------------
  const buttonEvent = (name: string, targetScriptId?: string) => {
    const id = targetScriptId || scriptId;
    if (id) return `${id}_${name}`;
    const owners = bus.buttonOwners?.(name) ?? [];
    return `${owners.length === 1 ? owners[0] : ''}_${name}`;
  };
  const buttons = () => clone(page.buttons.get(scriptId) ?? []);
  const replaceButtons = (first: unknown, second?: unknown) => { page.buttons.set(scriptId, clone((typeof first === 'string' ? second : first) as { name: string; visible: boolean }[])); page.chat.drawButtons(); page.changed(); };
  const updateButtons = (updater: (list: Dict[]) => any) => { const next = updater(buttons()); if (typeof next?.then === 'function') return next.then((list: Dict[]) => { replaceButtons(list); return list; }); replaceButtons(next); return next; };
  const appendButtons = (first: unknown, second?: unknown) => { const list = (typeof first === 'string' ? second : first) as Dict[]; return updateButtons((old) => [...old, ...list.filter((item) => !old.some((known) => known.name === item.name))]); };

  const on = (name: string, fn: Listener, where?: 'first' | 'last', once = false) => bus.on(name, fn, where ?? 'end', once, owner);
  const regexes = (): Dict[] => page.rules.map(toTavernRegex);
  const replaceRegexes = async (list: Dict[], option: Dict = {}) => { if (option.type && option.type !== 'character' && option.scope !== 'character' && option.scope !== 'all') { page.note(`replaceTavernRegexes(${option.type})`); return; } const old = new Map(page.rules.map((item) => [item.id, item])); page.setRules(list.filter((item) => item.scope !== 'global').map((item) => fromTavernRegex(item, old.get(item.id)))); };
  const sourceOf = (id: string): string => (page.characters[0]!.data.extensions.tavern_helper.scripts as Dict[]).find((item) => item.id === id)?.content ?? '';
  const trees = () => page.scripts.map((item) => ({ type: 'script', enabled: item.enabled, name: item.title, id: item.id, content: sourceOf(item.id), info: page.info.get(item.id) ?? '', button: { enabled: true, buttons: clone(page.buttons.get(item.id) ?? []) }, data: clone(getVariables({ type: 'script', script_id: item.id })), export_with: { data: true, button: true } }));
  const character = (): Dict => { const { data } = page.characters[0]!; return { avatar: 'card.png', version: data.character_version ?? '', creator: data.creator ?? '', creator_notes: data.creator_notes ?? '', worldbook: books.main, description: data.description ?? '', first_messages: [data.first_mes ?? '', ...(data.alternate_greetings ?? [])], extensions: { ...data.extensions, regex_scripts: regexes(), tavern_helper: { scripts: trees(), variables: clone(getVariables({ type: 'character' })) } } }; };
  const replaceCharacter = async (_name: unknown, value: Dict) => { const { data } = page.characters[0]!; for (const key of ['creator_notes', 'description']) if (typeof value[key] === 'string') data[key] = value[key]; if (value.extensions) for (const [key, item] of Object.entries(value.extensions as Dict)) if (key === 'regex_scripts') await replaceRegexes(item as Dict[]); else if (key !== 'tavern_helper' && !lodash.isEqual(data.extensions[key], item)) await page.context.api.writeExtensionField('0', key, item); };
  const bindings = () => ({ primary: books.main, additional: [...books.bound.additional] });
  const chatBook = async (name?: string) => { const held = books.bound.chat; if (held && books.has(held)) return held; const made = name ?? `${page.boot.pack.title} 聊天世界书`; if (!books.has(made)) await books.create(made, [], native); await books.bind({ chat: made }, native); return made; };
  const errorCatched = (fn: (...args: any[]) => any) => (...args: any[]) => { const report = (error: any) => { page.toast('error', String(error?.stack ?? error?.message ?? error).slice(0, 900), `[${owner.name}] ${error?.name ?? 'Error'}`); page.fail(owner.name, error); throw error; }; try { const result = fn(...args); return typeof result?.then === 'function' ? result.then(undefined, report) : result; } catch (error) { return report(error); } };
  const refused = (name: string) => async () => { page.note(name); page.toast('info', `「${name}」属于原宿主的管理功能，这里没有对应的东西`); return false; };

  const api: Dict = {
    getVariables, replaceVariables, updateVariablesWith, insertOrAssignVariables, insertVariables, deleteVariable, registerVariableSchema: () => undefined,
    getAllVariables: () => { let all = overwrite(clone(model.globals), clone(model.store.character)); delete all.$books; delete all.$bound; delete all.$audio; delete all.$extensions; delete all.$regexes; if (scriptId) all = overwrite(all, getVariables({ type: 'script' })); all = overwrite(all, getVariables({ type: 'chat' })); return overwrite(all, clone(owner.message !== null ? model.dataAt(owner.message) : model.head)); },

    getChatMessages, setChatMessages, setChatMessage: (values: Dict | string, id: number, options: Dict = {}) => setChatMessages([{ message_id: id, ...(typeof values === 'string' ? { message: values } : values), ...(typeof options.swipe_id === 'number' && typeof values !== 'string' && values.message !== undefined ? { swipe_id: options.swipe_id } : {}) }], { refresh: options.refresh === 'none' ? 'none' : options.refresh === 'all' ? 'all' : 'affected' }),
    createChatMessages: (list: Dict[], options: Dict = {}) => flow.create(list, { ...options, native }), deleteChatMessages: (ids: number[], options: Dict = {}) => flow.remove(ids.map(place), options.refresh ?? 'affected'),
    formatAsDisplayedMessage: (text: string, options: Dict = {}) => { const id = options.message_id ?? 'last'; const at = id === 'last_user' ? model.chat.findLastIndex((item) => item.is_user) : id === 'last_char' ? model.chat.findLastIndex((item) => !item.is_user) : id === 'last' ? last() : place(id); return chat.format(text, Boolean(model.chat[at]?.is_user), at); }, retrieveDisplayedMessage: (id: number) => (window as Win).$(`#chat > .mes[mesid="${place(id)}"]`).find('div.mes_text'), refreshOneMessage: async (id: number) => { await chat.refresh(place(id)); },
    getLastMessageId: last, getMessageId: (name: string) => { const found = /^TH-message--(\d+)--\d+/.exec(name); if (!found) throw new Error(`获取 ${name} 所在楼层 id 时出错: 不要对非消息楼层 iframe 使用`); return Number(found[1]); }, getCurrentMessageId: () => { if (owner.message === null) throw new Error('只有楼层里的界面才有自己的楼层 id'); return owner.message; },

    getWorldbookNames: () => books.names(), getGlobalWorldbookNames: () => [...books.bound.global], getCharWorldbookNames: bindings, getChatWorldbookName: () => books.bound.chat, getWorldbook: (name: string) => books.get(pickBook(name)),
    replaceWorldbook: async (name: string, entries: Dict[]) => { await books.replace(pickBook(name), entries, native); }, updateWorldbookWith, createWorldbook: async (name: string, entries: Dict[] = []) => { if (books.has(name)) return false; return books.create(name, entries, native); }, createOrReplaceWorldbook: (name: string, entries: Dict[] = []) => books.create(pickBook(name), entries, native), deleteWorldbook: (name: string) => books.remove(name, native),
    createWorldbookEntries: async (name: string, entries: Dict[]) => { const before = await books.get(pickBook(name)); const known = new Set(before.map((entry) => entry.uid)); const worldbook = await books.replace(pickBook(name), [...before, ...entries.map(({ uid: _uid, ...entry }) => entry)], native); return { worldbook, new_entries: worldbook.filter((entry) => !known.has(entry.uid)) }; },
    deleteWorldbookEntries: async (name: string, test: (entry: Dict) => boolean) => { const all = await books.get(pickBook(name)); const [gone, kept] = lodash.partition(all, test); return { worldbook: await books.replace(pickBook(name), kept, native), deleted_entries: gone }; },
    rebindGlobalWorldbooks: (names: string[]) => books.bind({ global: names }, native), rebindCharWorldbooks: (_name: unknown, value: Dict) => books.bind({ additional: value.additional ?? [] }, native), rebindChatWorldbook: (_name: unknown, name: string | null) => books.bind({ chat: name }, native), getOrCreateChatWorldbook: (_name: unknown, name?: string) => chatBook(name),
    getLorebooks: () => books.names(), getCharLorebooks: bindings, getCurrentCharPrimaryLorebook: () => books.main, getChatLorebook: () => books.bound.chat, setChatLorebook: (name: string | null) => books.bind({ chat: name }, native), getOrCreateChatLorebook: chatBook, setCurrentCharLorebooks: (value: Dict) => books.bind({ additional: value.additional ?? [] }, native), createLorebook: (name: string) => books.create(name, [], native), deleteLorebook: (name: string) => books.remove(name, native),
    getLorebookSettings: () => ({ selected_global_lorebooks: [...books.bound.global], scan_depth: 2, context_percentage: 100, budget_cap: 0, min_activations: 0, max_depth: 0, max_recursion_steps: 0, insertion_strategy: 'character_first', include_names: true, recursive: true, case_sensitive: false, match_whole_words: false, use_group_scoring: false, overflow_alert: false }), setLorebookSettings: (value: Dict) => { if (value.selected_global_lorebooks) void books.bind({ global: value.selected_global_lorebooks }, native); },
    getLorebookEntries: async (name: string, option: Dict = {}) => { const all = await lorebook(name); return option.filter && option.filter !== 'none' ? all.filter((entry) => Object.entries(option.filter as Dict).every(([key, value]) => (Array.isArray(value) ? value.every((item) => (entry[key] ?? []).includes(item)) : typeof value === 'string' ? String(entry[key]).includes(value) : lodash.isEqual(entry[key], value)))) : all; },
    replaceLorebookEntries: replaceLorebook, updateLorebookEntriesWith: async (name: string, updater: (entries: Dict[]) => any) => { await replaceLorebook(name, await updater(await lorebook(name))); return lorebook(name); }, setLorebookEntries: async (name: string, entries: Dict[]) => { const live = await books.get(pickBook(name)); const patch = new Map(entries.map((entry) => [entry.uid, entry])); await books.replace(pickBook(name), live.map((entry) => (patch.has(entry.uid) ? merge(entry, patch.get(entry.uid)!) : entry)), native); return lorebook(name); },
    createLorebookEntries, createLorebookEntry: async (name: string, entry: Dict) => (await createLorebookEntries(name, [entry])).new_uids[0], deleteLorebookEntries: async (name: string, uids: number[]) => { const live = await books.get(pickBook(name)); const kept = live.filter((entry) => !uids.includes(entry.uid)); await books.replace(pickBook(name), kept, native); return { entries: kept.map(toLorebookEntry), delete_occurred: kept.length !== live.length }; }, deleteLorebookEntry: async (name: string, uid: number) => { const live = await books.get(pickBook(name)); const kept = live.filter((entry) => entry.uid !== uid); await books.replace(pickBook(name), kept, native); return kept.length !== live.length; },

    generate: (config: Dict = {}) => (native && model.echo ? new Promise(() => undefined) : flow.ask(config, false)), generateRaw: (config: Dict = {}) => (native && model.echo ? new Promise(() => undefined) : flow.ask(config, true)), stopGenerationById: (id: string) => flow.cancel(id), stopAllGeneration: () => flow.cancelAll(), getModelList: async () => [], getProxyPresetNames: () => [], builtin_prompt_default_order: PROMPT_ORDER,
    injectPrompts: (list: Dict[], options: Dict = {}) => { if (native) return { uninject: () => undefined }; const ids = list.map((item) => { flow.inject(String(item.id ?? crypto.randomUUID()), item, Boolean(options.once)); return String(item.id); }); return { uninject: () => ids.forEach((id) => flow.injected.delete(id)) }; }, uninjectPrompts: (ids: string[]) => ids.forEach((id) => flow.injected.delete(id)),
    triggerSlash: (text: string) => page.slash(text, owner), triggerSlashWithResult: (text: string) => page.slash(text, owner),

    eventOn: (name: string, fn: Listener) => on(name, fn), eventOnce: (name: string, fn: Listener) => on(name, fn, undefined, true), eventMakeLast: (name: string, fn: Listener) => on(name, fn, 'last'), eventMakeFirst: (name: string, fn: Listener) => on(name, fn, 'first'), eventOnButton: (name: string, fn: Listener) => { on(buttonEvent(name), fn); },
    eventEmit: (name: string, ...args: unknown[]) => bus.emit(name, ...args), eventEmitAndWait: (name: string, ...args: unknown[]) => { void bus.emit(name, ...args); }, eventRemoveListener: (name: string, fn: Listener) => bus.off(name, fn), eventClearEvent: (name: string) => bus.clear(name, owner.id), eventClearListener: (fn: Listener) => bus.forget(owner.id, fn), eventClearAll: () => bus.forget(owner.id),
    getButtonEvent: buttonEvent, getScriptButtons: buttons, replaceScriptButtons: replaceButtons, updateScriptButtonsWith: updateButtons, appendInexistentScriptButtons: appendButtons, getAllEnabledScriptButtons: () => Object.fromEntries([...page.buttons].map(([id, list]) => [id, list.filter((item) => item.visible).map((item) => ({ button_id: `${id}_${item.name}`, button_name: item.name }))])),
    getScriptId: () => scriptId, getScriptName: () => script()?.title ?? '', getScriptInfo: () => page.info.get(scriptId) ?? '', replaceScriptInfo: (text: string) => { page.info.set(scriptId, String(text)); }, getScriptWorldbookName: () => null, getIframeName: () => owner.name, reloadIframe: () => { win.location.reload(); }, getScriptTrees: (option: Dict = {}) => (option.type === 'character' ? trees() : []), replaceScriptTrees: () => page.note('replaceScriptTrees'), updateScriptTreesWith: () => { page.note('updateScriptTreesWith'); return trees(); },

    initializeGlobal: (name: string, value: unknown) => { (window as Win)[name] = value; void bus.emit(`global_${name}_initialized`); },
    waitGlobalInitialized: (name: string) => new Promise<void>((resolve) => { const expose = () => { try { Object.defineProperty(win, name, { configurable: true, get: () => (window as Win)[name] }); } catch { /* the page itself */ } resolve(); }; if (name in window) expose(); else on(`global_${name}_initialized`, expose, undefined, true); }),
    registerMacroLike: (regex: RegExp, replace: (...args: any[]) => string) => { const entry = { regex, replace, owner: owner.id }; page.macroLikes.push(entry); return { unregister: () => lodash.pull(page.macroLikes, entry) }; }, unregisterMacroLike: (regex: RegExp) => { lodash.remove(page.macroLikes, (item) => String(item.regex) === String(regex)); }, substitudeMacros: (text: string) => page.macros(text), errorCatched,

    getTavernRegexes: (option: Dict = {}) => (option.type && option.type !== 'character' ? [] : option.enable_state && option.enable_state !== 'all' ? regexes().filter((item) => item.enabled === (option.enable_state === 'enabled')) : regexes()), replaceTavernRegexes: replaceRegexes, updateTavernRegexesWith: async (updater: (list: Dict[]) => any, option: Dict = {}) => { const next = await updater(regexes()); await replaceRegexes(next, option); return next; }, isCharacterTavernRegexesEnabled: () => true,
    formatAsTavernRegexedString: (text: string, source: string, destination: 'display' | 'prompt', option: Dict = {}) => selectRules(page.rules, { layer: destination, placement: PLACES.find(([name]) => name === source)?.[1] ?? 2, ...(option.depth === undefined ? {} : { depth: option.depth }) }).reduce((all, rule) => applyRule(all, rule, page.names()), String(text)), importRawTavernRegex: (_name: string, content: string) => { const raw = JSON.parse(content) as Dict; page.setRules([...page.rules, fromTavernRegex({ id: raw.id, script_name: raw.scriptName, find_regex: raw.findRegex, replace_string: raw.replaceString, trim_strings: raw.trimStrings, enabled: !raw.disabled, source: Object.fromEntries(PLACES.map(([name, at]) => [name, (raw.placement ?? []).includes(at)])), destination: { display: Boolean(raw.markdownOnly), prompt: Boolean(raw.promptOnly) }, min_depth: raw.minDepth, max_depth: raw.maxDepth }, undefined)]); return true; },
    importRawWorldbook: async (name: string, content: string) => { const raw = JSON.parse(content) as Dict; await books.create(name.replace(/\.json$/i, ''), Object.values((raw.entries ?? {}) as Dict).map((entry: Dict) => ({ uid: entry.uid, name: entry.comment, content: entry.content, enabled: !entry.disable, strategy: { type: entry.constant ? 'constant' : 'selective', keys: entry.key ?? [], keys_secondary: { logic: 'and_any', keys: entry.keysecondary ?? [] } }, position: { order: entry.order ?? 100, depth: entry.depth ?? 4 } })), native); return new Response('{}'); },

    getCharacterNames: () => [page.cardName], getCharacterIds: () => ['card.png'], getCurrentCharacterName: () => page.cardName, getCurrentCharacterId: () => 'card.png', getCharacter: async () => clone(character()), replaceCharacter, updateCharacterWith: async (name: unknown, updater: (value: Dict) => any) => { const next = await updater(clone(character())); await replaceCharacter(name, next); return next; }, getCharData: () => page.characters[0], getCharAvatarPath: () => page.port.avatars.char, getChatHistoryBrief: async () => [{ file_name: `${page.chatId}.jsonl`, chat_items: model.chat.length, mes: model.chat.at(-1)?.mes ?? '' }], getChatHistoryDetail: async () => ({ [`${page.chatId}.jsonl`]: model.chat }),
    RawCharacter: class { static find() { return page.characters[0]; } static findIndex() { return 0; } static async getChatsFromFiles() { return {}; } constructor(readonly value: Dict) {} getCardData() { return this.value; } getAvatarId() { return 'card.png'; } getRegexScripts() { return page.characters[0]!.data.extensions.regex_scripts; } getCharacterBook() { return page.characters[0]!.data.character_book; } getWorldName() { return books.main; } },
    getPersonaNames: () => page.people.list().map((item) => item.name), getPersonaIds: () => page.people.list().map((item) => item.avatar_id), getCurrentPersonaName: () => model.story.user, getCurrentPersonaId: () => page.people.now.avatar_id, getPersonaAvatarPath: (key?: unknown) => page.people.face(key), getPersona: (key?: unknown) => clone(page.people.find(key) ?? null), replacePersona: (key: unknown, value: Dict) => page.people.write(key, value), createOrReplacePersona: async (_name: string, value: Dict = {}) => { await flow.cast(value); return false; }, updatePersonaWith: async (key: unknown, updater: (value: Dict) => any) => { const next = await updater(clone(page.people.find(key) ?? {})); await page.people.write(key, next); return next; },
    getPresetNames: () => ['in_use'], getLoadedPresetName: () => 'in_use', getPreset: () => clone(PRESET), default_preset: clone(PRESET), loadPreset: () => { page.note('loadPreset'); return false; }, isPresetNormalPrompt: (prompt: Dict) => !['main', 'nsfw', 'jailbreak', 'enhanceDefinitions', ...MARKS].includes(prompt.id), isPresetSystemPrompt: (prompt: Dict) => ['main', 'nsfw', 'jailbreak', 'enhanceDefinitions'].includes(prompt.id), isPresetPlaceholderPrompt: (prompt: Dict) => MARKS.includes(prompt.id),

    ...page.audio.api,
    getTavernFile: async (name: string) => { const held = model.store.storage[`$file:${name}`]; if (held === undefined) return new win.Response('', { status: 404 }); return new win.Response(Uint8Array.from(atob(held), (ch) => ch.charCodeAt(0))); }, uploadTavernFile: async (name: string, content: string) => { model.store.storage[`$file:${name}`] = content; model.saveStore(native); return `/user/files/${name}`; }, deleteTavernFile: async (name: string) => { const known = `$file:${name}` in model.store.storage; delete model.store.storage[`$file:${name}`]; model.saveStore(native); return known; },
    getTavernHelperVersion: () => '4.8.9', getFrontendVersion: () => '4.8.9', getTavernVersion: () => '1.15.0', getTavernHelperExtensionId: () => 'JS-Slash-Runner', isAdmin: () => true, getExtensionType: () => 'global', getExtensionStatus: async () => null, getExtensionInstallationInfo: async () => null, isInstalledExtension: () => true,
    tavern_events: TAVERN_EVENTS, iframe_events: IFRAME_EVENTS, builtin: page.builtin, _bind: {}, _th_impl: { _init: () => undefined, _log: () => undefined, _clearLog: () => undefined, writeExtensionField: page.context?.api?.writeExtensionField },
  };
  void frames;
  for (const name of ABSENT) api[name] = refused(name);
  return api;
}
