/** Where the rows of the phone lie. They hang on scenes like everything else a story remembers, so a reroll, a rollback or another branch needs no rule of its own. */
import type { Story } from '../../core/story';
import { AFFINITY_TABLES } from './affinity';
import { readHour, clockText, type Hour } from './clock';
import { LIFE_TABLES } from './life';
import { fold, type Bodies, type Entry, type Kind, type Phone, type Source } from './world';

export const TABLES = `
CREATE TABLE IF NOT EXISTS chat_log (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL CHECK (kind <> ''), who TEXT NOT NULL, room TEXT NOT NULL DEFAULT '', ref INTEGER NOT NULL DEFAULT 0 CHECK (ref >= 0), body TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(body)),
  vis TEXT NOT NULL DEFAULT '', src TEXT NOT NULL CHECK (src IN ('agent', 'player', 'import')), clock TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL, born_turn INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS chat_log_born ON chat_log (born_turn, at, id);
CREATE INDEX IF NOT EXISTS chat_log_at ON chat_log (at);
${LIFE_TABLES}
${AFFINITY_TABLES}`;

type Row = Record<string, any>;
const entryOf = (row: Row): Entry => ({ id: Number(row.id), kind: row.kind as Kind, who: String(row.who), room: String(row.room), ref: Number(row.ref), body: JSON.parse(String(row.body)) as Bodies[Kind], vis: String(row.vis), src: row.src as Source, clock: String(row.clock), at: Number(row.at), born: Number(row.born_turn), depth: Number(row.depth) }) as Entry;

/** One fold for each story is kept: the panel asks again and again while nothing has changed. */
const folded = new WeakMap<Story, { key: string; phone: Phone }>();
/** Somebody who types or looks around spends the story's time as well, but nobody has spent an hour because the player went for a walk. */
const IDLE = 10;

export class Log {
  constructor(readonly story: Story, readonly head: number) {}

  private get db() { return this.story.db; }
  private rows(where: string, ...values: (string | number)[]): Entry[] { this.db.useBranch(this.head); return this.db.all(`SELECT l.*, c.depth AS depth FROM chat_log l JOIN chain c ON c.id = l.born_turn WHERE ${where} ORDER BY c.depth, l.at, l.id`, ...values).map(entryOf); }
  private same = (name: string): string => this.story.memory.called(this.head, name);

  // -- Reading --------------------------------------------------------------------------------

  /** Everything that has come out by now. */
  entries(now = Date.now()): Entry[] { return this.rows('l.at <= ?', now); }
  /** What has been written and is still to come out. */
  coming(now = Date.now()): Entry[] { return this.rows('l.at > ?', now); }
  /** Differs whenever the phone may show something else. */
  mark(now = Date.now()): string {
    this.db.useBranch(this.head);
    const row = this.db.one('SELECT COUNT(*) AS n, COALESCE(MAX(l.id), 0) AS last, COALESCE(MAX(l.at), 0) AS at FROM chat_log l JOIN chain c ON c.id = l.born_turn WHERE l.at <= ?', now)!;
    return `${this.head}.${row.n}.${row.last}.${Number(row.at).toString(36)}`;
  }
  /** The phone as it is right now. Not to be written on: it is shared. */
  phone(now = Date.now()): Phone {
    const key = `${this.mark(now)}~${this.story.memory.load(this.head).stamp}`;
    const held = folded.get(this.story);
    if (held?.key === key) return held.phone;
    const phone = fold(this.entries(now), this.same);
    folded.set(this.story, { key, phone });
    return phone;
  }
  /** A phone of one's own with everything on it, also what is still to come out: for whoever is about to add something. */
  whole(): Phone { return fold(this.rows('1'), this.same); }

  /** What the clock on the phone says: the hour of the scene, moved on by what has happened on it since, and by the minutes somebody has really been at it. */
  hour(now = Date.now()): Hour {
    const turn = this.story.turn(this.head);
    const scene = readHour(turn?.scene.time ?? '');
    let { minute } = scene;
    let since = turn?.at ?? now;
    for (const entry of this.rows("l.at <= ? AND l.born_turn = ? AND l.clock <> ''", now, this.head)) {
      if (/\s/.test(entry.clock)) continue;
      const at = readHour(entry.clock).minute;
      // Something from earlier that day does not turn the clock back.
      if (at !== null && (minute === null || (at - minute + 1440) % 1440 < 720)) { minute = at; since = entry.at; }
    }
    return { day: scene.day, minute: minute === null ? null : (minute + Math.max(0, Math.min(IDLE, Math.floor((now - since) / 60_000)))) % 1440 };
  }
  clock(now = Date.now()): string { const { minute } = this.hour(now); return minute === null ? '' : clockText(minute); }

  // -- Writing --------------------------------------------------------------------------------

  add<K extends Kind>(row: Pick<Entry<K>, 'kind' | 'who' | 'body' | 'src'> & Partial<Pick<Entry<K>, 'room' | 'ref' | 'vis' | 'clock' | 'at' | 'born'>>): Entry<K> {
    const { kind, who, body, src, room = '', ref = 0, vis = '', clock = '', at = Date.now(), born = this.head } = row;
    const id = this.db.run('INSERT INTO chat_log (kind, who, room, ref, body, vis, src, clock, at, born_turn) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', kind, who, room, ref, JSON.stringify(body), vis, src, clock, at, born);
    return { id, kind, who, room, ref, body, vis, src, clock, at, born, depth: Number(this.db.one('SELECT depth FROM turns WHERE id = ?', born)?.depth ?? 0) };
  }
  /** Cheap change clock for polling while a batch is arriving. */
  tick(now = Date.now()): string {
    return String(this.db.one('SELECT MIN(at) AS next FROM chat_log WHERE at > ?', now)?.next ?? '');
  }

  /** The story goes on: what was still to come out has come by then. */
  release(now = Date.now()): number { const rows = this.coming(now); rows.forEach((entry) => this.db.run('UPDATE chat_log SET at = ? WHERE id = ?', now, entry.id)); return rows.length; }
  /** Only what nobody has seen can be taken back without a trace. */
  withdraw(ids: readonly number[], now = Date.now()): number { const waiting = new Set(this.coming(now).map((entry) => entry.id)); return ids.filter((id) => waiting.has(id)).reduce((sum, id) => sum + this.db.changes('DELETE FROM chat_log WHERE id = ?', id), 0); }
}
