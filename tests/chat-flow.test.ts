import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { ParadiseEngine } from '../src/core/engine';
import { aideKey } from '../src/core/aides';
import { Errands } from '../src/server/errands';
import { Post } from '../src/server/post';
import { chat } from '../src/mods/chat';
import { detect } from '../src/mods/chat/adapt';
import { listenHub } from '../src/mods/chat/listen-hub';
import { Log } from '../src/mods/chat/log';
import type { Snapshot } from '../src/mods/chat/panel';
import { FakeHost } from './host';
import { holding, pluggedWith, newStory, play, tempDir } from './kit';

async function open() {
  const engine = await pluggedWith([chat], 'phone');
  const story = await newStory(engine, 'phone');
  engine.mods.set(null, { chat: { on: true, settings: { life: 'quiet' } } });
  const call = (op: string, input?: unknown) => engine.mods.panel(story, 'chat', op, input);
  const view = () => call('open') as Promise<Snapshot>;
  const log = () => new Log(story, story.head);
  return { engine, story, call, view, log };
}

test('通讯按知情视角接续：私聊与公共动态交替、重启、旧订单、失效与主笔隔离', async () => {
  let { engine, story } = await open();
  const { id } = story;
  const key = aideKey(id, 'chat');
  const host = new FakeHost({ data: engine.dataDir, dist: path.resolve(import.meta.dirname, '..'), folder: tempDir('chat-courier') });
  holding.push(() => host.stop());
  await host.start();
  let errands = new Errands(engine, new Post(engine.dataDir));
  const main = host.add('主笔');
  engine.library.writers.bind(id, main.id);
  await engine.modTool('chat', { op: 'say', text: '好友 阿棠\n好友 老周' });

  const send = async (who: string, text: string, offline?: typeof main) => {
    if (who) await engine.mods.panel(story, 'chat', 'send', { id: who, parts: [text] });
    else new Log(story, story.head).add({ kind: 'wake', who: '', body: { reason: text }, src: 'player' });
    if (offline) {
      const asleep = new Errands(engine, new Post(tempDir('offline')));
      const waiting = await asleep.ring({ story: id, mod: 'chat' });
      assert.equal(!waiting.done && waiting.why, 'asleep');
      const view = engine.mods.backstage.view(story, 'chat');
      assert.equal(view.conversation, offline.id);
      assert.equal(view.title, offline.title);
      assert.equal(view.recipient, who);
      assert.equal(view.previous, offline.said.at(-1)!.text);
      assert.equal(view.sent, false);
      errands = new Errands(engine, new Post(engine.dataDir));
    }
    const receipt = await errands.ring({ story: id, mod: 'chat' });
    assert.ok(receipt.done, JSON.stringify(receipt));
    const talk = host.talks.get(engine.library.writers.of(key)!.conversation)!;
    const said = talk.said.at(-1)!;
    assert.ok(said.told.includes(text), said.told);
    await engine.modTool('chat', { op: 'say', text: who ? '消息 ' + who + '｜已读' : '' }, said.text.split('· ')[1]);
    assert.equal(engine.library.aides.of(key)?.state, 'idle');
    return { talk, told: said.told, opened: receipt.opened };
  };
  const first = await send('阿棠', '初次约定');
  assert.ok(first.opened);
  assert.match(first.talk.title, /通讯 · 阿棠$/);
  assert.doesNotMatch(first.talk.title, /初次约定/);
  assert.match(first.told, /通讯事件接口/);
  new Log(story, story.head).release();
  story.db.setPref('aide:chat', { ...story.db.pref<object>('aide:chat'), tokens: 60_001 });
  const second = await send('阿棠', '再次约定');
  assert.equal(second.talk.id, first.talk.id);
  assert.doesNotMatch(second.told, /初次约定|通讯事件接口/);
  assert.doesNotMatch(second.told, /已读/, '角色自己写过并已送达的回复不再重复发回');
  const other = await send('老周', '第二位收件人');
  assert.notEqual(other.talk.id, first.talk.id);
  assert.doesNotMatch(other.told, /初次约定|再次约定/);
  const world = await send('', '首次刷新');
  assert.ok(world.opened);
  assert.match(world.talk.title, /通讯 · 公共动态$/);
  assert.doesNotMatch(world.told, /初次约定|第二位收件人/);

  engine.close();
  engine = new ParadiseEngine(host.data, [chat]);
  holding.push(() => engine.shutdown());
  story = engine.story(id);
  errands = new Errands(engine, new Post(engine.dataDir));
  await play(engine, story, '到了。', { prose: '天亮了。' });
  const back = await send('阿棠', '回来继续', first.talk);
  assert.equal(back.talk.id, first.talk.id);
  assert.equal(back.opened, false);
  assert.doesNotMatch(back.told, /初次约定|再次约定|第二位收件人|通讯事件接口|首次刷新/);
  assert.equal((await send('', '二次刷新')).talk.id, world.talk.id);
  assert.equal((await send('老周', '久等了')).talk.id, other.talk.id);
  assert.equal(host.talks.size, 4);
  // A pre-upgrade save knows only the active ledger and the library's hook receipts.
  story.db.run("DELETE FROM prefs WHERE key GLOB 'aide:chat:*'");
  engine.library.db.prepare("DELETE FROM writers WHERE story GLOB ?").run(key + '/*');
  const recovered = await send('阿棠', '旧存档恢复');
  assert.equal(recovered.talk.id, first.talk.id);
  assert.match(recovered.told, /通讯事件接口/);
  assert.doesNotMatch(recovered.told, /第二位收件人|首次刷新/);
  other.talk.archived = true;
  const fresh = await send('老周', '归档后再聊');
  assert.ok(fresh.opened);
  assert.notEqual(fresh.talk.id, other.talk.id);
  assert.match(fresh.told, /通讯事件接口/);
  assert.equal(main.said.length, 0);
  engine.library.writers.bind(id, first.talk.id);
  const changed = await send('阿棠', '旧通讯已交给主笔');
  assert.ok(changed.opened);
  assert.notEqual(changed.talk.id, first.talk.id);
  assert.equal(engine.library.writers.of(id)?.conversation, first.talk.id);
  assert.equal(first.talk.said.length, 4);
  assert.equal(host.hear(other.talk.id, other.talk.said.at(-1)!.text).over, true);
  assert.equal(engine.library.writers.of(key)?.conversation, changed.talk.id);
  const replaced = story.head;
  await play(engine, story, '改道。', { prose: '雨停了。' }, { swipeOf: replaced });
  const branched = await send('老周', '岔路相见');
  assert.ok(branched.opened);
  assert.notEqual(branched.talk.id, fresh.talk.id);
  assert.doesNotMatch(branched.told, /归档后再聊|回来继续/);
  engine.deleteStory(id);
  assert.deepEqual(engine.library.writers.all(), []);
});

test('通讯口令误贴到主笔或其他角色时不交付，仍可在正确的对话里继续', async () => {
  const { engine, story, call } = await open();
  const host = new FakeHost({ data: engine.dataDir, dist: path.resolve(import.meta.dirname, '..'), folder: tempDir('chat-manual') });
  const main = host.add('主笔'), tang = host.add('阿棠'), zhou = host.add('老周');
  engine.library.writers.bind(story.id, main.id);
  const errands = new Errands(engine, new Post(engine.dataDir));
  const desk = engine.mods.backstage;
  await engine.modTool('chat', { op: 'say', text: '好友 阿棠\n好友 老周' });
  const send = async (who: string, text: string, expected: typeof main, misplaced: typeof main[]) => {
    await call('send', { id: who, parts: [text] });
    const receipt = await errands.ring({ story: story.id, mod: 'chat' });
    assert.equal(!receipt.done && receipt.why, 'asleep');
    const view = desk.view(story, 'chat');
    assert.equal(view.recipient, who);
    for (const wrong of misplaced) {
      const rejected = host.hear(wrong.id, view.phrase);
      assert.equal(rejected.told, '');
      assert.equal(rejected.over, true);
      assert.deepEqual(desk.view(story, 'chat'), view);
    }
    const { told } = host.hear(expected.id, view.phrase);
    assert.ok(told.includes(text), told);
    assert.equal(desk.view(story, 'chat').conversation, expected.id);
    await engine.modTool('chat', { op: 'say', text: '已读 ' + who }, view.phrase.split('· ')[1]);
    return told;
  };
  await send('阿棠', '发给阿棠', tang, [main]);
  assert.doesNotMatch(await send('老周', '发给老周', zhou, [tang, main]), /发给阿棠/);
  assert.doesNotMatch(await send('阿棠', '只发给你', tang, [zhou, main]), /发给老周|发给阿棠|通讯事件接口/);
  assert.equal(engine.library.writers.of(story.id)?.conversation, main.id);
});

test('通讯连发合并后只通知一次，打字自动续期，提前派发或立即发撤销原定通知', async t => {
  const { engine, story, call } = await open();
  const errands = new Errands(engine, new Post(engine.dataDir));
  const notified: string[] = [];
  engine.mods.backstage.bell.ring = (_story, mod) => { notified.push(mod); };
  await engine.modTool('chat', { op: 'say', text: '好友 阿棠' });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const advance = async (ms = 8000) => {
    t.mock.timers.tick(ms);
    await new Promise<void>(resolve => setImmediate(resolve));
  };
  await call('send', { id: '阿棠', parts: ['甲'] });
  await advance(5000);
  assert.deepEqual(notified, [], '默认 8 秒内不急着发出第一句');
  await call('local', { id: '阿棠', draft: '正在写乙', typing: true });
  await advance(5000);
  assert.deepEqual(notified, [], '继续打字顺延合并计时');
  await call('send', { id: '阿棠', parts: ['乙'] });
  await advance(8000);
  assert.deepEqual(notified, ['chat']);
  await call('send', { id: '阿棠', parts: ['丙'] });
  await errands.ring({ story: story.id, mod: 'chat' });
  const waiting = engine.library.aides.of(aideKey(story.id, 'chat'))!;
  assert.match(waiting.pages.join(''), /甲[\s\S]*乙[\s\S]*丙/);
  await advance(8000);
  assert.deepEqual(notified, ['chat'], '已经派过的口令不能再打断同一份交代');
  await call('send', { id: '阿棠', parts: ['丁'] });
  await call('flush', {});
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(notified, ['chat', 'chat']);
});

test('通讯在忙时收到群消息，按收件人各接一次，不重复派发或混入私聊', async () => {
  const { engine, story, call } = await open();
  const host = new FakeHost({ data: engine.dataDir, dist: path.resolve(import.meta.dirname, '..'), folder: tempDir('chat-group') });
  holding.push(() => host.stop());
  await host.start();
  const errands = new Errands(engine, new Post(engine.dataDir));
  const ring = () => errands.ring({ story: story.id, mod: 'chat' });
  const scheduled: ReturnType<typeof ring>[] = [];
  engine.mods.backstage.bell.ring = () => { scheduled.push(ring()); };
  const talk = () => host.talks.get(engine.library.writers.of(aideKey(story.id, 'chat'))!.conversation)!;
  const finish = async (who: string) => {
    const here = talk();
    assert.ok(here.title.endsWith(who));
    const result = await engine.modTool('chat', { op: 'say', text: '已读 ' + who }, here.said.at(-1)!.text.split('· ')[1]);
    assert.match(typeof result === 'string' ? result : result.text, /办完了/);
    here.state = 'RUN_STATE_IDLE';
  };
  const next = async () => {
    // at.ring schedules its callback with setImmediate, after the current story write.
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(scheduled.length, 1);
    const result = await scheduled.shift()!;
    assert.ok(result.done, JSON.stringify(result));
    return talk();
  };
  await engine.modTool('chat', { op: 'say', text: '好友 阿棠\n好友 老周' });
  await call('send', { id: '老周', parts: ['只给老周'] });
  await ring();
  const zhou = talk();
  zhou.state = 'RUN_STATE_RUNNING';
  const group = await call('group', { name: '晚班', members: ['阿棠', '老周'] });
  await call('send', { id: group, parts: ['全员集合'] });
  await ring();
  assert.equal(zhou.said.length, 1);
  await finish('老周');
  const tang = await next();
  assert.match(tang.said[0]!.told, /全员集合/);
  assert.doesNotMatch(tang.said[0]!.told, /只给老周/);
  await finish('阿棠');
  assert.equal((await next()).id, zhou.id);
  assert.equal(zhou.said.length, 2);
  assert.match(zhou.said.at(-1)!.told, /全员集合/);
  assert.doesNotMatch(zhou.said.at(-1)!.told, /通讯事件接口/);
  await finish('老周');
  assert.equal(host.talks.size, 2);
});

test('通讯开关按卡片形态替换，气泡历史不删，整页保留，导入去重', async () => {
  const { story, engine, call, view } = await open();
  const pack = engine.packOf(story).pack!;
  const found = detect(pack);
  assert.equal(found.mode, 'panel', JSON.stringify(found));
  assert.equal(found.panels.length, 1);
  const unrelated = { ...pack, regexes: pack.regexes.map((r) => ({ ...r, title: '角色资料（手机版）', find: '<profile>', replace: '状态与人物资料' })) };
  assert.deepEqual(detect(unrelated).panels, []);
  assert.ok(found.rules.length);
  assert.equal(detect({ ...pack, regexes: [] }).mode, 'bubble');
  assert.equal(detect({ ...pack, regexes: pack.regexes.map((r) => ({ ...r, replace: r.replace + ' 背包 存档' })) }).mode, 'page');
  assert.ok(engine.mods.mute(story, pack, story.head).size);
  await call('adapt', 'page');
  assert.equal(engine.mods.mute(story, pack, story.head).size, 0);
  const raw = [{ id: 1, 发送者: '阿棠', 联系人: '我', 内容: '楼下见', 时间: '11:30' }];
  assert.equal(await call('import', raw), 1);
  assert.equal(await call('import', raw), 0);
  assert.equal((await view()).rooms[0]?.last?.part?.text, '楼下见');
  assert.equal(await call('import', { records: [{ a: '我', b: '阿棠', c: '好呀', d: '11:32' }], fields: { sender: 'a', peer: 'b', text: 'c', clock: 'd' } }), 1);
  assert.equal((await view()).rooms[0]?.last?.clock, '11:32');
  const same = { from: '阿棠', to: '我', content: '收到', time: '11:33' };
  assert.equal(await call('import', [same, same]), 2);
  assert.equal(await call('import', [same, same]), 0);
  assert.equal(await call('import', [same, same, same]), 1);
  assert.equal((await view()).rooms[0]?.size, 5);
  await call('adapt', '');
  assert.equal((await view()).card.mode, 'panel');
});

test('交友随幕落盘，私聊附件真实可读，独立回话挂到原来的分支，主笔按需接收', async () => {
  const { story, engine, call, view, log } = await open();
  const { backstage } = engine.mods;
  const first = await play(engine, story, '扫码', { prose: '你和阿棠互加了好友。', scene: { present: ['阿棠'] } });
  assert.equal((await view()).people.find((a) => a.name === '阿棠')?.friend, true, first.receipt);
  assert.equal(backstage.order(story, 'chat', ''), null);
  const keep = story.head;
  const gift = story.exchange.put({ name: '约定.txt', data: Buffer.from('在桥北的信箱见面。') });
  await call('send', { id: '阿棠', parts: [{ t: 'file', file: gift.id, text: gift.name }, '你收到了吗'] });
  assert.equal(story.exchange.tray().length, 0);
  const order = backstage.order(story, 'chat', 'test')!;
  const answer = (op: string, text?: string, id?: number) => engine.modTool('chat', { op, text, id }, order.order) as Promise<{ text: string }>;
  assert.match((await answer('open')).text, /桥北的信箱/);
  assert.match((await answer('file', '', gift.id)).text, /在桥北的信箱/);
  assert.equal(story.waiting(), null);
  const other = await play(engine, story, '再试', { prose: '午安。' }, { swipeOf: keep });
  assert.doesNotMatch(other.packet, /你收到了吗/);
  assert.match((await answer('say', '消息 阿棠｜在信箱旁等你\n记 事件（知情 阿棠、林越）：明天在码头见')).text, /办完了/);
  assert.equal(story.head, other.turn);
  assert.equal(log().phone().rooms.size, 0);
  story.db.set({ head_turn: keep });
  const next = await play(engine, story, '去赴约', { prose: '桥边刮风。' });
  assert.match(next.packet, /在信箱旁等你/);
  assert.match(engine.recall(story, { query: '你收到了吗' }), /知情 林越、阿棠/);
  assert.match(engine.recall(story, { query: '明天在码头见' }), /明天在码头见/);
  assert.doesNotMatch((await play(engine, story, '看表', { prose: '四点了。' })).packet, /在信箱旁等你/);
  engine.mods.set(story, { chat: { on: false } });
  assert.doesNotMatch(engine.recall(story, { query: '你收到了吗' }), /你收到了吗/);
  await assert.rejects(call('open'), /没有开/);
});

test('私聊、群和收藏留在本支，原样保存长消息，禁用后再启用仍可读', async () => {
  const { engine, story, call, view } = await open();
  await play(engine, story, '进门', { prose: '到了。', mods: { chat: '好友 阿棠\n申请 老周｜你好\n消息 阿棠｜来了？' } });
  const ask = (await view()).asks[0]!;
  await call('accept', ask.id);
  const id = await call('group', { name: '同学', members: ['阿棠', '老周'] });
  const text = '一起走'.repeat(2500);
  await call('send', { id, parts: [text] });
  const target = (await view()).rooms.find((r) => r.id === id)!;
  await call('fav', target.last!.id);
  engine.mods.set(story, { chat: { on: false } });
  engine.mods.set(story, { chat: { on: true } });
  assert.equal((await view()).fav[0]!.part?.text, text);
  await call('leave', { id, to: '老周' });
  assert.deepEqual((await view()).rooms.find((r) => r.id === id)!.members, ['@', '阿棠']);
  await call('recall', { id: target.last!.id });
  assert.equal((await view()).fav.length, 0);
  await call('block', { to: '阿棠', on: true });
  await assert.rejects(call('send', { id: '阿棠', parts: ['好'] }), /可联系/);
});

test('朋友圈在返回面板前过滤，隐藏评论不可猜号回复，自己发的内容能设范围与删除', async () => {
  const { story, engine, call, view, log } = await open();
  await engine.modTool('chat', { op: 'say', text: '好友 阿棠\n动态 阿棠｜小雨转晴\n评论 路人甲｜共同好友之外\n动态 阿棠｜私人照片｜仅自己可见' });
  const rows = log().entries();
  const other = rows.find((r) => r.kind === 'comment')!.id;
  const visible = await view();
  assert.equal(visible.posts.length, 1);
  assert.doesNotMatch(JSON.stringify(visible), /共同好友之外|私人照片/);
  await assert.rejects(call('comment', { id: other, text: '你好' }), /不可见/);
  await call('moment', { text: '海边', scope: { how: 'only', names: ['阿棠'] } });
  const mine = (await view()).posts[0]!;
  assert.equal(mine.vis, 'only:阿棠');
  await engine.modTool('chat', { op: 'say', text: '评论 #' + mine.id + ' 阿棠｜明天去吗' });
  const now = await view();
  assert.equal(now.updates, 1);
  await call('comment', { id: now.posts[0]!.comments[0]!.id, text: '下午去' });
  await call('like', { id: mine.id });
  assert.deepEqual((await view()).posts[0]!.likes, ['@']);
  await call('remove', { id: mine.id });
  assert.equal((await view()).posts.length, 1);
});

test('转账使用本卡的数值，余额不足不动状态与聊天，重复领取只入账一次', async () => {
  const engine = await pluggedWith([chat], 'atelier');
  const story = await newStory(engine, 'atelier');
  engine.mods.set(null, { chat: { on: true } });
  const call = (op: string, input?: unknown) => engine.mods.panel(story, 'chat', op, input);
  const view = () => call('open') as Promise<Snapshot>;
  const path = ['工坊', '资金'];
  const send = (sum: number) => call('transfer', { id: '露米', path, sum });
  const cash = () => (story.state(story.head) as any).工坊.资金;
  await call('add', ['露米']);
  assert.ok((await view()).wallets.some((x) => x.path.join('.') === '工坊.资金'));
  const start = cash();
  await assert.rejects(send(start + 1), /不足/);
  assert.equal((await view()).rooms.length, 0);
  await send(15);
  assert.equal(cash(), start - 15);
  await engine.modTool('chat', { op: 'say', text: '消息 露米｜转账 5 还你' });
  const line = (await view()).rooms[0]!.last!;
  assert.equal(line.part?.t, 'money');
  const get = () => call('transfer', { id: '露米', path, receive: line.id });
  const result = await Promise.allSettled([get(), get()]);
  assert.equal(result.filter((x) => x.status === 'fulfilled').length, 1);
  assert.equal(cash(), start - 10);
  engine.mods.set(story, { chat: { settings: { state: false } } });
  assert.equal((await view()).wallets.length, 0);
  await assert.rejects(send(1), /余额字段/);
});

test('幕间自行活动，分批到达，能读正文记忆，歌曲按会话归档', async () => {
  const { story, engine, call, log, view } = await open();
  engine.mods.set(story, { chat: { settings: { life: 'normal' } } });
  await play(engine, story, '下楼', { prose: '天亮了。', memory: '事件：忘了带伞' });
  const order = engine.mods.backstage.order(story, 'chat', 'probe')!;
  const ask = (op: string, text?: string) => engine.modTool('chat', { op, text }, order.order) as Promise<{ text: string }>;
  assert.match((await ask('open')).text, /忘了带伞/);
  assert.match((await ask('say', '好友 阿棠\n消息 阿棠｜我在楼下\n消息 阿棠｜歌 雨声\n动态 阿棠｜今天会下雨吗')).text, /办完了/);
  assert.ok(log().coming().length >= 3);
  assert.equal(story.waiting(), null);
  assert.equal(engine.mods.backstage.order(story, 'chat', 'probe'), null);
  log().release();
  const id = await call('queue', { id: '阿棠', song: { t: 'song', text: '风声', by: '' } });
  const songs = (await view()).rooms[0]!.songs;
  assert.equal(songs.length, 2);
  assert.equal(songs[1]?.id, id);
  assert.equal(songs[0]?.song.text, '雨声');
});

test('一起听只分享用户选中的节目元数据，播客与音乐区分，故事分支可追溯', async () => {
  const { call, view, engine, story } = await open();
  await call('add', ['阿棠']);
  await call('queue', { id: '阿棠', song: { t: 'song', source: 'podcast', text: '码头访谈 第三期', by: '主持人' } });
  assert.deepEqual((await view()).rooms[0]?.songs[0]?.song, { t: 'song', source: 'podcast', text: '码头访谈 第三期', by: '主持人' });
  assert.match(engine.recall(story, { query: '码头访谈' }), /播客.*码头访谈.*主持人/);
  await engine.modTool('chat', { op: 'say', text: '消息 阿棠｜播客 海边的一天 - 小舟 https://example.org/radio/1' });
  assert.deepEqual((await view()).rooms[0]?.songs[1]?.song, { t: 'song', episode: true, text: '海边的一天', by: '小舟', url: 'https://example.org/radio/1' });
  const order = engine.mods.backstage.order(story, 'chat', 'probe')!;
  const got = await engine.modTool('chat', { op: 'open' }, order.order) as { text: string };
  assert.match(got.text, /\[播客\] 码头访谈 第三期 · 主持人/);
  assert.equal(story.waiting(), null);
  await assert.rejects(call('cloud', 'unknown-command'));
});


test('活人通讯：自动注入角色 Lore、过滤无关与自产回声记忆、独立近况、公共防重与分模型', async () => {
  const engine = await pluggedWith([chat], 'album');
  const story = await newStory(engine, 'album');
  engine.mods.set(null, { chat: { on: true, settings: { life: 'normal', model: 'pro', worldModel: 'flash' } } });
  const call = (op: string, input?: unknown) => engine.mods.panel(story, 'chat', op, input);
  const { backstage } = engine.mods;
  await engine.modTool('chat', { op: 'say', text: '好友 阿棠\n好友 小满\n资料 阿棠｜网名 书屋阿棠｜状态 泡茶中\n资料 阿棠｜网名 书屋阿棠｜状态 泡茶中\n群 书屋日常｜阿棠、小满' });
  // Identical profile updates are silently deduplicated.
  assert.equal(new Log(story, story.head).entries().filter((r) => r.kind === 'profile').length, 1);

  await play(engine, story, '记下两件事', {
    prose: '书屋里飘着茶香。',
  });
  story.memory.remember(story.head, [
    { kind: 'event', text: '阿棠整理了旧书架', who: ['阿棠'] },
    { kind: 'event', text: '小满和老周在修怀表', who: ['小满', '老周'] },
    // Self-generated chat memory should not echo back into chat briefs.
    { kind: 'event', text: '阿棠在聊天里复读了旧书架', who: ['阿棠'], src: 'chat' },
  ], { user: '林越' });

  // Send a DM to 阿棠 and inspect her brief (DMs jump ahead of pending wakes).
  await call('send', { id: '阿棠', parts: ['今晚吃啥？'] });
  const dmOrder = backstage.order(story, 'chat', 'dm-tang')!;
  const dmOpen = (await engine.modTool('chat', { op: 'open' }, dmOrder.order) as { text: string }).text;
  assert.match(dmOpen, /活人通讯准则/, '私聊常驻活人准则');
  assert.match(dmOpen, /人物设定 · 阿棠[\s\S]*看店的，话少/, '多角色卡自动注入该角色 Lore');
  assert.match(dmOpen, /阿棠整理了旧书架/, '保留与该角色相关的记忆');
  assert.doesNotMatch(dmOpen, /小满和老周在修怀表/, '过滤与阿棠无关的他人事件记忆');
  assert.doesNotMatch(dmOpen, /阿棠在聊天里复读了旧书架/, '不回灌通讯自产记忆');
  assert.equal(engine.mods.staff(story, 'chat').model, 'pro', '私聊走私聊模型');

  // 阿棠 replies and records her off-screen life + cooldowns.
  const dmReply = await engine.modTool('chat', {
    op: 'say',
    text: '消息 阿棠｜刚煮了乌冬面\n近况 阿棠｜在做 擦柜台｜小事 惦记着去淘绝版推理书｜心情 悠闲｜避重复 旧书架、带伞',
  }, dmOrder.order) as { text: string };
  assert.match(dmReply.text, /办完了/);
  new Log(story, story.head).release();

  // Next message to 阿棠 receives her personal life snapshot & cooldowns.
  await call('send', { id: '阿棠', parts: ['听着挺香'] });
  const dmOrder2 = backstage.order(story, 'chat', 'dm-tang')!;
  const dmOpen2 = (await engine.modTool('chat', { op: 'open' }, dmOrder2.order) as { text: string }).text;
  assert.match(dmOpen2, /惦记着去淘绝版推理书/);
  assert.match(dmOpen2, /旧书架/);
  await engine.modTool('chat', { op: 'say', text: '消息 阿棠｜分你一碗？' }, dmOrder2.order);

  // Public wake sees existing friends, groups, life overview, recent DM peer names, and uses worldModel — without leaking DM text.
  new Log(story, story.head).add({ kind: 'wake', who: '', body: { reason: '幕间' }, src: 'player' });
  assert.equal(engine.mods.staff(story, 'chat').model, 'flash', '公共世界走独立世界模型');
  const pubOrder = backstage.order(story, 'chat', 'pub-world')!;
  const pubOpen = (await engine.modTool('chat', { op: 'open' }, pubOrder.order) as { text: string }).text;
  assert.match(pubOpen, /真实世界通讯准则/);
  assert.match(pubOpen, /已有好友[\s\S]*书屋阿棠/);
  assert.match(pubOpen, /群聊[\s\S]*书屋日常/);
  assert.match(pubOpen, /近期刚私聊过[\s\S]*阿棠/);
  assert.match(pubOpen, /各人近况[\s\S]*惦记着去淘绝版推理书/);
  assert.doesNotMatch(pubOpen, /今晚吃啥|刚煮了乌冬面|分你一碗/, '公共视角严禁泄漏私聊正文');
});

test('跨卡通用智能好感对接：自动避开派生表、日常平滑蓄力、灵魂深谈/告白直通、可配置档位与分支回滚', async () => {
  const engine = await pluggedWith([chat], 'harbor');
  const story = await newStory(engine, 'harbor');
  engine.mods.set(null, { chat: { on: true, settings: { life: 'quiet', state: true, affinity: 'smart' } } });
  const call = (op: string, input?: unknown) => engine.mods.panel(story, 'chat', op, input);
  const view = () => call('open') as Promise<Snapshot>;
  const { backstage } = engine.mods;
  const bond = () => Number((story.state(story.head) as any).人物.阿舟.好感);
  await call('add', ['阿舟']);
  const snap = await view();
  assert.equal(snap.affinities.find((a) => a.who === '阿舟')?.path.join('.'), '人物.阿舟.好感');
  assert.equal(bond(), 10);

  const chatOnce = async (playerText: string, agentLines: string) => {
    await call('send', { id: '阿舟', parts: [playerText] });
    const order = backstage.order(story, 'chat', 'dm-zhou')!;
    const opened = (await engine.modTool('chat', { op: 'open' }, order.order) as { text: string }).text;
    const reply = (await engine.modTool('chat', { op: 'say', text: agentLines }, order.order) as { text: string }).text;
    new Log(story, story.head).release();
    return { opened, reply };
  };

  // Routine chat: 2 pulses accumulate without jumping; 3rd pulse cashes in +1.
  const r1 = await chatOnce('早啊', '消息 阿舟｜早\n心意 阿舟｜微暖｜打招呼');
  assert.match(r1.opened, /好感现况[\s\S]*当前值":10/);
  assert.equal(bond(), 10);
  await chatOnce('给你带了热咖啡', '消息 阿舟｜谢了\n心意 阿舟｜微暖｜热咖啡');
  assert.equal(bond(), 10);
  const r3 = await chatOnce('天冷注意手伤', '消息 阿舟｜记着呢\n心意 阿舟｜微暖｜关心旧伤');
  assert.equal(bond(), 11, r3.reply);
  assert.match(r3.reply, /10→11/);

  // Diminishing returns: 2nd routine gain in the same turn requires 4 units (2 + 2), never hits a hard wall.
  await chatOnce('顺口聊聊码头趣事', '消息 阿舟｜哈哈\n心意 阿舟｜暖心｜投机');
  assert.equal(bond(), 11);
  await chatOnce('又接了个冷笑话', '消息 阿舟｜行啊你\n心意 阿舟｜暖心｜逗笑');
  assert.equal(bond(), 12);

  // Emotional milestones: soul-deep talk (+3) and confession (+5) both land naturally without artificial turn-1 lock.
  const deep = await chatOnce('其实我一直很怕失去重要的人', '消息 阿舟｜……我也是。\n心意 阿舟｜动容 +3｜深夜坦诚剖白');
  assert.equal(bond(), 15, deep.reply);
  const confess = await chatOnce('阿舟，我喜欢你，不是一时兴起', '消息 阿舟｜……笨蛋，我也一样。\n心意 阿舟｜心动 +5｜铺垫充分的线上告白');
  assert.equal(bond(), 20, confess.reply);

  // Duplicate identical milestone right away does not double-count.
  await chatOnce('真的吗', '消息 阿舟｜真的\n心意 阿舟｜心动 +5｜铺垫充分的线上告白');
  assert.equal(bond(), 20);

  // Negative milestone drops cleanly.
  await chatOnce('刚才开玩笑的', '消息 阿舟｜……\n心意 阿舟｜裂痕 -4｜拿真心开玩笑');
  assert.equal(bond(), 16);

  // Public wake cannot mutate affinity.
  new Log(story, story.head).add({ kind: 'wake', who: '', body: { reason: '幕间' }, src: 'player' });
  const pub = backstage.order(story, 'chat', 'pub-harbor')!;
  const pubRes = (await engine.modTool('chat', { op: 'say', text: '心意 阿舟｜心动 +5｜越权尝试' }, pub.order) as { text: string }).text;
  assert.match(pubRes, /公共视角不结算心意/);
  assert.equal(bond(), 16);

  // Configurable mode: open removes per-turn cap; off disables writes completely.
  engine.mods.set(story, { chat: { settings: { affinity: 'open' } } });
  await chatOnce('认真道歉并补上承诺', '消息 阿舟｜下不为例\n心意 阿舟｜心动 +8｜诚恳挽回');
  assert.equal(bond(), 24);
  engine.mods.set(story, { chat: { settings: { affinity: 'off' } } });
  await chatOnce('随便聊聊', '消息 阿舟｜嗯\n心意 阿舟｜心动 +5｜关闭时不生效');
  assert.equal(bond(), 24);
});


test('一起听完整闭环：邀请附言气泡、真听音频切片递送、定时陪听、静默切歌、本地音频附件与结束收尾', async () => {
  const { engine, story, call, view, log } = await open();
  const { backstage } = engine.mods;
  const fsMod = await import('node:fs');
  let cloudTitle = '潜在的なアイ';
  let cloudArtist = '13.3g';
  listenHub.setHooks({
    cloud: async () => ({
      installed: true, running: true, session: true,
      title: cloudTitle, artist: cloudArtist, album: '', state: 'Playing',
      controls: ['pause', 'next', 'previous'], rootPid: 1234, position: 12, duration: 210,
    }),
    snap: async (_sid, _rid, outPath) => {
      const wav = Buffer.alloc(44 + 32000, 0x10);
      fsMod.writeFileSync(outPath, wav);
      return { ok: true, path: outPath, bytes: wav.length, seconds: 10, activeSeconds: 9.5, rms: 0.12 };
    },
  });
  try {
    await call('add', ['阿棠']);

    // 0. Cancelling an unaccepted invite does not notify the agent.
    await call('listen.invite', { id: '阿棠', song: { t: 'song', text: '临时测试', by: '路人', source: 'music' } });
    const cancelRes = await call('listen.end', { id: '阿棠' }) as { cancelled?: boolean };
    assert.equal(cancelRes?.cancelled, true);
    let room = (await view()).rooms.find((r) => r.id === '阿棠')!;
    assert.equal(room.listen?.state, 'ended');
    assert.match(room.last?.note ?? '', /取消了一起听邀请/);

    // 1. Player sends a listen-together invite (one invite card, triggers character response).
    await call('listen.invite', { id: '阿棠', song: { t: 'song', text: '潜在的なアイ', by: '13.3g', source: 'music' } });
    await listenHub.pollCloud(story.id);
    room = (await view()).rooms.find((r) => r.id === '阿棠')!;
    assert.equal(room.listen?.state, 'invited');
    assert.equal(room.listen?.song.text, '潜在的なアイ');

    // 2. Character sees the invite (including real captured WAV clip!) and accepts with an inline reply.
    const inviteOrder = backstage.order(story, 'chat', 'listen-tang')!;
    const inviteBrief = (await engine.modTool('chat', { op: 'open' }, inviteOrder.order) as { text: string }).text;
    assert.match(inviteBrief, /\[一起听邀请\] 潜在的なアイ · 13\.3g/);
    assert.match(inviteBrief, /"状态":"待你同意"/);
    assert.match(inviteBrief, /真实音频样本[\s\S]*\.wav/, '简报携带网易云真实采音 WAV 路径');
    await engine.modTool('chat', { op: 'say', text: '一起听 阿棠｜同意｜行啊，刚戴上耳机' }, inviteOrder.order);
    log().release();
    room = (await view()).rooms.find((r) => r.id === '阿棠')!;
    assert.equal(room.listen?.state, 'active');
    assert.ok(room.listen!.startedAt > 0);
    assert.equal(room.last?.part?.text, '行啊，刚戴上耳机', '同意附言作为真实气泡展示，不再被吞掉');
    const sizeAfterAccept = room.size;

    // 3. Server-side cloud polling detects track switches silently: ZERO new bubbles and ZERO wakeups.
    cloudTitle = 'THERE IS A REASON';
    cloudArtist = '鈴木このみ';
    await listenHub.pollCloud(story.id);
    cloudTitle = '夜に駆ける';
    cloudArtist = 'YOASOBI';
    await listenHub.pollCloud(story.id);
    room = (await view()).rooms.find((r) => r.id === '阿棠')!;
    assert.equal(room.size, sizeAfterAccept, '后台切歌绝不向聊天区刷出任何新气泡或系统提示');
    assert.equal(room.listen?.song.text, '夜に駆ける');
    assert.deepEqual(room.listen?.history, ['潜在的なアイ · 13.3g', 'THERE IS A REASON · 鈴木このみ', '夜に駆ける · YOASOBI']);
    assert.equal(backstage.order(story, 'chat', 'listen-tang'), null, '切歌不触发多余后台调用');

    // 4. Periodic companion check-in wakes the character silently with the latest audio clip; character can reply 继续 without chatting.
    const pulsed = await listenHub.checkCompanion(story.id, true);
    assert.equal(pulsed, true);
    assert.equal((await view()).rooms.find((r) => r.id === '阿棠')!.size, sizeAfterAccept, '定时陪听脉冲不在聊天区显示任何提示');
    const pulseOrder = backstage.order(story, 'chat', 'listen-tang')!;
    const pulseBrief = (await engine.modTool('chat', { op: 'open' }, pulseOrder.order) as { text: string }).text;
    assert.match(pulseBrief, /定时陪听/);
    assert.match(pulseBrief, /夜に駆ける · YOASOBI/);
    assert.match(pulseBrief, /真实音频样本[\s\S]*\.wav/);
    await engine.modTool('chat', { op: 'say', text: '一起听 阿棠｜继续' }, pulseOrder.order);
    log().release();
    assert.equal((await view()).rooms.find((r) => r.id === '阿棠')!.size, sizeAfterAccept, '角色选「继续」安静听歌时不发多余消息');

    // 5. Normal chat during listen-together carries current track and fixes → 收件人 回 #编号.
    await call('send', { id: '阿棠', parts: ['这首节奏好快'] });
    const chatOrder = backstage.order(story, 'chat', 'listen-tang')!;
    const chatBrief = (await engine.modTool('chat', { op: 'open' }, chatOrder.order) as { text: string }).text;
    assert.match(chatBrief, /"状态":"进行中"/);
    assert.match(chatBrief, /"当前曲目":"夜に駆ける · YOASOBI"/);
    await engine.modTool('chat', { op: 'say', text: '消息 阿棠 → 林越 回 #1｜确实挺上头' }, chatOrder.order);
    log().release();
    assert.equal(log().phone().rooms.has('阿棠&林越 回'), false);
    assert.ok((await view()).rooms.find((r) => r.id === '阿棠')!.last?.part?.text?.includes('确实挺上头'));

    // 6. Ending an active listen-together notifies the character to wrap up naturally and stops capture/clips.
    const endRes = await call('listen.end', { id: '阿棠' }) as { cancelled?: boolean; tracks?: number };
    assert.equal(endRes?.cancelled, false);
    assert.equal(endRes?.tracks, 3);
    room = (await view()).rooms.find((r) => r.id === '阿棠')!;
    assert.equal(room.listen?.state, 'ended');
    assert.match(room.last?.note ?? '', /结束了一起听.*听了 3 首/);
    const endOrder = backstage.order(story, 'chat', 'listen-tang')!;
    assert.ok(endOrder, '结束进行中的一起听会通知对方自然收尾');
    await engine.modTool('chat', { op: 'say', text: '消息 阿棠｜行，那我也摘耳机了' }, endOrder.order);
    log().release();
    assert.equal((await view()).rooms.find((r) => r.id === '阿棠')!.last?.part?.text, '行，那我也摘耳机了');

    // 7. Local audio file invite passes the real file path to the character for direct listening.
    const audioGift = story.exchange.put({ name: '夜曲.wav', mime: 'audio/wav', data: Buffer.alloc(64, 0x20) });
    await call('listen.invite', { id: '阿棠', song: { t: 'song', text: '夜曲', by: '本地', file: audioGift.id } });
    const localOrder = backstage.order(story, 'chat', 'listen-tang')!;
    const localBrief = (await engine.modTool('chat', { op: 'open' }, localOrder.order) as { text: string }).text;
    assert.match(localBrief, /夜曲\.wav/, '本地音频一起听邀请把真实文件路径交给角色真听');
    await call('listen.end', { id: '阿棠' });
  } finally {
    listenHub.reset();
  }
});
