/**
 * Branch-safe off-screen life ledger for chat contacts.
 * Keeps each character's own ongoing slice-of-life threads, current activity/mood,
 * and recently spent topics (cooldowns) separate from main story memory.
 */
import type { Story } from '../../core/story';

export type LifeKind = 'doing' | 'thread' | 'cooldown' | 'mood';

export interface LifeEntry {
  id: number;
  who: string;
  kind: LifeKind;
  text: string;
  clock: string;
  at: number;
  born: number;
}

export interface LifeSnapshot {
  doing: string;
  mood: string;
  threads: string[];
  cooldowns: string[];
}

export const LIFE_TABLES = `
CREATE TABLE IF NOT EXISTS chat_life (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  who TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('doing', 'thread', 'cooldown', 'mood')),
  text TEXT NOT NULL,
  clock TEXT NOT NULL DEFAULT '',
  at INTEGER NOT NULL,
  born_turn INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_life_who ON chat_life (who, born_turn, id);`;

const clean = (text: string) => text.replace(/\s+/g, ' ').trim();
const norm = (text: string) => clean(text).toLowerCase();

export class LifeLedger {
  constructor(private readonly story: Story, private readonly head: number) {}

  private get db() { return this.story.db; }
  private same = (name: string) => this.story.memory.called(this.head, name);

  private ensure() {
    this.db.db.exec(LIFE_TABLES);
  }

  add(input: { who: string; kind: LifeKind; text: string; clock?: string; at?: number; born?: number }): LifeEntry | null {
    this.ensure();
    const who = this.same(input.who);
    const text = clean(input.text);
    if (!who || !text) return null;
    const clock = input.clock ?? '';
    const at = input.at ?? Date.now();
    const born = input.born ?? this.head;
    const id = this.db.run(
      'INSERT INTO chat_life (who, kind, text, clock, at, born_turn) VALUES (?, ?, ?, ?, ?, ?)',
      who, input.kind, text, clock, at, born,
    );
    return { id, who, kind: input.kind, text, clock, at, born };
  }

  entries(who?: string): LifeEntry[] {
    this.ensure();
    this.db.useBranch(this.head);
    const rows = this.db.all(
      'SELECT l.* FROM chat_life l JOIN chain c ON c.id = l.born_turn ORDER BY c.depth, l.at, l.id',
    );
    const target = who ? this.same(who) : '';
    return rows.flatMap((row): LifeEntry[] => {
      const name = this.same(String(row.who));
      if (target && name !== target) return [];
      return [{
        id: Number(row.id),
        who: name,
        kind: String(row.kind) as LifeKind,
        text: String(row.text),
        clock: String(row.clock),
        at: Number(row.at),
        born: Number(row.born_turn),
      }];
    });
  }

  /** Fold one character's recent off-screen life state on the current branch. */
  snapshot(who: string): LifeSnapshot {
    const rows = this.entries(who);
    let doing = '';
    let mood = '';
    const threads: string[] = [];
    const cooldowns: string[] = [];
    const pushUnique = (list: string[], item: string, limit: number) => {
      const key = norm(item);
      if (!key) return;
      const existing = list.findIndex((entry) => norm(entry) === key);
      if (existing >= 0) list.splice(existing, 1);
      list.push(item);
      while (list.length > limit) list.shift();
    };
    for (const row of rows) {
      if (row.kind === 'doing') doing = row.text;
      else if (row.kind === 'mood') mood = row.text;
      else if (row.kind === 'thread') pushUnique(threads, row.text, 4);
      else if (row.kind === 'cooldown') pushUnique(cooldowns, row.text, 8);
    }
    return { doing, mood, threads, cooldowns };
  }

  /** Compact overview for public/world wake briefs, without leaking private chat text. */
  overview(names: readonly string[]): Record<string, Partial<LifeSnapshot>> {
    const out: Record<string, Partial<LifeSnapshot>> = {};
    for (const raw of names) {
      const who = this.same(raw);
      const snap = this.snapshot(who);
      if (!snap.doing && !snap.mood && !snap.threads.length && !snap.cooldowns.length) continue;
      out[who] = {
        ...(snap.doing ? { doing: snap.doing } : {}),
        ...(snap.mood ? { mood: snap.mood } : {}),
        ...(snap.threads.length ? { threads: snap.threads } : {}),
        ...(snap.cooldowns.length ? { cooldowns: snap.cooldowns.slice(-4) } : {}),
      };
    }
    return out;
  }
}
