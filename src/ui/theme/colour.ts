/** Colour sense: reads a cover's palette and bends a colour until it can be read on the current ground. */
export interface Lch { l: number; c: number; h: number }
const lin = (value: number) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
const gam = (value: number) => (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055);

export function toLch(r: number, g: number, b: number): Lch {
  const [x, y, z] = [lin(r / 255), lin(g / 255), lin(b / 255)];
  const [l, m, s] = [Math.cbrt(0.4122214708 * x + 0.5363325363 * y + 0.0514459929 * z), Math.cbrt(0.2119034982 * x + 0.6806995451 * y + 0.1073969566 * z), Math.cbrt(0.0883024619 * x + 0.2817188376 * y + 0.6299787005 * z)];
  const [a, bb] = [1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
  return { l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, c: Math.hypot(a, bb), h: (Math.atan2(bb, a) * 180 / Math.PI + 360) % 360 };
}
export function fromLch({ l, c, h }: Lch): string {
  for (let chroma = c; ; chroma *= 0.92) {
    const [a, b] = [chroma * Math.cos((h * Math.PI) / 180), chroma * Math.sin((h * Math.PI) / 180)];
    const [x, y, z] = [(l + 0.3963377774 * a + 0.2158037573 * b) ** 3, (l - 0.1055613458 * a - 0.0638541728 * b) ** 3, (l - 0.0894841775 * a - 1.291485548 * b) ** 3];
    const rgb = [4.0767416621 * x - 3.3077115913 * y + 0.2309699292 * z, -1.2684380046 * x + 2.6097574011 * y - 0.3413193965 * z, -0.0041960863 * x - 0.7034186147 * y + 1.707614701 * z];
    if (chroma < 0.002 || rgb.every((value) => value > -0.002 && value < 1.002)) return `#${rgb.map((value) => Math.round(Math.min(1, Math.max(0, gam(Math.min(1, Math.max(0, value))))) * 255).toString(16).padStart(2, '0')).join('')}`;
  }
}
export const hexLch = (hex: string): Lch => toLch(parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16));
export const isHex = (value: string) => /^#[0-9a-f]{6}$/i.test(value);
const luminance = (hex: string): number => { const [r, g, b] = [1, 3, 5].map((at) => lin(parseInt(hex.slice(at, at + 2), 16) / 255)) as [number, number, number]; return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
/** Contrast as the accessibility guidelines measure it: 4.5 for running text, 3 for large marks. */
export const contrastOf = (a: string, b: string): number => { const [x, y] = [luminance(a), luminance(b)]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
/** Moves lightness by small steps, hue kept, until the colour can carry `ink`. */
export function carrying(colour: Lch, ink: string, need = 4.6): string { const step = luminance(ink) > 0.4 ? -0.01 : 0.01; let { l } = colour; let hex = fromLch(colour); while (contrastOf(hex, ink) < need && l > 0.1 && l < 0.97) { l += step; hex = fromLch({ ...colour, l }); } return hex; }

/** Keeps the hue; moves lightness to where it reads on a dark or a light ground. */
export function legible(hex: string, tone: 'dark' | 'light'): string {
  const { l, c, h } = hexLch(hex);
  return tone === 'dark' ? fromLch({ l: Math.min(0.86, Math.max(0.72, l)), c: Math.min(0.17, Math.max(0.07, c)), h }) : fromLch({ l: Math.min(0.54, Math.max(0.4, l)), c: Math.min(0.17, Math.max(0.07, c)), h });
}
export const inkOn = (hex: string): string => { const { l, h } = hexLch(hex); return l > 0.6 ? fromLch({ l: 0.18, c: 0.03, h }) : fromLch({ l: 0.97, c: 0.015, h }); };

export interface Palette { accent: string; accent2: string; dim: string; tones: string[] }
/** The strongest hues of a picture, weighted by how much of it they cover and how vivid they are. */
export function paletteOf(image: CanvasImageSource, width: number, height: number): Palette | null {
  const size = 72;
  const canvas = document.createElement('canvas');
  canvas.width = size; canvas.height = Math.max(8, Math.round((size * height) / Math.max(1, width)));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  let data: Uint8ClampedArray;
  try { ({ data } = ctx.getImageData(0, 0, canvas.width, canvas.height)); } catch { return null; }
  const bins = Array.from({ length: 24 }, () => ({ weight: 0, l: 0, c: 0, x: 0, y: 0 }));
  const all = { l: 0, n: 0 };
  for (let at = 0; at < data.length; at += 4) {
    if (data[at + 3]! < 128) continue;
    const { l, c, h } = toLch(data[at]!, data[at + 1]!, data[at + 2]!);
    all.l += l; all.n += 1;
    if (c < 0.035 || l < 0.18 || l > 0.95) continue;
    // Skin fills most covers; it must not decide the colour of the whole stage.
    const skin = h > 35 && h < 75 && c < 0.09 && l > 0.62;
    const weight = (c ** 1.35) * (skin ? 0.18 : 1);
    const bin = bins[Math.floor(h / 15) % 24]!;
    bin.weight += weight; bin.l += l * weight; bin.c += c * weight; bin.x += Math.cos((h * Math.PI) / 180) * weight; bin.y += Math.sin((h * Math.PI) / 180) * weight;
  }
  const found = bins.filter((bin) => bin.weight > 0.2).map((bin) => ({ weight: bin.weight, l: bin.l / bin.weight, c: bin.c / bin.weight, h: ((Math.atan2(bin.y, bin.x) * 180) / Math.PI + 360) % 360 })).sort((a, b) => b.weight - a.weight);
  if (!found.length) return null;
  const apart = (a: number, b: number) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));
  const first = found[0]!;
  const second = found.find((item) => apart(item.h, first.h) > 48) ?? { ...first, h: (first.h + 150) % 360, c: first.c * 0.7 };
  const vivid = (item: { l: number; c: number; h: number }) => fromLch({ l: item.l, c: Math.min(0.2, item.c * 1.18), h: item.h });
  return { accent: vivid(first), accent2: vivid(second), dim: fromLch({ l: 0.17, c: Math.min(0.05, first.c * 0.4), h: first.h }), tones: found.slice(0, 5).map(vivid) };
}

let probe: CanvasRenderingContext2D | null = null;
/** Any colour a style sheet accepts, as a hex value and an opacity; null when the browser cannot read it. */
export function rgbaOf(value: string): { hex: string; alpha: number } | null {
  if (!value.trim() || !CSS.supports('color', value)) return null;
  probe ??= Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  if (!probe) return null;
  const box = document.createElement('i');
  box.style.color = value;
  document.documentElement.append(box);
  const flat = getComputedStyle(box).color;
  box.remove();
  probe.clearRect(0, 0, 1, 1); probe.fillStyle = '#000'; probe.fillStyle = flat; probe.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = probe.getImageData(0, 0, 1, 1).data as unknown as [number, number, number, number];
  return { hex: `#${[r, g, b].map((part) => part.toString(16).padStart(2, '0')).join('')}`, alpha: Math.round((a / 255) * 100) / 100 };
}
export const withAlpha = (hex: string, alpha: number): string => (alpha >= 0.995 ? hex : `rgba(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)}, ${Math.round(alpha * 100) / 100})`);
