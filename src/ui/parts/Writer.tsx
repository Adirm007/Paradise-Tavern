/** Who writes: the conversation a story belongs to, the model it is written with, and how a new story finds its writer. */
import { useState } from 'react';
import { familyOf, modelName, readHabit, TIERS, type WriterHabit } from '../../shared/courier';
import { desk, useDesk } from '../store/desk';
import { ago } from '../store/text';
import { Button, Pick, useAsync } from './basic';
import { Icon } from './Icon';

/** The director also supports host-assigned tiers. The writer uses the live account catalog below. */
export const modelsOf = (own: string, known: string[]): { id: string; name: string; line: string; used?: boolean }[] => [
  ...[...new Set([own, ...known])].filter((id) => id && !TIERS.some((item) => item.id === id)).slice(0, 2).map((id) => ({ id, name: modelName(id), line: id === own ? '这段故事一直是它在写' : id === known[0] ? '上一次就是它写的' : '先前用过', used: true })), ...TIERS,
];
const DOING = { '': '', idle: '闲着', busy: '正忙着', gone: '已经删掉或归档' } as const;

const EFFORT: Record<string, string> = { low: '低', medium: '中', high: '高', xhigh: '超高' };

/** The selection is always a complete model ID, including while changing families. */
export function ModelPicker({ label, model, onChange, blank, last, onOpen, disabled }: {
  label: string; model: string; onChange: (id: string) => void; blank?: string; last?: string;
  onOpen?: (id: string) => void; disabled?: boolean;
}) {
  const [refresh, setRefresh] = useState(0);
  const { value: catalog, busy, problem } = useAsync(() => desk.call('writer.models', { refresh: refresh > 0 }), [refresh]);
  const reload = <Button small kind="quiet" icon="again" disabled={disabled || busy} onClick={() => setRefresh(round => round + 1)}>刷新模型</Button>;
  if (busy) return <p role="status" className="pt-dim">正在读取 Antigravity 可用模型…</p>;
  if (!catalog) return <div className="pt-notice" role="alert"><p>{problem}。请检查登录状态，或重载乐园书库后重试。</p>{reload}</div>;

  const id = model || (onOpen ? last || catalog.defaultId : '');
  const family = familyOf(catalog, id);
  const variant = family?.variants.find(item => item.id === id);
  const legacy = TIERS.some(item => item.id === id);
  const placeholder = id && !family ? '#' : '';
  const change = (key: string) => {
    if (key === '#') return;
    const next = catalog.families.find(item => item.id === key);
    const same = next?.variants.find(item => item.effort === variant?.effort);
    onChange(same?.id ?? next?.defaultId ?? next?.variants[0]?.id ?? '');
  };
  return <div className="pt-model-picker">
    {id && !variant ? <div className="pt-notice" role="status"><p>{legacy ? `旧设置「${modelName(id)}」由宿主分配。请选择具体模型和思考强度。` : `当前清单中没有 ${id}，请重新选择或刷新模型。`}</p></div> : null}
    <fieldset className="pt-model-fields" disabled={disabled}>
      <Pick label={label} value={family?.id ?? placeholder} onChange={change}
        options={[...(!family && (id || !blank) ? [{ value: placeholder, label: id ? '请重新选择模型' : '请选择模型' }] : []),
          ...(blank ? [{ value: '', label: blank }] : []), ...catalog.families.map(item => ({ value: item.id, label: item.name }))]} />
      {family && variant ? <div className="pt-field"><span>思考强度</span>
        {variant.effort ? <div role="group" aria-label="思考强度" className="pt-efforts">
          {family.variants.map(item => <button type="button" key={item.id} aria-pressed={item.id === id} title={item.label} onClick={() => onChange(item.id)}>{EFFORT[item.effort] || item.label}</button>)}
        </div> : <p className="pt-dim">此模型由宿主控制，不能单独调整</p>}
      </div> : null}
    </fieldset>
    <div className="pt-model-info">
      {variant ? <span>{!model && last === id ? '沿用上次 · ' : id === catalog.defaultId ? '宿主默认 · ' : ''}<code>{variant.id}</code></span> : null}
      {reload}
    </div>
    {onOpen ? <Button kind="main" icon="plus" disabled={disabled || !variant} onClick={() => onOpen(id)}>{disabled ? '正在送出…' : '新开对话'}</Button> : null}
  </div>;
}

/** In the story's own drawer. */
export function WriterBoard() {
  const story = useDesk((state) => state.story!);
  const courier = useDesk((state) => state.library!.courier);
  const voice = useDesk((state) => state.voice);
  const { writer } = story;
  const model = writer?.want || writer?.model || '';
  const set = (input: { to?: null; model?: string }, done: string) => void desk.run(() => desk.call('writer.set', { story: story.id, ...input }), done);
  return <section className="pt-board"><h4>谁在写<small>{courier ? '口令会自己送过去' : voice ? '就在旁边这段对话里' : '信使不在岗'}</small></h4>
    {writer ? <><div className="pt-talk"><Icon name="quill" size={20} /><p><b>{writer.title || '一段没有名字的对话'}</b><small>{[DOING[writer.state], writer.model && modelName(writer.model), writer.heardAt ? `${ago(writer.heardAt)}接过口令` : ''].filter(Boolean).join(' · ')}</small></p></div>
      {writer.missed ? <div className="pt-notice"><Icon name="warn" size={15} /><p>本次请求了 {modelName(writer.missed)}，Antigravity 实际使用了 {modelName(writer.model)}。</p></div> : null}
      {courier ? <ModelPicker label="下一幕用哪种模型" model={model} blank={model ? undefined : '照对话里选的'} onChange={(id) => set({ model: id }, `下一幕起用 ${modelName(id)}`)} /> : null}</>
      : <p className="pt-dim">{voice ? '在这里说一句话，就记住旁边这段对话。' : courier ? '还没有定。说下一句话时会问你，也可以现在就选。' : '还没有定。把口令发到哪段对话，就记住哪段。'}</p>}
    {!courier && !voice ? <p className="pt-dim">重启一次 Antigravity，信使就会上岗，往后不用再粘贴口令。</p> : null}
    {courier ? <div className="pt-row"><Button small icon="link" onClick={() => desk.askPlace()}>{writer ? '换一段对话' : '选一段对话'}</Button>{writer ? <Button small kind="quiet" onClick={() => set({ to: null }, '解开了，下一句话会再问你')}>解开</Button> : null}</div> : null}</section>;
}

/** In the settings: how every new story finds its writer. */
export function HabitBoard() {
  const courier = useDesk((state) => state.library!.courier);
  const saved = useDesk((state) => state.library!.prefs['ui.writer']);
  const habit = readHabit(saved);
  const put = (next: Partial<WriterHabit>) => void desk.pref('ui.writer', { ...habit, ...next });
  return <section className="pt-board"><h4>找主笔<small>{courier ? '信使在岗，口令会自己送到对话里' : '信使不在岗'}</small></h4>
    {courier ? null : <div className="pt-notice"><Icon name="warn" size={15} /><p>从侧边栏打开的面板，暂时要你自己把口令发到对话里。重启一次 Antigravity，信使就会上岗；只有 Antigravity 应用本体才派信使，命令行和编辑器里没有。</p></div>}
    <div className="pt-modes" role="radiogroup" aria-label="新故事交给谁写">{([['ask', 'link', '第一句话时问我', '自己选接到哪段对话，或者新开一段'], ['new', 'plus', '自动新开一段', '每段故事各有自己的对话，不再问']] as const).map(([way, icon, label, line]) => <button type="button" role="radio" key={way} aria-checked={habit.way === way} className={habit.way === way ? 'is-on' : ''} onClick={() => put({ way })}><Icon name={icon} size={26} /><b>{label}</b><small>{line}</small></button>)}</div>
    {habit.way === 'new' && courier ? <ModelPicker label="新开的对话用哪种模型" model={habit.model} blank="沿用上次主笔" onChange={model => put({ model })} /> : null}
    <p className="pt-dim">每段故事只要定一次，往后每一幕都送到同一段对话。想换，在「故事」里换。</p>
    <Button small icon="shield" onClick={() => desk.set({ trusting: true })}>让主笔不用每次都等你点允许</Button></section>;
}
