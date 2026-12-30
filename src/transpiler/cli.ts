/** One JSON result on stdout. Logs, progress and diagnostics go to stderr. */
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync, copyFileSync, renameSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import path from 'node:path';
import { checkPack, hashFile } from '../shared/gate';
import { captureReviewSnapshot, verifiedRun } from '../shared/evolution';
import { PACK_FILES, type CompileHandoff, type LoreRecord, type ReviewLedger, type DependencyGraph,
  type SourceRef, type ReviewSnapshot, type CompileEvidence } from '../shared/pack';
import { readCard } from './card-reader';
import { auditPack } from './audit';
import { compileCard, slugOf, writePack, type CompileOptions } from './compile';
import { buildDependencyGraph, dependencyOccurrences, traceDependency } from './dependency';
import { CompileCache, fingerprintInputs, reviewFingerprint } from './cache';
import { JsonSequence, jsonChunks, jsonTableRanges, readJsonRange, readTraces, TraceReader, writeTraces, type ByteRange } from './trace-store';
import { findEvidence } from './harness';
import { compileMechanism, MechanismCompileError } from './incremental';
import { readMechanism, readOverlay } from './overlay';
import { mergeReview, readReview, writeReview, type ReviewSession, type ReviewUpdate } from './review';
import { buildSourceIndex, readSource, sourceEvidence } from './source-index';
import { planVariables } from './variables';

const HELP = [
  'transpile inspect <inputs...> [--offset N --limit N | --full]',
  'transpile sources|list <inputs...> [--query text] [--offset N --limit N | --full]',
  'transpile source|show <inputs...> --id sourceId [--offset N --limit N | --full] [--ledger file] [--chain]',
  'transpile show <inputs...> --entry id|uid|title',
  'transpile trace <inputs...> --id nodeId [--probe] [--overlay file] [--scenarios file] [--chain | --events] [--offset N --limit N | --full]',
  'transpile trace <packDir|traces.jsonl|inputs...> --record N [--event N --count N]',
  'transpile review <inputs...> --ledger file [--update file] [--id nodeId] [--verify] [--overlay file] [--offset N --limit N | --full] [--section related|cases|annotations|coverage|links|context|questions|conflicts|staleCases]',
  'transpile increment|evolve <definition-file> [--out dir]',
  'transpile compile <inputs...> --out dir [--overlay file] [--id packId] [--ledger file]',
  'transpile gate <pack>',
  'transpile audit <pack> [--full]',
  '--chain [--chain-offset N --chain-limit N --text-limit N]  --cache <dir>',
];

function parseArgs(argv: string[]) {
  const inputs: string[] = [];
  const flags: Record<string, string> = Object.create(null);
  for (let i = 0; i < argv.length; i++) {
    const item = argv[i]!;
    if (item === '--') { inputs.push(...argv.slice(i + 1)); break; }
    if (!item.startsWith('--')) { inputs.push(path.resolve(item)); continue; }
    const name = item.slice(2);
    if (['probe', 'verify', 'full', 'chain', 'events'].includes(name)) { flags[name] = '1'; continue; }
    const value = argv[++i];
    if (!value || value.startsWith('--')) throw new Error(item + ' 需要参数');
    flags[name] = value;
  }
  return { inputs, flags };
}

async function print(value: unknown) {
  for (const chunk of jsonChunks(value)) if (!process.stdout.write(chunk)) await once(process.stdout, 'drain');
}
const say = (line: string) => process.stderr.write(line + '\n');
const progress = (event: unknown) => say(JSON.stringify(event));
const readJson = (file: string) => JSON.parse(readFileSync(path.resolve(file), 'utf8').replace(/^\uFEFF/, ''));
const abort = new AbortController();
const cancel = () => abort.abort(new Error('已中止编译'));
process.once('SIGINT', cancel);
process.once('SIGTERM', cancel);

/** A long probe may overlap another reader. A newer workshop ledger wins over the probe's starting snapshot. */
const revision = (file: string) => existsSync(file) ? hashFile(file) : undefined;
function publishReview(file: string, before: string | undefined, next: ReviewLedger) {
  if (revision(file) !== before) {
    say('试算期间工作区台账已更新，保留较新台账。当前回执对应试算时读取的版本。');
    return false;
  }
  writeReview(file, next);
  return true;
}

const cursor = (total: number, offset: number, limit: number) => ({
  total, offset, next: offset + limit < total ? offset + limit : null,
});
const summary = ({ text, ...source }: SourceRef) => ({ ...source, total: text?.length ?? ((source.end ?? source.bytes ?? 0) - (source.start ?? 0)) });

type QueueRow = ReviewSession['queue'][number];
interface ReviewMarker {
  changed: string[]; progress: ReviewSession['progress']; updatedAt?: number; focus?: string[];
}
function queuePage(file: string, marker: ReviewMarker, offset: number, limit: number,
  rows: QueueRow[], total: number, get: (id: string) => ReviewSession['coverage'][string] | undefined) {
  const { progress, updatedAt, changed } = marker;
  const queue = rows.map(row => row.related.length <= limit ? row :
    { ...row, related: row.related.slice(0, limit), relatedTotal: row.related.length, relatedNext: limit });
  const delta = { count: changed.length, ids: changed.slice(offset, offset + limit), ...cursor(changed.length, offset, limit) };
  const ids = new Set([...queue.map(v => v.id), ...delta.ids]);
  const coverage = Object.fromEntries([...ids].map(id => [id, get(id)]));
  return { ledger: file, progress, updatedAt, queue, delta, coverage, ...cursor(total, offset, limit) };
}

function storedPage(cache: CompileCache, file: string, hash: string, marker: ReviewMarker, offset: number, limit: number) {
  const { queue, coverage } = cache.memo('review', ['ranges', hash], () => {
    const queue: ByteRange[] = [], coverage = new Map<string, ByteRange>();
    for (const { table, key, start, end } of jsonTableRanges(file, { coverage: 'object', queue: 'array' })) {
      if (table === 'queue') queue.push({ start, end });
      else coverage.set(key!, { start, end });
    }
    if (hashFile(file) !== hash) throw new Error('建立分页索引时台账已变更，请继续读取新版本');
    return { queue, coverage };
  });
  const rows = queue.slice(offset, offset + limit).map(range => readJsonRange<QueueRow>(file, range));
  const result = queuePage(file, marker, offset, limit, rows, queue.length, id => {
    const range = coverage.get(id);
    return range ? readJsonRange(file, range) : undefined;
  });
  if (hashFile(file) !== hash) throw new Error('取页期间台账已变更，请继续读取新版本');
  return result;
}

/** The raw ledger stays on disk. Queue order and all nested lists have independent cursors. */
function reviewPage(review: ReviewSession, file: string, flags: Record<string, string>, offset: number, limit: number,
  changed: string[]) {
  const { queue, progress, updatedAt, coverage } = review;
  const fields = { ledger: file, progress, updatedAt };
  if (flags.full && !flags.section) return { ...review, ...fields, ...cursor(queue.length, 0, Infinity) };
  const section = flags.section;
  if (section === 'related') {
    const item = queue.find(v => v.id === flags.id);
    if (!item) throw new Error('请用 --id 指定队列中的来源');
    return { ...fields, id: item.id, related: item.related.slice(offset, offset + limit), ...cursor(item.related.length, offset, limit) };
  }
  if (section === 'coverage' || section === 'context') {
    const table = review[section], ids = Object.keys(table);
    return { ...fields, [section]: Object.fromEntries(ids.slice(offset, offset + limit).map(k => [k, table[k]])), ...cursor(ids.length, offset, limit) };
  }
  if (section && section !== 'queue') {
    if (!Object.hasOwn(review, section)) throw new Error('台账缺少 ' + section);
    const rows = review[section as keyof ReviewSession];
    if (!Array.isArray(rows)) throw new Error('不是台账列表 ' + section);
    return { ...fields, [section]: rows.slice(offset, offset + limit), ...cursor(rows.length, offset, limit) };
  }
  const page = queuePage(file, { progress, updatedAt, changed }, offset, limit, queue.slice(offset, offset + limit), queue.length, id => coverage[id]);
  if (flags.limit || flags.offset || section) return page;
  const ids = new Set(page.queue.map(v => v.id));
  if (flags.id) ids.add(flags.id);
  // Preserve previous receipts on a default resume. All rows can be fetched with --section coverage.
  let receipts = 0;
  for (const id in coverage) if (coverage[id]!.complete || coverage[id]!.ranges.length) {
    ids.add(id);
    if (++receipts === limit) break;
  }
  for (const id of page.delta.ids) ids.add(id);
  const sections: Record<string, unknown[]> = {}, pages: Record<string, ReturnType<typeof cursor>> = {};
  for (const key of ['annotations', 'cases', 'questions', 'conflicts', 'staleCases', 'resolved', 'subjective'] as const) {
    const rows = review[key] ?? [];
    sections[key] = rows.slice(offset, offset + limit);
    pages[key] = cursor(rows.length, offset, limit);
    if (key === 'cases' || key === 'annotations') for (const row of review[key].slice(offset, offset + limit))
      for (const id of row.sources?.slice(0, limit) ?? []) ids.add(id);
  }
  return { ...page, ...sections, pages, coverage: Object.fromEntries([...ids].filter(id => coverage[id]).map(id => [id, coverage[id]])) };
}

async function main(): Promise<number> {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || ['help', '--help', '-h'].includes(command)) {
    await print({ usage: HELP, exit: { 0: '完成', 1: '错误', 2: '存在技术待补项' } });
    return command ? 0 : 1;
  }
  const { inputs, flags } = parseArgs(rest);
  if (!inputs.length) throw new Error('缺少输入文件或目录');
  const missing = inputs.filter(item => !existsSync(item));
  if (missing.length) throw new Error('找不到 ' + missing.join('、'));
  const signal = abort.signal;
  if (command === 'gate') {
    const report = checkPack(inputs[0]!);
    await print({ ...report, pending: report.pending.length, pendingItems: report.pending });
    return report.ok ? 0 : 1;
  }
  if (command === 'audit') {
    const report = await auditPack(inputs[0]!, { maxOpenings: flags.full ? Infinity : 5 });
    await print(report);
    return report.ok ? 0 : 2;
  }
  if (command === 'increment' || command === 'evolve') {
    const artifact = await compileMechanism(readMechanism(inputs[0]!), { signal, onProgress: progress });
    let file: string | undefined;
    if (flags.out) {
      const dir = path.resolve(flags.out);
      mkdirSync(dir, { recursive: true });
      file = path.join(dir, 'mechanism.json');
      if (!path.relative(inputs[0]!, file)) file = path.join(dir, 'mechanism.compiled.json');
      writeFileSync(file, JSON.stringify(artifact) + '\n');
    }
    await print({ ok: true, artifact, file });
    return 0;
  }

  const cache = new CompileCache(flags.cache ? path.resolve(flags.cache) : undefined);
  try { return await cache.scope(() => workshop(command, inputs, flags, cache)); }
  finally { cache.close(); }
}

async function workshop(command: string, inputs: string[], flags: Record<string, string>, cache: CompileCache): Promise<number> {
  const signal = abort.signal;
  const required = (name: string) => {
    if (!flags[name]) throw new Error(command + ' 需要 --' + name);
    return flags[name]!;
  };
  function number(name: string, fallback: number, min = 0) {
    if (flags[name] === undefined) return fallback;
    const n = Number(flags[name]);
    if (!Number.isSafeInteger(n) || n < min) throw new Error('--' + name + ' 应为不小于 ' + min + ' 的整数');
    return n;
  }
  const offset = flags.full ? 0 : number('offset', 0);
  const limit = flags.full ? Infinity : number('limit', 24, 1);
  const textLimit = flags.full ? undefined : number('limit', 8192, 1);
  const record = async (file: string) => {
    const ref = { record: number('record', 0), event: flags.event !== undefined ? number('event', 0) : undefined,
      count: flags.count !== undefined ? number('count', 1, 1) : undefined };
    await print({ ...new TraceReader(file).read(ref), ref });
    return 0;
  };
  if (command === 'trace' && flags.record !== undefined) {
    const file = statSync(inputs[0]!).isDirectory() ? path.join(inputs[0]!, PACK_FILES.traces) : inputs[0]!;
    if (existsSync(file) && file.endsWith('.jsonl')) return record(file);
  }
  const { fingerprint, files } = fingerprintInputs(inputs);
  let loaded: ReturnType<typeof readCard> | undefined;
  if (cache.count(fingerprint) === undefined) {
    loaded = readCard(files);
    if (fingerprintInputs(inputs).fingerprint !== fingerprint) throw new Error('索引期间输入发生变化，请从当前版本继续');
    cache.saveCard(fingerprint, loaded);
  }
  const card = () => loaded ??= cache.loadCard(fingerprint);
  const sources = () => buildSourceIndex(card());
  const graph = () => cache.memo('dependency', ['graph', fingerprint], () => buildDependencyGraph(card(), sources()));
  const page = <T>(items: readonly T[]) => items.slice(offset, offset + limit);
  const source = (id: string) => {
    for (const ref of cache.sources(fingerprint, { id })) return ref;
  };
  if (command === 'sources' || command === 'list') {
    const query = flags.query;
    if (query) {
      const refs: ReturnType<typeof summary>[] = [];
      const output = { hits: new JsonSequence(matches()), sources: refs, ...cursor(0, offset, limit) };
      function* matches() {
        let total = 0;
        for (const ref of cache.sources(fingerprint)) {
          if (!ref.text || ref.encoding) continue;
          let included = false;
          for (let start = ref.text.indexOf(query!); start !== -1; start = ref.text.indexOf(query!, start + 1)) {
            if (total >= offset && total < offset + limit) {
              if (!included) refs.push(summary(ref));
              included = true;
              yield { id: ref.id, start, end: start + query!.length };
            }
            total++;
          }
        }
        Object.assign(output, cursor(total, offset, limit));
      }
      await print(output);
    } else {
      function* summaries() {
        for (const ref of cache.sources(fingerprint, { text: false, offset, limit: flags.full ? undefined : limit })) yield summary(ref);
      }
      const rows = new JsonSequence(summaries());
      await print(flags.full ? rows : { sources: rows, ...cursor(cache.count(fingerprint)!, offset, limit) });
    }
    return 0;
  }
  if (command === 'inspect') {
    const { name, version, creator, format, books, greetings, regexes, scripts, tasks, extensions, assets, warnings } = card();
    const entries = books.flatMap(book => book.entries);
    const plan = cache.memo('native', ['variables', fingerprint], () => {
      const { system, framework, state, fields, openings, issues, bundle } = planVariables(card());
      return { system, framework, topLevel: Object.keys(state.initial), fields, openings, issues, functions: Object.keys(bundle?.functions ?? {}) };
    });
    const dependencies = graph();
    const evidence = cache.memo('index', ['evidence', fingerprint], () => findEvidence(sources(), dependencies));
    const lists = {
      topLevel: plan.topLevel, fields: plan.fields, openings: plan.openings, issues: plan.issues,
      functions: plan.functions, regexes: regexes.map(v => v.name),
      scripts: scripts.map(v => ({ name: v.name, bytes: Buffer.byteLength(v.content), enabled: v.enabled })),
      extensions: Object.keys(extensions), warnings, nodes: dependencies.nodes, edges: dependencies.edges, unresolved: dependencies.unresolved ?? [], evidence,
      sources: sources(),
    };
    const pages = Object.fromEntries(Object.entries(lists).map(([key, values]) => [key, cursor(values.length, offset, limit)]));
    await print({
      name, version, creator, format, variables: { system: plan.system, framework: plan.framework, topLevel: page(lists.topLevel), fields: page(plan.fields),
        openings: page(plan.openings).map((opening, i) => flags.full ? opening : ({ id: 'opening:o' + (offset + i + 1),
          proseLength: opening.prose.length, initialFields: Object.keys(opening.init ?? {}).length,
          ops: opening.ops.length, errors: opening.errors.length })), issues: page(plan.issues), functions: page(lists.functions) },
      lore: { total: entries.length, enabled: entries.filter(v => v.enabled).length, constant: entries.filter(v => v.enabled && v.constant).length,
        templated: entries.filter(v => /<%|^@@/m.test(v.content)).length },
      greetings: greetings.length, regexes: page(lists.regexes), scripts: page(lists.scripts),
      tasks: tasks.length, extensions: page(lists.extensions), assets: assets.length, warnings: page(warnings),
      sources: page(lists.sources).map(summary), dependencies: { nodes: page(lists.nodes), edges: page(lists.edges), unresolved: page(lists.unresolved) },
      evidence: page(evidence).map(v => flags.full ? v : ({ source: v.source, enabled: v.enabled, marks: v.marks.length, related: v.related.length })),
      pages, ...cursor(Math.max(...Object.values(pages).map(v => v.total)), offset, limit),
    });
    return 0;
  }
  if (command === 'show' && flags.entry) {
    const wanted = flags.entry;
    const found = card().books.flatMap(book => book.entries).filter(v => v.id === wanted || String(v.uid) === wanted || v.title === wanted);
    await print(found.map(v => ({ id: v.id, uid: v.uid, title: v.title, enabled: v.enabled, constant: v.constant, keys: v.keys, content: v.content })));
    return found.length ? 0 : 1;
  }
  const chain = (subgraph: DependencyGraph) => {
    const start = number('chain-offset', 0), size = flags.full ? Infinity : number('chain-limit', 8, 1);
    const refs = new Set<string>();
    const byNode = new Map(subgraph.nodes.map(node => [node.id, node.source]));
    const add = (id?: string) => { if (id && byNode.get(id)) refs.add(byNode.get(id)!); };
    add(flags.id);
    for (const edge of subgraph.edges) { add(edge.source); add(edge.from); add(edge.to); }
    for (const node of subgraph.nodes) add(node.id);
    if (command !== 'trace' && flags.id) refs.delete(flags.id);
    const annotate = sourceEvidence(subgraph);
    const materials = [];
    for (const id of [...refs].slice(start, start + size)) {
      const ref = source(id);
      if (!ref) continue;
      materials.push(readSource([annotate(ref)], id, 0, flags.full ? undefined : number('text-limit', 2048, 1)));
    }
    return { materials, ...cursor(refs.size, start, size) };
  };
  if (command === 'source' || command === 'show') {
    const id = required('id');
    const ref = source(id);
    const body = readSource(ref ? [ref] : [], id, offset, textLimit);
    const linked = flags.chain ? chain(traceDependency(graph(), id)) : undefined;
    const related = linked && { chain: linked };
    if (flags.ledger) {
      const file = path.resolve(flags.ledger);
      const before = revision(file);
      const review = mergeReview(sources(), graph(), readReview(file), {
        read: [...(linked?.materials ?? []), body].map(item =>
          ({ id: item.source.id, hash: item.source.hash, start: item.offset, end: item.end })),
      });
      const annotate = sourceEvidence(undefined, review.annotations);
      body.source = annotate(body.source);
      for (const item of linked?.materials ?? []) item.source = annotate(item.source);
      if (!publishReview(file, before, review)) throw new Error('所取区间尚未登记，请在当前台账续读');
      await print({ ...body, ...related, progress: review.progress });
    } else await print({ ...body, ...related });
    return 0;
  }

  const overlay = flags.overlay ? readOverlay(path.resolve(flags.overlay)) : undefined;
  const scenarios = flags.scenarios ? readJson(flags.scenarios) : undefined;
  const compile = (ledger?: ReviewLedger) => {
    const options: CompileOptions = {
      ledger, overlay, scenarios, id: command === 'compile' ? flags.id : undefined,
      log: say, signal, onProgress: progress, onCase: progress, onTask: progress,
    };
    const input = card();
    loaded = undefined;
    return compileCard(input, options);
  };
  if (command === 'trace') {
    const probe = flags.probe || flags.scenarios || flags.overlay || flags.events || flags.record !== undefined;
    const key = ['trace', fingerprint, overlay, scenarios];
    const pathOf = (hash: string) => path.join(cache.root, hash + '.jsonl');
    const run = async () => {
      const result = await compile();
      const temp = path.join(cache.root, randomUUID() + '.part');
      try {
        let graph: DependencyGraph;
        if (result.tracePath && result.dependencies?.traceFile) {
          copyFileSync(result.tracePath, temp);
          graph = result.dependencies;
        } else {
          const traceFile = writeTraces(temp, result.traces);
          graph = buildDependencyGraph(card(), sources(), readTraces(temp), { traceFile });
        }
        const hash = hashFile(temp);
        renameSync(temp, pathOf(hash));
        return { graph, coverage: result.coverage, pending: result.pending, hash };
      } finally { result.dispose?.(); rmSync(temp, { force: true }); }
    };
    let report = probe ? cache.get<Awaited<ReturnType<typeof run>>>('probe', key) : undefined;
    if (probe && (!report || report.hash !== revision(pathOf(report.hash)))) report = cache.put('probe', key, await run());
    if (flags.record !== undefined && report) return record(pathOf(report.hash));
    const id = required('id');
    const result = traceDependency(report?.graph ?? graph(), id);
    result.nodes.sort((a, b) => Number(b.id === id) - Number(a.id === id));
    if (flags.events && report) {
      const occurrences = dependencyOccurrences(card(), sources(), readTraces(pathOf(report.hash)), result.edges);
      if (flags.full) {
        const total = result.edges.reduce((sum, edge) => sum + (edge.occurrences ?? 0), 0);
        await print({ id, events: new JsonSequence(occurrences), ...cursor(total, 0, Infinity), traceFile: result.traceFile });
        return result.nodes.length ? 0 : 1;
      }
      const events = [];
      let total = 0;
      for (const event of occurrences) {
        if (total >= offset && total < offset + limit) events.push(event);
        total++;
      }
      await print({ id, events, ...cursor(total, offset, limit), traceFile: result.traceFile });
    } else {
      const lists = { nodes: result.nodes, edges: result.edges, unresolved: result.unresolved ?? [], coverage: report?.coverage ?? [], pending: report?.pending ?? [] };
      const pages = Object.fromEntries(Object.entries(lists).map(([key, values]) => [key, cursor(values.length, offset, limit)]));
      await print({ id, nodes: page(lists.nodes), edges: page(lists.edges), unresolved: page(lists.unresolved),
        ...(report && { coverage: page(lists.coverage), pending: page(lists.pending), traceFile: result.traceFile,
          ...(flags.full && { traces: new JsonSequence(readTraces(pathOf(report.hash))) }) }),
        ...(flags.chain && { chain: chain(result) }), pages, ...cursor(Math.max(...Object.values(pages).map(p => p.total)), offset, limit) });
    }
    return result.nodes.length ? 0 : 1;
  }
  if (command === 'review') {
    const file = path.resolve(required('ledger'));
    const initial = revision(file);
    const patch: ReviewUpdate = flags.update ? readJson(flags.update) : {};
    if (flags.id && !flags.section) patch.focus = [...(patch.focus ?? []), flags.id];
    const verify = flags.verify || flags.probe || flags.scenarios;
    const lookup = (hash: string) => ['ledger', fingerprint, hash];
    const cached = initial && !flags.update && !verify ? cache.get<ReviewMarker>('review', lookup(initial)) : undefined;
    const marker = !patch.focus || JSON.stringify(cached?.focus) === JSON.stringify(patch.focus) ? cached : undefined;
    if (initial && marker && !flags.full && (!flags.section || flags.section === 'queue') && (flags.limit || flags.offset || flags.section)) {
      await print(storedPage(cache, file, initial, marker, offset, limit));
      return 0;
    }
    const prior = readReview(file);
    const readOnly = path.basename(path.dirname(file)) === 'review' && existsSync(path.join(path.dirname(file), '..', PACK_FILES.integrity));
    if (readOnly && prior && !flags.update && !verify) {
      await print(reviewPage(prior, file, flags, offset, limit, []));
      return 0;
    }
    let review: ReviewSession;
    let changed: string[];
    if (marker && prior) {
      review = prior;
      changed = marker.changed;
    } else {
      review = mergeReview(sources(), graph(), prior, patch);
      if (!publishReview(file, initial, review)) throw new Error('台账并发更新，请基于当前版本继续');
      let saved = revision(file);
      if (verify) {
        const result = await compile(review);
        result.dispose?.();
        review = result.review;
        if (publishReview(file, saved, review)) saved = revision(file);
        else saved = undefined;
        for (const pending of result.pending) progress({ code: pending.code, source: pending.source, message: pending.message });
      }
      changed = prior ? Object.keys(review.coverage).filter(id =>
        JSON.stringify(prior.coverage[id]) !== JSON.stringify(review.coverage[id]) || prior.context?.[id] !== review.context[id]) : [];
      if (prior) for (const id of Object.keys(prior.coverage)) if (!review.coverage[id]) changed.push(id);
      if (saved) cache.put('review', lookup(saved), { changed, progress: review.progress, updatedAt: review.updatedAt, focus: patch.focus });
    }
    await print(reviewPage(review, file, flags, offset, limit, changed));
    return 0;
  }
  if (command === 'compile') {
    const out = path.resolve(flags.out || 'packs');
    const id = flags.id ?? slugOf(card().name, card().hash);
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new Error('包 id 只能用小写字母、数字与连字符');
    const file = path.resolve(flags.ledger ?? path.join(out, id + '.review.json'));
    const before = revision(file);
    const pack = await compile(readReview(file));
    let dir: string;
    try { dir = writePack(pack, out); }
    finally { pack.dispose?.(); }
    pack.dependencies = undefined;
    pack.reference = null;
    pack.files.clear();
    say('校验卡包完整性');
    const gate = checkPack(dir);
    say('完整性校验完成，文件 ' + gate.checked);
    const overlayFile = path.resolve(flags.overlay ?? path.join(out, id + '.overlay.json'));
    if (!existsSync(overlayFile)) writeFileSync(overlayFile, JSON.stringify({ spec: 'paradise-overlay/v1', mechanisms: [] }, null, 2) + '\n', { flag: 'wx' });
    const published = publishReview(file, before, pack.review);
    const { version, reviewVersion } = pack.manifest;
    const ref = { id, version, reviewVersion };
    const workshopRevision = cache.key([fingerprint, overlay, reviewFingerprint(pack.review)]);
    const snapshotFile = path.join(dir, PACK_FILES.review);
    const verified: CompileEvidence['engineVerified'] = { cases: [], runs: [], baselines: {} };
    for (const test of pack.review.cases) {
      const run = verifiedRun(test, ref, key => pack.review.coverage[key]?.hash);
      if (!run) continue;
      verified.cases.push(test.id);
      verified.runs.push(run.id);
      verified.baselines![run.baseline] = (verified.baselines![run.baseline] ?? 0) + 1;
    }
    const reviewSnapshot: ReviewSnapshot = captureReviewSnapshot({
      pack: ref, inputFingerprint: fingerprint, workshopRevision, at: Date.now(), progress: pack.review.progress,
      file: snapshotFile, hash: hashFile(snapshotFile), evidence: {
        technical: { ready: gate.ok, installed: false, pending: pack.pending.length, problems: gate.problems },
        engineVerified: verified, subjective: [...(pack.review.subjective ?? []), ...pack.review.cases.flatMap(test => test.subjective ?? [])],
      },
    });
    const handoff: CompileHandoff = {
      inputs, overlay: overlayFile, dir, review: file, cursor: pack.review.progress.cursor, pack: ref,
      reviewSnapshot, inputFingerprint: fingerprint, workshopRevision,
    };
    const grouped = new Map<string, number>();
    for (const pending of pack.pending) {
      const key = pending.symbol ? pending.code + ':' + pending.symbol : pending.code;
      grouped.set(key, (grouped.get(key) ?? 0) + 1);
    }
    await print({
      pack: dir, id, version, reviewVersion, reviewSnapshot, title: pack.manifest.title, ready: gate.ok, counts: pack.manifest.counts,
      capabilities: pack.manifest.capabilities, checks: pack.verify.checks, pending: pack.pending.length,
      pendingGroups: Object.fromEntries(grouped), firstPending: pack.pending, gate: gate.problems, report: path.join(dir, PACK_FILES.report),
      review: pack.review.progress, ledger: file, published, handoff,
    });
    return gate.ok ? 0 : 2;
  }
  throw new Error('未知命令 ' + command);
}

/** Convenience for callers that only want the compiled lore back. */
export const loadLore = (dir: string): LoreRecord[] => readFileSync(path.join(dir, PACK_FILES.lore), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as LoreRecord);

main().then(code => { process.exitCode = code; }, async (error: Error) => {
  const errors = error instanceof MechanismCompileError ? error.issues : [{ message: error.message, code: abort.signal.aborted ? 'cancelled' : 'input', where: process.argv[2], resume: process.argv[2] }];
  for (const issue of errors) progress(issue);
  await print({ ok: false, errors, resume: errors[0]?.resume });
  process.exitCode = 1;
});
