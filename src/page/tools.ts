/** Buttons the card's scripts put beside the message box: every one of them kept, none of them in the way. */
import type { CardPage } from './main';

/** This many fit on one line and need no drawer. */
const FEW = 4;

export class Tools {
  private bar!: HTMLElement;
  private form!: HTMLElement;
  private toggle!: HTMLElement;
  private strip!: HTMLElement;
  private waiting = false;
  private drawn = '';
  constructor(private readonly page: CardPage) {}

  build(): void {
    this.bar = document.getElementById('qr--bar')!;
    this.form = document.getElementById('send_form')!;
    this.toggle = document.getElementById('pt-tools')!;
    this.strip = document.getElementById('pt-pins')!;
    const { shape } = this.page.port;
    if (shape.open) this.form.dataset.tools = '';
    this.toggle.addEventListener('click', () => this.open(!('tools' in this.form.dataset)));
    this.toggle.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); this.toggle.click(); } });
    const head = document.getElementById('pt-tools-head')!;
    head.querySelector('[data-do="close"]')!.addEventListener('click', () => this.open(false));
    head.querySelector('[data-do="pin"]')!.addEventListener('click', () => { this.form.toggleAttribute('data-pinning'); this.settle(); });
    // While pinning, a press chooses the button instead of using it.
    this.bar.addEventListener('click', (event) => {
      if (!this.form.hasAttribute('data-pinning')) return;
      const item = (event.target as Element).closest<HTMLElement>('.qr--button');
      if (!item) return;
      event.preventDefault();
      event.stopPropagation();
      const pins = new Set(this.pins());
      const key = this.key(item);
      if (!pins.delete(key)) pins.add(key);
      this.page.port.arrange({ ...this.page.port.shape, pins: [...pins] });
      this.settle();
    }, true);
    new MutationObserver(() => this.soon()).observe(this.bar, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
    this.settle();
  }

  private open(on: boolean): void {
    if (on) this.form.dataset.tools = ''; else { delete this.form.dataset.tools; this.form.removeAttribute('data-pinning'); }
    const { open: _open, ...rest } = this.page.port.shape;
    this.page.port.arrange(on ? { ...rest, open: true, hinted: true } : { ...rest, hinted: true });
    this.settle();
  }

  private soon(): void { if (this.waiting) return; this.waiting = true; setTimeout(() => { this.waiting = false; this.settle(); }, 60); }
  private shown(item: HTMLElement): boolean { for (let at: HTMLElement | null = item; at && at !== this.bar; at = at.parentElement) if (getComputedStyle(at).display === 'none') return false; return true; }
  private items(): HTMLElement[] { return [...this.bar.querySelectorAll<HTMLElement>('.qr--button')].filter((item) => this.shown(item)); }
  /** Many buttons carry a reading after a colon ("sound: off"); the name before it is what stays the same. */
  private key(item: HTMLElement): string { return `${item.getAttribute('script_id') ?? ''}|${(item.textContent ?? '').trim().split(/[:：]/)[0]!.trim()}`; }
  private pins(): string[] { const { pins } = this.page.port.shape; if (pins) return pins; const all = this.items(); return all.length <= FEW ? all.map((item) => this.key(item)) : []; }

  private settle(): void {
    const all = this.items();
    // A script may hang something of its own on the bar that is not one of the usual buttons.
    const other = [...this.bar.children].some((item) => !item.matches('.qr--buttons,.qr--button') && !item.querySelector('.qr--button') && this.shown(item as HTMLElement));
    const pins = new Set(this.pins());
    const open = 'tools' in this.form.dataset;
    const pinned = all.filter((item) => pins.has(this.key(item)));
    this.toggle.hidden = !all.length && !other;
    this.toggle.classList.toggle('is-on', open);
    this.toggle.setAttribute('aria-expanded', String(open));
    this.toggle.title = open ? '收起卡片工具' : `卡片工具：原卡自带的 ${all.length} 个按钮`;
    this.toggle.dataset.count = all.length > pinned.length ? String(all.length) : '';
    for (const item of all) item.toggleAttribute('data-pinned', pins.has(this.key(item)));
    document.querySelector('#pt-tools-head [data-do="pin"]')!.textContent = this.form.hasAttribute('data-pinning') ? '选好了' : '固定常用';
    const face = open ? '' : pinned.map((item) => `${this.key(item)}${item.textContent}`).join('\n');
    if (face !== this.drawn) {
      this.drawn = face;
      this.strip.replaceChildren(...(open ? [] : pinned).map((item) => { const chip = document.createElement('button'); chip.type = 'button'; chip.className = 'pt-pin'; chip.textContent = item.textContent; chip.title = item.title || (item.textContent ?? ''); chip.addEventListener('click', () => item.click()); return chip; }));
    }
    this.hint(all.length - pinned.length);
  }

  /** Said where the eyes already are, until the drawer has been opened once: buttons nobody sees are buttons nobody has. */
  private hint(hidden: number): void {
    const fresh = hidden > 0 && !this.page.port.shape.hinted;
    const box = document.getElementById('send_textarea') as HTMLTextAreaElement;
    this.toggle.classList.toggle('is-new', fresh);
    if (fresh) box.placeholder = `${this.asked}（原卡自带的 ${hidden} 个按钮收在左边的工具箱里）`; else if (box.placeholder.startsWith(`${this.asked}（`)) box.placeholder = this.asked;
  }
  private readonly asked = '写下你要做的事';
}
