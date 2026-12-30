import { useState } from 'react';
import { desk } from '../../ui/store/desk';
import { ME } from './world';
import { Action, Face, Pick, Row, Sheet, act, error, upload, usePhone, type ChatRoom } from './parts';

const split = (value: string) => value.split(/[、,，\n]+/).map((s) => s.trim()).filter(Boolean);
export function Add({ group = false, known = '' }: { group?: boolean; known?: string }) {
  const { data, open, close, go } = usePhone();
  const [name, setName] = useState(known), [note, setNote] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const choices = group ? data.people.filter((p) => p.friend && !p.blocked).map((p) => p.name) : data.names;
  return <Sheet title={group ? '发起群聊' : '添加朋友'}>
    <input placeholder={group ? '群聊名称' : '对方的名字'} value={name} onChange={(e) => setName(e.target.value)}/>
    {!group && <><input placeholder="验证消息" value={note} onChange={(e) => setNote(e.target.value)}/><Action disabled={!name.trim()} tap={() => void act('ask', { to: name, note }, () => { close(); desk.toast('good', '已发送好友申请'); })}>发送申请</Action></>}
    {choices.length > 0 && <><b>{group ? '选择群成员' : '故事里已经认识的人'}</b><Pick names={choices} selected={picked} set={setPicked}/></>}
    {group ? <Action disabled={!name.trim() || !picked.length} tap={() => void act<string>('group', { name, members: picked }, open)}>建群</Action> : <Action disabled={!name.trim() && !picked.length} tap={() => void act('add', Array.from(new Set([...picked, ...split(name)])), () => { close(); go('通讯录'); })}>直接加入通讯录</Action>}
  </Sheet>;
}

export function Profile({ who }: { who: string }) {
  const { data, name, user, open, sheet, close } = usePhone();
  const p = data.people.find((p) => p.name === who);
  const affinity = data.affinities?.find((a) => a.who === who);
  const life = data.life?.[who];
  const self = who === ME;
  const [remark, setRemark] = useState(p?.remark || ''), [tags, setTags] = useState(p?.tags.join('、') || '');
  const [star, setStar] = useState(Boolean(p?.star)), [confirm, setConfirm] = useState(false);
  const [me, setMe] = useState({ nick: p?.nick ?? '', status: p?.status ?? '', area: p?.area ?? '', sign: p?.sign ?? '', cover: p?.cover ?? 0 });
  return <Sheet title={self ? '编辑资料' : '详细资料'}>
    <div className="pt-chat-person"><Face who={who} size={64}/><div><b>{self ? user : name(who)}</b><small>{[p?.nick, p?.remark && who, p?.status, p?.area].filter(Boolean).join(' · ')}</small></div></div>
    <div className="pt-chat-row"><label className="pt-chat-text">更换头像<input hidden type="file" accept="image/*" onChange={(e) => { const f = e.target.files?.[0]; if (f) void desk.setPortrait(self ? user : who, f).catch(error); }}/></label>
      <button onClick={() => void desk.setPortrait(self ? user : who, null).catch(error)}>恢复原头像</button></div>
    {self ? <>
      {(['nick', 'status', 'area', 'sign'] as const).map((k) => <input key={k} placeholder={({ nick: '昵称', status: '状态', area: '地区', sign: '个性签名' })[k]} value={me[k]} onChange={(e) => setMe({ ...me, [k]: e.target.value })}/>)}
      <label>朋友圈封面<input type="file" accept="image/*" onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f).then((part) => { if ('file' in part) setMe({ ...me, cover: part.file! }); }).catch(error); }}/></label>
      <Action tap={() => void act('profile', me, close)}>保存资料</Action>
    </> : <>
      {p?.sign && <p>{p.sign}</p>}
      {affinity && <small>{affinity.field}：{affinity.value}（{affinity.min}~{affinity.max} · {affinity.path.join('.')}）</small>}
      {life?.threads?.length ? <small>近期日常：{life.threads.join('；')}</small> : null}
      {p?.friend ? <>
        <input placeholder="备注名" value={remark} onChange={(e) => setRemark(e.target.value)}/>
        <input placeholder="分组，用顿号分隔" value={tags} onChange={(e) => setTags(e.target.value)}/>
        <label><input type="checkbox" checked={star} onChange={(e) => setStar(e.target.checked)}/> 星标朋友</label>
        <Action tap={() => void act('label', { to: who, name: remark, tags: split(tags), star }, close)}>保存备注和分组</Action>
        <Row icon="chat" label="发消息" tap={() => open(who)}/>
        <Row icon="trash" label={confirm ? '确认删除好友' : '删除好友'} tap={() => confirm ? void act('delete', who, close) : setConfirm(true)}/>
      </> : <Action tap={() => sheet(<Add known={who}/>)}>添加朋友</Action>}
      <Row icon="shield" label={p?.blocked ? '解除拉黑' : '加入黑名单'} tap={() => void act('block', { to: who, on: !p?.blocked }, close)}/>
    </>}
  </Sheet>;
}

export function Contacts({ filter }: { filter: string }) {
  const { data, profile, name, sheet, open } = usePhone();
  const [tag, setTag] = useState('');
  const friends = data.people.filter((a) => a.friend || a.blocked).sort((a, b) => Number(b.star) - Number(a.star) || name(a.name).localeCompare(name(b.name), 'zh-Hans-CN'));
  const tags = [...new Set(friends.flatMap((p) => p.tags))];
  return <>
    <Row icon="plus" label="添加朋友" tap={() => sheet(<Add/>)}/>
    <Row icon="people" label="发起群聊" tap={() => sheet(<Add group/>)}/>
    {data.asks.filter((a) => a.state !== 'done').map((a) => <div key={a.id} className="pt-chat-row"><Face who={a.who === ME ? a.to : a.who}/><span>{name(a.who === ME ? a.to : a.who)}<small>{a.text}</small></span>{a.state === 'declined' ? '已婉拒' : a.who === ME ? '等待验证' : <><button onClick={() => void act('decline', a.id)}>婉拒</button><Action tap={() => void act('accept', a.id)}>通过</Action></>}</div>)}
    {tags.length > 0 && <select value={tag} onChange={(e) => setTag(e.target.value)}><option value="">全部分组</option>{tags.map((s) => <option key={s}>{s}</option>)}</select>}
    <h4>我的朋友　{friends.length}</h4>
    {friends.filter((p) => (!tag || p.tags.includes(tag)) && (p.name + p.remark + p.nick + p.tags.join()).toLowerCase().includes(filter)).map((p) => <div className="pt-chat-row" key={p.name}><button className="pt-chat-person" onClick={() => profile(p.name)}><Face who={p.name}/><span>{p.star && '★ '}{name(p.name)}<small>{p.blocked ? '已拉黑' : p.status || p.sign || p.tags.join(' · ')}</small></span></button>{p.friend && !p.blocked && <button className="pt-chat-text" onClick={() => open(p.name)}>发消息</button>}</div>)}
    {data.names.length > 0 && <Row icon="book" label="从故事中添加" tip={String(data.names.length)} tap={() => sheet(<Add/>)}/>}
  </>;
}

export function Info({ room: initial }: { room: ChatRoom }) {
  const { data, profile, name, close, go } = usePhone();
  const room = data.rooms.find((r) => r.id === initial.id) ?? initial;
  const { id, flags } = room;
  const [title, setTitle] = useState(room.name), [notice, setNotice] = useState(room.notice);
  const [nick, setNick] = useState(room.nicks[ME] ?? '');
  const [invite, setInvite] = useState('');
  return <Sheet title="聊天信息">
    {!room.group && <Row icon="me" label={name(id)} tap={() => profile(id)}/>}
    <label><input type="checkbox" checked={!!flags.pin} onChange={(e) => void act('local', { id, pin: e.target.checked })}/> 置顶聊天</label>
    <label><input type="checkbox" checked={!!flags.quiet} onChange={(e) => void act('local', { id, quiet: e.target.checked })}/> 消息免打扰</label>
    <select aria-label="聊天背景" value={flags.wallpaper || ''} onChange={(e) => void act('local', { id, wallpaper: e.target.value })}><option value="">默认背景</option><option value="dusk">暮色</option><option value="mist">薄雾</option></select>
    {room.group && <>
      <input value={title} placeholder="群名称" onChange={(e) => setTitle(e.target.value)}/>
      <textarea value={notice} placeholder="群公告" onChange={(e) => setNotice(e.target.value)}/>
      <input value={nick} placeholder="我的群昵称" onChange={(e) => setNick(e.target.value)}/>
      <Action tap={async () => { if (await act('room', { id, name: title, notice })) await act('nick', { id, value: nick }, close); }}>保存群资料</Action>
      <select value={invite} onChange={(e) => setInvite(e.target.value)}><option value="">邀请朋友进群</option>{data.people.filter((p) => p.friend && !room.members.includes(p.name)).map((p) => <option key={p.name} value={p.name}>{name(p.name)}</option>)}</select>
      {invite && <Action tap={() => void act('join', { id, to: invite }, () => setInvite(''))}>邀请</Action>}
      {room.members.map((n) => <div key={n} className="pt-chat-row"><Face who={n} size={30}/><span>{room.nicks[n] || name(n)}{n === room.owner && ' · 群主'}</span>{room.owner === ME && n !== ME && <button onClick={() => void act('leave', { id, to: n })}>移出</button>}</div>)}
      <Row icon="trash" label="退出群聊" tap={() => void act('leave', { id }, () => { close(); go('消息'); })}/>
    </>}
  </Sheet>;
}
