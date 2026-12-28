/** Card replacement rules → display / prompt pipelines, plus the panels they mount. */
import type { RegexRecord, ViewRecord } from '../shared/pack';
import type { SourceRegex } from './card-reader';
import { compileFind } from '../shared/rewrite';

export { compileFind };

const PAGE = /```\s*(?:html|text|xml)?[^\n]*\n[\s\S]*<(?:!doctype|html|script|body|iframe|style)\b|<(?:!doctype|html|script|iframe)\b/i;

export function kindOf(replace: string): RegexRecord['kind'] {
  if (PAGE.test(replace)) return 'panel';
  if (!replace.trim()) return 'hide';
  return /<[a-z][\w-]*[\s/>]/i.test(replace) ? 'markup' : 'rewrite';
}

export const scopeOf = (item: SourceRegex): RegexRecord['scope'] => (item.markdownOnly && item.promptOnly ? 'both' : item.markdownOnly ? 'display' : item.promptOnly ? 'prompt' : 'store');

/** Extension keys a piece of page code reads. */
export function needsOf(text: string, keys: string[]): string[] {
  const direct = keys.filter((key) => new RegExp(`(?<![\\w-])${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`).test(text));
  // Code that walks every extension cannot be narrowed down.
  return /Object\.(?:keys|values|entries)\([^)]*\bextensions\b/.test(text) ? keys : direct;
}

const FIXED = /^[^\\^$.*+?()[\]{}|]+$/;
/** The literal token a rule waits for, when its pattern is just a fixed string (optionally with trivial variants). */
export function tokenOf(find: string): string | null {
  const source = /^\/([\s\S]+)\/[a-z]*$/i.exec(find)?.[1] ?? find;
  const parts = splitTop(source).map((part) => part.replace(/\\([^\w])/g, '$1').replace(/\\s[*+?]?/g, '').replace(/\(\?:[^()]*\)\?/g, ''));
  return parts.find((part) => FIXED.test(part.replace(/[[\]()<>/|.]/g, '')) && part.length >= 3) ?? null;
}

function splitTop(source: string): string[] {
  const out = [''];
  let depth = 0;
  for (let index = 0; index < source.length; index += 1) {
    const ch = source[index]!;
    if (ch === '\\') { out[out.length - 1] += source.slice(index, index + 2); index += 1; continue; }
    if (ch === '(' || ch === '[') depth += 1;
    if (ch === ')' || ch === ']') depth -= 1;
    if (ch === '|' && depth === 0) out.push('');
    else out[out.length - 1] += ch;
  }
  return out;
}

export function planViews(regexes: (RegexRecord & { body: string })[], greetings: string[]): ViewRecord[] {
  const views: ViewRecord[] = [];
  const appended = regexes.filter((item) => item.enabled && item.scope !== 'prompt').map((item) => item.body).join('\n');
  for (const item of regexes) {
    if (!item.enabled || item.kind !== 'panel' || item.scope === 'prompt') continue;
    const regex = compileFind(item.find).regex;
    if (!regex) continue;
    const opens = greetings.some((text) => new RegExp(regex.source, regex.flags.replace('g', '')).test(text));
    const wizard = /开局|开场|向导|建卡|捏人|序章|opening|wizard|start|setup/i.test(`${item.title} ${item.find}`);
    const token = tokenOf(item.find);
    const placeholder = /placeholder|status|状态|面板|hud|panel/i.test(`${item.find} ${item.title}`) || (token !== null && token.length > 4 && appended.includes(token) && !opens);
    const role: ViewRecord['role'] = opens && (wizard || !placeholder) ? 'opening' : placeholder ? 'hud' : 'message';
    views.push({ id: `v${views.length + 1}`, role, title: item.title.replace(/^\s*[\[【][^\]】]{1,8}[\]】]\s*/, '') || item.title, token, regex: item.id, needs: item.needs });
  }
  return views;
}
