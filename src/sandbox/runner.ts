/** Isolated entry point. No filesystem writes, subprocesses, networking, workers or native addons.
 * The trusted prelude captures a write-only telemetry sink before any user code runs.
 * No host object or return value is exposed to a card, including in promise jobs.
 */
import vm from 'node:vm';
import { once } from 'node:events';
import PRELUDE from 'inline:./prelude.ts';
import { canonicalAddress, mappedOps } from '../core/effective-pack';
import { storeRef } from '../core/state';
import { primaryStore } from './protocol';
import { registrationCode } from '../transpiler/slice';
import { transformModule } from './module-transform';
import type { SandboxEvent, SandboxProgress, SandboxRequest, SandboxResult } from './protocol';
import { lines, packets, send } from './wire';
import { eventPhase } from './phases';
import { redact } from './diagnostics';

interface PumpStatus {
  state: 'idle' | 'timer' | 'import';
  imports?: { id: number; code: string }[];
  event?: string;
}

async function execute(request: SandboxRequest, checkpoints: boolean): Promise<SandboxResult> {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  const progress: SandboxProgress = { type: 'progress', phase: 'boot', moduleId: '', moduleName: '', lastEvent: '', steps: 0, elapsedMs: 0 };
  const publish = (type: SandboxProgress['type'] = 'progress', reason?: string) => {
    progress.elapsedMs = elapsed();
    for (const line of lines({ ...progress, type, reason })) process.stdout.write(line);
  };
  const context = vm.createContext(vm.constants.DONT_CONTEXTIFY as unknown as object, {
    name: 'card-program', codeGeneration: { strings: request.allowEval === true, wasm: false }, microtaskMode: 'afterEvaluate',
  });
  const run = (code: string, filename: string): unknown => vm.runInContext(code, context, { filename });
  const call = (name: string, ...args: string[]): unknown => run(`${name}(${args.map((arg) => JSON.stringify(arg)).join(',')})`, `${name}.js`);
  const owner = (id: string, name: string) => {
    progress.moduleId = redact(id);
    progress.moduleName = redact(name);
  };
  publish();
  run('globalThis.self = globalThis; globalThis.window = globalThis;', 'globals.js');
  // Only primitive arguments, no callbacks into the realm, no host exceptions passed back.
  let telemetryError: unknown;
  let completedModules = 0;
  let completedEvents = 0;
  const snapshotPacket = (data: string) => {
    const { state, vars, stores } = JSON.parse(data) as SandboxResult;
    return { type: 'checkpoint' as const, checkpoint: { modules: completedModules, events: completedEvents, steps: progress.steps, state, vars, stores } };
  };
  const report = (id: string, name: string, event: string, steps: number, type: string, reason: string, data: string) => {
    if (typeof id !== 'string' || typeof name !== 'string' || typeof event !== 'string' || typeof reason !== 'string' || !Number.isSafeInteger(steps)) return;
    try {
      owner(id, name);
      if (event) progress.lastEvent = redact(event);
      progress.steps += steps;
      if (type === 'stall_diagnostic') publish(type, redact(reason));
      else if (!process.stdout.writableNeedDrain) {
        if (checkpoints && typeof data === 'string' && data) {
          for (const line of lines(snapshotPacket(data))) process.stdout.write(line);
        }
        publish(type === 'progress' ? 'progress' : 'heartbeat');
      }
    } catch (error) { telemetryError = error; }
  };
  context.__progressSink = Object.freeze(Object.setPrototypeOf(report, null));
  run(PRELUDE, 'prelude.js');
  delete context.__progressSink;
  for (const [index, code] of (request.boot ?? []).entries()) {
    owner('boot', `boot-${index}`);
    publish();
    run(code, `boot-${index}.js`);
    progress.steps++;
  }
  const { modules, boot: _boot, events, ...rest } = request;
  if (rest.world.mappings?.length) {
    const primary = rest.world.primary ?? primaryStore({ framework: rest.world.framework, system: 'native' });
    const mappings = rest.world.mappings;
    for (const event of events) if (event.kind === 'commit') event.ops = mappedOps(event.ops, mappings, primary);
    rest.world.mappings = mappings.map(mapping => {
      if (mapping.mode && mapping.mode !== 'alias') return mapping;
      const from = storeRef({ system: mapping.fromSystem ?? mapping.system, scope: mapping.fromScope ?? mapping.scope }, primary);
      const to = canonicalAddress({ ...from, path: mapping.from }, mappings, primary);
      return { ...mapping, toSystem: to.system, toScope: to.scope, to: to.path };
    });
  }
  call('__boot', JSON.stringify({ ...rest, modules: [], events: [] }));

  let lastSnapshot = elapsed();
  const checkpoint = async () => {
    if (process.stdout.writableNeedDrain) await once(process.stdout, 'drain');
    if (!checkpoints) return;
    await send(process.stdout, snapshotPacket(String(call('__snapshot'))));
    lastSnapshot = elapsed();
  };
  const settle = async () => {
    let lastState: string | undefined;
    let lastUpdate = elapsed();
    while (true) {
      if (telemetryError) throw telemetryError;
      // afterEvaluate drains the realm's microtasks before the next observation.
      const status = JSON.parse(String(run('__pump()', 'pump.js'))) as PumpStatus;
      if (status.state === 'idle') return;
      progress.steps++;
      if (status.state === 'import') {
        for (const item of status.imports ?? []) {
          if (!Number.isSafeInteger(item.id) || typeof item.code !== 'string') throw new Error('沙箱导入请求无效');
          try {
            run(`(async () => { ${transformModule(item.code, true).code}\n})().then((m) => __export(${item.id}, m || {}), (e) => { __fail('import', String(e && e.message || e)); __export(${item.id}, {}); });`, `import-${item.id}.js`);
          } catch (error) {
            call('__fail', 'import', (error as Error).message);
            run(`__export(${item.id}, {})`, 'import.js');
          }
        }
      }
      if (elapsed() - lastUpdate >= 250) {
        if (status.event) progress.lastEvent = redact(status.event);
        const current = String(call('__snapshot'));
        const changed = current !== lastState;
        lastState = current;
        if (changed && elapsed() - lastSnapshot >= 1000) await checkpoint();
        if (changed) publish();
        else publish('heartbeat', '事件泵仍在推进，连续采样的状态和变量均相同');
        lastUpdate = elapsed();
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    }
  };
  for (const module of modules) {
    const register = module.registrationOnly || request.phase === 'register' ||
      request.phase && module.phases?.length && !module.phases.includes(request.phase);
    progress.phase = register ? 'register' : 'module';
    progress.lastEvent = '';
    owner(module.id, module.name ?? module.id);
    publish();
    call('__enter', module.id, module.name ?? module.id, JSON.stringify(module.buttons ?? []), module.perspective ?? '');
    try {
      const body = transformModule(register ? registrationCode(module.code) : module.code, true).code;
      run(`__track((async () => { 'use strict'; ${body}\n})(), ${JSON.stringify(`module:${module.name ?? module.id}`)});`, `${module.id}.js`);
    } catch (error) {
      call('__fail', `module:${module.name ?? module.id}`, (error as Error).message);
    }
    await settle();
    completedModules++;
    progress.steps++;
    await checkpoint();
  }
  const fire = async (event: SandboxEvent, initialize = false) => {
    progress.phase = initialize ? 'initialize' : eventPhase(event);
    progress.lastEvent = redact(event.kind === 'emit' ? event.name : event.kind === 'button' ? `button:${event.name}` : event.kind);
    publish();
    call('__fire', JSON.stringify(event));
    await settle();
    if (!initialize) completedEvents++;
    progress.steps++;
    await checkpoint();
  };
  await fire({ kind: 'emit', name: 'global_Mvu_initialized', args: [] }, true);
  for (const event of events) await fire(event);
  progress.phase = 'collect';
  publish();
  const result = JSON.parse(String(call('__collect'))) as SandboxResult;
  result.elapsedMs = elapsed();
  return result;
}

try {
  let received = false;
  for await (const packet of packets(process.stdin)) {
    if (packet.type !== 'run' || received) throw new Error('沙箱启动请求无效');
    received = true;
    const result = await execute(packet.request, packet.checkpoints);
    await send(process.stdout, { type: 'result', result });
  }
  if (!received) throw new Error('缺少沙箱启动请求');
} catch (error) {
  await send(process.stdout, { type: 'result', result: { ok: false, error: redact(String((error as Error)?.message ?? error)) } });
}
