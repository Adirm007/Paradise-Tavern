/** Orders for the agents that belong to a plugin. Each works in a conversation of its own, away from the one the story is written in: what it is to do is written down here, and the hook lays it in front of the agent before its model is asked anything. */
import type { DatabaseSync } from 'node:sqlite';

export interface Aide {
  /** `<story>/<plugin>`; the same name its conversation goes by among the writers. */
  key: string;
  /** Grows with every order, so the line that carries one is never the same twice. */
  serial: number;
  /** `out`: written, and nobody has read it. `taken`: an agent is at it. */
  state: 'idle' | 'out' | 'taken';
  pages: string[]; read: number;
  /** The conversation it was written for, which has read what went before. Empty: for one that has read nothing yet. */
  meant: string;
  /** The model it was written for; empty for the one the story is written with. */
  wish: string;
  /** Something more has come up since it was taken. */
  rung: boolean;
  at: number;
}
/** What an agent finds that comes with an order's number. */
export type Met = { step: 'read'; text: string } | { step: 'ask' } | { step: 'go on' } | { step: 'done' };

const TABLE = `CREATE TABLE IF NOT EXISTS aides (key TEXT PRIMARY KEY, serial INTEGER NOT NULL CHECK (serial > 0), state TEXT NOT NULL CHECK (state IN ('idle', 'out', 'taken')),
  pages TEXT NOT NULL DEFAULT '[]', read INTEGER NOT NULL DEFAULT 0 CHECK (read >= 0), meant TEXT NOT NULL DEFAULT '', wish TEXT NOT NULL DEFAULT '', rung INTEGER NOT NULL DEFAULT 0 CHECK (rung IN (0, 1)), at INTEGER NOT NULL)`;

export const aideKey = (story: string, mod: string): string => `${story}/${mod}`;
const read = (row: Record<string, any>): Aide => ({ key: row.key, serial: Number(row.serial), state: row.state, pages: JSON.parse(row.pages), read: Number(row.read), meant: row.meant, wish: row.wish, rung: Boolean(row.rung), at: Number(row.at) });

/** Servers and hooks write here at once. Every step is a single update that only takes hold when things still stand as it expects, so an order is read once and closed once. */
export class Aides {
  constructor(private readonly db: DatabaseSync) { db.exec(TABLE); }

  of(key: string): Aide | null { const row = this.db.prepare('SELECT * FROM aides WHERE key = ?').get(key) as Record<string, any> | undefined; return row ? read(row) : null; }
  private step(sql: string, ...values: (string | number)[]): boolean { return Number(this.db.prepare(`UPDATE aides SET ${sql}`).run(...values).changes) > 0; }

  /** Writes an order. One nobody has read yet is written anew under its old number, unless its line went out for another model; `again` says so. */
  write(key: string, { meant, wish }: Pick<Aide, 'meant' | 'wish'>, pages: (serial: number) => string[]): { serial: number; again: boolean } {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const old = this.of(key);
      const again = old?.state === 'out' && old.meant === meant && old.wish === wish;
      const serial = again ? old.serial : (old?.serial ?? 0) + 1;
      this.db.prepare(`INSERT INTO aides (key, serial, state, pages, read, meant, wish, rung, at) VALUES (?, ?, 'out', ?, 0, ?, ?, 0, ?) ON CONFLICT(key) DO UPDATE SET
        serial = excluded.serial, state = 'out', pages = excluded.pages, read = 0, meant = excluded.meant, wish = excluded.wish, rung = 0, at = excluded.at`).run(key, serial, JSON.stringify(pages(serial)), meant, wish, Date.now());
      this.db.exec('COMMIT');
      return { serial, again };
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  /** The conversation an order was carried to, when it had to be opened for it. */
  house(key: string, serial: number, conversation: string): void { this.step("meant = ? WHERE key = ? AND serial = ? AND state = 'out' AND meant = ''", conversation, key, serial); }
  /** Something more has come up. False when nobody is at work who could still be told. */
  ring(key: string): boolean { return this.step("rung = 1 WHERE key = ? AND state = 'taken'", key); }

  take(key: string, serial: number, conversation: string): boolean { return this.step("state = 'taken', read = 1, meant = ?, at = ? WHERE key = ? AND serial = ? AND state = 'out'", conversation, Date.now(), key, serial); }
  /** The page after the last one read, or nothing when that was all. */
  turn(key: string, serial: number): string | null {
    if (!this.step("read = read + 1 WHERE key = ? AND serial = ? AND state = 'taken' AND read < json_array_length(pages)", key, serial)) return null;
    const { pages, read: at } = this.of(key)!;
    return pages[at - 1] ?? null;
  }
  /** The agent is at work already and goes straight on with this. Its first page is handed over with it. */
  renew(key: string, serial: number, pages: string[]): boolean { return this.step("pages = ?, read = 1, rung = 0, at = ? WHERE key = ? AND serial = ? AND state = 'taken'", JSON.stringify(pages), Date.now(), key, serial); }
  // How many pages were read stays behind when an order is over: what nobody has read has to be told again.
  /** False when more has come up in the meantime. */
  close(key: string, serial: number): boolean { return this.step("state = 'idle', pages = '[]', at = ? WHERE key = ? AND serial = ? AND state = 'taken' AND rung = 0", Date.now(), key, serial); }
  /** Whatever has come up, there is nothing left to do about it. */
  drop(key: string, serial: number): void { this.step("state = 'idle', pages = '[]', rung = 0, at = ? WHERE key = ? AND serial = ?", Date.now(), key, serial); }
  /** Orders of one plugin that are still to be done, whatever the story. */
  open(mod: string): Aide[] { return (this.db.prepare("SELECT * FROM aides WHERE state <> 'idle' AND substr(key, -?) = ?").all(mod.length + 1, `/${mod}`) as Record<string, any>[]).map(read); }
  /** Everything a story has had written. */
  forget(story: string): void { this.db.prepare("DELETE FROM aides WHERE substr(key, 1, ?) = ?").run(story.length + 1, `${story}/`); }

  /** An agent comes in with an order's number, before its model is asked anything. */
  meet(key: string, serial: number, conversation: string): Met | null {
    const row = this.of(key);
    if (!row) return null;
    // Handed in, or an older line: whatever that one asked for is part of the order that is out now, which has a line of its own on its way.
    if (row.state === 'idle' || row.serial !== serial) return { step: 'done' };
    const own = row.meant === conversation || (row.state === 'out' && !row.meant);
    if (row.state === 'out' && own) return this.take(key, row.serial, conversation) ? { step: 'read', text: row.pages[0] ?? '' } : null;
    if (own) return { step: 'go on' };
    // Carried by hand to a conversation it was not written for: that one has not read what the order takes as known.
    this.step("state = 'taken', pages = '[]', read = 0, meant = ?, at = ? WHERE key = ? AND serial = ?", conversation, Date.now(), key, serial);
    return { step: 'ask' };
  }
}
