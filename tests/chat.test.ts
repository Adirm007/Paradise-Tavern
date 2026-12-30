import assert from 'node:assert/strict';
import { test } from 'node:test';
import { between, clockText, readHour } from '../src/mods/chat/clock';
import { readLines } from '../src/mods/chat/lines';
import { canHear, canSee, canSeeLike, fold, gist, ME, readPart, scopeText, shownAs, type Bodies, type Entry, type Kind, type Part } from '../src/mods/chat/world';

test('故事里的时间怎么写都读得出钟点，剩下的是日子', () => {
  const read = (text: string): string => { const { day, minute } = readHour(text); return `${day}|${minute === null ? '' : clockText(minute)}`; };
  const cases: [string, string][] = [
    ['6月12日 傍晚', '6月12日|18:00'], ['第三天·夜', '第三天|20:30'], ['2019年6月12日 星期三 21:14', '2019年6月12日 星期三|21:14'], ['晚上八点半', '|20:30'], ['下午3点20分', '|15:20'], ['周五 晚 8:05', '周五|20:05'], ['8:30 PM', '|20:30'], ['清晨六点', '|06:00'], ['凌晨两点', '|02:00'],
    ['中午十二点', '|12:00'], ['半夜十二点', '|00:00'], ['深夜', '|23:30'], ['午夜', '|00:00'], ['子时', '|23:00'], ['第三日，酉时三刻', '第三日|17:45'], ['戌时正', '|20:00'], ['上午十点一刻', '|10:15'], ['第二天', '第二天|'], ['', '|'], ['约 19:40', '|19:40'], ['开学第一天，早', '开学第一天|07:30'], ['23:59', '|23:59'], ['12月24日（夜）', '12月24日|20:30'],
    ['三点水咖啡馆', '三点水咖啡馆|'],
  ];
  assert.deepEqual(cases.map(([text]) => `${text} => ${read(text)}`), cases.map(([text, out]) => `${text} => ${out}`));
});

test('两个时刻隔了多久：跨过午夜照样往后算，换了日子按一整天，说不清就是说不清', () => {
  const gap = (from: string, to: string) => between(readHour(from), readHour(to));
  assert.equal(gap('6月12日 18:00', '6月12日 20:30'), 150);
  assert.equal(gap('23:30', '00:10'), 40);
  assert.equal(gap('6月12日 夜', '6月13日 清晨'), 1440);
  assert.equal(gap('第三天', '第三天'), null);
  assert.equal(gap('第三天', '第四天'), 1440);
});

const short = (source: string): string[] => {
  const { drafts, unread } = readLines(source);
  return [...drafts.map(({ kind, who, room, ref, body, scope, clock, after }) => [kind, who, ...(room ? [`@${room}`] : []), ...(ref ? [`#${ref}`] : []), ...(clock ? [clock] : []), ...(after === null ? [] : [`+${after}`]), ...(scope ? [scopeText(scope) || 'all'] : []), ...(Object.keys(body).length ? [JSON.stringify(body)] : [])].join(' ')), ...unread.map((line) => `? ${line}`)];
};

test('一行一件事：说话、带东西、在哪个群、几点，怎么写都收得下', () => {
  assert.deepEqual(short('消息 阿棠 ｜ 你到家了吗？'), ['say 阿棠 {"t":"text","text":"你到家了吗？"}']);
  assert.deepEqual(short('21:14 消息 阿棠 @ 公寓群 | 明天谁去买菜 | 表情 捂脸'), ['say 阿棠 @公寓群 21:14 {"t":"text","text":"明天谁去买菜"}', 'say 阿棠 @公寓群 +0 {"t":"sticker","text":"捂脸"}']);
  assert.deepEqual(short('+3 消息 老周 → 阿棠 ｜ 别告诉小林'), ['say 老周 @→阿棠 +3 {"t":"text","text":"别告诉小林"}']);
  assert.deepEqual(short('- **消息** 阿棠：路上堵车'), ['say 阿棠 {"t":"text","text":"路上堵车"}']);
  assert.deepEqual(short('消息｜阿棠｜在吗'), ['say 阿棠 {"t":"text","text":"在吗"}']);
  assert.deepEqual(short('消息 阿棠 回 #12 ｜ 真的？'), ['say 阿棠 #12 {"t":"text","text":"真的？"}']);
  assert.deepEqual(short('消息 乌特迦 → 贝伦 回 #190 ｜ 啥玩意'), ['say 乌特迦 @→贝伦 #190 {"t":"text","text":"啥玩意"}']);
  assert.deepEqual(short('消息 阿棠 ｜ 引用 #12 ｜ 真的？ ｜ 骗人'), ['say 阿棠 #12 {"t":"text","text":"真的？"}', 'say 阿棠 +0 {"t":"text","text":"骗人"}']);
  assert.deepEqual(short('消息 阿棠 ｜ 图 海边.png ｜ 语音 12秒 我到啦 ｜ 位置 旧码头三号仓 ｜ 红包 20 元 恭喜 ｜ 转账 350 房租 ｜ 红包 20灵石 ｜ 名片 老周 ｜ 歌 《潮水》 - 夜航船 ｜ 链接 https://example.org/a 看这个 ｜ https://example.org/b ｜ 投票 周末去哪：海边/山上'), [
    'say 阿棠 {"t":"picture","text":"海边.png"}', 'say 阿棠 +0 {"t":"voice","text":"我到啦","secs":12}', 'say 阿棠 +0 {"t":"place","text":"旧码头三号仓"}', 'say 阿棠 +0 {"t":"money","sum":"20 元","text":"恭喜","way":"packet"}', 'say 阿棠 +0 {"t":"money","sum":"350","text":"房租","way":"transfer"}', 'say 阿棠 +0 {"t":"money","sum":"20 灵石","text":"","way":"packet"}',
    'say 阿棠 +0 {"t":"person","text":"老周"}', 'say 阿棠 +0 {"t":"song","text":"潮水","by":"夜航船"}', 'say 阿棠 +0 {"t":"link","url":"https://example.org/a","text":"看这个"}', 'say 阿棠 +0 {"t":"link","url":"https://example.org/b","text":""}', 'say 阿棠 +0 {"t":"poll","text":"周末去哪","options":["海边","山上"]}',
  ]);
  // What only looks like a mark is still something said.
  assert.deepEqual(short('消息 阿棠 ｜ 图什么呢 ｜ 红包拿来 ｜ [捂脸] ｜ 位置给我发一下'), ['say 阿棠 {"t":"text","text":"图什么呢"}', 'say 阿棠 +0 {"t":"text","text":"红包拿来"}', 'say 阿棠 +0 {"t":"sticker","text":"捂脸"}', 'say 阿棠 +0 {"t":"text","text":"位置给我发一下"}']);
});

test('加好友、群、动态、评论、赞、帖子各有各的写法', () => {
  assert.deepEqual(short('好友 阿棠 ｜ 备注 楼下的阿棠 ｜ 来源 面对面扫码'), ['friend 阿棠 {"how":"面对面扫码"}', 'label 阿棠 {"name":"楼下的阿棠"}']);
  assert.deepEqual(short('申请 路人甲 ｜ 论坛上聊过的'), ['ask 路人甲 {"text":"论坛上聊过的","how":""}']);
  assert.deepEqual(short('群 公寓群 ｜ 阿棠、老周、小满 ｜ 群主 老周 ｜ 公告 周三停水'), ['group 老周 {"name":"公寓群","members":["阿棠","老周","小满"],"owner":"老周","notice":"周三停水"}']);
  assert.deepEqual(short('进群 小满 @ 公寓群 ｜ 老周\n退群 小满 @ 公寓群\n移出 小满 @ 公寓群\n群名 公寓群 ｜ 幸福公寓\n公告 老周 @ 公寓群 ｜ 周三停水'), ['join 小满 @公寓群 {"by":"老周"}', 'leave 小满 @公寓群', 'leave 小满 @公寓群 {"by":"群主"}', 'room  @公寓群 {"name":"幸福公寓"}', 'room 老周 @公寓群 {"notice":"周三停水"}']);
  assert.deepEqual(short('动态 阿棠 ｜ 今天的海 ｜ 图 海边.png ｜ 仅 林越、老周 可见\n评论 老周 ｜ 又偷懒\n评论 阿棠 回 老周 ｜ 哪有\n赞 老周、小满\n评论 #12 小满 ｜ 好看 ｜ 表情 鼓掌\n赞 #12 小满'), [
    'moment 阿棠 only:林越、老周 {"text":"今天的海","parts":[{"t":"picture","text":"海边.png"}]}', 'comment 老周 {"text":"又偷懒"}', 'comment 阿棠 @老周 {"text":"哪有"}', 'like 老周 {"on":true}', 'like 小满 {"on":true}', 'comment 小满 #12 {"text":"好看","sticker":"鼓掌"}', 'like 小满 #12 {"on":true}',
  ]);
  assert.deepEqual(short('动态 小满 ｜ 不想说话 ｜ 不给 老周 看\n动态 小满 ｜ 晚安 ｜ 仅自己可见'), ['moment 小满 not:老周 {"text":"不想说话","parts":[]}', 'moment 小满 self {"text":"晚安","parts":[]}']);
  assert.deepEqual(short('帖子 本地生活 ｜ 匿名 小满 ｜ 标题 求推荐修表的 ｜ 老人的表停了\n回帖 海盐 ｜ 北门有一家\n回帖 匿名 ｜ 同求'), ['thread 小满 @本地生活 {"title":"求推荐修表的","text":"老人的表停了","parts":[],"alias":"匿名"}', 'comment 海盐 {"text":"北门有一家"}', 'comment  {"text":"同求","alias":"匿名"}']);
  assert.deepEqual(short('资料 阿棠 ｜ 网名 海盐 ｜ 签名 慢慢来 ｜ 状态 忙\n推送 滨城晚报 ｜ 码头明起封闭 ｜ 工期三个月'), ['profile 阿棠 {"nick":"海盐","sign":"慢慢来","status":"忙"}', 'say 滨城晚报 {"t":"article","text":"码头明起封闭","body":"工期三个月"}']);
  assert.deepEqual(short('已读 阿棠\n稍后 阿棠 ｜ 在开会\n撤回 阿棠 #12\n撤下 #30\n拍一拍 阿棠 → 林越 @ 公寓群'), ['read 阿棠', 'later 阿棠 {"why":"在开会"}', 'recall 阿棠 #12', 'withdraw  #30', 'pat 阿棠 @公寓群 {"to":"林越"}']);
  assert.deepEqual(short('一起听 阿棠 ｜ 同意\n一起听 妮妙 ｜ 婉拒 ｜ 正在值班\n一起听 阿棠 ｜ 结束'), ['listen 阿棠 {"act":"accept"}', 'listen 妮妙 {"act":"decline","text":"正在值班"}', 'listen 阿棠 {"act":"end"}']);
  assert.deepEqual(short('近况 阿棠 ｜ 在做 整理书架 ｜ 小事 惦记巷口限量布丁 ｜ 心情 有点困 ｜ 避重复 带伞、诗集'), ['life 阿棠 {"doing":"整理书架","mood":"有点困","threads":["惦记巷口限量布丁"],"cooldowns":["带伞","诗集"]}']);
  assert.deepEqual(short('心意 阿棠 ｜ 微暖 ｜ 顺嘴接住吐槽\n心意 阿棠 ｜ 动容 +3 ｜ 深夜坦诚聊开\n心意 阿棠 ｜ 心动 +5 ｜ 线上告白成功\n心意 阿棠 ｜ 裂痕 -4 ｜ 踩碎底线\n心意 阿棠 ｜ 无变化'), [
    'affinity 阿棠 {"mode":"pulse","units":1,"reason":"顺嘴接住吐槽"}',
    'affinity 阿棠 {"mode":"milestone","units":3,"reason":"深夜坦诚聊开"}',
    'affinity 阿棠 {"mode":"milestone","units":5,"reason":"线上告白成功"}',
    'affinity 阿棠 {"mode":"milestone","units":-4,"reason":"踩碎底线"}',
    'affinity 阿棠 {"mode":"pulse","units":0,"reason":""}',
  ]);
  assert.deepEqual(short('记 事件（知情 阿棠、林越）：两人约好周六去旧码头'), ['note  {"text":"事件（知情 阿棠、林越）：两人约好周六去旧码头"}']);
});

test('读不懂的行单独报出来，不连累别的；没写完的一段接在上一条后面', () => {
  assert.deepEqual(short('动态 阿棠 ｜ 第一行\n第二行\n\n消息 老周 ｜ 到了\n消心 老周 ｜ 错字\n评论 ｜ \n说点别的'), ['moment 阿棠 {"text":"第一行\\n第二行","parts":[]}', 'say 老周 {"t":"text","text":"到了"}', '? 消心 老周 ｜ 错字', '? 评论 ｜', '? 说点别的']);
  assert.deepEqual(short('```\n消息 阿棠 ｜ 好\n```'), ['say 阿棠 {"t":"text","text":"好"}']);
});

// -- What the rows come to ------------------------------------------------------------------------

let serial = 0;
/** Rows as they would lie in the story: numbered, one scene after another. */
const row = <K extends Kind>(kind: K, who: string, body: Bodies[K], more: Partial<Entry<K>> = {}): Entry => ({ id: more.id ?? (serial += 1), kind, who, room: '', ref: 0, vis: '', src: 'agent', clock: '', at: 0, born: 1, depth: 1, body, ...more }) as Entry;
const text = (words: string): Part => ({ t: 'text', text: words });
const who = (names: string[]) => names.map((name) => (name === ME ? '我' : name)).join('、');

test('流水折成手机：好友、私聊、群，撤回与改名都是新的一行', () => {
  serial = 0;
  const world = fold([
    row('friend', '阿棠', { how: '扫码' }), row('label', ME, { to: '阿棠', name: '楼下的阿棠' }), row('say', '阿棠', text('你到家了吗？'), { room: '阿棠' }), row('say', ME, text('刚到'), { room: '阿棠', ref: 3 }), row('read', '阿棠', {}, { room: '阿棠', ref: 4 }), row('say', '阿棠', text('打错了'), { room: '阿棠' }), row('recall', '阿棠', {}, { ref: 6 }),
    row('group', '老周', { name: '公寓群', members: [ME, '阿棠'] }), row('say', '小满', text('我也在'), { room: '#8' }), row('room', '老周', { name: '幸福公寓' }, { room: '#8' }), row('leave', '小满', { by: '老周' }, { room: '#8' }), row('later', '阿棠', { why: '在开会' }, { room: '阿棠' }),
  ]);
  const chat = world.rooms.get('阿棠')!;
  assert.equal(shownAs(world, '阿棠'), '楼下的阿棠');
  assert.deepEqual(chat.lines.map((line) => [who([line.who]), gist(line.part), line.recalled, line.quote]), [['阿棠', '你到家了吗？', false, 0], ['我', '刚到', false, 3], ['阿棠', '打错了', true, 0]]);
  assert.equal(chat.read['阿棠'], 4);
  assert.deepEqual(chat.owed.map((item) => [item.who, item.why]), [['阿棠', '在开会']]);
  const group = world.rooms.get('#8')!;
  assert.deepEqual([group.name, who(group.members), group.owner], ['幸福公寓', '老周、我、阿棠', '老周']);
  assert.deepEqual(group.lines.map((line) => line.note || gist(line.part)), ['老周建立了群聊', '我也在', '老周把群名改成了「幸福公寓」', '小满被老周移出了群聊']);
});

test('后来认出是谁的陌生人，前后的话归到同一个人名下', () => {
  serial = 0;
  const world = fold([row('friend', '神秘人', {}), row('say', '神秘人', text('是我'), { room: '神秘人' }), row('say', '老周', text('别声张'), { room: '老周' }), row('moment', '阿棠', { text: '海', parts: [] }, { vis: 'only:神秘人、林越' })], (name) => (name === '神秘人' ? '老周' : name));
  assert.deepEqual([...world.people.keys()], ['老周', '阿棠']);
  assert.deepEqual(world.rooms.get('老周')!.lines.map((line) => `${line.who}：${gist(line.part)}`), ['老周：是我', '老周：别声张']);
  assert.equal(world.posts.get(4)!.vis, 'only:老周、林越');
});

test('动态仅谁可见、不给谁看、仅自己：只有该看见的人看得见，陌生人什么都看不见', () => {
  serial = 0;
  const world = fold([
    row('friend', '阿棠', {}), row('friend', '老周', {}), row('friend', '小满', {}),
    row('moment', '阿棠', { text: '给大家', parts: [] }, { id: 10 }), row('moment', '阿棠', { text: '只给你', parts: [] }, { id: 11, vis: `only:${ME}` }), row('moment', '阿棠', { text: '只给老周', parts: [] }, { id: 12, vis: 'only:老周' }), row('moment', '阿棠', { text: '不给你', parts: [] }, { id: 13, vis: `not:${ME}` }), row('moment', '阿棠', { text: '自己看', parts: [] }, { id: 14, vis: 'self' }),
    row('moment', ME, { text: '我的，只给阿棠', parts: [] }, { id: 15, vis: 'only:阿棠' }), row('moment', '路人', { text: '陌生人的', parts: [] }, { id: 16 }), row('thread', '路人', { text: '论坛', title: '论坛', parts: [] }, { id: 17, room: '本地生活' }),
  ]);
  const seenBy = (viewer: string) => [...world.posts.values()].filter((post) => canSee(world, viewer, post)).map((post) => post.id);
  assert.deepEqual(seenBy(ME), [10, 11, 15, 17]);
  assert.deepEqual(seenBy('老周'), [10, 12, 13, 16, 17]);
  assert.deepEqual(seenBy('阿棠'), [10, 11, 12, 13, 14, 15, 16, 17]);
  assert.deepEqual(seenBy('小满').includes(15), false);
  const after = (...more: Entry[]) => { const next = fold([row('friend', '阿棠', {}, { id: 1 }), row('moment', '阿棠', { text: '海', parts: [] }, { id: 2 }), ...more]); return canSee(next, ME, next.posts.get(2)!); };
  assert.equal(after(), true);
  assert.equal(after(row('part', ME, { to: '阿棠' }, { id: 3 })), false, '删掉之后就看不到');
  assert.equal(after(row('part', '阿棠', { to: ME }, { id: 3 })), false, '被对方删掉也看不到');
  assert.equal(after(row('block', ME, { to: '阿棠', on: true }, { id: 3 }), row('block', ME, { to: '阿棠', on: false }, { id: 4 })), true, '解除屏蔽又看得到');
  assert.equal(after(row('remove', '阿棠', {}, { id: 3, ref: 2 })), false);
});

test('动态下面的话：发的人都看得到，别人只看得到共同好友说的，和回自己的', () => {
  serial = 0;
  const world = fold([
    row('friend', '阿棠', {}, { id: 1 }), row('friend', '老周', {}, { id: 2 }), row('moment', '阿棠', { text: '海', parts: [] }, { id: 3 }), row('comment', '老周', { text: '又偷懒' }, { id: 4, ref: 3 }), row('comment', '路人', { text: '你也在？' }, { id: 5, ref: 3 }), row('comment', ME, { text: '好看' }, { id: 6, ref: 3 }), row('comment', '路人', { text: '是啊', to: 6 }, { id: 7, ref: 3 }),
    row('like', '老周', { on: true }, { id: 8, ref: 3 }), row('like', '路人', { on: true }, { id: 9, ref: 3 }), row('moment', ME, { text: '我的', parts: [] }, { id: 10 }), row('comment', '阿棠', { text: '沙发' }, { id: 11, ref: 10 }), row('comment', '老周', { text: '在哪' }, { id: 12, ref: 10 }),
  ]);
  const heard = (viewer: string, id: number) => { const post = world.posts.get(id)!; return post.comments.filter((comment) => canHear(world, viewer, post, comment)).map((comment) => comment.id); };
  assert.deepEqual(heard('阿棠', 3), [4, 5, 6, 7], '自己的动态，什么都看得到');
  assert.deepEqual(heard(ME, 3), [4, 6, 7], '不认识的路人说的看不到，回我的那句看得到');
  assert.deepEqual(heard('老周', 3), [4, 5, 6, 7]);
  assert.deepEqual(heard('路人', 3), [4, 5, 7], '路人不是玩家的好友，看不到玩家说的');
  assert.deepEqual(world.posts.get(3)!.likes.filter((name) => canSeeLike(world, ME, world.posts.get(3)!, name)), ['老周']);
  assert.deepEqual(heard('老周', 10), [11, 12]);
  // Whoever owns the moment may clear what was left under it; nobody else may.
  const cleared = fold([row('friend', '老周', {}, { id: 1 }), row('moment', ME, { text: '我的', parts: [] }, { id: 2 }), row('comment', '老周', { text: '在哪' }, { id: 3, ref: 2 }), row('comment', '老周', { text: '？' }, { id: 4, ref: 2 }), row('remove', ME, {}, { id: 5, ref: 3 }), row('remove', '小满', {}, { id: 6, ref: 4 })]);
  assert.deepEqual(cleared.posts.get(2)!.comments.map((comment) => comment.id), [4]);
});

test('外面来的气泡先过一遍：缺胳膊少腿的不收，来历不明的地址不收', () => {
  assert.deepEqual(readPart('  你好 '), { t: 'text', text: '你好' });
  assert.equal(readPart({ t: 'text', text: '  ' }), null);
  assert.equal(readPart({ t: 'link', url: 'javascript:alert(1)', text: 'x' }), null);
  assert.equal(readPart({ t: 'link', url: 'file:///C:/x', text: 'x' }), null);
  assert.deepEqual(readPart({ t: 'poll', text: '去哪', options: ['海边', '海边', '山上', ''] }), { t: 'poll', text: '去哪', options: ['海边', '山上'] });
  assert.equal(readPart({ t: 'poll', text: '去哪', options: ['海边'] }), null);
  assert.equal(readPart({ t: 'share', of: 'x' }), null);
  assert.equal(readPart({ t: 'whatever', text: 'x' }), null);
  assert.deepEqual([{ t: 'picture', text: '晚霞' }, { t: 'picture', text: '晚霞', file: 3 }, { t: 'money', way: 'packet', sum: '20', text: '' }].map((item) => gist(readPart(item))), ['[图片] 晚霞', '[图片]', '[红包] 恭喜发财']);
});
