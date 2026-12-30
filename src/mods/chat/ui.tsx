import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ModSettings, StoryModView } from '../../shared/mods';
import { TIERS } from '../../shared/courier';
import { desk, useDesk } from '../../ui/store/desk';
import { AideLine } from '../../ui/parts/Aide';
import { Area, Button, Switch, useAsync } from '../../ui/parts/basic';
import { Icon, type IconName } from '../../ui/parts/Icon';
import { ModelPicker } from '../../ui/parts/Writer';
import type { CloudState } from './cloud';
import type { Snapshot, status } from './panel';
import { Action, Badge, Content, Context, Face, Group, Row, Sheet, Tool, act, call, error, usePhone, type ChatRoom } from './parts';
import { Add, Contacts, Profile } from './contacts';
import { Feed, Publish } from './feed';
import { Talk } from './talk';
import { Skins, SkinStyle } from './skins';
import { ME, gist } from './world';

type Status = ReturnType<typeof status>;
export const badge = (here: StoryModView) => (here.view as Status | undefined)?.unread ?? 0;
const DELAYS = [
  [0, '立即回复（不等待）'], [3, '3 秒'], [6, '6 秒'], [8, '8 秒（推荐）'], [12, '12 秒'], [15, '15 秒'], [20, '20 秒'],
] as const;

export function ChatSettings({ settings, set }: { settings: ModSettings; set(value: ModSettings): void }) {
  const courier = useDesk((s) => Boolean(s.library?.courier));
  const [rules, change] = useState(String(settings.rules ?? ''));
  const [affinityPath, setPath] = useState(String(settings.affinityPath ?? ''));
  const [affinityCap, setCap] = useState(String(Number(settings.affinityCap ?? 0) || ''));
  const parsedCap = Math.max(0, Math.floor(Number(affinityCap) || 0));
  const savedCap = Math.max(0, Math.floor(Number(settings.affinityCap ?? 0) || 0));
  const delay = Number(settings.delay ?? 8);
  const delayList = DELAYS.some(([v]) => v === delay) ? DELAYS : [...DELAYS, [delay, `${delay} 秒`] as const];
  return <div className="pt-chat-settings">
    <div className="pt-row">
      <label>幕间活动　<select value={String(settings.life)} onChange={(e) => set({ life: e.target.value })}><option value="quiet">安静 · 仅回应</option><option value="normal">日常</option><option value="busy">热闹</option></select></label>
      <label>连发合并等待　<select value={String(delay)} onChange={(e) => set({ delay: Number(e.target.value) })}>{delayList.map(([v, label]) => <option key={v} value={v}>{label}</option>)}</select></label>
    </div>
    <small className="pt-dim">发完消息后等待几秒再交给对方回复，期间继续打字会自动顺延，方便连发多句一次收到。</small>
    {courier ? <div className="pt-chat-models">
      <ModelPicker label="私聊模型" model={String(settings.model ?? '')} blank="跟随主笔模型" onChange={(model) => set({ model })} />
      <ModelPicker label="世界 / 群聊模型" model={String(settings.worldModel ?? '')} blank="跟随私聊模型" onChange={(worldModel) => set({ worldModel })} />
    </div> : <div className="pt-row">
      <label>私聊模型　<select value={String(settings.model ?? '')} onChange={(e) => set({ model: e.target.value })}><option value="">跟随主笔模型</option>{TIERS.map((tier) => <option key={tier.id} value={tier.id}>{tier.name}</option>)}</select></label>
      <label>世界/群聊模型　<select value={String(settings.worldModel ?? '')} onChange={(e) => set({ worldModel: e.target.value })}><option value="">跟随私聊模型</option>{TIERS.map((tier) => <option key={tier.id} value={tier.id}>{tier.name}</option>)}</select></label>
    </div>}
    <Switch label="允许通讯更新故事状态（转账与好感联动）" on={!!settings.state} onChange={(state) => set({ state })}/>
    {!!settings.state && <div className="pt-row">
      <label>好感联动　<select value={String(settings.affinity ?? 'smart')} onChange={(e) => set({ affinity: e.target.value })}>
        <option value="smart">自然智能（日常平滑蓄力 + 告白/深谈直通）</option>
        <option value="open">宽松自由（无单幕上限，按真实感情评判）</option>
        <option value="gentle">克制（较慢蓄力，单幕上限 4）</option>
        <option value="off">关闭</option>
      </select></label>
    </div>}
    {!!settings.state && String(settings.affinity ?? 'smart') !== 'off' && <details className="pt-chat-adv"><summary>高级好感对接（通用跨卡，默认全自动）</summary>
      <div className="pt-chat-adv-body">
        <label>单幕正向参考上限（0 = 跟随档位默认）<input type="number" min={0} max={100} placeholder="0（智能默认 12 / 宽松不限）" value={affinityCap} onChange={(e) => setCap(e.target.value)}/></label>
        <label>好感字段路径覆盖（留空全自动避开派生表）<input placeholder="例：角色列表.{name}.好感度" value={affinityPath} onChange={(e) => setPath(e.target.value)}/></label>
        <Button disabled={affinityPath === String(settings.affinityPath ?? '') && parsedCap === savedCap} onClick={() => set({ affinityPath: affinityPath.trim(), affinityCap: parsedCap })}>保存好感设置</Button>
      </div>
    </details>}
    <Skins settings={settings} set={set}/>
    <details><summary>自定义通讯规则（优先于内置活人准则）</summary><Area value={rules} onChange={change}/><Button disabled={rules === settings.rules} onClick={() => set({ rules })}>保存</Button></details>
  </div>;
}

/** Keeps active NetEase Cloud Music listen-together sessions silently synced even while switching rooms or closing the drawer. */
export function ChatWatch() {
  const storyId = useDesk((s) => s.story?.id ?? '');
  const state = useDesk((s) => s.story?.mods?.chat?.view as Status | undefined);
  const sessions = state?.listening ?? [];
  const key = JSON.stringify(sessions.map((s) => [s.room, s.mode, s.title, s.by]));
  const busy = useRef(false);
  useEffect(() => {
    if (!storyId || !sessions.length) return;
    let alive = true;
    const syncTrack = async () => {
      if (!alive || busy.current || document.hidden || desk.get().story?.id !== storyId) return;
      busy.current = true;
      try {
        const v = await call<CloudState>('cloud', 'current');
        if (!alive || !v?.session || v.state !== 'Playing' || !v.title.trim()) return;
        const title = v.title.trim();
        let changed = false;
        for (const item of sessions) {
          const by = v.artist || (item.mode === 'podcast' ? v.album : '') || '';
          if (item.title === title && item.by === by) continue;
          await call('listen.track', { id: item.room, song: { t: 'song', text: title, by, source: item.mode } });
          changed = true;
        }
        if (changed) void desk.sync();
      } catch {
        // Desktop player may be closed temporarily; never interrupt reading or chat.
      } finally {
        busy.current = false;
      }
    };
    const timer = window.setInterval(() => void syncTrack(), 3500);
    return () => { alive = false; window.clearInterval(timer); };
  }, [storyId, key]);
  return null;
}

function Preferences() {
  const { data, close } = usePhone();
  const [file, pick] = useState<File>();
  const [fields, map] = useState({ sender: '', peer: '', text: '', clock: '' });
  const bring = async () => {
    try {
      const raw = file ? JSON.parse(await file.text()) : null;
      await act<number>('import', { records: raw, fields }, (n) => { close(); desk.toast('good', `新导入 ${n} 条消息`); });
    } catch (e) { error(e as Error); }
  };
  const names: Record<string, string> = { none: '不接管', page: '整页并存', shared: '保留原界面', panel: '替换独立面板', bubble: '接管气泡格式' };
  return <Sheet title="原卡通讯">
    <label>本卡的处理方式<select value={data.card.override} onChange={(e) => void act('adapt', e.target.value)}>
      <option value="">自动 · {names[data.card.detected]}</option>
      {Object.entries(names).filter(([k]) => k !== 'shared').map(([v, label]) => <option value={v} key={v}>{label}</option>)}
    </select></label>
    <p>从原卡的状态或 JSON 文件导入聊天记录。按发送者、联系人、内容和时间识别，重复记录自动跳过。</p>
    <details><summary>指定原记录字段</summary>
      {(['sender','peer','text','clock'] as const).map((k) => <input key={k} value={fields[k]} onChange={(e) => map({ ...fields, [k]: e.target.value })} placeholder={{ sender: '发送者字段', peer: '联系人字段', text: '内容字段', clock: '时间字段' }[k]}/>)}
    </details>
    <input type="file" accept=".json" onChange={(e) => pick(e.target.files?.[0])}/>
    <Action tap={() => void bring()}>{file ? '导入聊天记录' : '从原卡状态读取'}</Action>
  </Sheet>;
}
function Me() {
  const { user, data, profile, sheet } = usePhone();
  const p = data.people.find((a) => a.name === ME);
  return <div className="pt-chat-me">
    <button className="pt-chat-person" onClick={() => profile(ME)}><Face who={ME} size={66}/><span><b>{p?.nick || user}</b><small>{p?.sign || '编辑我的资料'}</small></span><Icon name="right"/></button>
    <Row icon="star" label="我的收藏" tip={String(data.fav.length)} tap={() => sheet(<Sheet title="我的收藏"><Favorites/></Sheet>)}/>
    <Row icon="relay" label="原卡通讯与历史记录" tap={() => sheet(<Preferences/>)}/>
    <Row icon="palette" label="通讯主题" tap={() => { desk.drawer(null); desk.go({ at: 'mods' }); }}/>
    <AideLine mod="chat" doing="正在处理消息" idle={<small>后台空闲</small>}/>
  </div>;
}
function Favorites() {
  const { data, name } = usePhone();
  return data.fav.length ? data.fav.map((l) => <div className="pt-chat-fav" key={l.id}><small>{name(l.who)}　{l.clock}</small>{l.part && <Content part={l.part}/>}<button onClick={() => void act('fav', l.id)}>取消收藏</button></div>) : <p>长按或右键消息，即可加入收藏。</p>;
}
function Inbox({ current, filter }: { current: string; filter: string }) {
  const { name, data, open, sheet, typing } = usePhone();
  const list = data.rooms.filter((r) => (r.name + name(r.id) + gist(r.last?.part ?? null)).toLowerCase().includes(filter)).sort((a, b) => Number(!!b.flags.pin) - Number(!!a.flags.pin) || (b.last?.at ?? 0) - (a.last?.at ?? 0) || (b.last?.id ?? 0) - (a.last?.id ?? 0));
  return list.length ? list.map((r) => {
    const l = r.last, preview = l?.recalled ? '消息已撤回' : l?.note || (r.group && l ? name(l.who) + '：' : '') + gist(l?.part ?? null);
    return <button key={r.id} className="pt-chat-item" data-id={r.id} aria-current={r.id === current} onClick={() => open(r.id)}>
      {r.group ? <Group room={r}/> : <Face who={r.id} size={46}/>}
      <span><b>{r.group ? r.name : name(r.id)}{r.flags.pin && <Icon name="pin" size={14}/>}</b>
      <small>{typing === r.id ? '正在输入…' : r.flags.draft && current !== r.id ? <><em>[草稿] </em>{r.flags.draft}</> : preview}</small></span>
      <span><time>{l?.clock || (l ? `第${l.depth}幕` : '')}</time>{r.flags.quiet ? <Icon name="mute" size={15}/> : <Badge value={r.unread}/>}</span>
    </button>;
  }) : filter ? <div className="pt-chat-empty">没有匹配的会话</div> : <div className="pt-chat-empty"><Icon name="chat" size={45}/><b>还没有消息</b><p>从通讯录找个人聊聊吧</p><Action tap={() => sheet(<Add/>)}>添加朋友</Action></div>;
}

const tabs: [string, IconName][] = [['消息','chat'], ['通讯录','people'], ['朋友圈','feed'], ['同城','city'], ['我','me']];
export function ChatDrawer() {
  const story = useDesk((s) => s.story)!;
  const mod = story.mods!.chat!;
  const state = mod.view as Status;
  const { value: data, problem, again } = useAsync(() => call<Snapshot>('open'), [story.id, story.art, state?.mark]);
  const [tab, change] = useState('消息'), [id, choose] = useState(''), [filter, search] = useState('');
  const [full, expand] = useState(false), [popup, sheet] = useState<ReactNode>(null);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && popup) { e.stopImmediatePropagation(); sheet(null); }
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [popup]);
  if (!data || !state) return <div className="pt-chat-empty">{mod.problem || problem || '读取通讯录…'}{problem && <button onClick={again}>重试</button>}</div>;
  const person = (who: string) => data.people.find((p) => p.name === who);
  const name = (who: string) => who === ME ? '我' : person(who)?.remark || person(who)?.nick || who;
  const close = () => sheet(null);
  const go = (t: string) => { change(t); choose(''); search(''); close(); };
  const open = (s: string) => { change('消息'); choose(s); close(); };
  const profile = (who: string) => sheet(<Profile key={who} who={who}/>);
  const room: ChatRoom | undefined = data.rooms.find((r) => r.id === id) ?? (id && person(id)?.friend ? { id, name: id, group: false, members: [ME, id], owner: '', mine: true, notice: '', size: 0, nicks: {}, read: {}, flags: {}, songs: [], unread: 0, owed: [], listen: null, last: undefined } : undefined);
  const wide = tab === '消息' || tab === '通讯录';
  const requests = data.asks.filter((a) => a.to === ME && a.state === 'open').length;
  const byTab: Record<string, number> = { '消息': data.rooms.reduce((n, r) => n + (r.flags.quiet ? 0 : r.unread), 0), '通讯录': requests, '朋友圈': data.updates };
  return <Context.Provider value={{ data, user: story.user, name, open, profile, sheet, close, go, typing: state.typed, holding: Boolean(state.holding) }}>
    <div className={`pt-chat-app pt-chat-colors${full ? ' is-full' : ''}`}>
      <SkinStyle settings={mod.settings}/>
      <div className="pt-chat-shell" data-room={!!room} data-split={wide}>
        <nav className="pt-chat-nav" aria-label="通讯导航">{tabs.map(([t, icon]) => <button key={t} aria-current={t === tab} onClick={() => go(t)}><Icon name={icon} size={22}/><span>{t}</span><Badge value={byTab[t] ?? 0}/></button>)}</nav>
        <section className="pt-chat-home">
          <div className="pt-chat-head"><b>{tab === '消息' && state.app !== '通讯' ? state.app : tab}</b>
            {(tab === '朋友圈' || tab === '同城') && <><Tool icon="again" title="刷新动态" tap={() => void act('refresh', tab)}/><Tool icon="quill" title={tab === '同城' ? '发帖' : '发动态'} tap={() => sheet(<Publish city={tab === '同城'}/>)}/></>}
            {wide && <Tool icon="plus" title="发起会话" tap={() => sheet(<Sheet title="发起会话"><Row icon="me" label="添加朋友" tap={() => sheet(<Add/>)}/><Row icon="people" label="发起群聊" tap={() => sheet(<Add group/>)}/></Sheet>)}/>}
            <span className="pt-chat-expand"><Tool icon={full ? 'dock' : 'wide'} title={full ? '靠边' : '展开通讯'} tap={() => expand(!full)}/></span>
            <Tool icon="close" title="收起通讯" tap={() => desk.drawer(null)}/>
          </div>
          {wide && <label className="pt-chat-search"><Icon name="search" size={17}/><input type="search" placeholder="搜索" value={filter} onChange={(e) => search(e.target.value)}/></label>}
          <div className="pt-chat-scroll" key={tab}>
            {tab === '消息' && <Inbox current={id} filter={filter.toLowerCase()}/>}
            {tab === '通讯录' && <Contacts filter={filter.toLowerCase()}/>}
            {(tab === '朋友圈' || tab === '同城') && <Feed city={tab === '同城'}/>}
            {tab === '我' && <Me/>}
          </div>
        </section>
        {room ? <Talk key={room.id} room={room} back={() => choose('')}/> : wide && <div className="pt-chat-rest"><Icon name="chat" size={58}/><span>选择会话</span></div>}
        {popup && <div className="pt-chat-overlay" onClick={(e) => { if (e.target === e.currentTarget) close(); }}>{popup}</div>}
      </div>
      {!state.staffed && mod.aide?.state === 'out' && <AideLine mod="chat" doing="正在处理消息"/>}
    </div>
  </Context.Provider>;
}
