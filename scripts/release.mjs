#!/usr/bin/env node
/** Packs the built plugin into one zip that unpacks straight into Antigravity's plugin folder (after `npm run build`). */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync } from 'fflate';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const json = (file) => JSON.parse(readFileSync(path.join(root, file), 'utf8'));
const { name, version } = json('package.json');
const out = path.join(root, 'dist/release');
const folder = path.join(out, name);
rmSync(out, { recursive: true, force: true });

// The installer lays the folder out and runs its own checks, exactly as it does for this machine.
const laid = spawnSync(process.execPath, [path.join(root, 'scripts/install-plugin.mjs')], { env: { ...process.env, PARADISE_PLUGIN_DIR: folder }, encoding: 'utf8' });
if (laid.status) { console.error(laid.stderr || laid.error); process.exit(1); }
// The licence asks to be included in every copy.
copyFileSync(path.join(root, 'LICENSE'), path.join(folder, 'LICENSE'));

/** What a package asks to travel with: its licence files, or else the notice at the head of its code, or at least its author. */
const terms = (dir, own) => {
  const files = readdirSync(dir).filter((file) => /^(?:licen[cs]e|copying|notice)/i.test(file));
  if (files.length) return files.map((file) => readFileSync(path.join(dir, file), 'utf8').trim()).join('\n\n');
  const main = path.join(dir, own.main ?? 'index.js');
  const head = existsSync(main) ? /^\s*\/\*[\s\S]*?\*\//.exec(readFileSync(main, 'utf8'))?.[0].trim() : '';
  return head || `Copyright ${typeof own.author === 'string' ? own.author : own.author?.name ?? `the ${own.name} authors`}`;
};
// The libraries travel inside the bundles, so their licences travel next to them.
const notices = Object.entries(json('package-lock.json').packages).filter(([at, item]) => at && !item.dev && !item.optional).map(([at, item]) => {
  const own = json(`${at}/package.json`);
  const licence = own.license ?? own.licenses?.map((one) => one.type).join(' / ');
  if (!licence) { console.error(`${at} 没有写明许可，先弄清楚再发布`); process.exit(1); }
  return `${own.name} ${item.version}\n${licence}\n${own.homepage ?? ''}\n\n${terms(path.join(root, at), own)}`;
});
writeFileSync(path.join(folder, 'THIRD_PARTY.txt'), `Open source software shipped inside Paradise Tavern ${version}.\nThe fonts have a licence file of their own: dist/ui/fonts/LICENSE.txt\n\n${notices.join(`\n\n${'-'.repeat(80)}\n\n`)}\n`);

const files = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
const zip = zipSync(Object.fromEntries(files.map((file) => [path.relative(out, file).replaceAll('\\', '/'), readFileSync(file)])), { level: 9 });
const target = path.join(out, `${name}-${version}.zip`);
writeFileSync(target, zip);
console.log(JSON.stringify({ ok: true, version, file: target, files: files.length, libraries: notices.length, bytes: zip.length, sha256: createHash('sha256').update(zip).digest('hex') }, null, 2));
