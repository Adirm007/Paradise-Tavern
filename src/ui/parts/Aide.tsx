/** The conversation a plugin keeps for itself, and what is going on in it. With no courier there this is where the line waits to be carried by hand. */
import type { ReactNode } from 'react';
import { modelName } from '../../shared/courier';
import type { AideView } from '../../shared/mods';
import { desk, useDesk } from '../store/desk';
import { since } from '../store/text';
import { Button, useNow } from './basic';

/** A line that has just been sent off is not late yet; one nobody has taken up by now may have been lost. */
const SETTLING = 9000;
const LATE = 90_000;
interface Word { head: string; line: string; act?: { label: string; fresh?: true }; phrase?: string }
export function wordOf({ state, at, talk, sent, phrase, title, model, conversation, recipient, previous }: AideView, doing: string, courier: boolean, now: number): Word {
  if (talk === 'gone') return { head: '停住了', line: '它那段对话已经删掉或归档了。写到哪里都留着，换一段接着做就好。', act: { label: '换一段接着做', fresh: true } };
  if (state === 'taken') return talk === 'idle' && now - at > SETTLING ? { head: '停在半路了', line: '那段对话停了下来，写到哪里都留着。', act: { label: '接着做' } } : { head: doing, line: [model && modelName(model), title && `在「${title}」里`].filter(Boolean).join(' · ') };
  if (!courier && !sent) {
    const target = title ? `「${title}」` : previous ? '原来的后台对话' : `编号为 ${conversation} 的对话`;
    const line = conversation ? `接着发到${target}。${previous ? `上次的口令是「${previous}」。` : ''}` : '请新开一段后台对话，发入下面的口令。';
    return { head: recipient ? `通讯 · ${recipient}` : '等你把这一句发过去', line: `信使不在岗。${line}${recipient ? '主笔或其他角色的对话不会接收这条口令。' : '别发到主笔对话里。'}`, phrase };
  }
  return now - at > LATE ? { head: '叫了它，还没有动静', line: title ? `可以去「${title}」里看看。` : '', act: { label: '再叫一次' } } : { head: '正在叫它', line: title && `送去「${title}」` };
}

/** `doing`: what it is at, in a few words. `idle` stands here while there is nothing to do. */
export function AideLine({ mod, doing, idle = null }: { mod: string; doing: string; idle?: ReactNode }) {
  const aide = useDesk((state) => state.story?.mods?.[mod]?.aide);
  const courier = useDesk((state) => Boolean(state.library?.courier));
  const busy = Boolean(aide && aide.state !== 'idle');
  const now = useNow(busy);
  if (!aide || !busy) return <>{idle}</>;
  const { head, line, act, phrase } = wordOf(aide, doing, courier, now);
  return <div className="pt-aide" role="status" data-state={act ? 'late' : aide.state}><i className="pt-nib" /><p><b>{head}<em>{since(aide.at, now)}</em></b>{line ? <small>{line}</small> : null}</p>
    {act ? <Button small kind="main" onClick={() => void desk.ring(mod, act.fresh)}>{act.label}</Button> : null}
    {phrase ? <div className="pt-byhand"><code>{phrase}</code><Button small icon="copy" onClick={() => void desk.copyOut(phrase, aide.conversation ? '口令已复制，请发到原来的后台对话' : '口令已复制，请发到新开的后台对话')}>复制</Button></div> : null}</div>;
}
