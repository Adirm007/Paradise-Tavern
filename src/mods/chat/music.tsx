import { useState } from 'react';
import type { Gift } from '../../shared/api';
import { Listening } from './listening';
import { kindOf } from '../../shared/art';
import { useAsync } from '../../ui/parts/basic';
import { Icon } from '../../ui/parts/Icon';
import { desk } from '../../ui/store/desk';
import { Action, Sheet, Tool, act, call, error, upload, usePhone, type ChatRoom } from './parts';
import { isPodcast, type Song } from './world';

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
function Queue({ id, choose }: { id: string; choose(value: Selection): void }) {
  const { data, name, close } = usePhone();
  const [url, link] = useState(''), [title, label] = useState('');
  const [episode, podcast] = useState(false), [by, credit] = useState('');
  const songs = data.rooms.find((r) => r.id === id)?.songs ?? [];
  const share = async (song: Omit<Song, 'by'>) => {
    await act<number>('queue', { id, song: { ...song, by: by.trim(), ...(episode ? { episode: true } : {}) } }, (number) => { choose(number); close(); });
  };
  const local = async (file: File) => {
    const part = await upload(file);
    if (!('file' in part)) throw new Error('请选择音频文件');
    await share({ t: 'song', text: file.name.replace(/\.[^.]+$/, ''), file: part.file });
  };
  return <Sheet title="一起听">
    <div className="pt-chat-kind" role="group" aria-label="分享音频类型">
      <button aria-pressed={!episode} onClick={() => podcast(false)}>音乐</button>
      <button aria-pressed={episode} onClick={() => podcast(true)}>播客</button>
    </div>
    <button className="pt-chat-row" onClick={() => { choose(episode ? 'podcast' : 'music'); close(); }}><Icon name={episode ? 'sound' : 'music'}/><span>网易云音乐<small>连接本机客户端 · 音乐和播客</small></span><Icon name="right"/></button>
    <input value={by} aria-label={episode ? '主播' : '歌手'} placeholder={episode ? '主播（选填）' : '歌手（选填）'} onChange={(e) => credit(e.target.value)}/>
    <label className="pt-chat-row"><Icon name={episode ? 'sound' : 'music'}/>本地音频<input hidden type="file" accept="audio/*" onChange={(e) => { const f = e.target.files?.[0]; if (f) void local(f).catch(error); }}/></label>
    {!!data.sounds.length && <select value="" aria-label="卡内音乐" onChange={(e) => void share({ t: 'song', text: e.target.value })}><option disabled value="">选择卡内音频</option>{data.sounds.map((s, i) => <option key={i}>{s.name}</option>)}</select>}
    <details><summary>分享链接</summary>
      <input value={title} placeholder={episode ? '节目名' : '歌名'} onChange={(e) => label(e.target.value)}/>
      <input type="url" value={url} placeholder="https://" onChange={(e) => link(e.target.value)}/>
      <small>允许域名中的音频直链可以播放，平台页面以链接分享。</small>
      <Action disabled={!URL.canParse(url) || !/^https?:\/\//i.test(url) || !title.trim()} tap={() => void share({ t: 'song', text: title.trim(), url })}>{episode ? '分享播客' : '点歌'}</Action>
    </details>
    <b>本会话歌单 · {songs.length}</b>
    {songs.map((v) => <button key={v.id} className="pt-chat-row" onClick={() => { choose(v.id); close(); }}><Track song={v.song}/><small>{v.song.source ? '网易云记录' : name(v.who) + '分享'}</small></button>)}
  </Sheet>;
}
export function useMusic(room: ChatRoom) {
  const { sheet, name } = usePhone();
  const [chosen, choose] = useState<Selection>(0);
  const index = room.songs.findIndex((s) => s.id === chosen);
  const item = room.songs[index], next = room.songs.find((s, i) => i > index && !s.song.source);
  const queue = () => sheet(<Queue id={room.id} choose={choose}/>);
  const player = typeof chosen === 'string' ? <Listening key={chosen} initial={chosen} room={room} stop={() => choose(0)}/> : item && <div className="pt-chat-music">
    <button className="pt-chat-song" onClick={queue}><Icon name={isPodcast(item.song) ? 'sound' : 'music'} size={17}/><span>{item.song.text}<small>{item.song.by || name(item.who) + '分享'} · {index+1}/{room.songs.length}</small></span></button>
    {item.song.source ? <button className="pt-chat-text" onClick={() => choose(isPodcast(item.song) ? 'podcast' : 'music')}>连接网易云当前播放</button> :
      <Player key={item.id} song={item.song} next={() => { if (next) choose(next.id); }}/>}
    {next && <Tool icon="fast" title={isPodcast(next.song) ? '下一集' : '下一首'} tap={() => choose(next.id)}/>}
    <Tool icon="close" title="结束一起听" tap={() => choose(0)}/>
  </div>;
  return { player, queue, choose };
}
