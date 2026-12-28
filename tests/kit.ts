/** Shared by the test files: temporary folders, one compile per card, and a player plus agent in one call. */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after } from 'node:test';
import { ParadiseEngine, type CommitInput } from '../src/core/engine';
import type { Mod } from '../src/core/mods';
import type { Story } from '../src/core/story';
import { checkPack, type GateReport } from '../src/shared/gate';
import { PACK_FILES, type LedgerRecord } from '../src/shared/pack';
import { readCard } from '../src/transpiler/card-reader';
import { compileCard, writePack, type CompiledPack } from '../src/transpiler/compile';
import type { Overlay } from '../src/transpiler/overlay';
import { writeCards } from './cards';

const made: string[] = [];
const opened: ParadiseEngine[] = [];
export const tempDir = (name: string): string => { const dir = mkdtempSync(path.join(os.tmpdir(), `paradise-${name}-`)); made.push(dir); return dir; };
/** Whatever still holds a file in those folders, and has to let go before they are removed. */
export const holding: (() => Promise<unknown>)[] = [];
after(async () => { for (const engine of opened) try { engine.close(); } catch { /* already closed by the test */ } await Promise.all(holding.map((letGo) => letGo())); for (const dir of made) try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 }); } catch { /* the system clears its temp folder */ } });

const cardsDir = tempDir('cards');
export const files = writeCards(cardsDir);
export type CardName = 'harbor' | 'radio' | 'atelier' | 'letters' | 'arena' | 'observatory' | 'phone' | 'tram' | 'album' | 'town' | 'gallery' | 'chatter';
export interface Built { pack: CompiledPack; dir: string; gate: GateReport; ledger: LedgerRecord[] }
const packsOut = tempDir('packs');
const cache = new Map<string, Promise<Built>>();

export async function buildFrom(sources: string[], id: string, overlay?: Overlay): Promise<Built> {
  const pack = await compileCard(readCard(sources), { id, overlay });
  const dir = writePack(pack, overlay ? tempDir('overlay') : packsOut);
  return { pack, dir, gate: checkPack(dir), ledger: readFileSync(path.join(dir, PACK_FILES.ledger), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as LedgerRecord) };
}
export const build = (name: CardName): Promise<Built> => { let found = cache.get(name); if (!found) { found = buildFrom(name === 'letters' ? [files.letters, files.preset] : [files[name]], name); cache.set(name, found); } return found; };

export const engineWith = (...names: CardName[]): Promise<ParadiseEngine> => pluggedWith([], ...names);
export async function pluggedWith(mods: readonly Mod[], ...names: CardName[]): Promise<ParadiseEngine> {
  const engine = new ParadiseEngine(tempDir('data'), mods);
  opened.push(engine);
  for (const name of names) { const { dir } = await build(name); const { report } = engine.packs.install(dir); if (!report.ok) throw new Error(JSON.stringify(report.problems)); }
  return engine;
}

export async function newStory(engine: ParadiseEngine, packId: string, openingId?: string, user = '林越'): Promise<Story> { const { id } = await engine.createStory({ packId, openingId, user }); return engine.story(id); }

export interface Played { packet: string; receipt: string; turn: number; token: string; ctx: string; pages: number }
/** The player writes an action; the agent reads every page and commits. */
export async function play(engine: ParadiseEngine, story: Story, action: string, commit: Omit<CommitInput, 'token' | 'ctx'>, options: { ctx?: string; base?: number; swipeOf?: number } = {}): Promise<Played> {
  const { token } = engine.stage(story, { action, base: options.base, swipeOf: options.swipeOf });
  const begun = await engine.begin({ token, ctx: options.ctx ?? (story.db.meta().last_ctx_token || undefined) });
  let packet = begun.text;
  for (let page = 2; page <= begun.pages; page += 1) packet += `\n${engine.more(token, page).text}`;
  const done = await engine.commit({ token, ctx: begun.ctx, ...commit });
  return { packet, receipt: done.text, turn: done.turn, token, ctx: begun.ctx, pages: begun.pages };
}
