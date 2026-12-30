import { useState } from 'react';
import type { Gift } from '../../shared/api';
import { formatElapsed, Listening, useClockTick } from './listening';
import { kindOf } from '../../shared/art';
import { useAsync } from '../../ui/parts/basic';
import { Icon } from '../../ui/parts/Icon';
import { desk } from '../../ui/store/desk';
import { Action, Face, Sheet, Tool, act, call, error, upload, usePhone, type ChatRoom } from './parts';
import { isPodcast, ME, type Song } from './world';

export function Track({ song }: { song: Song }) {
  return <><Icon name={isPodcast(song) ? 'sound' : 'music'}/><span>{isPodcast(song) && '播客 · '}{song.text}{song.by && ' · ' + song.by}</span></>;
}
function Player({ song, next }: { song: Song; next?: () => void }) {
  const { data } = usePhone();
  const card = data.sounds.find((s) => s.name === song.text);
  const { value, problem } = useAsync(async () => {
    if (song.source) return '';
    if (song.file) return desk.gift(await call<Gift>('file', song.file));
    if (card && !song.url) return desk.art.open(card.src, { sound: true });
    if (song.url && kindOf(song.url) === 'audio' && data.domains.includes(new URL(song.url).origin)) return desk.art.open(song.url, { sound: true });
    return '';
  }, [song.source, song.file, card?.src, song.url]);
  const [bad, lost] = useState(false);
  if (song.source) return <small>网易云收听记录，请在客户端选播。</small>;
  return <div className="pt-chat-player">
    {value && !bad ? <audio aria-label={song.text} autoPlay controls src={value} onEnded={next} onError={() => lost(true)}/> :
      <>{(bad || problem) && <span>{problem || '音频无法播放'}</span>}
        {song.url ? <button className="pt-chat-url" onClick={() => void desk.openLink(song.url!)}>打开原链接</button> :
          !bad && !problem && <span>{value === '' ? '没有匹配的音源' : '读取音频…'}</span>}</>}
  </div>;
}
export function Solo({ song }: { song: Song }) {
  const [show, play] = useState(false);
  return <><button className="pt-chat-song" onClick={() => play(!show)}><Track song={song}/></button>{show && <Player song={song}/>}</>;
}

type Selection = number | 'music' | 'podcast';
function Queue({ room, choose, onChanged }: { room: ChatRoom; choose(value: Selection): void; onChanged?: () => void }) {
  const { data, name, close } = usePhone();
  const [url, link] = useState(''), [title, label] = useState('');
  const [episode, podcast] = useState(false), [by, credit] = useState('');
  const [shareOnly, setShareOnly] = useState(false);
  const { id } = room;
  const peerLabel = room.group ? '大家' : name(room.id);
  const session = room.listen && (room.listen.state === 'invited' || room.listen.state === 'active') ? room.listen : null;
  const songs = data.rooms.find((r) => r.id === id)?.songs ?? [];
  const pick = async (raw: Omit<Song, 'by'>) => {
    const song: Song = { ...raw, by: by.trim(), ...(episode ? { episode: true } : {}) };
    if (shareOnly) {
      await act<number>('queue', { id, song }, (number) => { choose(number); onChanged?.(); close(); });
      return;
    }
    if (session) {
      // Already in an active/invited listen-together session: silently switch track without posting a chat bubble.
      await act('listen.track', { id, song }, () => { choose(0); close(); desk.toast('info', `已切到「${song.text}」`); });
      return;
    }
    await act<number>('listen.invite', { id, song }, () => { choose(0); onChanged?.(); close(); desk.toast('good', `已向${peerLabel}发出一起听邀请`); });
  };
  const local = async (file: File) => {
    const part = await upload(file);
    if (!('file' in part)) throw new Error('请选择音频文件');
    await pick({ t: 'song', text: file.name.replace(/\.[^.]+$/, ''), file: part.file });
  };
  return <Sheet title={session ? '一起听 · 切歌' : '一起听'}>
    <div className="pt-chat-kind" role="group" aria-label="分享音频类型">
      <button aria-pressed={!episode} onClick={() => podcast(false)}>音乐</button>
      <button aria-pressed={episode} onClick={() => podcast(true)}>播客</button>
    </div>
    {!session && <label className="pt-chat-row"><input type="checkbox" checked={shareOnly} onChange={(e) => setShareOnly(e.target.checked)}/><span>仅分享单曲到聊天（不发起一起听邀请）</span></label>}
    <button className="pt-chat-row" onClick={() => { choose(episode ? 'podcast' : 'music'); close(); }}><Icon name={episode ? 'sound' : 'music'}/><span>网易云音乐<small>连接本机客户端 · 邀请后静默切歌</small></span><Icon name="right"/></button>
    <input value={by} aria-label={episode ? '主播' : '歌手'} placeholder={episode ? '主播（选填）' : '歌手（选填）'} onChange={(e) => credit(e.target.value)}/>
    <label className="pt-chat-row"><Icon name={episode ? 'sound' : 'music'}/>{session ? '切歌（本地音频）' : shareOnly ? '分享本地音频' : '本地音频邀请一起听'}<input hidden type="file" accept="audio/*" onChange={(e) => { const f = e.target.files?.[0]; if (f) void local(f).catch(error); }}/></label>
    {!!data.sounds.length && <select value="" aria-label="卡内音乐" onChange={(e) => void pick({ t: 'song', text: e.target.value })}><option disabled value="">选择卡内音频</option>{data.sounds.map((s, i) => <option key={i}>{s.name}</option>)}</select>}
    <details><summary>分享链接</summary>
      <input value={title} placeholder={episode ? '节目名' : '歌名'} onChange={(e) => label(e.target.value)}/>
      <input type="url" value={url} placeholder="https://" onChange={(e) => link(e.target.value)}/>
      <small>允许域名中的音频直链可以播放，平台页面以链接分享。</small>
      <Action disabled={!URL.canParse(url) || !/^https?:\/\//i.test(url) || !title.trim()} tap={() => void pick({ t: 'song', text: title.trim(), url })}>{session ? '切到这首' : shareOnly ? (episode ? '分享播客' : '点歌') : '邀请一起听'}</Action>
    </details>
    {!!songs.length && <>
      <b>本会话歌单 · {songs.length}</b>
      {songs.map((v) => <button key={v.id} className="pt-chat-row" onClick={() => {
        if (session && !v.song.source) void act('listen.track', { id, song: v.song }, () => { choose(0); close(); });
        else { choose(v.id); close(); }
      }}><Track song={v.song}/><small>{v.song.source ? '网易云记录' : name(v.who) + '分享'}</small></button>)}
    </>}
  </Sheet>;
}
export function useMusic(room: ChatRoom, onChanged?: () => void) {
  const { sheet, name } = usePhone();
  const [chosen, choose] = useState<Selection>(0);
  const session = room.listen && (room.listen.state === 'invited' || room.listen.state === 'active') ? room.listen : null;
  const now = useClockTick(Boolean(session && !session.song.source && session.state === 'active'));
  const index = room.songs.findIndex((s) => s.id === chosen);
  const item = room.songs[index], next = room.songs.find((s, i) => i > index && !s.song.source);
  const peerLabel = room.group ? '大家' : name(room.id);
  const peerAvatar = room.group ? room.members.find((m) => m !== ME) ?? room.id : room.id;
  const queue = () => sheet(<Queue room={room} choose={choose} onChanged={onChanged}/>);
  const endSession = () => void act<{ cancelled?: boolean } | null>('listen.end', { id: room.id }, (res) => {
    choose(0);
    onChanged?.();
    desk.toast('info', (res?.cancelled ?? session?.state === 'invited') ? '已取消一起听邀请' : `已结束与${peerLabel}的一起听`);
  });

  let player = null;
  if (typeof chosen === 'string' || session?.song.source) {
    const mode = typeof chosen === 'string' ? chosen : session!.song.source!;
    player = <Listening key={`${room.id}:${mode}`} initial={mode} room={room} stop={() => choose(0)} onChanged={onChanged}/>;
  } else if (session) {
    const nextLocal = room.songs.find((s) => !s.song.source && s.song.text !== session.song.text);
    const liveMeta = session.state === 'invited'
      ? `已邀请${peerLabel}，等待同意…`
      : `与${peerLabel}一起听 · ${formatElapsed(session.startedAt || session.at, now)}${session.song.by ? ' · ' + session.song.by : ''}`;
    player = <div className={`pt-chat-music${session.state === 'active' ? ' is-live' : ''}`}>
      {session.state === 'active' && <span className="pt-chat-pair" aria-hidden="true"><Face who={ME} size={24}/><Face who={peerAvatar} size={24}/></span>}
      <button className="pt-chat-song" onClick={queue}><Icon name={isPodcast(session.song) ? 'sound' : 'music'} size={17}/><span>{session.song.text}<small>{liveMeta}</small></span></button>
      {session.state === 'active' && <Player key={`${session.id}:${session.song.text}:${session.song.file ?? ''}`} song={session.song} next={nextLocal ? () => void act('listen.track', { id: room.id, song: nextLocal.song }) : undefined}/>}
      {session.state === 'active' && nextLocal && <Tool icon="fast" title={isPodcast(nextLocal.song) ? '下一集' : '下一首'} tap={() => void act('listen.track', { id: room.id, song: nextLocal.song })}/>}
      <Tool icon="close" title={session.state === 'invited' ? '取消邀请' : '结束一起听'} tap={endSession}/>
    </div>;
  } else if (item) {
    player = <div className="pt-chat-music">
      <button className="pt-chat-song" onClick={queue}><Icon name={isPodcast(item.song) ? 'sound' : 'music'} size={17}/><span>{item.song.text}<small>{item.song.by || name(item.who) + '分享'} · {index + 1}/{room.songs.length}</small></span></button>
      {item.song.source ? <button className="pt-chat-text" onClick={() => choose(isPodcast(item.song) ? 'podcast' : 'music')}>连接网易云当前播放</button> :
        <Player key={item.id} song={item.song} next={() => { if (next) choose(next.id); }}/>}
      {next && <Tool icon="fast" title={isPodcast(next.song) ? '下一集' : '下一首'} tap={() => choose(next.id)}/>}
      <Tool icon="close" title="结束一起听" tap={() => choose(0)}/>
    </div>;
  }
  return { player, queue, choose };
}
