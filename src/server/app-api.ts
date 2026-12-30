/** Answers the panel. Every operation validates what it is given; outside the data folder it only reads a card or a chat log the player pointed at, and writes what the player asked to take away. */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { castOf, renderResolved, templateBase } from '../core/compose';
import { Refusal, type ParadiseEngine } from '../core/engine';
import { configureMemory, memoryProviders, testMemoryProvider } from '../core/memory-providers';
import { digest, layerPack } from '../core/effective-pack';
import { redact } from '../sandbox/diagnostics';
import { dresserFor, heldAsset } from '../core/cues';
import { digestSizes, digestView } from '../core/digest';
import { briefOf } from '../shared/text';
import { effectiveLore, type LorePatch } from '../core/lore';
import { readMemoryInput } from '../core/memory';
import type { LoadedPack } from '../core/packs';
import { visibleState } from '../core/state';
import type { Story } from '../core/story';
import { actionViews, currentPack, cleanSettings, inspectView, taskViews, openingViews, pageBoot, pageRefresh, syncAnswer, turnView, type ServerState } from '../core/sync';
import { TemplateHost } from '../core/template-env';
import { APP_TOOL, PART_BYTES, type AppApi, type AppOp, type AppResult, type LoreView, type OfCard, type Tree } from '../shared/api';
import { ART_USES } from '../shared/art';
import type { Json } from '../shared/logic';
import { PACK_FILES, type LedgerRecord, type LoreRecord } from '../shared/pack';
import type { Errands } from './errands';
import type { CompileDesk } from './jobs';
import type { Outbox } from './outbox';

const id = z.string().min(1);
const provider = z.object({ enabled: z.boolean(), endpoint: z.string(), model: z.string(), version: z.string().optional(), keyEnv: z.string().optional() });
const config = z.object({ embedding: provider.optional(), rerank: provider.optional() });
const handoff = z.object({ inputs: z.array(id), overlay: z.string(), dir: z.string(), review: z.string().optional(),
  rootJobId: id.optional(), attemptId: id.optional(), workshopRevision: id.optional(),
  cursor: z.string().optional(), pack: z.object({ id, version: id, reviewVersion: id.optional() }).optional() });
const num = z.number().int();
const story = { story: id };
const json = z.unknown() as unknown as z.ZodType<Json>;
const tree = z.record(z.string(), z.unknown()) as unknown as z.ZodType<Tree>;
const csp = z.object({ resourceDomains: z.array(z.string()).optional(), connectDomains: z.array(z.string()).optional(), frameDomains: z.array(z.string()).optional() });
const ofCard = { story: id.optional(), packId: id.optional() };
const label = { use: z.enum(ART_USES), who: z.string(), name: z.string() };
const ask = z.object({ name: z.string(), use: label.use, who: z.string().optional() });
const director = z.object({ pace: z.string(), pov: z.string(), length: z.string(), tone: z.string(), instruction: z.string() }).partial();

const pageStore = z.object({
  character: tree.optional(), script: z.record(z.string(), tree).optional(), storage: z.record(z.string(), z.string()).optional(),
  stores: z.record(z.string(), z.record(z.string(), tree)).optional(),
  // Legacy clients included two read-only projections.
  chat: tree.optional(), globals: tree.optional(),
});
const pageWrite = {
  baseline: z.object({ ...story, head: num.nonnegative(), rev: num.nonnegative(), page: id, stamp: id.optional(), turnToken: id.optional() }).optional(),
  opId: id.optional(), turnToken: id.optional(),
  changes: z.array(z.object({ path: z.array(z.string()).nonempty(), system: id.optional(), scope: id.optional(), before: json.optional(), after: json.optional() })).optional(),
};
const jobRequest = {
  id, attemptId: id.optional(), workshopRevision: id.optional(), opId: id.optional(),
  stage: z.enum(['compile','repair','review','diff','resume','recompile','verify','publish','install']).optional(),
};
export const capabilityFields = {
  story: id.optional(), head: num.nonnegative().optional(), turnToken: id.optional(), task: num.positive().optional(),
  stamp: id.optional(), perspective: id.optional(), opening: id.optional(), scene: id.optional(), trigger: id.optional(),
  query: z.string().optional(), object: id.optional(), relation: id.optional(), effect: id.optional(),
  kinds: z.array(z.enum(['mechanism','action','function','program','rule','task','schedule','belief','view','field','mapping','binding','initial','source'])).optional(),
  ids: z.array(id).optional(), sourceIds: z.array(id).optional(), offset: num.nonnegative().optional(), limit: num.positive().optional(),
  range: z.object({ id, start: num.nonnegative(), end: num.nonnegative().optional() }).optional(),
};

const INPUT = {
  'job.handoff': z.object({ ...jobRequest, to: z.string().optional(), model: z.string().optional(), fresh: z.boolean().optional() }),
  'job.resume': z.object({ ...jobRequest, overlay: z.string().optional(), inputs: z.array(id).optional(), install: z.boolean().optional() }),
  'job.pause': z.object(jobRequest),
  capabilities: z.object({ ...capabilityFields, ...story }),
  'liveEvolution.set': z.union([z.object({ global: z.boolean() }).strict(), z.object({ ...story, value: z.enum(['inherit','on','off']) }).strict()]),
  sync: z.object({ story: id.optional(), storyStamp: z.string().optional(), libraryStamp: z.string().optional(), turns: num.positive().optional() }),
  part: z.object({ id, index: num }), upload: z.object({ id, index: num, total: num, data: z.string(), name: z.string().optional() }), turns: z.object({ ...story, before: num, limit: num.optional() }), turn: z.object({ ...story, id: num }), tree: z.object(story),
  'story.create': z.object({ packId: id, version: id.optional(), openingId: id.optional(), title: z.string().optional(), who: id.optional(), user: z.string().optional(), persona: z.string().optional() }), 'story.open': z.object({ id: id.nullable() }), 'story.rename': z.object({ id, title: z.string() }), 'story.cast': z.object({ ...story, user: z.string().optional(), persona: z.string().optional() }), 'story.delete': z.object({ id }),
  'story.rebind': z.object({ ...story, packId: id, version: id.optional(), discardPageConflicts: z.boolean().optional() }), 'story.opening': z.object({ ...story, openingId: id }), 'story.wear': z.object({ ...story, id: id.nullable() }), 'story.import': z.object({ packId: id, version: id.optional(), title: z.string().optional(), who: id.optional(), upload: id.optional(), path: z.string().optional() }), 'story.export': z.object({ ...story, format: z.enum(['markdown', 'jsonl']) }),
  'story.backup': z.object(story), 'story.restore': z.object({ file: id, title: z.string().optional() }),
  'task.list': z.object(story), 'task.cancel': z.object({ ...story, id: num }), 'task.resume': z.object({ ...story, id: num }),
  'memory.providers': z.object({}), 'memory.configure': z.object({ config }), 'memory.test': z.object({ kind: z.enum(['embedding','rerank']), config: config.optional() }),
  'job.cancel': z.object({ id }),
  'writer.models': z.object({ refresh: z.boolean().optional() }),
  'story.tidy': z.object({ ...story, wishes: z.record(z.string(), z.enum(['keep', 'bare', 'aside', 'recap', 'drop'])).optional() }), 'story.report': z.object(story), 'story.digest': z.object({ ...story, way: z.enum(['whole', 'notes']).nullable() }), 'story.note': z.object({ ...story, text: z.string() }),
  act: z.object({ ...story, action: z.string(), director: director.nullish(), base: num.optional(), swipeOf: num.optional(), idem: z.string().optional(), notes: z.array(z.object({ id: z.string(), role: z.enum(['system', 'user', 'assistant']), content: z.string(), depth: num })).optional(), files: z.array(num).optional() }), abort: z.object({ ...story, token: id }), 'writer.send': z.object({ phrase: z.string(), story: id.optional(), to: id.optional(), fresh: z.boolean().optional(), model: z.string().optional() }), 'writer.list': z.object({}), 'writer.set': z.object({ ...story, to: id.nullish(), model: z.string().optional() }), draft: z.object({ ...story, text: z.string() }), branch: z.object({ ...story, id: num }), 'branch.remove': z.object({ ...story, id: num }), 'turn.edit': z.object({ ...story, id: num, prose: z.string().optional(), action: z.string().optional() }),
  files: z.object(story), 'file.add': z.object({ ...story, upload: id, name: z.string(), mime: z.string().optional(), note: z.string().optional(), preview: id.optional(), mod: id.optional() }), 'file.get': z.object({ ...story, id: num, offset: num.min(0), limit: num.optional(), preview: z.boolean().optional() }), 'file.drop': z.object({ ...story, id: num }), 'file.out': z.object({ upload: id, name: z.string() }), 'file.show': z.object({ file: z.string() }),
  'story.abilities': z.object({ ...story, value: tree.nullable() }), 'story.house': z.object({ ...story, id: z.string().nullable() }), 'prompt.remove': z.object({ id }), 'persona.remove': z.object({ id }), 'persona.save': z.object({ persona: z.object({ id: z.string().regex(/^[\w-]+$/), name: z.string().min(1), note: z.string(), text: z.string(), face: z.string() }) }),
  'mod.set': z.object({ story: id.optional(), mods: z.record(id, z.object({ on: z.boolean().nullish(), settings: tree.nullish() })) }), 'mod.call': z.object({ story: id.optional(), mod: id, op: z.string(), input: json.optional() }), 'mod.ring': z.object({ ...story, mod: id, fresh: z.boolean().optional() }),
  'prompt.save': z.object({ preset: z.object({ id: z.string().regex(/^[\w-]+$/), name: z.string().min(1), note: z.string(), blocks: z.array(z.object({ id: z.string(), title: z.string(), text: z.string(), on: z.boolean(), place: z.enum(['base', 'turn']), group: z.string().optional() }).passthrough()), regexes: z.array(tree).optional() }) }),
  check: z.object({ ...story, turnToken: id.optional(), opId: id.optional(), dice: z.string().optional(), title: z.string().optional(), target: z.number().optional(), under: z.boolean().optional(), action: id.optional(), params: json.optional() }), 'state.set': z.object({ ...story, lines: z.array(z.string()) }), 'state.full': z.object(story),
  memory: z.object(story), 'memory.act': z.object({ ...story, id: num, op: z.enum(['pin', 'unpin', 'hide', 'show', 'edit', 'vis', 'status']), payload: tree.optional() }), 'memory.add': z.object({ ...story, text: z.string() }), 'memory.settle': z.object({ ...story, id: num, accept: z.boolean() }), 'memory.probe': z.object({ ...story, query: z.string(), perspective: id.optional(), head: num.optional(), compare: z.boolean().optional() }),
  lore: z.object({ story: id.optional(), packId: id.optional(), query: z.string().optional(), kind: z.string().optional(), offset: num.optional(), limit: num.positive().optional() }), 'lore.get': z.object({ story: id.optional(), packId: id.optional(), id }), 'lore.edit': z.object({ ...story, uid: num.optional(), patch: z.object({ title: z.string(), content: z.string(), enabled: z.boolean(), constant: z.boolean(), keys: z.array(z.string()), removed: z.boolean() }).partial() }),
  inspect: z.object(story), relay: z.object({ ...story, reason: z.string().optional() }), 'seal.open': z.object({ ...story, id: num }), press: z.object({ ...story, ...pageWrite, button: z.string(), scriptId: id.optional() }),
  pack: z.object({ id, reviewVersion: id.optional(), version: id.optional() }), 'pack.file': z.object({ id, version: id, reviewVersion: id.optional(), name: z.string(), offset: num.min(0), limit: num.optional() }), 'pack.kit': z.object({ id, version: id, story: id.optional() }), 'pack.remove': z.object({ id, version: id.optional() }), 'pack.csp': z.object({ id, csp }), 'pack.compile': z.object({ uploads: z.array(id).optional(), opId: id.optional(), install: z.boolean().optional(), to: z.string().optional(), model: z.string().optional(), inputs: z.array(id).optional(), handoff: handoff.optional(), upload: id.optional(), path: z.string().optional(), overlay: z.string().optional() }), job: z.object({ id }), 'research.remove': z.object({ packId: id, key: z.string(), provenance: z.object({
    kind: z.enum(['session','adaptation','public']), version: z.string().optional(), storyId: id.optional(), bornTurn: num.optional(),
    checkedAt: num.optional(), conflicts: z.array(z.string()).optional() }).optional() }),
  'theme.save': z.object({ id: z.string().regex(/^[\w-]{1,60}$/), name: z.string().min(1), data: tree }), 'theme.remove': z.object({ id }), 'asset.add': z.object({ owner: z.string().regex(/^(?:theme|cast|table|persona):[\p{L}\p{N}._-]{1,100}$/u), upload: id, name: z.string(), mime: z.string().regex(/^(?:image|font|audio)\/[\w.+-]{1,60}$/) }), 'asset.get': z.object({ id, offset: num.min(0), limit: num.optional() }), 'asset.drop': z.object({ id }), 'font.get': z.object({ name: z.string().regex(/^[a-z][a-z-]{1,40}$/), offset: num.min(0) }), pref: z.object({ key: z.string().regex(/^(?:ui\.[\p{L}\p{N}_.:-]{1,120}|player\.name|persona\.(?:default|card:[\p{L}\p{N}_.:-]{1,100})|engine\.settings|engine\.abilities|prompt\.active)$/u), value: json }),
  'art.find': z.object({ ...ofCard, asks: z.array(ask), note: z.boolean().optional() }), 'art.tried': z.object({ ...ofCard, tries: z.array(z.object({ src: z.string().nullable(), ask: ask.optional() })) }), 'art.get': z.object({ ...ofCard, src: z.string(), offset: num.min(0), limit: num.optional(), small: z.boolean().optional() }), 'art.small': z.object({ src: z.string(), data: z.string() }),
  'art.list': z.object({ ...ofCard, use: label.use.optional(), query: z.string().optional(), lot: id.optional(), offset: num.min(0).optional(), limit: num.min(1).optional() }), 'art.seen': z.object({ ...ofCard, sights: z.array(z.object({ src: z.string(), labels: z.array(z.string()), about: z.string().optional(), also: z.array(z.string()).optional() })) }),
  'art.give': z.object({ ...ofCard, ...label, upload: id }), 'art.set': z.object({ ...ofCard, key: id.optional(), art: z.object(label).nullable() }), 'art.import': z.object({ ...ofCard, upload: id.optional(), path: z.string().optional() }), 'art.forget': z.object({ ...ofCard, lot: id }),
  'page.boot': z.object(story), 'page.refresh': z.object({ ...story, known: z.array(z.string()) }), 'page.append': z.object({ ...story, text: z.string(), action: z.string().optional(), by: z.string() }), 'page.vars': z.object({ ...story, turn: num }), 'page.state': z.object({ ...story, ...pageWrite, tree: tree.optional(), rev: num.optional(), by: z.string() })
    .refine(v => v.tree !== undefined || v.changes !== undefined, '缺少页面状态或路径差量'),
  'page.keep': z.object({ ...story, ...pageWrite, store: pageStore.optional(), globals: tree.optional() })
    .refine(v => v.store !== undefined || v.globals !== undefined || v.changes !== undefined, '缺少存储或路径差量'), 'page.book': z.object(story), 'page.lore': z.object({ ...story, entries: z.array(json), removed: z.array(num).optional(), removeMissing: z.boolean().optional(), by: z.string() }),
  'page.message': z.object({ ...story, turn: num, text: z.string(), role: z.enum(['user', 'assistant']) }), 'page.ask': z.object({ ...story, title: z.string(), prompts: z.array(z.object({ role: z.string(), content: z.string() })), schema: json.optional(), files: z.array(num).optional(), want: z.enum(['text', 'image', 'search']).optional() }), 'page.answer': z.object({ ...story, task: num }),
} satisfies Record<AppOp, z.ZodType>;

type Handlers = { [K in AppOp]: (input: AppApi[K]['in']) => AppApi[K]['out'] | Promise<AppApi[K]['out']> };

export class AppDesk {
  private readonly parts = new Map<string, { chunks: string[]; at: number }>();
  private readonly uploads = new Map<string, { chunks: string[]; total: number; name: string; at: number }>();
  private readonly handlers: Handlers;

  constructor(private readonly engine: ParadiseEngine, private readonly desk: CompileDesk, private readonly now: () => ServerState, private readonly outbox: Outbox, private readonly errands: Errands, private readonly fonts = '') { engine.compiler = desk; this.handlers = this.table(); }

  async call(op: string, args: unknown): Promise<AppResult> {
    const shape = (INPUT as Record<string, z.ZodType>)[op];
    if (!shape) return { ok: false, error: `${APP_TOOL} 没有 ${op} 这项操作` };
    const parsed = shape.safeParse(args ?? {});
    if (!parsed.success) return { ok: false, error: `请求不完整：${parsed.error.issues.map((issue) => `${issue.path.join('.') || op} ${issue.message}`).join('；')}` };
    try {
      const data = await (this.handlers[op as AppOp] as (input: unknown) => unknown)(parsed.data);
      if (op === 'part') return { ok: true, data };
      const body = JSON.stringify(data ?? null);
      // Han text takes three bytes a character, and an answer past the host's limit never reaches the panel.
      if (body.length * 3 < PART_BYTES || Buffer.byteLength(body) < PART_BYTES) return { ok: true, data: data ?? null };
      const key = randomBytes(6).toString('hex');
      const size = Math.floor(PART_BYTES / 3);
      const chunks: string[] = [];
      for (let at = 0; at < body.length;) { let end = Math.min(body.length, at + size); const code = body.charCodeAt(end - 1); if (end < body.length && code >= 0xd800 && code <= 0xdbff) end -= 1; chunks.push(body.slice(at, end)); at = end; }
      this.sweep();
      this.parts.set(key, { chunks, at: Date.now() });
      return { ok: true, parts: { id: key, count: chunks.length } };
    } catch (error) {
      if (!(error instanceof Refusal)) process.stderr.write(`[paradise-tavern] ${op}: ${redact((error as Error).message || String(error))}\n`);
      return { ok: false, error: redact((error as Error).message || String(error)) };
    }
  }

  private sweep(): void { const old = Date.now() - 10 * 60_000; for (const map of [this.parts, this.uploads] as Map<string, { at: number }>[]) for (const [key, value] of map) if (value.at < old) map.delete(key); }

  private taken(key: string, consume = true): { data: Buffer; name: string } {
    const upload = this.uploads.get(key);
    if (!upload || upload.chunks.filter((item) => item !== undefined).length < upload.total) throw new Refusal('文件还没有传完，请重试');
    if (consume) this.uploads.delete(key);
    return { data: Buffer.concat(upload.chunks.map((item) => Buffer.from(item, 'base64'))), name: upload.name };
  }

  private card({ story: open, packId }: OfCard): LoadedPack {
    const { engine } = this;
    if (open) { const { pack, problem } = currentPack(engine, engine.story(open)); if (!pack) throw new Refusal(problem); return pack; }
    const version = packId ? engine.packs.latest(packId) : null;
    if (!version) throw new Refusal('没有这张卡');
    return engine.packs.load(packId!, version);
  }

  private lore(input: OfCard): { pack: LoadedPack; lore: LoreRecord[]; host: TemplateHost | null; edited: Set<number> } {
    const engine = this.engine;
    const pack = this.card(input);
    const open: Story | null = input.story ? engine.story(input.story) : null;
    if (!open) return { pack, lore: pack.lore, host: null, edited: new Set() };
    const head = open.waiting()?.base ?? open.head;
    const edits = [...open.loreEdits(head), ...(open.waiting()?.draft.loreEdits ?? [])] as { uid: number; patch: LorePatch }[];
    const lore = effectiveLore(pack.lore, edits, pack.traits);
    const turn = open.turn(head);
    const host = new TemplateHost({ ...templateBase(pack, open, castOf(open, pack), [], { globals: engine.library.globals() as Tree, symbols: open.waiting()?.draft.symbols ?? open.scriptSnapshot(head).symbols, lore, seed: `${open.id}:list`, now: Date.now(), turn: turn?.depth ?? 0 }), tree: structuredClone(open.waiting()?.draft.tree ?? open.state(head)) });
    return { pack, lore, host, edited: new Set(edits.filter((edit) => Object.keys(edit.patch).length).map((edit) => edit.uid)) };
  }

  private table(): Handlers {
    const { engine, desk } = this;
    const at = (key: string) => engine.story(key);
    const view = (record: LoreRecord, host: TemplateHost | null, edited: Set<number>): LoreView => {
      let open = record.enabled && !record.locked;
      if (open && host) open = host.when(record);
      return { id: record.id, uid: record.uid, title: record.title, kind: record.kind, enabled: record.enabled, constant: record.constant, keys: record.keys, size: record.text.length, open, edited: edited.has(record.uid), conditional: record.when.length > 0 || Boolean(record.body), order: record.order };
    };
    return {
      sync: (input) => { const id = input.story ?? engine.activeId(); if (id) this.errands.tend(id); return syncAnswer(engine, this.now(), input); },
      part: (input) => { const found = this.parts.get(input.id); const chunk = found?.chunks[input.index]; if (chunk === undefined) throw new Refusal('这段数据已经过期，请重试'); found!.at = Date.now(); return chunk; },
      upload: (input) => { this.sweep(); const upload = this.uploads.get(input.id) ?? { chunks: [], total: input.total, name: input.name ?? 'file', at: Date.now() }; if (input.index < 0 || input.index >= input.total || input.total !== upload.total || (upload.chunks[input.index] !== undefined && upload.chunks[input.index] !== input.data)) throw new Refusal('上传分段的序号、总数或内容冲突'); upload.chunks[input.index] = input.data; upload.at = Date.now(); this.uploads.set(input.id, upload); return { received: upload.chunks.filter((item) => item !== undefined).length }; },
      turns: (input) => { const open = at(input.story); const list = open.history(open.head).filter((turn) => turn.depth < input.before).slice(-(input.limit ?? 20)); const { pack } = engine.packOf(open); const dress = dresserFor(pack, castOf(open, pack)); return list.map((turn) => turnView(engine, open, turn, pack, dress)); },
      turn: (input) => { const open = at(input.story); const turn = open.turn(input.id); if (!turn) throw new Refusal('没有这一幕'); return { prose: turn.prose, action: turn.action, state: visibleState(open.state(turn.id), engine.packOf(open, turn.id).pack?.state.notes ?? {}) as Tree }; },
      tree: (input) => { const open = at(input.story); return { head: open.head, nodes: open.db.all('SELECT id, COALESCE(parent_id, 0) AS parent, depth, swipe, scene, info, substr(prose, 1, 160) AS head, action, created_at FROM turns ORDER BY id').map((row) => { const scene = JSON.parse(String(row.scene || '{}')) as Record<string, string>; const info = JSON.parse(String(row.info || '{}')) as { panel?: boolean }; return { id: Number(row.id), parent: Number(row.parent), depth: Number(row.depth), swipe: Number(row.swipe), title: (scene.title || briefOf(String(row.action)) || String(row.action) || String(row.head).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim().slice(0, 60), place: scene.place ?? '', time: scene.time ?? '', at: Number(row.created_at), panel: Boolean(info.panel) }; }) }; },

      'story.create': (input) => engine.createStory(input),
      'story.open': (input) => { engine.activate(input.id); return null; },
      'story.rename': (input) => { engine.rename(input.id, input.title); return null; },
      'story.wear': (input) => { engine.wear(at(input.story), input.id); return null; },
      'story.cast': (input) => { const open = at(input.story); engine.setCast(open, input); if (input.user && !open.db.meta().cfg.who) engine.library.setPref('player.name', input.user); return null; },
      'story.delete': (input) => { engine.deleteStory(input.id); return null; },
      'story.rebind': (input) => engine.rebind(at(input.story), input.packId, input.version, { discardPageConflicts: input.discardPageConflicts }),
      'story.opening': async (input) => ({ turn: await engine.chooseOpening(at(input.story), input.openingId) }),
      'story.import': (input) => {
        let source: string;
        if (input.upload) source = this.taken(input.upload).data.toString('utf8');
        else { const file = path.resolve((input.path ?? '').trim().replace(/^"|"$/g, '')); if (!/\.(?:jsonl|json|txt)$/i.test(file) || !existsSync(file) || !statSync(file).isFile()) throw new Refusal('请给出聊天记录 .jsonl 文件的完整路径'); source = readFileSync(file, 'utf8'); }
        return engine.importStory({ packId: input.packId, version: input.version, title: input.title, who: input.who, text: source });
      },
      'story.export': (input) => { const made = engine.exportStory(at(input.story), input.format, this.outbox.folder()); this.outbox.note(made.file); return made; },
      'story.backup': async input => {
        const story = at(input.story);
        const made = await engine.backupStory(story, this.outbox.folder());
        this.outbox.note(made.file);
        return made;
      },
      'story.restore': input => engine.restoreStory(input.file, input.title),
      'story.tidy': (input) => engine.tidyStory(at(input.story), input.wishes),
      'story.report': (input) => { const open = at(input.story); return { ...engine.importOf(open), sizes: digestSizes(open) }; },
      'story.digest': (input) => { const open = at(input.story); engine.planDigest(open, input.way); return digestView(open); },
      'story.note': (input) => { engine.setNote(at(input.story), input.text); return null; },
      'file.out': (input) => { const file = this.taken(input.upload).data; return { file: this.outbox.put(input.name, file), bytes: file.length }; },
      'file.show': (input) => ({ shown: this.outbox.show(input.file) }),

      act: (input) => { const open = at(input.story); const made = engine.stage(open, { action: input.action, director: input.director, base: input.base, swipeOf: input.swipeOf, idem: input.idem, notes: input.notes, files: input.files }); open.db.setPref('ui:draft', null); return made; },
      abort: (input) => { engine.abort(at(input.story), input.token); return null; },
      'writer.send': (input) => this.errands.send(input),
      'writer.list': () => this.errands.list(),
      'writer.models': (input) => this.errands.models(input),
      'writer.set': async (input) => { await this.errands.set(input); return null; },
      files: (input) => { const open = at(input.story); return [...open.exchange.byTurn(open.history(open.head).map((turn) => turn.id)).values()].flat().concat(open.exchange.loose()).sort((a, b) => a.id - b.id); },
      'file.add': (input) => { const open = at(input.story); if (input.mod && !engine.mods.on(open)[input.mod]) throw new Refusal('插件未开启'); const file = this.taken(input.upload); const gift = open.exchange.put({ name: input.name || file.name, mime: input.mime, note: input.note, data: file.data, preview: input.preview ? this.taken(input.preview).data : null }); if (input.mod) { open.exchange.keep([gift.id], input.mod); return { ...gift, token: 'mod:' + input.mod, path: '' }; } open.db.touch(); return gift; },
      'file.get': (input) => { const { data, size } = at(input.story).exchange.chunk(input.id, input.offset, Math.min(480_000, input.limit ?? 480_000), input.preview); return { data: data.toString('base64'), size }; },
      'file.drop': (input) => { const open = at(input.story); open.exchange.drop(input.id); open.db.touch(); return null; },
      'story.abilities': (input) => { engine.setAbilities(at(input.story), input.value as Record<string, string> | null); return null; },
      'story.house': (input) => { engine.setHouse(at(input.story), input.id); return null; },
      'mod.set': (input) => { engine.mods.set(input.story ? at(input.story) : null, input.mods); return null; },
      'mod.call': (input) => engine.mods.panel(input.story ? at(input.story) : null, input.mod, input.op, input.input) as Promise<Json>,
      'mod.ring': (input) => this.errands.ring(input),
      'prompt.save': (input) => { engine.library.savePrompt(input.preset); return null; },
      'prompt.remove': (input) => { engine.library.deletePrompt(input.id); return null; },
      'persona.save': (input) => { engine.library.savePersona(input.persona); return null; },
      'persona.remove': (input) => { engine.library.deletePersona(input.id); return null; },
      draft: (input) => { at(input.story).db.setPref('ui:draft', input.text || null); return null; },
      branch: (input) => { engine.switchBranch(at(input.story), input.id); return null; },
      'branch.remove': (input) => engine.removeBranch(at(input.story), input.id),
      'turn.edit': (input) => { engine.editTurn(at(input.story), input.id, { prose: input.prose, action: input.action }); return null; },
      check: async input => (await engine.check(input)).record,
      'task.list': input => { const story = at(input.story); return taskViews(story, story.waiting()?.base ?? story.head); },
      'task.cancel': input => { engine.cancel(at(input.story), input.id); return null; },
      'task.resume': async input => { await engine.resumeTask(at(input.story), input.id); return null; },

      'state.set': async (input) => { const { changes, rejected } = await engine.patchState(at(input.story), input.lines, 'user', '玩家'); return { changes, rejected }; },
      'state.full': (input) => { const open = at(input.story); return open.waiting()?.draft.tree ?? open.state(open.head) as Tree; },

      memory: (input) => { const open = at(input.story); return { items: open.memory.items(open.head, { hidden: true }), graph: open.memory.graph(open.head), proposals: open.memory.proposals(open.head) }; },
      'memory.act': (input) => { const open = at(input.story); open.memory.override(open.head, input.id, input.op, input.payload ?? {}); open.db.touch(); return null; },
      'memory.add': (input) => { const open = at(input.story); if (!open.head) throw new Refusal('故事还没有开场'); const read = readMemoryInput(input.text); const result = open.memory.remember(open.head, read.items.map((item) => ({ ...item, src: 'user' })), { user: castOf(open, null).user }); open.db.touch(); return { stored: result.stored.length, notes: [...read.errors, ...result.notes] }; },
      'memory.settle': (input) => { const open = at(input.story); open.memory.settleProposal(open.head, input.id, input.accept); open.db.touch(); return null; },
      'memory.providers': () => memoryProviders(engine.library),
      'memory.configure': input => configureMemory(engine.library, input.config),
      'memory.test': input => testMemoryProvider(engine.library, input.kind, input.config),
      'memory.probe': async input => {
        const open = at(input.story);
        const head = input.head ?? open.waiting()?.base ?? open.head;
        if (head && !open.turn(head)) throw new Refusal('记忆探查所在的幕已不存在');
        const found = await open.memory.probe({ ...input, head }, engine.library);
        open.db.setPref(`inspect:probe:${head}`, { diagnostics: found.diagnostics, comparisons: found.comparisons });
        return found;
      },

      lore: async (input) => {
        const { pack, lore, host, edited } = this.lore(input);
        const query = input.query?.trim().toLowerCase() ?? '';
        let list = lore.filter((record) => !input.kind || (input.kind === 'edited' ? edited.has(record.uid) : input.kind === 'closed' ? !record.enabled : record.kind === input.kind));
        if (query) { const rank = new Map(pack.index().search(query, lore.length || 1).map((item, index) => [item.id, index])); list = list.filter((record) => rank.has(record.id) || record.title.toLowerCase().includes(query) || record.keys.some((key) => key.toLowerCase().includes(query)) || (record.id.startsWith('x') && record.text.toLowerCase().includes(query))).sort((a, b) => Number(!a.title.toLowerCase().includes(query)) - Number(!b.title.toLowerCase().includes(query)) || (rank.get(a.id) ?? 999) - (rank.get(b.id) ?? 999)); }
        const offset = Math.max(0, input.offset ?? 0);
        const build = (reader: TemplateHost | null) => ({ total: list.length, items: list.slice(offset, offset + (input.limit ?? 60)).map(record => view(record, reader, edited)) });
        return host ? renderResolved(host.input, pack.functions, build) : build(null);
      },
      'lore.get': async (input) => {
        const { pack, lore, host, edited } = this.lore(input);
        const record = lore.find((item) => item.id === input.id);
        if (!record) throw new Refusal('没有这条设定');
        const read = (reader: TemplateHost | null) => ({ ...view(record, reader, edited), text: reader?.text(record).trim() || record.text });
        const shown = host ? await renderResolved(host.input, pack.functions, read) : read(null);
        const original = (input.story ? engine.worldbook(at(input.story)) : pack.worldbook()).find((entry) => Number((entry as Tree).uid) === record.uid) as Tree | undefined;
        return { ...shown, content: String(original?.content ?? record.text), when: record.when.map((node) => JSON.stringify(node)), locked: (record as { issues?: string[] }).issues?.join('；') || record.locked || '' };
      },
      'lore.edit': (input) => {
        const open = at(input.story);
        const { patch } = input;
        if (input.uid !== undefined && patch.removed) { open.addLoreEdit(open.head, input.uid, { removed: true }, 'user'); open.db.touch(); return null; }
        engine.editLore(open, [{ ...(input.uid !== undefined ? { uid: input.uid } : {}), ...(patch.title !== undefined ? { name: patch.title } : {}), ...(patch.content !== undefined ? { content: patch.content } : {}), ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}), ...(patch.constant !== undefined || patch.keys ? { strategy: { ...(patch.constant !== undefined ? { type: patch.constant ? 'constant' : 'selective' } : {}), ...(patch.keys ? { keys: patch.keys } : {}) } } : {}) }], { src: 'user' });
        return null;
      },

      inspect: input => inspectView(engine, at(input.story)),
      relay: (input) => engine.prepareRelay(at(input.story), input.reason),
      'seal.open': (input) => { const open = at(input.story); open.db.run('UPDATE sealed_notes SET unsealed = 1 WHERE id = ?', input.id); open.db.touch(); return null; },
      press: (input) => engine.press(at(input.story), input.button, input),

      pack: (input) => {
        const version = input.version ?? engine.packs.latest(input.id);
        if (!version) throw new Refusal('这张卡是旧版编译器的产物，请用原卡重新编译');
        const pack = layerPack(engine.packs.load(input.id, version, input.reviewVersion), []);
        const job = desk.handoff(input.id, version, pack.manifest.reviewVersion);
        const playablePack = desk.playable(input.id);
        const ledger = readFileSync(path.join(pack.dir, PACK_FILES.ledger), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as LedgerRecord);
        const counts = new Map<string, { kind: string; status: string; count: number }>();
        for (const item of ledger) { const key = `${item.kind}|${item.status}`; const row = counts.get(key) ?? { kind: item.kind, status: item.status, count: 0 }; row.count += 1; counts.set(key, row); }
        const media = new Map<string, number>();
        for (const item of pack.ui.media) media.set(item.kind, (media.get(item.kind) ?? 0) + 1);
        return {
          reviewVersions: engine.packs.reviewVersions(input.id, version), jobId: job?.id, reviewSnapshot: job?.reviewSnapshot,
          playablePack, recommendedPack: desk.recommended(input.id) ?? playablePack,
          handoff: job?.handoff, review: job?.review ?? pack.review?.progress, dynamicViews: pack.views,
          manifest: pack.manifest, versions: engine.packs.list().find((item) => item.id === input.id)?.versions ?? [version], openings: openingViews(pack, { user: String(engine.library.pref('player.name') ?? '') || '你', char: pack.manifest.cast.char }), ledger: [...counts.values()], superseded: ledger.filter((item) => item.status === 'superseded').map(({ kind, title, reason }) => ({ kind, title, reason })), views: pack.ui.views, scripts: pack.ui.scripts.map(({ title, enabled, native }) => ({ title, enabled, native })), media: [...media].map(([kind, count]) => ({ kind, count })),
          actions: actionViews(pack), tasks: pack.tasks.map(({ title, note }) => ({ title, note })), programs: pack.programs.map(({ title, phases, schema, buttons }) => ({ title, phases, schema, buttons })), report: readFileSync(path.join(pack.dir, PACK_FILES.report), 'utf8'), csp: engine.library.pref(`csp:${input.id}`) ?? {}, research: engine.library.research(input.id, { version }), affordances: pack.affordances, look: pack.look, stories: engine.sessions().filter((item) => item.packId === input.id).length,
        };
      },
      'pack.file': (input) => { const limit = Math.min(480_000, input.limit ?? 480_000); const { data, size } = engine.packs.chunk(input.id, input.version, input.name, input.offset, limit, input.reviewVersion); return { data: data.toString('base64'), size }; },
      'pack.kit': (input) => {
        const pack = input.story ? currentPack(engine, at(input.story)).pack : layerPack(engine.packs.load(input.id, input.version), []);
        if (!pack || pack.manifest.id !== input.id || pack.manifest.version !== input.version) throw new Refusal('故事的基础卡包已切换，请重新同步');
        return { effective: pack.effective, dynamicViews: pack.views, look: pack.look, fields: pack.schema.fields.filter((item) => typeof item.max === 'number' || typeof item.min === 'number' || item.values?.length || item.note).map((item) => ({ path: item.path.join('.'), ...(typeof item.min === 'number' ? { min: item.min } : {}), ...(typeof item.max === 'number' ? { max: item.max } : {}), ...(item.values?.length ? { values: item.values.filter((value): value is string | number | boolean => value !== null && typeof value !== 'object') } : {}), ...(item.note ? { note: item.note } : {}) })) }; },
      'pack.remove': (input) => {
        const removed = engine.packs.remove(input.id, input.version);
        // Its stories stay and may want their pictures again; without any, nobody does.
        if (!engine.packs.latest(input.id) && !engine.sessions().some((item) => item.packId === input.id)) engine.art.forgetAll(input.id);
        return { removed };
      },
      'pack.csp': (input) => { engine.library.setPref(`csp:${input.id}`, input.csp); return null; },
      'pack.compile': (input) => {
        const keys = [...new Set([...(input.upload ? [input.upload] : []), ...(input.uploads ?? [])])];
        // Upload handles are single-use. A lost response may be retried even
        // after a restart. Resolve the same request identity as CompileDesk.
        if (keys.length && input.opId) {
          const root = input.path?.startsWith('job:') ? desk.job(input.path).rootJobId : input.handoff?.rootJobId;
          const job = engine.library.pref<string>('compile:op:' + digest([root, input.opId]));
          if (job) return { job };
        }
        const local = input.path && !input.path.startsWith('job:') ? [input.path] : [];
        const inputs: string[] = [];
        if (keys.length) {
          const dir = path.join(engine.dataDir, 'workshop', 'incoming', randomBytes(8).toString('hex'));
          mkdirSync(dir, { recursive: true });
          for (const key of keys) {
            const file = this.taken(key, false);
            const name = path.basename(file.name).replace(/[\\/:*?"<>|]/g, '_');
            const safe = !name || /^\.+$/.test(name) ? 'card.png' : name;
            let target = path.join(dir, safe);
            for (let i = 1; existsSync(target); i++) target = path.join(dir, i + '-' + safe);
            writeFileSync(target, file.data, { flag: 'wx' });
            inputs.push(target);
          }
        }
        const companions = input.inputs ?? (keys.length ? input.handoff?.inputs ?? [] : []);
        if (local.length && local[0] !== companions[0]) inputs.push(...local);
        inputs.push(...companions);
        const job = desk.start(input.path ?? inputs[0] ?? '', { ...input, inputs });
        for (const key of keys) this.uploads.delete(key);
        return { job };
      },
      'job.handoff': input => desk.handoff(input),
      'job.resume': input => desk.resume(input),
      'job.pause': input => desk.pause(input),
      capabilities: input => engine.capabilities(input),
      'liveEvolution.set': input => engine.setLiveEvolution(input),
      job: input => desk.job(input.id),
      'job.cancel': input => desk.cancel(input.id),
      'research.remove': (input) => { engine.library.deleteResearch(input.packId, input.key, input.provenance); return null; },

      'theme.save': (input) => { engine.library.saveTheme(input.id, input.name, input.data); return null; },
      'theme.remove': (input) => { engine.library.deleteTheme(input.id); return null; },
      'asset.add': (input) => { const file = this.taken(input.upload); const made = { id: `as-${randomBytes(6).toString('hex')}`, owner: input.owner, name: input.name || file.name, mime: input.mime }; engine.library.addAsset(made, file.data); return { ...made, size: file.data.length }; },
      'asset.get': (input) => { if (input.id.startsWith('held:')) { const own = heldAsset(input.id); if (!own) throw new Refusal('这张图要重新翻开故事才取得到'); return { data: own.data.subarray(input.offset, input.offset + Math.min(480_000, input.limit ?? 480_000)).toString('base64'), size: own.data.length, mime: own.mime }; } const found = engine.library.asset(input.id, input.offset, Math.min(480_000, input.limit ?? 480_000)); if (!found) throw new Refusal('这个素材已经不在了'); return { data: found.data.toString('base64'), size: found.size, mime: found.mime }; },
      'art.find': (input) => { const pack = this.card(input); return input.asks.map((item) => engine.art.find(pack, item, input.note)); },
      'art.tried': (input) => { const pack = this.card(input); for (const { src, ask: item } of input.tries) engine.art.tried(pack, src, item); return null; },
      'art.list': (input) => engine.art.view(this.card(input), input),
      'art.get': (input) => { const { data, ...rest } = engine.art.bytes(this.card(input), input.src, { small: input.small, from: input.offset, most: Math.min(480_000, input.limit ?? 480_000) }); return { data: data.toString('base64'), ...rest }; },
      'art.small': (input) => { engine.art.reduced(input.src, Buffer.from(input.data, 'base64')); return null; },
      'art.seen': (input) => ({ added: engine.art.saw(this.card(input), input.sights) }),
      'art.give': (input) => { const { use, who, name } = input; return { src: engine.art.give(!input.story && !input.packId && use === 'sticker' ? null : this.card(input), { use, who, name }, this.taken(input.upload).data) }; },
      'art.set': (input) => { const pack = this.card(input); if (!input.key) engine.art.restore(pack); else if (input.art) engine.art.assign(pack, input.key, input.art); else engine.art.leave(pack, input.key); return null; },
      'art.import': (input) => {
        const pack = this.card(input);
        if (!input.upload) {
          const source = (input.path ?? '').trim().replace(/^"|"$/g, '');
          // A card's own scripts can call this too. An archive has to be known by name; a folder would lay open whatever lies in it.
          if (/^[\\/]{2}/.test(source)) throw new Refusal('网络位置上的图包请先放到本机，或者直接拖进来');
          if (!/\.(?:zip|cbz)$/i.test(source)) throw new Refusal('按路径只收 .zip 压缩包；文件夹请点「选文件夹」，或者直接拖进来');
          void engine.art.bring(pack, source);
          return null;
        }
        const file = this.taken(input.upload);
        mkdirSync(engine.art.root, { recursive: true });
        const held = path.join(engine.art.root, `incoming-${randomBytes(6).toString('hex')}${/\.[a-z0-9]{2,5}$/i.exec(file.name)?.[0] ?? ''}`);
        writeFileSync(held, file.data);
        const drop = () => rmSync(held, { force: true });
        try { void engine.art.bring(pack, held, path.basename(file.name), drop); } catch (error) { drop(); throw error; }
        return null;
      },
      'art.forget': (input) => ({ removed: engine.art.forget(this.card(input).manifest.id, input.lot) }),
      'font.get': (input) => { const file = path.join(this.fonts, `${input.name}.woff2`); if (!this.fonts || !existsSync(file)) throw new Refusal('插件里没有这款字体'); const data = readFileSync(file); return { data: data.subarray(input.offset, input.offset + 480_000).toString('base64'), size: data.length }; },
      'asset.drop': (input) => { engine.library.deleteAsset(input.id); return null; },
      pref: (input) => { engine.library.setPref(input.key, input.key === 'engine.settings' ? cleanSettings(input.value) : input.value); return null; },

      'page.boot': (input) => pageBoot(engine, at(input.story)),
      'page.refresh': (input) => pageRefresh(engine, at(input.story), input.known),
      'page.append': (input) => ({ turn: engine.appendTurn(at(input.story), input) }),
      'page.vars': input => {
        const open = at(input.story);
        const staged = open.waiting();
        return staged?.base === input.turn && staged.draft.tree ? staged.draft.tree : open.state(input.turn);
      },
      'page.state': input => engine.replaceState(at(input.story), input.tree, input.by, input.rev, input),
      'page.keep': input => engine.keepPage(at(input.story), input),
      'page.book': (input) => engine.worldbook(at(input.story)),
      'page.lore': (input) => engine.editLore(at(input.story), input.entries as Record<string, unknown>[], { src: 'card', removeMissing: input.removeMissing, removed: input.removed }),
      'page.message': (input) => { engine.editTurn(at(input.story), input.turn, input.role === 'user' ? { action: input.text } : { raw: input.text }); return null; },
      'page.ask': (input) => ({ task: engine.ask(at(input.story), { title: input.title, prompts: input.prompts, schema: input.schema, files: input.files, want: input.want }) }),
      'page.answer': (input) => engine.answerOf(at(input.story), input.task),
    };
  }
}
