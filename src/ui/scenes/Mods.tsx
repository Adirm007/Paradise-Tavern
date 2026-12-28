/** Plugins: what there is, what being on costs, and one switch each. Off means nothing of it is left in a story but its own data. */
import { MOD_PANELS } from '../../mods/ui';
import type { ModView } from '../../shared/api';
import { cx, Empty, Switch } from '../parts/basic';
import { Icon, type IconName } from '../parts/Icon';
import { desk, useDesk } from '../store/desk';

const modIcon = (id: string): IconName => MOD_PANELS[id]?.icon ?? 'plug';

function ModCard({ mod }: { mod: ModView }) {
  const story = useDesk((state) => state.story);
  const here = story?.mods?.[mod.id];
  const own = here?.own ?? null;
  const Settings = MOD_PANELS[mod.id]?.Settings;
  const choices = [[null, '跟随默认'], [true, '开'], [false, '关']] as const;
  return <article className={cx('pt-mod', mod.on && 'is-on')} data-mod={mod.id}>
    <header><i><Icon name={modIcon(mod.id)} size={27} /></i><b>{mod.title}</b><Switch on={mod.on} name={mod.title} label={mod.on ? '开着' : '关着'} onChange={(on) => void desk.switchMod(mod, on)} /><p>{mod.line}</p></header>
    {story ? <div className="pt-ability"><div><b>只管「{story.title}」</b><small>{here?.on ? '正开着' : '正关着'}{own === null ? '，跟着上面的开关走' : '，是这段故事自己定的'}</small></div><span role="radiogroup" aria-label={`${mod.title}在这段故事里`}>{choices.map(([value, label]) => <button type="button" role="radio" key={label} aria-checked={own === value} className={cx(own === value && 'is-on')} onClick={() => void desk.switchMod(mod, value, true)}>{label}</button>)}</span></div> : null}
    {Settings && (mod.on || here?.on) ? <>
      {!mod.on && <small>下面的设置由所有启用此插件的故事共用。</small>}
      <Settings settings={mod.settings} set={(settings) => void desk.setMods({ [mod.id]: { settings } })} />
    </> : null}
  </article>;
}

export function Mods() {
  const mods = useDesk((state) => state.library?.mods);
  if (!mods?.length) return <Empty plate icon="plug" title="还没有插件" />;
  return <div className="pt-scroll"><div className="pt-page pt-panel"><section className="pt-board"><h4>插件<small>点一下就生效，不用重启，也不用重编卡片</small></h4>
    <p className="pt-dim">开过一次，之后每段故事都默认带着，哪段不想要可以单独关。关掉就像没装过，不占主笔一个字；已经记下的东西都留着，再打开接着用。</p>
    <div className="pt-mods">{mods.map((mod) => <ModCard key={mod.id} mod={mod} />)}</div>
  </section></div></div>;
}
