/** Who the player is: faces to pick from, wherever a story, a new one or an old log asks. */
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as Press } from 'react';
import { newPersona, type Persona } from '../../shared/persona';
import { desk, useDesk } from '../store/desk';
import { hueOf } from '../store/text';
import { Button, cx, Slide } from './basic';
import { Icon } from './Icon';
import { Modal } from './Modal';

/** One of the player's people, as a framed picture or the first letter of the name. */
export function PersonFace({ person, size }: { person: Pick<Persona, 'id' | 'name' | 'face'>; size?: number }) {
  const url = useDesk(() => (person.face ? desk.faceOf(person.id) : ''));
  return <span className="pt-portrait avatar" style={{ ...(size ? { '--pt-portrait': `${size}px` } : {}), '--hue': hueOf(person.name) } as CSSProperties} aria-hidden="true">{url ? <img src={url} alt="" draggable={false} /> : <b>{[...person.name][0] ?? '？'}</b>}</span>;
}

/** Everyone in a row; one tap is the whole choice. */
export function WhoPicker({ value, onPick, blank, more = true }: { value: string; onPick: (id: string) => void; /** What picking nobody in particular is called, when that is possible. */ blank?: string; more?: boolean }) {
  const people = useDesk((state) => state.library!.personas);
  return <div className="pt-who" role="radiogroup" aria-label="你是谁">
    {blank ? <button type="button" role="radio" aria-checked={!value} className={cx('is-blank', !value && 'is-on')} onClick={() => onPick('')}><i><Icon name="quill" size={20} /></i><span>{blank}</span></button> : null}
    {people.map((item) => <button type="button" role="radio" aria-checked={value === item.id} key={item.id} className={cx(value === item.id && 'is-on')} title={[item.name, item.note].filter(Boolean).join(' · ')} onClick={() => onPick(item.id)}><i className="is-face"><PersonFace person={item} /></i><span>{item.name}</span>{item.note ? <small>{item.note}</small> : null}</button>)}
    {more ? <button type="button" className="is-more" onClick={() => desk.go({ at: 'me' })}><i><Icon name={people.length ? 'edit' : 'plus'} size={18} /></i><span>{people.length ? '管理' : '新建身份'}</span></button> : null}
  </div>;
}

/** Who the player is in the open story becomes one of the saved people, and the story follows them from then on. */
export async function keepAsPerson(): Promise<void> {
  const { story } = desk.get();
  if (!story) return;
  const person = newPersona({ name: story.user, text: story.persona });
  if (await desk.keepPerson(person)) await desk.run(() => desk.call('story.wear', { story: story.id, id: person.id }), `「${person.name}」存成身份了，别的故事里也能用`);
}

const OUT = 720;
/** Drag and zoom until the frame holds the face. Opens on the top of the picture, where faces usually are. */
export function Trimmer() {
  const { url, file, resolve } = useDesk((state) => state.trimming)!;
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [at, setAt] = useState({ x: 0, y: 0 });
  const image = useRef<HTMLImageElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const held = useRef<{ x: number; y: number; from: { x: number; y: number } } | null>(null);
  // Everything is measured in frame widths: at zoom 1 the short side of the picture fills the frame.
  const [w, h] = size ? [Math.max(1, size.w / size.h) * zoom, Math.max(1, size.h / size.w) * zoom] : [1, 1];
  const keep = (x: number, y: number, [a, b] = [w, h]) => ({ x: Math.min(0, Math.max(1 - a, x)), y: Math.min(0, Math.max(1 - b, y)) });
  const scale = (next: number) => { const [a, b] = [(w / zoom) * next, (h / zoom) * next]; setZoom(next); setAt(keep(0.5 - ((0.5 - at.x) / w) * a, 0.5 - ((0.5 - at.y) / h) * b, [a, b])); };
  const start = (event: Press) => { event.currentTarget.setPointerCapture(event.pointerId); held.current = { x: event.clientX, y: event.clientY, from: at }; };
  const move = (event: Press) => { if (!held.current) return; const side = frame.current!.offsetWidth; setAt(keep(held.current.from.x + (event.clientX - held.current.x) / side, held.current.from.y + (event.clientY - held.current.y) / side)); };
  // React listens to the wheel passively; the page must not scroll under the frame.
  useEffect(() => { const box = frame.current; if (!box) return undefined; const wheel = (event: WheelEvent) => { event.preventDefault(); scale(Math.min(4, Math.max(1, zoom * (event.deltaY < 0 ? 1.08 : 1 / 1.08)))); }; box.addEventListener('wheel', wheel, { passive: false }); return () => box.removeEventListener('wheel', wheel); });
  const cut = () => {
    const picture = image.current;
    if (!picture || !size) return;
    const canvas = document.createElement('canvas');
    canvas.width = OUT; canvas.height = OUT;
    canvas.getContext('2d')!.drawImage(picture, at.x * OUT, at.y * OUT, w * OUT, h * OUT);
    canvas.toBlob((blob) => { if (blob) resolve(blob); else desk.toast('error', '这张图没能裁下来，换一张试试'); }, 'image/webp', 0.92);
  };
  return <Modal title="选一块当头像" onClose={() => resolve(null)} foot={<><Button kind="quiet" onClick={() => resolve(file)} disabled={!size}>用整张</Button><Button kind="main" icon="check" onClick={cut} disabled={!size}>就用这一块</Button></>}>
    <div className="pt-trim" ref={frame} onPointerDown={start} onPointerMove={move} onPointerUp={() => { held.current = null; }} onPointerCancel={() => { held.current = null; }}><img ref={image} src={url} alt="" draggable={false} onLoad={(event) => { const { naturalWidth, naturalHeight } = event.currentTarget; if (!naturalWidth) { desk.toast('error', '这张图读不出来，换一张试试'); resolve(null); return; } setSize({ w: naturalWidth, h: naturalHeight }); setAt({ x: (1 - Math.max(1, naturalWidth / naturalHeight)) / 2, y: 0 }); }} onError={() => { desk.toast('error', '这不是能认出的图片'); resolve(null); }} style={{ width: `${w * 100}%`, height: `${h * 100}%`, transform: `translate(${(at.x / w) * 100}%, ${(at.y / h) * 100}%)`, visibility: size ? 'visible' : 'hidden' }} /><i /></div>
    <Slide label="大小" min={1} max={4} step={0.02} value={Math.round(zoom * 100) / 100} unit="×" onChange={scale} />
    <p className="pt-dim">拖动图片挪位置，滚轮或滑杆放大。</p>
  </Modal>;
}
