/** Reads any card's state tree as a status board: ranges become gauges, records become cards, lists become tags. */
import { useMemo, useState, type ReactNode } from 'react';
import type { FieldHint, Json } from '../../shared/api';
import { formatPath, readPath } from '../../shared/logic';
import { Button, Chip, cx, Empty, Gauge, Switch } from '../parts/basic';
import { useCard } from '../parts/art';
import { Icon } from '../parts/Icon';
import { desk, useDesk } from '../store/desk';
import { plain } from '../store/text';

type Dict = Record<string, Json>;
const isDict = (value: Json | undefined): value is Dict => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const NOW = ['当前', '现值', '数值', '当前值', '值', 'current', 'value', 'now', 'cur'];
const TOP = ['上限', '最大', '最大值', '满值', 'max', 'maximum', 'limit'];
const NAME = ['名称', '姓名', '名字', '标题', 'name', 'title'];
const hidden = (key: string) => key.startsWith('$') || key.startsWith('_');
const blank = (value: Json | undefined): boolean => value === undefined || value === null || value === '' || (Array.isArray(value) ? !value.length : isDict(value) && Object.keys(value).every(hidden));

class Hints {
  private readonly rows: { parts: string[]; hint: FieldHint }[];
  constructor(fields: FieldHint[], private readonly notes: Record<string, string>) { this.rows = fields.map((hint) => ({ parts: hint.path.split('.'), hint })); }
  of(path: string[]): FieldHint | null { return this.rows.find(({ parts }) => parts.length === path.length && parts.every((part, index) => part === '*' || part === path[index]))?.hint ?? null; }
  note(path: string[]): string { return this.notes[path.join('.')] ?? this.of(path)?.note ?? ''; }
}
function rangeOf(path: string[], value: Json, siblings: Dict, hints: Hints): { now: number; max: number; min: number; pair?: string } | null {
  if (isDict(value)) { const now = NOW.find((key) => typeof value[key] === 'number'); const top = TOP.find((key) => typeof value[key] === 'number'); return now && top && Object.keys(value).length <= 4 ? { now: value[now] as number, max: value[top] as number, min: 0 } : null; }
  if (typeof value !== 'number') return null;
  const key = path.at(-1)!;
  const pair = [`${key}上限`, `最大${key}`, `${key}最大值`, `${key}max`, `${key}_max`, `max_${key}`, `max${key}`, `Max${key}`, `${key}Max`].find((name) => typeof siblings[name] === 'number');
  if (pair) return { now: value, max: siblings[pair] as number, min: 0, pair };
  const hint = hints.of(path);
  return hint && typeof hint.max === 'number' && hint.max > (hint.min ?? 0) && hint.max <= 1_000_000 ? { now: value, max: hint.max, min: hint.min ?? 0 } : null;
}

export function Tree({ value, path, hints, onEdit, depth = 0 }: { value: Json; path: string[]; hints: Hints; onEdit: ((path: string[], value: Json) => void) | null; depth?: number }): ReactNode {
  const tap = (at: string[], leaf: Json) => (onEdit ? { onClick: () => onEdit(at, leaf), 'data-editable': 'true', role: 'button', tabIndex: 0 } : {});
  if (Array.isArray(value)) {
    if (!value.length) return <span className="pt-dim">无</span>;
    if (value.every((item) => item === null || typeof item !== 'object')) return <div className="pt-tags" {...tap(path, value)}>{value.map((item, index) => { const text = plain(item); return text.length > 24 ? <p key={index}>{text}</p> : <Chip key={index}>{text}</Chip>; })}</div>;
    return <div className="pt-records">{value.map((item, index) => <Tree key={index} value={isDict(item) ? { [String(NAME.map((key) => item[key]).find((name) => typeof name === 'string') ?? `第 ${index + 1} 项`)]: item } : item} path={path} hints={hints} onEdit={null} depth={depth} />)}</div>;
  }
  if (!isDict(value)) return <b {...tap(path, value)}>{plain(value)}</b>;
  const keys = Object.keys(value).filter((key) => !hidden(key));
  const gauges: ReactNode[] = []; const rows: ReactNode[] = []; const nests: ReactNode[] = [];
  const paired = new Set<string>();
  for (const key of keys) { const range = rangeOf([...path, key], value[key]!, value, hints); if (range?.pair) paired.add(range.pair); }
  for (const key of keys) {
    if (paired.has(key)) continue;
    const at = [...path, key];
    const child = value[key]!;
    const note = hints.note(at);
    const range = rangeOf(at, child, value, hints);
    if (range) { gauges.push(<div key={key} {...tap(at, child)}><Gauge label={key} value={Math.round(range.now * 100) / 100} max={range.max} min={range.min} note={note} /></div>); continue; }
    if (child === null || typeof child !== 'object') { const text = plain(child); rows.push(<div key={key} className={cx('pt-pair', text.length > 22 && 'is-long')} title={note} {...tap(at, child)}><span>{key}</span><b data-kind={typeof child}>{text}</b></div>); continue; }
    if (Array.isArray(child) && child.every((item) => item === null || typeof item !== 'object')) { rows.push(<div key={key} className="pt-pair is-long" title={note}><span>{key}</span><Tree value={child} path={at} hints={hints} onEdit={onEdit} depth={depth + 1} /></div>); continue; }
    const size = Array.isArray(child) ? child.length : Object.keys(child).filter((item) => !hidden(item)).length;
    nests.push(<details key={key} className="pt-record" open={depth < 1 && keys.length <= 6 && size <= 12}><summary title={note}><b>{key}</b><small>{size || '空'}</small></summary><div>{size ? <Tree value={child} path={at} hints={hints} onEdit={onEdit} depth={depth + 1} /> : <span className="pt-dim">还没有内容</span>}</div></details>);
  }
  return <>{gauges.length ? <div className="pt-gauges">{gauges}</div> : null}{rows.length ? <div className="pt-pairs">{rows}</div> : null}{nests.length ? <div className="pt-records">{nests}</div> : null}{!keys.length ? <span className="pt-dim">空</span> : null}</>;
}

export function StateDrawer() {
  const story = useDesk((state) => state.story!);
  const { look, fields } = useCard(story.card);
  const [edit, setEdit] = useState(false);
  const [find, setFind] = useState('');
  const hints = useMemo(() => new Hints(fields, story.notes), [fields, story.notes]);
  const tree = story.state as Dict;
  const [blocks, empty] = useMemo(() => {
    const planned = (look?.hud ?? []).map((block) => ({ title: block.title, parts: (block.paths.length ? block.paths : [block.title]).map((path) => path.split('.')).filter((path) => readPath(tree, path) !== undefined) })).filter((block) => block.parts.length);
    const seen = new Set(planned.flatMap((block) => block.parts.filter((path) => path.length === 1).map((path) => path[0]!)));
    const rest = Object.keys(tree).filter((key) => !hidden(key) && !seen.has(key));
    const loose = rest.filter((key) => tree[key] === null || typeof tree[key] !== 'object');
    const all = [...(loose.length ? [{ title: planned.length ? '其他' : '近况', parts: loose.map((key) => [key]) }] : []), ...planned, ...rest.filter((key) => !loose.includes(key)).map((key) => ({ title: key, parts: [[key]] }))];
    // Lists nobody has filled yet share one line, unless the player is here to fill them.
    const idle = edit ? [] : all.filter((block) => block.parts.every((path) => blank(readPath(tree, path) as Json)));
    return [all.filter((block) => !idle.includes(block)), idle.map((block) => block.title)] as const;
  }, [look, tree, edit]);
  const change = async (path: string[], value: Json) => {
    const text = await desk.confirm({ title: path.at(-1)!, body: hints.note(path) || path.join(' › '), yes: '改成这样', field: { label: '新的值', value: typeof value === 'string' ? value : JSON.stringify(value), long: typeof value === 'object' || String(value).length > 40 } });
    if (text === null) return;
    let next: Json = text;
    if (typeof value !== 'string') { try { next = JSON.parse(text) as Json; } catch { if (typeof value === 'object') { desk.toast('error', '这一项是一组数据，要写成 JSON'); return; } } }
    const done = await desk.run(() => desk.call('state.set', { story: story.id, lines: [`${formatPath(path)} = ${JSON.stringify(next)}`] }));
    if (done?.rejected.length) desk.toast('warning', done.rejected.map((item) => item.reason).join('；')); else if (done) desk.toast('good', '改好了，主笔下一幕会看到');
  };
  const word = find.trim().toLowerCase();
  const found: { path: string[]; value: Json }[] = [];
  const search = (value: Json, path: string[]) => { if (value !== null && typeof value === 'object') { for (const [key, child] of Object.entries(value)) if (!hidden(key)) search(child as Json, [...path, key]); } else if (path.join(' ').toLowerCase().includes(word) || plain(value).toLowerCase().includes(word)) found.push({ path, value }); };
  if (word) search(tree, []);
  if (!Object.keys(tree).length) return <Empty icon="gauge" title="这张卡没有数值">故事里的人和事仍会记进记忆，人物、地点、时间在“人物”和“时间线”里看。</Empty>;
  return <div className="pt-state">
    <div className="pt-search"><Icon name="search" size={16} /><input value={find} placeholder="找一项状态" onChange={(event) => setFind(event.target.value)} /><Switch on={edit} onChange={setEdit} label="改数值" /></div>
    {word ? <div className="pt-pairs">{found.map(({ path, value }) => <div key={path.join('.')} className="pt-pair is-long" {...(edit ? { onClick: () => void change(path, value), 'data-editable': 'true' } : {})}><span>{path.join(' › ')}</span><b>{plain(value)}</b></div>)}{!found.length ? <p className="pt-dim">没有找到</p> : null}</div>
      : blocks.map((block) => <section key={block.title} className="pt-board"><h4>{block.title}</h4>{block.parts.length === 1 && typeof readPath(tree, block.parts[0]!) === 'object' ? <Tree value={readPath(tree, block.parts[0]!) as Json} path={block.parts[0]!} hints={hints} onEdit={edit ? change : null} /> : block.parts.every((path) => path.length === 1) ? <Tree value={Object.fromEntries(block.parts.map(([key]) => [key!, tree[key!]!]))} path={[]} hints={hints} onEdit={edit ? change : null} /> : block.parts.map((path) => <Tree key={path.join('.')} value={{ [path.at(-1)!]: readPath(tree, path) as Json }} path={path.slice(0, -1)} hints={hints} onEdit={edit ? change : null} />)}</section>)}
    {!word && empty.length ? <section className="pt-board"><h4>还空着</h4><div className="pt-tags">{empty.map((title) => <Chip key={title}>{title}</Chip>)}</div></section> : null}
    <div className="pt-row"><Button small icon="copy" onClick={() => void desk.call('state.full', { story: story.id }).then((full) => desk.copyOut(JSON.stringify(full, null, 2), '完整状态已复制'), (error: Error) => desk.toast('error', error.message))}>复制完整状态</Button></div>
  </div>;
}
