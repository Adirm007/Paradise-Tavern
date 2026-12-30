import { z } from 'zod';
import type { At } from '../../core/mods';
import { adaptation, changeMode, importHistory } from './adapt';
import { listAffinities } from './affinity';
import { cloud } from './cloud';
import { LifeLedger } from './life';
import { listenHub } from './listen-hub';
import { wallets, transfer } from './wallet';
import { Log } from './log';
import { ME, nameOf, type Bodies, type Kind, type Room, type Song } from './world';
import { fail, keepPart, feed, social } from './social';

type Local = { pin?: boolean; quiet?: boolean; draft?: string; read?: number; wallpaper?: string };
type Prefs = { rooms: Record<string, Local>; fav: number[]; seen: number };
const prefs = (at: At) => at.story.db.pref<Prefs>('chat:local') ?? { rooms: {}, fav: [], seen: 0 };
const number = z.number().int().positive();
const text = z.string().trim().min(1);
const person = text.transform(nameOf).pipe(text);
const room = text;
function inbox(at: At) {
  const log = new Log(at.story, at.head);
  const phone = log.phone(), local = prefs(at);
  const rooms = [...phone.rooms.values()].filter((r) => r.mine).map(({ lines, ...r }) => {
    const flags = Object.hasOwn(local.rooms, r.id) ? local.rooms[r.id]! : {};
    const unread = lines.filter((l) => l.who !== ME && !l.recalled && l.part && l.at > (flags.read ?? 0)).length;
    const songs = lines.flatMap((l) => !l.recalled && l.part?.t === 'song' ? [{ id: l.id, who: l.who, song: l.part }] : []);
    return { ...r, flags, songs, unread, last: lines.at(-1), size: lines.length };
  });
  const asks = phone.asks.filter((a) => a.who === ME || a.to === ME);
  const requests = asks.filter((a) => a.state === 'open' && a.to === ME).length;
  const news = feed(phone, local.seen);
  const unread = rooms.reduce((sum, r) => sum + (r.flags.quiet ? 0 : r.unread), requests + news.count);
  return { log, phone, rooms, local, asks, news, unread };
}
export function status(at: At) {
  listenHub.sync(at);
  const { log, phone, unread } = inbox(at);
  const card = adaptation(at);
  const coming = log.coming().find((row) => row.kind === 'say' && row.who !== ME && phone.rooms.get(row.room)?.mine);
  const listening = [...phone.rooms.values()]
    .filter((r) => r.mine && r.listen && (r.listen.state === 'active' || (r.listen.state === 'invited' && r.listen.host === ME)))
    .map((r) => {
      const listen = r.listen!;
      const av = listenHub.roomView(at, r);
      return {
        room: r.id,
        mode: listen.song.source ?? 'local',
        state: listen.state,
        title: listen.song.text,
        by: listen.song.by,
        startedAt: listen.startedAt,
        tracks: listen.history.length,
        audioState: av.audioState,
        playing: av.playing,
        clipSeconds: av.clipSeconds,
        position: av.position,
        duration: av.duration,
      };
    });
  return { app: phone.app || '通讯', unread, mark: log.mark() + ':' + at.story.db.pref('mods:rev') + ':' + card.mode, omitPanels: card.panels, mode: card.mode, typed: coming && coming.at - Date.now() < 6500 ? coming.room : '', holding: at.holding, listening, staffed: at.staffed };
}
function snapshot(at: At) {
  const { phone, rooms, local, asks, news, log } = inbox(at);
  const art = at.engine.art.index(at.pack).list;
  const nodes = at.story.memory.graph(at.head).nodes.filter((n) => n.kind === '人物' || n.kind === 'person').map((n) => n.name);
  const titleLike = !at.cast.char || at.cast.char.length > 14 || /[！!？?～~：《》「」『』【】\n]/.test(at.cast.char);
  const contacts = new Set([...(titleLike && nodes.length ? [] : [at.cast.char]), ...phone.offers, ...nodes, ...at.story.turn(at.head)?.scene.present ?? []]);
  const names = [...contacts].filter((n) => n && n !== at.cast.user && !phone.people.get(n)?.friend);
  const fav = local.fav.flatMap((id) => {
    const found = phone.lines.get(id);
    return found?.room.mine && !found.line.recalled ? [found.line] : [];
  });
  const shown = new Set([ME, ...rooms.flatMap((r) => r.members), ...asks.flatMap((a) => [a.who, a.to]), ...news.people]);
  const people = [...phone.people.values()].filter((a) => a.friend || a.blocked || shown.has(a.name));
  const contactNames = [...new Set([...people.map((a) => a.name), ...names])];
  const affinities = listAffinities(at, contactNames);
  const life = new LifeLedger(at.story, at.head).overview(people.map((a) => a.name));
  return {
    wallets: wallets(at), affinities, life, domains: at.engine.origins(at.pack.manifest.id).resourceDomains,
    people, asks, names, rooms, fav, card: adaptation(at), clock: log.clock(), posts: news.posts, updates: news.count,
    stickers: art.filter((a) => a.use === 'sticker').map(({ src, name, who }) => ({ src, name, who })),
    sounds: art.filter((a) => a.use === 'sound').map(({ src, name }) => ({ src, name })),
  };
}
export type Snapshot = ReturnType<typeof snapshot>;

export function panel(at: At, op: string, input: unknown) {
  const { story, head } = at;
  if (op === 'cloud') return cloud(input);
  if (op === 'transfer') return transfer(at, input);
  if (op === 'open') return snapshot(at);
  const log = new Log(story, head);
  const phone = log.phone();
  const local = prefs(at);
  const save = () => story.db.setPref('chat:local', local);
  function active(id: string): Room {
    const found = phone.rooms.get(id);
    if (!found?.mine) return fail('不在这个会话里');
    return found;
  }
  if (op === 'lines') {
    const { id, before, count, query } = z.object({ id: room, before: number.optional(), count: number, query: z.string().optional() }).parse(input);
    const all = active(id).lines;
    const lines = query ? all.filter((l) => !l.recalled && (l.note + l.who + JSON.stringify(l.part)).toLowerCase().includes(query.toLowerCase())) : all;
    const end = before ? lines.findIndex((l) => l.id === before) : lines.length;
    const start = Math.max(0, end - count);
    return { lines: lines.slice(start, end), more: start > 0 };
  }
  if (op === 'file') {
    const gift = story.exchange.get(number.parse(input)) ?? fail('附件不存在');
    if (gift.token !== 'mod:chat' && (!gift.turn || !story.db.chain(head).includes(gift.turn))) fail('找不到附件');
    return { ...gift, path: '' };
  }
  let ring = false, immediate = false, ringDelay: number | null = null;
  let primeRoom = '', endRoom = '';
  const delaySec = Number(at.settings.delay ?? 8);
  const delayMs = Math.round(Math.max(0, Math.min(60, Number.isFinite(delaySec) ? delaySec : 8)) * 1000);
  const clock = log.clock();
  const put = <K extends Kind>(kind: K, body: Bodies[K], who = ME, id = '', ref = 0, vis = '') => {
    if (!['label', 'block', 'part', 'profile', 'app'].includes(kind)) ring = true;
    return log.add({ kind, who, room: id, ref, body, vis, clock, src: 'player' }).id;
  };
  const checkContact = (id: string) => {
    if (id.startsWith('#')) active(id);
    else {
      const account = phone.people.get(id);
      if (!account?.friend || account.blocked || account.gone) fail('对方不在可联系的好友里');
    }
  };
  if (op === 'flush') {
    if (at.holding) { at.ring(0); at.touch(); }
    return null;
  }
  const result = story.db.tx(() => {
    switch (op) {
      case 'adapt': changeMode(at, z.string().parse(input)); break;
      case 'import': return importHistory(at, input);
      case 'local': {
        const { id, typing, ...patch } = z.object({ id: room, pin: z.boolean().optional(), quiet: z.boolean().optional(), draft: z.string().optional(), wallpaper: z.string().optional(), read: z.number().optional(), typing: z.boolean().optional() }).parse(input);
        local.rooms = { ...local.rooms, [id]: { ...(Object.hasOwn(local.rooms, id) ? local.rooms[id] : {}), ...patch } };
        if (typing && delayMs > 0) at.hold(delayMs);
        save(); break;
      }
      case 'fav': {
        const id = number.parse(input);
        if (!phone.lines.get(id)?.room.mine) fail('这条消息不在你的聊天中');
        local.fav = local.fav.includes(id) ? local.fav.filter((n) => n !== id) : [id, ...local.fav];
        save(); break;
      }
      case 'ask': {
        const { to, note } = z.object({ to: person, note: z.string() }).parse(input);
        if (to === at.cast.user || phone.people.get(to)?.friend) fail('已经在通讯录里');
        put('ask', { to, text: note }); break;
      }
      case 'accept': case 'decline': {
        const ask = phone.asks.find((a) => a.id === number.parse(input) && a.state === 'open' && a.to === ME) ?? fail('这条申请已处理');
        if (op === 'accept') put('friend', {}, ask.who); else put('decline', {}, ME, '', ask.id);
        break;
      }
      case 'add': {
        for (const who of z.array(person).parse(input)) {
          if (who === at.cast.user) fail('不能把自己加为好友');
          put('friend', { how: '已认识' }, phone.named(who));
        }
        ring = false; break;
      }
      case 'label': put('label', z.object({ to: person, name: z.string(), tags: z.array(text), star: z.boolean() }).parse(input)); break;
      case 'block': put('block', z.object({ to: person, on: z.boolean() }).parse(input)); break;
      case 'delete': put('part', { to: person.parse(input) }); break;
      case 'profile': {
        const profile = z.object({ nick: z.string(), sign: z.string(), status: z.string(), area: z.string(), cover: z.number().optional() }).parse(input);
        if (profile.cover) keepPart(at, { t: 'picture', file: profile.cover });
        put('profile', profile); break;
      }
      case 'group': {
        const { name, members } = z.object({ name: text, members: z.array(person).nonempty() }).parse(input);
        return '#' + put('group', { name, members: [...new Set([ME, ...members])], owner: ME });
      }
      case 'join': case 'leave': case 'room': case 'nick': {
        const { id, to, value } = z.object({ id: room, to: text.optional(), value: z.string().optional() }).parse(input);
        const target = active(id);
        if (!target.group) fail('这不是一个群');
        if (op === 'join') put('join', { by: ME }, person.parse(to), id);
        if (op === 'leave') {
          if (to && to !== ME && target.owner !== ME) fail('只有群主能移出成员');
          put('leave', { by: ME }, to || ME, id);
        }
        if (op === 'nick') put('nick', { nick: value ?? '' }, ME, id);
        if (op === 'room') put('room', z.object({ name: text.optional(), notice: z.string().optional() }).parse(input), ME, id);
        break;
      }
      case 'queue':
      case 'send': {
        if (op === 'queue') {
          const { id, song } = z.object({ id: room, song: z.unknown() }).parse(input);
          input = { id, parts: [song] };
        }
        const { id, parts, quote, immediate: fast } = z.object({ id: room, parts: z.array(z.unknown()).nonempty(), quote: number.optional(), immediate: z.boolean().optional() }).parse(input);
        checkContact(id);
        if (quote && phone.lines.get(quote)?.room.id !== id) fail('只能引用同一会话的消息');
        let sent = 0;
        parts.forEach((value, i) => {
          const part = keepPart(at, value);
          if (part.t === 'money') fail('请在转账页选择余额字段');
          if (op === 'queue' && part.t !== 'song') fail('请选择音乐');
          sent = put('say', part, ME, id, i ? 0 : quote);
        });
        if (fast) immediate = true;
        if (phone.rooms.get(id)?.listen?.state === 'active' && phone.rooms.get(id)?.listen?.song.source) primeRoom = id;
        if (op === 'queue') return sent;
        break;
      }
      case 'listen.invite': {
        const { id, song } = z.object({ id: room, song: z.unknown() }).parse(input);
        checkContact(id);
        const part = keepPart(at, song);
        if (part.t !== 'song') fail('请选择音乐或播客');
        const sent = put('listen', { act: 'invite', song: part as Song }, ME, id);
        if ((part as Song).source) primeRoom = id;
        return sent;
      }
      case 'listen.track': {
        const { id, song } = z.object({ id: room, song: z.unknown() }).parse(input);
        checkContact(id);
        const target = phone.rooms.get(id);
        if (!target?.listen || (target.listen.state !== 'active' && !(target.listen.state === 'invited' && target.listen.host === ME))) return null;
        const part = keepPart(at, song);
        if (part.t !== 'song') fail('请选择音乐或播客');
        const nextSong = part as Song;
        const cur = target.listen.song;
        if (cur.text === nextSong.text && cur.by === nextSong.by && cur.source === nextSong.source && cur.episode === nextSong.episode && cur.file === nextSong.file && cur.url === nextSong.url) return null;
        log.add({ kind: 'listen', who: ME, room: id, ref: target.listen.id, body: { act: 'track', song: nextSong }, vis: '', clock, src: 'player' });
        if (nextSong.source) primeRoom = id;
        ring = false;
        break;
      }
      case 'listen.end': {
        const { id } = z.object({ id: room }).parse(input);
        checkContact(id);
        const target = phone.rooms.get(id);
        if (!target?.listen || (target.listen.state !== 'invited' && target.listen.state !== 'active')) return null;
        const wasActive = target.listen.state === 'active';
        const durationMin = wasActive && target.listen.startedAt ? Math.max(1, Math.round((Date.now() - target.listen.startedAt) / 60_000)) : 0;
        const tracks = target.listen.history.length;
        log.add({ kind: 'listen', who: ME, room: id, ref: target.listen.id, body: { act: 'end', ...(durationMin ? { durationMin } : {}) }, vis: '', clock, src: 'player' });
        endRoom = id;
        if (wasActive) {
          ring = true;
          ringDelay = Math.min(delayMs, 2500);
        } else {
          ring = false;
        }
        return { cancelled: !wasActive, durationMin, tracks };
      }
      case 'pat': {
        const { id, to } = z.object({ id: room, to: text }).parse(input);
        if (!active(id).members.includes(to)) fail('这位不在会话里');
        put('pat', { to }, ME, id); break;
      }
      case 'recall': case 'vote': {
        const { id, picks } = z.object({ id: number, picks: z.array(z.number().int().nonnegative()).optional() }).parse(input);
        const found = phone.lines.get(id) ?? fail('没有这条消息');
        if (!found.room.mine || found.line.recalled) fail('这条消息已失效');
        if (op === 'recall') {
          if (found.line.part?.t === 'money') fail('转账记录不能撤回');
          if (found.line.who !== ME) fail('只能撤回自己的消息');
          put('recall', {}, ME, '', id);
        } else {
          const part = found.line.part;
          if (part?.t !== 'poll' || !picks?.length || !picks.every((n) => n < part.options.length)) return fail('没有这个选项');
          put('vote', { picks }, ME, '', id);
        }
        break;
      }
      case 'seen': local.seen = Date.now(); save(); break;
      case 'refresh': put('wake', { reason: text.parse(input) }); immediate = true; break;
      default: social(at, phone, op, input, put);
    }
    return null;
  });
  if (endRoom) listenHub.stopRoom(at, endRoom);
  else if (primeRoom) listenHub.primeClip(at, primeRoom, 0);
  else listenHub.sync(at);
  at.touch();
  if (ring) at.ring(immediate ? 0 : (ringDelay ?? delayMs));
  return result;
}
