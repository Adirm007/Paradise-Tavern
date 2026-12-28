import assert from 'node:assert/strict';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test, { describe } from 'node:test';
import { TemplateHost } from '../src/core/template-env';
import { checkPack } from '../src/shared/gate';
import type { Json } from '../src/shared/logic';
import { PACK_FILES, type LoreRecord, type OpeningRecord, type StateFile, type UiFile } from '../src/shared/pack';
import { mergeTrees } from '../src/shared/values';
import { createRewriter } from '../src/transpiler/protocol';
import { atelier, cover, harbor, pngCard, radio } from './cards';
import { build, buildFrom, engineWith, files, newStory, play, tempDir, type Built } from './kit';

type Tree = Record<string, Json>;
const lore = (built: Built): LoreRecord[] => readFileSync(path.join(built.dir, PACK_FILES.lore), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as LoreRecord);
const json = <T,>(built: Built, name: string): T => JSON.parse(readFileSync(path.join(built.dir, name), 'utf8')) as T;
/** Text of one entry in a given state, or null when its conditions do not hold. */
function read(built: Built, title: string, state: Tree, symbols: Tree = {}): string | null {
  const records = lore(built);
  const record = records.find((item) => item.title === title);
  assert.ok(record, `没有条目「${title}」`);
  const init = json<{ initial: Tree; framework: boolean }>(built, PACK_FILES.state);
  const host = new TemplateHost({ tree: mergeTrees(structuredClone(init.initial), state) as Tree, framework: init.framework, globals: {}, symbols, chat: [], user: '林越', char: '测试', card: {}, lore: records, seed: 's', now: 0, turn: 1 } as never);
  return host.when(record) ? host.text(record) : null;
}

describe('五种架构的卡都能编到零待编译', () => {
  for (const name of ['harbor', 'radio', 'atelier', 'letters', 'arena', 'observatory'] as const) test(name, async () => {
    const built = await build(name);
    assert.deepEqual(built.pack.pending, []);
    assert.deepEqual(built.gate.problems, []);
    assert.equal(built.gate.ok, true);
    assert.ok(built.pack.verify.checks.every((item) => item.ok), JSON.stringify(built.pack.verify.checks));
  });

  test('变量体系判断正确', async () => {
    const system = async (name: Parameters<typeof build>[0]) => (await build(name)).pack.manifest.state.system;
    assert.equal(await system('harbor'), 'xiaobaix');
    assert.equal(await system('radio'), 'native');
    assert.equal(await system('atelier'), 'mvu');
    assert.equal(await system('observatory'), 'xiaobaix');
  });

  test('原卡每一项都在台账里有去处，取消的都写了依据', async () => {
    for (const name of ['harbor', 'radio', 'atelier', 'letters', 'arena'] as const) {
      const built = await build(name);
      const source = name === 'letters' ? 3 : (({ harbor, radio, atelier } as Record<string, () => any>)[name]?.() ?? JSON.parse(readFileSync(files.arena, 'utf8'))).data.character_book.entries.length;
      assert.equal(built.ledger.filter((item) => item.kind === 'lore').length, source, name);
      for (const item of built.ledger) { assert.notEqual(item.status, 'pending'); if (item.status === 'superseded') assert.ok(item.reason.length > 6, item.title); }
    }
  });
});

describe('框架卡：模板、协议与脚本', () => {
  test('条件、循环、局部变量与包含都保留原意', async () => {
    const built = await build('atelier');
    assert.match(read(built, '工坊阶段', { 工坊: { 等级: 1 } })!, /街边小铺[\s\S]*还没有人在意/);
    assert.match(read(built, '工坊阶段', { 工坊: { 等级: 3, 声望: 10 } })!, /行会会员[\s\S]*很不客气/);
    const respected = read(built, '工坊阶段', { 工坊: { 等级: 3, 声望: 60 } })!;
    assert.match(respected, /先喝一杯茶/);
    assert.doesNotMatch(respected, /很不客气|还没有人在意/);
    assert.equal(read(built, '工坊阶段', { 工坊: { 等级: 0 } }), null);
    const stock = read(built, '库存一览', { 库存: { 月光草: 1, 银砂: 4 }, 订单: { 退烧药: { 数量: 2 }, 安眠香: { 数量: 1 } } })!;
    assert.match(stock, /月光草 × 1（快用完了）/);
    assert.match(stock, /银砂 × 4\n/);
    assert.match(stock, /未交订单 2 张：退烧药、安眠香/);
    assert.match(read(built, '季节事件', { 世界: { 季节: '夏' } })!, /三天内要卖出/);
    assert.match(read(built, '季节事件', { 世界: { 季节: '冬' } })!, /炉火/);
    assert.match(read(built, '露米总述', { 露米: { 好感: 70 } }, { mood_word: '脚步很轻' })!, /试坏的配方[\s\S]*脚步很轻/);
    assert.match(read(built, '露米总述', { 露米: { 好感: 10 } }, { mood_word: '很平静' })!, /旧椅子/);
  });

  test('单回复协议改写成状态说明，更新尺度一条不丢', async () => {
    const built = await build('atelier');
    const guide = lore(built).find((item) => item.title.includes('变量更新规则'))!;
    assert.equal(guide.kind, 'state-guide');
    assert.doesNotMatch(guide.text, /<\/?(?:UpdateVariable|JSONPatch|Analyze)>|\{\{format_message_variable/);
    for (const kept of ['卖出、买入、付工钱时更新', '完成订单加 1 到 5', '单次变化不超过 5']) assert.ok(guide.text.includes(kept), kept);
    const fields = json<{ fields: { path: string[]; min?: number; max?: number }[] }>(built, PACK_FILES.schema).fields;
    const favor = fields.find((item) => item.path.join('.') === '露米.好感')!;
    assert.deepEqual([favor.min, favor.max], [0, 100]);
  });

  test('讲补丁写法的话留着，讲外层数据根的话拿掉', () => {
    const say = (text: string) => createRewriter(true).text(text);
    assert.equal(say('the update commands works like the **JSON Patch (RFC 6902)** standard, must be a valid JSON array'), 'the update commands works like the **JSON Patch (RFC 6902)** standard, must be a valid JSON array');
    assert.equal(say('path 从根写起，一层不少，开头不加 /stat_data'), 'path 从根写起，一层不少');
    assert.equal(say('路径不要带 `stat_data` 前缀，直接写 /工坊/资金。'), '直接写 /工坊/资金。');
    assert.equal(say('- 用 replace\n- 开头不加 stat_data\n- 一项一条'), '- 用 replace\n- 一项一条');
    assert.equal(say('写全路径，不要带 stat_data，也不要省略。'), '写全路径，也不要省略。');
    assert.equal(say('以 stat_data 里的数值为准'), '以 当前状态 里的数值为准');
  });

  test('脚本各归其位：框架与总结由原生替代，规则成模块，推演成任务', async () => {
    const built = await build('atelier');
    const by = (title: string) => built.ledger.find((item) => item.kind === 'script' && item.title === title)!;
    assert.equal(by('变量框架').status, 'superseded');
    assert.equal(by('自动总结').status, 'superseded');
    for (const title of ['变量结构', '升级与守护', '篇章开关', '对手动向']) assert.equal(by(title).status, 'compiled', title);
    assert.deepEqual(json<{ title: string }[]>(built, PACK_FILES.tasks).map((item) => item.title), ['对手动向']);
  });
});

describe('演出卡：界面原样保留，自检提示在编译期清掉', () => {
  test('开局面板去掉自检，表单与三条路线完整', async () => {
    const built = await build('radio');
    const panel = json<{ id: string; title: string; file: string | null; replace: string }[]>(built, PACK_FILES.regexes).find((item) => item.title === '开局面板')!;
    const html = panel.file ? readFileSync(path.join(built.dir, panel.file), 'utf8') : panel.replace;
    assert.doesNotMatch(html, /JS-Slash-Runner|未检测到|环境自检/);
    for (const kept of ['data-route="广播室"', 'data-route="天台"', 'data-route="旧校舍"', 'id="past"', "/setvar key=路线", '/trigger']) assert.ok(html.includes(kept), kept);
    assert.ok(built.ledger.some((item) => item.kind === 'fragment' && item.status === 'superseded'));
  });

  test('每条演出正则都在，外部素材域名进入清单', async () => {
    const built = await build('radio');
    const regexes = json<{ title: string; enabled: boolean }[]>(built, PACK_FILES.regexes);
    assert.equal(regexes.length, (radio() as any).data.extensions.regex_scripts.length);
    assert.ok(regexes.every((item) => item.enabled));
    const { csp } = built.pack.manifest;
    for (const domain of ['https://art.example.org', 'https://media.example.org', 'https://cdn.jsdelivr.net']) assert.ok(csp.resourceDomains.includes(domain), domain);
    assert.ok(csp.connectDomains.includes('https://live2d.example.org'));
  });

  test('原生变量的宏与条件写法', async () => {
    const built = await build('radio');
    assert.match(read(built, '路线提示', { 路线: '天台' })!, /流星雨/);
    assert.match(read(built, '路线提示', { 路线: '广播室' })!, /最后一期节目/);
    assert.match(read(built, '好感阶段', { 好感_千夏: 65 })!, /牵起林越的手/);
    assert.match(read(built, '好感阶段', { 好感_千夏: 31 })!, /叫林越的名字/);
    const guide = lore(built).find((item) => item.title === '变量规则')!;
    assert.doesNotMatch(guide.text, /\{\{addvar/);
    assert.match(guide.text, /好感_千夏/);
  });

  test('说明里的安装步骤不留给玩家，署名保留', async () => {
    const { manifest } = (await build('harbor')).pack;
    assert.match(manifest.description, /总在起雾的港口/);
    assert.doesNotMatch(manifest.description, /安装|导入世界书/);
    assert.match(manifest.credits, /转载请注明出处/);
  });
});

describe('第二代与第三代状态块', () => {
  test('开场声明变成初始状态与字段规则', async () => {
    const built = await build('harbor');
    const openings = json<{ id: string; prose: string; ops: { path: string[]; value: Json }[] }[]>(built, PACK_FILES.openings);
    assert.doesNotMatch(openings[0]!.prose, /<state>|\$range/);
    assert.ok(openings[0]!.ops.some((op) => op.path.join('.') === '人物.阿舟.好感' && op.value === 10));
    const fields = json<{ fields: { path: string[]; min?: number; max?: number; readonly?: boolean; values?: Json[] }[] }>(built, PACK_FILES.schema).fields;
    const find = (key: string) => fields.find((item) => item.path.join('.') === key)!;
    assert.deepEqual([find('主角.体力').min, find('主角.体力').max], [0, 100]);
    assert.equal(find('剧情.编号').readonly, true);
    assert.deepEqual(find('剧情.章节').values, ['序章', '灯塔', '地窖', '终章']);
  });

  test('读取宏与条件事件', async () => {
    const built = await build('harbor');
    const at = (好感: number, 灯塔已亮 = false) => read(built, '好感剧情', { 人物: { 阿舟: { 好感 } }, 剧情: { 灯塔已亮 } })!;
    // The last alternative that holds wins; a card written for text comparison still compares 9 and 40 as numbers.
    assert.match(at(45), /沈砚离开那晚的事。\n说完他就去修船/);
    assert.match(at(45, true), /叫得出林越的名字/);
    assert.match(at(25), /不再绕弯子/);
    assert.equal(at(9).replace(/\s+/g, ''), '阿舟近来的态度：其余言行按他的性子来。');
    assert.ok(![at(45), at(9)].some((text) => /varevent|condition/.test(text)));
    const programs = json<{ title: string; phases: string[] }[]>(built, PACK_FILES.programs);
    assert.ok(programs.some((item) => item.title.startsWith('条件事件') && item.phases.includes('commit')));
  });

  test('数据化的规则、约束与动作', async () => {
    const built = await build('observatory');
    const rules = json<{ id: string; kind: string }[]>(built, PACK_FILES.rules);
    assert.deepEqual(rules.map((item) => item.kind).sort(), ['constraint', 'derive']);
    assert.equal(json<{ id: string }[]>(built, PACK_FILES.actions)[0]!.id, 'refuel');
  });
});

describe('初始变量的几种写法', () => {
  /** Same card, other habits: where the starting variables are written and how. */
  const variant = (change: (card: any) => void, id: string) => { const card = atelier() as any; change(card); const file = path.join(tempDir(id), `${id}.json`); writeFileSync(file, JSON.stringify(card)); return buildFrom([file], id); };
  const withoutEntry = (card: any) => { card.data.character_book.entries = card.data.character_book.entries.filter((item: any) => !/InitVar/.test(item.comment)); };

  test('只写在开场白里也能入库，空底稿不拿去做字段校验', async () => {
    const built = await variant((card) => { withoutEntry(card); card.data.alternate_greetings = ['雨停在傍晚。露米把门口的水扫开。\n\n露米：「今天还开门吗，{{user}}？」']; }, 'greeting-only');
    assert.deepEqual(built.gate.problems, []);
    assert.deepEqual(json<{ initial: Tree }>(built, PACK_FILES.state).initial, {});
    const engine = await engineWith();
    engine.packs.install(built.dir);
    // The greeting that carries variables starts whole; the other one starts empty and can be filled in as the story goes.
    const whole = await newStory(engine, 'greeting-only', 'o1');
    assert.equal((whole.state(whole.head) as any).工坊.资金, 100);
    const empty = await newStory(engine, 'greeting-only', 'o2');
    const first = await play(engine, empty, '推门出去看看', { prose: '街上只剩积水。', state: ['世界.日期 = 3', '世界.季节 = "春"', '工坊.资金 = 80'] });
    assert.match(first.packet, /没有自带初始变量/);
    assert.equal((empty.state(empty.head) as any).世界.日期, 3);
    assert.equal((empty.state(empty.head) as any).工坊.资金, 80);
    assert.doesNotMatch(first.receipt, /未生效|被拒/);
    assert.match(first.receipt, /开场状态待补齐.*露米/);
    const completed = await play(engine, empty, '补齐记录', { prose: '记录已经齐全。', state: [
      '世界.天气 = "晴"', '工坊.等级 = 1', '工坊.经验 = 100', '工坊.声望 = 5', '库存 = {}',
      '露米 = {"好感":0,"心情":"平静","阶段":"学徒"}', '订单 = {}', '配方 = []',
    ] });
    assert.doesNotMatch(completed.receipt, /开场状态待补齐/);
    assert.equal((empty.state(empty.head) as any).工坊.等级, 2);
  });

  test('「[值, 说明]」遇上卡内校验时还原成值，说明仍在字段表里', async () => {
    const built = await variant((card) => {
      const entry = card.data.character_book.entries.find((item: any) => /InitVar/.test(item.comment));
      entry.content = entry.content.replace('日期: 1', '日期: [1, "开张第几天"]').replace('等级: 1', '等级: [1, "工坊等级，1 到 5"]');
    }, 'noted');
    assert.deepEqual(built.gate.problems, []);
    const init = json<{ initial: any; notes: Record<string, string> }>(built, PACK_FILES.state);
    assert.equal(init.initial.世界.日期, 1);
    assert.equal(init.notes['世界.日期'], '开张第几天');
  });

  test('开场白里的扩展标记算字段规则，不混进状态', async () => {
    const built = await variant((card) => { withoutEntry(card); card.data.first_mes = card.data.first_mes.replace('库存: { 月光草: 3, 铜粉: 5 }', '库存: { $meta: { extensible: true }, 月光草: 3, 铜粉: 5 }'); }, 'greeting-meta');
    const [opening] = json<{ init: any }[]>(built, PACK_FILES.openings);
    assert.deepEqual(opening!.init.库存, { 月光草: 3, 铜粉: 5 });
    assert.ok(json<{ open: string[] }>(built, PACK_FILES.schema).open.includes('库存'));
  });
});

describe('待编译清单与硬门禁', () => {
  const broken = () => {
    const card = atelier() as any;
    card.data.character_book.entries.push({ id: 90, comment: '外部天气', name: '外部天气', content: '<% if (weatherOracle.today() === "雨") { %>雨天客人少。<% } %>', keys: [], constant: true, enabled: true, insertion_order: 300, position: 'before_char', extensions: {} });
    return card;
  };

  test('编不了的逻辑给出来源、行列、片段与填法，并挡在库外', async () => {
    const file = path.join(tempDir('broken'), 'broken.json');
    writeFileSync(file, JSON.stringify(broken()));
    const built = await buildFrom([file], 'broken');
    assert.equal(built.gate.ok, false);
    const item = built.pack.pending.find((entry) => entry.source.title === '外部天气')!;
    assert.equal(item.code, 'external-symbol');
    assert.equal(item.symbol, 'weatherOracle');
    assert.ok(item.source.line >= 1 && item.source.column >= 1);
    assert.match(item.snippet, /weatherOracle/);
    assert.match(item.resolve, /symbols\.weatherOracle/);
    const settled = await buildFrom([file], 'broken', { spec: 'paradise-overlay/v1', entries: { 外部天气: { text: "<% if (getvar('stat_data.世界.天气') === '雨') { %>雨天客人少。<% } %>" } } });
    assert.deepEqual(settled.pack.pending, []);
    assert.equal(settled.gate.ok, true);
    assert.match(read(settled, '外部天气', { 世界: { 天气: '雨' } })!, /客人少/);
    assert.equal((read(settled, '外部天气', { 世界: { 天气: '晴' } }) ?? '').trim(), '');
  });

  test('用表达式补动作与规则', async () => {
    const built = await buildFrom([files.atelier], 'extended', { spec: 'paradise-overlay/v1', actions: [{ id: 'brew', title: '调制', params: { 月光草: '用几株' }, requires: [{ test: 'state.库存.月光草 >= params.月光草', message: '月光草不够' }], set: { '库存.月光草': 'state.库存.月光草 - params.月光草', '工坊.经验': 'state.工坊.经验 + 20' } }], rules: [{ title: '资金不能为负', kind: 'constraint', when: 'state.工坊.资金 >= 0', message: '资金不够' }] });
    assert.deepEqual(built.pack.pending, []);
    assert.equal(built.gate.ok, true);
  });

  test('改动包里任何文件、残留协议、删掉文件都过不了门禁', async () => {
    const { dir } = await build('atelier');
    const copy = path.join(tempDir('tamper'), 'pack');
    cpSync(dir, copy, { recursive: true });
    const target = path.join(copy, PACK_FILES.lore);
    writeFileSync(target, `${readFileSync(target, 'utf8').trimEnd()}\n`.replace('月光草只在满月后', '月光草只在<UpdateVariable>'));
    const report = checkPack(copy);
    assert.equal(report.ok, false);
    assert.ok(report.problems.length >= 1);
  });
});

test('同一张卡的不同容器读出来一样：旧版 PNG、新版 PNG、JSON', async () => {
  const dir = tempDir('containers');
  const data = harbor();
  const image = cover([90, 90, 90], [200, 200, 200], 1, 40, 60);
  const old = path.join(dir, 'a.png');
  writeFileSync(old, pngCard(data, image, 'chara'));
  const next = path.join(dir, 'b.png');
  writeFileSync(next, pngCard({ ...data, spec: 'chara_card_v3', spec_version: '3.0' }, image, 'ccv3'));
  const plain = path.join(dir, 'c.json');
  writeFileSync(plain, JSON.stringify(data));
  const [a, b, c] = await Promise.all([buildFrom([old], 'x1'), buildFrom([next], 'x2'), buildFrom([plain], 'x3')]);
  const text = (built: Built) => lore(built).map((item) => [item.title, item.text, item.enabled]);
  assert.deepEqual(text(a), text(b));
  assert.deepEqual(text(a), text(c));
  assert.ok(a.pack.manifest.avatar);
  assert.equal(c.pack.manifest.avatar, null);
});

test('沉浸式模板启用时成为一个界面，连同它的模板一起入库；停用的不冒出来', async () => {
  const dir = tempDir('immersive');
  const make = async (enabled: boolean, id: string) => {
    const card = harbor() as any;
    card.data.extensions['xiaobaix-template'] = { enabled, template: '<div class="lamp">{{line}}</div>', limitToRecentMessages: false };
    const file = path.join(dir, `${id}.json`);
    writeFileSync(file, JSON.stringify(card));
    const built = await buildFrom([file], id);
    assert.equal(built.gate.ok, true, JSON.stringify(built.gate.problems));
    return JSON.parse(String(built.pack.files.get('ui/ui.json'))) as { views: { title: string; role: string; needs: string[] }[]; bundles: { key: string }[] };
  };
  const [on, off] = await Promise.all([make(true, 'lamp-on'), make(false, 'lamp-off')]);
  assert.deepEqual(on.views.filter((item) => item.needs.includes('xiaobaix-template')).map((item) => [item.title, item.role]), [['沉浸式模板', 'message']]);
  assert.ok(on.bundles.some((item) => item.key === 'xiaobaix-template'));
  assert.equal(off.views.some((item) => item.needs.includes('xiaobaix-template')), false);
});

test('无正文的多开场仍保留各体系的独立初态、字面键、映射和函数，模块调序不串值', async () => {
  const dir = tempDir('stores');
  const bundles = [
    ['lwb-state3', { definition: { format: 1, initial: { x: 0, kept: 3 },
      openings: [{ initial: { x: 1 } }, { initial: { x: 2 }, storeMode: 'replace' }],
      functions: { fx: 'v => v + 1' } } }],
    ['clock', { definition: { system: 'fork', scope: 'other', initial: { x: 55, 'a.b/c': [1] },
      stores: { helper: { character: { x: 90 } } }, functions: { fy: 'v => v * 2' },
      mappings: [{ fromSystem: 'fork', fromScope: 'other', from: ['bound'], toSystem: 'xiaobaix', toScope: 'state', to: ['x'] }] } }],
  ] as const;
  for (const [index, rows] of [bundles, [...bundles].reverse()].entries()) {
    const file = path.join(dir, 'case' + index + '.json');
    writeFileSync(file, JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'Z', first_mes: '', extensions: {
      ...Object.fromEntries(rows), stores: { native: { chat: { x: 55 }, global: { x: 4 } } },
    } } }));
    const built = await buildFrom([file], 'states' + index);
    assert.deepEqual(built.gate.problems, []);
    const state = json<StateFile>(built, PACK_FILES.state);
    assert.equal(state.stores?.native?.chat?.x, 55);
    assert.equal(state.stores?.native?.global?.x, 4);
    assert.equal(state.stores?.helper?.character?.x, 90);
    assert.deepEqual(state.stores?.fork?.other, { x: 55, 'a.b/c': [1] });
    assert.equal(state.mappings?.length, 1);
    const openings = json<OpeningRecord[]>(built, PACK_FILES.openings);
    assert.deepEqual(openings.map(v => [v.storeMode, v.stores?.xiaobaix?.state]),
      [['merge', { x: 1, kept: 3 }], ['replace', { x: 2 }]]);
    assert.deepEqual(built.pack.manifest.capabilityIndex?.functions.map(v => v.name).sort(), ['fx', 'fy']);
  }
});

test('混合脚本仅投递页面片段，原生按钮保留触发归属和审计位置', async () => {
  const file = path.join(tempDir('layers'), 'mixed.json');
  const content = "new MutationObserver(() => { document.body.dataset.changed='1'; }).observe(document.body,{childList:true});" +
    "eventOn(getButtonEvent('t'), () => replaceVariables({ tick: 1 }, { type: 'chat' }));";
  writeFileSync(file, JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'Z', first_mes: 'A',
    extensions: { tavern_helper: { scripts: [{ type: 'script', id: 's1', enabled: true, name: 'summary', content,
      button: { enabled: true, buttons: [{ name: 't', visible: true }] } }] } } } }));
  const built = await buildFrom([file], 'layers');
  assert.deepEqual(built.gate.problems, []);
  const page = json<UiFile>(built, PACK_FILES.ui).scripts[0]!;
  assert.equal(page.pageOnlyCode, true);
  assert.equal(page.native, false);
  assert.ok(page.nativeButtons?.includes('t'));
  assert.match(String(built.pack.files.get(page.file)), /MutationObserver/);
  assert.doesNotMatch(String(built.pack.files.get(page.file)), /replaceVariables/);
  const { layers } = json<{ layers: { fragments: { layer: string }[]; native: unknown[] }[] }>(built, PACK_FILES.probes);
  assert.deepEqual(new Set(layers[0]!.fragments.map(v => v.layer)), new Set(['rule', 'page']));
  assert.ok(Array.isArray(layers[0]!.native));
});
