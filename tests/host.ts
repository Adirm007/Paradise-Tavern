/** Stands in for the application's side of the courier: conversations, the service that lists and opens them, and the program that speaks in them. Only what the application documents. */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';

export interface Said { text: string; model: string; asUser: boolean; /** What the plugin's hook told the agent before it read the line. */ told: string; /** The hook ended the run before the model was asked. */ over?: true }
export interface FakeTalk { id: string; title: string; model: string; project: string; environment: string; archived: boolean; state: 'RUN_STATE_IDLE' | 'RUN_STATE_RUNNING'; at: number; said: Said[]; /** Busy with something else: lines wait here instead of being read. */ queue?: { text: string; model: string }[] }

/** Relevant fields from Antigravity 2.43.1 GetAvailableModels. Agent order differs from thinking-level order. */
function catalog() {
  const three = [
    { thinkingSuffix: 'low', thinkingDisplayName: 'Low' },
    { thinkingSuffix: 'medium', thinkingDisplayName: 'Medium' },
    { thinkingSuffix: 'high', thinkingDisplayName: 'High' },
  ];
  const four = [...three, { thinkingSuffix: 'xhigh', thinkingDisplayName: 'Extra High' }];
  const groupedModels = {
    'gemini-4-neon': { displayName: 'Gemini Neon', supportedThinkingLevels: four },
    'gemini-4-carbon': { displayName: 'Gemini Carbon', supportedThinkingLevels: three },
    'gemini-helium': { displayName: 'Gemini Helium', supportedThinkingLevels: four },
    'gemini-4-hydrogen': { displayName: 'Gemini Hydrogen', supportedThinkingLevels: four },
    'claude-opus-5-5': { displayName: 'Claude Opus 5.5', supportedThinkingLevels: three },
    'claude-sonnet-5-5': { displayName: 'Claude Sonnet 5.5', supportedThinkingLevels: three },
  };
  const models: Record<string, { displayName: string; disabled?: boolean; isInternal?: boolean }> = {
    'gemini-4-neon-high': { displayName: 'Gemini Neon (High)' },
    'gemini-4-neon-xhigh': { displayName: 'Gemini Neon (XHigh)' },
    'gemini-4-neon-medium': { displayName: 'Gemini Neon (Medium)' },
    'gemini-4-neon-low': { displayName: 'Gemini Neon (Low)' },
    'gemini-4-carbon-medium': { displayName: 'Gemini Carbon (Medium)' },
    'gemini-4-carbon-high': { displayName: 'Gemini Carbon (High)' },
    'gemini-4-carbon-low': { displayName: 'Gemini Carbon (Low)' },
    'gemini-helium-high': { displayName: 'Gemini Helium (High)' },
    'gemini-helium-xhigh': { displayName: 'Gemini Helium (XHigh)' },
    'gemini-helium-medium': { displayName: 'Gemini Helium (Medium)' },
    'gemini-helium-low': { displayName: 'Gemini Helium (Low)' },
    'gemini-4-hydrogen-high': { displayName: 'Gemini Hydrogen (High)' },
    'gemini-4-hydrogen-xhigh': { displayName: 'Gemini Hydrogen (XHigh)' },
    'gemini-4-hydrogen-medium': { displayName: 'Gemini Hydrogen (Medium)' },
    'gemini-4-hydrogen-low': { displayName: 'Gemini Hydrogen (Low)' },
    'gemini-pro-orchestrator-neon': { displayName: 'Orchestrator (Neon)' },
    'gemini-pro-orchestrator': { displayName: 'Orchestrator (Carbon)' },
    'claude-opus-5-5-low': { displayName: 'Claude Opus 5.5 (Low)' },
    'claude-opus-5-5-medium': { displayName: 'Claude Opus 5.5 (Medium)' },
    'claude-opus-5-5-high': { displayName: 'Claude Opus 5.5 (High)' },
    'claude-sonnet-5-5-low': { displayName: 'Claude Sonnet 5.5 (Low)' },
    'claude-sonnet-5-5-medium': { displayName: 'Claude Sonnet 5.5 (Medium)' },
    'claude-sonnet-5-5-high': { displayName: 'Claude Sonnet 5.5 (High)' },
  };
  return { models, groupedModels, defaultAgentModelId: 'gemini-4-neon-high', agentModelSorts: [{ displayName: 'Recommended', groups: [{ modelIds: Object.keys(models) }] }] };
}

/** The application puts a program next to its side processes; here it is a script that passes its words on. Named without an ending, so `node agentapi …` runs it. */
const PROGRAM = `const http = require('node:http');
const [host, port] = process.env.ANTIGRAVITY_LS_ADDRESS.split(':');
const body = JSON.stringify(process.argv.slice(2));
const request = http.request({ host, port, path: '/agentapi', method: 'POST', headers: { 'x-antigravity-csrf-token': process.env.ANTIGRAVITY_CSRF_TOKEN, 'content-length': Buffer.byteLength(body) } }, (reply) => { let text = ''; reply.setEncoding('utf8'); reply.on('data', (part) => { text += part; }); reply.on('end', () => { process.stdout.write(text); process.exitCode = JSON.parse(text).error ? 1 : 0; }); });
request.end(body);
`;

export class FakeHost {
  readonly talks = new Map<string, FakeTalk>();
  readonly key = randomUUID().replaceAll('-', '');
  /** Everything asked of it, in order. */
  readonly asked: string[] = [];
  /** Set to make the next requests fail the way the application would. */
  refuse = '';
  /** Set to have the courier taken away while it is out on its next errand. */
  snatch = false;
  /** Models it has; anything else asked for by name is answered by its quickest one. */
  models = ['gemini-4-carbon-high', 'gemini-helium-medium'];
  modelCatalog = catalog();
  modelFailure: { status: number; data: object } | null = null;
  useModelCatalog(): void { this.models = [...new Set([...this.models, ...Object.keys(this.modelCatalog.models)])]; }
  readonly data: string;
  readonly dist: string;
  readonly folder: string;
  private server: http.Server | null = null;
  private child: ChildProcess | null = null;
  log = '';

  constructor(input: { data: string; dist: string; folder: string }) { this.data = input.data; this.dist = input.dist; this.folder = input.folder; }

  add(title: string, more: Partial<FakeTalk> = {}): FakeTalk {
    const talk: FakeTalk = { id: randomUUID(), title, model: this.models[0]!, project: '', environment: '', archived: false, state: 'RUN_STATE_IDLE', at: Date.now(), said: [], ...more };
    this.talks.set(talk.id, talk);
    return talk;
  }

  /** A line arrives: the plugin's hook sees it first, exactly as the application calls it. */
  hear(id: string, text: string, { model = '', asUser = true, invocationNum = 0 } = {}): Said {
    const talk = this.talks.get(id)!;
    if (model) talk.model = { pro: this.models[0]!, flash: this.models[1]!, flash_lite: this.models[1]! }[model] ?? (this.models.includes(model) ? model : this.models[1]!);
    talk.at = Date.now();
    const said = { text, model: talk.model, asUser, ...this.before(talk, text, invocationNum) };
    talk.said.push(said);
    return said;
  }
  private hook(name: string, event: object): Record<string, any> { const run = spawnSync(process.execPath, [path.join(this.dist, `hooks/${name}.mjs`)], { input: JSON.stringify(event), encoding: 'utf8', env: { ...process.env, PLUGIN_DATA: this.data } }); return JSON.parse(run.stdout || '{}') as Record<string, any>; }
  private common(talk: FakeTalk, text: string) { return { conversationId: talk.id, rootConversationId: talk.id, modelName: talk.model, lastUserInput: text, workspacePaths: [], transcriptPath: '' }; }
  private before(talk: FakeTalk, text: string, invocationNum: number): Pick<Said, 'told' | 'over'> { const out = this.hook('pre-invocation', { hookEventName: 'PreInvocation', invocationNum, ...this.common(talk, text) }); return { told: out.injectSteps?.[0]?.systemMessage.systemMessage ?? '', ...(out.terminationBehavior === 'terminate' ? { over: true as const } : {}) }; }
  /** The agent has used a tool, and its model is about to be asked again. */
  next(id: string, invocationNum = 1): Pick<Said, 'told' | 'over'> { const talk = this.talks.get(id)!; return this.before(talk, talk.said.at(-1)!.text, invocationNum); }
  /** The model answered in words and called nothing more. What the plugin's hook has to say about that. */
  finish(id: string, more: object = {}): string { const talk = this.talks.get(id)!; return String(this.hook('stop-guard', { hookEventName: 'Stop', executionNum: 0, terminationReason: 'NO_TOOL_CALL', fullyIdle: true, continuationActive: false, ...this.common(talk, talk.said.at(-1)!.text), ...more }).reason ?? ''); }

  private view(talk: FakeTalk): object { return { id: talk.id, metadata: { projectId: talk.project, environmentId: talk.environment }, annotations: { title: talk.title, ...(talk.archived ? { archived: true } : {}) }, state: { summary: '', runState: talk.state, updateTime: new Date(talk.at).toISOString() } }; }

  private serve(method: string, body: Record<string, any>): { status: number; data: object } {
    const missing = { status: 404, data: { code: 'not_found', message: `conversation not found: ${body.conversationId}` } };
    if (this.refuse) return { status: 500, data: { code: 'internal', message: this.refuse } };
    if (method === 'GetAvailableModels') {
      if (this.modelFailure) return this.modelFailure;
      const { models, groupedModels, agentModelSorts, defaultAgentModelId } = this.modelCatalog;
      const sorts = agentModelSorts.map(sort => ({ ...sort, groups: sort.groups.map(group => ({ modelIds: group.modelIds.filter(id => this.models.includes(id)) })) }));
      return { status: 200, data: { response: { agentModelSorts: sorts, groupedModels, models, defaultAgentModelId: this.models.includes(defaultAgentModelId) ? defaultAgentModelId : this.models[0] } } };
    }
    if (method === 'GetConversation') { const talk = this.talks.get(body.conversationId); return talk ? { status: 200, data: this.view(talk) } : missing; }
    if (method === 'ListConversations') return { status: 200, data: { conversations: [...this.talks.values()].filter((item) => body.includeArchived || !item.archived).sort((a, b) => b.at - a.at).slice(0, body.pageSize ?? 20).map((item) => this.view(item)) } };
    if (method === 'CreateConversation') { const talk = this.add(body.title ?? '', { model: this.models[1]!, project: body.projectId ?? '', environment: body.environmentId ?? '' }); if (body.prompt?.[0]?.text) this.hear(talk.id, body.prompt[0].text, { model: body.model ?? 'flash' }); return { status: 200, data: { conversation: this.view(talk) } }; }
    return { status: 404, data: { code: 'unimplemented', message: method } };
  }
  private program(words: string[]): { response: object; error?: string } {
    const flags = words.filter((word) => word.startsWith('--'));
    const [command, id = '', text = ''] = words.filter((word) => !word.startsWith('--'));
    if (this.refuse) return { response: {}, error: this.refuse };
    if (command !== 'send-message') return { response: {}, error: `unknown command ${command}` };
    if (!this.talks.has(id)) return { response: {}, error: `rpc error: code = NotFound desc = not_found: trajectory not found: ${id}` };
    const model = flags.find((item) => item.startsWith('--model='))?.slice(8) ?? '';
    const { queue } = this.talks.get(id)!;
    if (queue) queue.push({ text, model }); else this.hear(id, text, { model, asUser: flags.includes('--as-user') });
    return { response: { enqueued: true } };
  }

  /** Opens the door and starts the courier behind it, with what the application gives a side process and nothing more. */
  async start(): Promise<this> {
    this.server = http.createServer((request, reply) => {
      const parts: Buffer[] = [];
      request.on('data', (part: Buffer) => parts.push(part));
      request.on('end', () => {
        const answer = (status: number, data: object) => { reply.writeHead(status, { 'content-type': 'application/json' }); reply.end(JSON.stringify(data)); };
        if (request.headers['x-antigravity-csrf-token'] !== this.key) { answer(403, { code: 'permission_denied', message: 'csrf' }); return; }
        if (this.snatch) { this.snatch = false; void this.sleep(); return; }
        const body = JSON.parse(Buffer.concat(parts).toString('utf8'));
        const method = request.url!.split('/').at(-1)!;
        if (method === 'GetAvailableModels' && request.url !== '/exa.language_server_pb.LanguageServerService/GetAvailableModels') { answer(404, { code: 'unimplemented', message: request.url }); return; }
        this.asked.push(method === 'agentapi' ? (body as string[]).join(' ') : `${method} ${JSON.stringify(body)}`);
        if (method === 'agentapi') answer(200, this.program(body as string[])); else { const { status, data } = this.serve(method, body); answer(status, data); }
      });
    });
    await new Promise<void>((resolve) => { this.server!.listen(0, '127.0.0.1', resolve); });
    this.wake();
    await this.awake();
    return this;
  }
  get port(): number { return (this.server!.address() as AddressInfo).port; }

  wake(): void {
    mkdirSync(this.folder, { recursive: true });
    writeFileSync(path.join(this.folder, 'agentapi'), PROGRAM);
    this.child = spawn(process.execPath, [path.join(this.dist, 'courier/main.mjs')], { cwd: this.folder, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, PLUGIN_DATA: this.data, ANTIGRAVITY_LS_ADDRESS: `127.0.0.1:${this.port}`, ANTIGRAVITY_CSRF_TOKEN: this.key, ANTIGRAVITY_AGENTAPI_EXE: process.execPath } });
    for (const stream of [this.child.stdout!, this.child.stderr!]) stream.on('data', (part) => { this.log += part; });
  }
  async awake(): Promise<void> { for (let tries = 0; !existsSync(path.join(this.data, 'courier.json')); tries += 1) { if (tries > 200) throw new Error(`信使没有上岗：${this.log}`); await new Promise((resolve) => { setTimeout(resolve, 40); }); } }
  /** The courier is taken away without a word, note and all left behind. */
  async sleep(): Promise<void> { const { child } = this; if (!child || child.exitCode !== null || child.signalCode !== null) return; await new Promise((resolve) => { child.once('exit', resolve); child.kill('SIGKILL'); }); }
  async stop(): Promise<void> { await this.sleep(); await new Promise((resolve) => { if (!this.server) { resolve(null); return; } this.server.close(resolve); this.server.closeAllConnections(); }); }
}
