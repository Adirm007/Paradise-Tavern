/** Turns the panel's short pass phrases into an exact first step, once per phrase, and remembers in which conversation it was said. */
import { AIDE, aideOf, COMPILE, compileOf, OLD_SAVE, orderOf, RELAY, TASK, TOKEN } from '../shared/phrases';
import { answer, compileRoute, meet, note } from './_shared';

const inject = (text: string) => ({ injectSteps: [{ systemMessage: { systemMessage: text } }] });

answer((event) => {
  const text = String(event.lastUserInput ?? '');
  const aide = aideOf(text);
  if (aide) {
    const met = meet(event, aide, AIDE.exec(text)![0].trim());
    if (!met) return null;
    if (met.step === 'read') return inject(met.text);
    // Handed in: everything has been said, and another question to the model would only be spent on a goodbye.
    if (met.step === 'done') return { terminationBehavior: 'terminate' };
    const call = `rp_mod（mod "${aide.mod}"，story "${orderOf(aide.story, aide.serial)}"，op "open"`;
    if (met.step === 'ask') return inject(`乐园书库：先调用 ${call}）取这次的交代，再照它办。`);
    return Number(event.invocationNum ?? 0) === 0 ? inject(`乐园书库：上次交代的事还没有交上来，接着办完。看不到那份交代，就调用 ${call}，text "full"）重新取。`) : null;
  }
  const compile = compileOf(text);
  const phrase = compile ? COMPILE.exec(text)![0].trim() : [TOKEN, RELAY, TASK, OLD_SAVE].map((shape) => shape.exec(text)?.[0].trim()).find(Boolean);
  if (!phrase) return null;
  const token = compile ? undefined : TOKEN.exec(text)?.[0].toUpperCase();
  // A phrase may come in while the conversation is still finishing something else; then its first step is not the first one of the run.
  const fresh = note(event, phrase, compile ? '' : token ?? RELAY.exec(text)?.[0].toUpperCase() ?? '');
  if (Number(event.invocationNum ?? 0) !== 0 && !fresh) return null;
  if (compile?.target.startsWith('job:')) return inject(JSON.stringify(compileRoute(event, compile.target, compile.intent, phrase)));
  const card = compile?.target;
  if (card) return inject(`乐园书库：收到编译/补编任务 ${card.trim()}。按 paradise-transpile 技能执行：先取回清单与原件完成全量摸底（已有拆包产物时先跑 audit 体检），向玩家提交《整卡进化计划》并等玩家明确敲定后，再改写 overlay、彻底清理不可运行的旧 ST 壳子与双轨协议，最终通过 gate 与 audit 双体检后入库发布。`);
  if (token) return inject(`乐园书库：玩家在面板里写好了行动。先调用 rp_begin_turn（turn_token ${token}；若仍看得到上一次回合包，带上当时的 ctx），把各页读完，再把整幕正文与状态、记忆一次交给 rp_commit_turn。剧情只写进工具参数，主对话最后只回一句落幕。`);
  const ticket = RELAY.exec(text)?.[0].toUpperCase();
  if (ticket) return inject(`乐园书库：玩家把故事接到了这个对话。先调用 rp_resume（ticket ${ticket}），再按返回的提示继续。`);
  const task = TASK.exec(text)?.[1];
  if (task) return inject(`乐园书库：面板交来一项推演。调用 rp_task（id ${task}）读取要求，完成后带 answer 再调用一次交回。结果只写进工具参数，主对话只回一句已写好。`);
  const old = OLD_SAVE.exec(text);
  if (old) return inject(`乐园书库：玩家要把一份旧档读一遍，补全往事。调用 rp_digest${old[1] ? `（story ${old[1]}）` : ''}看还剩哪几段，再一段一段取来读、带 memory 交回，直到收尾也交完。剧情只写进工具参数，主对话只说读到第几段。`);
  return null;
});
