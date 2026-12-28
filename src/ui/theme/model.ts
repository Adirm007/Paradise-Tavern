/** A theme as it is stored, and everything needed to turn it into styles. */
import { isLook, type CardLook, type LookId } from '../../shared/looks';
import type { ThemeRecord } from '../../shared/api';
import { carrying, fromLch, hexLch, inkOn, isHex, legible, type Palette } from './colour';
import { PRESETS } from './presets';

export type Dialogue = 'plate' | 'bubble' | 'script';
export interface Backdrop { asset: string; url: string; fit: 'cover' | 'contain' | 'tile'; dim: number; blur: number; /** Keep the painted scenery behind or instead of the picture. */ scenery: boolean }
export interface Theme { id: string; name: string; base: LookId; note: string; author: string; vars: Record<string, string>; css: string; backdrop: Backdrop; particles: number; parallax: number; fonts: { family: string; asset: string }[]; dialogue: Dialogue; /** Let the open card's cover colour the theme. */ tint: boolean }

export const newId = (prefix: string): string => `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
const amount = (value: unknown, fallback: number, low: number, high: number) => { const number = Number(value); return value !== undefined && value !== null && value !== '' && Number.isFinite(number) ? Math.min(high, Math.max(low, number)) : fallback; };
export const blankTheme = (base: LookId, patch: Partial<Theme> = {}): Theme => ({ id: base, name: PRESETS[base].name, base, note: PRESETS[base].line, author: '', vars: {}, css: '', backdrop: { asset: '', url: '', fit: 'cover', dim: 0.35, blur: 0, scenery: false }, particles: 1, parallax: 1, fonts: [], dialogue: 'plate', tint: false, ...patch });

/** Reads whatever is stored; anything odd falls back instead of breaking the panel. */
export function readTheme(record: Pick<ThemeRecord, 'id' | 'name' | 'data'>): Theme {
  const data = (record.data ?? {}) as Record<string, any>;
  const backdrop = (data.backdrop ?? {}) as Record<string, any>;
  const base = isLook(data.base) ? data.base : 'library';
  const clean = blankTheme(base);
  return {
    id: record.id, name: String(record.name || clean.name), base, note: String(data.note ?? ''), author: String(data.author ?? ''),
    vars: Object.fromEntries(Object.entries((data.vars ?? {}) as Record<string, unknown>).filter(([key, value]) => /^--[\w-]{1,60}$/.test(key) && typeof value === 'string' && value.trim() && value.length < 60_000 && !/[;{}]/.test(value.replace(/url\((?:"[^"]*"|'[^']*'|[^)]*)\)/g, ''))).map(([key, value]) => [key, String(value)])),
    css: typeof data.css === 'string' ? data.css : '', backdrop: { asset: String(backdrop.asset ?? ''), url: /^(?:https:|data:image\/|blob:)/.test(String(backdrop.url ?? '')) ? String(backdrop.url) : '', fit: ['cover', 'contain', 'tile'].includes(backdrop.fit) ? backdrop.fit : 'cover', dim: amount(backdrop.dim, 0.35, 0, 0.95), blur: amount(backdrop.blur, 0, 0, 40), scenery: backdrop.scenery === true },
    particles: amount(data.particles, 1, 0, 3), parallax: amount(data.parallax, 1, 0, 3), fonts: Array.isArray(data.fonts) ? data.fonts.filter((item: any) => item?.family && item?.asset).map((item: any) => ({ family: String(item.family).slice(0, 60), asset: String(item.asset) })) : [], dialogue: ['plate', 'bubble', 'script'].includes(data.dialogue) ? data.dialogue : 'plate', tint: data.tint === true,
  };
}
export const themeData = ({ id: _id, name: _name, ...rest }: Theme): ThemeRecord['data'] => rest as unknown as ThemeRecord['data'];

/** The card's own colours laid over a dress. Lightness is adjusted so text on it stays readable. */
export function tintVars(base: LookId, accent: string, accent2: string): Record<string, string> {
  const { tone, vars } = PRESETS[base];
  if (!isHex(accent)) return {};
  const own = hexLch(accent);
  // The theatre prints white on its one loud colour, so that colour stays deep and saturated.
  const main = base === 'theatre' ? carrying({ l: Math.min(0.62, Math.max(0.55, own.l)), c: Math.max(0.16, own.c), h: own.h }, '#fff6ea') : carrying(hexLch(legible(accent, tone)), inkOn(legible(accent, tone)));
  const ink = base === 'theatre' ? '#fff6ea' : inkOn(main);
  const side = isHex(accent2) ? legible(accent2, tone) : vars['--pt-accent-2']!;
  const { h, c } = hexLch(main);
  const at = (l: number, chroma: number) => fromLch({ l, c: Math.min(c, chroma), h });
  const metal = tone === 'dark' ? `linear-gradient(150deg, ${at(0.9, 0.09)}, ${at(0.56, 0.12)} 26%, ${at(0.82, 0.13)} 48%, ${at(0.46, 0.1)} 72%, ${at(0.78, 0.13)})` : `linear-gradient(150deg, ${at(0.6, 0.12)}, ${at(0.38, 0.1)} 45%, ${at(0.62, 0.12)} 80%, ${at(0.46, 0.12)})`;
  return {
    '--pt-accent': main, '--pt-accent-ink': ink, ...(base === 'theatre' ? {} : { '--pt-accent-2': side, '--pt-scene': 'var(--pt-accent-text)', '--pt-line': `color-mix(in srgb, ${main} 46%, transparent)` }), '--pt-glow': `color-mix(in srgb, ${main} 52%, transparent)`, '--pt-scroll': `color-mix(in srgb, ${main} 58%, transparent)`,
    '--pt-frame-paint': base === 'neon' ? `linear-gradient(120deg, ${main}, ${side})` : base === 'theatre' ? vars['--pt-frame-paint']! : base === 'ink' ? vars['--pt-frame-paint']! : metal,
    '--pt-plate-bg': base === 'ink' || base === 'theatre' ? vars['--pt-plate-bg']! : `linear-gradient(180deg, ${main}, ${carrying({ l: tone === 'dark' ? 0.6 : 0.42, c: Math.min(c, 0.13), h }, ink)})`, '--pt-plate-ink': base === 'ink' || base === 'theatre' ? vars['--pt-plate-ink']! : ink,
    ...(tone === 'dark' ? { '--pt-bg-2': fromLch(base === 'theatre' ? { l: 0.2, c: 0.05, h } : { l: 0.27, c: 0.055, h }) } : {}), ...(base === 'theatre' ? {} : { '--pt-choice-bg': `linear-gradient(90deg, color-mix(in srgb, ${main} 6%, transparent), color-mix(in srgb, ${main} 24%, transparent) 50%, color-mix(in srgb, ${main} 6%, transparent))` }),
  };
}

export interface Dress { base: LookId; tone: 'dark' | 'light'; vars: Record<string, string>; /** Written by whoever compiled the card. */ cardCss: string; css: string; backdrop: Backdrop; particles: number; parallax: number; fonts: Theme['fonts']; dialogue: Dialogue }

/** `theme` null means "let the card decide". */
export function dressFor(theme: Theme | null, look: CardLook | null, palette: Palette | null): Dress {
  const base = theme?.base ?? look?.base ?? 'library';
  const preset = PRESETS[base];
  const tint = !theme || theme.tint;
  const accent = look?.accent || palette?.accent || '';
  const worn = theme ?? blankTheme(base);
  return { base, tone: preset.tone, vars: { ...preset.vars, ...(tint && (look || palette) ? tintVars(base, accent, look?.accent2 || palette?.accent2 || '') : {}), ...worn.vars }, cardCss: look?.css ?? '', css: worn.css, backdrop: worn.backdrop, particles: worn.particles, parallax: worn.parallax, fonts: worn.fonts, dialogue: worn.dialogue };
}

/** Names from the host this format grew up with, so styles written for it find something to hold on to. */
export function hostVars(vars: Record<string, string>): Record<string, string> {
  const at = (name: string) => vars[`--pt-${name}`] ?? '';
  return {
    '--SmartThemeBodyColor': at('narr'), '--SmartThemeEmColor': at('think'), '--SmartThemeUnderlineColor': at('accent-2'), '--SmartThemeQuoteColor': at('say'), '--SmartThemeBlurTintColor': at('surface'), '--SmartThemeChatTintColor': at('surface-2'), '--SmartThemeUserMesBlurTintColor': at('surface-2'), '--SmartThemeBotMesBlurTintColor': at('surface'), '--SmartThemeShadowColor': 'rgba(0, 0, 0, .5)', '--SmartThemeBorderColor': at('line-2'), '--SmartThemeBlurStrength': at('blur'), '--mainFontSize': at('size'), '--mainFontFamily': at('font-body'), '--monoFontFamily': 'Consolas, monospace', '--shadowWidth': '2', '--fontScale': '1', '--sheldWidth': at('measure'), '--avatar-base-border-radius': at('radius-s'), '--mes-right-spacing': '30px',
  };
}
export const varsCss = (vars: Record<string, string>): string => Object.entries(vars).map(([key, value]) => `${key}: ${value};`).join('\n');
