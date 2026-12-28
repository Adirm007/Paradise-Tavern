/** Where am I, where can I go, and is the writer busy: always in sight, at any width. */
import { useEffect, useRef } from 'react';
import { ABILITIES } from '../../shared/abilities';
import { Button, cx, Emblem, Slide, Tabs, Tap } from '../parts/basic';
import { useCard } from '../parts/art';
import { WhoPicker } from '../parts/who';
import { Icon, type IconName } from '../parts/Icon';
import { emblemFrom } from '../store/card';
import { setMode, useMode } from '../stage/mode';
import { activeTask, desk, isHeld, useDesk, type Route } from '../store/desk';
import { takeOff } from '../store/tailor';
import { when } from '../store/text';
import { readTheme } from '../theme/model';
import { PRESET_LIST, PRESETS } from '../theme/presets';

const PLACES: { at: Route['at']; icon: IconName; label: string; route: Route }[] = [
  { at: 'library', icon: 'shelf', label: '书库', route: { at: 'library' } }, { at: 'stage', icon: 'stage', label: '舞台', route: { at: 'stage' } }, { at: 'me', icon: 'mask', label: '身份', route: { at: 'me' } }, { at: 'house', icon: 'house', label: '规矩', route: { at: 'house' } }, { at: 'mods', icon: 'plug', label: '插件', route: { at: 'mods' } }, { at: 'workshop', icon: 'palette', label: '工坊', route: { at: 'workshop' } }, { at: 'settings', icon: 'gear', label: '设置', route: { at: 'settings' } },
];
const NAMES: Record<Route['at'], string> = { library: '书库大厅', pack: '卡片档案', start: '开一段新故事', intake: '装订台', import: '旧档迁入', stage: '舞台', workshop: '主题工坊', me: '你的身份', house: '规矩与能耐', mods: '插件', settings: '设置' };
const under = (at: Route['at']): Route['at'] => (at === 'pack' || at === 'start' || at === 'intake' || at === 'import' ? 'library' : at);

function Places({ kind }: { kind: 'rail' | 'tabs' }) {
  const at = useDesk((state) => under(state.route.at));
  const story = useDesk((state) => Boolean(state.story));
  const busy = useDesk((state) => Boolean(state.story?.staged));
  return <nav className={kind === 'rail' ? 'pt-rail' : 'pt-tabs'} aria-label="主导航">{PLACES.map((item) => <button type="button" key={item.at} className={cx(at === item.at && 'is-on')} aria-current={at === item.at ? 'page' : undefined} disabled={item.at === 'stage' && !story} title={item.at === 'stage' && !story ? '先从书库打开一段故事' : item.label} onClick={() => desk.go(item.route)}><Icon name={item.icon} size={22} /><span>{item.label}</span>{item.at === 'stage' && busy ? <i className="pt-lamp" /> : null}</button>)}</nav>;
}
export const Rail = () => <Places kind="rail" />;
export const BottomTabs = () => <Places kind="tabs" />;

/** Built-in stage, the card's own page, and each of the card's panels: one switch, always in the same place. */
export function Views() {
  const card = useDesk((state) => state.story?.card);
  const view = useDesk((state) => state.view);
  // Until the card's page is up, go by the panels it had on it last time.
  const seen = useDesk((state) => (state.page.state === 'ready' && state.page.report.views.length ? state.page.report.views : (state.library?.prefs[`ui.views:${state.story?.id}`] as string[] | undefined))) ?? [];
  if (!card?.page) return null;
  const panels = card.views.filter((item) => item.role !== 'opening' && item.role !== 'message' && seen.includes(item.id));
  const items = [{ id: 'page', label: '原卡界面', icon: 'page' as const }, ...panels.map((item) => ({ id: item.id, label: item.title, icon: 'gauge' as const })), { id: 'stage', label: '自带舞台', icon: 'stage' as const }];
  return <div className="pt-views"><Tabs label="切换界面" items={items} value={items.some((item) => item.id === view) ? view : 'page'} onChange={(id) => desk.setView(id)} /></div>;
}

function Lamp() {
  const staged = useDesk((state) => state.story?.staged);
  const tasks = useDesk((state) => state.story?.tasks.filter(activeTask).length ?? 0);
  const away = useDesk((state) => state.route.at !== 'stage');
  const held = useDesk(isHeld);
  const text = staged ? (held ? '还没送出' : staged.status === 'staged' ? '已送达' : '落笔中') : tasks ? `${tasks} 项推演` : '';
  return text ? <button type="button" className="pt-lampline" data-busy="true" onClick={() => (away ? desk.go({ at: 'stage' }) : void desk.nudge())} title={away ? '回到舞台' : held ? '交给主笔' : '再叫一次主笔'}><i className="pt-lamp" />{text}</button> : null;
}

export function Top({ wide }: { wide: boolean }) {
  const route = useDesk((state) => state.route);
  const story = useDesk((state) => state.story);
  const deep = useDesk((state) => state.trail.length > 0 || state.route.at !== 'library');
  const menu = useDesk((state) => state.menu);
  const view = useDesk((state) => state.view);
  const mode = useMode(wide);
  const { look } = useCard(story?.card);
  const stage = route.at === 'stage' && story;
  const last = story?.turns.at(-1);
  return <header className="pt-top" id="top-bar">
    {deep ? <Tap icon="left" tip={stage ? '回到书库' : '返回'} onClick={() => (stage ? desk.go({ at: 'library' }) : desk.back())} /> : null}
    {stage ? <button type="button" className="pt-title" onClick={() => desk.drawer('story')} title="故事、存档与导出"><Emblem text={look?.emblem || emblemFrom(story.card?.title ?? story.title)} size={36} /><span><b>{story.title}</b><small>{when(last?.scene.time, last?.scene.place) || story.card?.title || (story.turns.length ? '卡片不在书库里' : '还没有选卡')}</small></span><Icon name="down" size={13} /></button> : <div className="pt-title"><Emblem text="书" size={36} /><span><b>{NAMES[route.at]}</b><small>乐园书库 · Paradise Tavern</small></span></div>}
    {stage && wide && story.card?.page && story.turns.length ? <Views /> : <i className="pt-gap" />}
    <Lamp />
    {stage && (view === 'stage' || !story.card?.page) ? <Tap icon={mode === 'theatre' ? 'book' : 'stage'} tip={mode === 'theatre' ? '换成书页，整幕往下读' : '换成剧场，一句一句演'} onClick={() => setMode(mode === 'theatre' ? 'book' : 'theatre')} /> : null}
    <Tap icon="spark" tip="快捷：换身份、换装束、换规矩、调字号" on={menu} onClick={() => desk.set({ menu: !menu })} />
    {menu ? <Quick /> : null}
  </header>;
}

/** What people change most often, one tap away: who they are, what it looks like and which instructions apply. */
function Quick() {
  const box = useRef<HTMLDivElement>(null);
  const story = useDesk((state) => state.story);
  const library = useDesk((state) => state.library);
  const safe = useDesk((state) => state.safe);
  const trial = useDesk((state) => state.trial?.theme.id);
  useEffect(() => { const away = (event: PointerEvent) => { if (!box.current?.contains(event.target as Node) && !(event.target as Element).closest?.('.pt-top')) desk.set({ menu: false }); }; const key = (event: KeyboardEvent) => { if (event.key === 'Escape') desk.set({ menu: false }); }; addEventListener('pointerdown', away, true); addEventListener('keydown', key); return () => { removeEventListener('pointerdown', away, true); removeEventListener('keydown', key); }; }, []);
  if (!library) return null;
  const card = story?.card;
  const worn: string = trial || (card && desk.prefOf<string>(`ui.theme:${card.id}`, '')) || desk.prefOf<string>('ui.theme', 'auto');
  const wear = (id: string) => void takeOff().then((done) => (done ? desk.wear(id, card && desk.get().route.at === 'stage' ? 'card' : 'all') : undefined));
  const swatch = (colours: string[]) => ({ background: `linear-gradient(135deg, ${colours[0]} 0 38%, ${colours[1]} 38% 62%, ${colours[2]} 62% 84%, ${colours[3]} 84%)` });
  const house = story?.house?.id ?? '';
  const size = Number(library.prefs['ui.size']) || parseFloat(desk.dress?.vars['--pt-size'] ?? '17');
  const chosen = story?.ownHouse ? house || 'none' : '';
  const usual = String(library.prefs['persona.default'] ?? '');
  return <div className="pt-quick-panel pt-panel" ref={box} role="dialog" aria-label="快捷设置">
    <section><h4>你是谁<small>{story ? (story.own ? '这段故事单独改过' : '从下一句起生效') : '开新故事时默认'}</small></h4><WhoPicker value={story ? story.who : usual} onPick={(id) => void (story ? desk.playAs(id, true) : desk.pref('persona.default', usual === id ? null : id))} /></section>
    <section><h4>装束{card && desk.get().route.at === 'stage' ? <small>只换这张卡的</small> : null}</h4><div className="pt-swatches"><button type="button" className={cx('is-auto', worn === 'auto' && !safe && 'is-on')} onClick={() => wear('auto')}><i /><span>随卡</span></button>{PRESET_LIST.map((item) => <button type="button" key={item.id} className={cx(worn === item.id && !safe && 'is-on')} onClick={() => wear(item.id)} title={item.line}><i style={swatch(item.swatch)} /><span>{item.name}</span></button>)}{library.themes.map((record) => { const theme = readTheme(record); return <button type="button" key={record.id} className={cx(worn === record.id && !safe && 'is-on')} onClick={() => wear(record.id)} title={theme.note}><i style={swatch([theme.vars['--pt-bg'] ?? PRESETS[theme.base].swatch[0]!, theme.vars['--pt-bg-2'] ?? PRESETS[theme.base].swatch[1]!, theme.vars['--pt-accent'] ?? PRESETS[theme.base].swatch[2]!, theme.vars['--pt-ink'] ?? PRESETS[theme.base].swatch[3]!])} /><span>{record.name}</span></button>; })}</div></section>
    <section><h4>给主笔的规矩{story ? <small>{story.ownHouse ? '这段故事单独选的' : '跟随全局'}</small> : <small>全局</small>}</h4><div className="pt-choices-list" role="radiogroup" aria-label="提示词预设">
      {story ? <button type="button" role="radio" aria-checked={!story.ownHouse} className={cx(!story.ownHouse && 'is-on')} onClick={() => void desk.run(() => desk.call('story.house', { story: story.id, id: null }))}><Icon name="again" size={15} />跟随全局<em>{library.prompts.find((item) => item.id === library.prefs['prompt.active'])?.name ?? '沿用反重力默认'}</em></button> : null}
      <button type="button" role="radio" aria-checked={story ? chosen === 'none' : !library.prefs['prompt.active']} className={cx((story ? chosen === 'none' : !library.prefs['prompt.active']) && 'is-on')} onClick={() => void (story ? desk.run(() => desk.call('story.house', { story: story.id, id: 'none' })) : desk.pref('prompt.active', null))}><Icon name="stage" size={15} />沿用反重力默认<em>什么也不加</em></button>
      {library.prompts.map((item) => { const on = story ? chosen === item.id : library.prefs['prompt.active'] === item.id; return <button type="button" role="radio" aria-checked={on} key={item.id} className={cx(on && 'is-on')} onClick={() => void (story ? desk.run(() => desk.call('story.house', { story: story.id, id: item.id })) : desk.pref('prompt.active', item.id))}><Icon name="house" size={15} />{item.name}<em>{item.blocks.filter((block) => block.on).length} 段</em></button>; })}
    </div></section>
    <section><h4>阅读</h4><Slide label="正文字号" min={13} max={26} step={0.5} unit="px" value={size} onChange={(value) => void desk.pref('ui.size', value)} />{story ? <p className="pt-dim">主笔的真本事：{ABILITIES.filter((item) => story.abilities[item.id] !== 'off').map((item) => item.title).join('、') || '都关着'}</p> : null}</section>
    <footer><Button small icon="palette" onClick={() => desk.go({ at: 'workshop' })}>主题工坊</Button><Button small icon="house" onClick={() => desk.go({ at: 'house' })}>编辑规矩</Button></footer>
  </div>;
}
