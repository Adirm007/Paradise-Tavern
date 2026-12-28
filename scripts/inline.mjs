/**
 * `import CODE from 'inline:./file.ts'` yields that file, bundled and minified, as a string. The sandbox realm and the
 * card page both run code that has to travel as text; one plugin builds it for the Node bundles and for Vite.
 */
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EMPTY = path.join(root, 'src/sandbox/empty-node.js');
const PREFIX = 'inline:';
const cache = new Map();

async function bundle(file, platform, fresh = false) {
  const key = `${platform}|${file}`;
  if (fresh || !cache.has(key)) {
    cache.set(key, build({
      entryPoints: [file], bundle: true, write: false, platform, mainFields: platform === 'browser' ? ['browser', 'module', 'main'] : ['module', 'main'], conditions: ['import', 'default'], metafile: true,
      alias: Object.fromEntries(['fs', 'path', 'url'].flatMap((name) => [[name, EMPTY], [`node:${name}`, EMPTY]])), loader: { '.css': 'text', '.woff2': 'dataurl' },
      format: 'iife', target: 'es2022', minify: true, charset: 'utf8', legalComments: 'none', define: { 'process.env.NODE_ENV': '"production"', 'process.env': '{}' },
    }).then((result) => ({ code: result.outputFiles[0].text, inputs: Object.keys(result.metafile.inputs).map((name) => path.resolve(name)) })));
  }
  return cache.get(key);
}

export const inlineForNode = {
  name: 'inline-script',
  setup(api) {
    // The path ends up in the output as a comment, so it stays relative: a build must not tell where it was made.
    api.onResolve({ filter: /^inline:/ }, (args) => { const file = path.resolve(args.resolveDir, args.path.slice(PREFIX.length)); return { path: path.relative(root, file).replaceAll('\\', '/'), namespace: 'inline-script', pluginData: { file } }; });
    api.onLoad({ filter: /.*/, namespace: 'inline-script' }, async (args) => ({ contents: `export default ${JSON.stringify((await bundle(args.pluginData.file, 'neutral')).code)};`, loader: 'js' }));
  },
};

export function inlineForPage() {
  return {
    name: 'inline-script', enforce: 'pre',
    resolveId(source, importer) { return source.startsWith(PREFIX) ? `\0${PREFIX}${path.resolve(path.dirname(importer ?? root), source.slice(PREFIX.length))}` : null; },
    async load(id) {
      if (!id.startsWith(`\0${PREFIX}`)) return null;
      const { code, inputs } = await bundle(id.slice(PREFIX.length + 1), 'browser', true);
      inputs.forEach((file) => this.addWatchFile(file));
      // A closing tag inside the string would end the page's own script element.
      return `export default ${JSON.stringify(code).replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--')};`;
    },
  };
}
