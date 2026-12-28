/** One path for every state change: guard, card modules, declarative rules — then a diff that says who did what. */
import type { SandboxMessage } from '../sandbox/protocol';
import type { StateOp } from '../shared/state-ops';
import type { Cast } from './compose';
import type { StateStores } from '../shared/pack';
import { runStage } from './stage-runner';
export { fieldIndex, fieldErrors } from './stage-runner';
import type { LorePatch } from './lore';
import type { LoadedPack } from './packs';
import type { BoundGeneration, PhaseWorld, ScriptStore, PhaseOptions, PhaseOutcome } from './programs';
import type { Actor, Change, Rejection, Tree, ScopedOp } from './state';
import type { Story } from './story';

export interface SettleRequest extends PhaseOptions {
  /** The original turn, prepared turn and current working tree (before) are distinct. */
  origin?: Tree; prepared?: Tree; settled?: Tree; triggered?: string[];
  beforeStores?: StateStores; preparedStores?: StateStores;
  onRead?: (key: string) => void; onRandom?: (n: number) => void;
  story: Story; pack: LoadedPack; cast: Cast; before: Tree; ops: ScopedOp[]; actor: Actor; globals: Tree; store: ScriptStore; symbols: Tree; lore: PhaseWorld['lore']; chat: SandboxMessage[]; message: string; seed: string; seedValue: number; now: number; turn: number;
  /** Page and player edits already carry their final values; card modules only run for the agent's turns. */
  modules: boolean;
  answers?: Record<string, string>;
  /** Lore the turn was written with. */
  served?: string[];
}
export interface Settled {
  phase?: PhaseOutcome; triggered?: string[]; fired?: string[]; completed?: string[];
  tree: Tree; globals: Tree; store: ScriptStore; changes: Change[]; rejected: Rejection[]; notices: string[]; problems: string[]; generations: BoundGeneration[]; loreEdits: { uid: number; patch: LorePatch }[]; prose: string | null; accepted: number; /** What was asked for and let through, as it was asked. */ ops: StateOp[]; violated: boolean; messages: { role: string; text: string }[];
}

export class SettlementError extends Error {
  constructor(readonly partial: Settled, cause?: unknown) {
    super([...partial.problems, ...partial.rejected.map((item) => `${item.op}：${item.reason}`)].join('；') || '结算未完成', { cause });
    this.name = 'SettlementError';
  }
}

export async function settle(request: SettleRequest): Promise<Settled> {
  const { pack, story, cast, actor, before } = request;
  const result = await runStage({
    ...request, stage: request.modules ? 'commit' : 'settle', before: request.origin ?? before,
    input: { message: request.message },
    world: { tree: before, globals: request.globals, store: request.store, chat: request.chat, lore: request.lore,
      user: cast.user, char: cast.char, sessionId: story.id, seed: request.seedValue, now: request.now,
      answers: request.answers ?? {}, served: request.served },
  });
  const { phase, fired, triggered, tree, store, globals, changes, rejected, accepted, completed } = result;
  const violated = !!result.violations.length && actor !== 'user';
  const out: Settled = {
    phase, fired, triggered, tree, store, globals, changes, rejected, completed, violated, accepted: accepted.length, ops: accepted,
    problems: [...result.errors, ...(violated ? result.violations.map(v => '违反卡内约束：' + v) : [])],
    notices: [...result.notices, ...fired.map(title => '触发：' + title), ...(violated ? [] : result.violations)],
    generations: phase?.generations ?? [], loreEdits: phase?.lore ?? [], prose: phase?.prose ?? null, messages: phase?.messages ?? [],
  };
  if (out.problems.length || actor === 'agent' && rejected.length || phase?.rejected.length) throw new SettlementError(out);
  return out;
}
