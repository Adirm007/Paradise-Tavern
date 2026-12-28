/** What a story remembers of its volumes. Nothing is ever changed in place: every step leaves a row that hangs on a scene, and the newest one on the present branch holds. A reroll, a rollback or another branch needs no rule of its own. */
import type { Story } from '../../core/story';
import { isDict } from './clean';
import { readPlan, type Draft, type Newcomer, type Plan } from './draft';
import { readStanding, type Archive, type Standing } from './keep';

export const TABLES = `
CREATE TABLE IF NOT EXISTS director_outlines (id INTEGER PRIMARY KEY AUTOINCREMENT, volume INTEGER NOT NULL CHECK (volume > 0), why TEXT NOT NULL CHECK (why IN ('plan', 'rework', 'edit', 'undo')),
  body TEXT NOT NULL, plan TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', born_turn INTEGER NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS director_outlines_born ON director_outlines (born_turn);
CREATE TABLE IF NOT EXISTS director_steps (id INTEGER PRIMARY KEY AUTOINCREMENT, volume INTEGER NOT NULL CHECK (volume > 0), why TEXT NOT NULL CHECK (why IN ('open', 'verdict', 'rework', 'undo', 'brief', 'phase', 'go on', 'finish', 'restore', 'drop')),
  status TEXT NOT NULL CHECK (status IN ('running', 'landed', 'finished', 'dropped')), state TEXT NOT NULL, brief TEXT NOT NULL DEFAULT '', seen INTEGER NOT NULL, born_turn INTEGER NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS director_steps_born ON director_steps (born_turn);
CREATE TABLE IF NOT EXISTS director_archives (id INTEGER PRIMARY KEY AUTOINCREMENT, volume INTEGER NOT NULL CHECK (volume > 0), title TEXT NOT NULL DEFAULT '', summary TEXT NOT NULL, hooks TEXT NOT NULL DEFAULT '[]',
  rough INTEGER NOT NULL CHECK (rough IN (0, 1)), born_turn INTEGER NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS director_archives_born ON director_archives (born_turn);
CREATE TABLE IF NOT EXISTS director_people (id INTEGER PRIMARY KEY AUTOINCREMENT, volume INTEGER NOT NULL CHECK (volume > 0), name TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('npc', 'extra')), uid INTEGER NOT NULL DEFAULT 0,
  keys TEXT NOT NULL DEFAULT '[]', body TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('asked', 'in', 'out', 'declined')), born_turn INTEGER NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS director_people_born ON director_people (born_turn);
CREATE TABLE IF NOT EXISTS director_work (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL CHECK (kind IN ('plan', 'rework', 'check', 'archive')), state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'done', 'dropped')),
  volume INTEGER NOT NULL DEFAULT 0, reason TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '[]', slots TEXT NOT NULL DEFAULT '{}', trouble TEXT NOT NULL DEFAULT '', born_turn INTEGER NOT NULL, at INTEGER NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS director_work_open ON director_work (kind) WHERE state = 'open';`;

export type Status = 'running' | 'landed' | 'finished' | 'dropped';
export interface Outline { id: number; volume: number; why: 'plan' | 'rework' | 'edit' | 'undo'; body: string; plan: Plan; note: string; born: number; at: number }
export interface Step { id: number; volume: number; why: 'open' | 'verdict' | 'rework' | 'undo' | 'brief' | 'phase' | 'go on' | 'finish' | 'restore' | 'drop'; status: Status; state: Standing; brief: string; /** The last scene that has been looked at. */ seen: number; born: number; at: number }
export interface Volume { /** Its number as the player counts. */ no: number; step: Step; outline: Outline; state: Standing }
export interface Filed extends Archive { volume: number; no: number; rough: boolean; at: number }
export interface Person { volume: number; name: string; kind: Newcomer['kind']; uid: number; keys: string[]; body: string; state: 'asked' | 'in' | 'out' | 'declined' }
export type Kind = 'plan' | 'rework' | 'check' | 'archive';
export interface Note { text: string; told: boolean }
export interface Work { id: number; kind: Kind; state: 'open' | 'done' | 'dropped'; volume: number; reason: string; notes: Note[]; slots: Draft; trouble: string; born: number; at: number }

type Row = Record<string, any>;
const json = <T>(text: unknown, otherwise: T): T => { try { return JSON.parse(String(text)) as T; } catch { return otherwise; } };
const outlineOf = (row: Row): Outline => { const body = String(row.body); const plan = json<Partial<Plan>>(row.plan, {}); return { id: Number(row.id), volume: Number(row.volume), why: row.why, body, plan: plan.phases ? { title: '', people: [], ...plan, phases: plan.phases } : readPlan(null, body), note: String(row.note), born: Number(row.born_turn), at: Number(row.at) }; };
const stepOf = (row: Row): Step => ({ id: Number(row.id), volume: Number(row.volume), why: row.why, status: row.status, state: readStanding(json(row.state, {})), brief: String(row.brief), seen: Number(row.seen), born: Number(row.born_turn), at: Number(row.at) });
const workOf = (row: Row): Work => ({ id: Number(row.id), kind: row.kind, state: row.state, volume: Number(row.volume), reason: String(row.reason), notes: json<Note[]>(row.notes, []), slots: json<Draft>(row.slots, {}), trouble: String(row.trouble), born: Number(row.born_turn), at: Number(row.at) });
const personOf = (row: Row): Person => ({ volume: Number(row.volume), name: String(row.name), kind: row.kind, uid: Number(row.uid), keys: json<string[]>(row.keys, []), body: String(row.body), state: row.state });

/** The volumes of a story as they stand at one scene. */
export class Book {
  constructor(readonly story: Story, readonly head: number) {}

  private get db() { return this.story.db; }
  private rows(sql: string, ...values: (string | number)[]): Row[] { this.db.useBranch(this.head); return this.db.all(sql, ...values); }
  private row(sql: string, ...values: (string | number)[]): Row | undefined { return this.rows(sql, ...values)[0]; }

  // -- Reading --------------------------------------------------------------------------------

  /** Which number a scene has. */
  depth(scene: number): number { return Number(this.db.one('SELECT depth FROM turns WHERE id = ?', scene)?.depth ?? 0); }
  /** Whether a scene is part of what led here. */
  holds(scene: number): boolean { return Boolean(this.row('SELECT id FROM chain WHERE id = ?', scene)); }
  /** The scene decisions hang on that should outlast another version of the present one. */
  root(scene: number): number { return Number(this.db.one('SELECT parent_id FROM turns WHERE id = ?', scene)?.parent_id ?? 0) || scene; }

  /** The newest step: of any volume or of one, before another step, of one kind. */
  step(volume = 0, before = 0, why: Step['why'] | '' = ''): Step | null { const row = this.row("SELECT s.* FROM director_steps s JOIN chain c ON c.id = s.born_turn WHERE (? = 0 OR s.volume = ?) AND (? = 0 OR s.id < ?) AND (? = '' OR s.why = ?) ORDER BY s.id DESC LIMIT 1", volume, volume, before, before, why, why); return row ? stepOf(row) : null; }
  outline(volume: number, before = 0): Outline | null { const row = this.row('SELECT o.* FROM director_outlines o JOIN chain c ON c.id = o.born_turn WHERE o.volume = ? AND (? = 0 OR o.id < ?) ORDER BY o.id DESC LIMIT 1', volume, before, before); return row ? outlineOf(row) : null; }
  /** Every volume of this branch, and what became of it. */
  private volumeStatuses(): { volume: number; status: Status }[] { return this.rows('SELECT s.volume, s.status FROM director_steps s JOIN (SELECT MAX(d.id) AS id FROM director_steps d JOIN chain c ON c.id = d.born_turn GROUP BY d.volume) l ON l.id = s.id ORDER BY s.volume').map((row) => ({ volume: Number(row.volume), status: row.status })); }

  /** The volume at hand: being told, or told to its end and not put away yet. */
  volume(): Volume | null {
    const step = this.step();
    if (!step || (step.status !== 'running' && step.status !== 'landed')) return null;
    const outline = this.outline(step.volume);
    if (!outline) return null;
    const last = outline.plan.phases.length;
    return { no: this.volumeStatuses().filter((item) => item.status === 'finished').length + 1, step, outline, state: last && step.state.phase > last ? { ...step.state, phase: last } : step.state };
  }
  /** The scenes nobody has looked at yet, oldest first. A scene that was replaced by another version counts as not looked at. */
  unread(step: Step): number[] {
    const seen = this.row('SELECT depth FROM chain WHERE id = ?', step.seen);
    const from = seen ? Number(seen.depth) + 1 : this.depth(step.seen) || this.depth(step.born) + 1;
    return this.rows('SELECT id FROM chain WHERE id > 0 AND depth >= ? ORDER BY depth, id', from).map((row) => Number(row.id));
  }
  filed(): Filed[] {
    const finished = this.volumeStatuses().filter((item) => item.status === 'finished').map((item) => item.volume);
    return this.rows('SELECT a.* FROM director_archives a JOIN (SELECT MAX(d.id) AS id FROM director_archives d JOIN chain c ON c.id = d.born_turn GROUP BY d.volume) l ON l.id = a.id ORDER BY a.volume').filter((row) => finished.includes(Number(row.volume)))
      .map((row) => ({ volume: Number(row.volume), no: finished.indexOf(Number(row.volume)) + 1, title: String(row.title), summary: String(row.summary), hooks: json<string[]>(row.hooks, []), rough: Boolean(row.rough), at: Number(row.at) }));
  }
  /** The people a volume brought in, as they stand now. */
  people(volume = 0): Person[] { return this.rows('SELECT p.* FROM director_people p JOIN (SELECT MAX(d.id) AS id FROM director_people d JOIN chain c ON c.id = d.born_turn GROUP BY d.volume, d.name) l ON l.id = p.id WHERE ? = 0 OR p.volume = ? ORDER BY p.id', volume, volume).map(personOf); }

  work(id: number): Work | null { const row = this.db.one('SELECT * FROM director_work WHERE id = ?', id); return row ? workOf(row) : null; }
  /** What is still to be done on this branch. */
  open(kind?: Kind): Work[] { return this.rows("SELECT w.* FROM director_work w JOIN chain c ON c.id = w.born_turn WHERE w.state = 'open' ORDER BY w.id").map(workOf).filter((item) => !kind || item.kind === kind); }

  // -- Writing --------------------------------------------------------------------------------

  number(): number { return Number(this.db.one('SELECT COALESCE(MAX(volume), 0) + 1 AS n FROM director_outlines')!.n); }
  addOutline(row: Pick<Outline, 'volume' | 'why' | 'body' | 'plan' | 'born'> & { note?: string }): number { return this.db.run('INSERT INTO director_outlines (volume, why, body, plan, note, born_turn, at) VALUES (?, ?, ?, ?, ?, ?, ?)', row.volume, row.why, row.body, JSON.stringify(row.plan), row.note ?? '', row.born, Date.now()); }
  addStep(row: Omit<Step, 'id' | 'at'>): number { return this.db.run('INSERT INTO director_steps (volume, why, status, state, brief, seen, born_turn, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', row.volume, row.why, row.status, JSON.stringify(row.state), row.brief, row.seen, row.born, Date.now()); }
  addArchive(volume: number, archive: Archive, rough: boolean, born: number): number { return this.db.run('INSERT INTO director_archives (volume, title, summary, hooks, rough, born_turn, at) VALUES (?, ?, ?, ?, ?, ?, ?)', volume, archive.title, archive.fullSummary ?? archive.summary, JSON.stringify(archive.hooks), rough ? 1 : 0, born, Date.now()); }
  addPerson(person: Person, born: number): number { return this.db.run('INSERT INTO director_people (volume, name, kind, uid, keys, body, state, born_turn, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', person.volume, person.name, person.kind, person.uid, JSON.stringify(person.keys), person.body, person.state, born, Date.now()); }

  /** One of a kind at a time, wherever in the story: whoever does it has one desk. */
  addWork(kind: Kind, born: number, more: { volume?: number; reason?: string; notes?: string[] } = {}): number {
    this.db.run("UPDATE director_work SET state = 'dropped' WHERE kind = ? AND state = 'open'", kind);
    return this.db.run('INSERT INTO director_work (kind, volume, reason, notes, born_turn, at) VALUES (?, ?, ?, ?, ?, ?)', kind, more.volume ?? 0, more.reason ?? '', JSON.stringify((more.notes ?? []).filter((text) => text.trim()).map((text): Note => ({ text: text.trim(), told: false }))), born, Date.now());
  }
  /** Only an open one can still change. */
  putWork(id: number, patch: Partial<Pick<Work, 'state' | 'notes' | 'slots' | 'trouble'>>): boolean {
    const entries = Object.entries(patch).map(([key, value]): [string, string | number] => [key, isDict(value) || Array.isArray(value) ? JSON.stringify(value) : (value as string | number)]);
    return this.db.changes(`UPDATE director_work SET ${entries.map(([key]) => `${key} = ?`).join(', ')} WHERE id = ? AND state = 'open'`, ...entries.map(([, value]) => value), id) > 0;
  }
}
