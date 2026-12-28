/** Card replacement rules, applied the way the original host orders and filters them. Shared by engine and page. */
import type { RegexRecord } from './pack';

export interface RewriteNames { user: string; char: string }
export interface FoundMatch { index: number; text: string; groups: (string | undefined)[]; named: Record<string, string | undefined> | null }
export type Matcher = (text: string, regex: RegExp) => FoundMatch[];

export const PLACEMENT = { user: 1, reply: 2, slash: 3, lore: 5, reasoning: 6 } as const;

export function compileFind(find: string): { regex: RegExp | null; error: string | null } {
  const slashed = /^\/([\s\S]+)\/([a-z]*)$/i.exec(find);
  try {
    return { regex: slashed ? new RegExp(slashed[1]!, slashed[2]) : new RegExp(find), error: null };
  } catch (error) {
    return { regex: null, error: (error as Error).message };
  }
}

export const fillNames = (text: string, names: RewriteNames): string => text.replace(/\{\{user\}\}|<user>/gi, () => names.user).replace(/\{\{char\}\}|<(?:char|bot)>/gi, () => names.char);
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

export const directMatcher: Matcher = (text, regex) => {
  const out: FoundMatch[] = [];
  text.replace(regex, (...args: unknown[]) => {
    const named = typeof args.at(-1) === 'object' ? (args.pop() as Record<string, string | undefined>) : null;
    out.push({ index: args.at(-2) as number, text: args[0] as string, groups: args.slice(1, -2) as (string | undefined)[], named });
    return '';
  });
  return out;
};

/** Rules that act on a message at the given distance from the newest one. */
export function selectRules(rules: readonly RegexRecord[], use: { layer: 'display' | 'prompt' | 'store'; placement: number; depth?: number }): RegexRecord[] {
  return rules.filter((rule) => {
    if (!rule.enabled || !rule.placement.includes(use.placement)) return false;
    if (use.layer === 'store' ? rule.scope !== 'store' : rule.scope !== use.layer && rule.scope !== 'both') return false;
    if (use.layer === 'store' || use.depth === undefined) return true;
    return !(rule.minDepth !== null && rule.minDepth >= -1 && use.depth < rule.minDepth) && !(rule.maxDepth !== null && rule.maxDepth >= 0 && use.depth > rule.maxDepth);
  });
}

/** What a rule looks for once names are filled in; null when its author wrote a pattern no engine accepts. */
export const findOf = (rule: RegexRecord, names: RewriteNames): RegExp | null => compileFind(rule.substitute === 1 ? fillNames(rule.find, names) : rule.substitute === 2 ? fillNames(rule.find, { user: escape(names.user), char: escape(names.char) }) : rule.find).regex;

/** What a rule writes in place of one match. */
export function writerOf(rule: RegexRecord, names: RewriteNames): (found: FoundMatch) => string {
  const template = rule.replace.replace(/\{\{match\}\}/gi, '$0');
  const trims = rule.trim.map((item) => fillNames(item, names)).filter(Boolean);
  const trimmed = (value: string | undefined) => trims.reduce((all, item) => all.replaceAll(item, ''), value ?? '');
  return (found) => fillNames(template.replace(/\$(\d+)|\$<([^>]+)>/g, (_all, number: string | undefined, name: string | undefined) => trimmed(number !== undefined ? (Number(number) === 0 ? found.text : found.groups[Number(number) - 1]) : found.named?.[name!])), names);
}

export function applyRule(text: string, rule: RegexRecord, names: RewriteNames, match: Matcher = directMatcher): string {
  const regex = findOf(rule, names);
  const matches = regex ? match(text, regex) : [];
  if (!matches.length) return text;
  const write = writerOf(rule, names);
  let out = '';
  let at = 0;
  for (const found of matches) {
    out += text.slice(at, found.index) + write(found);
    at = found.index + found.text.length;
  }
  return out + text.slice(at);
}

export const applyRules = (text: string, rules: readonly RegexRecord[], names: RewriteNames, match?: Matcher): string => rules.reduce((all, rule) => applyRule(all, rule, names, match), text);
