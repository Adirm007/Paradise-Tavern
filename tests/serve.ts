/** Runs the built server for a test and speaks for the panel. */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { JobView } from '../src/shared/api';
import { holding, tempDir } from './kit';
import { Wire } from './wire';

export const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const appDir = tempDir('html');
const html = path.join(appDir, 'index.html');
writeFileSync(html, '<!doctype html><title>x</title><script>window.__PT_BOOT__ = "__PARADISE_BOOT__";</script>');

export async function serve(data = tempDir('data'), home = tempDir('home')) {
  const wire = new Wire(path.join(dist, 'server/index.mjs'), [`--data-dir=${data}`, `--app-html=${html}`], { USERPROFILE: home, HOME: home });
  holding.push(() => wire.stop());
  const info = await wire.start();
  return { wire, data, home, info };
}
/** The page as the host reads it, and the boot record written into it. */
export async function page(wire: Wire) {
  const answer = await wire.request('resources/read', { uri: 'ui://paradise-tavern/stage.html' });
  const [content] = answer.contents as Record<string, any>[];
  return { content: content!, boot: JSON.parse(/__PT_BOOT__ = (\{.*?\});<\/script>/.exec(content!.text)![1]!) as { build: string; csp: Record<string, string[]> } };
}
export async function compiled(wire: Wire, job: string): Promise<JobView> { for (;;) { const view = await wire.app('job', { id: job }); if (view.state !== 'running') return view; await new Promise((resolve) => { setTimeout(resolve, 150); }); } }
/** Installs a card that was compiled elsewhere and opens a story on it. */
export async function opened(wire: Wire, dir: string, user = '林越'): Promise<{ pack: string; version: string; story: string }> {
  const done = await wire.tool('rp_compile_card', { path: dir });
  if (done.error) throw new Error(done.text);
  const { library } = await wire.app('sync', {});
  const pack = library!.packs.at(-1)!;
  const { id } = await wire.app('story.create', { packId: pack.id, user });
  return { pack: pack.id, version: pack.version, story: id };
}
