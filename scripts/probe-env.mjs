// Run with node scripts/probe-env.mjs. No player data or inherited host credentials in children.
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir, release } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const server = fileURLToPath(new URL('../dist/server/index.mjs', import.meta.url));
const courier = fileURLToPath(new URL('../dist/courier/main.mjs', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'pt-baseline-'));
const data = join(root, 'data');
const names = Object.keys(process.env);
const present = key => names.some(name => process.platform === 'win32' ? name.toUpperCase() === key : name === key);
const env = {
  ...Object.fromEntries(names.filter(k => /^(SystemRoot|WINDIR|PATH|ComSpec|PATHEXT)$/i.test(k)).map(k => [k, process.env[k]])),
  HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root, TMP: root, TEMP: root, TMPDIR: root,
  PARADISE_DATA_DIR: data, PLUGIN_DATA: data, PARADISE_DOWNLOADS: join(root, 'downloads'),
};
const options = { env, cwd: root, windowsHide: true };
const log = (probe, fields) => console.log(JSON.stringify({ probe, ...fields }));
function check(ok, label) {
  if (!ok) throw new Error(label);
}

function sqlite() {
  const file = join(root, 'fts.db');
  const db = new DatabaseSync(file);
  try {
    const version = db.prepare('SELECT sqlite_version() v').get().v;
    const mode = db.prepare('PRAGMA journal_mode=WAL').get().journal_mode;
    db.exec("CREATE VIRTUAL TABLE idx USING fts5(body); INSERT INTO idx VALUES ('probe marker')");
    const reader = new DatabaseSync(file, { readOnly: true });
    try {
      const hits = reader.prepare("SELECT count(*) n FROM idx WHERE idx MATCH 'marker'").get().n;
      log('sqlite', { version, mode, hits, walFile: existsSync(file + '-wal') });
      check(hits === 1 && mode === 'wal', 'fts-wal');
      check(existsSync(file + '-wal'), 'wal-file');
    } finally { reader.close(); }
  } finally { db.close(); }
}

async function tree() {
  if (process.platform !== 'win32') return log('taskkill', { skipped: true });
  const parent = spawn(process.execPath, ['-e', `
    const child = require('node:child_process').spawn(process.execPath,
      ['-e', "process.stdin.resume();process.stdout.write('ready')"], {windowsHide:true});
    child.stdout.once('data', () => process.send(child.pid));
    process.on('disconnect', () => child.stdin.end());
  `], { ...options, stdio: ['ignore','ignore','ignore','ipc'] });
  const ended = once(parent, 'close');
  let pid;
  const alive = id => {
    try { process.kill(id, 0); return true; }
    catch (e) { if (e.code === 'ESRCH') return false; throw e; }
  };
  try {
    [pid] = await Promise.race([once(parent, 'message'), ended.then(() => { throw Error('tree-start'); })]);
    check(alive(parent.pid) && alive(pid), 'tree-ready');
    const kill = spawnSync(join(env.SystemRoot ?? process.env.SystemRoot, 'System32', 'taskkill.exe'),
      ['/PID', String(parent.pid), '/T', '/F'], options);
    check(kill.status === 0, 'taskkill');
    await ended;
    const gone = !alive(parent.pid) && !alive(pid);
    log('taskkill', { status: kill.status, gone });
    check(gone, 'descendant');
  } finally {
    if (parent.connected) parent.disconnect();
    if (pid && alive(pid)) process.kill(pid);
    await ended;
  }
}

async function session(run) {
  const isolated = spawnSync(process.execPath, ['-e',
    "process.exit(require('node:os').homedir() === process.cwd() ? 0 : 1)"], options);
  check(isolated.status === 0, 'home');
  const child = spawn(process.execPath, [server, '--data-dir=' + data],
    { ...options, stdio: ['pipe','pipe','ignore'] });
  const ended = once(child, 'close');
  const lines = createInterface({ input: child.stdout });
  const pending = new Map();
  let id = 0, cancelId, cancelledReply = 'none';
  const fail = () => {
    for (const item of pending.values()) item.reject(Error('transport'));
    pending.clear();
  };
  child.stdin.on('error', fail);
  lines.on('close', fail);
  lines.on('line', line => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { fail(); return; }
    if (msg.id === cancelId && cancelId !== undefined) {
      cancelledReply = msg.error ? 'error' : 'result';
      return;
    }
    const item = pending.get(msg.id);
    if (!item) return;
    pending.delete(msg.id);
    if (msg.error) item.reject(Error('rpc'));
    else item.resolve(msg.result);
  });
  function send(method, params, requestId) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params, id: requestId }) + '\n');
  }
  const request = (method, params = {}) => new Promise((resolve, reject) => {
    pending.set(++id, { resolve, reject });
    send(method, params, id);
  });
  const params = (op, args = {}) => ({ name: 'rp_app', arguments: { op, args } });
  const raw = async (op, args) => (await request('tools/call', params(op, args))).structuredContent;
  async function read() {
    const answer = await raw('sync');
    check(answer?.ok, 'sync');
    if (!answer.parts) return { library: answer.data.library, count: 0 };
    const { id, count } = answer.parts;
    const pieces = [];
    for (let index = 0; index < count; index++) {
      const part = await raw('part', { id, index });
      check(part?.ok && typeof part.data === 'string', 'part');
      pieces.push(part.data);
    }
    return { library: JSON.parse(pieces.join('')).library, count, id };
  }
  async function cancel() {
    cancelId = ++id;
    send('tools/call', params('sync'), cancelId);
    send('notifications/cancelled', { requestId: cancelId, reason: 'probe' });
    await request('ping');
    log('cancel', { ping: true, replyAtPing: cancelledReply });
  }
  try {
    const hello = await request('initialize', {
      protocolVersion: '2025-06-18', clientInfo: { name: 'probe', version: '1' },
      capabilities: { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } },
    });
    send('notifications/initialized', {});
    const { tools } = await request('tools/list');
    const status = await request('tools/call', { name: 'rp_status', arguments: {} });
    const visible = status.content.some(c => c.type === 'text' && c.text?.length);
    const toolNames = tools.map(tool => tool.name).sort();
    log('mcp', { protocol: hello.protocolVersion, version: hello.serverInfo.version, tools: tools.length, toolNames, visible });
    check(new Set(toolNames).size === tools.length && ['rp_status', 'rp_app', 'rp_compile_card', 'rp_begin_turn',
      'rp_check', 'rp_commit_turn', 'rp_new_story'].every(name => toolNames.includes(name)), 'tools');
    check(visible && !status.isError, 'status');
    await run({ raw, read, cancel });
  } finally {
    child.stdin.end();
    const [code] = await ended;
    log('close', { code, ...(cancelId && { cancelledReply }) });
    check(code === 0, 'mcp-close');
  }
}

async function mcp() {
  check(existsSync(server), 'missing server build');
  log('build', { sha256: createHash('sha256').update(readFileSync(server)).digest('hex') });
  const key = 'ui.probe';
  const value = '验🌐'.repeat(150000) + 'end';
  let previous;
  await session(async ({ raw, read, cancel }) => {
    const initial = await read();
    check(resolve(initial.library.paths.data) === resolve(data), 'directory');
    check((await raw('pref', { key, value: 'first' }))?.ok, 'pref');
    const visible = (await read()).library.prefs[key] === 'first';
    log('pref', { isolated: true, visible });
    check(visible, 'visibility');
    check((await raw('pref', { key, value }))?.ok, 'large-pref');
    const { library, count, id } = await read();
    previous = id;
    const exact = library.prefs[key] === value;
    log('parts', { bytes: Buffer.byteLength(value), count, exact });
    check(exact, 'reassembly');
    check(count > 1 && id, 'segmentation');
    await cancel();
  });
  await session(async ({ raw, read }) => {
    const stale = previous && await raw('part', { id: previous, index: 0 });
    const { library, count } = await read();
    const persisted = library.prefs[key] === value;
    log('reconnect', { staleOk: stale?.ok, errorField: typeof stale?.error, count, persisted });
    check(persisted, 'restart');
    check(stale?.ok === false && typeof stale.error === 'string', 'expired-parts');
  });
}

function sidecar() {
  const keys = ['ANTIGRAVITY_LS_ADDRESS', 'ANTIGRAVITY_CSRF_TOKEN', 'ANTIGRAVITY_AGENTAPI_EXE', 'PLUGIN_DATA'];
  log('host', { present: Object.fromEntries(keys.map(key => [key, present(key)])) });
  check(existsSync(courier), 'missing courier build');
  const result = spawnSync(process.execPath, [courier], { ...options, encoding: 'utf8' });
  const noHost = result.stdout?.includes('没有拿到宿主给的地址');
  const announced = existsSync(join(data, 'courier.json'));
  log('courier', { sha256: createHash('sha256').update(readFileSync(courier)).digest('hex'),
    isolated: true, code: result.status, noHost, announced });
  check(result.status === 0 && noHost && !announced, 'courier-without-host');
}

// Emit only known protocol keys, never strings, vectors, URLs, headers or raw errors.
const known = new Set(('object model data embedding embeddings index results score relevance_score document id meta usage billed_units input_tokens output_tokens prompt_tokens total_tokens search_units tokens error errors message type code param detail status request_id').split(' '));
function shape(value) {
  if (Array.isArray(value)) return { length: value.length, item: value.length ? shape(value[0]) : null };
  if (!value || typeof value !== 'object') return value === null ? null : typeof value;
  return Object.fromEntries(Object.entries(value).map(([key, v]) => [known.has(key) ? key : '_', shape(v)]));
}
async function external(kind) {
  log(kind, { endpoint: present(kind + '_URL'), credential: present(kind + '_API_KEY'),
    payload: present(kind + '_PROBE_JSON'), model: present(kind + '_MODEL') });
  if (!process.argv.includes('--external')) return;
  const get = suffix => process.env[kind + '_' + suffix];
  const url = get('URL'), key = get('API_KEY'), body = get('PROBE_JSON');
  if (!url || !body) return;
  check(new URL(url).protocol === 'https:', 'https');
  JSON.parse(body);
  for (const [sample, payload] of [['valid', body], ['empty', '{}']]) {
    const response = await fetch(url, {
      method: 'POST', redirect: 'error', body: payload,
      headers: { 'Content-Type': 'application/json', ...(key && { Authorization: 'Bearer ' + key }) },
    });
    const text = await response.text();
    let fields = text.length ? 'non-json' : 'empty';
    try { fields = shape(JSON.parse(text)); } catch { /* never print the raw response */ }
    log(kind, { sample, status: response.status, fields });
  }
}

try {
  log('environment', { node: process.version, platform: process.platform, release: release(), arch: process.arch,
    dedicatedVariables: names.filter(k => /embed|rerank/i.test(k)).length });
  for (const probe of [sqlite, tree, mcp, sidecar, ...['EMBEDDING','RERANK'].map(kind => () => external(kind))]) {
    try { await probe(); }
    catch (error) {
      log(probe.name || 'external', { failed: true, line: error.stack?.match(/probe-env\.mjs:(\d+)/)?.[1],
        ...(error.stack?.includes('at check (') && { check: error.message }) });
      process.exitCode = 1;
    }
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
