/** Pictures of cards and people: covers as bound books, portraits as framed medallions. */
import { useEffect, useSyncExternalStore, type CSSProperties } from 'react';
import type { ArtAsk, ArtUse, Gift } from '../../shared/api';
import { emblemFrom } from '../store/card';
import type { Opening } from '../store/art';
import { desk, kitKey, storyKitKey, useDesk } from '../store/desk';
import { hueOf, sizeOf } from '../store/text';
import { cx, useAsync } from './basic';
import { Icon, type IconName } from './Icon';

export interface CardRef { id: string; version: string; title: string; avatar: string | null }
export function useCard(card: CardRef | null | undefined) {
  const key = card ? kitKey(card.id, card.version) : '';
  const cover = useDesk((state) => state.covers[key]);
  const story = useDesk((state) => state.story?.card === card ? state.story : null);
  const binding = story ? storyKitKey(story) : key;
  const kit = useDesk((state) => state.kits[binding]);
  useEffect(() => { if (!card) return; void desk.cover(card.id, card.version, card.avatar); void desk.kit(card.id, card.version, story ?? undefined); }, [binding, card?.avatar]);
  return { cover: cover ?? null, look: kit?.look ?? null, fields: kit?.fields ?? [], accent: kit?.look?.accent || cover?.palette?.accent || '' };
}

/** A card as a bound book. Without art of its own it gets a drawn binding with its seal and title. */
export function Tome({ card, onClick, label, size = 'm' }: { card: CardRef; onClick?: () => void; label?: string; size?: 's' | 'm' | 'l' }) {
  const { cover, look, accent } = useCard(card);
  const style = { ...(accent ? { '--tome': accent } : { '--tome': `oklch(.62 .11 ${hueOf(card.title)})` }), ...(cover ? { '--art': `url("${cover.url}")` } : {}) } as CSSProperties;
  const body = <><span className="pt-tome-pages" /><span className={cx('pt-tome-face', !cover && 'is-drawn')}>{cover ? <img src={cover.url} alt="" draggable={false} /> : <><b className="pt-tome-seal">{look?.emblem || emblemFrom(card.title)}</b><span className="pt-tome-name">{card.title}</span></>}<i className="pt-tome-gild" /><i className="pt-tome-shine" /></span><span className="pt-tome-spine" /></>;
  return onClick ? <button type="button" className="pt-tome" data-size={size} style={style} onClick={onClick} aria-label={label ?? card.title}>{body}</button> : <span className="pt-tome" data-size={size} style={style}>{body}</span>;
}

/** Something the card shows or plays: the likeliest address, others to try after it, and what was asked for when all of them are guesses. */
export interface Prop { src: string; name: string; film?: boolean; more?: string[]; ask?: ArtAsk }
/** An address the page can show for it, and whether every one of them turned out empty. */
export function useProp(prop: Omit<Prop, 'name'> | undefined, how: Opening = {}): { url: string; lost: boolean } {
  const { src = '', more, ask } = prop ?? {};
  const { value, problem } = useAsync(async () => {
    // One address of a site needs no trying out: the page asks for it when it comes into view.
    if (!src || (/^(?:https?|data|blob):/i.test(src) && !more && !ask)) return src;
    const { url, src: hit } = await desk.art.first([src, ...(more ?? [])], how);
    if (ask || (hit && hit !== src)) desk.art.tell(hit, ask, how.of);
    if (!url) throw new Error('没有一个地址打得开');
    return url;
  }, [src, more?.join(' ')]);
  const dead = useSyncExternalStore(desk.art.subscribe, () => Boolean(value) && desk.art.lost.has(value!));
  return { url: dead ? '' : value ?? '', lost: dead || Boolean(problem) };
}
/** A picture or a sound the card has under a name: empty until it is there, and when there is none. */
export function useArt(name: string, use: ArtUse, who = ''): string {
  const story = useDesk((state) => state.story?.id ?? '');
  const ask: ArtAsk = { name, use, ...(who ? { who } : {}) };
  useEffect(() => { if (name) desk.art.want(ask); }, [story, name, use, who]);
  return useSyncExternalStore(desk.art.subscribe, () => (name ? desk.art.peek(ask) : ''));
}
/** Someone's face: a picture the player chose, the card's own for this line, the one it has for them, its cover for the lead, or a monogram in a steady colour. */
export function usePortrait(name: string, face?: Prop): string {
  const own = useDesk(() => (name ? desk.portraitUrl(name) : ''));
  const { url: given } = useProp(face);
  const kept = useArt(name, 'face');
  const lead = useDesk((state) => { const { story } = state; if (!story?.card || !name) return ''; const { char, card } = story; return name === char || (char.length > 1 && name.length > 1 && (char.includes(name) || name.includes(char))) ? state.covers[kitKey(card.id, card.version)]?.url ?? '' : ''; });
  const lost = useSyncExternalStore(desk.art.subscribe, () => desk.art.lost);
  return [own, given, kept, lead].find((url) => url && !lost.has(url)) ?? '';
}
export function Portrait({ name, size, className, onClick, face }: { name: string; size?: number; className?: string; onClick?: () => void; face?: Prop }) {
  const url = usePortrait(name, face);
  const style = { ...(size ? { '--pt-portrait': `${size}px` } : {}), '--hue': hueOf(name) } as CSSProperties;
  const body = url ? <img src={url} alt="" draggable={false} onError={() => desk.art.lose(url)} /> : <b>{[...name.replace(/^[「『【（(]/, '')][0] ?? '？'}</b>;
  return onClick ? <button type="button" className={cx('pt-portrait avatar', className)} style={style} onClick={onClick} title={`${name} · 换头像`}>{body}</button> : <span className={cx('pt-portrait avatar', className)} style={style} aria-hidden="true">{body}</span>;
}

const GIFT_ICON: Record<Gift['kind'], IconName> = { image: 'image', audio: 'sound', video: 'film', text: 'packet', file: 'file', link: 'link' };
/** Something handed over, shown as what it is: a picture hangs, a sound plays, a paper opens. */
export function GiftView({ gift, onDrop, small }: { gift: Gift; onDrop?: () => void; small?: boolean }) {
  const story = useDesk((state) => state.story?.id ?? '');
  const seen = gift.kind === 'image' || (!small && (gift.kind === 'audio' || gift.kind === 'video'));
  const { value: url, problem } = useAsync(async () => (seen ? desk.gift(gift) : ''), [story, gift.id, seen]);
  const open = () => desk.show(gift);
  return <figure className={cx('pt-gift', small && 'is-small')} data-kind={gift.kind} data-from={gift.giver || 'player'}>
    {gift.kind === 'image' && url ? <button type="button" className="pt-gift-art" onClick={open} aria-label={`查看 ${gift.name}`}><img src={url} alt={gift.note || gift.name} /></button> : null}
    {gift.kind === 'audio' && url && !small ? <audio controls preload="metadata" src={url} /> : null}
    {gift.kind === 'video' && url && !small ? <video controls preload="metadata" src={url} /> : null}
    <figcaption><button type="button" onClick={open} title={gift.note || gift.name}><Icon name={GIFT_ICON[gift.kind]} size={16} /><span><b>{gift.kind === 'link' && gift.name === gift.url ? gift.url.replace(/^https?:\/\//, '') : gift.name}</b>{small ? null : <small>{[gift.giver ? `${gift.giver} 给的` : '你递出的', gift.kind === 'link' ? '链接' : sizeOf(gift.size), problem ? '暂时打不开' : gift.note].filter(Boolean).join(' · ')}</small>}</span></button>{onDrop ? <button type="button" className="pt-tap" onClick={onDrop} title="拿回来" aria-label={`拿回 ${gift.name}`}><Icon name="close" size={13} /></button> : null}</figcaption>
  </figure>;
}
