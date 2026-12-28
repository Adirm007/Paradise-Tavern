import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { ParadiseEngine } from '../src/core/engine';
import { getTurnOp, readRevision } from '../src/core/evolution';
import { Perspective } from '../src/core/perspective';
import type { EvolveResult, MechanismDefinition } from '../src/shared/evolution';
import { buildFrom, engineWith, newStory, tempDir } from './kit';
import { opened, serve } from './serve';
import type { Wire } from './wire';

// The source has only a stock count, a cash balance and an immutable tag.
async function blank() {
  const file = path.join(tempDir('stock'), 'card.json');
  writeFileSync(file, JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: {
    name: '河岸', description: '库里剩两匹布。', first_mes: '库门开了。\n<state>\n$range=[0,2] 余布: 2\n现金: 7\n$ro 编号: "A1"\n</state>',
  } }));
  return buildFrom([file], 'stock');
}

const agreement: MechanismDefinition = {
  id: 'loan', title: '借布登记', initial: { 待还: 0, 收件人: '甲', 告罄次数: 0 },
  mappings: [{ from: ['可借'], to: ['余布'] }],
  actions: [{
    id: 'lend', title: '借出',
    parameters: { type: 'object', required: ['n'], properties: { n: { type: 'integer', minimum: 1 } } },
    requires: [{ test: 'state.可借 >= params.n', message: '库存不足' }],
    set: { 可借: 'state.可借 - params.n', 待还: 'state.待还 + params.n' },
  }],
  rules: [{ kind: 'trigger', title: '最后一匹', when: 'before.余布 > 0 && prepared.余布 > 0 && state.余布 === 0',
    set: { 告罄次数: 'state.告罄次数 + 1' } }],
  beliefs: [{ character: '甲', kind: 'fact', text: '收件人登记在甲名下' }],
  views: [{ id: 'ledger', title: '借用簿', paths: ['余布', '待还'], actions: ['lend'] }],
  cases: [
    { id: 'partial', action: 'lend', params: { n: 1 }, expected: { 余布: 1, 可借: 1, 待还: 1, 告罄次数: 0 } },
    { id: 'last', action: 'lend', params: { n: 2 }, variant: { n: 1 }, expected: { 余布: 0, 可借: 0, 待还: 2, 告罄次数: 1 },
      changed: ['告罄次数'], unchanged: ['现金'] },
  ],
};
const transfer: MechanismDefinition = {
  id: 'loan', initial: { 已抵: 0 },
  actions: [
    { id: 'offset', title: '抵一匹', requires: [{ test: 'state.待还 > 0 && state.已抵 === 0 && state.现金 >= 3', message: '不能重复抵扣' }],
      set: { 待还: 'state.待还 - 1', 现金: 'state.现金 - 3', 已抵: '1' } },
    { id: 'transfer', title: '改收件人', set: { 收件人: '"乙"' } },
  ],
  beliefs: [{ character: '乙', kind: 'hearsay', text: '收件人已改为乙' }],
  cases: [{ id: 'transfer-only', action: 'transfer', changed: ['收件人'], unchanged: ['余布', '现金', '待还', '告罄次数'] }],
};

async function call(wire: Wire, name: string, args: Record<string, unknown>) {
  const reply = await wire.tool(name, args);
  assert.equal(reply.error, false, reply.text);
  return reply.text;
}

test('第一幕临时约定、跨阈值、转让、重启、两条线分别恢复规则与认知', async () => {
  const { dir, gate } = await blank();
  assert.ok(gate.ok, JSON.stringify(gate.problems));
  const { wire, data } = await serve();
  const { story } = await opened(wire, dir);
  assert.ok((await wire.app('liveEvolution.set', { story, value: 'on' })).effective);
  const sync = async () => (await wire.app('sync', { story })).story!;
  const origin = await sync();
  assert.deepEqual(origin.card!.actions, []);
  assert.equal(origin.state.余布, 2);
  const { token } = await wire.app('act', { story, action: '这两匹先借出去。' });
  const begin = async (turn_token: string) => {
    const packet = await call(wire, 'rp_begin_turn', { turn_token });
    return /ctx (c\d+-[0-9a-f]{4})/.exec(packet)![1]!;
  };
  const evolve = async (args: Record<string, unknown>): Promise<EvolveResult> =>
    JSON.parse(await call(wire, 'rp_evolve', { turn_token: token, ...args }));
  await begin(token);
  const trial = await evolve({ op_id: 'preview', definition: agreement, dry_run: true });
  assert.ok(trial.ok, JSON.stringify(trial.errors));
  assert.deepEqual(trial.report!.cases!.slice(1).map(c => c.result?.status), ['equal', 'equal']);
  assert.ok(trial.report!.fired!.includes('最后一匹'));
  assert.deepEqual((await sync()).state, origin.state);
  assert.deepEqual((await sync()).card!.actions, []);

  const live = await evolve({ op_id: 'install', parent_revision: trial.revisionId });
  assert.ok(live.ok && live.revisionId, JSON.stringify(live.errors));
  assert.deepEqual(live.actions![0]!.parameters, agreement.actions![0]!.parameters);
  assert.equal(live.views![0]!.id, 'ledger');
  assert.deepEqual(await evolve({ op_id: 'install', parent_revision: trial.revisionId }), live);
  assert.deepEqual((await sync()).effective!.revisions, [live.revisionId]);

  const lend = (op_id: string) => call(wire, 'rp_check', { turn_token: token, action: 'lend', params: { n: 1 }, op_id });
  const once = await lend('first');
  assert.match(once, /借出：成立/);
  assert.equal(await lend('first'), once);
  assert.equal((await sync()).state.余布, 1);
  const dice = { turn_token: token, op_id: 'draw', dice: '3d20' };
  const roll = await call(wire, 'rp_check', dice);
  const relay = await wire.app('relay', { story });
  assert.match(await call(wire, 'rp_resume', relay), new RegExp(token));
  const ctx = await begin(token);
  assert.equal(await call(wire, 'rp_check', dice), roll);
  assert.equal(await lend('first'), once);
  assert.equal((await sync()).state.待还, 1);
  await lend('second');
  const working = (await sync()).state;
  assert.deepEqual([working.余布, working.可借, working.待还, working.现金], [0, 0, 2, 7]);
  const bad = await wire.tool('rp_commit_turn', { turn_token: token, ctx, state: '编号 = "B2"', prose: '两匹布借出，尚未收回。',
    memory: ['事件：两匹布借出', '线索：下月归还余数'] });
  assert.ok(bad.error);
  assert.match(bad.text, /编号.*只读/);
  assert.equal((await sync()).head, origin.head);
  assert.deepEqual((await wire.app('turn', { story, id: origin.head })).state, origin.state);
  assert.equal((await wire.app('memory', { story })).items.some(m => m.text.includes('两匹布借出')), false);
  const fix = { turn_token: token, ctx, state: '' };
  const committed = await call(wire, 'rp_commit_turn', fix);
  assert.equal(await call(wire, 'rp_commit_turn', fix), committed);
  assert.equal(await lend('first'), once);
  const first = await sync();
  assert.equal(first.depth, 2);
  assert.equal(first.state.告罄次数, 1);
  assert.equal((await wire.app('turn', { story, id: first.head })).prose, '两匹布借出，尚未收回。');
  assert.ok((await wire.app('memory', { story })).items.some(m => m.text.includes('两匹布借出')));

  const turn_token = (await wire.app('act', { story, action: '抵一匹，余数今后请交给乙。' })).token;
  const next = await begin(turn_token);
  const file = path.join(tempDir('transfer'), 'transfer.json');
  writeFileSync(file, JSON.stringify(transfer));
  const extension = await evolve({ turn_token, op_id: 'extension', parent_revision: live.revisionId, file });
  assert.ok(extension.ok && extension.revisionId, JSON.stringify(extension.errors));
  const pay = { turn_token, op_id: 'payment', action: 'offset' };
  const paid = await call(wire, 'rp_check', pay);
  assert.match(paid, /抵一匹：成立/);
  assert.equal(await call(wire, 'rp_check', pay), paid);
  await call(wire, 'rp_check', { turn_token, op_id: 'change', action: 'transfer' });
  assert.match(await call(wire, 'rp_check', { ...pay, op_id: 'another-payment' }), /不成立.*重复抵扣/);
  await call(wire, 'rp_commit_turn', { turn_token, ctx: next, prose: '乙签了字。' });
  const second = await sync();
  assert.deepEqual(second.state, { ...first.state, 已抵: 1, 待还: 1, 现金: 4, 收件人: '乙' });
  await wire.stop();

  const engine = new ParadiseEngine(data);
  try {
    const reopened = engine.story(story);
    const actions = () => engine.packOf(reopened).pack!.actions.map(a => a.id);
    const knowledge = () => new Perspective(reopened, reopened.head, '乙').beliefs().map(b => b.text);
    const promise = () => reopened.memory.items(reopened.head).filter(m => m.kind === 'quest').map(m => m.text);
    assert.equal(readRevision(reopened, extension.revisionId).parentRevision, live.revisionId);
    assert.equal(getTurnOp(reopened, token, 'draw')!.random.length, 3);
    assert.equal((await engine.check({ token, opId: 'draw', dice: '3d20' })).text, roll);
    assert.equal(getTurnOp(reopened, token, 'first')!.bornTurn, first.head);
    assert.deepEqual(actions(), ['lend', 'offset', 'transfer']);
    assert.deepEqual(promise(), ['下月归还余数']);
    assert.deepEqual(knowledge(), ['收件人已改为乙']);
    const later = engine.stage(reopened, { action: '查对上次已抵的凭证。' });
    const packet = await engine.begin(later);
    const duplicate = await engine.check({ token: later.token, action: 'offset', opId: 'after-restart' });
    assert.equal(duplicate.record.ok, false);
    assert.match(duplicate.text, /不能重复抵扣/);
    await engine.commit({ token: later.token, ctx: packet.ctx, prose: '凭证还在。' });
    const business = reopened.head;
    assert.deepEqual(reopened.state(business), second.state);
    engine.switchBranch(reopened, first.head);
    assert.deepEqual(actions(), ['lend']);
    assert.deepEqual(knowledge(), []);
    engine.switchBranch(reopened, origin.head);
    assert.deepEqual(actions(), []);
    assert.deepEqual(promise(), []);
    assert.deepEqual(reopened.state(origin.head), origin.state);
    assert.deepEqual(new Perspective(reopened, origin.head, '甲').beliefs(), []);
    await assert.rejects(engine.check({ story, action: 'lend', params: { n: 1 } }), /没有预设动作/);
    const alternate = engine.stage(reopened, { action: '关门。' });
    await engine.begin(alternate);
    await engine.commit({ token: alternate.token, prose: '库门锁上了。' });
    assert.deepEqual(actions(), []);
    assert.equal(reopened.state(reopened.head).余布, 2);
    engine.switchBranch(reopened, business);
    assert.deepEqual(reopened.state(reopened.head), second.state);
    assert.deepEqual(actions(), ['lend', 'offset', 'transfer']);
    assert.deepEqual(promise(), ['下月归还余数']);
    assert.deepEqual(knowledge(), ['收件人已改为乙']);
    assert.equal((await engine.check({ story, action: 'lend', params: { n: 1 } })).record.ok, false);
  } finally { engine.close(); }
});

test('分片乱序、重发、后台交付及同幕即时调用', async () => {
  const { wire } = await serve();
  const { story } = await opened(wire, (await blank()).dir);
  assert.ok((await wire.app('liveEvolution.set', { story, value: 'on' })).effective);
  const turn_token = (await wire.app('act', { story, action: '登记。' })).token;
  await call(wire, 'rp_begin_turn', { turn_token });
  const raw = JSON.stringify(agreement);
  const send = async (index: number, data: string) => JSON.parse(await call(wire, 'rp_evolve',
    { turn_token, part: { id: 'pieces', total: 3, data, index, final: index === 2 } }));
  assert.equal((await send(2, raw.slice(99))).received, 1);
  assert.equal((await send(2, raw.slice(99))).received, 1);
  assert.match((await send(2, 'bad')).errors[0].message, /冲突/);
  assert.equal((await send(0, raw.slice(0, 33))).received, 2);
  const assembled = await send(1, raw.slice(33, 99));
  assert.ok(assembled.ok && assembled.revisionId, JSON.stringify(assembled.errors));
  const { task } = JSON.parse(await call(wire, 'rp_evolve', { turn_token, op_id: 'later', background: true,
    parent_revision: assembled.revisionId, definition: transfer }));
  assert.ok(Number.isInteger(task));
  let result;
  do { result = JSON.parse(await call(wire, 'rp_task', { story, id: task, op: 'status' })); }
  while (['open', 'working'].includes(result.status));
  assert.equal(result.status, 'done', JSON.stringify(result));
  assert.equal(JSON.parse(result.result).mechanismId, 'loan');
  assert.match(await call(wire, 'rp_check', { turn_token, op_id: 'now', action: 'transfer' }), /改收件人：成立/);
  assert.equal((await wire.app('page.boot', { story })).state.收件人, '乙');
});

test('试算记录外部请求而不投递，失败保留现场，取消后仅重跑未完成用例', async () => {
  const engine = await engineWith();
  engine.packs.install((await blank()).dir);
  const story = await newStory(engine, 'stock');
  assert.ok(engine.setLiveEvolution({ story: story.id, value: 'on' }).effective);
  const { token: turnToken } = engine.stage(story, { action: '试算。' });
  await engine.begin({ token: turnToken });
  const before = story.state(story.head);
  const effects = await engine.evolve({ turnToken, dryRun: true, definition: {
    id: 'notify', scripts: [{ id: 'send', phases: ['commit'], code:
      "await createChatMessages([{role:'assistant',message:'送出回执'}]); await generateRaw({user_input:'回执'});" }],
  } });
  assert.ok(effects.ok, JSON.stringify(effects.errors));
  assert.match(JSON.stringify(effects.report!.effects), /generation/);
  assert.match(JSON.stringify(effects.report!.effects), /message|createChatMessages/);
  assert.deepEqual(story.db.all('SELECT id FROM tasks'), []);
  assert.equal(story.history(story.head).length, 1);
  const failed = await engine.evolve({ turnToken, definition: agreement,
    cases: [{ id: 'bad', action: 'lend', params: { n: 2 }, expected: { 现金: 9 } }] });
  assert.equal(failed.ok, false);
  assert.match(failed.errors![0]!.where!, /bad/);
  assert.equal(JSON.parse(failed.resume!).next, 3);
  assert.equal(readRevision(story, failed.revisionId!).status, 'failed');
  const controller = new AbortController();
  const interrupted = await engine.evolve({ turnToken, definition: agreement }, {
    signal: controller.signal, onProgress: p => { if (p.phase === 'dryRun' && p.detail === 'last') controller.abort(); },
  });
  assert.ok(interrupted.report?.cancelled);
  assert.equal(JSON.parse(interrupted.resume!).next, 2);
  assert.deepEqual(story.waiting()!.draft.tree, before);
  const run: string[] = [];
  const resumed = await engine.evolve({ turnToken, parentRevision: interrupted.revisionId }, {
    onProgress: p => { if (p.phase === 'dryRun') run.push(p.detail!); },
  });
  assert.ok(resumed.ok, JSON.stringify(resumed.errors));
  assert.deepEqual(run, ['last']);
  assert.deepEqual(resumed.report!.cases!.map(c => c.id), ['turn', 'partial', 'last']);
  await engine.check({ turnToken, action: 'lend', params: { n: 2 } });
  const head = story.head;
  await assert.rejects(engine.commit({ token: turnToken, prose: '已登记。', state: '编号 = "B"' }), /只读/);
  const draft = story.waiting()!.draft;
  assert.equal(draft.submission.prose, '已登记。');
  assert.match(draft.partial.rejected[0].reason, /只读/);
  assert.equal(draft.tree.余布, 0);
  assert.equal(story.head, head);
  assert.deepEqual(story.db.all('SELECT * FROM revision_activations'), []);
  const replacement = engine.stage(story, { action: '换一种办法。' });
  assert.equal(story.staged(turnToken)!.status, 'replaced');
  await assert.rejects(engine.commit({ token: turnToken }), /撤回|换掉/);
  assert.deepEqual(story.waiting()!.draft.revisions, [resumed.revisionId]);
  await engine.begin(replacement);
  assert.equal(story.waiting()!.draft.tree.余布, 2);
  engine.abort(story, replacement.token);
  assert.deepEqual(engine.packOf(story).pack!.actions, []);
  assert.equal(readRevision(story, resumed.revisionId!).artifact.actions[0]!.id, 'lend');
  assert.deepEqual(story.state(head), before);
});

test('默认关闭在读文件、收分片、试算和创建任务前拒绝，原故事仍可行动和重启', async () => {
  const { wire, data } = await serve();
  const { story } = await opened(wire, (await blank()).dir);
  const { token: turn_token } = await wire.app('act', { story, action: '先口头约定，不动库里的布。' });
  const packet = await call(wire, 'rp_begin_turn', { turn_token });
  const initial = await wire.app('sync', { story });
  const off = { global: false, story: 'inherit', source: 'global', effective: false };
  assert.deepEqual(initial.library!.liveEvolution, off);
  assert.deepEqual(initial.story!.liveEvolution, off);
  assert.deepEqual(JSON.parse(packet.split('\n').find(line => line.includes('"liveEvolution":'))!).liveEvolution, off);
  for (const [op_id, input] of Object.entries({
    preview: { dry_run: true, definition: agreement }, bind: { definition: agreement },
    file: { file: path.join(data, '不存在.json') }, async: { background: true, definition: agreement },
    piece: { part: { id: 'piece', index: 0, data: '{', total: 2 } },
  })) {
    const response = JSON.parse(await call(wire, 'rp_evolve', { turn_token, op_id, ...input }));
    assert.equal(response.ok, false);
    assert.equal(response.errors[0].code, 'paused');
    assert.match(response.errors[0].message, /暂停/);
    assert.deepEqual(response.liveEvolution, off);
    assert.equal(response.resume, op_id);
    assert.equal(response.task, undefined);
    const after = (await wire.app('sync', { story })).story!;
    for (const key of ['rev', 'tasks', 'revisions', 'effective', 'usage', 'state'] as const)
      assert.deepEqual(after[key], initial.story![key], op_id + '/' + key);
  }
  await call(wire, 'rp_commit_turn', { turn_token, prose: '事情记在心里。', memory: ['事件：口头约定'] });
  await wire.stop();
  const engine = new ParadiseEngine(data);
  try {
    const saved = engine.story(story);
    assert.deepEqual(saved.db.all('SELECT * FROM revision_activations'), []);
    assert.deepEqual(saved.db.all("SELECT * FROM tasks WHERE phase='evolve'"), []);
    assert.equal(saved.state(saved.head).余布, 2);
    assert.deepEqual(engine.packOf(saved).pack!.actions, []);
    assert.ok(saved.memory.items(saved.head).some(item => item.text.includes('口头约定')));
  } finally { await engine.shutdown(); }
});

test('同幕借完立即转让，试算和正式结算只触发一次旧阈值，关闭后可重取回执', async () => {
  const engine = await engineWith();
  engine.packs.install((await blank()).dir);
  const story = await newStory(engine, 'stock');
  const set = (global: boolean) => engine.setLiveEvolution({ global });
  const { token } = engine.stage(story, { action: '借完后立即改收件人。' });
  const begin = async (effective: boolean) => {
    const packet = await engine.begin({ token });
    assert.ok(packet.text.includes('"effective":' + effective));
    const stamp = story.waiting()!.draft.packetStamp;
    assert.ok(stamp);
    return stamp;
  };
  const off = await begin(false);
  set(true);
  const on = await begin(true);
  assert.notEqual(on, off);
  const request = { turnToken: token, definition: agreement, opId: 'one' };
  const first = await engine.evolve(request);
  assert.ok(first.ok, JSON.stringify(first.errors));
  await engine.check({ token, action: 'lend', params: { n: 2 }, opId: 'borrow' });
  const revise = { turnToken: token, parentRevision: first.revisionId, definition: transfer, opId: 'two' };
  const second = await engine.evolve(revise);
  assert.ok(second.ok, JSON.stringify(second.errors));
  assert.equal(second.report!.cases!.find(c => c.id === 'transfer-only')!.result!.status, 'equal');
  assert.equal(story.waiting()!.draft.tree.待还, 2);
  const prior = await begin(true);
  set(false);
  assert.notEqual(await begin(false), prior);
  assert.deepEqual(await engine.evolve(revise), second);
  assert.equal((await engine.evolve({ ...revise, opId: 'new' })).errors![0]!.code, 'paused');
  assert.ok((await engine.check({ token, action: 'transfer', opId: 'give' })).record.ok);
  await engine.commit({ token, prose: '乙收下了两匹。' });
  const s = story.state(story.head);
  assert.deepEqual([s.待还, s.余布, s.收件人, s.告罄次数, s.现金], [2, 0, '乙', 1, 7]);
  assert.deepEqual(engine.packOf(story).pack!.actions.map(a => a.id), ['lend', 'offset', 'transfer']);
});

test('同幕接入映射按幕初、准备后、当前三份状态取值，不追改历史', async () => {
  const file = path.join(tempDir('snap'), 'origin.json');
  writeFileSync(file, JSON.stringify({ name: '刻面', first_mes: '查看刻面' }));
  const engine = await engineWith();
  engine.packs.install((await buildFrom([file], 'snap', { spec: 'paradise-overlay/v1', mechanisms: [{
    id: 'origin', initial: { x: 1 }, rules: [{ kind: 'trigger', title: '翻面', phase: 'prepare', set: { x: '2' } }],
    actions: [{ id: 'advance', title: '转动', set: { x: '3' } }],
  }] })).dir);
  const story = await newStory(engine, 'snap');
  engine.setLiveEvolution({ story: story.id, value: 'on' });
  const old = story.head;
  const { token } = engine.stage(story, { action: '查三面。' });
  await engine.begin({ token });
  assert.equal(story.waiting()!.draft.tree.x, 2);
  await engine.check({ token, action: 'advance', opId: 'move' });
  const result = await engine.evolve({ turnToken: token, definition: {
    id: 'reader', initial: { code: 0 }, mappings: [{ from: ['via'], to: ['x'] }],
    actions: [{ id: 'read', title: '抄录', set: { code: '100 * before.via + 10 * prepared.via + state.via' } }],
    cases: [{ id: 'three', action: 'read', expected: { code: 123 } }],
  } });
  assert.ok(result.ok, JSON.stringify(result.errors));
  assert.equal((result.report!.cases!.find(c => c.id === 'three')!.result!.actual as { code: number }).code, 123);
  await engine.check({ token, action: 'read', opId: 'read' });
  assert.equal(story.waiting()!.draft.tree.code, 123);
  await engine.commit({ token, prose: '按顺序抄下三面。' });
  assert.equal(story.state(story.head).code, 123);
  assert.equal(story.state(old).x, 1);
  assert.equal(story.state(old).via, undefined);
  assert.equal(story.state(old).code, undefined);
});

test('中途关停保存试算游标和用量，后台暂停后只在原档原令牌续办，撤回不复活', async () => {
  const engine = await engineWith();
  engine.packs.install((await blank()).dir);
  const story = await newStory(engine, 'stock');
  const other = await newStory(engine, 'stock');
  const toggle = (global: boolean) => engine.setLiveEvolution({ global });
  toggle(true);
  engine.setLiveEvolution({ story: other.id, value: 'off' });
  const { token } = engine.stage(story, { action: '备忘。' });
  await engine.begin({ token });
  const request = { turnToken: token, opId: 'pause', definition: agreement };
  const pause = await engine.evolve(request, { onProgress(p) {
    if (p.phase === 'dryRun' && p.detail === 'last') toggle(false);
  } });
  assert.equal(pause.errors![0]!.code, 'paused');
  assert.ok(pause.revisionId);
  assert.equal(readRevision(story, pause.revisionId).status, 'paused');
  assert.equal(JSON.parse(pause.resume!).next, 2);
  const measured = engine.library.usage(story.id).filter(u => u.opId === request.opId);
  assert.equal(measured.length, 1);
  assert.equal(measured[0]!.category, 'live_evolution');
  assert.equal(story.waiting()!.draft.tree.待还, undefined);
  engine.activate(other.id);
  toggle(true);
  const steps: string[] = [];
  const resumed = await engine.evolve(request, { onProgress(p) { if (p.phase === 'dryRun') steps.push(p.detail!); } });
  assert.ok(resumed.ok, JSON.stringify(resumed.errors));
  assert.equal(resumed.revisionId, pause.revisionId);
  assert.deepEqual(steps, ['last']);
  assert.deepEqual(await engine.evolve(request), resumed);
  const records = engine.library.usage(story.id).filter(u => u.opId === request.opId);
  assert.equal(records.length, 2);
  assert.ok(records.some(r => r.requestId === measured[0]!.requestId));
  const regular = engine.delegate(story, { title: '查旧簿' });
  const later = { ...request, opId: 'pending', definition: transfer, background: true };
  // Queue the job and flip the policy in the same event loop turn, before the compiler can return.
  const queued = engine.evolve(later);
  toggle(false);
  const id = (await queued).task!;
  assert.ok(id);
  assert.equal(engine.taskAt(story, id).status, 'paused');
  await assert.rejects(engine.task(id, undefined, undefined, { story: story.id, op: 'resume' }), /扩展已暂停/);
  const lateAnswer = await engine.task(id, JSON.stringify(resumed), undefined, { story: story.id, op: 'answer' });
  assert.equal(JSON.parse(lateAnswer.text).status, 'paused');
  assert.equal(engine.taskAt(story, id).result, undefined);
  assert.equal(engine.taskAt(story, regular.id).status, 'open');
  assert.equal((await engine.evolve(later)).errors![0]!.code, 'paused');
  assert.deepEqual(story.waiting()!.draft.revisions, [resumed.revisionId]);
  const root = engine.dataDir;
  const savedId = story.id, otherId = other.id;
  await engine.shutdown();
  const restarted = new ParadiseEngine(root);
  try {
    const restored = restarted.story(savedId);
    assert.equal(restarted.taskAt(restored, id).status, 'paused');
    assert.deepEqual(restored.waiting()!.draft.revisions, [resumed.revisionId]);
    restarted.setLiveEvolution({ story: restored.id, value: 'on' });
    const status = () => restarted.taskAt(restored, id);
    while (['open', 'working'].includes(status().status)) await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(status().status, 'done', JSON.stringify(status().progress));
    assert.ok((await restarted.check({ token, opId: 'move', action: 'transfer' })).record.ok);
    assert.equal(restored.waiting()!.draft.tree.收件人, '乙');
    assert.deepEqual(restarted.packOf(restarted.story(otherId)).pack!.actions, []);
    const late = restarted.evolve({ ...later, opId: 'late', definition: { id: 'ghost', initial: { 迟到: 1 } } });
    restarted.setLiveEvolution({ story: restored.id, value: 'off' });
    const abandoned = (await late).task!;
    assert.equal(restarted.taskAt(restored, abandoned).status, 'paused');
    restarted.abort(restored, token);
    restarted.setLiveEvolution({ story: restored.id, value: 'on' });
    const fresh = restarted.stage(restored, { action: '改写。' });
    await restarted.begin(fresh);
    assert.notEqual(restarted.taskAt(restored, abandoned).status, 'done');
    assert.equal(restored.waiting()!.draft.tree.迟到, undefined);
    assert.deepEqual(restarted.packOf(restored).pack!.actions, []);
    assert.ok(restarted.library.usage(restored.id).some(r => r.requestId === measured[0]!.requestId));
  } finally { await restarted.shutdown(); }
});

test('stdio 本局扩展从空屋到抵宿、提前离开和转让余工，关停、换线与异库恢复不改已履约部分', async () => {
  const file = path.join(tempDir('roof'), 'roof.json');
  writeFileSync(file, JSON.stringify({ name: '空屋', first_mes: '屋里没有人。\n<state>\n现金: 0\n</state>' }));
  const { wire, data, home } = await serve();
  const { story, pack } = await opened(wire, (await buildFrom([file], 'roof')).dir);
  const sync = async (client = wire, id = story) => (await client.app('sync', { story: id })).story!;
  const origin = await sync();
  assert.equal(origin.liveEvolution!.effective, false);
  assert.deepEqual(origin.card!.actions, []);
  assert.equal(origin.state.现金, 0);
  const sibling = await wire.app('story.create', { packId: pack, user: '另线' });
  await wire.app('story.open', { id: story });
  const before = await wire.app('sync', { story });
  await wire.app('liveEvolution.set', { global: true });
  const enabled = await wire.app('sync', { story, storyStamp: before.storyStamp, libraryStamp: before.libraryStamp });
  assert.notEqual(enabled.libraryStamp, before.libraryStamp);
  assert.notEqual(enabled.storyStamp, before.storyStamp);
  assert.equal(enabled.story!.liveEvolution!.effective, true);
  await wire.app('liveEvolution.set', { story: sibling.id, value: 'off' });
  const begin = async (action: string) => {
    const { token: turn_token } = await wire.app('act', { story, action });
    const packet = await call(wire, 'rp_begin_turn', { turn_token });
    assert.ok(packet.includes(action));
    return { turn_token, ctx: /ctx (c\d+-[0-9a-f]+)/.exec(packet)![1]! };
  };
  const install = async (turn: { turn_token: string }, definition: MechanismDefinition) => {
    const request = { turn_token: turn.turn_token, definition, op_id: 'build-' + definition.id };
    const reply = JSON.parse(await call(wire, 'rp_evolve', request));
    assert.ok(reply.ok && reply.revisionId, JSON.stringify(reply.errors));
    assert.deepEqual(JSON.parse(await call(wire, 'rp_evolve', request)), reply);
    assert.ok((await sync()).effective!.revisions.includes(reply.revisionId));
  };
  const check = async (turn: { turn_token: string }, action: string, n?: number) => {
    const input = { turn_token: turn.turn_token, op_id: 'do-' + action, action, params: { n } };
    const result = await call(wire, 'rp_check', input);
    assert.match(result, /：成立/);
    assert.equal(await call(wire, 'rp_check', input), result);
    assert.equal((await sync()).state.现金, 0);
  };
  const a = await begin('把旧屋改成能留宿的旅店。');
  await install(a, { id: 'rooms', initial: { 床位: 0 }, actions: [
    { id: 'convert', title: '改建', requires: [{ test: 'state.床位 === 0', message: '已改建' }], set: { 床位: '1' } },
  ], cases: [{ id: 'ready', action: 'convert', expected: { 床位: 1, 现金: 0 } }] });
  await check(a, 'convert');
  await call(wire, 'rp_commit_turn', { ...a, prose: '一张床铺好了。' });
  const rooms = await sync();
  assert.equal(rooms.state.床位, 1);
  const b = await begin('阿青没有现金，用八小时工抵住宿，今天先做三小时。');
  await install(b, { id: 'labor', initial: { 约定: 0, 已做: 0, 欠工: 0, 在住: false },
    actions: [
      { id: 'barter', title: '抵宿', requires: [{ test: 'state.床位 > 0 && state.约定 === 0', message: '不能重复入住' }],
        set: { 约定: 'params.n', 欠工: 'params.n', 在住: 'true', 床位: 'state.床位 - 1' } },
      { id: 'work', title: '记工', requires: [{ test: 'params.n > 0 && state.欠工 >= params.n', message: '超过余工' }],
        set: { 已做: 'state.已做 + params.n', 欠工: 'state.欠工 - params.n' } },
    ], views: [{ id: 'work-log', title: '工簿', paths: ['已做', '欠工'], actions: ['work'] }],
    beliefs: [{ character: '阿青', kind: 'fact', text: '青签八时' }],
  });
  await check(b, 'barter', 8);
  await check(b, 'work', 3);
  await call(wire, 'rp_commit_turn', { ...b, prose: '双方各收一联。', memory: ['秘密（知情 阿青）：青签八时'] });
  const c = await begin('阿青提前离开，结清做过的三小时，余下的工先欠着。');
  await install(c, { id: 'depart', actions: [{ id: 'leave', title: '提前退房',
    requires: [{ test: 'state.在住', message: '已经离开' }],
    set: { 在住: 'false', 床位: 'state.床位 + 1', 欠工: 'state.约定 - state.已做' } }],
    cases: [{ id: 'balance', action: 'leave', expected: { 已做: 3, 欠工: 5, 床位: 1, 现金: 0 } }] });
  await check(c, 'leave');
  await call(wire, 'rp_commit_turn', { ...c, prose: '床位重新空出来。' });
  const departed = await sync();
  assert.deepEqual([departed.state.在住, departed.state.床位, departed.state.已做, departed.state.欠工], [false, 1, 3, 5]);
  const d = await begin('只把未履约部分中的两小时转给乙，已做的照旧。');
  await install(d, { id: 'assign', initial: { 乙欠: 0 }, actions: [{ id: 'assign', title: '转余工',
    requires: [{ test: '!state.在住 && params.n > 0 && params.n <= state.欠工', message: '只能转余工' }],
    set: { 乙欠: 'state.乙欠 + params.n', 欠工: 'state.欠工 - params.n' } }],
    cases: [{ id: 'split', action: 'assign', params: { n: 2 }, variant: { n: 1 }, expected: { 乙欠: 2, 欠工: 3 },
      changed: ['乙欠', '欠工'], unchanged: ['已做', '床位', '现金'] }] });
  assert.match(await call(wire, 'rp_check', { turn_token: d.turn_token, op_id: 'all', action: 'assign', params: { n: 8 } }), /不成立.*只能转余工/);
  await wire.app('liveEvolution.set', { global: false });
  await check(d, 'assign', 2);
  await call(wire, 'rp_commit_turn', { ...d, prose: '各自收好新凭据。' });
  const final = await sync();
  assert.deepEqual([final.state.现金, final.state.已做, final.state.欠工, final.state.乙欠], [0, 3, 3, 2]);
  for (const perspective of ['阿青', '旁人']) {
    const { id } = JSON.parse(await call(wire, 'rp_task', { story, op: 'create', perspective, title: '核对凭据' }));
    const brief = await call(wire, 'rp_task', { story, id });
    const recall = await call(wire, 'rp_recall', { story, task: id, perspective: '阿青', query: '青签八时' });
    for (const text of [brief, recall]) assert.equal(text.includes('青签八时'), perspective === '阿青');
  }
  assert.deepEqual((await sync(wire, sibling.id)).card!.actions, []);
  await wire.stop();
  const { wire: again } = await serve(data, home);
  assert.deepEqual((await sync(again)).state, final.state);
  const backup = await again.app('story.backup', { story });
  assert.match(backup.file, /\.ptbackup$/);
  const { wire: isolated } = await serve();
  const copy = (await isolated.app('story.restore', { file: backup.file })).id;
  const read = () => sync(isolated, copy);
  assert.deepEqual((await read()).effective!.revisions, final.effective!.revisions);
  assert.equal((await read()).liveEvolution!.effective, false);
  await isolated.app('branch', { story: copy, id: rooms.head });
  assert.deepEqual((await read()).card!.actions.map(a => a.id), ['convert']);
  assert.equal((await read()).state.已做, undefined);
  await isolated.app('branch', { story: copy, id: departed.head });
  assert.deepEqual((await read()).state, departed.state);
  await isolated.app('branch', { story: copy, id: final.head });
  assert.deepEqual((await read()).state, final.state);
  await isolated.app('story.open', { id: copy });
  assert.match(await call(isolated, 'rp_check', { op_id: 'after', action: 'work', params: { n: 1 } }), /记工：成立/);
  assert.equal((await read()).state.已做, 4);
  assert.deepEqual((await sync(again)).state, final.state);
});

test('整卡及增量都定位悬空引用，三轮匿名规则共存，跨机制同名操作不能夺取原归属', async () => {
  const engine = await engineWith();
  engine.packs.install((await blank()).dir);
  const story = await newStory(engine, 'stock');
  engine.setLiveEvolution({ story: story.id, value: 'on' });
  const file = path.join(tempDir('refs'), 'card.json');
  writeFileSync(file, JSON.stringify({ name: '试件', first_mes: '空' }));
  const bad: MechanismDefinition[] = [
    { id: 'late', schedules: [{ key: 'alarm', due: 4, action: 'gap' }] },
    { id: 'paper', views: [{ id: 'tab', title: '签页', actions: ['gap'] }] },
    { id: 'judge', tasks: [{ id: 'ask', title: '核算', note: '', phases: ['commit'], program: 'gap' }] },
  ];
  const names = ['丙', '甲', '乙'];
  for (const [i, invalid] of bad.entries()) {
    const { token } = engine.stage(story, { action: '又添一栏。' });
    await engine.begin({ token });
    const built = await buildFrom([file], invalid.id, { spec: 'paradise-overlay/v1', mechanisms: [invalid] });
    assert.ok(built.pack.pending.some(p => p.code === 'reference' || p.message.includes('gap')));
    const trial = await engine.evolve({ turnToken: token, opId: invalid.id, definition: invalid, dryRun: true });
    assert.equal(trial.ok, false);
    assert.ok(trial.errors!.some(p => p.code === 'reference' || p.message.includes('gap')));
    const key = names[i];
    const revision = await engine.evolve({ turnToken: token, opId: key, definition: {
      id: 'roll', initial: { [key]: 0 }, rules: [{ kind: 'trigger', title: key, phase: 'commit', set: { [key]: 'state.' + key + ' + 1' } }],
    } });
    assert.ok(revision.ok, JSON.stringify(revision.errors));
    await engine.commit({ token, prose: '又过一日。' });
  }
  const id = story.id;
  await engine.shutdown();
  const e = new ParadiseEngine(engine.dataDir);
  try {
    const current = e.story(id);
    assert.deepEqual(names.map(key => current.state(current.head)[key]), [3, 2, 1]);
    const { token } = e.stage(current, { action: '一笔只由一个人经手。' });
    await e.begin({ token });
    const put = (owner: string, target: string) => e.evolve({ turnToken: token, opId: owner, definition: {
      id: owner, actions: [{ id: 'issue', title: owner, set: { [target]: '10' } }],
    } });
    assert.ok((await put('one', '甲')).ok);
    const collision = await put('two', '乙');
    const actions = e.packOf(current, current.head, current.waiting()).pack!.actions;
    assert.ok(actions.some(a => a.mechanismId === 'one' && a.id === 'issue'));
    if (collision.ok) assert.ok(actions.some(a => a.mechanismId === 'two'));
    else assert.ok(collision.errors!.some(error => /issue|冲突|重名/.test(error.message)));
  } finally { await e.shutdown(); }
});
