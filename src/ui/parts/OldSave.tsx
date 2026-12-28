/** A story brought over from the old host: what was taken off its text, what it remembers of its past, and having the writer read that past through. */
import { useState } from 'react';
import type { DigestWay, ImportReport, TidyLot, TidyMark, TidyWishes } from '../../shared/api';
import { desk, useDesk } from '../store/desk';
import { words } from '../store/text';
import { Button, Chip, cx, Pick, useAsync } from './basic';
import { Icon } from './Icon';

const LOTS: { value: TidyLot; label: string }[] = [
  { value: 'keep', label: '原样留在正文里' }, { value: 'bare', label: '去掉记号，留下里面的字' }, { value: 'aside', label: '挪到这一幕旁边' }, { value: 'recap', label: '当作前情，记进记忆' }, { value: 'drop', label: '不要了' },
];
type Heap = 'unsure' | 'gone' | 'moved' | 'kept';
const HEAPS: { id: Heap; label: string }[] = [{ id: 'unsure', label: '拿不准的' }, { id: 'gone', label: '拿掉的' }, { id: 'moved', label: '挪走的' }, { id: 'kept', label: '留着的' }];
const heapOf = (mark: TidyMark): Heap => (!mark.sure ? 'unsure' : mark.lot === 'drop' || mark.lot === 'bare' ? 'gone' : mark.lot === 'keep' ? 'kept' : 'moved');
const KINDS: [string, string][] = [['event', '件事'], ['person', '条人物近况'], ['relation', '段关系'], ['quest', '条线索'], ['secret', '个秘密'], ['item', '样物品'], ['place', '处地点'], ['fact', '条设定'], ['arc', '段篇章']];

/** Every kind of mark the old text carried and what became of it; any verdict can be turned over, and the text is cut again from the original. */
function Cleaned({ id, report, wishes, onDone }: { id: string; report: ImportReport; wishes: TidyWishes; onDone: () => void }) {
  const { tidy } = report;
  const heaps = HEAPS.map((heap) => ({ ...heap, list: tidy.marks.filter((mark) => heapOf(mark) === heap.id) })).filter((heap) => heap.list.length);
  const [open, setOpen] = useState<Heap | null>(heaps[0]?.id === 'unsure' ? 'unsure' : null);
  const [turned, setTurned] = useState<TidyWishes>({});
  const [busy, setBusy] = useState(false);
  const other = Object.entries(turned).filter(([key, lot]) => tidy.marks.find((mark) => mark.key === key)?.lot !== lot);
  const again = async () => { setBusy(true); const made = await desk.run(() => desk.call('story.tidy', { story: id, wishes: { ...wishes, ...Object.fromEntries(other) } }), '照你的意思重新整理过了'); setBusy(false); if (made) { setTurned({}); onDone(); } };
  const shown = heaps.find((heap) => heap.id === open);
  const share = tidy.before ? tidy.after / tidy.before : 1;
  return <section className="pt-board pt-cleaned"><h4>正文<small>一个字没有改，只拆掉了旧环境的外壳</small></h4>
    <div className="pt-shrink" role="img" aria-label={`原文 ${tidy.before} 字，留下正文 ${tidy.after} 字`}><b>{words(tidy.before)}<i>原文</i></b><div style={{ '--at': share } as React.CSSProperties}><u /></div><b>{words(tidy.after)}<i>正文</i></b></div>
    {tidy.untouched ? <p className="pt-dim">{tidy.untouched} 幕是你亲手改过的，原样留着没有动。</p> : null}
    {heaps.length ? <div className="pt-filter">{heaps.map((heap) => <button type="button" key={heap.id} className={cx(open === heap.id && 'is-on')} aria-expanded={open === heap.id} onClick={() => setOpen(open === heap.id ? null : heap.id)}>{heap.label} {heap.list.length}</button>)}</div> : null}
    {shown ? <div className="pt-records">{shown.list.map((mark) => <details className="pt-record" key={mark.key} open={!mark.sure || undefined}><summary><b>{mark.label}</b>{turned[mark.key] && turned[mark.key] !== mark.lot ? <Chip tone="accent">改判</Chip> : null}<small>{mark.count} 处 · {words(mark.chars)}</small></summary><div><p className="pt-dim">{mark.why}</p><pre className="pt-lens-text">{mark.sample}</pre><Pick label="归到哪里" value={turned[mark.key] ?? mark.lot} options={LOTS} onChange={(lot) => setTurned({ ...turned, [mark.key]: lot as TidyLot })} /></div></details>)}</div> : null}
    {other.length ? <div className="pt-row"><Button kind="main" icon="again" disabled={busy} onClick={() => void again()}>{busy ? '正在整理…' : `照改过的 ${other.length} 处重新整理`}</Button><Button kind="quiet" disabled={busy} onClick={() => setTurned({})}>不改了</Button></div> : null}
  </section>;
}

function Remembered({ report }: { report: ImportReport }) {
  const { memory } = report;
  const held = KINDS.flatMap(([kind, label]) => { const many = memory.counts[kind as keyof typeof memory.counts]; return many ? [[label, many] as const] : []; });
  return <section className="pt-board"><h4>往事<small>随时想得起来</small></h4>
    {held.length ? <div className="pt-facts">{held.map(([label, many]) => <div key={label}><b>{many}</b><span>{label}</span></div>)}{memory.people ? <div><b>{memory.people}</b><span>个认得的人</span></div> : null}</div> : <p className="pt-dim">旧档里没有可以记下的往事。</p>}
    {memory.sources.length ? <p className="pt-dim">来自{memory.sources.map((item) => `${item.name} ${item.count} 份`).join('、')}。{memory.standIns ? `另有 ${memory.standIns} 幕没人写过小结，先摘了原文里要紧的几句。` : ''}</p> : memory.standIns ? <p className="pt-dim">旧档里没有留下总结，先从每一幕的原文里摘了要紧的几句。</p> : null}
  </section>;
}

/** Has the writer read the old scenes, in a conversation of its own, and shows how far that has come. */
export function ReadOver({ id, sizes }: { id: string; sizes: { whole: { chars: number; total: number }; notes: { chars: number; total: number } } | null }) {
  const digest = useDesk((state) => (state.story?.id === id ? state.story.digest : null));
  const [choose, setChoose] = useState(false);
  const start = (way: DigestWay) => { setChoose(false); void desk.readOver(id, way); };
  if (digest && !choose) {
    const done = digest.read >= digest.total;
    return <section className="pt-board pt-readover"><h4>{done ? '往事都记好了' : '主笔在读旧剧情'}<small>{digest.way === 'whole' ? '通读全文' : '只读旧小结'}</small></h4>
      {done ? <p className="pt-dim">{digest.way === 'whole' ? '全文' : '旧小结'}一共 {digest.total} 段都读完了。人物、关系、秘密和线索在「回想」里翻得到，也改得了。</p> : <><div className="pt-reading" style={{ '--at': digest.read / digest.total } as React.CSSProperties} role="progressbar" aria-valuenow={digest.read} aria-valuemin={0} aria-valuemax={digest.total}><u /><span>{digest.read} / {digest.total} 段</span></div><p className="pt-dim">读过的已经记好，中途停下也不会白读。这边照常玩，不用等。</p></>}
      <div className="pt-row">{done ? <Button small icon="again" onClick={() => setChoose(true)}>再读一遍</Button> : <><Button small kind="main" icon="relay" onClick={() => void desk.readOver(id)}>接着读</Button><Button small kind="quiet" onClick={() => void desk.confirm({ title: '不读了？', body: '已经记下的都留着，剩下的几段不再读。以后随时可以重新开始。', yes: '不读了' }).then((yes) => (yes === null ? null : desk.run(() => desk.call('story.digest', { story: id, way: null }))))}>不读了</Button></>}</div></section>;
  }
  return <section className="pt-board pt-readover"><h4>让主笔把旧剧情读一遍<small>想让往事更完整的话</small></h4>
    <p>旧小结只记得大概。主笔读过之后，谁和谁是什么关系、谁知道什么秘密、哪些约定还没有着落，都会记回发生的那一幕。</p>
    <div className="pt-ways"><button type="button" className="pt-opening" onClick={() => start('whole')}><Icon name="book" size={22} /><b>通读全文</b><small>{sizes ? `${words(sizes.whole.chars)}，分 ${sizes.whole.total} 段。` : ''}记得最全{sizes && sizes.whole.chars > 60_000 ? '，会用掉较多额度' : ''}。</small></button>{sizes?.notes.chars ? <button type="button" className="pt-opening" onClick={() => start('notes')}><Icon name="memory" size={22} /><b>只读旧小结</b><small>{words(sizes.notes.chars)}，分 {sizes.notes.total} 段。很快，细处会漏。</small></button> : null}</div>
    <div className="pt-row"><p className="pt-dim">在另开的对话里读，不占你玩的这一边。现在就接着玩也行，以后在「故事」里随时能开始。</p>{digest ? <Button small kind="quiet" onClick={() => setChoose(false)}>算了</Button> : null}</div></section>;
}

/** The whole account, for a story that has just come in or one looked at again. */
export function OldSave({ id }: { id: string }) {
  const rev = useDesk((state) => (state.story?.id === id ? `${state.story.tidied}${state.story.digest?.way ?? ''}${state.story.digest?.read ?? ''}` : ''));
  const { value, problem, again } = useAsync(() => desk.call('story.report', { story: id }), [id, rev]);
  if (!value) return <p className="pt-dim">{problem || '正在翻看…'}</p>;
  const { report, wishes, sizes } = value;
  if (!report) return <div className="pt-oldsave"><Untidied id={id} /><ReadOver id={id} sizes={sizes} /></div>;
  return <div className="pt-oldsave">{report.notes.map((item) => <p className="pt-notice" key={item}><Icon name="spark" size={14} />{item}</p>)}<Cleaned key={`${report.tidy.after}${report.tidy.marks.length}`} id={id} report={report} wishes={wishes} onDone={again} /><Remembered report={report} /><ReadOver id={id} sizes={sizes} /></div>;
}

/** Brought in before texts were gone over at all. */
export function Untidied({ id }: { id: string }) {
  const [busy, setBusy] = useState(false);
  return <section className="pt-board"><h4>还没有清理过</h4><p>这段故事是早先迁来的，正文里还留着旧环境的标签、思考稿和小结。清理只拆外壳，正文一个字不动；你改过的那几幕也不碰。</p><Button kind="main" icon="spark" disabled={busy} onClick={() => { setBusy(true); void desk.tidy(id).finally(() => setBusy(false)); }}>{busy ? '正在整理…' : '整理旧档'}</Button></section>;
}
