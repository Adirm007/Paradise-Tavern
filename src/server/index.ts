/** Paradise Tavern MCP server: one panel, one app-only channel for it, and a small set of tools for the writing agent. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { titleOf } from '../core/db';
import { ParadiseEngine, Refusal, type CommitInput, type Handed } from '../core/engine';
import { isDefaultDataDir, migrateLegacyPluginData, resolveDataDir, writeLocator } from '../core/paths';
import { taskViews } from '../core/sync';
import type { Story } from '../core/story';
import { MODS } from '../mods';
import { redact, redactError } from '../sandbox/diagnostics';
import { APP_TOOL, type EvolveInput, type TaskProgress, type JobView, type Json } from '../shared/api';
import { AppDesk, capabilityFields } from './app-api';
import { Errands } from './errands';
import { CompileDesk } from './jobs';
import { bring, readThrough, type Bringing, type Reading } from './old-saves';
import { Outbox } from './outbox';
import { StagePage, STAGE_MIME, STAGE_URI } from './page';
import { Post } from './post';

declare const __VERSION__: string;

const self = fileURLToPath(import.meta.url);
const here = path.dirname(self);
const print = () => { try { return createHash('sha1').update(readFileSync(self)).digest('hex'); } catch { return ''; } };
const born = print();
const flag = (name: string): string | undefined => { const at = process.argv.findIndex((item) => item === name || item.startsWith(`${name}=`)); if (at < 0) return undefined; const item = process.argv[at]!; return item.includes('=') ? item.slice(name.length + 1) : process.argv[at + 1]; };

const dataDir = resolveDataDir({ argv: process.argv, allowFallback: true });
if (isDefaultDataDir(dataDir)) {
  try { migrateLegacyPluginData(dataDir); } catch (error) { process.stderr.write(`[paradise-tavern] migrate: ${redactError(error)}\n`); }
}
const engine = new ParadiseEngine(dataDir, MODS);
writeLocator(dataDir);
const cli = path.resolve(here, '../tools/transpile.mjs');
const html = flag('--app-html') ?? process.env.PARADISE_TAVERN_APP_HTML ?? path.resolve(here, '../ui/index.html');
const page = new StagePage(engine, html);
let looked = { at: 0, outdated: false };
/** An update replaces the files under a server that goes on running; only a restart picks them up. */
const outdated = () => { if (Date.now() - looked.at > 20_000) { const now = print(); looked = { at: Date.now(), outdated: Boolean(now) && now !== born }; } return looked.outdated; };
const compiler = new CompileDesk(engine, cli);
const errands = new Errands(engine, new Post(dataDir), id => compiler.has(id));
compiler.connect(errands);
const desk = new AppDesk(engine, compiler, () => ({ build: page.build, outdated: outdated(), courier: errands.awake, writer: (id, waiting) => errands.view(id, waiting) }), new Outbox(), errands, path.join(path.dirname(html), 'fonts'));

const server = new McpServer({ name: 'paradise-tavern', version: __VERSION__ }, { capabilities: { tools: {}, resources: {} } });

type Part = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
type Reply = { content: Part[]; isError?: boolean; structuredContent?: Record<string, unknown> };
const say = (text: string): Reply => ({ content: [{ type: 'text', text }] });
/** Pictures the player handed over travel inside the answer, so the writer looks at them without another step. */
const guard = <T>(name: string, run: (input: T, signal?: AbortSignal) => Promise<string | Handed> | string | Handed) => async (input: T, extra?: { signal?: AbortSignal }): Promise<Reply> => {
  try { const made = await run(input, extra?.signal); return typeof made === 'string' ? say(made) : { content: [{ type: 'text', text: made.text }, ...made.images.map((item): Part => ({ type: 'image', ...item }))] }; } catch (error) {
    const message = redactError(error);
    if (!(error instanceof Refusal)) process.stderr.write(`[paradise-tavern] ${name}: ${message}\n`);
    return { ...say(message), isError: true };
  }
};

let entrypoints = 0;
/** The host lists every tool that declares entry points, so exactly one may. */
const entrypointMeta = () => {
  entrypoints += 1;
  return { ui: { resourceUri: STAGE_URI }, 'com.google.antigravity/ui': { entrypoints: [{ type: 'aux_pane', title: '乐园书库 · 舞台', hideFloatingComposer: true }, { type: 'global', title: '乐园书库' }] } };
};

/** Names a story and says how far it has come. Matching it with the shelf may move it to another version, so that comes first. */
const describeStory = (story: Story): string => {
  const { problem, pack } = engine.packOf(story);
  const meta = story.db.meta();
  const far = story.head ? `第 ${story.turn(story.head)?.depth ?? 0} 幕` : meta.pack_id ? '还没有开场，请玩家在面板里选一个' : '还没有选卡，请玩家在面板里挑一张';
  return [`当前故事：${story.id}《${titleOf(meta)}》${far}${meta.pack_id ? `，卡包 ${meta.pack_id} @ ${pack?.manifest.version ?? meta.pack_version}` : ''}`, ...(problem && meta.pack_id ? [`这段故事现在打不开：${problem}`] : [])].join('\n');
};

server.registerResource('paradise-tavern-stage', STAGE_URI, { title: '乐园书库', description: '书库、舞台与原卡界面', mimeType: STAGE_MIME }, () => ({ contents: [page.content()] }));

server.registerTool('rp_open_stage', {
  title: '打开乐园书库', description: '打开乐园书库面板。玩家想看书库、舞台、存档，或面板不见了时调用。', inputSchema: { story: z.string().optional().describe('要切换到的存档编号，一般不填') }, _meta: entrypointMeta(),
}, async ({ story }: { story?: string }): Promise<Reply> => {
  const answer = await guard('rp_open_stage', () => {
    if (story) engine.activate(story);
    const id = engine.activeId();
    if (!id) return `乐园书库已打开。书库里有 ${engine.packs.list().length} 张卡，请玩家在面板里选卡开局。`;
    return `乐园书库已打开。${describeStory(engine.story(id))}`;
  })({});
  return { ...answer, structuredContent: { story: engine.activeId() } };
});

server.registerTool(APP_TOOL, { title: '面板通道', description: '面板与书库之间的内部通道。', inputSchema: { op: z.string(), args: z.record(z.string(), z.unknown()).optional() }, _meta: { ui: { visibility: ['app'] } } }, async ({ op, args }: { op: string; args?: Record<string, unknown> }): Promise<Reply> => {
  const result = await desk.call(op, args);
  return { ...say(result.ok ? 'ok' : result.error), structuredContent: result as unknown as Record<string, unknown> };
});

server.registerTool('rp_status', { title: '书库状态', description: '查看数据目录、已装卡包、当前故事与等待书写的行动。', inputSchema: {} }, guard('rp_status', () => {
  const id = engine.activeId();
  const story = id ? engine.story(id) : null;
  const waiting = story?.waiting();
  return [
    `数据目录：${engine.dataDir}`, `卡包目录：${engine.packsDir}`, `编译器：node "${cli}"`,
    `卡包：\n${engine.packs.list().map((pack) => `- ${pack.id} @ ${pack.version}《${pack.title}》${pack.note ? `（${pack.note}）` : ''}`).join('\n') || '- 还没有'}`,
    story ? describeStory(story) : '当前没有打开的故事', ...(waiting ? [`等待书写：${waiting.token}`] : []), `信使：${errands.awake ? '在岗，面板里的口令会自己送到对话' : '不在岗，面板全屏打开时口令要由玩家粘贴；重启 Antigravity 后它会自己上岗'}`,
  ].join('\n');
}));

const describeJob = (id: string, job: JobView): string => {
  if (job.state === 'running') return `还在编译，进度：${job.log.at(-1) ?? '刚开始'}。稍后用 job "${id}" 再查一次。`;
  if (job.state === 'failed') return `没有编成：${job.error}`;
  if (job.state === 'cancelled') return '装订已中止';
  if (job.state === 'ready') return job.pack ? `《${job.title}》已通过门禁并入库：${job.pack.id} @ ${job.pack.version}。请玩家在面板的书库里开局。` : `《${job.title}》已编好，没有待编译项：${job.dir}`;
  const shown = job.pending;
  return [
    `《${job.title}》还有 ${job.pending.length} 项需要人工判断，补齐之前不会入库。`, `完整清单：${path.join(job.dir, 'pending.json')}\n补法写进：${job.overlay}`,
    ...shown.map((item) => `- ${item.id}〔${item.code}〕${item.source.title}${item.source.line ? ` 第 ${item.source.line} 行` : ''}：${item.message}${item.symbol ? `；符号 ${item.symbol}` : ''}${item.consumers > 1 ? `；影响 ${item.consumers} 处` : ''}\n  填 ${item.resolve}。${item.hint}`), ...(job.pending.length > shown.length ? [`其余 ${job.pending.length - shown.length} 项见清单文件。`] : []),
    `补完后带 overlay "${job.overlay}" 再调用一次。写法见 paradise-transpile 技能。`,
  ].join('\n');
};

server.registerTool('rp_compile_card', {
  title: '编译并入库角色卡', description: '编译原版角色卡及配套文件（.png / .webp / .json / .charx 等）或安装已有卡包目录；支持多文件有序 inputs、按 job 查询/取消，以及带 resume 与 overlay 沿同根作业续编并发布首编增强版。', inputSchema: {
    inputs: z.array(z.string()).optional(), op_id: z.string().min(1).optional(), resume: z.boolean().optional(), cancel: z.boolean().optional(), background: z.boolean().optional(),
    path: z.string().optional().describe('原卡文件或已编译卡包目录的绝对路径'), overlay: z.string().optional().describe('补编译文件 overlay.json 的绝对路径'), pack_id: z.string().optional().describe('卡包编号，默认由卡名生成'), install: z.boolean().optional().describe('false 时只编译不入库'), job: z.string().optional().describe('查询进行中的编译'),
  },
}, guard('rp_compile_card', async (input: { path?: string; inputs?: string[]; overlay?: string; pack_id?: string; install?: boolean;
    job?: string; op_id?: string; resume?: boolean; cancel?: boolean; background?: boolean }, signal) => {
  const key = input.job ?? (input.path?.startsWith('job:') ? input.path : undefined);
  if (!key && (input.cancel || input.resume)) throw new Refusal('请指定要取消或接续的作业编号');
  const prior = key ? compiler.job(key) : undefined;
  const start = !prior || input.resume || !!input.overlay || !!input.inputs?.length;
  const id = prior && (!start || input.cancel) ? prior.id : compiler.start(input.path ?? '', {
    writer: true, opId: input.op_id, inputs: input.path && !input.path.startsWith('job:') && input.inputs?.length && input.inputs[0] !== input.path
      ? [input.path, ...input.inputs] : input.inputs, overlay: input.overlay, id: input.pack_id, install: input.install, handoff: prior?.handoff,
  });
  const cancel = () => { void compiler.cancel(id).catch(error => process.stderr.write(redact(String(error)) + '\n')); };
  if (input.cancel) await compiler.cancel(id);
  else if (start && !input.background) {
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      if (signal?.aborted) await compiler.cancel(id);
      else await compiler.finished(id);
    } finally { signal?.removeEventListener('abort', cancel); }
  }
  const job = compiler.job(id);
  const playablePack = job.pack ? compiler.playable(job.pack.id) : job.playablePack;
  const recommendedPack = job.pack ? compiler.recommended(job.pack.id) ?? playablePack : job.recommendedPack;
  const result = [describeJob(id, job), JSON.stringify({ id, state: job.state, pack: job.pack, installed: job.installed, review: job.review,
    rootJobId: job.rootJobId, parentJobId: job.parentJobId, successorJobId: job.successorJobId, attemptId: job.attemptId,
    inputFingerprint: job.inputFingerprint, workshopRevision: job.workshopRevision, workshopDir: job.workshopDir,
    stage: job.stage, handoffState: job.handoffState, waitReason: job.waitReason, reviewSnapshot: job.reviewSnapshot,
    playablePack, recommendedPack, workshopProgress: job.workshopProgress, usage: job.usage, handoff: job.handoff, inputs: job.inputs, error: job.error })].join('\n');
  if (job.state === 'failed') throw new Refusal(result);
  return result;
}));

server.registerTool('rp_new_story', { title: '开新故事', description: '玩家在对话里要求开局时使用；省略 version 时按书架推荐增强版或可玩版开局，回执附实际命中的 packId、version 与 openingId。', inputSchema: { pack_id: z.string(), version: z.string().min(1).optional(), opening: z.string().optional().describe('开场编号，不填用第一个'), title: z.string().optional(), player: z.string().optional().describe('主角名'), persona: z.string().optional().describe('主角设定') } }, guard('rp_new_story', async (input: { pack_id: string; version?: string; opening?: string; title?: string; player?: string; persona?: string }) => {
  const made = await engine.createStory({ packId: input.pack_id, version: input.version, openingId: input.opening, title: input.title, user: input.player, persona: input.persona });
  return `故事 ${made.id} 已开局。${made.panel ? '这张卡用开局面板起步，请玩家在面板里完成开局。' : '请玩家在面板里写下行动，或直接在对话里说。'}\n${JSON.stringify(made)}`;
}));

server.registerTool('rp_rebind', {
  title: '故事换版',
  description: '将故事安全切换到指定卡包或新版卡包（默认当前故事与书架推荐版）。换版前自动生成 .ptbackup 完整备份，保留原分支与历史记录。仅当换版因过时页面暂存冲突（page/*）受阻且玩家同意放弃这些页面缓存时，传 discard_page_conflicts: true 重试。',
  inputSchema: {
    story: z.string().optional().describe('故事编号，省略时使用当前打开的故事'),
    pack_id: z.string().optional().describe('目标卡包编号，省略时沿用当前故事的卡包'),
    version: z.string().min(1).optional().describe('目标版本号，省略时自动选择书架推荐增强版或最新可用版'),
    discard_page_conflicts: z.boolean().optional().describe('是否忽略旧分支遗留的页面缓存冲突（page/*）'),
  },
}, guard('rp_rebind', async (input: { story?: string; pack_id?: string; version?: string; discard_page_conflicts?: boolean }) => {
  const open = input.story ? engine.story(input.story) : engine.current();
  const current = open.binding();
  const packId = input.pack_id ?? current.id;
  if (!packId) throw new Refusal('故事还没有绑定卡包，请传入 pack_id');
  const result = await engine.rebind(open, packId, input.version, { discardPageConflicts: input.discard_page_conflicts });
  const bound = open.binding();
  const conflicts = result.migration?.conflicts ?? [];
  const lines = conflicts.length
    ? [
        `故事 ${open.id} 未能完成换版，共 ${conflicts.length} 处冲突（原分支已完整保留）：`,
        ...conflicts.map((item) => `- ${item.where ?? 'migration'}：${item.message}`),
        ...(result.backup?.file ? [`换版前备份：${result.backup.file}`] : []),
        ...(conflicts.every((item) => item.where?.startsWith('page/')) && !input.discard_page_conflicts
          ? ['以上均为过时页面暂存冲突；向玩家确认后可传 discard_page_conflicts: true 忽略页面暂存并完成升级。']
          : []),
      ]
    : [
        `故事 ${open.id} 已切换至 ${bound.id} @ ${bound.version}${result.added ? `（补齐 ${result.added} 项新版默认字段）` : ''}。`,
        ...(result.backup?.file ? [`换版前备份：${result.backup.file}`] : []),
      ];
  return `${lines.join('\n')}\n${JSON.stringify({ story: open.id, packId: bound.id, version: bound.version, reviewVersion: bound.reviewVersion, added: result.added, backup: result.backup, migration: result.migration })}`;
}));

const handed = z.array(z.object({ path: z.string().optional().describe('文件的绝对路径'), url: z.string().optional().describe('没有文件、只给链接时'), name: z.string().optional().describe('显示的名字'), from: z.string().optional().describe('谁给的'), note: z.string().optional() }));
const director = z.object({ pace: z.string(), pov: z.string(), length: z.string(), tone: z.string(), instruction: z.string() }).partial();

server.registerTool('rp_begin_turn', {
  title: '取回合包', description: '写任何一幕之前先调用。返回玩家行动、设定、状态、记忆与前文；已经给过的内容不会重复。玩家消息里有 TK- 令牌就传 turn_token；玩家直接在对话里说了行动，就把原话放进 action；角色按约定主动来找玩家时，不传这两样，改传 event。', inputSchema: {
    turn_token: z.string().optional().describe('TK- 开头的令牌'), action: z.string().optional().describe('玩家在对话里直接说的行动，原话'), event: z.string().optional().describe('没有玩家行动、由世界先动的一幕：什么时候、谁、为什么开口'), ctx: z.string().optional().describe('上一次回合包里的 ctx，仍看得到前文时传；对话被压缩过或看不到前文就不传，会重新送来全部设定'), full: z.boolean().optional().describe('强制重新送来全部设定'), director: director.optional(), world_time: z.number().optional(), worldTime: z.number().optional(),
  },
}, guard('rp_begin_turn', async (input: { turn_token?: string; action?: string; event?: string; ctx?: string; full?: boolean; director?: z.infer<typeof director>; world_time?: number; worldTime?: number }, signal) => engine.begin({ signal, worldTime: input.world_time ?? input.worldTime, token: input.turn_token, action: input.action, event: input.event, ctx: input.ctx, full: input.full, director: input.director })));

server.registerTool('rp_more', { title: '读下一页', description: '回合包分页时读后面的页。', inputSchema: { turn_token: z.string(), page: z.number().int().optional(), file: z.number().int().optional(), offset: z.number().int().nonnegative().optional(), limit: z.number().int().positive().optional() } },
  guard('rp_more', (input: { turn_token: string; page?: number; file?: number; offset?: number; limit?: number }) =>
    input.file !== undefined ? engine.readGift(input.turn_token, input.file, input.offset, input.limit) : engine.more(input.turn_token, input.page)));

// Stable envelope. Route new actions through rp_check without mutating the MCP registry.
const evolveFields = {
  turn_token: z.string(), op_id: z.string().optional(), parent_revision: z.string().optional(),
  definition: z.record(z.string(), z.unknown()).optional(), file: z.string().optional(),
  part: z.object({ id: z.string(), index: z.number().int().nonnegative(), data: z.string(), total: z.number().int().positive().optional(), final: z.boolean().optional() }).optional(),
  sources: z.array(z.string()).optional(), cases: z.array(z.record(z.string(), z.unknown())).optional(),
  dry_run: z.boolean().optional(), background: z.boolean().optional(),
};
type EvolutionRequest = z.infer<z.ZodObject<typeof evolveFields>>;
server.registerTool('rp_evolve', { title: '本幕机制编译与试算', description: '可选实验能力（默认关闭）。仅在回合包 liveEvolution.effective 为真、且本幕行动产生需要持久运转的新玩法时使用；支持 definition / file / part 交付，先 dry_run: true 快照试算，确认后再正式挂入本幕供 rp_check 调用。', inputSchema: evolveFields },
  guard('rp_evolve', async ({ turn_token, op_id, parent_revision, dry_run, background, ...data }: EvolutionRequest, signal) => {
    const result = await engine.evolve({ ...data as Pick<EvolveInput, 'definition'|'part'|'file'|'cases'|'sources'>,
      turnToken: turn_token, opId: op_id, parentRevision: parent_revision, dryRun: dry_run, background }, { signal });
    return JSON.stringify(result);
  }));

server.registerTool('rp_check', {
  title: '判定', description: '掷骰或执行本卡动作（按 turn_token + op_id 幂等）。业务条件不满足被拒时同样返回普通文本，先核对成败与实际变更再落笔，不编造点数或结果。', inputSchema: {
    turn_token: z.string().optional(), op_id: z.string().optional(), dice: z.string().optional().describe('如 1d100、2d6+3'), title: z.string().optional().describe('判定名目'), target: z.number().optional().describe('目标值'), under: z.boolean().optional().describe('true 表示不高于目标为成功'), action: z.string().optional().describe('本卡动作编号'), params: z.record(z.string(), z.unknown()).optional().describe('动作参数'),
  },
}, guard('rp_check', async (input: { turn_token?: string; op_id?: string; dice?: string; title?: string; target?: number; under?: boolean; action?: string; params?: Record<string, unknown> }, signal) => (await engine.check({ signal, opId: input.op_id, token: input.turn_token, dice: input.dice, title: input.title, target: input.target, under: input.under, action: input.action, params: input.params as never })).text));

server.registerTool('rp_commit_turn', {
  title: '落盘一幕', description: '写完一幕后调用一次，原子提交正文、分项、状态、记忆、附件与待办；主对话不输出剧情。仅在机制定义数值世界时标时传 world_time，补算改变前文依据时会保稿并返回差异。', inputSchema: {
    turn_token: z.string(), world_time: z.number().optional(), worldTime: z.number().optional(), ctx: z.string().optional().describe('回合包末尾给出的 ctx'), prose: z.string().optional().describe('读者读到的完整正文，只有故事本身；外壳标签、规划、自检不写'), parts: z.array(z.object({ name: z.string(), text: z.string() })).optional().describe('正文以外、本卡要求分开交的几项，名称见提交格式'), state: z.union([z.string(), z.array(z.unknown())]).optional().describe('状态变化，一行一条，如：路径 = 值；路径 += 3；列表 << 新项；del 路径'),
    scene: z.object({ title: z.string(), place: z.string(), time: z.string(), present: z.array(z.string()), mood: z.string(), player: z.string() }).partial().optional().describe('这一幕结束时的地点、时间、在场的人'), memory: z.union([z.string(), z.array(z.unknown())]).optional().describe('以后要记得的事，一行一条'), choices: z.array(z.union([z.string(), z.object({ label: z.string(), hint: z.string().optional(), action: z.string().optional() })])).optional().describe('给玩家的选项'), files: handed.optional().describe('角色交给玩家的图片、文件、链接'), mods: z.union([z.string(), z.record(z.string(), z.unknown())]).optional().describe('回合包里有插件说明时才填，照那份说明写成 { 插件编号: 内容 }'),
  },
}, guard('rp_commit_turn', async (input: { turn_token: string; world_time?: number } & Omit<CommitInput, 'token'>, signal) => {
  const { turn_token: token, world_time, ...rest } = input;
  return (await engine.commit({ token, ...rest, worldTime: world_time ?? rest.worldTime }, signal)).text;
}));

server.registerTool('rp_patch_state', { title: '更正状态', description: '落盘后发现数值写错或漏写时，只提交要改的行，不重写正文。', inputSchema: { state: z.union([z.string(), z.array(z.unknown())]), reason: z.string().optional() } }, guard('rp_patch_state', async (input: { state: unknown; reason?: string }) => (await engine.patchState(engine.current(), input.state, 'agent', input.reason || '主笔更正')).text));

const scopeFields = { story: z.string().optional(), head: z.number().int().optional(), perspective: z.string().optional(), task: z.number().int().optional() };
type Scope = z.infer<z.ZodObject<typeof scopeFields>>;
function scopeOf({ story: id, task, head, perspective }: Scope) {
  if (task !== undefined) return engine.taskScope(task, id);
  const story = id ? engine.story(id) : engine.current();
  return { story, head: head ?? story.waiting()?.base ?? story.head, perspective };
}

server.registerTool('rp_search_lore', { title: '查设定', description: '在本卡设定与考据库里查；传 capabilities 时按情境、对象、关系、效果或来源检索本卡能力目录与获准查看的原件片段。写到回合包未覆盖的人物、地点、规则或能力之前先查。', inputSchema: { ...scopeFields, turn_token: z.string().optional(), capabilities: z.object(capabilityFields).optional(), query: z.string().optional(), ids: z.array(z.string()).optional().describe('回合包里列出的设定编号'), limit: z.number().int().optional() } }, guard('rp_search_lore', async (input: Scope & { turn_token?: string; capabilities?: z.infer<z.ZodObject<typeof capabilityFields>>; query?: string; ids?: string[]; limit?: number }, signal) => {
  const { capabilities, turn_token, ...outer } = input;
  if (capabilities) {
    const query = { ...capabilities };
    for (const [key, value] of Object.entries({ ...outer, turnToken: turn_token })) {
      if (value === undefined) continue;
      if (key in query && JSON.stringify(query[key as keyof typeof query]) !== JSON.stringify(value))
        throw new Refusal('查询内外参数不一致 ' + key);
      Object.assign(query, { [key]: value });
    }
    return JSON.stringify(engine.capabilities(query));
  }
  const { story, head, perspective } = turn_token ? engine.turnScope(turn_token, input) : scopeOf(input);
  const result = await engine.searchLoreAsync(story, { ...input, turnToken: turn_token, head, perspective }, signal);
  return [result.text, ...(result.research.length ? [JSON.stringify(result.research)] : [])].join('\n');
}));

server.registerTool('rp_recall', { title: '回想', description: '检索这条时间线上发生过的事与原文。玩家提到旧事、而回合包没有带上时使用。', inputSchema: { ...scopeFields, query: z.string(), limit: z.number().int().optional() } }, guard('rp_recall', async (input: Scope & { query: string; limit?: number }, signal) => {
  const { story, head, perspective } = scopeOf(input);
  const found = await engine.recallAsync(story, { ...input, head, perspective, signal });
  return found.text;
}));

server.registerTool('rp_save_research', { title: '存入考据', description: '联网查到的公开设定，概括后存下来，以后直接查得到。检索时只用作品与人名地名，不带玩家的剧情。', inputSchema: {
  story: z.string().optional(), story_id: z.string().optional(), kind: z.enum(['public','adaptation','session']).optional(),
  version: z.string().optional(), checked_at: z.number().optional(), born_turn: z.number().int().optional(), conflicts: z.array(z.string()).optional(),
  key: z.string().describe('名称'), summary: z.string().describe('要点，尽量具体'), sources: z.array(z.string()).optional().describe('来源网址') } }, guard('rp_save_research',
  (input: Parameters<ParadiseEngine['saveResearch']>[0] & { story_id?: string; checked_at?: number; born_turn?: number }) =>
    engine.saveResearch({ ...input, story: input.story ?? input.story_id, checkedAt: input.checked_at, bornTurn: input.born_turn })));

const taskFields = {
  story: z.string().optional(), id: z.number().int().optional(),
  op: z.enum(['list','create','get','status','progress','cancel','resume','adopt','answer']).optional(),
  title: z.string().optional(), task: z.string().optional(), head: z.number().int().optional(), turn_token: z.string().optional(),
  phase: z.string().optional(), revision_id: z.string().optional(), perspective: z.string().optional(),
  prompts: z.array(z.object({ role: z.string(), content: z.string() })).optional(), schema: z.unknown().optional(),
  deps: z.object({ reads: z.array(z.string()), writes: z.array(z.string()) }).optional(),
  progress: z.object({ phase: z.string(), detail: z.string().optional(), completed: z.number().optional(), total: z.number().optional(),
    steps: z.number().optional(), elapsedMs: z.number().optional(), checkpoint: z.unknown().optional() }).optional(),
  file: z.number().int().optional(), offset: z.number().int().nonnegative().optional(), limit: z.number().int().positive().optional(),
};
server.registerTool('rp_task', { title: '后台推演', description: '领取或交回后台推演。只传 id 取任务内容；带 answer 交回结果。适合委派给子代理，让它自己领取、自己交回。', inputSchema: { ...taskFields, answer: z.string().optional(), files: handed.optional().describe('要交回图片或文件时') } }, guard('rp_task', (input: z.infer<z.ZodObject<typeof taskFields>> & { answer?: string; files?: z.infer<typeof handed> }, signal) => {
  if (input.op === 'list' || input.op === 'create') {
    const story = input.turn_token ? engine.turnScope(input.turn_token, { story: input.story, head: input.head }).story : input.story ? engine.story(input.story) : engine.current();
    if (input.op === 'list') return JSON.stringify(taskViews(story, story.waiting()?.base ?? story.head));
    return JSON.stringify(engine.delegate(story, { ...input, turnToken: input.turn_token, revisionId: input.revision_id, schema: input.schema as Json }));
  }
  if (input.id === undefined) throw new Refusal('缺少任务编号 id');
  if (input.file !== undefined) return engine.readGift(`task:${input.id}`, input.file, input.offset, input.limit, engine.taskStory(input.id, input.story).id);
  return engine.task(input.id, input.answer, input.files, { story: input.story, op: input.op, progress: input.progress as TaskProgress, signal });
}));

server.registerTool('rp_attach', { title: '补交附件', description: '落盘之后才做好的图片或文件，补到刚写完的那一幕。能赶上落盘就直接放进 rp_commit_turn 的 files。', inputSchema: { files: handed } }, guard('rp_attach', (input: { files: z.infer<typeof handed> }) => engine.attachLater(input.files)));

server.registerTool('rp_mod', { title: '插件', description: '回合包里的插件说明、或「后台 …」口令要求时才用，做什么、怎么写以那边为准。只收到「后台 …」、没看到交代时，先用 op "open" 取。', inputSchema: { mod: z.string().describe('插件编号'), op: z.string().describe('要做的事'), text: z.string().optional(), id: z.number().int().optional(), files: handed.optional(), story: z.string().optional().describe('口令里「·」后面那一段，照抄；没有口令就不填') } }, guard('rp_mod', ({ mod, story, ...call }: { mod: string; op: string; text?: string; id?: number; files?: z.infer<typeof handed>; story?: string }) => engine.modTool(mod, call, story)));

server.registerTool('rp_seal', { title: '封存幕后', description: '子代理推演出的秘密盘算存在这里。主笔只看得到态度一行，全文由玩家决定何时启封。', inputSchema: { author: z.string().describe('谁的盘算'), line: z.string().describe('外人看得出的态度，一句话'), body: z.string().describe('全文'), chapter: z.string().optional() } }, guard('rp_seal', (input: { author: string; line: string; body: string; chapter?: string }) => engine.seal(input)));

server.registerTool('rp_bring', { title: '放进书库', description: '玩家在对话里递来旧酒馆的聊天记录（.jsonl）、规矩文档（.md）或扮演的角色设定时，放进书库。旧档会迁成一个清理过、带着往事记忆的新故事。规矩文档的每一段用「## [x] 标题」开、「## [ ] 标题」关，写法见 paradise-keep 技能。', inputSchema: { path: z.string().optional().describe('文件的绝对路径'), text: z.string().optional().describe('没有文件时，直接给内容'), kind: z.enum(['story', 'rules', 'persona']).optional().describe('旧档、规矩、玩家扮演的角色；不填按文件判断'), name: z.string().optional().describe('存成什么名字'), pack_id: z.string().optional().describe('旧档接在哪张卡上，看不出来时才需要'), use: z.boolean().optional().describe('规矩存好后立刻启用') } }, guard('rp_bring', (input: Bringing) => bring(engine, input)));

server.registerTool('rp_digest', { title: '整理旧档', description: '把迁来的旧剧情一段一段读完，将关系、秘密、线索、近况记回它发生的那一幕。玩家要求整理旧档，或发来「整理旧档 …」时使用。只传 story 看进度与读法，传 part 取一段，part 带 memory 交回。可以分给子代理。', inputSchema: { story: z.string().optional().describe('存档编号'), way: z.enum(['whole', 'notes']).optional().describe('whole 通读全文，notes 只读旧小结'), part: z.number().int().optional().describe('第几段'), memory: z.union([z.string(), z.array(z.unknown())]).optional().describe('这一段要记下的，写法见取回的内容'), marks: z.record(z.string(), z.enum(['keep', 'bare', 'aside', 'recap', 'drop'])).optional().describe('改判正文里某种记号的归处') } }, guard('rp_digest', (input: Reading) => readThrough(engine, input)));

server.registerTool('rp_resume', { title: '接续', description: '玩家在新对话里带着 RLY- 票据来时调用。', inputSchema: { ticket: z.string() } }, guard('rp_resume', (input: { ticket: string }) => engine.resume(input.ticket)));

if (entrypoints !== 1) throw new Error(`入口只能有一个，现在是 ${entrypoints} 个`);
let stopping = false;
const stop = async () => {
  if (stopping) return;
  stopping = true;
  try { await compiler.close(); await engine.shutdown(); process.exit(0); }
  catch (error) { process.stderr.write(redact(String(error)) + '\n'); process.exit(1); }
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
process.stdin.on('close', stop);
await server.connect(new StdioServerTransport());
