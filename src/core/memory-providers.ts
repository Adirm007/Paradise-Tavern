/** Optional retrieval services. Only the selected audience's effective documents reach this boundary. */
import { createHash, randomUUID } from 'node:crypto';
import { redact } from '../sandbox/diagnostics';
import type { MemoryProvider, MemoryProviderConfig, MemoryProviderKind, ProviderTestResult, RecallDiagnostics, UsageLedger } from '../shared/evolution';
import { isPlainObject } from '../shared/logic';
import { estimateTokens } from '../shared/text';
import type { SessionDB } from './db';
import type { LibraryDB } from './library';
import type { MemoryItem } from './memory';
import { canKnow } from './perspective';

const PREF = 'memory.providers';
const kinds = ['embedding', 'rerank'] as const;
const envName = /^[A-Za-z_][A-Za-z0-9_]*$/;
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const field = (s: unknown) => typeof s === 'string' ? s.trim() : '';
const keyOf = (provider: MemoryProvider) => provider.keyEnv && envName.test(provider.keyEnv) ? process.env[provider.keyEnv] : undefined;

/** Copy fields by name; neither a sender's extra properties nor an endpoint credential can be echoed. */
function checked(input: MemoryProviderConfig, save = false): MemoryProviderConfig {
  const out: MemoryProviderConfig = {};
  const secrets = kinds.map(k => field(input?.[k]?.keyEnv)).filter(k => envName.test(k)).map(k => process.env[k]).filter((s): s is string => !!s);
  for (const kind of kinds) {
    const value = input?.[kind];
    if (!value) continue;
    const keyEnv = field(value.keyEnv);
    const endpoint = field(value.endpoint);
    const model = field(value.model);
    const version = field(value.version);
    let error = '';
    const url = URL.parse(endpoint);
    const fields = [endpoint, model, version, keyEnv];
    if (keyEnv && !envName.test(keyEnv)) error = 'keyEnv 应填写服务端环境变量名';
    else if (fields.some(s => redact(s) !== s || secrets.some(key => s.includes(key)))) error = '公开配置中包含凭据';
    else if (endpoint && (!url || url.username || url.password || /[?#]/.test(endpoint) ||
        !(url.protocol === 'https:' || (url.protocol === 'http:' &&
          (['localhost', '[::1]'].includes(url.hostname) || /^127(?:\.\d+){3}$/.test(url.hostname)))))) {
      error = '端点须为无凭据、查询串或片段的 HTTPS 地址，本机服务也可使用 HTTP';
    }
    if (error) {
      if (save) throw new Error(`${kind} ${error}`);
      out[kind] = { enabled: value.enabled === true, endpoint: '', model: '', configured: false, error };
      continue;
    }
    const result: MemoryProvider = { enabled: value.enabled === true, endpoint, model, ...(keyEnv ? { keyEnv } : {}), ...(version ? { version } : {}) };
    if (!save) {
      if (!model || !endpoint) error = '缺少模型名或完整服务端点';
      else if (keyEnv && !keyOf(result)) error = '服务端尚未设置指定的凭据环境变量';
      result.configured = !error;
      if (error) result.error = error;
    }
    out[kind] = result;
  }
  return out;
}

export function memoryProviders(library: LibraryDB): MemoryProviderConfig {
  return checked(library.pref<MemoryProviderConfig>(PREF) ?? {});
}
export function configureMemory(library: LibraryDB, config: MemoryProviderConfig): MemoryProviderConfig {
  library.setPref(PREF, checked(config, true));
  return memoryProviders(library);
}

type ObjectValue = Record<string, unknown>;
const dictionary = (v: unknown): ObjectValue => isPlainObject(v) ? v : {};
const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
function measurements(body: ObjectValue, ledger: UsageLedger, secret?: string) {
  const usage = dictionary(body.usage);
  const units = dictionary(dictionary(body.meta).billed_units);
  const tokens = {
    inputTokens: usage.input_tokens ?? usage.prompt_tokens ?? usage.inputTokens ?? units.input_tokens,
    outputTokens: usage.output_tokens ?? usage.completion_tokens ?? usage.outputTokens ?? units.output_tokens,
    totalTokens: usage.total_tokens ?? usage.totalTokens ?? units.total_tokens,
  };
  for (const [key, n] of Object.entries(tokens)) if (finite(n) && n >= 0) Object.assign(ledger, { [key]: n });
  const raw = usage.cost ?? body.cost;
  const billing = dictionary(raw);
  const cost = billing.amount ?? raw;
  const currency = field(billing.currency ?? usage.currency ?? body.currency);
  if (finite(cost)) {
    ledger.cost = cost;
    if (/^[a-zA-Z]+$/.test(currency) && (!secret || !currency.includes(secret))) ledger.currency = currency;
  }
}

class ServiceIssue extends Error {}
function vector(v: unknown): v is number[] {
  return Array.isArray(v) && v.length > 0 && v.every(finite) && v.some(n => n !== 0);
}
function rowsOf(body: ObjectValue, kind: MemoryProviderKind, count: number) {
  const rows = kind === 'embedding' ? body.data : body.results ?? body.data;
  if (!Array.isArray(rows) || rows.length !== count) throw new ServiceIssue(`返回的${kind === 'embedding' ? '向量' : '排序'}数量与请求不一致，期望 ${count}，收到 ${Array.isArray(rows) ? rows.length : 0}`);
  const seen = new Set<number>();
  return rows.map(value => {
    const row = dictionary(value);
    const index = row.index;
    if (!finite(index) || !Number.isInteger(index) || index < 0 || index >= count || seen.has(index)) throw new ServiceIssue('结果 index 重复、缺失或越界');
    seen.add(index);
    return { row, index };
  });
}
function decodeVectors(body: ObjectValue, count: number, size?: number): number[][] {
  const values: number[][] = [];
  for (const { row, index } of rowsOf(body, 'embedding', count)) {
    if (!vector(row.embedding)) throw new ServiceIssue('embedding 缺失、全零或含非数值');
    size ??= row.embedding.length;
    if (size !== row.embedding.length) throw new ServiceIssue('向量维度不同，请确认模型版本');
    values[index] = row.embedding;
  }
  return values;
}
function decodeRanking(body: ObjectValue, count: number) {
  return rowsOf(body, 'rerank', count).map(({ row, index }) => {
    const score = row.relevance_score ?? row.score;
    if (!finite(score)) throw new ServiceIssue('缺少数值 relevance_score');
    return { index, score };
  }).sort((a, b) => b.score - a.score);
}

interface CallContext {
  library: LibraryDB;
  storyId?: string;
  turn?: number;
  signal?: AbortSignal;
  diagnostics?: RecallDiagnostics;
}

/** Never persist raw network exceptions, headers, response text, or service-supplied identifiers. */
async function call<T>(ctx: CallContext, kind: MemoryProviderKind, provider: MemoryProvider, payload: ObjectValue, decode: (body: ObjectValue) => T,
    ids: number[] = [], cached = 0) {
  const { library, diagnostics, storyId, turn, signal } = ctx;
  const secret = keyOf(provider);
  const at = Date.now();
  const body = JSON.stringify({ model: provider.model, ...payload });
  const usage: UsageLedger = { service: kind, model: provider.model, requestId: randomUUID(), storyId, turn, at, ms: 0,
    category: 'external_memory', reusable: kind === 'embedding' && ids.length > 0, local: false, merged: false,
    estimatedTokens: estimateTokens(body), bytes: Buffer.byteLength(body), ok: false };
  let result: T | undefined;
  let sent = false;
  try {
    if (!provider.configured || (provider.keyEnv && !secret)) throw new ServiceIssue(provider.error ?? '缺少凭据');
    signal?.throwIfAborted();
    sent = true;
    const response = await fetch(provider.endpoint, {
      method: 'POST', redirect: 'manual', signal, body,
      headers: { 'Content-Type': 'application/json', ...(secret ? { Authorization: `Bearer ${secret}` } : {}) },
    });
    if (!response.ok) {
      await response.body?.cancel();
      const code = response.status;
      const cause = [401, 403].includes(code) ? '认证失败' : code === 429 ? '服务限流' : code >= 300 && code < 400 ? '服务重定向，未跟随' : code === 404 ? '端点不存在' : '请求失败';
      throw new ServiceIssue(`HTTP ${code} ${cause}`);
    }
    const json = dictionary(await response.json());
    measurements(json, usage, secret);
    if (json.error || json.ok === false || json.success === false || json.errors && (!Array.isArray(json.errors) || json.errors.length)) throw new ServiceIssue('服务在成功响应中返回了错误标志');
    result = decode(json);
    usage.ok = true;
  } catch (error) {
    const code = error instanceof Error ? dictionary(error.cause).code ?? (error.cause as NodeJS.ErrnoException | undefined)?.code : '';
    const network = typeof code === 'string' && /^(?:E[A-Z_]+|UND_ERR_[A-Z_]+|CERT_[A-Z_]+)$/.test(code) && (!secret || !code.includes(secret)) ? ' ' + code : '';
    usage.error = `${kind} · ${error instanceof ServiceIssue ? error.message : signal?.aborted ? '已取消' : error instanceof SyntaxError ? '回包为空或不是 JSON' : '连接或读取失败，请检查服务地址与网络' + network}`;
  }
  usage.ms = Date.now() - at;
  if (sent) {
    library.recordUsage(usage, secret ? [secret] : []);
    diagnostics?.usage?.push(usage);
  }
  const disclosure = { kind, model: provider.model, version: provider.version, ids: sent ? ids : [], cached,
    requestId: sent ? usage.requestId : undefined, ms: usage.ms, sent, ...(usage.error ? { error: usage.error } : {}) };
  diagnostics?.external?.push(disclosure);
  if (usage.error) diagnostics?.errors?.push(usage.error);
  signal?.throwIfAborted();
  return { result, usage: sent ? usage : undefined, error: usage.error };
}

export async function testMemoryProvider(library: LibraryDB, kind: MemoryProviderKind, config?: MemoryProviderConfig): Promise<ProviderTestResult> {
  const provider = (config ? checked(config) : memoryProviders(library))[kind];
  if (!provider?.configured) return { kind, ok: false, ms: 0, message: provider?.error ?? '尚未配置服务' };
  const probe = kind === 'embedding'
    ? await call({ library }, kind, provider, { input: ['alpha'] }, body => decodeVectors(body, 1))
    : await call({ library }, kind, provider, { query: 'alpha', documents: ['alpha', 'beta'] }, body => decodeRanking(body, 2));
  return { kind, ok: !probe.error, ms: probe.usage?.ms ?? 0, message: probe.error ?? '已收到并校验结果', usage: probe.usage };
}

const document = (item: MemoryItem) => [item.text, item.quote, item.time, item.place, ...item.tags, ...item.who].filter(Boolean).join('\n');
const contentHash = (item: MemoryItem, provider: MemoryProvider) =>
  digest(JSON.stringify([provider.endpoint, document(item), item.kind, item.status, item.vis, item.knowers, item.parts]));
function cosine(left: number[], right: number[]): number {
  let dot = 0, a = 0, b = 0;
  for (let i = 0; i < left.length; i++) { dot += left[i]! * right[i]!; a += left[i]! ** 2; b += right[i]! ** 2; }
  return dot / Math.sqrt(a * b);
}

export interface RetrievalContext extends CallContext {
  db: SessionDB;
  allowed?: ReadonlySet<number>;
  perspective?: string;
  diagnostics: RecallDiagnostics;
  /** Validate against a fresh branch projection before dispatch and before applying any response. */
  current(): boolean;
}

function disclose(ctx: RetrievalContext, provider: MemoryProvider, rows: MemoryItem[]): boolean {
  if (!ctx.current() || rows.some(row => row.hidden || (ctx.allowed && !ctx.allowed.has(row.id)) || !canKnow(row.vis, row.knowers, ctx.perspective ?? '@public'))) {
    ctx.diagnostics.errors?.push('记忆或知情范围已变化，已停止外发');
    return false;
  }
  if (ctx.turn != null) {
    ctx.db.useBranch(ctx.turn);
    const count = ctx.db.one('SELECT COUNT(*) n FROM mem m JOIN chain c ON c.id=m.born_turn WHERE m.id IN (SELECT value FROM json_each(?))',
      JSON.stringify(rows.map(row => row.id)))!.n;
    if (count !== rows.length || (ctx.storyId && ctx.storyId !== ctx.db.meta().session_id)) {
      ctx.diagnostics.errors?.push('候选不属于当前分支或编号重复，已停止外发');
      return false;
    }
  }
  return provider.enabled;
}

/** Query and cache misses share the request, so model changes are observable even on a fully cached branch. */
export async function embeddingScores(ctx: RetrievalContext, provider: MemoryProvider, query: string, items: MemoryItem[]) {
  if (!query || !items.length || !disclose(ctx, provider, items)) return;
  const cached = new Map<number, number[]>();
  const missing: { id: number; hash: string; text: string }[] = [];
  const { db } = ctx;
  const find = db.db.prepare('SELECT vector FROM mem_embeddings WHERE mem_id=? AND content_hash=? AND model=? AND model_version=?');
  for (const item of items) {
    const hash = contentHash(item, provider);
    const row = find.get(item.id, hash, provider.model, provider.version ?? '');
    if (row) {
      try {
        const values = JSON.parse(String(row.vector));
        if (vector(values)) { cached.set(item.id, values); continue; }
      } catch (err) { if (!(err instanceof SyntaxError)) throw err; }
      ctx.diagnostics.errors?.push(`#${item.id} 向量缓存无效，重新请求`);
    }
    missing.push({ id: item.id, hash, text: document(item) });
  }
  const input = [query, ...missing.map(m => m.text)];
  const { result } = await call(ctx, 'embedding', provider, { input }, body => {
    const values = decodeVectors(body, input.length);
    for (const v of cached.values()) if (v.length !== values[0]!.length) throw new ServiceIssue('缓存与服务向量维度不同，请更新模型版本');
    return values;
  }, missing.map(m => m.id), cached.size);
  if (!result || !ctx.current()) return;
  if (missing.length) db.tx(() => {
    const write = db.db.prepare('INSERT OR REPLACE INTO mem_embeddings (mem_id,content_hash,model,model_version,vector,created_at) VALUES (?,?,?,?,?,?)');
    missing.forEach(({ id, hash }, i) => {
      const values = result[i + 1]!;
      cached.set(id, values);
      write.run(id, hash, provider.model, provider.version ?? '', JSON.stringify(values), Date.now());
    });
  });
  return new Map(items.map(m => [m.id, cosine(result[0]!, cached.get(m.id)!)]));
}

export async function rerankScores(ctx: RetrievalContext, provider: MemoryProvider, query: string, items: MemoryItem[]) {
  if (!query || !items.length || !disclose(ctx, provider, items)) return;
  const { result } = await call(ctx, 'rerank', provider, { query, documents: items.map(document) }, body => decodeRanking(body, items.length), items.map(m => m.id));
  if (!result || !ctx.current()) return;
  return new Map(result.map(r => [items[r.index]!.id, r.score]));
}
