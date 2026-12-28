/** Player-facing evidence. Pick individual fields: never dump a task payload, a script or a service response. */
import type { ReactNode } from 'react';
import { redact } from '../../sandbox/diagnostics';
import type { BehaviorBaseline, BehaviorCase, EvolutionIssue, RecallDiagnostics, ReviewProgress, ReviewSnapshot, UsageCategory, UsageLedger } from '../../shared/api';
import { Chip } from './basic';

const services = { embedding: '语义向量', rerank: '重排', writer: '主笔', task: '任务' };
const missing = '未返回';
export function Evidence({ rows }: { rows: [string, ReactNode][] }) {
  return <div className="pt-trace">{rows.map(([label, value], index) => value !== undefined && value !== null && value !== '' ?
    <div key={index}><span>{label}</span><b>{typeof value === 'string' ? redact(value) : value}</b></div> : null)}</div>;
}

const categories: Record<UsageCategory | 'unknown', string> = {
  first_compile: '首次编译', normal_turn: '正常回合', live_evolution: '边玩边扩展', external_memory: '外接记忆', unknown: '未分类记录',
};

export function Usage({ rows }: { rows?: UsageLedger[] }) {
  if (!rows?.length) return null;
  const groups = new Map<UsageCategory | 'unknown', UsageLedger[]>();
  const seen = new Set<string>();
  for (const row of rows) {
    const key = JSON.stringify([row.service, row.requestId]);
    if (row.requestId && seen.has(key)) continue;
    if (row.requestId) seen.add(key);
    const category = row.category ?? 'unknown';
    if (!groups.has(category)) groups.set(category, []);
    groups.get(category)!.push(row);
  }
  return <section className="pt-board pt-observe pt-usage"><h4>用量与费用<small>按每次调用记录</small></h4>
    <p className="pt-dim">合并调用只记一次。没有账单时费用未知，估算词元不计入实返。</p>
    {[...groups].map(([category, records]) => <div key={category} data-usage-category={category}>
      <h5>{categories[category] ?? category} · {records.length} 次</h5>
      {records.map((row, i) => <article key={i} data-service={row.service} data-category={category}
        data-reusable={row.reusable} data-merged={row.merged} data-local={row.local}>
        <p className="pt-tags"><Chip tone={row.ok ? 'good' : 'warn'}>{services[row.service]} · {row.ok ? '成功' : '失败'}</Chip>
          {row.local && <Chip>本地计算</Chip>}{row.reusable && <Chip>可复用</Chip>}{row.merged && <Chip>合并计量</Chip>}
          {redact(row.model)}</p>
        <Evidence rows={[
          ['调用时间', new Date(row.at).toLocaleString()], ['所属幕', row.turn], ['耗时', `${row.ms} ms`],
          ['传输字节', row.bytes ?? missing], ['估算词元', row.estimatedTokens ?? '未估算'],
          ['服务实返词元', `输入 ${row.inputTokens ?? missing} · 输出 ${row.outputTokens ?? missing} · 总计 ${row.totalTokens ?? missing}`],
          ['真实扣费', row.cost == null ? missing : `${row.cost} ${row.currency || '币种未返回'}`],
          ['故障', row.error],
        ]} />
        {(row.requestId || row.opId || row.storyId || row.revisionId || row.rootJobId || row.attemptId) &&
          <details><summary>调用归属</summary><Evidence rows={[[ '请求', row.requestId ], ['操作', row.opId], ['故事', row.storyId],
            ['修订', row.revisionId], ['根作业', row.rootJobId], ['尝试', row.attemptId]]} /></details>}
      </article>)}
    </div>)}
  </section>;
}

const baselines: Record<BehaviorBaseline, string> = {
  rawOriginal: '原件', overlaid: '加入补充', slicedOrNative: '拆解或原生', installed: '安装后',
};
const reviewLabels = { pending: '待审读', running: '进行中', paused: '已暂停', complete: '审读完成', failed: '未能完成', cancelled: '已中止' };
export function Progress({ value, live = false }: { value: ReviewProgress; live?: boolean }) {
  const metrics = [
    ['read', '已读', `${value.read} / ${value.total}`], ['interpreted', '已理解', value.interpreted],
    ['implemented', '已实装', value.implemented], ['declared', '声明用例', value.declared],
    ['executed', '已执行', value.executed], ['engineVerified', '引擎验证通过', value.engineVerified],
    ['subjective', '主观反馈', value.subjective], ['stale', '待复查', value.stale], ['uncovered', '尚未覆盖', value.uncovered],
  ] as const;
  return <div className="pt-progress" data-progress={live ? 'workshop' : 'attempt'} data-status={value.status}>
    <p className="pt-row"><Chip tone={value.status === 'complete' ? 'good' : value.status === 'failed' ? 'bad' : 'accent'}>
      {value.status ? reviewLabels[value.status] : '进度记录'}</Chip> {redact(value.phase)} · 已读 {value.read} / {value.total}</p>
    {value.total > 0 && <progress aria-label={live ? '工坊审读覆盖' : '审读覆盖'} value={value.read} max={value.total} />}
    <dl>{metrics.map(([key, label, amount]) => <div key={key} data-metric={key}><dt>{label}</dt><dd>{amount ?? '未记录'}</dd></div>)}</dl>
    <h5>四种基准的实跑记录</h5>
    <dl data-metric="baselines">{(Object.keys(baselines) as BehaviorBaseline[]).map(key =>
      <div key={key} data-baseline={key}><dt>{baselines[key]}</dt><dd>{value.baselines?.[key] ?? '未记录'}</dd></div>)}</dl>
    <Evidence rows={[[ '接续点', resumeLabel(value.cursor) ], ['旧版核对数（未区分来源）', value.engineVerified === undefined ? value.verified : undefined]]} />
    {value.detail && <p className="pt-preview">{redact(value.detail)}</p>}
  </div>;
}

/** Only the public projection belongs on the cover or in the new-story form. */
export function PublicNotes({ snapshot }: { snapshot?: ReviewSnapshot }) {
  const groups = [['preserved', '沿用原卡'], ['enhancements', '可以试试'], ['unresolved', '仍待确认']] as const;
  if (!snapshot || !groups.some(([key]) => snapshot[key]?.length)) return null;
  return <section className="pt-review-notes" aria-label="这版怎么玩">
    {groups.map(([key, title]) => snapshot[key]?.length ? <div key={key} data-note={key}>
      <h5>{title}</h5><ul>{snapshot[key].map((text, i) => <li key={i}>{redact(text)}</li>)}</ul>
    </div> : null)}
  </section>;
}

function ids(list?: number[], scores?: number[]) {
  return list && (list.length ? list.map((id, i) => `#${id}${scores?.[i] === undefined ? '' : ` (${scores[i]})`}`).join('、') : '无');
}
export function Recall({ data, label, probe }: { data: RecallDiagnostics; label: string; probe?: boolean }) {
  return <section className="pt-board pt-observe" data-recall={data.mode}>
    <h4>{label}<small>{redact(data.mode)} · {redact(data.perspective || '主笔视角')}</small></h4>
    <Evidence rows={[
      ['分支起点', data.head], ['耗时', data.ms === undefined ? undefined : `${data.ms} ms`],
      ['估算词元', data.estimatedTokens],
      ...data.trace.map((row): [string, string | undefined] => [`命中 · ${row.channel}`, ids(row.ids, row.scores)]),
      ['候选融合', ids(data.fused)], ['重排', ids(data.reranked)], ['选取', ids(data.selected)],
      ['去重', ids(data.deduplicated)], [probe ? '送达测试页' : '实际送达', ids(data.delivered) ?? '未记录'],
      ['主动追查', ids(data.investigated)], ['更正', ids(data.corrected)],
    ]} />
    {data.external?.map((service, i) => <Evidence key={i} rows={[
      [services[service.kind], redact(service.model)], ['外发条目', ids(service.ids)], ['缓存命中', service.cached],
      ['调用异常', service.error && redact(service.error)],
    ]} />)}
    {data.errors?.map((message, i) => <p className="pt-issue" key={i}>{redact(message)}</p>)}
  </section>;
}

export function Diagnostics({ data, comparisons = [], usage = [], probe }: { data?: RecallDiagnostics; comparisons?: RecallDiagnostics[]; usage?: UsageLedger[]; probe?: boolean }) {
  const [local, ...variants] = comparisons;
  const base = new Set(local?.selected);
  // A service call may occur on the primary trace, its comparison and the independent usage journal.
  const rows = [...usage, ...(data?.usage ?? []), ...comparisons.flatMap(row => row.usage ?? [])];
  return <>
    {probe && local && variants.map((variant, index) => {
      const next = new Set(variant.selected);
      return <section key={index} className="pt-board pt-observe"><h4>选取差异<small>{local.mode} 与 {variant.mode}</small></h4>
        <Evidence rows={[
          ['两边都选中', ids([...base].filter((id) => next.has(id)))],
          [`仅 ${local.mode}`, ids([...base].filter((id) => !next.has(id)))],
          [`仅 ${variant.mode}`, ids([...next].filter((id) => !base.has(id)))],
        ]} />
      </section>;
    })}
    {data && <Recall label="召回过程" data={data} probe={probe} />}
    {comparisons.map((row, i) => <Recall key={i} label={`同题对照 ${i + 1}`} data={row} probe={probe} />)}
    <Usage rows={rows} />
  </>;
}

export function resumeLabel(cursor?: string): string | undefined {
  if (!cursor) return undefined;
  return /^\s*[\[{]/.test(cursor) ? '已保留接续记录' : redact(cursor);
}

export function Issues({ issues }: { issues?: readonly EvolutionIssue[] }) {
  return issues?.length ? <div>{issues.map((issue, i) => <div className="pt-issue" key={i}>
    <b>{redact(issue.message)}</b>
    <small>{redact([issue.code, issue.phase, issue.side && baselines[issue.side], issue.caseId, issue.where, issue.source, issue.line !== undefined ? `行 ${issue.line}` : '', issue.column !== undefined ? `列 ${issue.column}` : '', issue.revisionId, issue.resume && `接续点 ${resumeLabel(issue.resume)}`].filter(Boolean).join(' · '))}</small>
  </div>)}</div> : null;
}

const status = { equal: '一致', different: '有差异', source_error: '原件报错', target_error: '新机制报错', both_error: '双方报错', uncovered: '未覆盖' };
export function Cases({ cases, details }: { cases?: BehaviorCase[]; details?: boolean }) {
  return cases?.length ? <details className="pt-record"><summary><b>行为与差异核对</b><small>{cases.length} 项</small></summary>
    <div>{cases.map((item) => <article key={item.id}>
      <p><Chip tone="dim">{item.result ? `${item.result.origin === 'engine' ? '引擎回执' : '声明或旧记录'} · ${status[item.result.status]}` : '尚未验证'}</Chip> {redact(item.title || item.id)}</p>
      {item.declared && <p className="pt-dim">外来声明 · {status[item.declared.status]}</p>}
      <Evidence rows={[[ '依据', item.sources?.join('、') ], ['动作', item.action], ['阶段', item.phase], ['视角', item.perspective],
        ['预测', item.prediction], ['应当变化', item.changed?.join('、')], ['保持不变', item.unchanged?.join('、')]]} />
      {details && <Evidence rows={([['对照输入', item.variant], ['预期', item.expected], ['原始结果', item.result?.baseline], ['实际结果', item.result?.actual]] as const)
        .map(([name, value]) => [name, value !== undefined ? redact(JSON.stringify(value)) : undefined])} />}
      {item.runs?.map(run => <div key={run.id} data-run={run.baseline}>
        <b>{baselines[run.baseline]} · {run.stale ? '需复查' : run.errors?.length ? '运行异常' : '已执行'}</b>
        <Evidence rows={[[ '执行编号', run.id ], ['玩法版本', run.pack.version], ['开场', run.opening], ['视角', run.perspective],
          ['环境', run.environment], ['观测阶段', run.observations.map(obs => obs.phase).join(' → ')]]} />
        <Issues issues={run.errors} />
      </div>)}
      {item.comparisons?.map((row, i) => <div key={i}>{baselines[row.source]} → {baselines[row.target]} · {status[row.status]}
        <Evidence rows={[[ '运行对照', [row.sourceRunId, row.targetRunId].join(' → ') ],
          ['差异', details && row.differences !== undefined ? JSON.stringify(row.differences) : undefined]]} />
        <Issues issues={row.errors} />
      </div>)}
      <Issues issues={item.result?.errors} />
    </article>)}</div>
  </details> : null;
}
