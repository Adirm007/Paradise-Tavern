/** Cards that ship a message template (`[[name]]` holes filled from the message text) show every reply through it. */
import JSON5 from 'json5';
import * as YAML from 'yaml';

type Dict = Record<string, any>;
export interface TemplateSettings { enabled?: boolean; template?: string; customRegex?: string; disableParsers?: boolean; limitToRecentMessages?: boolean; recentMessageCount?: number; skipFirstMessage?: boolean }
export const TEMPLATE_KEY = 'xiaobaix-template';

const PAIR = '\\[([^\\]]+)\\]([\\s\\S]*?)\\[\\/\\1\\]';
const some = (value: unknown): Dict | null => (value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length ? (value as Dict) : null);
const loose = (text: string): Dict | null => { for (const read of [JSON.parse, JSON5.parse] as ((source: string) => unknown)[]) try { return some(read(text.trim())); } catch { /* next reader */ } return null; };
const yaml = (text: string): Dict | null => { if (!text.split('\n').some((line) => /^\s*[A-Za-z_]\w*\s*:/.test(line))) return null; try { return some(YAML.parse(text)); } catch { return null; } };
const structured = (text: string): Dict | null => (/^\s*[{[]/.test(text) ? loose(text) : yaml(text));

function pattern(source: string | undefined): RegExp {
  const text = source || PAIR;
  const slashed = /^\/([\s\S]+)\/([a-z]*)$/i.exec(text);
  try { return slashed ? new RegExp(slashed[1]!, slashed[2]!.includes('g') ? slashed[2] : `${slashed[2]}g`) : new RegExp(text, 'g'); } catch { return new RegExp(PAIR, 'g'); }
}

export function readHoles(text: string, settings: TemplateSettings): Dict {
  if (settings.disableParsers) return Object.fromEntries([...(settings.template ?? '').matchAll(/\[\[([^\]]+)\]\]/g)].map((match) => [match[1]!.trim(), text]));
  const direct = Object.fromEntries([...text.matchAll(pattern(settings.customRegex))].filter((match) => match[1] !== undefined).map((match) => [match[1]!.trim(), (match[2] ?? '').trim()]));
  if (some(direct)) return direct;
  const fenced = (language: string, read: (source: string) => Dict | null) => Object.assign({}, ...[...text.matchAll(new RegExp(`\`\`\`${language}\\s*\\n([\\s\\S]*?)(?:\\n\`\`\`|$)`, 'gi'))].map((match) => read(match[1]!) ?? {})) as Dict;
  const wrapped = () => Object.assign({}, ...[...text.matchAll(/<([^>\s/]+)[^>]*>([\s\S]*?)(?:<\/\1>|$)/g)].map((match) => structured(match[2]!.trim()) ?? {})) as Dict;
  return some(fenced('json5?', loose)) ?? structured(text) ?? some(fenced('ya?ml', yaml)) ?? some(wrapped()) ?? {};
}

const written = (value: unknown) => (value === null || value === undefined ? '' : Array.isArray(value) ? value.join(', ') : typeof value === 'object' ? JSON.stringify(value) : String(value));
export function fillHoles(template: string, holes: Dict): string { return template.replace(/\[\[([^\]]+)\]\]/g, (_all, name: string) => `<bdi data-xiaobaix-var="${name.trim()}">${written(holes[name.trim()])}</bdi>`); }
export const isPageTemplate = (text: string): boolean => /<html|<!DOCTYPE|<script/i.test(text);

/** The settings when this message is shown through the template, `null` when it is shown as written. */
export function templateFor(settings: TemplateSettings | undefined, index: number, total: number): TemplateSettings | null {
  if (!settings?.enabled || !settings.template) return null;
  if (settings.skipFirstMessage && index === 0) return null;
  if (settings.limitToRecentMessages && index < total - (settings.recentMessageCount || 5)) return null;
  return settings;
}

/** Runs in every frame: the names this family of cards calls, answered by the page's own functions. */
export const TEMPLATE_CLIENT = `(function(){var w=window;
w.updateTemplateVariables=w.updateTemplateVariables||function(v){Object.entries(v||{}).forEach(function(e){document.querySelectorAll('[data-xiaobaix-var="'+CSS.escape(e[0])+'"]').forEach(function(n){var x=e[1];n.textContent=x==null?'':Array.isArray(x)?x.join(', '):typeof x==='object'?JSON.stringify(x):String(x);n.style.display=''})});w.dispatchEvent(new Event('contentUpdated'))};
})();`;
