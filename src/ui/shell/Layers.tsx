/** Everything that floats above a screen: messages, questions, the pass phrase, the picture viewer. */
import { useEffect, useState } from 'react';
import { Area, Button, cx, Field, Tap } from '../parts/basic';
import { GiftView } from '../parts/art';
import { Icon } from '../parts/Icon';
import { Modal } from '../parts/Modal';
import { OldSave } from '../parts/OldSave';
import { Trimmer } from '../parts/who';
import { desk, useDesk, type Confirm } from '../store/desk';
import { sizeOf } from '../store/text';
import { Carrying, Trust } from './Carry';
import { FittingBar } from './Fitting';

function Question({ ask }: { ask: Confirm }) {
  const [text, setText] = useState(ask.field?.value ?? '');
  const done = () => ask.resolve(ask.field ? text : 'yes');
  return <Modal title={ask.title} onClose={() => ask.resolve(null)} foot={<><Button kind="quiet" onClick={() => ask.resolve(null)}>先不了</Button><Button kind={ask.danger ? 'danger' : 'main'} onClick={done}>{ask.yes}</Button></>}>{ask.body ? <p>{ask.body}</p> : null}{ask.field ? (ask.field.long ? <Area label={ask.field.label} value={text} onChange={setText} rows={6} /> : <Field label={ask.field.label} value={text} onChange={setText} onEnter={done} />) : null}</Modal>;
}

function Lens() {
  const lens = useDesk((state) => state.lens)!;
  const [url, setUrl] = useState(lens.url ?? '');
  const [zoom, setZoom] = useState(false);
  const { gift } = lens;
  useEffect(() => { let live = true; if (gift && gift.kind !== 'text') void desk.gift(gift).then((found) => { if (live) setUrl(found); }, (error: Error) => desk.toast('error', error.message)); return () => { live = false; }; }, [gift?.id]);
  const close = () => desk.set({ lens: null });
  const save = async () => { if (gift) { const { blob } = await desk.media.gift(desk.get().story!.id, gift); desk.save(gift.name, blob); } else if (lens.text) desk.save(`${lens.title}.txt`, lens.text); };
  const page = gift?.kind === 'text' && /\.html?$/i.test(gift.name) && lens.text;
  const picture = url && (!gift || gift.kind === 'image');
  return <Modal title={lens.title} wide onClose={close} foot={<><span className="pt-dim">{gift ? [gift.giver ? `${gift.giver} 给的` : '你递出的', sizeOf(gift.size), gift.note].filter(Boolean).join(' · ') : ''}</span>{gift?.path ? <Button icon="dock" onClick={() => void desk.link.reveal(gift.path).then((done) => { if (!done) void desk.copyOut(gift.path, '这里打不开本机文件，路径已复制'); })}>在旁边打开</Button> : null}{lens.text ? <Button icon="copy" onClick={() => void desk.copyOut(lens.text!)}>复制</Button> : null}{gift || lens.text ? <Button kind="main" icon="save" onClick={() => void save()}>存到本机</Button> : null}</>}>
    {picture ? <button type="button" className={cx('pt-lens-art', zoom && 'is-zoom')} onClick={() => setZoom(!zoom)} aria-label={zoom ? '缩小' : '放大'}><img src={url} alt={gift?.note || lens.title} /></button> : null}
    {gift?.kind === 'video' && url ? <video src={url} controls autoPlay /> : null}{gift?.kind === 'audio' && url ? <audio src={url} controls autoPlay /> : null}
    {page ? <iframe className="pt-lens-page" title={lens.title} sandbox="" srcDoc={lens.text} /> : lens.text !== undefined ? <pre className="pt-lens-text">{lens.text}</pre> : gift?.kind === 'text' ? <p className="pt-dim">正在取来…</p> : null}
    {gift?.kind === 'file' ? <p>这类文件要用本机的程序打开，先存到本机，或在旁边打开。</p> : null}
  </Modal>;
}

function Picked() {
  const files = useDesk((state) => state.picked)!;
  const close = () => desk.set({ picked: null });
  return <div className="pt-toast is-ask" role="status"><Icon name="clip" size={18} /><p>你在原卡里选了 {files.length === 1 ? `「${files[0]!.name}」` : `${files.length} 个文件`}，要一并递给主笔看吗？</p><Button small kind="main" onClick={() => { close(); void desk.giveAll(files); }}>递上</Button><Tap icon="close" tip="不用" size={14} onClick={close} /></div>;
}

export function Layers() {
  const { toasts, confirm, lens, phrase, picked, uploads } = { toasts: useDesk((state) => state.toasts), confirm: useDesk((state) => state.confirm), lens: useDesk((state) => state.lens), phrase: useDesk((state) => state.phrase), picked: useDesk((state) => state.picked), uploads: useDesk((state) => state.uploads) };
  const trimming = useDesk((state) => state.trimming?.url);
  const looking = useDesk((state) => state.looking);
  const trusting = useDesk((state) => state.trusting);
  return <>
    {lens ? <Lens key={lens.gift?.id ?? lens.title} /> : null}
    {phrase && !confirm ? <Carrying /> : null}
    {trusting ? <Trust /> : null}
    {looking ? <Modal wide title="旧档整理" onClose={() => desk.set({ looking: null })}><OldSave id={looking} /></Modal> : null}
    {trimming ? <Trimmer key={trimming} /> : null}
    {confirm ? <Question key={confirm.title} ask={confirm} /> : null}
    <div className="pt-toasts" aria-live="polite">
      {uploads.map((item) => <div className="pt-toast" key={`up-${item.id}`} role="status"><Icon name="load" size={17} /><p>正在递上「{item.name}」</p><progress value={item.done} max={1} /></div>)}
      {picked ? <Picked /> : null}
      <FittingBar />
      {toasts.map((item) => <div className="pt-toast" key={item.id} data-level={item.level} role={item.level === 'error' ? 'alert' : 'status'}><Icon name={item.level === 'good' ? 'check' : item.level === 'info' ? 'spark' : 'warn'} size={17} /><p>{item.text}</p>{item.action ? <Button small onClick={() => { item.action!.run(); desk.dismiss(item.id); }}>{item.action.label}</Button> : null}<Tap icon="close" tip="关掉" size={13} onClick={() => desk.dismiss(item.id)} /></div>)}
    </div>
  </>;
}
export const Tray = () => { const tray = useDesk((state) => state.story?.tray); return tray?.length ? <div className="pt-tray" aria-label="将随下一句话递出">{tray.map((gift) => <GiftView key={gift.id} gift={gift} small onDrop={() => void desk.takeBack(gift)} />)}</div> : null; };
