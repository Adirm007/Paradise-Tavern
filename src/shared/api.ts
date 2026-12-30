/** Everything the panel can ask the server for. One app-only tool carries all of it; both sides share these types. */
import type { MemoryInput, MemoryItem } from '../core/memory';
import type { AssetRecord } from '../core/library';
import type { PackSummary } from '../core/packs';
import type { Block, Gloss } from '../core/prose';
import type { ScriptStore } from '../core/programs';
import type { SessionSummary } from '../core/engine';
import type { Actor, Change, Rejection } from '../core/state';
import type { CheckRecord, Choice, Director, Scene } from '../core/story';
import type { ArtFound, ArtRow, ArtView } from '../core/art';
import type { Gift, GiftKind, GivenBack } from '../core/exchange';
import type { DigestSizes, DigestView, DigestWay } from '../core/digest';
import type { ImportReport } from '../core/importer';
import type { TidyLot, TidyMark, TidyWishes } from '../core/tidy';
import type { Abilities, AffordanceRecord } from './abilities';
import type { ModelCatalog } from './courier';
import type { Art, ArtAsk, ArtUse, Sight } from './art';
import type {
  BackgroundTaskRecord, CapabilityAnswer, CapabilityQuery, CharacterBelief, CompileHandoff, CompileLineage,
  CompileStage, DryRunReport, EffectivePackMeta, EvolutionChange, EvolutionIssue, LiveEvolutionPolicy, LiveEvolutionSetting,
  MemoryProviderConfig, MemoryProviderKind, ProviderTestResult, RecallDiagnostics, ResearchProvenance,
  PackMigration, PackRef, ReviewProgress, ReviewSnapshot, UsageLedger, ViewManifest, WorldSchedule,
} from './evolution';
export type * from './evolution';
import type { Json } from './logic';
import type { CardLook, FieldHint } from './looks';
import type { AideView, ModView, ModWish, StoryModView } from './mods';
import type { Persona } from './persona';
import type { PromptPreset } from './prompts';
import type { LedgerRecord, PackCsp, PackManifest, PendingItem, RegexRecord, StateStores, UiFile, ViewRecord } from './pack';

export const APP_TOOL = 'rp_app';
/** Largest single answer; anything bigger is fetched in numbered parts. */
export const PART_BYTES = 640_000;

export type Tree = Record<string, Json>;

export interface TurnView {
  pack?: PackRef;
  effective?: EffectivePackMeta;
  revisions?: RevisionView[];
  diagnostics?: RecallDiagnostics;
  id: number; depth: number; parent: number; swipe: number; siblings: number[]; action: string; director: Director | null; blocks: Block[]; choices: Choice[]; scene: Scene; changes: Change[]; checks: CheckRecord[]; asides: { name: string; text: string }[];
  render: { title: string; where: 'before' | 'after'; text: string }[]; files: Gift[]; event: string; notices: string[]; rejected: Rejection[]; edits: { by: string; at: number; changes: Change[] }[]; panel: boolean; opening: string; label: string; imported: string; recalled: number[]; at: number;
  /** Who acted here, when that is not who the player is now. */
  by?: { name: string; who: string };
}
export interface StagedView { files: Gift[]; token: string; status: 'staged' | 'begun'; action: string; at: number; turnNo: number; base: number; swipe: boolean; pages: number; read: number }
export interface TaskView extends Partial<BackgroundTaskRecord> { id: number; title: string; note: string }
/** Panel summaries deliberately omit code, raw operation inputs and credentials. */
export interface RevisionView {
  id: string; mechanismId: string; title?: string; parentRevision?: string | null;
  bornTurn?: number; seq?: number; basePackVersion?: string; status?: string;
  sources?: string[]; actions?: ActionView[]; views?: ViewManifest[]; report?: DryRunReport;
}
export interface OperationView {
  opId: string; kind: string; at: number; status?: string; revisionId?: string;
  changes?: Change[]; result?: string; errors?: EvolutionIssue[];
}
export interface BackupView {
  file: string; bytes: number; story?: string; schemaVersion?: number; at?: number;
  packVersions?: string[]; warnings?: string[];
}
/** Who writes this story, and how far the waiting line has got. */
export interface WriterView {
  conversation: string; title: string; /** The model that last answered. */ model: string; /** The model the next line asks for; empty when that is not settled. */ want: string; /** Asked for by name, and another one answered. */ missed: string;
  /** The line now waiting has left for the conversation; it has arrived there. */ sent: boolean; heard: boolean; sentAt: number; heardAt: number; /** What the conversation was doing when the courier last looked. */ state: '' | 'idle' | 'busy' | 'gone';
}
export interface TalkView { id: string; title: string; at: number; busy: boolean; /** The story it already writes. */ story: string }
/** What became of a line. `choose` and `gone` need the player to say where it should go; for the other two it has to be carried by hand. */
export type Carried = { done: true; title: string; model: string; opened: boolean } | { done: false; why: 'choose' | 'gone' | 'asleep' | 'refused'; text: string };
export interface SealedView { id: number; turn: number; chapter: string; author: string; line: string; body: string; open: boolean; at: number }
export interface OpeningView { id: string; title: string; panel: boolean; facts: { name: string; value: string }[]; excerpt: string }
export interface ActionView { id: string; title: string; description: string; parameters: Json; result?: Json; mechanismId?: string; revisionId?: string }
export interface CardView {
  effective?: EffectivePackMeta;
  dynamicViews?: ViewManifest[];
  revisions?: RevisionView[];
  id: string; version: string; title: string; creator: string; avatar: string | null; accent: string | null; system: string; views: ViewRecord[]; page: boolean; buttons: { script: string; name: string }[]; openings: OpeningView[]; actions: ActionView[]; csp: PackCsp; latest: string | null; affordances: AffordanceRecord[];
}
export interface StoryView {
  effective?: EffectivePackMeta;
  liveEvolution?: LiveEvolutionPolicy;
  usage?: UsageLedger[];
  migration?: PackMigration;
  dynamicViews?: ViewManifest[];
  revisions?: RevisionView[];
  schedules?: WorldSchedule[];
  beliefs?: CharacterBelief[];
  upgradeSnapshot?: BackupView;
  id: string; title: string; rev: number; /** Counts what became known of the card's pictures. */ art: number; head: number; depth: number; user: string; char: string; persona: string; /** Which of the saved people, and whether this story has changed them for itself. */ who: string; own: boolean; /** People the player was earlier in this story. */ before: { name: string; who: string }[]; problem: string; epoch: number; tokens: number; limit: number; card: CardView | null; turns: TurnView[]; earlier: number; state: Tree; notes: Record<string, string>;
  /** Things picked but not yet sent. */
  tray: Gift[]; abilities: Abilities; ownAbilities: boolean; /** The standing instructions in force, and whether this story chose its own. */ house: { id: string; name: string } | null; ownHouse: boolean;
  staged: StagedView | null; writer: WriterView | null; tasks: TaskView[]; sealed: SealedView[]; memory: { items: number; proposals: number }; draft: string; /** Brought in from elsewhere, and whether its text has been gone over. */ imported: boolean; tidied: boolean; /** How far the writer has read the old text. */ digest: DigestView | null; /** What always holds in this story. */ note: string;
  /** Plugins at work here, or switched for this story alone. Missing when there is nothing of the kind. */ mods?: Record<string, StoryModView>;
}
export interface ThemeRecord { id: string; name: string; data: Tree; updatedAt: number }
export interface ShelfPack extends PackSummary { playablePack?: PackRef; recommendedPack?: PackRef; reviewSnapshot?: ReviewSnapshot }
export interface LibraryView {
  compileJobs?: Pick<JobView, 'id' | 'title' | 'rootJobId' | 'attemptId' | 'successorJobId' | 'pack' | 'stage' | 'handoffState'>[];
  liveEvolution?: LiveEvolutionPolicy;
  usage?: UsageLedger[];
  active: string | null; packs: ShelfPack[]; sessions: SessionSummary[]; themes: ThemeRecord[]; assets: AssetRecord[]; prompts: PromptPreset[]; personas: Persona[]; /** Every plugin there is, as the player usually has it. */ mods: ModView[]; prefs: Record<string, Json>; paths: { data: string; packs: string; sessions: string }; build: string; /** The plugin was updated under a server that is still running the old one. */ outdated: boolean; /** Somebody is there to carry lines to a conversation. */ courier: boolean; providers?: MemoryProviderConfig
}
export interface SyncAnswer { story: StoryView | null | undefined; storyStamp: string; library: LibraryView | undefined; libraryStamp: string }

export interface TreeNode { id: number; parent: number; depth: number; swipe: number; title: string; place: string; time: string; at: number; panel: boolean }
export interface MemoryView { items: MemoryItem[]; graph: { nodes: { id: number; name: string; kind: string; uses: number; aliases: string[] }[]; edges: { from: number; to: number; rel: string; note: string; weight: number; /** Written down as a relation; false when the two only share events. */ told: boolean }[] }; proposals: { id: number; target: MemoryItem; next: MemoryInput; turn: number }[] }
export interface LoreView { id: string; uid: number; title: string; kind: string; enabled: boolean; constant: boolean; keys: string[]; size: number; open: boolean; edited: boolean; conditional: boolean; order: number }
export interface LoreDetail extends LoreView { text: string; content: string; when: string[]; locked: string }
export interface InspectView {
  liveEvolution?: LiveEvolutionPolicy;
  effective?: EffectivePackMeta;
  revisions?: RevisionView[];
  operations?: OperationView[];
  errors?: EvolutionIssue[];
  diagnostics?: RecallDiagnostics;
  comparisons?: RecallDiagnostics[];
  usage?: UsageLedger[];
  tasks?: TaskView[];
  token: string; at: number; pages: string[]; overflow: { id: string; title: string }[]; problems: string[]; ms: number; lore: { id: string; title: string; why: string; size: number }[]; recall: { mode: string; entities: string[]; trace: { channel: string; ids: number[] }[]; hits: { id: number; score: number; why: string[] }[] };
}
export interface ResearchView extends Partial<ResearchProvenance> { key: string; summary: string; sources: string[]; updated_at?: number }
export interface PackDetail {
  reviewVersions?: string[];
  jobId?: string;
  reviewSnapshot?: ReviewSnapshot;
  playablePack?: PackRef;
  recommendedPack?: PackRef;
  review?: ReviewProgress; handoff?: CompileHandoff; dynamicViews?: ViewManifest[];
  manifest: PackManifest; versions: string[]; openings: OpeningView[]; ledger: { kind: string; status: string; count: number }[]; superseded: Pick<LedgerRecord, 'kind' | 'title' | 'reason'>[]; views: ViewRecord[]; scripts: { title: string; enabled: boolean; native: boolean }[];
  /** Logic of the card the engine now runs by itself, and when. */
  programs: { title: string; phases: string[]; schema: boolean; buttons: string[] }[]; media: { kind: string; count: number }[]; actions: ActionView[]; tasks: { title: string; note: string }[]; report: string; csp: Partial<PackCsp>; research: ResearchView[]; affordances: AffordanceRecord[]; look: CardLook | null; stories: number;
}
export interface JobView extends Partial<CompileLineage> {
  id: string; state: 'running' | 'ready' | 'pending' | 'failed' | 'cancelled'; title: string; log: string[]; pack: PackRef | null; pending: PendingItem[]; dir: string; overlay: string; source: string; error: string;
  inputs?: string[]; review?: ReviewProgress; handoff?: CompileHandoff;
  workshopProgress?: ReviewProgress;
  installed?: boolean;
  install?: boolean;
}
export type CompileJob = JobView & CompileLineage;
export interface JobRequest {
  id: string;
  attemptId?: string;
  workshopRevision?: string;
  stage?: CompileStage;
  opId?: string;
}
export interface JobHandoffRequest extends JobRequest { to?: string; model?: string; fresh?: boolean }
export interface JobResumeRequest extends JobRequest { overlay?: string; inputs?: string[]; install?: boolean }
export interface StoryCreateInput { packId: string; version?: string; openingId?: string; title?: string; who?: string; user?: string; persona?: string }
export interface NewStoryRequest { pack_id: string; version?: string; opening?: string; title?: string; player?: string; persona?: string }
export interface StoryCreated { id: string; panel: boolean; packId: string; version: string; openingId: string }
export interface LoreCapabilityRequest {
  story?: string;
  head?: number;
  task?: number;
  perspective?: string;
  turn_token?: string;
  capabilities: CapabilityQuery;
}

/** `stamp` changes whenever anything the page shows for this message changes. */
export interface PageMessage { stamp: string; turn: number; role: 'user' | 'assistant'; name: string; text: string; swipes: string[]; swipe: number; /** The turn behind each swipe; 0 for a greeting nobody has opened. */ turns: number[]; data: Tree | null; files: Gift[]; at: number; /** Persona whose picture belongs here, when it is not the present one. */ face?: string }
/** Text a page script wants the writer to see with the next action. */
export interface PageNote { id: string; role: 'system' | 'user' | 'assistant'; content: string; depth: number }
export interface PagePending { token: string; action: string; swipe: boolean; begun: boolean }
export interface PageBaseline { story: string; head: number; rev: number; page: string; turnToken?: string; stamp?: string }
/** Omit after for removal. JSON null is an ordinary value. */
export type PageDelta = EvolutionChange;
export interface PageWrite { turnToken?: string; baseline?: PageBaseline; changes?: PageDelta[]; opId?: string }
export interface PageWriteResult { changed: number; rev: number; conflicts?: PageDelta[]; refresh?: boolean }
export interface PageBoot {
  baseline?: PageBaseline;
  stores?: StateStores;
  effective?: EffectivePackMeta;
  dynamicViews?: ViewManifest[];
  omitPanels?: string[];
  story: { id: string; title: string; rev: number; head: number; user: string; char: string; persona: string }; pack: { id: string; version: string; title: string; system: string; framework: boolean; avatar: string | null }; card: Tree; regexes: RegexRecord[]; ui: UiFile; chat: PageMessage[]; state: Tree; globals: Tree; store: ScriptStore; csp: PackCsp; /** Greeting ids in swipe order. */ openings: string[]; pending: PagePending | null;
}
export interface PageRefresh { omitPanels?: string[]; story: PageBoot['story']; order: string[]; fresh: PageMessage[]; state: Tree; globals: Tree; store: ScriptStore; pending: PagePending | null; effective?: EffectivePackMeta; dynamicViews?: ViewManifest[]; baseline?: PageBaseline; stores?: StateStores }

/** The card of a story, or the newest of its kind on the shelf. */
export interface OfCard { story?: string; packId?: string }
export type ArtLabel = Pick<Art, 'use' | 'who' | 'name'>;

export interface BaseAppApi {
  sync: { in: { story?: string; storyStamp?: string; libraryStamp?: string; turns?: number }; out: SyncAnswer };
  part: { in: { id: string; index: number }; out: string };
  upload: { in: { id: string; index: number; total: number; data: string; name?: string }; out: { received: number } };
  turns: { in: { story: string; before: number; limit?: number }; out: TurnView[] };
  turn: { in: { story: string; id: number }; out: { prose: string; action: string; state: Tree } };
  tree: { in: { story: string }; out: { head: number; nodes: TreeNode[] } };

  'story.create': { in: StoryCreateInput; out: Pick<StoryCreated, 'id' | 'panel'> & Partial<StoryCreated> };
  'story.open': { in: { id: string | null }; out: null };
  'story.rename': { in: { id: string; title: string }; out: null };
  'story.cast': { in: { story: string; user?: string; persona?: string }; out: null };
  /** Plays on as one of the saved people; `null` unties the story from whoever it was tied to. */
  'story.wear': { in: { story: string; id: string | null }; out: null };
  'story.delete': { in: { id: string }; out: null };
  'story.rebind': { in: { story: string; packId: string; version?: string; discardPageConflicts?: boolean }; out: { added: number; migration?: PackMigration; backup?: BackupView } };
  'story.opening': { in: { story: string; openingId: string }; out: { turn: number } };
  'story.import': { in: { packId: string; version?: string; title?: string; who?: string; upload?: string; path?: string }; out: { id: string; report: ImportReport } };
  'story.export': { in: { story: string; format: 'markdown' | 'jsonl' }; out: { file: string; bytes: number } };
  'story.backup': { in: { story: string }; out: BackupView };
  'story.restore': { in: { file: string; title?: string }; out: { id: string; warnings?: string[] } };
  /** Goes over a story brought in from elsewhere again, with what was decided about its marks. */
  'story.tidy': { in: { story: string; wishes?: TidyWishes }; out: ImportReport };
  'story.report': { in: { story: string }; out: { report: ImportReport | null; wishes: TidyWishes; /** What it would take to read the old text through. */ sizes: DigestSizes } };
  /** Lays the old text out for the writer to read through; `null` calls it off. */
  'story.digest': { in: { story: string; way: DigestWay | null }; out: DigestView | null };
  /** What always holds in this story. */
  'story.note': { in: { story: string; text: string }; out: null };

  act: { in: { story: string; action: string; director?: Director | null; base?: number; swipeOf?: number; idem?: string; notes?: PageNote[]; files?: number[] }; out: { token: string; turnNo: number } };
  abort: { in: { story: string; token: string }; out: null };
  /** Has a pass phrase carried to the conversation that writes the story: the known one, the one named in `to`, or with `fresh` a new one. */
  'writer.send': { in: { phrase: string; story?: string; to?: string; fresh?: boolean; model?: string }; out: Carried };
  /** Conversations to choose from, and models that have answered before. */
  'writer.list': { in: Record<string, never>; out: { awake: boolean; talks: TalkView[]; models: string[]; lastModel: string } };
  /** The current account's agent models. History in writer.list is never a list of available models. */
  'writer.models': { in: { refresh?: boolean }; out: ModelCatalog };
  /** Settles by hand where a story is written and by which model; `to: null` leaves it open again. */
  'writer.set': { in: { story: string; to?: string | null; model?: string }; out: null };
  draft: { in: { story: string; text: string }; out: null };

  /** Everything handed over on this branch, either way. */
  files: { in: { story: string }; out: Gift[] };
  'file.add': { in: { story: string; upload: string; name: string; mime?: string; note?: string; preview?: string; mod?: string }; out: Gift };
  'file.get': { in: { story: string; id: number; offset: number; limit?: number; preview?: boolean }; out: { data: string; size: number } };
  'file.drop': { in: { story: string; id: number }; out: null };
  /** Writes something the player takes away next to their other downloads. */
  'file.out': { in: { upload: string; name: string }; out: { file: string; bytes: number } };
  'file.show': { in: { file: string }; out: { shown: boolean } };

  'story.abilities': { in: { story: string; value: Tree | null }; out: null };
  'story.house': { in: { story: string; id: string | null }; out: null };
  /** Switches and sets plugins: for one story, or without one for every story. `null` takes a decision back. */
  'mod.set': { in: { story?: string; mods: Record<string, ModWish> }; out: null };
  /** Asks a plugin for something of its own: in a story where it is on, or without a story for what belongs to all of them. */
  'mod.call': { in: { story?: string; mod: string; op: string; input?: Json }; out: Json };
  /** Has the agent a plugin keeps for itself come and look; with `fresh` in a new conversation. The story's own conversation hears nothing of it. */
  'mod.ring': { in: { story: string; mod: string; fresh?: boolean }; out: Carried };
  'prompt.save': { in: { preset: PromptPreset }; out: null };
  'prompt.remove': { in: { id: string }; out: null };
  'persona.save': { in: { persona: Persona }; out: null };
  'persona.remove': { in: { id: string }; out: null };
  branch: { in: { story: string; id: number }; out: null };
  'branch.remove': { in: { story: string; id: number }; out: { removed: number } };
  'turn.edit': { in: { story: string; id: number; prose?: string; action?: string }; out: null };
  check: { in: { story: string; dice?: string; title?: string; target?: number; under?: boolean; action?: string; params?: Json; opId?: string; turnToken?: string }; out: CheckRecord };
  'task.list': { in: { story: string }; out: TaskView[] };
  'task.cancel': { in: { story: string; id: number }; out: null };
  'task.resume': { in: { story: string; id: number }; out: null };

  'state.set': { in: { story: string; lines: string[] }; out: { changes: Change[]; rejected: Rejection[] } };
  'state.full': { in: { story: string }; out: Tree };

  memory: { in: { story: string }; out: MemoryView };
  'memory.act': { in: { story: string; id: number; op: 'pin' | 'unpin' | 'hide' | 'show' | 'edit' | 'vis' | 'status'; payload?: Tree }; out: null };
  'memory.add': { in: { story: string; text: string }; out: { stored: number; notes: string[] } };
  'memory.settle': { in: { story: string; id: number; accept: boolean }; out: null };
  'memory.probe': {
    in: { story: string; query: string; perspective?: string; compare?: boolean; head?: number };
    out: { hits: { item: MemoryItem; score: number; why: string[] }[]; passages: { turn: number; depth: number; text: string }[]; mode: string; entities: string[]; diagnostics?: RecallDiagnostics; comparisons?: RecallDiagnostics[] };
  };
  'memory.providers': { in: Record<string, never>; out: MemoryProviderConfig };
  'memory.configure': { in: { config: MemoryProviderConfig }; out: MemoryProviderConfig };
  'memory.test': { in: { kind: MemoryProviderKind; config?: MemoryProviderConfig }; out: ProviderTestResult };

  lore: { in: { story?: string; packId?: string; query?: string; kind?: string; offset?: number; limit?: number }; out: { total: number; items: LoreView[] } };
  'lore.get': { in: { story?: string; packId?: string; id: string }; out: LoreDetail };
  'lore.edit': { in: { story: string; uid?: number; patch: { title?: string; content?: string; enabled?: boolean; constant?: boolean; keys?: string[]; removed?: boolean } }; out: null };

  inspect: { in: { story: string }; out: InspectView | null };
  relay: { in: { story: string; reason?: string }; out: { ticket: string } };
  'seal.open': { in: { story: string; id: number }; out: null };
  press: { in: { story: string; button: string; scriptId?: string; baseline?: PageBaseline; opId?: string; turnToken?: string }; out: { text: string } };

  pack: { in: { id: string; version?: string; reviewVersion?: string }; out: PackDetail };
  'pack.file': { in: { id: string; version: string; reviewVersion?: string; name: string; offset: number; limit?: number }; out: { data: string; size: number } };
  /** What the built-in stage needs to dress up for a card; asked once per installed version. */
  'pack.kit': { in: { id: string; version: string; story?: string }; out: { look: CardLook | null; fields: FieldHint[]; effective?: EffectivePackMeta; dynamicViews?: ViewManifest[] } };
  'pack.remove': { in: { id: string; version?: string }; out: { removed: string[] } };
  'pack.csp': { in: { id: string; csp: Partial<PackCsp> }; out: null };
  'pack.compile': { in: { upload?: string; uploads?: string[]; path?: string; overlay?: string; inputs?: string[]; handoff?: CompileHandoff; install?: boolean; opId?: string; to?: string; model?: string }; out: { job: string } };
  job: { in: { id: string }; out: JobView };
  'job.cancel': { in: { id: string }; out: JobView };
  'research.remove': { in: { packId: string; key: string; provenance?: ResearchProvenance }; out: null };

  'theme.save': { in: { id: string; name: string; data: Tree }; out: null };
  'theme.remove': { in: { id: string }; out: null };
  'asset.add': { in: { owner: string; upload: string; name: string; mime: string }; out: AssetRecord };
  'asset.get': { in: { id: string; offset: number; limit?: number }; out: { data: string; size: number; mime: string } };
  'asset.drop': { in: { id: string }; out: null };
  /** Pictures and sounds of a card by what they are called; an answer names the addresses to try. With `note` what nobody has is written down as wanting. */
  'art.find': { in: OfCard & { asks: ArtAsk[]; note?: boolean }; out: (ArtFound | null)[] };
  /** How a guess turned out: the address that opened, or none. */
  'art.tried': { in: OfCard & { tries: { src: string | null; ask?: ArtAsk }[] }; out: null };
  'art.list': { in: OfCard & { use?: ArtUse; query?: string; lot?: string; offset?: number; limit?: number }; out: ArtView };
  /** What an address of ours holds; with `small` the reduced copy if there is one, which `thin` then says. */
  'art.get': { in: OfCard & { src: string; offset: number; limit?: number; small?: boolean }; out: { data: string; size: number; mime: string; thin?: true } };
  'art.small': { in: { src: string; data: string }; out: null };
  /** What the card's own page really put on the screen. */
  'art.seen': { in: OfCard & { sights: Sight[] }; out: { added: number } };
  'art.give': { in: OfCard & ArtLabel & { upload: string }; out: { src: string } };
  /** Says what a picture is; `null` leaves it out, and without a key everything left out comes back. */
  'art.set': { in: OfCard & { key?: string; art: ArtLabel | null }; out: null };
  /** Takes in a folder, an archive or a single picture. `art.list` tells how far it is. */
  'art.import': { in: OfCard & { upload?: string; path?: string }; out: null };
  'art.forget': { in: OfCard & { lot: string }; out: { removed: number } };
  /** Faces that ship with the panel, fetched only when a theme wears them. */
  'font.get': { in: { name: string; offset: number }; out: { data: string; size: number } };
  pref: { in: { key: string; value: Json }; out: null };

  'page.boot': { in: { story: string }; out: PageBoot };
  'page.refresh': { in: { story: string; known: string[] }; out: PageRefresh };
  'page.append': { in: { story: string; text: string; action?: string; by: string }; out: { turn: number } };
  'page.vars': { in: { story: string; turn: number }; out: Tree };
  'page.state': { in: { story: string; tree?: Tree; rev?: number; by: string } & PageWrite; out: PageWriteResult };
  'page.keep': { in: { story: string; store?: ScriptStore; globals?: Tree } & PageWrite; out: null | PageWriteResult };
  'page.book': { in: { story: string }; out: Json[] };
  'page.lore': { in: { story: string; entries: Json[]; removed?: number[]; removeMissing?: boolean; by: string }; out: { changed: number } };
  'page.message': { in: { story: string; turn: number; text: string; role: 'user' | 'assistant' }; out: null };
  'page.ask': { in: { story: string; title: string; prompts: { role: string; content: string }[]; schema?: Json | null; files?: number[]; want?: 'text' | 'image' | 'search' }; out: { task: number } };
  'page.answer': { in: { story: string; task: number }; out: { done: boolean; text: string; files: Gift[] } };
}
export interface EvolutionAppApi {
  'job.handoff': { in: JobHandoffRequest; out: JobView };
  'job.resume': { in: JobResumeRequest; out: JobView };
  'job.pause': { in: JobRequest; out: JobView };
  capabilities: { in: CapabilityQuery & { story: string }; out: CapabilityAnswer };
  'liveEvolution.set': { in: { global: boolean } | { story: string; value: LiveEvolutionSetting }; out: LiveEvolutionPolicy };
}
export interface AppApi extends BaseAppApi, EvolutionAppApi {}
/** The server extends this registry when it supplies both validators and handlers for an API group. */
export interface RegisteredAppApi extends BaseAppApi, EvolutionAppApi {}
export type AppOp = keyof RegisteredAppApi;
export type AppResult = { ok: true; data: unknown } | { ok: true; parts: { id: string; count: number } } | { ok: false; error: string };
export type { AideView, ArtAsk, ArtFound, ArtRow, ArtUse, ArtView, ModView, ModWish, Sight, StoryModView };
export type { Abilities, AffordanceRecord, AssetRecord, CardLook, FieldHint, Gift, GiftKind, GivenBack, PromptPreset, Actor, Block, Gloss, Change, CheckRecord, Choice, DigestSizes, DigestView, DigestWay, Director, ImportReport, TidyLot, TidyMark, TidyWishes, Json, MemoryInput, MemoryItem, PackCsp, PackSummary, Rejection, Scene, ScriptStore, SessionSummary };
