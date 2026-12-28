/** Technical readiness and evidence of understanding advance independently. */
import { useEffect, useMemo, useState } from 'react';
import { redact } from '../../sandbox/diagnostics';
import type { CompileHandoff, CompileStage, HandoffState, JobView, PackDetail, ReviewLedger, ReviewProgress, ReviewSnapshot } from '../../shared/api';
import { modelName, TIERS } from '../../shared/courier';
import { PACK_FILES } from '../../shared/pack';
import { compilePhrase, type CompileIntent } from '../../shared/phrases';
import { compileHistory, desk, sameEdition, useDesk, useJob } from '../store/desk';
import { gather, PIECE } from '../store/media';
import { Area, Button, Chip, Field, Pick, Switch, useAsync } from './basic';
import { Cases, Evidence, Issues, Progress, PublicNotes, resumeLabel, Usage } from './Observe';

const kinds = { fact: '原文明示', observation: '运行观察', inference: '意图推断', design: '新增设计' };
const stages: Record<CompileStage, string> = { compile: '技术编译', repair: '补齐待办', review: '首编审读', diff: '差异复核', resume: '断点续审', recompile: '接续编译', verify: '验证', publish: '发布', install: '仅安装成品' };
export const handoffLabels: Record<HandoffState, string> = {
  queued: '已排队', dispatched: '已发送', claimed: '已领取', reviewing: '审读中', submitted: '已交回材料', recompiling: '正在续编',
  verified: '已验证', published: '已发布', waiting_writer: '等待主笔', paused: '已暂停', failed: '失败', cancelled: '已取消',
};
const assigned = { writer: '主笔', courier: '信使', manual: '手动交接', service: '本地服务' };
const authors = { writer: '主笔', reviewer: '审读者', player: '玩家' };

export function handoffOf(job: JobView): CompileHandoff | undefined {
  const prior = job.handoff;
  const inputs = prior?.inputs.length ? prior.inputs : job.inputs?.length ? job.inputs : job.source && job.source !== job.dir ? [job.source] : [];
  return inputs.length ? {
    ...prior, inputs, overlay: prior?.overlay || job.overlay, dir: prior?.dir || job.dir,
    cursor: prior?.cursor ?? job.review?.cursor, pack: job.pack ?? prior?.pack,
  } : undefined;
}

export type WriterTarget = { to?: string; model?: string };
export function WriterChoice({ target, onChange }: { target: WriterTarget; onChange: (target: WriterTarget) => void }) {
  const courier = useDesk(state => state.library?.courier);
  const { value, problem, again } = useAsync(() => desk.call('writer.list', {}), [courier]);
  const models = [...new Set([...(value?.models ?? []), ...TIERS.map(tier => tier.id)])];
  return <>
    <Pick label="首编交给哪段对话" value={target.to ?? ''} onChange={to => onChange({ ...target, to: to || undefined })}
      options={[{ value: '', label: '沿用主笔设置' }, ...(value?.talks ?? []).map(talk => ({ value: talk.id, label: redact(talk.title || talk.id) + (talk.busy ? ' · 忙碌' : '') }))]} />
    <Pick label="主笔模型" value={target.model ?? ''} onChange={model => onChange({ ...target, model: model || undefined })}
      options={[{ value: '', label: '沿用此前选择' }, ...models.map(id => ({ value: id, label: modelName(redact(id)) }))]} />
    {(problem || value?.awake === false) && <p className="pt-dim">{problem ? redact(problem) : '信使不在岗，可手动发送口令。'} <Button small onClick={again}>刷新主笔</Button></p>}
  </>;
}

function openJob(id: string) {
  desk.go({ at: 'intake' });
  void desk.follow(id);
}

function Relay({ job, handoff }: { job: JobView; handoff?: CompileHandoff }) {
  const { stage, handoffState: state, assignee, successorJobId } = job;
  const [sending, setSending] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [target, setTarget] = useState<WriterTarget>({});
  const [selected, setSelected] = useState<CompileIntent>();
  const [inputs, setInputs] = useState('');
  const [overlay, setOverlay] = useState('');
  const [install, setInstall] = useState<boolean>();
  const voice = useDesk(store => store.voice && !store.library?.courier);
  const paused = state === 'paused' || state === 'cancelled';
  const intent = paused ? 'resume' : selected ?? (stage === 'diff' || stage === 'resume' ? stage : job.state === 'pending' ? 'repair' : state === 'published' || job.review?.status === 'complete' ? 'diff' : 'review');
  const phrase = compilePhrase('job:' + job.id, intent);
  const running = job.state === 'running';
  const assignedAlready = state === 'dispatched' || state === 'claimed' || state === 'reviewing' || state === 'queued';
  const canReview = !running && !!handoff?.inputs.length && (stage !== 'install' || !!handoff.review) && !['cancelled', 'failed'].includes(job.state);
  const sendHere = voice && !target.to && !target.model && !paused && state === 'waiting_writer';
  const run = async (op: Parameters<typeof desk.jobAction>[0], options?: Parameters<typeof desk.jobAction>[2]) => {
    const route = desk.get().route;
    setSending(true);
    try {
      const answer = await desk.jobAction(op, job, options);
      if (!answer) return;
      if (answer.id !== job.id && route.at === 'pack' && desk.get().route === route) openJob(answer.id);
      else if (op === 'job.resume' && options?.stage === 'recompile' && answer.id === job.id && answer.state !== 'running') {
        desk.toast('info', answer.waitReason ? redact(answer.waitReason) : '工坊材料没有变化，沿用已有作业。');
      }
      // Explicit delivery in an attached conversation when the service reports no courier.
      if (op === 'job.handoff' && sendHere && answer.id === job.id && answer.handoffState === 'waiting_writer' && answer.stage === intent) {
        const sent = await desk.link.say(phrase);
        desk.toast(sent ? 'info' : 'warning', sent ? '已把口令送到当前对话，等待主笔领取' : '当前对话未接收，请复制口令');
      }
    } finally { setSending(false); }
  };
  const recompile = () => run('job.resume', { stage: 'recompile', ...(install !== undefined && { install }),
    ...(inputs.trim() && { inputs: inputs.split(/\r?\n/).map(path => path.trim().replace(/^"|"$/g, '')).filter(Boolean) }),
    ...(overlay.trim() && { overlay: overlay.trim().replace(/^"|"$/g, '') }) });
  return <div className="pt-relay" data-job={job.id} data-root-job={job.rootJobId} data-attempt={job.attemptId} data-stage={stage} data-handoff={state}>
    <h4>首编接力<small>{stage ? stages[stage] : '历史记录'}</small>
      <Chip tone={state === 'published' ? 'good' : state === 'failed' ? 'bad' : state === 'waiting_writer' ? 'warn' : 'accent'}>{state ? handoffLabels[state] : '未记录'}</Chip></h4>
    {job.waitReason && <p role="status" className="pt-notice">{redact(job.waitReason)}</p>}
    {assignee && <Evidence rows={[[ assignee.kind === 'service' ? '技术处理' : '接手方', assigned[assignee.kind] ], ['接手对话', assignee.conversation], ['模型', assignee.model],
      ['领取时间', assignee.claimedAt != null ? new Date(assignee.claimedAt).toLocaleString() : undefined]]} />}
    <div className="pt-row">
      {job.parentJobId && <Button small data-job-action="parent" onClick={() => openJob(job.parentJobId!)}>查看前次作业</Button>}
      {successorJobId && <Button small kind="main" data-job-action="successor" onClick={() => openJob(successorJobId)}>查看后继作业</Button>}
      {!successorJobId && !paused && state !== 'published' && state !== 'failed' && stage !== 'install' && <>
        <Button small disabled={sending} data-job-action="pause" onClick={() => void run('job.pause')}>暂停</Button>
        {!running && <Button small disabled={sending} data-job-action="cancel" onClick={() => void run('job.cancel')}>取消接力</Button>}
      </>}
      <Button small kind="quiet" icon="again" onClick={() => void desk.run(() => desk.readJob(job.id))}>刷新进度</Button>
    </div>
    {!successorJobId && !running && <>
      <div className="pt-row">
        {canReview && !assignedAlready && <Button small icon="quill" kind="main" disabled={sending} data-job-action={paused ? 'resume' : 'handoff'}
          onClick={() => void (paused ? run('job.resume', { stage: intent }) : run('job.handoff', { stage: intent, ...target }))}>
          {intent === 'repair' ? '交给主笔补完' : intent === 'diff' ? '交给主笔复核' : intent === 'resume' ? '断点续审' : '继续深度审读'}</Button>}
        {handoff && (stage !== 'install' || handoff.review || job.state === 'failed') &&
          <Button small icon="hammer" disabled={sending} data-job-action={paused && !canReview ? 'resume' : 'recompile'} onClick={() => void recompile()}>{paused && job.state === 'cancelled' ? '恢复编译' : '接续编译'}</Button>}
        {job.state === 'ready' && !job.installed && !job.pack && <Button small disabled={sending} data-job-action="install"
          onClick={() => void run('job.resume', { stage: 'install' })}>只安装这份成品</Button>}
      </div>
      {canReview && !assignedAlready && <>
        {sendHere && <small>信使不在岗，点击交接会将口令发到当前对话。</small>}
        {!paused && <details className="pt-record" onToggle={event => setSelecting(event.currentTarget.open)}><summary><b>选择主笔与接力内容</b><small>{stages[intent]}</small></summary><div>
          <Pick label="接力内容" value={intent} onChange={value => setSelected(value as CompileIntent)}
            options={(['review', 'diff', 'resume', 'repair'] as const).map(value => ({ value, label: stages[value] }))} />
          {selecting && <WriterChoice target={target} onChange={setTarget} />}
        </div></details>}
        {!paused && <div className="pt-byhand" data-manual={intent}><code>{phrase}</code><Button small icon="copy" onClick={() => void desk.copyOut(phrase)}>复制口令</Button></div>}
      </>}
      {!!handoff?.review && <details className="pt-record"><summary><b>调整续编材料</b><small>留空沿用工坊</small></summary><div>
        <Area label="替换有序输入，每行一份本机路径" value={inputs} onChange={setInputs} />
        <Field label="更换 overlay 路径" value={overlay} onChange={setOverlay} />
        <Switch label="续编通过后安装" on={install ?? job.install ?? true} onChange={setInstall} />
      </div></details>}
    </>}
  </div>;
}

export function Review({ job, handoff, progress, snapshot = job?.reviewSnapshot }: {
  job?: JobView; handoff?: CompileHandoff; progress?: ReviewProgress; snapshot?: ReviewSnapshot;
}) {
  const value = snapshot?.progress ?? progress;
  const evidence = snapshot?.evidence ?? job?.evidence;
  const ref = snapshot?.pack ?? job?.pack ?? handoff?.pack;
  return <section className="pt-board pt-observe pt-review" data-status={value?.status}>
    {job?.id && <Relay key={job.id} job={job} handoff={handoff} />}
    <div className="pt-leaf" data-review="snapshot" data-review-version={ref?.reviewVersion}>
      <h4>理解与玩法增强<small>{snapshot ? '本次只读快照' : '本次记录'}</small></h4>
      {ref && <Evidence rows={[[ '玩法版本', ref.version ], ['审读版本', ref.reviewVersion]]} />}
      {value ? <Progress value={value} /> : <p className="pt-dim">尚无审读证据。技术可玩版可以先开局。</p>}
      <PublicNotes snapshot={snapshot} />
      {snapshot && <details className="pt-record"><summary><b>核对这份快照</b><small>{new Date(snapshot.at).toLocaleString()}</small></summary><div>
        <Evidence rows={[[ '原件指纹', snapshot.inputFingerprint ], ['工坊修订', snapshot.workshopRevision], ['证据文件', snapshot.file], ['摘要', snapshot.hash],
          ['通过用例', evidence?.engineVerified.cases.join('、')], ['验证运行', evidence?.engineVerified.runs.join('、')]]} />
        {evidence?.subjective.map((entry, i) => <p key={i}>{authors[entry.by]} · {redact(entry.text)}</p>)}
        <Issues issues={evidence?.technical.problems} />
      </div></details>}
    </div>
    {job?.workshopProgress && <div className="pt-leaf" data-review="workshop">
      <h4>共享工坊<small>实时进度 · 同一根作业</small></h4>
      <p className="pt-dim">工坊可以继续审读。上方快照只记录本次产物交付时的证据。</p>
      <Progress value={job.workshopProgress} live />
    </div>}
    {(handoff || job?.id) && <details className="pt-record"><summary><b>装订交接</b><small>{handoff?.inputs.length ?? 0} 份输入</small></summary>
      <div><Evidence rows={[
        ['根作业', job?.rootJobId ?? handoff?.rootJobId], ['作业编号', job?.id], ['尝试编号', job?.attemptId ?? handoff?.attemptId],
        ['前次作业', job?.parentJobId], ['后继作业', job?.successorJobId], ['工坊', job?.workshopDir ?? handoff?.workshopDir],
        ...handoff?.inputs.map((file, i): [string, string] => [`原始输入 ${i + 1}`, file]) ?? [],
        ['补充文件', handoff?.overlay], ['产物目录', handoff?.dir], ['工坊台账', handoff?.review], ['接续点', resumeLabel(handoff?.cursor)],
      ]} />{handoff && <Button small icon="copy" onClick={() => void desk.copyOut(redact(JSON.stringify(handoff, null, 2)), '交接信息已复制')}>复制交接信息</Button>}</div>
    </details>}
    {!job && !handoff?.attemptId && !!handoff?.inputs.length && <Button small icon="hammer" onClick={() => {
      desk.go({ at: 'intake' }); void desk.compile({ inputs: handoff.inputs, overlay: handoff.overlay || undefined, handoff });
    }}>从交接材料接续编译</Button>}
    <Usage rows={job?.usage} />
  </section>;
}

function Coverage({ ledger }: { ledger: ReviewLedger }) {
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const rows = useMemo(() => Object.entries(ledger.coverage), [ledger]);
  const found = useMemo(() => {
    const word = search.trim().toLowerCase();
    return word ? rows.filter(([source, row]) => source.toLowerCase().includes(word) || row.hash.includes(word)) : rows;
  }, [rows, search]);
  const size = 60;
  const pages = Math.max(1, Math.ceil(found.length / size));
  const current = Math.min(page, pages - 1);
  return <details className="pt-record"><summary><b>来源覆盖</b><small>{rows.length} 项</small></summary><div>
    <Field label="按来源编号或内容标识查找" value={search} onChange={next => { setSearch(next); setPage(0); }} />
    <div className="pt-row"><span>{found.length} 项 · 第 {current + 1} / {pages} 页</span>
      <Button small disabled={!current} onClick={() => setPage(current - 1)}>上一页</Button>
      <Button small disabled={current + 1 >= pages} onClick={() => setPage(current + 1)}>下一页</Button>
    </div>
    {found.slice(current * size, (current + 1) * size).map(([source, row]) => <div key={source}>
      <b>{redact(source)}</b> <Chip tone={row.stale ? 'warn' : row.complete ? 'good' : 'dim'}>{row.stale ? '需复查' : row.complete ? '已读完' : '未读完'}</Chip>
      <Evidence rows={[[ '内容标识', row.hash ], ['已读区间', row.ranges.map(([start, end]) => `[${start}, ${end})`).join('、') || '未记录']]} />
    </div>)}
  </div></details>;
}

function LedgerEvidence({ detail }: { detail: PackDetail }) {
  const { id, version, reviewVersion } = detail.manifest;
  const { value, problem, busy, again } = useAsync(async () => {
    const data = await gather(offset => desk.call('pack.file', { id, version, reviewVersion, name: PACK_FILES.review, offset, limit: PIECE }));
    return JSON.parse(new TextDecoder().decode(data)) as ReviewLedger;
  }, [id, version, reviewVersion]);
  if (!value) return <p className="pt-dim">{busy ? '正在读取理解台账…' : problem}<Button small icon="again" onClick={again}>重新读取</Button></p>;
  return <section className="pt-board pt-observe">
    <h4>理解台账<small>{value.updatedAt && new Date(value.updatedAt).toLocaleString()}</small><Button small icon="again" kind="quiet" onClick={again}>刷新台账</Button></h4>
    <Coverage ledger={value} />
    {Object.entries(kinds).map(([kind, title]) => {
      const notes = value.annotations.filter((row) => row.kind === kind);
      return <details key={kind} className="pt-record"><summary><b>{title}</b><small>{notes.length} 项</small></summary><div>
        {notes.map((row) => <article className="pt-memo" key={row.id}><b>{redact(row.id)} {row.stale && <Chip tone="warn">需复查</Chip>}</b><p className="pt-preview">{redact(row.text)}</p>
          <Evidence rows={[[ '来源', row.sources.join('、') ], ['依赖', row.dependsOn?.join('、')], ['分歧', row.conflicts?.join('、')], ['核对用例', row.cases?.join('、')],
            ['开场', row.openings?.join('、')], ['场景', row.scenes?.join('、')], ['原有行为', row.original], ['保留', row.preserve?.join('、')],
            ['新增', row.enhancement], ['相反证据', row.counterEvidence?.join('、')], ['待查', row.unresolved?.join('、')], ['机制', row.mechanisms?.join('、') ]]} />
        </article>)}
      </div></details>;
    })}
    {value.questions.map((text, i) => <p key={i} className="pt-issue">待解问题 · {redact(text)}</p>)}
    {value.conflicts.map((text, i) => <p key={i} className="pt-issue">尚有分歧 · {redact(text)}</p>)}
    <Cases cases={value.cases} details />
  </section>;
}

export function Understanding({ detail }: { detail: PackDetail & { jobId?: string } }) {
  const jobs = useDesk(state => state.jobs);
  const attempt = detail.handoff?.attemptId;
  const library = useDesk(state => state.library);
  const cached = compileHistory(library, jobs).find(item => sameEdition(item.pack, detail.manifest) && (!attempt || attempt === item.attemptId));
  // Legacy details have an attempt id, but no job id. The parent's persisted link is authoritative.
  const parent = detail.handoff?.parentJobId;
  const id = detail.jobId ?? cached?.id ?? (parent ? jobs[parent]?.successorJobId : detail.handoff?.rootJobId);
  useEffect(() => {
    if (!id && parent) void desk.run(() => desk.readJob(parent));
  }, [id, parent]);
  const record = useJob(id);
  const problem = useDesk(state => id ? state.jobErrors[id] : parent && state.jobErrors[parent]);
  const job = record && sameEdition(record.pack, detail.manifest) && (!attempt || attempt === record.attemptId) ? record : undefined;
  const handoff = job && handoffOf(job) || detail.handoff;
  const snapshot = detail.reviewSnapshot ?? job?.reviewSnapshot ?? (sameEdition(handoff?.reviewSnapshot?.pack, detail.manifest) ? handoff?.reviewSnapshot : undefined);
  const [open, setOpen] = useState(false);
  return <>{problem && <p role="alert" className="pt-notice">未取得最新接力进度 · {problem}</p>}
    {id && !job && <div className="pt-row"><span>{problem ? '暂时无法核对作业。' : record ? '作业信息与当前快照不符。' : '正在核对作业…'}</span>
      <Button small onClick={() => openJob(id)}>查看装订记录</Button></div>}
    <Review job={job} progress={detail.review ?? job?.review} handoff={handoff} snapshot={snapshot} />
    {snapshot || detail.review || handoff?.review || detail.manifest.capabilityIndex ? <details className="pt-record"
      onToggle={event => setOpen(event.currentTarget.open)}><summary><b>理解台账</b><small>按需读取 · 含原件细节与剧透</small></summary>
      <div>{open && <LedgerEvidence detail={detail} />}</div></details> : <p className="pt-dim">此版本没有可核对的理解台账。</p>}
  </>;
}

export function Capabilities({ detail }: { detail: PackDetail }) {
  const index = detail.manifest.capabilityIndex;
  if (!index && !detail.dynamicViews?.length) return null;
  return <section className="pt-board pt-observe"><h4>机制与新增能力</h4>
    {index && <Evidence rows={[
      ['机制', index.mechanisms.join('、') || '无'], ['动作', index.actions.join('、')], ['函数', index.functions.map((fn) => fn.name).join('、')],
      ['任务', index.tasks.join('、')], ['视图', index.views.join('、')], ['来源总数', index.sourceCount ?? index.sources?.length],
      ...Object.entries(index.bindings ?? {}).map(([key, target]): [string, string] => [key, target]),
    ]} />}
    {detail.dynamicViews?.map((view) => <article key={view.id} className="pt-memo"><b>{view.title}</b>
      <Evidence rows={[[ '所属机制', view.mechanismId ], ['状态', view.paths?.join('、')], ['动作', view.actions?.join('、')]]} /></article>)}
  </section>;
}
