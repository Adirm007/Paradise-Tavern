/** Loads only the faces the current dress names. Text shows in a system face until its own arrives. */
import type { MediaShelf } from '../store/media';
import type { Theme } from './model';

const SHIPPED: Record<string, string> = { 'Paradise Serif': 'pt-serif', 'Paradise Serif Bold': 'pt-serif-bold', 'Paradise Xiaowei': 'pt-xiaowei', 'Paradise Poster': 'pt-poster', 'Paradise Brush': 'pt-brush', 'Paradise Cinzel': 'pt-cinzel', 'Paradise Cormorant': 'pt-cormorant', 'Paradise Rajdhani': 'pt-rajdhani' };
export const FONT_CHOICES: { label: string; value: string }[] = [
  { label: '乐园宋体', value: '"Paradise Serif", STSong, SimSun, serif' }, { label: '乐园宋体 · 粗', value: '"Paradise Serif Bold", STSong, SimSun, serif' }, { label: '小薇体', value: '"Paradise Xiaowei", STKaiti, KaiTi, serif' }, { label: '海报黑', value: '"Paradise Poster", "Microsoft YaHei", sans-serif' }, { label: '毛笔行楷', value: '"Paradise Brush", STXingkai, KaiTi, serif' },
  { label: '楷体', value: 'STKaiti, KaiTi, serif' }, { label: '仿宋', value: 'STFangsong, FangSong, serif' }, { label: '微软雅黑', value: '"Microsoft YaHei UI", "PingFang SC", sans-serif' }, { label: '等线', value: 'DengXian, "Microsoft YaHei", sans-serif' }, { label: '等宽', value: 'Consolas, "Courier New", monospace' },
];
const loaded = new Set<string>();

export async function wearFonts(shelf: MediaShelf, vars: Record<string, string>, own: Theme['fonts'], failed: (name: string) => void): Promise<void> {
  const wanted = Object.entries(vars).filter(([key]) => key.startsWith('--pt-font-')).map(([, value]) => value).join(',');
  const jobs: Promise<void>[] = [];
  const add = (family: string, bytes: () => Promise<ArrayBuffer>) => { if (loaded.has(family)) return; loaded.add(family); jobs.push(bytes().then(async (data) => { const face = new FontFace(family, data, { display: 'swap' }); await face.load(); document.fonts.add(face); }).catch(() => { loaded.delete(family); failed(family); })); };
  for (const [family, name] of Object.entries(SHIPPED)) if (wanted.includes(`"${family}"`)) add(family, async () => (await shelf.font(name)).buffer);
  for (const { family, asset } of own) add(family, async () => (await shelf.asset(asset)).blob.arrayBuffer());
  await Promise.all(jobs);
}
