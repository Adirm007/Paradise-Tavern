/** Who the player is: kept on the shelf, worn by stories, and never rewritten into what has already been said. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { ParadiseEngine, Refusal } from '../src/core/engine';
import { pageChat, storyView } from '../src/core/sync';
import { nameOfPicture, newPersona, personasFile, readPersonas } from '../src/shared/persona';
import { engineWith, newStory, play, tempDir } from './kit';

const keep = (engine: ParadiseEngine, id: string, name: string, text = '', face = '') => engine.library.savePersona({ id, name, note: '', text, face });
const cast = (engine: ParadiseEngine, id: string) => { const { user, persona, who, own, before } = storyView(engine, engine.story(id)); return { user, persona, who, own, before: before.map((item) => item.name) }; };

describe('用户角色', () => {
  test('开局：指定谁就是谁，没指定用这张卡专用的，再没有用默认的；特意留空就留空', async () => {
    const engine = await engineWith('harbor', 'phone');
    keep(engine, 'me-a', '阿岚', '短发。');
    keep(engine, 'me-b', '顾迟', '领航员。');
    keep(engine, 'me-c', '旅人');
    engine.library.setPref('persona.default', 'me-a');
    engine.library.setPref('persona.card:phone', 'me-b');
    const made = async (input: Record<string, string>) => cast(engine, (await engine.createStory({ packId: 'harbor', ...input })).id);
    assert.deepEqual(await made({ who: 'me-c' }), { user: '旅人', persona: '', who: 'me-c', own: false, before: [] });
    assert.deepEqual(await made({}), { user: '阿岚', persona: '短发。', who: 'me-a', own: false, before: [] });
    assert.equal((await made({ packId: 'phone' })).user, '顾迟');
    assert.deepEqual(await made({ who: 'me-a', user: '阿岚', persona: '这回是长发。' }), { user: '阿岚', persona: '这回是长发。', who: 'me-a', own: true, before: [] });
    assert.deepEqual(await made({ user: '', persona: '' }), { user: '玩家', persona: '', who: '', own: false, before: [] }, '不拿上次的名字顶上');
    assert.equal((await made({ user: '顾迟' })).who, 'me-b', '报了名字，书架上正好有这一位');
  });

  test('换人：旧话归旧人，重写旧的一幕也还是旧人开的口；主笔知道换过；导出的存档里各有各的名字', async () => {
    const engine = await engineWith('harbor');
    keep(engine, 'me-a', '阿岚', '短发。');
    keep(engine, 'me-b', '顾迟', '领航员。');
    const { id } = await engine.createStory({ packId: 'harbor', who: 'me-a' });
    const story = engine.story(id);
    const first = await play(engine, story, '我把票根递过去。', { prose: '阿舟：「收好。」' });
    const { token } = engine.stage(story, { action: '再等等。' });
    assert.throws(() => engine.wear(story, 'me-b'), (error: Error) => error instanceof Refusal && /还在写上一句/.test(error.message));
    engine.abort(story, token);
    await new Promise((resolve) => { setTimeout(resolve, 5); });
    engine.wear(story, 'me-b');
    assert.deepEqual(cast(engine, id), { user: '顾迟', persona: '领航员。', who: 'me-b', own: false, before: ['阿岚'] });
    // The same line written again after the change is still 阿岚's line.
    const again = await play(engine, story, '我把票根递过去。', { prose: '阿舟：「你从哪儿弄来的？」' }, { swipeOf: first.turn });
    assert.match(again.packet, /玩家此前扮演阿岚，现在扮演顾迟。阿岚仍是故事里的人/);
    const next = await play(engine, story, '我从雨里走进来。', { prose: '阿舟抬头。' }, { ctx: 'fresh' });
    assert.match(next.packet, /玩家（当时扮演阿岚）：我把票根递过去。/);
    const view = storyView(engine, story);
    assert.deepEqual(view.turns.map((turn) => turn.by?.name ?? ''), ['', '阿岚', '']);
    const { pack } = engine.packOf(story);
    assert.deepEqual(pageChat(story, pack!).filter((item) => item.role === 'user').map((item) => [item.name, item.face]), [['阿岚', 'me-a'], ['顾迟', undefined]]);
    const log = readFileSync(engine.exportStory(story, 'jsonl').file, 'utf8').split('\n').map((line) => JSON.parse(line) as { is_user?: boolean; name: string });
    assert.deepEqual(log.filter((row) => row.is_user).map((row) => row.name), ['阿岚', '顾迟']);
    // The person of long ago renamed on the shelf: what was said then keeps the name it was said under.
    keep(engine, 'me-a', '阿岚岚', '短发。');
    assert.deepEqual(cast(engine, id).before, ['阿岚']);
  });

  test('书架上改了，跟着它的故事一起变；单独改过的不动，换回来又一起变；删了也不影响讲过的故事', async () => {
    const engine = await engineWith('harbor');
    keep(engine, 'me-a', '阿岚', '短发。');
    const [one, two] = [(await engine.createStory({ packId: 'harbor', who: 'me-a' })).id, (await engine.createStory({ packId: 'harbor', who: 'me-a' })).id];
    engine.setCast(engine.story(two), { persona: '在这里是长发。' });
    keep(engine, 'me-a', '阿岚', '剪得更短了。');
    assert.equal(cast(engine, one).persona, '剪得更短了。');
    assert.deepEqual([cast(engine, two).persona, cast(engine, two).own], ['在这里是长发。', true]);
    engine.wear(engine.story(two), 'me-a');
    assert.deepEqual([cast(engine, two).persona, cast(engine, two).own], ['剪得更短了。', false]);
    engine.library.setPref('persona.default', 'me-a');
    engine.library.deletePersona('me-a');
    assert.equal(engine.library.pref('persona.default'), undefined);
    assert.deepEqual([cast(engine, one).user, cast(engine, one).persona], ['阿岚', '剪得更短了。']);
  });

  test('以前记在设置里的名字和人设变成第一位；删光以后不会自己长回来', () => {
    const dir = tempDir('moved');
    const old = new ParadiseEngine(dir);
    old.library.setPref('moved.personas', null);
    old.library.setPref('player.name', '林越');
    old.library.setPref('ui.persona', '背着旧包。');
    old.close();
    const next = new ParadiseEngine(dir);
    assert.deepEqual(next.library.personas().map(({ name, text }) => [name, text]), [['林越', '背着旧包。']]);
    assert.equal(next.library.usualPersona()?.name, '林越');
    next.library.deletePersona('me-first');
    next.close();
    const later = new ParadiseEngine(dir);
    assert.deepEqual(later.library.personas(), []);
    later.close();
  });

  test('换一张头像，旧的那张不留在库里', async () => {
    const engine = await engineWith();
    for (const id of ['f1', 'f2']) engine.library.addAsset({ id, owner: 'persona:me-a', name: 'x', mime: 'image/png' }, Buffer.from('x'));
    keep(engine, 'me-a', '阿岚', '', 'f1');
    keep(engine, 'me-a', '阿岚', '', 'f2');
    assert.deepEqual(engine.library.assets().map((item) => item.id), ['f2']);
    engine.library.deletePersona('me-a');
    assert.deepEqual(engine.library.assets(), []);
  });

  test('卡片自己的开局表填了别的名字，只算这段故事的，下次打开不会被改回去', async () => {
    const engine = await engineWith('harbor');
    keep(engine, 'me-a', '阿岚', '短发。');
    const { id } = await engine.createStory({ packId: 'harbor', who: 'me-a' });
    engine.setCast(engine.story(id), { user: '林越' });
    assert.deepEqual([cast(engine, id).user, cast(engine, id).persona, cast(engine, id).own], ['林越', '短发。', true]);
    assert.equal(cast(engine, id).user, '林越');
    assert.equal(engine.library.persona('me-a')?.name, '阿岚');
  });

  test('读得懂酒馆的备份、整份设置，也读得回自己带走的那份', () => {
    const backup = { personas: { 'a.png': '阿岚', 'b.png': '顾迟', 'c.png': '' }, persona_descriptions: { 'a.png': { description: '短发。', title: '现代篇', lorebook: '旧城' }, 'b.png': '领航员。' }, default_persona: 'b.png' };
    const people = [{ name: '阿岚', note: '现代篇', text: '短发。', picture: 'a.png' }, { name: '顾迟', note: '', text: '领航员。', picture: 'b.png' }];
    for (const source of [backup, { power_user: backup, other: 1 }]) { const read = readPersonas(JSON.stringify(source)); assert.deepEqual(read.people, people); assert.equal(read.usual, 1); assert.match(read.notes[0]!, /1 个角色.*世界书/); }
    const mine = readPersonas(personasFile([{ name: '阿岚', note: '现代篇', text: '短发。', image: 'data:image/webp;base64,AAAA' }], 0));
    assert.deepEqual(mine, { people: [{ name: '阿岚', note: '现代篇', text: '短发。', picture: '', image: 'data:image/webp;base64,AAAA' }], usual: 0, notes: [] });
    for (const bad of ['{', '{"personas":{}}', '{"entries":{}}', '[]']) assert.throws(() => readPersonas(bad), /JSON|用户角色/);
    assert.deepEqual(['阿岚.png', '1717171717.png', 'user-default.png', 'IMG_2031.jpg', '小 林.webp'].map(nameOfPicture), ['阿岚', '', '', '', '小 林']);
    assert.match(newPersona().id, /^me-[a-z0-9]{4,}$/);
  });

  test('迁入旧档时名字还是旧档里的那个，设定用挑中的那位', async () => {
    const engine = await engineWith('harbor');
    keep(engine, 'me-a', '林越', '背着旧包。');
    keep(engine, 'me-b', '顾迟', '领航员。');
    const rows = [{ user_name: '林越', character_name: '雾港灯塔', chat_metadata: {} }, { name: '雾港灯塔', is_user: false, mes: '雨从铁皮棚顶砸下来。' }, { name: '林越', is_user: true, mes: '我把灯举高。' }, { name: '雾港灯塔', is_user: false, mes: '阿舟：「灭了三天了。」' }];
    const text = rows.map((row) => JSON.stringify(row)).join('\n');
    const byName = cast(engine, engine.importStory({ packId: 'harbor', text }).id);
    assert.deepEqual([byName.user, byName.persona, byName.who, byName.own], ['林越', '背着旧包。', 'me-a', false]);
    const picked = cast(engine, engine.importStory({ packId: 'harbor', text, who: 'me-b' }).id);
    assert.deepEqual([picked.user, picked.persona, picked.who, picked.own], ['林越', '领航员。', 'me-b', true]);
  });
});
