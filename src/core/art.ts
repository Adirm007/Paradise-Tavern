/** The pictures and sounds a card has to show, from everywhere they can come from: written into the card, seen on its own page, worked out by an agent, brought in by the player. One question answers them all: this name, for this use. */
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { setImmediate as rest } from 'node:timers/promises';
import { gunzipSync, gzipSync } from 'node:zlib';
import { ART_ORIGINS, ArtIndex, artKey, hasPlace, kindOf, mimeFor, pathKey, readLabel, settle, stepsOf, type Art, type ArtAsk, type ArtOrigin, type ArtUse, type Sight } from '../shared/art';
import { scanArt, type CardArt } from './art-scan';
import { heldAsset } from './cues';
import type { LoadedPack } from './packs';
import { Refusal } from './refusal';
import { sniff, ZipFile } from './zip';

/** Raised whenever the scan learns to read something new, so what it found before is looked for again. */
const SCAN = 1;
export const ART_LIMIT = { files: 5000, file: 40_000_000, all: 1_500_000_000, seen: 3000, asked: 400 };

/** An answer: addresses to try in turn, the likeliest first. */
export interface ArtFound { name: string; who: string; use: ArtUse; origin: ArtOrigin; src: string[]; /** Where it lay in what it came from. */ path: string; mime: string; size: number; /** Only the card's way of writing addresses was followed; nobody has seen the picture yet. */ guessed?: true }
export interface ArtRow extends Omit<ArtFound, 'guessed'> { key: string; lot: string }
export interface ArtLot { id: string; title: string; count: number; size: number; at: number }
export interface ArtImport { id: string; title: string; state: 'running' | 'done' | 'failed'; done: number; total: number; kept: number; skipped: Record<string, number>; error: string }
export interface ArtView { uses: Partial<Record<ArtUse, number>>; people: number; /** How many the player left out. */ off: number; lots: ArtLot[]; missing: { name: string; use: ArtUse; at: number }[]; total: number; items: ArtRow[]; imports: ArtImport[] }

interface Shelf { rev: number; index: ArtIndex; card: CardArt; known: Set<string>; rows: Map<string, Row> }
interface Row extends Art { id: number; lot: string }

const facts = (art: Art): Omit<ArtFound, 'src'> => ({ name: art.name, who: art.who, use: art.use, origin: art.origin, path: art.path ?? '', mime: art.mime ?? '', size: art.size ?? 0 });
const FILE = /^art:([\p{L}\p{N}_][\p{L}\p{N}._-]*)\/([0-9a-f]{24}\.[a-z0-9]{2,5})$/u;
const SHARED = '_shared';
/** One name for one entry, so the player can put it elsewhere or leave it out. */
const keyOf = (art: Pick<Art, 'use' | 'who' | 'name' | 'src'>): string => createHash('sha1').update([art.use, artKey(art.who), artKey(art.name), art.src].join('\u0000')).digest('hex').slice(0, 20);

export class ArtStore {
  private readonly shelves = new Map<string, Shelf>();
  private readonly imports = new Map<string, ArtImport & { pack: string }>();
  /** Names already written down as wanting, so a page drawn over and over writes each only once. */
  private readonly told = new Set<string>();
  /** Cards about to be read. */
  private readonly underway = new Set<string>();

  constructor(private readonly db: DatabaseSync, readonly root: string) {
    const origins = ART_ORIGINS.filter((origin) => origin !== 'card').map((origin) => `'${origin}'`).join(', ');
    db.exec(`CREATE TABLE IF NOT EXISTS art_lots (id TEXT PRIMARY KEY, pack TEXT NOT NULL, title TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS art (
        id INTEGER PRIMARY KEY AUTOINCREMENT, pack TEXT NOT NULL, origin TEXT NOT NULL CHECK (origin IN (${origins})), use TEXT NOT NULL CHECK (use IN ('face', 'figure', 'sticker', 'picture', 'sound')),
        who TEXT NOT NULL, name TEXT NOT NULL, slot TEXT NOT NULL, src TEXT NOT NULL CHECK (src <> ''), path TEXT NOT NULL DEFAULT '', lot TEXT NOT NULL DEFAULT '', mime TEXT NOT NULL DEFAULT '', size INTEGER NOT NULL DEFAULT 0 CHECK (size >= 0), at INTEGER NOT NULL,
        CHECK (who <> '' OR name <> ''), UNIQUE (pack, origin, slot));
      CREATE INDEX IF NOT EXISTS art_src ON art (src);
      CREATE INDEX IF NOT EXISTS art_lot ON art (lot);
      CREATE TABLE IF NOT EXISTS art_off (pack TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY (pack, key)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS art_asked (pack TEXT NOT NULL, use TEXT NOT NULL, key TEXT NOT NULL, name TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (pack, use, key)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS art_bases (pack TEXT NOT NULL, base TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (pack, base)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS art_rev (pack TEXT PRIMARY KEY, n INTEGER NOT NULL) WITHOUT ROWID;`);
  }

  /** Counts the changes, whichever process made them. What is shared by all cards counts for each. */
  rev(pack: string): number { return Number((this.db.prepare("SELECT coalesce(sum(n), 0) AS n FROM art_rev WHERE pack IN (?, '')").get(pack) as { n: number }).n); }
  private moved(pack: string): void { this.db.prepare('INSERT INTO art_rev (pack, n) VALUES (?, 1) ON CONFLICT DO UPDATE SET n = n + 1').run(pack); }

  // -- What is there --------------------------------------------------------------------------------------

  private folder(pack: string): string { return path.join(this.root, pack || SHARED); }

  /** Where the reading of a card is kept, and the end of its name that older readings of the same version share. */
  private reading({ manifest: { id, version } }: LoadedPack): { file: string; tail: string } { const tail = `-${version.replace(/[^\w.+-]/g, '_')}.json.gz`; return { file: path.join(this.folder(id), `scan${SCAN}${tail}`), tail }; }
  /** Whether a card has been read through. If not it will be in a moment, which then counts as a change; nobody has to wait with a story in hand. */
  ready(pack: LoadedPack): boolean {
    const { id, version } = pack.manifest;
    const key = `${id}@${version}`;
    if (this.shelves.has(key) || existsSync(this.reading(pack).file)) return true;
    if (!this.underway.has(key)) { this.underway.add(key); setImmediate(() => { try { this.shelf(pack); this.moved(id); } catch (error) { process.stderr.write(`[paradise-tavern] art ${key}: ${(error as Error).stack ?? error}\n`); } finally { this.underway.delete(key); } }); }
    return false;
  }
  /** Reading a large card takes seconds, so what was found is kept beside its pictures. */
  private written(pack: LoadedPack): CardArt {
    const { file, tail } = this.reading(pack);
    const folder = path.dirname(file);
    try { const kept = JSON.parse(gunzipSync(readFileSync(file)).toString('utf8')) as { card: Omit<CardArt, 'inline'>; inline: [string, string, string][] }; return { ...kept.card, inline: new Map(kept.inline.map(([key, mime, data]) => [key, { mime, data: Buffer.from(data, 'base64') }])) }; } catch { /* not read yet */ }
    const text = (name: string) => readFileSync(path.join(pack.dir, name), 'utf8');
    const card = scanArt({
      scripts: pack.ui.scripts.map((item) => ({ title: item.title, code: text(item.file) })), rules: pack.regexes, files: pack.ui.assets, known: this.names(pack),
      bundles: pack.ui.bundles.map((item) => ({ title: item.key, value: JSON.parse(gunzipSync(readFileSync(path.join(pack.dir, item.file))).toString('utf8')) as unknown })),
      texts: [...pack.sections, ...pack.lore].map((item) => ({ title: item.title, text: item.text })).concat(pack.openings.map((item) => ({ title: item.title, text: item.raw }))),
    });
    const { inline, ...found } = card;
    try {
      mkdirSync(folder, { recursive: true });
      const next = `${file}.${process.pid}`;
      writeFileSync(next, gzipSync(JSON.stringify({ card: found, inline: [...inline].map(([key, item]) => [key, item.mime, item.data.toString('base64')]) })));
      renameSync(next, file);
      for (const old of readdirSync(folder)) if (/^scan\d+-/.test(old) && old.endsWith(tail) && old !== path.basename(file)) rmSync(path.join(folder, old), { force: true });
    } catch { /* read again next time */ }
    return card;
  }
  /** Whom and what the card talks about. */
  private names(pack: LoadedPack): string[] {
    return [String(pack.card.name ?? ''), pack.manifest.title, ...pack.lore.flatMap((item) => [item.title, ...item.title.split(/[\s|:：—–/【】[\]（）()\-_]+/), ...item.keys])].filter((name) => name.trim() && name.length <= 24);
  }

  private shelf(pack: LoadedPack | null): Shelf {
    const [id, key] = pack ? [pack.manifest.id, `${pack.manifest.id}@${pack.manifest.version}`] : ['', ''];
    const old = this.shelves.get(key);
    const rev = this.rev(id);
    if (old?.rev === rev) return old;
    const card = old?.card ?? (pack ? this.written(pack) : { arts: [], patterns: [], bases: [], inline: new Map() });
    const known = old?.known ?? new Set(pack ? this.names(pack).map(artKey) : []);
    const off = new Set((this.db.prepare("SELECT key FROM art_off WHERE pack = ? OR pack = ''").all(id) as { key: string }[]).map((row) => row.key));
    const rows = new Map<string, Row>();
    for (const row of this.db.prepare("SELECT * FROM art WHERE pack = ? OR pack = '' ORDER BY id").all(id) as Record<string, any>[]) { const art: Row = { id: Number(row.id), name: row.name, who: row.who, use: row.use, src: row.src, origin: row.origin, lot: row.lot, path: row.path, mime: row.mime, size: Number(row.size) }; rows.set(keyOf(art), art); }
    const list = [...rows.values(), ...card.arts].filter((art) => !off.has(keyOf(art)));
    const shelf: Shelf = { rev, index: new ArtIndex(list, card.patterns), card, known, rows };
    if (this.shelves.size > 5) this.shelves.delete(this.shelves.keys().next().value!);
    this.shelves.delete(key);
    this.shelves.set(key, shelf);
    return shelf;
  }
  index(pack: LoadedPack | null): ArtIndex { return this.shelf(pack).index; }

  /** Places that held what was looked for there, the last one first. */
  private bases(pack: string): string[] { return (this.db.prepare('SELECT base FROM art_bases WHERE pack = ? ORDER BY at DESC, base').all(pack) as { base: string }[]).map((row) => row.base); }
  /** Known once is enough: two places that both hold something would otherwise take turns for ever. */
  private lies(pack: string, base: string): void { if (this.bases(pack).includes(base)) return; this.db.prepare('INSERT INTO art_bases (pack, base, at) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET at = excluded.at').run(pack, base, Date.now()); this.moved(pack); }

  /** Where a picture may lie. A bare path is looked for among the player's files, then under every base the card knows, the ones that proved right first. */
  private places(pack: LoadedPack | null, src: string): string[] {
    if (hasPlace(src)) return [src];
    const { index, card } = this.shelf(pack);
    const kept = index.at(src);
    if (kept && hasPlace(kept.src)) return [kept.src];
    const steps = src.replace(/^\.?\/+/, '');
    // The original host's own folders are not on any site.
    if (/^user\//i.test(steps)) return [];
    return [...new Set([...this.bases(pack?.manifest.id ?? ''), ...card.bases])].slice(0, 12).map((base) => base + (/%[0-9a-f]{2}/i.test(steps) ? steps : encodeURI(steps)));
  }

  find(pack: LoadedPack | null, ask: ArtAsk, note = false): ArtFound | null {
    const { index } = this.shelf(pack);
    const art = index.find(ask);
    const src = art ? this.places(pack, art.src) : [];
    if (art && src.length) return { ...facts(art), src };
    const guesses = index.guess(ask);
    const real = guesses.map((guess) => index.at(guess)).find((found) => found && hasPlace(found.src));
    if (real) return { ...facts(real), src: [real.src] };
    const tries = [...new Set([...guesses.flatMap((guess) => this.places(pack, guess)), ...(/^(?!user\/)[^\s:]+\/[^:]+$/i.test(ask.name.replace(/^\.?\/+/, '')) && kindOf(ask.name) ? this.places(pack, ask.name) : [])])].slice(0, 12);
    if (note && !tries.length) this.want(pack, ask);
    return tries.length ? { name: ask.name, who: ask.who ?? '', use: ask.use, origin: 'card', path: '', mime: '', size: 0, src: tries, guessed: true } : null;
  }
  /** Remembered so the player can see what is still wanting. */
  want(pack: LoadedPack | null, { name, use }: ArtAsk): void {
    const [id, key] = [pack?.manifest.id ?? '', artKey(name)];
    const mark = [id, use, key].join('|');
    if (!key || name.length > 120 || this.told.has(mark)) return;
    this.told.add(mark);
    this.db.prepare('INSERT INTO art_asked (pack, use, key, name, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET at = excluded.at').run(id, use, key, name.trim(), Date.now());
  }

  /** How it went with an address that was only a guess: one that opened comes first next time, and so does the place it lies in. With none that opened, the picture is still wanting. */
  tried(pack: LoadedPack, src: string | null, ask?: ArtAsk): void {
    if (!src) { if (ask) this.want(pack, ask); return; }
    const { index, card } = this.shelf(pack);
    const { id } = pack.manifest;
    const base = card.bases.filter((item) => src.startsWith(item)).sort((a, b) => b.length - a.length)[0];
    if (base) this.lies(id, base);
    if (!ask) return;
    if (!index.find(ask)) this.note(pack, 'seen', { name: ask.use === 'face' ? '' : ask.name, who: ask.use === 'face' ? ask.name : ask.who ?? '', use: ask.use, src });
    this.db.prepare('DELETE FROM art_asked WHERE pack = ? AND use = ? AND key = ?').run(id, ask.use, artKey(ask.name));
    this.told.delete([id, ask.use, artKey(ask.name)].join('|'));
  }

  /** What an address of ours holds, all of it or a stretch. `thin` when it is the reduced copy that was asked for. */
  bytes(pack: LoadedPack | null, src: string, { small = false, from = 0, most = Infinity }: { small?: boolean; from?: number; most?: number } = {}): { data: Buffer; size: number; mime: string; thin?: true } {
    const own = FILE.exec(src);
    if (own) {
      const file = path.join(this.root, own[1]!, own[2]!);
      if (!existsSync(file)) throw new Refusal('这张图已经不在了');
      return small && existsSync(`${file}.small`) ? { ...stretch(`${file}.small`, from, most), mime: 'image/webp', thin: true } : { ...stretch(file, from, most), mime: mimeFor(file) };
    }
    if (src.startsWith('held:')) { const held = this.shelf(pack).card.inline.get(src) ?? heldAsset(src); if (!held) throw new Refusal('这张图要重新翻开故事才取得到'); return { data: held.data.subarray(from, from + most), size: held.data.length, mime: held.mime }; }
    if (src.startsWith('pack:') && pack) { const name = src.slice(5); const known = pack.ui.assets.find((item) => item.file === name); if (known) return { ...stretch(path.join(pack.dir, name), from, most), mime: known.mime || mimeFor(name) }; }
    throw new Refusal('没有这张图');
  }
  /** A reduced copy the panel made of one of our files, so lists of them open at once. */
  reduced(src: string, data: Buffer): void { const own = FILE.exec(src); if (!own || data.length > 400_000 || sniff(data)?.mime !== 'image/webp') return; const file = path.join(this.root, own[1]!, own[2]!); if (existsSync(file)) writeFileSync(`${file}.small`, data); }

  // -- What is added ----------------------------------------------------------------------------------------

  /** Keeps a file under what it holds, never under a name somebody chose. */
  private keep(pack: string, data: Buffer): { src: string; mime: string; size: number } {
    const kind = sniff(data);
    if (!kind) throw new Refusal('只收图片和声音');
    if (data.length > ART_LIMIT.file) throw new Refusal(`单个文件最大 ${ART_LIMIT.file / 1_000_000} MB`);
    const name = `${createHash('sha256').update(data).digest('hex').slice(0, 24)}.${kind.ext}`;
    const file = path.join(this.folder(pack), name);
    if (!existsSync(file)) { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, data); }
    return { src: `art:${pack || SHARED}/${name}`, mime: kind.mime, size: data.length };
  }
  private write(pack: string, origin: ArtOrigin, art: Pick<Art, 'use' | 'who' | 'name' | 'src'> & Partial<Pick<Art, 'path' | 'mime' | 'size'>>, lot = ''): void {
    const named = [art.use, artKey(art.who), artKey(art.name), ''].join('|');
    const slot = named + pathKey(art.path ?? '');
    // The player's last word on a name replaces what they said before, wherever that picture lay, and brings back what they had left out.
    const old = this.db.prepare(origin === 'player' ? 'DELETE FROM art WHERE pack = ? AND origin = ? AND substr(slot, 1, length(?)) = ? RETURNING src' : 'SELECT src FROM art WHERE pack = ? AND origin = ? AND length(?) > 0 AND slot = ?').all(pack, origin, named, origin === 'player' ? named : slot) as { src: string }[];
    if (origin === 'player') this.db.prepare('DELETE FROM art_off WHERE pack = ? AND key = ?').run(pack, keyOf(art));
    this.db.prepare(`INSERT INTO art (pack, origin, use, who, name, slot, src, path, lot, mime, size, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (pack, origin, slot) DO UPDATE SET who = excluded.who, name = excluded.name, src = excluded.src, path = excluded.path, lot = excluded.lot, mime = excluded.mime, size = excluded.size, at = excluded.at`)
      .run(pack, origin, art.use, art.who, art.name, slot, art.src, art.path ?? '', lot, art.mime ?? '', art.size ?? 0, Date.now());
    for (const { src } of old) if (src !== art.src) this.sweep(src);
    this.moved(pack);
  }
  /** A file nothing speaks of any more goes. */
  private sweep(src: string): void { const own = FILE.exec(src); if (!own || this.db.prepare('SELECT 1 FROM art WHERE src = ? LIMIT 1').get(src)) return; const file = path.join(this.root, own[1]!, own[2]!); rmSync(file, { force: true }); rmSync(`${file}.small`, { force: true }); }

  note(pack: LoadedPack | null, origin: ArtOrigin, art: Pick<Art, 'use' | 'who' | 'name' | 'src'>): void { if (art.who || art.name) this.write(pack?.manifest.id ?? '', origin, art); }
  /** A picture or a sound the player gives a name to. */
  give(pack: LoadedPack | null, art: Pick<Art, 'use' | 'who' | 'name'>, data: Buffer): string {
    if (!artKey(art.who) && !artKey(art.name)) throw new Refusal('先给它起个名字');
    const id = pack?.manifest.id ?? '';
    const file = this.keep(id, data);
    this.write(id, 'player', { ...art, ...file });
    return file.src;
  }
  /** Pictures the card's own page really showed, with what stood beside them. Only what nobody knew yet is written down. */
  saw(pack: LoadedPack, sights: readonly Sight[]): number {
    const { id } = pack.manifest;
    const { index, known } = this.shelf(pack);
    const fresh = new Map<string, Art>();
    for (const sight of sights) {
      if (!/^https?:\/\//i.test(sight.src) || sight.src.length > 600) continue;
      // An address that ends in a bare path the card wrote down tells where all the others lie.
      const steps = stepsOf(sight.src);
      const own = [4, 3, 2, 1].filter((size) => size <= steps.length).find((size) => { const bare = index.at(steps.slice(-size).join('/')); return bare && !hasPlace(bare.src) && stepsOf(bare.src).length === size; });
      if (own) this.lies(id, `${sight.src.replace(/[?#].*$/, '').split('/').slice(0, -own).join('/')}/`);
      // The name of its file alone is nothing anybody would ask for it by.
      const art = sight.labels.some((label) => readLabel(label).rest) ? settle(sight, 'seen', known) : null;
      if (!art) continue;
      const old = index.find({ name: art.name || art.who, use: art.use, ...(art.name && art.who ? { who: art.who } : {}) });
      if (old && (old.origin !== 'seen' || old.src === art.src) && old.use === art.use) continue;
      const slot = keyOf({ ...art, src: '' });
      if (!fresh.has(slot)) fresh.set(slot, art);
    }
    const count = Number((this.db.prepare("SELECT count(*) AS n FROM art WHERE pack = ? AND origin = 'seen'").get(id) as { n: number }).n);
    const taken = [...fresh.values()].slice(0, Math.max(0, ART_LIMIT.seen - count));
    for (const art of taken) this.write(id, 'seen', art);
    return taken.length;
  }

  // -- What the player changes ----------------------------------------------------------------------------------

  /** Says what a picture is instead of what it was taken for. */
  assign(pack: LoadedPack, key: string, art: Pick<Art, 'use' | 'who' | 'name'>): void {
    const { index } = this.shelf(pack);
    const old = index.list.find((item) => keyOf(item) === key);
    if (!old) throw new Refusal('这一张已经变了，请刷新再试');
    if (!artKey(art.who) && !artKey(art.name)) throw new Refusal('至少写一个名字');
    // It still lies where it lay, for whoever asks by path.
    this.write(pack.manifest.id, 'player', { ...art, src: old.src, path: old.path, mime: old.mime, size: old.size });
    if (keyOf({ ...art, src: old.src }) !== key) this.leave(pack, key);
  }
  /** Leaves an entry out from now on. What the player wrote themselves simply goes. */
  leave(pack: LoadedPack, key: string): void {
    const { id } = pack.manifest;
    const row = this.shelf(pack).rows.get(key);
    if (row?.origin === 'player') { this.db.prepare('DELETE FROM art WHERE id = ?').run(row.id); this.sweep(row.src); this.moved(id); }
    // The card or a gallery may have the very same one.
    if (this.index(pack).list.some((art) => keyOf(art) === key)) { this.db.prepare('INSERT OR IGNORE INTO art_off (pack, key) VALUES (?, ?)').run(id, key); this.moved(id); }
  }
  /** Everything the player left out comes back. */
  restore(pack: LoadedPack): void { this.db.prepare('DELETE FROM art_off WHERE pack = ?').run(pack.manifest.id); this.moved(pack.manifest.id); }

  view(pack: LoadedPack, ask: { use?: ArtUse; query?: string; lot?: string; offset?: number; limit?: number } = {}): ArtView {
    const { id } = pack.manifest;
    const { index, rows } = this.shelf(pack);
    const list = index.list;
    const uses: Partial<Record<ArtUse, number>> = {};
    for (const { use } of list) uses[use] = (uses[use] ?? 0) + 1;
    const wanted = artKey(ask.query ?? '');
    const lotOf = (art: Art) => (art as Row).lot ?? '';
    const shown = list.filter((art) => (!ask.use || art.use === ask.use) && (!ask.lot || lotOf(art) === ask.lot) && (!wanted || [art.name, art.who, ...(art.also ?? [])].some((name) => artKey(name).includes(wanted))));
    const lots = (this.db.prepare('SELECT l.id, l.title, l.at, count(a.id) AS count, coalesce(sum(a.size), 0) AS size FROM art_lots l LEFT JOIN art a ON a.lot = l.id WHERE l.pack = ? GROUP BY l.id ORDER BY l.at DESC').all(id) as Record<string, any>[]).map((row) => ({ id: row.id, title: row.title, at: Number(row.at), count: Number(row.count), size: Number(row.size) }));
    const missing = (this.db.prepare('SELECT name, use, at FROM art_asked WHERE pack = ? ORDER BY at DESC LIMIT ?').all(id, ART_LIMIT.asked) as Record<string, any>[]).map((row) => ({ name: row.name as string, use: row.use as ArtUse, at: Number(row.at) })).filter((item) => !index.find(item));
    const from = ask.offset ?? 0;
    return {
      uses, people: index.people().length, off: Number((this.db.prepare('SELECT count(*) AS n FROM art_off WHERE pack = ?').get(id) as { n: number }).n), lots, missing, total: shown.length, imports: [...this.imports.values()].filter((job) => job.pack === id).map(({ pack: _pack, ...job }) => job),
      items: shown.slice(from, from + (ask.limit ?? 60)).map((art) => ({ ...facts(art), key: keyOf(art), src: this.places(pack, art.src), lot: rows.get(keyOf(art))?.lot ?? '' })),
    };
  }

  // -- Whole galleries -------------------------------------------------------------------------------------------------

  /** Takes in a picture, a folder or a zip archive that lies on this machine. Works on its own; `imports` in the view tells how far it is. */
  bring(pack: LoadedPack, source: string, title = path.basename(source), done?: () => void): Promise<ArtImport> {
    const file = path.resolve(source);
    if (!existsSync(file)) throw new Refusal(`找不到 ${file}`);
    const { id } = pack.manifest;
    if ([...this.imports.values()].some((job) => job.pack === id && job.state === 'running')) throw new Refusal('上一个图包还在收，稍等它收完');
    const job: ArtImport & { pack: string } = { id: randomBytes(6).toString('hex'), pack: id, title, state: 'running', done: 0, total: 0, kept: 0, skipped: {}, error: '' };
    for (const [key, old] of this.imports) if (old.pack === id) this.imports.delete(key);
    this.imports.set(job.id, job);
    return this.takeIn(pack, file, job).then(() => { job.state = 'done'; }, (error: Error) => { job.state = 'failed'; job.error = error.message; }).then(() => { done?.(); const { pack: _pack, ...view } = job; return view; });
  }

  private async takeIn(pack: LoadedPack, file: string, job: ArtImport): Promise<void> {
    await rest();
    const skip = (why: string) => { job.skipped[why] = (job.skipped[why] ?? 0) + 1; };
    const zip = !statSync(file).isDirectory() && /\.(?:zip|cbz)$/i.test(file) ? new ZipFile(file) : null;
    try {
      const all = zip ? zip.entries().map((entry) => ({ name: entry.name, size: entry.size, read: () => zip.read(entry, ART_LIMIT.file) })) : statSync(file).isDirectory() ? filesIn(file) : [{ name: path.basename(file), size: statSync(file).size, read: () => readFileSync(file) }];
      const usable = all.filter((item) => { if (/(?:^|[\\/])(?:__MACOSX|\.(?!\.?[\\/])|Thumbs\.db|desktop\.ini)/i.test(item.name)) return false; if (kindOf(item.name) === 'video' || !kindOf(item.name)) { skip('不是图片或声音'); return false; } if (item.size > ART_LIMIT.file) { skip('单个太大'); return false; } return true; });
      if (!usable.length) throw new Refusal('里面没有图片，也没有声音');
      const { known } = this.shelf(pack);
      const lead = leadOf(usable.map((item) => item.name), known);
      // A folder most of it lies in is the gallery itself, not somebody in it.
      const inside = new Map<string, number>();
      for (const { name } of usable) for (const step of new Set(stepsOf(name).slice(lead, -1))) inside.set(artKey(step), (inside.get(artKey(step)) ?? 0) + 1);
      const shelves = new Set([...inside].filter(([key, count]) => count > 1 && count > usable.length / 2 && !known.has(key)).map(([key]) => key));
      job.total = Math.min(usable.length, ART_LIMIT.files);
      if (usable.length > ART_LIMIT.files) job.skipped['张数超出上限'] = usable.length - ART_LIMIT.files;
      this.db.prepare('INSERT INTO art_lots (id, pack, title, at) VALUES (?, ?, ?, ?)').run(job.id, pack.manifest.id, job.title, Date.now());
      let room = ART_LIMIT.all;
      for (const item of usable.slice(0, ART_LIMIT.files)) {
        const where = stepsOf(item.name).slice(lead).join('/');
        if (room > 0) try {
          const data = item.read();
          // Whatever was unpacked counts, kept or not: an archive made to swell runs out of room like any other.
          room -= data.length;
          const kept = this.keep(pack.manifest.id, data);
          const art = settle({ src: kept.src, path: where, labels: [] }, 'given', known, shelves);
          this.write(pack.manifest.id, 'given', { use: kept.mime.startsWith('audio/') ? 'sound' : art?.use === 'sound' ? 'picture' : art?.use ?? 'picture', who: art?.who ?? '', name: art?.name || (art?.who ? '' : stepsOf(where).at(-1) ?? where), path: where, ...kept }, job.id);
          job.kept += 1;
        } catch (error) { skip(error instanceof Refusal ? '内容不是图片或声音' : (error as Error).message.slice(0, 40)); } else skip('总大小超出上限');
        job.done += 1;
        if (job.done % 8 === 0) await rest();
      }
      if (!job.kept) throw new Refusal('一张也没有收进来');
      this.db.prepare('DELETE FROM art_lots WHERE pack = ? AND NOT EXISTS (SELECT 1 FROM art WHERE lot = art_lots.id)').run(pack.manifest.id);
    } finally { zip?.close(); }
  }

  /** Takes a gallery out again, files and all. */
  forget(pack: string, lot: string): number {
    const rows = this.db.prepare('SELECT id, src FROM art WHERE pack = ? AND lot = ?').all(pack, lot) as { id: number; src: string }[];
    this.db.prepare('DELETE FROM art WHERE pack = ? AND lot = ?').run(pack, lot);
    this.db.prepare('DELETE FROM art_lots WHERE pack = ? AND id = ?').run(pack, lot);
    for (const { src } of rows) this.sweep(src);
    this.moved(pack);
    return rows.length;
  }
  /** Nothing of a card is left on the shelf and no story needs it: its pictures go with it. */
  forgetAll(pack: string): void {
    if (!pack) return;
    for (const table of ['art', 'art_lots', 'art_off', 'art_asked', 'art_bases']) this.db.prepare(`DELETE FROM ${table} WHERE pack = ?`).run(pack);
    rmSync(this.folder(pack), { recursive: true, force: true });
    this.shelves.clear();
    this.told.clear();
    this.moved(pack);
  }
}

function stretch(file: string, from: number, most: number): { data: Buffer; size: number } {
  const { size } = statSync(file);
  const data = Buffer.alloc(Math.max(0, Math.min(most, size - from)));
  const handle = openSync(file, 'r');
  try { return { data: data.subarray(0, readSync(handle, data, 0, data.length, from)), size }; } finally { closeSync(handle); }
}
/** Folders everything lies in say nothing about any one picture, unless they name a use or somebody. */
function leadOf(names: readonly string[], known: ReadonlySet<string>): number {
  const paths = names.map((name) => stepsOf(name));
  let lead = 0;
  while (paths.every((steps) => steps.length > lead + 1 && steps[lead] === paths[0]![lead]) && !readLabel(paths[0]![lead]!).use && !known.has(artKey(paths[0]![lead]!))) lead += 1;
  return lead;
}
function filesIn(root: string): { name: string; size: number; read: () => Buffer }[] {
  const out: { name: string; size: number; read: () => Buffer }[] = [];
  const walk = (dir: string, depth: number): void => {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      if (out.length > ART_LIMIT.files * 4) return;
      const file = path.join(dir, item.name);
      // Links may lead anywhere; only what really lies in the folder was offered.
      if (lstatSync(file).isSymbolicLink()) continue;
      if (item.isDirectory()) { if (depth < 8) walk(file, depth + 1); } else if (item.isFile()) out.push({ name: path.relative(root, file), size: statSync(file).size, read: () => readFileSync(file) });
    }
  };
  walk(root, 0);
  return out;
}
