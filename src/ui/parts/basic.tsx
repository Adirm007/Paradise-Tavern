/** Shared controls. Every one carries a stable class so themes can reach it. */
import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type ReactNode, type TextareaHTMLAttributes } from 'react';
import { Icon, type IconName } from './Icon';

export const cx = (...names: (string | false | null | undefined)[]): string => names.filter(Boolean).join(' ');

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { kind?: 'main' | 'line' | 'quiet' | 'danger'; icon?: IconName; small?: boolean; wide?: boolean; tip?: string };
export function Button({ kind = 'line', icon, small, wide, tip, className, children, ...rest }: ButtonProps) {
  return <button type="button" className={cx('pt-btn', small && 'is-small', wide && 'is-wide', !children && 'is-icon', className)} data-kind={kind} title={tip} aria-label={!children ? tip : undefined} {...rest}><span className="pt-btn-face">{icon ? <Icon name={icon} size={small ? 16 : 18} /> : null}{children ? <span className="pt-btn-text">{children}</span> : null}</span></button>;
}
/** A bare icon with a name for people who cannot see it. */
export const Tap = ({ icon, tip, on, size = 18, className, ...rest }: { icon: IconName; tip: string; on?: boolean; size?: number } & ButtonHTMLAttributes<HTMLButtonElement>) => <button type="button" className={cx('pt-tap', on && 'is-on', className)} title={tip} aria-label={tip} aria-pressed={on} {...rest}><Icon name={icon} size={size} /></button>;

export const Panel = ({ children, className, plain, style, ...rest }: { children: ReactNode; className?: string; plain?: boolean; style?: CSSProperties } & Record<`data-${string}`, string | undefined>) => <div className={cx('pt-panel', plain && 'is-plain', className)} style={style} {...rest}>{children}</div>;
export const Rule = ({ children }: { children?: ReactNode }) => <div className="pt-rule" role="separator">{children ? <span>{children}</span> : <i />}</div>;
export const Chip = ({ children, tone, icon, onClick, tip }: { children: ReactNode; tone?: 'accent' | 'good' | 'bad' | 'warn' | 'dim'; icon?: IconName; onClick?: () => void; tip?: string }) => { const body = <>{icon ? <Icon name={icon} size={13} /> : null}<span>{children}</span></>; return onClick ? <button type="button" className="pt-chip" data-tone={tone} onClick={onClick} title={tip}>{body}</button> : <span className="pt-chip" data-tone={tone} title={tip}>{body}</span>; };
export const Head = ({ title, line, children }: { title: string; line?: ReactNode; children?: ReactNode }) => <header className="pt-head"><div><h2>{title}</h2>{line ? <p>{line}</p> : null}</div>{children ? <div className="pt-head-side">{children}</div> : null}</header>;
/** `plate`: it stands on the open scenery, so it brings its own ground to be read on. */
export const Empty = ({ icon, title, plate, children }: { icon: IconName; title: string; plate?: boolean; children?: ReactNode }) => <div className={cx('pt-empty', plate && 'pt-panel')}><Icon name={icon} size={34} /><b>{title}</b>{children ? <div>{children}</div> : null}</div>;

export function Tabs<T extends string>({ items, value, onChange, label }: { items: { id: T; label: string; icon?: IconName; badge?: number | string }[]; value: T; onChange: (id: T) => void; label: string }) {
  return <div className="pt-segment" role="tablist" aria-label={label}>{items.map((item) => <button type="button" role="tab" key={item.id} aria-selected={value === item.id} className={cx(value === item.id && 'is-on')} onClick={() => onChange(item.id)}>{item.icon ? <Icon name={item.icon} size={15} /> : null}<span>{item.label}</span>{item.badge ? <em>{item.badge}</em> : null}</button>)}</div>;
}
/** `name`: what it switches, where the words beside it only say how it stands. */
export const Switch = ({ on, onChange, label, line, name }: { on: boolean; onChange: (on: boolean) => void; label: ReactNode; line?: ReactNode; name?: string }) => <label className={cx('pt-switch', on && 'is-on')}><input type="checkbox" checked={on} aria-label={name} onChange={(event) => onChange(event.target.checked)} /><i /><span><b>{label}</b>{line ? <small>{line}</small> : null}</span></label>;

export function Field({ label, value, onChange, hint, placeholder, onEnter, type = 'text', autoFocus }: { label?: string; value: string; onChange: (value: string) => void; hint?: string; placeholder?: string; onEnter?: () => void; type?: string; autoFocus?: boolean }) {
  const id = useId();
  return <div className="pt-field">{label ? <label htmlFor={id}>{label}</label> : null}<input id={id} type={type} value={value} placeholder={placeholder} autoFocus={autoFocus} onChange={(event) => onChange(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) onEnter?.(); }} />{hint ? <small>{hint}</small> : null}</div>;
}
/** Grows with what is written in it. */
export function Area({ label, value, onChange, hint, rows = 3, max = 420, areaRef, ...rest }: { label?: string; value: string; onChange: (value: string) => void; hint?: string; rows?: number; max?: number; areaRef?: React.RefObject<HTMLTextAreaElement | null> } & Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange' | 'rows'>) {
  const id = useId();
  const own = useRef<HTMLTextAreaElement>(null);
  const ref = areaRef ?? own;
  useEffect(() => { const box = ref.current; if (!box) return; box.style.height = 'auto'; box.style.height = `${Math.min(max, box.scrollHeight + 2)}px`; }, [value, max, ref]);
  return <div className="pt-field">{label ? <label htmlFor={id}>{label}</label> : null}<textarea id={id} ref={ref} rows={rows} value={value} onChange={(event) => onChange(event.target.value)} {...rest} />{hint ? <small>{hint}</small> : null}</div>;
}
export function Slide({ label, value, min, max, step, unit = '', onChange }: { label: string; value: number; min: number; max: number; step: number; unit?: string; onChange: (value: number) => void }) {
  return <label className="pt-slide"><span>{label}</span><input type="range" min={min} max={max} step={step} value={value} style={{ '--at': `${((value - min) / (max - min)) * 100}%` } as CSSProperties} onChange={(event) => onChange(Number(event.target.value))} /><output>{Math.round(value * 100) / 100}{unit}</output></label>;
}
export const Pick = ({ label, value, options, onChange }: { label?: string; value: string; options: { value: string; label: string }[]; onChange: (value: string) => void }) => <label className="pt-field pt-pick">{label ? <span>{label}</span> : null}<select value={value} onChange={(event) => onChange(event.target.value)}>{options.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>;

/** Only what a person runs out of turns red when it is low; a day count or a price does not. */
const VITAL = /体力|体能|生命|气血|血量|耐久|耐力|理智|精神|精力|魔力|法力|灵力|能量|电量|燃料|氧气|饱食|饱腹|水分|护盾|弹药|(?:^|[^a-z])(?:hp|mp|sp|san|health|mana|stamina|energy|fuel|sanity|hunger|shield|ammo)(?:$|[^a-z])/i;
export function Gauge({ label, value, max, min = 0, tone, note }: { label: string; value: number; max: number; min?: number; tone?: string; note?: string }) {
  const at = Math.max(0, Math.min(1, (value - min) / Math.max(1e-9, max - min)));
  return <div className="pt-gauge" title={note} style={{ '--at': at, ...(tone ? { '--tone': tone } : {}) } as CSSProperties} data-low={at < 0.25 && VITAL.test(label) ? 'true' : undefined}><span>{label}</span><b>{value}<i>/{max}</i></b><div role="meter" aria-label={label} aria-valuenow={value} aria-valuemin={min} aria-valuemax={max}><u /></div></div>;
}
/** A row of plaques that explain what a room does before anything is in it. */
export const Placards = ({ items, ordered }: { items: { icon: IconName; title: string; text: string }[]; ordered?: boolean }) => <ol className={cx('pt-placards', ordered && 'is-ordered')}>{items.map((item, index) => <li key={item.title}><i>{ordered ? <b>{index + 1}</b> : null}<Icon name={item.icon} size={24} /></i><b>{item.title}</b><p>{item.text}</p></li>)}</ol>;
/** The card's seal: one or two characters on the theme's medallion. */
export const Emblem = ({ text, size = 44 }: { text: string; size?: number }) => <span className="pt-emblem" style={{ '--s': `${size}px` } as CSSProperties} aria-hidden="true"><b data-long={[...text].length > 1 ? 'true' : undefined}>{text}</b></span>;

export function FileButton({ accept, multiple, folder, onFiles, children, ...rest }: Omit<ButtonProps, 'onClick'> & { accept?: string; multiple?: boolean; /** Picks a folder with all that is in it. */ folder?: boolean; onFiles: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (input.current) input.current.webkitdirectory = Boolean(folder); }, [folder]);
  return <><Button {...rest} onClick={() => input.current?.click()}>{children}</Button><input ref={input} type="file" hidden accept={accept} multiple={multiple} onChange={(event) => { const files = [...event.target.files ?? []]; event.target.value = ''; if (files.length) onFiles(files); }} /></>;
}
/** Accepts files dropped anywhere inside it. `onData` is for whoever wants folders too, or more than their files. */
export function Drop({ onFiles, onData, children, className, hint }: { onFiles?: (files: File[]) => void; onData?: (data: DataTransfer) => void; children: ReactNode; className?: string; hint: string }) {
  const [over, setOver] = useState(false);
  return <div className={cx('pt-drop', over && 'is-over', className)} onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); setOver(true); } }} onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false); }} onDrop={(event) => { setOver(false); const files = [...event.dataTransfer.files]; if (files.length) { event.preventDefault(); onData?.(event.dataTransfer); onFiles?.(files); } }}>{children}{over ? <div className="pt-drop-veil"><Icon name="load" size={40} /><b>{hint}</b></div> : null}</div>;
}
/** The width it was last laid out at. A panel put out of sight for a moment measures zero; what is open in it must stay open. */
export function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => { const box = ref.current; if (!box) return undefined; const measure = () => { if (box.clientWidth) setWidth(box.clientWidth); }; const watch = new ResizeObserver(measure); watch.observe(box); measure(); return () => watch.disconnect(); }, []);
  return [ref, width];
}
/** The time, once a second, for as long as somebody is waiting. */
export function useNow(on: boolean): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { if (!on) return undefined; setNow(Date.now()); const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, [on]);
  return now;
}
export function useAsync<T>(make: () => Promise<T>, deps: unknown[]): { value: T | null; problem: string; busy: boolean; again: () => void } {
  const [state, setState] = useState<{ value: T | null; problem: string; busy: boolean }>({ value: null, problem: '', busy: true });
  const [round, setRound] = useState(0);
  useEffect(() => { let live = true; setState((old) => ({ ...old, busy: true, problem: '' })); make().then((value) => { if (live) setState({ value, problem: '', busy: false }); }, (error: Error) => { if (live) setState({ value: null, problem: error.message, busy: false }); }); return () => { live = false; }; }, [...deps, round]);
  return { ...state, again: () => setRound((value) => value + 1) };
}
