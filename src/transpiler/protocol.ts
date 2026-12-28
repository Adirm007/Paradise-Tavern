/**
 * Rewrites single-reply update protocols into the agent's tool contract.
 *
 * Card authors teach the host model to append a machine-readable block to its reply. An agent submits state
 * through a tool parameter instead, so the wrapper tags, "at the end of the reply" wording, whole-tree dumps and
 * mount-point tokens change while every field rule, range and judgement stays word for word.
 */
import type { Json, LogicNode, LogicTemplate } from '../shared/logic';
import { isPlainObject } from '../shared/logic';
import type { FieldRule, LoreKind } from '../shared/pack';
import { formatOp, parseCallCommands, parsePlotLog, parseStateBlock, parseStateInput } from '../shared/state-ops';
import { parseLooseJson, parseTree } from '../shared/values';
import { fieldsFromGuide } from './fields';

export interface RewriteNote { rule: string; before: string; after: string }

const STATE_ARG = '`state` 参数';
const PARTS_ARG = '`parts` 参数';

/** Where a sentence about the end of the reply sends its content; null leaves the sentence as the author wrote it. */
type Destination = (whole: string, start: number, end: number) => 'state' | 'parts' | null;
type Rule = [name: string, pattern: RegExp, replacement: string | ((match: string, ...groups: string[]) => string), timing?: true];

const clip = (text: string) => text.replace(/\s+/g, ' ').trim();

const linesOf = (ops: ReturnType<typeof parseCallCommands>['ops']) => ops.map((op) => formatOp(op)).join('\n');

const UPDATE = '(?:UpdateVariable|VariableUpdate|UpdateVariables)';
const PATCH = '(?:JSONPatch|json_?patch)';

/** Example blocks turn into the lines the agent actually submits. */
const EXAMPLES: Rule[] = [
  ['示例块 <plot-log>', /[ \t]*<plot-log\b[^>]*>((?:(?!<plot-log\b)[\s\S])*?)<\/plot-log>/gi, (all, body) => { const parsed = parsePlotLog(body!); return parsed.ops.length ? `（写入 ${STATE_ARG}）\n${linesOf(parsed.ops)}` : `（写入 ${STATE_ARG}）\n${body!.trim()}`; }],
  ['示例指令 _.set()', /^[ \t]*_\.(?:set|insert|assign|remove|unset|delete|add|move)\s*\([^\n]*\);?[^\n]*$/gm, (all) => { const parsed = parseCallCommands(/;/.test(all) ? all : `${all};`); return parsed.ops.length ? linesOf(parsed.ops) : all; }],
  ['示例补丁', new RegExp(`([ \\t]*)<${PATCH}>\\s*(\\[[\\s\\S]*?\\])\\s*</${PATCH}>`, 'gi'), (all, indent, body) => { const parsed = parseStateInput(body!); return parsed.ops.length && !parsed.errors.length ? linesOf(parsed.ops).replace(/^/gm, indent!) : all; }],
];

const unpatch = (body: string) => body.replace(/[ \t]*<\/?(?:JSONPatch|json_?patch)>[ \t]*\r?\n?/gi, '').replace(/^\s*\n|\s+$/g, '');

const TAGS: Rule[] = [
  ['更新块内的附加小块', new RegExp(`写在\\s*[\`「]?<${UPDATE}>[\`」]?\\s*(?:里面|之内|里|内|中)[，,]?(?:\\s*[\`「]?<Analysis>[\`」]?\\s*(?:之)?(?:后|前)(?:面)?[、，,]?)?(?:\\s*[\`「]?<${PATCH}>[\`」]?\\s*(?:之)?(?:后|前)(?:面)?)?`, 'gi'), '写进 rp_commit_turn 的 `parts` 参数'],
  ['分析块', /[ \t]*<(UpdateAnalysis|Analysis|Analyze)>[\s\S]*?<\/\1>[ \t]*\r?\n?/gi, ''],
  ['空更新块', new RegExp(`(?:必须|需要|也要)?\\s*(?:输出|写)?\\s*[:：]?\\s*<${UPDATE}>\\s*(?:<${PATCH}>)?\\s*\\[\\s*\\]\\s*(?:</${PATCH}>)?\\s*</${UPDATE}>`, 'gi'), (all) => (/^\s*\n/.test(all) ? '\n`state` 留空' : '：`state` 留空')],
  ['更新块', new RegExp(`[ \\t]*<${UPDATE}>([\\s\\S]*?)</${UPDATE}>[ \\t]*`, 'gi'), (_all, body) => `（写入 rp_commit_turn 的 ${STATE_ARG}）\n${unpatch(body!)}`],
  ['跨段更新块开标签', new RegExp(`^[ \\t]*<${UPDATE}>[ \\t]*\\r?\\n(?:[ \\t]*<${PATCH}>[ \\t]*\\r?\\n?)?`, 'gim'), `（写入 rp_commit_turn 的 ${STATE_ARG}）\n`],
  ['跨段更新块闭标签', new RegExp(`(?:^[ \\t]*</${PATCH}>[ \\t]*\\r?\\n)?^[ \\t]*</${UPDATE}>[ \\t]*$`, 'gim'), ''],
  ['补丁标签', new RegExp(`^[ \\t]*</?${PATCH}>[ \\t]*\\r?\\n?`, 'gim'), ''],
  ['状态栏占位符', /[^。；;\n]*<StatusPlaceHolderImpl\s*\/?>[^。；;\n]*/gi, '状态面板由引擎自动呈现，正文里不写占位符'],
  ['整树变量宏', /\{\{(?:format|get)_(?:message|chat)_variable::(?:stat_data|display_data)\}\}/gi, '（当前状态见 rp_begin_turn 返回的【状态】）'],
];

/** Second-generation blocks. Framework cards may use the same tag for a display of their own, so theirs stay. */
const STATE_TAG: Rule[] = [
  ['示例块 <state>', /[ \t]*<state\b[^>]*>((?:(?!<state\b)[\s\S])*?)<\/state>/gi, (_all, body) => { const parsed = parseStateBlock(body!); return `（写入 ${STATE_ARG}）\n${parsed.ops.length ? linesOf(parsed.ops) : body!.trim()}`; }],
  ['提及状态块', /[`「『"“]?<\/?(?:state|plot-log)>[`」』"”]?(?:\s*(?:块|标签|代码块))?/gi, STATE_ARG],
];

const MUST = '(?:都|也|再|固定|一律|必须|务必|需要|需|请|要|一定|完整|自动)*';
const EMIT = '(?:输出|附上|附加|附带|追加|写出|写上|给出|加上|添加)';
/** The names authors use for the block without its brackets, unless they are naming the notation itself. */
const BARE = `(?:(?<![\\w"'\`<\\[])UpdateVariables?(?:\\s*[/／+＋]\\s*JSON\\s?Patch)?(?![\\w>"'\`\\]])|(?<![\\w"'\`<\\[/])JSON\\s?Patch(?![\\w>"'\`\\]])(?!\\s*(?:[（(]\\s*RFC|RFC|写法|格式|语法|规范|标准|数组|操作|array|format|syntax|operations?|spec|standard)))`;
const ONCE = '(?:一次|一份|一个|一段|一组)?\\s*(?:真实|正式|最终|合法|完整|标准)*(?:的)?\\s*';
const NO_ROOT = '(?:(?:路径|path)\\s*的?\\s*)?(?:(?:开头|前面|最前面?)\\s*)?(?:不要|不用|不必|无需|不|别|勿)(?:再)?(?:加|带|写)(?:上)?\\s*`?/?stat_data`?/?(?:\\s*(?:前缀|开头|这一层))?';
/** Mentions of the protocol inside running prose. Applied after the tag pass, so only wording is left. */
const WORDING: Rule[] = [
  ['列举更新块', new RegExp(`[、，,]\\s*[\`「]?<${UPDATE}>[\`」]?(?=\\s*等)`, 'gi'), ''],
  ['时机：末尾输出', new RegExp(`(?=\\S)(?:每(?:轮|次|条|一轮|一次)(?:回复|正文|输出|剧情)?(?:结束)?(?:之)?后?[，,]?\\s*)?${MUST}\\s*(?:在|于)?(?:每次|每轮|本轮|最终|所有)?(?:的)?(?:回复|正文|输出|消息|回答|文本)?(?:内容)?(?:的)?(?:最末尾|最末|末尾|结尾|最后)(?:处|部分)?\\s*[，,]?${MUST}\\s*${EMIT}`, 'g'), `每次用 rp_commit_turn 提交正文时，在 ${STATE_ARG}里写入`, true],
  ['时机：末尾写', /(?:在|于)?(?:每次|每轮|本次|本轮)?(?:回复|正文|输出|消息)(?:的)?(?:最末尾|最末|末尾|结尾|最后)(?:处)?\s*(?:写|用|加)(?:上|入)?(?=\s*`)/g, `提交时在 ${STATE_ARG}里写`, true],
  ['时机：正文后输出', new RegExp(`(?=\\S)(?:每轮)?(?:正文|回复)(?:输出|写完|结束|完成)(?:之)?后[，,]?\\s*${MUST}\\s*${EMIT}`, 'g'), `提交正文时在 ${STATE_ARG}里写入`, true],
  ['时机：英文末尾输出', /you must (?:output|write|append|include) (?:the )?(?:update analysis and (?:the )?)?(?:actual )?(?:variable )?update commands? at once (?:in|at) the end of (?:the|your) (?:next )?(?:reply|response|message)/gi, 'submit the update commands together with the prose, in the `state` argument of rp_commit_turn'],
  ['时机：英文末尾', /(?:at|in) the (?:very )?end of (?:the|your|each|every) (?:next )?(?:reply|response|message|output)/gi, `in the ${STATE_ARG} when committing the turn with rp_commit_turn`, true],
  ['别把更新标签写进思考', /(?:(?<=^|[。；;，,！!\n：:】])|^)[ \t]*(?:在)?(?:思考|自检|示例|推理|规划|分析|草稿)[^。；;，,\n]{0,16}?(?:不要|不得|避免|禁止|严禁|切勿|勿|别)(?:再)?(?:拼写|写出|输出|抄写|抄|出现|书写)(?:完整|正式)?(?:的)?(?:变量)?(?:更新)?标签(?=[。；;，,！!\n]|$)[。；;，,！!]?/gm, ''],
  ['别把更新标签写进思考', /[，,；;]?\s*(?:不|不要|不得|避免|严禁|禁止)在(?:思考|自检|示例|推理|规划|分析)[^。；;，,\n]{0,12}?(?:拼写|写出|输出|抄写|抄|书写)(?:完整|正式)?(?:的)?(?:变量)?(?:更新)?标签(?=[。；;，,！!\n]|$)/g, ''],
  ['给更新块留篇幅', /(?:请|并|要|须|需|也)?为(?:尾部|末尾|结尾|最后)?(?:的)?(?:变量|更新|变量更新|状态更新)块(?:预留|保留|留出|留足)[^。；;，,\n]{0,10}(?:长度|篇幅|空间|余量)[。；;，,]?/g, ''],
  ['时机：更新区', new RegExp(`(?:只|仅)?(?:在)?(?:正文|回复|content)?(?:之)?(?:外)?(?:的)?(?:最终|正式|独立|单独|末尾)*(?:的)?(?:变量|状态)?更新区(?:域)?(?:之)?(?:内|里|中)?\\s*[，,]?\\s*(?:只|仅)?(?:能|可|要|须|需|允许)?\\s*(?:输出|写入|写|提交|出现)\\s*${ONCE}(?:${BARE})?`, 'g'), `状态变化只写进 ${STATE_ARG}`],
  ['时机：变量块', new RegExp(`(?:(?:每轮|本轮|每次|本次)?(?:正文|回复|剧情)?(?:结束|写完|输出|完成)(?:之)?后[，,]?\\s*)?(?:(?:在|于)[^。；;\\n]{0,28}?(?:之外|以外|外面)[，,]?\\s*)?${MUST}(?:单独|另外|独立|另行)?\\s*${EMIT}\\s*${ONCE}(?:变量|状态)(?:更新|变化|变动)?(?:代码)?块`, 'g'), `提交正文时在 ${STATE_ARG}里写状态变化`],
  ['空数组换成内容', /(?:把|将)空数组(?:替换|换)(?:为|成)/g, '写入'],
  ['提及更新块', new RegExp(`[\`「『"“]?</?(?:${UPDATE}|${PATCH})/?>[\`」』"”]?`, 'gi'), STATE_ARG],
  ['提及更新块', new RegExp(BARE, 'g'), STATE_ARG],
  ['时机：末尾的更新块', /(?:本轮|每轮|本次|每次|这一轮|你的)?(?:的)?(?:回复|正文|输出|消息)(?:内容)?(?:的)?(?:最末尾|最末|末尾|结尾|最后)(?:处)?(?:的|输出的|附上的|写的)?\s*(?=`state` 参数)/g, ''],
  ['泛称 Patch', /(漏写?|同轮|首轮|本轮|每轮)\s*Patch(?![\w-])/g, (_all, head) => `${/漏/.test(head!) ? '漏写' : head}状态变化`],
  ['泛称 Patch', /(?<![\w-])Patch\s*(?=中|里|内|之中)/g, '状态变化'],
  ['重复说明', /在 `state` 参数里写入(?:一次|一份|一个)?\s*`state` 参数/g, `填写 ${STATE_ARG}`],
  ['重复说明', /(在 `state` 参数里写入)(?:\s*`state` 参数)?([^\n]{0,24}?)\s*[:：]?\s*\n[ \t]*（写入(?: rp_commit_turn 的)? `state` 参数）/g, (_all, head, more) => `${head}${more!.replace(/^更新变量[，,]?/, '变量变化，')}：`],
  ['步骤名 Analysis', /\bAnalysis\b(?=[\s第列里中，,：:])/g, '提交前自查'],
  // Nobody shows the writer the outer root any more, so there is nothing to leave out.
  ['不加前缀', new RegExp(`^[ \\t]*[-*][ \\t]*${NO_ROOT}[。；;，,]?[ \\t]*(?:\\n|$)`, 'gim'), ''],
  ['不加前缀', new RegExp(`(^|[，,；;。：:])[ \\t]*${NO_ROOT}([，,。；;]|$)`, 'gim'), (_all, before, after) => (/[，,；;]/.test(before!) ? after! : `${before}${/[，,；;]/.test(after!) ? '' : after}`)],
  ['变量根路径', /`?\/stat_data\b(?!\.)`?/g, '根'],
  ['变量根', /(?<![\w./'"[])`?\bstat_data\b`?(?![\w.['"])/g, '当前状态'],
  ['框架操作名', /现有\s*MVU\s*JSONPatch/g, 'JSON Patch 写法'],
  ['框架名', /(?<![\w.])(?:MVU|MagVarUpdate)\s*(?:变量框架|框架|运行态数据|变量)?(?![\w.])/g, '状态变量'],
];

const NAMED_TAG = /<\/?([\p{L}_][\p{L}\p{N}_-]*)(?=[\s/>])/gu;
const PLAINLY_STATE = /`state` 参数|<\/?(?:UpdateVariables?|VariableUpdate|JSONPatch|json_?patch)\b|变量|\bpatch\b|\bvariables?\b|update commands?|更新(?:指令|命令|语句|块|标签)|`[^`\n]+\s(?:=|\+=|-=|<<)\s[^`\n]*`/i;
const FOR_READERS = /状态栏|面板|选项|行动建议|行动选择|小剧场|番外|总结|摘要|小结|字数|标题|时间地点|options?|choices?|summary|status ?bar/i;
const STATE_WORDS = /更新|(?:数值|属性|状态|好感度?|关系|进度)(?:的|有)?(?:变化|变动|增减|改变)|\bupdates?\b/i;

/** Reads what the sentence asks for: a block card scripts parse, state changes, or something meant for the reader. */
const destination = (blocks: ReadonlySet<string>): Destination => (whole, start, end) => {
  const from = Math.max(...['\n', '。', '！', '？', '；'].map((mark) => whole.lastIndexOf(mark, start - 1))) + 1;
  const stop = /[\n。！？；]/.exec(whole.slice(end));
  let to = stop ? end + stop.index : whole.length;
  if (/[:：]\s*$/.test(whole.slice(end, to)) || whole.slice(end, to).trim().length < 6) to = Math.min(whole.length, to + 240);
  const said = `${whole.slice(from, start)} ${whole.slice(end, to)}`;
  const tags = [...said.matchAll(NAMED_TAG)].map((match) => match[1]!);
  if (tags.some((name) => blocks.has(name))) return 'parts';
  if (PLAINLY_STATE.test(said)) return 'state';
  return tags.length || FOR_READERS.test(said) ? null : STATE_WORDS.test(said) ? 'state' : null;
};

const PAGE_TAGS = /^(?:a|abbr|article|aside|audio|b|body|br|button|canvas|center|circle|code|dd|defs|del|details|dialog|div|dl|dt|ellipse|em|embed|fieldset|figcaption|figure|filter|font|footer|form|g|h[1-6]|head|header|hr|html|i|iframe|img|input|ins|kbd|label|legend|li|line|link|main|mark|mask|meta|nav|object|ol|optgroup|option|p|path|pattern|picture|polygon|polyline|pre|progress|q|rect|rp|rt|ruby|s|script|section|select|small|source|span|stop|strong|style|sub|summary|sup|svg|symbol|table|tbody|td|template|text|textarea|tfoot|th|thead|title|tr|track|tspan|u|ul|use|video|wbr|think|thinking|content|initvar|update|updatevariable|variableupdate|jsonpatch|json_patch|analysis|analyze|updateanalysis|statusplaceholderimpl|state|plot-log)$/i;

/**
 * Names of the blocks a card's own rule modules pick out of a reply. Only capturing patterns count, such as
 * `/<变化>([\s\S]*?)<\/变化>/`: one that captures nothing is there to strip the block, not to read it.
 */
export function blocksReadBy(sources: string[]): string[] {
  const found = new Set<string>();
  const reads = /<\(?(?:\?:)?([\p{L}_][\p{L}\p{N}_-]*(?:\|[\p{L}_][\p{L}\p{N}_-]*)*)\)?(?:\\{1,2}[bs][*+?]*|\[\^>\][*+]\??|\(\?:[^()\n]{0,40}\)[*+?]?)*>(?:\\{1,2}[nrs][*+?]*)*\((?!\?[:=!<])/gu;
  for (const source of sources) for (const match of source.matchAll(reads)) for (const name of match[1]!.split('|')) if (!PAGE_TAGS.test(name)) found.add(name);
  return [...found].sort();
}

const WHOLE_TREE = String.raw`(?:\{\{\s*(?:format|get)_(?:message|chat)_variable::(?:stat_data|display_data)\s*\}\}|<%[-=]\s*(?:(?:JSON|YAML)\.(?:stringify|dump)\(\s*)?(?:getvar\(\s*['"](?:stat_data|display_data)['"]\s*\)|variables\.(?:stat_data|display_data))(?:\s*,\s*(?:null|undefined|[0-9]+|['"][ \t]*['"]))*\s*\)?\s*;?\s*[_-]?%>)`;
const STATE_NOTE = '（当前状态见回合包的【状态】）';
const CUE = /(?:写|输出|输入|添加|附上|附带|加上|加入|插入|包含|使用|调用|采用|改用|用|如|例|格式|语法|命令|指令|宏)(?:入|出|上|为|是|作)?\s*[:：]?\s*[`「『"“'(（]*\s*$/;
const VALUE_SLOT = /^[<\[【（(]?\s*(?:新?(?:数?值|内容|数字|增量|变化量?|变动)|[xXnN±]|value|amount|number)\s*[>\]】）)]?$/;

/**
 * Changes that must happen before a text is compiled, because compiling would act on them: a dump of the whole
 * state tree (the engine's state channel already carries it) and write macros the author is *teaching*, not running.
 */
export function adaptSource(source: string, title = ''): { text: string; notes: RewriteNote[] } {
  const notes: RewriteNote[] = [];
  const swap = (text: string, rule: string, pattern: RegExp, change: (match: string, groups: string[], at: number, whole: string) => string) => text.replace(pattern, (...args: unknown[]) => {
    const match = String(args[0]);
    const strings = args.slice(1).filter((item): item is string => typeof item === 'string');
    const after = change(match, strings.slice(0, -1), args.find((item): item is number => typeof item === 'number')!, strings.at(-1)!);
    if (after !== match) notes.push({ rule, before: clip(match), after: clip(after) });
    return after;
  });
  const body = stripHostConfig(title, source);
  if (body !== source) notes.push({ rule: 'host-config', before: source, after: body });
  let text = swap(body, '整树转述', new RegExp(`([ \\t]*)<([\\w-]+)>\\s*(?:\`\`\`\\w*\\s*)?${WHOLE_TREE}\\s*(?:\`\`\`\\s*)?</\\2>`, 'gi'), (_all, [indent]) => `${indent}${STATE_NOTE}`);
  text = swap(text, '整树转述', new RegExp(WHOLE_TREE, 'gi'), () => STATE_NOTE);
  text = swap(text, '写变量的宏', /(\\?\{ ?\\?\{)\s*(set|add|inc|dec)var::([^:{}]+?)(?:::([^{}]*?))?\s*\\?\} ?\\?\}/gi, (all, [open, verb, name, value = ''], at, whole) => {
    const before = whole.slice(Math.max(0, at - 24), at);
    const taught = open !== '{{' || CUE.test(before) || VALUE_SLOT.test(value.trim());
    if (!taught) return all;
    const path = name!.trim();
    const amount = value.trim();
    const line = verb!.toLowerCase() === 'set' ? `${path} = ${amount || '新值'}` : verb!.toLowerCase() === 'inc' ? `${path} += 1` : verb!.toLowerCase() === 'dec' ? `${path} -= 1` : amount.startsWith('-') ? `${path} -= ${amount.slice(1).trim() || '数值'}` : `${path} += ${amount.replace(/^\+/, '') || '数值'}`;
    return /`$/.test(before) ? line : `\`${line}\``;
  });
  return { text, notes };
}

/** Names of the blocks a text hands the whole state over in; other entries go on to speak of it by that name. */
export function relaysIn(source: string): string[] {
  const block = new RegExp(`<([\\p{L}_][\\p{L}\\p{N}_-]*)>([^<>]*?${WHOLE_TREE}[^<>]*?)</\\1>`, 'giu');
  return [...new Set([...source.matchAll(block)].map((match) => match[1]!))];
}

/** Tokens that must never reach the agent once a card is compiled. */
export const RESIDUE = /<\/?(?:UpdateVariable|VariableUpdate|JSONPatch|json_?patch|plot-log)>|<StatusPlaceHolderImpl|\{\{(?:format|get)_(?:message|chat)_variable::|\{\{xbgetvar|<\s*varevent\b|(?<![\w.])_\.(?:set|insert|assign|remove)\(\s*['"]/i;

/** Wording that only made sense when the update travelled inside the reply. */
export const PROTOCOL_WORDS = new RegExp(`</?(?:${UPDATE}|${PATCH})|${BARE}|<StatusPlaceHolderImpl|<plot-log\\b|(?<![\\w.])(?:MVU|MagVarUpdate)(?![\\w.])|变量(?:更新)?(?:块|标签)|更新区`, 'i');

export interface Rewriter {
  text(value: string): string;
  notes: RewriteNote[];
}

export function createRewriter(framework: boolean, blocks: Iterable<string> = []): Rewriter {
  const notes: RewriteNote[] = [];
  const goes = destination(new Set(blocks));
  const run = (value: string, rules: Rule[]) => rules.reduce((current, [name, pattern, replacement, timing]) => current.replace(pattern, (...args: unknown[]) => {
    const match = String(args[0]);
    const groups = args.slice(1, -2).map((item) => (item === undefined ? '' : String(item)));
    const to = timing ? goes(current, Number(args.at(-2)), Number(args.at(-2)) + match.length) : 'state';
    if (!to) return match;
    const text = typeof replacement === 'string' ? replacement : replacement(match, ...groups);
    const after = to === 'parts' ? text.replace(STATE_ARG, PARTS_ARG) : text;
    if (after !== match) notes.push({ rule: name, before: clip(match), after: clip(after) });
    return after;
  }), value);
  return { notes, text: (value) => run(run(run(run(value, EXAMPLES), framework ? [] : STATE_TAG), TAGS), WORDING).replace(/\n{4,}/g, '\n\n\n') };
}

/** Applies a text rewrite to literal output of a compiled template, leaving its logic untouched. */
export function mapLiteralText(body: LogicTemplate, change: (text: string) => string): LogicTemplate {
  const stmts = (nodes: LogicNode): LogicNode => (Array.isArray(nodes) ? nodes.map(stmt) : stmt(nodes));
  const stmt = (node: LogicNode): LogicNode => {
    if (typeof node === 'string') return change(node);
    if (!isPlainObject(node)) return node;
    const [op] = Object.keys(node);
    const arg = (node as Record<string, Json>)[op!]!;
    switch (op) {
      case 'when': return { when: (arg as [LogicNode, LogicNode][]).map(([test, inner]) => [test, stmts(inner)]) };
      case 'block': return { block: stmts(arg) };
      case 'each': { const list = [...(arg as LogicNode[])]; list[4] = stmts(list[4]!); return { each: list }; }
      case 'loop': return { loop: { ...(arg as Record<string, Json>), body: stmts((arg as Record<string, Json>).body!) } };
      case 'switch': { const [subject, cases] = arg as [LogicNode, LogicNode[][]]; return { switch: [subject, cases.map((item) => [item[0]!, stmts(item[1]!), ...item.slice(2)])] }; }
      case 'try': { const list = [...(arg as LogicNode[])]; list[0] = stmts(list[0]!); if (list[2]) list[2] = stmts(list[2]); if (list[3]) list[3] = stmts(list[3]); return { try: list }; }
      default: return node;
    }
  };
  return body.map(stmt) as LogicTemplate;
}

const literalText = (body: LogicTemplate): string => {
  const parts: string[] = [];
  mapLiteralText(body, (text) => { parts.push(text); return text; });
  return parts.join('');
};

const STATE_TITLE = /\[mvu_update\]|变量(?:更新|输出|规则|列表|格式|结构)|状态(?:更新|栏)(?:规则|格式)?|更新规则|variable[ _-]?(?:update|output|rule|format|list)/i;
const FORMAT_TITLE = /正文格式|输出格式|格式规范|回复格式|排版|文风|写作|response format|output format|style/i;

export function classifyLore(title: string, text: string, blocks: ReadonlySet<string> = new Set()): LoreKind {
  if (STATE_TITLE.test(title) || [...text.matchAll(NAMED_TAG)].some((match) => blocks.has(match[1]!)) || /<UpdateVariable>|<JSONPatch>|<plot-log\b|_\.set\(\s*['"]/i.test(text)) return 'state-guide';
  if (FORMAT_TITLE.test(title)) return 'format';
  if (/\[mvu_plot\]|导演|推演|节拍|director/i.test(title)) return 'director';
  return 'world';
}

/** Entries that only relay the whole state tree: the engine's state channel already carries it. */
export function isStateDump(content: string): boolean {
  let seen = false;
  const rest = content.replace(/<%#[\s\S]*?%>/g, '').replace(new RegExp(WHOLE_TREE, 'gi'), () => { seen = true; return ''; });
  // Only paired wrappers, fences and spacing can accompany a pure relay. In particular, never
  // discard a second macro, a conditional or a short business rule next to the dump.
  if (!seen) return false;
  const tags: string[] = [];
  const plain = rest.replace(/^\s*```[\w-]*[ \t]*$/gm, '').replace(/<(\/?)([\p{L}_][\p{L}\p{N}_-]*)>/gu, (all, close, name) => {
    if (!close) tags.push(name);
    else if (tags.pop() !== name) return all;
    return '';
  });
  return tags.length === 0 && !plain.trim();
}

/** Find the end of one JSON/JSON5 value without consuming adjacent prose or braces inside strings. */
function configEnd(source: string, start: number): number {
  const stack: string[] = [];
  let quote = '';
  for (let at = start; at < source.length; at++) {
    const ch = source[at]!;
    if (quote) {
      if (ch === '\\') at++;
      else if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (source.startsWith('//', at)) {
      at = source.indexOf('\n', at + 2);
      if (at < 0) break;
    } else if (source.startsWith('/*', at)) {
      at = source.indexOf('*/', at + 2);
      if (at < 0) break;
      at++;
    } else if (ch === '{' || ch === '[') stack.push(ch === '{' ? '}' : ']');
    else if (ch === '}' || ch === ']') {
      if (stack.pop() !== ch) break;
      if (!stack.length) return at + 1;
    }
  }
  return -1;
}

export function stripHostConfig(title: string, content: string): string {
  if (!/\[config_override\]/i.test(title)) return content;
  let out = '';
  let cursor = 0;
  const start = /^[ \t]*(?:```(?:json5?)?\s*)?(?=[{[])/gim;
  for (let hit; (hit = start.exec(content));) {
    const at = start.lastIndex;
    const end = configEnd(content, at);
    start.lastIndex = end > at ? end : at + 1;
    if (end < 0) continue;
    const value = parseLooseJson(content.slice(at, end));
    if (!isPlainObject(value) && !Array.isArray(value)) continue;
    const fence = hit[0].includes('```') ? /^\s*```/.exec(content.slice(end)) : null;
    if (hit[0].includes('```') && !fence) continue;
    out += content.slice(cursor, hit.index);
    cursor = start.lastIndex = end + (fence?.[0].length ?? 0);
  }
  return out + content.slice(cursor);
}

export const isHostConfig = (title: string, content: string): boolean => Boolean(content.trim()) && !stripHostConfig(title, content).trim();

/** Field rules hidden in documentation-style YAML entries. */
export function harvestGuide(content: string | LogicTemplate): FieldRule[] {
  const text = typeof content === 'string' ? content : literalText(content);
  if (!/^[ \t]*(?:type|range|check|format|类型|范围)\s*[:：]/m.test(text)) return [];
  const tree = parseTree(text.replace(/^---\s*$/gm, ''));
  if (!tree) return [];
  const roots = Object.entries(tree.value).filter(([, value]) => isPlainObject(value));
  const single = roots.length === 1 && /规则|rules?|变量|更新/i.test(roots[0]![0]) ? (roots[0]![1] as Json) : (tree.value as Json);
  return fieldsFromGuide(single).filter((rule) => !/^(?:全部变量|所有变量|all|general|通用)$/i.test(rule.path[0] ?? ''));
}
