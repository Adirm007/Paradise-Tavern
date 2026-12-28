/** The panel end to end: from an empty shelf to a story with branches, rules of one's own, and an old log brought over. */
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import { CARDS, Ground, PAGE, wait } from './ground.mjs';
import { Stand } from './stand.mjs';

let room;
before(async () => { room = await Ground.open('panel'); });
after(() => room?.close());
const text = (selector) => room.ui(`document.querySelector(${JSON.stringify(selector)})?.innerText ?? ''`);
const place = (label) => room.tap('nav[aria-label="主导航"] button', { text: label });

test('书架还空着的时候，每个入口都说得清下一步', async () => {
  assert.match(await text('.pt-main'), /书架还等着第一本书[\s\S]*装订第一张卡/);
  assert.equal(await room.ui(`[...document.querySelectorAll('nav[aria-label="主导航"] button')].find((item) => item.textContent.includes('舞台')).disabled`), true, '没有故事时舞台不该能点');
  for (const [label, sign] of [['规矩', /沿用反重力默认/], ['工坊', /衣橱/], ['设置', /./]]) { await place(label); await room.until(`document.querySelector('.pt-main').innerText.length > 40`, `${label}有内容`); assert.match(await text('.pt-main'), sign); }
  await place('书库');
  await room.tap('.pt-hero button', { text: '装订第一张卡' });
  await room.until(`document.querySelector('.pt-main h1')?.textContent === '装订台'`, '到了装订台');
});

test('选一张卡，装订，挑开场，填名字，第一幕就在眼前', async () => {
  await room.chrome.files(`document.querySelector('.pt-intake input[type=file]')`, 'panel', [CARDS.harbor.file]);
  await room.until(`document.querySelector('.pt-intake').innerText.includes('装订好了')`, '卡片编译入库', 40_000);
  await room.fits('intake-done');
  await room.tap('.pt-intake button', { text: '开一段新故事' });
  await room.tap('.pt-opening', { nth: 1 });
  await room.write('.pt-start-form input[placeholder="故事里怎么叫你"]', '林越');
  await room.fits('start');
  await room.tap('.pt-start-form button', { text: '开始' });
  await room.until(`pt.desk.get().route.at === 'stage' && pt.desk.get().story?.turns.length === 1`, '进了舞台');
  const story = await room.ui(`({ user: pt.desk.get().story.user, prose: pt.desk.get().story.turns[0].blocks.map((item) => item.text).join(' ') })`);
  assert.equal(story.user, '林越');
  assert.match(story.prose, /门没有锁/, '用的是选中的那个开场');
  assert.doesNotMatch(story.prose, /<state>|剧情\.章节/, '状态块不会念给玩家听');
});

test('打字、回车，主笔写完，新的一幕自己亮起来，选项点了就送出', async () => {
  await room.tap('.pt-views [role=tab]', { text: '自带舞台' });
  await room.write('#send_textarea', '我推开灯塔的门，喊沈砚的名字。');
  await room.enterKey();
  const phrase = await room.said(1);
  assert.match(phrase, /^继续 T2 · TK-[0-9A-F]{8}$/);
  await room.until(`/已送到主笔案头/.test(document.querySelector('.pt-waiting')?.innerText)`, '等候条');
  assert.equal(await room.ui(`document.querySelector('#send_textarea').value`), '');
  const { packet } = await room.agent(phrase, { prose: '【灯塔 · 底层】\n\n楼梯往上转，没有灯。\n\n阿舟（压低声音）：「别喊。上面有人。」\n\n阿舟（心声）：『他要是真在上面，我该怎么开口。』', state: '主角.体力 -= 5\n人物.阿舟.好感 += 2', scene: { title: '第三层的灯', time: '清晨', place: '灯塔', present: ['阿舟'] }, memory: '事件：@林越 和 @阿舟 进了灯塔', choices: [{ label: '上楼看看', hint: '脚步放轻' }, { label: '先问阿舟' }] });
  assert.match(packet, /我推开灯塔的门/);
  await room.until(`pt.desk.get().story.turns.at(-1).depth === 2 && !pt.desk.get().story.staged`, '新一幕送达');
  await room.until(`document.querySelector('.pt-theatre')?.dataset.beat`, '剧场开演');
  await room.fits('theatre');
  for (let step = 0; step < 20 && (await room.ui(`document.querySelector('.pt-theatre').dataset.beat`)) !== 'end'; step += 1) { await room.tap('.pt-box-text'); await wait(40); }
  await room.until(`document.querySelectorAll('.pt-finale .pt-choice').length === 2`, '两个选项');
  await room.fits('theatre-end');
  await room.tap('.pt-finale .pt-choice > button:first-child', { text: '上楼看看' });
  const next = await room.said(2);
  await room.agent(next, { prose: '第三层的门从里面反锁着。\n\n阿舟：「让开点。」', state: '主角.体力 -= 3', scene: { place: '灯塔 · 三层', present: ['阿舟'] }, memory: '事件：门从里面反锁' });
  await room.until(`pt.desk.get().story.turns.at(-1).depth === 3 && !pt.desk.get().story.staged`, '第三幕送达');
});

test('书页、重写、翻回旧版、从时间线另走一条路，状态跟着一起走', async () => {
  await room.tap('.pt-top .pt-tap', { text: '换成书页' });
  await room.until(`document.querySelectorAll('.pt-turn').length === 3`, '三幕都在书页里');
  await room.fits('book');
  await room.tap('.pt-turn.last_mes .pt-tap', { text: '重写这一幕' });
  await room.tap('.pt-modal footer button', { text: '重写' });
  await room.agent(await room.said(3), { prose: '门自己开了。\n\n里面没有人，只有一盏还温着的灯。', state: '主角.体力 -= 1', scene: { place: '灯塔 · 三层' }, memory: '事件：门是开着的，灯还温着' });
  await room.until(`/第 2 版 \\/ 2/.test(document.querySelector('.pt-turn.last_mes')?.innerText)`, '两个版本');
  const strength = () => room.wire.app('sync', {}).then(({ story }) => story.state.主角.体力);
  assert.equal(await strength(), 54);
  await room.tap('.pt-turn.last_mes .swipe_left');
  await room.until(`/让开点/.test(document.querySelector('.pt-turn.last_mes')?.innerText)`, '翻回第一版');
  assert.equal(await strength(), 52, '数值回到那一版');
  await room.tap('.pt-marks button', { text: '时间线' });
  await room.until(`document.querySelectorAll('.pt-node').length === 4`, '时间线上四个节点');
  await room.fits('timeline');
  await room.tap('.pt-node[aria-label^="第二幕"], .pt-node[aria-label^="第 2 幕"]');
  await room.tap('.pt-node-card button', { text: '从这里继续' });
  await room.until(`pt.desk.get().story.turns.at(-1).depth === 2`, '回到第二幕');
  assert.equal(await strength(), 55);
});

test('案头十个抽屉，个个打得开、有话说、收得起', async () => {
  const names = await room.ui(`[...document.querySelectorAll('.pt-marks button')].map((item) => item.querySelector('span').textContent)`);
  assert.equal(names.length, 10);
  await room.chrome.key('Escape', 'Escape', 27);
  for (const name of names) {
    await room.tap('.pt-marks button', { text: name });
    await room.until(`(document.querySelector('.pt-drawer-body')?.innerText.length ?? 0) > 12 && !document.querySelector('.pt-drawer .pt-broken')`, `${name}抽屉有内容`);
    await room.fits(`drawer-${names.indexOf(name) + 1}`);
    await room.chrome.key('Escape', 'Escape', 27);
    await room.until(`!document.querySelector('.pt-drawer')`, `${name}抽屉收起`);
  }
});

test('自己的规矩：点两下建好、点一下换掉，不选就一个字也不加', async () => {
  await place('规矩');
  await room.tap('.pt-main button', { text: '新的一套' });
  await room.tap('.pt-starters button', { text: '留白短章' });
  await room.until(`document.querySelector('.pt-ruling') && !document.querySelector('.pt-modal')`, '新规矩在编辑');
  await room.tap('.pt-ruleset .pt-ruleset-main', { text: '留白短章' });
  await room.until(`pt.desk.get().library.prefs['prompt.active']`, '全局选中');
  await room.fits('house');
  const speak = async (line, count) => { await place('舞台'); await room.write('#send_textarea', line); await room.enterKey(); return room.said(count); };
  const { packet, ctx } = await room.agent(await speak('我在门口等了一会儿。', 4), { prose: '海风从破窗里进来。', scene: { place: '灯塔' }, memory: '事件：@林越 在门口等着' });
  assert.match(packet, /句子短，形容词少/, '规矩交到了主笔手里');
  await room.tap('.pt-top .pt-tap', { text: '快捷' });
  await room.tap('.pt-quick-panel [role=radio]', { text: '沿用反重力默认' });
  await room.until(`pt.desk.get().story.ownHouse`, '这段故事单独换成默认');
  await room.fits('quick');
  await room.chrome.key('Escape', 'Escape', 27);
  const second = await room.agent(await speak('我又敲了敲门。', 5), { prose: '没有人应。', scene: { place: '灯塔' }, memory: '事件：敲门没有人应' }, ctx);
  assert.doesNotMatch(second.packet, /句子短，形容词少/);
  assert.match(second.packet, /留白短章/, '同一个对话里，主笔知道这一套已经不用了');
});

test('导入的规矩自带开关：该关的一进来就关着，再导一次也不会把你调过的弄乱', async () => {
  const file = path.join(room.data, '夜航笔记.md');
  const bring = async (lines) => { writeFileSync(file, lines.join('\n')); await room.chrome.files(`document.querySelector('.pt-main input[type=file]')`, 'panel', [file]); };
  const saved = () => room.ui(`pt.desk.get().library.prompts.find((item) => item.name === '夜航笔记')?.blocks.map((item) => [item.title, item.on, item.place, item.group ?? ''].join('|'))`);
  await place('规矩');
  await bring(['# 夜航笔记', '> 备注：给自己看的', '', '## [x] 笔法', '多写声音。', '', '## [ ] 禁忌', '不写天气。', '', '## [x] 临场（每幕提醒）', '停在动作上。', '', '## (x) 篇幅 / 长文', '两千字。', '', '## ( ) 篇幅 / 短章', '三百字。']);
  await room.until(`document.querySelector('.pt-ruling')`, '导入后直接打开来看');
  assert.deepEqual(await saved(), ['笔法|true|base|', '禁忌|false|base|', '临场|true|turn|', '长文|true|base|篇幅', '短章|false|base|篇幅']);
  assert.match(await text('.pt-toasts'), /开着 3 段，关着 2 段/);
  await room.fits('rules');
  // One of a group: switching the short one on puts the long one away.
  await room.tap('.pt-block .pt-tick', { nth: 4 });
  await room.tap('.pt-block .pt-tick', { nth: 1 });
  await room.tap('.pt-ruling button', { text: '存下' });
  await room.until(`pt.desk.get().library.prompts.find((item) => item.name === '夜航笔记').blocks[4].on`, '改动存下了');
  assert.deepEqual(await saved(), ['笔法|true|base|', '禁忌|true|base|', '临场|true|turn|', '长文|false|base|篇幅', '短章|true|base|篇幅']);
  // The file changes and says nothing about switches this time: the words are renewed, the switches stay as they were set here.
  await bring(['# 夜航笔记', '', '## 笔法', '多写声音，少写颜色。', '', '## 禁忌', '不写天气。', '', '## 临场（每幕提醒）', '停在动作上。', '', '## 篇幅 / 长文', '两千字。', '', '## 篇幅 / 短章', '三百字。', '', '## [ ] 备用', '先放着。']);
  await room.until(`pt.desk.get().library.prompts.find((item) => item.name === '夜航笔记').blocks.length === 6`, '同名的就地更新');
  assert.deepEqual(await saved(), ['笔法|true|base|', '禁忌|true|base|', '临场|true|turn|', '长文|false|base|篇幅', '短章|true|base|篇幅', '备用|false|base|']);
  assert.equal(await room.ui(`pt.desk.get().library.prompts.filter((item) => item.name.startsWith('夜航笔记')).length`), 1, '没有多出一套重复的');
});

test('酒馆旧档从选文件到接着读，没说完的那句话也还在', async () => {
  const log = [
    { user_name: '林越', character_name: '雾港灯塔', create_date: '2025-03-01@10h00m00s', chat_metadata: {} },
    { name: '雾港灯塔', is_user: false, send_date: '2025-03-01', mes: '码头上起了雾。\n\n<state>\n剧情.章节: 序章\n主角.体力: 80\n</state>' },
    { name: '林越', is_user: true, send_date: '2025-03-01', mes: '我去找罗老板问船的事。' },
    { name: '雾港灯塔', is_user: false, send_date: '2025-03-01', mes: '罗老板没有抬头。\n\n<state>\n主角.体力: -10\n</state>', swipe_id: 1, swipes: ['罗老板笑了笑。\n\n<state>\n主角.体力: -2\n</state>', '罗老板没有抬头。\n\n<state>\n主角.体力: -10\n</state>'] },
    { name: '林越', is_user: true, send_date: '2025-03-01', mes: '那条船，是谁开走的？' },
  ];
  const file = path.join(room.data, '码头旧档.jsonl');
  writeFileSync(file, log.map((line) => JSON.stringify(line)).join('\n'));
  await place('书库');
  await room.tap('.pt-main button', { text: '迁入酒馆旧档' });
  await room.chrome.files(`document.querySelector('.pt-intake input[type=file]')`, 'panel', [file]);
  await room.until(`document.querySelector('.pt-intake').innerText.includes('搬好了')`, '旧档搬完', 20_000);
  await room.fits('import');
  assert.match((await text('.pt-facts')).replace(/\s+/g, ' '), /^2 幕 1 岔路/);
  await room.tap('.pt-intake button', { text: '接着玩' });
  await room.until(`pt.desk.get().route.at === 'stage' && pt.desk.get().story?.title === '码头旧档'`, '旧故事打开了');
  const { story } = await room.wire.app('sync', {});
  assert.equal(story.state.主角.体力, 70, '重放出当时的数值');
  await room.tap('.pt-views [role=tab]', { text: '自带舞台' });
  assert.equal(await room.ui(`document.querySelector('#send_textarea').value`), '那条船，是谁开走的？');
});

test('旧版留下的空白卷没有名字也没有卡：点开就能挑一本，从它的开局写起', async () => {
  // Older versions made such a file at every start, titled with its own number.
  const { library } = await room.wire.app('sync', {});
  const [pack] = library.packs;
  const id = 's_zzzzzzzz_0001';
  const file = (name) => path.join(room.data, 'sessions', `${name}.db`).replaceAll('\\', '/');
  const change = (name, sql) => { const db = new DatabaseSync(file(name)); db.exec(sql); db.close(); };
  change(library.active, `VACUUM INTO '${file(id)}'`);
  change(id, `DELETE FROM turns; UPDATE meta SET session_id = '${id}', title = '${id}', pack_id = '', pack_version = '', head_turn = 0, cfg = '{}'`);
  await room.enter();
  await place('书库');
  await room.tap('.pt-slot-main', { text: '未命名的一卷' });
  await room.until(`document.querySelector('.pt-cardless')`, '选卡页');
  assert.doesNotMatch(await text('.pt-app'), /s_zzzz/, '编号不会拿来当名字');
  await room.fits('cardless');
  await room.tap('.pt-cardless button', { text: '用这本开局' });
  await room.tap('.pt-start-form button', { text: '开始' });
  await room.until(`pt.desk.get().story?.id === '${id}' && pt.desk.get().story.turns.length === 1`, '第一幕');
  assert.equal(await room.ui(`pt.desk.get().story.title`), pack.title, '没起名就用卡名');
});

test('整段路走下来，浏览器一句抱怨也没有', () => { assert.deepEqual(room.complaints(), []); });

test('实验设置默认关、全局同步与本故事优先，重开面板继续沿用', async t => {
  const ui = await Ground.open('policy', { cards: ['letters'], width: 1440 });
  t.after(() => ui.close());
  const nav = text => ui.tap('nav[aria-label="主导航"] button', { text });
  const global = '[data-live-evolution="global"]';
  const local = '[data-live-evolution="story"]';
  const shown = (selector, effective, source) => ui.until(
    `document.querySelector('${selector}[data-effective="${effective}"][data-source="${source}"]:not(:disabled)')`, selector + ' ' + source + ' ' + effective);
  await nav('设置');
  await shown(global, false, 'global');
  assert.equal(await ui.ui(`document.querySelector('${global} input[aria-label="全局边玩边扩展"]').checked`), false);
  await ui.tap(global + ' .pt-switch');
  await shown(global, true, 'global');
  const story = await ui.story('letters', '青');
  const desk = () => ui.tap('.pt-marks button', { text: '故事' });
  await desk();
  await shown(local, true, 'global');
  const choose = async (value, effective, source) => {
    await ui.tap(local + ' input[value="' + value + '"]');
    await shown(local, effective, source);
    const saved = (await ui.wire.app('sync', { story })).story.liveEvolution;
    assert.deepEqual([saved.story, saved.effective, saved.source], [value, effective, source]);
  };
  await choose('off', false, 'story');
  await desk();
  await nav('规矩');
  await ui.tap('[role="tab"]', { text: '真本事' });
  await shown(global, true, 'global');
  await ui.tap(global + ' .pt-switch');
  await shown(global, false, 'global');
  await ui.enter();
  await desk();
  await shown(local, false, 'story');
  await choose('on', true, 'story');
  await choose('inherit', false, 'global');
  assert.deepEqual(ui.complaints(), []);
});

test('原卡楼层修改经真实页面桥迟到，只合并改动路径，扣款与新增字段保留', async t => {
  const ui = await Ground.open('late-page', { cards: ['atelier'], width: 1440 });
  t.after(() => ui.close());
  const story = await ui.story('atelier');
  await ui.ui(`pt.desk.setView('page')`);
  const hud = `[...document.querySelector('${PAGE}')?.contentDocument?.querySelectorAll('iframe') ?? []]
    .map(f => f.contentDocument?.querySelector('#hud')).filter(Boolean).at(-1)`;
  await ui.until(`${hud}?.innerText.includes('资金 100')`, '原卡状态栏读到余额');
  const request = ui.wire.request.bind(ui.wire);
  const release = Promise.withResolvers(), captured = Promise.withResolvers();
  const delivered = Promise.withResolvers();
  ui.wire.request = async (method, params) => {
    if (params?.arguments?.op !== 'page.state') return request(method, params);
    captured.resolve(params.arguments.args);
    await release.promise;
    const result = request(method, params);
    delivered.resolve(result);
    return result;
  };
  try {
    await ui.ui(`(() => {
      const win = ${hud}.ownerDocument.defaultView;
      win.updateVariablesWith(data => { data.stat_data.露米.心情 = '欢喜'; return data; },
        {type:'message', message_id:win.getCurrentMessageId()});
    })()`);
    await ui.chrome.until("host.calls.includes('page.state')", undefined, { what: '页面已提交楼层改动' });
    const sent = await captured.promise;
    assert.equal(sent.baseline.story, story);
    assert.ok(sent.opId);
    assert.equal(sent.tree, undefined);
    assert.deepEqual(sent.changes.map(c => [c.path, c.before, c.after]), [[['露米','心情'], '平静', '欢喜']]);
    const result = await ui.wire.tool('rp_patch_state', { state: '工坊.资金 -= 17\n订单.补单 = 9' });
    assert.equal(result.error, false, result.text);
    const fresh = await ui.wire.app('page.boot', { story });
    assert.ok(fresh.story.rev > sent.baseline.rev);
    assert.deepEqual([fresh.state.工坊.资金, fresh.state.订单.补单, fresh.state.露米.心情], [83, 9, '平静']);
    release.resolve();
    const { structuredContent: answer } = await delivered.promise;
    assert.ok(answer.ok, answer.error);
    assert.equal(answer.data.changed, 1);
    await ui.ui('pt.desk.sync()');
    const { state } = await ui.wire.app('page.boot', { story });
    assert.deepEqual([state.工坊.资金, state.订单.补单, state.露米.心情], [83, 9, '欢喜']);
    await ui.until(`${hud}?.innerText.includes('资金 83')`, '页面刷新后余额仍正确').catch(async error => {
      const values = await ui.ui(`(() => {
        const node = ${hud};
        const win = node?.ownerDocument.defaultView;
        return [pt.desk.get().story.state.工坊.资金, node?.innerText,
          win?.getVariables({ type:'message', message_id:win.getCurrentMessageId() }).stat_data.工坊.资金];
      })()`);
      throw new Error('面板、状态栏与原卡读值 ' + JSON.stringify(values), { cause: error });
    });
  } finally {
    release.resolve();
    ui.wire.request = request;
  }
  assert.deepEqual(ui.complaints(), []);
});

// An opening message, two scripts with overlapping labels and a disabled namesake.
// Both editions expose the original reading. Only the enhanced one adds a rule.
async function buttonPanel(ui, enhanced) {
  const file = path.join(ui.data, 'panel.json');
  const overlay = path.join(ui.data, 'overlay.json');
  const opening = ['```html', `<html><body>
    <button id="add">加一</button><output id="hud"></output>
    <script>
      const draw = () => document.querySelector('#hud').value = String(getVariables({system:'xiaobaix', scope:'state'}).count);
      draw();
      addEventListener('pt:refresh', draw);
      document.querySelector('#add').onclick = async () => {
        await eventEmit(getButtonEvent('加一'));
        document.body.dataset.done = 'yes';
      };
    </script></body></html>`, '```', '<state>', 'count: 0', 'left: 0', 'right: 0', '</state>'].join('\n');
  const script = (name, content, buttons, enabled = true) => ({
    type: 'script', name, content, enabled, button: { enabled: true, buttons },
  });
  const shared = { name: '同名', visible: true };
  const scripts = [
    script('甲', `
      eventOn(getButtonEvent('加一'), () => updateVariablesWith(v => { v.count += 1; return v; }, {system:'xiaobaix', scope:'state'}));
      eventOn(getButtonEvent('同名'), () => updateVariablesWith(v => { v.left += 1; return v; }, {system:'xiaobaix', scope:'state'}));
      eventOn(getButtonEvent('无工具栏'), () => updateVariablesWith(v => { v.count += 10; return v; }, {system:'xiaobaix', scope:'state'}));
      eventOn(getButtonEvent('加一'), () => { document.body.dataset.hit = 'yes'; });
      eventOnButton('显示', value => { document.body.dataset.shown = value; });
    `, [{ name: '加一', visible: false }, shared]),
    script('乙', `
      eventOn(getButtonEvent('同名'), () => updateVariablesWith(v => { v.right += 1; return v; }, {system:'xiaobaix', scope:'state'}));
    `, [shared]),
    script('停用', "eventOnButton('加一', () => {});", [{ name: '加一', visible: true }], false),
  ];
  writeFileSync(file, JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: {
    name: '计数器', first_mes: opening, extensions: { tavern_helper: { scripts } },
  } }));
  const meter = { id: 'meter', title: '读数', paths: ['count'], html: '<output data-pt-path="count"></output>' };
  writeFileSync(overlay, JSON.stringify({ spec: 'paradise-overlay/v1', mechanisms: [{
    id: 'counter', views: [meter],
    ...(enhanced && { initial: { bonus: 0 }, rules: [
      { kind: 'trigger', title: '附加记录', phase: 'button', set: { bonus: 'state.bonus + 1' } },
    ] }),
  }] }));
  const result = await ui.wire.tool('rp_compile_card', { path: file, overlay });
  assert.equal(result.error, false, result.text);
  const { installed, pack } = JSON.parse(result.text.split('\n').at(-1));
  assert.ok(installed, result.text);
  const { id: story } = await ui.wire.app('story.create', { packId: pack.id, version: pack.version, user: '青' });
  await ui.ui(`pt.desk.open(${JSON.stringify(story)})`);
  await showOpening(ui, story);
  const boot = await ui.wire.app('page.boot', { story });
  const [first, second] = boot.ui.scripts.filter(s => s.enabled);
  assert.equal(boot.pack.version, pack.version);
  return { story, pack, first: first.id, second: second.id };
}

const messageFrame = 'iframe[name^="TH-message--0--"]';
const pageWindow = `document.querySelector('${PAGE}')?.contentWindow`;
const messageWindow = `${pageWindow}?.document.querySelector('${messageFrame}')?.contentWindow`;
const scriptWindow = id => `${pageWindow}.document.querySelector('iframe[name^="TH-script--"][name$="--${id}"]').contentWindow`;
async function showOpening(ui, story) {
  await ui.until(`pt.desk.get().story?.id === ${JSON.stringify(story)}`, '打开计数器存档');
  await ui.ui("pt.desk.setView('page')");
  await ui.until(`pt.desk.get().page.report.story === ${JSON.stringify(story)} &&
    pt.desk.get().page.report.ready && ${messageWindow}?.document.querySelector('#add')`, '原卡开场消息帧和脚本已就绪');
}
const meterFrame = f => f.depth === 2 && f.url === 'about:srcdoc' && !f.name.startsWith('pt-page-');
async function reading(ui, count) {
  await ui.until(`${messageWindow}?.document.querySelector('#hud')?.value === '${count}' &&
    pt.desk.get().story.state.count === ${count}`, '原页状态栏和舞台同步读数 ' + count);
  await ui.chrome.until(`window.PT?.current?.fields.count === ${count} && document.querySelector('output').value === '${count}'`,
    meterFrame, { what: '动态视图读数 ' + count });
}

test('消息帧点击原卡隐藏按钮，等价版和增强版各落账一次，状态栏与动态视图重开一致', async t => {
  const ui = await Ground.open('message-buttons', { width: 1440 });
  t.after(() => ui.close());
  const records = [];
  for (const enhanced of [false, true]) {
    const { story, pack, first } = await buttonPanel(ui, enhanced);
    const calls = () => ui.chrome.eval("host.calls.filter(op => op === 'press').length");
    const before = await calls();
    assert.deepEqual(await ui.ui(`[${messageWindow}.getButtonEvent('加一'), ${pageWindow}.getButtonEvent('加一')]`),
      [first + '_加一', first + '_加一']);
    await ui.tap('.pt-dynamic nav button', { text: '读数' });
    await reading(ui, 0);
    await ui.tap('.pt-live button[title="收起玩法"]');
    await ui.tap('#add', { within: [PAGE, messageFrame] });
    await ui.until(`${messageWindow}.document.body.dataset.done === 'yes' &&
      ${scriptWindow(first)}.document.body.dataset.hit === 'yes'`, '消息帧等待完成且脚本帧同名监听已执行');
    await reading(ui, 1);
    assert.equal(await calls(), before + 1);
    const { state } = await ui.wire.app('page.boot', { story });
    assert.deepEqual([state.count, state.bonus], [1, enhanced ? 1 : undefined]);
    records.push({ story, pack, state });
  }
  assert.equal(records[0].pack.id, records[1].pack.id);
  assert.notEqual(records[0].pack.version, records[1].pack.version);
  assert.deepEqual(ui.complaints(), []);
  await ui.stand.stop();
  ui.stand = await Stand.start({ data: ui.data, home: path.join(ui.data, 'home'), width: 1440, offline: true });
  await ui.enter();
  for (const { story, pack, state } of records) {
    await ui.ui(`pt.desk.open(${JSON.stringify(story)})`);
    await showOpening(ui, story);
    const boot = await ui.wire.app('page.boot', { story });
    assert.equal(boot.pack.version, pack.version);
    assert.deepEqual(boot.state, state);
    await ui.tap('.pt-dynamic nav button', { text: '读数' });
    await reading(ui, 1);
  }
  assert.deepEqual(ui.complaints(), []);
});

test('消息帧按实时监听归属派发，保留自定义事件，同名须指定脚本且只改所选脚本', async t => {
  const ui = await Ground.open('button-target', { width: 1440 });
  t.after(() => ui.close());
  const { story, first, second } = await buttonPanel(ui, false);
  const read = async () => (await ui.wire.app('page.boot', { story })).state;
  const presses = [];
  const request = ui.wire.request.bind(ui.wire);
  ui.wire.request = (method, params) => {
    if (params?.arguments?.op === 'press') presses.push(params.arguments.args);
    return request(method, params);
  };
  const run = code => ui.ui(`(async (msg, a, b) => { ${code} })(${messageWindow}, ${scriptWindow(first)}, ${scriptWindow(second)})`);
  const before = await read();
  assert.deepEqual(await run(`
    await msg.eventEmit(msg.getButtonEvent('显示'), '开');
    const original = b.getScriptButtons();
    b.appendInexistentScriptButtons([{ name:'新按钮', visible:false }]);
    const key = msg.getButtonEvent('新按钮');
    b.replaceScriptButtons(original);
    return [a.document.body.dataset.shown, key, msg.getButtonEvent('新按钮')];
  `), ['开', second + '_新按钮', '_新按钮']);
  assert.deepEqual(await run(`
    const key = msg.getButtonEvent('临时_键');
    const seen = [];
    msg.eventOn(key, value => seen.push('自定义' + value));
    a.eventOnce(a.getButtonEvent('临时_键'), value => seen.push('脚本' + value));
    const found = msg.getButtonEvent('临时_键');
    await msg.eventEmit(key, 1);
    await msg.eventEmit(key, 2);
    return [key, found, msg.getButtonEvent('临时_键'), seen];
  `), ['_临时_键', first + '_临时_键', '_临时_键', ['脚本1', '自定义2']]);
  assert.deepEqual(presses, [], '纯页内监听没有引擎按钮');
  assert.deepEqual(await run(`
    const keys = [msg.getButtonEvent('同名'), a.getButtonEvent('同名'), b.getButtonEvent('同名'), a.getButtonEvent('同名', b.getScriptId())];
    await msg.eventEmit(keys[0]);
    return keys;
  `), ['_同名', first + '_同名', second + '_同名', second + '_同名']);
  await ui.until(`pt.desk.get().page.report.errors.some(s => /同名.*指定脚本编号/.test(s))`, '未指定目标时提示冲突');
  assert.equal(await ui.ui("pt.desk.host.press('同名')"), true, '歧义由原页报告，禁止舞台再次无目标投递');
  assert.deepEqual(presses, []);
  assert.deepEqual(await read(), before);
  await run("await msg.eventEmit('_无工具栏')");
  assert.equal((await read()).count, 10, '仅在 nativeButtons 声明也能执行');
  const snapshots = [];
  await run("await msg.eventEmit(msg.getButtonEvent('同名', b.getScriptId()))");
  snapshots.push(await read());
  await run("await msg.eventEmit(a.getScriptId() + '_同名')");
  snapshots.push(await read());
  await run("await b.eventEmit(b.getButtonEvent('同名'))");
  snapshots.push(await read());
  assert.equal(await ui.ui(`pt.desk.host.handle.press('同名', '${first}')`), true);
  snapshots.push(await read());
  assert.deepEqual(presses.map(p => [p.button, p.scriptId]), [
    ['无工具栏', first], ['同名', second], ['同名', first], ['同名', second], ['同名', first],
  ]);
  assert.equal(ui.complaints().length, 1);
  assert.match(ui.complaints()[0], /同名.*指定脚本编号/);
  assert.deepEqual(snapshots, [[0, 1], [1, 1], [1, 2], [2, 2]].map(([left, right]) => ({ ...before, count: 10, left, right })));
});
