/** How wide the card's page reads, and where the small things around a message go at that width. */
import type { CardPage } from './main';

/** Room a portrait needs beside the column. */
const GUTTER = 68;
const LEAST = 420;
const CHOICES: { label: string; hint: string; width: number | 'full' | undefined }[] = [
  { label: '自适应', hint: '跟着面板的宽窄走', width: undefined }, { label: '窄', hint: '适合读长文', width: 720 }, { label: '宽', hint: '给原卡的面板多留地方', width: 1280 }, { label: '铺满', hint: '用满整个面板', width: 'full' },
];

export class Shape {
  private readonly root = document.documentElement;
  constructor(private readonly page: CardPage) {}

  build(): void {
    const sheld = document.getElementById('sheld')!;
    for (const side of ['left', 'right'] as const) sheld.append(this.grip(side));
    const row = document.createElement('div');
    row.className = 'pt-widths';
    row.setAttribute('role', 'radiogroup');
    row.setAttribute('aria-label', '页面宽度');
    row.innerHTML = '<span>页面宽度</span>';
    for (const choice of CHOICES) { const button = document.createElement('button'); button.type = 'button'; button.textContent = choice.label; button.title = choice.hint; button.dataset.width = String(choice.width ?? 'auto'); button.setAttribute('role', 'radio'); button.addEventListener('click', (event) => { event.stopPropagation(); this.keep(choice.width); }); row.append(button); }
    document.getElementById('options')!.append(row);
    window.addEventListener('resize', () => this.fit());
    new ResizeObserver(() => this.fit()).observe(sheld);
    this.wear(this.page.port.shape.width);
  }

  private wear(width: number | 'full' | undefined): void {
    // Unset, a width the card's own styles ask for still counts.
    if (width === undefined) this.root.style.removeProperty('--sheldWidth'); else this.root.style.setProperty('--sheldWidth', width === 'full' ? '100vw' : `min(100vw, ${Math.round(width)}px)`);
    document.querySelectorAll<HTMLElement>('.pt-widths button').forEach((item) => item.setAttribute('aria-checked', String(item.dataset.width === String(width ?? 'auto'))));
    this.fit();
  }
  private keep(width: number | 'full' | undefined): void {
    const { width: _old, ...rest } = this.page.port.shape;
    this.page.port.arrange(width === undefined ? rest : { ...rest, width });
    this.wear(width);
  }

  /** Portraits stand beside the column while there is room, and move up to the name when there is not, so the text always has the full width. */
  private fit(): void {
    const width = document.getElementById('sheld')?.offsetWidth ?? 0;
    if (!width) return;
    const spare = Math.max(0, Math.floor((innerWidth - width) / 2));
    this.root.toggleAttribute('data-roomy', spare >= GUTTER);
    this.root.style.setProperty('--pt-gutter', `${Math.min(GUTTER, spare)}px`);
    this.root.style.setProperty('--pt-spare', `${spare}px`);
  }

  private grip(side: 'left' | 'right'): HTMLElement {
    const bar = document.createElement('div');
    bar.className = 'pt-grip';
    bar.dataset.side = side;
    bar.tabIndex = 0;
    bar.title = '拖动调整页面宽度，双击恢复自适应';
    bar.setAttribute('role', 'separator');
    bar.setAttribute('aria-orientation', 'vertical');
    bar.setAttribute('aria-label', '页面宽度');
    const held = () => document.getElementById('sheld')!.offsetWidth;
    const at = (width: number): number | 'full' => (width >= innerWidth - 24 ? 'full' : Math.max(LEAST, Math.round(width)));
    let next: number | 'full' | undefined;
    bar.addEventListener('pointerdown', (event) => { if (event.button) return; event.preventDefault(); bar.setPointerCapture(event.pointerId); this.root.dataset.sizing = `${held()}`; next = undefined; });
    bar.addEventListener('pointermove', (event) => { if (!bar.hasPointerCapture(event.pointerId)) return; next = at(Math.abs(event.clientX - innerWidth / 2) * 2); this.wear(next); this.root.dataset.sizing = next === 'full' ? '铺满' : `${next}`; });
    const done = () => { delete this.root.dataset.sizing; if (next !== undefined) this.keep(next); next = undefined; };
    bar.addEventListener('pointerup', done);
    bar.addEventListener('pointercancel', done);
    bar.addEventListener('dblclick', () => this.keep(undefined));
    bar.addEventListener('keydown', (event) => { const step = { ArrowLeft: -40, ArrowRight: 40 }[event.key]; if (step === undefined) return; event.preventDefault(); this.keep(at(held() + (side === 'right' ? step : -step))); });
    return bar;
  }
}
