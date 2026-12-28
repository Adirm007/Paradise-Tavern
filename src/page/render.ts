/** Message text → what the reader sees: display rules, markdown, sanitising, and front-end code lifted out into frames. */
import DOMPurify from 'dompurify';
import showdown from 'showdown';
import type { RegexRecord, ViewRecord } from '../shared/pack';
import { signed } from '../core/prose';
import { applyRule, PLACEMENT, selectRules, type RewriteNames } from '../shared/rewrite';

/** The bookkeeping a card's scripts may look for in a message. Most cards hide it themselves; a reader never needs it. */
const LEDGER = /<(UpdateVariable|VariableUpdate)>[\s\S]*?<\/\1>\s*/gi;

export const isFrontend = (text: string): boolean => /html>|<head>|<body/.test(text);

const converter = new showdown.Converter({ emoji: true, literalMidWordUnderscores: true, parseImgDimensions: true, tables: true, underline: true, simpleLineBreaks: true, strikethrough: true, disableForced4SpacesIndentedSublists: true });
converter.addExtension({ type: 'output', regex: /(<code(?:\s+[^>]*)?>[\s\S]*?<\/code>|<style(?:\s+[^>]*)?>[\s\S]*?<\/style>)|\b(?<!_)_(?!_)(.*?)(?<!_)_(?!_)\b/gi, replace: (all: string, code: string | undefined, text: string) => (code ? all : `<em>${text}</em>`) } as unknown as showdown.ShowdownExtension, 'underscore');

/** Class names from a message live under their own prefix, so a card's markup and the page's own never collide. */
const prefixed = (name: string) => (/^(?:fa-|note-|custom-)/.test(name) || name === 'monospace' ? name : `custom-${name}`);
DOMPurify.addHook('uponSanitizeAttribute', (_node, data, config) => {
  if ((config as Record<string, unknown>).MESSAGE !== true || data.attrName !== 'class' || !data.attrValue) return;
  data.attrValue = data.attrValue.split(/\s+/).filter(Boolean).map((name) => (/^(?:fa-|note-)/.test(name) || name === 'monospace' ? name : `custom-${name}`)).join(' ');
});

function scopeRules(rules: CSSRuleList): string {
  let out = '';
  for (const rule of rules as unknown as any[]) {
    if (rule.selectorText !== undefined && rule.style) {
      const selectors = splitSelectors(rule.selectorText).map((item) => `.mes_text ${item.replace(/\.(-?[_a-zA-Z\u0080-\uffff][\w\u0080-\uffff-]*)/g, (_all: string, name: string) => `.${prefixed(name)}`)}`);
      const body = rule.cssText.slice(rule.cssText.indexOf('{'));
      out += `${selectors.join(',')}${body}\n`;
    } else if (rule.cssRules && !/^@(?:-\w+-)?keyframes/i.test(rule.cssText)) out += `${rule.cssText.slice(0, rule.cssText.indexOf('{'))}{${scopeRules(rule.cssRules)}}\n`;
    else out += `${rule.cssText}\n`;
  }
  return out;
}
function splitSelectors(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let at = 0; at < text.length; at += 1) { const ch = text[at]; if (ch === '(' || ch === '[') depth += 1; else if (ch === ')' || ch === ']') depth -= 1; else if (ch === ',' && !depth) { out.push(text.slice(from, at).trim()); from = at + 1; } }
  out.push(text.slice(from).trim());
  return out.filter(Boolean);
}
export function scopeCss(text: string): string {
  try { const sheet = new CSSStyleSheet(); sheet.replaceSync(text); return scopeRules(sheet.cssRules); } catch { return ''; }
}

const FENCE = /(^|\n)( {0,3})(```+|~~~+)([^\n]*)\n([\s\S]*?)\n {0,3}\3(?=\s*(?:\n|$))/g;
const QUOTES = /<style>[\s\S]*?<\/style>|```[\s\S]*?```|~~~[\s\S]*?~~~|``[\s\S]*?``|`[\s\S]*?`|(".*?")|(\u201C.*?\u201D)|(\u00AB.*?\u00BB)|(\u300C.*?\u300D)|(\u300E.*?\u300F)|(\uFF02.*?\uFF02)/gim;

export interface CodeFrame { code: string; view: string | null }
export interface Rendered { html: string; frames: CodeFrame[] }

/** Markdown and sanitising alone, for text that already went through the display rules. */
export function paint(source: string, viewOf: (code: string) => string | null = () => null): Rendered {
  const frames: CodeFrame[] = [];
  let text = source.replace(FENCE, (all, lead: string, _pad: string, _mark: string, _info: string, code: string) => {
    if (!isFrontend(code)) return all;
    frames.push({ code, view: viewOf(code) });
    return `${lead}\n<pre data-pt-code="${frames.length - 1}"></pre>\n`;
  });
  text = text.replace(/<([^>]+)>/g, (_all, inner: string) => `<${inner.replace(/"/g, '\ufffe')}>`);
  text = text.replace(QUOTES, (all, a, b, c, d, e, f) => { const said = a ?? b ?? c ?? d ?? e ?? f; return said ? `<q>${said}</q>` : all; }).replace(/\ufffe/g, '"');
  text = converter.makeHtml(text).trim().replace(/<code(.*)>[\s\S]*?<\/code>/g, (all) => all.replace(/&amp;/g, '&'));
  text = text.replace(/<style>([\s\S]+?)<\/style>/gi, (_all, css: string) => `<custom-style>${encodeURIComponent(css)}</custom-style>`);
  text = DOMPurify.sanitize(text, { ADD_TAGS: ['custom-style'], ALLOWED_URI_REGEXP: /^(?:(?:https?|ftp|mailto|tel|sms|blob|data):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i, MESSAGE: true } as unknown as Record<string, unknown>) as unknown as string;
  text = text.replace(/<custom-style>(.+?)<\/custom-style>/gs, (_all, css: string) => { try { return `<style>${scopeCss(decodeURIComponent(css)).replace(/<\//g, '<\\/')}</style>`; } catch { return ''; } });
  return { html: text, frames };
}

/** What a rule's replacement always starts with, so the frame it became can be told apart from the others. */
const fingerprint = (rule: RegexRecord): string => { const code = /```[^\n]*\n([\s\S]*)/.exec(rule.replace)?.[1] ?? rule.replace; return code.replace(/\$(?:\d+|<[^>]+>)[\s\S]*$/, '').replace(/\{\{(?:user|char|match)\}\}[\s\S]*$/i, '').slice(0, 400).trim(); };

/**
 * A preset may ask for each line in two languages and set one of them in signs for a rule of its own. The preset stayed
 * behind; where this card has no such rule either, the signs would be all that is left of it. The words stay, set small.
 */
function unsigned(text: string): string {
  let fenced = false;
  return text.split('\n').map((line) => { if (/^\s*(?:```|~~~)/.test(line)) fenced = !fenced; const held = fenced ? null : signed(line); return held?.bare ? `<small class="pt-gloss">${held.words}</small>` : line; }).join('\n');
}

export class Formatter {
  private readonly marks: { view: string; text: string }[];
  constructor(private readonly rules: RegexRecord[], views: ViewRecord[], private readonly names: () => RewriteNames, private readonly omit: string[] = []) {
    this.marks = views.flatMap((view) => { const rule = rules.find((item) => item.id === view.regex); const text = rule ? fingerprint(rule) : ''; return text.length > 40 ? [{ view: view.id, text }] : []; });
  }

  viewOf = (code: string): string | null => {
    // Two rules may share one template; the longest agreement wins, ties go to the rule that ran on recent messages.
    let best: { view: string; size: number } | null = null;
    for (const mark of this.marks) if (code.startsWith(mark.text) && (!best || mark.text.length > best.size)) best = { view: mark.view, size: mark.text.length };
    return best?.view ?? null;
  };

  /** Text after the display rules for a message this far from the newest one. */
  shown(text: string, user: boolean, depth: number | undefined): { text: string; views: string[] } {
    const names = this.names();
    const views: string[] = [];
    const out = selectRules(this.rules, { layer: 'display', placement: user ? PLACEMENT.user : PLACEMENT.reply, ...(depth === undefined ? {} : { depth }) }).reduce((all, rule) => { if (rule.kind === 'panel' && this.omit.includes(rule.id)) return applyRule(all, { ...rule, replace: '' }, names); const next = applyRule(all, rule, names); if (next !== all && rule.kind === 'panel') views.push(rule.id); return next; }, text);
    // Only the very block that came with the message goes: a panel's own code may name the tag.
    return { text: user ? out : unsigned((text.match(LEDGER) ?? []).reduce((all, block) => all.replace(block.trim(), () => ''), out)), views };
  }

  render(text: string): Rendered { return paint(text, this.viewOf); }
}
