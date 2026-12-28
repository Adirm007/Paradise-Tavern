/** Themes on the mannequin: whatever is being tried on, changed, saved or taken off. */
import type { CardLook, Json } from '../../shared/api';
import { isLook } from '../../shared/looks';
import { blankTheme, newId, readTheme, themeData, type Theme } from '../theme/model';
import type { ThemeImport } from '../theme/exchange';
import { desk } from './desk';
import { decode } from './media';

const same = (a: Theme, b: Theme) => a.name === b.name && JSON.stringify(themeData(a)) === JSON.stringify(themeData(b));
export const isOwn = (theme: Theme): boolean => !isLook(theme.id) && theme.id !== 'auto';
export const stored = (id: string): Theme | null => { const record = desk.get().library?.themes.find((item) => item.id === id); return record ? readTheme(record) : null; };

/** What is worn when nothing is on trial. "auto" follows the open card. */
export function wornId(packId?: string): string { return (packId && desk.prefOf<string>(`ui.theme:${packId}`, '')) || desk.prefOf<string>('ui.theme', 'auto'); }
export function wornTheme(packId: string | undefined, look: CardLook | null): Theme { const id = wornId(packId); return desk.findTheme(id) ?? blankTheme(look?.base ?? 'library', { id: 'auto', name: '随卡', note: '每张卡自己的装帧：底子、主色、徽记都由卡片决定', tint: true }); }

export const dirty = (theme: Theme | null): boolean => { if (!theme || !isOwn(theme)) return false; const kept = stored(theme.id); return !kept || !same(kept, theme); };
/** Built-in dresses stay as they are; the first change makes a copy that belongs to the player. */
export function alter(theme: Theme, patch: Partial<Theme>): void { const own = isOwn(theme) ? theme : { ...theme, id: newId('th'), name: `${theme.name} · 我的`, note: '' }; desk.set({ fitting: { ...own, ...patch } }); }
export const setVar = (theme: Theme, name: string, value: string | null): void => { const vars = { ...theme.vars }; if (value === null) delete vars[name]; else vars[name] = value; alter(theme, { vars }); };

/** Pictures and fonts uploaded for a draft that was never saved must not stay behind. */
async function sweep(theme: Theme): Promise<void> {
  const used = JSON.stringify([theme.backdrop.asset, theme.fonts]);
  const kept = stored(theme.id);
  const needed = kept ? JSON.stringify([kept.backdrop.asset, kept.fonts]) : '[]';
  await Promise.all((desk.get().library?.assets ?? []).filter((item) => item.owner === `theme:${theme.id}` && !needed.includes(`"${item.id}"`) && (!kept || !used.includes(`"${item.id}"`) || !dirty(theme))).map((item) => desk.call('asset.drop', { id: item.id }).catch(() => undefined)));
}
/** Clears the mannequin, for good or for the next dress. Asks first when what hangs there was never saved. */
export async function takeOff(): Promise<boolean> {
  const { fitting } = desk.get();
  if (!fitting) return true;
  if (dirty(fitting)) { const yes = await desk.confirm({ title: '不要这些改动了？', body: `「${fitting.name}」还没有存下，换下来就没有了。`, yes: '不要了', danger: true }); if (!yes) return false; }
  desk.set({ fitting: null });
  if (isOwn(fitting)) await sweep(fitting);
  return true;
}
export async function keep(theme: Theme): Promise<void> { await desk.saveTheme(theme); const { fitting } = desk.get(); if (fitting?.id === theme.id) desk.set({ fitting: null }); await sweep(theme); }
export async function keepAndWear(theme: Theme, scope: 'all' | 'card'): Promise<void> {
  // It has been on screen all along, so there is nothing left to try. Written in safe mode it has not been seen at all.
  const unseen = desk.get().safe;
  await desk.run(async () => { if (isOwn(theme)) await keep(theme); else desk.set({ fitting: null }); await desk.wear(theme.id, scope, unseen); return true; }, unseen && theme.css.trim() ? undefined : scope === 'card' ? '这张卡以后都这样穿' : '已经换上');
}
export async function dropTheme(theme: Theme): Promise<void> {
  const yes = await desk.confirm({ title: `删掉「${theme.name}」？`, body: '它的背景图和字体也会一起删掉。想留一份的话，先导出。', yes: '删掉', danger: true });
  if (!yes) return;
  const { library, fitting } = desk.get();
  if (fitting?.id === theme.id) desk.set({ fitting: null });
  for (const [key, value] of Object.entries(library?.prefs ?? {}) as [string, Json][]) if (/^ui\.theme(?::|$)/.test(key) && value === theme.id) await desk.pref(key, null);
  await desk.run(() => desk.call('theme.remove', { id: theme.id }), '已经删掉');
}
/** Copies a theme with everything it carries. */
export async function clone(theme: Theme): Promise<Theme> {
  const id = newId('th');
  const copy: Theme = { ...theme, id, name: `${theme.name} · 副本`, fonts: [], backdrop: { ...theme.backdrop, asset: '' } };
  const carry = async (asset: string) => { const { blob } = await desk.media.asset(asset); return desk.addAsset(`theme:${id}`, blob, desk.get().library?.assets.find((item) => item.id === asset)?.name ?? '素材'); };
  if (theme.backdrop.asset) copy.backdrop.asset = await carry(theme.backdrop.asset);
  for (const font of theme.fonts) copy.fonts.push({ family: font.family, asset: await carry(font.asset) });
  return copy;
}
/** Puts an imported theme on the mannequin, its pictures and fonts already in place. */
export async function receive({ theme, assets, notes }: ThemeImport): Promise<void> {
  const at = new Map<string, string>();
  for (const item of assets) { const bytes = decode(item.data.replace(/^data:[^,]*,/, '')); at.set(item.id, await desk.addAsset(`theme:${theme.id}`, new Blob([bytes], { type: item.mime }), item.name)); }
  desk.set({ fitting: { ...theme, backdrop: { ...theme.backdrop, asset: at.get(theme.backdrop.asset) ?? '' }, fonts: theme.fonts.flatMap((font) => { const asset = at.get(font.asset); return asset ? [{ family: font.family, asset }] : []; }) } });
  desk.toast('good', `「${theme.name}」已经穿上试看，满意了再存下`);
  for (const note of notes) desk.toast('info', note);
}
export const carried = (theme: Theme): Promise<{ id: string; name: string; mime: string; data: string }[]> => Promise.all([...new Set([theme.backdrop.asset, ...theme.fonts.map((font) => font.asset)])].filter(Boolean).map((id) => desk.assetData(id)));
