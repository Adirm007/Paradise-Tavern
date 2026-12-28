/** Small wording helpers shared by every screen. */
export { hueOf, monogram } from '../../shared/face';
export const clock = (at: number): string => { const date = new Date(at); return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`; };
export function ago(at: number, now = Date.now()): string {
  if (!at) return '';
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  const date = new Date(at);
  const today = new Date(now);
  const days = Math.round((new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime() - new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()) / 86_400_000);
  if (days === 0) return `今天 ${clock(at)}`;
  if (days === 1) return `昨天 ${clock(at)}`;
  if (days < 7) return `${days} 天前`;
  return `${date.getFullYear() === today.getFullYear() ? '' : `${date.getFullYear()} 年 `}${date.getMonth() + 1} 月 ${date.getDate()} 日`;
}
/** 40 秒, 3 分 05 秒: for something the player is waiting on. */
export const since = (at: number, now: number): string => { const seconds = Math.max(0, Math.round((now - at) / 1000)); return seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${String(seconds % 60).padStart(2, '0')} 秒`; };
export const sizeOf = (bytes: number): string => (bytes < 1000 ? `${bytes} B` : bytes < 1_000_000 ? `${Math.round(bytes / 1000)} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`);
export const count = (value: number): string => (value >= 10_000 ? `${(value / 10_000).toFixed(value >= 100_000 ? 0 : 1)} 万` : String(value));
/** 62 万字, 5431 字. */
export const words = (value: number): string => `${count(value)}${value >= 10_000 ? '' : ' '}字`;
export const clip = (text: string, size: number): string => (text.length > size ? `${text.slice(0, size - 1)}…` : text);
const DIGITS = '〇一二三四五六七八九';
/** 12 → 十二, for chapter heads. Past 99 the digits are read one by one. */
export const han = (value: number): string => { if (value < 10) return DIGITS[value] ?? String(value); if (value < 100) { const ten = Math.floor(value / 10); return `${ten > 1 ? DIGITS[ten] : ''}十${value % 10 ? DIGITS[value % 10] : ''}`; } return [...String(value)].map((item) => DIGITS[Number(item)]).join(''); };
/** The first scene is the card's own opening, before anyone has acted. */
export const sceneOf = (depth: number): string => (depth < 1 ? '还没有开场' : depth === 1 ? '开场' : `第 ${depth} 幕`);
export const when = (time?: string, place?: string): string => [time, place].filter(Boolean).join(' · ');
export const plain = (value: unknown): string => (value === null || value === undefined ? '—' : typeof value === 'boolean' ? (value ? '是' : '否') : typeof value === 'object' ? JSON.stringify(value) : String(value));
