/** Brings a story over from the old host: every line, every swipe, every value it can find. */
import { useEffect, useState } from 'react';
import type { ImportReport } from '../../shared/api';
import { Button, Drop, Empty, Field, FileButton, Pick, Placards, Rule } from '../parts/basic';
import type { IconName } from '../parts/Icon';
import { OldSave } from '../parts/OldSave';
import { desk, useDesk } from '../store/desk';
import { stash } from './Library';

const CARRIED: { icon: IconName; title: string; text: string }[] = [
  { icon: 'book', title: '每一楼正文', text: '你写的、对方写的、隐藏的楼层，正文一个字不改，连读不懂的行也原样留底。' },
  { icon: 'spark', title: '拆掉旧外壳', text: '只为单次回复而生的标签、思考稿、自带小结、变量咒语，从正文里拿走。这张卡自己会排版的演出留着。' },
  { icon: 'tree', title: '每个滑动版本', text: '左右滑动留下的旧版本，会变成时间线上的岔路，随时能走回去。' },
  { icon: 'gauge', title: '每一次数值变化', text: '变量框架、小白X、原生变量都认得。先读存档里的快照，没有快照就从头重放。' },
  { icon: 'memory', title: '可以回想的往事', text: '旧总结、记忆表格、逐条小结都收下，没有小结的也认得出谁在场。几百楼之前的人和事，提到就想得起来。' },
];

export function ImportScene({ id }: { id?: string }) {
  const packs = useDesk((state) => state.library!.packs.filter((item) => item.usable).map((item) => `${item.id}\u0000${item.title}`).join('\u0001'));
  const list = packs ? packs.split('\u0001').map((item) => { const [value, label] = item.split('\u0000') as [string, string]; return { value, label }; }) : [];
  const [pack, setPack] = useState(id ?? list[0]?.value ?? '');
  const [path, setPath] = useState('');
  const people = useDesk((state) => state.library!.personas);
  const [who, setWho] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ id: string; report: ImportReport } | null>(null);
  const bring = async (input: { file?: File; path?: string }) => {
    if (!pack) { desk.toast('warning', '先选好这段旧档属于哪张卡'); return; }
    setBusy(true);
    const made = await desk.run(async () => { const upload = input.file ? await desk.link.upload(input.file, input.file.name) : undefined; return desk.call('story.import', { packId: pack, ...(who ? { who } : {}), ...(upload ? { upload } : {}), ...(input.path ? { path: input.path } : {}), ...(input.file ? { title: input.file.name.replace(/\.jsonl?$/i, '') } : {}) }); });
    setBusy(false);
    if (made) { setDone(made); await desk.open(made.id, true); }
  };
  useEffect(() => { const { file } = stash; stash.file = null; if (file) void bring({ file }); }, []);
  if (!list.length) return <Empty plate icon="book" title="先装订一张卡">旧档要接在对应的卡上，才知道每个数值是什么意思。<div className="pt-row is-center"><Button kind="main" onClick={() => desk.go({ at: 'intake' })}>去装订台</Button></div></Empty>;
  return <Drop className="pt-intake" hint="放下 .jsonl 聊天记录" onFiles={([file]) => { if (file) void bring({ file }); }}><div className="pt-scroll"><section className="pt-bench pt-panel"><h1>旧档迁入</h1><p>酒馆的聊天记录在 SillyTavern 的 <code>data/default-user/chats/角色名/</code> 里，是 .jsonl 文件。迁过来就是一份干净的新档，往事也记好了；原文件不会动。</p>
    <div className="pt-grid2"><Pick label="接在哪张卡上" value={pack} options={list} onChange={setPack} />{people.length ? <Pick label="旧档里的你" value={who} options={[{ value: '', label: '按旧档里的名字认' }, ...people.map((item) => ({ value: item.id, label: [item.name, item.note].filter(Boolean).join(' · ') }))]} onChange={setWho} /> : null}</div>
    <div className="pt-row is-center"><FileButton kind="main" icon="load" accept=".jsonl,.json,.txt" disabled={busy} onFiles={([file]) => void bring({ file: file! })}>{busy ? '正在搬…' : '选聊天记录'}</FileButton></div>
    <div className="pt-row is-center"><Field value={path} onChange={setPath} placeholder="或者贴上文件的完整路径" onEnter={() => { if (path.trim()) void bring({ path: path.trim() }); }} /><Button disabled={busy || !path.trim()} onClick={() => void bring({ path: path.trim() })}>迁入</Button></div>
    {done ? <><Rule>搬好了</Rule><div className="pt-facts is-center">{([['幕', done.report.turns], ['岔路', done.report.branches], ['状态快照', done.report.snapshots], ['重放的变化', done.report.replayed]] as const).filter(([, many]) => many).map(([name, many]) => <div key={name}><b>{many}</b><span>{name}</span></div>)}</div>{done.report.draft ? <p className="pt-dim">最后一句还没得到回复，已经放进输入框。</p> : null}{done.report.standing ? <p className="pt-dim">旧档里一直带着的作者注也搬来了，在「故事」里能看能改。</p> : null}<div className="pt-row is-center"><Button kind="main" icon="book" onClick={() => void desk.open(done.id)}>接着玩</Button></div><OldSave id={done.id} /></> : null}
  </section>{done ? null : <Placards items={CARRIED} />}</div></Drop>;
}
