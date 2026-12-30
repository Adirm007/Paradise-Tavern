/**
 * The phone everybody in a story carries. Whatever happens on it is one row that is never changed; what the phone shows is folded out of the rows of the present branch.
 * Both the server and the panel know these shapes, so nothing here reaches for a database or a page.
 */

/** The player, wherever a name would stand. No name can look like this. */
export const ME = '@';

/** What one bubble holds. */
export type Part =
  | { t: 'text'; text: string }
  /** Looked up by its word when it is shown; `src` when the player picked one very picture. */
  | { t: 'sticker'; text: string; src?: string }
  /** A picture: the thing itself when there is one, otherwise what is to be seen in it. */
  | { t: 'picture'; text: string; file?: number }
  | { t: 'file'; text: string; file?: number }
  | { t: 'voice'; text: string; secs: number }
  /** A page. One of this world's own has no address, only what it says. */
  | { t: 'link'; text: string; url: string }
  | { t: 'place'; text: string }
  | { t: 'money'; text: string; sum: string; way: 'packet' | 'transfer' }
  | { t: 'person'; text: string }
  /** source marks a desktop player record. Local, linked and card audio can be episodes too. */
  | { t: 'song'; text: string; by: string; source?: 'music' | 'podcast'; episode?: true; url?: string; file?: number }
  /** An invitation to start a continuous listen-together session in this chat. */
  | { t: 'listen'; text: string; by: string; source?: 'music' | 'podcast'; episode?: true; url?: string; file?: number }
  | { t: 'poll'; text: string; options: string[] }
  /** From an account many people follow: a headline and what is under it. */
  | { t: 'article'; text: string; body: string }
  /** Something posted elsewhere, or several lines of another chat, passed on. */
  | { t: 'share'; text: string; of: number }
  | { t: 'bundle'; text: string; lines: { who: string; text: string }[] }
  | { t: 'call'; text: string; way: 'voice' | 'video'; secs: number; end: 'done' | 'missed' | 'declined' };
export type PartKind = Part['t'];
export type Song = Extract<Part, { t: 'song' }>;
export type ListenPart = Extract<Part, { t: 'listen' }>;
export const isPodcast = (song: Pick<Song, 'source' | 'episode'>) => song.source === 'podcast' || !!song.episode;
export const songLabel = (song: Pick<Song, 'text' | 'by' | 'source' | 'episode'>) =>
  (isPodcast(song) ? '播客 · ' : '') + song.text + (song.by ? ' · ' + song.by : '');

/** Everything that can happen, and what a row of that kind says besides who, where and about which other row. */
export interface Bodies {
  /** `who` and the player have each other on their lists. */
  friend: { how?: string };
  /** `who` would like to have `to` on the list. */
  ask: { to: string; text?: string; how?: string };
  decline: { text?: string };
  /** `who` takes `to` off the list, or will not hear from them. */
  part: { to: string };
  block: { to: string; on: boolean };
  /** How the player has filed somebody. */
  label: { to: string; name?: string; tags?: string[]; star?: boolean };
  profile: { nick?: string; sign?: string; status?: string; area?: string; cover?: number; official?: boolean };
  group: { name: string; members: string[]; owner?: string; notice?: string };
  join: { by?: string }; leave: { by?: string };
  room: { name?: string; notice?: string; owner?: string }; nick: { nick: string };
  say: Part;
  recall: Record<string, never>;
  /** `who` has seen everything up to `ref`. */
  read: Record<string, never>;
  /** `who` means to answer, only not now. */
  later: { why: string };
  pat: { to: string };
  vote: { picks: number[] }; take: { back?: boolean };
  /** Continuous listen-together lifecycle: invite, accept/decline, silent track update, companion pulse/keep, end. */
  listen: { act: 'invite' | 'accept' | 'decline' | 'track' | 'end' | 'pulse' | 'keep'; song?: Song; text?: string; durationMin?: number };
  moment: { text: string; parts: Part[] };
  thread: { text: string; parts: Part[]; title: string; /** Shown instead of the name; who it really is stays between the story and its writer. */ alias?: string };
  comment: { text: string; to?: number; alias?: string; sticker?: string };
  like: { on: boolean };
  remove: Record<string, never>;
  /** Whoever plays the others has seen to everything the player did up to `upto`; `world` when they were also left to themselves for a while. */
  wake: { reason: string };
  tended: { upto: number; world: boolean };
  /** The story sounds as if `who` had been added. */
  offer: Record<string, never>;
  /** What the thing is called in this world, where it is no phone at all. */
  app: { name: string };
}
export type Kind = keyof Bodies;
export type Source = 'agent' | 'player' | 'import';
/** `clock` is the hour of the story it happened at, `at` the moment it came out here, or will. */
export interface Entry<K extends Kind = Kind> { id: number; kind: K; who: string; room: string; ref: number; body: Bodies[K]; vis: string; src: Source; clock: string; at: number; born: number; depth: number }
type AnyEntry = { [K in Kind]: Entry<K> }[Kind];

export interface Account {
  name: string; nick: string; sign: string; status: string; area: string; cover: number; official: boolean;
  friend: boolean; how: string; /** The row that made them friends. */ since: number;
  /** What the player calls them. */ remark: string; tags: string[]; star: boolean; blocked: boolean;
  /** They took the player off their own list, or will not hear from the player. */ gone: boolean;
}
export interface Ask { id: number; who: string; to: string; text: string; how: string; clock: string; born: number; state: 'open' | 'done' | 'declined' }
/** Continuous listen-together session in one chat room. Track switches update `song` & `history` silently without posting new bubbles. */
export interface ListenSession {
  id: number;
  state: 'invited' | 'active' | 'declined' | 'ended';
  host: string;
  joined: string[];
  song: Song;
  history: string[];
  note: string;
  startedAt: number;
  at: number;
}
/** One thing in a room: a bubble, or a line in the middle that says what happened. */
export interface Line { id: number; kind: 'say' | 'pat' | 'join' | 'leave' | 'room' | 'group' | 'listen'; who: string; part: Part | null; note: string; quote: number; clock: string; at: number; born: number; depth: number; src: Source; recalled: boolean; votes: Record<string, number[]>; taken: { who: string; back: boolean }[] }
export interface Room { /** A name for a chat with that person, `#12` for a group, `甲&乙` for two others among themselves. */ id: string; group: boolean; name: string; notice: string; owner: string; members: string[]; nicks: Record<string, string>; /** The player is in it. */ mine: boolean; lines: Line[]; read: Record<string, number>; owed: { who: string; why: string; id: number; born: number }[]; listen: ListenSession | null }
export interface Comment { id: number; who: string; alias: string; text: string; sticker: string; to: number; clock: string; at: number; born: number; likes: string[]; src: Source }
export interface Post { id: number; kind: 'moment' | 'thread'; who: string; alias: string; board: string; title: string; text: string; parts: Part[]; vis: string; clock: string; at: number; born: number; depth: number; src: Source; likes: string[]; comments: Comment[]; removed: boolean }
export interface World {
  readonly people: Map<string, Account>; readonly rooms: Map<string, Room>; readonly posts: Map<number, Post>; readonly asks: Ask[]; readonly offers: string[];
  /** What it is called in this world; empty for a plain phone. */ readonly app: string;
  /** Up to which row somebody has seen to the player. */ readonly tended: number;
  /** When people were last left to themselves for a while; nothing before the first time. */ readonly lived: { born: number; depth: number; clock: string; at: number } | null;
}

// -- Names ----------------------------------------------------------------------------------------

/** What a name may not hold is what the phone's own marks are made of. */
export const nameOf = (text: string): string => text.replace(/[#@＠&|｜\n\r\t]/g, ' ').replace(/^[\s「『“"'‘《【[（(]+|[\s」』”"'’》】\]）):：，,。]+$/g, '').replace(/\s+/g, ' ').trim();
export const isGroup = (room: string): boolean => room.startsWith('#');
export const pairOf = (one: string, other: string): string => (one === ME ? other : other === ME ? one : [one, other].sort().join('&'));

// -- Who may see what -----------------------------------------------------------------------------

/** Nothing said means all friends. */
export interface Scope { how: 'all' | 'only' | 'not' | 'self'; names: string[] }
export function scopeOf(vis: string): Scope { const [how, names = ''] = vis.split(':'); return how === 'only' || how === 'not' ? { how, names: names.split('、').filter(Boolean) } : { how: how === 'self' ? 'self' : 'all', names: [] }; }
export const scopeText = ({ how, names }: Scope): string => (how === 'all' ? '' : how === 'self' ? 'self' : names.length ? `${how}:${names.join('、')}` : how === 'only' ? 'self' : '');

const isFriend = (world: World, name: string): boolean => { const account = world.people.get(name); return Boolean(account?.friend && !account.blocked && !account.gone); };
/** Whether these two have each other on their lists. Only the player's list is written down; that two others know each other is for the story to say. */
export const linked = (world: World, one: string, other: string): boolean => one === other || (one === ME ? isFriend(world, other) : other === ME ? isFriend(world, one) : true);

/** A board is open to everybody. A moment is for friends, and only for those it was meant for. */
export function canSee(world: World, viewer: string, post: Post): boolean {
  if (post.removed) return false;
  if (post.kind === 'thread' || post.who === viewer) return true;
  const { how, names } = scopeOf(post.vis);
  return how !== 'self' && (how === 'all' || names.includes(viewer) === (how === 'only')) && linked(world, viewer, post.who);
}
/** What is said under a moment is for the one whose moment it is, the one who said it, the one it answers, and whoever is friends with the one who said it. */
export function canHear(world: World, viewer: string, post: Post, comment: Comment): boolean {
  if (!canSee(world, viewer, post)) return false;
  if (post.kind === 'thread' || viewer === post.who || viewer === comment.who) return true;
  return post.comments.some((item) => item.id === comment.to && item.who === viewer) || linked(world, viewer, comment.who);
}
export const canSeeLike = (world: World, viewer: string, post: Post, name: string): boolean => post.kind === 'thread' || viewer === post.who || viewer === name || linked(world, viewer, name);
/** Whoever is in it reads it. */
export const inRoom = (room: Room, name: string): boolean => room.members.includes(name);

// -- Folding --------------------------------------------------------------------------------------

const blank = (name: string): Account => ({ name, nick: '', sign: '', status: '', area: '', cover: 0, official: false, friend: false, how: '', since: 0, remark: '', tags: [], star: false, blocked: false, gone: false });
/** What a room shows of a row that is not a bubble. The player reads 「你」. */
const you = (name: string): string => (name === ME ? '你' : name);

/** What the rows come to, taken in the order they came out. `same` names a person the way the story does by now: a stranger may have turned out to be somebody known. */
export class Phone implements World {
  readonly people: World['people'] = new Map(); readonly rooms: World['rooms'] = new Map(); readonly posts: World['posts'] = new Map();
  readonly asks: Ask[] = [];
  readonly likes = new Map<string, { id: number; who: string; at: number }>();
  app = ''; tended = 0; lived: World['lived'] = null; count = 0; last = 0;
  private readonly hints: string[] = [];
  readonly lines = new Map<number, { room: Room; line: Line }>();
  readonly comments = new Map<number, { post: Post; comment: Comment }>();
  constructor(private readonly same: (name: string) => string = (name) => name) {}

  /** Those who seem to have been added and are on no list yet. */
  get offers(): string[] { return this.hints.filter((name) => !this.people.get(name)?.friend && !this.asks.some((ask) => ask.state === 'open' && ask.who === name)); }

  named = (name: string): string => (name === ME || !name ? name : this.same(name));
  private person(name: string): Account { let account = this.people.get(name); if (!account) this.people.set(name, account = blank(name)); return account; }
  /** The room a row speaks of. A chat between two begins with whatever is said in it first. */
  room(raw: string): Room | null {
    if (isGroup(raw)) return this.rooms.get(raw) ?? null;
    const id = raw.includes('&') ? pairOf(...(raw.split('&', 2).map(this.named) as [string, string])) : this.named(raw);
    const known = this.rooms.get(id);
    if (known || !id) return known ?? null;
    const others = id.includes('&') ? id.split('&') : [id];
    for (const name of others) this.person(name);
    const room: Room = { id, group: false, name: id, notice: '', owner: '', members: others.length > 1 ? others : [ME, id], nicks: {}, mine: others.length < 2, lines: [], read: {}, owed: [], listen: null };
    this.rooms.set(id, room);
    return room;
  }
  private line(room: Room, entry: AnyEntry, kind: Line['kind'], part: Part | null, note = ''): void {
    const made: Line = { id: entry.id, kind, who: this.named(entry.who), part, note, quote: kind === 'say' ? entry.ref : 0, clock: entry.clock, at: entry.at, born: entry.born, depth: entry.depth, src: entry.src, recalled: false, votes: {}, taken: [] };
    room.lines.push(made);
    this.lines.set(entry.id, { room, line: made });
  }
  private settle(one: string, other: string, state: Ask['state']): void { for (const ask of this.asks) if (ask.state === 'open' && ((ask.who === one && ask.to === other) || (ask.who === other && ask.to === one))) ask.state = state; }

  take(row: Entry): this {
    const entry = row as AnyEntry;
    const { named } = this;
    const who = named(entry.who);
    this.count += 1;
    this.last = Math.max(this.last, entry.id);
    switch (entry.kind) {
      case 'app': this.app = entry.body.name; break;
      case 'friend': { const account = this.person(who); if (!account.friend) Object.assign(account, { friend: true, since: entry.id }); if (entry.body.how) account.how = entry.body.how; account.gone = false; this.settle(who, ME, 'done'); break; }
      case 'ask': { const to = named(entry.body.to); this.person(who === ME ? to : who); this.settle(who, to, 'declined'); this.asks.push({ id: entry.id, who, to, text: entry.body.text ?? '', how: entry.body.how ?? '', clock: entry.clock, born: entry.born, state: 'open' }); break; }
      case 'decline': { const ask = this.asks.find((item) => item.id === entry.ref); if (ask?.state === 'open') ask.state = 'declined'; break; }
      case 'part': { const to = named(entry.body.to); if (who === ME) this.person(to).friend = false; else if (to === ME) this.person(who).gone = true; break; }
      case 'block': { const to = named(entry.body.to); if (who === ME) this.person(to).blocked = entry.body.on; else if (to === ME) this.person(who).gone = entry.body.on; break; }
      case 'label': { const account = this.person(named(entry.body.to)); const { name, tags, star } = entry.body; if (name !== undefined) account.remark = name; if (tags) account.tags = tags; if (star !== undefined) account.star = star; break; }
      case 'profile': Object.assign(this.person(who), entry.body); break;
      case 'group': {
        const members = [...new Set([who, ...entry.body.members.map(named)])].filter(Boolean);
        for (const name of members) if (name !== ME) this.person(name);
        const room: Room = { id: `#${entry.id}`, group: true, name: entry.body.name, notice: entry.body.notice ?? '', owner: named(entry.body.owner ?? '') || who, members, nicks: {}, mine: members.includes(ME), lines: [], read: {}, owed: [], listen: null };
        this.rooms.set(room.id, room);
        this.line(room, entry, 'group', null, who ? `${you(who)}建立了群聊` : '群聊已建立');
        break;
      }
      case 'join': case 'leave': {
        const room = this.room(entry.room);
        if (!room?.group || (entry.kind === 'join') === room.members.includes(who)) break;
        const by = named(entry.body.by ?? '');
        if (entry.kind === 'join') { room.members.push(who); if (who !== ME) this.person(who); } else room.members = room.members.filter((name) => name !== who);
        room.mine = room.members.includes(ME);
        this.line(room, entry, entry.kind, null, entry.kind === 'join' ? (by && by !== who ? `${you(by)}邀请${you(who)}加入了群聊` : `${you(who)}加入了群聊`) : by && by !== who ? `${you(who)}被${you(by)}移出了群聊` : `${you(who)}退出了群聊`);
        break;
      }
      case 'room': {
        const room = this.room(entry.room);
        if (!room?.group) break;
        const { name, notice, owner } = entry.body;
        if (name) { room.name = name; this.line(room, entry, 'room', null, `${you(who) || '群主'}把群名改成了「${name}」`); }
        if (notice !== undefined) { room.notice = notice; if (notice) this.line(room, entry, 'room', null, `${you(who) || '群主'}更新了群公告：${notice}`); }
        if (owner) { room.owner = named(owner); this.line(room, entry, 'room', null, `${you(room.owner)}成了新群主`); }
        break;
      }
      case 'nick': { const room = this.room(entry.room); if (room) room.nicks[who] = entry.body.nick; break; }
      case 'say': {
        const room = this.room(entry.room);
        if (!room) break;
        // Not everybody in a group is ever listed; whoever speaks there is in it.
        if (room.group && !room.members.includes(who)) { room.members.push(who); if (who !== ME) this.person(who); }
        room.owed = room.owed.filter((item) => item.who !== who);
        this.line(room, entry, 'say', entry.body);
        break;
      }
      case 'pat': { const room = this.room(entry.room); const to = named(entry.body.to); if (room) this.line(room, entry, 'pat', null, `${you(who)}拍了拍${to === who ? '自己' : you(to)}`); break; }
      case 'recall': { const found = this.lines.get(entry.ref); if (found?.line.who === who) found.line.recalled = true; break; }
      case 'read': { const room = this.room(entry.room); if (room) room.read[who] = Math.max(room.read[who] ?? 0, entry.ref); break; }
      case 'later': { const room = this.room(entry.room); if (room) room.owed = [...room.owed.filter((item) => item.who !== who), { who, why: entry.body.why, id: entry.id, born: entry.born }]; break; }
      case 'vote': { const found = this.lines.get(entry.ref); if (found?.line.part?.t === 'poll') found.line.votes[who] = entry.body.picks; break; }
      case 'take': { const found = this.lines.get(entry.ref); if (found?.line.part?.t === 'money' && !found.line.taken.some((item) => item.who === who)) found.line.taken.push({ who, back: Boolean(entry.body.back) }); break; }
      case 'listen': {
        const room = this.room(entry.room);
        if (!room) break;
        const { act, song, text, durationMin } = entry.body;
        if (act === 'invite' && song) {
          const invitePart: ListenPart = { ...song, t: 'listen' };
          room.listen = { id: entry.id, state: 'invited', host: who, joined: who ? [who] : [], song, history: [songLabel(song)], note: '', startedAt: 0, at: entry.at };
          this.line(room, entry, 'say', invitePart);
        } else if (act === 'accept' && room.listen && (room.listen.state === 'invited' || room.listen.state === 'active')) {
          const wasInvited = room.listen.state === 'invited';
          if (who && !room.listen.joined.includes(who)) room.listen.joined.push(who);
          room.listen.state = 'active';
          if (!room.listen.startedAt) room.listen.startedAt = entry.at;
          room.listen.at = entry.at;
          if (wasInvited) this.line(room, entry, 'listen', null, `${you(who)}接受了邀请，正在一起听${text ? `：「${text}」` : ''}`);
          else if (room.group) this.line(room, entry, 'listen', null, `${you(who)}加入了一起听${text ? `：「${text}」` : ''}`);
        } else if (act === 'decline' && room.listen && room.listen.state === 'invited') {
          room.listen.state = 'declined';
          room.listen.note = text ?? '';
          room.listen.at = entry.at;
          this.line(room, entry, 'listen', null, `${you(who)}婉拒了一起听${text ? `：${text}` : ''}`);
        } else if (act === 'track' && song && room.listen && (room.listen.state === 'active' || room.listen.state === 'invited')) {
          // Silent update: never adds a chat bubble or system notice when switching songs.
          room.listen.song = song;
          room.listen.at = entry.at;
          const label = songLabel(song);
          if (label && room.listen.history.at(-1) !== label) {
            room.listen.history = [...room.listen.history.filter((h) => h !== label), label].slice(-12);
          }
        } else if (act === 'pulse' || act === 'keep') {
          // Internal periodic companion check-in / silent acknowledgement: never renders in chat history.
        } else if (act === 'end' && room.listen && (room.listen.state === 'invited' || room.listen.state === 'active')) {
          const wasInvited = room.listen.state === 'invited';
          const count = room.listen.history.length;
          const mins = !wasInvited ? (durationMin ?? (room.listen.startedAt ? Math.max(1, Math.round((entry.at - room.listen.startedAt) / 60_000)) : 0)) : 0;
          const stats = [mins ? `共 ${mins} 分钟` : '', count > 1 ? `听了 ${count} 首` : ''].filter(Boolean).join('，');
          room.listen.state = 'ended';
          room.listen.note = text ?? '';
          room.listen.at = entry.at;
          this.line(room, entry, 'listen', null, wasInvited
            ? `${you(who)}取消了一起听邀请`
            : `${you(who)}结束了一起听${stats ? `（${stats}）` : ''}${text ? `：「${text}」` : ''}`);
        }
        break;
      }
      case 'moment': case 'thread': {
        const thread = entry.kind === 'thread' ? entry.body as Bodies['thread'] : null;
        if (who && who !== ME && !thread?.alias) this.person(who);
        this.posts.set(entry.id, { id: entry.id, kind: entry.kind, who, alias: thread?.alias ?? '', board: thread ? entry.room : '', title: thread?.title ?? '', text: entry.body.text, parts: entry.body.parts, vis: thread ? '' : rescope(entry.vis, named), clock: entry.clock, at: entry.at, born: entry.born, depth: entry.depth, src: entry.src, likes: [], comments: [], removed: false });
        break;
      }
      case 'comment': {
        const post = this.posts.get(entry.ref);
        if (!post) break;
        const comment: Comment = { id: entry.id, who, alias: entry.body.alias ?? '', text: entry.body.text, sticker: entry.body.sticker ?? '', to: entry.body.to ?? 0, clock: entry.clock, at: entry.at, born: entry.born, likes: [], src: entry.src };
        if (who !== ME && who && !comment.alias) this.person(who);
        post.comments.push(comment);
        this.comments.set(entry.id, { post, comment });
        break;
      }
      case 'like': {
        const target = this.posts.get(entry.ref) ?? this.comments.get(entry.ref)?.comment;
        const key = entry.ref + ':' + who;
        if (entry.body.on) this.likes.set(key, { id: entry.ref, who, at: entry.at }); else this.likes.delete(key);
        if (target) target.likes = entry.body.on ? [...new Set([...target.likes, who])] : target.likes.filter((name) => name !== who);
        break;
      }
      case 'remove': {
        const post = this.posts.get(entry.ref);
        if (post && post.who === who) post.removed = true;
        const found = this.comments.get(entry.ref);
        // Whoever owns a moment may clear what others left under it.
        if (found && (found.comment.who === who || (found.post.kind === 'moment' && found.post.who === who))) found.post.comments = found.post.comments.filter((item) => item !== found.comment);
        break;
      }
      case 'tended': { this.tended = Math.max(this.tended, entry.body.upto); if (entry.body.world) this.lived = { born: entry.born, depth: entry.depth, clock: entry.clock, at: entry.at }; break; }
      case 'offer': if (!this.hints.includes(who)) this.hints.push(who); break;
    }
    return this;
  }
}
export const fold = (entries: readonly Entry[], same?: (name: string) => string): Phone => { const phone = new Phone(same); for (const entry of entries) phone.take(entry); return phone; };
const rescope = (vis: string, named: (name: string) => string): string => { const { how, names } = scopeOf(vis); return scopeText({ how, names: [...new Set(names.map(named))] }); };

/** The name a phone shows: what its owner calls them, what they call themselves, their name. */
export const shownAs = (world: World, name: string): string => (name === ME ? '我' : world.people.get(name)?.remark || name);

// -- Reading rows ---------------------------------------------------------------------------------

const isDict = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const words = (value: unknown): string => (typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '').replace(/\r\n?/g, '\n').trim();
const whole = (value: unknown, most = Number.MAX_SAFE_INTEGER): number => { const number = Math.floor(Number(value)); return Number.isFinite(number) && number > 0 ? Math.min(number, most) : 0; };
const file = (value: unknown): { file?: number } => { const id = whole(value); return id ? { file: id } : {}; };
const web = (value: unknown): string => { const url = words(value); try { const { protocol } = new URL(url); return protocol === 'http:' || protocol === 'https:' ? url : ''; } catch { return ''; } };

/** A bubble from anywhere, or nothing when it says nothing that can be shown. */
export function readPart(value: unknown): Part | null {
  if (typeof value === 'string') { const text = words(value); return text ? { t: 'text', text } : null; }
  if (!isDict(value)) return null;
  const text = words(value.text);
  switch (value.t) {
    case 'text': return text ? { t: 'text', text } : null;
    case 'sticker': { const src = words(value.src); return text || src ? { t: 'sticker', text: text, ...(src ? { src } : {}) } : null; }
    case 'picture': case 'file': { const held = file(value.file); return text || held.file ? { t: value.t, text: text, ...held } : null; }
    case 'voice': return text ? { t: 'voice', text, secs: whole(value.secs) || Math.max(1, Math.round(text.length / 4)) } : null;
    case 'link': { const url = web(value.url); return url || (text && !words(value.url)) ? { t: 'link', text: text, url } : null; }
    case 'place': case 'person': return text ? { t: value.t, text: text } : null;
    case 'money': { const sum = words(value.sum); return sum ? { t: 'money', sum, text: text, way: value.way === 'transfer' ? 'transfer' : 'packet' } : null; }
    case 'song': case 'listen': {
      if (!text) return null;
      const base = { t: value.t as 'song' | 'listen', text, by: words(value.by) };
      if (value.source === 'music' || value.source === 'podcast') return { ...base, source: value.source };
      const url = web(value.url);
      return { ...base, ...(value.episode === true ? { episode: true } : {}), ...(url ? { url } : {}), ...file(value.file) };
    }
    case 'poll': { const options = [...new Set((Array.isArray(value.options) ? value.options : []).map((item) => words(item)).filter(Boolean))]; return text && options.length > 1 ? { t: 'poll', text: text, options } : null; }
    case 'article': return text ? { t: 'article', text: text, body: words(value.body) } : null;
    case 'share': { const of = whole(value.of); return of ? { t: 'share', of, text: text } : null; }
    case 'bundle': { const lines = (Array.isArray(value.lines) ? value.lines : []).filter(isDict).map((item) => ({ who: words(item.who), text: words(item.text) })).filter((item) => item.text); return lines.length ? { t: 'bundle', text: text, lines } : null; }
    case 'call': return { t: 'call', text: text, way: value.way === 'video' ? 'video' : 'voice', secs: whole(value.secs), end: value.end === 'missed' || value.end === 'declined' ? value.end : 'done' };
    default: return null;
  }
}

/** What stands for a bubble where there is only room for a line: a list of chats, a quotation, a notice. */
export function gist(part: Part | null): string {
  if (!part) return '';
  switch (part.t) {
    case 'text': return part.text.replace(/\s+/g, ' ');
    case 'sticker': return `[${part.text || '表情'}]`;
    case 'picture': return part.text && !part.file ? `[图片] ${part.text}` : '[图片]';
    case 'file': return `[文件] ${part.text}`; case 'voice': return `[语音] ${part.text}`; case 'link': return `[链接] ${part.text || part.url}`; case 'place': return `[位置] ${part.text}`; case 'person': return `[名片] ${part.text}`;
    case 'money': return part.way === 'packet' ? `[红包] ${part.text || '恭喜发财'}` : `[转账] ${part.sum}`;
    case 'song': return (isPodcast(part) ? '[播客] ' : '[音乐] ') + part.text + (part.by ? ' · ' + part.by : '');
    case 'listen': return '[一起听邀请] ' + songLabel(part);
    case 'poll': return `[投票] ${part.text}`; case 'article': return part.text; case 'share': return `[分享] ${part.text}`; case 'bundle': return `[聊天记录] ${part.text}`;
    case 'call': return part.way === 'video' ? '[视频通话]' : '[语音通话]';
  }
}
