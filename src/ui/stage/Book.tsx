/** The story as pages to scroll: every scene with its heading, its people, what it changed, and tools to go another way. */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { TurnView } from '../../shared/api';
import { bothOf, briefOf } from '../../shared/text';
import { Area, Button, cx, Rule, Tap } from '../parts/basic';
import { GiftView, Portrait } from '../parts/art';
import { Icon } from '../parts/Icon';
import { desk, useDesk } from '../store/desk';
import { ago, han, sceneOf, when } from '../store/text';
import { Choices } from './Composer';
import { Afterword, Blocks, Rich } from './Prose';
import { setsOf, type StageSet } from './script';

export async function rewrite(turn: TurnView): Promise<void> {
  const line = await desk.confirm({ title: '重写这一幕', body: '原来的那一版会留着，可以随时翻回去。想改改当时的行动也行。', yes: '重写', field: { label: '那时的行动', value: turn.action, long: true } });
  if (line !== null) await desk.send(line || turn.action || '（重写开场之后的这一幕）', { swipeOf: turn.id }).catch((error: Error) => desk.toast('error', error.message));
}
export function Versions({ turn }: { turn: TurnView }) {
  const at = turn.siblings.indexOf(turn.id);
  if (turn.siblings.length < 2) return null;
  const go = (step: number) => { const { story } = desk.get(); const id = turn.siblings[at + step]; if (story && id) void desk.run(() => desk.call('branch', { story: story.id, id })); };
  return <span className="pt-versions"><Tap icon="left" tip="上一版" size={13} className="swipe_left" disabled={at <= 0} onClick={() => go(-1)} />第 {at + 1} 版 / {turn.siblings.length}<Tap icon="right" tip="下一版" size={13} className="swipe_right" disabled={at >= turn.siblings.length - 1} onClick={() => go(1)} /></span>;
}

function Editor({ turn, onDone }: { turn: TurnView; onDone: () => void }) {
  const story = useDesk((state) => state.story!.id);
  const [prose, setProse] = useState<string | null>(null);
  const [action, setAction] = useState(turn.action);
  useEffect(() => { void desk.call('turn', { story, id: turn.id }).then((found) => setProse(found.prose), (error: Error) => { desk.toast('error', error.message); onDone(); }); }, []);
  if (prose === null) return <p className="pt-dim">正在取来原稿…</p>;
  const save = async () => { const done = await desk.run(async () => { await desk.call('turn.edit', { story, id: turn.id, prose, ...(action !== turn.action ? { action } : {}) }); return true; }, '改好了，主笔下一幕会按改过的读'); if (done) onDone(); };
  return <div className="pt-editor">{turn.depth > 1 || action ? <Area label="当时的行动" value={action} onChange={setAction} rows={2} /> : null}<Area label="正文" value={prose} onChange={setProse} rows={10} max={900} hint="一行一段。“名字：「话」”会识别成对白，“名字（心声）：『话』”是心声，【地点】单独一行是场景。" /><div className="pt-row"><Button kind="main" icon="check" onClick={() => void save()}>存下</Button><Button kind="quiet" onClick={onDone}>不改了</Button></div></div>;
}

function Leaf({ turn, last, fresh, from }: { turn: TurnView; last: boolean; fresh: boolean; from: StageSet }) {
  const [editing, setEditing] = useState(false);
  const now = useDesk((state) => state.story!.user);
  const user = turn.by?.name ?? now;
  const char = useDesk((state) => state.story!.char);
  const story = useDesk((state) => state.story!.id);
  const given = turn.files.filter((item) => !item.giver);
  const brief = briefOf(turn.action);
  const copy = () => void desk.copyOut(turn.blocks.map((block) => bothOf(block, block.who ? `${block.who}：${block.text}` : block.text)).join('\n\n'), '这一幕已经复制');
  const back = async () => { const yes = await desk.confirm({ title: `回到${turn.depth <= 1 ? '开场' : ` ${sceneOf(turn.depth)}`}`, body: '从这里另走一条路。后面写过的都留在时间线里，随时能回去；记忆和状态也会一起回到那时。', yes: '回到这里' }); if (yes) await desk.run(() => desk.call('branch', { story, id: turn.id }), `已经回到第 ${turn.depth} 幕`); };
  return <article className={cx('pt-turn mes', fresh && 'is-fresh', last && 'last_mes')} data-turn={turn.id} data-depth={turn.depth} id={`turn-${turn.id}`} {...{ mesid: turn.depth, is_user: 'false', ch_name: char }}>
    <header className="pt-turn-head"><i>{turn.depth === 1 ? '开场' : `第${han(turn.depth)}幕`}</i>{turn.scene.title ? <h3>{turn.scene.title}</h3> : null}{turn.scene.time || turn.scene.place ? <p>{when(turn.scene.time, turn.scene.place)}</p> : null}<Rule /></header>
    {turn.event ? <p className="pt-event"><Icon name="spark" size={15} />{turn.event}</p> : null}
    {turn.action ? <div className="pt-act mes" {...{ is_user: 'true', ch_name: user }}><Portrait name={user} /><div><p className="pt-plate name_text"><b>{user || '你'}</b></p><div className="mes_text">{(brief ?? turn.action).split(/\n+/).map((line, index) => <p key={index}><Rich text={line} /></p>)}{brief === null ? null : <details className="pt-brief"><summary>面板代你写给主笔的全文</summary><pre>{turn.action}</pre></details>}</div>{given.length ? <div className="pt-gifts">{given.map((gift) => <GiftView key={gift.id} gift={gift} small />)}</div> : null}</div></div> : null}
    {editing ? <Editor turn={turn} onDone={() => setEditing(false)} /> : <div className="pt-text mes_text"><Blocks turn={turn} from={from} /></div>}
    <Afterword turn={turn} />
    <footer className="pt-turn-foot"><Versions turn={turn} /><time title={new Date(turn.at).toLocaleString()}>{ago(turn.at)}{turn.edits.length ? ` · 改过 ${turn.edits.length} 次` : ''}{turn.imported ? ' · 旧档' : ''}</time><Tap icon="edit" tip="改这一幕的文字" size={15} on={editing} onClick={() => setEditing(!editing)} /><Tap icon="copy" tip="复制" size={15} onClick={copy} />{turn.depth > 1 && last ? <Tap icon="again" tip="重写这一幕" size={15} onClick={() => void rewrite(turn)} /> : null}{!last ? <Tap icon="tree" tip="回到这里，另走一条路" size={15} onClick={() => void back()} /> : null}</footer>
  </article>;
}

export function Book() {
  const story = useDesk((state) => state.story!);
  const older = useDesk((state) => state.older);
  const fresh = useDesk((state) => state.fresh);
  const box = useRef<HTMLDivElement>(null);
  /** At the end, or on the way there: pictures that only now find their height must not push the reader off it. Any move of the reader's own lets go. */
  const held = useRef(true);
  const [away, setAway] = useState(false);
  const turns = useMemo(() => [...older, ...story.turns], [older, story.turns]);
  const sets = useMemo(() => setsOf(turns, story.user), [turns, story.user]);
  const last = story.turns.at(-1);
  const height = useRef(0);
  const first = useRef(turns[0]?.id ?? 0);
  // Opening a story lands on its end; a new scene starts at its first line; older pages must not push the reader away.
  useLayoutEffect(() => { const view = box.current; if (!view) return; if (first.current !== turns[0]?.id && older.length) view.scrollTop += view.scrollHeight - height.current; first.current = turns[0]?.id ?? 0; height.current = view.scrollHeight; }, [turns[0]?.id, turns.length]);
  useLayoutEffect(() => { const view = box.current; if (view) { view.scrollTop = view.scrollHeight; held.current = true; } }, [story.id]);
  useLayoutEffect(() => { if (fresh) held.current = false; }, [fresh]);
  useEffect(() => { const view = box.current!; const watch = new ResizeObserver(() => { if (held.current) view.scrollTop = view.scrollHeight; }); watch.observe(view.firstElementChild!); return () => watch.disconnect(); }, []);
  useEffect(() => { if (!fresh) return; const page = document.getElementById(`turn-${fresh}`); page?.scrollIntoView({ block: 'start', behavior: 'smooth' }); }, [fresh]);
  const scroll = () => { const view = box.current!; const left = view.scrollHeight - view.scrollTop - view.clientHeight; if (left < 8) held.current = true; setAway(left >= 160); };
  const letGo = () => { held.current = false; };
  const pick = (line: string, send: boolean) => { if (send) void desk.send(line).catch((error: Error) => desk.toast('error', error.message)); else desk.draft(line); };
  return <div className="pt-read" id="chat" ref={box} onScroll={scroll} onWheel={letGo} onTouchMove={letGo} onKeyDown={letGo} onPointerDown={letGo}><div className="pt-leaves">
    {turns[0] && turns[0].depth > 1 ? <div className="pt-row is-center"><Button small icon="up" onClick={() => void desk.earlier()}>往前翻（还有 {turns[0].depth - 1} 幕）</Button></div> : null}
    {turns.map((turn, index) => <Leaf key={turn.id} turn={turn} from={sets[index]!} last={turn.id === last?.id} fresh={turn.id === fresh} />)}
    {last && !story.staged ? <Choices choices={last.choices} onPick={pick} /> : null}
  </div>{away ? <button type="button" className="pt-tobottom" onClick={() => { held.current = true; box.current!.scrollTo({ top: box.current!.scrollHeight, behavior: 'smooth' }); }}><Icon name="down" size={16} />回到最新</button> : null}</div>;
}
