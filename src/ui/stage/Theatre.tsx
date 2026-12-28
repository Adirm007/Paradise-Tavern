/** The same scene played line by line: figure, name plate, a box that types, and nothing else in the way. */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { TurnView } from '../../shared/api';
import { Button, cx, Emblem, Empty, Tap } from '../parts/basic';
import { GiftView, useArt, usePortrait, useProp, type Prop } from '../parts/art';
import { Icon } from '../parts/Icon';
import { desk, isHeld, useDesk } from '../store/desk';
import { han } from '../store/text';
import { rewrite, Versions } from './Book';
import { Choices } from './Composer';
import { Afterword, Inside, Rich, Twin, usePicture } from './Prose';
import { BARE, beatsOf, setsOf, type Beat } from './script';

function useTyped(text: string, key: string, pace: number): { shown: number; done: boolean; finish: () => void } {
  const [shown, setShown] = useState(0);
  const active = useRef<{ frame: number; cancelled: boolean } | null>(null);
  const stop = useCallback(() => {
    const run = active.current;
    if (!run) return;
    run.cancelled = true;
    cancelAnimationFrame(run.frame);
    active.current = null;
  }, []);
  const finish = useCallback(() => { stop(); setShown(text.length); }, [stop, text.length]);
  useLayoutEffect(() => {
    if (!pace || !text) { setShown(text.length); return; }
    setShown(0);
    // Each line keeps its own flag, even if its last frame was already queued when the player skipped.
    const run = { frame: 0, cancelled: false };
    active.current = run;
    const start = performance.now();
    let at = 0;
    const step = (now: number) => {
      if (run.cancelled) return;
      const count = Math.min(text.length, Math.floor((now - start) / pace));
      if (count > at) { at = count; setShown(at); }
      if (at < text.length) run.frame = requestAnimationFrame(step);
      else active.current = null;
    };
    run.frame = requestAnimationFrame(step);
    return stop;
  }, [key, text, pace, stop]);
  return { shown, done: shown >= text.length, finish };
}

function Picture({ beat }: { beat: Extract<Beat, { kind: 'picture' }> }) { const { url } = usePicture(beat.prop, beat.gift); const [torn, setTorn] = useState(''); return url && torn !== url ? <div className={cx('pt-cg', beat.sticker && 'is-sticker')}><img src={url} alt={beat.text} onError={() => setTorn(url)} /></div> : null; }
/** A picture of the player's choosing or the card's cover fades out at its edges. A sprite drawn for the stage stands on it whole: the one this line brings, else the one the card has for them, in the mood of the line if it can. */
function Figure({ who, mood, dim, face }: { who: string; mood: string; dim: boolean; face: Prop | undefined }) {
  const portrait = usePortrait(who, face);
  const { url: given } = useProp(face);
  const looks = useArt(mood, 'figure', who);
  const stands = useArt(who, 'figure');
  const lost = useSyncExternalStore(desk.art.subscribe, () => desk.art.lost);
  const [tall, setTall] = useState('');
  const chosen = useDesk(() => desk.portraitUrl(who));
  const drawn = chosen ? '' : [given, looks, stands].find((url) => url && !lost.has(url)) ?? '';
  const url = drawn || portrait;
  if (url) return <div className={cx('pt-figure', dim && 'is-dim', url === drawn && tall === url && 'is-cut')} key={who} data-who={who}><img key={url} src={url} alt="" draggable={false} onError={() => desk.art.lose(url)} onLoad={(event) => { const { naturalWidth, naturalHeight } = event.currentTarget; setTall(naturalHeight > naturalWidth * 1.25 ? url : ''); }} /></div>;
  const letter = [...who.replace(/^[「『【（(\s]+/, '')][0];
  return letter ? <div className={cx('pt-crest', dim && 'is-dim')} key={who} data-who={who}><Emblem text={letter} size={184} /><button type="button" onClick={() => desk.drawer('cast')}><Icon name="people" size={14} />给{who}配一张立绘</button></div> : null;
}
/** The card's own picture for this moment, behind the words. */
function Shot({ prop, up, onUp, onLost }: { prop: Prop; up: boolean; onUp: () => void; onLost: () => void }) { const { url, lost } = useProp(prop); useEffect(() => { if (lost) onLost(); }, [lost]); return url ? <div className="pt-cg" hidden={!up}>{prop.film ? <video src={url} autoPlay muted loop playsInline onLoadedData={onUp} onError={onLost} /> : <img src={url} alt={prop.name} onLoad={onUp} onError={onLost} />}</div> : null; }
/** Plays one thing. A page nobody has touched yet may not make a sound, so it tries again at the first touch. */
function Track({ prop, on, loop }: { prop: Prop; on: boolean; loop?: boolean }) {
  const { url } = useProp(prop, { sound: true });
  const player = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    const el = player.current;
    if (!el || !url) return undefined;
    if (!on) { el.pause(); return undefined; }
    el.volume = loop ? 0.5 : 0.85;
    const start = () => { void el.play().catch(() => undefined); };
    void el.play().catch((error: Error) => { if (error.name === 'NotAllowedError') addEventListener('pointerdown', start, { once: true }); });
    return () => removeEventListener('pointerdown', start);
  }, [url, on]);
  return url ? <audio ref={player} src={url} loop={loop} hidden /> : null;
}
function Sound({ beat }: { beat: Extract<Beat, { kind: 'sound' }> }) { const { url } = usePicture(beat.prop, beat.gift, true); return url ? <audio src={url} autoPlay loop={/bgm|音乐/i.test(beat.text)} controls className="pt-sound" /> : null; }

export function Theatre() {
  const story = useDesk((state) => state.story!);
  const held = useDesk(isHeld);
  const fresh = useDesk((state) => state.fresh);
  const older = useDesk((state) => state.older);
  const turns = useMemo(() => [...older, ...story.turns], [older, story.turns]);
  const last = turns.at(-1);
  const [seat, setSeat] = useState(() => ({ turn: last?.id ?? 0, at: fresh === last?.id ? 0 : Number.MAX_SAFE_INTEGER }));
  const turn: TurnView | undefined = turns.find((item) => item.id === seat.turn) ?? last;
  const sets = useMemo(() => setsOf(turns, story.user), [turns, story.user]);
  const beats = useMemo(() => (turn ? beatsOf(turn, story.user, sets[turns.indexOf(turn)] ?? BARE) : []), [turn, story.user, sets]);
  const at = Math.min(seat.at, beats.length - 1);
  const beat = beats[at];
  const [auto, setAuto] = useState(false);
  const [fast, setFast] = useState(false);
  const [bare, setBare] = useState(false);
  const [log, setLog] = useState(false);
  const [lost, setLost] = useState<ReadonlySet<string>>(new Set());
  const [up, setUp] = useState('');
  const loud = useDesk((state) => state.library?.prefs['ui.sound'] !== false);
  const house = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLElement>(null);
  useLayoutEffect(() => { const [frame, held] = [house.current, box.current]; if (!frame || !held) return undefined; const tell = () => frame.style.setProperty('--box', `${held.offsetHeight + 14}px`); const watch = new ResizeObserver(tell); watch.observe(held); tell(); return () => watch.disconnect(); }, [Boolean(turn && beat)]);
  const pace = fast ? 0 : Number(desk.dress?.vars['--pt-type'] ?? 26);
  const words = beat && 'text' in beat ? beat.text : '';
  const typed = useTyped(beat?.kind === 'picture' || beat?.kind === 'scene' ? '' : words, `${turn?.id}:${at}`, seat.at === Number.MAX_SAFE_INTEGER ? 0 : pace);
  const index = turns.findIndex((item) => item.id === turn?.id);
  // A new scene begins on its own first line, wherever the player had been.
  useEffect(() => { if (fresh) { setSeat({ turn: fresh, at: 0 }); setFast(false); } }, [fresh]);
  useEffect(() => { if (last && !turns.some((item) => item.id === seat.turn)) setSeat({ turn: last.id, at: Number.MAX_SAFE_INTEGER }); }, [turns]);

  const next = useCallback(() => { if (bare) { setBare(false); return; } if (!typed.done) { typed.finish(); return; } if (at < beats.length - 1) setSeat({ turn: turn!.id, at: at + 1 }); else if (index < turns.length - 1) setSeat({ turn: turns[index + 1]!.id, at: 0 }); else { setAuto(false); setFast(false); } }, [typed.done, typed.finish, at, beats.length, turn?.id, index, turns, bare]);
  const prev = useCallback(() => { if (at > 0) setSeat({ turn: turn!.id, at: at - 1 }); else if (index > 0) setSeat({ turn: turns[index - 1]!.id, at: Number.MAX_SAFE_INTEGER }); else void desk.earlier(); }, [at, turn?.id, index, turns]);
  useLayoutEffect(() => { if (!(auto || fast) || !typed.done || beat?.kind === 'end') return undefined; const timer = setTimeout(next, fast ? 60 : 900 + words.length * 46); return () => clearTimeout(timer); }, [auto, fast, typed.done, beat?.kind, words, next]);
  // A button clicked with the mouse keeps the focus; the space bar still turns the page unless the player got there by keyboard.
  const pointed = useRef(true);
  useEffect(() => { const down = () => { pointed.current = true; }; const tab = (event: KeyboardEvent) => { if (event.key === 'Tab') pointed.current = false; }; addEventListener('pointerdown', down, true); addEventListener('keydown', tab, true); return () => { removeEventListener('pointerdown', down, true); removeEventListener('keydown', tab, true); }; }, []);
  useLayoutEffect(() => {
    const keys = (event: KeyboardEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : document.body;
      const pressing = Boolean(target.closest('button, a, summary')) && (!pointed.current || Boolean(target.closest('.pt-drawer')));
      if (target.closest('input, textarea, select, [contenteditable], .pt-modal, .cm-editor') || event.ctrlKey || event.altKey || event.metaKey) return;
      if (event.key === ' ' || event.key === 'ArrowRight' || event.key === 'Enter') { if (pressing && event.key !== 'ArrowRight') return; event.preventDefault(); next(); } else if (event.key === 'ArrowLeft') prev(); else if (event.key === 'a') setAuto((on) => !on); else if (event.key === 'h') setBare((on) => !on); else if (event.key === 'l') setLog((on) => !on); else if (event.key === 'Escape') { setBare(false); setLog(false); }
    };
    addEventListener('keydown', keys);
    return () => removeEventListener('keydown', keys);
  }, [next, prev]);

  const hung = beat?.set.backdrop;
  const { url: wall } = useProp(hung);
  useEffect(() => { desk.set({ setpiece: wall ? { url: wall, film: Boolean(hung?.film) } : null }); }, [wall]);
  useEffect(() => () => desk.set({ setpiece: null }), []);

  if (!turn || !beat) return <div className="pt-theatre" />;
  // Something the card's own site no longer serves leaves the stage as it was.
  const set = beat.set.picture && lost.has(beat.set.picture.src) ? { ...beat.set, picture: undefined } : beat.set;
  const speaker = beat.kind === 'say' || beat.kind === 'think' || beat.kind === 'act' ? beat.who : '';
  const figure = set.front || story.char;
  // The look on somebody's face stays until they say something else.
  const said = beats.slice(0, at + 1).findLast((item) => (item.kind === 'say' || item.kind === 'think') && item.who === figure);
  const shot = beat.kind === 'picture' ? beat : null;
  const spoken = beat.kind === 'end' ? beats.slice(0, at).findLast((item) => (item.kind === 'say' || item.kind === 'think' || item.kind === 'narr') && item.text) : undefined;
  const pick = (line: string, send: boolean) => { if (send) void desk.send(line).catch((error: Error) => desk.toast('error', error.message)); else desk.draft(line); };
  const heard = log ? [...turns.slice(Math.max(0, index - 3), index).flatMap((item) => beatsOf(item, story.user)), ...beats.slice(0, at + 1)].filter((item) => 'text' in item && item.text) : [];
  return <div className={cx('pt-theatre', bare && 'is-bare')} data-beat={beat.kind} data-shot={set.picture && up === set.picture.src ? '' : undefined} ref={house} onWheel={(event) => { if (event.deltaY < -30 && !log) setLog(true); }}>
    <button type="button" className="pt-curtain" onClick={next} aria-label="继续" />
    <Figure key={figure} who={figure} mood={said && 'mood' in said ? said.mood ?? '' : ''} face={set.faces[figure]} dim={beat.kind === 'narr' || beat.kind === 'act' || beat.kind === 'end'} />
    {set.picture ? <Shot prop={set.picture} key={set.picture.src} up={up === set.picture.src} onUp={() => setUp(set.picture!.src)} onLost={() => { const { src } = set.picture!; setLost((old) => new Set([...old, src])); }} /> : null}
    {set.music ? <Track prop={set.music} on={loud} loop key={set.music.src} /> : null}
    {beat.sounds?.map((prop) => <Track prop={prop} on={loud} key={`${turn.id}:${at}:${prop.src}`} />)}
    {shot ? <Picture beat={shot} key={`${turn.id}:${at}`} /> : null}
    {beat.kind === 'scene' ? <div className="pt-card-title" key={`${turn.id}:${at}`} onClick={next}><i /><h2>{beat.text}</h2>{beat.sub ? <p>{beat.sub}</p> : null}<i /></div> : null}
    {beat.kind === 'effect' ? <aside className="pt-effect is-stage" data-kind={beat.name} key={`${turn.id}:${at}`} onClick={next}><header><b>{beat.name}</b>{beat.mood && beat.mood !== beat.text ? <span>{beat.mood}</span> : null}</header><div><Inside text={beat.text} {...(beat.parts ? { parts: beat.parts } : {})} /></div></aside> : null}
    {beat.kind === 'gift' ? <div className="pt-offer"><GiftView gift={beat.gift} /></div> : null}
    {beat.kind === 'end' ? <div className="pt-finale"><Afterword turn={turn} />{turn.id === last?.id && !story.staged ? <Choices choices={turn.choices} onPick={pick} boxed /> : null}</div> : null}
    <section className="pt-box pt-panel" ref={box} data-kind={beat.kind} aria-live="polite">
      {speaker ? <p className="pt-plate name_text" data-user={beat.kind === 'act' || speaker === (turn.by?.name ?? story.user) || undefined}><b>{speaker}</b>{beat.kind === 'think' ? <i>心声</i> : 'mood' in beat && beat.mood ? <i>{beat.mood}</i> : null}</p> : null}
      <div className="pt-box-text mes_text" data-kind={beat.kind} onClick={next}>{beat.kind === 'end' ? <>{spoken && 'text' in spoken ? <p className="pt-lastline">{'who' in spoken && spoken.who ? <b>{spoken.who}</b> : null}<Rich text={spoken.text} /></p> : null}<p className="pt-yourturn"><Icon name={turn.id === last?.id ? (story.staged ? 'stage' : 'quill') : 'book'} size={18} />{turn.id === last?.id ? (held ? '这一句还没有送出去。' : story.staged ? '灯光暗下来，下一幕正在准备。' : '轮到你了') : `${turn.depth === 1 ? '开场' : `第${han(turn.depth)}幕`} · 终`}</p></> : beat.kind === 'picture' ? <p className="pt-dim">{beat.text}</p> : beat.kind === 'sound' ? <Sound beat={beat} /> : beat.kind === 'gift' ? <p className="pt-dim">{beat.gift.giver}递来了「{beat.gift.name}」。</p> : beat.kind === 'scene' || beat.kind === 'effect' ? <p className="pt-dim">……</p> : <p><Twin gloss={'gloss' in beat ? beat.gloss : undefined}>{typed.done ? <><Rich text={words} /><i className="pt-next" /></> : <><span>{words.slice(0, typed.shown)}</span><span className="pt-unsaid">{words.slice(typed.shown)}</span></>}</Twin></p>}</div>
      {beat.kind === 'act' && beat.gifts.length ? <div className="pt-gifts">{beat.gifts.map((gift) => <GiftView key={gift.id} gift={gift} small />)}</div> : null}
      <nav className="pt-quick" aria-label="演出控制"><span className="pt-count">{turn.depth === 1 ? '开场' : `第${han(turn.depth)}幕`}<i style={{ width: `${((at + 1) / beats.length) * 100}%` }} /></span><Tap icon="left" tip="上一句（←）" size={15} onClick={prev} /><Tap icon="right" tip="下一句（空格）" size={15} onClick={next} /><Tap icon="log" tip="回看（L）" size={15} on={log} onClick={() => setLog(!log)} /><Tap icon={auto ? 'pause' : 'play'} tip="自动（A）" size={15} on={auto} onClick={() => { setAuto(!auto); setFast(false); }} /><Tap icon="fast" tip="快进到这一幕末尾" size={15} on={fast} onClick={() => { setFast(!fast); setAuto(false); }} />{set.music || beats.some((item) => item.sounds) ? <Tap icon={loud ? 'sound' : 'mute'} tip={loud ? `关掉声音${set.music ? `（${set.music.name}）` : ''}` : '打开配乐与语音'} size={15} on={loud} onClick={() => void desk.pref('ui.sound', loud ? false : null)} /> : null}<Tap icon="eyeoff" tip="只看画面（H）" size={15} onClick={() => setBare(true)} />{index < turns.length - 1 ? <Button small kind="quiet" onClick={() => setSeat({ turn: last!.id, at: 0 })}>到最新一幕</Button> : turn.depth > 1 && beat.kind === 'end' ? <Tap icon="again" tip="重写这一幕" size={15} onClick={() => void rewrite(turn)} /> : null}<Versions turn={turn} /></nav>
    </section>
    {log ? <div className="pt-log pt-panel" role="dialog" aria-label="回看"><header><h3>回看</h3><Tap icon="close" tip="关上" onClick={() => setLog(false)} /></header><div>{heard.length ? heard.map((item, key) => <p key={key} data-kind={item.kind}>{'who' in item && item.who ? <b>{item.who}</b> : null}<Twin gloss={'gloss' in item ? item.gloss : undefined}><Rich text={'text' in item ? item.text : ''} /></Twin></p>) : <Empty icon="log" title="还没有演过的句子">演过的旁白和对白会按顺序留在这里，随时能翻回来看。</Empty>}</div></div> : null}
    {bare ? <button type="button" className="pt-bare-hint" onClick={() => setBare(false)}><Icon name="eye" size={15} />显示界面</button> : null}
  </div>;
}
