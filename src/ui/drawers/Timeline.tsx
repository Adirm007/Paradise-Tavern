/** Every road the story took, as one tree. Going back never destroys anything. */
import { useMemo, useState } from 'react';
import type { TreeNode } from '../../shared/api';
import { Button, cx, Empty, useAsync } from '../parts/basic';
import { desk, useDesk } from '../store/desk';
import { ago, sceneOf, when } from '../store/text';

const ROW = 58;
const LANE = 26;
/** The current road keeps the first lane; each side road takes the nearest lane that is free over its length. */
export function layout(nodes: TreeNode[], head: number) {
  const byId = new Map(nodes.map((item) => [item.id, item]));
  const kids = new Map<number, TreeNode[]>();
  for (const node of nodes) kids.set(node.parent, [...kids.get(node.parent) ?? [], node]);
  const main = new Set<number>();
  for (let at = byId.get(head); at; at = byId.get(at.parent)) main.add(at.id);
  for (let at = byId.get(head); at; at = kids.get(at.id)?.at(-1)) main.add(at.id);
  const lanes = new Map<number, number>();
  const taken: [number, number][][] = [];
  const reach = (node: TreeNode): number => { let deep = node.depth; for (let at: TreeNode | undefined = node; at; at = kids.get(at.id)?.at(-1)) deep = at.depth; return deep; };
  const walk = (start: TreeNode) => {
    const [from, to] = [start.depth, reach(start)];
    let lane = main.has(start.id) ? 0 : 1;
    while (lane > 0 && (taken[lane] ?? []).some(([a, b]) => from <= b + 0 && to >= a)) lane += 1;
    (taken[lane] ??= []).push([from, to]);
    const branches: TreeNode[] = [];
    for (let at: TreeNode | undefined = start; at;) { lanes.set(at.id, lane); const next: TreeNode[] = kids.get(at.id) ?? []; const follow: TreeNode | undefined = next.find((item) => main.has(item.id)) ?? next.at(-1); branches.push(...next.filter((item) => item !== follow)); at = follow; }
    branches.forEach(walk);
  };
  const roots = kids.get(0) ?? [];
  [...roots].sort((a, b) => Number(main.has(b.id)) - Number(main.has(a.id))).forEach(walk);
  return { lanes, main, width: Math.max(1, ...[...lanes.values()].map((lane) => lane + 1)), byId };
}

export function TimelineDrawer() {
  const story = useDesk((state) => state.story!);
  const [chosen, setChosen] = useState(0);
  const { value, problem, again } = useAsync(() => desk.call('tree', { story: story.id }), [story.id, story.rev]);
  const plan = useMemo(() => (value ? layout(value.nodes, value.head) : null), [value]);
  if (problem) return <Empty icon="warn" title="时间线没有取到"><Button small onClick={again}>再试</Button></Empty>;
  if (!value || !plan) return <p className="pt-dim">正在展开时间线…</p>;
  const { nodes, head } = value;
  const deepest = Math.max(1, ...nodes.map((item) => item.depth));
  const wide = plan.width * LANE + 14;
  const x = (id: number) => 14 + (plan.lanes.get(id) ?? 0) * LANE;
  const y = (depth: number) => (deepest - depth) * ROW + 26;
  const picked = plan.byId.get(chosen);
  // One label per depth: the current road's node, or the chosen one.
  const label = new Map<number, TreeNode>();
  for (const node of nodes) { const held = label.get(node.depth); if (!held || node.id === chosen || (plan.main.has(node.id) && held.id !== chosen)) label.set(node.depth, node); }
  const go = async (node: TreeNode) => { const done = await desk.run(async () => { await desk.call('branch', { story: story.id, id: node.id }); return true; }, `已经走到${node.depth <= 1 ? '开场' : ` ${sceneOf(node.depth)}`}`); if (done) { setChosen(0); desk.go({ at: 'stage' }); } };
  const cut = async (node: TreeNode) => { const yes = await desk.confirm({ title: '剪掉这条岔路？', body: `从${node.depth <= 1 ? '开场' : sceneOf(node.depth)}「${node.title}」起，它和它后面写过的都会删掉，不能找回。`, yes: '剪掉', danger: true }); if (yes) { const done = await desk.run(() => desk.call('branch.remove', { story: story.id, id: node.id })); if (done) { setChosen(0); desk.toast('good', `删掉了 ${done.removed} 幕`); } } };
  return <div className="pt-timeline"><p className="pt-dim">共 {nodes.length} 幕，{plan.width > 1 ? `${plan.width - 1} 列岔路` : '一条路走到现在'}。点一个节点，可以从那里另走一条路。</p>
    <div className="pt-treebox" style={{ height: deepest * ROW + 20 }}>
      <svg width={wide} height={deepest * ROW + 20} aria-hidden="true">{nodes.map((node) => { const parent = plan.byId.get(node.parent); if (!parent) return null; const [a, b, c, d] = [x(parent.id), y(parent.depth), x(node.id), y(node.depth)]; return <path key={node.id} className={cx('pt-road', plan.main.has(node.id) && node.depth <= (plan.byId.get(head)?.depth ?? 0) && 'is-main')} d={a === c ? `M${a} ${b}V${d}` : `M${a} ${b}C${a} ${b - ROW * 0.6} ${c} ${d + ROW * 0.6} ${c} ${d}`} />; })}</svg>
      {nodes.map((node) => <button type="button" key={node.id} className={cx('pt-node', node.id === head && 'is-head', plan.main.has(node.id) && 'is-main', node.id === chosen && 'is-on')} style={{ left: x(node.id), top: y(node.depth) }} title={`${sceneOf(node.depth)} ${node.title}`} aria-label={`${sceneOf(node.depth)} ${node.title}`} onClick={() => setChosen(node.id === chosen ? 0 : node.id)} />)}
      {[...label.values()].map((node) => <button type="button" key={`t${node.id}`} className={cx('pt-node-text', node.id === head && 'is-head', node.id === chosen && 'is-on')} style={{ left: wide + 6, top: y(node.depth) }} onClick={() => setChosen(node.id === chosen ? 0 : node.id)}><b><i>{node.depth <= 1 ? '开场' : node.depth}</i>{node.title || (node.panel ? '开局面板' : '未题名')}</b><small>{when(node.time, node.place) || ago(node.at)}</small></button>)}
      {picked ? <div className="pt-node-card pt-panel" style={{ top: Math.max(0, y(picked.depth) + 16) }}><b>{sceneOf(picked.depth)}{nodes.filter((item) => item.parent === picked.parent).length > 1 ? ` · 第 ${nodes.filter((item) => item.parent === picked.parent).findIndex((item) => item.id === picked.id) + 1} 版` : ''}</b><p>{picked.title}</p><small>{[when(picked.time, picked.place), ago(picked.at)].filter(Boolean).join(' · ')}</small><div className="pt-row">{picked.id === head ? <span className="pt-dim">现在就在这里</span> : <Button small kind="main" onClick={() => void go(picked)}>从这里继续</Button>}{!plan.main.has(picked.id) || (picked.id !== head && picked.depth > (plan.byId.get(head)?.depth ?? 0)) ? <Button small kind="danger" icon="trash" onClick={() => void cut(picked)}>剪掉</Button> : null}</div></div> : null}
    </div></div>;
}
