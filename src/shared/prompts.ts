/** The player's own standing instructions: named presets made of switchable parts, in place of a host's global preset page. */
export interface PromptPlacement {
  order?: number;
  identifier?: string;
  role?: string;
  depth?: number | null;
  prefill?: boolean;
  slot?: 'before_history' | 'after_history' | 'at_depth';
}
export interface PromptBlock extends PromptPlacement { id: string; title: string; text: string; on: boolean; /** `turn` parts are repeated right before every scene. */ place: 'base' | 'turn'; /** Of the parts that share a group, only one is ever on. */ group?: string }
export interface PromptPreset { id: string; name: string; note: string; blocks: PromptBlock[]; regexes?: HostRegex[] }
/** `marked` names the parts whose switch was written in the file itself. */
export interface PromptImport { preset: PromptPreset; notes: string[]; marked: string[] }

type Dict = Record<string, any>;
const key = () => Math.random().toString(36).slice(2, 9);
export const newBlock = (patch: Partial<PromptBlock> = {}): PromptBlock => ({ id: key(), title: '新段落', text: '', on: true, place: 'base', ...patch });
export const newPreset = (name: string, blocks: PromptBlock[] = [newBlock({ title: '写作要求' })]): PromptPreset => ({ id: `p-${key()}`, name, note: '', blocks });

/** Slots a host fills with card text; they carry nothing of their own. */
const SLOTS = new Set(['chatHistory', 'worldInfoBefore', 'worldInfoAfter', 'charDescription', 'charPersonality', 'scenario', 'personaDescription', 'dialogueExamples', 'enhanceDefinitions']);

export interface HostRegex {
  id: string; name: string; find: string; replace: string; trim: string[]; placement: number[]; enabled: boolean;
  markdownOnly: boolean; promptOnly: boolean; runOnEdit: boolean; substitute: number; minDepth: number | null; maxDepth: number | null;
}

const values = (value: unknown): unknown[] => Array.isArray(value) ? value : value && typeof value === 'object' ? Object.values(value) : [];
const numeric = (value: unknown) => (typeof value === 'number' || (typeof value === 'string' && value.trim())) && Number.isFinite(Number(value)) ? Number(value) : null;

export function hostRegexes(value: unknown): HostRegex[] {
  return values(value).map((item, index) => {
    const raw = (item ?? {}) as Dict;
    return {
      id: String(raw.id ?? '') || `regex-${index}`,
      name: String(raw.scriptName ?? raw.script_name ?? '') || `正则 ${index + 1}`,
      find: String(raw.findRegex ?? raw.find_regex ?? ''), replace: String(raw.replaceString ?? raw.replace_string ?? ''),
      trim: values(raw.trimStrings ?? raw.trim_strings).map(String).filter(Boolean),
      placement: values(raw.placement).map(numeric).filter((entry): entry is number => entry !== null),
      enabled: raw.disabled !== undefined ? raw.disabled !== true : raw.enabled !== false,
      markdownOnly: (raw.markdownOnly ?? raw.markdown_only) === true, promptOnly: (raw.promptOnly ?? raw.prompt_only) === true,
      runOnEdit: (raw.runOnEdit ?? raw.run_on_edit) === true,
      substitute: numeric(raw.substituteRegex ?? raw.substitute_regex) ?? ((raw.substituteRegex ?? raw.substitute_regex) === true ? 1 : 0),
      minDepth: numeric(raw.minDepth ?? raw.min_depth), maxDepth: numeric(raw.maxDepth ?? raw.max_depth),
    };
  });
}

/** Preserve the host's positions even for markers. Only material paragraphs are sent to the two importers. */
export function hostPreset(raw: Dict) {
  const all = values(raw.prompts).map((value, index) => ({ value: value as Dict, index })).filter(({ value }) => value && typeof value === 'object');
  const lists = (values(raw.prompt_order) as Dict[]).filter((item) => item && Array.isArray(item.order));
  const selected = raw.character_id ?? raw.active_character_id;
  const active = selected != null ? lists.find((item) => String(item.character_id) === String(selected)) : undefined;
  const order = (active ?? lists.at(-1))?.order ?? values(raw.prompt_order).filter((item) => (item as Dict)?.identifier != null);
  const rank = new Map<string, { index: number; enabled?: boolean }>();
  (order as Dict[]).forEach((item, index) => {
    if (item?.identifier != null) rank.set(String(item.identifier), { index, enabled: item.enabled });
  });
  const history = rank.get('chatHistory')?.index ?? (rank.size ? -1 : all.findIndex(({ value }) => value.identifier === 'chatHistory'));
  const items = all.map(({ value: item, index }) => {
    const id = String(item.identifier ?? item.name ?? index);
    const position = rank.get(id);
    const ordinal = rank.size ? position?.index ?? order.length + index : index;
    const marker = Boolean(item.marker) || SLOTS.has(id);
    const depth = numeric(item.injection_position) === 1 ? numeric(item.injection_depth) ?? 4 : null;
    const role = String(item.role ?? 'system') || 'system';
    const prefill = role === 'assistant';
    const content = String(item.content ?? '');
    const after = history >= 0 && ordinal > history;
    const slot: PromptPlacement['slot'] = depth !== null ? 'at_depth' : after ? 'after_history' : 'before_history';
    const place: PromptBlock['place'] = after || (depth !== null && depth <= 1) ? 'turn' : 'base';
    const enabled = ((!rank.size || Boolean(position)) && (position?.enabled ?? item.enabled) !== false) && !prefill && !marker && Boolean(content.trim());
    const name = String(item.name ?? '').replace(/<[^>]*>/g, '').trim() || id;
    return { id, name, content, enabled, role, slot, depth, prefill, place, marker, ordinal, order: ordinal, index };
  }).sort((a, b) => a.ordinal - b.ordinal);
  const regexes = hostRegexes(raw.extensions?.regex_scripts ?? raw.regex_scripts);
  return { items, prompts: items.filter((item) => !item.marker && item.content.trim()), regexes };
}

/** The same ordered payload is compiled when imported alongside a card or held on the shelf.
 * The host identifier survives reorders. Block IDs also distinguish repeated identifiers. */
export function presetBlocks(prompts: readonly (PromptPlacement & {
  id: string; name: string; content: string; enabled: boolean; place?: PromptBlock['place'];
})[]): PromptBlock[] {
  const seen = new Map<string, number>();
  return prompts.map(({ id, name, content, enabled, role, slot, depth, prefill, place, order }, index) => {
    const occurrence = (seen.get(id) ?? 0) + 1;
    seen.set(id, occurrence);
    return { id: JSON.stringify([id, occurrence]), identifier: id, title: name, text: content,
      on: enabled, role, slot, depth, prefill, place: place ?? 'base', order: order ?? index };
  });
}

function fromHostPreset(name: string, raw: Dict): PromptImport {
  const notes: string[] = [];
  const { prompts, regexes } = hostPreset(raw);
  const blocks = presetBlocks(prompts);
  const prefills = prompts.filter((item) => item.prefill).length;
  if (prefills) notes.push(`${prefills} 段是替模型预先写好的回复开头，只对单次回复有用，已收录但默认关闭`);
  if (regexes.length) notes.push(`已保留预设附带的 ${regexes.length} 条正则，随卡装订时应用`);
  return { preset: { ...newPreset(name, blocks), note: '由酒馆预设导入', ...(regexes.length && { regexes }) }, notes, marked: blocks.map((item) => item.id) };
}

/** Turning one part of a group on turns the others off. Without a choice the first one that is on stays. */
export function onePerGroup(blocks: PromptBlock[], chosen?: string): PromptBlock[] {
  const kept = new Map<string, string>();
  for (const block of blocks) if (block.group && block.on && (block.id === chosen || !kept.has(block.group))) kept.set(block.group, block.id);
  return blocks.map((block) => (block.group && block.on && kept.get(block.group) !== block.id ? { ...block, on: false } : block));
}

// -- Markdown with its switches ----------------------------------------------------------------------
//
//   # 名字
//   > 备注：给自己看的
//   ## [x] 笔法                 开着
//   ## [ ] 禁忌                 先关着
//   ## [x] 临场（每幕提醒）       每一幕都送
//   ## (x) 篇幅 / 长文           同一组只开一个
//   ## ( ) 篇幅 / 短章

interface Switches { on?: boolean; place?: PromptBlock['place']; group?: string }
const ONE_OF = /^(?:互斥|单选|择一|任选其一|[二两三四五六七八九几多N\d]+\s*选\s*[一1])$/i;
const WORDS: [RegExp, (hit: RegExpExecArray) => Switches][] = [
  [/^(?:默认|初始|先)?(?:关|关闭|关着|停用|禁用|未启用|不启用|备用|off|disabled?)$/i, () => ({ on: false })],
  [/^(?:默认|初始|先)?(?:开|开启|开着|启用|on|enabled?)$/i, () => ({ on: true })],
  [/^(?:enabled?|on|启用|开关|状态)\s*[:：=]\s*(true|yes|on|1|是|开|启用|false|no|off|0|否|关|停用)$/i, (hit) => ({ on: /^(?:true|yes|on|1|是|开|启用)$/i.test(hit[1]!) })],
  [/^(?:每幕|每轮|每回合|每次)(?:提醒|都送|都带|重复)?$|^turn$/i, () => ({ place: 'turn' })],
  [/^(?:开场交代|开场|base)$/i, () => ({ place: 'base' })],
  [/^(?:互斥|单选|择一|几选一|[二两三四五六七八九\d]+选[一1]|组|同组|group)\s*[:：=]\s*(.+)$/i, (hit) => ({ group: hit[1]!.trim() })],
];
/** Reads words that only set switches; anything else in them means they belong to the text. */
function switches(words: string, within: string): Switches | null {
  const out: Switches = {};
  for (const word of words.split(/[，,、;；|]+/).map((item) => item.trim()).filter(Boolean)) {
    const found = WORDS.flatMap(([pattern, make]) => { const hit = pattern.exec(word); return hit ? [make(hit)] : []; })[0] ?? (ONE_OF.test(word) ? { group: within || '几选一' } : null);
    if (!found) return null;
    Object.assign(out, found);
  }
  return Object.keys(out).length ? out : null;
}
function readHeading(line: string, within: string): { title: string; set: Switches } {
  let title = line.trim();
  const set: Switches = {};
  const lead = /^(?:[[［【]\s*([xX√✓✔]?)\s*[\]］】]|([(（])\s*([xX√✓✔]?)\s*[)）])\s*(?=\S)/.exec(title);
  if (lead) {
    title = title.slice(lead[0].length);
    set.on = Boolean(lead[1] || lead[3]);
    if (lead[2]) { const cut = /\s+\/\s+|\s*／\s*/.exec(title); set.group = cut ? title.slice(0, cut.index).trim() : within || '几选一'; if (cut) title = title.slice(cut.index + cut[0].length); }
  }
  for (let tail; (tail = /\s*[（(【[{]([^（）()【】[\]{}]+)[）)】\]}]\s*$/.exec(title)) && tail.index > 0;) { const found = switches(tail[1]!, within); if (!found) break; title = title.slice(0, tail.index); Object.assign(set, found, { ...(set.on === undefined ? {} : { on: set.on }) }); }
  return { title: title.trim(), set };
}

/** Headings of the first two levels open a part. Those inside code, and those written with a backslash, are text. */
function sections(body: string): { level: number; head: string; text: string }[] {
  const out = [{ level: 0, head: '', text: '' }];
  let fence = '';
  for (const line of body.split(/\r?\n/)) {
    const mark = /^\s{0,3}(```+|~~~+)/.exec(line)?.[1];
    if (mark && (!fence || line.trim().startsWith(fence))) fence = fence ? '' : mark;
    const head = fence ? null : /^(#{1,2})\s+(\S.*?)\s*#*\s*$/.exec(line);
    if (head) out.push({ level: head[1]!.length, head: head[2]!, text: '' }); else out.at(-1)!.text += `${line.replace(/^\\(?=#{1,2}\s)/, '')}\n`;
  }
  return out.map((item) => ({ ...item, text: item.text.trim() })).filter((item) => item.head || item.text);
}

function fromMarkdown(file: string, source: string): PromptImport {
  const front = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(source);
  const told = (key: RegExp) => front?.[1]!.split(/\r?\n/).map((line) => /^\s*([\w-]+)\s*:\s*(.+?)\s*$/.exec(line)).find((hit) => hit && key.test(hit[1]!))?.[2]?.replace(/^(["'])(.*)\1$/, '$2') ?? '';
  const body = source.slice(front?.[0].length ?? 0).replace(/^\uFEFF/, '').trim();
  if (!body) throw new Error('文件是空的');
  const parts = sections(body);
  let name = told(/^(?:name|title)$/i) || file;
  let note = told(/^(?:note|description)$/i);
  // One title over the whole file is the name of the set, not a part of it.
  if (parts[0]!.level === 1 && parts.length > 1 && parts.filter((item) => item.level === 1).length === 1 && !readHeading(parts[0]!.head, '').set.group) {
    const [top] = parts;
    name = told(/^(?:name|title)$/i) || top!.head;
    top!.text = top!.text.replace(/^>\s*备注[:：]\s*(.*(?:\n>.*)*)\n?/, (_all, line: string) => { note = line.replace(/^>\s?/gm, '').trim(); return ''; }).trim();
    if (!top!.text) parts.shift();
  }
  const marked: string[] = [];
  const notes: string[] = [];
  let within = '';
  const blocks = parts.flatMap((part): PromptBlock[] => {
    const { title, set } = part.head ? readHeading(part.head, part.level === 2 ? within : '') : { title: parts.length > 1 ? '开头' : '写作要求', set: {} as Switches };
    let { text } = part;
    const aside = /^<!--\s*([^\n]*?)\s*-->\s*/.exec(text);
    const more = aside && switches(aside[1]!, within);
    if (more) { text = text.slice(aside![0].length).trim(); Object.assign(set, more); }
    // A chapter that says “pick one” means the parts under it, and lends them its name.
    if (part.level === 1) { within = set.group ? (set.group === '几选一' ? title : set.group) : ''; if (parts.some((item) => item.level === 2)) delete set.group; }
    if (!text) return [];
    if (part.level === 2 && within) set.group ??= within;
    const block = newBlock({ title: title || '段落', text, on: set.on ?? true, place: set.place ?? 'base', ...(set.group ? { group: set.group } : {}) });
    if (set.on !== undefined) marked.push(block.id);
    return [block];
  });
  if (!blocks.length) throw new Error('文件里只有标题，没有内容');
  const settled = onePerGroup(blocks);
  for (const group of new Set(settled.flatMap((item) => (item.group ? [item.group] : [])))) { const mine = settled.filter((item) => item.group === group); if (!mine.some((item) => marked.includes(item.id))) notes.push(`「${group}」只能开一个，先开着「${mine.find((item) => item.on)?.title ?? '无'}」`); }
  return { preset: { ...newPreset(name, settled), note }, notes, marked };
}

/** The same set brought in again: parts keep their place on the shelf, and what the player switched stays unless the file itself says otherwise. */
export function renewPreset(old: PromptPreset, { preset, marked }: PromptImport): PromptPreset {
  const left = [...old.blocks];
  // A file may leave out the switch but still write “group / part”: that is the part of that group, not a new one.
  const full = (block: PromptBlock) => (block.group ? `${block.group} / ${block.title}` : block.title).replace(/\s*[/／]\s*/g, '/');
  const pairs = new Map<PromptBlock, PromptBlock>();
  for (const block of preset.blocks) if (block.identifier !== undefined) {
    const at = left.findIndex(old => old.identifier === block.identifier);
    if (at >= 0) pairs.set(block, left.splice(at, 1)[0]!);
  }
  for (const name of [full, (block: PromptBlock) => block.title]) for (const block of preset.blocks) { const at = pairs.has(block) ? -1 : left.findIndex((item) => name(item) === name(block)); if (at >= 0) pairs.set(block, left.splice(at, 1)[0]!); }
  const blocks = preset.blocks.map((block): PromptBlock => {
    const was = pairs.get(block);
    if (!was) return block;
    const group = block.group ?? was.group;
    return { ...block, id: was.id, ...(was.group && !block.group ? { title: was.title } : {}), ...(marked.includes(block.id) ? {} : { on: was.on, place: block.place === 'turn' ? 'turn' : was.place }), ...(group ? { group } : {}) };
  });
  return { ...preset, id: old.id, name: old.name, note: preset.note || old.note, blocks: onePerGroup(blocks) };
}

/** Reads an instruction file of any of the shapes people keep around: Markdown, plain text, our own JSON, a host preset. */
export function readPromptFile(file: string, text: string): PromptImport {
  const name = file.replace(/\.[^.]+$/, '') || '导入的提示词';
  if (/^\s*\{/.test(text)) {
    let raw: Dict;
    try { raw = JSON.parse(text) as Dict; } catch { throw new Error('这份 JSON 没有读通，可能不完整'); }
    if (Array.isArray(raw.blocks)) {
      const blocks = (raw.blocks as Dict[]).map((item) => newBlock({
        ...(typeof item.order === 'number' && { order: item.order }),
        ...(typeof item.identifier === 'string' && { identifier: item.identifier }),
        ...(typeof item.role === 'string' && { role: item.role }),
        ...(typeof item.prefill === 'boolean' && { prefill: item.prefill }),
        ...(item.depth !== undefined && { depth: numeric(item.depth) }),
        ...(['at_depth', 'after_history', 'before_history'].includes(item.slot) && { slot: item.slot }),
        title: String(item.title ?? '段落'), text: String(item.text ?? ''), on: item.on !== false, place: item.place === 'turn' ? 'turn' : 'base', ...(item.group ? { group: String(item.group) } : {}) }));
      return { preset: { ...newPreset(String(raw.name ?? name), onePerGroup(blocks)), note: String(raw.note ?? ''), ...(Array.isArray(raw.regexes) && { regexes: raw.regexes }) }, notes: [], marked: blocks.map((item) => item.id) };
    }
    if (raw.prompts && typeof raw.prompts === 'object') return fromHostPreset(name, raw);
    const loose = ['content', 'system_prompt', 'main_prompt', 'story_string'].map((item) => raw[item]).find((item) => typeof item === 'string') as string | undefined;
    if (loose) return { preset: newPreset(String(raw.name ?? name), [newBlock({ title: '写作要求', text: loose })]), notes: [], marked: [] };
    throw new Error('这份 JSON 里没有认得出的提示词');
  }
  return fromMarkdown(name, text);
}

/** A heading inside a part would open a new one when the file is read back. */
function escaped(text: string): string { let fence = ''; return text.split('\n').map((line) => { const mark = /^\s{0,3}(```+|~~~+)/.exec(line)?.[1]; if (mark && (!fence || line.trim().startsWith(fence))) fence = fence ? '' : mark; return fence ? line : line.replace(/^(?=#{1,2}\s)/, '\\'); }).join('\n'); }

/** Written so that reading it back gives the same set: every switch, group and place included. */
export const promptMarkdown = (preset: PromptPreset): string => [
  `# ${preset.name}`, ...(preset.note.trim() ? [`> 备注：${preset.note.trim().replace(/\n/g, '\n> ')}`] : []),
  ...preset.blocks.filter((item) => item.text.trim()).map((item) => `## ${item.group ? `(${item.on ? 'x' : ' '}) ${item.group} / ` : `[${item.on ? 'x' : ' '}] `}${item.title}${item.place === 'turn' ? '（每幕提醒）' : ''}\n\n${escaped(item.text.trim())}`),
].join('\n\n');
export const promptText = (preset: PromptPreset, place: PromptBlock['place']): string => onePerGroup(preset.blocks).filter((item) => item.on && item.place === place && item.text.trim()).map((item) => item.text.trim()).join('\n\n');
