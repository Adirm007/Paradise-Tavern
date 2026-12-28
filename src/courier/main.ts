/** The courier. The application starts it next to itself and gives it, and nobody else here, the right to speak in a conversation. The panel's server asks it to carry a pass phrase; it carries nothing else and reads no conversation. */
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { resolveDataDir } from '../core/paths';
import { COURIER_FILE, type CourierCard } from '../shared/courier';
import { errandOf } from '../shared/phrases';
import { alive, Host, isModel, isTalk } from './host';

declare const __VERSION__: string;

const say = (text: string) => process.stdout.write(`[信使] ${text}\n`);
const host = new Host();
if (!host.able) { say('没有拿到宿主给的地址，这里没有可以送信的对话'); process.exit(0); }

const dataDir = resolveDataDir({ allowFallback: true });
const card: CourierCard = { address: '', key: randomBytes(24).toString('hex'), pid: process.pid, version: __VERSION__ };
const file = path.join(dataDir, COURIER_FILE);
const socket = path.join(dataDir, `courier-${process.pid}.sock`);
card.address = process.platform === 'win32' ? `\\\\.\\pipe\\paradise-tavern-${randomBytes(9).toString('hex')}` : socket.length < 100 ? socket : path.join(os.tmpdir(), `paradise-tavern-${process.pid}.sock`);

class Wrong extends Error {}
const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const talk = (value: unknown): string => { if (!isTalk(value)) throw new Wrong('对话编号不对'); return value; };
const model = (value: unknown): string => { const name = value ?? ''; if (!isModel(name)) throw new Wrong('模型名不对'); return name; };
const phrase = (value: unknown): string => { const line = text(value); if (!errandOf(line)) throw new Wrong('只送乐园书库自己的口令'); return line; };

const JOBS: Record<string, (input: Record<string, unknown>) => Promise<unknown>> = {
  '/hello': async () => ({ version: card.version }),
  '/look': (input) => host.look(talk(input.id)),
  '/recent': () => host.recent(24),
  '/models': (input) => host.models(input.refresh === true),
  '/send': async (input) => { await host.send({ to: talk(input.to), phrase: phrase(input.phrase), model: model(input.model) }); return true; },
  '/open': (input) => host.open({ phrase: phrase(input.phrase), title: text(input.title), model: model(input.model), project: text(input.project), environment: text(input.environment) }),
};

const server = http.createServer((request, reply) => {
  const answer = (status: number, body: object) => { const out = JSON.stringify(body); reply.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(out) }); reply.end(out); };
  const job = JOBS[request.url ?? ''];
  if (request.method !== 'POST' || request.headers['x-courier-key'] !== card.key || !job) { answer(403, { error: '不认得' }); request.resume(); return; }
  const parts: Buffer[] = [];
  request.on('data', (part: Buffer) => parts.push(part));
  request.on('end', () => {
    void (async () => {
      try { const input = JSON.parse(Buffer.concat(parts).toString('utf8') || '{}') as Record<string, unknown>; answer(200, { data: (await job(input)) ?? null }); } catch (error) {
        const { message } = error as Error;
        if (!(error instanceof Wrong)) say(`${request.url} 没有办成：${message}`);
        answer(error instanceof Wrong ? 400 : 502, { error: message });
      }
    })();
  });
});

/** Leaves word where the panel's server looks. Whoever came last is the one to ask. */
const announce = () => { mkdirSync(dataDir, { recursive: true }); const temp = `${file}.${process.pid}.tmp`; writeFileSync(temp, JSON.stringify(card), { mode: 0o600 }); renameSync(temp, file); };
const holder = (): number => { try { return Number((JSON.parse(readFileSync(file, 'utf8')) as CourierCard).pid); } catch { return 0; } };
const leave = (why: string) => { say(why); if (holder() === process.pid) rmSync(file, { force: true }); if (process.platform !== 'win32') rmSync(card.address, { force: true }); process.exit(0); };

/** The application may be gone without having said so. */
let silent = 0;
const [name = 'localhost', port = '0'] = (process.env.ANTIGRAVITY_LS_ADDRESS ?? '').split(/:(?=\d+$)/);
setInterval(() => {
  if (!alive(holder())) announce();
  const knock = net.connect({ host: name.replace(/^\[|\]$/g, ''), port: Number(port), timeout: 5000 });
  const done = (there: boolean) => { knock.destroy(); silent = there ? 0 : silent + 1; if (silent >= 3) leave('宿主已经不在了，收工'); };
  knock.once('connect', () => done(true)).once('timeout', () => done(false)).once('error', () => done(false));
}, 10_000);

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => leave('收工'));
if (process.platform !== 'win32') rmSync(card.address, { force: true });
server.on('error', (error) => { say(`开不了门：${error.message}`); process.exit(1); });
server.listen(card.address, () => { announce(); say(`上岗，${card.version}`); });
