/** On-disk shape of a compiled card pack. Compiler, gate, engine and UI all read these types. */
import type { Json, LogicNode, LogicTemplate } from './logic';
import type { Phase } from './host-events';
import type { CapabilityIndex, StateMapping } from './evolution';
import type { PromptBlock } from './prompts';
export type * from './evolution';

export const PACK_SPEC = 'paradise-pack/v2';

/** `script`: variables of the card's own making, kept by its scripts and read from its own blocks. */
export type VariableSystem = 'mvu' | 'xiaobaix' | 'native' | 'script' | 'none';
export const SYSTEM_LABEL: Record<VariableSystem, string> = { mvu: '变量框架', xiaobaix: '小白X', native: '原生变量', script: '自定义变量', none: '无变量' };

export interface PackManifest {
  spec: typeof PACK_SPEC;
  id: string;
  version: string;
  /** Present on split-version packs. version binds gameplay, reviewVersion binds the review files. */
  reviewVersion?: string;
  title: string;
  creator: string;
  /** Player-facing blurb with host installation steps removed. */
  description: string;
  /** Attribution and licence text carried over unchanged. */
  credits: string;
  tags: string[];
  cast: { user: string; char: string };
  source: { format: string; hash: string; cardVersion: string; files: string[] };
  builtWith: string;
  builtAt: string;
  state: { system: VariableSystem; framework: boolean; /** Blocks in the reply that the card's rule modules read. */ blocks: string[] };
  avatar: string | null;
  accent: string | null;
  counts: Record<'lore' | 'constant' | 'conditional' | 'templates' | 'regexes' | 'scripts' | 'programs' | 'openings' | 'media', number>;
  capabilities: string[];
  /** Optional on older v2 packs. The actual resources live under PACK_FILES. */
  capabilityIndex?: CapabilityIndex;
  csp: PackCsp;
}

export interface PackCsp {
  resourceDomains: string[];
  connectDomains: string[];
  frameDomains: string[];
  baseUriDomains: string[];
}

export type LoreKind = 'world' | 'state-guide' | 'format' | 'director';

export interface LoreRecord {
  id: string;
  uid: number;
  book: string;
  title: string;
  kind: LoreKind;
  enabled: boolean;
  constant: boolean;
  keys: string[];
  keys2: string[];
  logic: 'and_any' | 'and_all' | 'not_all' | 'not_any';
  slot: string;
  depth: number;
  role: 'system' | 'user' | 'assistant';
  order: number;
  probability: number;
  group: string[];
  groupWeight: number;
  groupOverride: boolean;
  sticky: number;
  cooldown: number;
  delay: number;
  scanDepth: number | null;
  caseSensitive: boolean | null;
  wholeWords: boolean | null;
  excludeRecursion: boolean;
  preventRecursion: boolean;
  delayUntilRecursion: number;
  /** All conditions must hold for the entry to exist this turn. */
  when: LogicNode[];
  flags: string[];
  /** Name of the insertion slot for entries that wait to be pulled in by name. */
  outlet: string;
  /** Plain text, or the literal parts of a template (used for search only). */
  text: string;
  body: LogicTemplate | null;
  /** Names of derived symbols the entry needs before it can be evaluated. */
  derived: string[];
  /** Set when a switched-off entry could not be compiled; it cannot be switched on until that is settled. */
  locked?: string;
}

/** Character definition, writing guidance and other always-present text. */
export interface SectionRecord {
  id: string;
  title: string;
  role: 'persona' | 'scenario' | 'style' | 'contract' | 'examples' | 'depth';
  depth: number;
  text: string;
  body: LogicTemplate | null;
  derived: string[];
  preset?: PromptBlock;
}

/** Work a card used to hand to a second model run; here an agent or a delegated agent does it. */
export interface TaskRecord {
  id: string;
  mechanismId?: string;
  memberId?: string;
  action?: string;
  title: string;
  program: string;
  phases: Phase[];
  note: string;
  perspective?: string;
  parameters?: Json;
  result?: Json;
}

export interface OpeningRecord {
  id: string;
  title: string;
  /** Original message text for the card's own front end, protocol blocks included. */
  raw: string;
  /** The same text when it carries logic; rendered when a session opens, then read like `raw`. */
  body: LogicTemplate | null;
  /** Clean prose for the built-in stage and memory; empty when the greeting is only a front-end mount point. */
  prose: string;
  /** Full replacement tree, then ops, exactly as the greeting declares them. */
  init: Record<string, Json> | null;
  stores?: StateStores;
  storeMode?: 'replace' | 'merge';
  ops: Json[];
  /** Pre-ops declared by a XiaobaiX / script bundle for dynamic template openings before template-rendered ops run. */
  bundleOps?: Json[];
  /** Greeting only mounts a panel; play starts when that panel submits. */
  panel: boolean;
  /** What the greeting's leading tag says about it: place, date, role, synopsis. */
  facts?: { name: string; value: string }[];
}

export interface FieldRule {
  /** Pattern path; `*` matches one level. */
  path: string[];
  system?: string;
  scope?: string;
  type: 'number' | 'integer' | 'string' | 'boolean' | 'array' | 'object' | 'any';
  min?: number | null;
  max?: number | null;
  step?: number | null;
  values?: Json[];
  readonly?: boolean;
  nullable?: boolean;
  note?: string;
  /** Where the rule comes from; `inferred` rules only guard the value type. */
  origin: 'schema' | 'guide' | 'meta' | 'directive' | 'inferred';
}

/** Inner objects are ordinary trees, including arrays. Scope keys may identify individual actors/messages. */
export type StateStores = Record<string, Record<string, Record<string, Json>>>;
export interface StateAddress { system: string; scope: string; path: string[] }

/** For dependency keys and operation deduplication. Dots and slashes are data, never separators. */
export function stateAddressKey({ system, scope, path }: StateAddress): string {
  return JSON.stringify([system, scope, path]);
}

export interface StateFile {
  system: VariableSystem;
  framework: boolean;
  /** Authoritative trees where declared. Old packs use initial/locals/globals without migration. */
  stores?: StateStores;
  mappings?: StateMapping[];
  /** Merged initial tree; names still hold `{{user}}` placeholders. */
  initial: Record<string, Json>;
  /** Card-level variables outside the framework tree. */
  locals: Record<string, Json>;
  globals: Record<string, Json>;
  /** `[值,"说明"]` pairs flattened to `path → 说明`. */
  notes: Record<string, string>;
  /** Trees written as templates; rendered and parsed when a session opens. */
  templates: { source: string; body: LogicTemplate }[];
}

export interface SchemaFile {
  jsonSchema: Json | null;
  fields: FieldRule[];
  /** Paths a new key may be added under. */
  open: string[];
  strict: boolean;
}

export interface RuleRecord {
  id: string;
  mechanismId?: string;
  memberId?: string;
  title: string;
  kind: 'derive' | 'correct' | 'trigger' | 'constraint';
  /** Phase in which the engine evaluates the rule. */
  phase: Phase;
  when: LogicNode | null;
  /** `path ← value` assignments for derive/correct/trigger. */
  effects: { path: string[]; value: LogicNode }[];
  message?: string;
}

export interface ActionRecord {
  id: string;
  memberId?: string;
  revisionId?: string;
  title: string;
  description: string;
  parameters: Json;
  result?: Json;
  mechanismId?: string;
  requires: { test: LogicNode; message: string }[];
  effects: { path: string[]; value: LogicNode }[];
}

export interface ProgramRecord {
  id: string;
  mechanismId?: string;
  memberId?: string;
  title: string;
  file: string;
  phases: Phase[];
  /** Provides the state validator (runs with every phase that touches state). */
  schema: boolean;
  events: string[];
  buttons: string[];
  /** Values the program computes for templates. */
  provides: string[];
  uses: string[];
  silentPage: boolean;
  source: { script: string; bytes: number; sha: string };
  bytes: number;
  verified: { runs: number; equal: boolean; sliced: boolean };
}

export interface RegexRecord {
  id: string;
  title: string;
  /** `/pattern/flags` exactly as authored, or a plain pattern. */
  find: string;
  replace: string;
  /** Long replacements live in their own file. */
  file: string | null;
  trim: string[];
  placement: number[];
  enabled: boolean;
  scope: 'display' | 'prompt' | 'both' | 'store';
  minDepth: number | null;
  maxDepth: number | null;
  substitute: number;
  kind: 'panel' | 'markup' | 'hide' | 'rewrite';
  /** Card data bundles the replacement loads. */
  needs: string[];
}

export type ViewRole = 'opening' | 'hud' | 'message' | 'page';

export interface ViewRecord {
  id: string;
  role: ViewRole;
  title: string;
  /** Text token whose presence mounts the panel, when it is a fixed string. */
  token: string | null;
  regex: string | null;
  needs: string[];
}

export interface UiFile {
  views: ViewRecord[];
  scripts: { id: string; title: string; file: string; enabled: boolean; buttons: { name: string; visible: boolean }[]; data: Record<string, Json>; needs: string[]; /** Its rules already ran in the engine; page-side writes during turn events are echoes. */ native: boolean; nativeButtons?: string[]; pageOnlyCode?: boolean }[];
  /** Card extension data, stored gzip-compressed, loaded only when a view needs it. */
  bundles: { key: string; file: string; bytes: number }[];
  libraries: string[];
  media: { url: string; kind: 'image' | 'audio' | 'video' | 'font' | 'data' | 'script' | 'style' | 'frame' | 'other'; uses: number }[];
  assets: { name: string; kind: string; file: string; mime: string }[];
}

export type LedgerStatus = 'reused' | 'compiled' | 'kept-disabled' | 'superseded' | 'merged' | 'pending';

export interface LedgerRecord {
  id: string;
  kind: 'lore' | 'regex' | 'script' | 'opening' | 'field' | 'extension' | 'prompt' | 'task' | 'asset' | 'fragment';
  title: string;
  status: LedgerStatus;
  target: string | null;
  reason: string;
  before: number;
  after: number;
}

export interface PendingItem {
  id: string;
  /** Machine-readable cause; the overlay field that settles it is in `resolve`. */
  code: string;
  source: { kind: LedgerRecord['kind']; id: string; title: string; line: number; column: number };
  message: string;
  snippet: string;
  symbol: string | null;
  reads: string[];
  consumers: number;
  hint: string;
  resolve: string;
}

export interface IntegrityFile {
  algorithm: 'sha256';
  files: Record<string, string>;
}

export interface VerifyFile {
  ok: boolean;
  checks: { name: string; ok: boolean; detail: string }[];
}

export const PACK_FILES = {
  sources: 'review/sources.json', dependencies: 'review/dependencies.json', review: 'review/ledger.json',
  traces: 'review/traces.jsonl', probes: 'review/probes.json', evidence: 'review/evidence.json', reference: 'review/reference.json',
  functions: 'rules/functions.json', mechanisms: 'rules/mechanisms.json', templateContext: 'rules/template-context.json', views: 'ui/views.json',
  manifest: 'pack.json', sections: 'core/sections.json', openings: 'openings/index.json', lore: 'lore/index.jsonl',
  state: 'state/init.json', schema: 'state/schema.json', rules: 'rules/rules.json', actions: 'rules/actions.json', programs: 'rules/programs.json', tasks: 'rules/tasks.json', agent: 'rules/agent.json', layout: 'rules/layout.json', look: 'ui/look.json',
  regexes: 'ui/regexes.json', ui: 'ui/ui.json', card: 'ui/card.json', worldbook: 'ui/worldbook.json.gz', ledger: 'ledger.jsonl', pending: 'pending.json', integrity: 'integrity.json', verify: 'verify.json', report: 'REPORT.md',
} as const;
