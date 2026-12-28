/** Who writes: the conversation a story belongs to, the model it is written with, and how a new story finds its writer. */
import { modelName, readHabit, TIERS, type WriterHabit } from '../../shared/courier';
import { desk, useDesk } from '../store/desk';
import { ago } from '../store/text';
import { Button, Pick, useAsync } from './basic';
import { Icon } from './Icon';

/** What a line can be written with: what has written before first, then what the application calls its classes. */
export const modelsOf = (own: string, known: string[]): { id: string; name: string; line: string; used?: boolean }[] => [
  ...[...new Set([own, ...known])].filter((id) => id && !TIERS.some((item) => item.id === id)).slice(0, 2).map((id) => ({ id, name: modelName(id), line: id === own ? '这段故事一直是它在写' : id === known[0] ? '上一次就是它写的' : '先前用过', used: true })), ...TIERS,
];
const useKnown = (): string[] => { const courier = useDesk((state) => Boolean(state.library?.courier)); return useAsync(() => desk.call('writer.list', {}), [courier]).value?.models ?? []; };
const DOING = { '': '', idle: '闲着', busy: '正忙着', gone: '已经删掉或归档' } as const;

/** In the story's own drawer. */
export function WriterBoard() {
  const story = useDesk((state) => state.story!);
  const courier = useDesk((state) => state.library!.courier);
  const voice = useDesk((state) => state.voice);
  const known = useKnown();
  const { writer } = story;
  const model = writer?.want || writer?.model || '';
  const set = (input: { to?: null; model?: string }, done: string) => void desk.run(() => desk.call('writer.set', { story: story.id, ...input }), done);
  return <section className="pt-board"><h4>谁在写<small>{courier ? '口令会自己送过去' : voice ? '就在旁边这段对话里' : '信使不在岗'}</small></h4>
    {writer ? <><div className="pt-talk"><Icon name="quill" size={20} /><p><b>{writer.title || '一段没有名字的对话'}</b><small>{[DOING[writer.state], writer.model && modelName(writer.model), writer.heardAt ? `${ago(writer.heardAt)}接过口令` : ''].filter(Boolean).join(' · ')}</small></p></div>
      {writer.missed ? <div className="pt-notice"><Icon name="warn" size={15} /><p>想用 {modelName(writer.missed)}，宿主上一次给的是 {modelName(writer.model)}。可能是额度用完了，或者这个模型不在你的方案里。</p></div> : null}
      {courier ? <Pick label="下一幕用哪种模型" value={model} options={[...(model ? [] : [{ value: '', label: '照对话里选的' }]), ...modelsOf(model, known).map((item) => ({ value: item.id, label: item.name }))]} onChange={(id) => set({ model: id }, `下一幕起用 ${modelName(id)}`)} /> : null}</>
      : <p className="pt-dim">{voice ? '在这里说一句话，就记住旁边这段对话。' : courier ? '还没有定。说下一句话时会问你，也可以现在就选。' : '还没有定。把口令发到哪段对话，就记住哪段。'}</p>}
    {!courier && !voice ? <p className="pt-dim">重启一次 Antigravity，信使就会上岗，往后不用再粘贴口令。</p> : null}
    {courier ? <div className="pt-row"><Button small icon="link" onClick={() => desk.askPlace()}>{writer ? '换一段对话' : '选一段对话'}</Button>{writer ? <Button small kind="quiet" onClick={() => set({ to: null }, '解开了，下一句话会再问你')}>解开</Button> : null}</div> : null}</section>;
}

/** In the settings: how every new story finds its writer. */
export function HabitBoard() {
  const courier = useDesk((state) => state.library!.courier);
  const saved = useDesk((state) => state.library!.prefs['ui.writer']);
  const known = useKnown();
  const habit = readHabit(saved);
  const put = (next: Partial<WriterHabit>) => void desk.pref('ui.writer', { ...habit, ...next });
  return <section className="pt-board"><h4>找主笔<small>{courier ? '信使在岗，口令会自己送到对话里' : '信使不在岗'}</small></h4>
    {courier ? null : <div className="pt-notice"><Icon name="warn" size={15} /><p>从侧边栏打开的面板，暂时要你自己把口令发到对话里。重启一次 Antigravity，信使就会上岗；只有 Antigravity 应用本体才派信使，命令行和编辑器里没有。</p></div>}
    <div className="pt-modes" role="radiogroup" aria-label="新故事交给谁写">{([['ask', 'link', '第一句话时问我', '自己选接到哪段对话，或者新开一段'], ['new', 'plus', '自动新开一段', '每段故事各有自己的对话，不再问']] as const).map(([way, icon, label, line]) => <button type="button" role="radio" key={way} aria-checked={habit.way === way} className={habit.way === way ? 'is-on' : ''} onClick={() => put({ way })}><Icon name={icon} size={26} /><b>{label}</b><small>{line}</small></button>)}</div>
    {habit.way === 'new' ? <Pick label="新开的对话用哪种模型" value={habit.model} options={[{ value: '', label: known[0] ? `上一次用的（${modelName(known[0])}）` : '上一次用的' }, ...modelsOf(habit.model, known).map((item) => ({ value: item.id, label: item.name }))]} onChange={(model) => put({ model })} /> : null}
    <p className="pt-dim">每段故事只要定一次，往后每一幕都送到同一段对话。想换，在「故事」里换。</p>
    <Button small icon="shield" onClick={() => desk.set({ trusting: true })}>让主笔不用每次都等你点允许</Button></section>;
}
