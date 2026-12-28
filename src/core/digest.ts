/**
 * Going over a story that came from elsewhere with somebody who reads it: which scenes make up one sitting, what is laid
 * before the reader, and how what they found goes back to the scene it happened in. Can be left off and taken up again
 * at any time; whatever has been handed in already counts.
 */
import { briefOf } from '../shared/text';
import { readMemoryInput, describeMemory, type MemoryItem, type Ties } from './memory';
import { readingText } from './prose';
import { describeChange } from './state';
import type { Story, Turn } from './story';

/** The whole text, or only the recaps the old chat left behind. */
export type DigestWay = 'whole' | 'notes';
interface Sitting { turns: number[]; chars: number; /** When it was handed in; 0 before that. */ done: number }
export interface Digest { way: DigestWay; sittings: Sitting[]; at: number; /** When the last look over everything was handed in. */ closed: number; /** Relations and other names written so far; they carry no mark of their own. */ ties: Ties }
export interface DigestView { way: DigestWay; /** Sittings, the last look over everything included. */ total: number; read: number; chars: number; /** When it last moved on. */ at: number }
/** What reading it either way would take. */
export type DigestSizes = Record<DigestWay, { chars: number; total: number }>;

const PREF = 'digest';
/** Characters laid out for one sitting. */
const SITTING: Record<DigestWay, number> = { whole: 20_000, notes: 18_000 };
const NONE: Ties = { edges: [], aliases: [] };
const cut = (text: string, size: number) => (text.length > size ? `${text.slice(0, size - 1)}…` : text);
const flat = (text: string) => text.replace(/\s*\n+\s*/g, ' / ').trim();

const oldTurns = (story: Story): Turn[] => story.history(story.head).filter((turn) => turn.info.imported && (turn.prose.trim() || turn.action.trim()) && !(turn.info.panel && !turn.prose.trim()));
const saidBy = (turn: Turn) => cut(briefOf(turn.action) ?? turn.action.trim(), 1200);
/** What the old chat itself wrote about a scene. Sentences picked out of the text say nothing the text does not. */
const recapsOf = (items: readonly MemoryItem[], turn: number) => items.filter((item) => item.turn === turn && item.kind === 'event' && item.src === 'import');

function laidOut(story: Story, way: DigestWay): Sitting[] {
  const items = story.memory.items(story.head);
  const out: Sitting[] = [];
  for (const turn of oldTurns(story)) {
    const chars = way === 'whole' ? readingText(turn.blocks).length + saidBy(turn).length : recapsOf(items, turn.id).reduce((sum, item) => sum + item.text.length, 0);
    const last = out.at(-1);
    if (last && last.chars + chars <= SITTING[way]) { last.turns.push(turn.id); last.chars += chars; } else out.push({ turns: [turn.id], chars, done: 0 });
  }
  // A few leftover scenes are no sitting of their own.
  const tail = out.at(-1);
  if (out.length > 1 && tail!.chars < SITTING[way] / 4) { out.pop(); out.at(-1)!.turns.push(...tail!.turns); out.at(-1)!.chars += tail!.chars; }
  return out;
}

export const digestOf = (story: Story): Digest | null => story.db.pref<Digest>(PREF) ?? null;
const charsOf = (sittings: readonly Sitting[]) => sittings.reduce((sum, item) => sum + item.chars, 0);
export function digestView(story: Story): DigestView | null {
  const digest = digestOf(story);
  return digest ? { way: digest.way, total: digest.sittings.length + 1, read: digest.sittings.filter((item) => item.done).length + Number(digest.closed > 0), chars: charsOf(digest.sittings), at: Math.max(digest.at, digest.closed, ...digest.sittings.map((item) => item.done)) } : null;
}
export function digestSizes(story: Story): DigestSizes {
  const size = (way: DigestWay) => { const list = laidOut(story, way); return { chars: charsOf(list), total: list.length + 1 }; };
  return { whole: size('whole'), notes: size('notes') };
}
/** Lays the story out for reading, or calls the reading off. What was written down before stays. */
export function planDigest(story: Story, way: DigestWay | null): void {
  if (!way) { story.db.setPref(PREF, null); return; }
  const sittings = laidOut(story, way);
  if (!sittings.length) throw new Error('这段故事里没有从旧档迁来的剧情');
  if (!charsOf(sittings)) throw new Error('旧档没有留下小结，只能通读全文');
  story.db.setPref(PREF, { way, sittings, at: Date.now(), closed: 0, ties: digestOf(story)?.ties ?? NONE } satisfies Digest);
}

// -- What the reader gets ----------------------------------------------------------------------------

const LINES = [
  '- 人物：@名字 身份、处境、性情、对玩家的态度。有变化才写。',
  '- 关系：甲→乙：一句话。两边想法不同就写两条。',
  '- 线索：还没有着落的约定、疑问、威胁。已经有了结果的，写「线索!>编号：结果」。',
  '- 秘密（知情：甲、乙）：只有这些人知道的事。',
  '- 别名：本名=别的叫法、化名',
  '- 物品：、地点：、设定：以后还会用到的才写。',
];
const guide = (way: DigestWay, user: string): string => [
  way === 'whole' ? '把下面几幕从头读到尾，把以后用得着的事记回它发生的那一幕，写进 memory 交回。' : '下面是旧档自己留下的逐幕小结，事件已经记好，不用重写。从头读到尾，把里面的人物、关系、线索、秘密整理出来，记回对应的那一幕，写进 memory 交回。',
  '这些剧情已经发生过，只记录，不续写、不改动、不评论；只写文中真有的，不推测。',
  '', '每一幕用单独一行「@幕号」起头，下面一行一条：',
  ...(way === 'whole' ? ['- 事件：谁、在哪、做了什么、结果如何，要紧的原话用「」照录。一幕 1～3 条，没有推进的一幕可以不写。'] : []),
  ...LINES,
  `更新已经记下的条目，写「人物>编号：…」。玩家的角色叫「${user}」。同一个人始终用同一个名字。`,
  '最后单独一行写「篇章：…」，用两三句话说清这一段从哪里到哪里、改变了什么。',
].join('\n');

const heading = (turn: Turn) => `## @${turn.depth}　${[turn.scene.time, turn.scene.place].filter(Boolean).join(' · ')}`.trimEnd();
function sceneText(turn: Turn, items: readonly MemoryItem[], way: DigestWay): string {
  const recaps = recapsOf(items, turn.id);
  if (way === 'notes') return [heading(turn), ...recaps.map((item) => item.text)].join('\n');
  const changes = turn.changes.map(describeChange);
  return [
    heading(turn), ...(recaps.length ? [`旧小结（交回后由你写的替换）：${recaps.map((item) => item.text).join(' ')}`] : []), ...(changes.length ? [`数值：${changes.join('；')}`] : []),
    ...(turn.action.trim() ? [`玩家：${saidBy(turn)}`] : []), '', readingText(turn.blocks),
  ].join('\n');
}

/** What is known by the end of these scenes, so that a line written earlier can be carried on instead of written twice. */
function knownBy(story: Story, head: number, text: string | null): string {
  const { memory } = story;
  const graph = memory.graph(head);
  const here = text === null ? null : new Set(memory.mentions(head, text).map((item) => item.name));
  const people = graph.nodes.filter((node) => !here || here.has(node.name)).sort((a, b) => b.uses - a.uses).slice(0, here ? 24 : 60);
  const names = new Map(graph.nodes.map((node) => [node.id, node.name]));
  const wanted = new Set(people.map((node) => node.name));
  const items = memory.items(head);
  const line = (item: MemoryItem) => `- ${cut(describeMemory(item), here ? 160 : 260)}`;
  const about = items.filter((item) => item.kind === 'person' && item.who.some((name) => wanted.has(name))).slice(-(here ? 12 : 80));
  const open = items.filter((item) => item.kind === 'quest' && item.status === 'active').slice(-(here ? 12 : 60));
  const ties = graph.edges.filter((edge) => edge.told && wanted.has(names.get(edge.from) ?? '') && (!here || wanted.has(names.get(edge.to) ?? ''))).slice(-(here ? 12 : 80)).map((edge) => `- ${names.get(edge.from)}→${names.get(edge.to)}：${edge.rel}${edge.note ? `（${edge.note}）` : ''}`);
  const arcs = items.filter((item) => item.kind === 'arc').sort((a, b) => a.depth - b.depth).slice(here ? -2 : -80).map((item) => `- @${item.depth} ${cut(item.text, here ? 300 : 500)}`);
  return [
    ...(people.length ? [`名字：${people.map((node) => (node.aliases.length ? `${node.name}（又名 ${node.aliases.join('、')}）` : node.name)).join('、')}`] : []),
    ...(arcs.length ? [`篇章\n${arcs.join('\n')}`] : []), ...(about.length ? [`人物\n${about.map(line).join('\n')}`] : []), ...(ties.length ? [`关系\n${ties.join('\n')}`] : []), ...(open.length ? [`未了线索\n${open.map(line).join('\n')}`] : []),
  ].join('\n\n');
}

const call = (story: string, part: number, more = '') => `rp_digest({ story: "${story}", part: ${part}${more} })`;

/** One sitting as the reader sees it. The one after the last scene is a look over everything. */
export function sittingText(story: Story, digest: Digest, part: number, user: string): string {
  const total = digest.sittings.length + 1;
  const back = `\n\n---\n写好后交回：${call(story.id, part, ', memory: "…"')}。剧情内容只写进参数，主对话里不复述。`;
  if (part === total) {
    const last = oldTurns(story).at(-1)!;
    return [
      `# 旧档整理 · 第 ${part}/${total} 段 · 收尾`,
      ['各段都读过了。对着下面这份总表做最后一遍核对，把要改的写进 memory 交回，一行一条：', '- 一个人记成了两个名字的，写「别名：本名=另一个名字」，两边的记录会并到一起。', '- 其实已经有了结果的线索，写「线索!>编号：结果」。', '- 主要人物各写一条到目前为止的近况：已有条目用「人物>编号：…」更新，没有就写「人物：@名字 …」。', '- 前后说法冲突的，以后来的为准，写「种类>编号：…」覆盖。', '没有要改的，memory 写「无」。'].join('\n'),
      knownBy(story, last.id, null),
    ].join('\n\n') + back;
  }
  const turns = digest.sittings[part - 1]!.turns.flatMap((id) => { const turn = story.turn(id); return turn ? [turn] : []; });
  if (!turns.length) throw new Error(`第 ${part} 段的剧情已经不在这条时间线上`);
  const items = story.memory.items(turns.at(-1)!.id);
  const text = turns.map((turn) => sceneText(turn, items, digest.way)).join('\n\n');
  const known = knownBy(story, turns.at(-1)!.id, text);
  return [`# 旧档整理 · 第 ${part}/${total} 段 · @${turns[0]!.depth}～@${turns.at(-1)!.depth}`, guide(digest.way, user), ...(known ? [`# 到这里为止已经记下的\n\n${known}`] : []), `# ${digest.way === 'whole' ? '剧情' : '逐幕小结'}\n\n${text}`].join('\n\n') + back;
}

// -- What comes back ---------------------------------------------------------------------------------

const MARK = /^\s*(?:[-*#>【[]+\s*)?(?:@\s*(\d{1,5})(?:\s*[-–—~～至到]\s*@?\s*(\d{1,5}))?(?=$|[\s:：、，,】\]])|第\s*(\d{1,5})\s*(?:[-–—~～至到]\s*(\d{1,5})\s*)?幕(?=$|[\s:：】\]]))[】\]]?\s*[:：]?\s*(.*)$/;
/** Lines under the scene they belong to; a stretch of scenes counts as its last one. */
export function byScene(value: unknown): { scene: number; entry: unknown }[] {
  let given: unknown = value;
  if (typeof value === 'string' && /^\s*\[\s*[{"]/.test(value)) try { given = JSON.parse(value); } catch { /* read as lines */ }
  let scene = 0;
  return (Array.isArray(given) ? given : [given]).flatMap((entry) => {
    if (entry && typeof entry === 'object') { const row = entry as Record<string, unknown>; const at = Number(String(row.scene ?? row.turn ?? row['幕'] ?? row.at ?? '').replace(/\D/g, '')); if (at) scene = at; return [{ scene, entry }]; }
    return String(entry ?? '').split('\n').flatMap((line) => {
      const mark = MARK.exec(line);
      if (mark) scene = Number(mark[2] ?? mark[1] ?? mark[4] ?? mark[3]);
      const text = (mark ? mark[5]! : line).trim();
      return text && !/^(?:```\w*|无|没有|-+)$/.test(text) ? [{ scene, entry: text }] : [];
    });
  });
}

export interface Handed { kinds: Record<string, number>; notes: string[]; bare: number[] }
/** Writes one sitting back to its scenes. Handing the same one in again takes the place of what it wrote before. */
export function takeSitting(story: Story, digest: Digest, part: number, value: unknown, user: string): Handed {
  const closing = part === digest.sittings.length + 1;
  const { memory, db } = story;
  const line = oldTurns(story);
  const own = closing ? [] : line.filter((turn) => digest.sittings[part - 1]!.turns.includes(turn.id));
  const last = closing ? line.at(-1)! : own.at(-1);
  if (!last) throw new Error(`第 ${part} 段的剧情已经不在这条时间线上`);
  const rows = byScene(value);
  const notes: string[] = [];
  const groups = new Map<Turn, ReturnType<typeof readMemoryInput>['items']>();
  for (const { scene, entry } of rows) {
    const { items, errors } = readMemoryInput([entry]);
    notes.push(...errors);
    const found = scene ? line.find((turn) => turn.depth === scene && turn.depth <= last.depth) : undefined;
    if (scene && !found) notes.push(`@${scene} 不在${closing ? '旧档' : '这一段'}里，已记到 @${last.depth}`);
    const turn = found ?? last;
    groups.set(turn, [...(groups.get(turn) ?? []), ...items]);
  }
  const written = [...groups.values()].flat();
  if (!closing && digest.way === 'whole' && !written.some((item) => item.kind === 'event')) throw new Error('这一段还没有写下任何事件。每一幕用「@幕号」起头，下面写「事件：…」，再交一次');
  if (!closing && !written.length) throw new Error('memory 是空的。照这一段给出的写法写好再交');

  const kinds: Record<string, number> = {};
  const [edges, aliases] = ['edges', 'aliases'].map((table) => Number(db.one(`SELECT COALESCE(MAX(id), 0) AS id FROM ${table}`)!.id));
  db.tx(() => {
    if (closing) memory.disown(line.map((turn) => turn.id), NONE, ['closing']); else memory.disown(own.map((turn) => turn.id), digest.ties, ['digest']);
    // The reader's own words take the place of old recaps and stand-ins, scene by scene.
    if (digest.way === 'whole') memory.disown([...groups].filter(([, items]) => items.some((item) => item.kind === 'event')).map(([turn]) => turn.id), NONE, ['import', 'auto'], ['event']);
    const chapters: { turn: Turn; text: string }[] = [];
    for (const [turn, items] of [...groups].sort(([a], [b]) => a.depth - b.depth)) {
      chapters.push(...items.filter((item) => item.kind === 'arc').map((item) => ({ turn, text: item.text })));
      notes.push(...memory.remember(turn.id, items.filter((item) => item.kind !== 'arc').map((item) => ({ ...item, src: closing ? 'closing' : 'digest' })), { place: turn.scene.place, time: turn.scene.time, user }).notes);
      for (const item of items) kinds[item.kind] = (kinds[item.kind] ?? 0) + 1;
    }
    // Replace heuristic import-time `present` guesses with the actual people confirmed by reading these turns.
    if (!closing && digest.way === 'whole') {
      for (const [turn, items] of groups) {
        if (!turn.info.imported || !items.some((item) => item.kind === 'event')) continue;
        const graph = memory.graph(turn.id);
        const byId = new Map(graph.nodes.map((node) => [node.id, node]));
        const personNames = new Set(graph.nodes.filter((node) => node.kind === '人物' || node.kind === 'person').map((node) => node.name));
        const speakers = turn.blocks.flatMap((block) => (block.t === 'say' && block.who ? [memory.called(turn.id, block.who)] : []));
        const mentioned = memory.items(turn.id)
          .filter((item) => item.turn === turn.id && item.src === 'digest' && item.kind !== 'arc' && item.vis === 'open')
          .flatMap((item) => item.who)
          .filter((name) => personNames.has(name) || !byId.size);
        const present = [...new Set([...speakers, ...mentioned])].filter((name) => name && name !== user);
        story.setScene(turn.id, { ...turn.scene, present });
      }
    }
    // The last chapter speaks for the sitting as a whole.
    if (chapters.length && !closing) chapters.at(-1)!.turn = last;
    let from = (own[0] ?? line[0]!).depth;
    for (const { turn, text } of chapters) { memory.chapter(turn.id, text, from, closing ? 'closing' : 'digest'); from = turn.depth + 1; }
    const fresh = (table: string, after: number) => db.all(`SELECT id FROM ${table} WHERE id > ?`, after).map((row) => Number(row.id));
    const next: Digest = { ...digest, ties: { edges: [...digest.ties.edges, ...fresh('edges', edges!)], aliases: [...digest.ties.aliases, ...fresh('aliases', aliases!)] }, sittings: digest.sittings.map((item, index) => (index === part - 1 ? { ...item, done: Date.now() } : item)), ...(closing ? { closed: Date.now() } : {}) };
    db.setPref(PREF, next);
    for (const tip of new Set([line.at(-1)!.id, story.leaf(line.at(-1)!.id), story.head])) while (memory.consolidate(tip)) { /* scenes no chapter speaks for yet */ }
    db.touch();
  });
  return { kinds, notes: [...new Set(notes)], bare: closing || digest.way === 'notes' ? [] : own.filter((turn) => !groups.has(turn)).map((turn) => turn.depth) };
}
