#!/usr/bin/env node
/** Runs the built plugin in a real browser. Usage: node tests/e2e/run.mjs [file name part…] (after `npm run build`). */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeCards } from '../cards.ts';
import { findChrome } from './chrome.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const out = path.join(root, 'dist/e2e');
const compiler = path.join(root, 'dist/tools/transpile.mjs');

const missing = ['dist/server/index.mjs', 'dist/ui/index.html', 'dist/tools/transpile.mjs'].filter((file) => !existsSync(path.join(root, file)));
if (missing.length) { console.error(`先运行 npm run build，还缺：${missing.join('、')}`); process.exit(1); }
if (!findChrome()) { console.error('没有找到 Chrome 或 Edge，浏览器用例没有运行。装好之后再试，或用环境变量 CHROME_PATH 指定它的位置。'); process.exit(1); }

const run = (args, options = {}) => new Promise((resolve) => { const child = spawn(process.execPath, args, { cwd: root, windowsHide: true, ...options }); let text = ''; child.stdout?.on('data', (chunk) => { text += chunk; }); child.stderr?.on('data', (chunk) => { text += chunk; }); child.on('exit', (code) => resolve({ code: code ?? 1, text })); });

rmSync(out, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
mkdirSync(out, { recursive: true });
const files = writeCards(path.join(out, 'cards'));
const names = ['harbor', 'radio', 'atelier', 'letters', 'phone', 'gallery', 'chatter'];
const cards = Object.fromEntries(await Promise.all(names.map(async (name) => {
  const { code, text } = await run([compiler, 'compile', files[name], ...(name === 'letters' ? [files.preset] : []), '--out', path.join(out, 'packs'), '--id', name]);
  const shelf = path.join(out, 'packs', name);
  if (code || !existsSync(shelf)) { console.error(`${name} 没有编译成功：\n${text}`); process.exit(1); }
  return [name, { file: files[name], dir: path.join(shelf, readdirSync(shelf)[0]) }];
})));
writeFileSync(path.join(out, 'cards.json'), JSON.stringify(cards, null, 2));

const wanted = process.argv.slice(2);
const tests = readdirSync(here).filter((name) => name.endsWith('.test.mjs') && (!wanted.length || wanted.some((part) => name.includes(part)))).map((name) => path.join(here, name));
// Each file drives a browser of its own, one of them three at once; crowding them only makes the clocks inside them lie.
const lanes = Math.min(4, Math.max(2, Math.floor(availableParallelism() / 5)));
const { code } = await run(['--test', `--test-concurrency=${lanes}`, ...tests], { stdio: 'inherit', env: { ...process.env, PARADISE_E2E: out } });
console.log(`截图在 ${path.join(out, 'shots')}`);
process.exit(code);
