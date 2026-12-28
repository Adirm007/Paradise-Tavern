/** Where the story plays: the card's own page or the built-in stage, the line to write on, and the drawers beside them. */
import { useState } from 'react';
import { MOD_PANELS } from '../../mods/ui';
import { Tome } from '../parts/art';
import { Button, Drop, Empty, Pick } from '../parts/basic';
import { Icon } from '../parts/Icon';
import { Boundary } from '../shell/Boundary';
import { Views } from '../shell/Nav';
import { Drawer, Marks } from '../drawers/Dock';
import { Book } from '../stage/Book';
import { Composer } from '../stage/Composer';
import { useMode } from '../stage/mode';
import { PageSlot } from '../stage/PageSlot';
import { Theatre } from '../stage/Theatre';
import { DynamicViews } from '../stage/Dynamic';
import { Waiting } from '../stage/Waiting';
import { desk, useDesk } from '../store/desk';
import { StartScene } from './Start';

/** Nothing is written and no card was ever chosen: all it needs is a book to begin from. */
function Cardless({ id }: { id: string }) {
  const library = useDesk((state) => state.library!);
  const packs = library.packs.filter((item) => item.usable);
  const tie = (packId: string) => void desk.run(() => desk.call('story.rebind', { story: id, packId }));
  return <div className="pt-scroll pt-cardless">
    <Empty plate icon="book" title="这一卷还没有选卡">{packs.length ? '挑一本，接着就翻到它的开局。' : '先放一张卡到书架上，再回来开局。'}</Empty>
    <div className="pt-shelf">
      {packs.map((pack) => <article key={pack.id} className="pt-book" data-card={pack.id}><Tome card={pack} onClick={() => tie(pack.id)} label={`用《${pack.title}》开局`} /><div className="pt-book-label"><b title={pack.title}>{pack.title}</b><small>{pack.creator || '佚名'}</small><span><Button small kind="main" onClick={() => tie(pack.id)}>用这本开局</Button></span></div></article>)}
      <button type="button" className="pt-book is-new" onClick={() => desk.go({ at: 'intake' })}><span className="pt-newbook"><Icon name="plus" size={30} /></span><span className="pt-book-label"><b>放一本新的</b><small>PNG / JSON / CharX</small></span></button>
    </div>
  </div>;
}

/** A story whose card has left the shelf can still be read, and can be tied to a card again. */
function Lost() {
  const story = useDesk((state) => state.story!);
  const library = useDesk((state) => state.library!);
  const own = library.sessions.find((item) => item.id === story.id);
  const packs = library.packs.filter((item) => item.usable);
  const moved = packs.find((item) => item.id === own?.packId);
  const [pick, setPick] = useState('');
  const chosen = pick || packs[0]?.id || '';
  const tie = (packId: string) => void desk.run(() => desk.call('story.rebind', { story: story.id, packId }), '接好了，进度原样保留');
  const again = <Button small {...(moved ? {} : { kind: 'main' as const })} icon="hammer" onClick={() => desk.go({ at: 'intake' })}>{moved ? '装订原来那版' : '装订原卡'}</Button>;
  if (moved) return <div className="pt-notice is-bar"><Icon name="warn" size={18} /><p>这段故事写在《{moved.title}》的 {own!.packVersion} 版上，书架上现在是 {moved.version}。换过去进度原样保留，新版多出来的状态会补上。</p><div className="pt-row"><Button small kind="main" icon="book" onClick={() => tie(moved.id)}>换到现有版本</Button>{again}</div></div>;
  return <div className="pt-notice is-bar"><Icon name="warn" size={18} /><p>{story.problem ? `${story.problem.replace(/。$/, '')}。` : '这段故事的卡不在书架上。'}先前写过的都还能看，要接着写，得把卡装回来。</p><div className="pt-row">{again}{packs.length ? <><Pick value={chosen} options={packs.map((item) => ({ value: item.id, label: item.title }))} onChange={setPick} /><Button small onClick={() => tie(chosen)}>接到这张卡</Button></> : null}</div></div>;
}

/** Brought over before texts were gone over: offered once, where the leftovers are met. */
function Leftovers() {
  const id = useDesk((state) => state.story!.id);
  const later = useDesk((state) => state.library!.prefs[`ui.untidied:${id}`] === true);
  const [busy, setBusy] = useState(false);
  if (later) return null;
  return <div className="pt-notice is-bar"><Icon name="spark" size={18} /><p>这段故事是早先从旧档迁来的，正文里还留着旧环境的标签和思考稿。整理只拆外壳，正文一个字不动。</p><div className="pt-row"><Button small kind="main" disabled={busy} onClick={() => { setBusy(true); void desk.tidy(id).finally(() => setBusy(false)); }}>{busy ? '正在整理…' : '整理旧档'}</Button><Button small kind="quiet" onClick={() => void desk.pref(`ui.untidied:${id}`, true)}>先不用</Button></div></div>;
}

/** The plugins that keep an eye on the story while it is being played. */
function Watches() {
  const mods = useDesk((state) => state.story?.mods);
  return <>{Object.entries(mods ?? {}).map(([id, here]) => { const Watch = here.on && here.view !== undefined ? MOD_PANELS[id]?.Watch : undefined; return Watch ? <Boundary key={id} name={desk.get().library?.mods.find((mod) => mod.id === id)?.title ?? id}><Watch /></Boundary> : null; })}</>;
}

export function StageScene({ wide }: { wide: boolean }) {
  const story = useDesk((state) => state.story);
  const view = useDesk((state) => state.view);
  const mode = useMode(wide);
  if (!story) return <Empty plate icon="book" title="还没有翻开故事">从书架上选一本，或者接着读上次的存档。<div className="pt-row is-center"><Button kind="main" icon="shelf" onClick={() => desk.go({ at: 'library' })}>去书库</Button></div></Empty>;
  // Put on the shelf before anyone chose where it begins.
  if (story.card && !story.turns.length) return <StartScene key={story.id} id={story.card.id} version={story.card.version} into={story.id} />;
  if (!story.card && !story.turns.length) return <Cardless id={story.id} />;
  const built = view === 'stage' || !story.card?.page;
  const panel = built && story.turns.length === 1 && story.turns[0]!.panel;
  return <div className="pt-stage" data-mode={built ? mode : 'page'}>
    <Drop className="pt-play" hint={`递给${story.char || '对方'}`} onFiles={(files) => void desk.giveAll(files)}>
      {wide ? null : <Views />}
      <DynamicViews story={story} key={`views:${story.id}`} />
      {story.card ? null : <Lost />}
      {story.card && story.imported && !story.tidied ? <Leftovers /> : null}
      {panel ? <div className="pt-notice is-bar"><Icon name="page" size={18} /><p>{story.card?.page ? '这个开场要在原卡自己的开局面板里填写。' : '这个开场原本由面板接手，可以直接在下面说第一句话。'}</p>{story.card?.page ? <Button small kind="main" onClick={() => desk.setView('page')}>打开开局面板</Button> : null}</div> : null}
      <Boundary name={built ? '舞台' : '原卡界面'} reset={`${story.id}${view}${mode}`}>{built ? (mode === 'theatre' ? <Theatre key={story.id} /> : <Book key={story.id} />) : <PageSlot />}</Boundary>
      <Waiting />
      {built ? <Composer key={story.id} slim={!wide} /> : null}
    </Drop>
    <Marks row={!wide} />
    <Drawer wide={wide} />
    <Watches key={story.id} />
  </div>;
}
