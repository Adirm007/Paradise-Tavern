/** Host event order for each engine phase. The compiler's checks and the engine's turns must agree on this. */
import { phaseOf, type Phase } from '../shared/host-events';
import type { StateOp } from '../shared/state-ops';
import type { SandboxEvent } from './protocol';

export function eventPhase(event: SandboxEvent): string {
  if (event.kind === 'emit') return phaseOf(event.name) ?? 'emit';
  if (event.kind === 'symbols' || event.kind === 'lore' || event.kind === 'prompt') return 'prepare';
  return event.kind;
}

export interface PhaseInput {
  ops?: StateOp[];
  message?: string;
  messages?: { role: string; content: string }[];
  button?: string;
  scriptId?: string;
  lastIndex?: number;
}

export function phaseEvents(phase: Phase, input: PhaseInput = {}): SandboxEvent[] {
  switch (phase) {
    case 'open': return [{ kind: 'open' }];
    case 'prepare': return [
      { kind: 'emit', name: 'message_sent', args: [input.lastIndex ?? 0] },
      { kind: 'emit', name: 'generation_started', args: ['normal', {}, false] },
      { kind: 'emit', name: 'GENERATION_AFTER_COMMANDS', args: ['normal', {}, false] },
      { kind: 'lore' }, { kind: 'symbols', context: {} }, { kind: 'prompt', messages: input.messages ?? [] },
    ];
    case 'commit': return [{ kind: 'commit', ops: input.ops ?? [], message: input.message ?? '' }];
    case 'button': return [{ kind: 'button', name: input.button ?? '', ...(input.scriptId ? { scriptId: input.scriptId } : {}) }];
  }
}
