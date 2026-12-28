/** Running text with the few marks writers use, and the pieces that stand between paragraphs. */
import { Fragment, useState, type ReactNode } from 'react';
import type { Block, Change, CheckRecord, Gift, Gloss, TurnView } from '../../shared/api';
import { Chip, cx, useAsync } from '../parts/basic';
import { GiftView, Portrait, useProp, type Prop } from '../parts/art';
import { Icon } from '../parts/Icon';
import { desk, useDesk } from '../store/desk';
import { clip, plain } from '../store/text';
import { BARE, dressed, giftNamed, isPicture, isSound, propOf, type StageSet } from './script';

const MARKS = /(\*\*[^*\n]+\*\*|\*[^*\n]+\*|~~[^~\n]+~~|“[^”\n]*”|「[^」\n]*」|『[^』\n]*』|《[^》\n]{1,40}》|`[^`\n]+`|https?:\/\/[^\s<>"'，。）」』]+)/g;
export function Rich({ text }: { text: string }): ReactNode {
  return text.split(MARKS).map((part, index) => {
    if (index % 2 === 0) return part ? <Fragment key={index}>{part}</Fragment> : null;
    if (part.startsWith('**')) return <strong key={index}>{part.slice(2, -2)}</strong>;
    if (part.startsWith('*')) return <em key={index}>{part.slice(1, -1)}</em>;
    if (part.startsWith('~~')) return <s key={index}>{part.slice(2, -2)}</s>;
    if (part.startsWith('`')) return <code key={index}>{part.slice(1, -1)}</code>;
    if (part.startsWith('http')) return <a key={index} href={part} onClick={(event) => { event.preventDefault(); void desk.openLink(part); }}>{part}</a>;
    if (part.startsWith('《')) return <cite key={index}>{part}</cite>;
    return <span className="pt-quote" key={index}>{part[0]}<Rich text={part.slice(1, -1)} />{part.at(-1)}</span>;
  });
}

/** A direction nothing can be shown or played for stays readable as what it says. */
const Cue = ({ block, note }: { block: Block; note?: string }) => <p className="pt-cue"><Icon name={block.role === 'music' || block.role === 'sound' || isSound(block.kind) ? 'sound' : 'image'} size={14} />{block.text.split(/[|｜]/).join(' · ')}{note ? <small>{note}</small> : null}</p>;
/** A backdrop heads the passage, a picture opens in full, a sticker stays small, music and voices wait to be played. An expression shows on the speaker's own portrait. */
function Direction({ block }: { block: Block }) {
  const sounds = block.role === 'music' || block.role === 'sound' || isSound(block.kind);
  const { url, lost } = useProp(block.role === 'figure' ? undefined : propOf(block), { sound: sounds });
  const [torn, setTorn] = useState('');
  if (block.role === 'figure') return null;
  if (lost || (url && torn === url)) return <Cue block={block} note={/^https?:/i.test(block.src!) ? '原卡的素材站没有给出这一张' : '这一张没有打开'} />;
  if (!url) return null;
  if (block.role === 'sticker') return <figure className="pt-sticker"><img src={url} alt={block.text} loading="lazy" draggable={false} onError={() => setTorn(url)} /></figure>;
  if (sounds) return <figure className="pt-track" data-role={block.role}><Icon name="sound" size={16} /><figcaption>{block.text.split(/[|｜]/).join(' · ')}</figcaption><audio src={url} controls preload="none" loop={block.role === 'music'} /></figure>;
  return <figure className={block.role === 'backdrop' ? 'pt-setting' : 'pt-picture'}>{block.film ? <video src={url} muted loop playsInline autoPlay onError={() => setTorn(url)} /> : <img src={url} alt={block.text} loading="lazy" onError={() => setTorn(url)} onClick={() => desk.set({ lens: { url, title: block.text || '图片' } })} />}{block.role === 'backdrop' && block.text ? <figcaption>{block.text.split(/[|｜]/)[0]}</figcaption> : null}</figure>;
}
function Media({ block, gifts }: { block: Block; gifts: Gift[] }) {
  const gift = giftNamed(gifts, block.text);
  if (gift) return <GiftView gift={gift} />;
  if (block.src && (block.role || isPicture(block.kind) || isSound(block.kind))) return <Direction block={block} />;
  return block.kind === 'gift' || !block.text ? null : <Cue block={block} />;
}

/** The same line in the other language: small, and on the side it was written on. */
const Other = ({ gloss }: { gloss: Gloss }) => <small className={cx('pt-gloss', gloss.under && 'is-under')} lang={gloss.lang}><Rich text={gloss.text} /></small>;
export const Twin = ({ gloss, children }: { gloss: Gloss | undefined; children: ReactNode }) => (gloss ? <>{gloss.under ? null : <Other gloss={gloss} />}<span className="pt-said">{children}</span>{gloss.under ? <Other gloss={gloss} /> : null}</> : <>{children}</>);

/** What stands inside a block with a name of its own. */
export const Inside = ({ text, parts }: { text: string; parts?: Block[] }) => (parts ? <>{parts.filter((part) => part.t !== 'media').flatMap((part, index) => part.text.split(/\n{2,}/).map((line, at) => <p key={`${index}.${at}`}>{part.who && !at ? <b className="pt-by">{part.who}</b> : null}<Twin gloss={at ? undefined : part.gloss}><Rich text={line} /></Twin></p>))}</> : <>{text.split(/\n+/).map((line, at) => <p key={at}><Rich text={line} /></p>)}</>);

export function Say({ who, mood, text, gloss, inner, user, edge, face }: { who?: string; mood?: string; text: string; gloss?: Gloss; inner?: boolean; user?: boolean; edge?: boolean; face?: Prop }) {
  return <div className={cx(inner ? 'pt-think' : 'pt-say', user && 'is-user', edge && 'is-run', !who && 'is-plain')} data-who={who}>{who ? <Portrait name={who} {...(face ? { face } : {})} /> : null}<div>{who && !edge ? <p className="pt-plate name_text"><b>{who}</b>{mood ? <i>{mood}</i> : null}</p> : null}<p className={cx('pt-line', gloss && 'is-twin')}><Twin gloss={gloss}><Rich text={text} /></Twin></p></div></div>;
}

export function Blocks({ turn, from = BARE }: { turn: TurnView; from?: StageSet }) {
  const now = useDesk((state) => state.story?.user ?? '');
  const user = turn.by?.name ?? now;
  let before = '';
  let led = false;
  let set = from;
  return <>{turn.blocks.map((block, index) => {
    set = dressed(set, block, turn, user);
    const face = block.who ? set.faces[block.who] : undefined;
    const speaker = block.t === 'say' || block.t === 'think' ? `${block.t}${block.who ?? ''}${face?.src ?? ''}` : '';
    const edge = Boolean(speaker && block.who && speaker === before);
    if (block.t !== 'media' || (block.role !== 'figure' && block.role !== 'sound')) before = speaker;
    if (block.t === 'say' || block.t === 'think') return <Say key={index} {...(block.who ? { who: block.who } : {})} {...(block.mood ? { mood: block.mood } : {})} text={block.text} {...(block.gloss ? { gloss: block.gloss } : {})} inner={block.t === 'think'} user={block.who === user} edge={edge} {...(face ? { face } : {})} />;
    if (block.t === 'scene') return <p key={index} className="pt-place"><span>{block.text}</span></p>;
    if (block.t === 'effect') return <aside key={index} className="pt-effect" data-kind={block.kind}><header><b>{block.kind}</b>{block.mood && block.mood !== block.text ? <span>{block.mood}</span> : null}</header><div><Inside text={block.text} {...(block.parts ? { parts: block.parts } : {})} /></div></aside>;
    if (block.t === 'media') return <Media key={index} block={block} gifts={turn.files} />;
    if (block.t === 'choice') return null;
    const first = !led; led = true;
    return <div key={index} className={cx('pt-narr', first && 'is-first', block.gloss && 'is-twin')}>{block.text.split(/\n{2,}/).map((line, at) => <p key={at}><Rich text={line} /></p>)}{block.gloss ? <Other gloss={block.gloss} /> : null}</div>;
  })}</>;
}

const tail = (path: string[]) => path.filter((part) => !/^\$/.test(part)).slice(-2).join(' · ');
function delta({ before, after }: Change): { text: string; tone?: 'good' | 'bad' } {
  if (typeof before === 'number' && typeof after === 'number') { const by = Math.round((after - before) * 1000) / 1000; return { text: `${before} → ${after}`, ...(by ? { tone: by > 0 ? 'good' : 'bad' } : {}) }; }
  if (before === null || before === undefined) return { text: after && typeof after === 'object' ? '新增' : `＋ ${clip(plain(after), 26)}`, tone: 'good' };
  if (after === null || after === undefined) return { text: '移除', tone: 'bad' };
  if (typeof after === 'object') return { text: Array.isArray(after) && Array.isArray(before) ? `${before.length} 项 → ${after.length} 项` : '已更新' };
  return { text: `${clip(plain(before), 14)} → ${clip(plain(after), 22)}` };
}
export function Changes({ changes }: { changes: Change[] }) {
  const shown = changes.filter((item) => item.path[0] !== '$vars');
  if (!shown.length) return null;
  const chip = (item: Change, index: number) => { const { text, tone } = delta(item); return <span className="pt-change" key={index} data-tone={tone} title={[item.path.join('.'), item.why].filter(Boolean).join('：')}><i>{tail(item.path)}</i><b>{text}</b></span>; };
  return <div className="pt-changes">{shown.slice(0, 8).map(chip)}{shown.length > 8 ? <details><summary>还有 {shown.length - 8} 处变化</summary>{shown.slice(8).map(chip)}</details> : null}</div>;
}
export const Checks = ({ checks }: { checks: CheckRecord[] }) => (checks.length ? <div className="pt-checks">{checks.map((item, index) => <div key={index} className="pt-ticket" data-ok={item.ok === undefined ? undefined : String(item.ok)}><Icon name="dice" size={20} /><span><b>{item.title}</b><small>{item.detail}</small></span><em>{item.result}</em></div>)}</div> : null);

export function Afterword({ turn }: { turn: TurnView }) {
  const placed = new Set(turn.blocks.filter((block) => block.t === 'media').map((block) => giftNamed(turn.files, block.text)?.id));
  const loose = turn.files.filter((item) => item.giver && !placed.has(item.id));
  return <>{loose.length ? <div className="pt-gifts">{loose.map((gift) => <GiftView key={gift.id} gift={gift} />)}</div> : null}<Checks checks={turn.checks} /><Changes changes={turn.changes} />{turn.notices.length ? <div className="pt-notices">{turn.notices.map((item, index) => <Chip key={index} tone="warn" icon="spark">{item}</Chip>)}</div> : null}{turn.rejected.length ? <details className="pt-refused"><summary>守卫拦下 {turn.rejected.length} 处不合规的改动</summary>{turn.rejected.map((item, index) => <p key={index}><code>{item.op}</code>{item.reason}</p>)}</details> : null}{turn.asides.length ? <details className="pt-asides"><summary>附文 {turn.asides.length} 段</summary>{turn.asides.map((item, index) => <section key={index}><b>{item.name}</b><p>{item.text}</p></section>)}</details> : null}</>;
}
/** The picture behind a gift or an address, ready to use as a background. */
export function usePicture(prop: Prop | undefined, gift: Gift | undefined, sound = false): { url: string; lost: boolean } { const given = useAsync(async () => (gift ? desk.gift(gift) : ''), [gift?.id]).value; const own = useProp(gift ? undefined : prop, { sound }); return gift ? { url: given ?? '', lost: false } : own; }
