/** Themes in and out: our own JSON, plain CSS, and the theme files SillyTavern users already have. */
import type { LookId } from '../../shared/looks';
import { hexLch, toLch } from './colour';
import { blankTheme, newId, readTheme, themeData, type Theme } from './model';
import { TOKEN_NAMES } from './tokens';

export interface ThemeBundle { spec: 'paradise-theme/v1'; name: string; theme: ThemeData; assets: { id: string; name: string; mime: string; data: string }[] }
type ThemeData = ReturnType<typeof themeData>;
export interface ThemeImport { theme: Theme; assets: ThemeBundle['assets']; notes: string[] }

export const bundleOf = (theme: Theme, assets: ThemeBundle['assets']): string => JSON.stringify({ spec: 'paradise-theme/v1', name: theme.name, theme: themeData(theme), assets } satisfies ThemeBundle, null, 2);
export const cssOf = (theme: Theme): string => [`/* ${theme.name} · 乐园书库主题${theme.author ? ` · ${theme.author}` : ''}`, `   @base ${theme.base}`, ...(theme.note ? [`   ${theme.note.replace(/\*\//g, '')}`] : []), '*/', ...(Object.keys(theme.vars).length ? [':root {', ...Object.entries(theme.vars).map(([key, value]) => `  ${key}: ${value};`), '}'] : []), theme.css].join('\n');

const lightness = (colour: string): number | null => { const parts = /rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(colour); if (parts) return toLch(Number(parts[1]), Number(parts[2]), Number(parts[3])).l; return /^#[0-9a-f]{6}/i.test(colour) ? hexLch(colour.slice(0, 7)).l : null; };
const HOST_KEYS: [string, string[]][] = [
  ['main_text_color', ['--pt-narr', '--pt-ink', '--pt-box-ink']], ['italics_text_color', ['--pt-think']], ['underline_text_color', ['--pt-accent-2']], ['quote_text_color', ['--pt-say']], ['blur_tint_color', ['--pt-surface']], ['chat_tint_color', ['--pt-bg']], ['user_mes_blur_tint_color', ['--pt-bubble-user']], ['bot_mes_blur_tint_color', ['--pt-bubble', '--pt-box-bg']], ['border_color', ['--pt-line', '--pt-line-2']],
];

function fromHostTheme(raw: Record<string, any>, name: string): ThemeImport {
  const notes: string[] = [];
  const vars: Record<string, string> = {};
  for (const [key, targets] of HOST_KEYS) if (typeof raw[key] === 'string' && raw[key].trim()) for (const target of targets) vars[target] = raw[key].trim();
  const accent = raw.quote_text_color ?? raw.underline_text_color;
  if (accent) { vars['--pt-accent'] = accent; vars['--pt-scene'] = accent; vars['--pt-scroll'] = accent; }
  if (Number.isFinite(Number(raw.blur_strength))) vars['--pt-blur'] = `${Number(raw.blur_strength)}px`;
  if (Number(raw.font_scale) > 0) vars['--pt-size'] = `${Math.round(Number(raw.font_scale) * 160) / 10 + 1}px`;
  if (Number(raw.chat_width) > 0) vars['--pt-measure'] = `${Math.round(Math.min(100, Number(raw.chat_width)) * 14)}px`;
  if (raw.shadow_color) vars['--pt-shadow'] = `0 14px 40px -12px ${raw.shadow_color}`;
  const ground = lightness(String(raw.chat_tint_color ?? raw.blur_tint_color ?? ''));
  const ink = lightness(String(raw.main_text_color ?? ''));
  const base: LookId = (ink ?? 1) < 0.5 || (ground ?? 0) > 0.72 ? 'greenhouse' : 'library';
  if (Number(raw.chat_display) === 1) notes.push('原主题用气泡排版，已对应为“气泡”对白样式');
  if (raw.custom_css) notes.push('自带的 CSS 已原样收下；#chat、.mes、.mes_text、.name_text、.avatar、#send_form 这些名字在这里同样有效，针对其他酒馆部件的规则不会起作用');
  return { theme: blankTheme(base, { id: newId('th'), name: String(raw.name ?? name), note: '由酒馆主题导入', vars, css: String(raw.custom_css ?? ''), dialogue: Number(raw.chat_display) === 1 ? 'bubble' : 'plate' }), assets: [], notes };
}

/** Tells the formats apart by content, never by file name alone. */
export function readThemeFile(file: string, text: string): ThemeImport {
  const name = file.replace(/\.[^.]+$/, '') || '导入的主题';
  if (/^\s*\{/.test(text)) {
    let raw: Record<string, any>;
    try { raw = JSON.parse(text) as Record<string, any>; } catch { throw new Error('这份 JSON 没有读通，可能不完整'); }
    if (raw.spec === 'paradise-theme/v1') return { theme: readTheme({ id: newId('th'), name: String(raw.name ?? name), data: raw.theme }), assets: (Array.isArray(raw.assets) ? raw.assets : []).filter((item: any) => item?.id && /^(?:image|font)\//.test(item.mime) && typeof item.data === 'string'), notes: [] };
    if ('main_text_color' in raw || 'blur_tint_color' in raw || 'custom_css' in raw) return fromHostTheme(raw, name);
    throw new Error('这份 JSON 不是主题：既没有乐园书库的主题标记，也没有酒馆主题的颜色字段');
  }
  const css = text.replace(/^\uFEFF/, '');
  if (!/[{]/.test(css)) throw new Error('里面没有样式规则');
  const base = (/@base\s+(\w+)/.exec(css)?.[1] ?? 'library') as LookId;
  // Token values at the top become adjustable; everything else stays as written.
  const vars: Record<string, string> = {};
  const rest = css.replace(/^\/\*[\s\S]*?\*\/\s*/, '').replace(/^\s*:root\s*\{([^{}]*)\}\s*/, (all, body: string) => { const own = [...body.matchAll(/(--pt-[\w-]+)\s*:\s*((?:url\((?:"[^"]*"|'[^']*'|[^)]*)\)|[^;])+);?/g)]; if (!own.length || body.replace(/(--pt-[\w-]+)\s*:\s*((?:url\((?:"[^"]*"|'[^']*'|[^)]*)\)|[^;])+);?/g, '').trim()) return all; for (const item of own) if (TOKEN_NAMES.includes(item[1]!)) vars[item[1]!] = item[2]!.trim(); return ''; });
  const title = /^\/\*\s*([^\n·*]{1,60})/.exec(css)?.[1]?.trim();
  return { theme: readTheme({ id: newId('th'), name: title || name, data: { base, vars, css: rest.trim() } }), assets: [], notes: [] };
}

/** Everything a style sheet wants to fetch from the network, by origin. */
export const outsideOf = (theme: Theme): string[] => [...new Set([...`${theme.css} ${theme.backdrop.url} ${Object.values(theme.vars).join(' ')}`.matchAll(/https:\/\/[a-z0-9.-]+(?::\d+)?/gi)].map((match) => match[0].toLowerCase()))];
