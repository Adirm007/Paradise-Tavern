import { useEffect, useRef, useState } from 'react';
import { Icon } from '../../ui/parts/Icon';
import type { CloudCommand, CloudState } from './cloud';
import { Action, Tool, act, call, usePhone, type ChatRoom } from './parts';

type Mode = 'music' | 'podcast';

/**
 * NetEase Cloud Music listen-together bar.
 * - Previewing never posts to chat.
 * - Clicking "邀请一起听" sends ONE invitation card and waits for the contact to accept.
 * - Once active, track switches sync silently via `listen.track` without posting new bubbles or notices,
 *   continuing seamlessly until the player explicitly ends listen-together.
 */
export function Listening({ room, initial, stop }: { room: ChatRoom; initial: Mode; stop(): void }) {
  const { name } = usePhone();
  const session = room.listen && (room.listen.state === 'invited' || room.listen.state === 'active') ? room.listen : null;
  const [mode, setMode] = useState<Mode>(session?.song.source ?? initial);
  const [player, show] = useState<CloudState>(), [problem, warn] = useState('');
  const [loading, wait] = useState(false);
  const reading = useRef(0), active = useRef(false);

  useEffect(() => {
    if (session?.song.source) setMode(session.song.source);
  }, [session?.song.source]);

  const update = async (action: CloudCommand = 'current') => {
    if (!active.current || (reading.current && action === 'current')) return;
    const request = ++reading.current;
    if (action !== 'current') wait(true);
    try {
      const v = await call<CloudState>('cloud', action);
      if (!active.current || request !== reading.current) return;
      show(v);
      warn('');
    } catch (e) {
      if (active.current) { show(undefined); warn((e as Error).message); }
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

  const title = player?.title.trim() || session?.song.text || '';
  const by = player?.artist || (mode === 'podcast' ? player?.album : '') || session?.song.by || '';
  const playing = player?.state === 'Playing';
  const has = (c: CloudCommand) => player?.session && player.controls.includes(c);
  const toggle = playing ? 'pause' : 'play';
  const podcast = mode === 'podcast';
  const status = playing ? '播放中' : player?.state === 'Paused' ? '已暂停' : player?.state === 'Stopped' ? '已停止' : '等待播放';

  const invite = async () => {
    if (!player?.session || !player.title.trim()) return;
    wait(true);
    const curTitle = player.title.trim();
    const curBy = player.artist || (mode === 'podcast' ? player.album : '') || '';
    await act('listen.invite', { id: room.id, song: { t: 'song', text: curTitle, by: curBy, source: mode } });
    if (active.current) wait(false);
  };

  const end = async () => {
    wait(true);
    await act('listen.end', { id: room.id });
    if (active.current) { wait(false); stop(); }
  };

  const peerLabel = room.group ? '大家' : name(room.id);

  return <div className="pt-chat-cloud">
    <div className="pt-chat-row">
      <i><Icon name={podcast ? 'sound' : 'music'} size={21}/></i>
      <span><b title={title}>{title || '网易云音乐'}</b><small title={by}>{[by, player?.session && status].filter(Boolean).join(' · ')}</small></span>
      {has('previous') && <Tool icon="fast" title={podcast ? '上一集' : '上一首'} tap={() => void update('previous')}/>}
      {(has(toggle) || has('toggle')) && <Tool icon={playing ? 'pause' : 'play'} title={playing ? '暂停' : '播放'} tap={() => void update(has(toggle) ? toggle : 'toggle')}/>}
      {has('next') && <Tool icon="fast" title={podcast ? '下一集' : '下一首'} tap={() => void update('next')}/>}
      {session ? <Tool icon="close" title={session.state === 'invited' ? '取消邀请' : '结束一起听'} tap={() => void end()}/> : <Tool icon="close" title="断开一起听" tap={stop}/>}
    </div>
    {problem ? <p role="alert">{problem}</p> : !player ? <small>正在连接网易云音乐…</small> :
      session?.state === 'active' ? <div className="pt-chat-row">
        <small role="status">正在与{peerLabel}一起听{podcast ? '播客' : '音乐'} · 切歌静默同步，可随时聊天</small>
        <button className="pt-chat-text" disabled={loading} onClick={() => void end()}>结束一起听</button>
      </div> :
      session?.state === 'invited' ? <div className="pt-chat-row">
        <small role="status">已向{peerLabel}发出一起听邀请，等待对方同意…</small>
        <button className="pt-chat-text" disabled={loading} onClick={() => void end()}>取消邀请</button>
      </div> :
      !player.session || !player.title.trim() ? <div className="pt-chat-row"><span>请在网易云客户端登录并播放一首歌或一期播客。</span>
        {player.installed && <Action disabled={loading} tap={() => void update('launch')}>打开客户端</Action>}</div> :
      <><small>发出邀请后需对方同意才开始一起听。开启后切歌静默同步，不会往聊天里刷屏，直到你主动结束。</small>
        <div className="pt-chat-row"><select aria-label="一起听类型" value={mode} onChange={(e) => setMode(e.target.value as Mode)}><option value="music">音乐</option><option value="podcast">播客</option></select>
          <Action disabled={loading} tap={() => void invite()}>邀请{peerLabel}一起听</Action></div></>}
  </div>;
}
