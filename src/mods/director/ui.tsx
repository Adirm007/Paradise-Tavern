/** The director in the panel: a drawer where a volume is opened, watched and put away, its choices on the plugin page, and a word to the player when something has come of it. */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Json } from '../../shared/api';
import type { ModSettings, StoryModView } from '../../shared/mods';
import { AideLine } from '../../ui/parts/Aide';
import { Area, Button, Chip, Empty, FileButton, Pick, Switch, Tabs, useAsync } from '../../ui/parts/basic';
import { Icon } from '../../ui/parts/Icon';
import { Cover, useUnveiled, Veil } from '../../ui/parts/Veil';
import { modelsOf } from '../../ui/parts/Writer';
import { Rich } from '../../ui/stage/Prose';
import { desk, useDesk } from '../../ui/store/desk';
import { ago, count, han } from '../../ui/store/text';
import type { DirectorBook, DirectorView, PersonView, RulesView, WorkView } from './view';

const ID = 'director';
const BRIEF = 1200;
const viewIn = (here: StoryModView | undefined): DirectorView | null => (here?.on && here.view ? here.view as unknown as DirectorView : null);
const useView = (): DirectorView | null => useDesk((state) => viewIn(state.story?.mods?.[ID]));
const act = (op: string, input: Record<string, Json> = {}, done?: string): Promise<boolean | null> => desk.run(async () => { await desk.mod(ID, op, input); return true; }, done);
const sure = async (title: string, body: string, yes: string, op: string, done?: string, danger = false): Promise<void> => { if (await desk.confirm({ title, body, yes, danger })) await act(op, {}, done); };
const nameOf = (no: number, title: string): string => `第${han(no)}卷${title ? `《${title}》` : ''}`;
const DRIFT = [['顺轨', 'good'], ['局部绕道', 'accent'], ['结构破局', 'warn']] as const;

/** How many things wait for the player: a director that has stopped, a draft it cannot finish, a volume told to its end, people to let in. */
export const waitingOf = (here: StoryModView): number => { const view = viewIn(here); return view ? Number(view.paused?.by === 'failures') + view.works.filter((item) => item.trouble).length + Number(view.volume?.status === 'landed') + view.asked : 0; };

/** An outline as it is meant to be read: headings, points and plain lines. */
function Reading({ text }: { text: string }) {
  return <div className="pt-outline">{text.split('\n').map((line, index) => {
    const [, marks, title] = /^\s*(#{1,6})\s+(.*)$/.exec(line) ?? [];
    if (marks) return marks.length < 4 ? <h5 key={index}><Rich text={title!} /></h5> : <h6 key={index}><Rich text={title!} /></h6>;
    const [, room, point] = /^(\s*)(?:[-*•]|\d+[.、．])\s+(.*)$/.exec(line) ?? [];
    if (point) return <p key={index} className="is-point" style={{ '--in': Math.min(3, Math.floor(room!.length / 2)) } as React.CSSProperties}><Rich text={point} /></p>;
    return line.trim() ? <p key={index}><Rich text={line} /></p> : null;
  })}</div>;
}
/** A text of the player's own to change. What comes in from outside replaces it only while nothing has been changed here. */
function useDraft(kept: string): { text: string; set: (text: string) => void; changed: boolean } {
  const [text, set] = useState(kept);
  const last = useRef(kept);
  useEffect(() => { if (last.current !== kept) { const before = last.current; last.current = kept; set((now) => (now === before ? kept : now)); } }, [kept]);
  return { text, set, changed: text !== kept };
}

// -- The volume at hand ---------------------------------------------------------------------------

function Slate({ view, mask }: { view: DirectorView; mask: boolean }) {
  const { volume, works, paused } = view;
  const seen = useUnveiled(ID) || !mask;
  if (!volume) return null;
  const [word, tone] = paused ? ['停着', 'warn'] as const : works.some((item) => item.kind === 'rework') ? ['在改后续', 'accent'] as const : volume.status === 'landed' ? ['演完了', 'good'] as const : ['执导中', 'accent'] as const;
  const [drift, colour] = DRIFT[volume.drift];
  return <section className="pt-slate"><header><small>{nameOf(volume.no, '')}</small><Chip tone={tone}>{word}</Chip></header><h4>{volume.title || '还没有卷名'}</h4>
    {volume.phases.length ? <ol className="pt-phases">{volume.phases.map((title, index) => { const at = index + 1; const hidden = !seen && at >= volume.phase; return <li key={at} data-on={at < volume.phase ? 'done' : at === volume.phase ? 'now' : 'todo'} title={hidden ? '还没有揭晓' : title}><i>{at < volume.phase ? <Icon name="check" size={14} /> : at}</i><span>{hidden ? '？' : title || `阶段 ${at}`}</span></li>; })}</ol> : null}
    {volume.progress ? <p>{volume.progress}</p> : null}
    {volume.reason ? <p className="pt-dim"><Chip tone={colour}>{drift}</Chip>{volume.reason}</p> : null}</section>;
}

function Notices({ view, apart }: { view: DirectorView; apart: boolean }) {
  const { volume, paused, works } = view;
  return <>
    {paused?.by === 'failures' ? <div className="pt-notice"><Icon name="warn" size={15} /><p>连着三次没有等到能用的判定，导演先停了下来。最后一次：{paused.why}</p><Button small kind="main" onClick={() => void act('resume', {}, '接着导')}>接着导</Button></div> : null}
    {volume?.status === 'landed' && !paused ? <div className="pt-notice is-good"><Icon name="star" size={15} /><p>这一卷走到了落幕。收卷会留下一份档案和几条钩子给下一卷；还想在这里多待一会儿，就接着往下演。</p><div className="pt-row"><Button small kind="main" onClick={() => void act('finish', {}, '收好了，钩子留给下一卷')}>收卷</Button><Button small onClick={() => void act('go on')}>接着往下演</Button></div></div> : null}
    {volume?.turned && volume.status === 'running' && !works.some((item) => item.kind === 'rework') ? <div className="pt-notice"><Icon name="again" size={15} /><p>后续的大纲重写过一次{volume.note ? `：${volume.note}` : '，照着已经发生的事重新长的。'}</p><Button small onClick={() => void sure('用回重写之前的大纲？', '这一幕之后照原来的大纲走。已经记下的事都留着。', '用回原来的', 'undo', '换回来了')}>撤回</Button></div> : null}
    {volume && !paused && volume.status === 'running' && volume.keeper === 'writer' ? <p className="pt-dim">{apart ? '信使不在岗，这几幕的走向先由主笔兼着判。' : '走向由主笔兼着判，随每一幕一起交。'}</p> : null}
  </>;
}

/** What can be done with a volume while it is being told. */
function Steering({ view }: { view: DirectorView }) {
  const { volume, paused, works } = view;
  const [text, setText] = useState('');
  if (!volume) return null;
  const reworking = works.some((item) => item.kind === 'rework');
  const running = volume.status === 'running' && !paused;
  const say = async (op: string) => { if (await act(op, { text: text.trim() })) setText(''); };
  return <section className="pt-board">{running && !reworking ? <><Area label="跟导演说一句" value={text} onChange={setText} rows={2} placeholder="例如：她已经原谅他了，后面别再写猜忌。" />
      <div className="pt-row"><Button small icon="edit" onClick={() => void say('rework')}>重写后续</Button><Button small icon="eye" onClick={() => void say('check')}>看一眼走向</Button></div></> : null}
    <div className="pt-row">{paused ? paused.by === 'user' ? <Button small kind="main" icon="play" onClick={() => void act('resume', {}, '接着导')}>接着导</Button> : null : <Button small kind="quiet" icon="pause" onClick={() => void act('pause', {}, '停下了，主笔这几幕自己写')}>先停一停</Button>}
      {volume.status === 'running' ? <Button small kind="quiet" icon="book" onClick={() => void sure('现在就收卷？', '这一卷还没有演到落幕。收卷会留下一份档案和钩子，之后也能再接回来。', '收卷', 'finish', '收好了')}>收卷</Button> : null}
      <Button small kind="quiet" icon="trash" onClick={() => void sure('放弃这一卷？', '大纲不再跟着走，正文和记忆都不动。反悔了也能接回来。', '放弃', 'drop', '放下了', true)}>放弃这一卷</Button></div></section>;
}

// -- A plan being written -------------------------------------------------------------------------

function Workshop({ work, mask, no }: { work: WorkView; mask: boolean; no: number }) {
  const [text, setText] = useState('');
  const seen = useUnveiled(ID) || !mask;
  const draft = useAsync(() => (seen && work.slots.length ? desk.mod<Record<string, string>>(ID, 'draft', { id: work.id }) : Promise.resolve(null)), [work.id, seen, JSON.stringify(work.slots)]);
  const plan = work.kind === 'plan';
  const say = async () => { if (text.trim() && await act('say', { text: text.trim() })) setText(''); };
  const chars = work.slots.reduce((sum, slot) => sum + slot.chars, 0);
  return <section className="pt-board"><h4>{plan ? `在编${nameOf(no, '')}` : '在重写后续'}<small>{chars ? `草稿 ${count(chars)} 字` : '还没有落笔'}</small></h4>
    {work.trouble ? <div className="pt-notice"><Icon name="warn" size={15} /><p>同一份草稿反复遇到这些问题。{work.trouble}</p><div className="pt-row"><Button small kind="main" onClick={() => void act('again')}>让它接着改</Button></div></div>
      : <p className="pt-dim">{plan ? '它在通读设定、记忆和最近几幕，写一段存一段，断了也能从断的地方接上。你可以照常往下演。' : `${work.reason ? `${work.reason} ` : ''}已经发生的事都算数，只改后面。`}</p>}
    {work.slots.length ? <><ul className="pt-sheets">{work.slots.map((slot) => <li key={slot.id} data-partial={slot.partial || undefined}><b>{slot.title}</b><small>{[`${count(slot.chars)} 字`, slot.shape, slot.partial ? '写到一半' : ''].filter(Boolean).join(' · ')}</small></li>)}</ul>
      <Veil of={ID} on={mask} line="草稿写着这一卷接下来的事。">{() => <div className="pt-records">{work.slots.map((slot) => <details className="pt-record" key={slot.id}><summary><b>{slot.title}</b></summary><div>{slot.id === 'volume_outline' ? <Reading text={draft.value?.[slot.id] ?? ''} /> : <pre className="pt-lens-text">{draft.value?.[slot.id] ?? '正在取来…'}</pre>}</div></details>)}</div>}</Veil></> : null}
    {work.notes.length ? <ul className="pt-notes">{work.notes.map((note, index) => <li key={index}><p>{note.text}</p><small>{note.told ? '它看到了' : '它下一步会看到'}</small></li>)}</ul> : null}
    <Area label="插一句话" value={text} onChange={setText} rows={2} placeholder={plan ? '例如：别写阴谋，让大家好好过个节。' : '例如：先查清楚那张票根是谁的。'} />
    <div className="pt-row"><Button small kind="main" icon="send" disabled={!text.trim()} onClick={() => void say()}>告诉它</Button>{work.usable ? <Button small onClick={() => void act('use', { id: work.id }, '就用这一份')}>就用现在这份</Button> : null}
      <Button small kind="quiet" icon="trash" onClick={() => void desk.confirm({ title: plan ? '不编这一卷了？' : '不改后续了？', body: '写好的草稿会一起丢掉。', yes: '丢掉', danger: true }).then((yes) => (yes ? act('discard', { id: work.id }) : null))}>{plan ? '不编了' : '不改了'}</Button></div></section>;
}

function Opening({ view }: { view: DirectorView }) {
  const [text, setText] = useState('');
  const { last } = view;
  return <section className="pt-board"><h4>{view.filed ? '开下一卷' : '开一卷'}</h4>
    <p className="pt-dim">导演会先通读设定、记忆和最近几幕，编好这一卷的大纲，之后每一幕给主笔一份简报。你怎么演都行：剧情走到别处去，是它改大纲，不是拉你回来。</p>
    <Area label="想要什么样的一卷" value={text} onChange={setText} rows={3} placeholder="例如：一场不带阴谋的节日，大家都在。也可以不填，交给它。" />
    <div className="pt-row"><Button kind="main" icon="film" onClick={() => void act('open', { text: text.trim() })}>开卷</Button>
      {last ? <Button small icon="again" onClick={() => void act('restore', {}, '接回来了')}>接回{nameOf(last.no, last.title)}</Button> : null}</div></section>;
}

// -- What has been written ------------------------------------------------------------------------

function Papers({ view, book }: { view: DirectorView; book: DirectorBook }) {
  const [tab, setTab] = useState<'brief' | 'outline' | 'facts'>('brief');
  const [editing, setEditing] = useState(false);
  const brief = useDraft(book.brief);
  const outline = useDraft(book.outline);
  const { volume } = view;
  return <><Tabs label="看哪一份" items={[{ id: 'brief', label: '简报' }, { id: 'outline', label: '大纲' }, { id: 'facts', label: '记下的事', badge: book.facts.length }]} value={tab} onChange={setTab} />
    {tab === 'brief' ? <><Area aria-label="下一幕的简报" value={brief.text} onChange={brief.set} rows={6} max={520} placeholder="还没有简报。可以自己写一份，或者点「看一眼走向」让场记写。" hint={`下一幕开写前交给主笔的就是这一份。${brief.text.length} / ${BRIEF} 字`} />{brief.changed ? <div className="pt-row"><Button small kind="main" icon="check" onClick={() => void act('brief', { text: brief.text }, '下一幕就用这一份')}>存下</Button><Button small kind="quiet" onClick={() => brief.set(book.brief)}>改回去</Button></div> : null}</> : null}
    {tab === 'outline' ? <>{volume && volume.phases.length > 1 ? <Pick label="现在演到哪个阶段" value={String(volume.phase)} options={volume.phases.map((title, index) => ({ value: String(index + 1), label: `${index + 1} · ${title || `阶段 ${index + 1}`}` }))} onChange={(phase) => void act('phase', { id: Number(phase) })} /> : null}
      {editing ? <Area aria-label="大纲原文" value={outline.text} onChange={outline.set} rows={14} max={620} spellCheck={false} hint="阶段标题要保留「#### Phase N：阶段名」的写法，进度才认得出来。" /> : <Reading text={book.outline} />}
      <div className="pt-row">{editing ? <><Button small kind="main" icon="check" disabled={!outline.changed} onClick={() => void act('outline', { text: outline.text }, '大纲改好了').then((done) => { if (done) setEditing(false); })}>存下</Button><Button small kind="quiet" onClick={() => { outline.set(book.outline); setEditing(false); }}>不改了</Button></> : <Button small icon="edit" onClick={() => setEditing(true)}>改大纲</Button>}</div></> : null}
    {tab === 'facts' ? <>{book.facts.length ? <ul className="pt-notes">{book.facts.map((fact) => <li key={fact}><p>{fact}</p></li>)}</ul> : <p className="pt-dim">还没有记下什么。剧情里定下来的事会一条条记在这里，后面的大纲和简报都认。</p>}
      {book.patches.length ? <><h5 className="pt-subhead">绕过路的地方</h5><ul className="pt-notes">{book.patches.map((patch, index) => <li key={index}><p>{patch.text}</p><small>第 {patch.turn} 幕 · 阶段 {patch.phase}</small></li>)}</ul></> : null}</> : null}</>;
}

const STATE: Record<PersonView['state'], string> = { asked: '等你点头', in: '在世界书里', out: '歇着', declined: '没有收' };
function People({ people, again }: { people: PersonView[]; again: () => void }) {
  const move = (person: PersonView, state: PersonView['state']) => void act('person', { volume: person.volume, name: person.name, state }).then(again);
  return <div className="pt-records">{people.map((person) => <details className="pt-record" key={`${person.volume}${person.name}`} data-state={person.state}><summary><b>{person.name}</b><small>{person.kind === 'extra' ? '只在这一卷 · ' : ''}{STATE[person.state]}</small></summary><div><p className="pt-dim">{person.body}</p>{person.keys.length ? <div className="pt-tags">{person.keys.map((key) => <Chip key={key}>{key}</Chip>)}</div> : null}
    <div className="pt-row">{person.state === 'in' ? <Button small onClick={() => move(person, 'out')}>让这一条歇着</Button> : <Button small kind="main" onClick={() => move(person, 'in')}>收进世界书</Button>}{person.state === 'asked' ? <Button small kind="quiet" onClick={() => move(person, 'declined')}>不要</Button> : null}</div></div></details>)}</div>;
}

function Shelf({ book }: { book: DirectorBook }) {
  if (!book.filed.length) return null;
  return <section className="pt-board"><h4>演完的卷<small>{book.filed.length} 卷</small></h4><div className="pt-records">{book.filed.map((item) => <details className="pt-record" key={item.volume}><summary><b>{nameOf(item.no, item.title)}</b><small>{ago(item.at)}</small></summary><div><p className="pt-prose">{item.summary}</p>{item.hooks.length ? <ul className="pt-notes is-hooks">{item.hooks.map((hook) => <li key={hook}><p>{hook}</p></li>)}</ul> : null}
    {item.rough ? <><p className="pt-dim">这一份是一路记下的概要拼成的。</p><div className="pt-row"><Button small icon="quill" onClick={() => void act('write up', { volume: item.volume })}>请导演写一份像样的</Button></div></> : null}</div></details>)}</div></section>;
}

function Wishes({ kept, again }: { kept: string; again: () => void }) {
  const { text, set, changed } = useDraft(kept);
  const card = useDesk((state) => state.story?.card?.title ?? '');
  return <section className="pt-board"><h4>长期的偏好<small>演《{card}》都算数</small></h4><Area aria-label="这张卡的偏好" value={text} onChange={set} rows={3} placeholder="例如：她和主角已经是过命的交情，不许写猜忌。" hint="比导演自己的一切规矩都大。对所有卡都算数的，在「插件」页里写。" />
    {changed ? <div className="pt-row"><Button small kind="main" icon="check" onClick={() => void act('wishes', { name: 'card', text }, '记住了').then(again)}>存下</Button></div> : null}</section>;
}

export function DirectorDrawer() {
  const here = useDesk((state) => state.story?.mods?.[ID]);
  const story = useDesk((state) => state.story!.id);
  const view = viewIn(here);
  const mask = here?.settings.mask !== false;
  const { value: book, again } = useAsync(() => desk.mod<DirectorBook>(ID, 'look'), [story, JSON.stringify(view)]);
  if (!view) return <Empty icon="warn" title="导演这边出了点问题">{here?.problem}</Empty>;
  const { volume, works } = view;
  const drafting = works.find((item) => item.kind === 'plan' || item.kind === 'rework');
  const doing = works.some((item) => item.kind === 'archive') ? '在写上一卷的档案' : drafting ? (drafting.kind === 'plan' ? '在编大纲' : '在重写后续') : '在看最近的走向';
  const [now, before] = [book?.people.filter((item) => item.volume === volume?.id) ?? [], book?.people.filter((item) => item.volume !== volume?.id) ?? []];
  return <div className="pt-director pt-volume">
    <Slate view={view} mask={mask} />
    <AideLine mod={ID} doing={doing} idle={volume?.status === 'running' && volume.behind && !view.paused && volume.keeper === 'apart' && !drafting ? <p className="pt-dim">最近 {volume.behind} 幕还没有看过。</p> : null} />
    <Notices view={view} apart={here?.settings.keeper !== 'landing'} />
    {drafting ? <Workshop key={drafting.id} work={drafting} mask={mask} no={view.filed + 1} /> : null}
    {!volume && !drafting ? <Opening view={view} /> : null}
    <Steering view={view} />
    {volume && book ? <section className="pt-board"><h4>大纲与简报<Cover of={ID} /></h4><Veil of={ID} on={mask} line="大纲、简报和新角色都写着接下来的事。">{() => <><Papers view={view} book={book} />{now.length ? <><h5 className="pt-subhead">这一卷的新角色</h5><People people={now} again={again} /></> : null}</>}</Veil></section> : null}
    {book ? <Shelf book={book} /> : null}
    {before.length ? <section className="pt-board"><h4>先前几卷的人<small>{before.length} 位</small></h4><People people={before} again={again} /></section> : null}
    {book ? <Wishes kept={book.wishes.card} again={again} /> : null}
  </div>;
}

/** Says so when a plan is ready, a volume is over or the director has stopped, whatever the player is looking at. */
export function DirectorWatch() {
  const view = useView();
  const before = useRef(view);
  useEffect(() => {
    const was = before.current;
    before.current = view;
    if (!was || !view) return;
    const show = { label: '去看看', run: () => { if (desk.get().drawer !== `mod:${ID}`) desk.drawer(`mod:${ID}`); } };
    const had = (kind: WorkView['kind']) => was.works.some((item) => item.kind === kind) && !view.works.some((item) => item.kind === kind);
    if (view.paused?.by === 'failures' && was.paused?.by !== 'failures') desk.toast('warning', '导演连着三次没有等到能用的判定，先停了下来', show);
    if (view.works.some((item) => item.trouble) && !was.works.some((item) => item.trouble)) desk.toast('warning', '导演的稿子过不了自检，等你来看一眼', show);
    if (had('plan') && view.volume && !was.volume) desk.toast('good', `${nameOf(view.volume.no, view.volume.title)}编好了，下一幕起照着导`, show);
    if (had('rework') && view.volume?.turned) desk.toast('good', '后续的大纲照现在的局面改好了', show);
    if (view.volume?.status === 'landed' && was.volume?.status === 'running') desk.toast('good', `${nameOf(view.volume.no, view.volume.title)}演完了，要收卷吗`, show);
  }, [view]);
  return null;
}

// -- On the plugin page ---------------------------------------------------------------------------

const RULES = [['planner', '编纲的规矩', '导演照着它勘察、立意、分阶段、自检。'], ['patrol', '场记的规矩', '场记照着它判走向、写简报。主笔兼做场记时读的也是这一份。']] as const;
function Rules() {
  const { value, again } = useAsync(() => desk.mod<RulesView>(ID, 'rules', null, true), []);
  if (!value) return null;
  return <>{RULES.map(([name, title, line]) => <Rule key={name} name={name} title={title} line={line} kept={value[name]} again={again} />)}</>;
}
function Rule({ name, title, line, kept, again }: { name: keyof RulesView; title: string; line: string; kept: RulesView[keyof RulesView]; again: () => void }) {
  const { text, set, changed } = useDraft(kept.text);
  const save = (next: string, done: string) => void desk.run(async () => { await desk.mod(ID, 'rules.save', { name, text: next }, true); return true; }, done).then(again);
  return <details className="pt-record"><summary><b>{title}</b><small>{changed ? '有没存下的改动' : kept.own ? '你改过的' : '自带的'}</small></summary><div><p className="pt-dim">{line}改过之后，导演下一次开工就照新的来。</p>
    <Area aria-label={title} value={text} onChange={set} rows={12} max={560} spellCheck={false} />
    <div className="pt-row"><Button small kind="main" icon="check" disabled={!changed} onClick={() => save(text, '存下了')}>存下</Button><FileButton small icon="load" accept=".md,.markdown,.txt" onFiles={([file]) => void file?.text().then(set)}>导入</FileButton><Button small icon="save" onClick={() => void desk.save(`${title}.md`, text, 'text/markdown;charset=utf-8')}>导出</Button>
      {kept.own ? <Button small kind="quiet" icon="again" onClick={() => void desk.confirm({ title: `${title}用回自带的？`, body: '你改过的这一份会丢掉。想留着就先导出。', yes: '用回自带的', danger: true }).then((yes) => { if (yes) save('', '用回自带的了'); })}>用回自带的</Button> : null}</div></div></details>;
}
function AllWishes() {
  const { value, again } = useAsync(() => desk.mod<string>(ID, 'wishes.all', null, true), []);
  const { text, set, changed } = useDraft(value ?? '');
  return <><Area label="对所有故事都算数的偏好" value={text} onChange={set} rows={3} placeholder="例如：不要为了显得深刻硬凑代价；日常戏多一些。" hint="只对一张卡算数的，在舞台上「分卷」抽屉里写；两边说法不同，听那张卡的。" />
    {changed ? <div className="pt-row"><Button small kind="main" icon="check" onClick={() => void desk.run(async () => { await desk.mod(ID, 'wishes', { text }, true); return true; }, '记住了').then(again)}>存下</Button></div> : null}</>;
}

const everySo = (now: string) => [...new Set([1, 2, 3, 5, 8, Number(now)])].sort((a, b) => a - b).map((value) => ({ value: String(value), label: value === 1 ? '每一幕' : `每 ${value} 幕` }));
const KEEPERS = [['apart', 'people', '另有场记', '在另一段对话里用便宜的模型看，主笔只多读一份简报，不知道底牌。每幕多一次轻档调用。'], ['landing', 'quill', '主笔兼做', '不多花调用。判定随每一幕一起交，主笔会看到当前阶段那一段大纲。']] as const;
export function DirectorSettings({ settings, set }: { settings: ModSettings; set: (next: ModSettings) => void }): ReactNode {
  const courier = useDesk((state) => Boolean(state.library?.courier));
  const known = useAsync(() => desk.call('writer.list', {}), [courier]).value?.models ?? [];
  const text = (key: string) => String(settings[key] ?? '');
  const models = (own: string, blank?: string) => [...(blank ? [{ value: '', label: blank }] : []), ...modelsOf(own, known).map((item) => ({ value: item.id, label: item.name }))];
  return <div className="pt-modset">
    <div className="pt-modes" role="radiogroup" aria-label="谁来看每一幕的走向">{KEEPERS.map(([keeper, icon, title, line]) => <button type="button" role="radio" key={keeper} aria-checked={text('keeper') === keeper} className={text('keeper') === keeper ? 'is-on' : ''} onClick={() => set({ keeper })}><Icon name={icon} size={24} /><b>{title}</b><small>{line}</small></button>)}</div>
    <div className="pt-grid2"><Pick label="编纲与重写用哪种模型" value={text('model')} options={models(text('model'), '和写故事的一样')} onChange={(model) => set({ model })} />{text('keeper') === 'apart' ? <Pick label="场记用哪种模型" value={text('keeperModel')} options={models(text('keeperModel'))} onChange={(keeperModel) => set({ keeperModel })} /> : null}
      <Pick label="大纲里新添的人" value={text('people')} options={[{ value: 'auto', label: '直接写进世界书' }, { value: 'ask', label: '先问我' }, { value: 'none', label: '不建档' }]} onChange={(people) => set({ people })} />
      <Pick label="多久给一份简报" value={text('briefEvery')} options={everySo(text('briefEvery'))} onChange={(briefEvery) => set({ briefEvery: Number(briefEvery) })} /><Pick label="多久看一次走向" value={text('patrolEvery')} options={everySo(text('patrolEvery'))} onChange={(patrolEvery) => set({ patrolEvery: Number(patrolEvery) })} />
      <Pick label="两次重写之间至少隔" value={text('rest')} options={[...new Set([0, 1, 2, 3, 5, 8, Number(text('rest'))])].sort((a, b) => a - b).map((value) => ({ value: String(value), label: value ? `${value} 幕` : '不限' }))} onChange={(rest) => set({ rest: Number(rest) })} /></div>
    <Switch on={settings.autoArchive === true} onChange={(autoArchive) => set({ autoArchive })} label="演到落幕就自己收卷" line="关着的时候会停下来问你一声" />
    <Switch on={settings.mask !== false} onChange={(mask) => set({ mask })} label="遮住会剧透的东西" line="大纲、简报、草稿和新角色，要看先确认一次" />
    <AllWishes />
    <div className="pt-records"><Rules /></div>
  </div>;
}
