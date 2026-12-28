/** One open story: its database, memory, and the turn rows in a form the rest of the engine can use. */
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { rmSync } from 'node:fs';
import type { Json } from '../shared/logic';
import type { PackMigration, PackRef } from '../shared/evolution';
import type { ScopedOp } from './state';
import type { Row } from './db';
import { SessionDB } from './db';
import { Exchange } from './exchange';
import { draftRevisions, revisionFile } from './effective-pack';
import { emptyStore, type ScriptStore } from './programs';
import { MemoryStore } from './memory';
import { parseProse, readingText, type Block } from './prose';
import type { Change, Rejection, Tree } from './state';

export interface Scene { time?: string; place?: string; present?: string[]; title?: string; /** Only when the player's character has just been named. */ player?: string }
export interface Choice { label: string; hint?: string; action?: string; id?: string }
export interface Director { pace?: string; pov?: string; length?: string; tone?: string; instruction?: string }
export interface CheckRecord { kind: 'dice' | 'action'; title: string; result: string; detail: string; total?: number; ok?: boolean }
export interface TurnInfo {
  basePackId?: string;
  basePackVersion?: string;
  reviewVersion?: string;
  packMigration?: PackMigration;
  /** Card-native text of an opening, protocol blocks included; the card's own page renders this. */
  raw?: string;
  opening?: string;
  panel?: boolean;
  render?: { title: string; where: 'before' | 'after'; text: string }[];
  notices?: string[];
  rejected?: Rejection[];
  /** State changes exactly as the writer asked for them; a card's own checks read these, not what rules added afterwards. */
  ops?: ScopedOp[];
  asides?: { name: string; text: string }[];
  /** What the writer handed in beside the story, by the names the card gives them. */
  parts?: Record<string, string>;
  /** Lore that a keyword switched on this turn; drives sticky and cooldown windows. */
  lore?: string[];
  checks?: CheckRecord[];
  edits?: { by: string; at: number; changes: Change[] }[];
  label?: string;
  /** The scene began on its own, not with something the player did. */
  event?: string;
  /** The line of the old log this came from, and which of its versions. */
  imported?: { from: number; swipe?: number; name?: string; date?: string };
  /** Reworded by hand since it was written, so nothing else may reword it. */
  touched?: true;
  memory?: number[];
}
export interface Turn {
  id: number; token: string | null; parent: number; depth: number; swipe: number; action: string; director: Director | null; prose: string; extra: string; blocks: Block[]; changes: Change[]; choices: Choice[]; scene: Scene; info: TurnInfo; recalled: number[]; at: number;
}
export interface NewTurn {
  parent: number; token?: string | null; action?: string; director?: Director | null; prose: string; extra?: string; blocks?: Block[]; state: Tree; changes?: Change[]; choices?: Choice[]; scene?: Scene; info?: TurnInfo; recalled?: number[]; at?: number;
}
/** Who the player was, from when on. Kept only once a story has changed hands. */
export interface Played { at: number; user: string; who: string }
export type StagedStatus = 'staged' | 'begun' | 'committed' | 'aborted' | 'replaced';
export interface Staged { token: string; epoch: number; base: number; action: string; director: Director | null; status: StagedStatus; at: number; draft: Record<string, any> }
export interface ScriptSnapshot { store: ScriptStore; symbols: Tree; warning?: string }

const parse = <T,>(text: unknown, fallback: T): T => {
  if (text === undefined || text === null || text === '') return fallback;
  return (JSON.parse(String(text)) ?? fallback) as T;
};

/** Every turn keeps its whole state, so large trees are stored compressed: hundreds of turns stay a few megabytes. */
const packState = (tree: Tree): string | Uint8Array => { const text = JSON.stringify(tree); return text.length > 6000 ? deflateRawSync(text) : text; };
const readState = (value: unknown): Tree => parse<Tree>(value instanceof Uint8Array ? inflateRawSync(value).toString('utf8') : value, {});

const LEGACY: Record<string, (block: Record<string, any>) => string> = {
  act: () => '', narr: (block) => block.text, say: (block) => `${block.who || '？'}${block.expr ? `（${block.expr}）` : ''}：${/^[「『“"]/.test(block.text) ? block.text : `「${block.text}」`}`, thought: (block) => `${block.who || '心声'}（内心）：『${String(block.text).replace(/^[『「]|[』」]$/g, '')}』`,
  stage: (block) => [`【${[block.actNo, block.subtitle].filter(Boolean).join(' · ') || '幕间'}】`, ...(block.chant ?? []), block.text].filter(Boolean).join('\n'), dossier: (block) => (block.summary ? `${block.summary}\n${block.text}` : block.text), system: (block) => block.text, raw: (block) => block.text,
  gal: (block) => [...Object.entries({ bg: '背景', cg: 'CG', bgm: 'BGM', sfx: '音效' }).filter(([key]) => block.gal?.[key]).map(([key, name]) => `[${name}:${block.gal[key]}]`), ...(block.gal?.sprites ?? []).map((item: Record<string, string>) => `[立绘:${[item.who, item.expr].filter(Boolean).join('·')}]`), block.text].filter(Boolean).join('\n'),
};

export class Story {
  readonly db: SessionDB;
  readonly memory: MemoryStore;
  readonly exchange: Exchange;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(readonly file: string) {
    this.db = new SessionDB(file);
    if (this.db.upgraded) this.upgradeTurns();
    this.memory = new MemoryStore(this.db);
    this.exchange = new Exchange(this.db, file.replace(/\.db$/, '.files'));
    // A historical global preference only proves the state of the head at upgrade.
    if (this.db.initialized && this.head && !this.db.pref('engine:branch-snapshots')) {
      const store = this.db.pref<ScriptStore>('engine:store'), symbols = this.db.pref<Tree>('engine:symbols');
      this.db.tx(() => {
        if (store || symbols) this.saveScripts(this.head, store ?? emptyStore(), symbols ?? {}, `旧档仅能从第 ${this.head} 号幕追溯脚本状态`);
        this.db.setPref('engine:branch-snapshots', true);
      });
    }
  }

  get id(): string { return this.db.meta().session_id; }
  get head(): number { return this.db.meta().head_turn; }

  /** One mutation at a time: phases run in a child process and must not interleave. */
  exclusive<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private upgradeTurns(): void {
    this.db.tx(() => {
      for (const row of this.db.all("SELECT id, blocks FROM turns WHERE prose = ''")) {
        const old = parse<Record<string, any>[]>(row.blocks, []);
        const prose = old.map((block) => (LEGACY[block.t] ?? LEGACY.raw!)(block)).filter(Boolean).join('\n\n');
        this.db.run('UPDATE turns SET prose = ?, blocks = ? WHERE id = ?', prose, JSON.stringify(parseProse(prose)), Number(row.id));
      }
    });
  }

  // -- Turns ----------------------------------------------------------------------------------

  private toTurn(row: Row): Turn {
    return {
      id: Number(row.id), token: row.turn_token ?? null, parent: Number(row.parent_id ?? 0), depth: Number(row.depth), swipe: Number(row.swipe), action: String(row.action), director: parse<Director | null>(row.director, null), prose: String(row.prose), extra: String(row.extra), blocks: parse<Block[]>(row.blocks, []),
      changes: parse<any[]>(row.state_diff, []).filter((item) => Array.isArray(item?.path)) as Change[], choices: parse<any[]>(row.choices, []).filter((item) => item?.label) as Choice[], scene: parse<Scene>(row.scene, {}), info: parse<TurnInfo>(row.info, {}), recalled: parse<number[]>(row.recalled_ids, []), at: Number(row.created_at),
    };
  }

  private static readonly COLUMNS = 'id, turn_token, parent_id, depth, swipe, action, director, prose, extra, blocks, state_diff, choices, scene, info, recalled_ids, created_at';

  turn(id: number): Turn | null { const row = id > 0 ? this.db.one(`SELECT ${Story.COLUMNS} FROM turns WHERE id = ?`, id) : undefined; return row ? this.toTurn(row) : null; }

  /** Turns from the start of the story to `head`, optionally only the last few. */
  history(head: number, last = 0): Turn[] {
    if (!head) return [];
    this.db.useBranch(head);
    const columns = Story.COLUMNS.split(', ').map((name) => `t.${name}`).join(', ');
    const rows = last > 0 ? this.db.all(`SELECT * FROM (SELECT ${columns} FROM turns t JOIN chain c ON c.id = t.id ORDER BY t.depth DESC, t.id DESC LIMIT ?) ORDER BY depth, id`, last) : this.db.all(`SELECT ${columns} FROM turns t JOIN chain c ON c.id = t.id ORDER BY t.depth, t.id`);
    return rows.map((row) => this.toTurn(row));
  }

  /** The first scenes of the branch that ends in `head`. */
  first(head: number, count: number): Turn[] {
    if (!head) return [];
    this.db.useBranch(head);
    return this.db.all('SELECT id FROM chain WHERE id > 0 ORDER BY depth LIMIT ?', count).flatMap((row) => this.turn(Number(row.id)) ?? []);
  }

  state(id: number): Tree { return id > 0 ? readState(this.db.one('SELECT state FROM turns WHERE id = ?', id)?.state) : {}; }
  setState(id: number, tree: Tree): void { this.db.run('UPDATE turns SET state = ? WHERE id = ?', packState(tree), id); }

  /** Global variables remain in the library. Script storage and symbols travel with the turn. */
  scriptSnapshot(head = this.head): ScriptSnapshot {
    if (head) {
      const own = this.db.pref<ScriptSnapshot>(`engine:branch:${head}`);
      if (own) return own;
      this.db.useBranch(head);
      const row = this.db.one(`SELECT p.value FROM chain c JOIN prefs p ON p.key = 'engine:branch:' || c.id
        ORDER BY c.depth DESC, c.id DESC LIMIT 1`);
      if (row) return JSON.parse(row.value) as ScriptSnapshot;
    }
    return { store: emptyStore(), symbols: {}, ...(head && this.db.pref('engine:branch-snapshots') ? { warning: '本幕没有可追溯的历史脚本快照' } : {}) };
  }

  saveScripts(turn: number, store: ScriptStore, symbols: Tree, warning?: string): void {
    this.db.setPref(`engine:branch:${turn}`, { store, symbols, warning });
    if (!this.db.pref('engine:branch-snapshots')) this.db.setPref('engine:branch-snapshots', true);
  }

  siblings(id: number): number[] {
    const turn = this.db.one('SELECT parent_id FROM turns WHERE id = ?', id);
    return turn ? this.db.all('SELECT id FROM turns WHERE COALESCE(parent_id, 0) = ? ORDER BY swipe, id', Number(turn.parent_id ?? 0)).map((row) => Number(row.id)) : [];
  }

  /** Tells who the player was when a line was said, or `null` when that has never changed. What was spoken stays with whoever spoke it; another version of a scene answers the same line. */
  players(): ((turn: Turn) => Played) | null {
    const { played } = this.db.meta().cfg as { played?: Played[] };
    if (!Array.isArray(played) || !played.length) return null;
    return (turn) => { const said = Math.min(turn.at, Number(this.db.one('SELECT MIN(created_at) AS at FROM turns WHERE COALESCE(parent_id, 0) = ? AND action = ?', turn.parent || 0, turn.action)?.at ?? turn.at)); return played.findLast((item) => item.at <= said) ?? played[0]!; };
  }

  /** The people the player was before the present one, each named once. */
  formerly(): { name: string; who: string }[] {
    const { cfg } = this.db.meta() as { cfg: { played?: Played[]; user?: string; who?: string } };
    const list = Array.isArray(cfg.played) ? cfg.played : [];
    return list.filter((item, index) => (item.user !== (cfg.user ?? '') || item.who !== (cfg.who ?? '')) && list.findIndex((other) => other.user === item.user && other.who === item.who) === index).map((item) => ({ name: item.user || '玩家', who: item.who }));
  }

  /** Follows the most recent child down to the end of a branch. */
  leaf(id: number): number {
    let at = id;
    for (;;) { const next = this.db.one('SELECT id FROM turns WHERE parent_id = ? ORDER BY id DESC LIMIT 1', at); if (!next) return at; at = Number(next.id); }
  }

  /** A branch may still use an older card, including a different pack id. */
  binding(head = this.head, staged?: Staged | null): PackRef {
    const meta = this.db.meta();
    const info = this.turn(head)?.info;
    const draft = staged?.base === head ? staged.draft : undefined;
    const id = draft?.basePackId ?? info?.basePackId ?? meta.pack_id;
    const version = draft?.basePackVersion ?? info?.basePackVersion ?? meta.pack_version;
    const reviewVersion = draft?.reviewVersion ?? (info && info.basePackId === id && info.basePackVersion === version ? info.reviewVersion : undefined);
    return { id, version, ...(reviewVersion ? { reviewVersion } : {}) };
  }

  insertTurn(input: NewTurn): number {
    return this.db.tx(() => this.writeTurn(input));
  }

  private writeTurn(input: NewTurn): number {
    const staged = input.token ? this.staged(input.token) : null;
    if (staged && (staged.base !== input.parent || !['staged', 'begun'].includes(staged.status))) throw new Error('本幕起点或行动已变更，未提交');
    const revisions = staged ? draftRevisions(this, staged) : [];
    const meta = this.db.meta();
    const inheritedPack = this.binding(input.parent, staged);
    const basePackId = input.info?.basePackId ?? inheritedPack.id;
    const basePackVersion = input.info?.basePackVersion ?? inheritedPack.version;
    const reviewVersion = input.info?.reviewVersion ?? (basePackId === inheritedPack.id && basePackVersion === inheritedPack.version ? inheritedPack.reviewVersion : undefined);
    const parent = input.parent > 0 ? this.db.one('SELECT depth FROM turns WHERE id = ?', input.parent) : null;
    if (input.parent > 0 && !parent) throw new Error(`没有第 ${input.parent} 号幕`);
    const swipe = Number(this.db.one('SELECT COUNT(*) AS n FROM turns WHERE COALESCE(parent_id, 0) = ?', input.parent)!.n);
    const blocks = input.blocks ?? parseProse(input.prose);
    const id = this.db.run(`INSERT INTO turns (turn_token, parent_id, depth, swipe, status, action, director, blocks, state, state_diff, choices, recalled_ids, story_time, scene, created_at, prose, extra, info) VALUES (?, ?, ?, ?, 'committed', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.token ?? null, input.parent || null, (parent ? Number(parent.depth) : 0) + 1, swipe, input.action ?? '', input.director ? JSON.stringify(input.director) : null, JSON.stringify(blocks), packState(input.state), JSON.stringify(input.changes ?? []), JSON.stringify(input.choices ?? []), JSON.stringify(input.recalled ?? []),
      input.scene?.time ?? '', JSON.stringify(input.scene ?? {}), input.at ?? Date.now(), input.prose, input.extra ?? '', JSON.stringify({ ...input.info, basePackId, basePackVersion, reviewVersion }));
    for (const [seq, revision] of revisions.entries()) {
      if (revision.basePackVersion !== basePackVersion || revision.basePackId && revision.basePackId !== basePackId) throw new Error(`修订 ${revision.id} 依赖另一基础卡包版本`);
      this.db.run('INSERT INTO revision_activations (story_id,born_turn,seq,revision_id,base_pack_version,base_pack_id,review_version) VALUES (?,?,?,?,?,?,?)', meta.session_id, id, seq, revision.id, basePackVersion, basePackId, reviewVersion ?? null);
      this.db.run("UPDATE mechanism_revisions SET status='active' WHERE id=?", revision.id);
    }
    if (staged) this.db.run("UPDATE turn_ops SET born_turn = ? WHERE turn_token = ? AND story_id = ? AND base_turn = ? AND born_turn IS NULL AND status <> 'pending'", id, staged.token, meta.session_id, input.parent);
    const inherited = this.scriptSnapshot(input.parent);
    this.saveScripts(id, staged?.draft.store ?? inherited.store, staged?.draft.symbols ?? inherited.symbols, inherited.warning);
    this.memory.indexTurn(id, input.action ?? '', readingText(blocks));
    return id;
  }

  setScene(id: number, scene: Scene): void { this.db.run('UPDATE turns SET scene = ?, story_time = ? WHERE id = ?', JSON.stringify(scene), scene.time ?? '', id); }

  setInfo(id: number, patch: Partial<TurnInfo>): void { const turn = this.turn(id); if (turn) this.db.run('UPDATE turns SET info = ? WHERE id = ?', JSON.stringify({ ...turn.info, ...patch }), id); }

  /** Rewrites a turn's text in place; everything derived from the text follows. */
  rewrite(id: number, patch: { prose?: string; blocks?: Block[]; action?: string; extra?: string; raw?: string; parts?: Record<string, string> }): void {
    const turn = this.turn(id);
    if (!turn) throw new Error(`没有第 ${id} 号幕`);
    const prose = patch.prose ?? turn.prose;
    const action = patch.action ?? turn.action;
    const blocks = patch.blocks ?? (patch.prose === undefined ? turn.blocks : parseProse(prose));
    this.db.tx(() => {
      this.db.run('UPDATE turns SET prose = ?, action = ?, extra = ?, blocks = ? WHERE id = ?', prose, action, patch.extra ?? turn.extra, JSON.stringify(blocks), id);
      if (patch.raw !== undefined || (turn.info.raw !== undefined && patch.prose !== undefined)) this.setInfo(id, { raw: patch.raw ?? undefined, ...(patch.parts ? { parts: patch.parts } : {}) });
      this.memory.dropTurnIndex(id);
      this.memory.indexTurn(id, action, readingText(blocks));
    });
  }

  /** Writes a state edit onto a turn and keeps the audit trail beside it. */
  putState(id: number, state: Tree, by: string, changes: Change[]): void {
    const turn = this.turn(id);
    if (!turn) throw new Error('故事还没有开场，暂时没有可改的状态');
    this.setState(id, state);
    if (!changes.length) return;
    const edits = [...(turn.info.edits ?? [])];
    const last = edits.at(-1);
    // Page scripts write in bursts; one entry per burst keeps the log readable.
    if (last && last.by === by && Date.now() - last.at < 4000) { last.changes = [...last.changes, ...changes]; last.at = Date.now(); } else edits.push({ by, at: Date.now(), changes });
    this.setInfo(id, { edits });
  }

  /** Removes a turn with everything that grew from it. */
  removeBranch(id: number): number[] {
    if (!this.turn(id)) throw new Error(`没有第 ${id} 号幕`);
    const files = new Set<string>();
    const doomed = this.db.all('WITH RECURSIVE down(id) AS (SELECT ? UNION ALL SELECT t.id FROM turns t JOIN down ON t.parent_id = down.id) SELECT id FROM down', id).map((row) => Number(row.id));
    // Plugins bring tables of their own; whatever was born in a scene goes with it, switched on or not.
    const born = this.db.all("SELECT t.name FROM sqlite_master t JOIN pragma_table_info(t.name) c ON c.name = 'born_turn' WHERE t.type = 'table'").map((row) => `"${row.name}"`);
    this.db.tx(() => {
      for (const turn of doomed) {
        for (const row of this.db.all('SELECT r.artifact FROM revision_activations a JOIN mechanism_revisions r ON r.id=a.revision_id WHERE a.born_turn=? UNION SELECT artifact FROM mechanism_revisions WHERE base_turn=?', turn, turn)) {
          const ref = JSON.parse(row.artifact);
          if (ref.file) files.add(ref.sha);
        }
        this.memory.dropTurnIndex(turn);
        for (const row of this.db.all('SELECT id FROM mem WHERE born_turn = ?', turn)) { const mem = Number(row.id); this.db.run('DELETE FROM mem_index WHERE rowid = ?', mem); for (const table of ['vectors', 'mem_ent', 'knows', 'proposals']) this.db.run(`DELETE FROM ${table} WHERE mem_id = ?`, mem); this.db.run('DELETE FROM overrides WHERE target = ?', `mem:${mem}`); }
        for (const table of born) this.db.run(`DELETE FROM ${table} WHERE born_turn = ?`, turn);
        this.db.run('DELETE FROM sealed_notes WHERE turn_id = ?', turn);
        this.db.run('DELETE FROM tasks WHERE turn_id = ? OR base_turn = ? OR target_branch = ?', turn, turn, turn);
        this.db.run(`DELETE FROM prefs WHERE EXISTS (SELECT 1 FROM staged_actions a WHERE
          (a.base_turn=? OR a.turn_token IN (SELECT turn_token FROM turns WHERE id=?))
          AND instr(prefs.key,'evolution:upload:' || a.turn_token || ':')=1)`, turn, turn);
        this.db.run('DELETE FROM turn_ops WHERE base_turn = ? OR turn_token IN (SELECT turn_token FROM turns WHERE id=?)', turn, turn);
        this.db.run('DELETE FROM staged_actions WHERE base_turn = ? OR turn_token IN (SELECT turn_token FROM turns WHERE id=?)', turn, turn);
        this.db.run('DELETE FROM relay_tickets WHERE base_turn = ?', turn);
        this.db.setPref(`engine:branch:${turn}`, undefined);
        this.db.run('DELETE FROM turns WHERE id = ?', turn);
      }
      // Keep reusable drafts, their parents and every revision referenced by a surviving branch.
      this.db.run(`WITH RECURSIVE keep(id) AS (
        SELECT revision_id FROM revision_activations UNION SELECT revision_id FROM tasks UNION SELECT revision_id FROM world_schedules
        UNION SELECT value FROM staged_actions, json_each(staged_actions.draft, '$.revisions') WHERE staged_actions.status IN ('staged','begun')
        UNION SELECT json_extract(receipt, '$.revisionId') FROM turn_ops WHERE receipt IS NOT NULL
        UNION SELECT r.parent_revision FROM mechanism_revisions r JOIN keep k ON k.id = r.id)
        DELETE FROM mechanism_revisions WHERE NOT EXISTS (SELECT 1 FROM keep WHERE keep.id = mechanism_revisions.id)
        AND (base_turn<>0 AND NOT EXISTS (SELECT 1 FROM turns WHERE turns.id=base_turn) OR status='active')`);
    });
    if (!this.db.db.isTransaction) for (const sha of files) {
      if (!this.db.one("SELECT 1 FROM mechanism_revisions WHERE json_extract(artifact,'$.sha')=?", sha)) rmSync(revisionFile(this, sha), { force: true });
    }
    this.db.forgetBranch();
    this.memory.forget();
    return doomed;
  }

  // -- Staged actions -------------------------------------------------------------------------

  private toStaged(row: Row): Staged { return { token: String(row.turn_token), epoch: Number(row.epoch), base: Number(row.base_turn), action: String(row.action), director: parse<Director | null>(row.director, null), status: row.status as StagedStatus, at: Number(row.created_at), draft: parse<Record<string, any>>(row.draft, {}) }; }

  staged(token: string): Staged | null { const row = this.db.one('SELECT * FROM staged_actions WHERE turn_token = ?', token.trim().toUpperCase()); return row ? this.toStaged(row) : null; }
  waiting(): Staged | null { const row = this.db.one("SELECT * FROM staged_actions WHERE status IN ('staged', 'begun') ORDER BY created_at DESC, rowid DESC LIMIT 1"); return row ? this.toStaged(row) : null; }

  stage(token: string, base: number, action: string, director: Director | null, idem: string | null): void {
    const meta = this.db.meta();
    this.db.tx(() => {
      const previous = this.waiting();
      const { id: basePackId, version, reviewVersion } = this.binding(base);
      const revisions = previous?.base === base && previous.draft.basePackVersion === version ? previous.draft.revisions ?? [] : [];
      this.db.run("UPDATE staged_actions SET status = 'replaced' WHERE status IN ('staged', 'begun')");
      this.db.run("INSERT INTO staged_actions (turn_token, epoch, base_turn, base_rev, action, director, idem, status, created_at, draft) VALUES (?, ?, ?, ?, ?, ?, ?, 'staged', ?, ?)", token, meta.epoch, base, meta.rev, action, director ? JSON.stringify(director) : null, idem, Date.now(), JSON.stringify({ revisions, basePackId, basePackVersion: version, reviewVersion }));
    });
  }

  setStaged(token: string, patch: { status?: StagedStatus; draft?: Record<string, any>; epoch?: number }): void {
    const prior = this.staged(token);
    if (!prior) throw new Error('找不到对应的行动草稿');
    token = prior.token;
    if (patch.status === 'begun' && !['staged', 'begun'].includes(prior.status)) throw new Error('行动已撤回、替换或提交');
    if (patch.status) this.db.run('UPDATE staged_actions SET status = ? WHERE turn_token = ?', patch.status, token);
    if (patch.epoch) this.db.run('UPDATE staged_actions SET epoch = ? WHERE turn_token = ?', patch.epoch, token);
    if (patch.draft) {
      const draft: Record<string, any> = patch.status === 'committed' ? { basePackId: prior.draft.basePackId, basePackVersion: prior.draft.basePackVersion, reviewVersion: prior.draft.reviewVersion, ...patch.draft } : { ...prior.draft, ...patch.draft };
      if (patch.status === 'begun') {
        draft.before ??= this.state(prior.base);
        draft.prepared ??= draft.tree;
      }
      this.db.run('UPDATE staged_actions SET draft = ? WHERE turn_token = ?', JSON.stringify(draft), token);
    }
  }

  // -- Lore edits, sealed notes ---------------------------------------------------------------

  loreEdits(head: number): { uid: number; patch: Record<string, Json>; src: string }[] {
    this.db.useBranch(head);
    return this.db.all('SELECT l.uid, l.patch, l.src FROM lore_edits l JOIN chain c ON c.id = l.born_turn ORDER BY l.id').map((row) => ({ uid: Number(row.uid), patch: parse<Record<string, Json>>(row.patch, {}), src: String(row.src) }));
  }

  addLoreEdit(turn: number, uid: number, patch: Record<string, unknown>, src: string): void {
    const last = this.db.one('SELECT id, uid, patch, src, born_turn FROM lore_edits WHERE uid = ? ORDER BY id DESC LIMIT 1', uid);
    if (last && last.src === src && Number(last.born_turn) === turn && patch.content === undefined && !('content' in parse(last.patch, {}))) this.db.run('UPDATE lore_edits SET patch = ? WHERE id = ?', JSON.stringify({ ...parse(last.patch, {}), ...patch }), Number(last.id));
    else this.db.run('INSERT INTO lore_edits (uid, patch, src, born_turn, created_at) VALUES (?, ?, ?, ?, ?)', uid, JSON.stringify(patch), src, turn, Date.now());
  }

  sealed(head: number): { id: number; turn: number; chapter: string; author: string; line: string; body: string; open: boolean; at: number }[] {
    this.db.useBranch(head);
    return this.db.all('SELECT s.* FROM sealed_notes s JOIN chain c ON c.id = s.turn_id ORDER BY s.id').map((row) => ({ id: Number(row.id), turn: Number(row.turn_id), chapter: String(row.chapter), author: String(row.author), line: String(row.attitude_line), body: String(row.secret_body), open: Boolean(row.unsealed), at: Number(row.created_at) }));
  }

  close(): void { this.db.close(); }
}
