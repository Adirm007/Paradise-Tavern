/** Every channel the panel and the card's own page use, driven through the built server the way the host drives it. */
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { before, describe, test } from 'node:test';
import type { Tree } from '../src/shared/api';
import { promptText } from '../src/shared/prompts';
import { cover } from './cards';
import { build } from './kit';
import { appDir, dist, opened, page, serve } from './serve';
import type { Wire } from './wire';

const picture = cover([120, 60, 90], [240, 210, 160], 5, 60, 80);
/** One act and one commit, spoken by the panel and the writer over the wire. */
async function scene(wire: Wire, story: string, action: string, commit: Record<string, unknown>, files?: number[]) {
  const { token } = await wire.app('act', { story, action, files });
  const packet = await wire.tool('rp_begin_turn', { turn_token: token });
  const ctx = /ctx (c\d+-[0-9a-f]{4})/.exec(packet.text)?.[1];
  const pages = Number(/共 (\d+) 页/.exec(packet.text)?.[1] ?? 1);
  for (let at = 2; at <= pages; at += 1) await wire.tool('rp_more', { turn_token: token, page: at });
  const done = await wire.tool('rp_commit_turn', { turn_token: token, ctx, ...commit });
  assert.equal(done.error, false, done.text);
  return { token, packet, done };
}

describe('主题与素材', () => {
  test('主题引用的外站域名随主题进出放行清单，背景与字体跟着主题走', async () => {
    const { wire } = await serve();
    const allowed = async () => ((await page(wire)).content._meta.ui.csp.resourceDomains ?? []) as string[];
    await wire.app('theme.save', { id: 'th-sea', name: '海', data: { base: 'atlas', css: '@import url("https://fonts.example.org/a.css"); .pt-stage { background: url(https://img.example.org/sea.jpg) }', backdrop: { url: 'https://bg.example.org/1.png' }, vars: { '--pt-texture': 'url(https://tile.example.org/t.png)' } } });
    assert.deepEqual((await allowed()).sort(), ['https://bg.example.org', 'https://fonts.example.org', 'https://img.example.org', 'https://tile.example.org']);
    const made = await wire.app('asset.add', { owner: 'theme:th-sea', upload: await wire.upload(picture, 'sea.png', 900), name: 'sea.png', mime: 'image/png' });
    const face = await wire.app('asset.add', { owner: 'cast:旧书信.局长', upload: await wire.upload(picture, 'face.png'), name: 'face.png', mime: 'image/png' });
    assert.equal(made.size, picture.length);
    const first = await wire.app('asset.get', { id: made.id, offset: 0, limit: 100 });
    const rest = await wire.app('asset.get', { id: made.id, offset: 100 });
    assert.equal(Buffer.concat([Buffer.from(first.data, 'base64'), Buffer.from(rest.data, 'base64')]).equals(picture), true);
    const late = await wire.upload(picture, 'x.png');
    for (const wrong of [{ owner: 'pack:x', mime: 'image/png' }, { owner: 'theme:th-sea', mime: 'text/html' }]) assert.equal((await wire.raw('asset.add', { ...wrong, upload: late, name: 'x' })).ok, false);
    await wire.app('theme.remove', { id: 'th-sea' });
    assert.deepEqual(await allowed(), []);
    assert.equal((await wire.raw('asset.get', { id: made.id, offset: 0 })).ok, false, '主题删掉，它的背景图也不留');
    assert.deepEqual((await wire.app('sync', {})).library!.assets.map((item) => item.id), [face.id], '别处的图不受牵连');
    assert.match(String((await wire.raw('asset.get', { id: `held:${'0'.repeat(20)}`, offset: 0 }) as { error?: string }).error), /重新翻开/);
  });

  test('随插件带的字体按需取，名字不能跳出目录；卡名是中文也能单独记住装帧', async () => {
    mkdirSync(path.join(appDir, 'fonts'), { recursive: true });
    copyFileSync(path.resolve(dist, '../src/ui/public/fonts/pt-cinzel.woff2'), path.join(appDir, 'fonts/pt-cinzel.woff2'));
    const { wire } = await serve();
    const font = await wire.app('font.get', { name: 'pt-cinzel', offset: 0 });
    assert.equal(Buffer.from(font.data, 'base64').subarray(0, 4).toString('latin1'), 'wOF2');
    for (const name of ['../../package', 'pt-none', 'PT']) assert.equal((await wire.raw('font.get', { name, offset: 0 })).ok, false, name);
    for (const key of ['ui.theme:旧书信', 'ui.cast:夏末电台', 'ui.view:harbor', 'engine.abilities']) assert.equal((await wire.raw('pref', { key, value: 'x' })).ok, true, key);
    assert.equal((await wire.app('sync', {})).library!.prefs['ui.theme:旧书信'], 'x');
    await wire.app('pref', { key: 'ui.theme:旧书信', value: null });
    assert.equal('ui.theme:旧书信' in (await wire.app('sync', {})).library!.prefs, false);
  });
});

describe('玩家的规矩', () => {
  test('存、选、只给一段故事用、删掉，都从面板走通；不选就没有这一段', async () => {
    const { wire } = await serve();
    const { story } = await opened(wire, (await build('letters')).dir);
    const of = async () => (await wire.app('sync', { story })).story!;
    assert.equal((await of()).house, null);
    assert.doesNotMatch((await scene(wire, story, '敲门。', { prose: '没有人应。' })).packet.text, /玩家的写作要求/);
    const preset = { id: 'p-quiet', name: '安静', note: '', blocks: [{ id: 'a', title: '文风', text: '不用感叹号。', on: true, place: 'base' as const }, { id: 'b', title: '收尾', text: '停在动作上。', on: true, place: 'turn' as const }] };
    await wire.app('prompt.save', { preset });
    assert.deepEqual((await wire.app('sync', {})).library!.prompts.map((item) => [item.id, promptText(item, 'base')]), [['p-quiet', '不用感叹号。']]);
    assert.equal((await of()).house, null, '存下不等于启用');
    await wire.app('pref', { key: 'prompt.active', value: 'p-quiet' });
    assert.deepEqual([(await of()).house, (await of()).ownHouse], [{ id: 'p-quiet', name: '安静' }, false]);
    assert.match((await scene(wire, story, '再敲。', { prose: '门开了。' })).packet.text, /不用感叹号。[\s\S]*停在动作上。/);
    await wire.app('story.house', { story, id: 'none' });
    assert.deepEqual([(await of()).house, (await of()).ownHouse], [null, true]);
    await wire.app('story.house', { story, id: null });
    await wire.app('prompt.remove', { id: 'p-quiet' });
    assert.equal((await of()).house, null);
    assert.equal((await wire.raw('prompt.save', { preset: { ...preset, id: '../x' } })).ok, false);
  });
});

describe('来往的东西', () => {
  test('照片从面板传到主笔眼前，回赠的文件能在面板里打开，晚到的也补得上', async () => {
    const { wire } = await serve();
    const { story } = await opened(wire, (await build('letters')).dir);
    const photo = await wire.app('file.add', { story, upload: await wire.upload(picture, 'cat.png', 700), name: '猫.png', mime: 'image/png', note: '刚拍的' });
    assert.deepEqual([photo.kind, photo.giver, photo.size], ['image', '', picture.length]);
    assert.deepEqual((await wire.app('sync', { story })).story!.tray.map((item) => item.name), ['猫.png']);
    const { packet } = await scene(wire, story, '把照片递过去。', { prose: '他看了很久。', files: [{ url: 'https://map.example.org/a', name: '地图' }] }, [photo.id]);
    const seen = packet.content.filter((item) => item.type === 'image');
    assert.equal(seen.length, 1);
    assert.equal(Buffer.from(seen[0]!.data, 'base64').equals(picture), true, '主笔看到的就是那张图');
    assert.match(packet.text, /刚拍的/);
    const view = (await wire.app('sync', { story })).story!;
    assert.deepEqual([view.tray, view.turns.at(-1)!.files.map((item) => item.name)], [[], ['猫.png', '地图']]);
    const open = await wire.app('file.get', { story, id: photo.id, offset: 0 });
    assert.equal(Buffer.from(open.data, 'base64').equals(picture), true);
    const late = await wire.tool('rp_attach', { files: [{ url: 'https://map.example.org/b', name: '后来的路线' }] });
    assert.equal(late.error, false, late.text);
    assert.deepEqual((await wire.app('files', { story })).map((item) => item.name), ['猫.png', '地图', '后来的路线']);
    const spare = await wire.app('file.add', { story, upload: await wire.upload(Buffer.from('草稿'), 'd.txt'), name: 'd.txt' });
    await wire.app('file.drop', { story, id: spare.id });
    assert.deepEqual((await wire.app('sync', { story })).story!.tray, []);
    assert.equal((await wire.raw('file.drop', { story, id: photo.id })).ok, false, '已经递出去的收不回来');
  });
});

describe('原卡页的通道', () => {
  let wire: Wire;
  let story: string;
  let pack: string;
  let version: string;
  before(async () => { ({ wire } = await serve()); ({ story, pack, version } = await opened(wire, (await build('atelier')).dir)); });

  test('打开时拿到界面、聊天与变量；之后只送没见过的楼层', async () => {
    const boot = await wire.app('page.boot', { story });
    assert.equal(boot.pack.id, pack);
    assert.ok(boot.regexes.length && boot.ui.views.length && boot.chat.length);
    assert.deepEqual(boot.ui.scripts, [], '逻辑都编进了引擎，页面不再重复跑一遍');
    assert.ok(boot.chat[0]!.swipes.length >= boot.openings.length, '首楼带着每一条开场');
    const tree = boot.state;
    assert.ok(Object.keys(tree).length);
    await scene(wire, story, '看看炉子。', { prose: '炉火很稳。' });
    const next = await wire.app('page.refresh', { story, known: boot.chat.map((item) => item.stamp) });
    assert.equal(next.order.length, boot.chat.length + 2);
    assert.deepEqual(next.fresh.map((item) => [item.role, item.text.includes('炉') ]), [['user', true], ['assistant', true]]);
    assert.deepEqual((await wire.app('page.refresh', { story, known: next.order })).fresh, []);
  });

  test('界面自己写的段落、改动、全局变量与要求都进故事', async () => {
    const { turn } = await wire.app('page.append', { story, text: '<旁白>界面写下的一段。</旁白>', action: '在面板里选了雨天', by: '开局面板' });
    let view = (await wire.app('sync', { story })).story!;
    assert.deepEqual([view.head, view.turns.at(-1)!.action, view.turns.at(-1)!.label], [turn, '在面板里选了雨天', '开局面板']);
    await wire.app('page.message', { story, turn, text: '界面改过的一段。', role: 'assistant' });
    view = (await wire.app('sync', { story })).story!;
    assert.match(JSON.stringify(view.turns.at(-1)!.blocks), /界面改过的一段/);
    const store = { chat: {}, globals: {} } as never;
    await wire.app('page.keep', { story, store, globals: { 音量: 3 } });
    assert.deepEqual((await wire.app('page.refresh', { story, known: [] })).globals, { 音量: 3 });
    // A note the page wants the writer to see travels with the next action and only with that one.
    const { token } = await wire.app('act', { story, action: '继续。', notes: [{ id: 'hint', role: 'system', content: '今晚停电，写蜡烛。', depth: 0 }] });
    assert.match((await wire.tool('rp_begin_turn', { turn_token: token })).text, /今晚停电，写蜡烛。/);
    await wire.app('abort', { story, token });
    assert.equal((await wire.app('sync', { story })).story!.staged, null);
  });

  test('世界书读得到、改得了、能新增和删去，写回只记差异', async () => {
    const book = await wire.app('page.book', { story }) as Tree[];
    assert.ok(book.length);
    assert.equal((await wire.app('page.lore', { story, entries: book, by: '脚本' })).changed, 0, '原样写回不算改动');
    const [first, second] = book as [Tree, Tree];
    const { changed } = await wire.app('page.lore', { story, entries: [{ ...first, content: `${first.content}\n补一句。` }, { name: '新来的客人', content: '戴草帽。', enabled: true, strategy: { type: 'selective', keys: ['草帽'] } }], removed: [Number(second.uid)], by: '脚本' });
    assert.equal(changed, 3);
    const after = await wire.app('page.book', { story }) as Tree[];
    assert.equal(after.length, book.length);
    assert.match(String(after.find((item) => item.uid === first.uid)!.content), /补一句。$/);
    assert.ok(!after.some((item) => item.uid === second.uid) && after.some((item) => item.name === '新来的客人'));
    assert.equal((await wire.app('lore', { story, kind: 'edited' })).total >= 2, true);
  });

  test('界面要一段文字：排成任务，主笔交回，界面取得到', async () => {
    const { task } = await wire.app('page.ask', { story, title: '招牌上的字', prompts: [{ role: 'user', content: '写一句招牌。' }] });
    assert.deepEqual((await wire.app('sync', { story })).story!.tasks.map((item) => item.id).includes(task), true);
    assert.equal((await wire.app('page.answer', { story, task })).done, false);
    assert.match((await wire.tool('rp_task', { id: task })).text, /写一句招牌。/);
    await wire.tool('rp_task', { id: task, answer: '本店只收雨水。' });
    assert.deepEqual(await wire.app('page.answer', { story, task }), { done: true, text: '本店只收雨水。', files: [] });
  });

  test('卡包详情说得清内部逻辑去了哪里，舞台要的刻度也给得出', async () => {
    const detail = await wire.app('pack', { id: pack });
    assert.ok(detail.programs.length && detail.programs.every((item) => item.title && item.phases.length >= 0));
    assert.ok(detail.ledger.length && detail.look && detail.stories === 1);
    const kit = await wire.app('pack.kit', { id: pack, version });
    assert.ok(kit.look && kit.fields.some((item) => item.max !== undefined), JSON.stringify(kit.fields.slice(0, 3)));
    const cover_ = await wire.app('pack.file', { id: pack, version, name: 'pack.json', offset: 0 });
    assert.equal((JSON.parse(Buffer.from(cover_.data, 'base64').toString('utf8')) as { id: string }).id, pack);
    for (const name of ['../../library.db', '..\\..\\library.db', 'C:/Windows/win.ini']) assert.equal((await wire.raw('pack.file', { id: pack, version, name, offset: 0 })).ok, false, name);
  });

  test('删掉一条岔路，另一条与故事的位置都还在', async () => {
    const kept = await scene(wire, story, '往东。', { prose: '东边是河。' });
    assert.ok(kept.token);
    const east = (await wire.app('sync', { story })).story!;
    const { token } = await wire.app('act', { story, action: '往西。', swipeOf: east.head });
    const packet = await wire.tool('rp_begin_turn', { turn_token: token, full: true });
    for (let at = 2; at <= Number(/共 (\d+) 页/.exec(packet.text)?.[1] ?? 1); at += 1) await wire.tool('rp_more', { turn_token: token, page: at });
    await wire.tool('rp_commit_turn', { turn_token: token, ctx: /ctx (c\d+-[0-9a-f]{4})/.exec(packet.text)?.[1], prose: '西边是山。' });
    const west = (await wire.app('sync', { story })).story!;
    assert.notEqual(west.head, east.head);
    assert.equal(west.turns.at(-1)!.siblings.length, 2);
    assert.equal((await wire.app('branch.remove', { story, id: east.head })).removed, 1);
    const left = (await wire.app('sync', { story })).story!;
    assert.deepEqual([left.head, left.turns.at(-1)!.siblings.length], [west.head, 1]);
    const file = await wire.app('story.export', { story, format: 'markdown' });
    assert.match(readFileSync(file.file, 'utf8'), /西边是山。/);
  });
});
