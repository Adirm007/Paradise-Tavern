/** Everything the story remembers, open to inspection: read it, correct it, test what would be recalled, see who is tied to whom. */
import { useMemo, useState } from 'react';
import { redact } from '../../sandbox/diagnostics';
import { Diagnostics } from '../parts/Observe';
import type { AppApi, MemoryItem, MemoryView } from '../../shared/api';
import { Area, Button, Chip, cx, Empty, Field, Switch, Tabs, Tap, useAsync } from '../parts/basic';
import { Icon } from '../parts/Icon';
import { desk, useDesk } from '../store/desk';
import { hueOf, sceneOf } from '../store/text';

const KINDS: Record<string, string> = { event: '事件', fact: '设定', person: '人物', item: '物品', place: '地点', quest: '线索', secret: '秘密', arc: '篇章', relation: '关系', alias: '别名' };
type Act = 'pin' | 'unpin' | 'hide' | 'show' | 'edit' | 'vis' | 'status';

function Item({ item, act, score, why, used }: { item: MemoryItem; act: (id: number, op: Act, payload?: Record<string, never> | Record<string, unknown>) => void; score?: number; why?: string[]; used?: boolean }) {
  const [text, setText] = useState<string | null>(null);
  const secret = item.vis !== 'open';
  return <article className={cx('pt-memo', item.hidden && 'is-hidden', item.pinned && 'is-pinned', used && 'is-used')} data-kind={item.kind}>
    <header><Chip tone={item.kind === 'secret' ? 'bad' : item.kind === 'arc' ? 'accent' : undefined}>{KINDS[item.kind] ?? item.kind}</Chip>{secret ? <Chip icon="lock" tone="warn" tip={item.vis === 'sealed' ? '除了作者，谁也不知道' : '只有这些人知道'}>{item.vis === 'sealed' ? '无人知晓' : `仅 ${item.knowers.join('、')}`}</Chip> : null}{item.status === 'done' ? <Chip tone="dim">已了结</Chip> : null}{item.edited ? <Chip tone="good">你改过</Chip> : null}{used ? <Chip icon="spark" tone="accent">本幕想起</Chip> : null}<i title={`重要程度 ${item.weight}`}>{'◆'.repeat(Math.max(1, Math.min(5, item.weight)))}</i></header>
    {text === null ? <p>{item.text}</p> : <Area value={text} onChange={setText} rows={2} autoFocus />}
    {item.quote ? <blockquote>{item.quote}</blockquote> : null}
    <footer><small>#{item.id} · {[sceneOf(item.depth), item.time, item.place, item.who.join('、')].filter(Boolean).join(' · ')}{score !== undefined ? ` · 相关 ${score.toFixed(2)}` : ''}</small>{why?.length ? <small className="pt-why">{why.join('、')}</small> : null}
      {text === null ? <span><Tap icon="pin" tip={item.pinned ? '取消常驻' : '每一幕都带上'} on={item.pinned} size={14} onClick={() => act(item.id, item.pinned ? 'unpin' : 'pin')} /><Tap icon="edit" tip="改写" size={14} onClick={() => setText(item.text)} /><Tap icon="check" tip={item.status === 'done' ? '重新算作未了' : '算作已了结'} on={item.status === 'done'} size={14} onClick={() => act(item.id, 'status', { status: item.status === 'done' ? 'active' : 'done' })} /><Tap icon={item.hidden ? 'eye' : 'eyeoff'} tip={item.hidden ? '恢复' : '划掉，不再想起'} size={14} onClick={() => act(item.id, item.hidden ? 'show' : 'hide')} /></span> : <span><Button small kind="main" onClick={() => { act(item.id, 'edit', { text }); setText(null); }}>存下</Button><Button small kind="quiet" onClick={() => setText(null)}>算了</Button></span>}
    </footer>
  </article>;
}

function Web({ graph, onPick }: { graph: MemoryView['graph']; onPick: (name: string) => void }) {
  const [near, setNear] = useState<number | null>(null);
  const [index, setIndex] = useState(0);
  // Paginate the force layout only. Relationships to nodes on other pages stay discoverable.
  const size = 48;
  const pages = Math.ceil(graph.nodes.length / size);
  const page = Math.max(0, Math.min(index, pages - 1));
  const { nodes, edges } = useMemo(() => {
    const kept = [...graph.nodes].sort((a, b) => b.uses - a.uses).slice(page * size, (page + 1) * size);
    const ids = new Set(kept.map((item) => item.id));
    const links = graph.edges.filter((item) => ids.has(item.from) && ids.has(item.to) && item.from !== item.to);
    const spots = new Map(kept.map((item, index) => { const angle = index * 2.399963; const reach = 30 + Math.sqrt(index) * 46; return [item.id, { x: Math.cos(angle) * reach, y: Math.sin(angle) * reach, vx: 0, vy: 0 }]; }));
    for (let round = 0; round < 260; round += 1) {
      const cool = 1 - round / 260;
      for (const a of kept) { const p = spots.get(a.id)!; for (const b of kept) { if (a.id === b.id) continue; const q = spots.get(b.id)!; const dx = p.x - q.x; const dy = p.y - q.y; const far = Math.max(60, dx * dx + dy * dy); p.vx += (dx / far) * 150; p.vy += (dy / far) * 150; } p.vx -= p.x * 0.012; p.vy -= p.y * 0.018; }
      for (const link of links) { const [p, q] = [spots.get(link.from)!, spots.get(link.to)!]; const dx = q.x - p.x; const dy = q.y - p.y; const pull = (Math.hypot(dx, dy) - 88) * 0.02; const reach = Math.max(1, Math.hypot(dx, dy)); p.vx += (dx / reach) * pull; p.vy += (dy / reach) * pull; q.vx -= (dx / reach) * pull; q.vy -= (dy / reach) * pull; }
      for (const p of spots.values()) { p.x += Math.max(-9, Math.min(9, p.vx)) * cool; p.y += Math.max(-9, Math.min(9, p.vy)) * cool; p.vx *= 0.62; p.vy *= 0.62; }
    }
    return { nodes: kept.map((item) => ({ ...item, ...spots.get(item.id)! })), edges: links };
  }, [graph, page]);
  if (!nodes.length) return <Empty icon="people" title="还没有认识的人">故事里的人物、地点出现后，会自己连成一张网。</Empty>;
  const xs = nodes.map((item) => item.x); const ys = nodes.map((item) => item.y);
  const [x0, y0, x1, y1] = [Math.min(...xs) - 60, Math.min(...ys) - 40, Math.max(...xs) + 60, Math.max(...ys) + 40];
  const at = new Map(nodes.map((item) => [item.id, item]));
  const lit = (from: number, to: number) => near === null || near === from || near === to;
  const names = new Map(graph.nodes.map((node) => [node.id, node.name]));
  const told = near === null ? [] : graph.edges.filter((item) => item.from === near || item.to === near);
  const describe = (edge: MemoryView['graph']['edges'][number]) =>
    [names.get(edge.from) ?? `#${edge.from}`, edge.rel, names.get(edge.to) ?? `#${edge.to}`, edge.note].filter(Boolean).join(' · ');
  const related = graph.edges.filter((edge) => at.has(edge.from) || at.has(edge.to));
  return <div className="pt-web">
    {pages > 1 && <div className="pt-row"><Button small disabled={page === 0} onClick={() => setIndex(page - 1)}>上一页</Button>
      <small>{page + 1} / {pages} · 共 {graph.nodes.length} 个节点</small>
      <Button small disabled={page + 1 >= pages} onClick={() => setIndex(page + 1)}>下一页</Button></div>}
    <svg viewBox={`${x0} ${y0} ${x1 - x0} ${y1 - y0}`} role="img" aria-label="人物关系图">{edges.map((item, index) => { const [p, q] = [at.get(item.from)!, at.get(item.to)!]; return <g key={index} className={cx('pt-tie', !item.told && 'is-met', !lit(item.from, item.to) && 'is-dim')}><line x1={p.x} y1={p.y} x2={q.x} y2={q.y} strokeWidth={0.8 + Math.min(3, item.weight * 0.5)} />{near !== null && lit(item.from, item.to) ? <text x={(p.x + q.x) / 2} y={(p.y + q.y) / 2 - 3}>{item.rel}</text> : null}</g>; })}{nodes.map((item) => <g key={item.id} className={cx('pt-knot', near !== null && near !== item.id && !told.some((edge) => edge.from === item.id || edge.to === item.id) && 'is-dim')} data-kind={item.kind} onPointerEnter={() => setNear(item.id)} onPointerLeave={() => setNear(null)} onClick={() => onPick(item.name)}><circle cx={item.x} cy={item.y} r={7 + Math.min(11, Math.sqrt(item.uses) * 2.6)} style={{ fill: `oklch(.6 .1 ${hueOf(item.name)})` }} /><text x={item.x} y={item.y + 24 + Math.min(8, Math.sqrt(item.uses) * 2)}>{item.name}</text></g>)}</svg><p className="pt-dim">{near === null ? '指到谁，就看谁的关系；点一下看相关记忆。' : told.map(describe).join('。') || '还没有和谁牵连上'}</p>
    <details className="pt-record"><summary><b>本页节点的全部关系</b><small>{related.length} 项</small></summary>
      <div>{related.map((edge, i) => <p key={i}>{describe(edge)}</p>)}</div>
    </details>
  </div>;
}

export function MemoryDrawer() {
  const story = useDesk((state) => state.story!);
  const providers = useDesk(state => state.library?.providers);
  const [tab, setTab] = useState<'list' | 'web' | 'ask' | 'settle'>('list');
  const [find, setFind] = useState('');
  const [kind, setKind] = useState('');
  const [query, setQuery] = useState('');
  const [perspective, setPerspective] = useState('');
  const [compare, setCompare] = useState(false);
  const [request, setRequest] = useState<AppApi['memory.probe']['in']>();
  const ask = () => { if (query.trim() && !probe.busy) setRequest({ story: story.id, head: story.head, query: query.trim(), ...(perspective.trim() && { perspective: perspective.trim() }), compare }); };
  const [note, setNote] = useState('');
  const [shown, setShown] = useState(60);
  const { value: reply, problem, again } = useAsync(async () => ({
    story: story.id, head: story.head, value: await desk.call('memory', { story: story.id }),
  }), [story.id, story.rev, story.head]);
  const value = reply?.story === story.id && reply.head === story.head ? reply.value : undefined;
  // Only an explicit test may incur external usage. A sync must never resubmit the player's question.
  const probe = useAsync(async () => request ? { request, result: await desk.call('memory.probe', request) } : null, [request]);
  const bound = story.id === request?.story && story.head === request?.head && request.query === query.trim()
    && (request.perspective ?? '') === perspective.trim() && request.compare === compare;
  const answer = probe.value?.request === request && bound ? probe.value?.result : undefined;
  const act = (id: number, op: Act, payload: Record<string, unknown> = {}) => void desk.run(() => desk.call('memory.act', { story: story.id, id, op, payload: payload as never })).then(again);
  const used = new Set(story.turns.at(-1)?.recalled ?? []);
  if (problem) return <Empty icon="warn" title="记忆没有取到"><p>{redact(problem)}</p><Button small onClick={again}>再试</Button></Empty>;
  if (!value) return <p className="pt-dim">正在翻记忆…</p>;
  const word = find.trim();
  const list = value.items.filter((item) => (!kind || (kind === 'pinned' ? item.pinned : kind === 'hidden' ? item.hidden : item.kind === kind)) && (kind === 'hidden' || !item.hidden || word) && (!word || `${item.text} ${item.who.join(' ')} ${item.place} ${item.quote}`.includes(word))).sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.depth - a.depth || b.id - a.id);
  const kinds = Object.keys(KINDS).filter((key) => value.items.some((item) => item.kind === key));
  const add = async () => { const done = await desk.run(() => desk.call('memory.add', { story: story.id, text: note })); if (!done) return; if (done.stored) { setNote(''); desk.toast('good', `记下了 ${done.stored} 条`); } if (done.notes.length) desk.toast('warning', done.notes.join('；')); again(); };
  return <div className="pt-memory">
    <Tabs label="记忆" value={tab} onChange={setTab} items={[{ id: 'list', label: '条目', badge: value.items.filter((item) => !item.hidden).length }, { id: 'web', label: '关系' }, { id: 'ask', label: '回想测试' }, ...(value.proposals.length ? [{ id: 'settle' as const, label: '待定夺', badge: value.proposals.length }] : [])]} />
    {tab === 'list' ? <><div className="pt-search"><Icon name="search" size={16} /><input value={find} placeholder="人名、地点、话里的字" onChange={(event) => setFind(event.target.value)} /></div><div className="pt-filter">{[['', '全部'], ['pinned', '常驻'], ...kinds.map((key) => [key, KINDS[key]!]), ['hidden', '划掉的']].map(([key, label]) => <button type="button" key={key} className={cx(kind === key && 'is-on')} onClick={() => setKind(key!)}>{label}</button>)}</div>
      <details className="pt-addnote"><summary><Icon name="plus" size={14} />亲手记一条</summary><Area value={note} onChange={setNote} rows={2} placeholder="事件：@林越 把后院的钥匙给了 @露米" hint="种类写在最前：事件、设定、人物、物品、地点、线索、秘密、关系。人名前加 @。“秘密（知情 林越）：……”表示只有这个人知道。你写的优先级最高。" /><Button small kind="main" disabled={!note.trim()} onClick={() => void add()}>记下</Button></details>
      {list.slice(0, shown).map((item) => <Item key={item.id} item={item} act={act} used={used.has(item.id)} />)}{list.length > shown ? <Button small onClick={() => setShown(shown + 80)}>再看 {Math.min(80, list.length - shown)} 条</Button> : null}{!list.length ? <Empty icon="memory" title={value.items.length ? '没有符合的' : '故事才刚开始'}>主笔每写完一幕，会把值得记的事分条记在这里。</Empty> : null}</> : null}
    {tab === 'web' ? <Web graph={value.graph} onPick={(name) => { setFind(name); setKind(''); setTab('list'); }} /> : null}
    {tab === 'ask' ? <>
      <p className="pt-dim">本次送达指返回到测试页的记忆。查看主笔实际读到的内容，请打开卷宗。</p>
      <Field label="假如你说了这句话，主笔会想起什么？" value={query} onChange={setQuery} onEnter={ask} placeholder="想查哪件往事" />
      <Field label="人物视角" value={perspective} onChange={setPerspective} onEnter={ask} placeholder="留空使用主笔视角" />
      <div className="pt-observe pt-external" data-external-memory="">
        <p>{providers?.embedding?.enabled || providers?.rerank?.enabled ? '回想时可能产生外部用量。下方记录本次实际外发的条目编号和故障。' :
          providers ? '未启用外部服务，使用本地召回。' : '尚未取得服务配置，可在设置中查看。'}</p>
        {providers?.embedding?.enabled && <p>语义向量 · {redact(providers.embedding.model)} · 检索问题和当前视角可见的记忆。</p>}
        {providers?.rerank?.enabled && <p>重排 · {redact(providers.rerank.model)} · 检索问题和融合后的候选。</p>}
      </div>
      <Switch label="对照本地与外接召回" on={compare} onChange={setCompare} line="使用同一问题、分支与视角。仅调用设置中已启用的外部服务，可能产生费用。" />
      <Button small kind="main" icon="memory" disabled={!query.trim() || probe.busy} onClick={ask}>试着回想</Button>
      {probe.busy && request ? <p role="status" className="pt-dim">正在回想…</p> : null}
      {bound && probe.problem && <p role="alert" className="pt-notice">{redact(probe.problem)}</p>}
      {request && !bound && <p className="pt-dim">问题、视角或起点已改变。点击「试着回想」可重新查询。</p>}
      {answer ? <>
        <p className="pt-dim">「{redact(request?.query ?? '')}」 · {redact(request?.perspective || '主笔视角')} · {answer.mode}</p>
        <Diagnostics probe data={answer.diagnostics} comparisons={answer.comparisons} />
        {request?.compare && (answer.comparisons?.length ?? 0) < 2 && <p className="pt-dim">本次没有返回额外对照。可在设置里查看服务状态。</p>}
        {answer.entities.length ? <p className="pt-dim">认出：{answer.entities.join('、')}</p> : null}{answer.hits.map((hit) => <Item key={hit.item.id} item={hit.item} act={act} score={hit.score} why={hit.why} />)}{answer.passages.length ? <section className="pt-board"><h4>原文里的段落</h4>{answer.passages.map((item, index) => <blockquote key={index}>{item.text}<small>第 {item.depth} 幕</small></blockquote>)}</section> : null}{!answer.hits.length ? <p className="pt-dim">什么也没想起。这句话大概只是闲聊，或者故事里还没提过。</p> : null}</> : null}</> : null}
    {tab === 'settle' ? value.proposals.map((item) => <article className="pt-memo is-settle" key={item.id}><p className="pt-dim">你亲手定过的一条，和第 {item.turn} 幕写的对不上：</p><p><s>{item.target.text}</s></p><p><b>{item.next.text}</b></p><footer><span><Button small kind="main" onClick={() => void desk.run(() => desk.call('memory.settle', { story: story.id, id: item.id, accept: true })).then(again)}>按新的</Button><Button small onClick={() => void desk.run(() => desk.call('memory.settle', { story: story.id, id: item.id, accept: false })).then(again)}>还是我说的算</Button></span></footer></article>) : null}
  </div>;
}
