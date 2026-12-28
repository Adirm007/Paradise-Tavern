/** Old chat logs: every branch, every number and every line has to arrive, whichever variable system wrote them. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import type { ParadiseEngine } from '../src/core/engine';
import type { Tree } from '../src/core/state';
import type { Story } from '../src/core/story';
import { engineWith, newStory, play, type CardName } from './kit';

type Dict = Record<string, any>;
const at = (tree: Tree, key: string): any => key.split('.').reduce<any>((node, part) => node?.[part], tree);
const log = (header: Dict | null, ...rows: Dict[]): string => [...(header ? [{ user_name: '林越', character_name: '角色', create_date: '2024-3-9@21h14m03s', chat_metadata: {}, ...header }] : []), ...rows].map((row) => JSON.stringify(row)).join('\n');
const me = (mes: string, more: Dict = {}): Dict => ({ name: '林越', is_user: true, is_system: false, send_date: 'March 9, 2024 9:15pm', mes, ...more });
const them = (mes: string, more: Dict = {}): Dict => ({ name: '角色', is_user: false, is_system: false, send_date: 'March 9, 2024 9:16pm', mes, extra: {}, ...more });
async function bring(name: CardName, text: string, title?: string) { const engine = await engineWith(name); const { id, report } = await engine.importStory({ packId: name, text, title }); return { engine, story: engine.story(id), report }; }
const lines = (story: Story) => story.db.all('SELECT line_no, line, turn_id, note FROM import_raw ORDER BY line_no');

describe('变量框架存档', () => {
  const tree = (gold: number, more: Dict = {}) => ({ stat_data: { 世界: { 日期: 2, 季节: '春', 天气: '雨' }, 工坊: { 等级: 1, 经验: 5, 声望: 6, 资金: gold }, 库存: { 月光草: 2 }, 露米: { 好感: 24, 心情: '高兴', 阶段: '学徒' }, 订单: {}, 配方: ['基础药剂'], ...more }, display_data: {}, schema: {} });

  test('逐楼变量快照、每个 swipe 各成分支、隐藏楼层与末尾行动都在', async () => {
    const text = log({ chat_metadata: { world_info: '私人补充书' } },
      them('铃铛响了一声。', { variables: [tree(100)] }),
      me('去进货。'),
      them('露米（点头）：「好。」\n<UpdateVariable>_.set(\'工坊.资金\', 100, 70);//进货</UpdateVariable>', { swipes: ['露米摇头。', '露米（点头）：「好。」\n<UpdateVariable>_.set(\'工坊.资金\', 100, 70);//进货</UpdateVariable>', '下雨了，没有出门。'], swipe_id: 1, variables: [tree(100), tree(70), tree(100, { 露米: { 好感: 20, 心情: '失望', 阶段: '学徒' } })], swipe_info: [{ send_date: 'March 9, 2024 9:16pm' }, { send_date: 'March 9, 2024 9:18pm' }, { send_date: 'March 9, 2024 9:20pm' }] }),
      { name: 'SillyTavern System', is_user: false, is_system: true, mes: 'Welcome', extra: { type: 'help' } },
      me('记账。', { is_system: true }), them('账本翻到新的一页。', { is_system: true, variables: { 0: tree(72) } }),
      me('打烊。'), me('等等，先锁后门。'));
    const { story, report } = await bring('atelier', text);
    assert.deepEqual([report.turns, report.branches, report.draft, report.user], [3, 2, '打烊。\n\n等等，先锁后门。', '林越']);
    const turns = story.history(story.head);
    assert.deepEqual(turns.map((turn) => turn.action), ['', '去进货。', '记账。']);
    assert.deepEqual(turns.map((turn) => at(story.state(turn.id), '工坊.资金')), [100, 70, 72]);
    assert.equal(turns[1]!.prose, '露米（点头）：「好。」');
    // What the reply looked like stays with the log; the scene itself carries nothing but the story.
    assert.equal(turns[1]!.info.raw, undefined);
    assert.match(lines(story).find((row) => row.turn_id === turns[1]!.id && /_\.set/.test(row.line))!.line, /UpdateVariable/);
    const family = story.siblings(turns[1]!.id).map((id) => story.turn(id)!);
    assert.deepEqual(family.map((turn) => turn.prose), ['露米摇头。', '露米（点头）：「好。」', '下雨了，没有出门。']);
    assert.equal(at(story.state(family[2]!.id), '露米.心情'), '失望');
    assert.equal(turns[1]!.at, new Date(2024, 2, 9, 21, 18).getTime());
    assert.ok(report.notes.some((note) => /私人补充书/.test(note)));
    assert.equal(lines(story).length, 9);
    assert.match(lines(story).find((row) => /Welcome/.test(row.line))!.note, /宿主自己的提示/);
    assert.equal(story.db.pref('ui:draft'), '打烊。\n\n等等，先锁后门。');
  });

  test('没有快照时按正文里的两种更新写法逐楼重算', async () => {
    const init = '<initvar>\n工坊:\n  等级: 1\n  经验: 0\n  声望: 5\n  资金: 200\n露米:\n  好感: 20\n  心情: 平静\n  阶段: 学徒\n库存:\n  月光草: 3\n</initvar>';
    const text = log(null, them(`开张。\n<UpdateVariable>${init}</UpdateVariable>`), me('卖药'),
      them("卖出一瓶。\n<UpdateVariable>\n<Analysis>x</Analysis>\n_.add('工坊.资金', 15);//卖药\n_.set('露米.心情', '平静', '高兴');\n_.insert('库存', '银砂', 2);\n</UpdateVariable>"), me('再卖'),
      them('又卖出一瓶。\n<UpdateVariable><JSONPatch>[{"op":"delta","path":"/工坊/资金","value":-40},{"op":"replace","path":"/露米/心情","value":"生气"},{"op":"remove","path":"/库存/月光草"},{"op":"insert","path":"/配方/-","value":"安眠香"}]</JSONPatch></UpdateVariable>'));
    const { story, report } = await bring('atelier', text);
    const states = story.history(story.head).map((turn) => story.state(turn.id));
    assert.deepEqual(states.map((state) => at(state, '工坊.资金')), [200, 215, 175]);
    assert.deepEqual(states.map((state) => at(state, '露米.心情')), ['平静', '高兴', '生气']);
    assert.deepEqual([at(states[1]!, '库存.银砂'), at(states[2]!, '库存.月光草'), at(states[2]!, '配方').at(-1)], [2, undefined, '安眠香']);
    assert.equal(report.replayed, 3);
  });

  test('迁入之后接着写：状态、守护与回忆都接得上', async () => {
    const rows: Dict[] = [them('铃铛响了一声。', { variables: [tree(100)] })];
    for (let index = 1; index <= 40; index += 1) rows.push(me(index === 6 ? '问老师傅地下室的事。' : `第 ${index} 天开店。`), them(index === 6 ? '老师傅（沉默）：「地下室的第三口锅，千万别点火。」' : `露米（笑）：「第 ${index} 位客人走了。」\n\n门外的雪化了一半。`, { variables: [tree(100 + index)] }));
    const { engine, story } = await bring('atelier', log(null, ...rows));
    assert.equal(at(story.state(story.head), '工坊.资金'), 140);
    assert.ok(story.memory.items(story.head).some((item) => item.kind === 'arc'));
    const next = await play(engine, story, '还记得老师傅说地下室的锅怎么了吗？', { prose: '你想起那句话。', state: '露米.好感 += 999' });
    assert.match(next.packet, /第三口锅/);
    assert.match(next.packet, /第 40 位客人/);
    // The card's own limit on a single change still holds for a story that came from elsewhere.
    assert.equal(at(story.state(story.head), '露米.好感'), 29);
  });
});

describe('第二变量体系存档', () => {
  test('楼层记录、检查点、旧写法与整段日志', async () => {
    const record = (ops: Dict[]) => ({ LittleWhiteBox_state2: { version: 2, entries: [{ ops }] } });
    const text = log({ chat_metadata: { extensions: { LittleWhiteBox: { stateLogV2: { floors: { 4: { ops: [{ op: 'set', path: '剧情.章节', value: '灯塔' }] } } }, stateCkptV2: { points: [{ floor: 6, variables: { 主角: { 体力: 33, 背包: ['灯塔钥匙'] }, 剧情: { 天数: 3, 章节: '灯塔' } } }] } } } } },
      them('雨从铁皮棚顶砸下来。\n<state>\n主角.体力: 80\n剧情.天数: 1\n剧情.章节: 序章\n人物.阿舟.好感: 10\n</state>'),
      me('去找阿舟'), them('他点头。\n<state>\n人物.阿舟.好感: +5\n主角.体力: -10\n主角.背包: +"旧船票"\n</state>', { extra: record([{ op: 'inc', path: '人物.阿舟.好感', delta: 5 }, { op: 'inc', path: '主角.体力', delta: -10 }, { op: 'push', path: '主角.背包', value: '旧船票' }]) }),
      me('上灯塔'), them('门开了。'),
      me('休息'), them('天亮了。\n<plot-log>\n[人物.阿舟]\n好感: 1\n</plot-log>'));
    const { story } = await bring('harbor', text);
    const states = story.history(story.head).map((turn) => story.state(turn.id));
    assert.deepEqual(states.map((state) => at(state, '主角.体力')), [80, 70, 70, 33]);
    assert.deepEqual(states.map((state) => at(state, '人物.阿舟.好感')).slice(0, 3), [10, 15, 15]);
    assert.ok(at(states[1]!, '主角.背包').includes('旧船票'));
    assert.deepEqual([at(states[2]!, '剧情.章节'), at(states[3]!, '剧情.天数')], ['灯塔', 3]);
    assert.ok(story.history(story.head).every((turn) => !/<state>|plot-log/.test(turn.prose)));
  });
});

describe('原生变量存档', () => {
  test('最后的聊天变量落在最新一幕，早先的按正文里的写法推算', async () => {
    const text = log({ chat_metadata: { variables: { 好感_千夏: '37', 路线: '天台', 主角背景: '转学生', LWB_SNAP: '{}' } } },
      them('放学铃响了。'), me('去天台'), them('千夏（笑）：「你来啦。」{{addvar::好感_千夏::5}}'), me('一起听广播'), them('[背景:天台]\n千夏（小声）：「最后一首歌。」'));
    const { story, report } = await bring('radio', text);
    const states = story.history(story.head).map((turn) => story.state(turn.id));
    assert.equal(at(states[1]!, '好感_千夏'), 5);
    assert.deepEqual([at(states[2]!, '好感_千夏'), at(states[2]!, '路线'), at(states[2]!, '主角背景'), 'LWB_SNAP' in states[2]!], [37, '天台', '转学生', false]);
    assert.ok(report.notes.some((note) => /只留有最后的数值/.test(note)));
    assert.doesNotMatch(story.turn(story.history(story.head)[1]!.id)!.prose, /addvar/);
  });
});

describe('文件本身的毛病', () => {
  test('坏行、BOM、CRLF、群聊与整份 JSON', async () => {
    const good = log({}, them('开场。', { name: '露米' }), them('老师傅咳了一声。', { name: '老师傅' }), me('嗯'), them('门关上了。', { name: '露米' })).split('\n');
    const broken = [`\uFEFF${good[0]}`, good[1], '{"name":"断掉的一行","mes":"写到一半', good[2], '[1,2]', good[3], good[4], '{"name":"空的"}'].join('\r\n');
    const { engine, story, report } = await bring('letters', broken);
    assert.equal(report.turns, 3);
    assert.ok(report.notes.some((note) => /3 行读不出来（第 3、5、8 行）/.test(note)), JSON.stringify(report.notes));
    assert.match(lines(story).find((row) => row.line_no === 3)!.line, /写到一半/);
    assert.deepEqual(story.history(story.head).map((turn) => turn.info.imported!.name), ['露米', '老师傅', '露米']);
    const whole = JSON.stringify(good.map((row) => JSON.parse(row)), null, 2);
    const second = engine.story((await engine.importStory({ packId: 'letters', text: whole })).id);
    assert.deepEqual(second.history(second.head).map((turn) => turn.prose), story.history(story.head).map((turn) => turn.prose));
    assert.throws(() => engine.importStory({ packId: 'letters', text: '{"user_name":"a","character_name":"b","chat_metadata":{}}' }), /没有任何可读的回复/);
    // A failed import leaves no half-made story behind.
    assert.equal(engine.sessions().length, 2);
  });

  test('两千行的长档几秒内迁完', { timeout: 60_000 }, async () => {
    const big = Object.fromEntries(Array.from({ length: 300 }, (_item, index) => [`角色${index}`, { 好感: index, 简介: '出身北方，擅长账目，说话慢。', 状态: '平静' }]));
    const rows: Dict[] = [them('开场。')];
    for (let index = 0; index < 1000; index += 1) rows.push(me(`第 ${index} 次行动`), them(`第 ${index} 段正文。阿舟（低声）：「风停了。」\n\n他把灯放在窗台上，望着远处的海。`, { variables: [{ stat_data: { ...big, 计数: index } }], swipes: undefined }));
    const started = performance.now();
    const { story, report } = await bring('atelier', log(null, ...rows));
    const took = performance.now() - started;
    assert.equal(report.turns, 1001);
    assert.equal(at(story.state(story.head), '计数'), 999);
    assert.ok(took < 30_000, `${Math.round(took)}ms`);
    const bytes = Number(story.db.one('SELECT SUM(LENGTH(state)) AS n FROM turns')!.n);
    assert.ok(bytes < 8_000_000, `状态共 ${Math.round(bytes / 1e6)} MB`);
  });
});

describe('导出再迁入', () => {
  for (const name of ['atelier', 'harbor', 'radio'] as const) test(`${name}：正文、行动、分支与状态一致`, async () => {
    const engine: ParadiseEngine = await engineWith(name);
    const story = await newStory(engine, name);
    const state = { atelier: ['工坊.资金 += 12', '工坊.资金 -= 5', '露米.好感 += 3'], harbor: ['主角.体力 -= 5', '主角.体力 -= 9', '人物.阿舟.好感 += 3'], radio: ['好感_千夏 += 3', '好感_千夏 -= 1', '主角背景 = 转学生'] }[name];
    await play(engine, story, '第一步', { prose: '一。\n\n「好。」', state: state[0] });
    const old = await play(engine, story, '第二步', { prose: '旧的二。', state: state[1] });
    await play(engine, story, '第二步', { prose: '新的二。' }, { swipeOf: old.turn });
    await play(engine, story, '第三步', { prose: '三。', state: state[2] });
    const { file } = engine.exportStory(story, 'jsonl');
    const back = engine.story((await engine.importStory({ packId: name, text: readFileSync(file, 'utf8') })).id);
    const shape = (one: Story) => one.history(one.head).map((turn) => ({ action: turn.action, prose: turn.prose, swipes: one.siblings(turn.id).map((id) => one.turn(id)!.prose), state: one.state(turn.id) }));
    assert.deepEqual(shape(back), shape(story));
    assert.equal(back.history(back.head)[0]!.info.opening, story.history(story.head)[0]!.info.opening);
  });
});
