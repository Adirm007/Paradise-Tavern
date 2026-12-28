import { z } from 'zod';
import type { At } from '../../core/mods';
import type { LoadedPack } from '../../core/packs';
import { Refusal } from '../../core/refusal';
import { Log } from './log';
import { ME, nameOf } from './world';

const phone = /手机(?!版|端|适配|模式|尺寸|专用|竖屏|横屏)|短信|微信|私信|群聊|聊天(?:软件|界面|窗口)|通讯录|朋友圈|传讯|\b(?:phone|sms|messenger|chat[-_ ]?(?:app|room))\b/i;
const format = /格式|写法|输出|指令|示例|模板|<sms|<(?:phone|chat)|format|syntax/i;
const integrated = /(?:开局|剧情|存档|背包|战斗|地图|角色创建|saveGame|loadGame|inventory|story[-_]?(?:text|screen))/i;
type Match = { mode: string; panels: string[]; rules: string[] };
const cache = new WeakMap<LoadedPack, Match>();

/** Inspect the compiled card without changing any source record, including the rules that paint earlier bubbles. */
export function detect(pack: LoadedPack): Match {
  const held = cache.get(pack);
  if (held) return held;
  const panels: string[] = [], rules: string[] = [];
  let page = false;
  for (const rule of pack.regexes) {
    if (!rule.enabled || rule.kind !== 'panel') continue;
    const own = phone.test(rule.title + ' ' + rule.find);
    if (!own && !phone.test(rule.replace)) continue;
    if (own && !integrated.test(rule.replace)) panels.push(rule.id);
    else page = true;
  }
  for (const [prefix, rows] of [['lore', pack.lore], ['sec', pack.sections]] as const) {
    for (const item of rows) {
      if ('role' in item && (item.role === 'persona' || item.role === 'scenario')) continue;
      if ((phone.test(item.title) && format.test(item.title + item.text)) || (format.test(item.title) && phone.test(item.text) && /<(?:sms|chat|phone)\b/i.test(item.text))) rules.push(`${prefix}:${item.id}`);
    }
  }
  const signal = pack.affordances.some((a) => a.id === 'messages');
  const mode = panels.length ? 'panel' : page || pack.openings.some((item) => phone.test(item.raw) && /<script/i.test(item.raw)) ? 'page' : rules.length ? 'bubble' : signal ? 'shared' : 'none';
  const match = { mode, rules, panels };
  cache.set(pack, match);
  return match;
}
const key = (at: At) => `chat:card:${at.pack.manifest.id}@${at.pack.manifest.version}`;
export function adaptation(at: At) {
  const found = detect(at.pack);
  const override = at.engine.library.pref<string>(key(at)) || '';
  const mode = override || found.mode;
  const panels = mode === 'panel' ? found.panels : [];
  return { mode, detected: found.mode, override, panels, rules: ['panel', 'bubble'].includes(mode) ? found.rules : [] };
}
export function changeMode(at: At, mode: string) {
  if (!['', 'bubble', 'panel', 'page', 'none'].includes(mode)) throw new Refusal('未知的界面类型');
  at.engine.library.setPref(key(at), mode || null);
}

/** Import only records with an explicit sender, peer and message. The page's own state stays intact. */
export function importHistory(at: At, data: unknown) {
  const log = new Log(at.story, at.head);
  const mapped = z.object({ records: z.unknown(), fields: z.object({ sender: z.string(), peer: z.string(), text: z.string(), clock: z.string() }) }).safeParse(data);
  const fields = mapped.success ? mapped.data.fields : undefined;
  const records = mapped.success ? mapped.data.records : data;
  const rows = log.entries().filter((row) => row.src === 'import' && row.kind === 'say');
  const seen = new Set(rows.map((item) => item.vis));
  const occurrences = new Map<string, number>();
  const self = (s: string) => s === at.cast.user || /^(?:我|自己|主角|user|me|玩家)$/i.test(s);
  const people = new Set([...log.phone().people.values()].filter((a) => a.friend).map((a) => a.name));
  let added = 0, matched = 0;
  const walk = (value: unknown) => {
    if (!value || typeof value !== 'object') return;
    const item = value as Record<string, unknown>;
    const sender = fields?.sender ? item[fields.sender] : item.发送者 ?? item.sender ?? item.from;
    const peer = fields?.peer ? item[fields.peer] : item.联系人 ?? item.contact ?? item.to;
    const text = fields?.text ? item[fields.text] : item.内容 ?? item.content ?? item.text;
    if (typeof sender === 'string' && typeof peer === 'string' && typeof text === 'string' && text.trim()) {
      const room = nameOf(self(sender) ? peer : sender);
      if (!room || self(room)) return;
      const who = self(sender) ? ME : room;
      const clock = String((fields?.clock ? item[fields.clock] : item.时间 ?? item.time) ?? '');
      // Without a message id, identical bubbles in the same minute are distinct.
      // Keep the first occurrence's old key so earlier imports still match.
      const base = JSON.stringify([room, who, item.id ?? [clock, text]]);
      const n = item.id == null ? (occurrences.get(base) ?? 0) + 1 : 1;
      occurrences.set(base, n);
      const vis = n === 1 ? base : base + '#' + n;
      matched++;
      if (seen.has(vis)) return;
      seen.add(vis);
      if (!people.has(room)) { log.add({ kind: 'friend', who: room, body: {}, src: 'import' }); people.add(room); }
      log.add({ kind: 'say', who, room, body: { t: 'text', text }, clock, vis, src: 'import' });
      added++;
    } else Object.values(item).forEach(walk);
  };
  walk(records ?? [at.story.state(at.head), at.story.db.pref('engine:store')]);
  if (!matched) throw new Refusal('没有找到含发送者、联系人、内容的聊天记录。可从原卡导出 JSON 再导入。');
  return added;
}
