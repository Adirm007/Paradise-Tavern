/**
 * Cross-card affinity bridge for the chat plugin.
 * Discovers each card's authoritative affinity field automatically (skipping derived summaries
 * and internal scratch stores), applies natural diminishing-returns pulse accumulation plus
 * milestone breakthroughs, and settles through engine.patchHeld so card rules stay intact.
 */
import type { At } from '../../core/mods';
import { parsePath, readPath } from '../../shared/logic';
import type { Story } from '../../core/story';

export type AffinityMode = 'smart' | 'open' | 'gentle' | 'off';

export interface AffinityTarget {
  who: string;
  path: string[];
  value: number;
  min: number;
  max: number;
  field: string;
}

export interface AffinityRecord {
  id: number;
  who: string;
  kind: 'pulse' | 'milestone';
  units: number;
  delta: number;
  accAfter: number;
  reason: string;
  clock: string;
  at: number;
  born: number;
}

export interface AffinityRequest {
  who: string;
  kind: 'pulse' | 'milestone';
  units: number;
  reason: string;
  clock?: string;
}

export interface AffinityOutcome {
  applied: boolean;
  delta: number;
  before?: number;
  after?: number;
  acc: number;
  path?: string[];
  note: string;
}

export const AFFINITY_TABLES = `
CREATE TABLE IF NOT EXISTS chat_affinity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  who TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('pulse', 'milestone')),
  units INTEGER NOT NULL,
  delta INTEGER NOT NULL DEFAULT 0,
  acc_after INTEGER NOT NULL DEFAULT 0,
  reason TEXT NOT NULL DEFAULT '',
  clock TEXT NOT NULL DEFAULT '',
  at INTEGER NOT NULL,
  born_turn INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_affinity_who ON chat_affinity (who, born_turn, id);`;

const PRIMARY_KEY = /^(?:好感度|好感|affinity|affection|favor|favorability|liking)$/i;
const SECONDARY_KEY = /^(?:亲密度|羁绊值|羁绊度|信赖度|信任度|爱意|倾心度|心动值|关系度|intimacy|bond|trust|love)$/i;
const CONTAINER_KEY = /^(?:角色列表|所有角色|角色|人物列表|人物|攻略对象|联系人|同伴|伙伴|在场角色|characters?|chars?|npcs?|cast|roster|relationships?|companions?|heroines?)$/i;
const SKIP_KEY = /^(?:\$vars|\$meta|系统|system|总览|羁绊总览|overview|summary|cache|ui|view|derived|meta|temp|最近交锋|任务|本地委托|地图|游戏时间|时间|世界状态机|情报档案|限知视图)$/i;
const PLAYER_KEY = /^(?:主角|玩家|主人公|player|protagonist|hero|user|mc)$/i;
const NAME_KEYS = ['姓名', '名字', '角色名', '显示名', '真名', '名称', 'name', 'title'] as const;

const isDict = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const plain = (text: string) => text.toLowerCase().replace(/[\s·・.。\-—_「」“”"'()（）]/g, '');
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, Math.round(n)));

export function affinityMode(settings: Record<string, unknown>): AffinityMode {
  const value = String(settings.affinity ?? 'smart');
  return value === 'off' || value === 'gentle' || value === 'open' ? value : 'smart';
}

function derivedPrefixes(at: At): string[][] {
  const out: string[][] = [];
  for (const mech of at.pack.mechanisms ?? []) {
    for (const rule of mech.rules ?? []) {
      if (rule.kind !== 'derive') continue;
      for (const eff of rule.effects ?? []) {
        if (eff.path?.length) out.push(eff.path);
      }
    }
  }
  return out;
}

function isDerived(path: readonly string[], prefixes: readonly string[][]): boolean {
  return prefixes.some((prefix) => prefix.length <= path.length && prefix.every((seg, idx) => path[idx] === seg));
}

function detectBounds(at: At, field: string, siblings: readonly number[], current: number): { min: number; max: number } {
  let min: number | undefined;
  let max: number | undefined;
  for (const mech of at.pack.mechanisms ?? []) {
    for (const action of mech.actions ?? []) {
      const props = (action.parameters as { properties?: Record<string, { minimum?: number; maximum?: number }> } | undefined)?.properties;
      if (!props) continue;
      for (const [key, schema] of Object.entries(props)) {
        if (!schema || typeof schema !== 'object') continue;
        if (key === field || PRIMARY_KEY.test(key) || (SECONDARY_KEY.test(field) && SECONDARY_KEY.test(key))) {
          if (typeof schema.minimum === 'number' && Number.isFinite(schema.minimum)) min = min === undefined ? schema.minimum : Math.min(min, schema.minimum);
          if (typeof schema.maximum === 'number' && Number.isFinite(schema.maximum)) max = max === undefined ? schema.maximum : Math.max(max, schema.maximum);
        }
      }
    }
  }
  const all = [...siblings, current].filter((n) => Number.isFinite(n));
  const lowest = all.length ? Math.min(...all) : 0;
  const highest = all.length ? Math.max(...all) : 0;
  const resolvedMin = min ?? (lowest < 0 ? -100 : 0);
  const resolvedMax = max ?? (highest > 100 ? Math.max(1000, Math.ceil(highest / 100) * 100) : 100);
  return { min: Math.min(resolvedMin, lowest), max: Math.max(resolvedMax, highest) };
}

function fieldWeight(key: string): number {
  if (PRIMARY_KEY.test(key)) return 3;
  if (SECONDARY_KEY.test(key)) return 2;
  return 0;
}

function aliasesFor(at: At, who: string): Set<string> {
  const canonical = at.story.memory.called(at.head, who);
  const set = new Set<string>([plain(who), plain(canonical)]);
  const graph = at.story.memory.graph(at.head);
  for (const node of graph.nodes) {
    if (plain(node.name) === plain(canonical) || node.aliases.some((a) => plain(a) === plain(canonical))) {
      set.add(plain(node.name));
      for (const alias of node.aliases) set.add(plain(alias));
    }
  }
  set.delete('');
  return set;
}

function customTarget(at: At, tree: unknown, who: string, template: string): AffinityTarget | null {
  const raw = template.trim();
  if (!raw) return null;
  const canonical = at.story.memory.called(at.head, who);
  const variants = [...new Set([who, canonical])];
  for (const name of variants) {
    const filled = raw.replace(/\{(?:name|who|角色|姓名)\}/gi, name);
    const path = parsePath(filled);
    const value = readPath(tree, path);
    if (typeof value === 'number' && Number.isFinite(value)) {
      const field = path.at(-1) ?? '好感度';
      const { min, max } = detectBounds(at, field, [value], value);
      return { who: canonical, path, value, min, max, field };
    }
  }
  return null;
}

/** Locate the authoritative affinity field for one character on the current branch. */
export function findAffinity(at: At, who: string): AffinityTarget | null {
  if (!at.head || !who) return null;
  const tree = at.story.state(at.head);
  if (!isDict(tree)) return null;
  const override = typeof at.settings.affinityPath === 'string' ? at.settings.affinityPath.trim() : '';
  if (override) return customTarget(at, tree, who, override);

  const canonical = at.story.memory.called(at.head, who);
  const names = aliasesFor(at, who);
  const derived = derivedPrefixes(at);
  const candidates: { score: number; path: string[]; value: number; field: string; siblings: number[] }[] = [];

  const matchesName = (key: string, obj?: Record<string, unknown>): boolean => {
    if (names.has(plain(key))) return true;
    if (!obj) return false;
    return NAME_KEYS.some((k) => typeof obj[k] === 'string' && names.has(plain(obj[k] as string)));
  };

  const inspectDict = (node: Record<string, unknown>, path: string[], inContainer: boolean, underPlayer: boolean) => {
    const entries = Object.entries(node);
    // Pattern 1: Character dictionary { [charKey]: { 好感度: number, ... } }
    for (const [key, child] of entries) {
      if (SKIP_KEY.test(key)) continue;
      const nextPath = [...path, key];
      if (isDerived(nextPath, derived)) continue;
      if (isDict(child) && !PLAYER_KEY.test(key) && matchesName(key, child)) {
        const siblingNums = (field: string) => entries.flatMap(([, sib]) => (isDict(sib) && typeof sib[field] === 'number' && Number.isFinite(sib[field] as number) ? [sib[field] as number] : []));
        for (const [fk, fv] of Object.entries(child)) {
          const w = fieldWeight(fk);
          if (w > 0 && typeof fv === 'number' && Number.isFinite(fv)) {
            candidates.push({ score: 100 + w * 10 + (inContainer ? 20 : 0) - path.length * 2, path: [...nextPath, fk], value: fv, field: fk, siblings: siblingNums(fk) });
          }
        }
      }
    }
    // Pattern 2: Flat map { 好感度: { [charKey]: number } }
    const last = path.at(-1) ?? '';
    const mapWeight = fieldWeight(last);
    if (mapWeight > 0 && !underPlayer) {
      const siblingNums = entries.flatMap(([, v]) => (typeof v === 'number' && Number.isFinite(v) ? [v] : []));
      for (const [key, child] of entries) {
        if (typeof child === 'number' && Number.isFinite(child) && matchesName(key)) {
          candidates.push({ score: 75 + mapWeight * 10 - path.length * 2, path: [...path, key], value: child, field: last, siblings: siblingNums });
        }
      }
    }
    // Recurse into sub-objects and arrays
    for (const [key, child] of entries) {
      if (SKIP_KEY.test(key)) continue;
      const nextPath = [...path, key];
      if (isDerived(nextPath, derived)) continue;
      const isPlayer = underPlayer || PLAYER_KEY.test(key);
      if (Array.isArray(child)) {
        const siblingNums = (field: string) => child.flatMap((item) => (isDict(item) && typeof item[field] === 'number' && Number.isFinite(item[field] as number) ? [item[field] as number] : []));
        child.forEach((item, index) => {
          if (!isDict(item) || !matchesName('', item)) return;
          for (const [fk, fv] of Object.entries(item)) {
            const w = fieldWeight(fk);
            if (w > 0 && typeof fv === 'number' && Number.isFinite(fv)) {
              candidates.push({ score: 90 + w * 10 + (CONTAINER_KEY.test(key) ? 20 : 0) - path.length * 2, path: [...nextPath, String(index), fk], value: fv, field: fk, siblings: siblingNums(fk) });
            }
          }
        });
      } else if (isDict(child)) {
        inspectDict(child, nextPath, inContainer || CONTAINER_KEY.test(key), isPlayer);
      } else if (!isPlayer && typeof child === 'number' && Number.isFinite(child)) {
        // Pattern 4: Single-character card top-level affinity field
        const w = fieldWeight(key);
        if (w > 0 && (plain(canonical) === plain(at.cast.char) || !at.cast.char)) {
          candidates.push({ score: 40 + w * 10 - path.length * 2, path: nextPath, value: child, field: key, siblings: [child] });
        }
      }
    }
  };

  inspectDict(tree, [], false, false);
  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0];
  if (!best) return null;
  const { min, max } = detectBounds(at, best.field, best.siblings, best.value);
  return { who: canonical, path: best.path, value: best.value, min, max, field: best.field };
}

/** Discover affinity targets for a list of contact names (used in panel snapshot and settings). */
export function listAffinities(at: At, names: readonly string[]): AffinityTarget[] {
  if (!at.head || !at.settings.state || affinityMode(at.settings) === 'off') return [];
  const seen = new Set<string>();
  const out: AffinityTarget[] = [];
  for (const name of names) {
    const found = findAffinity(at, name);
    if (!found) continue;
    const key = found.path.join('\u0000');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(found);
  }
  return out;
}

export class AffinityLedger {
  constructor(private readonly story: Story, private readonly head: number) {}
  private get db() { return this.story.db; }
  private same = (name: string) => this.story.memory.called(this.head, name);
  private ensure() { this.db.db.exec(AFFINITY_TABLES); }

  rows(who: string): AffinityRecord[] {
    this.ensure();
    this.db.useBranch(this.head);
    const target = this.same(who);
    return this.db.all(
      'SELECT a.* FROM chat_affinity a JOIN chain c ON c.id = a.born_turn ORDER BY c.depth, a.at, a.id',
    ).flatMap((row): AffinityRecord[] => {
      const name = this.same(String(row.who));
      if (name !== target) return [];
      return [{
        id: Number(row.id),
        who: name,
        kind: row.kind === 'milestone' ? 'milestone' : 'pulse',
        units: Number(row.units),
        delta: Number(row.delta),
        accAfter: Number(row.acc_after),
        reason: String(row.reason),
        clock: String(row.clock),
        at: Number(row.at),
        born: Number(row.born_turn),
      }];
    });
  }

  record(item: Omit<AffinityRecord, 'id'>): AffinityRecord {
    this.ensure();
    const who = this.same(item.who);
    const id = this.db.run(
      'INSERT INTO chat_affinity (who, kind, units, delta, acc_after, reason, clock, at, born_turn) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      who, item.kind, item.units, item.delta, item.accAfter, item.reason, item.clock, item.at, item.born,
    );
    return { ...item, id, who };
  }
}

/** Compact summary handed to a character's own private chat brief so they stay grounded in the relationship stage. */
export function affinitySummary(at: At, who: string) {
  const mode = affinityMode(at.settings);
  if (!at.settings.state || mode === 'off') return null;
  const target = findAffinity(at, who);
  if (!target) return null;
  const history = new AffinityLedger(at.story, at.head).rows(who);
  const recent = history.slice(-3).map((r) => ({
    类型: r.kind === 'milestone' ? '节点' : '日常',
    变动: r.delta,
    原因: r.reason || undefined,
  }));
  return {
    当前值: target.value,
    范围: `${target.min}~${target.max}`,
    模式: mode,
    近期记录: recent.length ? recent : undefined,
  };
}

/**
 * Settle one affinity pulse or emotional milestone.
 * Uses smooth diminishing returns for routine chat (never a jarring "anti-addiction" brick wall)
 * while allowing genuine soul-deep talks or confessions to land with real weight.
 */
export async function applyAffinity(at: At, req: AffinityRequest, now = Date.now()): Promise<AffinityOutcome> {
  const mode = affinityMode(at.settings);
  if (!at.settings.state || mode === 'off') {
    return { applied: false, delta: 0, acc: 0, note: '未启用通讯好感联动' };
  }
  const target = findAffinity(at, req.who);
  if (!target) {
    return { applied: false, delta: 0, acc: 0, note: `未在当前卡状态树中找到 ${req.who} 的好感字段` };
  }
  const ledger = new AffinityLedger(at.story, at.head);
  const history = ledger.rows(target.who);
  const prevAcc = history.at(-1)?.accAfter ?? 0;
  const sameTurn = history.filter((r) => r.born === at.head);
  const turnGain = sameTurn.reduce((sum, r) => sum + (r.delta > 0 ? r.delta : 0), 0);
  const turnPulseWins = sameTurn.filter((r) => r.kind === 'pulse' && r.delta > 0).length;

  const customCap = Number(at.settings.affinityCap ?? 0);
  const posCap = customCap > 0
    ? customCap
    : mode === 'gentle' ? 4 : mode === 'smart' ? 12 : Number.POSITIVE_INFINITY;

  let acc = prevAcc;
  let delta = 0;
  let units = Math.round(req.units);

  if (req.kind === 'pulse') {
    units = clamp(units, -3, 2);
    if (units === 0) return { applied: false, delta: 0, acc, note: '无波动' };
    acc += units;
    const baseNeed = mode === 'open' ? 2 : mode === 'gentle' ? 4 : 3;
    const highStage = mode !== 'open' && target.value >= 80 ? 1 : 0;
    const diminishing = mode === 'open' ? 0 : Math.min(3, turnPulseWins);
    const posNeed = baseNeed + highStage + diminishing;
    const negNeed = mode === 'gentle' ? 3 : 2;
    if (acc >= posNeed) {
      delta = 1;
      acc -= posNeed;
    } else if (acc <= -negNeed) {
      delta = -1;
      acc += negNeed;
    }
  } else {
    const maxPos = mode === 'open' ? 10 : mode === 'gentle' ? 4 : 6;
    const maxNeg = mode === 'open' ? 10 : mode === 'gentle' ? 6 : 8;
    units = units > 0 ? clamp(units, 1, maxPos) : units < 0 ? -clamp(Math.abs(units), 1, maxNeg) : 0;
    if (units === 0) return { applied: false, delta: 0, acc, note: '无波动' };
    // Deduplicate back-to-back duplicate milestone writes within 3 minutes with matching reason.
    const lastMilestone = [...sameTurn].reverse().find((r) => r.kind === 'milestone' && Math.sign(r.delta) === Math.sign(units));
    const dup = lastMilestone && (now - lastMilestone.at < 180_000) && (
      !req.reason || plain(lastMilestone.reason) === plain(req.reason)
    );
    if (dup) {
      return { applied: false, delta: 0, acc, note: `相近情感节点已结算，本次不重复叠加` };
    }
    delta = units;
    if (delta > 0 && acc < 0) acc = 0;
    if (delta < 0 && acc > 0) acc = 0;
  }

  if (delta > 0 && Number.isFinite(posCap)) {
    const room = Math.max(0, posCap - turnGain);
    delta = Math.min(delta, room);
  }

  const nextValue = clamp(target.value + delta, target.min, target.max);
  const actualDelta = nextValue - target.value;

  if (actualDelta !== 0) {
    if (at.head !== at.story.head || at.story.waiting()) {
      ledger.record({ who: target.who, kind: req.kind, units, delta: 0, accAfter: acc, reason: req.reason, clock: req.clock ?? '', at: now, born: at.head });
      return { applied: false, delta: 0, acc, path: target.path, note: '故事正在换幕，好感暂未写入状态树' };
    }
    try {
      await at.engine.patchHeld(at.story, [{ op: 'set', path: target.path, value: nextValue }], 'agent', '通讯好感');
    } catch (error) {
      ledger.record({ who: target.who, kind: req.kind, units, delta: 0, accAfter: prevAcc, reason: req.reason, clock: req.clock ?? '', at: now, born: at.head });
      return { applied: false, delta: 0, acc: prevAcc, path: target.path, note: `好感写入被卡内规则拒绝：${(error as Error).message}` };
    }
  }

  ledger.record({ who: target.who, kind: req.kind, units, delta: actualDelta, accAfter: acc, reason: req.reason, clock: req.clock ?? '', at: now, born: at.head });
  if (actualDelta !== 0) {
    const sign = actualDelta > 0 ? `+${actualDelta}` : String(actualDelta);
    return { applied: true, delta: actualDelta, before: target.value, after: nextValue, acc, path: target.path, note: `${target.who} ${target.field} ${target.value}→${nextValue}（${sign}）` };
  }
  return { applied: false, delta: 0, acc, path: target.path, note: `${target.who} 心意蓄力中（当前 ${acc}）` };
}
