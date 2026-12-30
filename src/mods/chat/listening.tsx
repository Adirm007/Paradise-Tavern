import { useEffect, useRef, useState } from 'react';
import { Icon } from '../../ui/parts/Icon';
import { desk } from '../../ui/store/desk';
import type { CloudCommand, CloudState } from './cloud';
import { Action, Face, Tool, act, call, usePhone, type ChatRoom } from './parts';
import { ME } from './world';

type Mode = 'music' | 'podcast';

export function formatElapsed(startedAt: number, now: number): string {
  if (!startedAt) return '00:00';
  const secs = Math.max(0, Math.floor((now - startedAt) / 1000));
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function useClockTick(enabled: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!enabled) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [enabled]);
  return now;
}

/**
 * NetEase Cloud Music listen-together companion bar.
 * - Previewing never posts to chat.
 * - Clicking "邀请一起听" sends ONE invitation card and waits for acceptance.
 * - Once active, displays paired avatars, live elapsed duration, and real audio sampling badge;
 *   track switches sync silently in the background via the server hub even when minimized.
 */
export function Listening({ room, initial, stop, onChanged }: { room: ChatRoom; initial: Mode; stop(): void; onChanged?: () => void }) {
  const { name, listening } = usePhone();
  const session = room.listen && (room.listen.state === 'invited' || room.listen.state === 'active') ? room.listen : null;
  const liveInfo = listening.find((item) => item.room === room.id);
  const [mode, setMode] = useState<Mode>(session?.song.source ?? initial);
  const [player, show] = useState<CloudState>(), [problem, warn] = useState('');
  const [loading, wait] = useState(false);
  const reading = useRef(0), active = useRef(false);
  const now = useClockTick(session?.state === 'active');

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

  const peerLabel = room.group ? '大家' : name(room.id);
  const peerAvatar = room.group ? room.members.find((m) => m !== ME) ?? room.id : room.id;

  const invite = async () => {
    if (!player?.session || !player.title.trim()) return;
    wait(true);
    const curTitle = player.title.trim();
    const curBy = player.artist || (mode === 'podcast' ? player.album : '') || '';
    const ok = await act('listen.invite', { id: room.id, song: { t: 'song', text: curTitle, by: curBy, source: mode } }, () => {
      onChanged?.();
      desk.toast('good', `已向${peerLabel}发出一起听邀请`);
    });
    if (active.current) wait(false);
    if (!ok) return;
  };

  const end = async () => {
    wait(true);
    const wasInvited = session?.state === 'invited';
    await act<{ cancelled?: boolean } | null>('listen.end', { id: room.id }, (res) => {
      onChanged?.();
      desk.toast('info', (res?.cancelled ?? wasInvited) ? '已取消一起听邀请' : `已结束与${peerLabel}的一起听`);
    });
    if (active.current) { wait(false); stop(); }
  };

  const audioBadge = (() => {
    if (session?.state !== 'active') return null;
    const st = liveInfo?.audioState;
    if (st === 'ready') return <em className="pt-chat-audio-tag is-ready" title="已采集网易云真实音频片段供角色收听">真听就绪</em>;
    if (st === 'capturing') return <em className="pt-chat-audio-tag" title="正在采集网易云进程音频">采音中…</em>;
    if (st === 'silent') return <em className="pt-chat-audio-tag is-dim" title="当前暂停或静音">未出声</em>;
    if (st === 'off') return <em className="pt-chat-audio-tag is-dim" title="已在通讯设置中关闭真实音频采样">仅曲目</em>;
    return null;
  })();

  return <div className={`pt-chat-cloud${session?.state === 'active' ? ' is-live' : ''}`}>
    <div className="pt-chat-row">
      {session?.state === 'active' ? <span className="pt-chat-pair" aria-hidden="true"><Face who={ME} size={26}/><Face who={peerAvatar} size={26}/></span> : <i><Icon name={podcast ? 'sound' : 'music'} size={21}/></i>}
      <span><b title={title}>{title || '网易云音乐'}</b><small title={by}>{[by, player?.session && status].filter(Boolean).join(' · ')}</small></span>
      {has('previous') && <Tool icon="fast" title={podcast ? '上一集' : '上一首'} tap={() => void update('previous')}/>}
      {(has(toggle) || has('toggle')) && <Tool icon={playing ? 'pause' : 'play'} title={playing ? '暂停' : '播放'} tap={() => void update(has(toggle) ? toggle : 'toggle')}/>}
      {has('next') && <Tool icon="fast" title={podcast ? '下一集' : '下一首'} tap={() => void update('next')}/>}
      {session ? <Tool icon="close" title={session.state === 'invited' ? '取消邀请' : '结束一起听'} tap={() => void end()}/> : <Tool icon="close" title="断开一起听" tap={stop}/>}
    </div>
    {problem ? <p role="alert">{problem}</p> : !player ? <small>正在连接网易云音乐…</small> :
      session?.state === 'active' ? <div className="pt-chat-row pt-chat-live-meta">
        <small role="status"><span className="pt-chat-live-dot" aria-hidden="true"/>正在与{peerLabel}一起听 · {formatElapsed(session.startedAt || session.at, now)}{session.history.length > 1 ? ` · 第 ${session.history.length} 首` : ''}</small>
        <span className="pt-chat-live-actions">{audioBadge}<button type="button" className="pt-chat-end-chip" disabled={loading} onClick={() => void end()}>结束一起听</button></span>
      </div> :
      session?.state === 'invited' ? <div className="pt-chat-row pt-chat-live-meta">
        <small role="status">已向{peerLabel}发出邀请，等待对方同意…</small>
        <button type="button" className="pt-chat-text" disabled={loading} onClick={() => void end()}>取消邀请</button>
      </div> :
      !player.session || !player.title.trim() ? <div className="pt-chat-row"><span>请在网易云客户端登录并播放一首歌或一期播客。</span>
        {player.installed && <Action disabled={loading} tap={() => void update('launch')}>打开客户端</Action>}</div> :
      <><small>发出邀请需对方同意才开始；生效后自动真听采音、静默切歌不刷屏，直到你主动结束。</small>
        <div className="pt-chat-row"><select aria-label="一起听类型" value={mode} onChange={(e) => setMode(e.target.value as Mode)}><option value="music">音乐</option><option value="podcast">播客</option></select>
          <Action disabled={loading} tap={() => void invite()}>邀请{peerLabel}一起听</Action></div></>}
  </div>;
}
