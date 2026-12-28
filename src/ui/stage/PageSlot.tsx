/** The place where the card's own page shows. The page itself never moves in the tree: moving a frame would restart it. */
import { useEffect, useLayoutEffect, useRef } from 'react';
import { Button } from '../parts/basic';
import { Icon } from '../parts/Icon';
import { desk, useDesk } from '../store/desk';

const LAYER = 'pt-page-layer';
export function PageLayer() {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { box.current!.append(desk.host.box); }, []);
  return <div id={LAYER} ref={box} data-shown="false" />;
}
/** Where an element is laid out, whatever entrance animation is still moving it. */
function seat(node: HTMLElement): { x: number; y: number } {
  const at = { x: 0, y: 0 };
  for (let item: HTMLElement | null = node; item; item = item.offsetParent as HTMLElement | null) { at.x += item.offsetLeft + (item === node ? 0 : item.clientLeft); at.y += item.offsetTop + (item === node ? 0 : item.clientTop); }
  return at;
}
export function PageSlot({ docked }: { docked?: boolean }) {
  const slot = useRef<HTMLDivElement>(null);
  const page = useDesk((state) => state.page);
  const story = useDesk((state) => state.story!);
  useLayoutEffect(() => {
    const layer = document.getElementById(LAYER)!;
    const app = layer.parentElement!;
    const place = () => { const [at, base] = [seat(slot.current!), seat(app)]; Object.assign(layer.style, { left: `${at.x - base.x}px`, top: `${at.y - base.y}px`, width: `${slot.current!.offsetWidth}px`, height: `${slot.current!.offsetHeight}px` }); };
    const watch = new ResizeObserver(place);
    watch.observe(slot.current!); watch.observe(app);
    place();
    layer.dataset.shown = 'true';
    return () => { watch.disconnect(); layer.dataset.shown = 'false'; };
  }, []);
  useEffect(() => { desk.mountPage(); }, []);
  const again = () => desk.host.reload(story);
  const outside = desk.unreached(story.card);
  return <div className="pt-pageslot" ref={slot} data-state={page.state} data-docked={docked}>
    {page.state === 'loading' || page.state === 'off' ? <div className="pt-raising"><i className="pt-nib" /><p>正在布置原卡界面…</p></div> : null}
    {page.state === 'failed' ? <div className="pt-raising"><Icon name="warn" size={30} /><h3>原卡界面没能打开</h3><p>{page.problem}</p><div className="pt-row"><Button kind="main" icon="again" onClick={again}>再开一次</Button><Button icon="stage" onClick={() => desk.setView('stage')}>用自带舞台</Button></div></div> : null}
    {outside.length && page.state === 'ready' ? <p className="pt-reach"><Icon name="globe" size={15} />这张卡是面板打开之后装上的，它的 {outside.length} 个外部素材站还没放行。关掉面板再打开一次就好。</p> : null}
  </div>;
}
