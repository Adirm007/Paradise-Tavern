/**
 * How an agent writes down what happens on the phone: one line for each thing, `做了什么 谁 ｜ 内容`. Names and groups are taken as they are spoken;
 * whoever enters the lines finds out whom they mean. A line nobody can read is told by name and hurts no other.
 */
import { clockText } from './clock';
import type { Bodies, Kind, Part, Scope } from './world';

/** One thing somebody did, as it was written. `ref` 0 stands for whatever was posted just above. */
export interface Draft {
  kind: Kind | 'accept' | 'withdraw' | 'note' | 'life' | 'affinity';
  /** Empty for a stranger who did not give a name. */
  who: string;
  /** The group, the board, or the other of two who write each other. */
  room: string; ref: number; body: Partial<Bodies[Kind]> & Record<string, unknown>; scope: Scope | null;
  /** The hour of the story, or how many minutes after the line before. */
  clock: string; after: number | null; line: string;
}
export interface Written { drafts: Draft[]; unread: string[] }

const BAR = /\s*[｜|]\s*/;
const NAMES = /\s*[、，,;；]\s*|\s+(?:和|与)\s+/;
const spoken = (text: string): string => text.replace(/^[「『“"'‘]+|[」』”"'’]+$/g, '').trim();
const namesIn = (text: string): string[] => [...new Set(text.split(NAMES).map(spoken).filter(Boolean))];
const EVERYBODY: Scope = { how: 'all', names: [] };

/** Who may see a moment, when that is what the words say. */
export function readScope(text: string): Scope | null {
  const said = text.replace(/^(?:可见范围?|范围|可见性|权限)\s*[:：]?\s*/, '').trim();
  if (/^(?:仅|只有?)?(?:自己|私密|本人)(?:可见|可看|看)?$/.test(said)) return { how: 'self', names: [] };
  if (/^(?:公开|所有(?:人|好友)|全部好友)(?:可见)?$/.test(said)) return EVERYBODY;
  const only = /^(?:仅限?|只给|只让|只有)\s*(.+?)\s*(?:可见|可看|能看|看得?见?)?$/.exec(said);
  if (only) return { how: 'only', names: namesIn(only[1]!) };
  const not = /^(?:不给|不让|除了|屏蔽|避开)\s*(.+?)\s*(?:可见|可看|能看|看得?见?|之外|以外)?$/.exec(said);
  return not ? { how: 'not', names: namesIn(not[1]!) } : null;
}

const NUMBER = /(\d+(?:\.\d+)?|[一二两三四五六七八九十]+)/;
const digits = (text: string): number => { const plain = Number(text); if (Number.isFinite(plain)) return plain; const map = '零一二三四五六七八九'; const [tens, ones] = text.includes('十') ? text.split('十') : ['', text]; const one = (part: string) => (part === '两' ? 2 : Math.max(0, map.indexOf(part))); return (text.includes('十') ? (tens ? one(tens) : 1) * 10 : 0) + (ones ? one(ones) : 0); };
const URL_AT = /https?:\/\/[^\s｜|]+/i;
function audioPart(text: string, episode = false): Part | null {
  const url = URL_AT.exec(text)?.[0];
  const [title = '', ...credits] = spoken(url ? text.replace(url, ' ') : text).split(/\s+[-–—/]\s+|\s*——\s*/);
  if (!title.trim()) return null;
  return { t: 'song', text: title.replace(/^《|》$/g, '').trim(), by: credits.join(' - ').trim(), ...(episode ? { episode: true } : {}), ...(url ? { url } : {}) };
}

/** What a word in front of a bubble makes of it. The word stands apart: 「图 海边」 is a picture, 「图什么」 is something said. */
const PARTS: readonly [RegExp, (rest: string) => Part | null][] = [
  [/^(?:表情包?|贴纸|贴图|动图)$/, (text) => ({ t: 'sticker', text: spoken(text) })],
  [/^(?:图|图片|照片|配图|自拍|截图)$/, (text) => ({ t: 'picture', text: spoken(text) })],
  [/^(?:文件|附件|视频|录像|录音|音频)$/, (text) => ({ t: 'file', text: spoken(text) })],
  [/^(?:语音|语音消息)$/, (text) => { const found = new RegExp(`^[（(]?\\s*${NUMBER.source}\\s*(?:秒|s|"|″)\\s*[)）]?\\s*[:：]?\\s*`, 'i').exec(text); const said = spoken(found ? text.slice(found[0].length) : text); return said ? { t: 'voice', text: said, secs: found ? Math.max(1, Math.round(digits(found[1]!))) : Math.max(1, Math.min(60, Math.round(said.length / 4))) } : null; }],
  [/^(?:链接|网页|网址)$/, (text) => { const url = URL_AT.exec(text)?.[0]; return { t: 'link', url: url ?? '', text: spoken(text.replace(url ?? '', ' ').replace(/\s+/g, ' ').trim()) }; }],
  [/^(?:位置|定位|地点|地址)$/, (text) => ({ t: 'place', text: spoken(text) })],
  [/^(?:红包|转账|转帐|收款)$/, () => null],
  [/^(?:名片|推荐名片)$/, (text) => ({ t: 'person', text: spoken(text) })],
  [/^(?:歌|歌曲|音乐|分享歌曲|分享音乐)$/, audioPart],
  [/^(?:播客|分享播客)$/, (text) => audioPart(text, true)],
  [/^(?:投票|发起投票)$/, (text) => { const [title = '', rest = ''] = text.split(/\s*[:：]\s*/, 2); const options = rest.split(/\s*[/／、;；]\s*/).map(spoken).filter(Boolean); return title && options.length > 1 ? { t: 'poll', text: title.trim(), options } : null; }],
];
const LEAD = /^\[?([\u4e00-\u9fff]{1,5})(?:\s*[:：]\s*|\s+)([\s\S]+?)\]?$/;

export function partOf(segment: string): Part | null {
  const text = segment.trim();
  if (!text) return null;
  const lead = LEAD.exec(text);
  if (lead) {
    const [, word = '', rest = ''] = lead;
    const kind = PARTS.find(([find]) => find.test(word));
    if (kind && /红包|转账|转帐|收款/.test(word)) {
      // A coin nobody has heard of stands right behind its number: 「20灵石 恭喜」.
      const sum = /^(?:¥|￥|\$)?\s*(\d+(?:[.,]\d+)?)(?:\s*(元|块钱?|円|日元|美元|金币|银两|两|文)|([A-Za-z\u4e00-\u9fff]{1,3})(?=\s|$))?\s*/.exec(rest);
      const coin = sum?.[2] ?? sum?.[3];
      if (sum) return { t: 'money', sum: `${sum[1]}${coin ? ` ${coin}` : ''}`, text: spoken(rest.slice(sum[0].length)), way: word === '红包' ? 'packet' : 'transfer' };
    } else if (kind) { const made = kind[1](rest.trim()); if (made && (made.text || made.t === 'link')) return made; }
  }
  // 「[捂脸]」 alone is what a sticker is called in many a chat.
  const alone = /^(?:\[|【)([^[\]【】\n]{1,12})(?:\]|】)$/.exec(text);
  if (alone) return { t: 'sticker', text: alone[1]!.replace(/^(?:表情包?|贴图)\s*[:：]?\s*/, '').trim() || alone[1]! };
  const bare = /^https?:\/\/\S+$/i.exec(text);
  return bare ? { t: 'link', url: text, text: '' } : { t: 'text', text: spoken(text) || text };
}
const partsOf = (segments: string[]): Part[] => segments.flatMap((item) => partOf(item) ?? []);

// -- The things one can do ------------------------------------------------------------------------

/** The part of a line before its first bar, taken to pieces. */
interface Head { who: string; to: string; room: string; ref: number; rest: string }
function readHead(text: string): Head {
  let rest = text.trim();
  const take = (find: RegExp): string => { const match = find.exec(rest); if (!match) return ''; rest = `${rest.slice(0, match.index)} ${rest.slice(match.index + match[0].length)}`.trim(); return match[1]!.trim(); };
  const ref = Number(take(/(?:\s*(?:回复?|引用))?\s*[#＃]\s*(\d+)/) || 0);
  const room = spoken(take(/[@＠]\s*(.+)$/));
  const to = spoken(take(/\s*(?:→|->|=>|⇒|➜)\s*(.+)$/) || take(/\s+(?:回复?|对|给|发给)\s*(.+)$/)).replace(/\s+(?:回复?|引用)$/, '').trim();
  rest = spoken(rest.replace(/\s+(?:回复?|引用)$/, '').trim());
  return { who: rest, to, room, ref, rest };
}

type Make = (head: Head, segments: string[]) => Omit<Partial<Draft>, 'kind'> & { kind: Draft['kind'] } | (Omit<Partial<Draft>, 'kind'> & { kind: Draft['kind'] })[] | null;
const field = (segments: string[], find: RegExp): { value: string | undefined; rest: string[] } => { const rest: string[] = []; let value: string | undefined; for (const item of segments) { const match = value === undefined ? find.exec(item) : null; if (match) value = spoken(match[1] ?? ''); else rest.push(item); } return { value, rest }; };

const say: Make = ({ who, to, room, ref }, segments) => {
  const quoted = field(segments, /^引用\s*[#＃]?\s*(\d+)$/);
  const parts = partsOf(quoted.rest);
  const quote = ref || Number(quoted.value ?? 0);
  return parts.length ? parts.map((body, index) => ({ kind: 'say', who, room: room || (to ? `→${to}` : ''), ref: index ? 0 : quote, body: { ...body } })) : null;
};
const VERBS: readonly [string, Make][] = [
  ['好友|加好友|添加好友|加为好友|新好友', ({ who }, segments) => { const remark = field(segments, /^备注(?:名)?\s*[:：]?\s*(.+)$/); const how = field(remark.rest, /^(?:来源|通过|方式)\s*[:：]?\s*(.+)$/); return who ? [{ kind: 'friend', who, body: { how: how.value ?? how.rest[0] ?? '' } }, ...(remark.value ? [{ kind: 'label' as const, who, body: { name: remark.value } }] : [])] : null; }],
  ['申请|好友申请|申请好友|请求加好友', ({ who }, segments) => { const how = field(segments, /^来源\s*[:：]?\s*(.+)$/); return who ? { kind: 'ask', who, body: { text: how.rest.map(spoken).join(' '), how: how.value ?? '' } } : null; }],
  ['通过|同意|通过好友|同意好友', ({ who }) => (who ? { kind: 'accept', who } : null)], ['拒绝|拒绝好友', ({ who }, segments) => (who ? { kind: 'decline', who, body: { text: segments.map(spoken).join(' ') } } : null)],
  ['删好友|删除好友', ({ who }) => (who ? { kind: 'part', who } : null)], ['拉黑|屏蔽', ({ who }) => (who ? { kind: 'block', who, body: { on: true } } : null)], ['取消拉黑|解除拉黑', ({ who }) => (who ? { kind: 'block', who, body: { on: false } } : null)],
  ['消息|私聊|群聊|群消息|发消息|私信|说', say],
  ['撤回|撤回消息', ({ who, ref }) => (ref ? { kind: 'recall', who, ref } : null)], ['已读|读了|看了', ({ who, room, ref }) => (who ? { kind: 'read', who, room, ref } : null)],
  ['稍后|晚点回|稍后回|忙', ({ who, room }, segments) => (who ? { kind: 'later', who, room, body: { why: segments.map(spoken).join('，') } } : null)],
  ['拍一拍|拍|戳一戳|戳', ({ who, to, room }) => (who ? { kind: 'pat', who, room, body: { to } } : null)],
  ['一起听|共听', ({ who, room }, segments) => {
    if (!who || !segments.length) return null;
    const action = spoken(segments[0] ?? '');
    const note = segments.slice(1).map(spoken).filter(Boolean).join('，');
    if (/^(?:同意|接受|加入|一起|好|行|来)$/.test(action)) return { kind: 'listen', who, room, body: { act: 'accept', ...(note ? { text: note } : {}) } };
    if (/^(?:拒绝|婉拒|不了|没空|不方便|改天)$/.test(action)) return { kind: 'listen', who, room, body: { act: 'decline', ...(note ? { text: note } : {}) } };
    if (/^(?:结束|退出|断开|关闭|不听了)$/.test(action)) return { kind: 'listen', who, room, body: { act: 'end', ...(note ? { text: note } : {}) } };
    if (/^(?:继续|静听|继续听|听着|不打扰|安静听)$/.test(action)) return { kind: 'listen', who, room, body: { act: 'keep', ...(note ? { text: note } : {}) } };
    return null;
  }],
  ['群|建群|新群|拉群|创建群', ({ rest, room }, segments) => {
    const owner = field(segments, /^群主\s*[:：]?\s*(.+)$/); const notice = field(owner.rest, /^(?:群?公告)\s*[:：]?\s*(.+)$/); const without = field(notice.rest, /^(?:不含|不包括|没有|避开)\s*(.+)$/); const members = without.rest.flatMap((item) => namesIn(item.replace(/^成员\s*[:：]?\s*/, '')));
    return (rest || room) && members.length ? { kind: 'group', who: owner.value ?? '', body: { name: rest || room, members, ...(owner.value ? { owner: owner.value } : {}), ...(notice.value ? { notice: notice.value } : {}), ...(without.value ? { without: namesIn(without.value) } : {}) } } : null;
  }],
  ['进群|加群|入群|加入群聊', ({ who, room }, segments) => { const by = segments[0] ? spoken(segments[0].replace(/^(?:邀请人|由)\s*[:：]?\s*/, '').replace(/\s*(?:邀请|拉进来)$/, '')) : ''; return who && room ? namesIn(who).map((name) => ({ kind: 'join', who: name, room, body: by ? { by } : {} })) : null; }],
  ['退群|离开群聊', ({ who, room }) => (who && room ? { kind: 'leave', who, room } : null)], ['移出|踢出|移出群聊|踢', ({ who, room }, segments) => { const by = segments[0] ? spoken(segments[0].replace(/^由\s*/, '')) : ''; return who && room ? { kind: 'leave', who, room, body: { by: by || '群主' } } : null; }],
  ['群名|改群名|群名称', ({ who, room, rest }, segments) => { const name = spoken(segments[0] ?? ''); return name && (room || rest) ? { kind: 'room', who: room ? who : '', room: room || rest, body: { name: name } } : null; }],
  ['公告|群公告', ({ who, room, rest }, segments) => { const notice = segments.map(spoken).join('\n'); return notice && (room || rest) ? { kind: 'room', who: room ? who : '', room: room || rest, body: { notice: notice } } : null; }],
  ['群昵称|群名片', ({ who, room }, segments) => { const nick = spoken(segments[0] ?? ''); return who && room ? { kind: 'nick', who, room, body: { nick: nick } } : null; }],
  ['动态|朋友圈|发动态|发朋友圈|说说|发说说', ({ who }, segments) => {
    let scope: Scope | null = null;
    const rest = segments.filter((item) => { const found = scope ? null : readScope(item); if (found) scope = found; return !found; });
    const parts = partsOf(rest);
    const text = parts.flatMap((part) => (part.t === 'text' ? [part.text] : [])).join('\n');
    return who && parts.length ? { kind: 'moment', who, scope, body: { text, parts: parts.filter((part) => part.t !== 'text') } } : null;
  }],
  ['评论|回评|回复评论', ({ who, to, ref }, segments) => { const parts = partsOf(segments); const sticker = parts.find((part) => part.t === 'sticker'); const text = parts.flatMap((part) => (part.t === 'text' ? [part.text] : [])).join(' '); return text || sticker ? { kind: 'comment', who, ref, room: to, body: { text, ...(sticker ? { sticker: sticker.text } : {}) } } : null; }],
  ['赞|点赞|喜欢', ({ who, ref }, segments) => { const names = namesIn(who || segments[0] || ''); return names.length ? names.map((name) => ({ kind: 'like', who: name, ref, body: { on: true } })) : null; }], ['取消赞|取消点赞', ({ who, ref }) => (who ? { kind: 'like', who, ref, body: { on: false } } : null)],
  ['帖子|发帖|新帖|论坛', ({ rest, who, room }, segments) => {
    const title = field(segments, /^标题\s*[:：]?\s*(.+)$/); const by = field(title.rest, /^(?:作者|楼主|发帖人)\s*[:：]?\s*(.+)$/); const hidden = field(by.rest, /^匿名(?:用户|网友)?\s*[（(:：]?\s*(.*?)\s*[)）]?$/);
    const author = room ? who : by.value ?? '';
    const parts = partsOf(hidden.rest);
    const text = parts.flatMap((part) => (part.t === 'text' ? [part.text] : [])).join('\n');
    const headline = title.value ?? text.split('\n')[0]!;
    return headline && (room || rest) ? { kind: 'thread', who: hidden.value || author, room: room || rest, body: { title: headline, text, parts: parts.filter((part) => part.t !== 'text'), ...(hidden.value !== undefined ? { alias: '匿名' } : {}) } } : null;
  }],
  ['回帖|跟帖|回复帖子|顶', ({ who, to, ref }, segments) => { const hidden = /^匿名(?:用户|网友)?\s*[（(]?\s*(.*?)\s*[)）]?$/.exec(who); const parts = partsOf(segments); const sticker = parts.find((part) => part.t === 'sticker'); const text = parts.flatMap((part) => (part.t === 'text' ? [part.text] : [])).join('\n'); return text || sticker ? { kind: 'comment', who: hidden ? hidden[1]! : who, ref, room: to, body: { text, ...(sticker ? { sticker: sticker.text } : {}), ...(hidden ? { alias: '匿名' } : {}) } } : null; }],
  ['删除|删|删除动态|删帖|删评', ({ who, ref }) => (ref ? { kind: 'remove', who, ref } : null)],
  ['资料|个人资料|主页|状态', ({ who }, segments) => {
    const body: Partial<Bodies['profile']> = {};
    for (const item of segments) { const match = /^(网名|昵称|签名|个性签名|状态|地区|所在地)\s*[:：]?\s*(.*)$/.exec(item); if (match) body[/名$/.test(match[1]!) && !/签名/.test(match[1]!) || match[1] === '昵称' ? 'nick' : /签名/.test(match[1]!) ? 'sign' : match[1] === '状态' ? 'status' : 'area'] = spoken(match[2]!); }
    return who && Object.keys(body).length ? { kind: 'profile', who, body } : null;
  }],
  ['投给|投票给|票', ({ who, ref }, segments) => (who && ref && segments[0] ? { kind: 'vote', who, ref, body: { choices: namesIn(segments[0]) } } : null)], ['领取|领|收下|领红包|收款', ({ who, ref }) => (who ? { kind: 'take', who, ref } : null)], ['退回|退还', ({ who, ref }) => (who ? { kind: 'take', who, ref, body: { back: true } } : null)],
  ['推送|公众号|推文|文章', ({ who }, segments) => { const title = spoken((segments[0] ?? '').replace(/^标题\s*[:：]?\s*/, '')); return who && title ? { kind: 'say', who, body: { t: 'article', text: title, body: segments.slice(1).map(spoken).join('\n') } } : null; }],
  ['近况|生活|个人近况', ({ who }, segments) => {
    if (!who || !segments.length) return null;
    const body: Record<string, unknown> = {};
    const threads: string[] = [];
    const cooldowns: string[] = [];
    for (const raw of segments) {
      const item = raw.trim();
      const doing = /^(?:在做|正在|忙|此刻|状态)\s*[:：]?\s*(.+)$/.exec(item);
      if (doing) { body.doing = spoken(doing[1]!); continue; }
      const mood = /^(?:心情|情绪|感受)\s*[:：]?\s*(.+)$/.exec(item);
      if (mood) { body.mood = spoken(mood[1]!); continue; }
      const cool = /^(?:避重复|冷却|聊过|忌提|别再提|刚聊过)\s*[:：]?\s*(.+)$/.exec(item);
      if (cool) { cooldowns.push(...namesIn(cool[1]!)); continue; }
      const thread = /^(?:小事|日常|近况|支线|挂念|念头)\s*[:：]?\s*(.+)$/.exec(item);
      threads.push(spoken(thread ? thread[1]! : item));
    }
    if (threads.length) body.threads = threads;
    if (cooldowns.length) body.cooldowns = cooldowns;
    return Object.keys(body).length ? { kind: 'life', who, body } : null;
  }],
  ['心意|好感|好感度', ({ who }, segments) => {
    if (!who || !segments.length) return null;
    const first = spoken(segments[0] ?? '');
    const reason = segments.slice(1).map(spoken).filter(Boolean).join('；');
    const signed = /([+-]\s*\d+)/.exec(first);
    const num = signed ? Number(signed[1]!.replace(/\s+/g, '')) : null;
    if (/^(?:无|无变化|不变|0)$/.test(first)) return { kind: 'affinity', who, body: { mode: 'pulse', units: 0, reason } };
    if (/^(?:动容|触动|深谈|破防|心动|告白|定情|心意相通|突破|转折|节点)/.test(first)) {
      const units = num !== null && num !== 0 ? num : /心动|告白|定情|心意相通/.test(first) ? 5 : 3;
      return { kind: 'affinity', who, body: { mode: 'milestone', units, reason } };
    }
    if (/^(?:裂痕|决裂|翻脸|重创|寒心|厌恶|崩裂)/.test(first)) {
      const units = num !== null && num !== 0 ? -Math.abs(num) : /决裂|翻脸|崩裂/.test(first) ? -5 : -3;
      return { kind: 'affinity', who, body: { mode: 'milestone', units, reason } };
    }
    if (/^(?:微暖|小暖|开心|愉快|投机)/.test(first)) return { kind: 'affinity', who, body: { mode: 'pulse', units: 1, reason } };
    if (/^(?:暖心|很暖|高兴|贴心|亲近)/.test(first)) return { kind: 'affinity', who, body: { mode: 'pulse', units: 2, reason } };
    if (/^(?:微恼|扫兴|略烦|小气|不快)/.test(first)) return { kind: 'affinity', who, body: { mode: 'pulse', units: -1, reason } };
    if (/^(?:冷淡|敷衍|冒犯|生气|反感|踩雷)/.test(first)) return { kind: 'affinity', who, body: { mode: 'pulse', units: -2, reason } };
    if (num !== null && num !== 0) {
      const mode = Math.abs(num) >= 3 ? 'milestone' : 'pulse';
      return { kind: 'affinity', who, body: { mode, units: num, reason } };
    }
    return null;
  }],
  ['撤下|收回|作废', ({ ref }) => (ref ? { kind: 'withdraw', ref } : null)], ['应用|应用名', ({ rest }) => (rest ? { kind: 'app', body: { name: rest } } : null)],
];
const TABLE = VERBS.flatMap(([names, make]) => names.split('|').map((name): [string, Make] => [name, make])).sort((a, b) => b[0].length - a[0].length);

/** `21:14` or `+5` in front of a line: the hour it happened at, or how long after the one before. */
const HOUR = /^[[【(（]?\s*(?:(今[天早晚]|刚才|昨[天晚夜]|前[天晚]|上?周[一二三四五六日天]|星期[一二三四五六日天]|\d{1,2}月\d{1,2}[日号]|第[\d一二三四五六七八九十百]{1,5}[天日])\s*)?(\d{1,2})\s*[:：]\s*([0-5]\d)\s*[\]】)）]?\s*/;
/** The day goes along only where it is another one than today. */
const dated = (day: string | undefined, hour: string): string => (!day || /^(?:今|刚)/.test(day) ? hour : `${day.replace(/^([昨前])[晚夜]$/, '$1天')} ${hour}`);
const LATER = /^\+\s*(\d{1,4})\s*(?:分钟?|min|m)?\s*/i;
const NOTE = /^(?:记忆|记下|记|备忘)\s*(?:[｜|:：]\s*|\s+)([\s\S]+)$/;

/** Reads what an agent wrote. A line that starts nothing of its own belongs to what was said above it, unless it looks like something that went wrong. */
export function readLines(source: string): Written {
  const out: Written = { drafts: [], unread: [] };
  let open: Draft | null = null;
  const text = source.replace(/\r\n?/g, '\n').replace(/^\s*```[^\n]*$/gm, '');
  for (const raw of text.split('\n')) {
    const line = raw.replace(/^\s*(?:[-*•·]\s+|\d{1,3}[.、)]\s+)/, '').replace(/\*\*/g, '').replace(/^`|`$/g, '').trim();
    if (!line) { open = null; continue; }
    let rest = line;
    let clock = '';
    let after: number | null = null;
    // A number copied from the log in front of a line says nothing about it.
    rest = rest.replace(/^[#＃]\d+\s+(?=\S)/, (all) => (/^[#＃]\d+\s+(?:\d{1,2}[:：月]|\+\d|[\u4e00-\u9fff])/.test(rest) ? '' : all));
    const hour = HOUR.exec(rest);
    const later = hour ? null : LATER.exec(rest);
    if (hour && Number(hour[2]) < 25) { clock = dated(hour[1], clockText(Number(hour[2]) * 60 + Number(hour[3]))); rest = rest.slice(hour[0].length); } else if (later) { after = Number(later[1]); rest = rest.slice(later[0].length); }
    const base = { who: '', room: '', ref: 0, body: {}, scope: null, clock, after, line };
    const note = NOTE.exec(rest);
    if (note) { out.drafts.push({ ...base, kind: 'note', body: { text: note[1]!.trim() } }); open = null; continue; }
    const verb = TABLE.find(([name]) => rest.startsWith(name) && /^(?:$|[\s｜|:：#＃@＠])/.test(rest.slice(name.length)));
    if (verb) {
      let [head = '', ...segments] = rest.slice(verb[0].length).split(BAR).map((item) => item.trim());
      // 「消息 ｜ 阿棠 ｜ …」 and 「消息 阿棠：…」 say the same thing.
      if (!head && segments.length > 1) [head = '', ...segments] = segments;
      if (!segments.length) { const cut = /^([^:：]{1,40}?)\s*[:：]\s*([\s\S]+)$/.exec(head.replace(/^[:：]\s*/, '')); if (cut) { head = cut[1]!; segments = [cut[2]!]; } }
      const made = verb[1](readHead(head.replace(/^[:：]\s*/, '')), segments.filter(Boolean));
      const list = (made ? [made].flat() : []).map((item): Draft => ({ ...base, ...item, body: { ...item.body } }));
      if (!list.length) { out.unread.push(line); open = null; continue; }
      // Several bubbles of one line follow each other at once.
      list.forEach((item, index) => { if (index) { item.clock = ''; item.after = item.kind === 'say' ? 0 : null; } });
      out.drafts.push(...list);
      open = list.at(-1)!;
      continue;
    }
    const body = open?.body as { t?: string; text?: string } | undefined;
    const carries = open && (open.kind === 'moment' || open.kind === 'thread' || open.kind === 'comment' || (open.kind === 'say' && body?.t === 'text'));
    if (carries && !BAR.test(line) && !clock && after === null) { body!.text = body!.text ? `${body!.text}\n${line}` : line; continue; }
    out.unread.push(line);
  }
  return out;
}
