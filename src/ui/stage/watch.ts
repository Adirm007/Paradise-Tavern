/** What is known of a line on its way to the writer, put into words, and what the player can do about it. */
import type { StagedView, WriterView } from '../../shared/api';
import { modelName } from '../../shared/courier';

export type Act = 'send' | 'phrase' | 'again' | 'place' | 'trust' | '';
export interface Word { step: 0 | 1 | 2; head: string; /** Empty: all is well, and the line itself is shown. */ line: string; act: Act }

/** A conversation may still seem idle for a moment after a line went in. */
const SETTLING = 12_000;
/** Whoever has the line starts reading within seconds, unless the application is asking the player first. */
const ASKED = 20_000;
const UNHEARD = 25_000;
const LONG = 300_000;

export function wordOf({ staged, writer, voice, courier, sending }: { staged: StagedView; writer: WriterView | null; voice: boolean; courier: boolean; sending: boolean }, now: number): Word {
  const step = staged.status === 'staged' ? 0 : staged.read < staged.pages ? 1 : 2;
  /** Only once this very line has gone there does it matter how the conversation is doing. */
  const there = writer && (writer.sent || writer.heard) ? writer : null;
  const name = there?.title ? `「${there.title}」` : '那段对话';
  const quiet = now - Math.max(staged.at, there?.sentAt ?? 0, there?.heardAt ?? 0);
  const word = (head: string, line = '', act: Act = ''): Word => ({ step, head, line, act });

  if (there?.state === 'gone') return word('那段对话不在了', `${name}已经删掉或归档。换一段接着写，进度都在。`, 'place');
  if (there?.state === 'idle' && quiet > SETTLING && (there.heard || step > 0)) return word('主笔停下来了', '这一幕还没有交上来，多半是中途断了。再叫一次就好。', 'again');
  if (step === 0 && !there && !voice) return sending ? word('正在送过去') : word('还没有送出去', courier ? '选一段对话交给主笔，往后就会自己送。' : '信使不在岗，这一句要你自己发到对话里。', courier ? 'send' : 'phrase');

  const head = step === 2 ? '落笔中' : step === 1 ? `主笔正在读卷 ${staged.read}/${staged.pages}` : there?.heard ? '主笔收到了' : there ? `已送到${name}` : '已送到主笔案头';
  if (step === 0 && there?.heard && quiet > ASKED) return word(head, `多半在等你点允许，去${name}看一眼。`, 'trust');
  if (step === 0 && !there?.heard && quiet > UNHEARD) return word(head, there?.state === 'busy' ? `${name}还在忙别的，忙完就轮到这一句。` : '还没有动静？可以再叫一次。', 'again');
  if (step > 0 && there && quiet > LONG) return word(head, `写了好一阵子了。一直没动静的话，去${name}看看是不是在等你点允许。`, 'trust');
  if (there?.missed) return word(head, `想用 ${modelName(there.missed)}，宿主这次给的是 ${modelName(there.model)}。`);
  return word(head);
}
