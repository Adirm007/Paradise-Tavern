/** Memory over a long story: what was said early must still be found, by the right people, on the right branch. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { ParadiseEngine } from '../src/core/engine';
import { describeMemory, keySentences, readMemoryInput } from '../src/core/memory';
import type { Story } from '../src/core/story';
import { estimateTokens } from '../src/shared/text';
import { engineWith, newStory, play } from './kit';

const PEOPLE = ['周陶', '方小满', '贺临', '唐四', '苏眉', '老吴', '柳姨', '阿吉'];
const PLACES = ['茶馆', '药铺', '城门', '戏楼', '河堤', '当铺', '学堂', '粮仓'];
const DEEDS = ['为一车米和人争了半天', '说起早年跑船的旧事', '把账本翻出来对了一遍', '请大家喝了一壶新茶', '抱怨巡捕又来收钱', '修好了漏雨的屋檐', '收到一封没贴邮票的信', '赌输了一块怀表', '救下一只落水的猫', '跟隔壁吵得整条街都听见'];

/** Things said once, long ago, and the ways a player might come back to them much later. */
const PLANTED: { at: number; lines: string[]; scene?: { place?: string; time?: string }; asks: string[]; expect: RegExp }[] = [
  { at: 3, lines: ['事件：沈砚把铜钥匙交给林越，说它能打开灯塔底下的铁门'], asks: ['我拿出那把铜钥匙。', '还记得沈砚给我的钥匙是开哪扇门的吗？'], expect: /铜钥匙.*铁门/ },
  { at: 9, lines: ['人物：许婆婆左耳听不见，跟她说话要站在右边'], asks: ['我去找许婆婆说话。'], expect: /左耳听不见/ },
  { at: 14, lines: ['线索：信使答应在冬至夜回来取那只木箱'], asks: ['冬至夜到了，我把木箱搬到门口。'], expect: /信使.*冬至夜/ },
  { at: 22, lines: ['别名：顾行舟=顾先生、七爷', '人物：顾行舟是漕帮的账房，怕火'], asks: ['我点着火把去见七爷。'], expect: /账房，怕火/ },
  { at: 31, lines: ['设定：城里的井水每逢初一会变苦，药铺因此只在初二煎药'], asks: ['今天是初一，我去打井水。'], expect: /井水每逢初一/ },
  { at: 40, lines: ['事件：林越在破庙里向秦霜发誓，绝不把她的身世告诉任何人'], scene: { place: '破庙' }, asks: ['秦霜问我还记不记得在破庙发过的誓。'], expect: /发誓.*身世/ },
  { at: 58, lines: ['物品：半块虎符，藏在林越靴子的夹层里'], asks: ['我脱下靴子，摸出虎符。'], expect: /半块虎符/ },
  { at: 77, lines: ['关系：秦霜→顾行舟：杀父之仇', '事件：秦霜得知父亲死于顾行舟之手'], asks: ['我劝秦霜别去漕帮。'], expect: /父亲死于顾行舟/ },
  { at: 96, lines: ['地点：北山矿洞第三个岔口往左会塌方'], asks: ['我们进了矿洞，在第三个岔口停下。'], expect: /往左会塌方/ },
  { at: 131, lines: ['事件：许婆婆临终前托林越照看她的孙女阿芙'], asks: ['阿芙在门外等我。', '许婆婆最后托付过我什么？'], expect: /照看她的孙女阿芙/ },
];

function filler(index: number) {
  const pick = <T,>(items: T[], step: number): T => items[(index * step + Math.floor(index / items.length)) % items.length]!;
  const [a, b, place, deed] = [pick(PEOPLE, 3), pick(PEOPLE, 5), pick(PLACES, 7), pick(DEEDS, 3)];
  return { prose: `${place}里人不多。${a}${deed}，${b === a ? '旁人' : b}在一旁听着，没有插话。\n\n${a}（笑）：「第 ${index} 回了，还是老样子。」`, memory: [`事件：${a}在${place}${deed}（第 ${index} 回）`], scene: { place, time: `第 ${Math.ceil(index / 3)} 天`, present: [a, b] } };
}

async function longStory(turns: number): Promise<{ engine: ParadiseEngine; story: Story; packets: string[] }> {
  const engine = await engineWith('letters');
  const story = await newStory(engine, 'letters');
  const packets: string[] = [];
  for (let index = 1; index <= turns; index += 1) {
    const base = filler(index);
    const planted = PLANTED.find((item) => item.at === index);
    const done = await play(engine, story, `去${base.scene.place}转转。`, { prose: base.prose, memory: planted ? [...planted.lines, ...base.memory] : base.memory, scene: { ...base.scene, ...planted?.scene } });
    packets.push(done.packet);
  }
  return { engine, story, packets };
}

describe('长程', () => {
  test('240 幕之后：早年说过一次的事仍能想起，每幕花费不随篇幅增长', { timeout: 240_000 }, async () => {
    const { engine, story, packets } = await longStory(240);
    const missed: string[] = [];
    let spent = 0;
    let slowest = 0;
    const asks = PLANTED.flatMap((item) => item.asks.map((ask) => ({ ask, expect: item.expect })));
    for (const { ask, expect } of asks) {
      const started = performance.now();
      const found = story.memory.recall({ head: story.head, action: ask, context: '茶馆里人不多。', present: ['周陶'], limit: 12, budget: 1400 });
      slowest = Math.max(slowest, performance.now() - started);
      const text = found.hits.map((hit) => describeMemory(hit.item)).join('\n');
      const rank = found.hits.findIndex((hit) => expect.test(hit.item.text));
      if (rank < 0 || rank > 4) missed.push(`${ask}（第 ${rank + 1} 位）\n${text}`);
      spent += estimateTokens(text);
    }
    assert.deepEqual(missed, []);
    assert.ok(spent / asks.length < 900, `平均每次回想 ${Math.round(spent / asks.length)} tokens`);
    assert.ok(slowest < 400, `最慢一次 ${Math.round(slowest)}ms`);

    // Same conversation all the way: a late turn costs what an early one did.
    const size = (from: number, to: number) => packets.slice(from, to).reduce((sum, text) => sum + estimateTokens(text), 0) / (to - from);
    const [early, late] = [size(10, 40), size(200, 240)];
    assert.ok(late < early * 1.35 + 80, `早期 ${Math.round(early)}，晚期 ${Math.round(late)}`);
    assert.ok(late < 1200, `晚期每幕 ${Math.round(late)} tokens`);

    // A conversation that starts from nothing still fits everything standing into a small opening.
    const { token } = engine.stage(story, { action: '我拿出那把铜钥匙。' });
    const fresh = await engine.begin({ token, full: true });
    assert.match(fresh.text, /此前篇章/);
    assert.match(fresh.text, /铜钥匙.*铁门/);
    assert.match(fresh.text, /信使.*冬至夜/);
    assert.ok(estimateTokens(fresh.text) < 9000, `${estimateTokens(fresh.text)} tokens`);

    const items = story.memory.items(story.head);
    const arcs = items.filter((item) => item.kind === 'arc');
    assert.ok(arcs.length >= 10);
    assert.ok(arcs.every((arc) => arc.parts.length === 20));
    assert.equal(new Set(arcs.flatMap((arc) => arc.parts)).size, arcs.length * 20);
    // What an arc folded away is still an item of its own, word for word.
    assert.ok(items.some((item) => item.status === 'archived' && /铜钥匙/.test(item.text)));
  });

  test('只说“继续”不会翻出一堆旧事；问起往事会附上当时的原文', async () => {
    const { story } = await longStory(45);
    const idle = story.memory.recall({ head: story.head, action: '继续', context: '茶馆里人不多。', present: [], limit: 12 });
    assert.equal(idle.mode, 'idle');
    assert.ok(idle.hits.length <= 4);
    const back = story.memory.recall({ head: story.head, action: '还记得第 5 回的时候说过什么吗？', context: '', present: [] });
    assert.equal(back.mode, 'look-back');
    // Digits glued to Han text are words of their own.
    assert.ok(story.memory.passages(story.head, '第31回').some((item) => /第 31 回/.test(item.text)));
    assert.ok(back.passages.some((item) => /第 5 回/.test(item.text)), JSON.stringify(back.passages));
  });
});

describe('写入与更新', () => {
  test('行语法、对象与写坏的输入', () => {
    const { items, errors } = readMemoryInput('事件：@林越 点灯\n线索!>3：钥匙找到了\n秘密（知情：阿舟、沈砚）：地窖里有人\n人物>#4,#5：阿舟是沈砚的弟弟\n嗯');
    assert.deepEqual(items.map((item) => item.kind), ['event', 'quest', 'secret', 'person']);
    assert.deepEqual([items[0]!.who, items[1]!.done, items[1]!.replaces, items[2]!.known_by, items[3]!.replaces], [['林越'], true, [3], ['阿舟', '沈砚'], [4, 5]]);
    assert.equal(errors.length, 1);
    const objects = readMemoryInput([{ kind: 'fact', text: '海图画错了', weight: 9, known_by: [] }, { kind: '不存在', text: 'x' }, { kind: 'item' }]);
    assert.equal(objects.items[0]!.weight, 5);
    assert.deepEqual(objects.items[0]!.known_by, []);
    assert.equal(objects.errors.length, 2);
    // The words people reach for all land in the right drawer; a label nobody defined is still something that happened.
    const kinds = readMemoryInput('未决：谁拿走了灯油\n悬念：井里的声音\n约定：@阿舟 周五在码头见\n承诺：替她保密\n纪要：昨夜停电\n势力：渔会不欢迎外人\n天气：起雾了').items.map((item) => item.kind);
    assert.deepEqual(kinds, ['quest', 'quest', 'quest', 'quest', 'event', 'fact', 'event']);
  });

  test('汉字紧贴 @幕号、分号与认知附注、无人知晓与多人关系都拆洗干净', async () => {
    const { items } = readMemoryInput([
      '事件：该伏笔于@56初次兑现，由@阿舟 记在账本里',
      '秘密（知情：阿舟；沈砚怀疑；林越仅觉反常）：地窖钥匙藏在灯座下',
      '秘密（知情：无人）：真正的信早已烧毁',
    ].join('\n'));
    assert.equal(items[0]!.text, '该伏笔于第 56 幕初次兑现，由阿舟 记在账本里');
    assert.deepEqual(items[0]!.who, ['阿舟']);
    assert.deepEqual(items[1]!.known_by, ['阿舟', '沈砚', '林越']);
    assert.deepEqual(items[2]!.known_by, []);

    const engine = await engineWith('letters');
    const story = await newStory(engine, 'letters');
    await play(engine, story, '一', {
      prose: '。。。',
      memory: [
        '事件：该伏笔于@56初次兑现，由@阿舟 记在账本里',
        '秘密（知情：阿舟；沈砚怀疑；林越仅觉反常）：地窖钥匙藏在灯座下',
        '秘密（知情：无人）：真正的信早已烧毁',
        '关系：阿舟、沈砚→局长：共同隐瞒',
      ],
    });
    const graph = story.memory.graph(story.head);
    const names = graph.nodes.map((node) => node.name).sort();
    assert.ok(!names.some((name) => /56|怀疑|反常|无人|、|；/.test(name)), JSON.stringify(names));
    assert.deepEqual(names, ['局长', '林越', '沈砚', '阿舟']);
    const name = (id: number) => graph.nodes.find((node) => node.id === id)!.name;
    assert.deepEqual(
      graph.edges.filter((edge) => edge.told).map((edge) => `${name(edge.from)}→${name(edge.to)}:${edge.rel}`).sort(),
      ['沈砚→局长:共同隐瞒', '阿舟→局长:共同隐瞒'],
    );
    const secrets = story.memory.items(story.head).filter((item) => item.kind === 'secret');
    assert.deepEqual(secrets.find((item) => /地窖钥匙/.test(item.text))!.knowers.sort(), ['林越', '沈砚', '阿舟']);
    const sealed = secrets.find((item) => /早已烧毁/.test(item.text))!;
    assert.equal(sealed.vis, 'sealed');
    assert.deepEqual(sealed.knowers, []);
  });

  test('更新会取代旧条目，一次可以并掉几条；重复的不再记', async () => {
    const engine = await engineWith('letters');
    const story = await newStory(engine, 'letters');
    await play(engine, story, '一', { prose: '。。。', memory: ['人物：阿舟是渡船工', '人物：阿舟怕黑，睡觉要留灯'] });
    const [first, second] = story.memory.items(story.head).filter((item) => item.kind === 'person');
    const next = await play(engine, story, '二', { prose: '。。。', memory: [`人物>${first!.id},${second!.id}：阿舟其实是灯塔看守，怕黑，睡觉要留灯`, '人物：阿舟其实是灯塔看守，怕黑，睡觉要留灯'] });
    assert.match(next.receipt, /内容相同，没有重复记录/);
    const people = story.memory.items(story.head).filter((item) => item.kind === 'person');
    assert.deepEqual(people.map((item) => item.text), ['阿舟其实是灯塔看守，怕黑，睡觉要留灯']);
    // An old number still points at what replaced it.
    await play(engine, story, '三', { prose: '。。。', memory: [`人物>${first!.id}：阿舟离开了灯塔`] });
    assert.deepEqual(story.memory.items(story.head).filter((item) => item.kind === 'person').map((item) => item.text), ['阿舟离开了灯塔']);
  });

  test('只差一个数字、一个“不”字的两件事不是同一件', async () => {
    const engine = await engineWith('letters');
    const story = await newStory(engine, 'letters');
    const done = await play(engine, story, '一', { prose: '。。。', memory: ['事件：林越在茶馆里欠下唐四三十两银子，约好月底还', '事件：林越在茶馆里欠下唐四八十两银子，约好月底还', '设定：城北的井水可以喝，城里人都从那里打水', '设定：城北的井水不可以喝，城里人都从那里打水', '设定：城北的井水不可以喝，城里人都从那里打水。'] });
    assert.equal(story.memory.items(story.head).length, 4);
    assert.equal(done.receipt.match(/没有重复记录/g)!.length, 1);
  });

  test('陌生人揭开身份后，旧事都归到本人名下；同一称呼可按场合区分', async () => {
    const engine = await engineWith('letters');
    const story = await newStory(engine, 'letters');
    await play(engine, story, '一', { prose: '。。。', memory: ['事件：@黑衣人 在雨夜偷走了航海日志', '关系：黑衣人→阿舟：跟踪'] });
    const before = story.head;
    const told = await play(engine, story, '二', { prose: '。。。', memory: ['别名：沈砚=黑衣人'] });
    assert.match(told.receipt, /并为一人/);
    // Two quiet turns later: what happened in the last two is still in the conversation and never recalled.
    for (const action of ['等雨停。', '再等。']) await play(engine, story, action, { prose: '。。。' });
    const found = story.memory.recall({ head: story.head, action: '我质问沈砚。', context: '', present: [] });
    assert.ok(found.hits.some((hit) => /偷走了航海日志/.test(hit.item.text)), JSON.stringify(found.hits.map((hit) => hit.item.text)));
    assert.deepEqual(story.memory.briefing(story.head, ['沈砚']).relations.map((item) => `${item.from}→${item.to}`), ['沈砚→阿舟']);
    assert.equal(story.memory.graph(story.head).nodes.some((node) => node.name === '黑衣人'), false);
    // Where it has not come out yet, they are still two people.
    assert.deepEqual(story.memory.items(before).find((item) => /航海日志/.test(item.text))!.who, ['黑衣人']);
    assert.deepEqual(story.memory.mentions(before, '沈砚').length, 0);

    await play(engine, story, '三', { prose: '。。。', memory: ['别名：沈砚=老板（码头）', '别名：钱掌柜=老板（茶馆）'] });
    assert.deepEqual(story.memory.mentions(story.head, '码头的老板来了').map((item) => item.name), ['沈砚']);
    assert.deepEqual(story.memory.mentions(story.head, '茶馆老板来了').map((item) => item.name), ['钱掌柜']);
  });

  test('短称呼不会在长名字里误触', async () => {
    const engine = await engineWith('letters');
    const story = await newStory(engine, 'letters');
    await play(engine, story, '一', { prose: '。。。', memory: ['人物：@阿舟 渡船工', '人物：@阿舟山 是一座山的名字', '人物：@Ann 来自北方'] });
    assert.deepEqual(story.memory.mentions(story.head, '阿舟山上起雾了').map((item) => item.name), ['阿舟山']);
    assert.deepEqual(story.memory.mentions(story.head, 'The annual fair').length, 0);
  });

  test('一起经历过事的人在关系图里连得上；写明的关系优先，封存的事不露口风', async () => {
    const engine = await engineWith('letters');
    const story = await newStory(engine, 'letters');
    await play(engine, story, '一', { prose: '。。。', memory: ['事件：@阿舟 把钥匙交给 @白薇', '关系：@阿舟→@局长：怨恨'] });
    await play(engine, story, '二', { prose: '。。。', memory: ['事件：@阿舟 与 @白薇 一起锁上了灯塔', '事件：@阿舟 当众顶撞 @局长', '秘密（知情：）：@沈砚 其实是 @局长 的儿子'] });
    const { nodes, edges } = story.memory.graph(story.head);
    const name = (id: number) => nodes.find((node) => node.id === id)!.name;
    const between = (a: string, b: string) => edges.filter((edge) => [name(edge.from), name(edge.to)].sort().join() === [a, b].sort().join()).map((edge) => [edge.told, edge.rel]);
    assert.deepEqual(between('阿舟', '白薇'), [[false, '同历 2 事']]);
    assert.deepEqual(between('阿舟', '局长'), [[true, '怨恨']], '写明了关系就不再重复画一条');
    assert.deepEqual(between('沈砚', '局长'), []);
    assert.match(edges.find((edge) => !edge.told)!.note, /锁上了灯塔/, '附上最近一件，点开就知道是什么事');
  });
});

describe('随时补上的往事', () => {
  test('玩家手动记的一件事，下一幕就想得起来；主笔刚写的那一幕不重复送', async () => {
    const engine = await engineWith('letters');
    const story = await newStory(engine, 'letters');
    await play(engine, story, '一', { prose: '。。。', memory: ['事件：林越把铜钥匙埋在槐树底下'] });
    story.memory.remember(story.head, [{ kind: 'event', text: '林越答应过唐四，下雪之前把船修好', src: 'user' }]);
    const { packet } = await play(engine, story, '我去找唐四，问问船和钥匙的事。', { prose: '。。。' });
    assert.match(packet, /下雪之前把船修好/);
    assert.equal(packet.split('把铜钥匙埋在槐树底下').length - 1, 0, '上一幕的事还在对话里');
  });

  test('旧的一幕后来才整理到，同一个人仍是同一个人', async () => {
    const engine = await engineWith('letters');
    const story = await newStory(engine, 'letters');
    const early = await play(engine, story, '一', { prose: '。。。' });
    await play(engine, story, '二', { prose: '。。。', memory: ['人物：@阿舟 撑船的，怕黑'] });
    const { ties } = story.memory.adopt([{ turn: early.turn, kind: 'event', text: '阿舟在渡口收过一封信', who: ['阿舟'] }, { turn: early.turn, kind: 'relation', text: '信得过', who: ['阿舟', '林越'] }], [['舟哥', '阿舟']], story.head);
    for (const action of ['等雨停。', '再等。']) await play(engine, story, action, { prose: '。。。' });
    const nodes = story.memory.graph(story.head).nodes.filter((node) => node.name === '阿舟');
    assert.deepEqual([nodes.length, nodes[0]!.aliases], [1, ['舟哥']]);
    const found = story.memory.recall({ head: story.head, action: '舟哥收过什么？', context: '', present: [] });
    assert.deepEqual(found.hits.map((hit) => hit.item.text).sort(), ['阿舟 撑船的，怕黑', '阿舟在渡口收过一封信'].sort());
    // What was taken in can be handed back; what the writer noted down since stays.
    story.memory.disown([early.turn], ties);
    assert.deepEqual(story.memory.items(story.head).map((item) => item.text), ['阿舟 撑船的，怕黑']);
    assert.deepEqual(story.memory.graph(story.head).nodes.find((node) => node.name === '阿舟')!.aliases, []);
  });

  test('读过的人写的篇章，顶替按数目归并出来的', async () => {
    const engine = await engineWith('letters');
    const story = await newStory(engine, 'letters');
    for (let index = 1; index <= 40; index += 1) await play(engine, story, `第 ${index} 步`, { prose: '。。。', memory: [`事件：林越在第 ${index} 个渡口问过路`] });
    const { memory } = story;
    const head = story.head;
    const counted = memory.items(head).filter((item) => item.kind === 'arc');
    assert.ok(counted.length > 0);
    memory.chapter(head, '林越沿江问了一路，没有人见过那条船。', 1, 'digest');
    const arcs = memory.items(head).filter((item) => item.kind === 'arc');
    assert.deepEqual(arcs.map((item) => item.text), ['林越沿江问了一路，没有人见过那条船。']);
    assert.ok(memory.items(head).filter((item) => /个渡口/.test(item.text)).every((item) => item.status === 'archived'));
  });

  test('摘句整句地摘，引号不会丢一半', () => {
    const said = keySentences('雨下了一夜。沈砚说：“灯塔底下埋着的不是人……是名字！”林越没有接话。他把灯放在窗台上，等着风停。', ['沈砚', '林越']);
    assert.match(said, /“灯塔底下埋着的不是人……是名字！”/);
    assert.equal(said.split('“').length, said.split('”').length);
    assert.doesNotMatch(keySentences('<tunnel>有人在黑暗里数枕木，数到一百零三。</tunnel>', []), /[<>]/);
  });
});

describe('知情边界', () => {
  test('只有当事人知道的事会标明谁不知情；更新后名单仍在', async () => {
    const engine = await engineWith('letters');
    const story = await newStory(engine, 'letters');
    await play(engine, story, '一', { prose: '。。。', memory: ['秘密（知情：阿舟、林越）：地窖里关着沈砚', '秘密（知情：）：信是局长自己写的'], scene: { present: ['阿舟', '局长'] } });
    const secret = story.memory.items(story.head).find((item) => /地窖/.test(item.text))!;
    assert.match(describeMemory(secret, ['阿舟', '局长']), /只有阿舟、林越知道；局长不知情/);
    assert.match(describeMemory(story.memory.items(story.head).find((item) => /自己写的/.test(item.text))!), /封存：在场者都不知道/);
    await play(engine, story, '二', { prose: '。。。', memory: [`秘密>${secret.id}：地窖里关着沈砚，他受了伤`], scene: { present: ['局长'] } });
    const { packet } = await play(engine, story, '去地窖看看沈砚。', { prose: '。。。' }, { ctx: 'none' });
    assert.match(packet, /地窖里关着沈砚，他受了伤.*只有阿舟、林越知道；局长不知情/);
  });
});

describe('玩家说了算', () => {
  test('改过、置顶、隐藏的条目不会被主笔覆盖，新说法要玩家点头', async () => {
    const engine = await engineWith('letters');
    const story = await newStory(engine, 'letters');
    await play(engine, story, '一', { prose: '。。。', memory: ['人物：阿舟是渡船工', '人物：局长走路没有声音', '设定：铁柜编号到四百'] });
    const find = (pattern: RegExp) => story.memory.items(story.head, { hidden: true }).find((item) => pattern.test(item.text))!;
    const [boat, chief, shelf] = [find(/渡船工/), find(/没有声音/), find(/四百/)];
    story.memory.override(story.head, boat.id, 'edit', { text: '阿舟是灯塔看守' });
    story.memory.override(story.head, chief.id, 'pin');
    story.memory.override(story.head, shelf.id, 'hide');
    const done = await play(engine, story, '二', { prose: '。。。', memory: [`人物>${boat.id}：阿舟是海盗`, `人物>${chief.id}：局长爱穿皮鞋`, `设定>${shelf.id}：铁柜编号到五百`] });
    assert.match(done.receipt, /放进待确认/);
    assert.equal(find(/阿舟/).text, '阿舟是灯塔看守');
    // Already read by the writer, but what the player decided about it is said once more.
    assert.match(done.packet, /玩家改过，以此为准\n- #\d+ 人物 阿舟是灯塔看守/);
    assert.match(done.packet, /玩家置顶，时刻记着\n- #\d+ 人物 局长走路没有声音/);
    assert.match(done.packet, /玩家划掉了[^\n]*\n- #\d+ 铁柜编号到四百/);
    // A hidden line stays hidden when it is updated.
    assert.equal(find(/五百/).hidden, true);
    const waiting = story.memory.proposals(story.head);
    assert.equal(waiting.length, 2);
    story.memory.settleProposal(story.head, waiting.find((item) => item.target.id === boat.id)!.id, true);
    story.memory.settleProposal(story.head, waiting.find((item) => item.target.id === chief.id)!.id, false);
    assert.equal(find(/阿舟/).text, '阿舟是海盗');
    assert.equal(find(/局长/).text, '局长走路没有声音');
    assert.equal(story.memory.proposals(story.head).length, 0);
    // The line written under a struck-out one is struck out too, which the writer learns once.
    assert.match((await play(engine, story, '三', { prose: '。。。' })).packet, /玩家划掉了[^\n]*\n- #\d+ 铁柜编号到五百/);
    const quiet = await play(engine, story, '四', { prose: '。。。' });
    assert.doesNotMatch(quiet.packet, /玩家置顶|玩家划掉|玩家改过/);
    // An edited wording is what recall finds.
    assert.ok(story.memory.recall({ head: story.head, action: '海盗在哪里？', context: '', present: [] }).hits.some((hit) => /海盗/.test(hit.item.text)));
  });
});

describe('分支', () => {
  test('人物、别名、关系、记忆与玩家的决定都只在各自的时间线里', async () => {
    const engine = await engineWith('letters');
    const story = await newStory(engine, 'letters');
    const shared = await play(engine, story, '一', { prose: '。。。', memory: ['人物：阿舟是渡船工'] });
    const left = await play(engine, story, '二', { prose: '左边。', memory: ['人物：@白薇 是新来的邮差', '别名：阿舟=船长', '关系：白薇→阿舟：信任', '事件：白薇救了阿舟'] });
    const right = await play(engine, story, '二', { prose: '右边。', memory: ['事件：阿舟独自离开了港口', '关系：林越→阿舟：怀疑'] }, { base: shared.turn });
    const names = (head: number) => story.memory.graph(head).nodes.map((node) => node.name).sort();
    assert.ok(names(left.turn).includes('白薇'));
    assert.equal(names(right.turn).includes('白薇'), false);
    assert.equal(story.memory.mentions(right.turn, '船长').length, 0);
    assert.equal(story.memory.mentions(left.turn, '船长')[0]!.name, '阿舟');
    const recalled = (head: number) => story.memory.recall({ head, action: '还记得阿舟的事吗？', context: '', present: ['阿舟'] });
    assert.doesNotMatch(JSON.stringify(recalled(right.turn)), /白薇|左边/);
    assert.doesNotMatch(JSON.stringify(recalled(left.turn)), /独自离开|右边/);
    // Decided on one branch about a shared line: it holds wherever that line exists.
    const line = story.memory.items(right.turn).find((item) => /渡船工/.test(item.text))!;
    story.memory.override(right.turn, line.id, 'edit', { text: '阿舟是引水员' });
    assert.ok(story.memory.items(left.turn).some((item) => item.text === '阿舟是引水员'));
    // Folding events into a chapter on one branch leaves the other's events loose.
    engine.switchBranch(story, left.turn);
    for (let index = 0; index < 30; index += 1) await play(engine, story, `走 ${index}`, { prose: '。。。', memory: [`事件：第 ${index} 封信被退回，收件人是 ${index * 37} 号`] });
    assert.ok(story.memory.items(story.head).some((item) => item.kind === 'arc'));
    assert.equal(story.memory.items(right.turn).some((item) => item.kind === 'arc' || item.status === 'archived'), false);
  });
});
