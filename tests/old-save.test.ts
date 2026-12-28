/** An old log has to come out clean without costing a word, remember what it already knew, and be readable through piece by piece. */
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { byScene, digestView } from '../src/core/digest';
import type { ParadiseEngine } from '../src/core/engine';
import { whereabouts } from '../src/core/old-memory';
import { peopleOf, whoIn } from '../src/core/people';
import { readingText } from '../src/core/prose';
import type { Story } from '../src/core/story';
import { surveyLog, tidyReply, verbatim } from '../src/core/tidy';
import { bring as bringIn, readThrough } from '../src/server/old-saves';
import { readMessageProtocol } from '../src/shared/state-ops';
import { build, engineWith, newStory, play, tempDir, type CardName } from './kit';

type Dict = Record<string, any>;
const log = (metadata: Dict, ...rows: Dict[]): string => [{ user_name: '林越', character_name: '角色', create_date: '2024-3-9@21h14m03s', chat_metadata: metadata }, ...rows].map((row) => JSON.stringify(row)).join('\n');
const me = (mes: string, more: Dict = {}): Dict => ({ name: '林越', is_user: true, mes, ...more });
const them = (mes: string, more: Dict = {}): Dict => ({ name: '角色', is_user: false, mes, extra: {}, ...more });
async function bring(name: CardName, text: string) { const engine = await engineWith(name); const { id, report } = engine.importStory({ packId: name, text }); return { engine, story: engine.story(id), report }; }
const packIn = (engine: ParadiseEngine, id: string) => engine.packs.load(id, engine.packs.list().find((item) => item.id === id)!.version);
const line = (story: Story) => story.history(story.head);
const told = (story: Story, kind?: string) => story.memory.items(story.head).filter((item) => !kind || item.kind === kind);

// -- A log written the way presets have it ------------------------------------------------------------

const PASSAGES = Array.from({ length: 9 }, (_item, index) => `车窗外第 ${index + 1} 盏灯灭了。\n\n{售票员}「第 ${index + 1} 段记忆，收讫。」\n\n${index % 3 ? `林越把手套摘下来，又戴回去，数到 ${index + 7}。` : `<tunnel>隧道里有人哼第 ${index + 1} 支歌。</tunnel>`}`);
/** One reply with everything around it that a host of single replies asks for. */
const wrapped = (index: number, passage = PASSAGES[index]!) => [
  `<planning>\n要不要写 <UpdateVariable>？先想好 <main_text> 的第一句。第 ${index + 1} 轮。\n</planning>`,
  `<seat_check>\n第三节，${index + 2} 人。\n</seat_check>`,
  `<content>\n<chapter>第一夜</chapter>\n<clock>01:${20 + index}</clock>\n<main_text>\n<!-- 伏笔：票夹 -->\n${passage.replace('\n\n', `\n\n${index % 2 ? 'image###tram, night, lamp###\n' : ''}`)}\n</main_text>\n</content>`,
  `<backseat>\n后排的第 ${index + 1} 句闲话。\n</backseat>`,
  `<scene_summary>\n时间：10月3日 01:${20 + index}\n地点：第三节车厢\n剧情：林越交出第 ${index + 1} 段记忆，售票员在票上打了第 ${index + 1} 个孔。\n</scene_summary>`,
  `<weather_hint>有雾</weather_hint>`, '```\n心情：平静\n体力：80\n```', '<|end_of_turn|>',
].join('\n');
const tramLog = (change: (text: string, index: number) => string = (text) => text) => log({}, them('{{opening}}'), ...PASSAGES.flatMap((_item, index) => [me(`交出第 ${index + 1} 段记忆。`), them(change(wrapped(index), index))]));
async function tram(change?: (text: string, index: number) => string) {
  const engine = await engineWith('tram');
  const { raw } = packIn(engine, 'tram').openings[0]!;
  // The host leaves its own mark at the end of the card's greeting.
  const { id, report } = engine.importStory({ packId: 'tram', text: tramLog(change).replace('"{{opening}}"', JSON.stringify(`${raw}\n\n<StatusPlaceHolderImpl/>`)) });
  return { engine, story: engine.story(id), report };
}

describe('旧档清洗', () => {
  test('外壳、思考稿、注释、小结和画图提示都拆掉，正文逐字不动', async () => {
    const { story, report } = await tram();
    const turns = line(story);
    assert.equal(turns.length, 10);
    assert.deepEqual(turns.slice(1).map((turn) => turn.prose), PASSAGES);
    assert.ok(turns.slice(1).every((turn, index) => verbatim(wrapped(index), turn.prose)));
    assert.deepEqual(turns[3]!.info.parts, { chapter: '第一夜', clock: '01:22', seat_check: '第三节，4 人。', backseat: '后排的第 3 句闲话。' });
    assert.doesNotMatch(turns.map((turn) => readingText(turn.blocks) + turn.prose + turn.extra).join('\n'), /planning|UpdateVariable|scene_summary|weather_hint|image###|<\||伏笔|体力：80|main_text/);
    assert.deepEqual([turns[0]!.info.opening, turns[0]!.info.raw !== undefined, turns.slice(1).some((turn) => turn.info.raw !== undefined)], [turns[0]!.info.opening, true, false]);
    assert.ok(turns[0]!.info.opening, '末尾多了占位符也认得出这是卡的开场白');
    const lots = Object.fromEntries(report.tidy.marks.map((mark) => [mark.key, mark.lot]));
    assert.deepEqual(lots, { '<planning>': 'drop', '<seat_check>': 'keep', '<backseat>': 'keep', '<tunnel>': 'keep', '<scene_summary>': 'recap', '<weather_hint>': 'drop', 'draw:': 'drop', 'fence:': 'drop', '<!---->': 'drop', 'code:': 'drop' });
    assert.ok(report.tidy.marks.every((mark) => mark.sure && mark.why));
    assert.ok(report.tidy.after < report.tidy.before / 2);
    assert.equal(report.spared, 0);
  });

  test('旧小结记进记忆，时间补上日期，原卡页拿到的仍是带外壳的整段', async () => {
    const { story, report } = await tram();
    const events = told(story, 'event');
    assert.equal(events.filter((item) => /打了第 4 个孔/.test(item.text)).length, 1);
    const fourth = events.find((item) => /第 4 个孔/.test(item.text))!;
    assert.deepEqual([fourth.turn, fourth.place, fourth.who.sort()], [line(story)[4]!.id, '第三节车厢', ['售票员', '林越'].sort()]);
    assert.match(fourth.time, /10月3日 01:23/);
    assert.deepEqual(report.memory.sources, [{ name: '正文里的「scene_summary」', count: 9 }]);
    assert.equal(report.memory.standIns, 1, '只有没人写过小结的开场用原文顶着');
  });

  test('拿不准的记号留在原处并报出来；改判之后重新整理，记忆跟着换，别处不变', async () => {
    const odd = (text: string, index: number) => (index % 2 ? text.replace('车窗外', '<murmur>谁在念站名</murmur>\n\n车窗外') : text);
    const { engine, story, report } = await tram(odd);
    const mark = report.tidy.marks[0]!;
    assert.deepEqual([mark.key, mark.lot, mark.sure, mark.count], ['<murmur>', 'keep', false, 4]);
    assert.match(line(story)[2]!.prose, /^<murmur>谁在念站名<\/murmur>\n\n车窗外第 2/);
    const before = line(story).map((turn) => ({ id: turn.id, state: story.state(turn.id), scene: turn.scene }));
    const bare = await engine.tidyStory(story, { '<murmur>': 'bare' });
    assert.match(line(story)[2]!.prose, /^谁在念站名\n\n车窗外第 2/);
    assert.deepEqual(line(story).map((turn) => ({ id: turn.id, state: story.state(turn.id), scene: turn.scene })), before);
    assert.deepEqual([bare.tidy.marks.find((item) => item.key === '<murmur>')!.sure, engine.importOf(story).wishes], [true, { '<murmur>': 'bare' }]);
    await engine.tidyStory(story, { '<murmur>': 'aside', '<scene_summary>': 'drop' });
    assert.equal(line(story)[2]!.prose, PASSAGES[1]);
    assert.deepEqual(line(story)[2]!.info.asides, [{ name: 'murmur', text: '谁在念站名' }]);
    assert.ok(!told(story, 'event').some((item) => /个孔/.test(item.text)), '不要的小结也不再记着');
    assert.ok(told(story, 'event').length > 5, '没有小结时用原文里要紧的句子顶着');
  });

  test('亲手改过的一幕不动；续玩之后再整理，新旧都在；写到一半不整理', async () => {
    const { engine, story } = await tram();
    const turns = line(story);
    await engine.editTurn(story, turns[2]!.id, { prose: '这一段我自己重写过。' });
    const next = await play(engine, story, '我在第七站下车。', { prose: '站台上没有人。', memory: ['秘密（知情：林越）：第七站其实停过一次'] });
    const again = await engine.tidyStory(story);
    assert.deepEqual([again.tidy.untouched, line(story)[2]!.prose, story.head, story.turn(next.turn)!.prose], [1, '这一段我自己重写过。', next.turn, '站台上没有人。']);
    assert.deepEqual(line(story).slice(3, 10).map((turn) => turn.prose), PASSAGES.slice(2));
    assert.equal(told(story, 'secret').length, 1);
    assert.equal(told(story, 'event').filter((item) => /第 5 个孔/.test(item.text)).length, 1, '再整理一遍不会记成两份');
    const { token } = engine.stage(story, { action: '我回头看。' });
    await engine.begin({ token });
    await assert.rejects(async () => engine.tidyStory(story), /正在写/);
  });

  test('卡没有规定外壳时，看这份档自己的写法', () => {
    const layout = { frame: '', shells: [], parts: [], marks: [], covers: [] };
    const reply = (index: number) => `<details><summary>思考过程</summary>先想第 ${index} 句。</details>\n<story_text>\n【午夜 · 码头】\n沈遥数到 ${index}，把灯放下。\n\n[NOTES]这段给作者看，不要写进故事里，第 ${index} 条。[/NOTES]\n她说：「<b>别回头</b>。」\n\n他点头。\n</story_text>\n<details><summary>本章小结</summary>剧情：沈遥第 ${index} 次放灯。</details>`;
    const replies = Array.from({ length: 6 }, (_item, index) => reply(index));
    const habits = surveyLog({ layout, replies, wishes: { '[notes]': 'drop' } });
    const read = tidyReply(habits, replies[3]!);
    assert.equal(read.prose, '【午夜 · 码头】\n沈遥数到 3，把灯放下。\n\n她说：「<b>别回头</b>。」\n\n他点头。');
    assert.deepEqual(read.recaps, [{ name: '本章小结', text: '剧情：沈遥第 3 次放灯。' }]);
    assert.ok(verbatim(replies[3]!, read.prose));
    // A reply whose shell was never closed loses nothing either.
    assert.equal(tidyReply(habits, '<story_text>\n船没有来。\n他还在等。').prose, '船没有来。\n他还在等。');
    assert.equal(tidyReply(habits, '先想一想\n</think>\n雨停了。').prose, '雨停了。');
  });

  test('逐字核对：少了可以，改了、换了次序都不行', () => {
    const source = '灯灭了。\n<note>旁注</note>\n他站起来，说了一句话。';
    assert.ok(verbatim(source, '灯灭了。\n他站起来，说了一句话。'));
    assert.ok(verbatim('他说<i>好</i>。', '他说好。'));
    assert.ok(!verbatim(source, '灯灭了。\n他站起来，说了两句话。'));
    assert.ok(!verbatim(source, '他站起来，说了一句话。\n灯灭了。'));
  });

  test('思考稿里提到的协议标签不会把后面的正文吞掉', () => {
    const read = readMessageProtocol('<thinking>最后要写 <UpdateVariable> 吗？</thinking>\n门开了。\n<UpdateVariable>\n_.set(\'资金\', 1, 5);\n</UpdateVariable>');
    assert.match(read.text, /门开了。/);
    assert.deepEqual(read.ops.map((op) => [op.op, op.path]), [['set', ['资金']]]);
  });
});

// -- What the old chat already knew -------------------------------------------------------------------

describe('旧档里已有的记忆', () => {
  const plain = (count: number, more: (index: number) => Dict = () => ({}), from = 0) => Array.from({ length: count }, (_item, index) => [me(`第 ${index + from + 1} 次敲门。`), them(`沈遥第 ${index + from + 1} 次开门。沈遥看了看外面的雨。`, more(index + from))]).flat();

  test('自带总结与逐条小结：一份滚动的归成篇章，逐条的记回各自那一幕，出错的不收', async () => {
    const rolling = await bring('letters', log({}, them('开场。'), ...plain(6, (index) => ({ extra: index % 3 === 2 ? { memory: `到第 ${index + 1} 次敲门为止：沈遥答应替林越保管那封没有寄出的信，条件是不许问寄信人是谁。${'信还在抽屉里。'.repeat(index)}` } : {} }))));
    assert.deepEqual(told(rolling.story, 'arc').filter((item) => /保管那封没有寄出的信/.test(item.text)).length, 1, '只留最后那一份');
    assert.deepEqual(rolling.report.memory.sources, [{ name: '自带的总结', count: 2 }]);
    const each = await bring('letters', log({}, them('开场。'), ...plain(6, (index) => ({ extra: { qvink_memory: index === 4 ? { memory: '这一条其实是报错信息，不该收下', error: 'timeout' } : { memory: `沈遥把第 ${index + 1} 把伞借给林越，没有要押金。`, include: 'short' } } }))));
    const events = told(each.story, 'event');
    assert.deepEqual([1, 2, 3, 4, 6].map((n) => events.find((item) => item.text.includes(`第 ${n} 把伞`))?.turn), [1, 2, 3, 4, 6].map((n) => line(each.story)[n]!.id));
    assert.ok(!events.some((item) => /报错信息/.test(item.text)));
    assert.deepEqual(events.find((item) => /第 2 把伞/.test(item.text))!.who.sort(), ['沈遥', '林越'].sort());
  });

  test('记忆表格：每一行的变化都落在它变化的那一幕，拿掉的任务算了结', async () => {
    const cell = (uid: string, value: string) => ({ uid, data: { value } });
    const metadata = { sheets: [
      { uid: 'people', name: '角色特征表格', cellHistory: [cell('p0', ''), cell('p1', '角色名'), cell('p2', '性格'), cell('r1', ''), cell('a1', '沈遥'), cell('a2', '寡言'), cell('a3', '寡言，但开始信任林越')] },
      { uid: 'jobs', name: '任务表格', cellHistory: [cell('j0', ''), cell('j1', '任务'), cell('j2', '内容'), cell('t1', ''), cell('b1', '还伞'), cell('b2', '天晴之前把伞还回去')] },
    ] };
    const at = (index: number) => ({ hash_sheets: { people: [['p0', 'p1', 'p2'], ['r1', 'a1', index < 3 ? 'a2' : 'a3']], jobs: [['j0', 'j1', 'j2'], ...(index < 4 ? [['t1', 'b1', 'b2']] : [])] } });
    const { story } = await bring('letters', log(metadata, them('开场。'), ...plain(6, at)));
    const [person] = told(story, 'person');
    assert.match(person!.text, /寡言，但开始信任林越/);
    assert.deepEqual(told(story, 'person').length, 1, '同一行改过之后不留旧的');
    const early = story.memory.items(line(story)[2]!.id).find((item) => item.kind === 'person')!;
    assert.match(early.text, /性格.*寡言$|寡言$/);
    const quest = story.memory.items(story.head, { hidden: true }).find((item) => /还伞/.test(item.text))!;
    assert.equal(quest.status, 'done');
    assert.equal(story.memory.items(line(story)[3]!.id).find((item) => /还伞/.test(item.text))!.status, 'active');
  });

  test('分块存放的数据表：整表与逐行增量都读得出', async () => {
    const full = { main: { independentData: { sheet_0: { uid: 'sheet_0', name: '纪要表', content: [['row_id', '时间跨度', '地点', '纪要'], ['1', '第一天夜里', '老街', '沈遥收下了林越的信。']] }, sheet_1: { uid: 'sheet_1', name: '全局数据表', content: [['row_id', '当前地点'], ['1', '老街']] } } } };
    const grown = { main: { incrementalData: { d: { sheetUid: 'sheet_0', rowDeltas: [{ row_id: '2', op: 'insert', cells: ['2', '第二天清晨', '码头', '沈遥把信交给了船工。'] }] } } } };
    const { story } = await bring('letters', log({}, them('开场。'), ...plain(6, (index) => (index === 1 ? { TavernDB_ACU_IsolatedData: JSON.stringify(full) } : index === 4 ? { TavernDB_ACU_IsolatedData: grown } : {}))));
    const events = told(story, 'event');
    const [first, second] = [events.find((item) => /收下了林越的信/.test(item.text))!, events.find((item) => /交给了船工/.test(item.text))!];
    assert.deepEqual([first.turn, first.time, first.place], [line(story)[2]!.id, '第一天夜里', '老街']);
    assert.deepEqual([second.turn, second.time, second.place], [line(story)[5]!.id, '第二天清晨', '码头']);
    assert.ok(!told(story).some((item) => /当前地点/.test(item.text)), '只说眼下的表不是往事');
  });

  test('第二变量体系的故事总结：事件按楼层归位，关系、别名、设定都在', async () => {
    const json = {
      events: [{ title: '借伞', timeLabel: '雨夜', summary: '沈遥把伞借给林越，说不用还。(#1-4)', participants: ['沈遥', '林越'] }, { title: '还伞', timeLabel: '翌日', summary: '林越还了伞。(#9)', participants: ['林越', '沈遥'] }],
      characters: { relationships: [{ from: '沈遥', to: '林越', label: '开始信任', trend: '亲近' }] }, facts: [{ s: '旧码头', p: '状况', o: '早已封闭' }], characterAliases: [{ name: '沈遥', aliases: ['阿遥'] }],
    };
    const { story } = await bring('letters', log({ extensions: { LittleWhiteBox: { storySummary: { json, lastSummarizedMesId: 12 } } } }, them('开场。'), ...plain(6)));
    const events = told(story, 'event');
    assert.deepEqual([/借伞：/, /还伞：/].map((sign) => events.find((item) => sign.test(item.text))?.turn), [line(story)[2]!.id, line(story)[4]!.id]);
    const graph = story.memory.graph(story.head);
    const name = (id: number) => graph.nodes.find((node) => node.id === id)!.name;
    assert.ok(graph.edges.some((edge) => name(edge.from) === '沈遥' && name(edge.to) === '林越' && /开始信任/.test(edge.rel)));
    assert.ok(graph.nodes.find((node) => node.name === '沈遥')!.aliases.includes('阿遥'));
    assert.ok(told(story, 'fact').some((item) => /旧码头.*早已封闭/.test(item.text)));
  });

  test('正文里反复重写的现状清单：只记变化，不再出现的悬念算了结；空白的一页不收小结', async () => {
    const list = (rows: string[]) => `\n[STATE_LOG]\n【未决】\n${rows.map((row) => `- ${row}`).join('\n')}\n【态势】\n- 沈遥：守在门口，不肯让任何人进屋\n[/STATE_LOG]`;
    const rows = [them('', { extra: { leaf_note: { text: '还没有展开任何剧情，只是一张配置页。' } } }), ...plain(4).map((row, index) => (index % 2 ? { ...row, mes: row.mes + list(index < 5 ? ['谁寄出了那封没有署名的信', '码头的灯为什么彻夜不灭'] : ['码头的灯为什么彻夜不灭']) } : row))];
    const { story } = await bring('letters', log({}, ...rows));
    const quests = story.memory.items(story.head, { hidden: true }).filter((item) => item.kind === 'quest');
    assert.deepEqual(quests.map((item) => [item.text.slice(0, 5), item.status]).sort(), [['码头的灯为', 'active'], ['谁寄出了那', 'done']].sort());
    assert.equal(told(story, 'person').length, 1);
    assert.ok(!told(story).some((item) => /配置页/.test(item.text)));
    assert.ok(line(story).every((turn) => !turn.prose.includes('STATE_LOG')));
  });
});

describe('小说体也认得出人', () => {
  const novel = ['沈遥推开门。那名少女站在檐下，看了沈遥一眼。沈遥说：“进来吧。”', '顾怀山坐在窗边。怀山抬头，把茶推过去。沈遥笑了笑，没有接。那名少女低声说了一句话。', '沈遥看着雨，怀山说他要走了。顾怀山站起来，拿起伞。沈遥问：“去哪儿？”那个少女摇头。', '怀山没有回答。沈遥转身，把门关上。这名少女坐下了。怀山走进雨里，顾怀山没有回头。', '沈遥听见脚步声。怀山叹了口气。沈遥说不出话。少女抬头，看着他们。顾怀山又说了一遍。', '沈遥想起他的话。怀山笑着看她。沈遥点头。那名少女也点了点头。顾怀山走在最后。'];

  test('全名收下半个名字，泛称不算人名', () => {
    const people = peopleOf({ turns: novel.map((text) => ({ text, speakers: [] })), user: '林越', char: '角色', hints: ['顾怀山', '雨具'] });
    assert.deepEqual([people.names[0], people.names.slice(1).sort()], ['林越', ['沈遥', '顾怀山'].sort()]);
    assert.equal(people.forms.get('怀山'), '顾怀山');
    assert.deepEqual(whoIn('怀山把伞递给沈遥。', people), ['顾怀山', '沈遥']);
  });

  test('形容词、感官词与虚词结尾不会被当成人名；通读后会刷新导入时猜的在场名单', async () => {
    const noisy = [
      '她露出白皙的脸颊，白皙的手指轻敲桌面。她用余光瞥了一眼窗外，许是听错了，眼角余光又看了一眼。沈遥推开门。',
      '白皙的肩头微微一颤，白皙的嘴唇抿紧。他借着余光望过去，许是风声太大。沈遥说：“进来吧。”',
      '灯光照在白皙的手背上，白皙的脸庞泛起微红。她用余光盯着门缝，许是看花了。沈遥问：“谁在外面？”',
      '白皙的指尖收拢，她眼角余光扫过楼梯，许是有人经过。沈遥转身关上门。',
      '白皙的脸庞转向窗口，他顺着余光看向街角，许是雨停了。沈遥点头。',
    ];
    const people = peopleOf({ turns: noisy.map((text) => ({ text, speakers: [] })), user: '林越', char: '深夜来信！雨夜旧港的回响~' });
    assert.deepEqual(people.names, ['林越', '沈遥']);
    const { engine, story } = await bring('letters', log({}, them('开场。'), ...noisy.flatMap((text, index) => [me(`第 ${index + 1} 步`), them(text)])));
    const firstTurn = line(story)[1]!;
    story.setScene(firstTurn.id, { ...firstTurn.scene, present: ['余光', '白皙', '沈遥'] });
    await readThrough(engine, { story: story.id, way: 'whole' });
    await readThrough(engine, { story: story.id, part: 1, memory: '@2\n- 事件：@沈遥 推开门招呼林越\n- 人物：@沈遥 守门人' });
    assert.deepEqual(line(story)[1]!.scene.present, ['沈遥']);
  });

  test('没有任何小结的小说体旧档：在场的人、每一幕要紧的句子都记得', async () => {
    const { story, report } = await bring('letters', log({}, them('开场。'), ...novel.flatMap((text, index) => [me(`第 ${index} 步`), them(text)])));
    assert.equal(report.memory.standIns, 6);
    assert.deepEqual(line(story)[2]!.scene.present!.sort(), ['沈遥', '顾怀山'].sort());
    const found = story.memory.recall({ head: story.head, action: '我问怀山当年为什么走进雨里。', context: '', present: [], limit: 6, budget: 900 });
    assert.ok(found.hits.some((hit) => /走进雨里/.test(hit.item.text)));
  });

  test('写法各异的时间地点：标签、箭头、装饰符号、只有钟点', () => {
    assert.deepEqual(whereabouts(['📅 2031年4月2日 07:30 | 📍 旧码头 · 三号仓', '天气：小雨 12℃']), { time: '2031年4月2日 07:30', endTime: '2031年4月2日 07:30', place: '旧码头 · 三号仓', endPlace: '旧码头 · 三号仓' });
    const moved = whereabouts(['时间：4月2日 07:30 → 4月2日 09:10', '地点：旧码头 → 学堂']);
    assert.deepEqual([moved.time, moved.endTime, moved.place, moved.endPlace], ['4月2日 07:30', '4月2日 09:10', '旧码头', '学堂']);
  });
});

// -- Reading it through -------------------------------------------------------------------------------

describe('通读旧档', () => {
  const long = (index: number) => `${PASSAGES[index]}\n\n${`沈遥把第 ${index + 1} 只木箱搬上车，擦了擦手，说起海岸的事。`.repeat(200)}`;
  const start = async () => { const made = await tram((_text, index) => wrapped(index, long(index))); return { ...made, ask: (input: Dict) => readThrough(made.engine, { story: made.story.id, ...input }) }; };

  test('先报大小由玩家选；分段取、分段交，记回当时那一幕；同一段重交只留新的', async () => {
    const { engine, story, ask } = await start();
    const brief = await ask({});
    assert.match(brief, /whole：通读全文，约 \d\.\d 万字，分 4 段/);
    assert.match(brief, /notes：只读旧档自己留下的小结/);
    assert.equal(digestView(story), null);
    assert.match(await ask({ way: 'whole' }), /共 4 段，已读 0 段，还剩第 1～3 段/);
    const first = await ask({ part: 1 });
    assert.match(first, /第 1\/4 段 · @1～@4/);
    assert.match(first, /## @2　10月3日 01:20 · 第三节车厢/);
    assert.match(first, /旧小结（交回后由你写的替换）：林越交出第 1 段记忆/);
    assert.doesNotMatch(first, /planning|scene_summary/);
    await assert.rejects(ask({ part: 1, memory: '@2\n人物：沈遥 搬箱子的人' }), /还没有写下任何事件/);
    await assert.rejects(ask({ part: 4 }), /收尾要等前面都读完，还差第 1～3 段/);
    await assert.rejects(ask({ part: 9 }), /一共 4 段/);
    const back = await ask({ part: 1, memory: '@2\n- 事件：林越交出第一段记忆，沈遥搬上第一只木箱\n- 关系：沈遥→林越：觉得他可疑\n第 3 幕：\n- 秘密（知情：沈遥）：箱子里装的是别人的名字\n- 事件：沈遥说起海岸\n@99\n- 地点：海岸已经被水淹了\n篇章：林越上车，沈遥开始搬箱子。' });
    assert.match(back, /第 1\/4 段已记下：/);
    assert.match(back, /@99 不在这一段里，已记到 @4/);
    assert.match(back, /@1 没有留下记录/);
    const turns = line(story);
    const at = (pattern: RegExp) => told(story).filter((item) => pattern.test(item.text)).map((item) => item.turn);
    assert.deepEqual([at(/第一只木箱/), at(/别人的名字/), at(/水淹/)], [[turns[1]!.id], [turns[2]!.id], [turns[3]!.id]]);
    assert.deepEqual([at(/打了第 1 个孔/), at(/打了第 2 个孔/), at(/打了第 3 个孔/)], [[], [], [turns[3]!.id]], '写了事件的幕，旧小结让位；没写的留着');
    await ask({ part: 1, memory: '@2\n事件：重写过的第一幕\n关系：沈遥→林越：其实认得他' });
    assert.deepEqual([at(/第一只木箱/), at(/别人的名字/), at(/重写过的第一幕/)], [[], [], [turns[1]!.id]]);
    const ties = story.memory.graph(story.head).edges.filter((edge) => edge.told).map((edge) => edge.rel);
    assert.deepEqual(ties, ['其实认得他']);
    // The account of the old save says what is remembered today, not on the day it came in.
    const { counts, standIns } = engine.importOf(story).report!.memory;
    assert.deepEqual([counts.relation, counts.event, standIns], [1, told(story, 'event').length, told(story, 'event').filter((item) => item.src === 'auto').length]);
    // Saying the way again goes on; it does not start over.
    assert.match(await ask({ way: 'whole' }), /已读 1 段，还剩第 2、3 段/);
    assert.deepEqual([digestView(story)!.read, digestView(story)!.total], [1, 4]);
  });

  test('收尾合并两个名字、了结线索；之后再清理正文不动记忆', async () => {
    const { engine, story, ask } = await start();
    await ask({ way: 'whole' });
    await ask({ part: 1, memory: '@2\n事件：沈遥搬上第一只木箱\n线索：第七站到底停不停' });
    assert.match(await ask({ part: 2, memory: '@6\n事件：戴帽子的人向林越点头\n人物：@戴帽子的人 总坐在最后一排' }), /还剩 1 段。接着读第 3 段/);
    assert.match(await ask({ part: 3, memory: '@9\n事件：电车在第七站停了一次' }), /最后做收尾/);
    const last = await ask({ part: 4 });
    assert.match(last, /收尾/);
    const quest = told(story, 'quest').find((item) => /第七站/.test(item.text))!;
    assert.match(last, new RegExp(`#${quest.id}`));
    assert.match(await ask({ part: 4, memory: `别名：沈遥=戴帽子的人\n线索!>${quest.id}：停过一次` }), /整理完毕/);
    assert.equal(story.memory.items(story.head, { hidden: true }).find((item) => /第七站到底停不停|停过一次/.test(item.text) && item.kind === 'quest' && item.status === 'done') !== undefined, true);
    assert.ok(story.memory.graph(story.head).nodes.find((node) => node.name === '沈遥')!.aliases.includes('戴帽子的人'));
    const count = told(story).length;
    await engine.tidyStory(story, { '<tunnel>': 'bare' });
    assert.equal(told(story).length, count);
    assert.ok(line(story).every((turn) => !turn.prose.includes('<tunnel>')));
    assert.match(await ask({}), /已经整理完毕/);
  });

  test('只读旧小结；没有小结时说得明白；不是旧档的不给读', async () => {
    const { story, ask } = await start();
    await ask({ way: 'notes' });
    const text = await ask({ part: 1 });
    assert.match(text, /逐幕小结/);
    assert.doesNotMatch(text, /擦了擦手/);
    await ask({ part: 1, memory: '@3\n人物：@沈遥 沉默寡言' });
    assert.ok(told(story, 'event').some((item) => /打了第 2 个孔/.test(item.text)), '只读小结时小结本身留着');
    const bare = await bring('letters', log({}, them('开场。'), me('敲门'), them('沈遥开了门，看了一眼外面的雨。')));
    await assert.rejects(readThrough(bare.engine, { story: bare.story.id, way: 'notes' }), /没有留下小结/);
    const fresh = await newStory(bare.engine, 'letters');
    await assert.rejects(readThrough(bare.engine, { story: fresh.id }), /不是从旧档迁来的/);
  });

  test('交回的写法不拘一格', () => {
    assert.deepEqual(byScene('@2：事件：一\n第 3～4 幕\n- 事件：二\n【@5】\n无'), [{ scene: 2, entry: '事件：一' }, { scene: 4, entry: '- 事件：二' }]);
    assert.deepEqual(byScene([{ scene: 7, kind: 'event', text: '三' }]).map((item) => item.scene), [7]);
    assert.deepEqual(byScene('["@8","事件：四"]'), [{ scene: 8, entry: '事件：四' }]);
  });
});

// -- What the player has said beforehand ----------------------------------------------------------------

describe('一直成立的事', () => {
  test('旧档的作者注跟着来；短的每幕都带，长的每个新对话先读到', async () => {
    const { engine, story, report } = await bring('letters', log({ note_prompt: '{{user}}从不说谎。' }, them('开场。'), me('敲门'), them('门开了。')));
    assert.equal(report.standing, '林越从不说谎。');
    assert.equal((await play(engine, story, '进门。', { prose: '屋里没有灯。' })).packet.includes('林越从不说谎。'), true);
    assert.equal((await play(engine, story, '点灯。', { prose: '灯亮了。' })).packet.includes('林越从不说谎。'), true);
    const long = `这一局的前提：${'沈遥不知道信是谁寄的。'.repeat(20)}`;
    engine.setNote(story, long);
    assert.equal((await play(engine, story, '坐下。', { prose: '椅子响了一声。' })).packet.includes(long), true);
    assert.equal((await play(engine, story, '喝茶。', { prose: '茶是凉的。' })).packet.includes(long), false, '同一个对话里不重复送');
    assert.equal((await play(engine, story, '起身。', { prose: '他站起来。' }, { ctx: 'another-conversation' })).packet.includes(long), true, '换了对话再送一次');
    engine.setNote(story, '');
    assert.doesNotMatch((await play(engine, story, '出门。', { prose: '雨停了。' })).packet, /林越从不说谎|这一局的前提/);
  });
});

describe('开局面板里定下的设定', () => {
  test('第一幕当作行动来读，只送一次；之后换了对话先读到', async () => {
    const engine = await engineWith('radio');
    const panel = packIn(engine, 'radio').openings.find((item) => item.panel)!;
    const story = await newStory(engine, 'radio', panel.id);
    const setup = `我叫阿澈，转学生。${Array.from({ length: 30 }, (_item, index) => `第 ${index + 1} 条约定：天台的门不能锁。`).join('')}`;
    const sent = (packet: string) => packet.split('第 30 条约定').length - 1;
    const first = await play(engine, story, setup, { prose: '「你好。」', scene: { player: '阿澈' } });
    assert.equal(sent(first.packet), 1);
    assert.doesNotMatch(first.packet, /玩家在开局时定下的设定/);
    for (const action of ['坐下。', '听广播。', '看窗外。', '收拾书包。']) assert.equal(sent((await play(engine, story, action, { prose: '他没有说话。' })).packet), 0);
    const moved = await play(engine, story, '下楼。', { prose: '楼道里没有人。' }, { ctx: 'another-conversation' });
    assert.match(moved.packet, /玩家在开局时定下的设定/);
    assert.equal(sent(moved.packet), 1);
    assert.equal(sent((await play(engine, story, '出门。', { prose: '风很大。' })).packet), 0);
  });
});

// -- Handed over in conversation ------------------------------------------------------------------------

describe('放进书库', () => {
  const RULES = '# 夜班规矩\n> 备注：测试用\n\n## [x] 笔法\n句子短一些。\n\n## [ ] 禁忌\n不写结局。\n';

  test('规矩按文件里写的开关存下；改过再放进来，没写开关的照玩家拨过的', async () => {
    const engine: ParadiseEngine = await engineWith('letters');
    const file = path.join(tempDir('bring'), '夜班.md');
    writeFileSync(file, RULES);
    const said = bringIn(engine, { path: `"${file}"` });
    assert.match(said, /规矩《夜班规矩》已存好：共 2 段。\n\n开着：「笔法」\n关着：「禁忌」/);
    assert.match(said, /还没有启用/);
    const [preset] = engine.library.prompts();
    engine.library.savePrompt({ ...preset!, blocks: preset!.blocks.map((item) => ({ ...item, on: !item.on })) });
    const quiet = RULES.replace('短一些', '再短一些').replace(/\[[x ]\] /g, '');
    assert.match(bringIn(engine, { text: quiet, use: true }), /已更新，文件里没写明的开关照旧[\s\S]*开着：「禁忌」\n关着：「笔法」[\s\S]*现在用的就是这一套/);
    assert.match(bringIn(engine, { text: RULES.replace('短一些', '再短一些') }), /开着：「笔法」\n关着：「禁忌」/);
    assert.equal(engine.library.prompts().length, 1);
    assert.match(engine.library.prompts()[0]!.blocks[0]!.text, /再短一些/);
  });

  test('旧档自己认卡，认不出就把书库列出来；身份与读不懂的文件', async () => {
    const engine = await engineWith('letters', 'tram');
    const text = log({}, them('开场。'), me('敲门'), them('门开了。'));
    assert.throws(() => bringIn(engine, { text }), /看不出这段旧档接在哪张卡上[\s\S]*tram《末班电车》/);
    assert.throws(() => bringIn(engine, { text, pack_id: '没有这张' }), /书库里没有「没有这张」/);
    const named = text.replaceAll('"角色"', '"末班电车"');
    const said = bringIn(engine, { text: named, name: '那一夜' });
    assert.match(said, /旧档已迁成新故事《那一夜》[\s\S]*2 幕/);
    assert.match(said, /rp_digest\(\{ story: "s_/);
    assert.equal(engine.sessions().length, 1);
    assert.match(bringIn(engine, { kind: 'persona', name: '阿渡', text: '跑船的，左手少一根指头。' }), /已存进「身份」：阿渡/);
    assert.equal(engine.library.personas()[0]!.text, '跑船的，左手少一根指头。');
    assert.throws(() => bringIn(engine, { path: 'D:/没有/这个文件.jsonl' }), /找不到这个文件/);
    assert.throws(() => bringIn(engine, {}), /请给出 path/);
  });
});

test('卡带着版式时，迁进来的每一幕都能还原成它的整段写法', async () => {
  const { pack } = await build('tram');
  assert.ok(pack, '样卡能装订');
  const { story, engine } = await tram();
  const { replyOf } = await import('../src/core/reply');
  const whole = replyOf(packIn(engine, 'tram').layout, line(story)[2]!);
  assert.match(whole, /^<seat_check>第三节，3 人。<\/seat_check>\n\n<content>\n<chapter>第一夜<\/chapter>\n<clock>01:21<\/clock>\n<main_text>\n车窗外第 2 盏灯灭了。/);
  assert.match(whole, /<backseat>后排的第 2 句闲话。<\/backseat>$/);
});
