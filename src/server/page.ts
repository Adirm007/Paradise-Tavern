/** Serves the panel. Its outside domains are whatever the installed cards actually use, worked out each time it is opened. */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import type { ParadiseEngine } from '../core/engine';
import type { PackCsp } from '../shared/pack';

export const STAGE_URI = 'ui://paradise-tavern/stage.html';
export const STAGE_MIME = 'text/html;profile=mcp-app';
const SLOT = '"__PARADISE_BOOT__"';
const MISSING = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>乐园书库</title><body style="font:15px/1.8 system-ui;padding:32px">面板文件不在插件目录里。请在源码目录运行 <b>npm run deploy</b> 重新部署，再打开一次。</body></html>';

export class StagePage {
  private cached: { stamp: string; html: string; build: string } | null = null;
  constructor(private readonly engine: ParadiseEngine, private readonly file: string) {}

  private read(): { html: string; build: string } {
    if (!existsSync(this.file)) return { html: MISSING, build: 'missing' };
    const info = statSync(this.file);
    const stamp = `${info.mtimeMs}:${info.size}`;
    if (this.cached?.stamp !== stamp) { const html = readFileSync(this.file, 'utf8'); this.cached = { stamp, html, build: createHash('sha1').update(html).digest('hex').slice(0, 10) }; }
    return this.cached;
  }

  get build(): string { return this.read().build; }

  csp(): Partial<PackCsp> { return Object.fromEntries(Object.entries(this.engine.origins()).filter(([, list]) => (list as string[]).length)) as Partial<PackCsp>; }

  content() {
    const { html, build } = this.read();
    const csp = this.csp();
    const boot = JSON.stringify({ build, csp }).replace(/</g, '\\u003c');
    return { uri: STAGE_URI, mimeType: STAGE_MIME, text: html.replace(SLOT, () => boot), _meta: { ui: { prefersBorder: false, csp } } };
  }
}
