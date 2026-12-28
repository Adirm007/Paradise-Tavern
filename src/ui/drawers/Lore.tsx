/** The card's settings as they stand in this story: search them, read them, change them for this road only. */
import { useEffect, useRef, useState } from 'react';
import type { LoreDetail, LoreView } from '../../shared/api';
import { Area, Button, Chip, cx, Empty, Field, Switch, Tap } from '../parts/basic';
import { Icon } from '../parts/Icon';
import { desk, effectiveOf, useDesk } from '../store/desk';
import { words } from '../store/text';

const KINDS: [string, string][] = [['', '全部'], ['world', '世界与人物'], ['director', '写法'], ['state-guide', '状态规则'], ['format', '格式'], ['edited', '改过的'], ['closed', '关着的']];

function Entry({ story, packId, item, onDone }: { story?: string; packId?: string; item: LoreView; onDone: () => void }) {
  const [detail, setDetail] = useState<LoreDetail | null>(null);
  const [draft, setDraft] = useState<{ title: string; content: string; keys: string; constant: boolean } | null>(null);
  useEffect(() => { let live = true; void desk.call('lore.get', { ...(story ? { story } : {}), ...(packId ? { packId } : {}), id: item.id }).then((next) => { if (live) setDetail(next); }, (error: Error) => { if (live) { desk.toast('error', error.message); onDone(); } }); return () => { live = false; }; }, [story, packId, item]);
  if (!detail) return <p className="pt-dim">正在取来…</p>;
  const edit = async (patch: Parameters<typeof desk.call<'lore.edit'>>[1]['patch'], done: string) => { const ok = await desk.run(async () => { await desk.call('lore.edit', { story: story!, uid: detail.uid, patch }); return true; }, done); if (ok) onDone(); };
  if (draft) return <div className="pt-editor"><Field label="名字" value={draft.title} onChange={(title) => setDraft({ ...draft, title })} /><Area label="内容" value={draft.content} onChange={(content) => setDraft({ ...draft, content })} rows={8} max={700} hint="可以写条件模板；存下时会重新编译，条件写错会告诉你。" /><Field label="关键词" value={draft.keys} onChange={(keys) => setDraft({ ...draft, keys })} hint="用逗号隔开。说到这些字，主笔就会拿到这条。" /><Switch on={draft.constant} onChange={(constant) => setDraft({ ...draft, constant })} label="一直带着" /><div className="pt-row"><Button small kind="main" onClick={() => void edit({ title: draft.title, content: draft.content, keys: draft.keys.split(/[,，]/).map((key) => key.trim()).filter(Boolean), constant: draft.constant }, '改好了，只影响这条故事线')}>存下</Button><Button small kind="quiet" onClick={() => setDraft(null)}>不改了</Button></div></div>;
  return <div className="pt-loretext">{detail.locked ? <p className="pt-notice"><Icon name="lock" size={14} />{detail.locked}</p> : null}<pre>{detail.text || '（空）'}</pre>{detail.keys.length ? <div className="pt-tags">{detail.keys.map((key) => <Chip key={key}>{key}</Chip>)}</div> : null}{detail.conditional ? <p className="pt-dim">这条带条件，{detail.open ? '此刻满足' : '此刻不满足，主笔暂时看不到'}。</p> : null}<div className="pt-row">{story ? <><Button small icon="edit" onClick={() => setDraft({ title: detail.title, content: detail.content, keys: detail.keys.join('，'), constant: detail.constant })}>改写</Button><Button small icon={detail.enabled ? 'eyeoff' : 'eye'} disabled={Boolean(detail.locked)} onClick={() => void edit({ enabled: !detail.enabled }, detail.enabled ? '已关掉' : '已打开')}>{detail.enabled ? '关掉' : '打开'}</Button></> : null}<Button small kind="quiet" icon="copy" onClick={() => void desk.copyOut(detail.text)}>复制</Button></div></div>;
}

export function LoreList({ story, packId, stamp }: { story?: string; packId?: string; stamp?: string }) {
  const [find, setFind] = useState('');
  const [kind, setKind] = useState('');
  const [open, setOpen] = useState('');
  const [found, setFound] = useState<{ total: number; items: LoreView[] }>({ total: 0, items: [] });
  const [busy, setBusy] = useState(true);
  const [round, setRound] = useState(0);
  const load = (offset: number) => desk.call('lore', { ...(story ? { story } : {}), ...(packId ? { packId } : {}), ...(find.trim() ? { query: find.trim() } : {}), ...(kind ? { kind } : {}), offset, limit: 60 });
  const windowSize = useRef(0);
  const request = useRef(0);
  useEffect(() => { windowSize.current = 0; }, [find, kind, story, packId]);
  useEffect(() => {
    const id = ++request.current;
    setBusy(true);
    const read = async () => {
      const first = await load(0);
      // A refresh should not unmount a draft in a later page of the list.
      while (first.items.length < Math.min(first.total, windowSize.current) && id === request.current) {
        const more = await load(first.items.length);
        if (!more.items.length) throw new Error('设定列表已变化，请刷新后再试');
        first.total = more.total;
        for (const item of more.items) first.items.push(item);
      }
      if (id === request.current) setFound(first);
    };
    const timer = setTimeout(() => {
      void read().catch((error: Error) => { if (id === request.current) desk.toast('error', error.message); })
        .finally(() => { if (id === request.current) setBusy(false); });
    }, find ? 260 : 0);
    return () => { ++request.current; clearTimeout(timer); };
  }, [find, kind, story, packId, stamp, round]);
  const more = async () => {
    const id = request.current;
    setBusy(true);
    try {
      const next = await load(found.items.length);
      if (id !== request.current) return;
      windowSize.current = found.items.length + next.items.length;
      setFound({ total: next.total, items: [...found.items, ...next.items] });
    } catch (error) { desk.toast('error', (error as Error).message); }
    finally { if (id === request.current) setBusy(false); }
  };
  const add = async () => { const title = await desk.confirm({ title: '添一条设定', body: '只加在这段故事里，不改动卡本身。', yes: '添上', field: { label: '名字', value: '' } }); if (!title?.trim()) return; const content = await desk.confirm({ title, body: '', yes: '存下', field: { label: '内容', value: '', long: true } }); if (content?.trim()) await desk.run(() => desk.call('lore.edit', { story: story!, patch: { title, content, enabled: true, constant: false, keys: [title] } }), '添好了').then(() => setRound(round + 1)); };
  return <div className="pt-lore"><div className="pt-search"><Icon name="search" size={16} /><input value={find} placeholder="找人名、地名、规则" onChange={(event) => setFind(event.target.value)} />{story ? <Tap icon="plus" tip="添一条设定" onClick={() => void add()} /> : null}</div><div className="pt-filter">{KINDS.map(([key, label]) => <button type="button" key={key} className={cx(kind === key && 'is-on')} onClick={() => setKind(key)}>{label}</button>)}</div><p className="pt-dim">{busy ? '正在找…' : `${found.total} 条`}</p>
    {found.items.map((item) => <article key={item.id} className={cx('pt-entry', open === item.id && 'is-open', !item.open && 'is-shut')}><button type="button" onClick={() => setOpen(open === item.id ? '' : item.id)} aria-expanded={open === item.id}><i data-on={item.open} title={item.open ? '此刻有效' : item.enabled ? '条件未满足' : '关着'} /><b>{item.title || '未命名'}</b><small>{[item.constant ? '常驻' : item.keys.length ? '关键词' : '', item.conditional ? '带条件' : '', item.edited ? '改过' : '', `${words(item.size)}`].filter(Boolean).join(' · ')}</small></button>{open === item.id ? <Entry {...(story ? { story } : {})} {...(packId ? { packId } : {})} item={item} onDone={() => { setOpen(''); setRound(round + 1); }} /> : null}</article>)}
    {found.items.length < found.total ? <Button small disabled={busy} onClick={() => void more()}>再看一些</Button> : null}{!busy && !found.total ? <Empty icon="lore" title="没有找到">换个词试试，或者看看“关着的”。</Empty> : null}</div>;
}
export function LoreDrawer() { const story = useDesk((state) => state.story!); return <LoreList story={story.id} stamp={`${story.head}:${story.rev}:${effectiveOf(story)?.stamp ?? ''}`} />; }
