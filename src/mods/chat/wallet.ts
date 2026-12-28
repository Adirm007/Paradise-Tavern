import { z } from 'zod';
import type { At } from '../../core/mods';
import { Refusal } from '../../core/refusal';
import { readPath } from '../../shared/logic';
import { Log } from './log';
import { ME } from './world';

const balance = /^(?:现金|余额|存款|资金|零钱|金钱|钱|金币|银两|灵石|货币|money|cash|balance|gold|coins?)$/i;
export function wallets(at: At) {
  const list: { path: string[]; value: number }[] = [];
  if (!at.settings.state || !at.head) return list;
  function walk(tree: unknown, path: string[]) {
    if (typeof tree === 'number' && Number.isFinite(tree) && balance.test(path.at(-1) ?? '')) list.push({ path, value: tree });
    else if (tree && typeof tree === 'object') for (const [key, child] of Object.entries(tree)) walk(child, [...path, key]);
  }
  walk(at.story.state(at.head), []);
  return list;
}

const request = z.object({ id: z.string(), path: z.array(z.string()), sum: z.number().positive().finite().optional(), note: z.string().optional(), receive: z.number().int().positive().optional() });

/** A receipt and its state change commit together. The player selects the actual field, never a synthetic wallet. */
export function transfer(at: At, input: unknown) {
  const { id, path, sum, note, receive } = request.parse(input);
  const { story, head } = at;
  return story.exclusive(async () => {
    if (story.head !== head || story.waiting()) throw new Refusal('当前正在换幕，请稍后再试');
    const log = new Log(story, head);
    const phone = log.phone();
    const person = phone.people.get(id);
    if (!person?.friend || person.blocked || person.gone) throw new Refusal('只能与可联系的好友转账');
    const wallet = wallets(at).find((w) => JSON.stringify(w.path) === JSON.stringify(path));
    if (!wallet) throw new Refusal('这个余额字段不可用');
    let delta = -(sum ?? 0);
    if (receive) {
      const found = phone.lines.get(receive);
      if (!found || found.room.id !== id || found.line.who !== id || found.line.recalled || found.line.taken.length || found.line.part?.t !== 'money') throw new Refusal('这笔转账不可领取');
      delta = Number.parseFloat(found.line.part.sum.replace(',', '.'));
      if (!(delta > 0 && Number.isFinite(delta))) throw new Refusal('金额无效');
    } else if (!sum || sum > wallet.value) throw new Refusal('金额无效或余额不足');
    const expected = wallet.value + delta;
    if (!Number.isFinite(expected) || expected === wallet.value) throw new Refusal('该金额超出数值精度');
    await at.engine.patchHeld(story, [{ op: 'inc', path, value: delta }], 'user', '通讯转账', (tree) => {
      if (readPath(tree, path) !== expected) throw new Refusal('这张卡没有接受金额变更，转账已取消');
      const row = { who: ME, room: id, clock: log.clock(), src: 'player' as const };
      if (receive) log.add({ ...row, kind: 'take', body: {}, ref: receive });
      else log.add({ ...row, kind: 'say', body: { t: 'money', text: note ?? '', sum: String(sum), way: 'transfer' } });
      at.touch();
    });
    at.ring();
    return null;
  });
}
