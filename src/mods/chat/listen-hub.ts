/**
 * Server-side Listen Together hub:
 * - Polls NetEase Cloud Music independently of browser visibility / drawer state and writes silent track switches.
 * - Keeps a lightweight Windows 11 WASAPI Process Loopback rolling ring buffer for `cloudmusic.exe` only
 *   so real audio clips (16kHz mono WAV, <= 25s) are ready instantaneously without delaying replies.
 * - Runs an optional periodic companion check-in timer during active sessions and cancels immediately on end.
 */
import { createHash } from 'node:crypto';
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type { At } from '../../core/mods';
import type { ParadiseEngine } from '../../core/engine';
import { CAPTURE_CS } from './capture-src';
import { cloud, type CloudCommand, type CloudState } from './cloud';
import { Log } from './log';
import { ME, songLabel, type Room, type Song } from './world';

export type AudioCaptureState = 'off' | 'capturing' | 'ready' | 'silent' | 'unsupported';

export interface ListenClip {
  path: string;
  songKey: string;
  label: string;
  seconds: number;
  activeSeconds: number;
  rms: number;
  capturedAt: number;
  heardAt: number;
}

export interface RoomAudioView {
  audioState: AudioCaptureState;
  playing: boolean;
  clipSeconds: number;
  position: number;
  duration: number;
}

interface SnapResult {
  ok: boolean;
  path?: string;
  silent?: boolean;
  bytes?: number;
  seconds?: number;
  activeSeconds?: number;
  rms?: number;
  error?: string;
}

const CSC_CANDIDATES = [
  'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe',
  'C:\\Windows\\Microsoft.NET\\Framework\\v4.0.30319\\csc.exe',
];
const RING_SECONDS = 25;
const CLOUD_POLL_MS = 3000;
const CHECK_POLL_MS = 30_000;
const CLIP_REFRESH_MS = 18_000;
const MIN_IDLE_BEFORE_PULSE_MS = 90_000;

let compiledExe: string | null | undefined;
let unsupportedReason = '';

function ensureCaptureBinary(dataDir: string): string | null {
  if (compiledExe !== undefined) return compiledExe;
  if (process.platform !== 'win32') {
    unsupportedReason = '进程音频采集仅支持 Windows 10 (20348+) / Windows 11';
    compiledExe = null;
    return null;
  }
  const csc = CSC_CANDIDATES.find((candidate) => existsSync(candidate));
  if (!csc) {
    unsupportedReason = '未找到 .NET Framework 编译器 csc.exe';
    compiledExe = null;
    return null;
  }
  const hash = createHash('sha1').update(CAPTURE_CS).digest('hex').slice(0, 12);
  const cacheDir = path.join(dataDir, '.cache');
  const exePath = path.join(cacheDir, `pt-loopback-${hash}.exe`);
  if (existsSync(exePath)) {
    compiledExe = exePath;
    return exePath;
  }
  try {
    mkdirSync(cacheDir, { recursive: true });
    const csPath = path.join(cacheDir, `pt-loopback-${hash}.cs`);
    writeFileSync(csPath, CAPTURE_CS, 'utf8');
    execFileSync(csc, ['/nologo', '/optimize+', '/platform:x64', `/out:${exePath}`, csPath], {
      windowsHide: true,
      timeout: 20_000,
      stdio: 'pipe',
    });
    try { rmSync(csPath, { force: true }); } catch { /* ignore */ }
    compiledExe = existsSync(exePath) ? exePath : null;
    return compiledExe;
  } catch (err) {
    unsupportedReason = (err as Error).message || '编译进程音频采集器失败';
    compiledExe = null;
    return null;
  }
}

class CaptureDaemon {
  private child: ChildProcessWithoutNullStreams | null = null;
  private queue: { resolve(v: any): void; reject(e: Error): void }[] = [];
  private readyPromise: Promise<boolean>;
  private closed = false;
  unsupported = false;

  constructor(exePath: string, readonly pid: number) {
    const child = spawn(exePath, [String(pid), String(RING_SECONDS)], { windowsHide: true, stdio: 'pipe' });
    this.child = child;
    child.unref();
    let resolveReady!: (ok: boolean) => void;
    this.readyPromise = new Promise<boolean>((resolve) => { resolveReady = resolve; });
    let readySettled = false;
    const finishReady = (ok: boolean) => {
      if (readySettled) return;
      readySettled = true;
      resolveReady(ok);
    };
    const timer = setTimeout(() => { finishReady(false); this.stop(); }, 5000);
    timer.unref();

    createInterface({ input: child.stdout }).on('line', (line) => {
      let parsed: any;
      try { parsed = JSON.parse(line); } catch { return; }
      if (!readySettled) {
        clearTimeout(timer);
        if (parsed.ready) finishReady(true);
        else {
          if (parsed.unsupported) this.unsupported = true;
          finishReady(false);
        }
        return;
      }
      const next = this.queue.shift();
      if (next) next.resolve(parsed);
    });
    const failAll = () => {
      clearTimeout(timer);
      this.closed = true;
      finishReady(false);
      for (const item of this.queue.splice(0)) item.reject(new Error('音频采集进程已结束'));
    };
    child.once('error', failAll);
    child.once('close', failAll);
  }

  get alive(): boolean { return !this.closed && Boolean(this.child && !this.child.killed); }

  private send<T>(line: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (!this.alive || !this.child) { reject(new Error('音频采集未就绪')); return; }
      this.queue.push({ resolve, reject });
      try { this.child.stdin.write(line + '\n'); }
      catch (err) {
        this.queue.pop();
        reject(err as Error);
      }
    });
  }

  async ready(): Promise<boolean> { return this.readyPromise; }

  async reset(): Promise<void> {
    if (!await this.ready() || !this.alive) return;
    await this.send('reset').catch(() => undefined);
  }

  async snap(outPath: string, minSec = 0): Promise<SnapResult> {
    if (!await this.ready() || !this.alive) return { ok: false, error: '采集器未就绪' };
    const cmd = minSec > 0 ? `snap ${outPath}\t${minSec}` : `snap ${outPath}`;
    try { return await this.send<SnapResult>(cmd); }
    catch (err) { return { ok: false, error: (err as Error).message }; }
  }

  stop(): void {
    this.closed = true;
    const child = this.child;
    this.child = null;
    if (!child) return;
    try { child.stdin.write('quit\n'); child.stdin.end(); } catch { /* ignore */ }
    setTimeout(() => { try { if (!child.killed) child.kill(); } catch { /* ignore */ } }, 300).unref();
  }
}

interface StoryMonitor {
  engine: ParadiseEngine;
  storyId: string;
  cloudTimer?: NodeJS.Timeout;
  checkTimer?: NodeJS.Timeout;
  pollingCloud: boolean;
  daemon: CaptureDaemon | null;
  daemonPid: number;
  lastCloud: CloudState | null;
  unsupported: boolean;
  clips: Map<string, ListenClip>;
  lastPulseAt: Map<string, number>;
  lastSnapAttempt: Map<string, number>;
  snapping: boolean;
  clipSeq: number;
}

export interface ListenHubHooks {
  cloud?: (action: CloudCommand) => Promise<CloudState>;
  snap?: (storyId: string, roomId: string, outPath: string, minSec: number) => Promise<SnapResult>;
}

const songKeyOf = (song: Song) => JSON.stringify([song.source ?? '', song.text, song.by, song.episode ? 1 : 0, song.file ?? 0, song.url ?? '']);
const safeRoomKey = (roomId: string) => createHash('sha1').update(roomId).digest('hex').slice(0, 8);

class ListenHub {
  private readonly monitors = new Map<string, StoryMonitor>();
  private hooks: ListenHubHooks = {};

  constructor() {
    process.once('exit', () => this.stopAll());
  }

  /** Test seam for injecting deterministic cloud & capture behavior without live desktop players. */
  setHooks(hooks: ListenHubHooks): void { this.hooks = hooks; }

  private clipDir(engine: ParadiseEngine, storyId: string): string {
    return path.join(engine.dataDir, '.listen-clips', storyId);
  }

  private removeRoomClips(engine: ParadiseEngine, storyId: string, roomId: string): void {
    const dir = this.clipDir(engine, storyId);
    if (!existsSync(dir)) return;
    const prefix = `room-${safeRoomKey(roomId)}-`;
    try {
      for (const file of readdirSync(dir)) {
        if (file.startsWith(prefix)) rmSync(path.join(dir, file), { force: true });
      }
    } catch { /* ignore */ }
  }

  private pruneRoomClips(dir: string, roomId: string, keepFile: string): void {
    if (!existsSync(dir)) return;
    const prefix = `room-${safeRoomKey(roomId)}-`;
    try {
      for (const file of readdirSync(dir)) {
        const full = path.join(dir, file);
        if (file.startsWith(prefix) && full !== keepFile) rmSync(full, { force: true });
      }
    } catch { /* ignore */ }
  }

  private activeRooms(at: At): Room[] {
    const phone = new Log(at.story, at.head).phone();
    return [...phone.rooms.values()].filter(
      (r) => r.mine && r.listen && (r.listen.state === 'active' || (r.listen.state === 'invited' && r.listen.host === ME)),
    );
  }

  /** Reconciles server timers and audio capture daemon with the story's current listen-together sessions. */
  sync(at: At): void {
    const rooms = this.activeRooms(at);
    const storyId = at.story.id;
    if (!rooms.length) {
      this.teardown(storyId);
      return;
    }
    let mon = this.monitors.get(storyId);
    if (!mon) {
      mon = {
        engine: at.engine,
        storyId,
        pollingCloud: false,
        daemon: null,
        daemonPid: 0,
        lastCloud: null,
        unsupported: false,
        clips: new Map(),
        lastPulseAt: new Map(),
        lastSnapAttempt: new Map(),
        snapping: false,
        clipSeq: 0,
      };
      this.monitors.set(storyId, mon);
    } else {
      mon.engine = at.engine;
    }

    const activeIds = new Set(rooms.map((r) => r.id));
    for (const key of [...mon.clips.keys()]) {
      if (!activeIds.has(key)) {
        mon.clips.delete(key);
        mon.lastPulseAt.delete(key);
        mon.lastSnapAttempt.delete(key);
        this.removeRoomClips(mon.engine, storyId, key);
      }
    }

    const hasCloud = rooms.some((r) => Boolean(r.listen?.song.source));
    if (hasCloud) {
      if (!mon.cloudTimer) {
        mon.cloudTimer = setInterval(() => { void this.pollCloud(storyId); }, CLOUD_POLL_MS);
        mon.cloudTimer.unref();
        void this.pollCloud(storyId);
      }
    } else {
      if (mon.cloudTimer) { clearInterval(mon.cloudTimer); mon.cloudTimer = undefined; }
      this.stopDaemon(mon);
    }

    const checkMin = this.checkMinutes(at.settings);
    const hasJoined = rooms.some((r) => r.listen?.state === 'active');
    if (hasJoined && checkMin > 0) {
      if (!mon.checkTimer) {
        mon.checkTimer = setInterval(() => { void this.checkCompanion(storyId); }, CHECK_POLL_MS);
        mon.checkTimer.unref();
      }
    } else if (mon.checkTimer) {
      clearInterval(mon.checkTimer);
      mon.checkTimer = undefined;
    }
  }

  /** Called when the player explicitly ends or cancels listen-together in a room. */
  stopRoom(at: At, roomId: string): void {
    const mon = this.monitors.get(at.story.id);
    if (mon) {
      mon.clips.delete(roomId);
      mon.lastPulseAt.delete(roomId);
      mon.lastSnapAttempt.delete(roomId);
      this.removeRoomClips(mon.engine, at.story.id, roomId);
    }
    this.sync(at);
  }

  /** Triggers an asynchronous snapshot ahead of an upcoming reply (e.g. during debounce wait). */
  primeClip(at: At, roomId: string, minSec = 0): void {
    this.sync(at);
    const mon = this.monitors.get(at.story.id);
    if (!mon || !this.audioEnabled(at.settings)) return;
    const room = new Log(at.story, at.head).phone().rooms.get(roomId);
    if (!room?.listen?.song.source) return;
    void this.snapRoom(mon, roomId, room.listen.song, minSec);
  }

  /** Synchronous read for `brief(at)` — returns an already-captured non-silent WAV clip if available for this track. */
  clipFor(storyId: string, roomId: string, song: Song): ListenClip | null {
    const mon = this.monitors.get(storyId);
    if (!mon) return null;
    const clip = mon.clips.get(roomId);
    if (!clip || clip.songKey !== songKeyOf(song) || !existsSync(clip.path)) return null;
    return clip;
  }

  /** Marks the latest clip as heard by the agent so back-to-back messages don't re-read identical audio unnecessarily. */
  markHeard(storyId: string, roomId: string, clipPath: string): void {
    const clip = this.monitors.get(storyId)?.clips.get(roomId);
    if (clip && clip.path === clipPath) clip.heardAt = Date.now();
  }

  /** Status summary exposed to the UI companion bar. */
  roomView(at: At, room: Room): RoomAudioView {
    const mon = this.monitors.get(at.story.id);
    const listen = room.listen;
    if (!listen?.song.source) {
      const hasFile = Boolean(listen?.song.file);
      return { audioState: hasFile ? 'ready' : 'off', playing: true, clipSeconds: 0, position: 0, duration: 0 };
    }
    const last = mon?.lastCloud;
    const playing = last ? Boolean(last.session && last.state === 'Playing') : true;
    const position = last?.position ?? 0;
    const duration = last?.duration ?? 0;
    if (!this.audioEnabled(at.settings)) return { audioState: 'off', playing, clipSeconds: 0, position, duration };
    if (mon?.unsupported || compiledExe === null) return { audioState: 'unsupported', playing, clipSeconds: 0, position, duration };
    const clip = this.clipFor(at.story.id, room.id, listen.song);
    if (clip) return { audioState: 'ready', playing, clipSeconds: Math.round(clip.seconds), position, duration };
    if (!playing) return { audioState: 'silent', playing: false, clipSeconds: 0, position, duration };
    return { audioState: 'capturing', playing: true, clipSeconds: 0, position, duration };
  }

  private audioEnabled(settings: Record<string, unknown>): boolean {
    return settings.listenAudio !== false;
  }

  private checkMinutes(settings: Record<string, unknown>): number {
    const n = Number(settings.listenCheckMin ?? 5);
    return Number.isFinite(n) && n > 0 ? Math.min(60, Math.max(1, n)) : 0;
  }

  private stopDaemon(mon: StoryMonitor): void {
    if (mon.daemon) {
      mon.daemon.stop();
      mon.daemon = null;
      mon.daemonPid = 0;
    }
  }

  teardown(storyId: string): void {
    const mon = this.monitors.get(storyId);
    if (!mon) return;
    if (mon.cloudTimer) clearInterval(mon.cloudTimer);
    if (mon.checkTimer) clearInterval(mon.checkTimer);
    this.stopDaemon(mon);
    for (const roomId of mon.clips.keys()) this.removeRoomClips(mon.engine, storyId, roomId);
    mon.clips.clear();
    this.monitors.delete(storyId);
  }

  stopAll(): void {
    for (const storyId of [...this.monitors.keys()]) this.teardown(storyId);
  }

  reset(): void {
    this.stopAll();
    this.hooks = {};
  }

  private storyContext(mon: StoryMonitor) {
    if (!mon.engine.has(mon.storyId)) return null;
    const story = mon.engine.story(mon.storyId);
    const settings = mon.engine.mods.on(story).chat;
    if (!settings) return null;
    const head = story.head;
    const log = new Log(story, head);
    const phone = log.phone();
    return { story, settings, head, log, phone };
  }

  private async ensureDaemon(mon: StoryMonitor, pid: number): Promise<CaptureDaemon | null> {
    if (this.hooks.snap) return null;
    if (mon.unsupported || pid <= 0) return null;
    if (mon.daemon && mon.daemon.alive && mon.daemonPid === pid) return mon.daemon;
    this.stopDaemon(mon);
    const exe = ensureCaptureBinary(mon.engine.dataDir);
    if (!exe) { mon.unsupported = true; return null; }
    const daemon = new CaptureDaemon(exe, pid);
    const ok = await daemon.ready();
    if (!ok) {
      if (daemon.unsupported) mon.unsupported = true;
      daemon.stop();
      return null;
    }
    mon.daemon = daemon;
    mon.daemonPid = pid;
    return daemon;
  }

  private async snapRoom(mon: StoryMonitor, roomId: string, song: Song, minSec = 0): Promise<ListenClip | null> {
    if (mon.snapping) return mon.clips.get(roomId) ?? null;
    mon.snapping = true;
    try {
      const dir = this.clipDir(mon.engine, mon.storyId);
      mkdirSync(dir, { recursive: true });
      const seq = ++mon.clipSeq;
      const outPath = path.join(dir, `room-${safeRoomKey(roomId)}-${seq}.wav`);
      let result: SnapResult;
      if (this.hooks.snap) {
        result = await this.hooks.snap(mon.storyId, roomId, outPath, minSec);
      } else {
        const daemon = mon.daemon?.alive ? mon.daemon : (mon.lastCloud?.rootPid ? await this.ensureDaemon(mon, mon.lastCloud.rootPid) : null);
        if (!daemon) return null;
        result = await daemon.snap(outPath, minSec);
      }
      mon.lastSnapAttempt.set(roomId, Date.now());
      if (!result.ok || result.silent || !result.path || !existsSync(result.path)) return null;
      const clip: ListenClip = {
        path: result.path,
        songKey: songKeyOf(song),
        label: songLabel(song),
        seconds: result.seconds ?? 0,
        activeSeconds: result.activeSeconds ?? 0,
        rms: result.rms ?? 0,
        capturedAt: Date.now(),
        heardAt: 0,
      };
      mon.clips.set(roomId, clip);
      this.pruneRoomClips(dir, roomId, clip.path);
      return clip;
    } finally {
      mon.snapping = false;
    }
  }

  /** Polls NetEase Cloud Music and updates tracks & rolling audio snapshots in the background. */
  async pollCloud(storyId: string): Promise<void> {
    const mon = this.monitors.get(storyId);
    if (!mon || mon.pollingCloud) return;
    mon.pollingCloud = true;
    try {
      const ctx = this.storyContext(mon);
      if (!ctx) { this.teardown(storyId); return; }
      const cloudRooms = [...ctx.phone.rooms.values()].filter(
        (r) => r.mine && r.listen && (r.listen.state === 'active' || (r.listen.state === 'invited' && r.listen.host === ME)) && r.listen.song.source,
      );
      if (!cloudRooms.length) {
        if (mon.cloudTimer) { clearInterval(mon.cloudTimer); mon.cloudTimer = undefined; }
        this.stopDaemon(mon);
        return;
      }

      let state: CloudState;
      try { state = await (this.hooks.cloud ? this.hooks.cloud('current') : cloud('current')); }
      catch { return; }
      mon.lastCloud = state;

      const playing = Boolean(state.session && state.state === 'Playing' && state.title.trim());
      let touched = false;
      let trackChanged = false;

      if (playing) {
        const title = state.title.trim();
        const clock = ctx.log.clock();
        for (const room of cloudRooms) {
          const mode = room.listen!.song.source!;
          const by = state.artist || (mode === 'podcast' ? state.album : '') || '';
          const cur = room.listen!.song;
          if (cur.text !== title || cur.by !== by) {
            const nextSong: Song = { t: 'song', text: title, by, source: mode };
            ctx.log.add({ kind: 'listen', who: ME, room: room.id, ref: room.listen!.id, body: { act: 'track', song: nextSong }, vis: '', clock, src: 'player' });
            mon.clips.delete(room.id);
            mon.lastSnapAttempt.delete(room.id);
            this.removeRoomClips(mon.engine, storyId, room.id);
            touched = true;
            trackChanged = true;
          }
        }
        if (this.audioEnabled(ctx.settings)) {
          if (state.rootPid > 0) {
            const daemon = await this.ensureDaemon(mon, state.rootPid);
            if (daemon && trackChanged) await daemon.reset();
          }
          // Pre-warm a fresh WAV clip periodically so replies never wait on recording.
          const now = Date.now();
          for (const room of cloudRooms) {
            const freshPhone = trackChanged ? ctx.log.phone() : ctx.phone;
            const liveSong = freshPhone.rooms.get(room.id)?.listen?.song;
            if (!liveSong?.source) continue;
            const existing = mon.clips.get(room.id);
            const lastTry = mon.lastSnapAttempt.get(room.id) ?? 0;
            const needsInitial = !existing || existing.songKey !== songKeyOf(liveSong);
            const needsRefresh = existing && now - existing.capturedAt >= CLIP_REFRESH_MS;
            if ((needsInitial && now - lastTry >= 5000) || (needsRefresh && now - lastTry >= CLIP_REFRESH_MS)) {
              const clip = await this.snapRoom(mon, room.id, liveSong, 0);
              if (clip && needsInitial) touched = true;
            }
          }
        }
      }
      if (touched) mon.engine.mods.touch(ctx.story);
    } finally {
      mon.pollingCloud = false;
    }
  }

  /** Periodic low-frequency companion check-in while listening together. */
  async checkCompanion(storyId: string, force = false): Promise<boolean> {
    const mon = this.monitors.get(storyId);
    if (!mon) return false;
    const ctx = this.storyContext(mon);
    if (!ctx) { this.teardown(storyId); return false; }
    const checkMin = this.checkMinutes(ctx.settings);
    if (!checkMin && !force) return false;
    const intervalMs = Math.max(60_000, checkMin * 60_000);
    const now = Date.now();

    // Never interrupt an active backstage chat order or pending multi-message burst.
    const aideState = mon.engine.mods.backstage.view(ctx.story, 'chat').state;
    if (aideState !== 'idle') return false;

    const joinedRooms = [...ctx.phone.rooms.values()].filter((r) => r.mine && r.listen?.state === 'active');
    if (!joinedRooms.length) {
      if (mon.checkTimer) { clearInterval(mon.checkTimer); mon.checkTimer = undefined; }
      return false;
    }

    for (const room of joinedRooms) {
      const listen = room.listen!;
      if (listen.song.source) {
        const last = mon.lastCloud;
        if (!force && last && (!last.session || last.state !== 'Playing')) continue;
      }
      const anchor = Math.max(listen.startedAt || listen.at, mon.lastPulseAt.get(room.id) ?? 0);
      if (!force && now - anchor < intervalMs) continue;
      const lastLineAt = room.lines.at(-1)?.at ?? 0;
      const quietFloor = Math.min(Math.round(intervalMs * 0.6), MIN_IDLE_BEFORE_PULSE_MS);
      if (!force && lastLineAt && now - lastLineAt < quietFloor) continue;

      if (listen.song.source && this.audioEnabled(ctx.settings)) {
        await this.snapRoom(mon, room.id, listen.song, 0);
      }
      mon.lastPulseAt.set(room.id, now);
      ctx.log.add({
        kind: 'listen',
        who: ME,
        room: room.id,
        ref: listen.id,
        body: { act: 'pulse' },
        vis: '',
        clock: ctx.log.clock(),
        src: 'player',
      });
      mon.engine.mods.touch(ctx.story);
      setImmediate(() => mon.engine.mods.backstage.bell.ring(storyId, 'chat'));
      return true;
    }
    return false;
  }
}

export const listenHub = new ListenHub();
export const captureUnsupportedReason = () => unsupportedReason;
