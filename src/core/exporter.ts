/** A story as a readable manuscript, or as a chat log other programs (and this importer) can read back. */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Json } from '../shared/logic';
import { castOf } from './compose';
import { titleOf } from './db';
import { NO_LAYOUT } from '../shared/layout';
import { bothOf } from '../shared/text';
import type { LoadedPack } from './packs';
import { splitTree } from './programs';
import { replyOf } from './reply';
import type { Story, Turn } from './story';
import { pageTree } from './sync';

const stamp = (time: number) => { const date = new Date(time); const two = (value: number) => String(value).padStart(2, '0'); return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}@${two(date.getHours())}h${two(date.getMinutes())}m${two(date.getSeconds())}s`; };

function manuscript(story: Story, turns: Turn[], title: string): string {
  const lines = [`# ${title}`, ''];
  for (const turn of turns) {
    lines.push(`## 第 ${turn.depth} 幕${[turn.scene.time, turn.scene.place].filter(Boolean).length ? ` · ${[turn.scene.time, turn.scene.place].filter(Boolean).join(' · ')}` : ''}`, '');
    if (turn.action) lines.push(...turn.action.split('\n').map((line) => `> ${line}`), '');
    for (const block of turn.blocks) lines.push(bothOf(block, block.t === 'scene' ? `**${block.text}**` : block.t === 'media' ? `*［${[block.kind, block.text].filter(Boolean).join('：')}］*` : block.who ? `**${block.who}**${block.mood ? `（${block.mood}）` : ''}：${block.text}` : block.text), '');
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n');
}

function chatLog(story: Story, pack: LoadedPack | null, turns: Turn[]): string {
  const cast = castOf(story, pack);
  const framework = Boolean(pack?.manifest.state.framework);
  const final = story.state(story.head);
  const { vars } = splitTree(final, framework);
  const header = { user_name: cast.user, character_name: cast.char, create_date: stamp(story.db.meta().created_at), chat_metadata: { variables: framework ? vars : final, tainted: true } };
  const rows: Json[] = [header as unknown as Json];
  const was = story.players();
  for (const turn of turns) {
    if (turn.action) rows.push({ name: was?.(turn).user || cast.user, is_user: true, is_system: false, send_date: stamp(turn.at), mes: turn.action, extra: {} });
    const family = story.siblings(turn.id).map((id) => story.turn(id)!);
    const text = (item: Turn) => replyOf(pack?.layout ?? NO_LAYOUT, item);
    rows.push({ name: cast.char, is_user: false, is_system: false, send_date: stamp(turn.at), mes: text(turn), swipe_id: family.findIndex((item) => item.id === turn.id), swipes: family.map(text), swipe_info: family.map((item) => ({ send_date: stamp(item.at), extra: {} })), variables: family.map((item) => pageTree(story.state(item.id), framework)), extra: {} });
  }
  return rows.map((row) => JSON.stringify(row)).join('\n');
}

export function exportStory(story: Story, pack: LoadedPack | null, dir: string, format: 'markdown' | 'jsonl'): { file: string; bytes: number } {
  const title = titleOf(story.db.meta());
  const turns = story.history(story.head);
  const text = format === 'markdown' ? manuscript(story, turns, title) : chatLog(story, pack, turns);
  mkdirSync(dir, { recursive: true });
  const first = path.join(dir, `${title.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 60)}-${stamp(Date.now()).replace(/@/, '-')}.${format === 'markdown' ? 'md' : 'jsonl'}`);
  const { name, ext } = path.parse(first);
  let file = first;
  for (let n = 2; existsSync(file); n++) file = path.join(dir, `${name} (${n})${ext}`);
  writeFileSync(file, text, { encoding: 'utf8', flag: 'wx' });
  return { file, bytes: Buffer.byteLength(text) };
}
