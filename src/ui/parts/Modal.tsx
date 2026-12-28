import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cx, Tap } from './basic';

/** A dialog that takes the keyboard, closes on Escape and gives the focus back. It hangs from the frame itself, so no panel it was opened from can clip or cover it. Something marked `data-rest` in it takes the focus first: a dialog that comes up under a pressed Enter must not be answered by it. */
export function Modal({ title, children, onClose, wide, foot }: { title: string; children: ReactNode; onClose: () => void; wide?: boolean; foot?: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const inside = () => [...box.current?.querySelectorAll<HTMLElement>('button:not([disabled]), [href], input:not([type=hidden]), select, textarea, [tabindex="0"]') ?? []].filter((item) => item.offsetParent);
    (box.current?.querySelector<HTMLElement>('[data-rest]') ?? box.current?.querySelector<HTMLElement>('[autofocus], input, textarea') ?? inside()[1] ?? inside()[0])?.focus();
    const keys = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } if (event.key === 'Tab') { const list = inside(); const [first, last] = [list[0], list.at(-1)]; if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); } else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); } } };
    document.addEventListener('keydown', keys, true);
    return () => { document.removeEventListener('keydown', keys, true); before?.focus?.(); };
  }, []);
  return createPortal(<div className="pt-modal-veil" onPointerDown={(event) => { if (event.target === event.currentTarget) onClose(); }}><div className={cx('pt-modal pt-panel', wide && 'is-wide')} role="dialog" aria-modal="true" aria-label={title} ref={box}><header><h3>{title}</h3><Tap icon="close" tip="关上" onClick={onClose} /></header><div className="pt-modal-body">{children}</div>{foot ? <footer>{foot}</footer> : null}</div></div>, document.querySelector('.pt-app') ?? document.body);
}
