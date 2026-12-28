/**
 * Finds the places where a card could only pretend because one reply was all it had: searching, drawing, reading what
 * the player sends, thinking as several people at once. Each becomes an affordance the writing agent acts on for real.
 */
import type { AffordanceRecord } from '../shared/abilities';
import type { DependencyEdge, DependencyGraph, SourceRef } from '../shared/evolution';

/** `lore` marks plain background: only marks that cannot be scenery count there. */
export interface HarnessSource { title: string; text?: string; lore?: boolean; id?: string; enabled?: boolean; kind?: string; encoding?: string }
/** `mark` is syntax that cannot be scenery (a prompt marker, a time macro, a document tag): one sighting is enough, even in the background. */
interface Signal extends Omit<AffordanceRecord, 'source'> { find: RegExp; mark?: RegExp }

const DOCUMENT = /<(?:diary|letter|report|document|dossier|note|日记|信|书信|信件|档案|报告|文书)[\s>]/gi;
const SIGNALS: Signal[] = [
  { id: 'messages', title: '通讯界面', ability: 'exchange', find: /手机|短信|微信|QQ群|私信|聊天(?:记录|界面|软件|窗口)|群聊|通讯录|联系人|朋友圈|邮件|邮箱|收件箱|传讯|传音|信笺|\b(?:phone|sms|inbox|e-?mail|messenger|chat\s?(?:room|app|log)|contact\s?list)\b/gi,
    was: '对方只能假装看过图片、文件和链接', now: '玩家从这里发来的图片、文件、链接是真的，先打开看过，再让对方按自己的性子、处境和方便与否来回。对方要发图或文件时也真的做出来，随落盘放进 files；排版仍照本卡的格式，需要图片地址的地方写 gift://名字。' },
  { id: 'browsing', title: '网页与信息流', ability: 'web', find: /搜索(?:引擎|栏|框|结果)|浏览器|网页(?:内容|界面)|论坛|帖子|贴吧|热搜|新闻(?:推送|头条|快讯)|直播间|弹幕|百科|\b(?:search\s?(?:bar|engine|results?)|browser|forum|news\s?feed)\b/gi,
    was: '搜索结果、新闻和帖子只能现编', now: '这里出现真实世界的信息时先联网查到，再按本卡的格式排进去。虚构世界自己的网页照旧写，但人名、时间、说法要与前文对得上。' },
  { id: 'pictures', title: '出图位', ability: 'image', mark: /image###|(?:绘图|插图|图片|画面)提示词|文生图|<(?:image|pic|img_prompt|生图|配图)[\s>]|\/(?:sd|imagine)\b/gi, find: /生成(?:图片|插图|配图)|生图|文生图|(?:绘图|插图|图片|画面)提示词?|\b(?:image\s?prompt|pic\s?prompt|stable\s?diffusion|novelai|comfyui|midjourney)\b|image###|<(?:image|pic|img_prompt|生图|配图)[\s>]|\/(?:sd|imagine)\b/gi,
    was: '写一段绘图提示，交给外接插件', now: '标签与提示照本卡的写法写，同时用生图工具把这段提示画出来，放进 files，并在正文对应位置写 [附件:名字]。' },
  { id: 'papers', title: '文书', ability: 'files', mark: DOCUMENT, find: DOCUMENT,
    was: '信件和档案只是正文里的一段字', now: '本卡的标签照写；内容值得留存时，同时交成真文件，玩家可以单独翻看。' },
  { id: 'reckoning', title: '要算的玩法', ability: 'code', find: /密码(?:锁|破译)|解谜|谜题|棋(?:局|盘|谱)|扑克|德州|麻将|二十一点|21点|骰池|概率(?:表|计算)|\b(?:puzzle|cipher|chess|poker|blackjack|dice\s?pool)\b/gi,
    was: '牌面、棋步、密文靠模型凭感觉报', now: '牌面、棋步、密文、骰池先用脚本算定再写，前后保持一致；要掷点用 rp_check。' },
  { id: 'backstage', title: '幕后推演', ability: 'delegate', find: /幕后|后台推演|世界推演|离屏|各自行动|自主行动|势力(?:回合|行动|推演)|\b(?:off-?screen|background\s?simulation|world\s?tick)\b/gi,
    was: '一条回复要替所有人盘算，秘密容易说漏', now: '每一方交给一个隔离的子代理，只给它自己该知道的；卡里登记的推演用 rp_task 领取，临时想到的用 rp_seal 封存。' },
  { id: 'clock', title: '现实时间', ability: 'clock', mark: /\{\{(?:time|date|weekday|isotime|isodate|datetimeformat)[\s:}]/gi, find: /\{\{(?:time|date|weekday|isotime|isodate|datetimeformat)[\s:}]|(?:现实|真实|当前系统)时间|\breal[- ]?time\s?clock\b/gi,
    was: '靠宿主替换时间宏', now: '本卡会读现实时间，按每一幕给出的时刻写。' },
];

/** A standing entry that tells the writer how to set something down, whatever its author called it. */
const INSTRUCTS = /写成|写为|标记为|包裹|(?:输出|使用|按照?)[^。\n]{0,16}(?:格式|标签)|格式[是为如:：]|\b(?:in|using) the (?:following|exact) format\b/i;
export const shapesWriting = (item: { kind: string; constant: boolean; text: string }): boolean => item.kind !== 'world' || (item.constant && INSTRUCTS.test(item.text));

export interface Evidence {
  source: string; enabled: boolean; related: string[];
  observations?: { kind: DependencyEdge['kind']; phase?: string; occurrences: number; first?: DependencyEdge['trace'] }[];
  marks: { id: string; kind: 'syntax' | 'mention'; start: number; end: number }[];
}

/** A text match locates material to read. Only an actual binding can enable an automatic affordance. */
const syntax = (signal: Signal) => signal.mark ?? (signal.id === 'messages'
  ? /<(?:sms|phone|inbox|messenger|chat|短信|手机|私信)(?=[\s/>\\])/gi : undefined);

export function findEvidence(sources: readonly SourceRef[], graph: DependencyGraph): Evidence[] {
  const links = new Map<string, Set<string>>();
  // One entry per observed responsibility and phase. The full path and ordering remain
  // reachable through graph.edges and the trace file, never duplicated by occurrence.
  type Fact = NonNullable<Evidence['observations']>[number];
  const observed = new Map<string, Map<string, Fact>>();
  const add = (from: string, to: string) => {
    let set = links.get(from);
    if (!set) links.set(from, set = new Set());
    set.add(to);
  };
  for (const edge of graph.edges) {
    add(edge.from, edge.to);
    add(edge.to, edge.from);
    if (edge.evidence === 'observation') {
      const source = edge.source ?? edge.from;
      let facts = observed.get(source);
      if (!facts) observed.set(source, facts = new Map());
      const key = JSON.stringify([edge.kind, edge.phase]);
      const fact = facts.get(key) ?? { kind: edge.kind, phase: edge.phase, first: edge.trace, occurrences: 0 };
      fact.occurrences += edge.occurrences ?? 1;
      facts.set(key, fact);
    }
  }
  return sources.map((item: HarnessSource & SourceRef) => {
    const marks: Evidence['marks'] = [];
    if (!item.encoding && item.text) for (const signal of SIGNALS) {
      const marker = syntax(signal);
      const offsets = new Set<number>();
      for (const [pattern, kind] of [[marker, 'syntax'], [signal.find, 'mention']] as const) {
        if (!pattern) continue;
        for (const hit of item.text.matchAll(pattern)) {
          if (offsets.has(hit.index)) continue;
          offsets.add(hit.index);
          marks.push({ id: signal.id, kind, start: hit.index, end: hit.index + hit[0].length });
        }
      }
    }
    const facts = observed.get(item.id);
    return { source: item.id, ...(facts && { observations: [...facts.values()] }), enabled: item.enabled, related: [...(links.get(item.id) ?? [])], marks };
  });
}

export function findAffordances(sources: readonly HarnessSource[], tasks: { title: string }[], evidence?: Evidence[]): AffordanceRecord[] {
  const marked = new Map(evidence?.map(v => [v.source, new Set(v.marks.filter(m => m.kind === 'syntax').map(m => m.id))]));
  return SIGNALS.flatMap(signal => {
    const { find: _find, mark: _mark, ...record } = signal;
    const pattern = syntax(signal);
    const titles = new Set(signal.id === 'backstage' ? tasks.map(t => t.title) : []);
    if (pattern) for (const item of sources) {
      if (item.enabled === false || item.encoding || ['extension', 'metadata', 'asset'].includes(item.kind ?? '')) continue;
      const hits = item.id && marked.get(item.id);
      if (hits ? hits.has(signal.id) : (item.text ?? '').search(pattern) !== -1) titles.add(item.title);
    }
    return titles.size ? [{ ...record, source: [...titles] }] : [];
  });
}

export type AffordancePatch = Partial<AffordanceRecord> & { id: string; drop?: boolean };
/** What a person or an agent added after reading the card wins over what the scan guessed. */
export function mergeAffordances(found: AffordanceRecord[], patches: AffordancePatch[] = []): AffordanceRecord[] {
  const out = new Map(found.map((item) => [item.id, item]));
  for (const { drop, ...patch } of patches) { if (drop) { out.delete(patch.id); continue; } const base = out.get(patch.id); out.set(patch.id, { title: patch.id, ability: 'exchange', source: [], was: '', now: '', ...base, ...patch }); }
  return [...out.values()].filter((item) => item.now.trim());
}
