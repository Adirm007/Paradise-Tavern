/** Puts the pieces together: dress, scenery, frame, one scene at a time, and everything that floats above. */
import { useLayoutEffect, useState } from 'react';
import { Button, Emblem, useWidth } from './parts/basic';
import { useCard } from './parts/art';
import { Icon } from './parts/Icon';
import { House } from './scenes/House';
import { ImportScene } from './scenes/Import';
import { Intake } from './scenes/Intake';
import { Library } from './scenes/Library';
import { Me } from './scenes/Me';
import { Mods } from './scenes/Mods';
import { PackScene } from './scenes/Pack';
import { Settings } from './scenes/Settings';
import { StageScene } from './scenes/Stage';
import { StartScene } from './scenes/Start';
import { Workshop } from './scenes/Workshop';
import { Boundary } from './shell/Boundary';
import { Layers } from './shell/Layers';
import { BottomTabs, Rail, Top } from './shell/Nav';
import { Scenery } from './shell/Scenery';
import { useDress, Wardrobe } from './shell/Wardrobe';
import { PageLayer } from './stage/PageSlot';
import { desk, useDesk, type Route } from './store/desk';

const WIDE = 980;
const NAMES: Record<Route['at'], string> = { library: '书库', pack: '卡片档案', start: '开局', intake: '装订台', import: '旧档迁入', stage: '舞台', workshop: '主题工坊', me: '身份', house: '规矩', mods: '插件', settings: '设置' };

function Scene({ route, wide }: { route: Route; wide: boolean }) {
  switch (route.at) {
    case 'library': return <Library />;
    case 'pack': return <PackScene key={JSON.stringify([route.id, route.version, route.reviewVersion, route.tab])}
      id={route.id} version={route.version} reviewVersion={route.reviewVersion} tab={route.tab} />;
    case 'start': return <StartScene key={route.id} id={route.id} version={route.version} reviewVersion={route.reviewVersion} opening={route.opening} />;
    case 'intake': return <Intake />;
    case 'import': return <ImportScene {...(route.id ? { id: route.id } : {})} />;
    case 'stage': return <StageScene wide={wide} />;
    case 'workshop': return <Workshop wide={wide} />;
    case 'house': return <House key={route.tab ?? ''} {...(route.tab ? { tab: route.tab } : {})} />;
    case 'me': return <Me key={route.id ?? ''} {...(route.id ? { id: route.id } : {})} />;
    case 'mods': return <Mods />;
    case 'settings': return <Settings wide={wide} />;
  }
}

/** The painted door before the first answer arrives, and the honest one when none does. */
function Door({ down, problem }: { down: boolean; problem: string }) {
  return <div className="pt-door" role={down ? 'alert' : 'status'}><Emblem text="书" size={86} /><h1>乐园书库</h1><p>Paradise Tavern</p>{down ? <><p className="pt-notice"><Icon name="warn" size={16} />{problem || '和书库的联系断了'}</p><p className="pt-dim">故事都好好存在本机。先试一次重连；还不行的话，关掉这个面板重新打开，或在反重力的插件设置里重启乐园书库。</p><Button kind="main" icon="again" onClick={() => void desk.reconnect()}>重新连上</Button></> : <div className="pt-door-lamp"><i /><i /><i /></div>}</div>;
}

/** New files under a server that is still running the old ones: buttons would go nowhere, so say what helps. A server that never heard of the question is an old one. */
function Behind() {
  const old = useDesk((state) => Boolean(state.library && state.library.outdated !== false));
  const [seen, setSeen] = useState(false);
  return old && !seen ? <div className="pt-notice is-bar"><Icon name="again" size={18} /><p>乐园书库更新过了，后台还在用旧的那份。重启一次反重力就会换上新的，故事都在。</p><Button small onClick={() => setSeen(true)}>知道了</Button></div> : null;
}

export function App() {
  const [ref, width] = useWidth<HTMLDivElement>();
  const phase = useDesk((state) => state.phase);
  const problem = useDesk((state) => state.problem);
  const route = useDesk((state) => state.route);
  const view = useDesk((state) => state.view);
  const story = useDesk((state) => state.story);
  const pack = useDesk((state) => (route.at === 'pack' || route.at === 'start' ? state.library?.packs.find((item) => item.id === route.id) ?? null : null));
  const known = useDesk((state) => Boolean(state.library));
  const wide = width >= WIDE;
  const dress = useDress();
  const selected = (route.at === 'pack' || route.at === 'start') && route.version;
  const { cover } = useCard(route.at === 'stage' ? story?.card : selected && selected !== pack?.version ? null : pack);
  const page = route.at === 'stage' && view !== 'stage' && Boolean(story?.card?.page);
  useLayoutEffect(() => { Object.assign(document.documentElement.dataset, { wide: String(wide), scene: route.at }); }, [wide, route.at]);
  const open = phase === 'ready' || known;
  return <div className="pt-app" data-scene={route.at} data-wide={wide} ref={ref}>
    <Wardrobe dress={dress} />
    <Scenery dress={dress} quiet={page || route.at === 'workshop'} shade={page} art={!page && (route.at === 'stage' || route.at === 'pack' || route.at === 'start') ? cover?.url ?? '' : ''} />
    {!width ? null : !open ? <Door down={phase === 'down'} problem={problem} /> : <>
      <Top wide={wide} />
      {wide ? <Rail /> : null}
      <main className="pt-main" key={route.at}>{phase === 'connecting' ? <p role="status" className="pt-notice is-bar">正在重新连接书库…</p> : phase === 'down' ? <div className="pt-notice is-bar"><Icon name="warn" size={18} /><p>和书库的联系断了，写下的东西暂时存不进去。{problem}</p><Button small kind="main" onClick={() => void desk.reconnect()}>重新连上</Button></div> : <Behind />}<Boundary name={NAMES[route.at]} reset={route.at}><Scene route={route} wide={wide} /></Boundary></main>
      {wide ? null : <BottomTabs />}
    </>}
    <PageLayer />
    <Layers />
  </div>;
}
