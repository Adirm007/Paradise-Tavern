/** What the writer is doing with the last line, so silence is never a mystery. */
import { modelName } from '../../shared/courier';
import { briefOf } from '../../shared/text';
import { Button, useNow } from '../parts/basic';
import { activeTask, desk, useDesk } from '../store/desk';
import { clip, since } from '../store/text';
import { wordOf, type Act } from './watch';

const ACTS: Record<Act, string> = { send: '交给主笔', phrase: '看口令', again: '再叫一次', place: '换一段对话', trust: '怎么不再问', '': '再叫一次' };

export function Waiting() {
  const staged = useDesk((state) => state.story?.staged);
  const tasks = useDesk((state) => state.story?.tasks);
  const writer = useDesk((state) => state.story?.writer ?? null);
  const voice = useDesk((state) => state.voice);
  const courier = useDesk((state) => Boolean(state.library?.courier));
  const sending = useDesk((state) => state.sending);
  const now = useNow(Boolean(staged));
  const live = tasks?.filter(activeTask) ?? [];
  const first = live[0];
  const inspect = <Button small icon="packet" onClick={() => desk.drawer('packet')}>任务 {live.length}</Button>;
  if (!staged) {
    if (!first) return null;
    const progress = first.progress;
    const description = [first.title, progress?.phase ?? first.phase, progress?.detail, progress?.completed !== undefined ? `${progress.completed} / ${progress.total ?? '—'}` : ''].filter(Boolean).join(' · ');
    const ask = !first.status || /^(open|pending|ready|queued|waiting)$/.test(first.status);
    return <div className="pt-waiting" data-step="task" role="status"><i className="pt-nib" /><p><b>{live.length} 项后台任务</b><small title={description}>{description}</small></p>{inspect}{ask && <Button small onClick={() => void desk.ask(first.id)}>请主笔推演</Button>}</div>;
  }
  const { step, head, line, act } = wordOf({ staged, writer, voice, courier, sending }, now);
  // Which model has the line is the player's business: another one than expected should not go unnoticed.
  const by = writer?.heard && writer.model ? `${modelName(writer.model)} · ` : '';
  return <div className="pt-waiting" data-step={step} data-late={line ? 'true' : undefined} role="status" title={writer?.heard && writer.title ? `在「${writer.title}」里写` : undefined}><i className="pt-nib" /><p><b>{head}<em>{since(staged.at, now)}</em></b><small>{line || `${by}${staged.swipe ? '重写：' : ''}${clip((briefOf(staged.action) ?? staged.action).replace(/\s+/g, ' '), 60)}`}</small></p><ol aria-hidden="true">{[0, 1, 2].map((at) => <li key={at} className={at <= step ? 'is-on' : ''} />)}</ol>{first && inspect}<Button small kind={act && act !== 'trust' ? 'main' : 'line'} disabled={sending} onClick={() => (act === 'trust' ? desk.set({ trusting: true }) : void desk.nudge())}>{ACTS[act]}</Button><Button small kind="quiet" onClick={() => void desk.withdraw()}>收回</Button></div>;
}
