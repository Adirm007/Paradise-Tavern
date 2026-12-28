import assert from 'node:assert/strict';
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test, { describe } from 'node:test';
import { ParadiseEngine } from '../src/core/engine';
import { replyOf } from '../src/core/reply';
import { pageChat } from '../src/core/sync';
import { plainWording } from '../src/core/lore';
import { takeAsides } from '../src/core/prose';
import { layoutOf, takeReply, uncover, wrapReply, type LayoutRecord } from '../src/shared/layout';
import { PACK_FILES } from '../src/shared/pack';
import { atelier } from './cards';
import { build, buildFrom, engineWith, newStory, play, tempDir } from './kit';

const layoutFile = async (): Promise<LayoutRecord> => JSON.parse(readFileSync(path.join((await build('tram')).dir, PACK_FILES.layout), 'utf8')) as LayoutRecord;

describe('一条回复怎么分开', () => {
  test('外壳、抬头、正文前后的块和只有属性的记号各归各位', async () => {
    const layout = await layoutFile();
    assert.equal(layout.frame, '<content>\n<chapter>{{chapter}}</chapter>\n<clock>{{clock}}</clock>\n<main_text>\n{{prose}}\n</main_text>\n</content>');
    assert.deepEqual(layout.shells.slice(0, 2), ['content', 'main_text']);
    const parts = Object.fromEntries(layout.parts.map((item) => [item.name, item]));
    assert.deepEqual([parts.chapter?.where, parts.clock?.where, parts.seat_check?.where, parts.backseat?.where], ['head', 'head', 'before', 'after']);
    assert.equal(parts.backseat!.title, '后排的闲话');
    assert.equal(parts.ticket!.flag, true);
    assert.equal(parts.seat_check!.quiet, true, '作者自己藏起来的块不给读者看');
    assert.ok(layout.marks.includes('tunnel'), '写在发生处的记号留在正文里');
    // An identifier that only files a document goes; one that another entry refers to stays.
    assert.ok(layout.covers!.includes('tram_line_notes'));
    assert.ok(!layout.covers!.includes('conductor'));
  });

  test('给主笔的说明不再要求套标签，运行时脚本塞进来的也一样', async () => {
    const engine = await engineWith('tram');
    const story = await newStory(engine, 'tram');
    const { packet } = await play(engine, story, '我把那年夏天递给他。', { prose: '票夹咔哒一响。', parts: [{ name: 'clock', text: '01:20' }] });
    assert.doesNotMatch(packet, /<\/?(?:content|main_text|chapter|clock|seat_check|backseat|tram_format|tram_line_notes|START|END)[\s>]/);
    assert.match(packet, /末班电车: `parts\.chapter`：第一夜\n`parts\.clock`：01:20\n`prose`：票夹咔哒一响。/);
    assert.match(packet, /`parts\.chapter`/);
    assert.match(packet, /`parts\.seat_check`/);
    assert.match(packet, /`parts\.ticket`（填 `no="票号" from="起点" to="终点"`）/);
    assert.match(packet, /<tunnel>隧道里的一句话<\/tunnel>/, '演出记号照旧写在正文里');
    assert.match(packet, /本轮把正文写进 `prose`，并另外输出一个 `parts\.backseat`：后排的人此刻在议论什么/);
    assert.match(packet, /线路从海岸到旧城，共十一站/);
    assert.match(packet, /【乘客须知】\n不要坐靠门的位置/);
    assert.match(packet, /<conductor>\n售票员从不眨眼/);
    assert.match(packet, /对白写成 \{角色\}「对白」/);
    assert.doesNotMatch(packet, /酒馆预设|闭合方式/);
  });

  test('交上来的分项落进各自的位置，原卡界面拿到的仍是整段', async () => {
    const engine = await engineWith('tram');
    const story = await newStory(engine, 'tram');
    const { turn } = await play(engine, story, '我坐到后排。', {
      prose: '{售票员}「后排请便。」\n\n<tunnel>有人在数枕木。</tunnel>',
      parts: [{ name: 'clock', text: '01:35' }, { name: '后排的闲话', text: '他们说第七站今晚会停。' }, { name: 'seat_check', text: '第三节，三人。' }, { name: 'ticket', text: 'no="0135" from="海岸" to="第七站"' }],
    });
    const saved = story.turn(turn)!;
    assert.equal(saved.prose, '{售票员}「后排请便。」\n\n<tunnel>有人在数枕木。</tunnel>\n\n<ticket no="0135" from="海岸" to="第七站"/>');
    assert.equal(saved.info.parts!.chapter, '第一夜', '没有交的抬头沿用上一幕');
    assert.equal(saved.scene.time, '01:35');
    const layout = await layoutFile();
    const whole = replyOf(layout, saved);
    assert.match(whole, /^<seat_check>第三节，三人。<\/seat_check>\n\n<content>\n<chapter>第一夜<\/chapter>\n<clock>01:35<\/clock>\n<main_text>\n\{售票员\}/);
    assert.match(whole, /<\/content>\n\n<backseat>他们说第七站今晚会停。<\/backseat>$/);
    // The card's own check runs over the whole message and has to find it complete.
    assert.deepEqual(story.state(turn).$vars, { 结构: '完整' });
  });

  test('主笔按老习惯套了标签也照收，不丢一个字', async () => {
    const engine = await engineWith('tram');
    const story = await newStory(engine, 'tram');
    const { turn } = await play(engine, story, '我坐到后排。', { prose: '<seat_check>\n三人。\n</seat_check>\n<content>\n<chapter>第二夜</chapter>\n<clock>02:00</clock>\n<main_text>\n灯又暗了一格。\n</main_text>\n</content>\n<backseat>\n有人咳嗽。\n</backseat>\n<unheard>\n谁也没写过规矩的一块\n</unheard>\n末尾多出来的一句。' });
    const saved = story.turn(turn)!;
    assert.equal(saved.prose, '灯又暗了一格。');
    assert.deepEqual(saved.info.parts, { chapter: '第二夜', clock: '02:00', seat_check: '三人。', backseat: '有人咳嗽。' });
    assert.deepEqual(saved.info.asides, [{ name: 'unheard', text: '谁也没写过规矩的一块' }, { name: '正文以外', text: '末尾多出来的一句。' }]);
  });

  test('没有收尾的外壳、写进正文里的分项也认得', async () => {
    const layout = await layoutFile();
    const open = takeReply(layout, '<content>\n<chapter>第三夜\n<main_text>\n雨停了。\n<backseat>\n后排没有人。\n</backseat>\n他站起来。');
    assert.equal(open.parts.chapter, '第三夜');
    assert.equal(open.parts.backseat, '后排没有人。');
    assert.match(open.prose, /雨停了。/);
    assert.equal(wrapReply(layout, open.prose, open.parts).includes('<backseat>后排没有人。</backseat>'), true);
  });

  test('早先装订的卡没有版式文件，载入时现算出同一份', async () => {
    const { dir } = await build('tram');
    const old = path.join(tempDir('old-pack'), 'tram');
    cpSync(dir, old, { recursive: true });
    rmSync(path.join(old, PACK_FILES.layout));
    const integrity = path.join(old, 'integrity.json');
    writeFileSync(integrity, readFileSync(integrity));
    const engine = new ParadiseEngine(tempDir('old-data'));
    try {
      const manifest = JSON.parse(readFileSync(path.join(old, PACK_FILES.manifest), 'utf8')) as { id: string; version: string };
      cpSync(old, path.join(engine.packs.root, manifest.id, manifest.version), { recursive: true });
      const pack = engine.packs.load(manifest.id, manifest.version);
      const { frame, parts } = await layoutFile();
      assert.equal(pack.layout.frame, frame);
      assert.deepEqual(pack.layout.parts.map((item) => item.name).sort(), parts.map((item) => item.name).sort());
    } finally { engine.close(); }
  });

  test('转述整份变量的块由【状态】代替，别处提到它也跟着改称', async () => {
    const card = atelier() as any;
    const { entries } = card.data.character_book;
    const add = (comment: string, content: string) => entries.push({ ...structuredClone(entries.at(-1)), id: entries.length + 1, comment, content, enabled: true });
    add('账本', '<ledger_now>\n{{format_message_variable::stat_data}}\n</ledger_now>');
    add('买卖的规矩', '花钱前先查看<status_current_variables>里的资金；`<ledger_now>` 块里没有的货，店里就是没有。ledger_now 之外的数目都不算。');
    add('价目', "<%_ if (getvar('stat_data.世界.季节') === '春') { _%>\n春天的价目照<ledger_now>来。\n<%_ } _%>");
    const file = path.join(tempDir('relays'), 'relays.json');
    writeFileSync(file, JSON.stringify(card));
    const built = await buildFrom([file], 'relays');
    assert.deepEqual(built.gate.problems, []);
    const layout = JSON.parse(readFileSync(path.join(built.dir, PACK_FILES.layout), 'utf8')) as LayoutRecord;
    assert.deepEqual([...layout.relays!].sort(), ['ledger_now', 'status_current_variables']);
    const engine = await engineWith();
    engine.packs.install(built.dir);
    const { packet } = await play(engine, await newStory(engine, 'relays'), '我数了数钱袋。', { prose: '铜币叮当响。' });
    assert.match(packet, /花钱前先查看【状态】里的资金；【状态】里没有的货，店里就是没有。【状态】之外的数目都不算。/);
    assert.match(packet, /春天的价目照【状态】来。/);
    assert.match(packet, /## 状态（完整）/);
    assert.doesNotMatch(packet, /ledger_now|status_current_variable/);
    // A card bound before this was known still tells by the name the framework teaches.
    const early = layoutOf({ sections: [], lore: [{ title: '规矩', text: '先看<status_current_variable>里的钱包', body: null, kind: 'world', enabled: true }], openings: [], regexes: [], programs: [] });
    assert.deepEqual(early.relays, ['status_current_variable']);
    assert.equal(plainWording('先看<status_current_variable>里的钱包', early), '先看【状态】里的钱包');
  });

  test('没有规定外壳的卡，通用外壳直接拆掉', async () => {
    assert.deepEqual(takeAsides('<thinking>先想一想</thinking>\n<content>\n<正文>\n门开了。\n</正文>\n<旁注>给作者看的</旁注>\n</content>'), { prose: '门开了。', asides: [{ name: 'thinking', text: '先想一想' }, { name: '旁注', text: '给作者看的' }] });
    const plain = layoutOf({ sections: [], lore: [], openings: [], regexes: [], programs: [] });
    assert.equal(plain.frame, '');
    assert.equal(uncover({ ...plain, covers: ['a_note'] }, '<a_note>\n一\n</a_note>'), '一');
    assert.equal(uncover({ ...plain, covers: ['a_note'] }, '<a_note>\n一\n</a_note>\n二'), '<a_note>\n一\n</a_note>\n二');
  });

  test('原卡页拿到的每一条消息都带着它自己的外壳', async () => {
    const engine = await engineWith('tram');
    const story = await newStory(engine, 'tram');
    await play(engine, story, '我坐下。', { prose: '他点点头。' });
    const chat = pageChat(story, engine.packs.load(story.db.meta().pack_id, story.db.meta().pack_version));
    assert.match(JSON.stringify(chat), /<main_text>\\n他点点头。\\n<\/main_text>/);
  });
});
