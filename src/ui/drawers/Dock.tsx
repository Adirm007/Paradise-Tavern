/** Holds the drawers: a column with bookmarks beside a wide stage, a sheet over a narrow one. */
import { createPortal } from 'react-dom';
import { useEffect } from 'react';
import { MOD_PANELS } from '../../mods/ui';
import type { StoryView } from '../../shared/api';
import { cx, Tap } from '../parts/basic';
import { Icon, type IconName } from '../parts/Icon';
import { Boundary } from '../shell/Boundary';
import { desk, useDesk, type DrawerId } from '../store/desk';
import { CastDrawer, CheckDrawer, DirectorDrawer, PacketDrawer, SealedDrawer, StoryDrawer } from './Desk';
import { LoreDrawer } from './Lore';
import { MemoryDrawer } from './Memory';
import { StateDrawer } from './State';
import { TimelineDrawer } from './Timeline';

interface Slot { id: DrawerId; icon: IconName; label: string; title: string; body: () => React.ReactNode }
const DRAWERS: Slot[] = [
  { id: 'state', icon: 'gauge', label: '状态', title: '状态', body: () => <StateDrawer /> }, { id: 'cast', icon: 'people', label: '人物', title: '人物与立绘', body: () => <CastDrawer /> }, { id: 'memory', icon: 'memory', label: '记忆', title: '记忆', body: () => <MemoryDrawer /> }, { id: 'timeline', icon: 'tree', label: '时间线', title: '时间线', body: () => <TimelineDrawer /> }, { id: 'lore', icon: 'lore', label: '设定', title: '设定', body: () => <LoreDrawer /> },
  { id: 'director', icon: 'direct', label: '导演', title: '导演台', body: () => <DirectorDrawer /> }, { id: 'check', icon: 'dice', label: '检定', title: '检定', body: () => <CheckDrawer /> }, { id: 'sealed', icon: 'seal', label: '幕后', title: '封存的幕后', body: () => <SealedDrawer /> }, { id: 'packet', icon: 'packet', label: '卷宗', title: '卷宗', body: () => <PacketDrawer /> }, { id: 'story', icon: 'slots', label: '故事', title: '这段故事', body: () => <StoryDrawer /> },
];
/** The plugins that are on here keep theirs beside the writer's desk. */
function drawersOf(story: StoryView | null): Slot[] {
  const own = Object.entries(story?.mods ?? {}).flatMap(([id, here]): Slot[] => { const panel = MOD_PANELS[id]; if (!here.on || !panel?.drawer) return []; const { label, title, Body } = panel.drawer; return [{ id: `mod:${id}`, icon: panel.icon, label, title, body: () => <Body /> }]; });
  const at = DRAWERS.findIndex((item) => item.id === 'director') + 1;
  return own.length ? [...DRAWERS.slice(0, at), ...own, ...DRAWERS.slice(at)] : DRAWERS;
}

export function Marks({ row }: { row?: boolean }) {
  const open = useDesk((state) => state.drawer);
  const story = useDesk((state) => state.story);
  const badge: Partial<Record<DrawerId, number>> = { memory: story?.memory.proposals ?? 0, sealed: story?.sealed.filter((item) => !item.open).length ?? 0, ...Object.fromEntries(Object.entries(story?.mods ?? {}).map(([id, here]) => [`mod:${id}`, here.on ? MOD_PANELS[id]?.drawer?.badge?.(here) ?? 0 : 0])) };
  return <nav className={row ? 'pt-marks is-row' : 'pt-marks'} aria-label="案头抽屉">{drawersOf(story).map((item) => <button type="button" key={item.id} className={cx(open === item.id && 'is-on')} aria-expanded={open === item.id} title={item.title} onClick={() => desk.drawer(item.id)}><Icon name={item.icon} size={19} /><span>{item.label}</span>{badge[item.id] ? <em>{badge[item.id]}</em> : null}</button>)}</nav>;
}
export function Drawer({ wide }: { wide: boolean }) {
  const open = useDesk((state) => state.drawer);
  const story = useDesk((state) => state.story);
  const item = drawersOf(story).find((one) => one.id === open);
  useEffect(() => { if (!item) return undefined; const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && !document.querySelector('.pt-modal')) desk.drawer(null); }; addEventListener('keydown', key); return () => removeEventListener('keydown', key); }, [item?.id]);
  if (!item || !story) return null;
  const sheet = <>{wide ? null : <div className="pt-drawer-veil" onClick={() => desk.drawer(null)} />}<aside className="pt-drawer pt-panel" data-drawer={item.id} aria-label={item.title}><header><Icon name={item.icon} size={20} /><h3>{item.title}</h3><Tap icon="close" tip="收起（Esc）" onClick={() => desk.drawer(null)} /></header><div className="pt-drawer-body" key={`${story.id}${item.id}`}><Boundary name={item.title} reset={`${story.id}${item.id}`}>{item.body()}</Boundary></div></aside></>;
  // In a narrow panel the drawer is a sheet over everything, the tab bar included.
  return wide ? sheet : createPortal(sheet, document.querySelector('.pt-app') ?? document.body);
}
