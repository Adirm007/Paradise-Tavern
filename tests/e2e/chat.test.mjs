import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Ground, PAGE } from './ground.mjs';

let room, story;
const sync = () => room.ui('pt.desk.sync()');
const has = (selector, word) => room.until(`document.querySelector(${JSON.stringify(selector)})?.innerText.includes(${JSON.stringify(word)})`, word);
const tell = async (text) => {
  const result = await room.wire.tool('rp_mod', { story, mod: 'chat', op: 'say', text });
  assert.equal(result.error, false, result.text);
  await sync();
};
before(async () => {
  room = await Ground.open('chat', { cards: ['phone'], global: true, courier: true });
  story = await room.story('phone');
  await room.ui("pt.desk.setView('stage')");
  await room.ui("pt.desk.setMods({chat:{on:true,settings:{delay:2}}})");
});
after(() => room?.close());

test('通讯 · 单栏与三栏，私聊和独立后台回话，连发不唤起正文', async () => {
  await tell([
    '18:10 好友 林思雨', '18:10 好友 顾遥', '群 周六去海边 ｜ 阿棠、顾遥、林思雨 ｜ 群主 顾遥',
    '18:10 消息 林思雨｜照片都发到相册了', '18:23 消息 顾遥｜链接 https://example.org 海边的展览',
    '18:45 消息 顾遥 @ 周六去海边｜明天几点出发？', '18:46 消息 林思雨 @ 周六去海边｜我都可以',
    '18:47 消息 阿棠 @ 周六去海边｜早上九点，车站集合吧', '19:03 消息 老周｜语音 9秒 到了记得叫我',
    '19:08 消息 阿棠｜你在家吗？', '消息 阿棠｜我刚好从面包店路过，给你带个可颂？',
    '19:10 消息 阿棠｜有杏仁的，还有巧克力的', '19:11 消息 阿棠｜还是热的，等我一会儿', '消息 阿棠｜语音 7秒 我在门口了',
  ].join('\n'));
  await room.tap('.pt-marks button', { text: '通讯' });
  await has('.pt-chat-scroll', '阿棠');
  await room.fits('side');
  await room.tap('.pt-chat-expand button');
  await room.tap('.pt-chat-item[data-id="阿棠"]');
  await has('.pt-chat-board', '面包店');
  await room.write('.pt-chat-input textarea', '好啊！要杏仁的');
  await room.enterKey();
  await has('.pt-chat-board', '好啊！要杏仁的');
  await room.fits('wide');
  assert.deepEqual((await room.faint()).filter((x) => x.includes('.pt-chat-')), [], '通讯文字与背景对比');
  await room.tap('.pt-chat-expand button');
  await room.size(400, 820);
  await room.until("document.querySelector('.pt-app').dataset.wide === 'false'", '切换窄屏');
  await room.until("document.querySelector('.pt-chat-home')", '窗口重排');
  if (!(await room.ui("!!document.querySelector('.pt-chat-board')"))) await room.tap('.pt-chat-item[data-id="阿棠"]');
  await has('.pt-chat-board', '面包店');
  await room.fits('narrow');
  await room.write('.pt-chat-input textarea', '我下楼来接你');
  await room.enterKey();
  await has('.pt-chat-board', '我下楼来接你');
  await room.until("pt.desk.get().story?.mods?.chat?.aide?.state === 'taken' || pt.desk.get().story?.mods?.chat?.aide?.sent", '收到后台口令');
  const conversations = [...room.app.talks.values()];
  assert.equal(conversations.length, 1);
  const line = conversations[0].said[0];
  assert.match(line.text, /^后台 chat · /);
  assert.match(line.told, /我下楼来接你/);
  const answer = await room.wire.tool('rp_mod', { story: line.text.split(' · ')[1], mod: 'chat', op: 'say', text: '消息 阿棠｜楼下见' });
  assert.equal(answer.error, false, answer.text);
  assert.equal(room.app.next(conversations[0].id).over, true);
  await has('.pt-chat-board', '楼下见');
  assert.equal(await room.ui('pt.desk.get().story.staged'), null);
  await room.until("pt.desk.get().story.mods.chat.aide.state === 'idle'", '第一批消息已处理');
  await room.write('.pt-chat-input textarea', '我带了两把伞');
  await room.enterKey();
  await room.until("pt.desk.get().story.mods.chat.aide.state === 'taken'", '同一位好友接到第二批消息');
  assert.equal(room.app.talks.size, 1, '下一批仍在原来的后台对话里');
  assert.equal(conversations[0].said.length, 2);
  const second = conversations[0].said[1];
  assert.notEqual(second.text, line.text);
  assert.match(second.told, /我带了两把伞/);
  assert.doesNotMatch(second.told, /通讯事件接口|我下楼来接你|楼下见/);
  const follow = await room.wire.tool('rp_mod', { story: second.text.split(' · ')[1], mod: 'chat', op: 'say', text: '消息 阿棠｜好，我在门口' });
  assert.equal(follow.error, false, follow.text);
  await has('.pt-chat-board', '好，我在门口');
  assert.equal(await room.ui('pt.desk.get().story.staged'), null);
  await room.tap('.pt-chat-back button');
  await room.fits('inbox');
  await room.tap('.pt-chat-item', { text: '周六去海边' });
  await has('.pt-chat-board', '集合');
  await room.fits('group');
});

test('通讯 · 动态、评论、同城和匿名发帖', async () => {
  await room.tap('.pt-chat-back button');
  await tell(['18:04 动态 林思雨｜周六见！', '18:20 动态 阿棠｜从巷子里绕了一圈，终于找到这家店了。刚出炉的可颂，咬一口掉一身酥皮。｜位置 河畔街',
    '评论 顾遥｜记得给我留一个', '评论 阿棠 回 顾遥｜给你带了两个', '赞 林思雨、顾遥',
    '帖子 本地生活｜作者 顾遥｜标题 周六有人一起看展吗？｜上午十点在东门碰面。', '回帖 林思雨｜我也去！',
    '帖子 问一问｜匿名 老周｜标题 老街那家修表铺搬到哪里了？｜旧址变成了面包店。', '回帖 阿棠｜搬到车站后面了'].join('\n'));
  await room.tap('.pt-chat-nav button', { text: '朋友圈' });
  await has('.pt-chat-post', '河畔街');
  await room.tap('.pt-chat-post footer [aria-label="赞"]');
  await room.until('document.querySelector(\'.pt-chat-post footer button[aria-pressed="true"]\')', '点赞');
  await room.fits('feed');
  await room.tap('.pt-chat-post footer [aria-label="评论"]');
  await room.write('.pt-chat-sheet textarea', '看着就好吃');
  await room.tap('.pt-chat-sheet .pt-chat-action');
  await has('.pt-chat-post', '看着就好吃');
  await room.tap('[aria-label="发动态"]');
  await room.write('.pt-chat-sheet textarea', '明天见');
  await room.tap('.pt-chat-sheet .pt-chat-action');
  await has('.pt-chat-post', '明天见');
  await room.tap('.pt-chat-nav button', { text: '同城' });
  await has('.pt-chat-thread', '修表铺');
  assert.doesNotMatch(await room.ui("document.querySelector('.pt-chat-thread').innerText"), /老周/);
  await room.fits('city');
  await room.tap('[aria-label="发帖"]');
  await room.write('.pt-chat-sheet input[placeholder="帖子标题"]', '问路');
  await room.write('.pt-chat-sheet textarea', '怎么去港口？');
  await room.tap('.pt-chat-sheet input[type=checkbox]');
  await room.tap('.pt-chat-sheet .pt-chat-action');
  await has('.pt-chat-thread', '问路');
  await room.tap('.pt-chat-sort button', { text: '我发的' });
  assert.match(await room.ui("document.querySelector('.pt-chat-thread').innerText"), /匿名/);
});
test('通讯 · 唯一默认主题，编辑、保存、导出、重新导入，作用域独立', async () => {
  await room.size(1280, 850);
  const settings = async () => {
    await room.ui("pt.desk.drawer(null); pt.desk.go({at:'mods'})");
    await has('.pt-chat-skins', '编辑代码');
  };
  await settings();
  await has('.pt-chat-models', '私聊模型');
  assert.equal(await room.ui("document.querySelectorAll('.pt-chat-models .pt-model-picker').length"), 2, '私聊与世界模型均支持精确模型和思考强度选择');
  assert.equal(await room.ui("document.querySelectorAll('.pt-chat-skins option').length"), 1);
  await room.ui("pt.desk.setMods({chat:{on:true}}, true)");
  await room.ui("pt.desk.setMods({chat:{on:false}})");
  await room.until("pt.desk.get().story.mods.chat.on && !pt.desk.get().library.mods.find(m=>m.id==='chat').on", '仅当前故事启用');
  await has('.pt-chat-skins', '编辑代码');
  await room.ui("pt.desk.setMods({chat:{on:true}})");
  await room.ui("pt.desk.setMods({chat:{on:null}}, true)");
  await room.tap('.pt-chat-skins button', { text: '编辑代码' });
  await room.write('.pt-modal input', '落日');
  await room.write('.pt-modal .cm-content', ':scope { --pt-chat-blue: #923149; } .pt-chat-bubble { letter-spacing: 2px; } body { color: red }');
  const color = "el => getComputedStyle(el).backgroundColor";
  const preview = "document.querySelector('.pt-chat-sample .pt-chat-mine .pt-chat-bubble')";
  await room.until("("+color+")("+preview+") === 'rgb(146, 49, 73)'", '代码实时生效');
  await room.fits('skin');
  assert.ok(await room.ui("document.querySelector('.pt-chat-sample').clientHeight > 140"));
  await room.tap('.pt-modal footer button', { text: '保存并使用' });
  await has('.pt-chat-skins', '导出主题包');
  await room.tap('.pt-chat-skins button', { text: '导出主题包' });
  await has('.pt-app', '落日.chat.json');
  const file = path.join(room.data, 'downloads', '落日.chat.json');
  assert.match(JSON.parse(readFileSync(file, 'utf8')).css, /#923149/);
  await room.chrome.files("document.querySelector('.pt-chat-skins input[type=file]')", 'panel', [file]);
  await room.until("document.querySelector('.pt-modal input')?.value === '落日'", '导入主题');
  await room.write('.pt-modal input', '落日副本');
  await room.tap('.pt-modal footer button', { text: '保存并使用' });
  await room.until("document.querySelectorAll('.pt-chat-skins option').length === 3", '副本已保存');
  await room.ui(`pt.desk.open(${JSON.stringify(story)})`);
  await room.tap('.pt-marks button', { text: '通讯' });
  await room.tap('.pt-chat-item[data-id="阿棠"]');
  await has('.pt-chat-board', '面包店');
  assert.equal(await room.ui("("+color+")(document.querySelector('.pt-chat-board .pt-chat-mine .pt-chat-bubble'))"), 'rgb(146, 49, 73)');
  assert.notEqual(await room.ui("getComputedStyle(document.body).color"), 'rgb(255, 0, 0)');
  await room.tap('.pt-chat-talk [aria-label="一起听"]');
  const fixture = path.join(room.data, '静音.wav');
  const wav = Buffer.alloc(44 + 16000);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(16000, 40);
  writeFileSync(fixture, wav);
  await room.chrome.files("document.querySelector('.pt-chat-sheet input[type=file]')", 'panel', [fixture]);
  await has('.pt-chat-board', '一起听邀请 · 静音');
  await has('.pt-chat-music', '等待同意');
  await tell('一起听 阿棠｜同意｜行啊，刚戴上耳机');
  await room.until("document.querySelector('.pt-chat-player audio')?.currentTime > 0", '同意后本地音频解码播放');
  await has('.pt-chat-board', '阿棠接受了邀请，正在一起听');
  await has('.pt-chat-board', '行啊，刚戴上耳机');
  assert.ok(await room.ui("!!document.querySelector('.pt-chat-music .pt-chat-pair')"), '显示双人头像');
  await room.fits('music');
  const countBeforeSwitch = await room.ui("document.querySelectorAll('.pt-chat-board .pt-chat-bubble').length");
  await room.tap('.pt-chat-talk [aria-label="一起听"]');
  await room.tap('.pt-chat-kind button', { text: '播客' });
  await room.write('.pt-chat-sheet input[aria-label="主播"]', '电台主持人');
  await room.fits('episode-picker');
  const episode = path.join(room.data, '港口访谈.wav');
  writeFileSync(episode, wav);
  await room.chrome.files("document.querySelector('.pt-chat-sheet input[type=file]')", 'panel', [episode]);
  await room.until("document.querySelector('.pt-chat-player audio[aria-label=港口访谈]')?.currentTime > 0", '静默切到播客并解码播放');
  await has('.pt-chat-music', '港口访谈');
  assert.equal(await room.ui("document.querySelectorAll('.pt-chat-board .pt-chat-bubble').length"), countBeforeSwitch, '切歌不往聊天区弹新气泡');
  await room.fits('episode');
  await room.tap('[aria-label="结束一起听"]');
  await has('.pt-chat-board', '听了 2 首');
  await room.tap('.pt-chat-talk [aria-label="故事通话"]');
  await room.write('.pt-chat-sheet textarea', '我到站了');
  await room.tap('.pt-chat-sheet button', { text: '说话' });
  await has('.pt-chat-transcript', '我到站了');
  await room.tap('.pt-chat-end');
  await has('.pt-chat-board', '语音通话');
  assert.equal(await room.ui('pt.desk.get().story.staged'), null);
  await settings();
  await room.ui("(() => {const select=document.querySelector('.pt-chat-skins select');select.value='';select.dispatchEvent(new Event('change',{bubbles:true}))})()");
  await room.until("!document.querySelector('.pt-chat-skins')?.innerText.includes('导出主题包')", '恢复默认');
});

if (process.env.PT_TEST_NETEASE === '1') test('本机网易云只读探针 · 展示曲目与播客切换，预览不分享', async () => {
  await room.ui(`pt.desk.open(${JSON.stringify(story)})`);
  await room.tap('.pt-marks button', { text: '通讯' });
  await room.tap('.pt-chat-expand button');
  await room.tap('.pt-chat-item[data-id="阿棠"]');
  await room.tap('.pt-chat-talk [aria-label="一起听"]');
  const size = () => room.ui("pt.desk.mod('chat','open').then(v=>v.rooms.find(r=>r.id==='阿棠').size)");
  const before = await size();
  await room.tap('.pt-chat-sheet button', { text: '网易云音乐' });
  await room.until("document.querySelector('.pt-chat-cloud select')?.options.length === 2", '读取正在播放的曲目');
  assert.ok(await room.ui("document.querySelector('.pt-chat-cloud b').innerText.length > 0"));
  await room.ui("(() => { const el=document.querySelector('.pt-chat-cloud select');el.value='podcast';el.dispatchEvent(new Event('change',{bubbles:true})) })()");
  await room.until("document.querySelector('.pt-chat-cloud select').value === 'podcast'", '切换播客');
  await room.until("document.querySelector('.pt-chat-cloud').innerText.includes('主播')", '播客分享说明');
  await room.tap('.pt-chat-item[data-id="顾遥"]');
  await room.until("!document.querySelector('.pt-chat-cloud')", '离开会话后播放器卸载');
  await room.tap('.pt-chat-item[data-id="阿棠"]');
  assert.equal(await room.ui("!!document.querySelector('.pt-chat-cloud')"), false);
  await room.tap('.pt-chat-talk [aria-label="一起听"]');
  await room.tap('.pt-chat-kind button', { text: '播客' });
  await room.tap('.pt-chat-sheet button', { text: '网易云音乐' });
  await room.until("document.querySelector('.pt-chat-cloud select')?.options.length === 2", '重新连接');
  assert.equal(await room.ui("document.querySelector('.pt-chat-cloud select').value"), 'podcast');
  await room.tap('[aria-label="断开一起听"]');
  assert.equal(await size(), before);
});

test('原卡独立手机按开关卸下和恢复，历史气泡保留', async () => {
  await room.ui(`pt.desk.drawer(null); pt.desk.open(${JSON.stringify(story)})`);
  await room.tap('.pt-views [role=tab]', { text: '原卡界面' });
  const page = `document.querySelector('${PAGE}')?.contentDocument`;
  const hasInput = `Array.from(${page}?.querySelectorAll('iframe')??[]).some(f=>f.contentDocument?.getElementById('line'))`;
  // The card renderer scopes class names with the custom- prefix.
  const bubble = `${page}?.querySelector('.mes_text .custom-phone-bubble')`;
  const original = async () => {
    await room.until(`pt.desk.get().page.state==='ready' && ${bubble}`, '原气泡');
    assert.deepEqual(await room.ui(`[...${bubble}.children].map(el=>el.textContent)`), ['阿棠', '你搬来了？']);
    assert.deepEqual(await room.ui("pt.desk.get().page.report.errors"), []);
  };
  await original();
  assert.equal(await room.ui(hasInput), false);
  await room.ui("pt.desk.setMods({chat:{on:false}})");
  await room.until(hasInput, '关掉通讯，原手机恢复');
  await original();
  await room.ui("pt.desk.setMods({chat:{on:true}})");
  await original();
  assert.equal(await room.ui(hasInput), false);
});
