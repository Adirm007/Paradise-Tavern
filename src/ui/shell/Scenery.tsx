/** The painted world behind everything. Still layers cost nothing once drawn; only the motes move, and only while seen. */
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { desk, useDesk } from '../store/desk';
import { useAsync } from '../parts/basic';
import type { Dress } from '../theme/model';
import { paintLayer, SCENES, seeded, type Mote, type SceneColours } from '../theme/scenery';

const OVER = 1.07;
const hex = (value: string | undefined, fallback: string) => (value && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback);
const coloursOf = ({ vars, tone }: Dress): SceneColours => { const accent = hex(vars['--pt-accent'], '#d8a657'); return { bg: hex(vars['--pt-bg'], '#101018'), bg2: hex(vars['--pt-bg-2'], '#20202c'), accent, accent2: hex(vars['--pt-accent-2'], '#7fa6c9'), glow: tone === 'dark' ? '#ffd68a' : '#fff0b8', ink: hex(vars['--pt-ink'], '#eeeeee') }; };

/** The card's own backdrop: a new one fades in over the old. */
function SetPiece() {
  const next = useDesk((state) => state.setpiece);
  const [hung, setHung] = useState<{ url: string; film: boolean }[]>([]);
  useEffect(() => {
    if (!next) { setHung([]); return undefined; }
    let live = true;
    const hang = () => { if (!live) return; setHung((old) => [...old.filter((item) => item.url !== next.url).slice(-1), next]); window.setTimeout(() => { if (live) setHung([next]); }, 1300); };
    if (next.film) { hang(); return () => { live = false; }; }
    const image = new Image();
    image.onload = hang;
    image.src = next.url;
    return () => { live = false; };
  }, [next?.url]);
  return <>{hung.map((item) => <div className="pt-setpiece" key={item.url} style={item.film ? undefined : { backgroundImage: `url("${item.url}")` }}>{item.film ? <video src={item.url} autoPlay muted loop playsInline /> : null}</div>)}</>;
}

export function Scenery({ dress, quiet, art, shade }: { dress: Dress; quiet: boolean; art: string; /** Something else is the picture now: step back. */ shade: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const layers = useRef<HTMLDivElement>(null);
  const motes = useRef<HTMLCanvasElement>(null);
  const [room, setRoom] = useState({ w: 0, h: 0 });
  const [size, setSize] = useState(room);
  // Behind a card's own page nobody looks this closely: what is painted already is stretched over, and painted afresh once it can be seen again.
  useEffect(() => { if (!shade || !size.w) setSize(room); }, [room, shade, size.w]);
  const cover = Math.max(room.w / (size.w || 1), room.h / (size.h || 1));
  const stretched = size.w && cover && room !== size ? { transformOrigin: `${size.w / 2}px ${size.h / 2}px`, transform: `translate(${(room.w - size.w) / 2}px, ${(room.h - size.h) / 2}px) scale(${cover})` } : undefined;
  const motion = useDesk((state) => state.library?.prefs['ui.motion'] !== false);
  const still = !motion || matchMedia('(prefers-reduced-motion: reduce)').matches;
  const { backdrop, base } = dress;
  const { value: picture } = useAsync(async () => (backdrop.asset ? (await desk.media.asset(backdrop.asset)).url : backdrop.url), [backdrop.asset, backdrop.url]);
  const painted = !picture || backdrop.scenery;
  const colours = coloursOf(dress);
  const key = `${base}|${Object.values(colours).join()}|${size.w}x${size.h}|${painted}`;

  useEffect(() => {
    let timer = 0;
    const measure = () => { const rect = box.current?.getBoundingClientRect(); if (rect?.width && rect.height) setRoom((old) => (Math.abs(old.w - rect.width) < 2 && Math.abs(old.h - rect.height) < 90 && old.w ? old : { w: Math.round(rect.width), h: Math.round(rect.height) })); };
    const watch = new ResizeObserver(() => { clearTimeout(timer); timer = window.setTimeout(measure, room.w ? 220 : 0); });
    watch.observe(box.current!);
    measure();
    return () => { watch.disconnect(); clearTimeout(timer); };
  }, []);

  useEffect(() => {
    const host = layers.current;
    if (!host || !size.w || !painted) { host?.replaceChildren(); return undefined; }
    let live = true;
    const next = SCENES[base].layers.map((layer, index) => {
      const canvas = document.createElement('canvas');
      const side = Math.hypot(size.w, size.h) * 0.82;
      const [w, h] = layer.spin ? [side, side] : [size.w * OVER, size.h * OVER];
      canvas.style.cssText = `width:${w}px;height:${h}px;left:${(size.w - w) / 2}px;top:${(size.h - h) / 2}px`;
      canvas.dataset.depth = String(layer.depth);
      if (layer.spin) canvas.style.animation = still ? 'none' : `pt-spin ${Math.abs(layer.spin)}s linear infinite ${layer.spin < 0 ? 'reverse' : 'normal'}`;
      return { canvas, layer, index, w, h };
    });
    // One layer per frame keeps the panel answering while a scene is being painted.
    const fresh = document.createElement('div');
    fresh.className = 'pt-scene-set';
    fresh.append(...next.map((item) => item.canvas));
    const step = (at: number) => { if (!live) return; if (at === next.length) { host.append(fresh); requestAnimationFrame(() => fresh.classList.add('is-in')); const old = [...host.children].filter((item) => item !== fresh); window.setTimeout(() => old.forEach((item) => item.remove()), 900); return; } const { canvas, layer, index, w, h } = next[at]!; try { paintLayer(canvas, layer, base, index, w, h, colours); } catch { /* a layer that cannot be drawn is simply absent */ } requestAnimationFrame(() => step(at + 1)); };
    step(0);
    return () => { live = false; };
  }, [key, still]);

  useEffect(() => {
    if (still || !dress.parallax) return undefined;
    let [tx, ty, x, y, frame] = [0, 0, 0, 0, 0];
    const glide = () => { x += (tx - x) * 0.07; y += (ty - y) * 0.07; const set = layers.current?.querySelector<HTMLElement>('.pt-scene-set:last-child'); for (const canvas of set?.children ?? []) { const depth = Number((canvas as HTMLElement).dataset.depth) * dress.parallax; (canvas as HTMLElement).style.translate = `${(-x * depth * 13).toFixed(2)}px ${(-y * depth * 8).toFixed(2)}px`; } frame = Math.abs(tx - x) + Math.abs(ty - y) > 0.002 ? requestAnimationFrame(glide) : 0; };
    const move = (event: PointerEvent) => { tx = event.clientX / innerWidth - 0.5; ty = event.clientY / innerHeight - 0.5; if (!frame && !document.hidden) frame = requestAnimationFrame(glide); };
    addEventListener('pointermove', move, { passive: true });
    return () => { removeEventListener('pointermove', move); cancelAnimationFrame(frame); };
  }, [still, dress.parallax]);

  useEffect(() => {
    const canvas = motes.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx || !size.w) return undefined;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (still || quiet || !dress.particles) return undefined;
    const { w, h } = size;
    canvas.width = w; canvas.height = h;
    const spec = SCENES[base].motes;
    const rand = seeded(Date.now() & 0xffff);
    const count = Math.round(spec.count * dress.particles * Math.min(1.5, Math.max(0.45, (w * h) / 900_000)));
    const swarm: Mote[] = Array.from({ length: count }, () => spec.spawn(w, h, rand, true));
    let frame = 0;
    let last = 0;
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      if (document.hidden || now - last < 31) return;
      const step = Math.min(0.06, (now - last) / 1000);
      last = now;
      ctx.clearRect(0, 0, w, h);
      swarm.forEach((mote, index) => { mote.x += mote.vx * step; mote.y += mote.vy * step; mote.age += step; if (mote.age > mote.life || mote.y > h + 60 || mote.y < -60 || mote.x < -180 || mote.x > w + 200) swarm[index] = spec.spawn(w, h, rand, false); else spec.draw(ctx, mote, colours, now / 1000); });
      ctx.globalAlpha = 1;
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [key, still, quiet, dress.particles]);

  return <div className="pt-scenery" ref={box} aria-hidden="true">
    <div className="pt-scene-layers" ref={layers} style={stretched} />
    {picture ? <div className="pt-backdrop" data-fit={backdrop.fit} style={{ backgroundImage: `url("${picture}")`, filter: backdrop.blur ? `blur(${backdrop.blur}px)` : undefined, opacity: painted ? 0.75 : 1 }} /> : null}
    {picture ? <div className="pt-backdrop-dim" style={{ opacity: backdrop.dim }} /> : null}
    {art ? <div className="pt-cardart" key={art} style={{ '--art': `url("${art}")` } as CSSProperties} /> : null}
    <SetPiece />
    <canvas className="pt-motes" ref={motes} />
    {shade ? <div className="pt-shade" /> : null}
    <div className="pt-veil" />
  </div>;
}
