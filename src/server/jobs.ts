/** The library owns attempts and deliveries. A workshop is mutable, a compiled attempt is not. */
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, watch, type FSWatcher } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { Refusal, type ParadiseEngine } from '../core/engine';
import { alive } from '../courier/host';
import { redact } from '../sandbox/diagnostics';
import type {
  BehaviorCase, CompileEvidence, CompileHandoff, CompileJob, CompileStage, EvolutionIssue, JobHandoffRequest,
  JobRequest, JobResumeRequest, PackRef, ReviewLedger, ReviewProgress, ReviewSnapshot, SourceRef, UsageLedger,
} from '../shared/api';
import { COURIER_FILE } from '../shared/courier';
import { captureReviewSnapshot, verifiedRun } from '../shared/evolution';
import { hashFile } from '../shared/gate';
import { PACK_FILES, type PendingItem } from '../shared/pack';
import { compileOf, compilePhrase, type CompileIntent } from '../shared/phrases';
import { fingerprintInputs } from '../transpiler/cache';
import { readOverlay } from '../transpiler/overlay';
import { readArrayField, readJsonArray, readJsonFields, writeJsonFile } from '../transpiler/trace-store';
import type { Delivery, Errands } from './errands';

const CARD_FILE = /\.(?:png|apng|webp|jsonl?|charx|jpe?g|[cm]?js|html?|css|txt|md)$/i;
const PREFIX = 'compile:job:';
const plain = (id: string) => id.replace(/^job:/, '');
const digest = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const errorText = (error: unknown) => redact(error instanceof Error ? error.message : String(error));
const issue = (errors: EvolutionIssue[]) => errors.map(item => [item.where, item.message].filter(Boolean).join('：')).join('；');
const asIntent = (stage?: CompileStage): CompileIntent | undefined =>
  stage === 'repair' || stage === 'review' || stage === 'diff' || stage === 'resume' || stage === 'install' ? stage : undefined;
const fileHash = (file?: string) => file && existsSync(file) ? hashFile(file) : null;

interface StartOptions {
  inputs?: string[]; overlay?: string; id?: string; install?: boolean; handoff?: CompileHandoff;
  opId?: string; to?: string; model?: string; writer?: boolean;
}
interface Answer {
  handoff: CompileHandoff; review: ReviewProgress; reviewSnapshot?: ReviewSnapshot; pack: string;
  id: string; version: string; reviewVersion?: string; title: string; ready: boolean; pending: number; gate: EvolutionIssue[]; published?: boolean;
}
interface Control {
  started: number; owner?: number; compiler?: number; packId?: string; writer?: boolean;
  to?: string; model?: string; installedAt?: number; published?: boolean; pausedFrom?: CompileJob['handoffState'];
  sending?: { pid: number; key: string }; waitingForCourier?: boolean;
  overlayHash?: string;
  completedRevision?: string;
}
type RecordJob = CompileJob & { control: Control };
type Sender = Pick<Errands, 'dispatch' | 'compileRoute' | 'awake'>;
const emptyEvidence = (): CompileEvidence => ({ technical: { ready: false, installed: false, pending: 0 }, engineVerified: { cases: [], runs: [] }, subjective: [] });

export class CompileDesk {
  private readonly children = new Map<string, ChildProcess>();
  private readonly running = new Map<string, RecordJob>();
  private readonly done = new Map<string, Promise<CompileJob>>();
  private readonly deliveries = new Map<string, Promise<Delivery>>();
  private readonly ledgers = new Map<string, { stamp: string; progress: ReviewProgress }>();
  private errands?: Sender;
  private watcher?: FSWatcher;
  private readonly workshops = new Map<string, FSWatcher>();
  private closed = false;

  constructor(private readonly engine: ParadiseEngine, readonly cli: string, errands?: Sender) {
    // Only interrupted work is recovered. Opening a shelf must never initiate a fresh review.
    for (const row of engine.library.db.prepare("SELECT key FROM prefs WHERE key GLOB 'compile:job:*' AND (json_extract(value,'$.state')='running' OR json_extract(value,'$.control.sending') IS NOT NULL)").all()) {
      this.get(String(row.key).slice(PREFIX.length));
    }
    if (errands) this.connect(errands);
  }

  connect(errands: Sender): void {
    this.errands = errands;
    errands.compileRoute = async input => {
      const call = compileOf(input.phrase);
      if (!call || !this.has(call.target)) throw new Refusal('找不到要补编译的那张卡');
      return this.send({ ...input, id: call.target, stage: call.intent });
    };
    if (!this.watcher) {
      this.watcher = watch(this.engine.dataDir, { persistent: false }, (_, name) => {
        if (!name || name === COURIER_FILE) this.recover();
      });
      this.watcher.on('error', error => process.stderr.write('[compile] ' + errorText(error) + '\n'));
    }
    for (const row of this.engine.library.db.prepare("SELECT key FROM prefs WHERE key GLOB 'compile:job:*' AND json_extract(value,'$.successorJobId') IS NULL AND json_extract(value,'$.handoffState') IN ('claimed','queued','waiting_writer','dispatched')").all()) {
      const job = this.get(String(row.key).slice(PREFIX.length));
      this.observe(job);
      if (job.handoffState === 'claimed') this.reviewing(job.id);
    }
    this.recover();
  }

  /** A writer uses the CLI outside this process. Observe the writable ledger, never a pack's frozen copy. */
  private observe(job: RecordJob) {
    const { rootJobId: root, workshopDir: folder } = job;
    if (this.closed || !job.handoff?.review || this.workshops.has(root) || !existsSync(folder)) return;
    const report = (error: unknown) => process.stderr.write('[compile:workshop] ' + errorText(error) + '\n');
    // Do not watch staging subdirectories: their atomic rename must be free to complete on Windows.
    const observer = watch(folder, { persistent: false }, (_, name) => {
      if (this.closed || name !== 'review.json') return;
      try { this.reviewing(root); } catch (error) { report(error); }
    });
    observer.on('error', report);
    this.workshops.set(root, observer);
  }

  private reviewing(id: string) {
    const job = this.latest(id);
    const file = job.handoff?.review;
    if (!file || job.handoffState !== 'claimed' || !existsSync(file)) return;
    const current = this.progress(file);
    if (digest(current) === digest(job.review)) return;
    this.atomic(() => {
      const live = this.get(job.id);
      if (live.handoffState !== 'claimed' || live.successorJobId) return;
      live.handoffState = 'reviewing';
      if (live.handoff) live.handoff.cursor = current.cursor;
      this.save(live);
    });
  }

  private recover() {
    if (this.closed || !this.errands?.awake) return;
    for (const row of this.engine.library.db.prepare("SELECT key FROM prefs WHERE key GLOB 'compile:job:*' AND json_extract(value,'$.handoffState') IN ('queued','waiting_writer')").all()) {
      const job = this.get(String(row.key).slice(PREFIX.length));
      if (!job.successorJobId && !job.control.sending && job.state !== 'running' &&
          (job.handoffState === 'queued' || job.control.waitingForCourier)) this.automatic(job);
    }
  }

  /** Reserve before spawning or crossing a process boundary. Hooks and other MCP processes share this lock. */
  private atomic<T>(run: () => T): T {
    const db = this.engine.library.db;
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = run();
      db.exec('COMMIT');
      return result;
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  private syncHandoff(job: RecordJob) {
    if (!job.handoff) return;
    const { rootJobId, parentJobId, successorJobId, attemptId, inputFingerprint, workshopDir, workshopRevision,
      stage, handoffState, assignee, waitReason, playablePack, recommendedPack } = job;
    Object.assign(job.handoff, { rootJobId, parentJobId, successorJobId, attemptId, inputFingerprint, workshopDir,
      workshopRevision, stage, handoffState, assignee, waitReason, playablePack, recommendedPack });
  }
  private save(job: RecordJob) {
    this.syncHandoff(job);
    this.engine.library.setPref(PREFIX + job.id, job);
  }
  has(id: string) { return !!this.engine.library.pref(PREFIX + plain(id)); }

  private get(key: string): RecordJob {
    const id = plain(key);
    const live = this.running.get(id);
    if (live) return live;
    const job = this.engine.library.pref<RecordJob>(PREFIX + id);
    if (!job) throw new Refusal('这次编译的记录已经不在了，请重新开始');
    if (!job.control) this.upgrade(job);
    if (job.state === 'running' && !alive(job.control.owner ?? 0)) {
      job.state = 'failed';
      job.handoffState = 'paused';
      job.waitReason = job.error = '编译进程已断开，可沿原输入与审读台账续编';
      if (job.review) job.review.status = 'paused';
      this.save(job);
    }
    if (job.control.sending && !alive(job.control.sending.pid)) {
      // The host might have accepted the message just before shutdown. A hook receipt wins.
      delete job.control.sending;
      if (job.handoffState === 'queued') {
        job.handoffState = 'waiting_writer';
        job.waitReason = '服务在投递时断开，未取得回执，可核对主笔对话后续办';
      }
      this.save(job);
    }
    return job;
  }

  /** Old rows have no reliable parent. Preserve the saved progress, never source it from today's ledger. */
  private upgrade(job: RecordJob) {
    const dir = path.join(this.engine.dataDir, 'workshop', job.id);
    const ref = job.pack ?? job.handoff?.pack;
    const inputs = job.inputs ?? job.handoff?.inputs ?? [job.source];
    let inputFingerprint = '';
    try { if (inputs.every(file => existsSync(file))) inputFingerprint = fingerprintInputs(inputs).fingerprint; }
    catch (error) { job.log.push(errorText(error)); }
    Object.assign(job, {
      rootJobId: job.id, attemptId: job.id, workshopDir: dir, inputFingerprint,
      workshopRevision: digest([inputFingerprint, ref, job.review]), stage: job.handoff ? job.pending.length ? 'repair' : 'review' : 'install',
      control: { started: 0 }, installed: !!job.pack, install: !!job.pack || job.state !== 'ready', inputs,
      handoffState: job.state === 'cancelled' ? 'cancelled' : job.state === 'failed' ? 'failed' : 'waiting_writer',
      waitReason: job.error || '历史作业，可手动接续', playablePack: job.pack ?? undefined, usage: [],
    });
    job.evidence = emptyEvidence();
    job.evidence.technical = { ready: job.state === 'ready', installed: !!job.pack, pending: job.pending.length };
    if (ref && job.review) {
      const at = Number(this.engine.library.db.prepare('SELECT updated_at FROM prefs WHERE key=?').get(PREFIX + job.id)?.updated_at);
      Object.assign(job, { reviewSnapshot: captureReviewSnapshot({ pack: ref, inputFingerprint,
        workshopRevision: job.workshopRevision, progress: job.review, evidence: job.evidence, at }) });
    }
    if (job.handoff) {
      mkdirSync(dir, { recursive: true });
      const review = path.join(dir, 'review.json');
      const from = job.handoff.review;
      if (from && existsSync(from) && !existsSync(review)) copyFileSync(from, review);
      job.handoff.review = review;
      const imported = this.overlay(dir, job.handoff.overlay || job.overlay);
      job.overlay = job.handoff.overlay = imported.file;
      if (imported.error) job.log.push(imported.error);
    }
    this.save(job);
  }

  private progress(file: string): ReviewProgress {
    const stat = statSync(file, { bigint: true });
    const stamp = [stat.ino, stat.mtimeNs, stat.size].join('/');
    const cached = this.ledgers.get(file);
    if (cached?.stamp === stamp) return cached.progress;
    const { progress } = readJsonFields<ReviewLedger>(file, ['progress']);
    if (!progress) throw new Error('台账中缺少进度 ' + file);
    this.ledgers.set(file, { stamp, progress });
    return progress;
  }

  job(key: string): CompileJob {
    const record = this.get(key);
    const { control, ...job } = record;
    if (this.running.has(record.id)) return job; // keep the live stderr array for observers
    if (job.reviewSnapshot) {
      const reviewSnapshot = captureReviewSnapshot(job.reviewSnapshot);
      Object.assign(job, { reviewSnapshot, review: reviewSnapshot.progress, evidence: reviewSnapshot.evidence });
    }
    const ledger = job.handoff?.review;
    if (ledger && existsSync(ledger)) {
      try {
        job.workshopProgress = structuredClone(this.progress(ledger));
        if (job.handoff && !job.successorJobId) job.handoff.cursor = job.workshopProgress.cursor;
      } catch (error) {
        job.workshopProgress = { phase: 'review', read: 0, total: 0, status: 'failed', detail: errorText(error) };
      }
    }
    return job;
  }

  private installed(id: string, published = false): PackRef | undefined {
    const rows = this.engine.library.db.prepare("SELECT value FROM prefs WHERE key GLOB 'compile:job:*' AND json_extract(value,'$.pack.id')=? ORDER BY COALESCE(json_extract(value,'$.control.installedAt'),0) DESC, rowid DESC");
    for (const row of rows.iterate(id)) {
      const job: RecordJob = JSON.parse(String(row.value));
      const ref = job.pack;
      if (!ref || (published && !job.control?.published)) continue;
      if (this.engine.packs.dir(ref.id, ref.version, ref.reviewVersion)) return ref;
    }
    return;
  }
  recommended(packId: string): PackRef | undefined { return this.installed(packId, true); }
  playable(packId: string): PackRef | undefined {
    const installed = this.installed(packId);
    if (installed) return installed;
    const pack = this.engine.packs.list().find(item => item.id === packId && item.usable);
    return pack ? { id: packId, version: pack.version, reviewVersion: pack.reviewVersion } : undefined;
  }

  handoff(id: string, version: string, reviewVersion?: string): CompileJob | undefined;
  handoff(input: JobHandoffRequest): Promise<CompileJob>;
  handoff(input: JobHandoffRequest | string, version?: string, reviewVersion?: string) {
    if (typeof input !== 'string') return this.send(input).then(() => this.job(this.latest(input.id).id));
    const rows = this.engine.library.db.prepare("SELECT value FROM prefs WHERE key GLOB 'compile:job:*' AND json_extract(value,'$.pack.id')=? AND json_extract(value,'$.pack.version')=? ORDER BY COALESCE(json_extract(value,'$.control.installedAt'),0) DESC, rowid DESC");
    for (const row of rows.iterate(input, version!)) {
      const job: RecordJob = JSON.parse(String(row.value));
      if (!reviewVersion || job.pack?.reviewVersion === reviewVersion) return this.job(job.id);
    }
    return undefined;
  }

  private latest(key: string): RecordJob {
    let job = this.get(key);
    const seen = new Set<string>();
    while (job.successorJobId) {
      if (seen.has(job.id)) throw new Refusal('作业后继出现循环 ' + job.id);
      seen.add(job.id);
      job = this.get(job.successorJobId);
    }
    return job;
  }
  private stale(input: JobRequest, job: RecordJob) {
    return plain(input.id) !== job.id || (input.attemptId && input.attemptId !== job.attemptId) ||
      (input.workshopRevision && input.workshopRevision !== job.workshopRevision);
  }

  finished(key: string): Promise<CompileJob> {
    const id = plain(key);
    return this.done.get(id) ?? Promise.resolve(this.job(id));
  }

  private automatic(job: RecordJob) {
    void this.send({ id: job.id, stage: job.stage, to: job.control.to, model: job.control.model })
      .catch(error => process.stderr.write('[compile] ' + errorText(error) + '\n'));
  }

  private send(input: JobHandoffRequest): Promise<Delivery> {
    const request = this.latest(input.id);
    const stage = asIntent(input.stage) ?? asIntent(request.stage) ?? (request.pending.length ? 'repair' : 'review');
    const key = 'compile:delivery:' + digest([request.rootJobId, request.workshopRevision, stage]);
    const active = this.deliveries.get(key);
    if (active) return active;
    const promise = this.deliver(input, stage, key).finally(() => this.deliveries.delete(key));
    this.deliveries.set(key, promise);
    return promise;
  }

  private async deliver(input: JobHandoffRequest, stage: CompileIntent, key: string): Promise<Delivery> {
    const { library } = this.engine;
    const decline = (text: string): Delivery => ({ done: false, why: 'refused', text });
    const reserved = this.atomic((): RecordJob | Delivery => {
      const job = this.latest(input.id);
      if (this.stale(input, job)) return decline('该次作业已由后继接手');
      if (job.state === 'running' || job.control.sending) return decline('作业正在进行中');
      if (job.handoffState === 'cancelled' || job.handoffState === 'paused') return decline(job.waitReason ?? '已暂停');
      const known = library.pref<Delivery>(key);
      if (known?.done) return { ...known, opened: false };
      if (['claimed', 'reviewing', 'dispatched'].includes(job.handoffState) && job.stage === stage) {
        return decline('本次已有接手方');
      }
      if (job.stage === 'install' && !job.handoff?.review && stage !== 'install') return decline('已有产物没有原始输入');
      job.stage = stage;
      job.handoffState = 'queued';
      delete job.waitReason;
      job.control.waitingForCourier = false;
      job.control.to = input.to;
      job.control.model = input.model;
      job.control.sending = { pid: process.pid, key };
      this.save(job);
      return job;
    });
    if ('done' in reserved) return reserved;
    this.observe(reserved);
    const { id } = reserved;
    const current = () => {
      const job = this.get(id);
      return job.control.sending?.key === key && job.handoffState === 'queued' && !job.successorJobId;
    };
    const at = Date.now();
    let result: Delivery;
    try {
      const { to, model, fresh } = input;
      result = this.errands?.awake ? await this.errands.dispatch({ phrase: compilePhrase('job:' + id, stage), to, model, fresh }, current)
        : { done: false, why: 'asleep', text: '信使没有在岗，可手动接手或稍后续办' };
    } catch (error) { result = decline(errorText(error)); }

    return this.atomic(() => {
      const job = this.get(id);
      if (job.control.sending?.key !== key) return result;
      delete job.control.sending;
      const claimed = job.handoffState === 'claimed' || job.handoffState === 'reviewing';
      if (claimed && job.assignee?.conversation && !result.done) {
        const writer = library.writers.of('compile:' + job.rootJobId);
        result = { done: true, opened: false, conversation: job.assignee.conversation,
          model: job.assignee.model ?? '', title: writer?.title ?? '' };
      }
      if (result.done) {
        library.setPref(key, result);
        this.usage(job, { at, model: result.model, ms: Date.now() - at, service: 'writer', ok: true, requestId: key });
        if (job.handoffState === 'queued' && !job.successorJobId) {
          job.handoffState = 'dispatched';
          const assignee = { kind: 'courier' as const, conversation: result.conversation, model: result.model, title: result.title };
          job.assignee = assignee;
        } else if (claimed && job.assignee?.conversation === result.conversation) {
          Object.assign(job.assignee!, { title: result.title });
        }
      } else if (job.handoffState === 'queued' && !job.successorJobId) {
        job.handoffState = 'waiting_writer';
        job.waitReason = result.text || '尚未选择接手主笔';
        job.control.waitingForCourier = result.why === 'asleep';
      }
      this.save(job);
      return result;
    });
  }

  private usage(job: RecordJob, row: UsageLedger) {
    const entry: UsageLedger = { category: 'first_compile', rootJobId: job.rootJobId, attemptId: job.attemptId, reusable: true, ...row };
    (job.usage ??= []).push(entry);
    this.engine.library.recordUsage(entry);
  }

  async pause(input: JobRequest): Promise<CompileJob> {
    const job = this.latest(input.id);
    if (this.stale(input, job) || ['paused', 'cancelled', 'published'].includes(job.handoffState)) return this.job(job.id);
    return this.stop(job, true);
  }
  async cancel(key: string): Promise<CompileJob> {
    const job = this.get(key);
    if (job.successorJobId || job.handoffState === 'published' || job.handoffState === 'cancelled') return this.job(job.id);
    return this.stop(job, false);
  }
  private async stop(job: RecordJob, pause: boolean): Promise<CompileJob> {
    const child = this.children.get(job.id);
    if (job.state === 'running' && !child) throw new Refusal('编译进程属于另一服务实例，请从原实例中止');
    const previous = job.handoffState;
    job.control.pausedFrom = previous;
    job.handoffState = pause ? 'paused' : 'cancelled';
    job.waitReason = pause ? '已暂停，保留输入、工坊和续办位置' : '已主动取消，保留本次工坊与已有产物';
    job.control.waitingForCourier = false;
    if (child) {
      job.state = 'cancelled';
      if (job.review) job.review.status = job.handoffState;
    }
    this.save(job);
    if (!child) return this.job(job.id);
    try {
      if (child.pid && child.exitCode === null && child.signalCode === null) {
        if (process.platform === 'win32') {
          const exe = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
          const status = await new Promise<number | null>((resolve, reject) => {
            const kill = spawn(exe, ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
            kill.once('error', reject).once('close', resolve);
          });
          if (status !== 0 && child.exitCode === null && child.signalCode === null) throw new Error('中止编译进程树失败，taskkill ' + status);
        } else {
          try { process.kill(-child.pid, 'SIGTERM'); }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
        }
      }
      return await this.finished(job.id);
    } catch (error) {
      if (this.children.has(job.id)) {
        job.state = 'running';
        job.handoffState = previous;
        if (job.review) job.review.status = 'running';
        job.waitReason = errorText(error);
        this.save(job);
      }
      throw error;
    }
  }

  async close() {
    this.closed = true;
    this.watcher?.close();
    for (const observer of this.workshops.values()) observer.close();
    this.workshops.clear();
    await Promise.all([...this.children.keys()].map(id => this.pause({ id })));
    await Promise.all(this.deliveries.values());
  }

  async resume(input: JobResumeRequest): Promise<CompileJob> {
    const job = this.latest(input.id);
    if (this.stale(input, job) || job.state === 'running') return this.job(job.id);
    const intent = asIntent(input.stage);
    const unchanged = !input.overlay && !input.inputs?.length;
    if (unchanged && (intent === 'install' || (input.install === true && job.state === 'ready' && !job.installed))) {
      return this.installAttempt(job);
    }
    if (unchanged && job.stage === 'install' && job.installed && (!input.stage || intent === 'install')) return this.job(job.id);
    if (unchanged && input.install === undefined && job.state !== 'cancelled' && job.state !== 'failed' &&
        (intent || (job.handoffState === 'paused' && input.stage !== 'recompile'))) {
      if (job.handoffState === 'paused' || job.handoffState === 'cancelled') {
        const from = job.control.pausedFrom;
        job.handoffState = from === 'claimed' || from === 'reviewing' || from === 'dispatched' ? from : 'waiting_writer';
        delete job.waitReason;
        this.save(job);
      }
      return this.handoff({ ...input, stage: intent ?? 'resume' });
    }
    return this.job(this.start('job:' + job.id, { inputs: input.inputs, overlay: input.overlay, install: input.install, opId: input.opId }));
  }

  /** Install the exact output selected on the panel. Subsequent edits to the workshop are irrelevant. */
  private installAttempt(parent: RecordJob): CompileJob {
    if (parent.installed) return this.job(parent.id);
    if (!parent.dir || parent.state !== 'ready' || !parent.handoff?.pack) throw new Refusal('这次作业尚无通过门禁的成品');
    const { reviewSnapshot, ...source } = parent;
    const job: RecordJob = {
      ...source, id: randomUUID(), parentJobId: parent.id, attemptId: randomUUID(),
      stage: 'install', handoffState: 'queued', state: 'running', install: true,
      control: { started: Date.now(), owner: process.pid }, assignee: { kind: 'service' },
      usage: [], log: [], evidence: emptyEvidence(), waitReason: undefined,
    };
    const reserved = this.atomic(() => {
      const live = this.latest(parent.id);
      if (live.id !== parent.id) return live.id;
      live.successorJobId = job.id;
      this.save(live);
      this.save(job);
      return job.id;
    });
    if (reserved !== job.id) return this.job(reserved);
    try {
      const expected = parent.handoff.pack;
      const manifest = JSON.parse(readFileSync(path.join(job.dir, PACK_FILES.manifest), 'utf8'));
      if (manifest.id !== expected.id || manifest.version !== expected.version || manifest.reviewVersion !== expected.reviewVersion) {
        throw new Error('所选成品与作业记录的版本不一致');
      }
      this.install(job, job.dir);
      if (reviewSnapshot) {
        const technical = job.evidence!.technical;
        job.evidence = { ...structuredClone(reviewSnapshot.evidence) as CompileEvidence, technical };
      }
      this.snapshot(job, reviewSnapshot);
      job.handoffState = 'waiting_writer';
      job.waitReason = '仅安装已有产物，未派发首编';
    } catch (error) { this.fail(job, error); }
    this.complete(job);
    return this.job(job.id);
  }

  /** Import the overlay, including file-backed mechanisms and HTML, without editing the caller's files. */
  private overlay(dir: string, source?: string): { file: string; hash: string; error?: string } {
    const original = source && existsSync(source) ? path.resolve(source) : path.join(dir, 'overlay.json');
    if (!existsSync(original)) writeJsonFile(original, { spec: 'paradise-overlay/v1', mechanisms: [] });
    const file = path.dirname(original) === dir && path.basename(original) !== 'review.json' ? original
      : path.join(dir, 'overlay-' + randomUUID() + '.json');
    try {
      const material = readOverlay(original);
      if (file !== original) writeJsonFile(file, material);
      return { file, hash: digest(material) };
    } catch (error) {
      // Keep malformed input and its exact diagnostic addressable as a failed attempt.
      if (file !== original) copyFileSync(original, file);
      return { file, hash: hashFile(file), error: errorText(error) };
    }
  }

  private parent(handoff?: CompileHandoff): RecordJob | undefined {
    if (!handoff) return;
    if (handoff.attemptId) {
      const row = this.engine.library.db.prepare("SELECT key FROM prefs WHERE key GLOB 'compile:job:*' AND json_extract(value,'$.attemptId')=?").get(handoff.attemptId);
      if (row) return this.get(String(row.key).slice(PREFIX.length));
    }
    // v1 handoffs do not carry an attempt. Match their workshop and artifact, never a card title.
    if (handoff.dir && handoff.review) {
      const row = this.engine.library.db.prepare("SELECT key FROM prefs WHERE key GLOB 'compile:job:*' AND json_extract(value,'$.dir')=? AND json_extract(value,'$.handoff.review')=? ORDER BY rowid DESC LIMIT 1").get(handoff.dir, handoff.review);
      if (row) return this.get(String(row.key).slice(PREFIX.length));
    }
  }

  start(source: string | string[], options: StartOptions = {}): string {
    const supplied = Array.isArray(source) ? source : source ? [source] : [];
    const prior = supplied[0]?.startsWith('job:') ? this.get(supplied[0]) : this.parent(options.handoff);
    if (prior?.successorJobId) return this.latest(prior.id).id;
    if (prior?.state === 'running' || (prior && this.children.has(prior.id))) return prior.id;
    if (prior?.control.compiler && alive(prior.control.compiler)) throw new Refusal('上次编译进程仍在写入原工坊');
    const request = options.opId && 'compile:op:' + digest([prior?.rootJobId, options.opId]);
    const known = request && this.engine.library.pref<string>(request);
    if (known) return known;
    const handoff = prior?.handoff ?? options.handoff;
    const originals = options.inputs?.length ? options.inputs : handoff?.inputs?.length ? handoff.inputs : prior?.inputs ?? supplied;
    const inputs = originals.filter(s => s.trim()).map(s => path.resolve(s.trim().replace(/^"|"$/g, '')));
    const file = inputs[0];
    if (!file) throw new Refusal('缺少原始输入');
    for (const original of inputs) if (!existsSync(original)) throw new Refusal('找不到 ' + original);
    const folder = statSync(file).isDirectory();
    const product = folder && existsSync(path.join(file, PACK_FILES.manifest));
    if (product && (options.overlay || inputs.length > 1 || (handoff && !prior))) throw new Refusal('补编译需要原始输入，产物目录只供安装');
    if (!product && !existsSync(this.cli)) throw new Refusal('编译器不在插件目录里，请重新部署插件');
    if (!folder && !CARD_FILE.test(file)) throw new Refusal('支持角色卡、配套文件或已经编译好的卡包目录');
    if (options.overlay && !existsSync(options.overlay)) throw new Refusal('找不到补编译文件 ' + options.overlay);
    const id = randomUUID();
    const rootJobId = prior?.rootJobId ?? id;
    const workshopDir = prior?.workshopDir ?? path.join(this.engine.dataDir, 'workshop', 'w-' + digest(rootJobId).slice(0, 12));
    mkdirSync(workshopDir, { recursive: true });
    const review = path.join(workshopDir, 'review.json');
    if (!prior && handoff?.review && existsSync(handoff.review)) copyFileSync(handoff.review, review);
    const material = product ? undefined : this.overlay(workshopDir, options.overlay || handoff?.overlay);
    const overlay = material?.file ?? '';
    const inputFingerprint = product ? fileHash(path.join(file, PACK_FILES.integrity)) ?? hashFile(path.join(file, PACK_FILES.manifest))
      : fingerprintInputs(inputs).fingerprint;
    const packId = options.id ?? handoff?.pack?.id ?? prior?.control.packId;
    const install = product || (options.install ?? prior?.install ?? true);
    const stage = product ? 'install' : prior ? 'recompile' : 'compile';
    const overlayHash = material?.hash;
    const workshopRevision = digest([inputFingerprint, packId, install, overlayHash, fileHash(review)]);
    const reservation = 'compile:attempt:' + digest([rootJobId, workshopRevision, stage]);
    const job: RecordJob = {
      id, attemptId: randomUUID(), rootJobId, parentJobId: prior?.id, stage, inputFingerprint, workshopRevision, workshopDir,
      control: { started: Date.now(), owner: process.pid, packId, writer: options.writer ?? prior?.control.writer,
        to: options.to, model: options.model, overlayHash },
      state: 'running', handoffState: prior ? 'recompiling' : 'queued', title: path.basename(file), log: [],
      pack: null, pending: [], dir: product ? file : '', overlay, source: file, inputs, install, installed: false,
      error: '', playablePack: prior?.playablePack, recommendedPack: prior?.recommendedPack, evidence: emptyEvidence(), usage: [],
      assignee: options.writer ? { ...prior?.assignee, kind: 'writer', claimedAt: Date.now() } : { kind: 'service' },
      handoff: { inputs, overlay, dir: product ? file : '', review: product ? undefined : review, cursor: handoff?.cursor },
      review: { phase: 'compile', read: 0, total: 0, status: 'running', cursor: handoff?.cursor },
    };
    const reserved = this.atomic(() => {
      const existing = request && this.engine.library.pref<string>(request);
      if (existing) return existing;
      const parent = prior && this.get(prior.id);
      if (parent?.successorJobId) return this.latest(parent.id).id;
      if (parent?.parentJobId && (parent.state === 'ready' || parent.state === 'pending') && parent.control.completedRevision === workshopRevision) {
        if (parent.state === 'pending') {
          parent.waitReason = '原件、补编文件和台账未变化，仍有待补项';
          this.save(parent);
        }
        return parent.id;
      }
      const previous = this.engine.library.pref<string>(reservation);
      if (previous) {
        const last = this.get(previous);
        if (last.state !== 'failed' && last.state !== 'cancelled') return last.id;
      }
      if (parent) {
        parent.successorJobId = id;
        if (!['cancelled', 'paused', 'published', 'failed'].includes(parent.handoffState)) {
          parent.handoffState = 'submitted';
          delete parent.waitReason;
        }
        this.save(parent);
      }
      this.save(job);
      if (request) this.engine.library.setPref(request, id);
      this.engine.library.setPref(reservation, id);
      return id;
    });
    if (reserved !== id) return reserved;
    this.workshops.get(rootJobId)?.close();
    this.workshops.delete(rootJobId);
    if (material?.error) {
      this.fail(job, material.error);
      this.complete(job);
      return id;
    }
    if (product) {
      try {
        this.install(job, file);
        job.stage = 'install';
        job.handoffState = 'waiting_writer';
        job.waitReason = '仅安装已有产物，未派发首编';
        this.snapshot(job);
      } catch (error) { this.fail(job, error); }
      this.complete(job);
      return id;
    }
    const out = path.join(workshopDir, 'a-' + digest(job.attemptId).slice(0, 12));
    const child = spawn(process.execPath, [this.cli, 'compile', ...inputs, '--out', out, '--ledger', review, '--overlay', overlay,
      ...(packId ? ['--id', packId] : [])],
      { windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NODE_NO_WARNINGS: '1' } });
    this.running.set(id, job);
    this.children.set(id, child);
    job.control.compiler = child.pid;
    this.save(job);
    let stdout = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
    let saveProgress: NodeJS.Immediate | undefined;
    createInterface({ input: child.stderr, crlfDelay: Infinity }).on('line', line => {
      if (!line.trim()) return;
      const detail = redact(line);
      job.log.push(detail);
      if (job.review && job.state === 'running') job.review.detail = detail;
      saveProgress ??= setImmediate(() => { saveProgress = undefined; this.save(job); });
    });
    this.done.set(id, new Promise((resolve, reject) => {
      child.once('error', error => { job.error = errorText(error); });
      child.once('close', (code, signal) => {
        clearImmediate(saveProgress);
        try {
          if (job.state !== 'cancelled') {
            try {
              if (!stdout.trim()) throw new Error(job.error || job.log.at(-1) || '编译器没有返回结果 ' + (signal ?? code));
              this.finish(job, JSON.parse(stdout));
            } catch (error) { this.fail(job, error); }
          }
          this.running.delete(id);
          this.children.delete(id);
          this.complete(job);
          if (job.handoffState === 'queued') this.automatic(job);
          resolve(this.job(id));
        } catch (error) { reject(error); }
        finally { this.done.delete(id); }
      });
    }));
    return id;
  }

  private fail(job: RecordJob, error: unknown) {
    job.state = 'failed';
    job.handoffState = 'failed';
    job.error = job.waitReason = errorText(error);
    if (job.review?.status === 'running') job.review.status = 'failed';
    if (!job.evidence?.technical.problems?.length) job.evidence!.technical.problems = [{ message: job.error }];
    if (job.handoff?.pack && !job.reviewSnapshot && job.dir) {
      try { this.snapshot(job); }
      catch (snapshotError) { job.log.push(errorText(snapshotError)); }
    }
  }

  private complete(job: RecordJob) {
    delete job.control.owner;
    delete job.control.compiler;
    this.atomic(() => {
      this.usage(job, { at: job.control.started, model: '', ms: Date.now() - job.control.started,
        service: 'task', requestId: job.attemptId, local: true, ok: job.state === 'ready' || job.state === 'pending',
        error: job.error || undefined });
      this.save(job);
    });
    if (job.handoffState === 'claimed' || job.handoffState === 'waiting_writer') this.observe(job);
  }

  private finish(job: RecordJob, answer: Answer & { error?: string }) {
    if (!answer.pack || !answer.handoff) throw new Error(answer.error || job.log.at(-1) || '编译器没有返回卡包与交接清单');
    const pack = { id: answer.id, version: answer.version, reviewVersion: answer.reviewVersion ?? answer.handoff.pack?.reviewVersion };
    const snapshot = answer.reviewSnapshot ?? answer.handoff.reviewSnapshot;
    if (snapshot) {
      job.inputFingerprint = snapshot.inputFingerprint;
      job.workshopRevision = snapshot.workshopRevision;
    }
    job.dir = answer.pack;
    job.title = answer.title;
    job.review = answer.review;
    // The CLI may have normalized its ledger. Reserve the resulting material too, but never a concurrent writer's work.
    if (answer.published !== false) job.control.completedRevision = digest([job.inputFingerprint, answer.id, job.install,
      job.control.overlayHash, fileHash(job.handoff?.review)]);
    Object.assign(job.handoff!, { pack, dir: job.dir, cursor: job.review.cursor });
    if (snapshot) job.evidence = structuredClone(snapshot.evidence) as CompileEvidence;
    job.evidence!.technical = { ready: answer.ready, installed: false, pending: answer.pending, problems: answer.gate };
    if (answer.pending) {
      job.pending = JSON.parse(readFileSync(path.join(job.dir, PACK_FILES.pending), 'utf8')) as PendingItem[];
      job.state = 'pending';
    } else {
      if (!answer.ready) throw new Error(issue(answer.gate));
      if (job.install) this.install(job, job.dir);
      else job.state = 'ready';
    }
    this.snapshot(job, snapshot);
    const prior = job.parentJobId && this.get(job.parentJobId);
    const verified = job.evidence!.engineVerified.cases.length > 0;
    const changed = !!prior && prior.pack && job.pack && prior.pack.version !== job.pack.version &&
      prior.control.overlayHash !== job.control.overlayHash;
    // Publication and verification are independent. A changed installed implementation can still have unread sources.
    // An initial panel import still needs its writer, even when the supplied overlay ships passing cases.
    const returned = !!prior || job.control.writer;
    const published = !!job.pack && returned && (verified || (changed && (job.review.read > 0 || job.review.implemented || job.review.interpreted)));
    if (published) {
      job.recommendedPack = job.pack!;
      job.control.published = true;
      job.stage = 'publish';
      job.handoffState = 'published';
    } else if (returned && verified && job.state === 'ready' && !job.install) {
      job.stage = 'verify';
      job.handoffState = 'verified';
    } else {
      job.stage = job.pending.length ? 'repair' : 'review';
      if (job.control.writer || (prior && prior.assignee?.kind === 'writer')) {
        job.assignee = { ...(prior && prior.assignee), kind: 'writer', claimedAt: Date.now() };
        job.handoffState = 'claimed';
      } else if (prior && !(prior.pending.length && !job.pending.length)) {
        job.handoffState = 'waiting_writer';
        job.waitReason = '续编已返回，保留当前接手位置';
      } else job.handoffState = 'queued';
    }
  }

  private install(job: RecordJob, dir: string) {
    const { report } = this.engine.packs.install(dir);
    job.evidence!.technical = { installed: report.ok, ready: report.ok, pending: report.pending.length, problems: report.problems };
    if (!report.ok || !report.id || !report.version) {
      job.pending = report.pending;
      throw new Error(issue(report.problems) || '未通过安装门禁');
    }
    job.pack = { id: report.id, version: report.version, reviewVersion: report.reviewVersion ?? job.handoff?.pack?.reviewVersion };
    job.installed = true;
    job.playablePack = job.pack;
    job.control.installedAt = Date.now();
    job.handoff!.pack = job.pack;
    job.title = report.title ?? job.title;
    job.state = 'ready';
    if (report.review) job.review = report.review;
    else if (job.stage === 'install') delete job.review;
  }

  private snapshot(job: RecordJob, supplied?: ReviewSnapshot) {
    const pack = job.handoff?.pack;
    if (!pack || !job.review || job.reviewSnapshot) return;
    const dir = job.stage === 'install' && job.installed && this.engine.packs.dir(pack.id, pack.version, pack.reviewVersion);
    const file = path.join(dir || job.dir, PACK_FILES.review);
    const hash = fileHash(file);
    const evidence = job.evidence!;
    if (!supplied && hash && pack.reviewVersion) {
      // A standalone installation has only the checked ledger, no CLI envelope.
      const hashes = new Map<string, string>();
      const sources = path.join(dir || job.dir, PACK_FILES.sources);
      if (existsSync(sources)) for (const { value } of readJsonArray<SourceRef>(sources)) hashes.set(value.id, value.hash);
      evidence.subjective = readJsonFields<ReviewLedger>(file, ['subjective']).subjective ?? [];
      for (const test of readArrayField<BehaviorCase>(file, 'cases')) {
        for (const feedback of test.subjective ?? []) evidence.subjective.push(feedback);
        const run = verifiedRun(test, pack, id => hashes.get(id));
        if (!run) continue;
        evidence.engineVerified.cases.push(test.id);
        evidence.engineVerified.runs.push(run.id);
        const baselines = evidence.engineVerified.baselines ??= {};
        baselines[run.baseline] = (baselines[run.baseline] ?? 0) + 1;
      }
    }
    const reviewSnapshot = captureReviewSnapshot({
      ...supplied, pack, progress: job.review, evidence, at: Date.now(),
      inputFingerprint: job.inputFingerprint, workshopRevision: job.workshopRevision,
      file: hash ? file : undefined, hash: hash ?? undefined,
    });
    Object.assign(job, { reviewSnapshot });
  }
}
