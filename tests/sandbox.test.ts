/** Card code runs apart from everything else, and the command language it uses means what it meant before. */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { emptyWorld, runSandbox } from '../src/sandbox/host';
import type { SandboxEvent, SandboxWorld } from '../src/sandbox/protocol';
import { runSlash, type SlashHost } from '../src/shared/slash';
import type { Json } from '../src/shared/logic';
import { tempDir } from './kit';

const run = (code: string, world: Partial<SandboxWorld> = {}, events: SandboxEvent[] = [], budgetMs = 6000) => runSandbox({ modules: [{ id: 'm', name: '测试模块', code }], world: emptyWorld(world), events, budgetMs });

describe('隔离', () => {
  test('文件、进程、网络、求值与宿主对象都够不着', async () => {
    const mark = path.join(tempDir('mark'), 'written.txt').replace(/\\/g, '/');
    const probes: Record<string, string> = {
      require: 'typeof require', process: 'typeof process', module: 'typeof module', buffer: 'typeof Buffer', worker: 'typeof Worker', socket: 'typeof WebSocket',
      constructed: "(() => { try { return typeof this.constructor.constructor('return process')(); } catch (e) { return 'blocked'; } })()",
      escaped: "(() => { try { return typeof ({}).constructor.constructor('return process')(); } catch (e) { return 'blocked'; } })()",
      evaluated: "(() => { try { return eval('1+1'); } catch (e) { return 'blocked'; } })()",
      viaError: "(() => { try { null.x; } catch (e) { try { return typeof e.constructor.constructor('return process')(); } catch (_) { return 'blocked'; } } })()",
      wasm: "(() => { try { new WebAssembly.Module(new Uint8Array([0,97,115,109,1,0,0,0])); return 'ran'; } catch (e) { return 'blocked'; } })()",
    };
    const result = await run(`
      const seen = {${Object.entries(probes).map(([name, code]) => `${name}: String(${code})`).join(',')}};
      for (const name of ['fs', 'node:fs', 'node:child_process', 'net']) { try { const m = await import(name); seen[name] = Object.keys(m).length ? 'loaded' : 'empty'; } catch (e) { seen[name] = 'blocked'; } }
      try { (await import('node:fs')).writeFileSync('${mark}', 'x'); } catch (e) { seen.write = 'blocked'; }
      try { await fetch('https://example.org/x'); seen.fetch = 'reached'; } catch (e) { seen.fetch = 'blocked'; }
      await insertOrAssignVariables({ seen }, { type: 'chat' });`);
    const seen = (result.vars.chat.seen ?? result.state.seen) as Record<string, string>;
    assert.ok(seen, JSON.stringify(result.errors));
    for (const name of ['require', 'process', 'module', 'buffer', 'worker', 'socket']) assert.equal(seen[name], 'undefined', name);
    for (const name of ['constructed', 'escaped', 'evaluated', 'viaError', 'wasm', 'fetch']) assert.notEqual(seen[name], 'object', name);
    assert.deepEqual([seen.constructed, seen.escaped, seen.evaluated, seen.viaError, seen.wasm], Array(5).fill('blocked'));
    for (const name of ['fs', 'node:fs', 'node:child_process', 'net']) assert.notEqual(seen[name], 'loaded', name);
    assert.notEqual(seen.fetch, 'reached');
    assert.equal(existsSync(mark), false);
  });

  test('死循环与吃内存的脚本会被掐断，不拖住故事', { timeout: 60_000 }, async () => {
    for (const code of ['for (;;) {}', 'const spin = () => Promise.resolve().then(spin); await spin();', 'const all = []; for (;;) all.push(new Array(1e6).fill(all.length));']) {
      const started = performance.now();
      const result = await run(code, {}, [], 1200);
      assert.ok(performance.now() - started < 15_000);
      assert.ok(!result.ok || result.errors.length > 0, code);
    }
  });

  test('一个模块坏掉，别的照常；污染原型不影响结果', async () => {
    const result = await runSandbox({ modules: [
      { id: 'a', name: '坏的', code: "Object.prototype.好感 = 999; throw new Error('坏了');" }, { id: 'b', name: '不成句的', code: 'const = 3;' },
      { id: 'c', name: '好的', code: "await updateVariablesWith((all) => _.set(all, '主角.体力', 7), { type: 'chat' }); await updateVariablesWith((all) => _.set(all, '__proto__.x', 1), { type: 'chat' });" },
    ], world: emptyWorld(), events: [], budgetMs: 6000 });
    assert.deepEqual(result.errors.map((item) => item.where), ['module:坏的', 'module:不成句的']);
    assert.deepEqual(result.vars.chat.主角 ?? result.state.主角, { 体力: 7 });
    assert.equal(({} as Record<string, unknown>).x, undefined);
    assert.equal(({} as Record<string, unknown>).好感, undefined);
  });

  test('同一颗种子，同一个结果', async () => {
    const code = "await insertOrAssignVariables({ roll: [Math.random(), _.random(1, 100), Date.now()] }, { type: 'chat' });";
    const [one, two, other] = await Promise.all([run(code, { seed: 7, now: 1000 }), run(code, { seed: 7, now: 1000 }), run(code, { seed: 8, now: 1000 })]);
    assert.deepEqual(one.state, two.state);
    assert.deepEqual(one.vars, two.vars);
    assert.notDeepEqual([one.state, one.vars], [other.state, other.vars]);
  });
});

describe('斜杠命令', () => {
  const host = () => {
    const chat: Record<string, Json> = { 金币: '10', 主角: { 体力: 40, 背包: ['灯'] } };
    const global: Record<string, Json> = {};
    const said: string[] = [];
    const unknown: string[] = [];
    const api: SlashHost = {
      read: (scope) => (scope === 'global' ? global : chat), write: (scope, change) => change(scope === 'global' ? global : chat), macros: (text) => text.replace(/\{\{user\}\}/g, '林越'), random: () => 0.5,
      run: ({ name, text }) => { if (name !== 'send') return undefined; said.push(text); return ''; }, unknown: (name) => { unknown.push(name); },
    };
    return { chat, global, said, unknown, run: (source: string) => runSlash(source, api) };
  };

  test('变量、管道与引号', async () => {
    const it = host();
    assert.equal(await it.run('/addvar key=金币 5 | /getvar 金币'), '15');
    assert.equal(await it.run('/setvar key="我的 名字" {{user}} | /getvar key="我的 名字"'), '林越');
    assert.equal(await it.run('/incvar 金币 | /decvar 金币 | /decvar 金币'), '14');
    assert.equal(await it.run('/setglobalvar key=次数 3 || /getglobalvar 次数'), '3');
    assert.equal(await it.run('/flushvar 金币 | /getvar 金币'), '');
    await it.run('/send "引号要留着" 她说');
    assert.deepEqual(it.said, ['"引号要留着" 她说']);
  });

  test('第二变量体系的命令认得路径、列表与增减', async () => {
    const it = host();
    assert.equal(await it.run('/xbgetvar 主角.体力'), '40');
    await it.run('/xbsetvar 主角.体力 25 | /xbaddvar 主角.体力 -5 | /xbpushvar 主角.背包 绳子 | /xbdelvar 金币');
    assert.deepEqual(it.chat, { 主角: { 体力: 20, 背包: ['灯', '绳子'] } });
  });

  test('闭包、判断、循环与算术', async () => {
    const it = host();
    assert.equal(await it.run('/let x 3 | /if left={{var::x}} right=2 rule=gt else={: /return 小 :} {: /return 大 :}'), '大');
    await it.run('/setvar key=n 0 | /times 4 {: /addvar key=n {{timesIndex}} :}');
    assert.equal(String(it.chat.n), '6');
    assert.equal(await it.run('/add 2 3 | /mul {{pipe}} 4'), '20');
  });

  test('没有的命令会说出来，不会悄悄跳过', async () => {
    const it = host();
    await it.run('/teleport 天台 | /send 到了');
    assert.deepEqual(it.unknown, ['teleport']);
    assert.deepEqual(it.said, ['到了']);
  });

  test('模块里的 triggerSlash 与变量接口看到同一份数据', async () => {
    const result = await run("await triggerSlash('/setvar key=甲 1 | /addvar key=甲 2'); const all = getVariables({ type: 'chat' }); await insertOrAssignVariables({ 乙: Number(all.甲) + 1 }, { type: 'chat' }); await triggerSlash('/unknowncmd');");
    const tree = { ...result.state, ...result.vars.chat };
    assert.deepEqual([Number(tree.甲), tree.乙], [3, 4]);
    assert.ok([...result.slash, ...result.errors.map((item) => item.message), ...result.missing].some((item) => /unknowncmd/.test(item)));
  });

  test('同名按钮指定 scriptId 只触发目标脚本，不提前消耗其他脚本的 once，未指定时仍广播', async () => {
    const modules = [
      { id: 's1', name: '甲', buttons: ['同名'], code: "eventOnce(getButtonEvent('同名'), () => updateVariablesWith(v => { v.left = (v.left ?? 0) + 1; return v; }, { type: 'chat' }));" },
      { id: 's2', name: '乙', buttons: ['同名'], code: "eventOn(getButtonEvent('同名'), () => updateVariablesWith(v => { v.right = (v.right ?? 0) + 1; return v; }, { type: 'chat' }));" },
      { id: 's3', name: '转发', buttons: [], code: "eventOn('route', () => eventEmit(getButtonEvent('同名', 's2')));" },
    ];
    const targeted = await runSandbox({
      modules,
      world: emptyWorld({ state: { left: 0, right: 0 } }),
      events: [
        { kind: 'button', name: '同名', scriptId: 's2' },
        { kind: 'emit', name: 'route', args: [] },
        { kind: 'button', name: '同名', scriptId: 's1' },
        { kind: 'button', name: '同名', scriptId: 's1' },
      ],
      budgetMs: 6000,
    });
    assert.equal(targeted.ok, true, JSON.stringify(targeted.errors));
    assert.deepEqual([targeted.state.left, targeted.state.right], [1, 2]);
    const broadcast = await runSandbox({
      modules,
      world: emptyWorld({ state: { left: 0, right: 0 } }),
      events: [{ kind: 'button', name: '同名' }],
      budgetMs: 6000,
    });
    assert.equal(broadcast.ok, true, JSON.stringify(broadcast.errors));
    assert.deepEqual([broadcast.state.left, broadcast.state.right], [1, 1]);
  });
});
