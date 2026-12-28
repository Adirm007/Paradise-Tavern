/** The hall: the book left open, the shelf of cards, the drawer of saved stories. */
import { useMemo, useState, type CSSProperties } from 'react';
import type { ShelfPack as PackSummary, SessionSummary } from '../../shared/api';
import { Button, Chip, cx, Drop, Empty, Pick, Rule, Tap } from '../parts/basic';
import { Backup } from '../parts/Backup';
import { Tome, useCard } from '../parts/art';
import { Icon } from '../parts/Icon';
import { capabilityNames, packFacts, systemName } from '../store/card';
import { desk, playable, preferred, useDesk } from '../store/desk';
import { ago, sceneOf, when } from '../store/text';

export async function dropStory(item: SessionSummary): Promise<void> {
  const yes = await desk.confirm({ title: '删掉这份存档？', body: `「${item.title}」一共 ${item.turns} 幕，连同它的记忆、岔路和收发过的文件都会删掉，不能找回。想留一份的话，先创建完整备份。`, yes: '删掉', danger: true });
  if (yes) await desk.run(() => desk.call('story.delete', { id: item.id }), '已经删掉');
}
async function rename(item: SessionSummary): Promise<void> { const title = await desk.confirm({ title: '换个名字', body: '', yes: '好', field: { label: '故事的名字', value: item.title } }); if (title?.trim()) await desk.run(() => desk.call('story.rename', { id: item.id, title: title.trim() })); }

function Hero({ item, pack }: { item: SessionSummary; pack: PackSummary | undefined }) {
  const { cover, look, accent } = useCard(pack);
  return <section className="pt-hero pt-panel" style={{ ...(accent ? { '--tome': accent } : {}), ...(cover ? { '--art': `url("${cover.url}")` } : {}) } as CSSProperties}>
    <div className="pt-hero-art" aria-hidden="true" />
    {pack ? <Tome card={pack} size="l" onClick={() => void desk.open(item.id)} label={`继续 ${item.title}`} /> : null}
    <div className="pt-hero-text"><p className="pt-kicker">上次读到这里</p><h1>{item.title}</h1><p className="pt-hero-where">{[sceneOf(item.turns), when(item.time, item.place)].filter(Boolean).join(' · ')}</p>{item.excerpt ? <blockquote>{item.excerpt}</blockquote> : look?.tagline ? <blockquote>{look.tagline}</blockquote> : null}{item.problem ? <p className="pt-notice"><Icon name="warn" size={15} />{item.problem}</p> : null}<div className="pt-row"><Button kind="main" icon="book" onClick={() => void desk.open(item.id)}>接着读</Button>{pack ? <Button icon="plus" onClick={() => desk.go({ at: 'start', ...preferred(pack) })}>另开一篇</Button> : null}<small>{ago(item.updatedAt)}{pack ? ` · ${pack.title}` : ''}</small></div></div>
  </section>;
}

function Book({ pack, sessions }: { pack: PackSummary; sessions: SessionSummary[] }) {
  const mine = sessions.filter((item) => item.packId === pack.id);
  const { look } = useCard(pack);
  const current = playable(pack);
  return <article className={cx('pt-book', !pack.usable && 'is-worn')} data-card={pack.id} data-playable={pack.usable ? current.version : undefined} data-recommended={pack.recommendedPack?.version}>
    <Tome card={pack} onClick={() => desk.go({ at: 'pack', id: pack.id })} label={`查看 ${pack.title}`} />
    <div className="pt-book-label"><b title={pack.title}>{pack.title}</b><small>{pack.usable ? [mine.length ? `${mine.length} 份存档` : '还没翻开', pack.creator].filter(Boolean).join(' · ') : '要用原卡重新装订'}</small>
      {pack.usable && <div className="pt-imprint">
        {pack.recommendedPack && <button type="button" title={pack.recommendedPack.version} onClick={() => desk.go({ at: 'pack', ...preferred(pack), tab: 'versions' })}>推荐 · {pack.recommendedPack.version}</button>}
        <button type="button" title={current.version} onClick={() => desk.go({ at: 'pack', ...current, tab: 'versions' })}>可玩 · {current.version}</button>
      </div>}
      {pack.usable ? <span>{mine[0] ? <Button small kind="main" onClick={() => void desk.open(mine[0]!.id)}>续读</Button> : <Button small kind="main" onClick={() => desk.go({ at: 'start', ...preferred(pack) })}>开始</Button>}<Button small onClick={() => desk.go({ at: 'pack', id: pack.id })}>档案</Button></span> : <span><Button small icon="hammer" onClick={() => desk.go({ at: 'intake' })}>重新装订</Button></span>}</div>
    <div className="pt-book-card pt-panel" aria-hidden="true"><b>{pack.title}</b><p>{look?.tagline || pack.description.split('\n')[0] || '翻开看看。'}</p><div className="pt-tags"><Chip tone="accent">{systemName(pack.system)}</Chip>{capabilityNames(pack.capabilities).slice(0, 5).map((item) => <Chip key={item}>{item}</Chip>)}</div><small>{packFacts(pack).join(' · ')}</small></div>
  </article>;
}

function Slot({ item, pack, active }: { item: SessionSummary; pack: PackSummary | undefined; active: boolean }) {
  return <article className={cx('pt-slot', active && 'is-on')}><button type="button" className="pt-slot-main" onClick={() => void desk.open(item.id)}>{pack ? <Tome card={pack} size="s" /> : <span className="pt-slot-gone"><Icon name="book" size={22} /></span>}<span><b>{item.title}</b><small>{[sceneOf(item.turns), when(item.time, item.place)].filter(Boolean).join(' · ')}</small>{item.excerpt ? <p>{item.excerpt}</p> : null}{item.problem ? <p className="pt-bad">{item.problem}</p> : null}</span></button><footer><time>{ago(item.updatedAt)}</time>{active ? <Chip tone="good">正翻开着</Chip> : null}<Tap icon="edit" tip="改名" size={15} onClick={() => void rename(item)} /><Tap icon="trash" tip="删除" size={15} onClick={() => void dropStory(item)} /></footer></article>;
}

export function Library() {
  const library = useDesk((state) => state.library!);
  const [find, setFind] = useState('');
  const [only, setOnly] = useState('');
  const { packs, sessions } = library;
  const at = useMemo(() => new Map(packs.map((pack) => [pack.id, pack])), [packs]);
  const recent = useMemo(() => [...sessions].sort((a, b) => b.updatedAt - a.updatedAt), [sessions]);
  const first = recent.find((item) => item.id === library.active) ?? recent[0];
  const word = find.trim().toLowerCase();
  const shelf = packs.filter((pack) => !word || `${pack.title} ${pack.creator} ${pack.tags.join(' ')}`.toLowerCase().includes(word));
  const slots = recent.filter((item) => (!only || item.packId === only) && (!word || `${item.title} ${item.place} ${item.excerpt}`.toLowerCase().includes(word)));
  const take = (files: File[]) => {
    if (files.length === 1 && /\.jsonl$/i.test(files[0].name)) {
      desk.go({ at: 'import' }); desk.set({ picked: null }); stash.file = files[0]; return;
    }
    if (files.length) { desk.go({ at: 'intake' }); void desk.compile({ files }); }
  };
  return <Drop className="pt-library" hint="放下角色卡就装订，放下 .jsonl 就迁入旧档" onFiles={take}><div className="pt-scroll">
    {first ? <Hero item={first} pack={at.get(first.packId)} /> : <section className="pt-hero pt-panel is-blank"><div className="pt-hero-text"><p className="pt-kicker">乐园书库</p><h1>灯已经点上，书架还等着第一本书</h1><p>把你喜欢的角色卡拖进来。它会被拆开、重新装订，变成主笔能真正读懂、真正演起来的一本书。原卡的开局、状态栏、立绘和音乐都会留着。</p><div className="pt-row"><Button kind="main" icon="hammer" onClick={() => desk.go({ at: 'intake' })}>装订第一张卡</Button></div></div></section>}
    <div className="pt-bar"><h2><Icon name="shelf" size={20} />书架<small>{packs.length}</small></h2><div className="pt-search"><Icon name="search" size={16} /><input value={find} placeholder="找卡片或存档" onChange={(event) => setFind(event.target.value)} /></div><Button icon="hammer" onClick={() => desk.go({ at: 'intake' })}>装订新卡</Button></div>
    <p className="pt-import-note">主卡和配套文件可一起拖入。原卡首编会请主笔审读，可能消耗用量。新故事优先使用推荐版。</p>
    <div className="pt-shelf">{shelf.map((pack) => <Book key={pack.id} pack={pack} sessions={recent} />)}<button type="button" className="pt-book is-new" onClick={() => desk.go({ at: 'intake' })}><span className="pt-newbook"><Icon name="plus" size={30} /></span><span className="pt-book-label"><b>放一本新的</b><small>PNG / JSON / CharX</small></span></button></div>
    <Rule />
    <div className="pt-bar"><h2><Icon name="slots" size={20} />存档<small>{sessions.length}</small></h2>{packs.length > 1 && sessions.length ? <Pick value={only} onChange={setOnly} options={[{ value: '', label: '全部卡片' }, ...packs.map((pack) => ({ value: pack.id, label: pack.title }))]} /> : null}<Button icon="load" disabled={!packs.some((pack) => pack.usable)} onClick={() => desk.go({ at: 'import' })}>迁入酒馆旧档</Button></div>
    <Backup />
    {slots.length ? <div className="pt-slots">{slots.map((item) => <Slot key={item.id} item={item} pack={at.get(item.packId)} active={item.id === library.active} />)}</div> : <Empty plate icon="slots" title={sessions.length ? '没有符合的存档' : '还没有故事'}>{sessions.length ? '换个词，或者看看全部卡片。' : '从书架上抽一本，开始第一幕。'}</Empty>}
  </div></Drop>;
}
/** A log dropped on the hall waits here for the import screen. */
export const stash: { file: File | null } = { file: null };
