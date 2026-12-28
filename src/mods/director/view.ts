/** What the panel is shown of the director. The small part travels with every change of the story; the rest is asked for when somebody looks. */
export interface SlotView { id: string; title: string; chars: number; partial: boolean; shape: string }
export interface WorkView { id: number; kind: 'plan' | 'rework' | 'check' | 'archive'; reason: string; notes: { text: string; told: boolean }[]; slots: SlotView[]; /** Why it stands still and waits for the player. */ trouble: string; /** The draft could be used as it is. */ usable: boolean; at: number }
export interface DirectorView {
  volume: {
    id: number; no: number; title: string; status: 'running' | 'landed'; phase: number; phases: string[]; progress: string; drift: 0 | 1 | 2; reason: string;
    /** How many scenes nobody has judged yet, and who will judge the next one. */
    behind: number; keeper: 'apart' | 'writer';
    /** The outline was written anew, and that can still be taken back. */
    turned: boolean; note: string;
    /** Newest rows, so that whoever has the details open knows when to ask again. */
    mark: string;
  } | null;
  works: WorkView[]; paused: { by: 'user' | 'failures'; why: string } | null; filed: number;
  /** New people waiting for the player's word before they enter the world book. */
  asked: number;
  /** The volume that could be taken up again. */
  last: { no: number; title: string; dropped: boolean } | null;
}
export interface PersonView { volume: number; name: string; kind: 'npc' | 'extra'; keys: string[]; body: string; state: 'asked' | 'in' | 'out' | 'declined' }
export interface DirectorBook {
  outline: string; brief: string; facts: string[]; patches: { phase: number; turn: number; text: string }[];
  filed: { volume: number; no: number; title: string; summary: string; hooks: string[]; rough: boolean; at: number }[]; people: PersonView[]; wishes: { all: string; card: string };
}
export interface RulesView { planner: { text: string; own: boolean }; patrol: { text: string; own: boolean } }
