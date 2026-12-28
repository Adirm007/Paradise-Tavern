/** Painted backdrops. Every scene is a few canvases stacked by depth, drawn once per size, plus one light layer of particles. */
import type { LookId } from '../../shared/looks';

export interface Brush { ctx: CanvasRenderingContext2D; w: number; h: number; rand: () => number; /** Theme colours, already resolved. */ c: SceneColours; tall: boolean }
export interface SceneColours { bg: string; bg2: string; accent: string; accent2: string; glow: string; ink: string }
export interface SceneLayer { depth: number; paint: (brush: Brush) => void; /** Slow turn, in seconds per round. */ spin?: number }
export interface Mote { x: number; y: number; vx: number; vy: number; size: number; life: number; age: number; turn: number; kind: number }
export interface SceneSpec { layers: SceneLayer[]; motes: { count: number; spawn: (w: number, h: number, rand: () => number, first: boolean) => Mote; draw: (ctx: CanvasRenderingContext2D, mote: Mote, c: SceneColours, time: number) => void } }

export const seeded = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const TAU = Math.PI * 2;
const mix = (a: string, b: string, t: number): string => { const p = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)); const [x, y] = [p(a), p(b)]; return `#${x.map((value, index) => Math.round(value + (y[index]! - value) * t).toString(16).padStart(2, '0')).join('')}`; };
const fade = (hex: string, alpha: number) => `${hex}${Math.round(Math.max(0, Math.min(1, alpha)) * 255).toString(16).padStart(2, '0')}`;
const down = (ctx: CanvasRenderingContext2D, from: number, to: number, stops: [number, string][]) => { const paint = ctx.createLinearGradient(0, from, 0, to); for (const [at, colour] of stops) paint.addColorStop(at, colour); return paint; };
/** Goes soft in one pass over the finished drawing: softening stroke by stroke froze a wide window for over a second. */
const softly = (brush: Brush, radius: number, draw: (soft: Brush) => void) => {
  const sheet = document.createElement('canvas');
  const scale = brush.ctx.getTransform().a / 2;
  sheet.width = Math.ceil(brush.w * scale); sheet.height = Math.ceil(brush.h * scale);
  const ctx = sheet.getContext('2d')!;
  ctx.scale(scale, scale);
  draw({ ...brush, ctx });
  brush.ctx.save(); brush.ctx.filter = `blur(${radius}px)`; brush.ctx.drawImage(sheet, 0, 0, brush.w, brush.h); brush.ctx.restore();
};
const orb = (ctx: CanvasRenderingContext2D, x: number, y: number, r: number, stops: [number, string][]) => { const paint = ctx.createRadialGradient(x, y, 0, x, y, r); for (const [at, colour] of stops) paint.addColorStop(at, colour); ctx.fillStyle = paint; ctx.fillRect(x - r, y - r, r * 2, r * 2); };
const stars = ({ ctx, w, h, rand }: Brush, count: number, colour: string, low = 0, high = 1) => { for (let i = 0; i < count; i += 1) { const r = rand() ** 3 * 1.7 + 0.35; ctx.globalAlpha = 0.25 + rand() * 0.75; ctx.fillStyle = colour; ctx.beginPath(); ctx.arc(rand() * w, h * (low + rand() * (high - low)), r, 0, TAU); ctx.fill(); } ctx.globalAlpha = 1; };

// -- Night library ----------------------------------------------------------------------------------

const arch = (ctx: CanvasRenderingContext2D, x: number, top: number, width: number, bottom: number) => { const r = width / 2; ctx.moveTo(x - r, bottom); ctx.lineTo(x - r, top + r * 1.15); ctx.quadraticCurveTo(x - r * 0.96, top + r * 0.25, x, top); ctx.quadraticCurveTo(x + r * 0.96, top + r * 0.25, x + r, top + r * 1.15); ctx.lineTo(x + r, bottom); ctx.closePath(); };

function bookcase(brush: Brush, x: number, width: number, side: 1 | -1): void {
  const { ctx, h, rand, c } = brush;
  const wood = '#1a130f';
  ctx.fillStyle = down(ctx, 0, h, [[0, '#0d0b10'], [0.5, wood], [1, '#0a0809']]);
  ctx.fillRect(x, 0, width, h);
  const rows = Math.max(5, Math.round(h / 118));
  const rowH = h / rows;
  const tones = ['#5b2a26', '#2b3d57', '#38513f', '#6b4a26', '#3e2f4f', '#7a3b2c', '#26474d', '#54432f', '#813f3a', '#2f3450', '#8a6a35', '#44302c'];
  for (let row = 0; row < rows; row += 1) {
    const base = (row + 1) * rowH - 9;
    let at = x + 10;
    while (at < x + width - 12) {
      if (rand() < 0.05) { at += 10 + rand() * 18; continue; }
      const thick = 7 + rand() * 15;
      const tall = rowH * (0.56 + rand() * 0.27);
      const tone = tones[Math.floor(rand() * tones.length)]!;
      const lean = rand() < 0.06 ? 0.14 * side : 0;
      ctx.save();
      ctx.translate(at, base);
      ctx.rotate(lean);
      const paint = ctx.createLinearGradient(0, 0, thick, 0);
      paint.addColorStop(0, mix(tone, '#000000', 0.55)); paint.addColorStop(0.35, mix(tone, '#ffdca6', 0.1)); paint.addColorStop(1, mix(tone, '#000000', 0.62));
      ctx.fillStyle = paint;
      ctx.fillRect(0, -tall, thick - 1, tall);
      if (rand() < 0.72) { ctx.fillStyle = fade(c.accent, 0.3 + rand() * 0.42); const band = tall * (0.1 + rand() * 0.12); ctx.fillRect(1.5, -tall + band, thick - 4, 1.4); ctx.fillRect(1.5, -tall + band + 4, thick - 4, 0.8); ctx.fillRect(1.5, -band, thick - 4, 1.4); if (thick > 13) { ctx.fillRect(thick * 0.3, -tall * 0.66, thick * 0.34, tall * 0.2); } }
      ctx.restore();
      at += thick + (lean ? 9 : 0);
    }
    ctx.fillStyle = down(ctx, base, base + 10, [[0, '#4a3322'], [0.3, '#2a1c13'], [1, '#0b0706']]);
    ctx.fillRect(x, base, width, 10);
    ctx.fillStyle = fade('#000000', 0.5);
    ctx.fillRect(x, base - rowH + 10, width, 14);
  }
  const post = side > 0 ? x + width - 16 : x;
  const paint = ctx.createLinearGradient(post, 0, post + 16, 0);
  paint.addColorStop(0, '#120c09'); paint.addColorStop(0.45, '#4d3422'); paint.addColorStop(0.6, '#5f422b'); paint.addColorStop(1, '#140d09');
  ctx.fillStyle = paint;
  ctx.fillRect(post, 0, 16, h);
  const shade = ctx.createLinearGradient(x, 0, x + width, 0);
  shade.addColorStop(side > 0 ? 0 : 1, 'rgba(3,5,12,.86)'); shade.addColorStop(side > 0 ? 1 : 0, 'rgba(3,5,12,.12)');
  ctx.fillStyle = shade;
  ctx.fillRect(x, 0, width, h);
}

function lantern({ ctx, c }: Brush, x: number, y: number, size: number, cord: number): void {
  ctx.strokeStyle = '#3a2917'; ctx.lineWidth = 1.6; ctx.beginPath(); ctx.moveTo(x, cord); ctx.lineTo(x, y - size); ctx.stroke();
  ctx.globalCompositeOperation = 'screen';
  orb(ctx, x, y, size * 8.5, [[0, fade(c.accent, 0.42)], [0.24, fade(c.accent, 0.17)], [1, fade(c.accent, 0)]]);
  orb(ctx, x, y, size * 2.2, [[0, '#fff2cdee'], [0.35, fade('#ffc86e', 0.7)], [1, fade('#ffb347', 0)]]);
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = '#2a1b0d'; ctx.strokeStyle = mix(c.accent, '#4a2f12', 0.35); ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(x - size * 0.7, y - size * 0.72); ctx.lineTo(x, y - size * 1.25); ctx.lineTo(x + size * 0.7, y - size * 0.72); ctx.closePath(); ctx.fill(); ctx.stroke();
  ctx.beginPath(); for (const at of [-0.55, 0, 0.55]) { ctx.moveTo(x + at * size, y - size * 0.72); ctx.lineTo(x + at * size * 0.84, y + size * 0.78); } ctx.stroke();
  ctx.fillRect(x - size * 0.6, y + size * 0.76, size * 1.2, size * 0.2); ctx.strokeRect(x - size * 0.6, y + size * 0.76, size * 1.2, size * 0.2);
}

const LIBRARY: SceneSpec = {
  layers: [
    { depth: 0.25, paint: (brush) => {
      const { ctx, w, h, rand, c, tall } = brush;
      ctx.fillStyle = down(ctx, 0, h, [[0, '#0a1330'], [0.42, '#1c3160'], [0.7, '#3a4f83'], [1, '#13203f']]);
      ctx.fillRect(0, 0, w, h);
      stars(brush, 240, '#f5efff', 0, 0.62);
      const [mx, my, mr] = [w * (tall ? 0.57 : 0.55), h * (tall ? 0.17 : 0.24), Math.min(w, h) * 0.075];
      orb(ctx, mx, my, mr * 7, [[0, 'rgba(210,225,255,.52)'], [0.2, 'rgba(170,196,250,.2)'], [1, 'rgba(150,180,255,0)']]);
      ctx.fillStyle = '#f3f0df'; ctx.beginPath(); ctx.arc(mx, my, mr, 0, TAU); ctx.fill();
      ctx.fillStyle = 'rgba(176,178,176,.34)'; for (let i = 0; i < 9; i += 1) { const a = rand() * TAU; const d = rand() * mr * 0.72; ctx.beginPath(); ctx.arc(mx + Math.cos(a) * d, my + Math.sin(a) * d, mr * (0.06 + rand() * 0.16), 0, TAU); ctx.fill(); }
      for (let i = 0; i < 15; i += 1) { const y = h * (0.12 + rand() * 0.42); const x = rand() * w; const r = w * (0.08 + rand() * 0.16); ctx.save(); ctx.translate(x, y); ctx.scale(1, 0.16); orb(ctx, 0, 0, r, [[0, `rgba(196,210,246,${0.1 + rand() * 0.14})`], [1, 'rgba(160,180,230,0)']]); ctx.restore(); }
      // A sleeping town beyond the glass.
      for (const [level, colour, size] of [[0.62, '#223a69', 1], [0.67, '#172a50', 1.3], [0.73, '#0f1d3b', 1.7]] as const) { let x = -20; ctx.fillStyle = colour; while (x < w) { const bw = (16 + rand() * 38) * size; const bh = h * (0.02 + rand() * 0.09) * size; ctx.fillRect(x, h * level - bh, bw, h); if (rand() < 0.45) { ctx.beginPath(); ctx.moveTo(x - 2, h * level - bh); ctx.lineTo(x + bw / 2, h * level - bh - bw * (0.5 + rand())); ctx.lineTo(x + bw + 2, h * level - bh); ctx.fill(); } ctx.fillStyle = fade(c.accent, 0.75); for (let n = 0; n < 3; n += 1) if (rand() < 0.36) ctx.fillRect(x + 4 + rand() * (bw - 10), h * level - bh + 6 + rand() * bh, 2.2 * size, 3 * size); ctx.fillStyle = colour; x += bw; } }
    } },
    { depth: 0.55, paint: (brush) => {
      const { ctx, w, h, c, tall } = brush;
      const mid = w * 0.5;
      const span = tall ? w * 0.62 : Math.min(w * 0.4, h * 0.62);
      const top = h * (tall ? 0.035 : 0.05);
      const sill = h * (tall ? 0.5 : 0.76);
      ctx.beginPath(); ctx.rect(0, 0, w, h); arch(ctx, mid, top, span, sill);
      if (!tall) { arch(ctx, mid - span * 0.92, top + h * 0.09, span * 0.58, sill); arch(ctx, mid + span * 0.92, top + h * 0.09, span * 0.58, sill); }
      ctx.fillStyle = down(ctx, 0, h, [[0, '#0f1322'], [0.5, '#171a2c'], [1, '#0a0b14']]);
      ctx.fill('evenodd');
      const lead = (x: number, y: number, size: number) => {
        ctx.save(); ctx.beginPath(); arch(ctx, x, y, size, sill); ctx.clip();
        ctx.strokeStyle = '#151a2e'; ctx.lineWidth = Math.max(5, size * 0.024); ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x, sill); for (const at of [0.42, 0.7]) { ctx.moveTo(x - size, y + (sill - y) * at); ctx.lineTo(x + size, y + (sill - y) * at); } ctx.stroke();
        ctx.lineWidth = Math.max(2, size * 0.008); ctx.beginPath(); for (const at of [-0.25, 0.25]) { ctx.moveTo(x + size * at, y); ctx.lineTo(x + size * at, sill); } for (let r = size * 0.12; r < size * 0.5; r += size * 0.12) ctx.arc(x, y + size * 0.4, r, 0, TAU); ctx.stroke();
        ctx.restore();
        ctx.beginPath(); arch(ctx, x, y, size, sill); ctx.strokeStyle = '#2b2a3a'; ctx.lineWidth = Math.max(9, size * 0.04); ctx.stroke(); ctx.strokeStyle = fade(c.accent, 0.42); ctx.lineWidth = 1.6; ctx.stroke();
      };
      lead(mid, top, span);
      if (!tall) { lead(mid - span * 0.92, top + h * 0.09, span * 0.58); lead(mid + span * 0.92, top + h * 0.09, span * 0.58); }
      ctx.globalCompositeOperation = 'screen';
      const beam = ctx.createLinearGradient(mid, top, mid - span * 0.4, h);
      beam.addColorStop(0, 'rgba(150,180,250,.2)'); beam.addColorStop(1, 'rgba(120,150,230,0)');
      ctx.fillStyle = beam;
      for (const at of [-0.34, 0, 0.34]) { ctx.beginPath(); ctx.moveTo(mid + span * (at - 0.13), sill * 0.5); ctx.lineTo(mid + span * (at + 0.13), sill * 0.5); ctx.lineTo(mid + span * (at * 1.6 + 0.02), h); ctx.lineTo(mid + span * (at * 1.6 - 0.62), h); ctx.closePath(); ctx.fill(); }
      ctx.globalCompositeOperation = 'source-over';
    } },
    { depth: 0.9, paint: (brush) => {
      const { ctx, w, h, tall } = brush;
      const width = tall ? w * 0.2 : Math.max(150, w * 0.235);
      bookcase(brush, 0, width, 1);
      bookcase(brush, w - width, width, -1);
      // A rolling ladder on the right-hand case.
      if (!tall) { ctx.strokeStyle = '#5d4229'; ctx.lineWidth = 6; ctx.beginPath(); ctx.moveTo(w - width * 1.18, h); ctx.lineTo(w - width * 0.86, 0); ctx.moveTo(w - width * 0.92, h); ctx.lineTo(w - width * 0.62, 0); ctx.stroke(); ctx.lineWidth = 4; ctx.beginPath(); for (let at = 0.05; at < 1; at += 0.075) { ctx.moveTo(w - width * (1.18 - 0.32 * at), h * (1 - at)); ctx.lineTo(w - width * (0.92 - 0.3 * at), h * (1 - at)); } ctx.stroke(); }
    } },
    { depth: 1.35, paint: (brush) => {
      const { ctx, w, h, tall } = brush;
      const size = Math.min(w, h) * (tall ? 0.034 : 0.03);
      lantern(brush, w * (tall ? 0.16 : 0.255), h * (tall ? 0.13 : 0.2), size, 0);
      lantern(brush, w * (tall ? 0.86 : 0.765), h * (tall ? 0.09 : 0.14), size * 1.15, 0);
      if (!tall) lantern(brush, w * 0.09, h * 0.42, size * 0.9, 0);
      ctx.fillStyle = down(ctx, h * 0.62, h, [[0, 'rgba(5,7,14,0)'], [1, 'rgba(4,5,11,.94)']]);
      ctx.fillRect(0, h * 0.62, w, h);
      orb(ctx, w / 2, h * 1.1, Math.max(w, h) * 0.5, [[0, 'rgba(255,176,86,.13)'], [1, 'rgba(255,176,86,0)']]);
    } },
  ],
  motes: {
    count: 46, spawn: (w, h, rand, first) => ({ x: rand() * w, y: first ? rand() * h : h + 6, vx: (rand() - 0.5) * 5, vy: -3 - rand() * 9, size: 0.7 + rand() ** 2 * 2.6, life: 14 + rand() * 16, age: first ? rand() * 14 : 0, turn: rand() * TAU, kind: 0 }),
    draw: (ctx, mote, c, time) => { const glow = (0.35 + 0.65 * Math.abs(Math.sin(time * 0.7 + mote.turn))) * Math.sin(Math.PI * Math.min(1, mote.age / mote.life)); ctx.globalAlpha = glow * 0.75; ctx.fillStyle = c.glow; ctx.beginPath(); ctx.arc(mote.x + Math.sin(time * 0.5 + mote.turn) * 9, mote.y, mote.size, 0, TAU); ctx.fill(); ctx.globalAlpha = glow * 0.16; ctx.beginPath(); ctx.arc(mote.x + Math.sin(time * 0.5 + mote.turn) * 9, mote.y, mote.size * 4, 0, TAU); ctx.fill(); },
  },
};

// -- Crimson theatre --------------------------------------------------------------------------------

const shard = (ctx: CanvasRenderingContext2D, points: [number, number][], colour: string) => { ctx.fillStyle = colour; ctx.beginPath(); points.forEach(([x, y], index) => (index ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath(); ctx.fill(); };
function curtain({ ctx, h, c }: Brush, x: number, width: number, side: 1 | -1): void {
  const folds = Math.max(5, Math.round(width / 34));
  for (let i = 0; i < folds; i += 1) {
    const from = x + (width / folds) * i;
    const step = width / folds + 1.5;
    const paint = ctx.createLinearGradient(from, 0, from + step, 0);
    const deep = mix(c.accent, '#000000', 0.86);
    paint.addColorStop(0, deep); paint.addColorStop(0.42, mix(c.accent, '#3a0008', 0.42)); paint.addColorStop(0.58, mix(c.accent, '#5a0a14', 0.25)); paint.addColorStop(1, deep);
    ctx.fillStyle = paint;
    const inner = side > 0 ? i / folds : 1 - i / folds;
    const sway = (y: number) => side * -Math.sin((y / h) * Math.PI) * inner * width * 0.16;
    ctx.beginPath(); ctx.moveTo(from + sway(0), 0);
    for (let y = 0; y <= h; y += h / 14) ctx.lineTo(from + sway(y), y);
    for (let y = h; y >= 0; y -= h / 14) ctx.lineTo(from + step + sway(y), y);
    ctx.closePath(); ctx.fill();
  }
}

const THEATRE: SceneSpec = {
  layers: [
    { depth: 0.2, paint: ({ ctx, w, h, c }) => {
      ctx.fillStyle = '#0c0809'; ctx.fillRect(0, 0, w, h);
      orb(ctx, w * 0.62, h * 0.3, Math.max(w, h) * 0.75, [[0, mix(c.accent, '#2a0208', 0.45)], [0.5, '#25060c'], [1, 'rgba(12,8,9,0)']]);
      const [cx, cy] = [w * 0.63, h * 0.44];
      ctx.save(); ctx.translate(cx, cy);
      for (let i = 0; i < 44; i += 1) { const a = (i / 44) * TAU; const reach = Math.max(w, h); ctx.fillStyle = i % 2 ? 'rgba(255,235,215,.028)' : 'rgba(0,0,0,.2)'; ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(Math.cos(a) * reach, Math.sin(a) * reach); ctx.lineTo(Math.cos(a + TAU / 44) * reach, Math.sin(a + TAU / 44) * reach); ctx.fill(); }
      ctx.restore();
      const gap = 15;
      ctx.fillStyle = mix(c.accent, '#000000', 0.2);
      for (let y = 0; y < h + gap; y += gap) for (let x = (Math.round(y / gap) % 2) * gap * 0.5; x < w + gap; x += gap) { const t = (x / w) * 0.65 + (1 - y / h) * 0.6 - 0.62; if (t <= 0) continue; ctx.globalAlpha = 0.6; ctx.beginPath(); ctx.arc(x, y, Math.min(gap * 0.6, t * gap * 0.86), 0, TAU); ctx.fill(); }
      ctx.globalAlpha = 1;
    } },
    { depth: 0.55, paint: ({ ctx, w, h, c, tall }) => {
      const bone = '#efe3cf';
      const s = tall ? 0.8 : 1;
      // A torn poster in the dark: only its cut edge catches the light, so words laid over it stay readable.
      const ash = ctx.createLinearGradient(w * 0.17, 0, w * 0.62, 0);
      ash.addColorStop(0, '#170f11'); ash.addColorStop(1, '#3a2c2a');
      ctx.fillStyle = ash;
      ctx.beginPath(); ctx.moveTo(w * 0.42, -10); ctx.lineTo(w * 0.62, -10); ctx.lineTo(w * 0.3, h * 0.72); ctx.lineTo(w * 0.17, h * 0.66); ctx.closePath(); ctx.fill();
      ctx.save(); ctx.clip();
      ctx.strokeStyle = fade(bone, 0.07); ctx.lineWidth = 2; ctx.beginPath(); for (let i = 0; i < 11; i += 1) { ctx.moveTo(w * (0.435 + i * 0.018), -10); ctx.lineTo(w * (0.18 + i * 0.0125), h * 0.7); } ctx.stroke();
      ctx.restore();
      shard(ctx, [[w * 0.614, -10], [w * 0.622, -10], [w * 0.302, h * 0.722], [w * 0.297, h * 0.718]], fade(bone, 0.62));
      shard(ctx, [[w * 0.652, -10], [w * 0.659, -10], [w * 0.306, h * 0.8], [w * 0.302, h * 0.785]], fade(bone, 0.4));
      shard(ctx, [[w * 0.68, -10], [w * 0.98, -10], [w * 0.5, h * 0.93 * s], [w * 0.35, h * 0.86 * s]], mix(c.accent, '#12060a', 0.24));
      shard(ctx, [[w * 1.02, h * 0.04], [w * 1.02, h * 0.16], [w * 0.52, h], [w * 0.47, h]], '#120b0d');
      shard(ctx, [[w * 1.02, h * 0.215], [w * 1.02, h * 0.235], [w * 0.596, h], [w * 0.588, h]], fade(bone, 0.5));
      ctx.save(); ctx.beginPath(); ctx.moveTo(w * 0.68, -10); ctx.lineTo(w * 0.98, -10); ctx.lineTo(w * 0.5, h * 0.93 * s); ctx.lineTo(w * 0.35, h * 0.86 * s); ctx.clip();
      ctx.fillStyle = 'rgba(20,4,8,.34)'; for (let y = 0; y < h; y += 11) for (let x = (Math.round(y / 11) % 2) * 5.5; x < w; x += 11) { const r = (y / h) * 5.8; ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill(); }
      ctx.restore();
      // The reading side is always the dark side.
      const hush = ctx.createLinearGradient(0, 0, w * (tall ? 1 : 0.62), 0);
      hush.addColorStop(0, `rgba(9,6,8,${tall ? 0.62 : 0.78})`); hush.addColorStop(1, `rgba(9,6,8,${tall ? 0.4 : 0})`);
      ctx.fillStyle = hush; ctx.fillRect(0, 0, w, h);
    } },
    { depth: 0.95, paint: (brush) => {
      const { ctx, w, h, c, tall } = brush;
      const width = tall ? w * 0.19 : w * 0.17;
      curtain(brush, -width * 0.12, width, 1);
      curtain(brush, w - width * 0.88, width, -1);
      const drops = tall ? 5 : 9;
      for (let i = 0; i < drops; i += 1) { const x = (w / drops) * (i + 0.5); const r = w / drops / 1.7; const paint = ctx.createRadialGradient(x, -r * 0.5, r * 0.2, x, 0, r * 1.25); paint.addColorStop(0, mix(c.accent, '#ff6a6a', 0.1)); paint.addColorStop(0.55, mix(c.accent, '#33000a', 0.5)); paint.addColorStop(1, '#1c0308'); ctx.fillStyle = paint; ctx.beginPath(); ctx.ellipse(x, -h * 0.015, r * 1.12, h * (tall ? 0.06 : 0.1), 0, 0, Math.PI); ctx.fill(); ctx.strokeStyle = '#e2c48a'; ctx.lineWidth = 3; ctx.beginPath(); ctx.ellipse(x, -h * 0.015, r * 1.12, h * (tall ? 0.06 : 0.1), 0, 0.12, Math.PI - 0.12); ctx.stroke(); }
    } },
    { depth: 1.3, paint: ({ ctx, w, h }) => {
      ctx.globalCompositeOperation = 'screen';
      // Several thin cones make one beam whose edges melt away.
      for (const [from, to, spread] of [[0.18, 0.44, 0.13], [0.86, 0.6, 0.12]] as const) for (let i = 0; i < 9; i += 1) { const open = 1 - i * 0.1; const beam = ctx.createLinearGradient(w * from, 0, w * to, h); beam.addColorStop(0, 'rgba(255,238,205,.05)'); beam.addColorStop(0.8, 'rgba(255,226,180,.009)'); beam.addColorStop(1, 'rgba(255,226,180,0)'); ctx.fillStyle = beam; ctx.beginPath(); ctx.moveTo(w * from - 12 * open, -8); ctx.lineTo(w * from + 12 * open, -8); ctx.lineTo(w * (to + spread * open), h); ctx.lineTo(w * (to - spread * open), h); ctx.closePath(); ctx.fill(); }
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = down(ctx, h * 0.68, h, [[0, 'rgba(8,5,6,0)'], [1, 'rgba(8,5,6,.95)']]); ctx.fillRect(0, h * 0.68, w, h);
    } },
  ],
  motes: {
    count: 26, spawn: (w, h, rand, first) => ({ x: rand() * w, y: first ? rand() * h : -12, vx: -8 + rand() * 16, vy: 16 + rand() * 26, size: 3 + rand() * 6, life: 60, age: 1, turn: rand() * TAU, kind: Math.floor(rand() * 3) }),
    draw: (ctx, mote, c, time) => { ctx.save(); ctx.translate(mote.x + Math.sin(time + mote.turn) * 16, mote.y); ctx.rotate(time * 0.8 + mote.turn); ctx.scale(1, Math.abs(Math.cos(time * 1.7 + mote.turn)) * 0.9 + 0.1); ctx.globalAlpha = 0.72; ctx.fillStyle = mote.kind === 0 ? c.accent : mote.kind === 1 ? '#efe3cf' : '#d8ac5c'; ctx.fillRect(-mote.size / 2, -mote.size, mote.size, mote.size * 1.7); ctx.restore(); },
  },
};

// -- Day conservatory -------------------------------------------------------------------------------

function leaf(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, angle: number, colour: string, vein: string, slim = 0.3): void {
  ctx.save(); ctx.translate(x, y); ctx.rotate(angle);
  const paint = ctx.createLinearGradient(0, -size * slim, 0, size * slim);
  paint.addColorStop(0, colour); paint.addColorStop(0.5, mix(colour, '#ffffff', 0.13)); paint.addColorStop(0.51, mix(colour, '#000000', 0.08)); paint.addColorStop(1, mix(colour, '#000000', 0.18));
  ctx.fillStyle = paint; ctx.beginPath(); ctx.moveTo(0, 0); ctx.bezierCurveTo(size * 0.25, -size * slim, size * 0.72, -size * slim * 0.95, size, 0); ctx.bezierCurveTo(size * 0.72, size * slim * 0.95, size * 0.25, size * slim, 0, 0); ctx.fill();
  ctx.strokeStyle = vein; ctx.lineWidth = Math.max(0.6, size * 0.008); ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(size * 0.94, 0); for (let at = 0.18; at < 0.86; at += 0.13) { ctx.moveTo(size * at, 0); ctx.lineTo(size * (at + 0.12), -size * slim * 0.62 * Math.sin(at * Math.PI)); ctx.moveTo(size * at, 0); ctx.lineTo(size * (at + 0.12), size * slim * 0.62 * Math.sin(at * Math.PI)); } ctx.stroke(); ctx.restore();
}
function frond(brush: Brush, x: number, y: number, length: number, angle: number, colour: string, leaves = 11): void {
  const { ctx, rand } = brush;
  const bend = (rand() - 0.5) * 0.9;
  let [px, py, dir] = [x, y, angle];
  const step = length / leaves;
  ctx.strokeStyle = mix(colour, '#3b3a20', 0.3); ctx.lineWidth = Math.max(1.2, length * 0.012);
  for (let i = 0; i < leaves; i += 1) {
    const nx = px + Math.cos(dir) * step; const ny = py + Math.sin(dir) * step;
    ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(nx, ny); ctx.stroke();
    const size = length * 0.34 * Math.sin(((i + 1.3) / (leaves + 1.4)) * Math.PI) + length * 0.05;
    const tone = mix(colour, rand() < 0.5 ? '#f1f2c8' : '#1f3b22', rand() * 0.2);
    leaf(ctx, nx, ny, size, dir + 0.92, tone, fade('#ffffff', 0.22)); leaf(ctx, nx, ny, size, dir - 0.92, tone, fade('#ffffff', 0.22));
    [px, py, dir] = [nx, ny, dir + bend / leaves];
  }
  leaf(ctx, px, py, length * 0.17, dir, colour, fade('#ffffff', 0.25));
}

const GREENHOUSE: SceneSpec = {
  layers: [
    { depth: 0.2, paint: ({ ctx, w, h, rand }) => {
      ctx.fillStyle = down(ctx, 0, h, [[0, '#fdf6df'], [0.45, '#eef0d6'], [1, '#cfdfc1']]); ctx.fillRect(0, 0, w, h);
      orb(ctx, w * 0.72, h * 0.1, Math.max(w, h) * 0.62, [[0, 'rgba(255,246,200,.98)'], [0.35, 'rgba(255,232,170,.45)'], [1, 'rgba(255,230,160,0)']]);
      for (let i = 0; i < 30; i += 1) { const r = Math.min(w, h) * (0.05 + rand() * 0.14); orb(ctx, rand() * w, h * (0.35 + rand() * 0.6), r, [[0, `rgba(${120 + rand() * 60},${160 + rand() * 40},${100 + rand() * 40},.24)`], [1, 'rgba(150,180,120,0)']]); }
    } },
    { depth: 0.5, paint: ({ ctx, w, h, tall }) => {
      const spans = tall ? 1 : 3;
      const width = w / (spans === 1 ? 0.86 : spans * 0.82);
      const line = '#a9bf9c';
      for (let i = 0; i < spans; i += 1) {
        const x = w / 2 + (i - (spans - 1) / 2) * width * 0.98;
        const r = width / 2; const top = h * (tall ? 0.05 : 0.04); const base = h * 1.02;
        ctx.strokeStyle = '#93ab88'; ctx.lineWidth = 7; ctx.beginPath(); ctx.moveTo(x - r, base); ctx.lineTo(x - r, top + r); ctx.arc(x, top + r, r, Math.PI, 0); ctx.lineTo(x + r, base); ctx.stroke();
        ctx.strokeStyle = 'rgba(255,255,255,.75)'; ctx.lineWidth = 2; ctx.stroke();
        ctx.strokeStyle = line; ctx.lineWidth = 2.6; ctx.beginPath(); for (let k = 1; k < 8; k += 1) { const a = Math.PI + (Math.PI / 8) * k; ctx.moveTo(x + Math.cos(a) * r * 0.24, top + r + Math.sin(a) * r * 0.24); ctx.lineTo(x + Math.cos(a) * r, top + r + Math.sin(a) * r); } for (const at of [0.24, 0.5, 0.76]) { ctx.moveTo(x - r * at, top + r); ctx.arc(x, top + r, r * at, Math.PI, 0); } for (const at of [-0.5, 0, 0.5]) { ctx.moveTo(x + r * at, top + r); ctx.lineTo(x + r * at, base); } for (const at of [0.3, 0.6]) { ctx.moveTo(x - r, top + r + (base - top - r) * at); ctx.lineTo(x + r, top + r + (base - top - r) * at); } ctx.stroke();
      }
      ctx.globalCompositeOperation = 'soft-light'; ctx.fillStyle = 'rgba(255,255,255,.65)'; for (let i = 0; i < 5; i += 1) { const x = w * (0.1 + i * 0.2); ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x + w * 0.06, 0); ctx.lineTo(x - w * 0.16, h); ctx.lineTo(x - w * 0.27, h); ctx.fill(); } ctx.globalCompositeOperation = 'source-over';
    } },
    { depth: 0.85, paint: (brush) => {
      const { w, h, rand, tall } = brush;
      softly(brush, 2.5, (soft) => { soft.ctx.globalAlpha = 0.62; for (let i = 0; i < (tall ? 9 : 16); i += 1) { const left = i % 2 === 0; const x = left ? rand() * w * 0.24 - 20 : w - rand() * w * 0.24 + 20; frond(soft, x, h * (0.72 + rand() * 0.4), Math.min(w, h) * (0.34 + rand() * 0.3), -Math.PI / 2 + (left ? 0.42 : -0.42) + (rand() - 0.5) * 0.6, mix('#7fa468', '#a8bf7c', rand())); } });
    } },
    { depth: 1.35, paint: (brush) => {
      const { ctx, w, h, rand, tall } = brush;
      const size = Math.min(w, h);
      for (let i = 0; i < 5; i += 1) frond(brush, -14 + i * size * 0.05, h * 1.04, size * (0.3 + rand() * 0.2), -Math.PI / 2 + 0.16 + i * 0.17, mix('#3f6d3c', '#587f3c', rand()), 12);
      for (let i = 0; i < 5; i += 1) frond(brush, w + 14 - i * size * 0.05, h * 1.04, size * (0.32 + rand() * 0.2), -Math.PI / 2 - 0.16 - i * 0.17, mix('#3c6a40', '#648a46', rand()), 12);
      for (let i = 0; i < 3; i += 1) frond(brush, w * (tall ? 0.96 : 0.985) - i * 26, -20, size * (0.2 + i * 0.05), Math.PI / 2 + 0.24 + i * 0.22, mix('#50803f', '#7d9d50', rand()), 9);
      frond(brush, 10, -20, size * 0.24, Math.PI / 2 - 0.3, '#5f8c48', 9);
      for (const [fx, fy, r] of [[0.075, 0.86, 0.028], [0.13, 0.93, 0.02], [0.935, 0.84, 0.03], [0.88, 0.94, 0.022]] as const) { const x = w * fx; const y = h * fy; for (let k = 0; k < 7; k += 1) { ctx.save(); ctx.translate(x, y); ctx.rotate((k / 7) * TAU); ctx.fillStyle = k % 2 ? '#dc8a63' : '#e79d77'; ctx.beginPath(); ctx.ellipse(size * r * 0.62, 0, size * r * 0.62, size * r * 0.36, 0, 0, TAU); ctx.fill(); ctx.restore(); } ctx.fillStyle = '#f6d98a'; ctx.beginPath(); ctx.arc(x, y, size * r * 0.3, 0, TAU); ctx.fill(); }
    } },
  ],
  motes: {
    count: 34, spawn: (w, h, rand, first) => { const falling = rand() < 0.16; return { x: rand() * w, y: first ? rand() * h : falling ? -12 : h + 6, vx: 4 + rand() * 9, vy: falling ? 12 + rand() * 12 : -3 - rand() * 7, size: falling ? 7 + rand() * 7 : 0.9 + rand() * 2.2, life: 26 + rand() * 20, age: first ? rand() * 20 : 0, turn: rand() * TAU, kind: falling ? 1 : 0 }; },
    draw: (ctx, mote, _c, time) => { const seen = Math.sin(Math.PI * Math.min(1, mote.age / mote.life)); if (mote.kind) { ctx.globalAlpha = seen * 0.8; leaf(ctx, mote.x + Math.sin(time + mote.turn) * 18, mote.y, mote.size * 1.7, time * 0.7 + mote.turn, '#7f9d4c', '#ffffff44', 0.34); } else { ctx.globalAlpha = seen * 0.8; ctx.fillStyle = '#fff3bd'; ctx.beginPath(); ctx.arc(mote.x + Math.sin(time * 0.6 + mote.turn) * 12, mote.y, mote.size, 0, TAU); ctx.fill(); } },
  },
};

// -- Rain and neon ----------------------------------------------------------------------------------

function skyline(brush: Brush, base: number, scale: number, colour: string, lights: string[], density: number, glow: number): void {
  const { ctx, w, h, rand } = brush;
  let x = -30;
  while (x < w + 30) {
    const bw = (46 + rand() * 90) * scale; const bh = h * (0.16 + rand() * 0.42) * scale;
    const top = base - bh;
    ctx.fillStyle = down(ctx, top, base, [[0, mix(colour, '#6a7fd0', 0.1)], [1, mix(colour, '#000000', 0.35)]]); ctx.fillRect(x, top, bw, h - top);
    if (rand() < 0.5) { ctx.fillRect(x + bw * 0.3, top - 18 * scale, bw * 0.4, 20 * scale); ctx.fillRect(x + bw * 0.49, top - 60 * scale, 2, 50 * scale); }
    const cell = 9 * scale;
    for (let y = top + 10; y < base; y += cell * 1.35) for (let cx = x + 6; cx < x + bw - 6; cx += cell) if (rand() < density) { ctx.globalAlpha = 0.25 + rand() * 0.7; ctx.fillStyle = lights[Math.floor(rand() * lights.length)]!; ctx.fillRect(cx, y, cell * 0.52, cell * 0.62); }
    ctx.globalAlpha = 1;
    if (rand() < glow) {
      const tone = lights[Math.floor(rand() * 2)]!; const sw = 14 + rand() * 20; const sh = Math.min(bh * 0.62, 60 + rand() * 130); const sx = x + rand() * Math.max(4, bw - sw - 8); const sy = top + 20 + rand() * (bh * 0.25);
      ctx.save(); ctx.shadowColor = tone; ctx.shadowBlur = 26; ctx.strokeStyle = tone; ctx.lineWidth = 2; ctx.strokeRect(sx, sy, sw, sh); ctx.fillStyle = tone; ctx.globalAlpha = 0.9;
      for (let y = sy + 8; y < sy + sh - 8; y += 15) { const kind = rand(); if (kind < 0.4) ctx.fillRect(sx + 5, y, sw - 10, 3); else if (kind < 0.7) { ctx.fillRect(sx + 5, y, 3, 9); ctx.fillRect(sx + sw - 8, y, 3, 9); ctx.fillRect(sx + 5, y + 4, sw - 10, 2); } else { ctx.beginPath(); ctx.arc(sx + sw / 2, y + 4, Math.min(5, sw / 4), 0, TAU); ctx.fill(); } }
      ctx.restore();
    }
    x += bw + rand() * 14 * scale;
  }
}

const NEON: SceneSpec = {
  layers: [
    { depth: 0.2, paint: (brush) => {
      const { ctx, w, h, c } = brush;
      ctx.fillStyle = down(ctx, 0, h, [[0, '#070a1f'], [0.4, '#1b1650'], [0.62, '#51216f'], [0.78, '#a32d7a'], [1, '#0a0c1e']]); ctx.fillRect(0, 0, w, h);
      stars(brush, 90, '#cfe4ff', 0, 0.4);
      const [x, y, r] = [w * 0.5, h * 0.5, Math.min(w, h) * 0.27];
      orb(ctx, x, y, r * 2.4, [[0, fade(c.accent2, 0.42)], [1, fade(c.accent2, 0)]]);
      ctx.save(); ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.clip(); ctx.fillStyle = down(ctx, y - r, y + r, [[0, '#ffd28a'], [0.45, '#ff6fa0'], [1, '#b02b9b']]); ctx.fillRect(x - r, y - r, r * 2, r * 2); ctx.globalCompositeOperation = 'destination-out'; for (let i = 0; i < 8; i += 1) ctx.fillRect(x - r, y + r * (0.05 + i * 0.12), r * 2, 2 + i * 1.7); ctx.restore();
      skyline(brush, h * 0.72, 0.62, '#241a55', ['#8f7cff', '#ff8fc6', '#ffd98a'], 0.16, 0);
    } },
    { depth: 0.6, paint: (brush) => skyline(brush, brush.h * 0.8, 1, '#10153c', [brush.c.accent, brush.c.accent2, '#ffcf7a', '#8fb4ff'], 0.2, 0.5) },
    { depth: 1, paint: (brush) => {
      const { ctx, w, h, c, rand, tall } = brush;
      const side = tall ? w * 0.17 : w * 0.15;
      for (const left of [true, false]) {
        const x = left ? 0 : w - side;
        ctx.fillStyle = down(ctx, 0, h, [[0, '#080b1f'], [1, '#04060f']]); ctx.fillRect(x, 0, side, h);
        for (let y = 26; y < h * 0.82; y += 58) { ctx.fillStyle = rand() < 0.4 ? fade(rand() < 0.5 ? c.accent : c.accent2, 0.5) : 'rgba(120,150,220,.11)'; ctx.fillRect(x + side * 0.16, y, side * 0.28, 30); ctx.fillStyle = rand() < 0.3 ? 'rgba(255,214,130,.55)' : 'rgba(120,150,220,.11)'; ctx.fillRect(x + side * 0.56, y, side * 0.28, 30); }
        const edge = left ? side - 5 : w - side;
        ctx.save(); ctx.shadowBlur = 30; ctx.shadowColor = left ? c.accent : c.accent2; ctx.fillStyle = left ? c.accent : c.accent2; ctx.fillRect(edge, h * 0.12, 4, h * 0.36); ctx.restore();
      }
      ctx.strokeStyle = 'rgba(4,6,14,.95)'; ctx.lineWidth = 3; for (let i = 0; i < 5; i += 1) { const y = h * (0.05 + i * 0.045); ctx.beginPath(); ctx.moveTo(0, y); ctx.quadraticCurveTo(w * (0.4 + rand() * 0.2), y + h * (0.06 + rand() * 0.07), w, y - h * 0.01 + rand() * 20); ctx.stroke(); }
      // Wet street, catching every sign.
      ctx.fillStyle = down(ctx, h * 0.78, h, [[0, 'rgba(6,9,24,.55)'], [0.25, '#070a1a'], [1, '#04060e']]); ctx.fillRect(0, h * 0.78, w, h);
      ctx.globalCompositeOperation = 'screen'; for (let i = 0; i < 34; i += 1) { const x = rand() * w; const tone = [c.accent, c.accent2, '#ffb45e'][Math.floor(rand() * 3)]!; const paint = ctx.createLinearGradient(0, h * 0.79, 0, h); paint.addColorStop(0, fade(tone, 0.34 * rand() + 0.08)); paint.addColorStop(1, fade(tone, 0)); ctx.fillStyle = paint; ctx.fillRect(x, h * 0.79, 4 + rand() * 30, h * 0.21); } ctx.globalCompositeOperation = 'source-over';
    } },
    { depth: 1.4, paint: ({ ctx, w, h, c }) => {
      ctx.strokeStyle = fade(c.accent, 0.16); ctx.lineWidth = 1; ctx.beginPath(); for (let i = -12; i <= 12; i += 1) { ctx.moveTo(w / 2 + i * w * 0.02, h * 0.8); ctx.lineTo(w / 2 + i * w * 0.14, h); } for (let i = 0; i < 8; i += 1) { const y = h * (0.8 + 0.2 * (i / 8) ** 1.9); ctx.moveTo(0, y); ctx.lineTo(w, y); } ctx.stroke();
      ctx.fillStyle = down(ctx, 0, h, [[0, 'rgba(4,6,16,.5)'], [0.3, 'rgba(4,6,16,0)'], [0.75, 'rgba(4,6,16,0)'], [1, 'rgba(4,6,16,.75)']]); ctx.fillRect(0, 0, w, h);
    } },
  ],
  motes: {
    count: 150, spawn: (w, h, rand, first) => ({ x: rand() * (w + 160), y: first ? rand() * h : -40, vx: -120, vy: 760 + rand() * 520, size: 10 + rand() * 26, life: 60, age: 1, turn: rand(), kind: rand() < 0.12 ? 1 : 0 }),
    draw: (ctx, mote, c) => { ctx.globalAlpha = 0.1 + mote.turn * 0.3; ctx.strokeStyle = mote.kind ? c.accent : '#b9d6ff'; ctx.lineWidth = mote.kind ? 1.5 : 1; ctx.beginPath(); ctx.moveTo(mote.x, mote.y); ctx.lineTo(mote.x + mote.size * 0.15, mote.y - mote.size); ctx.stroke(); },
  },
};

// -- Ink and mist -----------------------------------------------------------------------------------

function mountain({ ctx, w, h, rand }: Brush, base: number, height: number, colour: string, strength: number, rough: number): void {
  const points: [number, number][] = [];
  const phase = [rand() * 9, rand() * 9, rand() * 9];
  for (let x = -20; x <= w + 20; x += 7) { const t = x / w; const peak = Math.max(0, Math.sin(t * 5.2 + phase[0]!)) ** 1.6 * 0.6 + Math.max(0, Math.sin(t * 10.7 + phase[1]!)) ** 2 * 0.3 + Math.abs(Math.sin(t * 29 + phase[2]!)) * 0.07 + rand() * 0.026 * rough; points.push([x, base - peak * height]); }
  const shape = () => { ctx.beginPath(); ctx.moveTo(-20, h + 10); for (const [x, y] of points) ctx.lineTo(x, y); ctx.lineTo(w + 20, h + 10); ctx.closePath(); };
  ctx.fillStyle = down(ctx, base - height, base + height * 0.24, [[0, fade(colour, strength)], [0.45, fade(colour, strength * 0.5)], [1, fade(colour, 0)]]); shape(); ctx.fill();
  ctx.save(); shape(); ctx.clip();
  ctx.strokeStyle = fade(colour, strength * 0.36); for (let i = 0; i < points.length; i += 2) { const [x, y] = points[i]!; const run = height * (0.05 + rand() * 0.24); ctx.lineWidth = 0.6 + rand() * 2.6; ctx.beginPath(); ctx.moveTo(x, y); ctx.quadraticCurveTo(x + (rand() - 0.4) * 24, y + run * 0.5, x + (rand() - 0.3) * 40, y + run); ctx.stroke(); }
  ctx.restore();
  ctx.strokeStyle = fade(colour, strength * 0.85); ctx.lineWidth = 1.5 + rough; ctx.lineJoin = 'round'; ctx.beginPath(); points.forEach(([x, y], index) => (index ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.stroke();
}
function bamboo({ ctx, rand }: Brush, x: number, from: number, to: number, thick: number, lean: number, colour: string): void {
  const joints = 9; const step = (from - to) / joints;
  for (let i = 0; i < joints; i += 1) {
    const y = from - i * step; const px = x + lean * i * i * 0.5; const nx = x + lean * (i + 1) * (i + 1) * 0.5;
    ctx.strokeStyle = fade(colour, 0.5 + rand() * 0.3); ctx.lineWidth = thick * (1 - i * 0.05); ctx.lineCap = 'butt'; ctx.beginPath(); ctx.moveTo(px, y - 2); ctx.lineTo(nx, y - step + 3); ctx.stroke();
    if (i > 2) for (let k = 0; k < 4; k += 1) { const a = (rand() < 0.5 ? 0.5 : 2.4) + rand() * 0.8; const size = 34 + rand() * 46; ctx.save(); ctx.translate(nx, y - step); ctx.rotate(a); ctx.fillStyle = fade(colour, 0.42 + rand() * 0.45); ctx.beginPath(); ctx.moveTo(0, 0); ctx.quadraticCurveTo(size * 0.4, -size * 0.1, size, 0); ctx.quadraticCurveTo(size * 0.4, size * 0.09, 0, 0); ctx.fill(); ctx.restore(); }
  }
}

const INK: SceneSpec = {
  layers: [
    { depth: 0.18, paint: ({ ctx, w, h, rand, c, tall }) => {
      ctx.fillStyle = down(ctx, 0, h, [[0, '#ded8c8'], [0.3, '#efe9da'], [1, '#e6dfcc']]); ctx.fillRect(0, 0, w, h);
      for (let i = 0; i < 26; i += 1) orb(ctx, rand() * w, rand() * h * 0.8, Math.min(w, h) * (0.12 + rand() * 0.3), [[0, `rgba(70,74,70,${0.02 + rand() * 0.045})`], [0.7, `rgba(70,74,70,${rand() * 0.03})`], [1, 'rgba(70,74,70,0)']]);
      const [x, y, r] = [w * (tall ? 0.7 : 0.72), h * (tall ? 0.16 : 0.25), Math.min(w, h) * 0.085];
      orb(ctx, x, y, r * 3.2, [[0, fade(c.accent, 0.22)], [1, fade(c.accent, 0)]]);
      ctx.fillStyle = fade(c.accent, 0.86); ctx.beginPath(); for (let a = 0; a <= TAU + 0.05; a += 0.09) { const wobble = r * (0.985 + rand() * 0.028); ctx.lineTo(x + Math.cos(a) * wobble, y + Math.sin(a) * wobble); } ctx.fill();
      ctx.globalCompositeOperation = 'destination-out'; ctx.lineWidth = 1; for (let i = 0; i < 34; i += 1) { ctx.globalAlpha = rand() * 0.2; const yy = y - r + rand() * r * 2; ctx.beginPath(); ctx.moveTo(x - r, yy); ctx.lineTo(x + r, yy + (rand() - 0.5) * 8); ctx.stroke(); } ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'destination-over'; ctx.fillStyle = '#e9e2d0'; ctx.fillRect(0, 0, w, h); ctx.globalCompositeOperation = 'source-over';
    } },
    { depth: 0.45, paint: (brush) => { mountain(brush, brush.h * 0.52, brush.h * 0.3, '#7d8a86', 0.34, 0.6); mountain(brush, brush.h * 0.62, brush.h * 0.3, '#5d6b68', 0.46, 0.9); } },
    { depth: 0.8, paint: (brush) => {
      const { ctx, w, h, rand } = brush;
      mountain(brush, h * 0.8, h * 0.36, '#38433f', 0.66, 1.2);
      for (let i = 0; i < 9; i += 1) { ctx.save(); ctx.translate(rand() * w, h * (0.56 + rand() * 0.26)); ctx.scale(1, 0.12); orb(ctx, 0, 0, w * (0.18 + rand() * 0.24), [[0, 'rgba(243,238,226,.85)'], [1, 'rgba(243,238,226,0)']]); ctx.restore(); }
      ctx.strokeStyle = 'rgba(31,34,32,.72)'; ctx.lineWidth = 1.7; for (let i = 0; i < 7; i += 1) { const x = w * (0.24 + i * 0.032 + rand() * 0.02); const y = h * (0.2 + rand() * 0.08); const s = 7 + rand() * 6; ctx.beginPath(); ctx.moveTo(x - s, y - s * 0.35); ctx.quadraticCurveTo(x - s * 0.4, y - s * 0.7, x, y); ctx.quadraticCurveTo(x + s * 0.4, y - s * 0.8, x + s, y - s * 0.3); ctx.stroke(); }
    } },
    { depth: 1.3, paint: (brush) => {
      const { ctx, w, h, tall } = brush;
      const size = Math.min(w, h);
      for (const [x, thick, lean] of [[0.018, 0.022, 0.8], [0.062, 0.015, 1.3], [0.1, 0.01, 1.9]] as const) bamboo(brush, w * x, h * 1.04, -h * 0.06, size * thick, lean, '#232826');
      if (!tall) bamboo(brush, w * 0.985, h * 1.04, h * 0.1, size * 0.013, -1.4, '#2b322e');
      ctx.fillStyle = down(ctx, h * 0.8, h, [[0, 'rgba(236,229,213,0)'], [1, 'rgba(232,224,205,.92)']]); ctx.fillRect(0, h * 0.8, w, h);
    } },
  ],
  motes: {
    count: 20, spawn: (w, h, rand, first) => ({ x: first ? rand() * w : -14, y: rand() * h * 0.9, vx: 10 + rand() * 16, vy: 5 + rand() * 10, size: 3 + rand() * 5, life: 70, age: 1, turn: rand() * TAU, kind: rand() < 0.35 ? 1 : 0 }),
    draw: (ctx, mote, c, time) => { ctx.save(); ctx.translate(mote.x, mote.y + Math.sin(time * 0.8 + mote.turn) * 14); ctx.rotate(time * 0.6 + mote.turn); ctx.globalAlpha = mote.kind ? 0.6 : 0.34; ctx.fillStyle = mote.kind ? c.accent : '#2b2f2c'; ctx.beginPath(); ctx.ellipse(0, 0, mote.size, mote.size * 0.42, 0, 0, TAU); ctx.fill(); ctx.restore(); },
  },
};

// -- Star atlas -------------------------------------------------------------------------------------

const ATLAS: SceneSpec = {
  layers: [
    { depth: 0.15, paint: (brush) => {
      const { ctx, w, h, rand } = brush;
      ctx.fillStyle = down(ctx, 0, h, [[0, '#080a26'], [0.45, '#171a52'], [0.8, '#2f2d74'], [1, '#141542']]); ctx.fillRect(0, 0, w, h);
      ctx.save(); ctx.translate(w * 0.55, h * 0.4); ctx.rotate(-0.55); for (let i = 0; i < 80; i += 1) { const x = (rand() - 0.5) * Math.max(w, h) * 1.5; const y = (rand() + rand() - 1) * Math.min(w, h) * 0.22; orb(ctx, x, y, Math.min(w, h) * (0.05 + rand() * 0.16), [[0, `rgba(${150 + rand() * 90},${130 + rand() * 70},255,${0.035 + rand() * 0.06})`], [1, 'rgba(120,110,255,0)']]); } for (let i = 0; i < 620; i += 1) { ctx.globalAlpha = rand() * 0.8; ctx.fillStyle = rand() < 0.2 ? '#ffe6b0' : '#e4e2ff'; ctx.fillRect((rand() - 0.5) * Math.max(w, h) * 1.5, (rand() + rand() - 1) * Math.min(w, h) * 0.24, 1.2, 1.2); } ctx.restore(); ctx.globalAlpha = 1;
      stars(brush, 330, '#ffffff');
    } },
    { depth: 0.45, spin: 420, paint: ({ ctx, w, h, c }) => {
      const r = Math.min(w, h) * 0.47; ctx.translate(w / 2, h / 2); ctx.strokeStyle = fade(c.accent, 0.5);
      for (const [at, width, dash] of [[1, 2, []], [0.965, 0.8, []], [0.8, 1, [2, 7]], [0.62, 1.6, []], [0.6, 0.7, []], [0.36, 1, [1, 6]]] as [number, number, number[]][]) { ctx.lineWidth = width; ctx.setLineDash(dash); ctx.beginPath(); ctx.arc(0, 0, r * at, 0, TAU); ctx.stroke(); } ctx.setLineDash([]);
      ctx.lineWidth = 1; ctx.beginPath(); for (let i = 0; i < 180; i += 1) { const a = (i / 180) * TAU; const long = i % 15 === 0 ? 0.075 : i % 5 === 0 ? 0.05 : 0.028; ctx.moveTo(Math.cos(a) * r * 0.965, Math.sin(a) * r * 0.965); ctx.lineTo(Math.cos(a) * r * (0.965 - long), Math.sin(a) * r * (0.965 - long)); } ctx.stroke();
      ctx.fillStyle = fade(c.accent, 0.72); for (let i = 0; i < 12; i += 1) { const a = (i / 12) * TAU; ctx.save(); ctx.translate(Math.cos(a) * r * 0.71, Math.sin(a) * r * 0.71); ctx.rotate(a); ctx.beginPath(); const s = r * 0.022; if (i % 3 === 0) { for (let k = 0; k < 8; k += 1) { const b = (k / 8) * TAU; const d = k % 2 ? s * 0.42 : s * 1.5; ctx.lineTo(Math.cos(b) * d, Math.sin(b) * d); } } else ctx.arc(0, 0, s * (i % 2 ? 0.55 : 0.8), 0, TAU); ctx.fill(); ctx.restore(); }
      ctx.strokeStyle = fade(c.accent, 0.3); ctx.lineWidth = 1; ctx.beginPath(); for (let i = 0; i < 6; i += 1) { const a = (i / 6) * TAU; ctx.moveTo(Math.cos(a) * r * 0.6, Math.sin(a) * r * 0.6); const b = a + TAU / 3; ctx.lineTo(Math.cos(b) * r * 0.6, Math.sin(b) * r * 0.6); } ctx.stroke();
    } },
    { depth: 0.7, spin: -640, paint: ({ ctx, w, h, c }) => {
      const r = Math.min(w, h) * 0.36; ctx.translate(w / 2, h / 2); ctx.strokeStyle = fade(c.accent2, 0.55); ctx.lineWidth = 1.4;
      for (let i = 0; i < 3; i += 1) { ctx.save(); ctx.rotate(i * 1.05); ctx.beginPath(); ctx.ellipse(0, 0, r * 1.28, r * 0.42, 0, 0, TAU); ctx.stroke(); ctx.fillStyle = i === 1 ? c.accent : c.accent2; ctx.shadowColor = ctx.fillStyle; ctx.shadowBlur = 18; ctx.beginPath(); ctx.arc(r * 1.28 * Math.cos(1 + i), r * 0.42 * Math.sin(1 + i), 5 + i * 2.4, 0, TAU); ctx.fill(); ctx.restore(); }
    } },
    { depth: 1, paint: ({ ctx, w, h, c, rand, tall }) => {
      for (let n = 0; n < (tall ? 4 : 7); n += 1) { let [x, y] = [w * (0.08 + rand() * 0.84), h * (0.06 + rand() * 0.6)]; const nodes: [number, number][] = [[x, y]]; for (let i = 0; i < 4 + rand() * 3; i += 1) { const a = rand() * TAU; const d = Math.min(w, h) * (0.045 + rand() * 0.07); x += Math.cos(a) * d; y += Math.sin(a) * d * 0.8; nodes.push([x, y]); } ctx.strokeStyle = 'rgba(214,208,255,.36)'; ctx.lineWidth = 1; ctx.setLineDash([3, 4]); ctx.beginPath(); nodes.forEach(([px, py], index) => (index ? ctx.lineTo(px, py) : ctx.moveTo(px, py))); ctx.stroke(); ctx.setLineDash([]); for (const [px, py] of nodes) { orb(ctx, px, py, 13, [[0, fade(c.accent, 0.6)], [1, fade(c.accent, 0)]]); ctx.fillStyle = '#fff8e2'; ctx.beginPath(); ctx.arc(px, py, 1.6 + rand() * 1.5, 0, TAU); ctx.fill(); } }
    } },
    { depth: 1.4, paint: ({ ctx, w, h, c, tall }) => {
      for (let i = 0; i < 5; i += 1) { const y = h * (0.84 + i * 0.035); ctx.fillStyle = fade(mix('#1f225f', '#070820', i / 5), 0.93); ctx.beginPath(); ctx.moveTo(-10, h + 10); for (let x = -10; x <= w + 10; x += 12) ctx.lineTo(x, y + Math.sin(x / (72 - i * 6) + i * 1.8) * (5 + i * 1.6)); ctx.lineTo(w + 10, h + 10); ctx.fill(); ctx.strokeStyle = fade(c.accent, 0.34 - i * 0.045); ctx.lineWidth = 1.2; ctx.beginPath(); for (let x = -10; x <= w + 10; x += 12) ctx.lineTo(x, y + Math.sin(x / (72 - i * 6) + i * 1.8) * (5 + i * 1.6)); ctx.stroke(); }
      // A small ship keeps to the horizon.
      const [x, y, s] = [w * (tall ? 0.74 : 0.8), h * 0.852, Math.min(w, h) * 0.05];
      ctx.fillStyle = '#0a0b2a'; ctx.strokeStyle = fade(c.accent, 0.8); ctx.lineWidth = 1.3; ctx.beginPath(); ctx.moveTo(x - s, y - s * 0.1); ctx.quadraticCurveTo(x, y + s * 0.5, x + s * 1.1, y - s * 0.22); ctx.lineTo(x - s, y - s * 0.1); ctx.fill(); ctx.stroke(); for (const [at, tallness] of [[-0.4, 1.15], [0.15, 1.6], [0.62, 1.05]] as const) { ctx.beginPath(); ctx.moveTo(x + at * s, y - s * 0.1); ctx.lineTo(x + at * s, y - s * tallness); ctx.quadraticCurveTo(x + (at + 0.5) * s, y - s * tallness * 0.6, x + (at + 0.06) * s, y - s * 0.24); ctx.fill(); ctx.stroke(); }
    } },
  ],
  motes: {
    count: 60, spawn: (w, h, rand, first) => { const meteor = !first && rand() < 0.05; return meteor ? { x: rand() * w, y: -10, vx: -320 - rand() * 200, vy: 210 + rand() * 90, size: 70 + rand() * 60, life: 4, age: 0, turn: 0, kind: 1 } : { x: rand() * w, y: rand() * h * 0.82, vx: 0, vy: 0, size: 0.8 + rand() * 1.9, life: 5 + rand() * 9, age: first ? rand() * 6 : 0, turn: rand() * TAU, kind: 0 }; },
    draw: (ctx, mote, c, time) => { const seen = Math.sin(Math.PI * Math.min(1, mote.age / mote.life)); if (mote.kind) { const paint = ctx.createLinearGradient(mote.x, mote.y, mote.x + mote.size * 1.5, mote.y - mote.size); paint.addColorStop(0, '#fffbe8'); paint.addColorStop(1, 'rgba(255,250,230,0)'); ctx.globalAlpha = seen; ctx.strokeStyle = paint; ctx.lineWidth = 1.8; ctx.beginPath(); ctx.moveTo(mote.x, mote.y); ctx.lineTo(mote.x + mote.size * 1.5, mote.y - mote.size); ctx.stroke(); return; } ctx.globalAlpha = seen * (0.45 + 0.55 * Math.abs(Math.sin(time * 1.5 + mote.turn))); ctx.strokeStyle = c.glow; ctx.lineWidth = 0.9; const s = mote.size * 2.7; ctx.beginPath(); ctx.moveTo(mote.x - s, mote.y); ctx.lineTo(mote.x + s, mote.y); ctx.moveTo(mote.x, mote.y - s); ctx.lineTo(mote.x, mote.y + s); ctx.stroke(); },
  },
};

export const SCENES: Record<LookId, SceneSpec> = { library: LIBRARY, theatre: THEATRE, greenhouse: GREENHOUSE, neon: NEON, ink: INK, atlas: ATLAS };

/** Draws one layer onto its canvas at the size it is shown, with room to spare for parallax. */
export function paintLayer(canvas: HTMLCanvasElement, layer: SceneLayer, look: LookId, index: number, width: number, height: number, colours: SceneColours): void {
  const ratio = Math.min(1.6, window.devicePixelRatio || 1);
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  const ctx = canvas.getContext('2d')!;
  ctx.scale(ratio, ratio);
  let seed = 7 + index * 131;
  for (const char of look) seed = (seed * 31 + char.charCodeAt(0)) >>> 0;
  layer.paint({ ctx, w: width, h: height, rand: seeded(seed), c: colours, tall: height > width * 1.05 });
}
