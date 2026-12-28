/** From a scene's raw text to what the player sees: beats, stage directions, names, and the briefs card panels write. */
import { NO_LAYOUT } from '../src/shared/layout';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { heldAsset } from '../src/core/cues';
import { nativeWording } from '../src/core/lore';
import { exportStory } from '../src/core/exporter';
import { parseProse, readingText } from '../src/core/prose';
import { heroName } from '../src/core/state';
import { pageChat, storyView } from '../src/core/sync';
import { briefOf } from '../src/shared/text';
import { BARE, beatsOf, setsOf } from '../src/ui/stage/script';
import { build, buildFrom, engineWith, newStory, play, tempDir } from './kit';

const shape = (text: string) => parseProse(text).map((block) => [block.t, block.who ?? block.kind ?? '', block.text]);

describe('正文怎么读', () => {
  test('地点与时间是场景，别的名目是说明，演出标记不算文字', () => {
    assert.deepEqual(shape('【深夜 · 旧港】\n[地点：码头]\n【第三日 10:30】\n[系统：获得钥匙]\n[插画:rooftop]\n[背景音乐:晚潮]\n雨停了。'), [['scene', '', '深夜 · 旧港'], ['scene', '', '地点：码头'], ['scene', '', '第三日 10:30'], ['effect', '系统', '获得钥匙'], ['media', '插画', 'rooftop'], ['media', '背景音乐', '晚潮'], ['narr', '', '雨停了。']]);
  });
  test('三种对白写法、心声与附件', () => {
    assert.deepEqual(shape('{林舟|警觉}「谁？」\n林舟（低声）：「进来。」\n林舟（内心）：『不对劲。』\n给你。[附件:钥匙.png]'), [['say', '林舟', '「谁？」'], ['say', '林舟', '「进来。」'], ['think', '林舟', '『不对劲。』'], ['narr', '', '给你。'], ['media', 'gift', '钥匙.png']]);
    assert.deepEqual(shape('{林舟}「谁？」\n【露米】：「我。」\n【深夜：码头】「不是名字」'), [['say', '林舟', '「谁？」'], ['say', '露米', '「我。」'], ['narr', '', '【深夜：码头】「不是名字」']]);
  });
  test('冒号前的叙事长句不误判成说话人，常见中文与音译人名照常认得', () => {
    const prose = [
      '最前排的几位常客也皱起眉头出声制止：“请你遵守规矩。”',
      '我在那张便签纸的空白角落补写一行小字：“下次见。”',
      '紧挨着的左侧座位飘来一声莫名斯文的小声嘀咕：“好吵。”',
      '彼得：「门没锁。」',
      '和也（低声）：「先别动。」',
      '向晚：「我听见了。」',
    ].join('\n');
    assert.deepEqual(shape(prose), [
      ['narr', '', '最前排的几位常客也皱起眉头出声制止：“请你遵守规矩。”\n\n我在那张便签纸的空白角落补写一行小字：“下次见。”\n\n紧挨着的左侧座位飘来一声莫名斯文的小声嘀咕：“好吵。”'],
      ['say', '彼得', '「门没锁。」'],
      ['say', '和也', '「先别动。」'],
      ['say', '向晚', '「我听见了。」'],
    ]);
  });
  test('带子标签的块一项一行；给程序用的键不念，反复的唱词不并', () => {
    assert.deepEqual(shape('<visitor><name>阿桃</name><title>阿桃</title><line>门没锁。</line><art_ref>peach_01</art_ref><职业>花匠</职业></visitor>\n<song>啦啦啦\n啦啦啦</song>'), [['effect', 'visitor', '阿桃\n门没锁。\n职业：花匠'], ['effect', 'song', '啦啦啦\n啦啦啦']]);
  });
});

describe('双语正文', () => {
  const twins = (text: string) => parseProse(text).map((block) => [block.t, block.who ?? '', block.text, ...(block.gloss ? [`${block.gloss.under ? '下' : '上'}:${block.gloss.text}`] : [])]);
  test('原文裹在记号里：和紧跟的译文合成一句，记号不露出来', () => {
    const prose = '☆‹雨はまだ止まない。›\n雨还没有停。\n☆‹「ただいま。遅くなってごめん」›\n{露米|小声}「我回来了。对不起，来晚了」\n☆‹「……！」›\n林舟：「……！」\n她把伞收好。\n灯亮着。';
    assert.deepEqual(twins(prose), [['narr', '', '雨还没有停。', '上:雨はまだ止まない。'], ['say', '露米', '「我回来了。对不起，来晚了」', '上:「ただいま。遅くなってごめん」'], ['say', '林舟', '「……！」'], ['narr', '', '她把伞收好。\n\n灯亮着。']]);
    assert.equal(parseProse(prose)[0]!.gloss!.lang, 'ja');
    // What is remembered and searched holds each line once, in the reader's language.
    assert.equal(readingText(parseProse(prose)), '雨还没有停。\n露米：「我回来了。对不起，来晚了」\n林舟：「……！」\n她把伞收好。\n\n灯亮着。');
  });
  test('用标签分两种语言、译文写在后面的记号里、一段对一段，都认得', () => {
    assert.deepEqual(twins('<ja>雨はまだ止まない。</ja>雨还没有停。'), [['narr', '', '雨还没有停。', '上:雨はまだ止まない。']]);
    assert.deepEqual(twins('<my_original>\n雨はまだ止まない。\n「ただいま」\n</my_original>\n<my_translation>\n雨还没有停。\n「我回来了」\n</my_translation>'), [['narr', '', '雨还没有停。', '上:雨はまだ止まない。'], ['say', '', '「我回来了」', '上:「ただいま」']]);
    assert.deepEqual(twins('雨はまだ止まない。\n☆‹雨还没有停。›\n露米：「ただいま。遅くなってごめん」\n☆‹「我回来了。对不起，来晚了」›'), [['narr', '', '雨还没有停。', '上:雨はまだ止まない。'], ['say', '露米', '「我回来了。对不起，来晚了」', '上:「ただいま。遅くなってごめん」']]);
    assert.deepEqual(twins('雨还没有停。\n☆‹雨はまだ止まない。›\n露米：「我回来了。对不起，来晚了」\n☆‹「ただいま。遅くなってごめん」›'), [['narr', '', '雨还没有停。', '下:雨はまだ止まない。'], ['say', '露米', '「我回来了。对不起，来晚了」', '下:「ただいま。遅くなってごめん」']]);
  });
  test('一句里有话有旁白：话配话，旁白配旁白', () => {
    assert.deepEqual(twins('☆‹「怖いよ」と露米は即答した。「でも、行く。」›\n{露米}「怕啊。」露米立刻答道。「可是，我去。」'), [['say', '露米', '「怕啊。」', '上:「怖いよ」'], ['narr', '', '露米立刻答道。「可是，我去。」', '上:と露米は即答した。「でも、行く。」']]);
  });
  test('带名字的块里也一样：记号不露，谁说的话写着谁', () => {
    const [block] = parseProse('<magic name="灯火">\n☆‹灯りが広がった。›\n灯光漫开来。\n☆‹「消えるな！」›\n{露米|急切}「别灭！」\n</magic>');
    assert.deepEqual([block!.t, block!.kind, block!.mood, block!.text], ['effect', 'magic', '灯火', '灯光漫开来。\n露米：「别灭！」']);
    assert.deepEqual(block!.parts!.map((part) => [part.t, part.who ?? '', part.text, part.gloss?.text]), [['narr', '', '灯光漫开来。', '灯りが広がった。'], ['say', '露米', '「别灭！」', '「消えるな！」']]);
  });
  test('只是记号的不硬凑成双语；平常的括号和书名号照旧', () => {
    assert.deepEqual(twins('☆‹门开了。›\n风灌进来。'), [['narr', '', '门开了。\n\n风灌进来。']]);
    assert.deepEqual(twins('☆‹露米：「谁？」›\n没有人回答。'), [['say', '露米', '「谁？」'], ['narr', '', '没有人回答。']]);
    assert.deepEqual(twins('♪（<b>Moonlight</b> Sonata）\n琴声从楼上传来。'), [['narr', '', '♪（Moonlight Sonata）\n\n琴声从楼上传来。']]);
    assert.deepEqual(twins('«Кто там?»\nНикто не ответил.'), [['narr', '', '«Кто там?»\n\nНикто не ответил.']]);
  });
  test('逐句演时原文跟着译文走，长句分几屏就分几份；导出两种语言都在', async () => {
    const engine = await engineWith('letters');
    const story = await newStory(engine, 'letters');
    const [here, there] = ['雨还没有停，灯一盏一盏地暗下去，街上只剩下水声。', '雨はまだ止まず、灯りがひとつずつ消えて、通りには水音だけが残った。'];
    await play(engine, story, '等。', { prose: `☆‹${there.repeat(9)}›\n${here.repeat(9)}\n☆‹「ただいま。遅くなってごめん」›\n露米：「我回来了。对不起，来晚了」` });
    const turn = storyView(engine, story).turns.at(-1)!;
    const beats = beatsOf(turn, '林越').flatMap((beat) => (beat.kind === 'narr' || beat.kind === 'say' ? [beat] : []));
    assert.ok(beats.length > 2);
    assert.equal(beats.map((beat) => beat.text).join(''), `${here.repeat(9)}「我回来了。对不起，来晚了」`);
    assert.equal(beats.map((beat) => beat.gloss!.text).join(''), `${there.repeat(9)}「ただいま。遅くなってごめん」`);
    for (const beat of beats) assert.ok(beat.gloss!.text.length < beat.text.length * 2.2, `${beat.text.length} / ${beat.gloss!.text.length}`);
    const { file } = exportStory(story, engine.packOf(story).pack, tempDir('out'), 'markdown');
    assert.match(readFileSync(file, 'utf8'), /「ただいま。遅くなってごめん」\n\n\*\*露米\*\*：「我回来了。对不起，来晚了」/);
  });
});

describe('卡自己的立绘、背景与配乐', () => {
  const prose = '[背景:天台]\n[BGM:晚潮]\n[立绘:千夏|害羞]\n千夏：「你来了。」\n[CG:03]\n风很大。\n[语音:千夏|12]\n千夏：「听好了。」';
  test('显示规则里的素材按用途登台，大图只送编号', async () => {
    const engine = await engineWith('radio');
    const story = await newStory(engine, 'radio');
    await play(engine, story, '上楼。', { prose });
    await play(engine, story, '坐下。', { prose: '千夏：「冷吗？」\n[背景:广播室]\n灯亮了。' });
    const { turns } = storyView(engine, story);
    const turn = turns.at(-2)!;
    assert.deepEqual(turn.blocks.filter((block) => block.t === 'media').map((block) => [block.role, Boolean(block.film), block.src!.startsWith('held:') ? 'held' : block.src]), [['backdrop', false, 'held'], ['music', false, 'https://media.example.org/bgm/晚潮.ogg'], ['figure', false, 'held'], ['picture', true, 'https://media.example.org/cg/03.webm'], ['sound', false, 'https://media.example.org/voice/千夏/12.mp3']]);
    const back = heldAsset(turn.blocks[0]!.src!)!;
    assert.equal(back.mime, 'image/svg+xml');
    assert.match(back.data.toString('utf8'), /^<svg[\s\S]*<\/svg>$/);
    assert.equal(heldAsset('held:nothing'), null);

    const beats = beatsOf(turn, story.db.meta().cfg.user ?? '');
    const said = beats.filter((beat) => beat.kind === 'say' || beat.kind === 'narr');
    assert.deepEqual(said.map((beat) => [beat.set.backdrop?.name, beat.set.music?.name, beat.set.faces.千夏?.name, beat.set.picture?.name ?? null, beat.sounds?.length ?? 0]), [['天台', '晚潮', '千夏|害羞', null, 0], ['天台', '晚潮', '千夏|害羞', '03', 0], ['天台', '晚潮', '千夏|害羞', '03', 1]]);
    // The next scene opens on the stage the last one left, without its close-up.
    const sets = setsOf(turns, '林越');
    assert.deepEqual([sets.at(-1)!.backdrop!.name, sets.at(-1)!.music!.name, sets.at(-1)!.picture, sets.at(-1)!.front], ['天台', '晚潮', undefined, '千夏']);
    const next = beatsOf(turns.at(-1)!, '林越', sets.at(-1));
    assert.equal(next.at(-1)!.set.backdrop!.name, '广播室');
    assert.equal(sets[0], BARE);
  });

  test('没有素材规则的卡不受影响；只写名字的标记和随对白换脸也认得', async () => {
    const engine = await engineWith('letters');
    const plain = await newStory(engine, 'letters');
    await play(engine, plain, '等。', { prose: '[立绘:局长|笑]\n局长：「早。」' });
    assert.deepEqual(storyView(engine, plain).turns.at(-1)!.blocks.map((block) => [block.t, block.src, block.face]), [['media', undefined, undefined], ['say', undefined, undefined]]);
    const rule = (name: string, find: string, replace: string) => ({ id: name, scriptName: name, findRegex: find, replaceString: replace, trimStrings: [], placement: [2], disabled: false, markdownOnly: true, promptOnly: false, runOnEdit: true, substituteRegex: 0, minDepth: null, maxDepth: null });
    const file = path.join(tempDir('faces'), 'faces.json');
    writeFileSync(file, JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: { name: '花房', description: '午后的花房。', first_mes: '门没锁。', extensions: { regex_scripts: [
      rule('差分', '/^\\[([^\\]|_]+)_([^\\]]+)\\]$/gm', '<img class="chara" src="https://img.example.org/$1/$2.png">'), rule('带脸的对白', '/^\\{([^|}]+)\\|([^}]+)\\}「([^」]*)」$/gm', '<div class="talk"><img src="https://img.example.org/$1/$2.png"><q>$3</q></div>'),
    ] } } }));
    engine.packs.install((await buildFrom([file], 'faces')).dir);
    const story = await newStory(engine, 'faces');
    await play(engine, story, '推门。', { prose: '[阿桃_微笑]\n{阿桃|惊讶}「你怎么来了？」\n[不是立绘]\n她放下喷壶。' });
    const turn = storyView(engine, story).turns.at(-1)!;
    assert.deepEqual(turn.blocks.map((block) => [block.t, block.role ?? '', block.src ?? block.face ?? '']), [['media', 'figure', 'https://img.example.org/阿桃/微笑.png'], ['say', '', 'https://img.example.org/阿桃/惊讶.png'], ['scene', '', ''], ['narr', '', '']]);
    assert.equal(beatsOf(turn, '林越').find((beat) => beat.kind === 'say')!.set.faces.阿桃!.src, 'https://img.example.org/阿桃/惊讶.png');
  });
});

describe('卡自己的显示规则管到自带舞台', () => {
  const rule = (name: string, find: string, replace: string) => ({ id: name, scriptName: name, findRegex: find, replaceString: replace, trimStrings: [], placement: [2], disabled: false, markdownOnly: true, promptOnly: false, runOnEdit: true, substituteRegex: 0, minDepth: null, maxDepth: null });
  const dressed = async (id: string, rules: ReturnType<typeof rule>[]) => {
    const engine = await engineWith('letters');
    const file = path.join(tempDir(id), `${id}.json`);
    writeFileSync(file, JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: { name: id, description: '一座旧剧院。', first_mes: '幕布还没拉开。', extensions: { regex_scripts: rules } } }));
    engine.packs.install((await buildFrom([file], id)).dir);
    return { engine, story: await newStory(engine, id) };
  };
  const seen = (engine: Parameters<typeof storyView>[0], story: Parameters<typeof storyView>[1]) => storyView(engine, story).turns.at(-1)!.blocks.map((block) => [block.t, block.who ?? '', block.text]);

  test('面板记号不念，藏起来的段落不露，改过的措辞照改；谁在说话还认得', async () => {
    const { engine, story } = await dressed('playhouse', [
      rule('状态栏', '/\\[状态\\]/g', '<div class="bar">体力 {{getvar::体力}}</div>'), rule('面板', '/<Board\\/>/g', '```html\n<!doctype html><html><body>$1<script>draw()</script></body></html>\n```'),
      rule('幕名', '/\\[ACT-1\\]/g', '<h2 class="act">第一幕 · 雨夜</h2>'), rule('系统提示', '/\\[系统：([^\\]]+)\\]/g', '<div class="sys">$1</div>'),
      rule('隐藏推演', '/<后台>[\\s\\S]*?<\\/后台>/g', ''), rule('去掉标记', '/\\{[^}]*\\}/g', ''), rule('措辞', '/见鬼/g', '天哪'), rule('首行', '/^（第\\d+稿）.*\\n/', ''),
    ]);
    await play(engine, story, '入座。', { prose: '（第3稿）雨夜\n[ACT-1]\n灯暗了下来。\n[状态]\n<后台>\n凶手是经理。\n{经理|紧张}「不是我。」\n</后台>\n{林舟|警觉}「见鬼，谁在那里？」\n[系统：获得钥匙]\n有人低声说：见鬼。{叹气}\n<Board/>' });
    assert.deepEqual(seen(engine, story), [['scene', '', '第一幕 · 雨夜'], ['narr', '', '灯暗了下来。'], ['say', '林舟', '「天哪，谁在那里？」'], ['effect', '', '获得钥匙'], ['narr', '', '有人低声说：天哪。']]);
    const event = story.memory.items(story.head).find((item) => item.kind === 'event')!;
    assert.doesNotMatch(event.text, /状态|凶手|Board|第3稿/, '自动记下的事件也不含这些');
    const manuscript = readFileSync(engine.exportStory(story, 'markdown').file, 'utf8');
    assert.match(manuscript, /第一幕 · 雨夜/);
    assert.doesNotMatch(manuscript, /\[状态\]|凶手/);
  });

  test('整篇都被卡收走时，舞台照旧念正文；成对标签只包着故事时不动', async () => {
    const { engine, story } = await dressed('curtain', [rule('收走', '/^[\\s\\S]+$/', ''), rule('外框', '/<剧场>/g', '<div class="box"><b>正在上演</b>'), rule('外框尾', '/<\\/剧场>/g', '</div>')]);
    await play(engine, story, '入座。', { prose: `<剧场>\n${'大幕缓缓拉开，灯光一盏一盏地亮起来。'.repeat(12)}\n林舟：「开始了。」\n</剧场>` });
    const blocks = seen(engine, story);
    assert.ok(blocks.some(([, , text]) => text!.includes('大幕缓缓拉开')));
    assert.ok(blocks.every(([, , text]) => !text!.includes('正在上演')));
  });
});

describe('名字', () => {
  test('玩家没起名时，从卡的状态或主笔那里认下来；自己起过的不动', async () => {
    assert.equal(heroName({ 主角: { 姓名: '林越' } }), '林越');
    assert.equal(heroName({ player: { name: ['阿澈', '名字'] } }), '阿澈');
    for (const name of ['', '玩家', '未命名', '{{user}}', '一个长到不可能是名字的占位说明文字啊']) assert.equal(heroName({ 主角: { 姓名: name } }), null, name);
    const engine = await engineWith('radio');
    const story = await newStory(engine, 'radio', undefined, '');
    await play(engine, story, '我叫阿澈。', { prose: '千夏：「你好，{{user}}。」', scene: { player: '阿澈', place: '天台' } });
    const seen = storyView(engine, story);
    assert.equal(seen.user, '阿澈');
    assert.equal(seen.turns.at(-1)!.blocks[0]!.text, '「你好，阿澈。」', '主笔误带的占位在落盘时换成名字');
    assert.equal((seen.turns.at(-1)!.scene as { player?: string }).player, undefined);
    await play(engine, story, '其实我叫别的。', { prose: '「哦。」', scene: { player: '别人' } });
    assert.equal(storyView(engine, story).user, '阿澈');
  });
});

describe('卡自己的开局表', () => {
  test('在卡的面板里填的名字先于平时用的名字；没有面板的开场，玩家起的名字谁也不改', async () => {
    const engine = await engineWith('radio');
    const [form, plain] = (await engine.packs.load('radio', engine.packs.latest('radio')!)).openings;
    const asked = await newStory(engine, 'radio', form!.id, '林越');
    await play(engine, asked, '我叫阿澈，去了天台。', { prose: '千夏：「你好，{{user}}。」', scene: { player: '阿澈' } });
    assert.equal(storyView(engine, asked).user, '阿澈');
    await play(engine, asked, '我改主意了。', { prose: '「哦。」', scene: { player: '别人' } });
    assert.equal(storyView(engine, asked).user, '阿澈', '填过一次就定下来');
    assert.equal(engine.library.pref('player.name'), '林越', '平时用的名字不受影响');
    const told = await newStory(engine, 'radio', plain!.id, '林越');
    await play(engine, told, '我来了。', { prose: '「嗯。」', scene: { player: '阿澈' } });
    assert.equal(storyView(engine, told).user, '林越');
  });
});

describe('面板代写的行动', () => {
  const brief = '<start_request 姓名="林越" 出身="海港" 难度="3">\n# 开局要求\n请单独输出一次正式变量块。\n</start_request>';
  test('读者看摘要，主笔拿全文；里面的单回复咒语换成本架构的说法', async () => {
    assert.equal(briefOf(brief), '林越 · 海港');
    assert.equal(briefOf(`${brief}\n然后出门。`), '林越 · 海港\n然后出门。');
    assert.equal(briefOf('<note>\n【从码头醒来，身上只有一把钥匙】\n</note>'), '从码头醒来，身上只有一把钥匙');
    for (const plain of ['推门进去。', '<b>推门</b>', '他说 <没有闭合']) assert.equal(briefOf(plain), null, plain);
    const { pack } = await build('atelier');
    const traits = { ...pack.manifest.state, layout: NO_LAYOUT };
    const said = nativeWording('回复末尾单独输出 <UpdateVariable>，写真实 JSONPatch，不要把更新写进思考。', traits);
    assert.doesNotMatch(said, /UpdateVariable|JSONPatch/);
    assert.match(said, /state/);
    assert.equal(nativeWording('他把钥匙放在桌上。', traits), '他把钥匙放在桌上。');
  });

  test('原卡页拿回主笔写下的原始改动，而不是结算之后的整棵树', async () => {
    const engine = await engineWith('atelier');
    const story = await newStory(engine, 'atelier');
    await play(engine, story, '开炉。', { prose: '火旺了起来。', state: '露米.好感 += 2 // 帮了忙' });
    const text = pageChat(story, engine.packs.load('atelier', engine.packs.latest('atelier')!)).at(-1)!.text;
    assert.match(text, /火旺了起来。/);
    const update = /<UpdateVariable>[\s\S]*<\/UpdateVariable>/.exec(text)?.[0] ?? '';
    assert.match(update, /露米/);
    assert.match(update, /好感/);
    assert.doesNotMatch(update, /世界|工坊|库存/);
    await play(engine, story, '等着。', { prose: '火慢慢小下去。' });
    assert.match(pageChat(story, engine.packs.load('atelier', engine.packs.latest('atelier')!)).at(-1)!.text, /<UpdateVariable>\s*<JSONPatch>\s*\[\]\s*<\/JSONPatch>\s*<\/UpdateVariable>/, '什么都没变的一幕也有它认得的空块');
  });
});
