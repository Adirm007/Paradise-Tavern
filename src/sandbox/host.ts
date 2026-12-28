/** Spawns the isolated runner. Used by the engine (turn phases) and the compiler (facts, probes, verification). */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SandboxCheckpoint, SandboxOptions, SandboxProgress, SandboxRequest, SandboxResult, SandboxWorld } from './protocol';
import { packets, send } from './wire';
import { redact } from './diagnostics';

let runnerFile: string | null = null;

export function locateRunner(): string {
  if (runnerFile) return runnerFile;
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [process.env.PARADISE_RUNNER, path.join(here, 'program-runner.mjs'), path.join(here, '..', 'server', 'program-runner.mjs'), path.join(here, '..', 'dist', 'server', 'program-runner.mjs')];
  const found = candidates.find((file): file is string => Boolean(file) && existsSync(file!));
  if (!found) throw new Error('找不到沙箱运行器 program-runner.mjs，请先执行构建');
  runnerFile = found;
  return found;
}

export function emptyResult(error: string | null = null): SandboxResult {
  return {
    ok: error === null, error, state: {}, vars: { chat: {}, global: {}, character: {}, script: {}, storage: {} }, symbols: {}, symbolFunctions: [], notes: [], notices: [], lore: [], turnLore: [], loreAdded: [],
    generations: [], messages: [], editedMessages: [], slash: [], rejected: [], accepted: 0, schema: null, missing: [], touchesPage: false, network: [], listeners: [], macros: [], errors: [], log: [], elapsedMs: 0,
  };
}

export function emptyWorld(patch: Partial<SandboxWorld> = {}): SandboxWorld {
  return {
    framework: false, state: {}, vars: { chat: {}, global: {}, character: {}, script: {}, storage: {} }, chat: [], user: '玩家', char: '叙述者', cardName: 'card', chatId: 'session', card: {}, book: null,
    now: 1_700_000_000_000, seed: 1, answers: {}, ...patch,
  };
}

export interface SandboxHandle {
  pid?: number;
  result: Promise<SandboxResult>;
  cancel(): void;
}

/** The runner has no child-process permission. Also clean the OS tree if launched via a wrapper. */
async function terminateTree(child: ChildProcess): Promise<void> {
  const alive = () => child.exitCode === null && child.signalCode === null;
  if (!child.pid || !alive()) return;
  if (process.platform === 'win32') {
    const exe = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
    const code = await new Promise<number | null>((resolve) => {
      const task = spawn(exe, ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      task.once('error', () => resolve(null));
      task.once('close', resolve);
    });
    if (code === 0 || !alive()) return;
    if (!child.kill('SIGKILL') && alive()) throw new Error(`无法终止沙箱进程树（taskkill ${code}）`);
  } else {
    try { process.kill(-child.pid, 'SIGKILL'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      if (alive()) child.kill('SIGKILL');
    }
  }
}

export function startSandbox(request: SandboxRequest, options: SandboxOptions = {}): SandboxHandle {
  return launch(request, options, true);
}

export async function runSandbox(request: SandboxRequest, options: SandboxOptions = {}): Promise<SandboxResult> {
  return launch(request, options, Boolean(options.signal ?? request.signal)).result;
}

function launch(input: SandboxRequest, options: SandboxOptions, checkpoints: boolean): SandboxHandle {
  const { signal: inputSignal, onProgress: inputProgress, budgetMs: _ignored, ...request } = input;
  const signal = options.signal ?? inputSignal;
  const listener = options.onProgress ?? inputProgress;
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  let progress: SandboxProgress = { type: 'progress', phase: 'start', moduleId: '', moduleName: '', lastEvent: '', steps: 0, elapsedMs: 0 };
  const diagnostics: SandboxProgress[] = [];
  let checkpoint: SandboxCheckpoint = { modules: 0, events: 0, steps: 0, state: request.world.state, vars: request.world.vars };
  const cancelled = (): SandboxResult => ({
    ...emptyResult('沙箱执行已取消'), cancelled: true, elapsedMs: elapsed(), progress, checkpoint, diagnostics,
  });
  if (signal?.aborted) return { result: Promise.resolve(cancelled()), cancel() {} };

  const runner = locateRunner();
  const child = spawn(process.execPath, ['--permission', `--allow-fs-read=${runner}`, '--disable-warning=ExperimentalWarning', '--max-old-space-size=768', runner], {
    stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32', env: { SystemRoot: process.env.SystemRoot ?? '' },
  });
  const closed = new Promise<number | null>((resolve) => child.once('close', resolve));
  let failure = '';
  let aborted = false;
  let finished = false;
  let stopping: Promise<void> | undefined;
  let response: Partial<SandboxResult> | undefined;
  const stop = () => {
    stopping ??= terminateTree(child).catch((error) => { failure = redact(String(error)); });
  };
  const cancel = () => {
    if (finished || response || stopping) return;
    aborted = true;
    stop();
  };
  const fail = (error: unknown) => {
    if (aborted || finished) return;
    failure ||= redact(String(error));
    stop();
  };
  signal?.addEventListener('abort', cancel, { once: true });
  child.on('error', fail);
  child.stdin.on('error', fail);
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (text: string) => { stderr += text; });
  child.stderr.on('error', fail);

  let advanced = started;
  let diagnosed = false;
  let listenerError: string | undefined;
  const notify = (event: SandboxProgress) => {
    if (aborted || finished || response) return;
    progress = event;
    if (event.type === 'stall_diagnostic') diagnostics.push(event);
    try { listener?.({ ...event }); } catch (error) { listenerError = redact(String(error)); }
  };
  // Runs outside the VM even when a synchronous script or a promise chain never yields.
  const pulse = setInterval(() => {
    if (!diagnosed && performance.now() - advanced >= 3000) {
      diagnosed = true;
      const reason = progress.reason || '未观察到新的阶段或状态变化，可能正在同步计算或循环，仍在执行';
      notify({ ...progress, type: 'stall_diagnostic', elapsedMs: elapsed(), reason });
    } else {
      notify({ ...progress, type: 'heartbeat', elapsedMs: elapsed() });
    }
  }, 1000);
  const read = async () => {
    for await (const event of packets(child.stdout)) {
      if (response) throw new Error('沙箱结果后仍收到数据');
      switch (event.type) {
        case 'result': response = event.result; break;
        case 'checkpoint': if (!aborted) checkpoint = event.checkpoint; break;
        case 'progress':
          advanced = performance.now();
          diagnosed = false;
          notify(event);
          break;
        case 'heartbeat': case 'stall_diagnostic':
          if (event.type === 'stall_diagnostic') diagnosed = true;
          notify(event);
          break;
        default: throw new Error('未知沙箱响应');
      }
    }
  };
  const result = (async (): Promise<SandboxResult> => {
    const receive = read().catch(fail);
    void send(child.stdin, { type: 'run', request, checkpoints }).then(() => child.stdin.end(), fail);
    const code = await closed;
    await receive;
    await stopping;
    finished = true;
    clearInterval(pulse);
    signal?.removeEventListener('abort', cancel);
    if (aborted && !failure) return cancelled();
    if (failure || code !== 0 || typeof response?.ok !== 'boolean') {
      const detail = failure || redact(stderr) || response?.error || '没有收到完整结果';
      return { ...emptyResult(`沙箱执行失败（退出码 ${code ?? child.signalCode}）：${detail}`), progress, checkpoint, diagnostics, elapsedMs: elapsed() };
    }
    const output = { ...emptyResult(response.error ?? null), ...response, progress, diagnostics, ...(!response.ok && checkpoints && { checkpoint }) };
    if (listenerError) output.errors.push({ where: 'onProgress', message: listenerError });
    return output;
  })();
  return { result, pid: child.pid, cancel };
}
