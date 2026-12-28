import { useState } from 'react';
import { Icon } from '../../ui/parts/Icon';
import { desk } from '../../ui/store/desk';
import { Action, ArtImage, Content, Face, FilePart, Pick, Sheet, Tool, act, error, upload, usePhone } from './parts';
import { ME, gist, scopeOf, type Part, type Post, type Scope } from './world';

const scopes = { all: '全部好友', only: '仅谁可见', not: '不给谁看', self: '仅自己' };
export function Publish({ city }: { city: boolean }) {
  const { data, close } = usePhone();
  const [text, write] = useState(''), [title, head] = useState(''), [board, channel] = useState(''), [anon, mask] = useState(false);
  const [parts, add] = useState<Part[]>([]), [place, locate] = useState(''), [url, address] = useState('');
  const [how, scope] = useState<Scope['how']>('all'), [names, select] = useState<string[]>([]);
  const [busy, wait] = useState(false);
  const files = async (list: File[]) => {
    wait(true);
    try {
      for (const file of list) {
        const part = await upload(file);
        const item: Part = file.type.startsWith('audio/') && 'file' in part ? { t: 'song', text: file.name, by: '', file: part.file } : part;
        add((p) => [...p, item]);
      }
    } catch (e) { error(e as Error); } finally { wait(false); }
  };
  const submit = async () => {
    wait(true);
    const body = { text, parts: url.trim() ? [...parts, { t: 'link', text: '', url: url.trim() }] : parts, place, title, board, anon, scope: { how, names } };
    if (!await act(city ? 'thread' : 'moment', body, close)) wait(false);
  };
  return <Sheet title={city ? '发帖' : '发动态'}>
    {city && <><input placeholder="帖子标题" value={title} onChange={(e) => head(e.target.value)}/>
      <input placeholder="版块，默认发布到广场" list="pt-chat-boards" value={board} onChange={(e) => channel(e.target.value)}/>
      <datalist id="pt-chat-boards">{Array.from(new Set(data.posts.map((p) => p.board).filter(Boolean))).map((s) => <option key={s}>{s}</option>)}</datalist></>}
    <textarea rows={4} placeholder="说点什么…" value={text} onChange={(e) => write(e.target.value)}/>
    {parts.map((p, i) => <div className="pt-chat-row" key={i}><span>{gist(p)} {p.t === 'picture' && p.text}</span><Tool icon="close" title="移除" tap={() => add(parts.filter((_, j) => j !== i))}/></div>)}
    <label className="pt-chat-row"><Icon name="image"/>照片或音频<input hidden multiple type="file" accept="image/*,audio/*" onChange={(e) => void files(Array.from(e.target.files ?? []))}/></label>
    {!!data.sounds.length && <select aria-label="分享音乐" value="" onChange={(e) => add([...parts, { t: 'song', text: e.target.value, by: '' }])}><option disabled value="">分享音乐</option>{data.sounds.map((s, i) => <option key={i}>{s.name}</option>)}</select>}
    <input type="url" placeholder="添加链接" value={url} onChange={(e) => address(e.target.value)}/>
    <input placeholder="所在位置" value={place} onChange={(e) => locate(e.target.value)}/>
    {city ? <label><input type="checkbox" checked={anon} onChange={(e) => mask(e.target.checked)}/> 匿名发布</label> :
      <><select aria-label="谁可以看" value={how} onChange={(e) => scope(e.target.value as Scope['how'])}>{Object.entries(scopes).map(([v, s]) => <option key={v} value={v}>{s}</option>)}</select>
        {(how === 'only' || how === 'not') && <Pick names={data.people.filter((p) => p.friend && !p.blocked).map((p) => p.name)} selected={names} set={select}/>}</>}
    <Action disabled={busy || (!text.trim() && !parts.length && !url.trim()) || (city && !title.trim())} tap={() => void submit()}>发布</Action>
  </Sheet>;
}

function Reply({ id, city, to }: { id: number; city: boolean; to: string }) {
  const { close, data } = usePhone();
  const [text, write] = useState(''), [anon, mask] = useState(false), [sticker, stick] = useState('');
  return <Sheet title={to ? '回复 ' + to : city ? '回帖' : '评论'}>
    <textarea autoFocus rows={3} placeholder="写下回复…" value={text} onChange={(e) => write(e.target.value)}/>
    {!!data.stickers.length && <select aria-label="表情" value={sticker} onChange={(e) => stick(e.target.value)}><option value="">添加表情</option>{data.stickers.map((s, i) => <option key={i}>{s.name}</option>)}</select>}
    {city && <label><input type="checkbox" checked={anon} onChange={(e) => mask(e.target.checked)}/> 匿名回复</label>}
    <Action disabled={!text.trim() && !sticker} tap={() => void act('comment', { id, text, anon, sticker }, close)}>发送</Action>
  </Sheet>;
}
function PostView({ post: p }: { post: Post }) {
  const { name, profile, sheet } = usePhone();
  const city = p.kind === 'thread', vis = scopeOf(p.vis);
  const author = (c: { who: string; alias: string }) => c.alias || name(c.who);
  const reply = (id: number, to = '') => sheet(<Reply id={id} to={to} city={city}/>);
  const photos = p.parts.filter((v) => v.t === 'picture');
  const like = (item: { id: number; likes: string[] }) => <button aria-label="赞" aria-pressed={item.likes.includes(ME)} onClick={() => void act('like', { id: item.id })}><Icon name="heart" size={item === p ? 17 : 14}/>{item.likes.length || ''}</button>;
  const remove = (id: number) => <button onClick={async () => {
    if (await desk.confirm({ title: '删除', body: '确定删除这条内容？', yes: '删除', danger: true }) !== null) await act('remove', { id });
  }}>删除</button>;
  return <article className={city ? 'pt-chat-thread' : 'pt-chat-post'}>
    <button className="pt-chat-by" disabled={!!p.alias} onClick={() => profile(p.who)}>{p.alias ? <Icon name="mask" size={34}/> : <Face who={p.who}/>}</button>
    <div>
      <header><button disabled={!!p.alias} onClick={() => profile(p.who)}>{author(p)}</button>{city && <small>#{p.board}</small>}</header>
      {p.title && <b>{p.title}</b>}
      {p.text && <p><Content part={{ t: 'text', text: p.text }}/></p>}
      {!!photos.length && <div className="pt-chat-photos" data-count={photos.length}>{photos.map((part, i) => <Content part={part} key={i}/>)}</div>}
      {p.parts.filter((v) => v.t !== 'picture').map((part, i) => <div key={i} className="pt-chat-extra"><Content part={part}/></div>)}
      {p.vis && <small>{scopes[vis.how]} {vis.names.map(name).join('、')}</small>}
      <footer><time>{p.clock || `第 ${p.depth} 幕`}</time>{p.who === ME && remove(p.id)}{like(p)}<button aria-label="评论" onClick={() => reply(p.id)}><Icon name="chat" size={17}/>{p.comments.length || ''}</button></footer>
      {!city && !!p.likes.length && <div className="pt-chat-likes"><Icon name="heart" size={14}/> {p.likes.map(name).join('、')}</div>}
      {!!p.comments.length && <div className="pt-chat-replies">{p.comments.map((c, i) => {
        const to = p.comments.find((v) => v.id === c.to);
        return <div key={c.id}>{city && <small>{i + 1} 楼　{c.clock}</small>}
          <button onClick={() => reply(c.id, author(c))}><b>{author(c)}</b>{to && <> 回复 <b>{author(to)}</b></>}：{c.text}{c.sticker && <ArtImage sticker text={c.sticker}/>}</button>
          {like(c)}{(c.who === ME || (!city && p.who === ME)) && remove(c.id)}
        </div>;
      })}</div>}
    </div>
  </article>;
}

function Cover() {
  const { data, user, profile } = usePhone();
  const p = data.people.find((v) => v.name === ME);
  return <div className="pt-chat-cover">
    {p?.cover ? <FilePart id={p.cover}/> : <svg viewBox="0 0 600 200" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs><linearGradient id="pt-sky" x2="0" y2="1"><stop stopColor="#7295d4"/><stop offset=".58" stopColor="#ffc5ae"/><stop offset="1" stopColor="#897ead"/></linearGradient></defs>
      <path fill="url(#pt-sky)" d="M0 0H600V200H0z"/><circle fill="#fff1cf" cx="212" cy="89" r="29"/>
      <path fill="#9a8ab1" d="M0 75L78 102 107 96 171 108 249 115 329 93 378 99 437 73 453 78 522 52 600 80V130H0Z"/>
      <path fill="#626696" d="M0 66L80 98 102 100 119 107 163 120H0ZM300 119L381 108 410 98 474 92 561 65 600 50V126Z"/>
      <path fill="#ffe1bd" opacity=".8" d="M179 122h66l-51 3 40 4-30 2 18 5-22-3 15-5-31-2 22-2z"/>
      <path fill="#343e70" d="M0 110L55 125 100 145 146 152 223 180 300 199H0ZM310 200L350 178 409 160 480 145 505 134 571 119 600 101V200Z"/>
      <path stroke="#3c4769" fill="none" d="M312 51q5-2 9 3 2-6 8-7M336 37q4-1 6 2 1-4 5-4M291 43q4 0 5 3 2-4 6-4"/>
    </svg>}
    <button onClick={() => profile(ME)}><b>{p?.nick || user}</b><Face who={ME} size={64}/></button>
  </div>;
}
export function Feed({ city }: { city: boolean }) {
  const { data, sheet } = usePhone();
  const [sort, order] = useState('最新'), [board, channel] = useState(''), [filter, find] = useState('');
  const all = data.posts.filter((p) => p.kind === (city ? 'thread' : 'moment'));
  const list = all.filter((p) => (!board || p.board === board) && (sort !== '我发的' || p.who === ME) && [p.title, p.text, p.alias || p.who, ...p.comments.map((c) => c.text)].some((s) => s.toLowerCase().includes(filter.toLowerCase())));
  const heat = (p: Post) => p.likes.length + p.comments.length;
  if (sort === '热门') list.sort((a, b) => heat(b) - heat(a));
  return <div className="pt-chat-feed">
    {city ? <><label className="pt-chat-search"><Icon name="search" size={17}/><input type="search" placeholder="搜索帖子、回复" value={filter} onChange={(e) => find(e.target.value)}/></label>
      <div className="pt-chat-sort">{['最新','热门','我发的'].map((s) => <button key={s} aria-current={sort === s} onClick={() => order(s)}>{s}</button>)}<select aria-label="版块" value={board} onChange={(e) => channel(e.target.value)}><option value="">全部版块</option>{[...new Set(all.map((p) => p.board))].map((b) => <option key={b}>{b}</option>)}</select></div></> : <Cover/>}
    {!city && data.updates > 0 && <button className="pt-chat-notice" onClick={() => void act('seen', null)}>{data.updates} 条与我有关的互动 · 标为已读</button>}
    {list.map((p) => <PostView post={p} key={p.id}/>)}
    {!list.length && <div className="pt-chat-empty">{all.length ? '暂无匹配的内容' : city ? '还没有人发帖' : '还没有动态'}<Action tap={() => sheet(<Publish city={city}/>)}>{city ? '发帖' : '发动态'}</Action></div>}
  </div>;
}
