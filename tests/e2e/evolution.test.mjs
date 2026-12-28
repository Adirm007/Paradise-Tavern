/** The same host bridge and Chrome driver as the rest of the panel suite. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { CARDS, Ground, PAGE } from './ground.mjs';
import { Stand } from './stand.mjs';

const words = (room, selector) => room.ui(`document.querySelector(${JSON.stringify(selector)})?.innerText || ''`);
const sync = room => room.ui('pt.desk.sync()');
const drawer = (room, text) => room.tap('.pt-marks button', { text });
const tool = async (room, name, input) => {
  const answer = await room.wire.tool(name, input);
  assert.equal(answer.error, false, answer.text);
  return answer.text;
};

test('装订台把可玩与理解分开，整组接续编译，手动中止确实到达作业', async t => {
  // An isolated copy of the bundled server. Only the marked input waits at a barrier so
  // even a fast compiler cannot finish before the user presses the cancel button.
  const root = mkdtempSync(path.join(os.tmpdir(), 'pt-intake-'));
  const server = path.join(root, 'server', 'index.mjs');
  const held = path.join(root, 'held.json');
  mkdirSync(path.dirname(server));
  mkdirSync(path.join(root, 'tools'));
  for (const name of ['index.mjs', 'program-runner.mjs']) {
    copyFileSync(new URL('../../dist/server/' + name, import.meta.url), path.join(root, 'server', name));
  }
  const cli = new URL('../../dist/tools/transpile.mjs', import.meta.url).href;
  writeFileSync(held, JSON.stringify({ name: '未完成', first_mes: '第一页' }));
  writeFileSync(path.join(root, 'tools', 'transpile.mjs'), `
    if (process.argv.includes(${JSON.stringify(held)})) {
      const gate = new MessageChannel();
      console.error('等待配套输入');
      await new Promise(resolve => { gate.port1.onmessage = resolve; });
    } else await import(${JSON.stringify(cli)});
  `);
  let room;
  t.after(async () => { try { await room?.close(); } finally { rmSync(root, { recursive: true, force: true }); } });
  room = await Ground.open('intake-evolution', { server });
  await room.tap('.pt-hero button', { text: '装订第一张卡' });
  const field = '.pt-intake input[placeholder*="本机路径"]';
  await room.write(field, held);
  await room.enterKey();
  await room.until(`document.querySelector('[data-compile="running"]')?.innerText.includes('等待配套输入')`, '编译器已启动');
  const previous = await room.ui('pt.desk.get().job.id');
  await room.tap('[data-compile="running"] button', { text: '中止' });
  await room.until(`document.querySelector('[data-compile="cancelled"]') && document.querySelector('[data-status="cancelled"]')`, '两条进度都已中止');
  assert.equal((await room.wire.app('job', { id: previous })).state, 'cancelled');

  const inputs = [CARDS.letters.file, path.join(path.dirname(CARDS.letters.file), 'preset.json')];
  await room.write(field, inputs[0]);
  await room.tap('.pt-intake summary', { text: '配套文件' });
  await room.write('.pt-intake textarea', inputs[1]);
  await room.tap(field);
  await room.enterKey();
  const ready = async old => {
    await room.until(`pt.desk.get().job?.id !== ${JSON.stringify(old)} &&
      document.querySelector('[data-compile="ready"]') && document.querySelector('.pt-review[data-status] progress')`, '技术编译通过，另有审读记录');
    const job = await room.ui('pt.desk.get().job');
    assert.deepEqual(job.handoff.inputs, inputs);
    assert.ok(job.pack && job.handoff.review);
    assert.ok(job.review.read < job.review.total);
    assert.notEqual(job.review.status, 'complete');
    assert.match(await words(room, '[data-compile]'), /已经可以游玩/);
    assert.match(await words(room, '.pt-review'), /已读[\s\S]*2 份输入/);
    return job;
  };
  const first = await ready(previous);
  await room.tap('.pt-review summary', { text: '装订交接' });
  for (const item of inputs) assert.ok((await words(room, '.pt-review')).includes(item));
  await room.tap('.pt-review button', { text: '接续编译' });
  const next = await ready(first.id);
  assert.equal(next.handoff.review, first.handoff.review);
  assert.equal(next.pack.id, first.pack.id);
  await room.tap('.pt-review button', { text: '继续深度审读' });
  assert.ok((await room.said(1)).includes('job:' + next.id));
  assert.equal((await room.wire.app('job', { id: next.id })).handoffState, 'waiting_writer');
  assert.deepEqual(room.complaints(), []);
});

const view = version => ({
  id: 'meter', title: '刻度簿', paths: ['刻度'], actions: ['mark'],
  html: `<h3>${version}</h3><input id="memo"><input id="ack">
    <output data-pt-path="刻度"></output>
    <div id="list" style="height:72px;overflow:auto"><div style="height:1200px">目录</div></div>
    <button id="run">记录</button>
    <script>document.getElementById('run').onclick = async () => {
      const receipt = await PT.check('mark', { n: 2 }, 'from-panel');
      document.getElementById('ack').value = receipt.result;
    };</script>`,
});
const frame = f => f.depth === 2 && f.url === 'about:srcdoc' && !f.name.startsWith('pt-page-');
const live = (room, code) => room.chrome.eval(code, frame);
const onView = (room, code, what) => room.chrome.until(code, frame, { what });

test('判定、动态页在途回执与换版换幕、卷宗、任务控制和独立恢复', async t => {
  const room = await Ground.open('revision', { cards: ['letters'], width: 1440 });
  t.after(() => room.close());
  const story = await room.story('letters', '甲');
  assert.ok((await room.wire.app('liveEvolution.set', { story, value: 'on' })).effective);
  await room.ui("pt.desk.setView('stage')");
  const begin = async action => {
    const { token } = await room.wire.app('act', { story, action });
    const packet = await tool(room, 'rp_begin_turn', { turn_token: token });
    return { turn_token: token, ctx: /ctx (c\d+-[0-9a-f]+)/.exec(packet)[1] };
  };
  const evolve = async (turn, definition, parent_revision) => {
    const result = JSON.parse(await tool(room, 'rp_evolve', { turn_token: turn.turn_token, definition, parent_revision }));
    assert.ok(result.ok && result.revisionId, JSON.stringify(result.errors));
    await sync(room);
    return result.revisionId;
  };
  const a = await begin('在门边画出刻度。');
  const revision = await evolve(a, {
    id: 'scale', title: '标记', initial: { 刻度: 0 }, views: [view('第一版')],
    actions: [{ id: 'mark', title: '刻一笔', parameters: { type: 'object', properties: { n: { type: 'integer' } } },
      set: { 刻度: 'state.刻度 + params.n' } }],
    cases: [{ id: 'one', action: 'mark', params: { n: 1 }, expected: { 刻度: 1 } }],
  });
  await drawer(room, '检定');
  const action = '[data-drawer="check"] [data-action="mark"]';
  await room.tap(action + ' > summary');
  await room.write(action + ' input', '3');
  await room.tap(action + ' button', { text: '执行' });
  await room.until(`document.querySelector('.pt-verdict')?.innerText.includes('刻一笔') && pt.desk.get().story.state.刻度 === 3`, '抽屉动作写入本幕草稿');
  await drawer(room, '检定');
  await room.tap('.pt-dynamic nav button', { text: '刻度簿' });
  await room.until(`document.querySelector('[data-view="meter"] [data-action="mark"]')`, '动态视图与抽屉共用动作');
  await onView(room, `window.PT?.current && document.querySelector('output').textContent === '3'`, '起始刻度');
  await live(room, `window.updates = []; addEventListener('pt:refresh', e =>
    updates.push([e.detail === PT.current, PT.current.fields.刻度, e.detail.revisionId]))`);
  await live(room, `document.querySelector('#memo').value = '还没提交'; document.querySelector('#list').scrollTop = 236`);

  // Delay only delivery of the real response. The server may already commit the next
  // scene while the iframe still owns an unresolved operation.
  const request = room.wire.request.bind(room.wire);
  const gate = Promise.withResolvers();
  const calls = [];
  room.wire.request = async (method, params) => {
    const answer = await request(method, params);
    if (params?.arguments?.op === 'check') {
      calls.push(params.arguments.args);
      await gate.promise;
    }
    return answer;
  };
  let updated;
  try {
    await live(room, `document.querySelector('#run').click()`);
    await room.stand.until(`(async () => { await pt.desk.sync(); return pt.desk.get().story.state.刻度 === 5; })()`, { what: '原动作已执行' });
    await onView(room, `document.querySelector('output').textContent === '5'`, '同版数据原地刷新');
    assert.deepEqual(await live(room, 'updates.at(-1)'), [true, 5, revision]);
    await tool(room, 'rp_commit_turn', { ...a, prose: '门边已有五道刻痕。' });
    const b = await begin('改用新簿。');
    updated = await evolve(b, { id: 'scale', views: [view('第二版')] }, revision);
    await onView(room, `PT.current?.revisionId === ${JSON.stringify(updated)}`, '换版绑定先到，仍由旧页面接收回执');
    assert.deepEqual(await live(room, 'updates.at(-1)'), [true, 5, updated]);
    assert.deepEqual(await live(room, `[document.querySelector('h3').textContent, document.querySelector('#memo').value,
      document.querySelector('#list').scrollTop, document.querySelector('#ack').value]`), ['第一版', '还没提交', 236, '']);
    assert.deepEqual(calls.map(c => [c.turnToken, c.opId, c.params]), [[a.turn_token, 'from-panel', { n: 2 }]]);
    gate.resolve();
    await onView(room, `document.querySelector('h3')?.textContent === '第二版' && document.querySelector('#list').scrollTop === 236`, '操作完成后换页并恢复位置');
    assert.equal(await live(room, `document.querySelector('#memo').value`), '还没提交');
    assert.equal(await live(room, `document.querySelector('#ack').value`), '成立');
    await tool(room, 'rp_commit_turn', { ...b, prose: '新簿抄好了。' });
  } finally { gate.resolve(); room.wire.request = request; }
  const { id } = JSON.parse(await tool(room, 'rp_task', { story, op: 'create', title: '清点刻痕' }));
  await sync(room);
  await room.tap('.pt-live button[title="收起玩法"]');
  await drawer(room, '卷宗');
  const rev = `[data-revision="${updated}"]`;
  await room.tap(rev + ' > summary');
  assert.match(await words(room, rev), /试算通过/);
  assert.ok((await words(room, rev)).includes(revision));
  assert.match(await words(room, '.pt-packet'), /本幕操作/);
  for (const category of ['normal_turn', 'live_evolution']) {
    assert.ok(await room.ui(`document.querySelector('[data-usage-category="${category}"] [data-service]') !== null`), category);
  }
  await room.tap('[data-capabilities] summary');
  await room.write('[data-capabilities] input', 'mark');
  await room.tap('[data-capabilities] button', { text: '查找' });
  await room.until(`document.querySelector('[data-capabilities] article')`, '查取已生效的本局能力');
  assert.match(await words(room, '[data-capabilities]'), /刻一笔/);
  assert.match(await words(room, '[data-capabilities]'), /rp_check/);
  const task = `[data-task="${id}"]`;
  for (const [button, expected] of [['中止任务', '接续任务'], ['接续任务', '中止任务']]) {
    await room.tap(task + ' button', { text: button });
    await room.until(`document.querySelector('${task}')?.innerText.includes('${expected}')`, expected);
  }

  await drawer(room, '故事');
  await room.tap('.pt-backup summary');
  await room.tap('.pt-backup button', { text: '创建完整备份' });
  await room.until(`document.querySelector('.pt-backup code')?.innerText.endsWith('.ptbackup')`, '完整备份回执');
  await room.write('.pt-backup input', '独立的刻度簿', { nth: 1 });
  await room.tap('.pt-backup button', { text: '恢复为副本' });
  await room.tap('.pt-backup button', { text: '打开副本' });
  await room.until(`pt.desk.get().story?.title === '独立的刻度簿'`, '打开独立副本');
  const copy = await room.ui('pt.desk.get().story');
  assert.notEqual(copy.id, story);
  assert.equal(copy.state.刻度, 5);
  assert.ok(copy.effective.revisions.includes(updated));
  await room.wire.app('page.append', { story: copy.id, by: '甲', text: '仅副本追加。' });
  const original = (await room.wire.app('sync', { story })).story;
  assert.equal(original.head, copy.head);
  assert.equal(original.state.刻度, 5);
  assert.notEqual((await room.wire.app('sync', { story: copy.id })).story.head, original.head);
  assert.deepEqual(room.complaints(), []);
});

test('设置页可选服务接通本机桩，回想同题三组与卷宗账单区分零和未返回', async t => {
  const calls = [];
  const http = createServer(async (req, res) => {
    let text = '';
    for await (const part of req) text += part;
    const data = JSON.parse(text);
    calls.push(data);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(req.url === '/embedding'
      ? { data: data.input.map((_, index) => ({ index, embedding: [1, 0] })), usage: { total_tokens: 19, cost: 0, currency: 'USD' } }
      : { results: data.documents.map((_, index) => ({ index, relevance_score: 1 / (index + 1) })), usage: { input_tokens: 8 } }));
  });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  t.after(() => new Promise(resolve => http.close(resolve)));
  const room = await Ground.open('recall', { cards: ['letters'], width: 1440 });
  t.after(() => room.close());
  const story = await room.story('letters', '甲');
  for (const text of ['事件：青石上画了刻度', '秘密（知情 乙）：刻度下有一块铜片']) {
    const receipt = await room.wire.app('memory.add', { story, text });
    assert.equal(receipt.stored, 1, JSON.stringify(receipt.notes));
  }
  await room.ui("pt.desk.go({ at: 'settings' })");
  for (const kind of ['embedding', 'rerank']) {
    const field = `[data-provider="${kind}"]`;
    await room.until(`document.querySelector('${field}')`, kind);
    assert.match(await words(room, field), /未启用/);
    await room.write(field + ' input[type=text]', `http://127.0.0.1:${http.address().port}/${kind}`);
    await room.write(field + ' input[type=text]', kind, { nth: 1 });
    await room.tap(field + ' .pt-switch');
    await room.tap(field + ' button', { text: '连通测试' });
    await room.until(`document.querySelector('${field} [role=status] [data-tone=good]')`, kind + ' 连通');
  }
  await room.tap('.pt-main button', { text: '保存服务配置' });
  await room.until(`document.querySelector('.pt-main').innerText.includes('配置已保存')`, '配置已落盘');
  const config = await room.wire.app('memory.providers', {});
  assert.ok(config.embedding.enabled && config.rerank.enabled);
  await room.ui(`pt.desk.open(${JSON.stringify(story)})`);
  await drawer(room, '记忆');
  await room.tap('.pt-drawer [role=tab]', { text: '回想测试' });
  await room.write('.pt-drawer input[placeholder="想查哪件往事"]', '刻度');
  await room.write('.pt-drawer input[placeholder="留空使用主笔视角"]', '甲');
  await room.tap('.pt-drawer .pt-switch', { text: '对照本地与外接召回' });
  await room.tap('.pt-drawer button', { text: '试着回想' });
  await room.until(`document.querySelector('[data-recall="embedding+rerank"]')`, '对照完成');
  const modes = await room.ui(`[...document.querySelectorAll('[data-recall]')].filter(e => e.innerText.includes('同题对照')).map(e => e.dataset.recall)`);
  assert.deepEqual(modes, ['local', 'embedding', 'embedding+rerank']);
  assert.match(await words(room, '.pt-drawer'), /选取差异[\s\S]*候选融合[\s\S]*去重[\s\S]*送达测试页/);
  assert.match(JSON.stringify(calls), /青石/);
  assert.doesNotMatch(JSON.stringify(calls), /铜片/);
  await drawer(room, '卷宗');
  await room.until(`document.querySelector('.pt-packet [data-service="rerank"]')`, '卷宗显示两类服务的记账');
  assert.match(await words(room, '.pt-packet [data-service="embedding"]'), /估算词元[\s\S]*服务实返词元[\s\S]*总计 19[\s\S]*真实扣费\s*0 USD/);
  assert.match(await words(room, '.pt-packet [data-service="rerank"]'), /输入 8[\s\S]*真实扣费\s*未返回/);
  assert.deepEqual(room.complaints(), []);
});

test('书库多文件拖入、手动交接、推荐版到达时保留旧版开场和表单、换版卷宗', async t => {
  const room = await Ground.open('first-edition', { width: 1440 });
  t.after(() => room.close());
  const files = [
    ['leaf.json', JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: {
      name: '旧页', description: '两页纸。', first_mes: '扉页', alternate_greetings: ['背面'] } })],
    ['preset.json', readFileSync(path.join(path.dirname(CARDS.letters.file), 'preset.json'), 'utf8')],
  ];
  await room.ui(`(() => {
    const dataTransfer = new DataTransfer();
    for (const [name, text] of ${JSON.stringify(files)}) dataTransfer.items.add(new File([text], name, { type:'application/json' }));
    const shelf = document.querySelector('.pt-library');
    for (const type of ['dragenter','dragover','drop']) shelf.dispatchEvent(new DragEvent(type, { bubbles:true, cancelable:true, dataTransfer }));
  })()`);
  await room.until(`document.querySelector('[data-compile="ready"][data-installed="true"]') &&
    document.querySelector('[data-stage="review"][data-handoff="waiting_writer"] [data-job-action="handoff"]')`, '技术可玩，等候主笔');
  const first = await room.ui('pt.desk.get().job');
  assert.equal(first.pending.length, 0);
  assert.equal(first.review.read, 0);
  assert.deepEqual(first.handoff.inputs.map(file => [path.basename(file), readFileSync(file, 'utf8')]), files);
  assert.deepEqual(await room.stand.messages(), []);
  assert.deepEqual(await room.ui('[pt.desk.get().library.courier, pt.desk.get().voice]'), [false, true]);
  const phrase = await words(room, '[data-manual] code');
  await room.tap('[data-job-action="handoff"]');
  assert.equal(await room.said(1), phrase);
  assert.ok(phrase.includes('job:' + first.id));
  assert.equal((await room.wire.app('job', { id: first.id })).handoffState, 'waiting_writer');
  await room.tap('.pt-intake button', { text: '开一段新故事' });
  await room.tap('.pt-opening', { nth: 1 });
  await room.write('.pt-start-form input[placeholder="故事里怎么叫你"]', '青禾');
  await room.write('.pt-start-form input[placeholder="旧页"]', '我的旧书');
  await room.write('.pt-start-form textarea', '装订学徒');
  const form = () => room.ui(`(() => {
    const el = document.querySelector('[data-start-version]');
    return [el.dataset.startVersion, el.dataset.opening, ...[...el.querySelectorAll('.pt-grid2 input, textarea')].map(n => n.value)];
  })()`);
  const original = await form();
  assert.deepEqual(original, [first.pack.version, 'o2', '青禾', '我的旧书', '装订学徒']);

  // Supply test review material through the real CLI while the first edition is still on screen.
  const sources = JSON.parse(readFileSync(path.join(first.dir, 'review/sources.json'), 'utf8'));
  const patch = path.join(room.data, 'read.json');
  writeFileSync(patch, JSON.stringify({ read: sources.map(({ id, hash }) => ({ id, hash })) }));
  execFileSync(process.execPath, [fileURLToPath(new URL('../../dist/tools/transpile.mjs', import.meta.url)),
    'review', ...first.handoff.inputs, '--ledger', first.handoff.review, '--update', patch], { windowsHide: true, stdio: ['ignore','ignore','pipe'] });
  writeFileSync(first.handoff.overlay, JSON.stringify({ spec: 'paradise-overlay/v1', mechanisms: [{
    id: 'bind', initial: { 页码: 0 }, actions: [{ id: 'stamp', title: '盖印', set: { 页码: 'state.页码 + 1' } }],
    cases: [{ id: 'first', action: 'stamp', expected: { 页码: 1 } }],
  }] }));
  const reply = await tool(room, 'rp_compile_card', { job: first.id, resume: true });
  const next = JSON.parse(reply.split('\n').at(-1));
  assert.equal(next.handoffState, 'published', reply);
  assert.equal(next.rootJobId, first.id);
  assert.notEqual(next.pack.version, first.pack.version);
  await sync(room);
  await room.until(`document.querySelector('[data-start-switch="recommended"]')`, '可主动换到推荐版');
  assert.deepEqual(await form(), original);
  await room.tap('.pt-start-form button', { text: '开始' });
  await room.until(`pt.desk.get().story?.title === '我的旧书'`, '旧版开局');
  const old = await room.ui('pt.desk.get().story');
  assert.equal(old.card.version, first.pack.version);
  assert.equal(old.user, '青禾');
  assert.equal(old.persona, '装订学徒');
  assert.equal(old.turns[0].opening, 'o2');
  assert.deepEqual(old.card.actions, []);
  await room.ui(`pt.desk.go({at:'intake'}); pt.desk.follow(${JSON.stringify(first.id)})`);
  await room.until(`document.querySelector('[data-job="${first.id}"] [data-job-action="successor"]')`, '前驱可追到后继');
  const counts = () => room.ui(`['snapshot','workshop'].map(k =>
    document.querySelector('[data-review="'+k+'"] [data-metric="read"] dd')?.textContent)`);
  assert.deepEqual(await counts(), ['0 / ' + first.review.total, first.review.total + ' / ' + first.review.total]);
  await room.tap('[data-job-action="successor"]');
  await room.until(`document.querySelector('[data-job="${next.id}"][data-handoff="published"]')`, '新作业发布凭据');
  assert.deepEqual(await room.ui(`[...document.querySelectorAll('[data-review="snapshot"] [data-baseline]')].map(n => n.dataset.baseline).sort()`),
    ['installed', 'overlaid', 'rawOriginal', 'slicedOrNative']);
  await room.tap('nav[aria-label="主导航"] button', { text: '书库' });
  await room.until(`document.querySelector('[data-card="${first.pack.id}"][data-recommended="${next.pack.version}"]')`, '书架已推荐新版本');
  await room.tap('.pt-hero button', { text: '另开一篇' });
  await room.until(`document.querySelector('[data-start-version="${next.pack.version}"]')`, '新开局自动选推荐版');
  await room.tap('.pt-start-form button', { text: '开始' });
  await room.until(`pt.desk.get().story?.card?.version === '${next.pack.version}'`, '推荐版已建档');
  assert.deepEqual(await room.ui('pt.desk.get().story.card.actions.map(a => a.id)'), ['stamp']);
  const changed = await room.wire.app('story.rebind', { story: old.id, packId: first.pack.id, version: next.pack.version });
  assert.ok(changed.backup.file.endsWith('.ptbackup'));
  await room.ui(`pt.desk.open(${JSON.stringify(old.id)})`);
  await drawer(room, '卷宗');
  await room.until(`document.querySelector('[data-migration="${next.pack.version}"]')`, '旧版换版记录');
  const evidence = await words(room, '[data-migration]');
  for (const value of [first.pack.version, next.pack.version, '后继幕']) assert.ok(evidence.includes(value), value);
  assert.deepEqual(room.complaints(), []);
});

test('混合脚本的浏览器观察器与原卡按钮都实际执行，按钮监听与声明规则只结算一轮', async t => {
  const room = await Ground.open('button-bridge', { width: 1440 });
  t.after(() => room.close());
  const file = path.join(room.data, 'dial.json');
  const overlay = path.join(room.data, 'dial-overlay.json');
  const content = `
    eventOn(getButtonEvent('拨动'), () => updateVariablesWith(v => { v.dial += 2; return v; }, { type:'chat' }));
    eventOn(tavern_events.MESSAGE_RECEIVED, () => {
      new MutationObserver(() => { document.body.dataset.observed = 'yes'; })
        .observe(document.body, { childList:true });
      document.body.dataset.listening = 'yes';
    });`;
  writeFileSync(file, JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: {
    name: '盘面', first_mes: '门旁是一只拨盘。', extensions: { tavern_helper: { scripts: [{
      id: 'dial', type: 'script', name: 'summary', enabled: true, content,
      button: { enabled: true, buttons: [{ name: '拨动', visible: true }] },
    }] } },
  } }));
  writeFileSync(overlay, JSON.stringify({ spec: 'paradise-overlay/v1', mechanisms: [{
    id: 'wheel', initial: { dial: 1 }, rules: [{ kind: 'trigger', title: '倍率', phase: 'button', set: { dial: 'state.dial * 3' } }],
  }] }));
  const result = await tool(room, 'rp_compile_card', { path: file, overlay });
  const job = JSON.parse(result.split('\n').at(-1));
  assert.ok(job.installed, result);
  room.packs.dial = job.pack.id;
  const story = await room.story('dial');
  await room.ui("pt.desk.setView('page')");
  const doc = `document.querySelector('${PAGE}')?.contentDocument`;
  await room.until(`${doc}?.querySelector('#qr--bar .qr--button')`, '原按钮挂载');
  await room.tap('#pt-tools', { within: [PAGE] });
  await room.tap('.qr--button', { text: '拨动', within: [PAGE] });
  await room.until('pt.desk.get().story.state.dial === 9', '两次加乘按原次序结算');
  const { token: turn_token } = await room.wire.app('act', { story, action: '检查刻度。' });
  await tool(room, 'rp_begin_turn', { turn_token });
  await tool(room, 'rp_commit_turn', { turn_token, prose: '指针停住了。' });
  await sync(room);
  const owner = `[...${doc}.querySelectorAll('iframe')].map(f => f.contentDocument)
    .find(d => d?.body?.dataset.listening === 'yes')`;
  await room.until(owner, '脚本所在子页面收到新楼层事件');
  await room.ui(`(() => { const d = ${owner}; delete d.body.dataset.observed; d.body.append(d.createElement('i')); })()`);
  await room.until(`${owner}?.body.dataset.observed === 'yes'`, '浏览器确实观察到 DOM 变化');
  assert.equal((await room.wire.app('page.boot', { story })).state.dial, 9);
  assert.equal((await room.chrome.eval("host.calls.filter(op => op === 'press').length")), 1);
  assert.deepEqual(room.complaints(), []);
});

test('旧屋从无动作到工时转让，关停后仍能在本幕操作工簿，服务重启后切回原线', async t => {
  const room = await Ground.open('inn-book', { width: 1440 });
  t.after(() => room.close());
  const file = path.join(room.data, 'house.json');
  writeFileSync(file, JSON.stringify({ name: '借宿', first_mes: '旧屋空着。\n<state>\n现金: 0\n</state>' }));
  const compiled = await tool(room, 'rp_compile_card', { path: file });
  room.packs.house = JSON.parse(compiled.split('\n').at(-1)).pack.id;
  const story = await room.story('house');
  const read = async () => (await room.wire.app('sync', { story })).story;
  assert.deepEqual((await read()).card.actions, []);
  await room.wire.app('liveEvolution.set', { story, value: 'on' });
  await room.ui("pt.desk.setView('stage')");
  const enact = async (action, definition, prose, run) => {
    const { token: turn_token } = await room.wire.app('act', { story, action });
    const packet = await tool(room, 'rp_begin_turn', { turn_token });
    assert.ok(packet.includes(action));
    const ctx = /ctx (c\d+-[0-9a-f]+)/.exec(packet)[1];
    const change = JSON.parse(await tool(room, 'rp_evolve', { turn_token, definition, op_id: 'add-' + definition.id }));
    assert.ok(change.ok && change.revisionId, JSON.stringify(change.errors));
    if (run) await run(change.revisionId);
    else assert.match(await tool(room, 'rp_check', { turn_token, action: definition.actions[0].id }), /：成立/);
    await tool(room, 'rp_commit_turn', { turn_token, ctx, prose });
    const saved = await read();
    assert.equal(saved.state.现金, 0);
    return saved;
  };
  await enact('把旧屋收拾成旅店。', { id: 'house', initial: { 空房: 0 },
    actions: [{ id: 'open', title: '改建', set: { 空房: '1' } }] }, '只有一间房。');
  const stayed = await enact('客人以六小时工抵宿，今晚先做两小时。', { id: 'stay',
    initial: { 约定: 0, 已做: 0 }, actions: [{ id: 'enter', title: '抵宿',
      requires: [{ test: 'state.空房 > 0', message: '满房' }], set: { 空房: 'state.空房 - 1', 约定: '6', 已做: '2' } }] },
    '他已经扫完院子。');
  assert.deepEqual([stayed.state.空房, stayed.state.已做], [0, 2]);
  const left = await enact('他提前走，按实际完工量结算。', { id: 'checkout', initial: { 待做: 0 },
    actions: [{ id: 'checkout', title: '结算', set: { 空房: 'state.空房 + 1', 待做: 'state.约定 - state.已做' } }] },
    '余下四小时记在簿子上。');
  assert.deepEqual([left.state.空房, left.state.待做, left.state.已做], [1, 4, 2]);
  const last = await enact('请同伴接手尚未做的三小时。', { id: 'substitute', initial: { 同伴: 0 },
    actions: [{ id: 'share', title: '转交', requires: [{ test: 'params.n > 0 && params.n <= state.待做', message: '超出余量' }],
      set: { 待做: 'state.待做 - params.n', 同伴: 'state.同伴 + params.n' } }],
    views: [{ id: 'balance', title: '工簿', paths: ['待做', '同伴', '已做', '现金'], actions: ['share'],
      html: `<output data-pt-path="待做"></output><button>转交三小时</button><script>
        document.querySelector('button').onclick = async () => {
          const receipt = await PT.check('share', { n: 3 }, 'ticket');
          document.body.dataset.receipt = receipt.result;
        };
      </script>` }],
  }, '两个人各收了一张工单。', async revision => {
    await room.wire.app('liveEvolution.set', { story, value: 'off' });
    await sync(room);
    await room.tap('.pt-dynamic nav button', { text: '工簿' });
    await onView(room, "window.PT?.current && document.querySelector('output').value === '4'", '余工四小时');
    assert.equal(await live(room, 'PT.current.revisionId'), revision);
    await live(room, "document.querySelector('button').click()");
    await onView(room, "document.body.dataset.receipt === '成立' && document.querySelector('output').value === '1'", '回执和工簿都已更新');
    assert.deepEqual(await live(room, 'PT.current.fields'), { 待做: 1, 同伴: 3, 已做: 2, 现金: 0 });
  });
  assert.deepEqual([last.state.待做, last.state.同伴, last.state.已做], [1, 3, 2]);
  assert.deepEqual(room.complaints(), []);
  await room.stand.stop();
  room.stand = await Stand.start({ data: room.data, home: path.join(room.data, 'home'), width: 1440, offline: true });
  await room.enter();
  assert.equal((await read()).liveEvolution.effective, false);
  for (const snapshot of [last, left, stayed, last]) {
    await room.wire.app('branch', { story, id: snapshot.head });
    await sync(room);
    assert.deepEqual((await read()).state, snapshot.state);
    await room.until(`pt.desk.get().story?.head === ${snapshot.head} &&
      !!document.querySelector('.pt-dynamic') === ${snapshot === last}`, '工簿只在转交后出现');
    if (snapshot === last) {
      await room.tap('.pt-dynamic nav button', { text: '工簿' });
      await onView(room, "window.PT?.current && document.querySelector('output').value === '1'", '余工从本分支恢复');
      assert.deepEqual(await live(room, 'PT.current.fields'), { 待做: 1, 同伴: 3, 已做: 2, 现金: 0 });
    }
  }
  assert.deepEqual(room.complaints(), []);
});
