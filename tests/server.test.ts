/** The built server over real stdio, and the lifecycle hooks as the host runs them. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, test } from 'node:test';
import { build, buildFrom, files, tempDir } from './kit';
import { readCard } from '../src/transpiler/card-reader';
import { buildSourceIndex } from '../src/transpiler/source-index';
import { buildDependencyGraph } from '../src/transpiler/dependency';
import { mergeReview, readReview, writeReview } from '../src/transpiler/review';
import { compiled, dist, opened, page, serve } from './serve';

describe('入口与页面', () => {
  test('侧边栏只有一个入口；启动不造空存档；面板通道对主笔隐藏', async () => {
    const { wire, info } = await serve();
    assert.equal(info.serverInfo.name, 'paradise-tavern');
    const { tools } = await wire.request('tools/list') as { tools: Record<string, any>[] };
    const doors = tools.filter((tool) => tool._meta?.ui?.resourceUri || tool._meta?.['ui/resourceUri']);
    assert.deepEqual(doors.map((tool) => tool.name), ['rp_open_stage']);
    assert.equal(tools.filter((tool) => JSON.stringify(tool._meta ?? {}).includes('entrypoint')).length, 1);
    assert.deepEqual(tools.find((tool) => tool.name === 'rp_app')!._meta.ui.visibility, ['app']);
    const { resources } = await wire.request('resources/list') as { resources: Record<string, any>[] };
    assert.equal(resources.length, 1);
    const sync = await wire.app('sync', {});
    assert.deepEqual([sync.library!.sessions.length, sync.library!.packs.length, sync.story ?? null], [0, 0, null]);
    assert.match((await wire.tool('rp_begin_turn')).text, /书库|故事|存档/);
  });

  test('规则、技能与钩子里提到的工具都真的有，主笔看得见的工具也都有人教', async () => {
    const { wire } = await serve();
    const { tools } = await wire.request('tools/list') as { tools: Record<string, any>[] };
    const seen = new Set(tools.filter((tool) => !(tool._meta?.ui?.visibility && !tool._meta.ui.visibility.includes('model'))).map((tool) => tool.name as string));
    const told = new Set(['plugin/rules/AGENTS.md', 'plugin/skills/paradise-play/SKILL.md', 'plugin/skills/paradise-keep/SKILL.md', 'plugin/skills/paradise-transpile/SKILL.md', 'src/hooks/pre-invocation.ts', 'src/hooks/stop-guard.ts'].flatMap((file) => readFileSync(file, 'utf8').match(/\brp_[a-z_]+/g) ?? []));
    assert.deepEqual([...told].filter((name) => !seen.has(name)), []);
    assert.deepEqual([...seen].filter((name) => !told.has(name) && !['rp_open_stage', 'rp_new_story'].includes(name)), []);
  });

  test('页面的外联许可随书库里的卡变化，且只放行卡里写明的域名', async () => {
    const { wire } = await serve();
    const before = await page(wire);
    assert.deepEqual(before.boot.csp.resourceDomains ?? [], []);
    const view = await compiled(wire, (await wire.app('pack.compile', { path: files.radio })).job);
    assert.equal(view.state, 'ready', JSON.stringify(view));
    const { content, boot } = await page(wire);
    assert.ok(content._meta.ui.csp.resourceDomains.includes('https://art.example.org'));
    // Pages also fetch data from the places they load pictures from, so those are reachable too, and nothing else is.
    const named = ['https://art.example.org', 'https://cdn.jsdelivr.net', 'https://live2d.example.org', 'https://media.example.org'];
    assert.deepEqual([...content._meta.ui.csp.connectDomains].sort(), named);
    assert.deepEqual([...content._meta.ui.csp.resourceDomains].sort(), named);
    assert.deepEqual(boot.csp, content._meta.ui.csp);
    assert.ok(!JSON.stringify(content._meta.ui.csp).includes('*'));
    // A player may allow one more origin for one card; anything that is not an origin is dropped.
    const id = (await wire.app('sync', {})).library!.packs[0]!.id;
    await wire.app('pack.csp', { id, csp: { resourceDomains: ['https://more.example.org/path?x=1', 'javascript:alert(1)', "'unsafe-eval'"] } });
    const after_ = (await page(wire)).content._meta.ui.csp;
    assert.ok(after_.resourceDomains.includes('https://more.example.org'));
    assert.doesNotMatch(JSON.stringify(after_), /javascript|unsafe|path\?/);
    await wire.app('pack.remove', { id });
    assert.deepEqual((await page(wire)).content._meta.ui.csp.connectDomains ?? [], []);
  });
});

describe('一幕走完整条线', () => {
  test('面板上传卡片、开局、写行动；主笔取包、提交；面板增量同步', async () => {
    const { wire, data } = await serve();
    const upload = await wire.upload(readFileSync(files.harbor), 'harbor.png');
    const job = await compiled(wire, (await wire.app('pack.compile', { upload })).job);
    assert.equal(job.state, 'ready', JSON.stringify(job));
    const pack = (await wire.app('sync', {})).library!.packs[0]!;
    const made = await wire.app('story.create', { packId: pack.id, user: '林越' });
    const opened = await wire.app('sync', {});
    assert.equal(opened.story!.id, made.id);
    // Unchanged data is not sent again.
    const same = await wire.app('sync', { story: made.id, storyStamp: opened.storyStamp, libraryStamp: opened.libraryStamp });
    assert.deepEqual([same.story, same.library], [undefined, undefined]);

    const { token, turnNo } = await wire.app('act', { story: made.id, action: '敲灯塔的门。', idem: 'k1' });
    assert.equal((await wire.app('act', { story: made.id, action: '敲灯塔的门。', idem: 'k1' })).token, token);
    assert.equal(turnNo, 2);
    const early = await wire.tool('rp_commit_turn', { turn_token: token, prose: '太早了。' });
    assert.ok(early.error);
    const packet = await wire.tool('rp_begin_turn', { turn_token: token });
    assert.match(packet.text, /敲灯塔的门/);
    const ctx = /ctx (c\d+-[0-9a-f]{4})/.exec(packet.text)![1]!;
    const done = await wire.tool('rp_commit_turn', { turn_token: token, ctx, prose: '门开了一条缝。', state: '主角.体力 -= 4', memory: '事件：灯塔里有人应门', scene: { place: '灯塔' }, choices: ['进去', '离开'] });
    assert.equal(done.error, false, done.text);
    // The story itself never comes back into the conversation.
    assert.doesNotMatch(done.text, /门开了一条缝/);
    const next = await wire.app('sync', { story: made.id, storyStamp: opened.storyStamp, libraryStamp: opened.libraryStamp });
    assert.equal(next.story!.turns.at(-1)!.blocks[0]!.text, '门开了一条缝。');
    assert.ok(existsSync(path.join(data, 'sessions', `${made.id}.db`)));
    assert.match((await wire.tool('rp_status')).text, /雾港|harbor|第 2 幕/);
    // A card panel speaks for the player in a tagged brief; the timeline shows what it says, not its markup.
    const spoken = await wire.app('act', { story: made.id, action: '<start_request 姓名="林越" 出身="海港">\n请单独输出一次变量块。\n</start_request>' });
    const held = /ctx (c\d+-[0-9a-f]{4})/.exec((await wire.tool('rp_begin_turn', { turn_token: spoken.token })).text)![1]!;
    assert.equal((await wire.tool('rp_commit_turn', { turn_token: spoken.token, ctx: held, prose: '雾散了。' })).error, false);
    assert.equal((await wire.app('tree', { story: made.id })).nodes.at(-1)!.title, '林越 · 海港');
  });

  test('书库状态报的是这段故事实际会用的卡包；打不开就写明原因', async () => {
    const { wire, data } = await serve();
    const { story, version } = await opened(wire, (await build('letters')).dir);
    assert.match((await wire.tool('rp_status')).text, new RegExp(`第 1 幕，卡包 letters @ ${version.replaceAll('.', '\\.')}$`, 'm'));
    await wire.stop();
    const change = (sql: string) => { const db = new DatabaseSync(path.join(data, 'sessions', `${story}.db`)); db.exec(sql); db.close(); };
    // Written against a version that is gone: the story waits for the player, and the status says so.
    change("UPDATE turns SET info=json_remove(info,'$.basePackVersion')");
    const legacy = await serve(data);
    assert.match((await legacy.wire.tool('rp_status')).text, new RegExp('卡包 letters @ ' + version.replaceAll('.', '\\.') + '$', 'm'));
    await legacy.wire.stop();
    change("UPDATE meta SET pack_version = '0.9-gone'; UPDATE turns SET info=json_set(info,'$.basePackVersion','0.9-gone')");
    const later = await serve(data);
    assert.match((await later.wire.tool('rp_status')).text, /卡包 letters @ 0\.9-gone\n这段故事现在打不开：.*0\.9-gone/);
    await later.wire.app('story.rebind', { story, packId: 'letters', version });
    assert.doesNotMatch((await later.wire.tool('rp_status')).text, /gone|打不开/);
    await later.wire.stop();
    // Nothing written yet: it moves to the version on the shelf, and that is the one quoted.
    change("DELETE FROM turns; UPDATE meta SET head_turn = 0, pack_version = '0.9-gone'");
    const third = await serve(data);
    const blank = (await third.wire.tool('rp_status')).text;
    assert.match(blank, new RegExp(`还没有开场.*卡包 letters @ ${version.replaceAll('.', '\\.')}$`, 'm'));
    assert.doesNotMatch(blank, /gone|打不开/);
    await third.wire.stop();
    // Older versions left files with no card at all, titled with their own number.
    change("UPDATE meta SET pack_id = '', pack_version = '', title = session_id");
    const bare = (await (await serve(data)).wire.tool('rp_open_stage')).text;
    assert.match(bare, /《未命名的一卷》还没有选卡/);
    assert.doesNotMatch(bare, /第 0 幕|@|打不开/);
  });

  test('超过上限的回答分片送达；旧档分块上传后迁入', async () => {
    const { wire } = await serve();
    // A pack compiled elsewhere goes in as it is.
    const installed = await wire.tool('rp_compile_card', { path: (await build('letters')).dir });
    assert.equal(installed.error, false, installed.text);
    const packId = (await wire.app('sync', {})).library!.packs[0]!.id;
    const long = '炉子上的水开了又凉，他把信一封封码齐。'.repeat(12_000);
    const log = [{ user_name: '林越', character_name: '局长', chat_metadata: {} }, { name: '局长', is_user: false, mes: long }, { name: '林越', is_user: true, mes: '继续' }, { name: '局长', is_user: false, mes: '他抬起头。' }].map((row) => JSON.stringify(row)).join('\n');
    const upload = await wire.upload(Buffer.from(log), 'old.jsonl', 200_000);
    const { id, report } = await wire.app('story.import', { packId, upload });
    assert.equal(report.turns, 2);
    const first = (await wire.app('tree', { story: id })).nodes[0]!;
    const raw = await wire.raw('turn', { story: id, id: first.id });
    assert.ok(raw.ok && 'parts' in raw && raw.parts!.count > 1);
    assert.equal((await wire.app('turn', { story: id, id: first.id })).prose, long);
    // No single message comes near the size where the host stops passing results on.
    assert.ok(Buffer.byteLength(JSON.stringify(raw)) < 1_000_000);
    assert.equal((await wire.raw('part', { id: 'nope', index: 0 })).ok, false);
  });
});

describe('旧档', () => {
  test('面板与主笔看到的是同一份整理：报告、改判、一直成立的事、通读进度', async () => {
    const { wire } = await serve();
    await wire.tool('rp_compile_card', { path: (await build('letters')).dir });
    const packId = (await wire.app('sync', {})).library!.packs[0]!.id;
    const reply = (index: number) => `<planning>第 ${index} 句怎么写</planning>\n<story_text>\n<murmur>有人低声数数</murmur>\n他拆开第 ${index} 封信，信纸是空的。\n</story_text>\n<scene_summary>剧情：林越拆开第 ${index} 封信，里面是空的。</scene_summary>`;
    const log = [{ user_name: '林越', character_name: '局长', chat_metadata: { note_prompt: '信都是空的。' } }, { name: '局长', is_user: false, mes: '开场。' }, ...[1, 2, 3, 4].flatMap((index) => [{ name: '林越', is_user: true, mes: `拆第 ${index} 封` }, { name: '局长', is_user: false, mes: reply(index) }])].map((row) => JSON.stringify(row)).join('\n');
    const { id } = await wire.app('story.import', { packId, upload: await wire.upload(Buffer.from(log), 'old.jsonl') });
    const view = async () => (await wire.app('sync', { story: id })).story!;
    const first = await view();
    assert.deepEqual([first.imported, first.tidied, first.note, first.digest], [true, true, '信都是空的。', null]);
    const { report, sizes } = await wire.app('story.report', { story: id });
    assert.deepEqual(report!.tidy.marks.filter((mark) => !mark.sure).map((mark) => mark.key), ['<murmur>']);
    assert.equal(sizes.whole.total, 2);
    const prose = async () => { const { nodes } = await wire.app('tree', { story: id }); return (await wire.app('turn', { story: id, id: nodes.at(-1)!.id })).prose; };
    assert.equal(await prose(), '<murmur>有人低声数数</murmur>\n他拆开第 4 封信，信纸是空的。');
    await wire.app('story.tidy', { story: id, wishes: { '<murmur>': 'drop' } });
    assert.equal(await prose(), '他拆开第 4 封信，信纸是空的。');
    assert.deepEqual((await wire.app('story.report', { story: id })).wishes, { '<murmur>': 'drop' });
    await wire.app('story.note', { story: id, text: '信里其实有字。' });
    assert.equal((await view()).note, '信里其实有字。');

    assert.deepEqual([(await wire.app('story.digest', { story: id, way: 'whole' }))!.read, (await view()).digest!.total], [0, 2]);
    assert.match((await wire.tool('rp_digest', { story: id, part: 1 })).text, /## @2[\s\S]*他拆开第 1 封信/);
    const wrong = await wire.tool('rp_digest', { story: id, part: 1, memory: '无' });
    assert.ok(wrong.error);
    assert.match((await wire.tool('rp_digest', { story: id, part: 1, memory: '@2\n事件：林越拆了四封空信' })).text, /最后做收尾/);
    assert.equal((await view()).digest!.read, 1);
    assert.match((await wire.tool('rp_digest', { story: id, part: 2, memory: '无' })).text, /整理完毕/);
    assert.equal((await wire.app('story.digest', { story: id, way: null })), null);

    const brought = await wire.tool('rp_bring', { text: log, name: '又一份' });
    assert.match(brought.text, /旧档已迁成新故事《又一份》/);
    assert.deepEqual((await wire.app('sync', {})).library!.sessions.map((item) => item.title).sort(), ['又一份', first.title].sort());
  });
});

describe('主题与偏好', () => {
  test('写坏的主题也能存、能换、能删，重启后还在；编号与键名受限', async () => {
    const { wire, data, home } = await serve();
    const css = '.pt-stage { background: url("data:image/png;base64,AAAA") } body { display: none !important } </style><script>alert(1)</script>';
    await wire.app('theme.save', { id: 'my-theme', name: '月色', data: { css, vars: { '--pt-ink': '#123' }, note: '中文「」' } });
    await wire.app('theme.save', { id: 'second', name: '第二套', data: { css: '' } });
    await wire.app('pref', { key: 'ui.theme', value: { active: 'my-theme', safe: false } });
    for (const id of ['../x', 'a b', '', 'x'.repeat(61)]) assert.equal((await wire.raw('theme.save', { id, name: 'x', data: {} })).ok, false, id);
    for (const key of ['csp:letters', 'player', 'ui.', 'engine.other', '__proto__']) assert.equal((await wire.raw('pref', { key, value: 1 })).ok, false, key);
    await wire.stop();
    const again = (await serve(data, home)).wire;
    const { library } = await again.app('sync', {});
    assert.deepEqual(library!.themes.map((item) => item.id).sort(), ['my-theme', 'second']);
    assert.equal((library!.themes.find((item) => item.id === 'my-theme')!.data as { css: string }).css, css);
    assert.deepEqual(library!.prefs['ui.theme'], { active: 'my-theme', safe: false });
    await again.app('theme.remove', { id: 'my-theme' });
    assert.deepEqual((await again.app('sync', {})).library!.themes.map((item) => item.id), ['second']);
  });
});

describe('生命周期钩子', () => {
  const hook = (name: string, event: object, env: Record<string, string>) => { const run = spawnSync(process.execPath, [path.join(dist, 'hooks', name)], { input: JSON.stringify(event), encoding: 'utf8', env: { ...process.env, ...env } }); assert.equal(run.status, 0, run.stderr); return JSON.parse(run.stdout) as Record<string, any>; };

  test('口令换成确切的第一步；无关的话不打扰；输出只含约定的键', async () => {
    const env = { PLUGIN_DATA: tempDir('data') };
    const said = (lastUserInput: string, invocationNum = 0) => hook('pre-invocation.mjs', { lastUserInput, invocationNum }, env);
    const text = (out: Record<string, any>) => out.injectSteps[0].systemMessage.systemMessage as string;
    const turn = said('继续 T12 · TK-1A2B3C4D');
    assert.deepEqual(Object.keys(turn), ['injectSteps']);
    assert.deepEqual(Object.keys(turn.injectSteps[0]), ['systemMessage']);
    assert.match(text(turn), /rp_begin_turn（turn_token TK-1A2B3C4D/);
    assert.match(text(said('续接 RLY-ABCDEF')), /rp_resume（ticket RLY-ABCDEF/);
    assert.match(text(said('推演 #12')), /rp_task（id 12/);
    assert.match(text(said('补编译 D:\\卡\\某张 卡.png')), /D:\\卡\\某张 卡\.png/);
    assert.match(text(said('整理旧档 s_ab12_cd34')), /rp_digest（story s_ab12_cd34）/);
    assert.deepEqual(said('今天天气怎么样'), {});
    assert.deepEqual(said('继续 TK-1A2B3C4D', 2), {});
  });

  test('取了包却没落盘会被请回来一次；写完、撤回或别的对话不受影响', async () => {
    const { wire, data } = await serve();
    await compiled(wire, (await wire.app('pack.compile', { path: files.letters })).job);
    const { id } = await wire.app('story.create', { packId: (await wire.app('sync', {})).library!.packs[0]!.id });
    const { token } = await wire.app('act', { story: id, action: '拆信。' });
    const transcript = path.join(tempDir('log'), 'transcript.jsonl');
    writeFileSync(transcript, `${JSON.stringify({ text: `继续 T2 · ${token}` })}\n${JSON.stringify({ text: '好的' })}\n`);
    const stop = (event: object) => hook('stop-guard.mjs', { terminationReason: 'NO_TOOL_CALL', transcriptPath: transcript, ...event }, { PLUGIN_DATA: data });
    assert.deepEqual(Object.keys(stop({})), ['decision', 'reason']);
    assert.match(stop({}).reason, /先调用 rp_begin_turn/);
    const packet = await wire.tool('rp_begin_turn', { turn_token: token });
    assert.match(stop({}).reason, /rp_commit_turn/);
    assert.deepEqual(stop({ continuationActive: true }), {});
    assert.deepEqual(stop({ terminationReason: 'CANCELLED' }), {});
    assert.deepEqual(stop({ transcriptPath: '' }), {});
    await wire.tool('rp_commit_turn', { turn_token: token, ctx: /ctx (c\S+?)）/.exec(packet.text)?.[1], prose: '信封是空的。' });
    assert.deepEqual(stop({}), {});
  });
});

test('首编同名异源与并发重投隔离，待补与零待办暂停重启，审读更新与玩法发布分别寻址', async t => {
  // Start cold even on repeated runs. Both services and their children share only this test's cache.
  const previous = process.env.PARADISE_COMPILE_CACHE;
  process.env.PARADISE_COMPILE_CACHE = tempDir('first-read');
  t.after(() => {
    if (previous === undefined) delete process.env.PARADISE_COMPILE_CACHE;
    else process.env.PARADISE_COMPILE_CACHE = previous;
  });
  const { wire, data, home } = await serve();
  const upload = (first_mes: string) => wire.upload(Buffer.from(JSON.stringify({ name: '同名', first_mes, description: '原件' })), 'origin.json');
  const main = await upload('晨光');
  const preset = await wire.upload(readFileSync(files.preset), 'preset.json');
  const broken = path.join(tempDir('repair'), 'extra.json');
  writeFileSync(broken, JSON.stringify({ spec: 'paradise-overlay/v1', mechanisms: [
    { id: 'b', views: [{ id: 'tab', title: '北', actions: ['missing'] }] },
  ] }));
  const request = { uploads: [main, preset], opId: 'panel-import' };
  const [one, retry, two] = await Promise.all([
    wire.app('pack.compile', request), wire.app('pack.compile', request),
    wire.app('pack.compile', { upload: await upload('暮色'), overlay: broken, opId: 'other' }),
  ]);
  assert.deepEqual(one, retry);
  const [first, repair] = await Promise.all([compiled(wire, one.job), compiled(wire, two.job)]);
  assert.deepEqual([first.state, first.stage, first.handoffState, first.pending.length], ['ready', 'review', 'waiting_writer', 0]);
  assert.deepEqual([repair.state, repair.stage, repair.handoffState], ['pending', 'repair', 'waiting_writer']);
  assert.ok(repair.pending.some(item => item.message.includes('missing') || item.code === 'reference'));
  assert.equal(repair.installed, false);
  assert.deepEqual(first.handoff!.inputs.map(f => path.basename(f)), ['origin.json', 'preset.json']);
  assert.equal(readFileSync(first.handoff!.inputs[1]!, 'utf8'), readFileSync(files.preset, 'utf8'));
  for (const job of [first, repair]) {
    assert.equal(job.id, job.rootJobId);
    assert.ok(job.inputFingerprint && job.workshopDir && job.attemptId);
    assert.equal((await wire.app('job.pause', { id: job.id })).handoffState, 'paused');
  }
  for (const k of ['workshopDir', 'inputFingerprint', 'attemptId', 'rootJobId'] as const) assert.notEqual(first[k], repair[k]);
  for (const k of ['overlay', 'review'] as const) assert.notEqual(first.handoff![k], repair.handoff![k]);
  const untouched = readFileSync(repair.handoff!.overlay, 'utf8');
  await wire.stop();
  const { wire: active } = await serve(data, home);
  assert.deepEqual(await active.app('pack.compile', request), one);
  for (const prior of [first, repair]) {
    const saved = await active.app('job', { id: prior.id });
    assert.equal(saved.handoffState, 'paused');
    assert.equal(saved.attemptId, prior.attemptId);
    const resume = await active.app('job.resume', { id: prior.id, stage: prior.stage });
    assert.equal(resume.stage, prior.stage);
    assert.equal(resume.handoffState, 'waiting_writer');
    const results = await Promise.all([1, 2].map(() => active.app('job.handoff', { id: prior.id, opId: 'repeat' })));
    for (const r of results) assert.deepEqual([r.id, r.handoffState], [prior.id, 'waiting_writer']);
  }
  assert.equal((await active.app('job.cancel', { id: repair.id })).handoffState, 'cancelled');
  const run = async (tool: string, input: Record<string, unknown>) => {
    const answer = await active.tool(tool, input);
    assert.equal(answer.error, false, answer.text);
    return JSON.parse(answer.text.split('\n').at(-1)!);
  };
  const source = readCard(first.handoff!.inputs);
  const refs = buildSourceIndex(source);
  const ledger = first.handoff!.review!;
  writeReview(ledger, mergeReview(refs, buildDependencyGraph(source, refs), readReview(ledger),
    { read: refs.map(({ id, hash }) => ({ id, hash })) }));
  const reviewed = await run('rp_compile_card', { job: first.id, resume: true });
  const successor = await active.app('job', { id: reviewed.id });
  const sourcesOf = (dir: string) => JSON.parse(readFileSync(path.join(dir, 'review/sources.json'), 'utf8'));
  assert.deepEqual(sourcesOf(successor.dir), sourcesOf(first.dir));
  assert.equal(reviewed.pack.version, first.pack!.version);
  assert.notEqual(reviewed.pack.reviewVersion, first.pack!.reviewVersion);
  assert.equal(reviewed.review.read, first.review!.total);
  const original = await active.app('pack', { ...first.pack! });
  assert.equal(original.jobId, first.id);
  assert.equal(original.reviewSnapshot!.progress.read, 0);
  assert.ok(original.reviewVersions!.includes(reviewed.pack.reviewVersion));
  writeFileSync(first.handoff!.overlay, JSON.stringify({ spec: 'paradise-overlay/v1', mechanisms: [{
    id: 'ink', initial: { 印: 0 }, actions: [{ id: 'ink', title: '印一记', set: { 印: 'state.印 + 1' } }],
    cases: [{ id: 'touch', action: 'ink', expected: { 印: 1 } }],
  }] }));
  const next = await run('rp_compile_card', { job: reviewed.id, resume: true });
  assert.equal(next.rootJobId, first.id);
  assert.equal(next.parentJobId, reviewed.id);
  assert.notEqual(next.attemptId, reviewed.attemptId);
  assert.equal(next.handoffState, 'published');
  assert.notEqual(next.pack.version, first.pack!.version);
  assert.equal(next.recommendedPack.version, next.pack.version);
  const old = await active.app('job', { id: first.id });
  assert.equal(old.successorJobId, reviewed.id);
  assert.deepEqual(old.reviewSnapshot, first.reviewSnapshot);
  assert.equal(old.workshopProgress!.read, refs.length);
  assert.equal(readFileSync(repair.handoff!.overlay, 'utf8'), untouched);
  assert.equal((await active.app('job', { id: repair.id })).handoffState, 'cancelled');
  for (const version of [first.pack!.version, undefined]) {
    const created = await run('rp_new_story', { pack_id: first.pack!.id, player: '青', version });
    assert.equal(created.version, version ?? next.pack.version);
    const view = (await active.app('sync', { story: created.id })).story!;
    assert.equal(view.liveEvolution!.effective, false);
    assert.deepEqual(view.card!.actions.map(a => a.id), version ? [] : ['ink']);
    const { token: turn_token } = await active.app('act', { story: created.id, action: '留记号。' });
    const packet = await active.tool('rp_begin_turn', { turn_token });
    assert.equal(packet.error, false, packet.text);
    assert.equal(packet.text.includes('印一记'), !version);
    const found = await run('rp_search_lore', { turn_token, capabilities: { kinds: ['action'] } });
    assert.deepEqual(found.entries.map((a: { id: string }) => a.id), version ? [] : ['ink']);
  }
});

test('草稿态 rp_patch_state 保留草稿的扣款与新键，撤回不写历史，提交不丢更正', async () => {
  const { wire } = await serve();
  const { story } = await opened(wire, (await build('atelier')).dir);
  const read = async () => (await wire.app('sync', { story })).story!;
  const origin = await read();
  for (const cancel of [true, false]) {
    const { token: turn_token } = await wire.app('act', { story, action: '购买材料。' });
    assert.equal((await wire.tool('rp_begin_turn', { turn_token })).error, false);
    const page = await wire.app('page.boot', { story });
    await wire.app('page.state', { story, by: '买入', baseline: page.baseline, turnToken: turn_token,
      changes: [{ path: ['工坊', '资金'], before: 100, after: 82 }] });
    const reply = await wire.tool('rp_patch_state', { state: '工坊.资金 += 2\n订单.补单 = 7' });
    assert.equal(reply.error, false, reply.text);
    const current = await read();
    assert.equal((current.state.工坊 as any).资金, 84);
    assert.equal((current.state.订单 as any).补单, 7);
    assert.deepEqual((await wire.app('turn', { story, id: origin.head })).state, origin.state);
    if (cancel) await wire.app('abort', { story, token: turn_token });
    else {
      const committed = await wire.tool('rp_commit_turn', { turn_token, prose: '找回两枚。' });
      assert.equal(committed.error, false, committed.text);
    }
    const saved = await read();
    assert.deepEqual(saved.state, cancel ? origin.state : current.state);
    assert.equal(saved.head === origin.head, cancel);
  }
});

test('旧页与多个故事并发，冲突路径留待合并，未冲突路径只提交一次，共享键重启保留', async () => {
  const { wire, data, home } = await serve();
  const file = path.join(tempDir('late'), 'card.json');
  writeFileSync(file, JSON.stringify({ name: '代号', first_mes: '启程' }));
  const { story, pack } = await opened(wire, (await buildFrom([file], 'debit', {
    spec: 'paradise-overlay/v1', mechanisms: [{ id: 'wallet', initial: { balance: 5, alias: 'A' },
      actions: [{ id: 'pay', title: '扣款', set: { balance: 'state.balance - 2' } }] }],
  })).dir);
  const boot = () => wire.app('page.boot', { story });
  const old = await boot();
  const debit = await wire.tool('rp_check', { action: 'pay', op_id: 'debit' });
  assert.equal(debit.error, false, debit.text);
  assert.equal((await wire.tool('rp_patch_state', { state: 'fresh = 1' })).error, false);
  const stale = { story, baseline: old.baseline, opId: 'nick', by: '旧页', changes: [
    { path: ['alias'], before: 'A', after: 'B' }, { path: ['balance'], before: 5, after: 6 },
  ] };
  const answer = await wire.app('page.state', stale);
  assert.equal(answer.refresh, true);
  assert.deepEqual(answer.conflicts?.map(c => c.path), [['balance']]);
  assert.deepEqual(await wire.app('page.state', stale), answer);
  assert.deepEqual((await boot()).state, { alias: 'B', balance: 3, fresh: 1 });
  const siblings = await Promise.all(['甲', '乙'].map(user => wire.app('story.create', { packId: pack, user })));
  await wire.app('story.open', { id: story });
  const { token: turn_token } = await wire.app('act', { story, action: '核账。' });
  assert.equal((await wire.tool('rp_begin_turn', { turn_token })).error, false);
  const bases = await Promise.all(siblings.map(({ id }) => wire.app('page.boot', { story: id })));
  await Promise.all(bases.map((p, i) => wire.app('page.keep', { story: p.story.id, baseline: p.baseline, opId: 'write',
    globals: { ...p.globals, ['key' + i]: 42 + i } })));
  const receipt = await wire.tool('rp_commit_turn', { turn_token, prose: '账目无误。' });
  assert.equal(receipt.error, false, receipt.text);
  await wire.stop();
  const { wire: again } = await serve(data, home);
  const page = await again.app('page.boot', { story });
  assert.deepEqual([page.globals.key0, page.globals.key1], [42, 43]);
  assert.deepEqual(page.state, { alias: 'B', balance: 3, fresh: 1 });
});
