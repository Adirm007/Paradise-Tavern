import { useEffect, useRef, useState } from 'react';
import { Icon } from '../../ui/parts/Icon';
import { desk } from '../../ui/store/desk';
import type { CloudCommand, CloudState } from './cloud';
import { Action, Tool, act, call, type ChatRoom } from './parts';

type Mode = 'music' | 'podcast';

/** Listening follows the selected chat only while its player is on screen. Previewing never posts. */
export function Listening({ room, initial, stop }: { room: ChatRoom; initial: Mode; stop(): void }) {
  const [mode, setMode] = useState<Mode>(initial), [live, sync] = useState(false);
  const [player, show] = useState<CloudState>(), [problem, warn] = useState('');
  const [loading, wait] = useState(false);
  const reading = useRef(0), last = useRef(''), active = useRef(false), posting = useRef(false);
  const story = desk.get().story!.id;
  const update = async (action: CloudCommand = 'current', start = false) => {
    if (!active.current || (reading.current && action === 'current' && !start)) return;
    // User controls can arrive during a status poll. The bridge processes lines in order.
    const request = ++reading.current;
    if (action !== 'current' || start) wait(true);
    try {
      const v = await call<CloudState>('cloud', action);
      if (!active.current || request !== reading.current) return;
      show(v);
      warn('');
      if (!v.session) sync(false);
      else if (start && v.title.trim()) { last.current = ''; sync(true); }
    } catch (e) {
      if (active.current) { show(undefined); warn((e as Error).message); sync(false); }
    } finally {
      if (request === reading.current) { reading.current = 0; if (active.current) wait(false); }
    }
  };
  useEffect(() => {
    active.current = true;
    void update();
    const poll = () => { if (!document.hidden) void update(); };
    const interval = window.setInterval(poll, 3000);
    document.addEventListener('visibilitychange', poll);
    return () => { active.current = false; window.clearInterval(interval); document.removeEventListener('visibilitychange', poll); };
  }, []);
  const title = player?.title.trim() || '';
  const by = player?.artist || (mode === 'podcast' ? player?.album : '') || '';
  const playing = player?.state === 'Playing';
  useEffect(() => {
    if (!player?.session || !live || !title || !playing || posting.current || document.hidden || desk.get().story?.id !== story) return;
    const key = JSON.stringify([mode, title, by]);
    if (last.current === key) return;
    posting.current = true;
    void act('queue', { id: room.id, song: { t: 'song', text: title, by, source: mode } }).then((ok) => {
      posting.current = false;
      if (ok) last.current = key;
      else if (active.current) sync(false);
    });
  }, [live, player, mode, title, by, story, room.id, playing]);
  const has = (c: CloudCommand) => player?.session && player.controls.includes(c);
  const toggle = playing ? 'pause' : 'play';
  const podcast = mode === 'podcast';
  const status = playing ? '播放中' : player?.state === 'Paused' ? '已暂停' : player?.state === 'Stopped' ? '已停止' : '等待播放';
  return <div className="pt-chat-cloud">
    <div className="pt-chat-row">
      <i><Icon name={podcast ? 'sound' : 'music'} size={21}/></i>
      <span><b title={title}>{title || '网易云音乐'}</b><small title={by}>{[by, player?.session && status].filter(Boolean).join(' · ')}</small></span>
      {has('previous') && <Tool icon="fast" title={podcast ? '上一集' : '上一首'} tap={() => void update('previous')}/>}
      {(has(toggle) || has('toggle')) && <Tool icon={playing ? 'pause' : 'play'} title={playing ? '暂停' : '播放'} tap={() => void update(has(toggle) ? toggle : 'toggle')}/>}
      {has('next') && <Tool icon="fast" title={podcast ? '下一集' : '下一首'} tap={() => void update('next')}/>}
      <Tool icon="close" title="断开一起听" tap={stop}/>
    </div>
    {problem ? <p role="alert">{problem}</p> : !player ? <small>正在连接网易云音乐…</small> :
      !player.session || !title ? <div className="pt-chat-row"><span>请在网易云客户端登录并播放一首歌或一期播客。{live && <button className="pt-chat-text" onClick={() => sync(false)}>停止同步</button>}</span>
        {player.installed && <Action disabled={loading} tap={() => void update('launch')}>打开客户端</Action>}</div> :
      !live ? <><small>开启后会把正在播放的{podcast ? '节目名和主播' : '歌名和歌手'}发到本会话，{podcast ? '换集' : '切歌'}时更新。角色回复会用后台额度。离开聊天即停止同步。</small>
        <div className="pt-chat-row"><select aria-label="一起听类型" value={mode} onChange={(e) => setMode(e.target.value as Mode)}><option value="music">音乐</option><option value="podcast">播客</option></select>
          <Action disabled={loading} tap={() => void update('current', true)}>和{room.group ? '大家' : '对方'}一起听</Action></div></> :
      <div className="pt-chat-row"><small role="status">{playing ? '正在同步' : '播放后同步'}{podcast ? '播客' : '音乐'}</small>
        <button className="pt-chat-text" onClick={() => sync(false)}>停止同步</button></div>}
  </div>;
}
