/** Plugins can be carried in and out while a story runs. This is what the server and the panel both know about one. */
import type { Json } from './logic';

export type ModSettings = Record<string, Json>;
/** What one layer has decided about a plugin; whatever it leaves out is decided by the layer below. */
export interface ModChoice { on?: boolean; settings?: ModSettings }
/** The same, as the panel asks for it: `null` takes a decision back. */
export interface ModWish { on?: boolean | null; settings?: ModSettings | null }
/** One plugin on the list, as the player usually has it. */
export interface ModView { id: string; title: string; line: string; on: boolean; settings: ModSettings }
/** One plugin inside a story. `own` is what this story decided for itself; `view` is there while the plugin is at work. */
export interface StoryModView { on: boolean; own: boolean | null; settings: ModSettings; view?: Json; /** Its own agent, when it keeps one. */ aide?: AideView; /** Why it has nothing to show. */ problem?: string }
/** The agent a plugin keeps for itself, and the conversation it works in. */
export interface AideView {
  /** `out`: it has been given something to do and has not looked yet. `taken`: it is at it. */
  state: 'idle' | 'out' | 'taken'; at: number; conversation: string; title: string; model: string;
  /** The line that calls it, as long as nobody has answered; and whether the courier has taken it there. */
  phrase: string; sent: boolean;
  /** When carrying by hand, distinguish conversations even if their titles are identical. */
  recipient?: string; previous?: string;
  /** What the conversation was doing when the courier last looked. */
  talk: '' | 'idle' | 'busy' | 'gone';
}

const isDict = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const alike = (a: unknown, b: unknown): boolean => typeof a === typeof b && Array.isArray(a) === Array.isArray(b);

export const choiceIn = (layer: unknown, id: string): ModChoice => { const own = isDict(layer) ? layer[id] : null; return isDict(own) ? { ...(typeof own.on === 'boolean' ? { on: own.on } : {}), ...(isDict(own.settings) ? { settings: own.settings as ModSettings } : {}) } : {}; };

/** Later layers win: off as it comes, then the player's usual choice, then this story's own. Settings nobody has heard of are dropped. */
export function readMod(id: string, defaults: ModSettings, ...layers: unknown[]): { on: boolean; settings: ModSettings } {
  let on = false;
  const settings = { ...defaults };
  for (const layer of layers) {
    const choice = choiceIn(layer, id);
    on = choice.on ?? on;
    for (const [key, value] of Object.entries(choice.settings ?? {})) if (key in defaults && alike(value, defaults[key])) settings[key] = value;
  }
  return { on, settings };
}

/** One layer after a wish. A plugin with nothing left to say disappears from it, and an empty layer is no layer. */
export function wishMod(layer: unknown, wishes: Record<string, ModWish>): Record<string, ModChoice> | null {
  const out: Record<string, ModChoice> = isDict(layer) ? { ...(layer as Record<string, ModChoice>) } : {};
  for (const [id, wish] of Object.entries(wishes)) {
    const { on, settings } = choiceIn(layer, id);
    const next: ModChoice = {};
    const decided = wish.on === undefined ? on : wish.on;
    if (typeof decided === 'boolean') next.on = decided;
    const merged = wish.settings === null ? {} : { ...settings, ...wish.settings };
    if (Object.keys(merged).length) next.settings = merged;
    if (Object.keys(next).length) out[id] = next; else delete out[id];
  }
  return Object.keys(out).length ? out : null;
}
