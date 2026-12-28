/** From the library to whoever shows it: pictures named in the prose, lines dressed for the stage, and what the panel can ask and change. */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { dresserFor } from '../src/core/cues';
import type { ParadiseEngine } from '../src/core/engine';
import { illustrated } from '../src/core/illustrate';
import type { LoadedPack } from '../src/core/packs';
import { parseProse, type Block } from '../src/core/prose';
import { AppDesk } from '../src/server/app-api';
import { hush, paint, zipOf } from './gallery';
import { engineWith, newStory, play, tempDir, type CardName } from './kit';

const opened = async (name: CardName): Promise<{ engine: ParadiseEngine; pack: LoadedPack }> => { const engine = await engineWith(name); const pack = engine.packs.load(name, engine.packs.latest(name)!); engine.art.index(pack); return { engine, pack }; };
/** The words, sources and parts of a scene in one string, to look for marks that should not be there. */
const plain = (blocks: readonly Block[]): string => JSON.stringify(blocks.map(({ text, who, mood, parts }) => [text, who, mood, parts]));
const media = (blocks: readonly Block[]) => blocks.filter((block) => block.t === 'media').map(({ kind, text, role, src, who }) => ({ kind, text, ...(role ? { role } : {}), ...(src ? { src } : {}), ...(who ? { who } : {}) }));

test('正文点名的图：单独一行、夹在话里、写在带名字的块里，都成了图，一个记号也不留', () => {
  const blocks = parseProse('船笛响了一声。\n\n${甲板}\n\n阿柚：「上船吗？」${ 阿柚_开心 }\n\n他回头${林_严肃}看了一眼。\n\n<便条>\n今晚不走。\n${桅杆}\n</便条>');
  assert.doesNotMatch(plain(blocks), /\$\{/);
  assert.deepEqual(blocks.map((block) => [block.t, block.text]), [['narr', '船笛响了一声。'], ['media', '甲板'], ['say', '「上船吗？」'], ['media', '阿柚_开心'], ['narr', '他回头看了一眼。'], ['media', '林_严肃'], ['effect', '今晚不走。'], ['media', '桅杆']]);
  assert.equal(parseProse('![折扣券](gift://50%折扣.png)')[0]!.text, '50%折扣.png', '名字里的百分号不当转义');
  // Money and templates are not pictures.
  assert.deepEqual(parseProse('一共 $12，找回 ${}。').map((block) => block.t), ['narr']);
});

test('给画面配图：认得的有地址，认不得的只留字并记成缺图', async () => {
  const { engine: { art }, pack } = await opened('gallery');
  const dress = (prose: string) => illustrated(art, pack, parseProse(prose));
  assert.deepEqual(media(dress('${甲板}')), [{ kind: '图片', text: '甲板' }]);
  assert.deepEqual(art.view(pack).missing.map((item) => item.name), ['甲板']);
  const dir = tempDir('crew');
  mkdirSync(path.join(dir, '船上', '头像'), { recursive: true });
  for (const [name, seed] of [['甲板.png', 1], ['阿柚_开心.png', 2], ['头像/阿柚.png', 3], ['头像/林.png', 4]] as const) writeFileSync(path.join(dir, '船上', name), paint(seed));
  writeFileSync(path.join(dir, '船上', '船歌.wav'), hush());
  assert.deepEqual([(await art.bring(pack, path.join(dir, '船上'))).kept, art.view(pack).missing], [5, []]);
  const [deck, smile, song, lost] = media(dress('${甲板}\n\n${阿柚_开心}\n\n[bgm:船歌]\n\n[图片:桅杆]')) as [Block, Block, Block, Block];
  assert.match(deck.src!, /^art:gallery\/[0-9a-f]{24}\.png$/);
  assert.deepEqual([deck.role, smile.role, smile.who, song.role], ['picture', 'picture', undefined, 'music']);
  assert.match(song.src!, /\.wav$/);
  assert.deepEqual(lost, { kind: '图片', text: '桅杆' });
  // The same names the way a card's own path would write them.
  assert.equal(media(illustrated(art, pack, [{ t: 'media', kind: 'image', text: '', src: 'user/images/x/甲板.png' }]))[0]!.src, deck.src);
});

test('给画面配图：表情贴在话后，立绘带着是谁，一行里点名的脸也认', async () => {
  const { engine: { art }, pack } = await opened('album');
  const dress = (blocks: Block[]) => illustrated(art, pack, blocks);
  assert.deepEqual(media(dress(parseProse('小满：「来啦！」\n\n[表情:探头]\n\n[立绘:老周|开心]\n\n[bgm:夜航]\n\n[图片:书屋]'))), [
    { kind: '表情', text: '探头', role: 'sticker', src: 'https://album.example.org/st/01.gif' }, { kind: '立绘', text: '老周|开心', role: 'figure', src: 'https://album.example.org/m/2.webp', who: '老周' },
    { kind: 'bgm', text: '夜航', role: 'music', src: 'https://album.example.org/song/night.mp3' }, { kind: '图片', text: '书屋', role: 'picture', src: 'https://album.example.org/scene/shop.jpg' },
  ]);
  const say = (face: string): Block => dress([{ t: 'say', who: '老周', text: '「修好了。」', face }])[0]!;
  assert.equal(say('zhou/calm.webp').face, 'https://album.example.org/m/1.webp');
  assert.equal(say('https://other.example.org/x.png').face, 'https://other.example.org/x.png');
  assert.equal('face' in say('没有这张'), false, '认不得的脸不留下打不开的地址');
});

test('只写了神情的指示，是旁边那句话的人的；不拿别人的笑脸', async () => {
  const { engine: { art }, pack } = await opened('album');
  for (const who of ['小满', '阿棠']) art.give(pack, { use: 'figure', who, name: '开心' }, paint(who === '小满' ? 1 : 2));
  const own = (prose: string) => media(illustrated(art, pack, parseProse(prose))).map(({ role, who, src }) => [role, who, src]);
  const mine = (who: string) => art.find(pack, { name: '开心', use: 'figure', who })!.src[0];
  assert.deepEqual(own('阿棠：「早。」\n\n[差分:开心]'), [['figure', '阿棠', mine('阿棠')]]);
  assert.deepEqual(own('[立绘:开心]\n\n小满：「早！」\n\n阿棠：「早。」'), [['figure', '小满', mine('小满')]]);
  // With an address of its own it only has to be told whose it is.
  assert.equal(illustrated(art, pack, [{ t: 'say', who: '阿棠', text: '「早。」' }, { t: 'media', kind: '表情', role: 'figure', text: '开心', src: 'https://other.example.org/x.png' }])[1]!.who, '阿棠');
});

test('影片按影片放；还没读过的卡，台词里的脸也先不拦路', async () => {
  const { engine: { art }, pack } = await opened('album');
  art.note(pack, 'told', { use: 'picture', who: '', name: '开场', src: 'https://album.example.org/open.mp4' });
  assert.equal(illustrated(art, pack, parseProse('[视频:开场]'))[0]!.film, true);
  const engine = await engineWith('town');
  const cold = engine.packs.load('town', engine.packs.latest('town')!);
  assert.deepEqual(illustrated(engine.art, cold, [{ t: 'say', who: '苏禾', text: '「你的信。」', face: '人物头像/苏禾头像.png' }]), [{ t: 'say', who: '苏禾', text: '「你的信。」' }]);
  engine.art.index(cold);
  assert.match(illustrated(engine.art, cold, [{ t: 'say', who: '苏禾', text: '「你的信。」', face: '人物头像/苏禾头像.png' }])[0]!.face!, /^https:/);
});

test('给画面配图：只有相对路径时逐个基址去试，没读完的卡先不拦路', async () => {
  const engine = await engineWith('town');
  const pack = engine.packs.load('town', engine.packs.latest('town')!);
  const street: Block = { t: 'media', kind: 'image', text: '', src: '街景/第3号.png' };
  const before = engine.art.rev('town');
  assert.deepEqual(media(illustrated(engine.art, pack, [street])), [{ kind: 'image', text: '' }], '还没读过这张卡');
  for (let turn = 0; turn < 100 && engine.art.rev('town') === before; turn += 1) await pause(20);
  assert.ok(engine.art.rev('town') > before, '读完了算一次变化，面板据此重画');
  assert.equal(media(illustrated(engine.art, pack, [street]))[0]!.src, `https://town.example.org/birch/assets/${encodeURI('街景/第3号.png')}`);
});

test('「表情」是贴图还是神情：先听卡自己写的标签，再听图库，名字就是神情的仍归立绘', async () => {
  const { engine: { art }, pack } = await opened('chatter');
  const rule = (find: string, replace: string) => ({ ...pack.regexes[0]!, id: find, title: '', find, replace });
  const roles = (regexes: LoadedPack['regexes'], prose: string) => { const own = { ...pack, regexes }; return media(illustrated(art, pack, parseProse(prose, dresserFor(own, { user: '林越', char: '小鹿' })!))).map(({ role }) => role); };
  assert.deepEqual(roles([rule('/\\[表情:(.+?)\\]/g', '<img class="chat-sticker" src="https://other.example.org/$1.png">')], '[表情:开心]\n\n[表情:趴着]'), ['sticker', 'sticker']);
  assert.deepEqual(roles([rule('/\\[表情:(.+?)\\]/g', '<img class="remote" src="https://other.example.org/$1.png">')], '[表情:开心]\n\n[表情:趴着]'), ['figure', 'figure'], '没有别的证据就照旧');
  // The library has met this very address among the stickers.
  assert.deepEqual(roles([rule('/\\[表情:(.+?)\\]/g', '<img src="https://room.example.org/st/$1.png">')], '[表情:hands]\n\n[表情:开心]'), ['sticker', 'figure']);
});

const deskOf = (engine: ParadiseEngine) => {
  const desk = new AppDesk(engine, {} as never, () => ({ build: '', outdated: false, courier: false }), {} as never, { tend: () => undefined } as never);
  const call = async (op: string, args: unknown): Promise<any> => { const answer = await desk.call(op, args); if (!answer.ok) throw new Error(answer.error); return (answer as { data: unknown }).data; };
  const upload = async (id: string, name: string, data: Buffer): Promise<string> => { await call('upload', { id, index: 0, total: 1, name, data: data.toString('base64') }); return id; };
  return { call, upload };
};

test('面板通道：问名字、取图、给图、改归属、收图包、撤图包，都走得通', async () => {
  const engine = await engineWith('gallery');
  const story = await newStory(engine, 'gallery');
  const { call, upload } = deskOf(engine);
  const at = { story: story.id };
  const stamp = async () => (await call('sync', {})).storyStamp as string;
  const start = await stamp();
  assert.deepEqual(await call('art.find', { ...at, asks: [{ name: '甲板', use: 'picture' }], note: true }), [null]);
  assert.deepEqual((await call('art.list', at)).missing.map((item: { name: string }) => item.name), ['甲板']);
  // One picture for one name.
  const { src } = await call('art.give', { ...at, use: 'picture', who: '', name: '甲板', upload: await upload('u1', 'x.png', paint(1, 64)) });
  assert.notEqual(await stamp(), start, '给了图，面板的印记就变');
  assert.equal((await call('sync', {})).story.turns[0].blocks.find((block: Block) => block.text === '甲板').src, src);
  // Read in pieces, then as a reduced copy the panel made itself.
  const whole = paint(1, 64);
  const one = await call('art.get', { ...at, src, offset: 0, limit: 100 });
  const two = await call('art.get', { ...at, src, offset: 100 });
  assert.deepEqual([Buffer.concat([Buffer.from(one.data, 'base64'), Buffer.from(two.data, 'base64')]).equals(whole), one.size, one.mime, 'thin' in one], [true, whole.length, 'image/png', false]);
  const thin = Buffer.concat([Buffer.from('RIFF'), Buffer.from([20, 0, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.alloc(12)]);
  await call('art.small', { src, data: thin.toString('base64') });
  assert.deepEqual([(await call('art.get', { ...at, src, offset: 0, small: true })).thin, (await call('art.get', { ...at, src, offset: 0 })).size], [true, whole.length]);
  await call('art.small', { src, data: paint(2).toString('base64') });
  assert.equal((await call('art.get', { ...at, src, offset: 0, small: true })).size, thin.length, '缩略图只收 webp');
  await assert.rejects(call('art.get', { ...at, src: 'art:gallery/../../library.db', offset: 0 }), /没有这张图/);
  // A whole archive, then taken out again.
  await call('art.import', { ...at, upload: await upload('u2', '图包.zip', zipOf([{ name: '头像/林.png', data: paint(3) }, { name: '林_严肃.png', data: paint(4) }])) });
  const done = async () => { for (let turn = 0; turn < 100; turn += 1) { const view = await call('art.list', at); if (view.imports[0]?.state !== 'running') return view; await pause(20); } throw new Error('收不完'); };
  const view = await done();
  assert.deepEqual([view.imports[0].state, view.imports[0].kept, view.lots[0].title, view.uses], ['done', 2, '图包.zip', { picture: 1, face: 1, figure: 1 }]);
  assert.deepEqual(readdirSync(engine.art.root), ['gallery'], '上传的压缩包收完就删');
  const [face] = await call('art.find', { ...at, asks: [{ name: '林', use: 'face' }] });
  assert.equal(face.origin, 'given');
  const row = (await call('art.list', { ...at, use: 'face' })).items[0];
  await call('art.set', { ...at, key: row.key, art: { use: 'face', who: '船长', name: '' } });
  assert.deepEqual((await call('art.find', { ...at, asks: [{ name: '船长', use: 'face' }, { name: '林', use: 'face' }] })).map((item: { origin: string; use: string }) => [item.origin, item.use]), [['player', 'face'], ['given', 'figure']], '没有头像了，立绘先顶上');
  await call('art.set', { ...at, key: (await call('art.list', { ...at, use: 'figure' })).items[0].key, art: null });
  assert.equal((await call('art.list', at)).uses.figure, undefined);
  await call('art.set', { ...at, art: null });
  assert.equal((await call('art.list', at)).uses.figure, 1);
  assert.deepEqual(await call('art.forget', { ...at, lot: view.lots[0].id }), { removed: 2 });
  assert.equal(existsSync(path.join(engine.art.root, 'gallery', row.src[0].split('/')[1])), true, '玩家改过名字的那张还在用，文件留着');
  await assert.rejects(call('art.import', { ...at, path: path.join(tempDir('none'), '没有.zip') }), /找不到/);
  await assert.rejects(call('art.import', { ...at, path: tempDir('photos') }), /只收 .zip/, '卡的脚本也叫得动这个操作，不能让它翻本机的文件夹');
  await assert.rejects(call('art.import', { ...at, path: '\\\\far.example.org\\share\\图包.zip' }), /先放到本机/);
  await assert.rejects(call('art.give', { ...at, use: 'picture', who: '', name: '网页', upload: await upload('u3', 'x.png', Buffer.from('<html>')) }), /只收图片和声音/);
});

test('面板通道：原卡页看到的图记下来，猜中的地址转正，删卡时一并清掉', async () => {
  const engine = await engineWith('chatter');
  const story = await newStory(engine, 'chatter');
  const { call, upload } = deskOf(engine);
  const at = { story: story.id };
  assert.deepEqual(await call('art.seen', { ...at, sights: [{ src: 'https://room.example.org/new/lin.png', labels: ['阿临'], about: 'avatar' }, { src: 'https://room.example.org/lu.png', labels: ['小鹿'], about: 'avatar' }, { src: 'blob:x', labels: ['假的'] }] }), { added: 1 });
  assert.equal((await call('art.find', { ...at, asks: [{ name: '阿临', use: 'face' }] }))[0].origin, 'seen');
  const [guess] = await call('art.find', { ...at, asks: [{ name: '客厅', use: 'picture' }] });
  assert.equal(guess.guessed, true);
  await call('art.tried', { ...at, tries: [{ src: guess.src[0], ask: { name: '客厅', use: 'picture' } }, { src: null, ask: { name: '阁楼', use: 'picture' } }] });
  assert.equal((await call('art.find', { ...at, asks: [{ name: '客厅', use: 'picture' }] }))[0].guessed, undefined);
  assert.deepEqual((await call('art.list', { packId: 'chatter' })).missing.map((item: { name: string }) => item.name), ['阁楼']);
  // The opening, as the stage is told it: the card's own rule gives the address, the library says that it is a sticker.
  const { blocks } = (await call('sync', {})).story.turns[0];
  assert.deepEqual(media(blocks).map(({ role, src }) => [role, src]), [['sticker', 'https://room.example.org/st/hands.png']]);
  assert.deepEqual(media((await call('sync', {})).story.turns[0].blocks).length, 1);
  await play(engine, story, '我去看看。', { prose: '阁楼的门开着。\n\n[插画:阁楼]\n\n[表情:鼓掌]' });
  assert.deepEqual(media((await call('sync', {})).story.turns[1].blocks).map(({ role, src }) => [role, src]), [['picture', `https://room.example.org/art/阁楼.webp`], ['sticker', 'https://room.example.org/st/鼓掌.png']]);
  await call('art.give', { ...at, use: 'sticker', who: '', name: '晚安', upload: await upload('u1', 'x.png', paint(5)) });
  assert.equal(existsSync(path.join(engine.art.root, 'chatter')), true);
  await call('story.delete', { id: story.id });
  await call('pack.remove', { id: 'chatter' });
  assert.equal(existsSync(path.join(engine.art.root, 'chatter')), false);
});
