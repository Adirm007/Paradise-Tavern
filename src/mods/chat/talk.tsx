import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { desk } from '../../ui/store/desk';
import { useAsync } from '../../ui/parts/basic';
import { Icon, type IconName } from '../../ui/parts/Icon';
import { Action, ArtImage, Content, Face, Sheet, Tool, act, call, error, upload, usePhone, type ChatRoom } from './parts';
import { ME, gist, type Line, type Part } from './world';
import { Track, useMusic } from './music';
import { Info } from './contacts';

function Forward({ lines }: { lines: Line[] }) {
  const { data, close, name } = usePhone();
  const [merge, setMerge] = useState(lines.length > 1);
  const target = [...data.people.filter((a) => a.friend && !a.blocked).map((a) => a.name), ...data.rooms.filter((r) => r.group).map((r) => r.id)];
  const parts = merge ? [{ t: 'bundle', text: `合并转发 · ${lines.length} 条消息`, lines: lines.map((l) => ({ who: name(l.who), text: gist(l.part) })) }] : lines.map((l) => l.part);
  return <Sheet title="转发给"><label><input type="checkbox" checked={merge} onChange={(e) => setMerge(e.target.checked)}/> 合并成一条聊天记录</label>
    {target.map((id) => <button className="pt-chat-row" key={id} onClick={() => void act('send', { id, parts }, () => { close(); desk.toast('good', '已转发'); })}><Face who={id}/>{data.rooms.find((r) => r.id === id && r.group)?.name || name(id)}</button>)}</Sheet>;
}

function Transfer({ id, line }: { id: string; line?: Line }) {
  const { data, close, name } = usePhone();
  const [index, pick] = useState(0), [amount, change] = useState(''), [note, write] = useState('');
  const balance = data.wallets[index];
  const [saving, wait] = useState(false);
  const received = line?.part?.t === 'money' ? line.part : null;
  const submit = async () => {
    wait(true);
    if (!await act('transfer', { id, path: balance?.path, ...(line ? { receive: line.id } : { sum: Number(amount), note }) }, close)) wait(false);
  };
  return <Sheet title={line ? '领取转账' : '转给 ' + name(id)}>
    <label>故事余额<select value={index} onChange={(e) => pick(Number(e.target.value))}>{data.wallets.map((w, i) => <option key={i} value={i}>{w.path.join(' / ')} · {w.value}</option>)}</select></label>
    {received ? <b>{received.sum} {received.text}</b> : <><input type="number" placeholder="金额" value={amount} onChange={(e) => change(e.target.value)}/><input placeholder="留言" value={note} onChange={(e) => write(e.target.value)}/></>}
    <small>只改动当前故事里选中的余额字段。</small>
    <Action disabled={saving || !balance || !line && !(Number(amount) > 0 && Number(amount) <= balance.value)} tap={() => void submit()}>{line ? '确认领取' : '确认转账'}</Action>
  </Sheet>;
}

function PhoneCall({ room }: { room: ChatRoom }) {
  const { data, name, close } = usePhone();
  const [start] = useState(Date.now), [now, time] = useState(Date.now);
  const [text, write] = useState(''), [busy, wait] = useState(false);
  const [history, log] = useState<Line[]>([]);
  const { id, group } = room;
  useEffect(() => {
    const timer = window.setInterval(() => time(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    const latest = data.rooms.find((r) => r.id === id);
    if (!latest?.size) return;
    let live = true;
    void call<{ lines: Line[] }>('lines', { id, count: latest.size }).then(({ lines }) => {
      if (live) log(lines.filter((l) => l.at >= start && l.part && !l.recalled));
    }).catch(error);
    return () => { live = false; };
  }, [id, data, start]);
  const secs = Math.floor((now - start) / 1000);
  const send = async (end: boolean) => {
    if (busy || !end && !text.trim()) return;
    if (end && !history.length && !text.trim()) { close(); return; }
    wait(true);
    const parts = end ? [{ t: 'call', way: 'voice', secs, end: 'done', text: text.trim() || '通话结束' }] : [{ t: 'voice', text, secs: Math.ceil(text.length / 4) }];
    if (await act('send', { id, parts, immediate: true })) { write(''); if (end) close(); }
    wait(false);
  };
  return <Sheet title="故事通话">
    <div className="pt-chat-dial">
      {!group && <Face who={id} size={72}/>}<b>{group ? room.name : name(id)}</b>
      <time>{String(Math.floor(secs / 60)).padStart(2, '0')}:{String(secs % 60).padStart(2, '0')}</time>
      <small>文字模拟通话 · 不使用麦克风</small>
    </div>
    <div className="pt-chat-transcript">{history.map((l) => <p key={l.id}><b>{name(l.who)}</b>　{l.part?.text || gist(l.part)}</p>)}</div>
    <textarea rows={2} disabled={busy} placeholder="写下你说的话" value={text} onChange={(e) => write(e.target.value)} onKeyDown={(e) => { if (!e.nativeEvent.isComposing && e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(false); } }}/>
    <div className="pt-chat-row"><button disabled={busy} className="pt-chat-end" onClick={() => void send(true)}><Icon name="call"/> 挂断</button><Action disabled={busy || !text.trim()} tap={() => void send(false)}>说话</Action></div>
  </Sheet>;
}

function Attach({ send, room }: { send(part: Part): void; room: ChatRoom }) {
  const { close, data, sheet } = usePhone();
  const [kind, setKind] = useState(''), [text, setText] = useState(''), [body, setBody] = useState('');
  const files = useRef<HTMLInputElement>(null);
  const choices: [string, IconName, string][] = [['picture','image','照片'], ['file','file','文件'], ['link','link','链接'], ['voice','sound','语音条'], ['place','city','位置'], ['person','me','名片'], ['poll','log','投票'], ['call','call','通话']];
  if (!room.group && data.wallets.length) choices.push(['money', 'gift', '转账']);
  const pack = (): Part => {
    if (kind === 'poll') return { t: 'poll', text, options: body.split(/\n/).map((s) => s.trim()).filter(Boolean) };
    if (kind === 'link') return { t: 'link', url: text, text: body };
    if (kind === 'voice') return { t: 'voice', text, secs: Math.ceil(text.length / 4) };
    return { t: kind === 'place' ? 'place' : 'person', text };
  };
  return <Sheet title={choices.find(([k]) => k === kind)?.[2] ?? '发送'}>
    <input hidden type="file" multiple ref={files} onChange={(e) => {
      const list = Array.from(e.target.files ?? []);
      if (!list.length) return;
      void (async () => { const parts = []; for (const file of list) parts.push(await upload(file)); await act('send', { id: room.id, parts }, close); })().catch(error);
    }}/>
    {!kind ? <div className="pt-chat-grid">{choices.map(([k, icon, label]) => <button key={k} onClick={() => {
      if (k === 'file' || k === 'picture') { files.current!.accept = k === 'file' ? '' : 'image/*'; files.current!.click(); }
      else if (k === 'call') sheet(<PhoneCall room={room}/>);
      else if (k === 'money') sheet(<Transfer id={room.id}/>);
      else setKind(k);
    }}><Icon name={icon} size={24}/>{label}</button>)}</div> : kind === 'person' ? data.people.filter((p) => p.friend).map((p) => <button className="pt-chat-row" key={p.name} onClick={() => send({ t: 'person', text: p.name })}><Face who={p.name}/>{p.name}</button>) : <>
      <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder={kind === 'link' ? 'https://' : kind === 'voice' ? '语音文字，点击语音条可展开' : kind === 'poll' ? '投票标题' : '地点名称'}/>
      {['link', 'poll'].includes(kind) && <textarea value={body} onChange={(e) => setBody(e.target.value)} placeholder={kind === 'link' ? '链接标题' : '每行一个选项'}/>}
      <Action disabled={!text.trim()} tap={() => send(pack())}>发送</Action>
    </>}
  </Sheet>;
}

function Stickers({ send }: { send(part: Part): void }) {
  const { data } = usePhone();
  const [word, setWord] = useState('');
  const add = async (files: File[]) => {
    for (const file of files) {
      const upload = await desk.link.upload(file, file.name);
      await desk.link.call('art.give', { upload, use: 'sticker', name: file.name.replace(/\.[^.]+$/, ''), who: '' });
    }
    await desk.sync();
  };
  return <Sheet title="表情"><input placeholder="搜索表情" value={word} onChange={(e) => setWord(e.target.value)}/>
    <div className="pt-chat-grid">{data.stickers.filter((s) => (s.name + s.who).includes(word)).map((s, i) => <button key={i} title={s.name} onClick={() => send({ t: 'sticker', text: s.name, src: s.src })}><ArtImage src={s.src} text={s.name} sticker/></button>)}</div>
    <div className="pt-chat-emoji">{Array.from('😀😂🥹🥰😋😎😴😳🤔😭😅🙃😮😶😡🥺😏😉😆😍👍👏🙏🤝💙💔✨🎉🌙🌸🍰☕').map((text) => <button key={text} onClick={() => send({ t: 'text', text })}>{text}</button>)}</div>
    <label>添加通用表情包<input type="file" multiple accept="image/*" onChange={(e) => void add(Array.from(e.target.files ?? [])).catch(error)}/></label>
  </Sheet>;
}

const summary = (l: Line) => l.recalled ? '消息已撤回' : l.note || gist(l.part);
const positions = new Map<string, number>();
export function Talk({ room, back }: { room: ChatRoom; back(): void }) {
  const { data, name, profile, sheet, close, typing, holding } = usePhone();
  const { id, flags, group, members } = room;
  const key = desk.get().story!.id + ':' + id;
  const music = useMusic(room, () => positions.delete(key));
  const [draft, setDraft] = useState(flags.draft ?? ''), [quote, quoteLine] = useState<Line>();
  const [query, find] = useState(''), [search, setSearch] = useState(false);
  const [count, show] = useState(50), [selected, select] = useState<number[]>([]);
  const [menu, setMenu] = useState(0);
  const box = useRef<HTMLDivElement>(null), input = useRef<HTMLTextAreaElement>(null);
  const anchor = useRef(0), press = useRef<number>(0), heldAt = useRef(0);
  const { value, problem } = useAsync(async () => room.size ? await call<{ lines: Line[]; more: boolean }>('lines', { id, count, query }) : { lines: [], more: false }, [id, count, query, data]);
  const lines = value?.lines ?? [];
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !value) return;
    if (anchor.current) { el.scrollTop = el.scrollHeight - anchor.current; anchor.current = 0; }
    else if (!query) el.scrollTop = positions.get(key) ?? el.scrollHeight;
  }, [value]);
  useEffect(() => {
    if (room.unread) void act('local', { id, read: Date.now() });
  }, [id, room.last?.id, room.unread]);
  useEffect(() => () => window.clearTimeout(press.current), []);
  const write = (text: string) => {
    setDraft(text);
    const now = Date.now();
    const bump = Boolean(text.trim() && now - heldAt.current >= 1500);
    if (bump) heldAt.current = now;
    void call('local', { id, draft: text, ...(bump ? { typing: true } : {}) }).catch(error);
  };
  const send = async (part?: Part) => {
    if (!part && !draft.trim()) return;
    const value = part ?? (/^https?:\/\/\S+$/i.test(draft.trim()) ? { t: 'link', url: draft.trim(), text: '' } : { t: 'text', text: draft });
    positions.delete(key);
    if (await act('send', { id, parts: [value], ...(quote ? { quote: quote.id } : {}) })) {
      close(); quoteLine(undefined);
      if (!part && input.current?.value === draft) write('');
      input.current?.focus();
    }
  };
  const talkName = group ? `${room.name} (${members.length})` : name(id);
  const detail = data.people.find((p) => p.name === id);
  return <section className="pt-chat-talk" data-wall={flags.wallpaper || ''}>
    <div className="pt-chat-head"><span className="pt-chat-back"><Tool icon="left" title="返回" tap={back}/></span>
      <button className="pt-chat-title" onClick={() => group ? sheet(<Info room={room}/>) : profile(id)}><b>{talkName}</b>
        {typing === id ? <small>正在输入…</small> : room.listen?.state === 'active' ? <small className="pt-chat-title-live">正在一起听 · {room.listen.song.text}</small> : !!detail?.status && <small>{detail.status}</small>}</button>
      <Tool icon="call" title="故事通话" tap={() => sheet(<PhoneCall room={room}/>)}/>
      <Tool icon="music" title="一起听" tap={music.queue}/>
      <Tool icon="search" title="搜索聊天记录" tap={() => { find(''); setSearch(!search); }}/>
      <Tool icon="more" title="聊天信息" tap={() => sheet(<Info room={room}/>)}/>
    </div>
    {music.player}
    {search && <input className="pt-chat-find" placeholder="搜索聊天记录" autoFocus value={query} onChange={(e) => find(e.target.value)}/>}
    {room.notice && <button className="pt-chat-notice" onClick={() => sheet(<Info room={room}/>)}><Icon name="sound" size={16}/>{room.notice}</button>}
    <div ref={box} className="pt-chat-board" onClick={() => setMenu(0)} onScroll={(e) => { const el = e.currentTarget; if (el.scrollHeight - el.clientHeight - el.scrollTop < 32) positions.delete(key); else positions.set(key, el.scrollTop); }}>
      {value?.more && <button className="pt-chat-earlier" onClick={() => { anchor.current = box.current!.scrollHeight - box.current!.scrollTop; show(count + 50); }}>查看更早消息</button>}
      {problem && <p role="alert">{problem}</p>}
      {value && !lines.length && <p className="pt-chat-time">{query ? '没有匹配的消息' : '开始聊天'}</p>}
      {lines.map((line, index) => {
        const prev = lines[index - 1];
        const own = line.who === ME, first = !prev || prev.born !== line.born || prev.clock !== line.clock || line.at - prev.at > 300000;
        const same = !first && prev?.who === line.who && !prev.recalled && prev.part;
        const quoted = lines.find((l) => l.id === line.quote);
        const mark = data.fav.some((l) => l.id === line.id);
        const author = room.nicks[line.who] || name(line.who);
        const toggle = () => select(selected.includes(line.id) ? selected.filter((v) => v !== line.id) : [...selected, line.id]);
        return <div key={line.id}>
          {first && <div className="pt-chat-time">{line.clock || `第 ${line.depth} 幕`}</div>}
          {line.recalled || !line.part ? <p className="pt-chat-time">{line.recalled ? `${author}撤回了一条消息` : line.note}</p> :
          <div className={`pt-chat-line${own ? ' pt-chat-mine' : ''}${same ? ' is-next' : ''}`}>
            <button className="pt-chat-author" aria-label={author} onClick={() => profile(line.who)}>{!same && <Face who={line.who} size={36}/>}</button>
            <div className="pt-chat-stack">
              {!own && group && !same && <small>{author}</small>}
              <div className="pt-chat-bubble" data-kind={line.part.t} onContextMenu={(e) => { e.preventDefault(); setMenu(line.id); }}
                onPointerDown={() => { press.current = window.setTimeout(() => setMenu(line.id), 490); }} onPointerUp={() => clearTimeout(press.current)} onPointerLeave={() => clearTimeout(press.current)} onPointerCancel={() => clearTimeout(press.current)}
                onClick={selected.length ? toggle : undefined}>
                {line.quote > 0 && <blockquote>{quoted ? `${name(quoted.who)}　${summary(quoted)}` : `引用消息 #${line.quote}`}</blockquote>}
                {line.part.t === 'money' ? <button className="pt-chat-song" disabled={own || !!line.taken.length || !data.wallets.length} onClick={() => sheet(<Transfer id={id} line={line}/>)}><Icon name="gift"/>{line.part.sum} {line.part.text} · {line.taken.length ? '已领取' : own ? '待领取' : '领取'}</button> : line.part.t === 'song' ? <button className="pt-chat-song" title={line.part.source ? "查看收听记录" : "一起听"} onClick={() => music.choose(line.id)}><Track song={line.part}/></button> : <Content part={line.part} line={line} who={line.who} listen={room.listen}/>}
              </div>
              {own && index === lines.length - 1 && <small>{Object.values(room.read).some((v) => v >= line.id) ? '已读' : holding ? <>等待连发… <button type="button" className="pt-chat-text" onClick={() => void act('flush', {})}>立即发</button></> : '已送达'}</small>}
              {menu === line.id && <div className="pt-chat-menu">
                <button onClick={() => { quoteLine(line); input.current?.focus(); }}>引用</button>
                <button onClick={() => void act('fav', line.id)}>{mark ? '取消收藏' : '收藏'}</button>
                <button onClick={() => sheet(<Forward lines={[line]}/>)}>转发</button>
                <button onClick={toggle}>多选</button>
                <button onClick={() => void desk.copyOut(summary(line))}>复制</button>
                {own ? line.part.t !== 'money' && <button onClick={() => void act('recall', { id: line.id })}>撤回</button> : <button onClick={() => void act('pat', { id, to: line.who })}>拍一拍</button>}
              </div>}
            </div>
            {selected.length ? <input type="checkbox" checked={selected.includes(line.id)} onChange={toggle}/> : <button className="pt-chat-context" aria-label="消息操作" onClick={(e) => { e.stopPropagation(); setMenu(menu === line.id ? 0 : line.id); }}><Icon name="more" size={16}/></button>}
          </div>}
        </div>;
      })}
    </div>
    {selected.length ? <div className="pt-chat-row"><Action tap={() => { sheet(<Forward lines={lines.filter((l) => selected.includes(l.id))}/>); select([]); }}>转发 {selected.length} 条</Action><button onClick={() => select([])}>取消</button></div> :
    <div className="pt-chat-composer">
      {quote && <div className="pt-chat-quote"><small>{summary(quote)}</small><Tool icon="close" title="取消引用" tap={() => quoteLine(undefined)}/></div>}
      {group && draft.endsWith('@') && <div className="pt-chat-menu">{members.filter((n) => n !== ME).map((n) => <button key={n} onClick={() => { write(draft + (room.nicks[n] || name(n)) + ' '); input.current?.focus(); }}>{name(n)}</button>)}</div>}
      <div className="pt-chat-input">
        <Tool icon="plus" title="更多功能" tap={() => sheet(<Attach send={send} room={room}/>)}/>
        <textarea ref={input} rows={1} placeholder="输入消息" value={draft} onChange={(e) => write(e.target.value)}
          onPaste={(e) => { const files = Array.from(e.clipboardData.files); if (files.length) { e.preventDefault(); void Promise.all(files.map(upload)).then((parts) => act('send', { id, parts })).catch(error); } }}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }}/>
        <Tool icon="smile" title="表情" tap={() => sheet(<Stickers send={send}/>)}/>
        <button className="pt-chat-send" disabled={!draft.trim()} aria-label="发送" onClick={() => void send()}><Icon name="send" size={18}/></button>
      </div>
    </div>}
  </section>;
}
