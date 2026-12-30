import { createContext, useContext, useState, type ReactNode } from 'react';
import type { Gift } from '../../shared/api';
import type { Json } from '../../shared/logic';
import { GiftView, useArt, useProp } from '../../ui/parts/art';
import { useAsync } from '../../ui/parts/basic';
import { Icon, type IconName } from '../../ui/parts/Icon';
import { desk } from '../../ui/store/desk';
import type { Snapshot, status } from './panel';
import { Avatar } from './avatar';
import { Solo } from './music';
import { ME, gist, isPodcast, type Line, type ListenSession, type Part } from './world';

export type ChatRoom = Snapshot['rooms'][number];
export type ListeningInfo = ReturnType<typeof status>['listening'][number];
export interface Screen {
  data: Snapshot; user: string; name(who: string): string; open(who: string): void; profile(who: string): void;
  sheet(node: ReactNode): void; close(): void; go(tab: string): void; typing: string; holding: boolean;
  listening: ListeningInfo[];
}
export const Context = createContext<Screen>(null!);
export const usePhone = () => useContext(Context);
export const call = <T,>(op: string, input: unknown = null) => desk.mod<T>('chat', op, input as Json);
export const error = (e: Error) => desk.toast('error', e.message);
export async function act<T = null>(op: string, input: unknown, after?: (value: T) => void) {
  try { const result = await call<T>(op, input); await desk.sync(); after?.(result); return true; }
  catch (e) { error(e as Error); return false; }
}
export function Tool({ icon, title, tap }: { icon: IconName; title: string; tap(): void }) {
  return <button type="button" className="pt-chat-tool" aria-label={title} title={title} onClick={tap}><Icon name={icon} size={21}/></button>;
}
export function Sheet({ title, children }: { title: string; children: ReactNode }) {
  const { close } = usePhone();
  return <section role="dialog" aria-label={title} className="pt-chat-sheet"><header><b>{title}</b><Tool title="关闭" icon="close" tap={close}/></header>{children}</section>;
}
export function Row({ icon, label, tap, tip }: { icon: IconName; label: string; tap(): void; tip?: string }) {
  return <button type="button" className="pt-chat-row" onClick={tap}><Icon name={icon}/><span>{label}</span><small>{tip}</small><Icon name="right" size={15}/></button>;
}
export function Face({ who, size = 42 }: { who: string; size?: number }) {
  const { user } = usePhone();
  return <Avatar name={who === ME ? user : who} size={size}/>;
}
export function Badge({ value }: { value: number }) {
  return value > 0 ? <i className="pt-chat-count">{value}</i> : null;
}
export function Group({ room }: { room: ChatRoom }) {
  return <span className="pt-chat-group">{room.members.slice(0, 4).map((n) => <Face who={n} size={20} key={n}/>)}</span>;
}
export function Pick({ names, selected, set }: { names: string[]; selected: string[]; set(next: string[]): void }) {
  const { name } = usePhone();
  return <div className="pt-chat-pick">{names.map((n) => <label key={n}><input type="checkbox" checked={selected.includes(n)} onChange={(e) => set(e.target.checked ? [...selected, n] : selected.filter((v) => v !== n))}/><Face who={n} size={32}/>{name(n)}</label>)}</div>;
}
export function ArtImage({ text, src, who, sticker }: { text: string; src?: string; who?: string; sticker?: boolean }) {
  const named = useArt(src ? '' : text, sticker ? 'sticker' : 'picture', who);
  const explicit = useProp(src ? { src } : undefined, { small: true });
  const url = explicit.url || named;
  const [bad, setBad] = useState('');
  return url && bad !== url ? <img loading="lazy" className={sticker ? 'pt-chat-sticker' : 'pt-chat-picture'} src={url} alt={text} onError={() => { setBad(url); desk.art.lose(url); }}/> : <span>{sticker ? `[${text}]` : text}</span>;
}
export function FilePart({ id }: { id: number }) {
  const { value, problem } = useAsync(() => call<Gift>('file', id), [id]);
  return value ? <GiftView gift={value}/> : <small>{problem || '读取附件…'}</small>;
}
export function Content({ part, line, who, listen }: { part: Part; line?: Line; who?: string; listen?: ListenSession | null }) {
  const { profile } = usePhone();
  const [more, setMore] = useState(false);
  if (part.t === 'text') return <>{part.text.split(/(https?:\/\/[^\s，。！？]+)/).map((piece, i) => /^https?:\/\//.test(piece) ? <button className="pt-chat-url" key={i} onClick={() => void desk.openLink(piece)}>{piece}</button> : piece)}</>;
  if (part.t === 'link' && part.url) return <button className="pt-chat-link" onClick={() => void desk.openLink(part.url)}><Icon name="link"/><b>{part.text || new URL(part.url).hostname}</b><small>{new URL(part.url).hostname}</small></button>;
  if (part.t === 'person') return <button className="pt-chat-row" onClick={() => profile(part.text)}><Face who={part.text}/>{part.text} · 名片</button>;
  if (part.t === 'sticker') return <ArtImage text={part.text} src={part.src} who={who} sticker/>;
  if (part.t === 'picture' && !part.file) return <button onClick={(event) => { const img = event.currentTarget.querySelector('img'); if (img) desk.set({ lens: { title: part.text, url: img.src } }); }}><ArtImage text={part.text} who={who} src={/^https?:\/\//.test(part.text) ? part.text : undefined}/></button>;
  if (part.t === 'song') return <Solo song={part}/>;
  if (part.t === 'listen') {
    const active = listen && line && listen.id === line.id ? listen : null;
    const stateText = active ? ({ invited: '等待对方同意…', active: '正在一起听', declined: '已婉拒', ended: '已结束' })[active.state] : '一起听邀请';
    return <div className="pt-chat-invite">
      <Icon name={isPodcast(part) ? 'sound' : 'music'} size={20}/>
      <span><b>一起听邀请 · {part.text}</b><small>{[part.by, stateText].filter(Boolean).join(' · ')}</small></span>
    </div>;
  }
  if (part.t === 'call') return <button className="pt-chat-voice" onClick={() => setMore(!more)}><Icon name="call"/>{gist(part)} {part.end === 'missed' ? '未接听' : part.end === 'declined' ? '已拒绝' : part.secs + ' 秒'}{more && <span>{part.text}</span>}</button>;
  if (part.t === 'place') return <span><Icon name="city" size={15}/> {part.text}</span>;
  if ('file' in part && part.file) return <FilePart id={part.file}/>;
  if (part.t === 'voice') return <button className="pt-chat-voice" title="展开语音文字" onClick={() => setMore(!more)}><Icon name="sound"/><svg width={Math.min(135, 36 + part.secs * 3)} height="20" aria-hidden="true">{Array.from({ length: 35 }, (_, i) => <path key={i} d={`M ${i * 4} ${10 - (i * 7 % 9)} v ${1 + 2 * (i * 7 % 9)}`} stroke="currentColor" strokeWidth="2"/>)}</svg>{part.secs}″{more && <span>{part.text}</span>}</button>;
  if (part.t === 'poll') return <div className="pt-chat-poll"><b>{part.text}</b>{part.options.map((s, i) => <button key={s} disabled={!line} onClick={() => void act('vote', { id: line?.id, picks: [i] })}>{line?.votes[ME]?.includes(i) ? '✓ ' : ''}{s} · {Object.values(line?.votes ?? {}).filter((v) => v.includes(i)).length}</button>)}</div>;
  if (part.t === 'bundle' || part.t === 'article') return <details><summary>{gist(part)}</summary>{part.t === 'article' ? part.body : part.lines.map((l, i) => <p key={i}>{l.who}　{l.text}</p>)}</details>;
  return <>{gist(part)}</>;
}
export async function upload(file: File): Promise<Part> {
  const gift = await desk.give(file, file.name, 'chat');
  return { t: gift.kind === 'image' ? 'picture' : 'file', text: gift.name, file: gift.id };
}
export function Action({ children, tap, disabled = false }: { children: ReactNode; tap(): void; disabled?: boolean }) {
  return <button className="pt-chat-action" type="button" disabled={disabled} onClick={tap}>{children}</button>;
}
