/** Card authors write the patterns; only catastrophic-backtracking patterns run under a VM guard, and failures are reported rather than swallowed. */
import vm from 'node:vm';
import { isRiskyRegex } from '../shared/logic';
import { directMatcher, type FoundMatch, type Matcher } from '../shared/rewrite';

export interface MatchDiagnostic { pattern: string; flags: string; message: string; at: number }

const context = vm.createContext(vm.constants.DONT_CONTEXTIFY as unknown as object, { codeGeneration: { strings: false, wasm: false } });
const script = new vm.Script(`(() => { const { text, source, flags } = JSON.parse(input); const out = [];
  text.replace(new RegExp(source, flags), (...args) => { const named = typeof args[args.length - 1] === 'object' ? args.pop() : null; out.push({ index: args[args.length - 2], text: args[0], groups: args.slice(1, -2), named: named ? { ...named } : null }); return ''; });
  return JSON.stringify(out); })()`);

const seen = new Set<string>();
const diagnostics: MatchDiagnostic[] = [];

export function takeMatchDiagnostics(): MatchDiagnostic[] { return diagnostics.splice(0); }

export const safeMatcher: Matcher = (text, regex) => {
  if (!isRiskyRegex(regex.source)) return directMatcher(text, regex);
  (context as Record<string, unknown>).input = JSON.stringify({ text, source: regex.source, flags: regex.flags });
  try {
    return (JSON.parse(String(script.runInContext(context, { timeout: 1500 }))) as FoundMatch[]).map((item) => ({ ...item, groups: item.groups.map((group) => group ?? undefined) }));
  } catch (error) {
    const message = (error as Error)?.message || String(error);
    diagnostics.push({ pattern: regex.source, flags: regex.flags, message, at: Date.now() });
    if (diagnostics.length > 200) diagnostics.splice(0, diagnostics.length - 200);
    const key = `${regex.source}/${regex.flags}:${message}`;
    if (!seen.has(key)) {
      seen.add(key);
      process.stderr.write(`[paradise-tavern] 正则 /${regex.source}/${regex.flags} 匹配中止：${message}\n`);
    }
    return [];
  }
};
