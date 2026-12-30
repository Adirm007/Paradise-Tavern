/** Shared by both lifecycle hooks: read the event, answer with exactly the keys the host accepts, never block on failure. */
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { aideKey, Aides, type Met } from '../core/aides';
import { resolveDataDir } from '../core/paths';
import { Writers } from '../core/writers';
import { TOKEN, type aideOf, type CompileIntent } from '../shared/phrases';
import type { JobView } from '../shared/api';
import { redact } from '../sandbox/diagnostics';

export interface HookEvent { invocationNum?: number; lastUserInput?: string; transcriptPath?: string; terminationReason?: string; continuationActive?: boolean; conversationId?: string; rootConversationId?: string; modelName?: string }

export function answer(run: (event: HookEvent) => object | null): void {
  let out: object = {};
  try { out = run(JSON.parse(readFileSync(0, 'utf8')) as HookEvent) ?? {}; } catch { /* a hook that cannot tell stays out of the way */ }
  process.stdout.write(JSON.stringify(out));
}

const open = (file: string): DatabaseSync | null => (existsSync(file) ? new DatabaseSync(file, { readOnly: true }) : null);

/** Opens the library for a word about this conversation. A helper the agent sent off has a conversation of its own, but nobody is to be found there afterwards. */
function about<T>(event: HookEvent, run: (library: DatabaseSync, conversation: string) => T): T | null {
  const { conversationId: conversation, rootConversationId: root } = event;
  if (!conversation || (root && root !== conversation)) return null;
  try {
    const file = path.join(resolveDataDir({ argv: [], allowFallback: true }), 'library.db');
    if (!existsSync(file)) return null;
    const library = new DatabaseSync(file);
    try { library.exec('PRAGMA busy_timeout = 1500'); return run(library, conversation); } finally { library.close(); }
  } catch { return null; }
}

/** Notes that this conversation has met a phrase, and that a story named in it is written here from now on. True when the phrase is new to the conversation. */
export const note = (event: HookEvent, phrase: string, key: string): boolean => about(event, (library, conversation) => {
  const writers = new Writers(library);
  const fresh = writers.meet(conversation, phrase, event.modelName ?? '');
  const owner = key ? library.prepare('SELECT session_id FROM tokens WHERE token = ?').get(key) as { session_id: string } | undefined : undefined;
  if (owner && (fresh || Number(event.invocationNum ?? 0) === 0)) writers.hear(owner.session_id, { conversation, model: event.modelName ?? '', phrase: key });
  return fresh;
}) ?? false;

/** Only route fields go to the host. The tool provides the actual workshop and versioned evidence. */
export function compileRoute(event: HookEvent, target: string, intent: CompileIntent, phrase: string) {
  const id = target.slice(4);
  const route = {
    tool: 'rp_compile_card',
    arguments: { job: target },
    skill: 'paradise-transpile',
    intent,
    workflow: 'plan-before-compile',
    instruction: '先调 rp_compile_card 读取作业与工坊摸底材料，按 paradise-transpile 完成全量摸底（并对已有技术拆包跑 audit 体检），向玩家提交《整卡进化计划》等待明确敲定；敲定后再改写 overlay、清理不可运行的旧 ST 壳子与双轨协议，通过 gate 与 audit 后沿同根作业发布。',
  };
  const file = path.join(resolveDataDir({ argv: [], allowFallback: true }), 'library.db');
  if (!existsSync(file)) return { ...route, found: false };
  const conversation = event.conversationId;
  const here = conversation && (!event.rootConversationId || event.rootConversationId === conversation);
  const library = new DatabaseSync(file, { readOnly: !here });
  try {
    library.exec('PRAGMA busy_timeout = 1500');
    const key = 'compile:job:' + id;
    const row = library.prepare('SELECT value FROM prefs WHERE key=?').get(key);
    if (!row) return { ...route, found: false };
    const job: JobView = JSON.parse(String(row.value));
    const { rootJobId = id, attemptId, workshopRevision, stage, successorJobId } = job;
    let { handoffState } = job;
    // Compare-and-set: a late hook may arrive after a pause or a different worker's receipt.
    if (here && !successorJobId && job.state !== 'running' &&
        (handoffState === 'queued' || handoffState === 'dispatched' || handoffState === 'waiting_writer') &&
        (stage === intent || handoffState === 'waiting_writer')) {
      const model = event.modelName ?? '';
      job.assignee = { ...(job.assignee?.conversation === conversation && job.assignee), kind: 'writer', conversation, model, claimedAt: Date.now() };
      job.handoffState = 'claimed';
      job.stage = intent;
      delete job.waitReason;
      if (job.handoff) {
        Object.assign(job.handoff, { stage: intent, handoffState: 'claimed', assignee: job.assignee });
        delete job.handoff.waitReason;
      }
      const changed = library.prepare('UPDATE prefs SET value=?,updated_at=? WHERE key=? AND value=?')
        .run(JSON.stringify(job), Date.now(), key, String(row.value));
      if (changed.changes) {
        new Writers(library).hear('compile:' + rootJobId, { conversation, model, phrase });
        handoffState = 'claimed';
      }
    }
    return { ...route, rootJobId, attemptId, workshopRevision, stage: handoffState === 'claimed' ? job.stage : stage,
      handoffState, successorJobId, state: job.state, pending: job.pending.length, installed: job.installed ?? !!job.pack };
  } catch (error) {
    return { ...route, error: redact((error as Error).message) };
  } finally { library.close(); }
}

type Call = NonNullable<ReturnType<typeof aideOf>>;
/** An agent some plugin keeps has come in: what it finds on its desk. From its first order on, this is the conversation it works in. */
export const meet = (event: HookEvent, call: Call, phrase: string): Met | null => about(event, (library, conversation) => {
  const key = aideKey(call.story, call.mod);
  const aides = new Aides(library);
  const writers = new Writers(library);
  if (call.mod === 'chat') {
    // A pasted phrase may be in a different contact's conversation. Leave the order
    // untouched so the same phrase can still be used at its destination or in a new chat.
    const intended = aides.of(key)?.meant;
    if (writers.occupied(conversation, key) ||
        (conversation !== intended && library.prepare('SELECT 1 FROM hearings WHERE conversation=?').get(conversation))) {
      return { step: 'done' };
    }
  }
  const met = aides.meet(key, call.serial, conversation);
  if (met && met.step !== 'done') {
    if (writers.meet(conversation, phrase, event.modelName ?? '') || Number(event.invocationNum ?? 0) === 0) writers.hear(key, { conversation, model: event.modelName ?? '', phrase: `${call.mod} · ${call.story}#${call.serial}` });
  }
  return met;
});
/** Whether the order an agent came with is still in its hands. */
export const unfinished = (event: HookEvent, call: Call): boolean => about(event, (library, conversation) => { const row = new Aides(library).of(aideKey(call.story, call.mod)); return row?.state === 'taken' && row.serial === call.serial && row.meant === conversation; }) ?? false;

/** Where a turn token stands, looked up through the library so it works for any story, not just the open one. */
export function statusOf(token: string): { status: string; depth: number } | null {
  const data = resolveDataDir({ argv: [], allowFallback: true });
  const library = open(path.join(data, 'library.db'));
  if (!library) return null;
  const owner = library.prepare('SELECT session_id FROM tokens WHERE token = ?').get(token.toUpperCase()) as { session_id: string } | undefined;
  library.close();
  if (!owner || !/^[\p{L}\p{N}_-]+$/u.test(owner.session_id)) return null;
  const story = open(path.join(data, 'sessions', `${owner.session_id}.db`));
  if (!story) return null;
  const row = story.prepare('SELECT s.status, COALESCE(t.depth, 0) + 1 AS depth FROM staged_actions s LEFT JOIN turns t ON t.id = s.base_turn WHERE s.turn_token = ?').get(token.toUpperCase()) as { status: string; depth: number } | undefined;
  story.close();
  return row ?? null;
}

/** The latest token this conversation asked for, read from the end of its transcript. */
export function lastToken(file: string | undefined): string | null {
  if (!file || !existsSync(file)) return null;
  const handle = openSync(file, 'r');
  try {
    const { size } = fstatSync(handle);
    const chunk = Buffer.alloc(Math.min(size, 400_000));
    readSync(handle, chunk, 0, chunk.length, size - chunk.length);
    return chunk.toString('utf8').match(new RegExp(TOKEN.source, 'gi'))?.at(-1)?.toUpperCase() ?? null;
  } finally { closeSync(handle); }
}
