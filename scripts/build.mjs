#!/usr/bin/env node
/** Builds every Node-side artifact. `inline:<entry>` imports become self-contained script strings. */
import { build } from 'esbuild';
import { readdirSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inlineForNode } from './inline.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const define = { __VERSION__: JSON.stringify(JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version) };

const node = (entry, outfile, extra = {}) => build({
  entryPoints: [path.join(root, entry)], outfile: path.join(root, outfile), bundle: true, platform: 'node', format: 'esm', target: 'node24', charset: 'utf8', legalComments: 'none',
  plugins: [inlineForNode], loader: { '.md': 'text' }, logLevel: 'warning', define,
  banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" }, ...extra,
});

const TARGETS = {
  runner: () => node('src/sandbox/runner.ts', 'dist/server/program-runner.mjs'),
  server: () => node('src/server/index.ts', 'dist/server/index.mjs'),
  cli: () => node('src/transpiler/cli.ts', 'dist/tools/transpile.mjs'),
  courier: () => node('src/courier/main.ts', 'dist/courier/main.mjs'),
  hooks: () => Promise.all(readdirSync(path.join(root, 'src/hooks')).filter((name) => /\.(?:ts|mjs)$/.test(name) && !name.startsWith('_')).map((name) => node(`src/hooks/${name}`, `dist/hooks/${name.replace(/\.\w+$/, '.mjs')}`))),
  tests: async () => {
    rmSync(path.join(root, 'dist/tests'), { recursive: true, force: true });
    mkdirSync(path.join(root, 'dist/tests'), { recursive: true });
    await Promise.all(readdirSync(path.join(root, 'tests')).filter((name) => name.endsWith('.test.ts')).map((name) => node(`tests/${name}`, `dist/tests/${name.replace(/\.ts$/, '.mjs')}`)));
  },
};

const wanted = process.argv.slice(2);
const names = wanted.length ? wanted : ['runner', 'server', 'cli', 'courier', 'hooks'];
for (const name of names) {
  if (!TARGETS[name]) throw new Error(`未知构建目标：${name}（可用：${Object.keys(TARGETS).join(', ')}）`);
}
await Promise.all(names.map((name) => TARGETS[name]()));
