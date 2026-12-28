/** Things every screen says about a card, in one place. */
import { SYSTEM_LABEL, type VariableSystem } from '../../shared/pack';
import type { PackSummary } from '../../shared/api';

export function emblemFrom(name: string): string {
  const plain = name.replace(/[（(【[].*?[）)】\]]/g, '').trim() || name;
  const han = /[\p{Script=Han}]/u.exec(plain)?.[0];
  if (han) return han;
  const words = plain.split(/[\s_\-·:]+/).filter(Boolean);
  return (words.length > 1 ? words.slice(0, 2).map((word) => [...word][0]).join('') : [...plain][0] ?? '书').toUpperCase();
}
export const systemName = (system: string): string => SYSTEM_LABEL[system as VariableSystem] ?? '自定义变量';
const ABLE: Record<string, string> = { opening: '开局面板', hud: '状态栏', message: '正文美化', page: '独立页面', 'page-scripts': '界面脚本', tasks: '幕后推演', actions: '专属检定', image: '图片', audio: '音乐', video: '影像', font: '字体' };
export const capabilityNames = (list: string[]): string[] => list.map((item) => ABLE[item]).filter((item): item is string => Boolean(item));
export const packFacts = (pack: PackSummary): string[] => { const { counts } = pack; return counts ? [counts.lore ? `设定 ${counts.lore}` : '', counts.openings ? `开场 ${counts.openings}` : '', counts.media ? `素材 ${counts.media}` : ''].filter(Boolean) : []; };
