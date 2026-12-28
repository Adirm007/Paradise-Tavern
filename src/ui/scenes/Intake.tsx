/** The binding table: a card goes in, its workings come out as something an agent can run, with a full account of the rest. */
import { redact } from '../../sandbox/diagnostics';
import { useEffect, useState } from 'react';
import { handoffLabels, handoffOf, Review, WriterChoice, type WriterTarget } from '../parts/Review';
import { Area, Button, Chip, cx, Drop, Empty, Field, FileButton, Pick, Placards, Rule, Switch } from '../parts/basic';
import type { IconName } from '../parts/Icon';
import { compileHistory, desk, LAST_JOB, preferred, sameEdition, useDesk, useJob } from '../store/desk';

const FLOW: { icon: IconName; title: string; text: string }[] = [
  { icon: 'packet', title: '拆开原卡', text: '世界书、正则、脚本、开场、附带的图片和音乐，一件件取出来登记。' },
  { icon: 'gear', title: '编译条件与变量', text: '条件模板变成真正的规则，更新咒语变成会校验的状态，后台推演变成独立的任务。' },
  { icon: 'shield', title: '清理宿主残留', text: '只剪掉“请先安装某某扩展”这类和故事无关的东西，剪了什么都记在台账里。' },
  { icon: 'search', title: '核对原有行为', text: '按原始输入对照运行结果，记下差异、报错和还没有覆盖的场景。' },
  { icon: 'shelf', title: '入库与继续审读', text: '技术编译通过即可开玩。后续继续读懂原卡、设计玩法并验证变化。' },
];

export function Intake() {
  const job = useDesk((state) => state.job);
  const jobs = useDesk((state) => state.jobs);
  const library = useDesk(state => state.library);
  const history = compileHistory(library, jobs);
  const bookmark = library?.prefs[LAST_JOB];
  const latest = typeof bookmark === 'string' && bookmark ? bookmark : history.find(item => !item.successorJobId)?.id;
  useEffect(() => { if (!desk.get().job && latest) void desk.follow(latest); }, [latest]);
  useJob(job?.id);
  const [lookup, setLookup] = useState('');
  const find = () => { if (lookup.trim()) void desk.follow(lookup.trim().replace(/^job:/, '')); };
  const [install, setInstall] = useState(true);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [target, setTarget] = useState<WriterTarget>({});
  const problem = useDesk(state => state.jobProblem || (job?.id && state.jobErrors[job.id]));
  const [path, setPath] = useState('');
  const [files, setFiles] = useState('');
  const [overlay, setOverlay] = useState('');
  const [sending, setSending] = useState(false);
  const busy = job?.state === 'running';
  const inputs = [path, ...files.split(/\r?\n/)].map((text) => text.trim().replace(/^"|"$/g, '')).filter(Boolean);
  const options = { install, ...target, ...(overlay.trim() && { overlay: overlay.trim().replace(/^"|"$/g, '') }) };
  const take = (list: File[]) => {
    if (list.length) void desk.compile({ files: list, ...options, ...(files.trim() ? { inputs: inputs.slice(path.trim() ? 1 : 0) } : {}) });
  };
  const result = job?.pack ?? job?.handoff?.pack;
  const installed = job?.state === 'ready' && job.pack && job.installed !== false ? job.pack : undefined;
  const pack = library?.packs.find(item => item.id === (result?.id ?? job?.playablePack?.id));
  const start = pack?.usable ? preferred(pack) : job?.recommendedPack ?? installed ?? job?.playablePack;
  const begin = async () => {
    if (!installed) return;
    setSending(true);
    try {
      await desk.sync();
      const state = desk.get();
      if (state.route.at !== 'intake' || state.job?.id !== job?.id) return;
      const card = state.library?.packs.find(item => item.id === installed.id);
      if (card?.usable) desk.go({ at: 'start', ...preferred(card) });
      else desk.toast('warning', '书库里还没有这张卡，请刷新进度或确认成品仍在。');
    } finally { setSending(false); }
  };
  const submit = () => {
    if (inputs.length) void desk.compile({ ...options, ...(inputs.length > 1 ? { inputs } : { path: inputs[0] }) });
  };
  return <Drop className="pt-intake" hint="放下角色卡" onFiles={take}><div className="pt-scroll"><section className="pt-bench pt-panel">
    <div className={cx('pt-press', busy && 'is-busy')} aria-hidden="true"><i /><b /><u /></div>
    <h1>装订台</h1><p>把主卡放在最前，配套文件按顺序一起拖入或选取。支持 PNG、JSON、CharX 和纯文字。要安装已编好的成品，请填写卡包目录。</p>
    <p className="pt-dim">导入原卡会请主笔审读和增强，可能消耗用量。可以离开面板，稍后再回来。成品只安装，不重复首编。</p>
    <div className="pt-row is-center"><FileButton kind="main" icon="load" accept=".png,.apng,.json,.charx,.webp,.jpg,.jpeg,.zip,.jsonl,.md,.txt,.html,.htm,.js,.cjs,.mjs,.css,image/png,application/json" multiple onFiles={take}>选择角色卡和配套文件</FileButton></div>
    <div className="pt-row is-center"><Field value={path} onChange={setPath} placeholder="或者贴上本机路径，例如 D:\卡片\某某.png" onEnter={submit} /><Button disabled={!inputs.length} onClick={submit}>装订</Button></div>
    <details className="pt-record" onToggle={event => setOptionsOpen(event.currentTarget.open)}><summary><b>配套文件、主笔与入库方式</b><small>可选</small></summary>
      <div><Area label="配套文件路径，按顺序每行一份" rows={3} value={files} onChange={setFiles} /><Field label="已有 overlay 文件路径" value={overlay} onChange={setOverlay} />
        <Switch on={install} onChange={setInstall} label="原卡编译通过后自动入库" line="关闭后只编译，之后可单独安装成品。" />
        {optionsOpen && <WriterChoice target={target} onChange={setTarget} />}
      </div>
    </details>
    <details className="pt-record"><summary><b>按作业编号查找</b><small>只查看，不会重新派发</small></summary>
      <div className="pt-row"><Field label="作业编号" value={lookup} onChange={setLookup} onEnter={find} />
        <Button small disabled={!lookup.trim()} onClick={find}>查看作业</Button></div>
    </details>
    {!install && <p role="status">当前原卡只编译，不自动入库。</p>}
    {!!history.length && <Pick label="装订记录" value={job?.id ?? ''} options={[
      ...(!job?.id || !history.some(row => row.id === job.id) ? [{ value: job?.id ?? '', label: job?.title || '查看已有记录' }] : []),
      ...history.map(row => ({ value: row.id, label: `${redact(row.title)} · ${row.handoffState ? handoffLabels[row.handoffState] : '历史'} · ${row.id}` })),
    ]} onChange={id => { if (id) void desk.follow(id); }} />}
    {problem && <p role="alert" className="pt-notice">未能更新装订记录 · {problem}。下方保留上次取得的进度。</p>}
    {job ? <><Rule>{redact(job.title)}</Rule>
      <section className="pt-board pt-observe" data-compile={job.state} data-installed={!!installed}>
        <h4>技术编译<Chip tone={job.state === 'ready' ? 'good' : busy ? 'accent' : 'warn'}>{{ ready: '通过', running: '进行中', pending: '待补齐', failed: '失败', cancelled: '已中止' }[job.state]}</Chip>{busy && job.id && <Button small icon="close" data-job-action="cancel" onClick={() => void desk.jobAction('job.cancel', job)}>中止</Button>}</h4>
        {busy && <p className="pt-dim" role="status">{redact(job.log.at(-1) ?? '正在准备装订…')}</p>}
        {installed ? <Empty icon="check" title="装订好了">
          <p>本次已安装 {installed.version}，已经可以游玩。审读与增强进度另记。</p>
          <div className="pt-row is-center"><Button kind="main" icon="quill" disabled={sending} onClick={() => void begin()}>开一段新故事</Button>
            {start && !sameEdition(installed, start) && <Button small onClick={() => desk.go({ at: 'start', ...installed })}>用本次版本开局</Button>}
            <Button icon="book" onClick={() => desk.go({ at: 'pack', ...installed, tab: 'ledger' })}>看看台账</Button>
          </div>
        </Empty> : job.state === 'ready' && <p>本次技术编译通过，成品尚未安装。</p>}
        {start && <p className="pt-edition">{pack?.recommendedPack || job.recommendedPack ? '推荐开局' : '可玩版'} · {start.version}
          {!installed && <Button small onClick={() => desk.go({ at: 'start', ...start })}>先玩已安装版</Button>}</p>}
        {job.log.length > 0 && <details className="pt-record"><summary><b>装订记录</b><small>{job.log.length} 条</small></summary><div><pre className="pt-lens-text">{job.log.map(redact).join('\n')}</pre></div></details>}
        {job.error && <p role="alert" className="pt-notice">{redact(job.error)}</p>}
      </section>
      <Review job={job} progress={job.review} handoff={handoffOf(job)} />
      {job.state === 'pending' ? <div className="pt-pending"><h3>还有 {job.pending.length} 处要主笔来补</h3><p>这些写法要看懂作者的意思才能编。待补产物暂不入库，已安装的版本仍可使用。</p><div className="pt-row"><Button small icon="copy" onClick={() => void desk.copyOut(redact(JSON.stringify(job.pending, null, 2)), '清单已复制')}>复制清单</Button></div>{job.pending.map((item) => <article className="pt-memo" key={item.id}><b>{redact(item.source.title || item.source.id)}</b><p>{redact(item.message)}</p><pre>{redact(item.snippet)}</pre><small>{redact(item.hint)}　第 {item.source.line} 行</small></article>)}</div> : null}
      {job.state === 'failed' ? <Empty icon="warn" title="这张卡没能装订">{!job.error && <p>{redact(job.log.at(-1) ?? '')}</p>}<Button small onClick={() => desk.set({ job: null })}>换一张</Button></Empty> : null}</> : null}
  </section>{job ? null : <Placards items={FLOW} ordered />}</div></Drop>;
}
