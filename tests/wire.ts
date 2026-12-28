/** A small MCP client over stdio: talks to the built server exactly as the host application does. */
import { spawn, type ChildProcess } from 'node:child_process';
import type { AppApi, AppOp, AppResult } from '../src/shared/api';

type Dict = Record<string, any>;
export interface ToolReply { text: string; error: boolean; data: Dict | undefined; content: Dict[] }

export class Wire {
  readonly child: ChildProcess;
  errors = '';
  private next = 1;
  private buffer = '';
  private readonly waiting = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();

  constructor(server: string, args: string[], env: Record<string, string> = {}) {
    // Whatever a test takes away stays with its own data, never among the real downloads.
    const data = args.find((item) => item.startsWith('--data-dir='))?.slice(11);
    this.child = spawn(process.execPath, [server, ...args], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, ...(data ? { PARADISE_DOWNLOADS: `${data}/downloads` } : {}), ...env } });
    this.child.stderr!.on('data', (chunk) => { this.errors += chunk; });
    this.child.stdout!.setEncoding('utf8');
    this.child.stdout!.on('data', (chunk: string) => { this.buffer += chunk; for (let at; (at = this.buffer.indexOf('\n')) >= 0;) { const line = this.buffer.slice(0, at); this.buffer = this.buffer.slice(at + 1); if (line.trim()) this.take(JSON.parse(line) as Dict); } });
    this.child.on('exit', () => { for (const wait of this.waiting.values()) wait.reject(new Error(`服务已退出：${this.errors.slice(-800)}`)); this.waiting.clear(); });
  }

  private take(message: Dict): void {
    const wait = this.waiting.get(message.id);
    if (!wait) return;
    this.waiting.delete(message.id);
    if (message.error) wait.reject(new Error(message.error.message)); else wait.resolve(message.result);
  }

  request(method: string, params: Dict = {}): Promise<Dict> { const id = this.next; this.next += 1; return new Promise((resolve, reject) => { this.waiting.set(id, { resolve, reject }); this.child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); }); }

  async start(): Promise<Dict> {
    const info = await this.request('initialize', { protocolVersion: '2025-06-18', capabilities: { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } }, clientInfo: { name: 'test', version: '1' } });
    this.child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    return info;
  }

  async tool(name: string, args: Dict = {}): Promise<ToolReply> {
    const result = await this.request('tools/call', { name, arguments: args });
    const content = (result.content ?? []) as Dict[];
    return { text: content.map((item) => item.text ?? '').join('\n'), error: Boolean(result.isError), data: result.structuredContent as Dict | undefined, content };
  }

  raw(op: string, args: Dict = {}): Promise<AppResult> { return this.tool('rp_app', { op, args }).then((reply) => reply.data as unknown as AppResult); }

  /** One panel operation, long answers put back together. */
  async app<K extends AppOp>(op: K, args: AppApi[K]['in']): Promise<AppApi[K]['out']> {
    const answer = await this.raw(op, args as Dict);
    if (!answer.ok) throw new Error(`${op}：${answer.error}`);
    if (!('parts' in answer) || !answer.parts) return (answer as { data: AppApi[K]['out'] }).data;
    let text = '';
    for (let index = 0; index < answer.parts.count; index += 1) text += await this.app('part', { id: answer.parts.id, index });
    return JSON.parse(text) as AppApi[K]['out'];
  }

  async upload(data: Buffer, name: string, piece = 300_000): Promise<string> {
    const id = `up-${Math.random().toString(16).slice(2)}`;
    const total = Math.max(1, Math.ceil(data.length / piece));
    for (let index = 0; index < total; index += 1) await this.app('upload', { id, index, total, name, data: data.subarray(index * piece, (index + 1) * piece).toString('base64') });
    return id;
  }

  stop(): Promise<void> { return new Promise((resolve) => { if (this.child.exitCode !== null) { resolve(); return; } this.child.on('exit', () => resolve()); this.child.stdin!.end(); setTimeout(() => this.child.kill(), 1500).unref(); }); }
}
