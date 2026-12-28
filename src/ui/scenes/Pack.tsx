/** A card's file: what it is, what became of every piece of it, and everything that can be done with it. */
import { useRef, useState, type CSSProperties } from 'react';
import { ABILITIES } from '../../shared/abilities';
import type { PackCsp, PackDetail, PackRef } from '../../shared/api';
import { LOOKS } from '../../shared/looks';
import { Button, Chip, cx, Empty, Field, Pick, Rule, Tabs, useAsync } from '../parts/basic';
import { PublicNotes } from '../parts/Observe';
import { Capabilities, Understanding } from '../parts/Review';
import { Tome, useCard } from '../parts/art';
import { Icon } from '../parts/Icon';
import { LoreList } from '../drawers/Lore';
import { capabilityNames, packFacts, systemName } from '../store/card';
import { Artbook } from './Artbook';
import { compileHistory, desk, playable, preferred, sameEdition, useDesk } from '../store/desk';

const KIND: Record<string, string> = { lore: '世界书', regex: '正则', script: '脚本', opening: '开场', field: '角色字段', extension: '扩展数据', prompt: '预设', task: '任务', asset: '素材', fragment: '片段' };
const STATUS: [string, string, string][] = [['reused', '原样保留', 'good'], ['compiled', '编成规则', 'accent'], ['merged', '并入状态', 'accent'], ['kept-disabled', '原本就关着', 'dim'], ['superseded', '原生机制接手', 'dim'], ['pending', '待编译', 'bad']];

const MOMENT: Record<string, string> = { open: '故事开始时', prepare: '每一幕动笔之前', commit: '每一幕写完落盘时', button: '你按下按钮时' };
const program = ({ phases, schema, buttons }: PackDetail['programs'][number]) => [schema ? '核对每一处数值改动，不合规矩的改不进去' : '', phases.length ? `${phases.map((item) => MOMENT[item] ?? item).join('、')}自动运行` : '', buttons.length ? `按钮：${buttons.join('、')}` : ''].filter(Boolean).join('；');

function Ledger({ detail }: { detail: PackDetail }) {
  const kinds = [...new Set(detail.ledger.map((item) => item.kind))];
  const all = detail.ledger.reduce((sum, item) => sum + item.count, 0);
  return <><section className="pt-board"><h4>技术编译通过<small>{detail.manifest.version}</small></h4></section>
    <Understanding detail={detail} /><Capabilities detail={detail} /><Rule />
    <p className="pt-dim">原卡的 {all} 件东西，每一件去了哪里：</p><div className="pt-ledger">{kinds.map((kind) => { const rows = detail.ledger.filter((item) => item.kind === kind); const total = rows.reduce((sum, item) => sum + item.count, 0); return <div key={kind}><span>{KIND[kind] ?? kind}<b>{total}</b></span><div className="pt-ledger-bar">{STATUS.map(([status, label, tone]) => { const count = rows.find((item) => item.status === status)?.count ?? 0; return count ? <i key={status} data-tone={tone} style={{ flexGrow: count }} title={`${label} ${count}`} /> : null; })}</div></div>; })}</div><div className="pt-tags">{STATUS.map(([status, label, tone]) => { const count = detail.ledger.filter((item) => item.status === status).reduce((sum, item) => sum + item.count, 0); return count ? <Chip key={status} tone={tone as 'good'}>{label} {count}</Chip> : null; })}</div>
    {detail.superseded.length ? <details className="pt-record"><summary><b>由原生机制接手的</b><small>{detail.superseded.length}</small></summary><div>{detail.superseded.map((item, index) => <p className="pt-pair is-long" key={index}><span>{KIND[item.kind]}「{item.title}」</span><b>{item.reason}</b></p>)}</div></details> : null}
    <details className="pt-record"><summary><b>完整编译报告</b></summary><div><pre className="pt-lens-text">{detail.report}</pre><Button small icon="copy" onClick={() => void desk.copyOut(detail.report)}>复制</Button></div></details></>;
}

function Domains({ detail }: { detail: PackDetail }) {
  const [text, setText] = useState('');
  const own = detail.manifest.csp;
  const added = detail.csp;
  const save = (next: Partial<PackCsp>) => void desk.run(() => desk.call('pack.csp', { id: detail.manifest.id, csp: next }), '记下了。关掉面板再打开一次就生效');
  const list = (items: string[] | undefined, onDrop?: (item: string) => void) => (items?.length ? <div className="pt-tags">{items.map((item) => <span className="pt-chip" key={item}><Icon name="globe" size={12} /><span>{item.replace(/^https?:\/\//, '')}</span>{onDrop ? <button type="button" aria-label={`移除 ${item}`} onClick={() => onDrop(item)}><Icon name="close" size={11} /></button> : null}</span>)}</div> : <p className="pt-dim">没有</p>);
  return <><p className="pt-dim">原卡的界面只能访问它自己写明的这些站点，别的一概连不上。</p><h4>图片、字体、脚本</h4>{list(own.resourceDomains)}<h4>读取数据</h4>{list(own.connectDomains)}<h4>内嵌页面</h4>{list(own.frameDomains)}<Rule /><h4>你额外放行的</h4>{list(added.resourceDomains, (item) => save({ ...added, resourceDomains: added.resourceDomains!.filter((one) => one !== item) }))}<div className="pt-row"><Field value={text} onChange={setText} placeholder="https://img.example.com" onEnter={() => { if (text.trim()) { save({ ...added, resourceDomains: [...added.resourceDomains ?? [], text.trim()] }); setText(''); } }} /><Button small disabled={!/^https:\/\/\S+$/.test(text.trim())} onClick={() => { save({ ...added, resourceDomains: [...added.resourceDomains ?? [], text.trim()] }); setText(''); }}>放行</Button></div></>;
}

export function PackScene({ id, version, reviewVersion, tab: start }: { id: string; version?: string; reviewVersion?: string; tab?: string }) {
  const library = useDesk(state => state.library!);
  const jobs = useDesk(state => state.jobs);
  const summary = library.packs.find(item => item.id === id);
  const { sessions } = library;
  const [tab, setTab] = useState(start ?? 'about');
  const [lookup, setLookup] = useState('');
  const pinned = useRef<PackRef>(version ? { id, version, reviewVersion } : summary ? preferred(summary) : { id, version: '' });
  const { value: detail, problem, again } = useAsync(async () => {
    const wanted = pinned.current;
    const data: PackDetail & { reviewVersions?: string[]; jobId?: string } = await desk.call('pack', wanted.version ? wanted : { id });
    if (data.manifest.id !== id || (wanted.version && data.manifest.version !== wanted.version) ||
        (wanted.reviewVersion && data.manifest.reviewVersion !== wanted.reviewVersion)) throw new Error('未取得指定的玩法版本和审读快照，请重新读取。');
    if (data.reviewSnapshot && !sameEdition(data.reviewSnapshot.pack, data.manifest)) throw new Error('这份审读证据与卡包版本不符。');
    pinned.current = { id, version: data.manifest.version, reviewVersion: data.manifest.reviewVersion };
    return data;
  }, [id, version, reviewVersion, summary?.versions.join(), summary?.reviewVersion, summary?.installedAt,
    summary?.playablePack?.reviewVersion, summary?.recommendedPack?.reviewVersion]);
  const { cover, accent } = useCard(detail?.manifest ?? summary);
  if (!summary) return <Empty plate icon="book" title="书架上没有这本书"><Button onClick={() => desk.go({ at: 'library' })}>回书库</Button></Empty>;
  const showing = detail ? { ...summary, ...detail.manifest, system: detail.manifest.state.system } : summary;
  const recommendation = summary.recommendedPack ?? (detail?.recommendedPack && summary.versions.includes(detail.recommendedPack.version) ? detail.recommendedPack : undefined);
  const latest = summary.playablePack ?? detail?.playablePack ?? playable(summary);
  const selected = pinned.current;
  const records = compileHistory(library, jobs).filter(job => job.pack?.id === id && job.pack.version === selected.version);
  const reviews = [...new Set([
    selected.reviewVersion, ...(detail?.reviewVersions ?? []),
    ...[recommendation, latest, ...records.map(row => row.pack)].map(ref => ref?.version === selected.version ? ref.reviewVersion : undefined),
  ].filter((item): item is string => !!item))];
  const switchTo = (ref: PackRef) => desk.go({ at: 'pack', id, version: ref.version, reviewVersion: ref.reviewVersion, tab });
  const mine = sessions.filter((item) => item.packId === id);
  const remove = async (which?: string) => { const bound = mine.filter((item) => !which || item.packVersion === which); const yes = await desk.confirm({ title: which ? `移走 ${which} 版？` : `把「${summary.title}」移出书架？`, body: bound.length ? `有 ${bound.length} 份存档绑定着它。存档会留着，但要重新装上同一版才能接着写。` : which ? '只删除书库里的编译结果，不会动你的原卡文件。' : '书库里的编译结果和给它导入的图包会删掉，不会动你的原卡文件。', yes: '移走', danger: true }); if (!yes) return; const done = await desk.run(() => desk.call('pack.remove', { id, ...(which ? { version: which } : {}) }), '已经移走'); if (done && (!which || which === selected.version)) {
    const remaining = desk.get().library?.packs.find(item => item.id === id);
    desk.go(remaining ? { at: 'pack', ...preferred(remaining), tab: 'versions' } : { at: 'library' }, { replace: true });
  } };
  const about = detail ? <><PublicNotes snapshot={detail.reviewSnapshot} />{detail.manifest.description ? <div className="pt-prose">{detail.manifest.description.split(/\n+/).map((line, index) => <p key={index}>{line}</p>)}</div> : null}<div className="pt-facts">{([['设定', detail.manifest.counts.lore], ['带条件的设定', detail.manifest.counts.conditional], ['开场', detail.manifest.counts.openings], ['引擎程序', detail.manifest.counts.programs], ['正则', detail.manifest.counts.regexes], ['素材', detail.manifest.counts.media]] as const).filter(([, count]) => count).map(([name, count]) => <div key={name}><b>{count}</b><span>{name}</span></div>)}</div>{detail.look ? <p className="pt-dim"><Icon name="palette" size={14} /> 专属装帧：{LOOKS[detail.look.base].name}。{detail.look.why}。</p> : null}{detail.manifest.credits ? <details className="pt-record"><summary><b>署名与许可</b></summary><div className="pt-prose">{detail.manifest.credits.split(/\n+/).map((line, index) => <p key={index}>{line}</p>)}</div></details> : null}{detail.manifest.tags.length ? <div className="pt-tags">{detail.manifest.tags.map((item) => <Chip key={item}>{item}</Chip>)}</div> : null}<Artbook id={id} key={id} /></> : null;
  const works = detail ? <>
    <Capabilities detail={detail} />
    {detail.affordances.length ? <section className="pt-board"><h4>在这里变成真的<small>原卡只能假装的地方</small></h4>{detail.affordances.map((item) => <article className="pt-real" key={item.id}><b>{item.title}<Chip tone="accent">{item.ability === 'exchange' ? '递东西' : ABILITIES.find((one) => one.id === item.ability)?.title}</Chip></b><p><s>{item.was}</s></p><p>{item.now}</p>{item.source.length ? <small>见于 {item.source.join('、')}</small> : null}</article>)}</section> : null}
    {detail.programs.length ? <section className="pt-board"><h4>引擎替你守着的规则<small>由程序执行，不靠主笔记性</small></h4>{detail.programs.map((item, index) => <p className="pt-pair is-long" key={index}><span>{program(item)}</span><b>{item.title.replace(/（[a-z_]+）$/, '')}</b></p>)}</section> : null}
    {detail.views.length || detail.scripts.length ? <section className="pt-board"><h4>原卡界面</h4>{detail.views.map((item) => <p className="pt-pair is-long" key={item.id}><span>{({ opening: '开局面板', hud: '状态栏', message: '正文美化', page: '独立页面' } as Record<string, string>)[item.role]}</span><b>{item.title}</b></p>)}{detail.scripts.map((item, index) => <p className="pt-pair is-long" key={index}><span>{item.native ? '逻辑已由引擎执行' : item.enabled ? '界面脚本' : '原本关着'}</span><b>{item.title}</b></p>)}</section> : null}
    {detail.tasks.length ? <section className="pt-board"><h4>幕后推演</h4>{detail.tasks.map((item) => <p className="pt-pair is-long" key={item.title}><span>{item.title}</span><b>{item.note}</b></p>)}</section> : null}{detail.actions.length ? <section className="pt-board"><h4>专属检定</h4>{detail.actions.map((item) => <p className="pt-pair is-long" key={item.id}><span>{item.title}</span><b>{item.description}</b></p>)}</section> : null}
    {!detail.manifest.capabilityIndex?.mechanisms.length && !detail.dynamicViews?.length && !detail.actions.length && !detail.affordances.length && !detail.views.length && !detail.tasks.length && !detail.scripts.length && !detail.programs.length ? <Empty icon="book" title="一张干净的文字卡">没有自带的界面和机关。舞台会按它的题材与封面专门装扮。</Empty> : null}</> : null;
  return <div className="pt-scroll pt-packscene" style={{ ...(accent ? { '--tome': accent } : {}), ...(cover ? { '--art': `url("${cover.url}")` } : {}) } as CSSProperties}>
    <section className="pt-dossier" data-pack-version={selected.version} data-review-version={selected.reviewVersion}>
      <Tome card={showing} size="l" /><div>
        <p className="pt-kicker">{[showing.creator, systemName(showing.system)].filter(Boolean).join(' · ')}</p>
        <h1>{showing.title}</h1><p className="pt-hero-where">{packFacts(showing).join(' · ')}</p>
        <div className="pt-tags">{capabilityNames(showing.capabilities).map(item => <Chip key={item} tone="accent">{item}</Chip>)}</div>
        {summary.usable ? <>
          <div className="pt-edition">
            <p>正在看 · {selected.version}</p>
            <div data-playable={latest.version}>最近可玩 · {latest.version}
              {!sameEdition(latest, selected) && <Button small onClick={() => switchTo(latest)}>查看可玩版</Button>}</div>
            <div data-recommended={recommendation?.version}>推荐 · {recommendation?.version ?? '增强版尚未发布'}
              {recommendation && !sameEdition(recommendation, selected) && <Button small onClick={() => switchTo(recommendation)}>查看推荐版</Button>}</div>
          </div>
          <div className="pt-row">
            <Button kind="main" icon="quill" disabled={!detail} onClick={() => desk.go({ at: 'start', ...selected })}>开一段新故事</Button>
            {mine[0] && <Button icon="book" onClick={() => void desk.open(mine[0]!.id)}>续读「{mine[0].title}」</Button>}
            <Button icon="load" onClick={() => desk.go({ at: 'import', id })}>迁入旧档</Button>
          </div>
        </> : <p className="pt-notice"><Icon name="warn" size={15} />{summary.note || '这是旧版编译器的产物，请用原卡重新装订。'}</p>}
      </div>
    </section>
    {(tab === 'ledger' || tab === 'versions') && <div className="pt-version-choice">
      <Pick label="玩法版本" value={selected.version} options={summary.versions.map(item => ({ value: item, label: item }))}
        onChange={next => switchTo({ id, version: next })} />
      {!!reviews.length && <Pick label="审读快照" value={selected.reviewVersion ?? ''} options={reviews.map(item => ({
        value: item, label: [item === recommendation?.reviewVersion && '推荐', item === latest.reviewVersion && '最近安装', item].filter(Boolean).join(' · '),
      }))} onChange={next => switchTo({ ...selected, reviewVersion: next })} />}
      <Button small icon="again" onClick={again}>刷新档案</Button>
      {!detail?.reviewVersions && <details className="pt-record"><summary><b>按审读编号查看</b></summary>
        <div><Field label="审读版本" value={lookup} onChange={setLookup} onEnter={() => { if (lookup.trim()) switchTo({ ...selected, reviewVersion: lookup.trim() }); }} />
          <Button small disabled={!lookup.trim()} onClick={() => switchTo({ ...selected, reviewVersion: lookup.trim() })}>打开快照</Button></div>
      </details>}
    </div>}
    <Tabs label="档案" value={tab} onChange={setTab} items={[{ id: 'about', label: '概要' }, { id: 'openings', label: '开场', badge: detail?.openings.length ?? 0 }, { id: 'works', label: '机关' }, { id: 'lore', label: '设定' }, { id: 'ledger', label: '编译台账' }, { id: 'research', label: '考据', badge: detail?.research.length ?? 0 }, { id: 'domains', label: '外联' }, { id: 'versions', label: '版本' }]} />
    <div className="pt-panel pt-file">{problem ? <Empty icon="warn" title="档案没有打开"><p>{problem}</p><Button small onClick={() => switchTo(preferred(summary))}>查看当前开局版</Button><Button small onClick={again}>再试</Button></Empty> : !detail ? <p className="pt-dim">正在打开档案…</p> : tab === 'about' ? about : tab === 'works' ? works : tab === 'ledger' ? <Ledger key={JSON.stringify(selected)} detail={detail} /> : tab === 'domains' ? <Domains detail={detail} /> : tab === 'lore' ? <>{summary.versions.length > 1 && <p className="pt-dim">设定检索使用书库当前卡片，未按历史审读快照筛选。</p>}<LoreList packId={id} /></>
      : tab === 'openings' ? <div className="pt-openings">{detail.openings.map((item, index) => <article key={item.id} className="pt-opening"><b>{index + 1}　{item.title}</b>{item.panel ? <p>由原卡自己的开局面板接手，所有选项和自由填写都在里面。</p> : <p>{item.excerpt}</p>}{item.facts.length ? <div className="pt-tags">{item.facts.map((fact) => <Chip key={fact.name} tip={fact.name}>{fact.value}</Chip>)}</div> : null}<Button small onClick={() => desk.go({ at: 'start', ...selected, opening: item.id })}>从这里开始</Button></article>)}</div>
      : tab === 'research' ? (detail.research.length ? detail.research.map((item) => <article className="pt-memo" key={JSON.stringify([item.key, item.kind, item.version, item.storyId, item.bornTurn])}><b>{item.key}</b>
        <small>{[item.kind && { public: '公开资料', adaptation: '卡内改编', session: '本局资料' }[item.kind], item.version, item.checkedAt && new Date(item.checkedAt).toLocaleString()].filter(Boolean).join(' · ')}</small><p>{item.summary}</p>
        {item.conflicts?.map((text, index) => <p key={index} className="pt-notice">{text}</p>)}<footer><small>{item.sources.map((url) => <a key={url} href={url} onClick={(event) => { event.preventDefault(); void desk.openLink(url); }}>{url.replace(/^https?:\/\//, '')}</a>)}</small><Button small kind="quiet" icon="trash" tip="删掉这条考据" onClick={() => void desk.run(() => desk.call('research.remove', { packId: id, key: item.key, ...(item.kind ? { provenance: { kind: item.kind, version: item.version, storyId: item.storyId, bornTurn: item.bornTurn } } : {}) })).then(again)} /></footer></article>) : <Empty icon="search" title="还没有考据">主笔需要核实真实存在的作品、地点、典故时会联网查证，结果留在这里，同一张卡的故事都能用。</Empty>)
      : <><div className="pt-editions">{detail.versions.map((item) => { const kept = mine.filter((one) => one.packVersion === item).length; return <div key={item} className={cx(item === detail.manifest.version && 'is-on')}><Icon name="book" size={20} /><b>{item.replace(/-[0-9a-f]{6,}$/, '')}<code>{/-[0-9a-f]{6,}$/.exec(item)?.[0].slice(1) ?? ''}</code></b>{item === detail.manifest.version ? <Chip tone="accent">在看</Chip> : <Button small kind="quiet" onClick={() => desk.go({ at: 'pack', id, version: item, tab: 'versions' })}>看这一版</Button>}<small>{kept ? `${kept} 份存档在用` : '没有存档在用'}</small><Button small kind="quiet" icon="trash" tip={`移走 ${item}`} onClick={() => void remove(item)} /></div>; })}</div><p className="pt-dim">存档会记住自己用的是哪一版。装新版不会影响旧存档，要不要升级由你决定。</p><div className="pt-row"><Button small icon="hammer" onClick={() => desk.go({ at: 'intake' })}>装订新版本</Button><Button small kind="danger" icon="trash" onClick={() => void remove()}>整本移出书架</Button></div></>}</div>
  </div>;
}
