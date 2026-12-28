/** What the card has to show and to play, by name: how much was recognised, what is still wanting, whole galleries brought in, and a word to say when something was taken for somebody else. */
import { useEffect, useRef, useState } from 'react';
import type { ArtRow, ArtUse, ArtView } from '../../shared/api';
import { ART_USES, USE_NAMES } from '../../shared/art';
import { useProp } from '../parts/art';
import { Button, Chip, cx, Drop, Field, FileButton, Pick, useAsync } from '../parts/basic';
import { Icon } from '../parts/Icon';
import { Modal } from '../parts/Modal';
import { desk, useDesk } from '../store/desk';
import { bundled, chosen, dropped, parcels, type Dropped } from '../store/drop';
import { sizeOf } from '../store/text';

const PAGE = 60;
const ORIGIN: Record<ArtRow['origin'], string> = { player: '你定的', given: '来自图包', told: '主笔认出来的', seen: '在原卡页面上见过', card: '原卡写着的' };
const titleOf = ({ who, name }: Pick<ArtRow, 'who' | 'name'>) => [who, name].filter(Boolean).join(' · ');
const addresses = ({ src }: ArtRow) => ({ src: src[0] ?? '', ...(src.length > 1 ? { more: src.slice(1) } : {}) });

/** Waits until whatever is being taken in is through. */
async function settled(id: string): Promise<ArtView['imports'][number] | undefined> { for (;;) { const job = (await desk.call('art.list', { packId: id, limit: 1 })).imports.at(-1); if (job?.state !== 'running') return job; await new Promise((next) => setTimeout(next, 600)); } }

/** Fetched when it comes near, small. */
function Print({ item, id, onClick }: { item: ArtRow; id: string; onClick: () => void }) {
  const box = useRef<HTMLButtonElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => { const watch = new IntersectionObserver((seen) => { if (seen.some((one) => one.isIntersecting)) { setNear(true); watch.disconnect(); } }, { rootMargin: '240px' }); watch.observe(box.current!); return () => watch.disconnect(); }, []);
  const { url, lost } = useProp(near && item.use !== 'sound' ? addresses(item) : undefined, { of: { packId: id }, small: true });
  return <button type="button" ref={box} className="pt-print" data-use={item.use} onClick={onClick} title={`${titleOf(item)} · ${USE_NAMES[item.use]}`}><span>{url ? <img src={url} alt="" loading="lazy" draggable={false} onError={() => desk.art.lose(url)} /> : <Icon name={item.use === 'sound' ? 'sound' : 'image'} size={22} />}</span><b className={cx(lost && 'is-lost')}>{titleOf(item)}</b></button>;
}

/** One of them, large, with its name to correct. */
function Sheet({ item, id, onClose, onDone }: { item: ArtRow; id: string; onClose: () => void; onDone: () => void }) {
  const [use, setUse] = useState<ArtUse>(item.use);
  const [who, setWho] = useState(item.who);
  const [name, setName] = useState(item.name);
  const { url, lost } = useProp(addresses(item), { of: { packId: id }, sound: item.use === 'sound' });
  const done = async (work: () => Promise<unknown>, line: string) => { if (await desk.run(async () => { await work(); return true; }, line)) { onDone(); onClose(); } };
  const label = { use, who: who.trim(), name: name.trim() };
  const same = label.use === item.use && label.who === item.who && label.name === item.name;
  return <Modal title={titleOf(item)} onClose={onClose} foot={<><Button kind="quiet" icon="trash" onClick={() => void done(() => desk.call('art.set', { packId: id, key: item.key, art: null }), '往后不用这一张了')}>不用这一张</Button><Button kind="main" icon="check" disabled={same || !(label.who || label.name)} onClick={() => void done(() => desk.call('art.set', { packId: id, key: item.key, art: label }), '记下了')}>就这么定</Button></>}>
    <div className="pt-print-full">{item.use === 'sound' ? (url ? <audio src={url} controls /> : <Icon name="sound" size={34} />) : url ? <img src={url} alt={titleOf(item)} /> : <Icon name="image" size={34} />}</div>
    <p className="pt-dim">{lost ? '所有地址都打不开，可能是原站已经关了。' : `${ORIGIN[item.origin]}${item.size ? ` · ${sizeOf(item.size)}` : ''}${item.path ? ` · ${item.path}` : ''}`}</p>
    <Pick label="当作什么用" value={use} options={ART_USES.map((one) => ({ value: one, label: USE_NAMES[one] }))} onChange={(next) => setUse(next as ArtUse)} />
    <Field label="是谁的" value={who} onChange={setWho} placeholder="不属于谁就空着" />
    <Field label="叫什么" value={name} onChange={setName} placeholder={use === 'face' || use === 'figure' ? '平常的样子可以空着，别的写「开心」「生气」' : '写角色会用的那个词'} />
    <div className="pt-row"><FileButton small icon="image" accept={item.use === 'sound' ? 'audio/*' : 'image/*'} disabled={!(label.who || label.name)} onFiles={([file]) => { if (file) void done(async () => desk.call('art.give', { packId: id, ...label, upload: await desk.link.upload(file, file.name) }), '换上了'); }}>换成我自己的文件</FileButton></div>
  </Modal>;
}

/** What was called for and nobody has. One tap gives it a picture. */
function Wanting({ list, id, onDone }: { list: ArtView['missing']; id: string; onDone: () => void }) {
  const [all, setAll] = useState(false);
  if (!list.length) return null;
  const give = async (item: ArtView['missing'][number], file: File) => { const person = item.use === 'face' || item.use === 'figure'; if (await desk.run(async () => { await desk.call('art.give', { packId: id, use: item.use, who: person ? item.name : '', name: person ? '' : item.name, upload: await desk.link.upload(file, file.name) }); return true; }, `「${item.name}」有图了`)) onDone(); };
  return <><p className="pt-dim">正文点过名、还没有图的，点一下就能配上：</p><div className="pt-tags">{(all ? list : list.slice(0, 18)).map((item) => <FileButton small key={`${item.use}|${item.name}`} icon={item.use === 'sound' ? 'sound' : 'image'} accept={item.use === 'sound' ? 'audio/*' : 'image/*'} tip={`${USE_NAMES[item.use]}，给它配一张`} onFiles={([file]) => { if (file) void give(item, file); }}>{item.name}</FileButton>)}{!all && list.length > 18 ? <Chip onClick={() => setAll(true)}>还有 {list.length - 18} 个</Chip> : null}</div></>;
}

export function Artbook({ id }: { id: string }) {
  const [use, setUse] = useState<ArtUse | ''>('');
  const [query, setQuery] = useState('');
  const [pages, setPages] = useState(1);
  const [open, setOpen] = useState<ArtRow | null>(null);
  const [path, setPath] = useState('');
  const [sending, setSending] = useState<number | null>(null);
  // What the open story asks for in vain is known only once its card has been read through.
  const rev = useDesk(({ story }) => (story?.card?.id === id ? story.art : 0));
  const ask = { packId: id, ...(use ? { use } : {}), ...(query.trim() ? { query: query.trim() } : {}), limit: PAGE };
  const { value, problem, again } = useAsync(async () => { const all = await Promise.all(Array.from({ length: pages }, (_item, index) => desk.call('art.list', { ...ask, offset: index * PAGE }))); return { view: all[0]!, items: all.flatMap((part) => part.items) }; }, [id, use, query, pages, rev]);
  const job = value?.view.imports.at(-1);
  const busy = job?.state === 'running';
  useEffect(() => { if (!busy) return undefined; const timer = setTimeout(again, 900); return () => clearTimeout(timer); }, [value]);
  const taking = useRef(false);
  useEffect(() => { if (taking.current && !busy) desk.repaint(id); taking.current = busy; }, [busy]);
  const changed = () => { again(); desk.repaint(id); };
  const look = (next: ArtUse | '') => { setUse(next); setPages(1); };
  const bring = async (items: Dropped[]) => {
    const all = parcels(items);
    for (const [index, parcel] of all.entries()) {
      setSending(0);
      const sent = await desk.run(async () => { const file = await bundled(parcel); await desk.call('art.import', { packId: id, upload: await desk.link.upload(file, file.name, setSending) }); return true; });
      setSending(null);
      again();
      if (!sent || index === all.length - 1) return;
      // They are taken in one after the other, and only the last one is still to be seen below.
      const done = await settled(id);
      if (done?.state === 'failed') desk.toast('warning', `「${done.title}」没有收进来：${done.error}`);
    }
  };
  const fetch = async () => { if (path.trim() && await desk.run(async () => { await desk.call('art.import', { packId: id, path: path.trim() }); return true; })) { setPath(''); again(); } };
  const drop = async (lot: ArtView['lots'][number]) => { if (await desk.confirm({ title: `移走「${lot.title}」？`, body: `里面的 ${lot.count} 件会从本机删掉。你另外改过归属的不受影响。`, yes: '移走', danger: true }) && await desk.run(() => desk.call('art.forget', { packId: id, lot: lot.id }), '移走了')) changed(); };
  if (problem) return <section className="pt-board"><h4>美术与声音</h4><p className="pt-dim">{problem}</p><div className="pt-row"><Button small icon="again" onClick={again}>再试</Button></div></section>;
  if (!value) return <section className="pt-board"><h4>美术与声音</h4><p className="pt-dim" role="status">正在翻看原卡里的图，大卡头一回要几秒。</p></section>;
  const { view, items } = value;
  const total = Object.values(view.uses).reduce((sum, count) => sum + count, 0);
  const skipped = Object.entries(job?.skipped ?? {}).map(([why, count]) => `${count} 件${why}`).join('，');
  return <Drop hint="放下图包、文件夹或图片" onData={(data) => { void dropped(data).then(bring); }}><section className="pt-board pt-artbook"><h4>美术与声音<small>正文点名的图、谁的头像、哪个表情，都按名字从这里取</small></h4>
    {total ? <div className="pt-row"><div className="pt-tags" role="group" aria-label="只看一种">{([['', `全部 ${total}`], ...ART_USES.filter((one) => view.uses[one]).map((one) => [one, `${USE_NAMES[one]} ${view.uses[one]}`])] as [ArtUse | '', string][]).map(([one, label]) => <Chip key={one} {...(use === one ? { tone: 'accent' as const } : {})} onClick={() => look(one)}>{label}</Chip>)}</div>{total > 24 || query ? <Field value={query} onChange={(next) => { setQuery(next); setPages(1); }} placeholder="搜名字" /> : null}</div>
      : <p className="pt-dim">这张卡里没有认出图片和声音。有配套的图包，就从下面导进来；文件名就是它的名字。</p>}
    {items.length ? <div className="pt-prints">{items.map((item) => <Print key={item.key} item={item} id={id} onClick={() => setOpen(item)} />)}</div> : total ? <p className="pt-dim">没有叫这个名字的。</p> : null}
    {view.total > items.length ? <div className="pt-row"><Button small onClick={() => setPages(pages + 1)}>再看 {Math.min(PAGE, view.total - items.length)} 件</Button></div> : null}
    {view.off ? <div className="pt-row"><p className="pt-dim">有 {view.off} 件你说过不用。</p><Button small kind="quiet" onClick={() => void desk.run(() => desk.call('art.set', { packId: id, art: null }), '都放回来了').then(changed)}>都放回来</Button></div> : null}
    <Wanting list={view.missing} id={id} onDone={changed} />
    {view.lots.map((lot) => <p className="pt-pair" key={lot.id}><span>图包「{lot.title}」</span><b>{lot.count} 件 · {sizeOf(lot.size)}<Button small kind="quiet" icon="trash" tip={`移走「${lot.title}」`} disabled={busy} onClick={() => void drop(lot)} /></b></p>)}
    {sending !== null ? <p className="pt-dim" role="status">正在收进来<progress value={sending} max={1} /></p> : busy ? <p className="pt-dim" role="status">正在收「{job.title}」，{job.done}/{job.total || '…'}<progress value={job.total ? job.done / job.total : 0} max={1} /></p> : job?.state === 'failed' ? <p className="pt-dim" role="alert">「{job.title}」没有收进来：{job.error}{skipped ? `（${skipped}）` : ''}</p> : job ? <p className="pt-dim" role="status">「{job.title}」收好了，{job.kept} 件{skipped ? `；另有 ${skipped}，没有收` : ''}。</p> : null}
    <div className="pt-row"><FileButton icon="load" accept=".zip,.cbz,image/*,audio/*" multiple disabled={busy || sending !== null} onFiles={(files) => void bring(chosen(files))}>导入图包</FileButton><FileButton icon="load" folder disabled={busy || sending !== null} onFiles={(files) => void bring(chosen(files))}>选文件夹</FileButton><Field value={path} onChange={setPath} placeholder="或者贴上压缩包的路径，大图包这样更快" onEnter={() => void fetch()} /><Button disabled={busy || !path.trim()} onClick={() => void fetch()}>导入</Button></div>
    {open ? <Sheet key={open.key} item={open} id={id} onClose={() => setOpen(null)} onDone={changed} /> : null}
  </section></Drop>;
}
