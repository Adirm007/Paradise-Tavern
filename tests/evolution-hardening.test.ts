/** Regression tests for v1.2.4 engine/transpiler hardening, rp_rebind, native-rewrite, audit CLI, and plan-gate hooks. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { PageModel } from '../src/page/model';
import type { PagePort } from '../src/page/port';
import type { PageBoot, PageWriteResult } from '../src/shared/api';
import { PACK_FILES } from '../src/shared/pack';
import { auditPack } from '../src/transpiler/audit';
import { readCard } from '../src/transpiler/card-reader';
import { compileCard, writePack } from '../src/transpiler/compile';
import { readOverlay } from '../src/transpiler/overlay';
import { buildFrom, engineWith, newStory, tempDir } from './kit';
import { compiled, dist, opened, serve } from './serve';

const writeJson = (name: string, value: unknown) => {
  const file = path.join(tempDir('hardening'), name);
  writeFileSync(file, JSON.stringify(value));
  return file;
};

const book = (...entries: [string, string, boolean?][]) => ({
  name: '书',
  entries: entries.map(([comment, content, enabled = true], uid) => ({
    uid, comment, content, enabled, constant: true, keys: [], position: 'before_char', insertion_order: 100,
  })),
});

describe('MVU $vars 写入与前端模型拒绝恢复', () => {
  test('MVU 严格 schema 下允许页面写入 $vars（兼容旧路径与 native/chat 路径），只读主树字段仍受拦截', async () => {
    const file = writeJson('mvu-strict.json', {
      name: '圣杯测试',
      first_mes: '夜幕降临。',
      character_book: book(
        ['[InitVar]初态', '{"hp": 100, "readonlyTag": "fixed"}', false],
      ),
    });
    const { dir } = await buildFrom([file], 'mvu-strict', {
      spec: 'paradise-overlay/v1',
      state: {
        fields: [
          { path: ['hp'], type: 'number', origin: 'schema' },
          { path: ['readonlyTag'], type: 'string', readonly: true, origin: 'schema' },
        ],
      },
    });
    const engine = await engineWith();
    try {
      assert.ok(engine.packs.install(dir).report.ok);
      const story = await newStory(engine, 'mvu-strict');
      // Force strict schema check in memory via story pack state write
      const head = story.head;
      const rev0 = story.db.meta().rev;
      // 1) Legacy client sends ["$vars", "fate_kaleido", "self"]
      const r1 = await engine.replaceState(story, undefined, 'HUD', rev0, {
        opId: 'legacy-vars',
        changes: [{ path: ['$vars', 'fate_kaleido', 'self'], after: 'branch-a' }],
      });
      assert.equal(r1.conflicts, undefined);
      assert.equal((story.state(head).$vars as any)?.fate_kaleido?.self, 'branch-a');

      // 2) Normalized client sends { system: 'native', scope: 'chat', path: ['fate_threads', 'items', 'u:1', 'last'] }
      const r2 = await engine.replaceState(story, undefined, 'HUD', r1.rev, {
        opId: 'scoped-vars',
        changes: [{ system: 'native', scope: 'chat', path: ['fate_threads', 'items', 'u:1', 'last'], after: 55 }],
      });
      assert.equal(r2.conflicts, undefined);
      assert.equal((story.state(head).$vars as any)?.fate_threads?.items?.['u:1']?.last, 55);

      // 3) Readonly primary field is still refused
      await assert.rejects(
        () => engine.replaceState(story, undefined, 'HUD', r2.rev, {
          opId: 'bad-readonly',
          changes: [{ path: ['readonlyTag'], before: 'fixed', after: 'hacked' }],
        }),
        /只读字段/,
      );
      // 4) Guarded _internal key under $vars is still refused
      await assert.rejects(
        () => engine.replaceState(story, undefined, 'HUD', r2.rev, {
          opId: 'bad-underscore',
          changes: [{ system: 'native', scope: 'chat', path: ['_secret'], after: 1 }],
        }),
        /_secret 由规则维护/,
      );
    } finally {
      await engine.shutdown();
    }
  });

  test('PageModel 对 MVU $vars 生成 native/chat 差量，且硬拒绝后不会卡死后续写入或狂弹重复提示', async () => {
    const calls: { op: string; input: any }[] = [];
    const toasts: { level: string; text: string }[] = [];
    let rev = 1;
    const boot: PageBoot = {
      story: { id: 's1', title: '测试', rev, head: 1, user: '玩家', char: '角色', persona: '' },
      pack: { id: 'mvu-card', version: '1.0', title: '测试卡', system: 'mvu', framework: true, avatar: null },
      baseline: { story: 's1', head: 1, rev, page: 'p1' },
      card: {},
      regexes: [],
      ui: { views: [], scripts: [], bundles: [], libraries: [], media: [], assets: [] },
      chat: [{ stamp: '1a', turn: 1, role: 'assistant', name: '角色', text: '开场', swipes: ['开场'], swipe: 0, turns: [1], data: { stat_data: { hp: 100, locked: 1 } }, files: [], at: 1 }],
      state: { hp: 100, locked: 1, $vars: {} },
      globals: {},
      store: { character: {}, script: {}, storage: {}, stores: { mvu: { state: { hp: 100, locked: 1 } }, native: { chat: {} } } },
      csp: { resourceDomains: [], connectDomains: [], frameDomains: [], baseUriDomains: [] },
      openings: ['o1'],
      pending: null,
    };
    const port = {
      boot,
      call: async (op: string, input: any): Promise<PageWriteResult> => {
        calls.push({ op, input });
        if (input.changes?.some((c: any) => c.path?.[0] === 'locked')) {
          throw new Error('只读字段，由规则维护');
        }
        rev += 1;
        return { changed: input.changes?.length ?? 0, rev };
      },
      toast: (level: string, text: string) => { toasts.push({ level, text }); },
      touch: () => undefined,
    } as unknown as PagePort;

    const model = new PageModel(boot, port, () => undefined);
    // Write MVU $vars
    model.change(false, () => { model.vars = { uiFlag: true }; });
    await model.flush();
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0]!.input.changes, [{ path: ['uiFlag'], system: 'native', scope: 'chat', after: true }]);

    // Trigger a hard rejection on a readonly field
    model.change(false, () => { model.head.stat_data.locked = 999; });
    await model.flush();
    assert.equal(toasts.length, 1);
    assert.match(toasts[0]!.text, /只读字段/);
    // Local prediction was rolled back, so a subsequent valid edit succeeds cleanly without re-sending `locked`
    assert.equal(model.head.stat_data.locked, 1);
    model.change(false, () => { model.head.stat_data.hp = 80; });
    await model.flush();
    assert.equal(calls.length, 3);
    assert.deepEqual(calls[2]!.input.changes, [{ path: ['hp'], before: 100, after: 80 }]);
  });
});

describe('story.rebind 页面冲突修复与 MCP rp_rebind', () => {
  test('page.keep storage 冲突不再阻断换版；过期 page.state 冲突可通过 discardPageConflicts 与 rp_rebind 解决', async () => {
    const baseCard = writeJson('rebind-v1.json', { name: '换版卡', first_mes: '第一幕。' });
    const v1 = await buildFrom([baseCard], 'rebind-test', {
      spec: 'paradise-overlay/v1',
      mechanisms: [{ id: 'core', initial: { hp: 10, mp: 5 } }],
    });
    const v2 = await buildFrom([baseCard], 'rebind-test', {
      spec: 'paradise-overlay/v1',
      mechanisms: [{ id: 'core', initial: { hp: 10, mp: 5, sp: 20 } }],
    });

    const { wire } = await serve();
    const { story } = await opened(wire, v1.dir);
    assert.equal((await compiled(wire, (await wire.app('pack.compile', { path: v2.dir })).job)).state, 'ready');

    // Simulate a legacy poisoned page:conflict:* from page.keep storage (like v1.2.3 left behind)
    const boot = await wire.app('page.boot', { story });
    // Trigger a real page.keep conflict first — should NOT poison rebind
    await wire.app('page.keep', {
      story,
      baseline: boot.baseline,
      opId: 'k1',
      changes: [{ path: ['storage', 'hud_recap'], after: 't1' }],
    });
    const staleKeep = await wire.app('page.keep', {
      story,
      baseline: boot.baseline,
      opId: 'k2',
      changes: [{ path: ['storage', 'hud_recap'], before: 'stale', after: 't2' }],
    });
    assert.equal(staleKeep?.refresh, true);

    // Now create a genuine stale page.state conflict on `hp`
    await wire.tool('rp_patch_state', { state: 'hp = 9' });
    const staleState = await wire.app('page.state', {
      story,
      by: '旧页',
      baseline: boot.baseline,
      opId: 's-conflict',
      changes: [{ path: ['hp'], before: 10, after: 7 }],
    });
    assert.equal(staleState.refresh, true);
    assert.deepEqual(staleState.conflicts?.map(c => c.path), [['hp']]);

    // Default rp_rebind conservatively reports the page/hp conflict (NOT storage!) and suggests discard_page_conflicts
    const blocked = await wire.tool('rp_rebind', { story, version: v2.pack.manifest.version });
    assert.equal(blocked.error, false, blocked.text);
    assert.match(blocked.text, /page\/hp/);
    assert.doesNotMatch(blocked.text, /storage/);
    assert.match(blocked.text, /discard_page_conflicts/);

    // Retry with discard_page_conflicts: true succeeds with backup and new default field `sp`
    const upgraded = await wire.tool('rp_rebind', {
      story,
      version: v2.pack.manifest.version,
      discard_page_conflicts: true,
    });
    assert.equal(upgraded.error, false, upgraded.text);
    assert.match(upgraded.text, /已切换至/);
    const jsonLine = upgraded.text.split('\n').at(-1)!;
    const payload = JSON.parse(jsonLine);
    assert.equal(payload.version, v2.pack.manifest.version);
    assert.ok(payload.backup?.file && existsSync(payload.backup.file));
    const synced = (await wire.app('sync', { story })).story!;
    assert.equal(synced.card!.version, v2.pack.manifest.version);
    assert.equal(synced.state.sp, 20);
    assert.equal(synced.state.hp, 9);
  });
});

describe('native-rewrite 模式与 transpile audit 实态体检', () => {
  test('overlay.entries 支持 mode: native-rewrite（必填 note）跳过旧 EJS 逐字对比但保留残留检查', async () => {
    const badOverlay = writeJson('bad-overlay.json', {
      spec: 'paradise-overlay/v1',
      entries: { 规则: { text: '新规则', mode: 'native-rewrite' } },
    });
    assert.throws(() => readOverlay(badOverlay), /必须在 note 写明原生改写依据/);

    const file = writeJson('ejs-protocol.json', {
      name: '改写测试',
      first_mes: '开始。',
      character_book: book(['规则', '<% if (true) { %>旧模板输出 <%= 1+1 %><% } %>']),
    });
    const compiled = await compileCard(readCard(file), {
      overlay: {
        spec: 'paradise-overlay/v1',
        entries: {
          规则: {
            text: '本卡已由原生动作接管结算，请调用 rp_check 执行判定。',
            mode: 'native-rewrite',
            note: '替换旧 ST 模板指令为原生动作指引',
          },
        },
      },
    });
    assert.equal(compiled.pending.length, 0, JSON.stringify(compiled.pending));
    assert.ok(compiled.ledger.some((row) => row.title === '规则' && row.reason.includes('原生改写')));

    // Native-rewrite must still fail residue checks if legacy protocol tokens survive into compiled lore
    const leaky = await compileCard(readCard(file), {
      overlay: {
        spec: 'paradise-overlay/v1',
        entries: {
          规则: {
            text: "请手动执行 {{format_message_variable::stat_data.hp}} 与 _.set('hp', 1)",
            mode: 'native-rewrite',
            note: '测试残留拦截',
          },
        },
      },
    });
    assert.ok(leaky.pending.some((item) => item.code === 'residue'));
  });

  test('auditPack 与 CLI transpile audit 精准检出旧 ST 破壳子、双轨冲突与简陋视图，清理后通过', async () => {
    const zstdFake = 'KLUv/' + 'A'.repeat(200);
    const dirtyCard = writeJson('dirty-st.json', {
      name: '带病旧卡',
      first_mes: '踏入雾中。',
      character_book: book([
        '旧更新指南',
        '每次回复必须附带 JSONPatch 变量更新块，手工维护所有状态。',
      ]),
      extensions: {
        regex_scripts: [
          {
            id: 'r-bad',
            scriptName: '旧壳子正则',
            findRegex: '/<hud>/g',
            replaceString: `<script>fetch('/api/chats/save'); installExtension('x'); const z='${zstdFake}'; alert('请先安装酒馆助手');</script>`,
            trimStrings: [],
            placement: [2],
            disabled: false,
            markdownOnly: true,
            promptOnly: false,
            runOnEdit: true,
            substituteRegex: 0,
          },
        ],
      },
    });
    const dirtyCompiled = await compileCard(readCard(dirtyCard), {
      id: 'dirty-audit',
      overlay: {
        spec: 'paradise-overlay/v1',
        mechanisms: [{
          id: 'combat',
          initial: { hp: 10 },
          actions: [{ id: 'strike', title: '斩击', set: { hp: 'state.hp - 1' } }],
          views: [{ id: 'bare', title: '简陋表单', actions: ['strike'], html: '<input id="x"><button>go</button>' }],
        }],
      },
    });
    const dirtyDir = writePack(dirtyCompiled, tempDir('audit-dirty'));
    const dirtyReport = await auditPack(dirtyDir);
    assert.equal(dirtyReport.ok, false);
    const codes = new Set(dirtyReport.shells.findings.map((f) => f.code));
    assert.ok(codes.has('legacy-st-endpoint'));
    assert.ok(codes.has('absent-host-api'));
    assert.ok(codes.has('opaque-bundle'));
    assert.ok(codes.has('host-banner-residue'));
    assert.ok(dirtyReport.firstTurn.dualTrackConflicts.length >= 1);
    assert.ok(dirtyReport.views.warnings.some((w) => w.includes('过于简陋')));
    assert.match(String(dirtyCompiled.files.get(PACK_FILES.report)), /前端壳子与运行态体检/);

    // CLI exit code 2 when audit fails
    const cli = path.join(dist, 'tools', 'transpile.mjs');
    const cliDirty = spawnSync(process.execPath, [cli, 'audit', dirtyDir], { encoding: 'utf8' });
    assert.equal(cliDirty.status, 2, cliDirty.stderr);
    assert.equal(JSON.parse(cliDirty.stdout).ok, false);

    // Now clean up shell + rewrite lore + ship styled native view -> audit passes (exit 0)
    const styledHtml = `<!doctype html><html><head><style>body{background:#12131a;color:#eee;font-family:serif;padding:16px}.card{border:1px solid #d4af37;padding:12px;border-radius:8px}</style></head><body><main class="card"><h1>战斗控制台</h1><p id="hp"></p><button id="go">斩击</button></main><script>window.addEventListener('pt:refresh',()=>{document.getElementById('hp').textContent=String(window.PT?.current?.state?.hp??0)});document.getElementById('go').onclick=()=>window.PT?.check('strike',{},crypto.randomUUID());</script></body></html>`;
    const cleanCompiled = await compileCard(readCard(dirtyCard), {
      id: 'clean-audit',
      overlay: {
        spec: 'paradise-overlay/v1',
        entries: {
          旧更新指南: {
            text: '战斗与生命变化统一调用 rp_check 的 strike 动作结算。',
            mode: 'native-rewrite',
            note: '清理旧 JSONPatch 协议，改为原生动作指引',
          },
        },
        regexes: {
          r1: { drop: 'native-equivalent', note: '拆除旧 ST 破壳子，由原生控制台视图接管' },
        },
        mechanisms: [{
          id: 'combat',
          initial: { hp: 10 },
          actions: [{ id: 'strike', title: '斩击', set: { hp: 'state.hp - 1' } }],
          views: [{ id: 'console', title: '战斗控制台', actions: ['strike'], html: styledHtml }],
        }],
      },
    });
    const cleanDir = writePack(cleanCompiled, tempDir('audit-clean'));
    const cliClean = spawnSync(process.execPath, [cli, 'audit', cleanDir], { encoding: 'utf8' });
    assert.equal(cliClean.status, 0, cliClean.stdout + cliClean.stderr);
    const cleanReport = JSON.parse(cliClean.stdout);
    assert.equal(cleanReport.ok, true);
    assert.equal(cleanReport.shells.errors, 0);
    assert.equal(cleanReport.firstTurn.dualTrackConflicts.length, 0);
    assert.equal(cleanReport.views.warnings.length, 0);
  });
});

describe('前置钩子进化计划审批闸门', () => {
  test('pre-invocation 对整卡编译与 job 路由注入先提交进化计划再执行的指引', () => {
    const hookFile = path.join(dist, 'hooks', 'pre-invocation.mjs');
    const env = { ...process.env, PLUGIN_DATA: tempDir('hook-plan') };
    const run = (lastUserInput: string) => {
      const res = spawnSync(process.execPath, [hookFile], {
        input: JSON.stringify({ lastUserInput, invocationNum: 0 }),
        encoding: 'utf8',
        env,
      });
      assert.equal(res.status, 0, res.stderr);
      return JSON.parse(res.stdout).injectSteps[0].systemMessage.systemMessage as string;
    };
    const pathMsg = run('补编译 D:\\卡\\测试卡.png');
    assert.match(pathMsg, /《整卡进化计划》/);
    assert.match(pathMsg, /audit/);

    const jobMsg = JSON.parse(run('首编审读 job:test-root'));
    assert.equal(jobMsg.workflow, 'plan-before-compile');
    assert.match(jobMsg.instruction, /《整卡进化计划》/);
  });
});
