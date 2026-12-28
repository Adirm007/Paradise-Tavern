import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { ArtStore } from '../src/core/art';
import { ArtScan, readPattern, scanArt, spelled, type ArtSource, type CardArt } from '../src/core/art-scan';
import { sniff, ZipFile } from '../src/core/zip';
import { artKey, ArtIndex, isMedia, kindOf, pathKey, readLabel, settle, stepsOf, type Art, type ArtAsk } from '../src/shared/art';
import { hush, localName, paint, zipOf, type Packed } from './gallery';
import { engineWith, tempDir } from './kit';

const scan = (source: Partial<ArtSource>): CardArt => scanArt({ scripts: [], bundles: [], rules: [], texts: [], files: [], known: [], ...source });
const indexOf = (art: CardArt) => new ArtIndex(art.arts, art.patterns);
const srcOf = (art: CardArt, ask: ArtAsk) => indexOf(art).find(ask)?.src ?? null;
/** One red dot, long enough to count as a picture written into the card. */
const DOT = `data:image/png;base64,${Buffer.from(`\x89PNG\r\n\x1a\n${'红点'.repeat(30)}`).toString('base64')}`;
const DOT2 = `data:image/webp;base64,${Buffer.from(`RIFF0000WEBP${'蓝点'.repeat(30)}`).toString('base64')}`;

test('名字：去扩展名、去引号、不分大小写与全半角、分隔符都一样', () => {
  for (const name of ['Happy Face', 'happy_face.png', '「ＨＡＰＰＹ－ＦＡＣＥ」', '"happy-face.WEBP"', '${happy face}', ' `Happy·Face` ']) assert.equal(artKey(name), 'happy face');
  assert.equal(artKey('阿棠_头像'), '阿棠 头像');
  assert.equal(artKey('……'), '');
  assert.equal(pathKey('./图/A%20b.PNG?v=3'), '图/a b.png');
  assert.deepEqual(stepsOf('https://img.example.org/a/%E5%BC%80%E5%BF%83.png?x=1#y'), ['a', '开心.png']);
});

test('地址：图、声音、影片分得清，带空格和引号的句子不算', () => {
  assert.equal(kindOf('https://a.example.org/x.PNG?v=1'), 'image');
  assert.equal(kindOf('夜航.mp3'), 'audio');
  assert.equal(kindOf('cg/海.webm'), 'video');
  for (const good of ['头像/阿棠.png', 'https://a.example.org/x.webp?v=2', 'held:0123456789abcdef0123', 'pack:assets/1-a.png', '我的 图片.jpg']) assert.ok(isMedia(good), good);
  for (const bad of ['.png', '她把 a.png 发给我，说：看这个', '<img src="a.png">', '${base}/a.png', 'png', 'https://a.example.org/x y.png', 'main.js', '支持 png']) assert.ok(!isMedia(bad), bad);
});

test('标签：头像、立绘、表情这些词说的是用途，剩下的才是名字', () => {
  assert.deepEqual(readLabel('阿棠_头像'), { rest: '阿棠', use: 'face' });
  assert.deepEqual(readLabel('头像-阿棠.png'), { rest: '阿棠', use: 'face' });
  assert.deepEqual(readLabel('avatarXiaotang'), { rest: 'Xiaotang', use: 'face' });
  assert.deepEqual(readLabel('stickers'), { rest: '', use: 'sticker' });
  assert.deepEqual(readLabel('avatarMap'), { rest: '', use: 'face' });
  assert.deepEqual(readLabel('表情包'), { rest: '', use: 'sticker' });
  assert.deepEqual(readLabel('url'), { rest: '', use: null });
  assert.deepEqual(readLabel('7'), { rest: '', use: null });
  assert.deepEqual(readLabel('开心大笑'), { rest: '开心大笑', use: null });
});

test('归属：键、旁边的名字、文件夹和文件名，哪一处写明了就用哪一处', () => {
  const known = new Set(['阿棠', '小满'].map(artKey));
  const read = (src: string, labels: string[] = [], about = '') => { const art = settle({ src, labels, about }, 'card', known)!; return [art.use, art.who, art.name]; };
  assert.deepEqual(read('https://a.example.org/1.png', ['avatar', '阿棠']), ['face', '阿棠', '']);
  assert.deepEqual(read('https://a.example.org/1.png', ['阿棠'], 'avatarMap'), ['face', '阿棠', '']);
  assert.deepEqual(read('https://a.example.org/1.png', ['开心', '阿棠'], 'sprites'), ['figure', '阿棠', '开心']);
  assert.deepEqual(read('https://a.example.org/1.png', ['开心', 'faces', '阿棠']), ['face', '阿棠', '开心']);
  assert.deepEqual(read('https://a.example.org/1.png', ['阿棠', 'avatars', 'config']), ['face', '阿棠', '']);
  assert.deepEqual(read('https://a.example.org/1.png', ['url', '猫猫探头', 'stickers']), ['sticker', '', '猫猫探头']);
  assert.deepEqual(read('头像/小满.png'), ['face', '小满', '']);
  assert.deepEqual(read('小满/开心.png'), ['figure', '小满', '开心']);
  assert.deepEqual(read('立绘/路人_生气.png'), ['figure', '路人', '生气']);
  assert.deepEqual(read('表情包/猫猫/探头.gif'), ['sticker', '猫猫', '探头']);
  assert.deepEqual(read('背景/天台.jpg'), ['picture', '', '天台']);
  assert.deepEqual(read('歌/夜航.mp3', ['url', '夜航']), ['sound', '', '夜航']);
  assert.deepEqual(read('https://cdn.example.org/someone/repo/assets/小满/哭.png'), ['figure', '小满', '哭']);
  assert.deepEqual(read('https://cdn.example.org/someone/repo/assets/logo.png'), ['picture', '', 'logo']);
  assert.equal(settle({ src: 'held:0123456789abcdef0123', labels: ['url', '3'] }, 'card'), null);
});

test('正则能写出哪些字：列得完的列完，留空的认得出来', () => {
  const words = (source: string) => spelled(readPattern(source).whole);
  assert.deepEqual(words('\\[开心\\]'), ['[开心]']);
  assert.deepEqual(words('\\[(?:表情|贴纸)[:：](开心|难过)\\]'), ['[表情:开心]', '[表情:难过]', '[表情：开心]', '[表情：难过]', '[贴纸:开心]', '[贴纸:难过]', '[贴纸：开心]', '[贴纸：难过]']);
  assert.equal(words('\\[图片:([^\\]]+)\\]'), null);
  assert.deepEqual(spelled(readPattern('\\[(?<who>阿棠|小满)\\|(.+?)\\]').groups.get('who')!), ['阿棠', '小满']);
  assert.deepEqual(words('^(?=.*x)\\s*笑{1,3}$'), ['笑']);
  assert.deepEqual(words('\\u5f00\\u{5fc3}'), ['开心']);
});

test('写法一：数据包里的名字对地址，和直接写在里面的图', () => {
  const art = scan({ bundles: [{ title: 'ext', value: { config: { avatars: { 阿棠: 'https://img.example.org/a1.png', 小满: DOT } }, stickers: [{ id: 's1', name: '猫猫探头', aliases: ['探头'], url: 'https://img.example.org/s1.gif' }, { id: 's2', name: '生气', url: DOT2 }], songs: [{ 名称: '夜航', url: 'https://img.example.org/yh.mp3' }], text: JSON.stringify({ cast: { 老周: { avatar: 'https://img.example.org/z.png' } } }) } }] });
  assert.equal(srcOf(art, { name: '阿棠', use: 'face' }), 'https://img.example.org/a1.png');
  assert.equal(srcOf(art, { name: '老周', use: 'face' }), 'https://img.example.org/z.png');
  assert.equal(srcOf(art, { name: '探头', use: 'sticker' }), 'https://img.example.org/s1.gif');
  assert.equal(srcOf(art, { name: '夜航', use: 'sound' }), 'https://img.example.org/yh.mp3');
  const held = srcOf(art, { name: '小满', use: 'face' })!;
  assert.match(held, /^held:[0-9a-f]{20}$/);
  assert.equal(art.inline.get(held)!.mime, 'image/png');
  assert.equal(art.inline.get(srcOf(art, { name: '生气', use: 'sticker' })!)!.mime, 'image/webp');
  assert.equal(srcOf(art, { name: '夜航', use: 'picture' }), null, '要图的时候不给声音');
});

test('写法二：脚本里一个基址加一大堆文件名，另有完整外链和拼出来的地址', () => {
  const code = `const ASSETS = 'https://img.example.org/town/assets/';
    const VERSIONS = { '人物头像/阿棠头像.png': 'a1b2', '人物头像/小满头像.png': 'c3d4', '小图/人物头像/阿棠头像.webp': 'e5f6', '动作条/阿棠/站立.png': '0a0b' };
    const css = \`[data-named="老周"]{--ava-img:url("https://img.example.org/zhou.png?v=1")}\`;
    const full = (path) => ASSETS + path + '?v=' + VERSIONS[path];
    const mood = (who, mood) => \`\${ASSETS}差分/\${who}/\${mood}.webp?v=3\`;
    const SCENES = Object.freeze({ 天台: ASSETS + '场景/天台.jpg', 教室: \`\${ASSETS}场景/教室.jpg\` });
    function hello() { addSticker('比心', 'https://img.example.org/bixin.png'); document.querySelector('#cat').innerHTML = '<div class="row"><img class="avatar" src="https://img.example.org/cat.png"><span>猫老板</span></div>'; }`;
  const art = scan({ scripts: [{ title: '界面', code }], known: ['阿棠', '小满', '老周'] });
  assert.equal(srcOf(art, { name: '阿棠', use: 'face' }), '人物头像/阿棠头像.png');
  assert.equal(srcOf(art, { name: '小满_头像', use: 'picture' }), '人物头像/小满头像.png');
  assert.equal(art.bases[0], 'https://img.example.org/town/assets/');
  assert.equal(srcOf(art, { name: '老周', use: 'face' }), 'https://img.example.org/zhou.png?v=1');
  assert.equal(srcOf(art, { name: '天台', use: 'picture' }), 'https://img.example.org/town/assets/场景/天台.jpg');
  assert.equal(srcOf(art, { name: '教室', use: 'picture' }), 'https://img.example.org/town/assets/场景/教室.jpg');
  assert.equal(srcOf(art, { name: '比心', use: 'sticker' }), 'https://img.example.org/bixin.png');
  assert.equal(srcOf(art, { name: '猫老板', use: 'face' }), 'https://img.example.org/cat.png');
  assert.deepEqual(indexOf(art).guess({ name: '开心', use: 'figure', who: '阿棠' }), [`https://img.example.org/town/assets/差分/${encodeURIComponent('阿棠')}/${encodeURIComponent('开心')}.webp`]);
});

test('写法三：文件表和名字表分在两处，按文件名接起来', () => {
  const art = scan({ bundles: [
    { title: 'a', value: { faces: [{ file: 'f01.webp', name: '阿棠', aliases: ['棠姐'], kind: '头像' }], moods: { 小满: { 开心: '小满/开心.webp', 默认: '小满/默认.webp' } }, wear: { m07: { avatar: 'x07.webp' } }, cast: [{ uid: 'm07', name: '老周' }] } },
    { title: 'b', value: { 'f01.webp': 'https://img.example.org/h/1', '小满/开心.webp': 'https://img.example.org/h/2.webp', 'x07.webp': 'https://img.example.org/h/3.webp' } },
  ], known: ['阿棠', '小满', '老周'] });
  const index = indexOf(art);
  assert.equal(index.find({ name: '小满_开心', use: 'picture' })?.src, 'https://img.example.org/h/2.webp');
  assert.equal(index.find({ name: '小满', use: 'face' })?.src, '小满/默认.webp', '没有头像时用平常的样子');
  assert.equal(index.find({ name: '老周', use: 'face' })?.src, 'https://img.example.org/h/3.webp');
  assert.equal(index.find({ name: '棠姐', use: 'face' })?.who, '阿棠');
});

test('写法四：正则把一个词换成外链图，头像写死在界面里', () => {
  const art = scan({ rules: [
    { title: '表情包', find: '/\\[表情[:：]比心\\]/g', replace: '<img class="sticker" src="https://img.example.org/b.png">' },
    { title: '表情包二', find: '/\\((探头|挥手)\\)/g', replace: '<img src="https://img.example.org/cat/$1.gif">' },
    { title: '插画', find: '/\\[插画:([^\\]]+)\\]/g', replace: '<img class="art" src="https://img.example.org/art/$1.webp">' },
    { title: '立绘', find: '/\\[立绘:([^|\\]]+)\\|([^\\]]+)\\]/g', replace: '<div class="sprite" style="background-image:url(\'https://img.example.org/cast/$1/$2.webp\')"></div>' },
    { title: '聊天界面', find: '/<chat\\/>/g', replace: '```html\n<html><style>.avatar-xiaoman{background:url(https://img.example.org/xm.png)}</style><body><div class="head"><img class="avatar" alt="阿棠" src="https://img.example.org/at.png"></div><script>const faces = { 老周: "https://img.example.org/lz.png" };</script></body></html>\n```' },
  ], known: ['阿棠', '老周'] });
  const index = indexOf(art);
  assert.equal(index.find({ name: '比心', use: 'sticker' })?.src, 'https://img.example.org/b.png');
  assert.equal(index.find({ name: '挥手', use: 'sticker' })?.src, 'https://img.example.org/cat/挥手.gif');
  assert.equal(index.find({ name: '阿棠', use: 'face' })?.src, 'https://img.example.org/at.png');
  assert.equal(index.find({ name: 'xiaoman', use: 'face' })?.src, 'https://img.example.org/xm.png');
  assert.equal(index.find({ name: '老周', use: 'face' })?.src, 'https://img.example.org/lz.png');
  assert.equal(index.find({ name: '海', use: 'picture' }), null);
  assert.ok(index.guess({ name: '海', use: 'picture' }).includes(`https://img.example.org/art/${encodeURIComponent('海')}.webp`));
  assert.deepEqual(index.guess({ name: '开心', use: 'figure', who: '阿棠' }), [`https://img.example.org/cast/${encodeURIComponent('阿棠')}/${encodeURIComponent('开心')}.webp`]);
});

test('写法五：地址由主笔给的规则不留下假名字', () => {
  const art = scan({ rules: [{ title: '相片', find: '/<photo>([^<]+)<\\/photo>/g', replace: '<img class="phone-photo" alt="照片" src="$1">' }] });
  assert.deepEqual([art.arts, art.patterns], [[], []]);
});

test('世界书里写给人看的列表也认得', () => {
  const art = scan({ texts: [{ title: '表情清单', text: '可用的表情包：\n- 开心：https://img.example.org/1.png\n- 难过 => https://img.example.org/2.png\n\n阿棠的头像\n![](https://img.example.org/3.png)\n![小满头像](images/xm.jpg)' }], known: ['阿棠', '小满'] });
  assert.equal(srcOf(art, { name: '开心', use: 'sticker' }), 'https://img.example.org/1.png');
  assert.equal(srcOf(art, { name: '难过', use: 'sticker' }), 'https://img.example.org/2.png');
  assert.equal(srcOf(art, { name: '小满', use: 'face' }), 'images/xm.jpg');
});

test('查找：玩家改的最先，表情先给说话的人自己的，头像猜不准就不猜', () => {
  const face = (who: string, src: string, origin: 'player' | 'card' = 'card') => ({ name: '', who, use: 'face' as const, src, origin });
  const sticker = (name: string, who: string, src: string) => ({ name, who, use: 'sticker' as const, src, origin: 'card' as const });
  const index = new ArtIndex([face('林晚棠', '1.png'), face('林晚棠', '2.png', 'player'), face('林晚', '9.png'), sticker('开心', '', 's.png'), sticker('开心', '小满', 'm.png'), sticker('开心大笑', '', 'l.png')]);
  assert.equal(index.find({ name: '林晚棠', use: 'face' })?.src, '2.png');
  assert.equal(index.find({ name: '开心', use: 'sticker', who: '小满' })?.src, 'm.png');
  assert.equal(index.find({ name: '开心', use: 'sticker', who: '老周' })?.src, 's.png');
  assert.equal(index.find({ name: '大笑', use: 'sticker' })?.src, 'l.png');
  assert.equal(index.find({ name: '晚棠', use: 'face' })?.src, '2.png');
  assert.equal(index.find({ name: '林', use: 'face' }), null);
  assert.equal(index.find({ name: '林晚棠', use: 'sticker' }), null);
  assert.equal(new ArtIndex([face('小雨', '1.png'), face('小雨天', '2.png')]).find({ name: '雨天小雨天', use: 'face' }), null, '两个都像时一个也不给');
  assert.deepEqual(index.stickers('小满').map((item) => item.src), ['s.png', 'm.png', 'l.png']);
});

test('按路径找：文件名里的 # 和 ? 是名字的一部分；目录对不上又有重名时，不拿别人的顶', () => {
  assert.deepEqual([stepsOf('图包/阿棠#1.png'), stepsOf('faces/a.png?v=2'), stepsOf('https://img.example.org/a/b.png#x'), stepsOf('为什么?/阿棠.png')], [['图包', '阿棠#1.png'], ['faces', 'a.png'], ['a', 'b.png'], ['为什么?', '阿棠.png']]);
  const face = (who: string, name: string, path: string): Art => ({ use: 'figure', who, name, src: `art:x/${path.length}${who.length}`, path, origin: 'given' });
  const index = new ArtIndex([face('阿棠', '开心', '阿棠/开心.png'), face('小满', '难过', '小满/难过.png'), face('阿棠', '难过', '阿棠/难过.png'), face('老周', '发呆', '老周/发呆.png')]);
  assert.equal(index.at('小满/开心.png')?.who, '阿棠', '全库只有一张叫这个名字，目录写错了也认');
  assert.equal(index.at('user/images/别处/难过.png'), null, '两个人各有一张，就不猜');
  assert.equal(index.at('user/images/小满/难过.png')?.who, '小满');
  assert.equal(index.at('发呆.png')?.who, '老周');
});

test('扫描遇到坏掉的脚本、超长的内容和古怪的正则都不出错', () => {
  for (const source of ['a\\k<b', '\\p{L', 'x\\k<', '\\P{', '\\', '[\\p{', '(?<a']) assert.ok(readPattern(source).whole, source);
  const art = scan({ scripts: [{ title: '坏的', code: 'const a = { 阿棠: "https://img.example.org/a.png", ; function (' }], rules: [{ title: 'x', find: '/([/g', replace: '<img src="https://img.example.org/q.png">' }, { title: 'y', find: '(((((', replace: '<img src="$9.png">' }], bundles: [{ title: 'z', value: '{"a":' }] });
  assert.equal(srcOf(art, { name: '阿棠', use: 'picture' }), 'https://img.example.org/a.png');
  assert.ok(new ArtScan());
});

// -- With real packs -----------------------------------------------------------------------------------------

const shelfOf = async (name: 'album' | 'town' | 'gallery' | 'chatter' | 'phone' | 'harbor') => { const engine = await engineWith(name); return { engine, art: engine.art, pack: engine.packs.load(name, engine.packs.latest(name)!) }; };
const first = (found: { src: string[] } | null) => found?.src[0] ?? null;

test('合成卡一：数据包里的头像、表情、歌和字符串里的脚本，都按名字找得到', async () => {
  const { art, pack } = await shelfOf('album');
  assert.equal(first(art.find(pack, { name: '阿棠', use: 'face' })), 'https://album.example.org/faces/a1.png');
  const held = first(art.find(pack, { name: '小满', use: 'face' }))!;
  assert.equal(art.bytes(pack, held).mime, 'image/png');
  assert.equal(first(art.find(pack, { name: '老周', use: 'face' })), 'https://album.example.org/faces/z9.png');
  assert.equal(first(art.find(pack, { name: '开心', use: 'figure', who: '老周' })), 'https://album.example.org/m/2.webp');
  assert.equal(first(art.find(pack, { name: '探头', use: 'sticker' })), 'https://album.example.org/st/01.gif');
  assert.match(first(art.find(pack, { name: '收到', use: 'sticker' }))!, /^held:/);
  assert.equal(first(art.find(pack, { name: '夜航', use: 'sound' })), 'https://album.example.org/song/night.mp3');
  assert.deepEqual(art.index(pack).stickers('阿棠').map((item) => item.name), ['猫探头', '收到']);
});

test('合成卡二：基址加文件名表，记住哪个基址是对的', async () => {
  const { art, pack } = await shelfOf('town');
  const found = art.find(pack, { name: '苏禾', use: 'face' })!;
  assert.equal(found.src[0], `https://town.example.org/birch/assets/${encodeURI('人物头像/苏禾头像.png')}`);
  assert.equal(first(art.find(pack, { name: '梅', use: 'face' })), 'https://town.example.org/mei.png?v=1');
  assert.equal(first(art.find(pack, { name: '比心', use: 'sticker' })), 'https://town.example.org/birch/assets/表情包/比心.png');
  assert.equal(art.find(pack, { name: '路人甲', use: 'face' }), null);
  // Seen on the card's own page under another base: that base counts for every other file from then on.
  assert.equal(art.saw(pack, [{ src: `https://mirror.example.org/x/${encodeURI('人物头像/程野头像.png')}?v=9`, labels: ['程野'], about: 'avatar' }]), 0, '早就认得的不再记一遍');
  assert.equal(art.find(pack, { name: '苏禾', use: 'face' })!.src[0], `https://mirror.example.org/x/${encodeURI('人物头像/苏禾头像.png')}`);
});

test('合成卡三：正文和图库都按名字要图，图在玩家带来的 zip 里', async () => {
  const { art, pack } = await shelfOf('gallery');
  assert.equal(art.find(pack, { name: '甲板', use: 'picture' }, true), null);
  assert.equal(art.find(pack, { name: '林_头像', use: 'picture' }, true), null);
  assert.deepEqual(art.view(pack).missing.map((item) => item.name).sort(), ['林_头像', '甲板']);
  const dir = tempDir('zip');
  writeFileSync(path.join(dir, '图包.zip'), zipOf([
    { name: '夜航船图包/林_头像.png', data: paint(1) }, { name: '夜航船图包/头像/阿柚.png', data: paint(2) }, { name: localName('夜航船图包/阿柚_开心.png'), data: paint(3), said: false }, { name: '夜航船图包/甲板.jpg', data: paint(4), stored: true }, { name: '夜航船图包/歌/船歌.wav', data: hush() },
    { name: '夜航船图包/说明.txt', data: Buffer.from('说明') }, { name: '夜航船图包/假的.png', data: Buffer.from('<script>alert(1)</script>') }, { name: '../../外面.png', data: paint(5) }, { name: '夜航船图包/锁着.png', data: paint(6), locked: true },
  ]));
  const done = await art.bring(pack, path.join(dir, '图包.zip'));
  assert.deepEqual([done.state, done.error, done.skipped, done.kept], ['done', '', { 不是图片或声音: 1, 内容不是图片或声音: 1, 有密码: 1 }, 6]);
  const root = path.join(art.root, 'gallery');
  assert.ok(readdirSync(root).every((name) => /^(?:[0-9a-f]{24}\.\w+|scan\d+-.+)$/.test(name)), '文件只按内容起名，压缩包里的路径不作数');
  assert.equal(art.bytes(pack, first(art.find(pack, { name: '甲板', use: 'picture' }))!).data.length, paint(4).length);
  for (const name of ['林_头像', '「林_头像.PNG」', '林']) assert.equal(art.find(pack, { name, use: name === '林' ? 'face' : 'picture' })?.who, '林', name);
  assert.equal(art.find(pack, { name: '阿柚', use: 'face' })?.origin, 'given');
  assert.equal(art.find(pack, { name: '阿柚_开心', use: 'picture' })?.name, '开心');
  assert.equal(art.bytes(pack, first(art.find(pack, { name: '船歌', use: 'sound' }))!).mime, 'audio/wav');
  assert.deepEqual(art.view(pack).missing, [], '找到了的不再算缺');
  const [lot] = art.view(pack).lots;
  assert.deepEqual([lot!.title, lot!.count], ['图包.zip', 6]);
  // The same archive again replaces itself; taken out, nothing of it stays.
  await art.bring(pack, path.join(dir, '图包.zip'));
  assert.equal(art.view(pack).lots.length, 1);
  assert.equal(art.forget('gallery', art.view(pack).lots[0]!.id), 6);
  assert.equal(readdirSync(root).filter((name) => !name.startsWith('scan')).length, 0);
  await assert.rejects(async () => art.bring(pack, path.join(dir, '没有.zip')), /找不到/);
  writeFileSync(path.join(dir, '坏的.zip'), Buffer.from('PK 坏了'));
  assert.match((await art.bring(pack, path.join(dir, '坏的.zip'))).error, /不是一个 zip/);
});

test('合成卡四：正则里的一个词就是表情名，界面里写死的就是头像', async () => {
  const { art, pack } = await shelfOf('chatter');
  assert.equal(first(art.find(pack, { name: '叉腰', use: 'sticker' })), 'https://room.example.org/st/hands.png');
  assert.equal(first(art.find(pack, { name: '装死', use: 'sticker' })), 'https://room.example.org/st/装死.png');
  assert.equal(first(art.find(pack, { name: '小鹿', use: 'face' })), 'https://room.example.org/lu.png');
  assert.equal(first(art.find(pack, { name: '阿川', use: 'face' })), 'https://room.example.org/chuan.png');
  const guess = art.find(pack, { name: '客厅', use: 'picture' })!;
  assert.deepEqual([guess.guessed, guess.src], [true, [`https://room.example.org/art/${encodeURIComponent('客厅')}.webp`]]);
  const rev = art.rev(pack.manifest.id);
  art.tried(pack, guess.src[0]!, { name: '客厅', use: 'picture' });
  assert.equal(art.find(pack, { name: '客厅', use: 'picture' })!.guessed, undefined);
  assert.ok(art.rev(pack.manifest.id) > rev, '面板据此知道该重新问一遍');
  art.tried(pack, null, { name: '阁楼', use: 'picture' });
  assert.deepEqual(art.view(pack).missing.map((item) => item.name), ['阁楼'], '猜的地址打不开，就还是缺着');
});

test('合成卡五与没有图的卡：什么也不认，也什么都不猜', async () => {
  for (const name of ['phone', 'harbor'] as const) { const { art, pack } = await shelfOf(name); assert.equal(art.find(pack, { name: '阿棠', use: 'face' }), null, name); assert.equal(art.index(pack).size, 0, name); }
});

test('改名之后再改回来还在；按原路径也还找得到；同一个名字以最后说的为准', async () => {
  const { art, pack } = await shelfOf('gallery');
  const dir = tempDir('rename');
  writeFileSync(path.join(dir, '图包.zip'), zipOf([{ name: '阿柚/开心.png', data: paint(1) }, { name: '阿柚/难过.png', data: paint(2) }, { name: '表情#1.png', data: paint(3) }, { name: '表情#2.png', data: paint(4) }, { name: '表情#3.png', data: paint(5) }]));
  const { kept } = await art.bring(pack, path.join(dir, '图包.zip'));
  assert.deepEqual([kept, art.view(pack).total], [5, 5], '名字里带 # 的几张各是各的');
  const row = (query: string) => art.view(pack, { query }).items[0]!;
  const src = row('开心').src[0]!;
  art.assign(pack, row('开心').key, { use: 'figure', who: '林', name: '开心' });
  assert.equal(first(art.find(pack, { name: '阿柚/开心.png', use: 'picture' })), src, '卡的页面还是按老路径来要');
  art.assign(pack, art.view(pack, { query: '林' }).items[0]!.key, { use: 'figure', who: '阿柚', name: '开心' });
  assert.deepEqual([art.find(pack, { name: '开心', use: 'figure', who: '阿柚' })?.src[0], art.view(pack).total], [src, 5], '改回来就还在，也不多出一张');
  const own = art.give(pack, { use: 'figure', who: '阿柚', name: '开心' }, paint(8));
  assert.equal(art.find(pack, { name: '开心', use: 'figure', who: '阿柚' })?.src[0], own);
  art.leave(pack, art.view(pack, { query: '开心' }).items.find((item) => item.src[0] === own)!.key);
  // Said back under its own name, then left out: the one from the gallery is not to come up again behind it.
  art.restore(pack);
  art.assign(pack, row('难过').key, { use: 'figure', who: '阿柚', name: '难过' });
  art.leave(pack, row('难过').key);
  assert.equal(art.find(pack, { name: '难过', use: 'figure', who: '阿柚' }), null);
});

test('两个基址一个套着另一个：记住的是图真正在的那个', async () => {
  const { art, pack } = await shelfOf('town');
  const { bases } = (art as unknown as { shelf: (pack: unknown) => { card: { bases: string[] } } }).shelf(pack).card;
  bases.splice(0, bases.length, 'https://town.example.org/', 'https://town.example.org/birch/assets/');
  const ask = { name: '街景/第3号.png', use: 'picture' } as const;
  assert.equal(art.find(pack, ask)!.src[0], `https://town.example.org/${encodeURI('街景/第3号.png')}`);
  art.tried(pack, `https://town.example.org/birch/assets/${encodeURI('街景/第3号.png')}`);
  assert.equal(art.find(pack, ask)!.src[0], `https://town.example.org/birch/assets/${encodeURI('街景/第3号.png')}`);
});

test('玩家改归属：换名、不用、撤回，都立刻算数，重开还在', async () => {
  const { engine, art, pack } = await shelfOf('album');
  const face = (name: string) => first(art.find(pack, { name, use: 'face' }));
  const row = () => art.view(pack, { use: 'face', query: '阿棠' }).items[0]!;
  art.assign(pack, row().key, { use: 'face', who: '老板娘', name: '' });
  assert.deepEqual([face('阿棠'), face('老板娘')], [null, 'https://album.example.org/faces/a1.png']);
  const src = art.give(pack, { use: 'face', who: '阿棠', name: '' }, paint(9));
  assert.equal(face('阿棠'), src);
  art.give(pack, { use: 'face', who: '阿棠', name: '' }, paint(10));
  assert.equal(existsSync(path.join(art.root, src.slice(4))), false, '换下来的旧图不留在盘上');
  assert.throws(() => art.give(pack, { use: 'face', who: '', name: '' }, paint(9)), /起个名字/);
  assert.throws(() => art.give(pack, { use: 'sticker', who: '', name: '网页' }, Buffer.from('<html>不是图</html>')), /只收图片和声音/);
  const again = new ArtStore(engine.library.db, art.root);
  assert.equal(again.find(pack, { name: '老板娘', use: 'face' })?.origin, 'player');
  art.leave(pack, art.view(pack, { use: 'face', query: '阿棠' }).items[0]!.key);
  assert.equal(face('阿棠'), null);
  art.restore(pack);
  assert.equal(face('阿棠'), 'https://album.example.org/faces/a1.png');
  // A sticker for every card, whatever card is open.
  art.give(null, { use: 'sticker', who: '', name: '晚安' }, paint(11));
  assert.match(first(art.find(pack, { name: '晚安', use: 'sticker' }))!, /^art:_shared\//);
  assert.equal(art.bytes(pack, first(art.find(pack, { name: '晚安', use: 'sticker' }))!).data.length, paint(11).length);
  art.forgetAll('album');
  assert.equal(existsSync(path.join(art.root, 'album')), false);
  assert.match(first(art.find(pack, { name: '晚安', use: 'sticker' }))!, /^art:_shared\//);
});

test('看内容认种类：不同包法的声音和图片都认，影片和别的不收', () => {
  const box = (name: string, body: Buffer) => { const head = Buffer.alloc(8); head.writeUInt32BE(8 + body.length, 0); head.write(name, 4, 'latin1'); return Buffer.concat([head, body]); };
  const handler = (kind: string) => box('hdlr', Buffer.from(`\0\0\0\0\0\0\0\0${kind}`, 'latin1'));
  const wrapped = (brands: string, ...kinds: string[]) => Buffer.concat([box('ftyp', Buffer.from(brands, 'latin1')), box('mdat', Buffer.alloc(64)), box('moov', Buffer.concat(kinds.map(handler)))]);
  const kinds = [Buffer.from([0xff, 0xf1, 0x50, 0x80, 0, 0]), wrapped('mp42\0\0\0\0isommp42', 'soun'), wrapped('M4A \0\0\0\0'), wrapped('mif1\0\0\0\0avifmif1'), wrapped('isom\0\0\0\0mp42', 'vide', 'soun'), Buffer.from([0xff, 0xfb, 0x90, 0x44])].map((data) => sniff(data)?.ext ?? null);
  assert.deepEqual(kinds, ['aac', 'm4a', 'm4a', 'avif', null, 'mp3']);
});

test('压缩包：说大话的、解不开的、比上限大的，一个都不会撑爆', () => {
  const dir = tempDir('zips');
  const read = (files: Packed[], most: number) => { const file = path.join(dir, `${randomUUID()}.zip`); writeFileSync(file, zipOf(files)); const zip = new ZipFile(file); try { return zip.entries().map((entry) => { try { return zip.read(entry, most).length; } catch (error) { return (error as Error).message; } }); } finally { zip.close(); } };
  const big = Buffer.alloc(300_000);
  assert.deepEqual(read([{ name: 'a.png', data: big }], 100_000), ['太大了']);
  assert.match(String(read([{ name: 'a.png', data: big, claims: 10 }], 100_000)[0]), /larger than|太大了|buffer/i);
  assert.deepEqual(read([{ name: 'a.png', data: paint(1) }, { name: '文件夹/', data: Buffer.alloc(0), stored: true }], 100_000), [paint(1).length]);
});
