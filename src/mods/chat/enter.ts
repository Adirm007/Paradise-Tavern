/** Makes rows of what an agent has written down: finds out who and which group is meant, holds everybody to what they may do, and sets the pace at which it comes out. */
import type { Gift } from '../../core/exchange';
import type { At } from '../../core/mods';
import type { AffinityRequest } from './affinity';
import { clockText, readHour } from './clock';
import { LifeLedger } from './life';
import type { Draft, Written } from './lines';
import { wallets } from './wallet';
import { Log } from './log';
import { canSee, gist, inRoom, isGroup, ME, nameOf, pairOf, readPart, scopeText, type Account, type Bodies, type Entry, type Kind, type Part, type Phone, type Post, type Room } from './world';

/** The one who writes the story also writes what the player does in it; whoever plays the others never does. */
export type By = 'writer' | 'aide';
/** `told`: part of a scene, all there at once. `talk`: people answering. `while`: what went on in the meantime, seen as it comes in. `past`: what has been there all along. */
export type Pace = 'told' | 'talk' | 'while' | 'past';
export interface Entered { rows: Entry[]; /** Lines for the story's memory. */ notes: string[]; /** Affinity pulses or milestones to settle after the log transaction. */ affinities: AffinityRequest[]; /** Why something was left out, for whoever wrote it. */ refused: string[] }

/** What goes on in the meantime has come in after this many milliseconds, however much it is. */
const MEANWHILE = 240_000;

/** How long somebody is busy with it. */
function effort({ kind, body }: Draft, pace: Pace, moved: boolean): number {
  const said = kind === 'say' ? gist(readPart(body)).length : String((body as { text?: string }).text ?? '').length;
  if (pace === 'talk') return kind === 'say' ? 600 + Math.min(5400, (body as Part).t === 'text' ? said * 120 : 1400) + (moved ? 900 : 0) : kind === 'read' ? 900 : kind === 'like' ? 700 : kind === 'recall' ? 2200 : kind === 'moment' || kind === 'thread' ? 6000 : kind === 'comment' ? 2500 : 300;
  return kind === 'say' ? (moved ? 8000 : 1200) + Math.min(4000, said * 70) : kind === 'like' ? 1500 : kind === 'moment' || kind === 'thread' ? 11_000 : kind === 'comment' ? 5000 : 400;
}
const placeOf = (draft: Draft): string => (draft.kind === 'say' ? draft.room || draft.who : draft.kind);

const same = (one: string, other: string): boolean => { const plain = (text: string) => text.toLowerCase().replace(/[\s·・.。\-—_「」“”"']/g, ''); return plain(one) === plain(other); };
const PLAYER = /^(?:我|你|玩家|主角|主人公|user)$/i;

export function enter(at: At, { drafts, unread }: Written, how: { by: By; pace: Pace; born: number; files?: Gift[]; now?: number }): Entered {
  const { by, pace, born, files = [], now = Date.now() } = how;
  const { story, cast } = at;
  const log = new Log(story, born);
  const life = new LifeLedger(story, born);
  const phone: Phone = log.whole();
  const out: Entered = { rows: [], notes: [], affinities: [], refused: unread.map((line) => `没看懂：${line}`) };
  const waits = pace === 'talk' || pace === 'while' ? drafts.map((draft, index) => effort(draft, pace, index > 0 && placeOf(drafts[index - 1]!) !== placeOf(draft))) : [];
  const haste = pace === 'while' ? Math.min(1, MEANWHILE / Math.max(1, waits.reduce((sum, item) => sum + item, 0))) : 1;
  const base = pace === 'past' ? { minute: null } : log.hour(now);
  let { minute } = base;
  let due = now;
  let clock = minute === null ? '' : clockText(minute);
  /** What a remark or a like without a number belongs to. */
  let above = 0;
  const self = story.memory.called(born, cast.user);

  // -- Whom and what is meant -----------------------------------------------------------------

  const who = (raw: string): string => {
    const name = nameOf(raw);
    if (!name) return '';
    if (PLAYER.test(name) || same(name, cast.user) || phone.named(name) === self) return ME;
    const known = phone.people.get(phone.named(name));
    if (known) return known.name;
    // The phone shows another name than the story does.
    for (const account of phone.people.values()) if ((account.remark && same(account.remark, name)) || (account.nick && same(account.nick, name))) return account.name;
    return phone.named(name);
  };
  const group = (raw: string): Room | null => { const name = raw.trim(); if (/^#\d+$/.test(name)) return phone.rooms.get(name) ?? null; return [...phone.rooms.values()].filter((room) => room.group && same(room.name, name)).at(-1) ?? null; };
  const friend = (name: string): Account | undefined => { const account = phone.people.get(name); return account?.friend ? account : undefined; };
  const put = <K extends Kind>(kind: K, from: string, body: Bodies[K], more: { room?: string; ref?: number; vis?: string } = {}): Entry => {
    const entry = log.add({ kind, who: from, body, src: 'agent', clock, at: Math.round(due), ...more } as Parameters<Log['add']>[0]) as Entry;
    phone.take(entry);
    out.rows.push(entry);
    return entry;
  };
  /** A thing that goes by its name: handed in just now, or handed over some time before. */
  const held = (part: Part): Part => {
    if ((part.t !== 'picture' && part.t !== 'file' && part.t !== 'song') || part.file) return part;
    const gift = files.find((item) => item.name === part.text || item.name.replace(/\.[a-z0-9]+$/i, '') === part.text) ?? story.exchange.named(part.text);
    if (!gift || gift.kind === 'link') return part;
    if (!files.includes(gift) && !(gift.turn && story.db.chain(born).includes(gift.turn)) && ![...phone.lines.values()].some(({ line }) => line.part && 'file' in line.part && line.part.file === gift.id)) return part;
    if (part.t === 'song') return gift.kind === 'audio' ? { ...part, file: gift.id } : part;
    return { t: gift.kind === 'image' ? 'picture' : 'file', text: gift.name, file: gift.id };
  };
  const partsOf = (value: unknown): Part[] => (Array.isArray(value) ? value : []).flatMap((item) => { const part = readPart(item); return part ? [held(part)] : []; });
  const post = (ref: number): Post | null => phone.posts.get(ref || above) ?? phone.comments.get(ref)?.post ?? null;

  /** Makes sure the player can hear from somebody. Answers with what is in the way. */
  const reach = (name: string): string => {
    const account = phone.people.get(name);
    if (account?.blocked) return `${name}被${cast.user}拉黑了，发不过去`;
    if (account?.friend) { if (account.gone) put('friend', name, {}); return ''; }
    // Once taken off the list one has to ask; somebody never heard of before simply is there now.
    if (account?.since) return `${cast.user}已经把${name}删了，先用「申请 ${name}」`;
    put('friend', name, {});
    return '';
  };

  const DO: Partial<Record<Draft['kind'], (draft: Draft, from: string) => string | void>> = {
    note: ({ body }) => { out.notes.push(String(body.text)); },
    withdraw: ({ ref }) => { log.withdraw([ref], now); },
    app: ({ body }) => { if (body.name !== phone.app) put('app', '', { name: String(body.name) }); },
    friend: ({ body }, from) => { if (from === ME) return '好友那一行写对方的名字'; const account = phone.people.get(from); if (account?.blocked) return `${from}被${cast.user}拉黑了`; if (!account?.friend || account.gone) put('friend', from, body.how ? { how: String(body.how) } : {}); },
    label: ({ body }, from) => { if (from !== ME && phone.people.get(from)?.remark !== body.name) put('label', ME, { to: from, name: String(body.name) }); },
    ask: ({ body }, from) => { if (from === ME) return `${cast.user}要加谁，由玩家自己来`; if (friend(from) && !friend(from)!.gone) return; if (phone.people.get(from)?.blocked) return `${from}被${cast.user}拉黑了，申请送不到`; put('ask', from, { to: ME, text: String(body.text ?? ''), how: String(body.how ?? '') }); },
    accept: (_draft, from) => { if (from === ME) return '通过那一行写对方的名字'; if (by === 'aide' && !phone.asks.some((ask) => ask.state === 'open' && ask.who === ME && ask.to === from)) return friend(from) ? undefined : `${cast.user}没有向${from}发过申请`; put('friend', from, {}); },
    decline: ({ body }, from) => { const ask = phone.asks.filter((item) => item.state === 'open' && (item.to === from || (by === 'writer' && item.who === from))).at(-1); if (!ask) return `没有等着${from}答复的申请`; put('decline', ask.to, { text: String(body.text ?? '') }, { ref: ask.id }); },
    part: ({ room }, from) => { const to = room ? who(room) : ME; if (from === to) return '删谁没写明白'; put('part', from, { to }); },
    block: ({ body, room }, from) => { const to = room ? who(room) : ME; if (from === to) return '拉黑谁没写明白'; put('block', from, { to, on: Boolean(body.on) }); },
    say: (draft, from) => {
      if (!from) return '没写是谁说的';
      const part = readPart(draft.body);
      if (!part) return '没有内容';
      if (part.t === 'money' && (!wallets(at).length || from === ME || draft.room && !draft.room.startsWith('→'))) return '转账需要卡内余额和好友私聊';
      let room = '';
      if (draft.room.startsWith('→')) {
        const to = who(draft.room.slice(1));
        if (!to || to === from) return '发给谁没写明白';
        room = pairOf(from, to);
        if (from === ME || to === ME) { const barred = from === ME ? (friend(to) ? '' : `${to}不在${cast.user}的好友里`) : reach(from); if (barred) return barred; }
      } else if (draft.room) {
        const known = group(draft.room) ?? (put('group', '', { name: nameOf(draft.room) || '群聊', members: [ME, from] }), group(nameOf(draft.room) || '群聊'))!;
        if (from === ME && !known.mine) return `${cast.user}不在「${known.name}」里`;
        room = known.id;
      } else if (from === ME) return `${cast.user}发给谁没写明白`;
      else {
        if (part.t === 'article' && !phone.people.get(from)?.official) put('profile', from, { official: true });
        const barred = reach(from);
        if (barred) return barred;
        room = from;
      }
      const lines = phone.rooms.get(room)?.lines ?? [];
      // Whoever answers has seen what is there.
      if (from !== ME && !isGroup(room) && !room.includes('&')) { const last = lines.filter((line) => line.who === ME).at(-1); if (last && (phone.rooms.get(room)!.read[from] ?? 0) < last.id) put('read', from, {}, { room, ref: last.id }); }
      put('say', from, held(part), { room, ref: phone.lines.get(draft.ref)?.room.id === room ? draft.ref : 0 });
    },
    recall: ({ ref }, from) => { const found = phone.lines.get(ref); if (!found) return `没有 #${ref}`; if (from && found.line.who !== from) return `#${ref} 不是${from}说的`; if (found.line.who === ME && by === 'aide') return `不替${cast.user}做事`; put('recall', found.line.who, {}, { ref }); },
    read: ({ room, ref }, from) => { if (from === ME) return; const place = room ? group(room) : phone.rooms.get(from); const last = place?.lines.filter((line) => line.who !== from).at(-1); if (place && last && (place.read[from] ?? 0) < (ref || last.id)) put('read', from, {}, { room: place.id, ref: ref || last.id }); },
    later: ({ room, body }, from) => { if (from === ME || !from) return '没写是谁'; const place = room ? group(room) : phone.rooms.get(from); if (!place) return '没有这个对话'; put('later', from, { why: String(body.why ?? '') }, { room: place.id }); },
    pat: ({ room, body }, from) => { const to = body.to ? who(String(body.to)) : ME; const place = room ? group(room) : phone.rooms.get(from === ME ? to : from); if (!place) return '没有这个对话'; put('pat', from, { to }, { room: place.id }); },
    listen: ({ room, body }, from) => {
      if (!from) return '没写是谁';
      const place = room ? group(room) : phone.rooms.get(from);
      if (!place) return '没有这个对话';
      const act = String(body.act ?? '') as Bodies['listen']['act'];
      if (!['accept', 'decline', 'end', 'keep'].includes(act)) return '一起听操作只能是同意、婉拒、继续或结束';
      if (act === 'keep') {
        if (place.listen?.state !== 'active') return '当前没有进行中的一起听';
        put('listen', from, { act: 'keep' }, { room: place.id });
        if (body.text) put('say', from, { t: 'text', text: String(body.text) }, { room: place.id });
        return;
      }
      if (!place.listen || (act !== 'end' && place.listen.state !== 'invited' && !(act === 'accept' && place.group && place.listen.state === 'active'))) {
        return '当前没有等待回应的一起听邀请';
      }
      if (from !== ME && !place.group && !place.id.includes('&')) {
        const last = place.lines.filter((line) => line.who === ME).at(-1);
        if (last && (place.read[from] ?? 0) < last.id) put('read', from, {}, { room: place.id, ref: last.id });
      }
      const note = body.text ? String(body.text) : '';
      if (act === 'accept' || act === 'end') {
        put('listen', from, { act }, { room: place.id });
        if (note) put('say', from, { t: 'text', text: note }, { room: place.id });
      } else {
        put('listen', from, { act, ...(note ? { text: note } : {}) }, { room: place.id });
      }
    },
    group: ({ body }, from) => {
      const name = nameOf(String(body.name));
      if (!name) return '群没有名字';
      const without = (body.without as string[] | undefined ?? []).map(who);
      const members = [...new Set([...(without.includes(ME) ? [] : [ME]), ...(body.members as string[]).map(who)])].filter((item) => item && !without.includes(item));
      const known = group(name);
      if (known) { for (const item of members) if (!inRoom(known, item)) put('join', item, {}, { room: known.id }); return; }
      put('group', from === ME && by === 'aide' ? '' : from, { name, members, ...(body.owner ? { owner: who(String(body.owner)) } : {}), ...(body.notice ? { notice: String(body.notice) } : {}) });
    },
    join: ({ room, body }, from) => { const place = group(room); if (!place) return `没有「${room}」这个群`; if (!inRoom(place, from)) put('join', from, body.by ? { by: who(String(body.by)) } : {}, { room: place.id }); },
    leave: ({ room, body }, from) => { const place = group(room); if (!place) return `没有「${room}」这个群`; const put_out = body.by ? (String(body.by) === '群主' ? place.owner || from : who(String(body.by))) : ''; if (inRoom(place, from)) put('leave', from, put_out ? { by: put_out } : {}, { room: place.id }); },
    room: ({ room, body }, from) => { const place = group(room); if (!place) return `没有「${room}」这个群`; put('room', from || place.owner, { ...(body.name ? { name: nameOf(String(body.name)) } : {}), ...(body.notice !== undefined ? { notice: String(body.notice) } : {}) }, { room: place.id }); },
    nick: ({ room, body }, from) => { const place = group(room); if (!place) return `没有「${room}」这个群`; put('nick', from, { nick: String(body.nick) }, { room: place.id }); },
    moment: ({ body, scope }, from) => {
      if (!from) return '没写是谁发的';
      const names = scope?.names.map(who).filter((name) => name && name !== from) ?? [];
      above = put('moment', from, { text: String(body.text ?? ''), parts: partsOf(body.parts) }, { vis: scope ? scopeText({ how: scope.how, names: [...new Set(names)] }) : '' }).id;
    },
    thread: ({ room, body }, from) => { above = put('thread', from, { text: String(body.text ?? ''), title: String(body.title), parts: partsOf(body.parts), ...(body.alias || !from ? { alias: String(body.alias ?? '匿名') } : {}) }, { room: nameOf(room) || '广场' }).id; },
    comment: ({ ref, room, body }, from) => {
      const target = post(ref);
      if (!target || target.removed) return ref ? `没有 #${ref} 这条动态或帖子` : '不知道评论的是哪一条，写上 #编号，或者紧跟在那条动态后面';
      const alias = target.kind === 'thread' && (body.alias || !from) ? String(body.alias ?? '匿名') : '';
      if (!from && !alias) return '没写是谁说的';
      if (!canSee(phone, from, target)) return `${from === ME ? cast.user : from}看不到 #${target.id} 这条动态`;
      const to = room ? who(room) : '';
      const answered = phone.comments.get(ref)?.comment.id ?? (to ? target.comments.filter((item) => item.who === to).at(-1)?.id ?? 0 : 0);
      put('comment', from, { text: String(body.text ?? ''), ...(answered ? { to: answered } : {}), ...(alias ? { alias } : {}), ...(body.sticker ? { sticker: String(body.sticker) } : {}) }, { ref: target.id });
    },
    like: ({ ref, body }, from) => {
      const target = post(ref);
      if (!target || target.removed) return ref ? `没有 #${ref} 这条动态或帖子` : '不知道赞的是哪一条';
      if (!from) return;
      if (!canSee(phone, from, target)) return `${from === ME ? cast.user : from}看不到 #${target.id} 这条动态`;
      const comment = phone.comments.get(ref)?.comment;
      if ((comment ?? target).likes.includes(from) !== Boolean(body.on)) put('like', from, { on: Boolean(body.on) }, { ref: comment?.id ?? target.id });
    },
    remove: ({ ref }, from) => { const target = phone.posts.get(ref) ?? phone.comments.get(ref)?.comment; if (!target) return `没有 #${ref}`; if (from && target.who !== from) return `#${ref} 不是${from}发的`; if (target.who === ME && by === 'aide') return `不替${cast.user}做事`; put('remove', target.who, {}, { ref }); },
    profile: ({ body }, from) => {
      if (!from) return;
      const patch = body as Bodies['profile'];
      const cur = phone.people.get(from);
      const changed = !cur || Object.entries(patch).some(([k, v]) => (cur as unknown as Record<string, unknown>)[k] !== v);
      if (changed) put('profile', from, patch);
    },
    life: ({ body }, from) => {
      if (!from || from === ME) return '近况那一行写角色的名字';
      const atTime = Math.round(due);
      if (typeof body.doing === 'string' && body.doing) life.add({ who: from, kind: 'doing', text: body.doing, clock, at: atTime, born });
      if (typeof body.mood === 'string' && body.mood) life.add({ who: from, kind: 'mood', text: body.mood, clock, at: atTime, born });
      for (const item of Array.isArray(body.threads) ? body.threads : []) if (typeof item === 'string' && item) life.add({ who: from, kind: 'thread', text: item, clock, at: atTime, born });
      for (const item of Array.isArray(body.cooldowns) ? body.cooldowns : []) if (typeof item === 'string' && item) life.add({ who: from, kind: 'cooldown', text: item, clock, at: atTime, born });
    },
    affinity: ({ body }, from) => {
      if (!from || from === ME) return '心意那一行写角色的名字';
      const units = Number(body.units ?? 0);
      if (!Number.isFinite(units) || units === 0) return;
      out.affinities.push({
        who: from,
        kind: body.mode === 'milestone' ? 'milestone' : 'pulse',
        units: Math.round(units),
        reason: String(body.reason ?? ''),
        clock,
      });
    },
    vote: ({ ref, body }, from) => { const part = phone.lines.get(ref)?.line.part; if (part?.t !== 'poll') return `#${ref} 不是投票`; const picks = (body.choices as string[]).map((choice) => part.options.findIndex((option) => same(option, choice))).filter((index) => index >= 0); if (!picks.length) return `投票里没有「${(body.choices as string[]).join('、')}」`; put('vote', from, { picks }, { ref }); },
    take: ({ ref, body }, from) => { const found = ref ? phone.lines.get(ref) : [...phone.lines.values()].filter(({ line, room }) => line.part?.t === 'money' && line.who !== from && inRoom(room, from) && !line.taken.length).at(-1); if (found?.line.part?.t !== 'money') return '没有可领的'; if (!inRoom(found.room, from) || from === ME || from === found.line.who) return '领取人不对'; if (!found.line.taken.length) put('take', from, body.back ? { back: true } : {}, { ref: found.line.id }); },
  };

  drafts.forEach((draft, index) => {
    due += (waits[index] ?? 0) * haste;
    if (draft.clock) {
      const { minute: said } = readHour(draft.clock);
      const today = !/\s/.test(draft.clock);
      // Nobody answers before they were asked.
      const early = today && pace === 'talk' && minute !== null && said !== null && said !== minute && (minute - said + 1440) % 1440 < 180;
      if (today && said !== null && !early) minute = said;
      clock = today ? (minute === null ? draft.clock : clockText(minute)) : draft.clock;
    } else if (draft.after !== null && minute !== null) { minute = (minute + draft.after) % 1440; clock = clockText(minute); }
    const from = who(draft.who);
    const act = DO[draft.kind];
    const barred = by === 'aide' && from === ME && draft.kind !== 'withdraw' && draft.kind !== 'note' && draft.kind !== 'app' && !(draft.kind === 'group') ? `不替${cast.user}做事` : act?.(draft, from);
    if (barred) out.refused.push(`${barred}：${draft.line}`);
  });
  return out;
}
