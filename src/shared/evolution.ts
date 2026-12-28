/** Portable card and story contracts. Paths inside a pack are relative to its root. */
import type { Phase } from './host-events';
import type { Json, LogicNode } from './logic';
import type { ActionRecord, FieldRule, ProgramRecord, RuleRecord, StateAddress, StateStores, TaskRecord } from './pack';
import type { StateOp } from './state-ops';

// -- Sources, causal links and resumable review -------------------------------------------------

/** Stable identity is independent of the content digest. Offsets are UTF-16, end exclusive. */
export interface SourceRef {
  id: string;
  kind: string;
  title: string;
  file: string;
  path: string;
  hash: string;
  enabled: boolean;
  systems?: string[];
  start?: number;
  end?: number;
  line?: number;
  column?: number;
  /** Exact text, or a relative file holding it (binary assets need only the file). */
  text?: string;
  rawFile?: string;
  bytes?: number;
  parent?: string;
  overrides?: string[];
  encoding?: 'base64';
  scope?: string;
  phase?: string;
  role?: 'content' | 'structure' | 'resource';
  trace?: TraceRef;
  behavior?: { original: string; preserved?: string; implementation?: string; unresolved?: string[] };
}

export interface DependencyNode {
  id: string;
  kind: string;
  label: string;
  source?: string;
  /** Namespace and owner distinguish equal spellings in different stores. */
  system?: string;
  scope?: string;
  path?: string[];
}
export interface DependencyEdge {
  from: string;
  to: string;
  kind: 'init' | 'read' | 'write' | 'condition' | 'display' | 'call' | 'event' | 'effect' | 'reference' | 'override' | 'order';
  phase?: string;
  system?: string;
  source?: string;
  evidence?: 'fact' | 'observation' | 'inference';
  detail?: string;
  caseId?: string;
  scope?: string;
  occurrences?: number;
  trace?: TraceRef;
}
/** Zero-based JSONL record and event offsets. The file retains every event in execution order. */
export interface TraceRef { record: number; event?: number; count?: number }
export interface TraceFile { file: string; records: number; events: number }
export interface TraceRecord {
  caseId: string;
  opening: string;
  phase: string;
  trace: { kind: string; moduleId: string; event: string; scope: string; path: string[]; name?: string; system?: string }[];
}
export interface DependencyGraph {
  nodes: DependencyNode[];
  edges: DependencyEdge[];
  unresolved?: EvolutionIssue[];
  traceFile?: TraceFile;
}

export interface EvolutionIssue {
  message: string;
  code?: string;
  where?: string;
  source?: string;
  line?: number;
  column?: number;
  revisionId?: string;
  resume?: string;
  phase?: string;
  side?: BehaviorBaseline;
  caseId?: string;
}
export type ReviewKind = 'fact' | 'observation' | 'inference' | 'design';
export interface ReviewAnnotation {
  id: string;
  kind: ReviewKind;
  text: string;
  /** Source or prior annotation ids. A design can introduce something entirely new. */
  sources: string[];
  dependsOn?: string[];
  conflicts?: string[];
  cases?: string[];
  stale?: boolean;
  openings?: string[];
  scenes?: string[];
  original?: string;
  preserve?: string[];
  enhancement?: string;
  counterEvidence?: string[];
  unresolved?: string[];
  mechanisms?: string[];
}
export type VerificationStatus = 'equal' | 'different' | 'source_error' | 'target_error' | 'both_error' | 'uncovered';
export interface PackRef { id: string; version: string; reviewVersion?: string }
export const BEHAVIOR_BASELINES = ['rawOriginal', 'overlaid', 'slicedOrNative', 'installed'] as const;
export type BehaviorBaseline = typeof BEHAVIOR_BASELINES[number];
export interface BehaviorStep {
  phase: string;
  action?: string;
  event?: string;
  params?: Json;
  perspective?: string;
  worldTime?: number;
  opId?: string;
}
export interface BehaviorObservation {
  phase: string;
  value: Json;
  trace?: TraceRef;
  perspective?: string;
  worldTime?: number;
}
/** Runs are emitted by the runner. Imported assertions are declarations, even if they claim equality. */
export interface BehaviorRun {
  id: string;
  caseId: string;
  inputFingerprint: string;
  pack: PackRef;
  mechanismVersions?: Record<string, string>;
  sourceHashes?: Record<string, string>;
  opening: string;
  before: Record<string, Json>;
  perspective?: string;
  steps: BehaviorStep[];
  seed: string | number;
  now: number;
  environment: string;
  baseline: BehaviorBaseline;
  observations: BehaviorObservation[];
  errors?: EvolutionIssue[];
  stale?: boolean;
}
export interface BehaviorComparison {
  source: BehaviorBaseline;
  target: BehaviorBaseline;
  sourceRunId?: string;
  targetRunId?: string;
  status: VerificationStatus;
  differences?: Json;
  errors?: EvolutionIssue[];
}
export interface SubjectiveFeedback {
  by: 'writer' | 'player' | 'reviewer';
  text: string;
  excerpt?: string;
  comparison?: string;
  caseId?: string;
  runIds?: string[];
  at?: number;
}
export interface BehaviorResult {
  status: VerificationStatus;
  /** Missing on old v2 results, which cannot establish execution on their own. */
  origin?: 'engine' | 'declared';
  runId?: string;
  baseline?: Json;
  actual?: Json;
  errors?: EvolutionIssue[];
}
export interface BehaviorCase {
  id: string;
  title?: string;
  sources?: string[];
  opening?: string;
  before?: Record<string, Json>;
  action?: string;
  params?: Json;
  phase?: Phase;
  event?: string;
  perspective?: string;
  /** A counterfactual and the observations that must change or remain invariant. */
  variant?: Json;
  expected?: Json;
  unchanged?: string[];
  changed?: string[];
  prediction?: string;
  steps?: BehaviorStep[];
  seed?: string | number;
  now?: number;
  declared?: BehaviorResult;
  result?: BehaviorResult;
  runs?: BehaviorRun[];
  comparisons?: BehaviorComparison[];
  subjective?: SubjectiveFeedback[];
}

/** Evidence consistency check, not authentication. Only the runner may originate a run.
 * Use the same predicate when aggregating the ledger and when inspecting a published snapshot. */
export function verifiedRun(test: BehaviorCase, pack: PackRef, sourceHash: (id: string) => string | undefined): BehaviorRun | undefined {
  const result = test.result;
  if (result?.origin !== 'engine' || result.status !== 'equal' || !result.runId || result.errors?.length || result.actual === undefined) return;
  const run = test.runs?.find(r => r.id === result.runId);
  if (!run || run.caseId !== test.id || run.stale || run.errors?.length || !run.inputFingerprint || !run.environment ||
      typeof run.opening !== 'string' || !run.before || !Number.isFinite(run.now) ||
      (typeof run.seed !== 'string' && !Number.isFinite(run.seed)) || !Array.isArray(run.steps) ||
      run.pack?.id !== pack.id || run.pack.version !== pack.version || !BEHAVIOR_BASELINES.includes(run.baseline) ||
      !run.observations?.some(v => v.phase && v.value !== undefined)) return;
  if (test.sources?.some(id => !sourceHash(id)) ||
      Object.entries(run.sourceHashes ?? {}).some(([id, hash]) => !hash || sourceHash(id) !== hash)) return;
  const expected = test.expected;
  const predicted = expected !== undefined && (expected === null || typeof expected !== 'object' ||
    Array.isArray(expected) || Object.keys(expected).length > 0);
  const compared = [...(test.changed ?? []), ...(test.unchanged ?? [])].some(path => path.trim().length > 0);
  if ((!predicted && !compared) || (compared && result.baseline === undefined)) return;
  return run;
}

export interface ReviewProgress {
  phase: string;
  total: number;
  read: number;
  stale?: number;
  interpreted?: number;
  implemented?: number;
  declared?: number;
  executed?: number;
  engineVerified?: number;
  baselines?: Partial<Record<BehaviorBaseline, number>>;
  subjective?: number;
  /** Legacy count. New snapshots derive this only from engineVerified. */
  verified?: number;
  uncovered?: number;
  cursor?: string;
  detail?: string;
  /** Readiness of a playable pack is reported separately by the job. */
  status?: 'pending' | 'running' | 'paused' | 'complete' | 'failed' | 'cancelled';
}
export interface ReviewLedger {
  /** Source id -> version and ranges already read in that version. */
  coverage: Record<string, { hash: string; ranges: [number, number][]; complete: boolean; stale?: boolean }>;
  annotations: ReviewAnnotation[];
  cases: BehaviorCase[];
  questions: string[];
  conflicts: string[];
  progress: ReviewProgress;
  updatedAt?: number;
  subjective?: SubjectiveFeedback[];
}

// -- The service owns the lineage. Each attempt keeps its evidence after the workshop moves on. --

export type CompileStage = 'compile' | 'repair' | 'review' | 'diff' | 'resume' | 'recompile' | 'verify' | 'publish' | 'install';
export type HandoffState = 'queued' | 'dispatched' | 'claimed' | 'reviewing' | 'submitted' | 'recompiling'
  | 'verified' | 'published' | 'waiting_writer' | 'paused' | 'failed' | 'cancelled';
export interface CompileAssignee {
  kind: 'writer' | 'courier' | 'manual' | 'service';
  conversation?: string;
  model?: string;
  claimedAt?: number;
}
export interface CompileEvidence {
  technical: { ready: boolean; installed: boolean; pending: number; problems?: EvolutionIssue[] };
  engineVerified: { cases: string[]; runs: string[]; baselines?: Partial<Record<BehaviorBaseline, number>> };
  subjective: SubjectiveFeedback[];
}
type Immutable<T> = T extends object ? { readonly [K in keyof T]: Immutable<T[K]> } : T;
export interface ReviewSnapshot {
  readonly pack: Readonly<PackRef>;
  readonly inputFingerprint: string;
  readonly workshopRevision: string;
  readonly progress: Immutable<ReviewProgress>;
  readonly evidence: Immutable<CompileEvidence>;
  readonly at: number;
  /** Immutable evidence location, never the mutable workshop ledger. */
  readonly file?: string;
  readonly hash?: string;
  readonly preserved?: readonly string[];
  readonly enhancements?: readonly string[];
  readonly unresolved?: readonly string[];
}

/** Capture once at publication. Detach even nested arrays from the working ledger. */
export function captureReviewSnapshot(value: ReviewSnapshot): ReviewSnapshot {
  const copy = structuredClone(value);
  const pending: object[] = [copy];
  while (pending.length) {
    const item = pending.pop()!;
    if (Object.isFrozen(item)) continue;
    Object.freeze(item);
    for (const child of Object.values(item)) if (child && typeof child === 'object') pending.push(child);
  }
  return copy;
}
export interface CompileLineage {
  rootJobId: string;
  parentJobId?: string;
  successorJobId?: string;
  attemptId: string;
  inputFingerprint: string;
  workshopDir: string;
  workshopRevision: string;
  stage: CompileStage;
  handoffState: HandoffState;
  playablePack?: PackRef;
  recommendedPack?: PackRef;
  assignee?: CompileAssignee;
  waitReason?: string;
  readonly reviewSnapshot?: ReviewSnapshot;
  evidence?: CompileEvidence;
  usage?: UsageLedger[];
}
/** Legacy job rows and standalone CLI replies need not have a service identity. */
export interface CompileHandoff extends Partial<CompileLineage> {
  inputs: string[];
  overlay: string;
  dir: string;
  review?: string;
  cursor?: string;
  pack?: PackRef;
}

export type LiveEvolutionSetting = 'inherit' | 'on' | 'off';
export interface LiveEvolutionPolicy {
  global: boolean;
  story: LiveEvolutionSetting;
  effective: boolean;
  source: 'global' | 'story';
}
/** Resolve persisted values, including older saves that have no preference. */
export function resolveLiveEvolution(global?: unknown, story?: unknown): LiveEvolutionPolicy {
  const enabled = global === true;
  if (story === 'on' || story === 'off') return { global: enabled, story, effective: story === 'on', source: 'story' };
  return { global: enabled, story: 'inherit', effective: enabled, source: 'global' };
}

// -- A mechanism before and after compilation --------------------------------------------------

/** name is the original callable identifier including Unicode. Never recover it from file. */
export interface FunctionManifest { name: string; file: string; sha?: string; parameters?: Json; result?: Json; sources?: string[] }
export interface ViewManifest {
  id: string;
  title: string;
  mechanismId?: string;
  memberId?: string;
  revisionId?: string;
  /** Bindings for a native view and/or the card page that renders it. */
  paths?: string[];
  actions?: string[];
  html?: string;
  file?: string;
  data?: Json;
  needs?: string[];
}
export interface StateMapping {
  /** Alias in the mechanism -> canonical card field. Path segments are literal. */
  from: string[];
  to: string[];
  system?: string;
  scope?: string;
  fromSystem?: string;
  fromScope?: string;
  toSystem?: string;
  toScope?: string;
  mode?: 'alias' | 'copy' | 'move';
  source?: string;
}
export interface ReadWriteDeps {
  reads: string[];
  writes: string[];
  /** Fingerprints at dispatch, keyed by the fully qualified dependency. */
  versions?: Record<string, string>;
}
export interface ActionDefinition {
  id: string; title: string; description?: string;
  memberId?: string;
  params?: Record<string, string>; parameters?: Json; result?: Json;
  requires?: { test: string; message: string }[]; set?: Record<string, string>;
}
export interface RuleDefinition {
  id?: string; title: string; kind: RuleRecord['kind']; phase?: Phase;
  memberId?: string;
  when?: string; set?: Record<string, string>; message?: string;
}
export interface ScriptDefinition { id: string; memberId?: string; title?: string; code: string; phases?: Phase[]; events?: string[]; buttons?: string[]; schema?: boolean }
export interface MechanismDefinition {
  id: string;
  title?: string;
  description?: string;
  sources?: string[];
  dependsOn?: string[];
  initial?: Record<string, Json>;
  stores?: StateStores;
  fields?: FieldRule[];
  mappings?: StateMapping[];
  actions?: ActionDefinition[];
  rules?: RuleDefinition[];
  functions?: Record<string, string>;
  scripts?: ScriptDefinition[];
  tasks?: TaskRecord[];
  views?: ViewManifest[];
  cases?: BehaviorCase[];
  schedules?: ScheduleInput[];
  beliefs?: BeliefInput[];
  bindings?: Record<string, string>;
  capabilities?: CapabilityEntry[];
  /** Ordered transformation of existing state when a revision is first applied. */
  migrate?: StateOp[];
}
export interface CardMechanism extends Omit<MechanismDefinition, 'scripts' | 'actions' | 'rules' | 'functions' | 'title'> {
  title: string;
  actions: ActionRecord[];
  rules: RuleRecord[];
  programs: (ProgramRecord & { code: string })[];
  functions: Record<string, string>;
  deps?: ReadWriteDeps;
  version?: string;
}
export type CapabilityKind = 'mechanism' | 'action' | 'function' | 'program' | 'rule' | 'task' | 'schedule'
  | 'belief' | 'view' | 'field' | 'mapping' | 'binding' | 'initial' | 'source';
/** The callable id is resolved in the effective pack. No script bodies or private source text. */
export interface CapabilityEntry {
  kind: CapabilityKind;
  id: string;
  title?: string;
  description?: string;
  mechanismId?: string;
  revisionId?: string;
  address?: StateAddress;
  openings?: string[];
  scenes?: string[];
  triggers?: string[];
  conditions?: string[];
  objects?: string[];
  relations?: string[];
  effects?: string[];
  perspectives?: string[];
  parameters?: Json;
  result?: Json;
  invoke?: { via: string; target: string };
  destinations?: string[];
  sourceIds?: string[];
}
export interface CapabilityIndex {
  mechanisms: string[];
  actions: string[];
  functions: FunctionManifest[];
  views: string[];
  tasks: string[];
  entries?: CapabilityEntry[];
  sourceCount?: number;
  /** Full id list from earlier v2 manifests. Never copy this field into the turn packet. */
  sources?: string[];
  bindings?: Record<string, string>;
}
/** A local catalog can be lazy. Checks against the current task/branch precede search and paging. */
export interface CapabilityCatalog {
  effective: EffectivePackMeta;
  index: CapabilityIndex;
  sources: Iterable<SourceRef>;
  dependencies?: DependencyGraph;
}
export interface CapabilityQuery {
  story?: string;
  turnToken?: string;
  head?: number;
  task?: number;
  stamp?: string;
  perspective?: string;
  opening?: string;
  scene?: string;
  trigger?: string;
  query?: string;
  object?: string;
  relation?: string;
  effect?: string;
  kinds?: CapabilityKind[];
  ids?: string[];
  sourceIds?: string[];
  offset?: number;
  limit?: number;
  range?: { id: string; start: number; end?: number };
}
/** Only material visible at the bound perspective and time can enter this projection. */
export interface CapabilityAnswer {
  effective: EffectivePackMeta;
  perspective: string;
  opening?: string;
  entries: CapabilityEntry[];
  sources?: (Pick<SourceRef, 'id' | 'kind' | 'title' | 'hash'> & {
    start?: number; end?: number; total?: number; text?: string;
  })[];
  total: number;
  offset: number;
  next?: number;
}

export interface IncrementalContext {
  basePackVersion?: string;
  schema?: FieldRule[];
  mappings?: StateMapping[];
  actions?: Pick<ActionRecord, 'id' | 'title'>[];
  programs?: Pick<ProgramRecord, 'id'>[];
  rules?: RuleRecord[];
  views?: ViewManifest[];
  tasks?: TaskRecord[];
  stores?: StateStores;
  functions?: Record<string, string>;
  mechanisms?: CardMechanism[];
  state?: Record<string, Json>;
  sources?: SourceRef[];
  signal?: AbortSignal;
  onProgress?: (progress: TaskProgress) => void;
}
export type IncrementalCompiler = (definition: MechanismDefinition, context?: IncrementalContext) => Promise<CardMechanism>;

// -- In-turn compilation and journal ------------------------------------------------------------

export interface EvolveInput {
  turnToken: string;
  opId?: string;
  parentRevision?: string;
  sources?: string[];
  definition?: MechanismDefinition;
  file?: string;
  part?: { id: string; index: number; data: string; total?: number; final?: boolean };
  dryRun?: boolean;
  cases?: BehaviorCase[];
}
export interface EvolutionChange { path: string[]; system?: string; scope?: string; before?: Json; after?: Json }
export interface DryRunReport {
  ok: boolean;
  changes: EvolutionChange[];
  errors: EvolutionIssue[];
  cases?: BehaviorCase[];
  deps?: ReadWriteDeps;
  /** Ordered side-effect intents recorded without dispatch. */
  effects?: Json[];
  fired?: string[];
  completed?: string[];
  resume?: string;
  cancelled?: boolean;
}
export interface EvolveResult {
  ok: boolean;
  liveEvolution?: LiveEvolutionPolicy;
  usage?: UsageLedger[];
  revisionId?: string;
  mechanismId?: string;
  opId?: string;
  actions?: Pick<ActionRecord, 'id' | 'title' | 'description' | 'parameters' | 'result'>[];
  views?: ViewManifest[];
  fields?: FieldRule[];
  report?: DryRunReport;
  errors?: EvolutionIssue[];
  effective?: EffectivePackMeta;
  received?: number;
  resume?: string;
}
export interface MechanismRevision {
  id: string;
  mechanismId: string;
  parentRevision?: string | null;
  storyId: string;
  baseTurn: number;
  basePackId?: string;
  basePackVersion: string;
  sources: string[];
  deps: ReadWriteDeps;
  input: MechanismDefinition;
  artifact: CardMechanism;
  mappings: StateMapping[];
  report: DryRunReport;
  status?: string;
  createdAt: number;
}
export interface RevisionActivation {
  storyId: string;
  bornTurn: number;
  seq: number;
  revisionId: string;
  basePackId?: string;
  basePackVersion: string;
}
export interface TurnOpRecord {
  turnToken: string;
  opId: string;
  kind: string;
  pack?: PackRef;
  trigger?: string;
  mechanismId?: string;
  storyId: string;
  baseTurn: number;
  bornTurn?: number | null;
  seq: number;
  deps: ReadWriteDeps;
  input: Json;
  at: number;
  random: number[];
  changes: EvolutionChange[];
  receipt: Json;
  status?: string;
}
export interface EffectivePackMeta {
  packId: string;
  basePackVersion: string;
  /** Revision ids in application order, including those in the current draft. */
  revisions: string[];
  stamp: string;
  viewStamp?: string;
  draft?: string[];
  reviewVersion?: string;
}
export interface PackMigration {
  from: PackRef;
  to: PackRef;
  baseTurn: number;
  successorTurn?: number;
  applied?: string[];
  retained?: string[];
  conflicts: EvolutionIssue[];
  resume?: string;
}
export interface TaskProgress {
  phase: string;
  detail?: string;
  completed?: number;
  total?: number;
  elapsedMs?: number;
  steps?: number;
  reason?: string;
  checkpoint?: Json;
}
export interface BackgroundTaskRecord {
  id: number;
  storyId: string;
  baseTurn: number;
  targetBranch: number;
  revisionId?: string;
  deps: ReadWriteDeps;
  phase: string;
  perspective?: string;
  due?: number;
  snapshotId?: string;
  effective?: EffectivePackMeta;
  invocation?: { program: string; callSite: string; instance: string; answers: Json[] };
  resultSchema?: Json;
  supersededBy?: number;
  progress?: TaskProgress;
  status: string;
  cancelled: boolean;
  result?: Json;
  error?: string;
  updatedAt?: number;
}

// -- Branch-local world state, epistemic state and research provenance --------------------------

export interface ScheduleInput {
  key: string;
  due: number;
  event?: string;
  action?: string;
  params?: Json;
  when?: LogicNode;
  perspective?: string;
  revisionId?: string;
  deps?: ReadWriteDeps;
  payload?: Json;
}
export interface WorldSchedule extends ScheduleInput { id: number; bornTurn: number; status: string; createdAt?: number }
export type BeliefKind = 'fact' | 'hearsay' | 'inference' | 'false_belief';
export interface BeliefInput {
  character: string;
  kind: BeliefKind;
  text: string;
  source?: string;
  learnedAt?: number;
  via?: string[];
  memId?: number;
  supersedes?: number;
}
export interface CharacterBelief extends BeliefInput { id: number; bornTurn: number; createdAt?: number }
export type ResearchKind = 'public' | 'adaptation' | 'session';
export interface ResearchProvenance {
  kind: ResearchKind;
  version?: string;
  checkedAt?: number;
  conflicts?: string[];
  storyId?: string;
  bornTurn?: number;
}

// -- Optional external recall. Public configuration contains no credentials. --------------------

export type MemoryProviderKind = 'embedding' | 'rerank';
export interface MemoryProvider {
  enabled: boolean;
  endpoint: string;
  model: string;
  version?: string;
  keyEnv?: string;
  configured?: boolean;
  error?: string;
}
export type MemoryProviderConfig = Partial<Record<MemoryProviderKind, MemoryProvider>>;
export interface ProviderTestResult { ok: boolean; kind: MemoryProviderKind; ms: number; message: string; usage?: UsageLedger }
export type UsageCategory = 'first_compile' | 'normal_turn' | 'live_evolution' | 'external_memory';
export interface UsageLedger {
  service: MemoryProviderKind | 'writer' | 'task';
  /** Missing for historical records whose purpose cannot be determined. */
  category?: UsageCategory;
  reusable?: boolean;
  merged?: boolean;
  local?: boolean;
  rootJobId?: string;
  attemptId?: string;
  revisionId?: string;
  opId?: string;
  bytes?: number;
  model: string;
  storyId?: string;
  turn?: number;
  requestId?: string;
  at: number;
  ms: number;
  estimatedTokens?: number;
  /** Only counts returned by the service. Missing is different from zero. */
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  /** Amount and currency are taken together from actual billing data. */
  cost?: number;
  currency?: string;
  ok: boolean;
  error?: string;
}
export interface RecallDiagnostics {
  mode: string;
  head?: number;
  perspective?: string;
  trace: { channel: string; ids: number[]; scores?: number[] }[];
  fused?: number[];
  reranked?: number[];
  selected?: number[];
  deduplicated?: number[];
  delivered?: number[];
  investigated?: number[];
  corrected?: number[];
  external?: { kind: MemoryProviderKind; model: string; ids: number[]; cached?: number; error?: string }[];
  usage?: UsageLedger[];
  estimatedTokens?: number;
  ms?: number;
  errors?: string[];
}
