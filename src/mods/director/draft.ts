/** A volume while it is being planned: what its pieces are, how a draft of them grows, and what is still wrong with it. Kept after every step, so a director who was cut off goes on where the text ends. */
import { BRIEF_CHARS, cleanBrief, clip, isDict, objectIn, stripBlocks, tagBody, tidy, whole } from './clean';

// -- What a finished plan consists of -------------------------------------------------------------

export interface Phase { n: number; title: string }
export interface Newcomer { name: string; kind: 'npc' | 'extra'; line: string; keys: string[] }
/** What the plugin itself has to know of an outline. */
export interface Plan { title: string; phases: Phase[]; people: Newcomer[] }

const cleanTitle = (text: unknown): string => String(text ?? '').replace(/\*\*/g, '').replace(/^[\s:：·.\-—–|｜]+/, '').replace(/[\s#*]+$/, '').trim();

/** The phases as their headings in section D name them; bold lines do where there are no headings. */
export function phasesIn(outline: string): Phase[] {
  const scan = (pattern: RegExp): Phase[] => {
    const found = new Map<number, string>();
    for (const match of outline.matchAll(pattern)) { const n = Number(match[1]); if (n && !found.has(n)) found.set(n, cleanTitle(match[2])); }
    return [...found].sort((a, b) => a[0] - b[0]).map(([, title], index) => ({ n: index + 1, title }));
  };
  const headed = scan(/^[ \t]*#{1,6}[ \t]*(?:\*\*)?[ \t]*Phase[ \t]*(\d+)(.*)$/gim);
  return headed.length ? headed : scan(/^[ \t>-]*\*\*[ \t]*Phase[ \t]*(\d+)([^\n]*?)\*\*[^\n]{0,8}$/gim);
}
/** What the outline says about one phase, from its heading to the next. */
export function phaseText(outline: string, n: number): string {
  const heads = [...outline.matchAll(/^[ \t]*(?:#{1,6}[ \t]*(?:\*\*)?|[>-]*[ \t]*\*\*)[ \t]*Phase[ \t]*\d+.*$/gim)];
  const own = heads[n - 1];
  if (!own) return '';
  const next = /\n[ \t]*#{1,6}[ \t]*(?:\*\*)?[ \t]*板块[ \t]*[A-EＡ-Ｅ]/i.exec(outline.slice(own.index));
  return outline.slice(own.index, Math.min(heads[n]?.index ?? outline.length, next ? own.index + next.index : outline.length)).trim();
}

export function readPeople(value: unknown): Newcomer[] {
  const seen = new Set<string>();
  return (Array.isArray(value) ? value : []).filter(isDict).map((item): Newcomer => ({
    name: String(item.name ?? '').replace(/[\r\n<>/:"\\|?*#]/g, ' ').replace(/\s+/g, ' ').trim(), kind: /temp|event|extra|龙套|一次性|事件/i.test(String(item.kind ?? '')) ? 'extra' : 'npc',
    line: String(item.brief ?? item.line ?? '').trim(), keys: (Array.isArray(item.keywords) ? item.keywords : Array.isArray(item.keys) ? item.keys : []).map((key) => String(key ?? '').trim()).filter(Boolean),
  })).filter((item) => item.name && !seen.has(item.name) && Boolean(seen.add(item.name)));
}
/** The index as it was handed in; what it leaves out is read from the outline itself. */
export function readPlan(value: unknown, outline: string): Plan {
  const source = isDict(value) ? value : {};
  const listed = (Array.isArray(source.phases) ? source.phases : []).map((item, index) => (typeof item === 'string' ? { n: index + 1, title: cleanTitle(item) } : isDict(item) ? { n: whole(item.n, 1, Number.MAX_SAFE_INTEGER, index + 1), title: cleanTitle(item.title ?? item.name) } : null))
    .filter((item): item is Phase => item !== null).sort((a, b) => a.n - b.n).map((item, index) => ({ n: index + 1, title: item.title }));
  const heading = /^#{1,3}[ \t]+(.+)$/m.exec(outline)?.[1] ?? '';
  return { title: (cleanTitle(source.title) || (/板块/.test(heading) ? '' : cleanTitle(heading))).replace(/[《》]/g, ''), phases: listed.length ? listed : phasesIn(outline), people: readPeople(source.new_characters ?? source.people) };
}

// -- The slots of a draft -------------------------------------------------------------------------

export type Work = 'plan' | 'rework';
export interface Slot { text: string; /** Broken off in the middle. */ partial?: true; at: number }
export type SlotId = 'notes' | 'volume_outline' | 'volume_index' | 'first_brief' | 'new_entries' | 'self_check' | 'restructure_note';
export type Draft = Partial<Record<SlotId, Slot>>;

const SLOTS: Record<SlotId, { title: string; limit: number; rework?: true; /** Works without it. */ spare?: true }> = {
  notes: { title: '勘察笔记与构思草纸', limit: 40_000, spare: true },
  volume_outline: { title: '本卷动态大纲（板块 A–E）', limit: 120_000 },
  volume_index: { title: '阶段索引与新增角色', limit: 30_000 },
  first_brief: { title: '首份导演简报', limit: 8000 },
  new_entries: { title: '新增角色的世界书条目', limit: 24_000, spare: true },
  self_check: { title: '交付前自检记录', limit: 12_000, spare: true },
  restructure_note: { title: '重构说明（80 字以内）', limit: 1000, rework: true, spare: true },
};
const TAGS = Object.keys(SLOTS) as SlotId[];
const ANY = TAGS.join('|');
export const slotsOf = (work: Work): SlotId[] => TAGS.filter((id) => !SLOTS[id].rework || work === 'rework');
export const slotTitle = (id: SlotId): string => SLOTS[id].title;
export const slotNamed = (name: string, work: Work): SlotId | null => slotsOf(work).find((id) => id === name.trim().replace(/^<|>$/g, '').toLowerCase()) ?? null;
const count = (text: string): string => text.length.toLocaleString('en-US');

/** Joins what was written on to what broke off: a repeated stretch counts once, and a line begun anew replaces its first half. */
export function stitch(head: string, tail: string): string {
  const next = tail.replace(/^\n+/, '');
  if (!head.trim()) return next;
  if (!next.trim()) return head;
  for (let size = Math.min(400, head.length, next.length); size >= 8; size -= 1) if (head.endsWith(next.slice(0, size))) return head + next.slice(size);
  const cut = head.lastIndexOf('\n') + 1;
  const last = head.slice(cut);
  if (last.trim().length >= 4 && next.startsWith(last)) return head.slice(0, cut) + next;
  return head.endsWith('\n') || /^\s*(?:#|[-*•>]|\d+[.、．]|\*\*)/.test(next) ? `${head.replace(/\n*$/, '\n')}${next}` : head + next;
}

const LETTERS = 'ABCDE';
/** Which of the five sections and how many phases there are by now. */
export function shapeOf(outline: string): string {
  const found = new Set([...outline.matchAll(/^\s*#{1,6}\s*(?:\*\*)?\s*板块\s*([A-EＡ-Ｅ])/gim)].map((match) => match[1]!.normalize('NFKC').toUpperCase()));
  const list = [...LETTERS].filter((letter) => found.has(letter));
  const run = list.length > 1 && LETTERS.includes(list.join(''));
  const phases = phasesIn(outline).length;
  return [list.length ? `板块 ${run ? `${list[0]}–${list.at(-1)}` : list.join('、')}` : '', phases ? (phases > 1 ? `Phase 1–${phases}` : 'Phase 1') : ''].filter(Boolean).join(' · ');
}
export const lastHeading = (text: string): string => clip([...text.matchAll(/^\s*#{1,6}\s+(.+?)\s*$/gm)].at(-1)?.[1]?.replace(/\*\*/g, '') ?? '', 40);

const lineOf = (id: SlotId, slot: Slot | undefined): string => {
  if (!slot) return `- ${id}（${SLOTS[id].title}）：未写`;
  const shape = id === 'volume_outline' ? [shapeOf(slot.text), lastHeading(slot.text) && `最后一个标题「${lastHeading(slot.text)}」`].filter(Boolean).join('；') : '';
  return `- ${id}（${SLOTS[id].title}）：${count(slot.text)} 字${shape ? `；${shape}` : ''}${slot.partial ? '；没有写完，接着写' : ''}`;
};
export const overview = (draft: Draft, work: Work): string => slotsOf(work).map((id) => lineOf(id, draft[id])).join('\n');
export const started = (draft: Draft): boolean => Object.values(draft).some((slot) => slot?.text.trim());

export interface Written { draft: Draft; done: SlotId[]; error: '' }
export type Outcome = Written | { draft: Draft; done: []; error: string };
const refused = (draft: Draft, error: string): Outcome => ({ draft, done: [], error });

/** Puts tagged pieces into their slots, all of them or none. A piece whose end never came is kept as far as it goes; text that ends an outline which had broken off is its rest. */
export function write(draft: Draft, given: string, work: Work, mode: 'replace' | 'append' = 'replace'): Outcome {
  const text = stripBlocks(given).replace(/\r\n?/g, '\n');
  const next: Draft = { ...draft };
  const done: SlotId[] = [];
  const put = (id: SlotId, body: string, partial: boolean): string => {
    if (body.length > SLOTS[id].limit) return `${id} 写进去会有 ${count(body)} 字，上限是 ${SLOTS[id].limit.toLocaleString('en-US')}。这次一个字都没有记，精简后再交。`;
    if (body.trim()) next[id] = { text: body, at: Date.now(), ...(partial ? { partial: true } : {}) }; else delete next[id];
    if (!done.includes(id)) done.push(id);
    return '';
  };
  const broken = next.volume_outline;
  if (broken?.partial && !tagBody(text, 'volume_outline')) {
    const end = text.search(/<\/volume_outline\s*>/i);
    if (end >= 0) { const rest = text.slice(0, end).replace(new RegExp(`<(${ANY})>[\\s\\S]*?</\\1>`, 'gi'), '').trim(); const error = put('volume_outline', stitch(broken.text, rest), false); if (error) return refused(draft, error); }
  }
  for (const id of slotsOf(work)) {
    const piece = done.includes(id) ? null : tagBody(text, id);
    if (!piece || !piece.body) continue;
    const before = next[id];
    const body = before && (mode === 'append' || (before.partial && !piece.closed)) ? (before.partial ? stitch(before.text, piece.body) : `${before.text.trimEnd()}\n\n${piece.body}`) : piece.body;
    const error = put(id, body, !piece.closed);
    if (error) return refused(draft, error);
  }
  if (!done.length) {
    const loose = text.replace(new RegExp(`</?(?:${ANY})>`, 'gi'), '').trim();
    if (!phasesIn(loose).length) return refused(draft, `没有认出要写的段落。每一段都用标签包起来：${slotsOf(work).map((id) => `<${id}>`).join(' ')}。`);
    const error = put('volume_outline', loose, false);
    if (error) return refused(draft, error);
  }
  return { draft: next, done, error: '' };
}

/** `<段落><old>…</old><new>…</new></段落>`, as many pairs as there are places to change. Every one has to be found, or nothing changes. */
export function edit(draft: Draft, given: string, work: Work): Outcome {
  const next: Draft = { ...draft };
  const done: SlotId[] = [];
  for (const id of slotsOf(work)) {
    const piece = tagBody(given.replace(/\r\n?/g, '\n'), id);
    if (!piece) continue;
    const slot = next[id];
    if (!slot) return refused(draft, `${id} 还是空的，没有可改的。`);
    let text = slot.text;
    const pairs = [...piece.body.matchAll(/<old>\n?([\s\S]*?)\n?<\/old>\s*<new>\n?([\s\S]*?)\n?<\/new>/gi)];
    if (!pairs.length) return refused(draft, `${id} 里没有写要改哪一句：用 <old>原文</old><new>新的写法</new>，可以写好几对。`);
    for (const [, old = '', fresh = ''] of pairs) {
      const times = old.trim() ? text.split(old).length - 1 : 0;
      if (times !== 1) return refused(draft, `${id} 里${times ? `有 ${times} 处「${clip(old, 40)}」，多带一点上下文让它只对上一处` : `没有找到「${clip(old, 40)}」，原文要一字不差`}。这次什么都没有改。`);
      text = text.replace(old, () => fresh);
    }
    if (text.length > SLOTS[id].limit) return refused(draft, `${id} 改完会超过 ${SLOTS[id].limit.toLocaleString('en-US')} 字的上限。`);
    next[id] = { ...slot, text, at: Date.now() };
    done.push(id);
  }
  return done.length ? { draft: next, done, error: '' } : refused(draft, '没有写要改哪一段：<volume_outline><old>原文</old><new>新的写法</new></volume_outline>。');
}

// -- Whether it may be handed in ------------------------------------------------------------------

/** A line of the self-check says how one item stands. Only what is plainly still open counts against it: words like 问题 or 漏洞 alone do not. */
const PASSED = /^(?:[✅✔✓]\s*|\[(?:通过|已修正|已修改|过关)\]\s*)?(?:已?(?:通过|过关|达标|合规|合格|符合|满足|无问题|没有问题|未发现问题|无需修改|无需重写|不必修改|不用修改|不存在问题|ok\b|pass\b)|已(?:修正|修改|改正|重写|删改|补足|解决|修复))/i;
const DENIED = /(?:无需|不必|不用|不需要|不存在|没有|未发现|并非|不涉及|无)(?:明显|任何)?(?:修改|重写|调整|改动|问题|漏洞|缺陷|失败|风险|硬伤|透风)/g;
const FAILED = /(?:未通过|不通过|不合格|未达标|未修正|待修改|待重写|需修改|需重写|存在问题|未解决|未修复|仍(?:有|存在).{0,8}(?:问题|漏洞|缺陷|透风|硬伤)|^(?:❌|✗|✘)|(?:^|[\s：:，,。.;；!！\-—–（(\[])(?:检验|检查|自检|判定|核查|审核|验证)?失败(?=$|[\s：:，,。.;；!！\-—–）)\]]))/i;
const LEFT_OVER = /(?:未通过|不通过|不合格|未达标|未修正|待修改|待重写|待处理|待解决|需修改|需重写|需要修改|需要重写|未解决|未修复|(?:还没|尚未|仍未)(?:改|修|补|处理|解决)|(?:仍|还|尚)(?:有|存在|残留|留有)[^，,。；;]{0,8}(?:硬伤|漏洞|缺陷|透风|问题))/;
const FIXED = /(?:已修正|已修改|已改正|已重写|已删改|已补足|已补齐|已补上|已解决|已修复|已处理|已调整|已改掉|修正为|改为|改成了|改掉了|补上了|补齐了|现已通过|重新通过|复核通过)/;
const NOT_FIXED = /(?:还没有|还没|尚未|仍未|没有|没能|未能|没|未)(?:修正|修改|改正|重写|删改|补足|补齐|补上|解决|修复|处理|调整|改掉|改好)/g;
export function openItems(check: string): string[] {
  const fixed = (text: string) => FIXED.test(text.replace(NOT_FIXED, ''));
  return check.split('\n').map((line) => line.trim()).filter((line) => {
    const bare = line.replace(/^(?:[-*•]\s*|[（(]?\d+[.、．)）]\s*)/, '').trim();
    const said = (/^[^:：—–-]{1,36}[:：]\s*(.+)$/.exec(bare)?.[1] ?? bare).replace(/^\*{1,2}([^*]+)\*{1,2}/, '$1').trim();
    const rest = said.replace(DENIED, '');
    return Boolean(said) && (PASSED.test(said) ? LEFT_OVER : FAILED).test(rest) && !fixed(rest);
  }).map((line) => clip(line, 120));
}

export interface Finished { outline: string; plan: Plan; brief: string; note: string; entries: Map<string, string> }
export interface Verdict { finished: Finished | null; /** It cannot be used like this. */ hard: string[]; /** It works, but its own author is not done with it. */ soft: string[]; hints: string[] }

/** Entries for the new people, each under a heading with the name. */
export function entriesIn(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of text.split(/^(?=#{1,6}[ \t]+\S)/m)) { const [, name = '', body = ''] = /^#{1,6}[ \t]+(.+?)[ \t]*\n([\s\S]*)$/.exec(part) ?? []; if (name && body.trim()) out.set(cleanTitle(name).replace(/[（(].*$/, '').trim(), body.trim()); }
  return out;
}

export function judge(draft: Draft, work: Work, user: string, entries: boolean): Verdict {
  const hard: string[] = [];
  const hints: string[] = [];
  const of = (id: SlotId) => draft[id]?.text.trim() ?? '';
  for (const id of slotsOf(work)) if (id !== 'notes' && draft[id]?.partial) hard.push(`${id} 没有写完就断了${id === 'volume_outline' && lastHeading(of(id)) ? `（写到「${lastHeading(of(id))}」）` : ''}：用 append 从断点接着写，不必重写前面的。`);
  const outline = tidy(of('volume_outline').replace(/^\s*```[A-Za-z0-9_-]*[ \t]*\n/, '').replace(/\n```\s*$/, ''));
  if (!outline) hard.push('还没有 <volume_outline>。'); else if (outline.length < 120) hard.push('大纲太短，不像一份完整的分卷大纲。');
  const index = objectIn(of('volume_index'));
  if (!of('volume_index')) hard.push('还没有 <volume_index>。'); else if (!index.value) hard.push(`<volume_index> 不是合法的 JSON：${index.error}`);
  const plan = readPlan(index.value, outline);
  const headed = phasesIn(outline).length;
  if (outline && !headed) hard.push('板块 D 缺少连续编号的「#### Phase N：阶段名」标题。');
  if (outline && !(/板块\s*[AＡ]/i.test(outline) && /板块\s*[DＤ]/i.test(outline))) hard.push('大纲缺少核心板块：要有以三级标题开头的板块 A 至板块 E，特别是 A 与 D。');
  const brief = cleanBrief(of('first_brief'), user);
  if (!brief) hard.push(`还没有 <first_brief>（不超过 ${BRIEF_CHARS} 字，固定五栏）。`);
  const open = openItems(of('self_check'));
  const soft = open.length ? [`你在 <self_check> 里标出了还没改好的地方：${open.join('；')}。`] : [];
  if (!of('self_check')) hints.push('还没有写 <self_check>。');
  if (headed && plan.phases.length !== headed) hints.push(`<volume_index> 列了 ${plan.phases.length} 个阶段，大纲里有 ${headed} 个，两边要一一对应。`);
  if (of('first_brief').length > BRIEF_CHARS) hints.push(`首份简报超过 ${BRIEF_CHARS} 字，会被截短。`);
  const written = entriesIn(of('new_entries'));
  const missing = entries ? plan.people.filter((item) => !written.has(item.name)).map((item) => item.name) : [];
  if (missing.length) hints.push(`${missing.join('、')}还没有写世界书条目，会只用索引里那几句话建档。`);
  return { finished: hard.length ? null : { outline, plan, brief, note: clip(of('restructure_note'), 200), entries: written }, hard, soft, hints };
}
export const sayVerdict = ({ hard, soft, hints }: Verdict): string => [
  ...(hard.length ? [`要改好才能交：\n${hard.map((item, index) => `${index + 1}. ${item}`).join('\n')}`] : []),
  ...(soft.length ? [soft.map((item) => `- ${item}`).join('\n')] : []), ...(hints.length ? [`提醒（不挡交稿）：\n${hints.map((item) => `- ${item}`).join('\n')}`] : []),
].join('\n');
