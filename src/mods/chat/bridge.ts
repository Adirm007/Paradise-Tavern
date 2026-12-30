/** The story and the other conversation share a ledger of events, not a conversation id. */
import { PUBLIC, perceived, Perspective } from '../../core/perspective';
import { deskDoc, type Brief, type Told } from '../../core/backstage';
import type { Doc } from '../../core/courier';
import type { Gift } from '../../core/exchange';
import { readMemoryInput, type MemoryItem } from '../../core/memory';
import type { At, ModCall } from '../../core/mods';
import { Refusal } from '../../core/refusal';
import { affinityMode, affinitySummary, applyAffinity } from './affinity';
import { enter, type Entered } from './enter';
import { guideDoc } from './guide';
import { LifeLedger } from './life';
import { listenHub } from './listen-hub';
import { readLines } from './lines';
import { Log } from './log';
import { ME, Phone, canHear, canSee, canSeeLike, gist, scopeOf, songLabel, type Bodies, type Entry, type Part } from './world';

// Wire format of readLines. User-authored rules are separate, optional and passed through verbatim.
const baseFields = [
  '好友 姓名｜备注 名字', '申请 姓名｜内容', '通过 姓名', '拒绝 姓名', '资料 姓名｜网名 名字｜签名 内容｜状态 内容',
  '群 群名｜成员、成员｜群主 姓名｜公告 内容', '进群 姓名 @ 群名', '退群 姓名 @ 群名',
  '消息 姓名 [@ 群名 | → 接收人] [回 #编号]｜内容｜表情 名称｜图 名称｜文件 文件名｜链接 URL｜语音 秒数 内容｜歌 歌名',
  '已读 姓名', '稍后 姓名｜原因', '撤回 姓名 #编号', '撤下 #编号', '一起听 姓名 [@ 群名]｜同意/婉拒/继续/结束｜附言',
  '动态 姓名｜内容｜图 名称｜仅 名单', '评论 [#编号] 姓名 [回 姓名]｜内容', '赞 [#编号] 名单',
  '帖子 版块｜作者 姓名 或 匿名 姓名｜标题 标题｜正文', '回帖 姓名｜内容',
  '近况 姓名｜在做 内容｜小事 内容｜心情 内容｜避重复 话题1、话题2',
  '记 事件（知情 名单）：内容',
];
const affinityField = '心意 姓名｜微暖/暖心/微恼/冷淡/动容 +3/心动 +5/裂痕 -4｜简短理由';

export function contract(at: At, perspective?: string): Doc[] {
  const names = [...new Set(at.engine.art.index(at.pack).list.filter((a) => a.use === 'sticker').map((a) => a.name))].filter(Boolean);
  const useAffinity = Boolean(at.backstage && at.settings.state && affinityMode(at.settings) !== 'off' && perspective !== PUBLIC);
  const rows = useAffinity ? [...baseFields, affinityField] : baseFields;
  const docs: Doc[] = [{ id: 'doc:mod:chat:io', title: '通讯事件接口', text: JSON.stringify({
    [at.backstage ? 'rp_mod.say.text' : 'rp_commit_turn.mods.chat']: { type: 'string', separator: '\n', prefix: ['HH:mm', '+分钟'], rows },
    'rp_mod.chat': { log: 'text?:查询', file: 'id:附件编号', say: 'text:事件, files?:附件[]', ...(at.backstage && at.settings.state ? { state: 'text:rp_patch_state.state' } : {}) },
  }) }];
  if (at.backstage && perspective) docs.push(guideDoc(perspective, at.settings));
  if (names.length) docs.push({ id: 'doc:mod:chat:stickers', title: '表情', text: names.join('、') });
  if (at.backstage && typeof at.settings.rules === 'string' && at.settings.rules.trim()) {
    docs.push({ id: 'doc:mod:chat:rules', title: '通讯自定义规则（最高优先级）', text: at.settings.rules });
  }
  return docs;
}

const name = (at: At, who: string) => who === ME ? at.cast.user : who;
export const partsOf = (row: Entry): Part[] => {
  if (row.kind === 'say') return [row.body as Part];
  if (row.kind === 'listen') {
    const song = (row.body as Bodies['listen']).song;
    return song ? [song] : [];
  }
  return (row.body as { parts?: Part[] }).parts ?? [];
};
export const attached = (row: Entry): number[] => partsOf(row).flatMap((part) => 'file' in part && part.file ? [part.file] : []);
const partText = (part: Part) => {
  const label = gist(part);
  if ('file' in part && part.file) return `${label}〔附件 #${part.file}〕`;
  if (part.t === 'bundle') return JSON.stringify(part.lines);
  if (part.t === 'link' || part.t === 'song') return `${label} ${part.url ?? ''}`;
  if (part.t === 'text') return part.text;
  return ['poll', 'money', 'call', 'article'].includes(part.t) ? JSON.stringify(part) : label;
};
const privateKinds = new Set(['label', 'offer', 'tended', 'app', 'wake']);
interface Context { perspective: string; world: boolean; talk: boolean; ids: number[]; visible: number[]; clips?: { room: string; path: string }[] }
const order = (at: At): Context | null => at.backstage && at.about ? JSON.parse(at.about) as Context : null;

/** Reconstruct membership at delivery. Joining a group later does not unlock earlier conversations. */
function permitted(phone: Phone, then: Phone, row: Entry, viewer: string): boolean {
  if (privateKinds.has(row.kind)) return false;
  const line = phone.lines.get(row.id) ?? phone.lines.get(row.ref);
  const room = then.rooms.get(row.room) ?? (line && then.rooms.get(line.room.id));
  const comment = phone.comments.get(row.id) ?? phone.comments.get(row.ref);
  const post = phone.posts.get(row.id) ?? phone.posts.get(row.ref) ?? comment?.post;
  if (post) {
    if (viewer === PUBLIC) {
      if (post.removed) return false;
      if (post.kind === 'thread') return true;
      // Public world feed can see open moments (all-friends visibility) so it does not repeat them,
      // while restricted moments (only/not/self) stay hidden.
      return post.kind === 'moment' && !post.vis;
    }
    return canSee(phone, viewer, post) && canSee(then, viewer, post) &&
      (!comment || (canHear(phone, viewer, post, comment.comment) && canHear(then, viewer, post, comment.comment))) &&
      (row.kind !== 'like' || (canSeeLike(phone, viewer, post, row.who) && canSeeLike(then, viewer, post, row.who)));
  }
  if (line?.line.recalled) return false;
  if (viewer === PUBLIC) {
    // Public world feed sees group chat activity (never 1v1 DMs) so group topics move forward cleanly.
    return Boolean(room?.group && room.mine);
  }
  if (room) return room.members.includes(viewer) || row.kind === 'leave' && row.who === viewer;
  const body = row.body as { to?: string };
  return row.who === viewer || body.to === viewer || (row.kind === 'decline' && phone.asks.some(a => a.id === row.ref && [a.to, a.who].includes(viewer)));
}
function visibleRows(at: At, log: Log, viewer: string, snapshot?: number[]): Entry[] {
  const then = new Phone(s => at.story.memory.called(at.head, s));
  const phone = log.phone();
  const included = snapshot && new Set(snapshot);
  return log.entries().filter(row => {
    then.take(row);
    return (!included || included.has(row.id)) && permitted(phone, then, row, viewer);
  });
}
function fromOrder(at: At, log: Log): Entry[] {
  const info = order(at);
  if (!at.backstage) return log.entries();
  if (!info?.perspective || !info.visible) return [];
  return visibleRows(at, log, info.perspective, info.visible);
}

export function events(at: At, rows: Entry[], phone: Phone, viewer?: string): Doc[] {
  const who = (s: string) => name(at, s);
  return rows.flatMap((row): Doc[] => {
    if (privateKinds.has(row.kind)) return [];
    const body = row.body as Record<string, any>;
    const line = phone.lines.get(row.id) ?? phone.lines.get(row.ref);
    const room = phone.rooms.get(row.room) ?? line?.room;
    const comment = phone.comments.get(row.id) ?? phone.comments.get(row.ref);
    const post = phone.posts.get(row.id) ?? phone.posts.get(row.ref) ?? comment?.post;
    const author = body.alias || who(row.who);
    const ref = row.ref ? ` → #${row.ref}` : '';
    let vis = [at.cast.user, author].join('、');
    let value = JSON.stringify(row.body);
    if (room) {
      vis = (room.group ? `群「${room.name}」 ` : '') + room.members.map(who).join('、');
      if (row.kind === 'say') value = line?.line.recalled ? '已撤回' : partText(row.body as Part);
      if (row.kind === 'listen') {
        const listen = row.body as Bodies['listen'];
        if (listen.act === 'track' || listen.act === 'keep') return [];
        if (listen.act === 'pulse') {
          if (!viewer) return [];
          value = '[定时陪听] 已持续一起听中，可按真实听感自然搭话，或写「一起听 姓名｜继续」安静听歌';
        } else {
          value = listen.act === 'invite' && listen.song
            ? `[一起听邀请] ${songLabel(listen.song)}`
            : listen.act === 'accept' ? '同意了一起听'
            : listen.act === 'decline' ? `婉拒了一起听${listen.text ? `：${listen.text}` : ''}`
            : `结束了一起听${listen.durationMin ? `（共 ${listen.durationMin} 分钟）` : ''}`;
        }
      }
    }
    if (post) {
      if (post.removed && row.kind !== 'remove') return [];
      const scope = scopeOf(post.vis);
      vis = post.kind === 'thread' ? `同城·${post.board} 公开` : `${who(post.who)}的朋友圈 ${({ self: '仅自己', all: '好友', only: '仅', not: '排除' })[scope.how]}${scope.names.map(who).join('、')}${row.kind === 'comment' || row.kind === 'like' ? ' 共同好友' : ''}`;
      if (row.kind === 'comment' && !post.comments.some((c) => c.id === row.id)) return [];
      if (row.kind === 'moment' || row.kind === 'thread') value = [post.title, post.text, ...post.parts.map(partText)].filter(Boolean).join(' ');
    }
    if (viewer && (room || post && post.kind !== 'thread')) vis = who(viewer);
    if (viewer && body.alias) value = JSON.stringify({ ...body, who: undefined });
    const title = `通讯 #${row.id}`;
    return [{ id: `mod:chat:${row.id}`, title, text: `#${row.id} ${row.clock}〔知情 ${vis}〕${author} ${row.kind}${ref} ${value}` }];
  });
}

export function search(at: At, query: string): string[] {
  const log = new Log(at.story, at.head);
  const words = query.trim().toLowerCase().split(/\s+/);
  return events(at, fromOrder(at, log), log.phone(), order(at)?.perspective).filter((doc) => words.every((word) => doc.text.toLowerCase().includes(word))).map((doc) => doc.text);
}
export function scene(at: At) {
  const log = new Log(at.story, at.head);
  log.release();
  const docs = events(at, log.entries(), log.phone()).filter((doc) => !at.courier.knows(doc.id, doc.text));
  return { docs, text: docs.length ? '〔通讯〕\n' + docs.map((doc) => doc.text).join('\n') : '' };
}

function recorded(at: At, born: number, out: Entered) {
  const notes = readMemoryInput(out.notes);
  const actor = order(at)?.perspective;
  if (actor) {
    const accessible = new Set(at.story.memory.visible(born, actor).map(m => m.id));
    for (const note of notes.items) {
      if ([...(note.replaces ?? []), ...(note.parts ?? [])].some(id => !accessible.has(id))) throw new Refusal('记忆依据不在当前通讯视角');
      if (actor !== PUBLIC && note.known_by === undefined) note.known_by = [actor];
    }
  }
  const stored = at.story.memory.remember(born, notes.items.map((item) => ({ ...item, src: 'chat' })), { user: at.cast.user });
  if (stored.stored.length || stored.proposals.length) at.story.db.touch();
  const log = new Log(at.story, born);
  at.courier.mark(events(at, out.rows, log.whole(), actor), false);
  at.touch();
  return [...out.refused, ...notes.errors, ...stored.notes];
}

export function land(at: At, given: unknown, turn: number): string[] {
  const log = new Log(at.story, turn);
  const lines = typeof given === 'object' && given ? (given as any).lines ?? given : given;
  const source = Array.isArray(lines) ? lines.join('\n') : String(lines ?? '');
  const out = enter(at, readLines(source), { by: 'writer', pace: 'told', born: turn });
  const errors = recorded(at, turn, out);
  const scene = at.story.turn(turn)!;
  const phone = log.phone();
  // An explicit exchange is definitive. A less clear mention is offered for confirmation.
  for (const sentence of scene.prose.split(/[。！？\n]/)) {
    if (!/好友|互加|扫码|联系方式|加了.{0,10}(?:微信|通讯)/.test(sentence) || /没有|没能|并未|拒绝|不想|别加/.test(sentence)) continue;
    const known = [...new Set([...(scene.scene.present ?? []), ...at.story.memory.mentions(turn, sentence).map((item) => item.name), at.cast.char].filter((s) => s && s !== at.cast.user && sentence.includes(s)).map(phone.named))];
    for (const who of known) {
      if (phone.people.get(who)?.since || phone.people.get(who)?.blocked || phone.offers.includes(who)) continue;
      const confirmed = known.length === 1 && /(?:互加了|加上了|成功添加|已添加|加了.{0,10}(?:好友|微信)|交换了联系方式|通过了.{0,10}好友申请)/.test(sentence) && !/想|准备|打算|如果|能否|要不要/.test(sentence);
      log.add({ kind: confirmed ? 'friend' : 'offer', who, body: {}, src: 'agent' });
    }
  }
  const changed = at.story.memory.visible(turn, PUBLIC).some(m => m.turn === turn && m.kind !== 'arc');
  if (at.settings.life !== 'quiet' && changed) log.add({ kind: 'wake', who: '', body: { reason: '幕间' }, src: 'agent' });
  if (turn === at.story.head && pending(log).length) at.ring();
  return errors.map((line) => '通讯 · ' + line);
}

/** Acknowledgements are per recipient and row. Pre-upgrade watermarks covered the whole phone. */
function pending(log: Log) {
  const entries = log.entries();
  const phone = log.phone();
  const seen = new Set<string>();
  let legacy = 0;
  log.story.db.useBranch(log.head);
  const paused = log.story.db.all(`SELECT t.input,t.perspective FROM tasks t JOIN chain c ON c.id=t.target_branch
    WHERE t.phase='aide:chat' AND t.status='cancelled' AND t.cancelled=1`);
  for (const task of paused) {
    const saved = JSON.parse(task.input).about;
    if (saved) for (const id of (JSON.parse(saved) as Context).ids ?? []) seen.add(`${task.perspective}:${id}`);
  }
  for (const row of entries) if (row.kind === 'tended') {
    if (row.who && row.ref) seen.add(`${row.who}:${row.ref}`);
    else legacy = Math.max(legacy, Number((row.body as { upto: number }).upto));
  }
  const jobs: { row: Entry; viewer: string }[] = [];
  const then = new Phone(name => log.story.memory.called(log.head, name));
  for (const row of entries) {
    const prevListenState = row.kind === 'listen' ? then.rooms.get(row.room)?.listen?.state : undefined;
    then.take(row);
    if (row.id <= legacy) continue;
    if (row.kind === 'wake') {
      if (!seen.has(`${PUBLIC}:${row.id}`)) jobs.push({ row, viewer: PUBLIC });
      continue;
    }
    if (row.src !== 'player' || privateKinds.has(row.kind) || row.kind === 'recall' || row.kind === 'remove') continue;
    if (row.kind === 'listen') {
      const act = (row.body as Bodies['listen']).act;
      const shouldNotify = act === 'invite' || act === 'pulse' || (act === 'end' && prevListenState === 'active');
      if (!shouldNotify) continue;
    }
    const target = (row.body as { to?: unknown }).to;
    const publicBoard = row.kind === 'thread' || phone.posts.get(row.ref)?.kind === 'thread' || phone.comments.get(row.ref)?.post.kind === 'thread';
    const audience = publicBoard ? new Set([PUBLIC]) : new Set([...then.people.keys(), row.who, typeof target === 'string' ? target : '']);
    for (const viewer of audience) {
      if (!viewer || viewer === ME || seen.has(`${viewer}:${row.id}`)) continue;
      if (permitted(phone, then, row, viewer)) jobs.push({ row, viewer });
    }
  }
  // Direct player interactions (DMs, group replies, posts) always take priority over background world wakes.
  return [...jobs.filter((j) => j.row.kind !== 'wake'), ...jobs.filter((j) => j.row.kind === 'wake')];
}

export const recipient = (at: At) => pending(new Log(at.story, at.head))[0]?.viewer;

const plainName = (s: string) => s.toLowerCase().replace(/[\s·・.。\-—_「」“”"']/g, '');

function characterLore(at: At, pov: Perspective, perspective: string): { docs: Doc[]; reads: string[] } {
  const docs: Doc[] = [];
  const reads: string[] = [];
  if (perspective === PUBLIC) return { docs, reads };
  try {
    const records = pov.records(at.pack);
    const { hits } = at.engine.searchLore(at.story, { query: perspective, head: at.head, perspective, whole: true });
    const selected = pov.lore(hits, records);
    const target = plainName(perspective);
    const score = (hit: typeof selected[number]) => {
      let s = 0;
      if (plainName(hit.title).includes(target)) s += 100;
      if (hit.keys.some((k) => plainName(k) === target)) s += 80;
      else if (hit.keys.some((k) => plainName(k).includes(target))) s += 50;
      if (plainName(hit.text).includes(target)) s += 10;
      return s;
    };
    const ranked = selected
      .map((hit) => ({ hit, score: score(hit) }))
      .filter((item) => item.score >= 50)
      .sort((a, b) => b.score - a.score);
    let chars = 0;
    for (const { hit } of ranked) {
      if (docs.length >= 3) break;
      const body = hit.text.trim();
      if (!body) continue;
      const remaining = 2800 - chars;
      if (remaining < 120) break;
      const text = body.length > remaining ? body.slice(0, remaining) + '…' : body;
      docs.push({ id: `doc:mod:chat:lore:${hit.id}`, title: `人物设定 · ${hit.title}`, label: '人设', text });
      const uid = records.get(hit.id)?.uid;
      if (uid !== undefined) reads.push(`lore:${uid}`);
      chars += text.length;
    }
  } catch {
    // Missing or custom lore layouts fall back silently; the agent can still call op "lore".
  }
  return { docs, reads };
}

function selectMemories(at: At, perspective: string, memory: ReturnType<At['story']['memory']['briefing']>): MemoryItem[] {
  const freshOnly = (items: readonly MemoryItem[]) => items.filter((m) => m.src !== 'chat');
  if (perspective === PUBLIC) {
    const merged = new Map<number, MemoryItem>();
    for (const m of freshOnly(memory.pinned).slice(-4)) merged.set(m.id, m);
    for (const m of freshOnly(memory.recent).slice(-4)) merged.set(m.id, m);
    return [...merged.values()];
  }
  const canonical = at.story.memory.called(at.head, perspective);
  const aliases = new Set<string>([plainName(perspective), plainName(canonical)]);
  for (const node of at.story.memory.graph(at.head).nodes) {
    if (plainName(node.name) === plainName(canonical) || node.aliases.some((a) => plainName(a) === plainName(canonical))) {
      aliases.add(plainName(node.name));
      for (const a of node.aliases) aliases.add(plainName(a));
    }
  }
  aliases.delete('');
  const relevant = (m: MemoryItem): boolean => {
    if (!m.who.length) return true;
    if (m.who.some((w) => aliases.has(plainName(at.story.memory.called(at.head, w))) || aliases.has(plainName(w)))) return true;
    const text = plainName(m.text);
    return [...aliases].some((a) => a.length >= 2 && text.includes(a));
  };
  const merged = new Map<number, MemoryItem>();
  for (const m of freshOnly(memory.people.flatMap((p) => p.notes))) merged.set(m.id, m);
  for (const m of freshOnly(memory.pinned).filter(relevant).slice(-4)) merged.set(m.id, m);
  for (const m of freshOnly(memory.recent).filter(relevant).slice(-5)) merged.set(m.id, m);
  return [...merged.values()];
}

export function brief(at: At): Brief | null {
  const log = new Log(at.story, at.head);
  const life = new LifeLedger(at.story, at.head);
  const original = order(at);
  const requested = original && new Set(original.ids);
  const jobs = pending(log).filter(job => !requested || (requested.has(job.row.id) && job.viewer === original?.perspective));
  const perspective = jobs[0]?.viewer;
  if (!perspective) return null;
  const pov = new Perspective(at.story, at.head, perspective);
  const fresh = jobs.filter(j => j.viewer === perspective).map(j => j.row);
  const phone = log.phone();
  const world = fresh.some(row => row.kind === 'wake');
  const talk = fresh.some(row => row.kind !== 'wake');
  const allVisible = visibleRows(at, log, perspective, original?.visible);
  const ids = fresh.map(row => row.id);
  const idSet = new Set(ids);
  const rows = perspective === PUBLIC && allVisible.length > 24
    ? [...new Map([...allVisible.slice(-24), ...allVisible.filter((r) => idSet.has(r.id))].map((r) => [r.id, r])).values()]
    : allVisible;
  const visible = allVisible.map(row => row.id);
  const docs = events(at, rows, phone, perspective).filter(doc => !at.courier.knows(doc.id, doc.text) || idSet.has(Number(doc.id.split(':').at(-1))));
  const roles = [...phone.people.values()].filter(a => a.friend && a.name === perspective).map(a => a.name);
  const scene = pov.scene(at.head);
  const parts: Brief['parts'] = [];
  if (scene) {
    const doc = { id: `turn:${scene.turn}`, title: String(scene.depth), text: JSON.stringify(scene) };
    if (!at.courier.knows(doc.id, doc.text)) parts.push({ text: doc.text, docs: [doc] });
  }
  const context: Doc[] = [];
  // Bind explicit card persona for single-character cards, plus perspective-filtered Lore for any contact.
  if (perspective === at.cast.char) for (const s of at.pack.sections.filter(s => s.role === 'persona')) {
    context.push({ id: 'doc:mod:chat:card:' + s.id, title: s.title, text: s.text });
  }
  const lore = characterLore(at, pov, perspective);
  context.push(...lore.docs);

  const memory = at.story.memory.briefing(at.head, [perspective], perspective);
  const selectedMems = selectMemories(at, perspective, memory);
  for (const m of selectedMems) {
    const doc = { id: 'chat:memory:' + m.id, title: m.kind, text: JSON.stringify({ 已知背景: m.text, 人物: m.who, 范围: m.vis, 知情: m.knowers }) };
    if (!at.courier.knows(doc.id, doc.text)) parts.push({ text: doc.text, docs: [doc] });
  }
  if (memory.relations.length) context.push({ id: 'doc:mod:chat:relations', title: '关系', text: JSON.stringify(memory.relations) });

  const rooms = [...phone.rooms.values()].filter(r => r.group && (perspective === PUBLIC ? r.mine : r.members.includes(perspective)));
  const summary: Record<string, unknown> = {
    玩家: at.cast.user,
    角色: at.cast.char,
    视角: perspective,
    认知: pov.beliefs().map(perceived),
    场景: scene?.scene,
    时间: log.clock(),
    好友: roles,
    群聊: rooms.map(r => [r.id, r.name, r.members.map(s => name(at, s))]),
    活动: world ? (at.settings.life === 'busy' ? '热闹' : '日常') : undefined,
    起因: fresh.filter(r => r.kind === 'wake').map(r => r.body),
    待回应: fresh.filter(row => row.kind !== 'wake').map(row => row.id),
    待送达: events(at, log.coming().filter(row => row.who === perspective), log.whole(), perspective).map(doc => doc.text),
  };

  const deliveredClips: { room: string; path: string }[] = [];
  if (perspective === PUBLIC) {
    const friends = [...phone.people.values()].filter((a) => a.friend && !a.blocked && !a.gone);
    if (friends.length) {
      summary.已有好友 = friends.map((a) => ({ 姓名: a.name, ...(a.nick ? { 网名: a.nick } : {}), ...(a.status ? { 状态: a.status } : {}) }));
    }
    const cutoff = Date.now() - 2 * 60 * 60 * 1000;
    const recentDmPeers = [...phone.rooms.values()]
      .filter((r) => !r.group && r.mine && r.lines.some((l) => l.kind === 'say' && !l.recalled && (l.born === at.head || l.at >= cutoff)))
      .map((r) => r.id);
    if (recentDmPeers.length) summary.近期刚私聊过 = recentDmPeers;
    const lifeOverview = life.overview(friends.map((a) => a.name));
    if (Object.keys(lifeOverview).length) summary.各人近况 = lifeOverview;
  } else {
    const snap = life.snapshot(perspective);
    if (snap.doing || snap.mood || snap.threads.length || snap.cooldowns.length) {
      summary.个人近况 = {
        ...(snap.doing ? { 在做: snap.doing } : {}),
        ...(snap.mood ? { 心情: snap.mood } : {}),
        ...(snap.threads.length ? { 独立小事: snap.threads } : {}),
        ...(snap.cooldowns.length ? { 冷却避重复: snap.cooldowns } : {}),
      };
    }
    const aff = affinitySummary(at, perspective);
    if (aff) summary.好感现况 = aff;
    const pulseRooms = new Set(fresh.filter((r) => r.kind === 'listen' && (r.body as Bodies['listen']).act === 'pulse').map((r) => r.room));
    const listening = [...phone.rooms.values()]
      .filter((r) => (r.id === perspective || (r.group && r.members.includes(perspective))) && r.listen && (r.listen.state === 'invited' || r.listen.state === 'active'))
      .map((r) => {
        const listen = r.listen!;
        const mins = listen.state === 'active' && listen.startedAt ? Math.max(1, Math.round((Date.now() - listen.startedAt) / 60_000)) : 0;
        let audioInfo: unknown;
        if (listen.song.file) {
          const gift = at.story.exchange.get(listen.song.file);
          if (gift?.path) audioInfo = { 路径: gift.path, 说明: '本地真实音频文件，请先用查看文件工具收听再评价，严禁凭歌名编造听感' };
        } else if (listen.song.source) {
          const clip = listenHub.clipFor(at.story.id, r.id, listen.song);
          if (clip) {
            if (!clip.heardAt || Date.now() - clip.heardAt >= 75_000 || pulseRooms.has(r.id)) {
              deliveredClips.push({ room: r.id, path: clip.path });
              audioInfo = { 路径: clip.path, 时长秒: Math.round(clip.seconds), 说明: '从网易云实时采集的真实音频切片，请先用查看文件工具打开收听再自然反应，勿凭歌名瞎猜' };
            } else {
              audioInfo = '同曲目刚听过，无需重复读音频';
            }
          } else {
            audioInfo = '暂无音频样本（可能暂停、静音、刚切歌或未开启真听采样）——严禁凭歌名编造旋律、唱腔或编曲细节';
          }
        }
        return {
          会话: r.group ? `群「${r.name}」` : '私聊',
          状态: listen.state === 'invited' ? '待你同意' : '进行中',
          当前曲目: songLabel(listen.song),
          ...(mins ? { 已一起听: `${mins} 分钟` } : {}),
          ...(listen.history.length > 1 ? { 最近切过: listen.history.slice(-5) } : {}),
          ...(pulseRooms.has(r.id) ? { 触发: '定时陪听（有感而发聊 1~2 句，没必要硬聊就写「一起听 你的名字｜继续」）' } : {}),
          ...(audioInfo ? { 真实音频样本: audioInfo } : {}),
        };
      });
    if (listening.length) summary.一起听 = listening.length === 1 ? listening[0] : listening;
  }

  parts.push({ text: JSON.stringify(summary) });
  for (const doc of docs) parts.push({ text: doc.text, docs: [doc] });
  const files = [...new Set(fresh.flatMap(attached))].map(id => at.story.exchange.get(id)).filter((gift): gift is Gift => Boolean(gift));
  if (files.length) parts.push({ text: at.story.exchange.describe(files, new Set()) });
  const reads = ['beliefs', 'relations', ...lore.reads, ...selectedMems.map(m => `mem:${m.id}`), ...[...new Set([...visible, ...ids])].map(id => `message:${id}`)];
  if (scene) reads.push(`turn:${scene.turn}`);
  return { docs: [deskDoc('chat'), ...contract(at, perspective), ...context], parts, hand: 'op "say", text: string',
    about: JSON.stringify({ ids, visible, perspective, world, talk, ...(deliveredClips.length ? { clips: deliveredClips } : {}) } satisfies Context), perspective, deps: { reads, writes: [] } };
}

export async function tool(at: At, call: ModCall): Promise<Told> {
  const { story, head } = at;
  const log = new Log(story, head);
  if (call.op === 'log') return { text: search(at, call.text ?? '').join('\n') || '没有匹配的通讯记录。' };
  if (call.op === 'file') {
    const gift = call.id && fromOrder(at, log).some((r) => attached(r).includes(call.id!)) ? story.exchange.get(call.id) : null;
    if (!gift) throw new Refusal('这条时间线没有这份通讯附件');
    const picture = story.exchange.picture(gift);
    return { text: story.exchange.describe([gift], new Set(picture ? [gift.id] : [])), images: picture ? [picture] : [] };
  }
  if (call.op === 'state') {
    if (!at.backstage || !at.settings.state) throw new Refusal('通讯修改状态没有开启');
    if (head !== story.head || story.waiting()) throw new Refusal('故事已换幕或取包，状态没有改动');
    return { text: (await at.engine.patchHeld(story, call.text, 'agent', '通讯')).text };
  }
  if (call.op !== 'say') throw new Refusal('通讯操作为 say、log、file 或 state');
  const info = order(at);
  if (at.backstage && !info?.perspective) throw new Refusal('通讯任务缺少视角，需重新领取');
  const written = readLines(call.text ?? '');
  const permittedFiles = new Set(fromOrder(at, log).flatMap(attached));
  if (info) {
    const known = new Set(fromOrder(at, log).map(row => row.id));
    for (const draft of written.drafts) {
      if (draft.ref && !known.has(draft.ref)) throw new Refusal('引用的通讯条目不在当前视角');
      if (info.perspective !== PUBLIC && draft.who && log.phone().named(draft.who) !== info.perspective) throw new Refusal('通讯发言人与任务视角不一致');
    }
  }
  const settled = story.db.tx(() => {
    const files = (call.files ?? []).map((file) => story.exchange.adopt(file, file.from || at.cast.char, 0, 'mod:chat'));
    const out = enter(at, written, { born: head, pace: !info ? 'told' : info.talk ? 'talk' : 'while', by: info ? 'aide' : 'writer', files });
    if (info) {
      for (const gift of files) permittedFiles.add(gift.id);
      if (out.rows.flatMap(attached).some(id => !permittedFiles.has(id))) throw new Refusal('附件不在本次通讯的知情范围');
    }
    const reasons = recorded(at, head, out);
    if (info && !out.refused.length) {
      for (const ref of info.ids) log.add({ kind: 'tended', who: info.perspective, ref, body: { upto: ref, world: info.world }, src: 'agent' });
    }
    return { out, reasons };
  });
  const affinityNotes: string[] = [];
  for (const req of settled.out.affinities) {
    if (info?.perspective === PUBLIC) {
      affinityNotes.push('公共视角不结算心意');
      continue;
    }
    const result = await applyAffinity(at, req);
    if (result.note) affinityNotes.push(result.note);
  }
  if (info?.clips?.length) {
    for (const c of info.clips) listenHub.markHeard(story.id, c.room, c.path);
  }
  listenHub.sync(at);
  return { text: [`已记 ${settled.out.rows.length} 条`, ...affinityNotes, ...settled.reasons].join('\n'), done: Boolean(info && !settled.out.refused.length) };
}
