/** Messages between the engine/compiler and the isolated program runner. Everything is plain JSON. */
import type { Json } from '../shared/logic';
import type { StateMapping, StateStores } from '../shared/pack';
import type { Phase } from '../shared/host-events';
import type { StateOp } from '../shared/state-ops';

export interface SandboxModule {
  id: string;
  /** Script body. May use module syntax; the runner rewrites imports before evaluation. */
  code: string;
  name?: string;
  buttons?: string[];
  perspective?: string;
  /** Omitted on legacy requests. Top-level effects belong to these stages. */
  phases?: Phase[];
  /** Register listeners and validators without replaying top-level side effects. */
  registrationOnly?: boolean;
}

export interface SandboxMessage {
  role: 'user' | 'assistant' | 'system';
  name: string;
  text: string;
  swipes?: string[];
  swipe?: number;
  hidden?: boolean;
  data?: Record<string, Json>;
}

export interface SandboxLoreEntry {
  uid: number;
  name: string;
  content: string;
  enabled: boolean;
  constant: boolean;
  keys: string[];
  keys2?: string[];
  logic?: string;
  position?: string;
  depth?: number;
  role?: string;
  order?: number;
  probability?: number;
}

/** The legacy state slot projects exactly one tree. The other stores stay independent. */
export function primaryStore(state: { system: string; framework: boolean }) {
  if (state.framework) return { system: 'mvu', scope: 'state' };
  return ['native', 'script', 'none'].includes(state.system)
    ? { system: 'native', scope: 'chat' } : { system: state.system, scope: 'state' };
}

export interface SandboxWorld {
  /** True when the card keeps its state under a framework root rather than plain chat variables. */
  framework: boolean;
  stores?: StateStores;
  mappings?: StateMapping[];
  /** Address projected onto state in a multi-store world. */
  primary?: { system: string; scope: string };
  state: Record<string, Json>;
  vars: {
    chat: Record<string, Json>;
    global: Record<string, Json>;
    character: Record<string, Json>;
    script: Record<string, Record<string, Json>>;
    storage: Record<string, string>;
  };
  chat: SandboxMessage[];
  user: string;
  char: string;
  cardName: string;
  chatId: string;
  card: Record<string, Json>;
  book: { name: string; entries: SandboxLoreEntry[] } | null;
  now: number;
  seed: number;
  /** Answers to earlier generation requests, keyed by request key. */
  answers: Record<string, string>;
  /** Entries the finished turn was written with; absent when no turn has been served yet. */
  served?: number[];
}

export type SandboxEvent =
  /** A new story opens: initial variables are in place, listeners may adjust them. */
  | { kind: 'open' }
  /** Fires host events in order. `$context` arguments are replaced by live objects inside the sandbox. */
  | { kind: 'emit'; name: string; args: Json[] }
  /** Template-context preparation; symbols the listeners add are returned. */
  | { kind: 'symbols'; context: Record<string, Json> }
  /** Prompt assembly hooks; anything listeners add to the message list is returned as notes. */
  | { kind: 'prompt'; messages: { role: string; content: string }[] }
  /** Lore loading hooks: listeners may switch or rewrite entries for this turn only. */
  | { kind: 'lore' }
  /** Applies agent-submitted changes with every registered guard and schema. */
  | { kind: 'commit'; ops: (StateOp & { system?: string; scope?: string })[]; message: string }
  | { kind: 'button'; name: string; scriptId?: string }
  /** Reads schema facts from registered validators. */
  | { kind: 'schema'; samples: Record<string, Json>[] };

/** Host-only options. Neither the signal nor callbacks enter the card realm. */
export interface SandboxOptions {
  signal?: AbortSignal;
  onProgress?: (event: SandboxProgress) => void;
}

export interface SandboxProgress {
  type: 'progress' | 'heartbeat' | 'stall_diagnostic';
  phase: string;
  moduleId: string;
  moduleName: string;
  lastEvent: string;
  steps: number;
  elapsedMs: number;
  reason?: string;
}

export interface SandboxCheckpoint {
  /** Completed prefixes. Replay from the original seeded world to rebuild closures. */
  modules: number;
  events: number;
  steps: number;
  state: SandboxWorld['state'];
  vars: SandboxWorld['vars'];
  stores?: StateStores;
}

export interface SandboxTraceEntry {
  kind: 'read' | 'write' | 'register' | 'emit' | 'button' | 'lore' | 'effect';
  moduleId: string;
  event: string;
  system?: string;
  scope: string;
  path: string[];
  name?: string;
}

export interface SandboxRequest extends SandboxOptions {
  modules: SandboxModule[];
  phase?: Phase | 'register';
  world: SandboxWorld;
  events: SandboxEvent[];
  /** Extra library source evaluated before the modules (compiler-only checks). */
  boot?: string[];
  allowEval?: boolean;
  /** @deprecated Ignored, including when loaded from old jobs. */
  budgetMs?: number;
  /** Record predicted changes and effects on a private copy. */
  dryRun?: boolean;
  /** Collect observations. This does not provide browser APIs. */
  trace?: boolean;
  /** @deprecated Page dependencies require browser execution. */
  silentPage?: boolean;
}

export interface SandboxNote {
  id: string;
  role: string;
  content: string;
  depth: number;
  /** Text takes part in lore keyword matching. */
  scan: boolean;
  /** Only used for matching; never shown to the agent. */
  scanOnly: boolean;
}

export interface SandboxGeneration {
  moduleId?: string;
  callSite?: string;
  instance?: string;
  perspective?: string;
  key: string;
  prompts: { role: string; content: string }[];
  schema: Json | null;
}

export interface SchemaFacts {
  registered: boolean;
  jsonSchema: Json | null;
  /** Result of parsing an empty tree: every default the schema can supply. */
  defaults: Record<string, Json> | null;
  /** Numeric leaves whose transform clamps, by path. */
  ranges: { path: string[]; min: number | null; max: number | null; integer: boolean }[];
  /** False when parsing changes values in ways a plain JSON schema cannot describe. */
  structural: boolean;
  samples: { ok: boolean; value: Record<string, Json> | null; issues: string[]; wrong?: string[] }[];
}

export interface SandboxResult {
  ok: boolean;
  cancelled?: boolean;
  progress?: SandboxProgress;
  diagnostics?: SandboxProgress[];
  checkpoint?: SandboxCheckpoint;
  trace?: SandboxTraceEntry[];
  dryRun?: boolean;
  error: string | null;
  state: Record<string, Json>;
  vars: SandboxWorld['vars'];
  stores?: StateStores;
  symbols: Record<string, Json>;
  symbolFunctions: string[];
  notes: SandboxNote[];
  notices: { level: string; text: string }[];
  lore: { uid: number; patch: Record<string, Json> }[];
  /** Entry changes that apply to the current turn only. */
  turnLore: { uid: number; patch: Record<string, Json> }[];
  loreAdded: SandboxLoreEntry[];
  generations: SandboxGeneration[];
  messages: { role: string; text: string }[];
  editedMessages: { index: number; text: string }[];
  slash: string[];
  rejected: { op: StateOp; reason: string }[];
  accepted: number;
  schema: SchemaFacts | null;
  /** Host interfaces the scripts reached for that an agent runtime does not provide. */
  missing: string[];
  touchesPage: boolean;
  pageDependencies?: { moduleId: string; event: string; name: string }[];
  network: string[];
  listeners: string[];
  macros: string[];
  errors: { where: string; message: string; moduleId?: string; event?: string; category?: string }[];
  log: string[];
  elapsedMs: number;
}
