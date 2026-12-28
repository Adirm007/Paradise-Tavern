/** The player's own preferences and the engine's few numbers, each with a word on what it costs. */
import { useState } from 'react';
import { redact } from '../../sandbox/diagnostics';
import type { MemoryProvider, MemoryProviderConfig, MemoryProviderKind, ProviderTestResult } from '../../shared/api';
import { LiveEvolution } from './House';
import { Usage } from '../parts/Observe';
import { Button, Chip, Field, Rule, Slide, Switch, useAsync } from '../parts/basic';
import { Icon } from '../parts/Icon';
import { PersonFace } from '../parts/who';
import { HabitBoard } from '../parts/Writer';
import { setMode, useMode } from '../stage/mode';
import { desk, useDesk } from '../store/desk';
import { count } from '../store/text';

const ENGINE = [
  { key: 'pageChars', label: '每页字数', line: '主笔可以接着翻页，直到读完。', fallback: 24_000 },
  { key: 'fullStateEvery', label: '完整核对间隔（幕）', line: '平时报状态变化，按间隔完整核对。', fallback: 15 },
  { key: 'scanDepth', label: '关键词回看段数', line: '从最近的文字里找出名字和对应设定。', fallback: 3 },
  { key: 'epochTokens', label: '换对话提醒（词元）', line: '按估算用量提醒，换对话时带上记忆和状态。', fallback: 150_000 },
];

const kinds = ['embedding', 'rerank'] as const;
const labels = { embedding: '语义向量 · Embedding', rerank: '重排 · Rerank' };
const blank: MemoryProvider = { enabled: false, endpoint: '', model: '' };
type PublicField = 'keyEnv' | 'model' | 'version' | 'endpoint';
function safeField(key: PublicField, value: string) {
  if (redact(value) !== value || /[\r\n]/.test(value)) return false;
  if (key === 'keyEnv') return !value || /^[a-z_]\w*$/i.test(value);
  return key !== 'endpoint' || !/[?#@]/.test(value);
}
function publicConfig(config: MemoryProviderConfig): MemoryProviderConfig {
  const result: MemoryProviderConfig = {};
  for (const kind of kinds) {
    const item = config[kind];
    if (!item) continue;
    const endpoint = item.endpoint.trim(), model = item.model.trim(), keyEnv = item.keyEnv?.trim(), version = item.version?.trim();
    if (item.enabled || endpoint || model || keyEnv || version) result[kind] = {
      enabled: item.enabled, endpoint, model, ...(keyEnv ? { keyEnv } : {}), ...(version ? { version } : {}),
    };
  }
  return result;
}
function Providers({ initial }: { initial: MemoryProviderConfig }) {
  const [config, setConfig] = useState(initial);
  const [problem, setProblem] = useState('');
  const [results, setResults] = useState<Partial<Record<MemoryProviderKind, ProviderTestResult>>>({});
  const [testing, setTesting] = useState<Partial<Record<MemoryProviderKind, boolean>>>({});
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const change = (kind: MemoryProviderKind, update: Partial<MemoryProvider>) => {
    setConfig({ ...config, [kind]: { ...blank, ...config[kind], configured: undefined, error: undefined, ...update } });
    setResults((old) => ({ ...old, [kind]: undefined }));
    setProblem(''); setSaved(false);
  };
  const save = async () => {
    setSaving(true); setProblem('');
    try {
      const value = await desk.call('memory.configure', { config: publicConfig(config) });
      setConfig((old) => old === config ? value : old);
      setSaved(true);
      void desk.sync();
    } catch (error) { setProblem(redact((error as Error).message)); }
    finally { setSaving(false); }
  };
  const test = async (kind: MemoryProviderKind) => {
    setResults((old) => ({ ...old, [kind]: undefined }));
    setProblem(''); setTesting((old) => ({ ...old, [kind]: true }));
    try {
      const result = await desk.call('memory.test', { kind, config: publicConfig({ [kind]: config[kind] }) });
      setResults((old) => ({ ...old, [kind]: result }));
    } catch (error) { setProblem(redact((error as Error).message)); }
    finally { setTesting((old) => ({ ...old, [kind]: false })); }
  };
  return <>
    {kinds.map((kind) => {
      const item = config[kind] ?? blank;
      const result = results[kind];
      const field = (key: PublicField, label: string, hint?: string) => <Field label={label} value={item[key] ?? ''} hint={hint} onChange={(value) => {
        if (!safeField(key, value)) { setProblem('此处只接受公开信息。端点不能含凭据、查询参数或片段，凭据仅填写服务端环境变量名。'); return; }
        change(kind, { [key]: value });
      }} />;
      return <fieldset className="pt-provider" key={kind} data-provider={kind} disabled={saving || testing[kind]}>
        <legend>{labels[kind]}</legend>
        <Switch label={kind === 'embedding' ? '允许外发检索问题和可见记忆' : '允许外发检索问题和融合后的候选'} on={item.enabled} onChange={(enabled) => change(kind, { enabled })}
          line={kind === 'embedding' ? '限当前分支和该人物可见的记忆，未指定人物时仅外发公开记忆。为未缓存的内容生成向量，参与候选融合。' : '仅发送当前分支中符合视角的候选，未指定人物时仅外发公开记忆。重排后再选取和去重。'} />
        {field('endpoint', '完整服务端点', '填写 HTTPS 地址。本机服务也可使用 HTTP。')}
        <div className="pt-grid2">{field('model', '模型名称')}{field('version', '模型版本（可选）')}</div>
        {field('keyEnv', '凭据环境变量名 keyEnv（可选）', '仅填名称，例如 MEMORY_API_KEY。密钥仅由本地服务读取，请勿在这里粘贴。')}
        <div className="pt-row"><Chip tone={item.enabled && item.configured ? 'good' : 'dim'}>{!item.enabled ? '未启用' : item.configured ? '配置可用' : item.error ? '配置不可用' : '待保存'}</Chip>
          <Button small onClick={() => void test(kind)} disabled={!item.endpoint || !item.model}>{testing[kind] ? '测试中…' : '连通测试'}</Button>
          <Button small kind="quiet" onClick={() => change(kind, { ...blank, version: '', keyEnv: '' })}>清空</Button>
        </div>
        {item.error && <p className="pt-issue">{redact(item.error)}</p>}
        {result && <><p role="status"><Chip tone={result.ok ? 'good' : 'warn'}>{result.ok ? '连通' : '未连通'} · {result.ms} ms</Chip> {redact(result.message)}</p><Usage rows={result.usage && [result.usage]} /></>}
      </fieldset>;
    })}
    {problem && <p role="alert" className="pt-notice">{problem}</p>}
    <div className="pt-row"><Button icon="save" kind="main" disabled={saving || testing.embedding || testing.rerank} onClick={() => void save()}>{saving ? '保存中…' : '保存服务配置'}</Button>{saved && <span role="status">配置已保存</span>}</div>
  </>;
}
function MemorySettings() {
  const { value, busy, problem, again } = useAsync(() => desk.call('memory.providers', {}), []);
  return <section className="pt-board pt-observe"><h4>外部记忆服务<small>可选 · 对所有故事生效</small></h4>
    <p className="pt-dim">无需配置即可完整游玩。两个服务可分别启用，保存后生效。外发内容可包含可见记忆的原文、人物和地点。连通测试只发送测试文本，即使服务关闭也可单独测试，可能产生费用。</p>
    {busy ? <p className="pt-dim">正在读取配置…</p> : problem ? <p role="alert" className="pt-notice">{redact(problem)}<Button small onClick={again}>再试</Button></p> : value && <Providers initial={value} />}
  </section>;
}

export function Settings({ wide }: { wide: boolean }) {
  const library = useDesk((state) => state.library!);
  const safe = useDesk((state) => state.safe);
  const mode = useMode(wide);
  const saved = (library.prefs['engine.settings'] ?? {}) as Record<string, number>;
  const usual = useDesk((state) => state.library!.personas.find((item) => item.id === state.library!.prefs['persona.default']));
  const size = Number(library.prefs['ui.size']) || parseFloat(desk.dress?.vars['--pt-size'] ?? '17');
  const put = (key: string, value: number) => {
    const active = Object.fromEntries(ENGINE.filter((item) => Number.isInteger(saved[item.key]) && saved[item.key] > 0).map((item) => [item.key, saved[item.key]]));
    void desk.pref('engine.settings', { ...active, [key]: value });
  };
  const show = async (path: string) => { if (!(await desk.link.reveal(path))) await desk.copyOut(path, '路径已经复制'); };
  return <div className="pt-scroll"><div className="pt-page pt-panel">
    <section className="pt-board"><h4>你<small>名字、头像和设定都在「身份」里</small></h4><div className="pt-row"><PersonFace person={usual ?? { id: '', name: '你', face: '' }} size={44} /><span>{usual ? `开新故事时，你是「${usual.name}」` : '还没有默认的身份'}</span><i className="pt-gap" /><Button small icon="mask" onClick={() => desk.go({ at: 'me' })}>去「身份」</Button></div></section>
    <section className="pt-board"><h4>阅读</h4><div className="pt-modes" role="radiogroup" aria-label="舞台读法">{([['theatre', 'stage', '剧场', '一句一句地演，有立绘和名牌'], ['book', 'book', '书页', '整幕铺开，往下翻']] as const).map(([id, icon, label, line]) => <button type="button" role="radio" key={id} aria-checked={mode === id} className={mode === id ? 'is-on' : ''} onClick={() => setMode(id)}><Icon name={icon} size={26} /><b>{label}</b><small>{line}</small></button>)}</div><Slide label="正文字号" min={13} max={26} step={0.5} unit="px" value={size} onChange={(value) => void desk.pref('ui.size', value)} />{library.prefs['ui.size'] ? <Button small kind="quiet" icon="again" onClick={() => void desk.pref('ui.size', null)}>用主题自己的字号</Button> : null}<Switch on={library.prefs['ui.motion'] !== false} onChange={(on) => void desk.pref('ui.motion', on ? null : false)} label="动态布景" line="飘落的微粒和景深。关掉更省电，画面还在" /><Switch on={safe} onChange={(on) => void desk.safety(on)} label="安全模式" line="停用全部自定义样式。Ctrl+Alt+0 随时切换" /></section>
    <LiveEvolution />
    <HabitBoard />
    {!!library.usage?.length && <details className="pt-record"><summary><b>书库用量与费用</b><small>{library.usage.length} 条记录</small></summary><div><Usage rows={library.usage} /></div></details>}
    <MemorySettings />
    <section className="pt-board"><h4>引擎<small>分页与提醒偏好</small></h4>{ENGINE.map((item) => {
      const value = saved[item.key] > 0 ? saved[item.key] : item.fallback;
      return <div className="pt-knob" key={item.key}><label><b>{item.label}</b><output>{count(value)}</output>
        <input key={value} type="number" min={1} step={1} defaultValue={value} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} onBlur={(e) => {
          const n = e.currentTarget.valueAsNumber;
          if (!Number.isInteger(n) || n <= 0) { e.currentTarget.value = String(value); desk.toast('warning', '请填写正整数'); }
          else if (n !== value) put(item.key, n);
        }} /></label><small>{item.line}</small></div>;
    })}{Object.keys(saved).length ? <Button small kind="quiet" icon="again" onClick={() => void desk.pref('engine.settings', null)}>恢复默认</Button> : null}</section>
    <section className="pt-board"><h4>存在哪里</h4><p className="pt-dim">资料独立保存在本机用户目录下，不随账号切换或退出登录清空。可在书库或故事抽屉中制作完整备份并恢复到独立副本。</p>{([['故事与主题', library.paths.data], ['卡包', library.paths.packs], ['存档', library.paths.sessions]] as const).map(([label, path]) => <button type="button" className="pt-path" key={label} onClick={() => void show(path)} title="打开或复制路径"><Icon name="dock" size={16} /><b>{label}</b><code>{path}</code></button>)}</section>
    <Rule /><p className="pt-dim pt-center">乐园书库 · Paradise Tavern {library.build}</p>
  </div></div>;
}
