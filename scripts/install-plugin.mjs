#!/usr/bin/env node
/** Puts the built plugin where Antigravity loads it. Mirrors the folders this plugin owns, so nothing from an older build lingers. */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const target = process.env.PARADISE_PLUGIN_DIR ?? path.join(os.homedir(), '.gemini', 'config', 'plugins', 'paradise-tavern');
const data = path.join(os.homedir(), '.paradise-tavern', 'data');
const fail = (why) => { console.error(`没有安装：${why}`); process.exit(1); };

const walk = (dir, from = dir) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).flatMap((entry) => { const at = path.join(dir, entry.name); return entry.isDirectory() ? walk(at, from) : [path.relative(from, at).replaceAll('\\', '/')]; }) : []);
const pieces = [
  { from: 'plugin', to: '' }, { from: 'dist/server', to: 'dist/server' }, { from: 'dist/ui', to: 'dist/ui' }, { from: 'dist/tools', to: 'dist/tools' }, { from: 'dist/hooks', to: 'hooks' }, { from: 'dist/courier', to: 'sidecars/courier' },
];
/** Folders below the plugin directory that only this installer writes to. */
const owned = ['dist', 'hooks', 'rules', 'assets', 'sidecars/courier', 'skills/paradise-play', 'skills/paradise-transpile', 'skills/paradise-keep'];

// -- Look before touching anything --------------------------------------------------------------
for (const need of ['dist/server/index.mjs', 'dist/server/program-runner.mjs', 'dist/ui/index.html', 'dist/tools/transpile.mjs', 'dist/hooks/pre-invocation.mjs', 'dist/hooks/stop-guard.mjs', 'dist/courier/main.mjs', 'plugin/rules/AGENTS.md']) if (!existsSync(path.join(root, need))) fail(`缺少 ${need}，先运行 npm run build`);
const read = (file) => { try { return JSON.parse(readFileSync(path.join(root, file), 'utf8')); } catch (error) { return fail(`${file} 不是合法的 JSON：${error.message}`); } };
const [manifest, servers, hooks, courier, { version }] = [read('plugin/plugin.json'), read('plugin/mcp_config.json'), read('plugin/hooks.json'), read('plugin/sidecars/courier/sidecar.json'), read('package.json')];
if (manifest.version !== version) fail(`plugin.json 的版本 ${manifest.version} 与 package.json 的 ${version} 不一致`);
if (manifest.suggestedPrompts?.length !== 3) fail('plugin.json 的 suggestedPrompts 必须恰好三条');
if (Object.keys(servers.mcpServers ?? {}).length !== 1) fail('mcp_config.json 只能有一个服务，否则侧边栏会出现重复入口');
if (JSON.stringify(servers).includes('PLUGIN_DATA')) fail('mcp_config.json 不能把数据目录绑到易失的 ${PLUGIN_DATA}，请改用本机持久化目录 ~/.paradise-tavern/data');
if (!readFileSync(path.join(root, 'dist/server/index.mjs'), 'utf8').includes(`"${version}"`)) fail('dist/server 是旧版本的构建，先运行 npm run build');
// Antigravity keeps a plugin switched off until somebody has reviewed a side process that asks for either of these.
if (courier.agent_permissions || courier.arguments) fail('信使的 sidecar.json 不能声明 agent_permissions 或 arguments，否则插件装上后会停在“待审核”');
const page = statSync(path.join(root, 'dist/ui/index.html')).size;
if (page > 10 * 1024 * 1024) fail(`面板页面 ${(page / 1048576).toFixed(1)} MB，超过宿主 10 MB 的上限`);

// -- Mirror -------------------------------------------------------------------------------------
const wanted = new Map(pieces.flatMap(({ from, to }) => walk(path.join(root, from)).map((file) => [to ? `${to}/${file}` : file, path.join(root, from, file)])));
for (const command of Object.values(hooks).flatMap((group) => Object.values(group)).flat().map((item) => item.command)) { const file = /\.\/(\S+\.mjs)/.exec(command)?.[1]; if (!file || !wanted.has(file)) fail(`hooks.json 指向的脚本不在插件里：${command}`); }
if (!wanted.has(`sidecars/courier/${courier.args?.[0]}`)) fail('信使的 sidecar.json 指向的脚本不在插件里');
const stale = owned.flatMap((dir) => walk(path.join(target, dir)).map((file) => `${dir}/${file}`)).filter((file) => !wanted.has(file));
for (const [file, source] of wanted) { const to = path.join(target, file); mkdirSync(path.dirname(to), { recursive: true }); copyFileSync(source, to); }
for (const file of stale) { rmSync(path.join(target, file)); for (let dir = path.dirname(path.join(target, file)); dir.startsWith(target) && dir !== target && !readdirSync(dir).length; dir = path.dirname(dir)) rmdirSync(dir); }
// Laid out somewhere else (a release, a rehearsal), it has no business in this machine's data.
if (!process.env.PARADISE_PLUGIN_DIR) for (const dir of ['packs', 'sessions']) mkdirSync(path.join(data, dir), { recursive: true });

console.log(JSON.stringify({ ok: true, version, plugin_dir: target, files: wanted.size, removed: stale, data_dir: data, note: '正在运行的 Antigravity 需要重新加载插件或重启，才会换上这一版' }, null, 2));
