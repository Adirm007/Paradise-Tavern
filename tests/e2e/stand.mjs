/** Stands in for the host application: serves the panel under the same policy, relays its tool calls to the real server. */
import { build } from 'esbuild';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Wire } from '../wire.ts';
import { Chrome } from './chrome.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const URI = 'ui://paradise-tavern/stage.html';

const HOST = `
import { AppBridge, PostMessageTransport } from '@modelcontextprotocol/ext-apps/app-bridge';
const state = window.host = { messages: [], links: [], calls: [], ready: false, other: [] };
const post = async (url, body) => { const reply = await fetch(url, { method: 'POST', body: JSON.stringify(body) }); const data = await reply.json(); if (data.failure) throw new Error(data.failure); return data; };
state.open = async ({ port, global = false, theme = 'dark' }) => {
  document.querySelector('iframe')?.remove();
  Object.assign(state, { ready: false });
  const frame = document.createElement('iframe');
  frame.name = 'panel';
  // Exactly what the application sets: no popups, no downloads, no blocking dialogs.
  frame.sandbox = 'allow-scripts allow-same-origin allow-forms';
  frame.allow = 'autoplay; clipboard-write; fullscreen';
  document.body.append(frame);
  const bridge = new AppBridge(null, { name: 'stand', version: '1' }, { openLinks: {}, serverTools: {}, logging: {}, ...(global ? {} : { message: { text: {} } }) }, { hostContext: { theme, displayMode: 'inline', platform: 'desktop' } });
  bridge.oncalltool = async (params) => { state.calls.push(params.arguments?.op ?? params.name); return post('/call', params); };
  bridge.onmessage = async (params) => { state.messages.push({ text: params.content?.[0]?.text, meta: params._meta }); return {}; };
  bridge.onopenlink = async ({ url }) => { state.links.push(url); return {}; };
  bridge.oninitialized = async () => { state.ready = true; await bridge.sendToolInput({ arguments: {} }); await bridge.sendToolResult(await post('/call', { name: 'rp_open_stage', arguments: {} })); };
  addEventListener('message', (event) => { const { method, params, id } = event.data ?? {}; if (method === 'com.google.antigravity/toggle-aux-pane') { state.other.push(params); event.source.postMessage({ jsonrpc: '2.0', id, result: {} }, '*'); } });
  await bridge.connect(new PostMessageTransport(frame.contentWindow, frame.contentWindow));
  frame.src = 'http://' + location.hostname + ':' + port + '/panel?' + Date.now();
};
`;

const policy = (csp = {}) => {
  const more = (list = []) => (list.length ? ` ${list.join(' ')}` : '');
  return ["default-src 'none'", `script-src 'unsafe-inline'${more(csp.resourceDomains)}`, `style-src 'unsafe-inline'${more(csp.resourceDomains)}`, `img-src data: blob:${more(csp.resourceDomains)}`, `font-src data:${more(csp.resourceDomains)}`, `media-src data: blob:${more(csp.resourceDomains)}`, csp.connectDomains?.length ? `connect-src${more(csp.connectDomains)}` : "connect-src 'none'", csp.frameDomains?.length ? `frame-src${more(csp.frameDomains)}` : "frame-src 'none'", csp.baseUriDomains?.length ? `base-uri${more(csp.baseUriDomains)}` : "base-uri 'none'", "form-action 'none'", "object-src 'none'"].join('; ');
};
const listen = (handler) => new Promise((resolve) => { const server = http.createServer(handler).listen(0, '127.0.0.1', () => resolve(server)); });
const bodyOf = (request) => new Promise((resolve) => { const parts = []; request.on('data', (part) => parts.push(part)); request.on('end', () => resolve(Buffer.concat(parts).toString('utf8'))); });

export class Stand {
  static async start({ data, home, server = path.join(root, 'dist/server/index.mjs'), html = path.join(root, 'dist/ui/index.html'), width = 1280, height = 820, scale = 1, offline = false }) {
    const stand = new Stand();
    stand.wire = new Wire(server, [`--data-dir=${data}`, `--app-html=${html}`], home ? { USERPROFILE: home, HOME: home } : {});
    await stand.wire.start();
    const script = (await build({ stdin: { contents: HOST, resolveDir: root, loader: 'js' }, bundle: true, write: false, format: 'iife', platform: 'browser' })).outputFiles[0].text;
    stand.panel = await listen(async (_request, reply) => { const { contents: [page] } = await stand.wire.request('resources/read', { uri: URI }); stand.csp = page._meta?.ui?.csp ?? {}; reply.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': policy(stand.csp) }); reply.end(page.text); });
    stand.front = await listen(async (request, reply) => {
      if (request.url === '/call') { let answer; try { answer = await stand.wire.request('tools/call', JSON.parse(await bodyOf(request))); } catch (error) { answer = { failure: error.message }; } reply.writeHead(200, { 'content-type': 'application/json' }); reply.end(JSON.stringify(answer)); return; }
      if (request.url !== '/') { reply.writeHead(404); reply.end(); return; }
      reply.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      reply.end(`<!doctype html><html><head><title>host</title><link rel="icon" href="data:,"><style>html,body{margin:0;height:100%;background:#111}iframe{display:block;border:0;width:100%;height:100%}</style></head><body><script>${script.replace(/<\/script/g, '<\\/script')}</script></body></html>`);
    });
    stand.chrome = await Chrome.launch({ width, height, scale, offline });
    return stand;
  }
  async open(options = {}) { await this.chrome.goto(`http://127.0.0.1:${this.front.address().port}/`); await this.chrome.until('window.host && true'); await this.chrome.eval(`host.open(${JSON.stringify({ port: this.panel.address().port, ...options })})`); await this.chrome.until('host.ready', undefined, { timeout: 30_000, what: '面板没有连上宿主' }); }
  /** Runs code in the panel. */
  ui(code, options) { return this.chrome.eval(code, 'panel', options); }
  until(code, options) { return this.chrome.until(code, 'panel', options); }
  /** Runs code in the card's own page inside the panel. */
  card(code, options) { return this.chrome.eval(code, (frame) => frame.name.startsWith('pt-page-'), options); }
  untilCard(code, options) { return this.chrome.until(code, (frame) => frame.name.startsWith('pt-page-'), options); }
  messages() { return this.chrome.eval('host.messages'); }
  async stop() { await this.chrome.close(); this.panel.close(); this.front.close(); this.panel.closeAllConnections?.(); this.front.closeAllConnections?.(); await this.wire.stop(); }
}
