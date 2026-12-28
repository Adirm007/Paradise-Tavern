/** Portable archive. SQLite holds a catalogue and ordered file chunks, never a live link to the source. */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { closeSync, constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Persona } from '../shared/persona';
import type { BackupView, PackRef, UsageLedger, PromptPreset, AssetRecord, Json } from '../shared/api';
import { checkPack } from '../shared/gate';
import type { ParadiseEngine } from './engine';
import { readRevision } from './effective-pack';
import { Story } from './story';
import { titleOf } from './db';

const format = 'paradise-story/v1';
const artTables = ['art_lots','art','art_off','art_asked','art_bases','art_rev'] as const;
type Item = { name: string; bytes: number; sha: string };
type Row = Record<string, string | number | null>;
interface Manifest {
  bindings?: PackRef[]; usage?: UsageLedger[]; liveEvolution?: boolean;
  format: string; story: string; pack: string; versions: string[]; revisions: string[];
  files: Item[]; assets: AssetRecord[]; personas: Persona[]; prompt?: PromptPreset; views?: Json;
  research: Row[]; art: Record<string, Row[]>; warnings: string[]; at: number; schemaVersion: number;
}
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
function safe(root: string, name: string) {
  if (!name || name.split('/').some(part => !part || part === '.' || part === '..' || /[\\:\0]|[. ]$/.test(part))) throw new Error('备份资源路径无效');
  return path.join(root, ...name.split('/'));
}
function walk(dir: string, prefix: string, visit: (name: string, file: string) => void) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    const name = prefix + '/' + entry.name;
    if (entry.isDirectory()) walk(file, name, visit);
    else if (entry.isFile()) visit(name, file);
    else throw new Error('无法备份外部链接 ' + name);
  }
}
function check(db: DatabaseSync) {
  const rows = db.prepare('PRAGMA quick_check').all();
  if (rows.length !== 1 || rows[0]?.quick_check !== 'ok') throw new Error('备份数据库未通过一致性校验');
}

function dependencies(story: Story) {
  const { db } = story;
  const versions = db.all(`SELECT pack_version AS version FROM meta
    UNION SELECT json_extract(info,'$.basePackVersion') FROM turns
    UNION SELECT json_extract(draft,'$.basePackVersion') FROM staged_actions WHERE status IN ('begun','staged')
    UNION SELECT base_pack_version FROM mechanism_revisions UNION SELECT base_pack_version FROM revision_activations`)
    .map(row => row.version).filter(Boolean) as string[];
  const revisions = db.all('SELECT id FROM mechanism_revisions ORDER BY id').map(row => String(row.id));
  for (const id of revisions) readRevision(story, id);
  for (const row of db.all('SELECT path, preview FROM files')) for (const file of [row.path, row.preview]) {
    if (file && !existsSync(safe(story.exchange.dir, String(file).replaceAll('\\', '/')))) throw new Error('缺少附件 ' + file);
  }
  const meta = db.meta();
  const rows = db.all(`SELECT json_extract(info,'$.basePackId') id,json_extract(info,'$.basePackVersion') version,json_extract(info,'$.reviewVersion') review FROM turns
    UNION SELECT json_extract(draft,'$.basePackId'),json_extract(draft,'$.basePackVersion'),json_extract(draft,'$.reviewVersion') FROM staged_actions WHERE status IN ('begun','staged')
    UNION SELECT base_pack_id,base_pack_version,review_version FROM mechanism_revisions
    UNION SELECT base_pack_id,base_pack_version,review_version FROM revision_activations
    UNION SELECT json_extract(pack,'$.id'),json_extract(pack,'$.version'),json_extract(pack,'$.reviewVersion') FROM turn_ops WHERE pack IS NOT NULL
    UNION SELECT json_extract(effective,'$.packId'),json_extract(effective,'$.basePackVersion'),json_extract(effective,'$.reviewVersion') FROM tasks WHERE effective IS NOT NULL
    ORDER BY 1,2,3`);
  if (!rows.some(row => row.id === meta.pack_id && row.version === meta.pack_version))
    rows.push({ id: meta.pack_id, version: meta.pack_version });
  const bindings: PackRef[] = [];
  for (const row of rows) {
    const id = row.id || meta.pack_id, version = row.version || meta.pack_version;
    if (!id || !version || !row.review && rows.some(r => r.id === id && r.version === version && r.review)) continue;
    const r = { id, version, ...(row.review ? { reviewVersion: row.review } : {}) };
    if (!bindings.some(b => b.id === id && b.version === version && b.reviewVersion === r.reviewVersion)) bindings.push(r);
  }
  return { versions, revisions, bindings };
}

export function backupStory(engine: ParadiseEngine, story: Story, dir = path.join(engine.dataDir, 'exports')): BackupView {
  mkdirSync(dir, { recursive: true });
  const work = mkdtempSync(path.join(dir, '.backup-'));
  const temp = path.join(work, 'archive');
  const file = path.join(dir, 'story-' + randomUUID() + '.ptbackup');
  try {
    // If another connection changes the catalogue after VACUUM INTO, the
    // copied dependencies might no longer describe the archived database.
    const version = () => story.db.one('PRAGMA data_version')!.data_version;
    const before = version();
    const snapshot = story.db.snapshot(path.join(work, 'story.db'));
    const { cfg, pack_id: pack } = story.db.meta();
    const { versions, revisions, bindings } = dependencies(story);
    const cards = [...new Set([pack, ...bindings.map(ref => ref.id)])].filter(Boolean);
    const library = engine.library;
    const personas = library.personas().filter(p => p.id === cfg.who || (Array.isArray(cfg.played) && cfg.played.some(v => v.who === p.id)));
    const assets = library.assets().filter(a => personas.some(p => p.face === a.id) || [...cards, story.id].some(id => a.owner.endsWith(':' + id)));
    const warnings = story.db.all("SELECT DISTINCT json_extract(value,'$.warning') message FROM prefs WHERE key LIKE 'engine:branch:%'").flatMap(row => row.message ? [String(row.message)] : []);
    const missing = story.db.one("SELECT count(*) AS n FROM turns WHERE NOT EXISTS (SELECT 1 FROM prefs WHERE key='engine:branch:' || turns.id)")!.n;
    if (missing) warnings.push(`${missing} 幕没有独立脚本快照，无法精确追溯这些历史状态。`);
    const manifest: Manifest = {
      format, story: story.id, pack, versions, revisions, bindings, warnings,
      usage: library.usage(story.id), liveEvolution: library.liveEvolution().global, files: [], assets, personas, prompt: engine.house(story) ?? undefined,
      views: library.pref<Json>('ui.views:' + story.id), at: snapshot.at, schemaVersion: snapshot.schemaVersion,
      research: cards.flatMap(card => library.db.prepare("SELECT * FROM research WHERE pack_id=? AND (kind!='session' OR story_id=?)").all(card, story.id)) as Row[],
      art: Object.fromEntries(artTables.map(table => [table, cards.flatMap(card =>
        library.db.prepare('SELECT * FROM ' + table + ' WHERE pack=?').all(card))])) as Manifest['art'],
    };
    const archive = new DatabaseSync(temp);
    try {
      archive.exec('CREATE TABLE catalogue (manifest TEXT, sha TEXT); CREATE TABLE chunks (name TEXT, seq INTEGER, data BLOB, PRIMARY KEY(name,seq)) WITHOUT ROWID; BEGIN');
      const write = archive.prepare('INSERT INTO chunks VALUES (?,?,?)');
      const buffer = Buffer.allocUnsafe(1024 * 1024);
      const add = (name: string, source: string) => {
        const fd = openSync(source, 'r');
        const digest = createHash('sha256');
        let bytes = 0, seq = 0;
        try {
          for (;;) {
            const n = readSync(fd, buffer);
            if (!n) break;
            const chunk = buffer.subarray(0, n);
            digest.update(chunk); bytes += n;
            write.run(name, seq++, chunk);
          }
        } finally { closeSync(fd); }
        manifest.files.push({ name, bytes, sha: digest.digest('hex') });
      };
      add('story.db', snapshot.file);
      walk(story.exchange.dir, 'story.files', add);
      for (const [i, ref] of bindings.entries()) {
        const root = engine.packs.dir(ref.id, ref.version, ref.reviewVersion);
        if (!root || !checkPack(root).ok) throw new Error(`缺少有效的基础卡包 ${ref.id} @ ${ref.version}`);
        walk(root, 'packs/' + i, add);
      }
      for (const card of cards) walk(safe(engine.art.root, card), 'art/' + card, add);
      for (const asset of assets) {
        const data = library.asset(asset.id, 0, asset.size)?.data;
        if (!data) throw new Error('备份缺少素材 ' + asset.id);
        const name = 'assets/' + asset.id;
        write.run(name, 0, data);
        manifest.files.push({ name, bytes: data.length, sha: createHash('sha256').update(data).digest('hex') });
      }
      if (version() !== before) throw new Error('备份期间故事被其他进程修改，请重试');
      const json = JSON.stringify(manifest);
      archive.prepare('INSERT INTO catalogue VALUES (?,?)').run(json, hash(json));
      archive.exec('COMMIT');
      check(archive);
    } finally { archive.close(); }
    renameSync(temp, file);
    return { ...snapshot, file, bytes: statSync(file).size, story: story.id, packVersions: versions, warnings };
  } finally { rmSync(work, { recursive: true, force: true }); }
}

function unpack(file: string, dir: string): Manifest {
  const archive = new DatabaseSync(file, { readOnly: true });
  try {
    archive.exec('PRAGMA trusted_schema=OFF');
    check(archive);
    const row = archive.prepare('SELECT manifest,sha FROM catalogue').get();
    if (!row || typeof row.manifest !== 'string' || hash(row.manifest) !== row.sha) throw new Error('故事备份清单校验失败');
    const manifest = JSON.parse(row.manifest) as Manifest;
    if (manifest.format !== format) throw new Error('不是完整的故事备份');
    const read = archive.prepare('SELECT data FROM chunks WHERE name=? ORDER BY seq');
    for (const item of manifest.files) {
      const dest = safe(dir, item.name);
      mkdirSync(path.dirname(dest), { recursive: true });
      const fd = openSync(dest, 'wx');
      const digest = createHash('sha256');
      let bytes = 0;
      try {
        for (const chunk of read.iterate(item.name)) {
          const part = chunk.data as Uint8Array;
          digest.update(part);
          writeFileSync(fd, part);
          bytes += part.byteLength;
        }
      } finally { closeSync(fd); }
      if (item.bytes !== bytes || item.sha !== digest.digest('hex')) throw new Error('备份内容校验失败 ' + item.name);
    }
    if (!existsSync(path.join(dir, 'story.db'))) throw new Error('备份里没有故事数据库');
    return manifest;
  } finally { archive.close(); }
}

/** Only references managed by the engine move. Card data, prose and revision artifacts are immutable. */
function fork(story: Story, engine: ParadiseEngine, id: string, title: string | undefined, manifest: Manifest) {
  const db = story.db;
  const meta = db.meta();
  const tokens = new Map<string, string>();
  const ids = new Map<number, number>();
  const newToken = (key: string, prefix: string, bytes: number) => {
    let next: string;
    do { next = prefix + randomBytes(bytes).toString('hex').toUpperCase(); }
    while (engine.library.sessionOf(next) || [...tokens.values()].includes(next) || tokens.has(next));
    tokens.set(key, next);
    return next;
  };
  db.tx(() => {
    db.run("UPDATE meta SET session_id=?,title=?,created_at=?,epoch=epoch+1,last_ctx_token='',est_tokens=0 WHERE id=1",
      id, title?.trim() || titleOf(meta) + '（副本）', Date.now());
    for (const table of ['mechanism_revisions','revision_activations','turn_ops','tasks']) db.run('UPDATE ' + table + ' SET story_id=?', id);
    for (const { ticket } of db.all('SELECT ticket FROM relay_tickets')) {
      db.run('UPDATE relay_tickets SET ticket=? WHERE ticket=?', newToken(ticket, 'RLY-', 3), ticket);
    }
    for (const row of db.all('SELECT turn_token FROM staged_actions UNION SELECT turn_token FROM turns WHERE turn_token IS NOT NULL UNION SELECT turn_token FROM turn_ops')) {
      const old = String(row.turn_token);
      if (old.startsWith('HEAD/')) continue;
      const token = newToken(old, 'TK-', 4);
      for (const table of ['staged_actions','turns','turn_ops']) db.run('UPDATE ' + table + ' SET turn_token=? WHERE turn_token=?', token, old);
      db.run('UPDATE files SET token=? WHERE token=?', token, old);
      db.run("UPDATE prefs SET key=replace(key,?,?) WHERE key LIKE 'evolution:upload:' || ? || ':%'", old, token, old);
    }
    // Allocate above the previous range, so no live handle can resolve to a different old task.
    let n = Number(db.one('SELECT COALESCE(MAX(id),0) n FROM tasks')!.n);
    for (const task of db.all('SELECT id FROM tasks ORDER BY id')) {
      const next = ++n;
      ids.set(task.id, next);
      db.run('UPDATE tasks SET id=? WHERE id=?', next, task.id);
      db.run('UPDATE tasks SET superseded_by=? WHERE superseded_by=?', next, task.id);
      db.run('UPDATE files SET token=? WHERE token=?', 'task:' + next, 'task:' + task.id);
      db.run('UPDATE overrides SET target=? WHERE target=?', 'task:' + next, 'task:' + task.id);
    }
    const mapped = (key: string) => tokens.get(key) ?? key;
    const remapDeps = (deps: { reads: string[]; versions?: Record<string,string> }) => {
      const rename = (key: string) => key.startsWith('turnAction:') ? 'turnAction:' + mapped(key.slice(11)) : key;
      deps.reads = deps.reads.map(rename);
      if (deps.versions) deps.versions = Object.fromEntries(Object.entries(deps.versions).map(([key, v]) => [rename(key), v]));
      return deps;
    };
    for (const row of db.all("SELECT id,payload FROM overrides WHERE op='task-binding'")) {
      const binding = JSON.parse(row.payload);
      remapDeps(binding.deps);
      db.run('UPDATE overrides SET payload=? WHERE id=?', JSON.stringify(binding), row.id);
    }
    for (const row of db.all('SELECT id,key,input,deps,phase,status FROM tasks')) {
      const deps = remapDeps(JSON.parse(row.deps));
      const input = JSON.parse(row.input || '{}');
      if (input._taskBinding?.supersededBy) input._taskBinding.supersededBy = ids.get(input._taskBinding.supersededBy) ?? input._taskBinding.supersededBy;
      if (input.turnToken) input.turnToken = mapped(input.turnToken);
      if (input.storyId === meta.session_id) input.storyId = id;
      const key = row.phase === 'evolve' ? String(row.key).replace(/^evolve:([^:]+):/, (_, token) => 'evolve:' + mapped(token) + ':') : row.key;
      db.run('UPDATE tasks SET key=?,deps=?,input=? WHERE id=?', key, JSON.stringify(deps), JSON.stringify(input), row.id);
      if (row.status === 'working' && !row.phase.startsWith('aide:')) {
        db.run("UPDATE tasks SET status='open',cancelled=0 WHERE id=?", row.id);
        manifest.warnings.push(`任务 ${row.id} 原在运行，可从副本接续。`);
      }
    }
    for (const row of db.all("SELECT turn_token,draft FROM staged_actions WHERE status IN ('begun','staged')")) {
      const draft = JSON.parse(row.draft);
      // Previously delivered pages include absolute attachment paths, task numbers and the original turn token.
      delete draft.pages; delete draft.packetStamp; delete draft.ctx;
      draft.read = [];
      if (draft.world) { draft.world.storyId = id; draft.world.turnToken = row.turn_token; }
      db.run('UPDATE staged_actions SET draft=? WHERE turn_token=?', JSON.stringify(draft), row.turn_token);
    }
    db.run('DELETE FROM docs_sent');
    db.run("DELETE FROM prefs WHERE key GLOB 'page:base*'");
    for (const row of db.all('SELECT turn_token,op_id,input,receipt FROM turn_ops')) {
      const input = JSON.parse(row.input);
      const receipt = row.receipt ? JSON.parse(row.receipt) : null;
      if (input?.turnToken) input.turnToken = mapped(input.turnToken);
      if (input?.baseline) {
        input.baseline.story = id;
        if (input.baseline.turnToken) input.baseline.turnToken = mapped(input.baseline.turnToken);
      }
      if (receipt?.story === meta.session_id) receipt.story = id;
      if (receipt?.task) receipt.task = ids.get(receipt.task) ?? receipt.task;
      db.run('UPDATE turn_ops SET input=?,receipt=? WHERE turn_token=? AND op_id=?', JSON.stringify(input), receipt && JSON.stringify(receipt), row.turn_token, row.op_id);
    }
    db.setPref('engine:upgradeSnapshot', undefined);
    for (const row of db.all("SELECT key,value FROM prefs WHERE key LIKE 'inspect:%' OR key LIKE 'aide:%' OR key LIKE 'world:report:%'")) {
      const value = JSON.parse(row.value);
      if (!value) continue;
      if (value.token) { value.token = mapped(value.token); value.pages = []; }
      if (value.taskId) value.taskId = ids.get(value.taskId);
      if (Array.isArray(value.tasks)) value.tasks = value.tasks.map((n: number) => ids.get(n) ?? n);
      db.setPref(row.key, value);
    }
    for (const row of db.all("SELECT id,payload FROM overrides WHERE op='advance' AND target LIKE 'world:%'"))
      db.run('UPDATE overrides SET payload=? WHERE id=?', JSON.stringify(JSON.parse(row.payload).map((n: number) => ids.get(n) ?? n)), row.id);
    const cfg = { ...meta.cfg };
    if (cfg.who) cfg.own = true;
    if (manifest.prompt) cfg.prompt = manifest.prompt.id;
    db.set({ cfg });
    db.touch();
  });
  return tokens;
}

function restoreRelated(engine: ParadiseEngine, m: Manifest, id: string, work: string) {
  const library = engine.library;
  // Resolve columns from the destination schema, never from untrusted archive keys.
  const insert = (table: string, rows: Row[]) => {
    const columns = library.db.prepare('PRAGMA table_info(' + table + ')').all().map(c => String(c.name)).filter(name => table !== 'art' || name !== 'id');
    const write = library.db.prepare('INSERT OR IGNORE INTO ' + table + ' (' + columns.map(c => '"' + c + '"').join(',') + ') VALUES (' + columns.map(() => '?').join(',') + ')');
    for (const row of rows) write.run(...columns.map(name => row[name] ?? null));
  };
  const cards = new Set([m.pack, ...m.bindings?.map(b => b.id) ?? []]);
  if (typeof m.liveEvolution === 'boolean' && library.pref('liveEvolution') == null && !readdirSync(engine.sessionsDir).some(file => file.endsWith('.db')))
    library.setLiveEvolution(m.liveEvolution);
  for (const entry of m.usage ?? []) if (entry.storyId === m.story) library.recordUsage({ ...entry, storyId: id });
  insert('research', m.research.filter(row => cards.has(String(row.pack_id))).map(row => row.kind === 'session' ? { ...row, story_id: id } : row));
  if (m.views) library.setPref('ui.views:' + id, m.views);
  for (const asset of m.assets) if (!library.asset(asset.id, 0, 1))
    library.addAsset({ ...asset, owner: asset.owner.replace(':' + m.story, ':' + id) }, readFileSync(safe(work, 'assets/' + asset.id)));
  for (const p of m.personas) if (!library.persona(p.id)) library.savePersona(p);
  if (m.prompt && !library.prompt(m.prompt.id)) library.savePrompt(m.prompt);
  for (const table of artTables) insert(table, m.art[table]!.filter(row => cards.has(String(row.pack))));
}

export function restoreStory(engine: ParadiseEngine, file: string, title?: string) {
  const work = mkdtempSync(path.join(engine.sessionsDir, '.restore-'));
  const id = 's_' + Date.now().toString(36) + '_' + randomBytes(8).toString('hex');
  const target = path.join(engine.sessionsDir, id);
  const installed: string[] = [];
  try {
    const manifest = unpack(path.resolve(file), work);
    const dbFile = path.join(work, 'story.db');
    const story = new Story(dbFile);
    let tokens: Map<string, string>;
    try {
      check(story.db.db);
      if (story.id !== manifest.story || story.db.meta().pack_id !== manifest.pack) throw new Error('备份与故事身份不符');
      const deps = dependencies(story);
      if (JSON.stringify(deps.versions) !== JSON.stringify(manifest.versions) || JSON.stringify(deps.revisions) !== JSON.stringify(manifest.revisions))
        throw new Error('基础卡包或机制修订清单不完整');
      if (manifest.bindings && JSON.stringify(deps.bindings) !== JSON.stringify(manifest.bindings))
        throw new Error('卡包版本与历史幕绑定不一致');
      const refs: PackRef[] = manifest.bindings ?? manifest.versions.map(version => ({ id: manifest.pack, version }));
      for (const [i, ref] of refs.entries()) {
        const root = safe(work, 'packs/' + (manifest.bindings ? i : ref.version));
        const checked = checkPack(root);
        if (!checked.ok || checked.id !== ref.id || checked.version !== ref.version ||
            ref.reviewVersion && ref.reviewVersion !== checked.reviewVersion) throw new Error('备份基础卡包未通过校验 ' + ref.version);
        const existing = engine.packs.dir(ref.id, ref.version, ref.reviewVersion);
        if (existing && !checkPack(existing).ok) throw new Error('书库中的同版卡包无法通过校验 ' + ref.version);
      }
      if (manifest.prompt && engine.library.prompt(manifest.prompt.id) &&
          JSON.stringify(engine.library.prompt(manifest.prompt.id)) !== JSON.stringify(manifest.prompt)) manifest.prompt.id = randomUUID();
      tokens = fork(story, engine, id, title, manifest);
      check(story.db.db);
      story.db.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } finally { story.close(); }
    if (existsSync(target + '.db') || existsSync(target + '.files')) throw new Error('副本身份冲突');
    for (const version of manifest.bindings?.map((_, i) => String(i)) ?? manifest.versions) {
      const { report } = engine.packs.install(safe(work, 'packs/' + version));
      if (!report.ok) throw new Error(report.problems.map(item => item.message).join('；'));
    }
    const library = engine.library;
    library.db.exec('BEGIN IMMEDIATE');
    try {
      for (const token of tokens.values()) library.bindToken(token, id);
      restoreRelated(engine, manifest, id, work);
      walk(path.join(work, 'art'), manifest.bindings ? 'art' : manifest.pack, (sourceName, source) => {
        const name = manifest.bindings ? sourceName.slice(4) : sourceName;
        if (manifest.bindings && !manifest.bindings.some(ref => name.startsWith(ref.id + '/'))) throw new Error('画册归属不符');
        const dest = safe(engine.art.root, name);
        if (!existsSync(dest)) {
          mkdirSync(path.dirname(dest), { recursive: true });
          copyFileSync(source, dest, constants.COPYFILE_EXCL);
          installed.push(dest);
        }
      });
      const folder = path.join(work, 'story.files');
      if (existsSync(folder)) { renameSync(folder, target + '.files'); installed.push(target + '.files'); }
      renameSync(dbFile, target + '.db');
      installed.push(target + '.db');
      library.db.exec('COMMIT');
    } catch (error) {
      library.db.exec('ROLLBACK');
      for (const resource of installed.reverse()) rmSync(resource, { recursive: true, force: true });
      throw error;
    }
    return { id, warnings: manifest.warnings };
  } finally { rmSync(work, { recursive: true, force: true }); }
}
