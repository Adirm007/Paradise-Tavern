import { useEffect, useState } from 'react';
import { redact } from '../../sandbox/diagnostics';
import type { CapabilityAnswer, CapabilityKind, InspectView, StoryView, TaskView } from '../../shared/api';
import { Button, Chip, Field } from '../parts/basic';
import { Cases, Diagnostics, Evidence, Issues, resumeLabel } from '../parts/Observe';
import { activeTask, desk, effectiveOf } from '../store/desk';

function Task({ story, item, refresh }: { story: string; item: TaskView; refresh: () => void }) {
  const [busy, setBusy] = useState(false);
  const progress = item.progress;
  const active = activeTask(item);
  const resume = item.supersededBy === undefined && (item.cancelled || /^(failed|error|cancelled|paused|canceled|aborted|retained)$/.test(item.status ?? ''));
  const control = async () => {
    setBusy(true);
    try {
      await desk.call(active ? 'task.cancel' : 'task.resume', { story, id: item.id });
      if (active) desk.host.stopWaiting(story, item.id);
      refresh();
      await desk.sync();
    } catch (error) { desk.toast('error', redact((error as Error).message)); }
    finally { setBusy(false); }
  };
  return <article className="pt-memo" data-task={item.id} data-due={item.due} data-snapshot={item.snapshotId && redact(item.snapshotId)} data-superseded-by={item.supersededBy}>
    <b>#{item.id} · {redact(item.title)}</b>
    <Evidence rows={[
      ['状态', [item.status ?? '待办', item.cancelled ? '已中止' : ''].filter(Boolean).join(' · ')],
      ['阶段', progress?.phase || item.phase], ['当前工作', progress?.detail && redact(progress.detail)],
      ['进度', progress?.completed !== undefined || progress?.total !== undefined ? `${progress.completed ?? '—'} / ${progress.total ?? '—'}` : undefined],
      ['步骤', progress?.steps], ['耗时', progress?.elapsedMs === undefined ? undefined : `${progress.elapsedMs} ms`],
      ['到期时标', item.due], ['决策快照', item.snapshotId], ['后继任务', item.supersededBy != null ? '#' + item.supersededBy : undefined],
      ['冻结版本', item.effective?.stamp], ['起点', item.baseTurn], ['目标分支', item.targetBranch], ['修订', item.revisionId], ['视角', item.perspective],
      ['中断原因', progress?.reason && redact(progress.reason)], ['错误', item.error && redact(item.error)],
    ]} />
    {progress?.total && progress.completed !== undefined ? <progress value={progress.completed} max={progress.total} aria-label={redact(item.title)} /> : null}
    <div className="pt-row">
      {active && (!item.status || /^(open|pending|ready|queued|waiting)$/.test(item.status)) && <Button small onClick={() => void desk.ask(item.id, story)}>请主笔推演</Button>}
      {(active || resume) && <Button small disabled={busy} onClick={() => void control()}>{active ? '中止任务' : '接续任务'}</Button>}
    </div>
  </article>;
}

function Tasks({ story, snapshot }: { story: StoryView; snapshot?: TaskView[] }) {
  const [items, setItems] = useState<TaskView[]>();
  const [problem, setProblem] = useState('');
  const [round, setRound] = useState(0);
  const refresh = () => setRound((n) => n + 1);
  useEffect(() => {
    let live = true, timer = 0;
    const poll = async () => {
      try {
        const tasks = await desk.call('task.list', { story: story.id });
        if (!live) return;
        setItems(tasks); setProblem('');
        if (tasks.some(activeTask)) timer = window.setTimeout(poll, 1800);
      } catch (error) { if (live) setProblem(redact((error as Error).message)); }
    };
    void poll();
    return () => { live = false; clearTimeout(timer); };
  }, [story.id, story.head, story.rev, round, story.tasks]);
  const list = items ?? snapshot ?? story.tasks;
  const past = snapshot?.filter((item) => !list.some((task) => item.id === task.id)) ?? [];
  return <section className="pt-board pt-observe"><h4>后台任务<small>{list.length} 项</small><Button kind="quiet" icon="again" small tip="刷新任务" onClick={refresh} /></h4>
    {problem && <p role="alert" className="pt-notice">{problem}</p>}
    {list.map((item) => <Task key={item.id} story={story.id} item={item} refresh={refresh} />)}
    {past.length > 0 && <details className="pt-record"><summary><b>本幕记录</b></summary><div>{past.map(item => <article key={item.id}><b>#{item.id} {redact(item.title)}</b>
      <Evidence rows={[[ '状态', item.status || item.phase ], ['到期时标', item.due], ['决策快照', item.snapshotId], ['后继任务', item.supersededBy]]} /></article>)}</div></details>}
  </section>;
}

const category: Record<CapabilityKind, string> = {
  mechanism: '机制', action: '动作', function: '函数', program: '程序', rule: '规则', task: '任务', schedule: '排程',
  belief: '认知', view: '视图', field: '字段', mapping: '映射', binding: '绑定', initial: '初态', source: '来源',
};

function Discovery({ story }: { story: StoryView }) {
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [pages, setPages] = useState<number[]>([]);
  const [result, setResult] = useState<CapabilityAnswer>();
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const lookup = async (text: string, offsets: number[]) => {
    if (busy) return;
    setBusy(true);
    setProblem('');
    try {
      const answer = await desk.call('capabilities', {
        story: story.id, head: story.head, stamp: effectiveOf(story)?.stamp, turnToken: story.staged?.token,
        query: text || undefined, offset: offsets.at(-1) ?? 0, limit: 20,
      });
      setSearch(text); setPages(offsets); setResult(answer);
    } catch (error) { setProblem(redact((error as Error).message)); }
    finally { setBusy(false); }
  };
  return <details className="pt-record" data-capabilities=""><summary><b>查找本幕能力</b><small>只看当前视角可用的条目</small></summary><div>
    <div className="pt-row"><Field label="能力、动作或对象" value={query} onChange={setQuery} onEnter={() => void lookup(query.trim(), [])} />
      <Button small disabled={busy} onClick={() => void lookup(query.trim(), [])}>{busy ? '正在查找…' : '查找'}</Button></div>
    {problem && <p className="pt-notice" role="alert">{problem}</p>}
    {result && <>
      <p>{search && `「${redact(search)}」 · `}{redact(result.perspective)} · {result.total ? `${result.offset + 1}–${result.offset + result.entries.length} / ${result.total}` : '没有符合的能力，仍可自由行动。'}</p>
      {result.entries.map((entry, i) => <article className="pt-memo" key={i}>
        <b>{category[entry.kind]} · {redact(entry.title ?? entry.id)}</b>
        <Evidence rows={[[ '编号', entry.id ], ['机制', entry.mechanismId], ['修订', entry.revisionId], ['说明', entry.description],
          ['调用', entry.invoke && `${entry.invoke.via} · ${entry.invoke.target}`], ['参数', entry.parameters !== undefined ? JSON.stringify(entry.parameters) : undefined],
          ['作用对象', entry.objects?.join('、')], ['触发', entry.triggers?.join('、')], ['来源', entry.sourceIds?.join('、')]]} />
      </article>)}
      <div className="pt-row">
        {pages.length > 0 && <Button small disabled={busy} onClick={() => void lookup(search, pages.slice(0, -1))}>上一页</Button>}
        {result.next !== undefined && <Button small disabled={busy} onClick={() => void lookup(search, [...pages, result.next!])}>下一页</Button>}
      </div>
    </>}
  </div></details>;
}

const beliefs = { fact: '事实', hearsay: '见闻', inference: '推断', false_belief: '误信' };
function World({ story }: { story: StoryView }) {
  const { migration, schedules, beliefs: learned } = story;
  const [retrying, setRetrying] = useState(false);
  const hasPageConflict = Boolean(migration?.conflicts.some(issue => issue.where?.startsWith('page/')));
  const retryIgnorePage = async () => {
    if (!migration) return;
    setRetrying(true);
    const result = await desk.run(() => desk.call('story.rebind', {
      story: story.id, packId: migration.to.id, version: migration.to.version, discardPageConflicts: true,
    }));
    setRetrying(false);
    if (!result) return;
    const issues = result.migration?.conflicts ?? [];
    if (!issues.length && !result.migration?.resume) desk.toast('good', '已忽略过时页面暂存并完成换版');
    if (result.backup?.file) desk.saved(result.backup.file);
  };
  return <>
    {migration && <section className="pt-board pt-observe" data-migration={migration.to.version}>
      <h4>版本衔接<small>{migration.conflicts.length ? '有冲突' : migration.resume ? '留有接续点' : '迁移记录'}</small></h4>
      <Evidence rows={[[ '原卡包', `${migration.from.id} · ${migration.from.version}` ], ['目标卡包', `${migration.to.id} · ${migration.to.version}`],
        ['起点', migration.baseTurn], ['后继幕', migration.successorTurn], ['沿用修订', migration.retained?.join('、')],
        ['应用修订', migration.applied?.join('、')], ['接续点', resumeLabel(migration.resume)]]} />
      <Issues issues={migration.conflicts} />
      {hasPageConflict && <div className="pt-row"><Button small disabled={retrying} onClick={() => void retryIgnorePage()}>{retrying ? '正在重试…' : '忽略过时页面暂存并重试升级'}</Button></div>}
    </section>}
    {(schedules || learned) && <section className="pt-board pt-observe" data-world="">
      <h4>本分支的世界记录</h4>
      {schedules && <details className="pt-record"><summary><b>排程</b><small>{schedules.length} 条 · 按世界时标</small></summary><div>
        {[...schedules].sort((a, b) => a.due - b.due || a.id - b.id).map(entry => <article key={entry.id} data-schedule={entry.id} data-due={entry.due}>
          <b>#{entry.id} · {redact(entry.status)}</b>
          <Evidence rows={[[ '到期时标', entry.due ], ['登记幕', entry.bornTurn], ['视角', entry.perspective], ['修订', entry.revisionId]]} />
        </article>)}
      </div></details>}
      {learned && <details className="pt-record"><summary><b>人物认知</b><small>{learned.length} 条 · 不展开秘密原文</small></summary><div>
        {learned.map(item => <article key={item.id} data-belief={item.id}>
          <b>#{item.id} · {redact(item.character)} · {beliefs[item.kind]}</b>
          <Evidence rows={[[ '登记幕', item.bornTurn ], ['获知时标', item.learnedAt], ['取代记录', item.supersedes],
            ['传播环节数', item.via?.length], ['关联记忆', item.memId]]} />
        </article>)}
      </div></details>}
    </section>}
  </>;
}

export function Journal({ story, packet }: { story: StoryView; packet?: InspectView | null }) {
  const version = effectiveOf(story) ?? packet?.effective;
  const revisions = packet?.revisions ?? story.revisions ?? story.card?.revisions ?? [];
  return <>
    <World story={story} />
    {story.card && <Discovery key={JSON.stringify([story.id, story.head, story.staged?.token, version?.stamp, story.rev])} story={story} />}
    <Tasks key={JSON.stringify([story.id, story.head])} story={story} snapshot={packet?.tasks} />
    {story.liveEvolution && <p className="pt-dim">边玩边扩展 · {story.liveEvolution.effective ? '开启' : '关闭'} · {story.liveEvolution.source === 'story' ? '本故事设置' : '跟随全局'}</p>}
    {(version || revisions.length > 0) && <section className="pt-board pt-observe"><h4>本幕生效机制<small>基础版 {version?.basePackVersion ?? story.card?.version}</small></h4>
      {version && <Evidence rows={[[ '有效版本', version.stamp ], ['视图版本', version.viewStamp], ['生效顺序', version.revisions.join(' → ') || '仅基础卡'], ['本幕草稿', version.draft?.join('、')]]} />}
      {revisions.map((item) => <details className="pt-record" key={item.id} data-revision={item.id}>
        <summary><b>{redact(item.title || item.mechanismId)}</b><small>{version?.draft?.includes(item.id) ? '草稿' : item.status} · {item.id}</small></summary>
        <div><Evidence rows={[[ '机制编号', item.mechanismId ], ['父修订', item.parentRevision ?? '无'], ['来源', item.sources?.join('、') || '未记录'],
          ['状态', item.status], ['生效幕', item.bornTurn], ['顺序', item.seq], ['基础版', item.basePackVersion],
          ['动作', item.actions?.map((one) => one.title).join('、')], ['视图', item.views?.map((one) => one.title).join('、')]]} />
          {item.report && <>
            <p><Chip tone={item.report.ok ? 'good' : 'warn'}>试算{item.report.cancelled ? '已中止' : item.report.ok ? '通过' : '失败'}</Chip> {item.report.changes.length} 处变化 · {item.report.effects?.length ?? 0} 项外部意图</p>
            <Evidence rows={[[ '变化字段', item.report.changes.map(change => [change.system, change.scope, JSON.stringify(change.path)].filter(Boolean).join(' › ')).join('、') ], ['触发', item.report.fired?.join('、')], ['已完成', item.report.completed?.join('、')], ['接续点', resumeLabel(item.report.resume)]]} />
            <Cases cases={item.report.cases} /><Issues issues={item.report.errors} />
          </>}
        </div>
      </details>)}
    </section>}
    {packet?.operations?.length ? <section className="pt-board pt-observe"><h4>本幕操作</h4>
      {packet.operations.map((op) => <article className="pt-memo" key={op.opId}><b>{op.kind} · {op.status}</b>
        <Evidence rows={[[ '操作编号', op.opId ], ['发生时间', new Date(op.at).toLocaleString()], ['修订', op.revisionId], ['变化字段', op.changes?.map((one) => one.path.join(' › ')).join('、')], ['结果', op.result && redact(op.result)]]} />
        <Issues issues={op.errors} />
      </article>)}
    </section> : null}
    <Issues issues={packet?.errors} />
    <Diagnostics data={packet?.diagnostics} comparisons={packet?.comparisons} usage={[...story.usage ?? [], ...packet?.usage ?? []]} />
  </>;
}
