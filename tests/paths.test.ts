/** Persistent local data directory must survive Antigravity sign-out and account switching. */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, test } from 'node:test';
import { LibraryDB } from '../src/core/library';
import {
  defaultDataDir,
  isVolatileHostPluginData,
  legacyPluginDataDir,
  migrateLegacyPluginData,
  resolveDataDir,
  writeLocator,
} from '../src/core/paths';
import { tempDir } from './kit';
import { Wire } from './wire';

function withEnv<T>(patch: Record<string, string | undefined>, fn: () => T): T {
  const prev: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(patch)) {
    prev[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return fn();
  } finally {
    for (const [key, value] of Object.entries(prev)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

describe('本机持久化数据目录与切号防丢', () => {
  test('自动避开宿主易失的 plugin_data，但保留显式自定义与测试隔离目录', () => {
    const home = tempDir('home-resolve');
    const volatile = path.join(home, '.gemini', 'antigravity', 'plugin_data', 'paradise-tavern');
    const expectedDefault = path.join(home, '.paradise-tavern', 'data');
    const custom = tempDir('custom-data');

    withEnv({ HOME: home, USERPROFILE: home, PARADISE_DATA_DIR: undefined, PARADISE_TAVERN_DATA_DIR: undefined, PLUGIN_DATA: undefined }, () => {
      assert.equal(isVolatileHostPluginData(volatile), true);
      assert.equal(isVolatileHostPluginData(custom), false);

      // Even if legacy locator.json pointed at plugin_data, resolveDataDir moves to ~/.paradise-tavern/data.
      writeLocator(volatile);
      assert.equal(resolveDataDir({ argv: [], allowFallback: true }), expectedDefault);

      // Host-injected PLUGIN_DATA or legacy --data-dir pointing to plugin_data are ignored.
      withEnv({ PLUGIN_DATA: volatile }, () => {
        assert.equal(resolveDataDir({ argv: [], allowFallback: true }), expectedDefault);
        assert.equal(resolveDataDir({ argv: [`--data-dir=${volatile}`], allowFallback: true }), expectedDefault);
      });

      // Explicit non-volatile test/custom dirs still work as expected.
      assert.equal(resolveDataDir({ argv: [`--data-dir=${custom}`], allowFallback: true }), path.resolve(custom));
      withEnv({ PLUGIN_DATA: custom }, () => {
        assert.equal(resolveDataDir({ argv: [], allowFallback: true }), path.resolve(custom));
      });
      withEnv({ PARADISE_DATA_DIR: custom, PLUGIN_DATA: volatile }, () => {
        assert.equal(resolveDataDir({ argv: [], allowFallback: true }), path.resolve(custom));
      });
    });
  });

  test('升级首次启动无损迁移旧 plugin_data（含 WAL 与路径重写），切号清空 plugin_data 后本地数据纹丝不动', () => {
    const home = tempDir('home-migrate');
    withEnv({ HOME: home, USERPROFILE: home, PARADISE_DATA_DIR: undefined, PARADISE_TAVERN_DATA_DIR: undefined, PLUGIN_DATA: undefined }, () => {
      const legacy = legacyPluginDataDir();
      const target = defaultDataDir();
      mkdirSync(path.join(legacy, 'packs', 'demo'), { recursive: true });
      mkdirSync(path.join(legacy, 'sessions'), { recursive: true });
      mkdirSync(path.join(legacy, 'art'), { recursive: true });
      writeFileSync(path.join(legacy, 'packs', 'demo', 'manifest.json'), JSON.stringify({ id: 'demo' }));
      writeFileSync(path.join(legacy, 'art', 'sample.txt'), 'art-bytes');
      writeFileSync(path.join(legacy, 'active_session.json'), JSON.stringify({ session_id: 's_demo' }));
      writeFileSync(path.join(legacy, 'courier.json'), JSON.stringify({ pid: 99999 }));

      // Populate legacy library.db in WAL mode (leave open to test live WAL snapshot via VACUUM INTO).
      const oldLib = new LibraryDB(legacy);
      oldLib.savePrompt({ id: 'p-1', name: '测试规矩', note: '持久化验证', blocks: [{ id: 'b1', title: '文风', text: '稳稳留在本地', on: true, place: 'base' }] });
      oldLib.setPref('prompt.active', 'p-1');
      oldLib.setPref('compile:job:j1', { workshopDir: path.join(legacy, 'workshop', 'w1') });
      oldLib.savePersona({ id: 'me-1', name: '旅人', note: '', text: '本机身份', face: '' });

      // Populate a session DB in WAL mode as well.
      const sess = new DatabaseSync(path.join(legacy, 'sessions', 's_demo.db'));
      sess.exec('PRAGMA journal_mode = WAL; CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT); INSERT INTO notes (body) VALUES (\'第一幕记忆\');');

      // Even if courier created courier.json in targetDir first, migration still runs.
      mkdirSync(target, { recursive: true });
      writeFileSync(path.join(target, 'courier.json'), JSON.stringify({ pid: process.pid }));

      try {
        const first = migrateLegacyPluginData(target, legacy);
        assert.equal(first.migrated, true);
        assert.equal(first.dbs, 2);
        assert.equal(first.rewrittenPrefs, 1);
      } finally {
        oldLib.db.close();
        sess.close();
      }

      // Verify all migrated data arrived intact and legacy paths were rewritten.
      assert.equal(existsSync(path.join(target, 'packs', 'demo', 'manifest.json')), true);
      assert.equal(readFileSync(path.join(target, 'art', 'sample.txt'), 'utf8'), 'art-bytes');
      assert.equal(JSON.parse(readFileSync(path.join(target, 'courier.json'), 'utf8')).pid, process.pid);

      const newLib = new LibraryDB(target);
      try {
        assert.deepEqual(newLib.prompts().map((item) => item.name), ['测试规矩']);
        assert.equal(newLib.pref('prompt.active'), 'p-1');
        assert.deepEqual(newLib.personas().map((item) => item.name), ['旅人']);
        const job = newLib.pref<{ workshopDir: string }>('compile:job:j1');
        assert.equal(job?.workshopDir, path.join(target, 'workshop', 'w1'));
      } finally {
        newLib.db.close();
      }
      const migratedSess = new DatabaseSync(path.join(target, 'sessions', 's_demo.db'), { readOnly: true });
      try {
        assert.equal((migratedSess.prepare('SELECT body FROM notes').get() as { body: string }).body, '第一幕记忆');
      } finally {
        migratedSess.close();
      }

      // Simulate Antigravity sign-out / account switch wiping plugin_data and recreating an empty library.db.
      rmSync(legacy, { recursive: true, force: true });
      const wiped = new LibraryDB(legacy);
      wiped.db.close();

      // Subsequent startup must NOT overwrite targetDir with the wiped plugin_data.
      const second = migrateLegacyPluginData(target, legacy);
      assert.equal(second.migrated, false);
      assert.equal(second.reason, 'target-has-data');

      const afterSwitch = new LibraryDB(target);
      try {
        assert.deepEqual(afterSwitch.prompts().map((item) => item.name), ['测试规矩']);
        assert.deepEqual(afterSwitch.personas().map((item) => item.name), ['旅人']);
      } finally {
        afterSwitch.db.close();
      }
    });
  });

  test('真实 MCP 服务子进程在宿主注入 PLUGIN_DATA 且切号清空 plugin_data 后数据依旧完好', async () => {
    const home = tempDir('home-server');
    const volatile = path.join(home, '.gemini', 'antigravity', 'plugin_data', 'paradise-tavern');
    const expected = path.join(home, '.paradise-tavern', 'data');
    const dist = path.resolve(process.cwd(), 'dist');
    const html = path.join(tempDir('ui-stub'), 'index.html');
    writeFileSync(html, '<!doctype html><html><body></body></html>');

    // Seed legacy plugin_data before first launch.
    const legacyLib = new LibraryDB(volatile);
    legacyLib.savePrompt({ id: 'p-keep', name: '常驻预设', note: '', blocks: [{ id: 'b1', title: '规矩', text: '切号不丢', on: true, place: 'base' }] });
    legacyLib.setPref('prompt.active', 'p-keep');
    legacyLib.db.close();

    const env = { HOME: home, USERPROFILE: home, PLUGIN_DATA: volatile, PARADISE_DATA_DIR: '', PARADISE_TAVERN_DATA_DIR: '' };
    const first = new Wire(path.join(dist, 'server/index.mjs'), [`--app-html=${html}`], env);
    try {
      await first.start();
      const sync1 = await first.app('sync', {});
      assert.equal(path.resolve(sync1.library!.paths.data), path.resolve(expected));
      assert.deepEqual(sync1.library!.prompts.map((item: { name: string }) => item.name), ['常驻预设']);
    } finally {
      await first.stop();
    }

    // Wipe volatile plugin_data as Antigravity does on account switch.
    rmSync(volatile, { recursive: true, force: true });
    mkdirSync(volatile, { recursive: true });

    const second = new Wire(path.join(dist, 'server/index.mjs'), [`--app-html=${html}`], env);
    try {
      await second.start();
      const sync2 = await second.app('sync', {});
      assert.equal(path.resolve(sync2.library!.paths.data), path.resolve(expected));
      assert.deepEqual(sync2.library!.prompts.map((item: { name: string }) => item.name), ['常驻预设']);
    } finally {
      await second.stop();
    }
    const verifyLib = new LibraryDB(expected);
    try {
      assert.equal(verifyLib.pref('prompt.active'), 'p-keep');
    } finally {
      verifyLib.db.close();
    }
  });
});
