/** Which conversation writes which story. The hook notes it wherever a pass phrase turns up, so one phrase said anywhere is enough; from then on the courier knows the way. */
import type { DatabaseSync } from 'node:sqlite';

export interface Writer {
  /** A story, a plugin's active agent (`<story>/<plugin>`), or its parked recipient (`<story>/<plugin>/<hash>`). */
  story: string; conversation: string; title: string;
  /** The model that last answered there, as the host names it. */
  model: string;
  /** The model the next phrase asks for; empty asks for whichever answered last. */
  want: string;
  /** What was last carried there, and what last arrived. */
  sent: string; sentAt: number; heard: string; heardAt: number;
}

const TABLES = `
  CREATE TABLE IF NOT EXISTS writers (story TEXT PRIMARY KEY, conversation TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '', want TEXT NOT NULL DEFAULT '', sent TEXT NOT NULL DEFAULT '', sent_at INTEGER NOT NULL DEFAULT 0, heard TEXT NOT NULL DEFAULT '', heard_at INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS hearings (conversation TEXT PRIMARY KEY, phrase TEXT NOT NULL, model TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL);`;

const read = (row: Record<string, any>): Writer => ({ story: row.story, conversation: row.conversation, title: row.title, model: row.model, want: row.want, sent: row.sent, sentAt: Number(row.sent_at), heard: row.heard, heardAt: Number(row.heard_at) });

/** Two processes write here at once: the server when it sends, the hook when it hears. Each touches only its own columns. */
export class Writers {
  constructor(private readonly db: DatabaseSync) {
    db.exec(TABLES);
    // A pre-upgrade receipt can be overwritten by the very first task in the same conversation.
    if (!db.prepare("SELECT 1 FROM prefs WHERE key='writer.lastMain'").get()) {
      db.exec(`INSERT OR IGNORE INTO prefs (key, value, updated_at)
        SELECT 'writer.lastMain', json_quote(model), at FROM hearings
        WHERE model <> '' AND (phrase LIKE 'TK-%' OR phrase LIKE 'RLY-%') ORDER BY at DESC, rowid DESC LIMIT 1`);
    }
  }

  of(story: string): Writer | null { const row = this.db.prepare('SELECT * FROM writers WHERE story = ?').get(story) as Record<string, any> | undefined; return row ? read(row) : null; }
  all(): Writer[] { return (this.db.prepare('SELECT * FROM writers').all() as Record<string, any>[]).map(read); }
  occupied(conversation: string, except: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM writers WHERE conversation=? AND story<>?').get(conversation, except);
  }
  /** Transfer the binding together with its title, model and receipts when changing recipients. */
  move(from: string, to: string, conversation: string): boolean {
    return Number(this.db.prepare('UPDATE OR REPLACE writers SET story=? WHERE story=? AND conversation=?').run(to, from, conversation).changes) > 0;
  }

  // Kept apart from the stories: what is known of a conversation outlives the story that was written there.
  /** Models that have answered a phrase, the latest first. */
  models(): string[] { return (this.db.prepare("SELECT model, MAX(at) AS last FROM hearings WHERE model <> '' GROUP BY model ORDER BY last DESC LIMIT 8").all() as { model: string }[]).map((row) => row.model); }
  /** Keep one model independently of the last phrase heard in each conversation. */
  lastMain(): string {
    const row = this.db.prepare("SELECT json_extract(value, '$') AS model FROM prefs WHERE key='writer.lastMain'").get();
    return String(row?.model ?? '');
  }
  /** Conversations that have met a phrase, the latest first. */
  places(count: number): string[] { return (this.db.prepare('SELECT conversation FROM hearings ORDER BY at DESC LIMIT ?').all(count) as { conversation: string }[]).map((row) => row.conversation); }
  /** True the first time a conversation meets a phrase. */
  meet(conversation: string, phrase: string, model: string): boolean {
    const known = this.db.prepare('SELECT phrase, model FROM hearings WHERE conversation = ?').get(conversation) as { phrase: string; model: string } | undefined;
    if (known?.phrase === phrase && known.model === model) return false;
    const now = Date.now();
    this.db.prepare('INSERT OR REPLACE INTO hearings (conversation, phrase, model, at) VALUES (?, ?, ?, ?)').run(conversation, phrase, model, now);
    if (model && /^(?:TK-|RLY-)/i.test(phrase))
      this.db.prepare("INSERT OR REPLACE INTO prefs (key, value, updated_at) VALUES ('writer.lastMain', json_quote(?), ?)").run(model, now);
    this.db.prepare('DELETE FROM hearings WHERE at < ?').run(now - 90 * 86_400_000);
    return known?.phrase !== phrase;
  }

  /** A phrase of this story has turned up in a conversation: that is where the story is written from now on. Typed there by hand, it also tells which model the player chose. */
  hear(story: string, at: { conversation: string; model: string; phrase: string }): void {
    this.db.prepare(`INSERT INTO writers (story, conversation, model, heard, heard_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(story) DO UPDATE SET
      title = CASE WHEN conversation = excluded.conversation THEN title ELSE '' END, want = CASE WHEN conversation = excluded.conversation AND sent = excluded.heard THEN want ELSE '' END,
      conversation = excluded.conversation, model = excluded.model, heard = excluded.heard, heard_at = excluded.heard_at`).run(story, at.conversation, at.model, at.phrase, Date.now());
  }

  /** The player picked a conversation. What was known of another one goes. */
  bind(story: string, conversation: string, title = ''): void {
    this.db.prepare(`INSERT INTO writers (story, conversation, title) VALUES (?, ?, ?) ON CONFLICT(story) DO UPDATE SET
      title = excluded.title, model = CASE WHEN conversation = excluded.conversation THEN model ELSE '' END, want = CASE WHEN conversation = excluded.conversation THEN want ELSE '' END,
      heard = CASE WHEN conversation = excluded.conversation THEN heard ELSE '' END, heard_at = CASE WHEN conversation = excluded.conversation THEN heard_at ELSE 0 END,
      sent = CASE WHEN conversation = excluded.conversation THEN sent ELSE '' END, sent_at = CASE WHEN conversation = excluded.conversation THEN sent_at ELSE 0 END, conversation = excluded.conversation`).run(story, conversation, title);
  }
  /** Said before the phrase leaves: the conversation may hear it before the sender is told it went. */
  carry(story: string, phrase: string, model: string): void { this.db.prepare('UPDATE writers SET sent = ?, sent_at = ?, want = ? WHERE story = ?').run(phrase, Date.now(), model, story); }
  /** It never left after all. */
  undo(story: string, phrase: string): void { this.db.prepare("UPDATE writers SET sent = '', sent_at = 0 WHERE story = ? AND sent = ?").run(story, phrase); }

  name(story: string, title: string): void { this.db.prepare('UPDATE writers SET title = ? WHERE story = ?').run(title, story); }
  want(story: string, model: string): void { this.db.prepare('UPDATE writers SET want = ? WHERE story = ?').run(model, story); }
  forget(story: string): void { this.db.prepare('DELETE FROM writers WHERE story = ?').run(story); }
  /** The story is gone, and with it everyone who worked on it. */
  forgetAll(story: string): void { this.db.prepare('DELETE FROM writers WHERE story = ? OR substr(story, 1, ?) = ?').run(story, story.length + 1, `${story}/`); }
}
