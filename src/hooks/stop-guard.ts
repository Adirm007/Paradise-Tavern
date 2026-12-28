/** A turn that was fetched but never committed would be lost to the panel, so the agent is asked once to finish it. */
import { aideOf, orderOf, TOKEN } from '../shared/phrases';
import { answer, lastToken, statusOf, unfinished } from './_shared';

answer((event) => {
  if (event.continuationActive || event.terminationReason !== 'NO_TOOL_CALL') return null;
  const aide = aideOf(String(event.lastUserInput ?? ''));
  if (aide) return unfinished(event, aide) ? { decision: 'continue', reason: `这次的交代还没有交上来，写在对话里的谁也看不到。照交代末尾那一行调用 rp_mod（mod "${aide.mod}"，story "${orderOf(aide.story, aide.serial)}"）交回去，已经写好的原样放进 text，不要重写。` } : null;
  const token = TOKEN.exec(String(event.lastUserInput ?? ''))?.[0].toUpperCase() ?? lastToken(event.transcriptPath);
  const turn = token ? statusOf(token) : null;
  if (!turn || (turn.status !== 'staged' && turn.status !== 'begun')) return null;
  const rest = '若正文已经写在主对话里，把它原样放进 prose，不要重写，也不要在主对话里再贴一遍。确实写不下去时，用一句话告诉玩家原因。';
  return { decision: 'continue', reason: turn.status === 'staged' ? `第 ${turn.depth} 幕（${token}）还没有开始：先调用 rp_begin_turn，再用 rp_commit_turn 落盘。${rest}` : `第 ${turn.depth} 幕（${token}）还没有落盘：调用 rp_commit_turn 提交完整正文、状态与记忆。${rest}` };
});
