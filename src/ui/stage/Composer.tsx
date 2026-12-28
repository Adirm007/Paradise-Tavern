/** The player's line: words, things to hand over, and how the next scene should be told. */
import { useEffect, useRef, useState } from 'react';
import type { Choice, Director } from '../../shared/api';
import { Button, cx, FileButton, Tap } from '../parts/basic';
import { Icon } from '../parts/Icon';
import { Portrait } from '../parts/art';
import { WhoPicker } from '../parts/who';
import { Tray } from '../shell/Layers';
import { desk, isHeld, useDesk } from '../store/desk';
import { choiceLine } from './script';
import type { PageShape } from '../../page/port';

/** This many card buttons fit on one line and need no drawer. */
const FEW = 4;
const AS_IS: PageShape = {};
/** Many buttons carry a reading after a colon ("sound: off"); the name before it is what stays the same. */
const nameOf = (text: string) => text.trim().split(/[:：]/)[0]!.trim();

export const TEMPO: { key: keyof Director; label: string; options: string[] }[] = [
  { key: 'pace', label: '节奏', options: ['放慢，细写眼前', '自然推进', '加快，略过过场'] }, { key: 'length', label: '篇幅', options: ['短，三五百字', '中等', '长，写足一整幕'] }, { key: 'tone', label: '基调', options: ['轻松', '温柔', '紧张', '悲凉', '荒诞'] }, { key: 'pov', label: '视角', options: ['跟着我', '全知', '换到对方身上'] },
];

export function Choices({ choices, onPick, boxed }: { choices: Choice[]; onPick: (line: string, send: boolean) => void; boxed?: boolean }) {
  if (!choices.length) return null;
  return <div className={cx('pt-choices', boxed && 'is-boxed')} role="group" aria-label="可以这样做">{choices.map((choice, index) => <div key={`${index}${choice.label}`} className="pt-choice"><button type="button" onClick={() => onPick(choiceLine(choice), true)}><i>{index + 1}</i><span><b>{choice.label}</b>{choice.hint ? <small>{choice.hint}</small> : null}</span></button><Tap icon="edit" tip="放进输入框再改改" size={14} onClick={() => onPick(choiceLine(choice), false)} /></div>)}</div>;
}

export function Composer({ slim }: { slim?: boolean }) {
  const story = useDesk((state) => state.story!);
  const seed = useDesk((state) => state.draftSeed);
  const sending = useDesk((state) => state.sending);
  const director = useDesk((state) => state.director);
  const [text, setText] = useState(seed.text);
  const [tuning, setTuning] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const saved = useRef(story.draft);
  // A draft restored when the panel opens waits for a touch: taking the cursor before that is refused by the browser, and rude to whoever is typing in the chat.
  useEffect(() => { if (seed.at) { setText(seed.text); if (seed.text && navigator.userActivation?.hasBeenActive !== false) area.current?.focus({ preventScroll: true }); } }, [seed.at]);
  useEffect(() => { const box = area.current; if (!box) return; box.style.height = 'auto'; box.style.height = `${Math.min(innerHeight * 0.32, box.scrollHeight)}px`; }, [text]);
  // A half-written line survives closing the panel.
  useEffect(() => { if (text === saved.current) return undefined; const timer = setTimeout(() => { void desk.call('draft', { story: story.id, text }).then(() => { saved.current = text; }, (error: Error) => desk.toast('warning', `草稿未保存：${error.message}`)); }, 900); return () => clearTimeout(timer); }, [text, story.id]);
  const waiting = Boolean(story.staged);
  const held = useDesk(isHeld);
  const ready = (text.trim() || story.tray.length > 0) && !sending;
  const send = async (line = text) => {
    if (sending || (!line.trim() && !story.tray.length)) return;
    if (waiting) { const yes = await desk.confirm({ title: '换成这一句？', body: held ? '上一句还没有送出去。换成新的，那一句就不要了。' : '上一句主笔还没写完。换成新的，会连同那边已写的部分一起作废。', yes: '换成这句' }); if (!yes) return; }
    try { await desk.send(line.trim() || '（递过东西，看着对方）'); if (area.current?.value === line) { saved.current = ''; setText(''); } } catch (error) { desk.toast('error', (error as Error).message); }
  };
  const set = (key: keyof Director, value: string) => desk.set({ director: { ...director, [key]: director[key] === value ? '' : value } });
  const tuned = TEMPO.filter((item) => director[item.key]).length + (director.instruction ? 1 : 0);
  // The same arrangement as on the card's own page: what is kept at hand there is kept at hand here.
  const card = story.card?.id ?? '';
  const shape = useDesk((state) => state.library?.prefs[`ui.page:${card}`] as PageShape | undefined) ?? AS_IS;
  const buttons = story.card?.buttons ?? [];
  const pins = shape.pins?.map((key) => key.slice(key.indexOf('|') + 1));
  const kept = buttons.filter((item) => (pins ? pins.includes(nameOf(item.name)) : buttons.length <= FEW));
  const open = Boolean(shape.open) && buttons.length > 0;
  const fold = () => { const { open: _open, ...rest } = shape; desk.arrange(card, { ...rest, hinted: true, ...(open ? {} : { open: true }) }); };
  return <form className={cx('pt-composer', slim && 'is-slim')} id="send_form" onSubmit={(event) => { event.preventDefault(); void send(); }}>
    {tuning ? <div className="pt-tempo">{TEMPO.map((row) => <div key={row.key}><span>{row.label}</span>{row.options.map((option) => <button type="button" key={option} className={cx(director[row.key] === option && 'is-on')} aria-pressed={director[row.key] === option} onClick={() => set(row.key, option)}>{option}</button>)}</div>)}<label><span>嘱咐</span><input value={director.instruction ?? ''} placeholder="只对下一幕有效，主笔看得到，角色看不到" onChange={(event) => desk.set({ director: { ...director, instruction: event.target.value } })} /></label></div> : null}
    {choosing ? <div className="pt-whobar"><p className="pt-dim">从下一句起，你是谁？之前说过的话还是原来那位说的。</p><WhoPicker value={story.who} onPick={(id) => { setChoosing(false); void desk.playAs(id); }} /></div> : null}
    <Tray />
    {(open ? buttons : kept).length ? <div className={cx('pt-cardbuttons', open && 'is-open')}>{(open ? buttons : kept).map((item) => <button type="button" className="pt-chip" key={`${item.script}${item.name}`} title={`${item.script} · ${item.name}`} onClick={() => void press(item.name)}>{item.name}</button>)}</div> : null}
    <div className="pt-inkwell">
      <button type="button" className={cx('pt-whoami', choosing && 'is-on')} title={`你是「${story.user || '你'}」，点这里换个身份`} aria-label="换个身份" aria-expanded={choosing} onClick={() => setChoosing(!choosing)}><Portrait name={story.user || '你'} size={34} /></button>
      <FileButton kind="quiet" icon="clip" tip="递图片、文件给对方，也可以直接粘贴或拖进来" multiple onFiles={(files) => void desk.giveAll(files)} />
      {buttons.length > kept.length || open ? <Button kind="quiet" icon="tools" tip={open ? '收起卡片工具' : `卡片工具：原卡自带的 ${buttons.length} 个按钮`} className={cx('pt-toolbox', open && 'is-lit')} aria-expanded={open} data-count={open ? undefined : buttons.length} onClick={fold} /> : null}
      <textarea id="send_textarea" ref={area} rows={1} value={text} placeholder={waiting ? (held ? '上一句还没有送出去。想改主意，直接写新的一句' : '主笔在写了。想改主意，直接写新的一句') : `${story.user || '你'}要做什么、说什么？`} onChange={(event) => { const next = event.target.value; setText(next); desk.set({ draftSeed: { text: next, at: seed.at } }); }} onPaste={(event) => { const files = [...event.clipboardData.files]; if (files.length) { event.preventDefault(); void desk.giveAll(files); } }} onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }} />
      <Button kind="quiet" icon="direct" tip="这一幕怎么写：节奏、篇幅、基调" className={cx(tuned > 0 && 'is-lit')} onClick={() => setTuning(!tuning)} />
      <Button kind="main" type="submit" id="send_but" icon="send" tip="送出（Enter）" disabled={!ready}>{slim ? null : '落子'}</Button>
    </div>
  </form>;
}
async function press(name: string): Promise<void> { if (desk.host.live && (await desk.host.press(name))) return; const { story } = desk.get(); if (!story) return; const done = await desk.run(() => desk.call('press', { story: story.id, button: name })); if (done?.text) desk.toast('info', done.text); }
