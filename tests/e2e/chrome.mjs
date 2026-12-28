/** A small Chrome driver over the DevTools protocol: no dependency, one page at a time, every frame's errors collected. */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PLACES = [
  process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium',
];
export const findChrome = () => PLACES.find((item) => item && existsSync(item)) ?? null;
export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class Chrome {
  // Sandboxed srcdoc views may have their own renderer. Context numbers
  // are local to a CDP session, even when both documents use the same URL.
  subframes = new Map();
  /** `offline`: nothing outside this machine can be reached, so a test never depends on somebody's site. */
  static async launch({ width = 1280, height = 820, scale = 1, offline = false } = {}) {
    const file = findChrome();
    if (!file) throw new Error('没有找到 Chrome 或 Edge，可用 CHROME_PATH 指定');
    const profile = mkdtempSync(path.join(os.tmpdir(), 'pt-chrome-'));
    const child = spawn(file, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking', '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--hide-scrollbars=false', ...(offline ? ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1'] : []), `--window-size=${width},${height}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
    const address = await new Promise((resolve, reject) => {
      let text = '';
      const timer = setTimeout(() => reject(new Error(`Chrome 没有启动：${text.slice(0, 400)}`)), 30_000);
      child.stderr.on('data', (chunk) => { text += chunk; const found = /ws:\/\/[^\s]+/.exec(text); if (found) { clearTimeout(timer); resolve(found[0]); } });
      child.on('exit', () => reject(new Error(`Chrome 提前退出：${text.slice(0, 400)}`)));
    });
    const browser = new Chrome(child, profile);
    await browser.connect(address);
    await browser.open(width, height, scale);
    return browser;
  }

  constructor(child, profile) { this.child = child; this.profile = profile; this.seq = 0; this.waiting = new Map(); this.log = []; this.frames = new Map(); this.contexts = new Map(); this.requests = []; this.responses = new Map(); this.stock = []; }

  async connect(address) {
    this.socket = new WebSocket(address);
    await new Promise((resolve, reject) => { this.socket.addEventListener('open', resolve, { once: true }); this.socket.addEventListener('error', () => reject(new Error('DevTools 连接失败')), { once: true }); });
    this.socket.addEventListener('message', (event) => this.receive(JSON.parse(event.data)));
  }

  receive(message) {
    if (message.id) {
      const entry = this.waiting.get(message.id);
      this.waiting.delete(message.id);
      if (message.error) entry?.reject(new Error(`${entry.method}: ${message.error.message}`));
      else entry?.resolve(message.result);
      return;
    }
    const { method, params } = message;
    if (method === 'Target.attachedToTarget' && params.targetInfo.type === 'iframe') {
      const { sessionId, targetInfo } = params;
      this.subframes.set(sessionId, targetInfo);
      for (const domain of ['Runtime', 'Log']) this.send(domain + '.enable', {}, sessionId).catch(error => {
        if (this.subframes.has(sessionId)) this.log.push({ level: 'exception', text: error.message, at: Date.now(), url: targetInfo.url, line: 0 });
      });
    } else if (method === 'Target.detachedFromTarget') {
      this.subframes.delete(params.sessionId);
      for (const [frame, ctx] of this.contexts) if (ctx.session === params.sessionId) this.contexts.delete(frame);
    } else if (method === 'Runtime.consoleAPICalled') {
      const text = params.args.map((arg) => (arg.value !== undefined ? (typeof arg.value === 'string' ? arg.value : JSON.stringify(arg.value)) : arg.description ?? arg.type)).join(' ');
      this.log.push({ level: params.type, text, at: Date.now(), url: params.stackTrace?.callFrames?.[0]?.url ?? '', line: params.stackTrace?.callFrames?.[0]?.lineNumber ?? 0 });
    } else if (method === 'Runtime.exceptionThrown') {
      const detail = params.exceptionDetails;
      this.log.push({ level: 'exception', text: `${detail.text} ${detail.exception?.description ?? detail.exception?.value ?? ''}`.trim(), at: Date.now(), url: detail.url ?? '', line: detail.lineNumber ?? 0 });
    } else if (method === 'Log.entryAdded') this.log.push({ level: `log:${params.entry.level}`, text: `${params.entry.text} ${params.entry.url ?? ''}`.trim(), at: Date.now(), url: params.entry.url ?? '', line: params.entry.lineNumber ?? 0 });
    else if (method === 'Runtime.executionContextCreated') { const { context } = params; if (context.auxData?.isDefault) this.contexts.set(context.auxData.frameId, { id: context.id, session: message.sessionId }); }
    else if (method === 'Runtime.executionContextDestroyed' || method === 'Runtime.executionContextsCleared') {
      for (const [frame, ctx] of this.contexts) if (ctx.session === message.sessionId && (method === 'Runtime.executionContextsCleared' || ctx.id === params.executionContextId)) this.contexts.delete(frame);
    }
    else if (method === 'Network.requestWillBeSent') { this.requests.push({ url: params.request.url, id: params.requestId }); }
    else if (method === 'Network.responseReceived') this.responses.set(params.requestId, params.response.status);
    else if (method === 'Fetch.requestPaused') void this.answer(params);
    else if (method === 'Network.loadingFailed') { const request = this.requests.find((item) => item.id === params.requestId); if (request) request.failed = params.blockedReason ?? params.errorText; }
  }

  send(method, params = {}, session = this.session) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject, method });
      this.socket.send(JSON.stringify({ id, method, params, ...(session ? { sessionId: session } : {}) }));
    });
  }

  async open(width, height, scale) {
    const { targetId } = await this.send('Target.createTarget', { url: 'about:blank' }, null);
    const { sessionId } = await this.send('Target.attachToTarget', { targetId, flatten: true }, null);
    this.session = sessionId;
    await this.send('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false, filter: [{ type: 'iframe' }] });
    await Promise.all(['Page', 'Runtime', 'Log', 'Network', 'DOM'].map((domain) => this.send(`${domain}.enable`)));
    await this.size(width, height, scale);
  }

  size(width, height, scale = 1) { return this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false }); }

  async goto(url) { this.log.length = 0; this.requests.length = 0; await this.send('Page.navigate', { url }); }

  async tree() {
    const list = [];
    const walk = (node, depth) => { list.push({ id: node.frame.id, name: node.frame.name ?? '', url: node.frame.url, depth }); (node.childFrames ?? []).forEach((child) => walk(child, depth + 1)); };
    walk((await this.send('Page.getFrameTree')).frameTree, 0);
    for (const [session, target] of this.subframes) {
      const parent = list.find(frame => frame.id === target.parentFrameId);
      if (!parent || list.some(frame => frame.id === target.targetId)) continue;
      const { frameTree } = await this.send('Page.getFrameTree', {}, session);
      walk(frameTree, parent.depth + 1);
    }
    return list;
  }

  /** `where`: a frame name, or a test on the frame list; the top page when left out. */
  async context(where) {
    const frames = await this.tree();
    const frame = where === undefined ? frames[0] : typeof where === 'function' ? frames.find(where) : frames.find((item) => item.name === where);
    if (!frame) throw new Error(`没有这个框架：${where}（现有：${frames.map((item) => item.name || item.url.slice(0, 60)).join(' | ')}）`);
    const id = this.contexts.get(frame.id);
    if (!id) throw new Error(`框架还没有执行环境：${frame.name || frame.url.slice(0, 80)}`);
    return id;
  }

  async eval(code, where, { user = false } = {}) {
    const source = typeof code === 'function' ? `(${code})()` : code;
    const { id, session } = await this.context(where);
    const result = await this.send('Runtime.evaluate', { expression: source, contextId: id, awaitPromise: true, returnByValue: true, userGesture: user }, session);
    if (result.exceptionDetails) throw new Error(`页面执行出错：${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}\n${source.slice(0, 300)}`);
    return result.result.value;
  }

  async until(code, where, { timeout = 15_000, every = 80, what = '' } = {}) {
    const end = Date.now() + timeout;
    let last = '';
    while (Date.now() < end) {
      try { const value = await this.eval(code, where); if (value) return value; } catch (error) { last = error.message; }
      await wait(every);
    }
    throw new Error(`等待超时：${what || String(code).slice(0, 200)}${last ? `\n${last}` : ''}`);
  }

  /** Plays a site that exists only in a test card: `reply(url)` gives `{ type, body }`, or nothing for "not there". */
  async pretend(urlPattern, reply) { this.stock.push(reply); await this.send('Fetch.enable', { patterns: [{ urlPattern }] }); }
  async answer({ requestId, request }) {
    const found = this.stock.map((reply) => reply(request.url)).find(Boolean);
    const headers = [{ name: 'access-control-allow-origin', value: '*' }, ...(found ? [{ name: 'content-type', value: found.type }] : [])];
    await this.send('Fetch.fulfillRequest', { requestId, responseCode: found ? 200 : 404, responseHeaders: headers, body: found ? Buffer.from(found.body).toString('base64') : '' }).catch(() => undefined);
  }

  /** Puts files into a file input, as if they had been chosen in the system's dialog. */
  async files(code, where, files) {
    const { id, session } = await this.context(where);
    const { result, exceptionDetails } = await this.send('Runtime.evaluate', { expression: code, contextId: id }, session);
    if (exceptionDetails || !result.objectId) throw new Error(`没有找到文件输入框：${code.slice(0, 200)}`);
    await this.send('DOM.setFileInputFiles', { files, objectId: result.objectId }, session);
  }

  async picture(options = {}) { return Buffer.from((await this.send('Page.captureScreenshot', { format: 'png', ...options })).data, 'base64'); }
  async shot(file, clip) { writeFileSync(file, await this.picture(clip ? { clip: { scale: 1, ...clip } } : {})); return file; }

  /** Presses, moves in steps the way a hand does, and lets go. */
  async drag(from, to, steps = 8) {
    const at = (type, x, y, more = {}) => this.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...more });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y });
    await at('mousePressed', from.x, from.y);
    for (let step = 1; step <= steps; step += 1) await at('mouseMoved', from.x + (to.x - from.x) * step / steps, from.y + (to.y - from.y) * step / steps);
    await at('mouseReleased', to.x, to.y);
  }
  async click(x, y) {
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await this.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1 });
  }

  type(text) { return this.send('Input.insertText', { text }); }
  async key(key, code = key, windowsVirtualKeyCode = 0, { alt = false, ctrl = false, shift = false } = {}) {
    const modifiers = Number(alt) + Number(ctrl) * 2 + Number(shift) * 8;
    for (const type of ['keyDown', 'keyUp']) await this.send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode, modifiers });
  }

  errors() { return this.log.filter((item) => ['error', 'exception', 'log:error', 'assert'].includes(item.level)); }

  async close() {
    try { await this.send('Browser.close', {}, null); } catch { /* already gone */ }
    await wait(300);
    if (this.child.exitCode === null) this.child.kill();
    await wait(200);
    try { rmSync(this.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* Windows may hold the profile a moment longer */ }
  }
}
