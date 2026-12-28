/** What the director's agents are told, apart from the two sets of rules. The wording of the tasks and of what is handed in follows the author's own `reader-II`. */
import { BRIEF_CHARS } from './clean';
import type { Plan } from './draft';
import { ARCHIVE_CHARS, phaseName, type Standing } from './keep';

const COLUMNS = '【当前阶段与承接】【在场角色状态与情绪动因】【人物火花与本轮暗压】【情绪节奏与交互留白】【本轮忌口】';
const BRIEF = `800–1200 字左右、不超过 ${BRIEF_CHARS} 字，固定五栏，每栏以栏名开头单独成段：${COLUMNS}。凡帮助主笔演活人物情绪、拿准态度分寸或埋好伏笔所需的必要后台真相皆可写入，但须明确区分「给主笔帮助理解」与「直接给玩家看」，标注哪些仅作内在情绪支撑、不可提前向玩家说破。`;

export const bullets = (list: string[]): string => list.map((item) => `- ${item}`).join('\n');
export const block = (title: string, body: string): string => (body.trim() ? `${title}\n${body.trim()}` : '');

// -- For both of them -----------------------------------------------------------------------------

export const whoIsWho = ({ user, wishes, persona, card }: { user: string; wishes: string; persona: string; card: string }): string => [
  `- 主角实名：「${user}」。资料里凡是主角的占位写法，指的都是这位；行文一律直接写这个名字，不要输出双花括号的占位记号，也不要输出尖括号标签（交稿要求的标签除外）。`,
  '- 角色卡的标题、世界书的书名只是资料的出处，不是人物：除非资料明确写了有人叫这个名字，否则不要把它当成角色来写。',
  `- 玩家的长期偏好（第 0 原则：优先级高于方法论里的一切默认规则与自检项）：${wishes ? `\n${wishes}` : '没有另外写。'}`,
  block(`\n## 主角 ${user}`, persona), block('\n## 角色与世界简介', card),
].filter(Boolean).join('\n');

// -- Planning -------------------------------------------------------------------------------------

const SAMPLE = '{"title":"本卷标题（不带书名号）","phases":[{"n":1,"title":"阶段名"}],"new_characters":[{"name":"姓名","kind":"npc","brief":"定位、性格与说话习惯的要点（80 字以内）","keywords":["会在故事里出现的叫法"]}]}';
/** Pieces, tags, and how a draft is kept: the same for a new volume and for one that is turned round. */
export const DELIVERY = `稿子分成下面几段，每一段都用标签包起来，标签之外的话不会有人看：

<self_check>
（逐项对应方法论的交付前自检清单，每项一行：写「通过」或「已修正：改了什么」。查出破绽先在稿子里改到位，不要留着）
</self_check>
<volume_outline>
（完整大纲：板块 A–E；每个板块以单独一行的「### 板块 A：……」这样的三级标题开头；板块 D 的每个阶段以单独一行的「#### Phase N：阶段名」开头，N 从 1 连续编号；板块 C 里「后台完整实情」与「客观推进时钟」各自单独起一行、以这几个字开头）
</volume_outline>
<volume_index>
${SAMPLE}
</volume_index>
<first_brief>
（下一幕的《导演简报》，${BRIEF}）
</first_brief>
<new_entries>
#### 姓名
（这位新增角色的世界书条目；几位就写几份，各以单独一行的「#### 姓名」开头。没有新增就省去这一段）
</new_entries>

- volume_index 必须是合法的 JSON：phases 与板块 D 的 Phase 一一对应；new_characters 只列板块 B 里标了 [新增] 的角色，kind 取 npc（会长期留在这个世界里的人物）或 temp_event（只为本卷某个场面服务的龙套、一次性事件），没有新增就给空数组。
- 世界书条目会在后续的幕里被关键词触发、交给主笔看。只写这位角色在前台已经公开、或一登场就看得见的东西：身份与生活质感、性格与矛盾、说话习惯、与旁人的关系；严禁写进后台尚未揭晓的秘密、隐藏身份、真实目的与结局安排。写法照本卡已有的一条角色条目（先用 lore 看一条定位最接近的）；temp_event 用 200–320 字的紧凑写法。不为了填满栏目去发明新的组织、地名与世界规则。

写与交都用 rp_mod：
- op "draft"，text 写 <段落名>…</段落名>，一次可以好几段：存进草稿，同名的换成新的。大纲长，写完先存一次，断了也不会丢
- op "append"，写法相同：接在同名段落后面；上次断在半句，就从断的地方往下写
- op "edit"，text 写 <段落名><old>原文</old><new>新的写法</new></段落名>：只改这几处；原文要一字不差、在那一段里只出现一次
- op "view"，text 写段落名：看草稿里那一段的全文
- op "check"：先验一遍，不交稿
- op "hand"：交稿。存过的段落不用再写，text 里只放还没存的；都存过了，text 就写「交稿」
勘察要点与原件锚点可以记进 <notes>，它不算稿子。一般两三次就够：大纲先 draft，其余几段随 hand 一起交。`;

export const planTask = (no: number): string => `## 这次要做的：编第 ${no} 卷的大纲
1. **聚焦勘察**：依据下面的状态、目录与最近几幕，用 lore、read、recall 查清与本卷舞台、核心人物、关键规则、关系细节及现状直接相关的原文，直到编纲没有明显的信息盲区。要查的一次列齐，不用一样一样来；与本卷无关的不必通读。
2. **构思成稿**：按方法论，在同一条完整思路下连贯完成工况定性、原件锚定、卷核立意、核心人物的独立关系网，写出颗粒度饱满、现场能直接演起来的单卷动态大纲（3–5 个弹性 Phase，每个 Phase 按规范写齐要点）。
3. **交付前自检**：按自检清单逐条审视，凡查出破绽或触发红线，先在稿子里改到位。
4. **交稿**。`;

export const reworkTask = (no: number, byPlayer: boolean): string => `## 这次要做的：重写第 ${no} 卷的后续
${byPlayer ? '这一卷正在执导中，玩家要求修订大纲。' : '这一卷正在执导中，正文的实际发展已经让原大纲的冲突前提不再成立。'}请在尊重既成事实的前提下重写后续。
- 要核实设定、状态或更早的几幕（特别是玩家点名要查的），先用 lore、read、recall 看过原文再落笔，不凭空猜测。
- 完全尊重既成事实，严禁把玩家拗回原来的轨道；保留仍有活力的角色关系与客观时钟，顺着玩家的选择长出新的展开。
- 板块 A、B、C、E 只改必须改的地方；板块 D 从当前时点起重新推演，Phase 从 1 重新连续编号（已经演完的阶段不再列入，在板块 A 用两三句交代前情）。
- 除了平常那几段，另写一段 <restructure_note>（80 字以内：为什么改、改了什么）。
- 仍按方法论的大纲规范与自检清单。`;

export const wishesText = (notes: string[]): string => block('## 玩家的话（最高优先级：与上面任何默认做法冲突时，以这里为准）', bullets(notes));
/** Something the player says while the plan is being written. */
export const aside = (notes: string[]): string => `【玩家刚刚插话（最高优先级：与此前的构思或默认做法冲突时，一律以这里为准）】
${notes.join('\n')}

结合已经查到的资料照办；玩家点名要核实的，先查原文。草稿里只改受这句话影响的地方（op "edit" 或 "draft"），不受影响的不要重写，改完再 hand。`;

// -- Keeping --------------------------------------------------------------------------------------

const JUDGEMENT = '{"drift_level":0,"reason":"","phase_cursor":1,"state_delta":"","facts_add":[],"local_patch":"","volume_completed":false}';
const FIELDS = [
  '- drift_level：0 顺轨或良性发散；1 局部绕道（本卷的核心人物与主轴仍然有效）；2 结构破局（原定冲突的前提已经不成立）。拿不准时取较小的一级，严禁神经质式地频繁判 2。',
  '- reason：一句话判定依据，60 字以内。',
  '- phase_cursor：最新正文实际处在大纲的第几个 Phase（从 1 起，只进不退）。',
  '- state_delta：这一幕之后的进度摘要，120 字以内：走到哪了、谁的态度变了、哪条时钟动了。',
  '- facts_add：这一幕新发生、今后不能被推翻的硬事实，0–3 条，每条 40 字以内；没有就给空数组。',
  '- local_patch：只在 drift_level 为 1 时填，240 字以内：当前及下一个 Phase 的承接路径与 NPC 反应怎样局部改写；其余情况给空字符串。大纲原文不会改，补丁只在之后的判定里生效。',
  '- volume_completed：只有三项同时成立才为 true——剧情已实际进入最后一个 Phase（或核心矛盾已在当前阶段提前彻底落定）；本卷的核心矛盾已有明确结果或实质转化；落地之后至少已有一幕情绪收束与余韵。否则为 false。',
].join('\n');
const NEXT = `下一幕《导演简报》的全文，${BRIEF}drift_level 为 2 时给一句克制的过渡提示即可。`;

export const KEEPER = '你是这一卷的场记：每次读最新的正文，对照大纲判定走向，并预写下一幕的《导演简报》。你不写正文，也不替玩家做决定。一次给过几幕，就一起看完，只给一份判定，以最后一幕为准。';
export const CONTRACT = `text 里先写一个 JSON 对象，再用标签包住下一幕的简报，别的都不要：
${JUDGEMENT}
<next_brief>
（简报全文）
</next_brief>
${FIELDS}
- next_brief：${NEXT}`;

/** The writer keeps its own scenes: when nobody else is there to do it, or when the player has it so. */
export const landingContract = (user: string): string => `这一卷由你兼做场记。每一幕写完，对照当前阶段的大纲判定走向，并给自己预写下一幕的《导演简报》，与正文一起交：rp_commit_turn 的 mods 里写
{"director":${JUDGEMENT.replace('}', ',"next_brief":"（简报全文）"}')}}
判定只写在这里，不进正文，也不写进 memory 与 state；不要替${user}做决定。
${FIELDS}
- next_brief：${NEXT}`;

/** How a brief is meant, said once to whoever writes the scenes. */
export const usage = (user: string): string => `后台有一位导演照看这一卷的走向，「这一幕要写」里会带一份《导演简报》。它是给你的提示，不是剧本：
- ${user}这一幕的行动永远在前。行动把事情带到别处，就跟着行动走，简报里对不上的部分放下。
- 标明只供理解、不能说破的内容，只拿来把人物的情绪与分寸演准，不写进正文、旁白与对白，也不写进 memory 与 state。
- 栏目名、阶段名与写法要求都不进正文。`;
/** In place of a brief while what comes next is being planned anew. */
export const BRIDGE = '【当前阶段与承接】局势已经被改写，后面的安排正在重排。这一幕只接住刚刚发生的事，把余波与在场的人写实，不急着引入新的事件。';

export const standingText = (plan: Plan, state: Standing): string => [
  block('## 当前进度', [
    `- 游标：${phaseName(plan, state.phase)}`, ...(state.turn > 0 ? [`- 判到第 ${state.turn} 幕${state.broke > 0 ? `；上一次重写后续在第 ${state.broke} 幕` : ''}`] : []), `- 进度摘要：${state.progress || '（本卷刚开始）'}`,
    ...(state.over > 0 ? ['- 上一次已判定本卷达成完结条件；这一次请确认落地之后的余韵是否已经走完。'] : []),
  ].join('\n')),
  block('## 迄今硬事实', state.facts.length ? bullets(state.facts) : '（暂无）'), patchText(state),
].filter(Boolean).join('\n\n');
export const patchText = (state: Standing): string => block('## 局部补丁（此前判为绕道时留下的改写；大纲原文未动，以补丁为准）', bullets(state.patches.map((item) => `[Phase ${item.phase} · 第 ${item.turn} 幕] ${item.text}`)));

// -- Putting it away ------------------------------------------------------------------------------

export const archiveTask = (no: number, title: string, people: string[]): string => `## 这次要做的：给刚刚落幕的第 ${no} 卷${title ? `《${title}》` : ''}归档
你是单卷群像导演的归档员：把这一卷沉淀成一份简短、可靠、下一卷拿来就能用的档案。只写正文里已经发生的事，不新编剧情、不替角色补心理；玩家的偏好与明确的要求永远优先。
text 里只写一个 JSON 对象，不要代码围栏，不要多余的话：
{"title":"本卷标题","summary":"","hooks":[]}
- summary：《已完结卷档案》，不超过 ${ARCHIVE_CHARS} 字：发生过的硬事实与人物关系的变化。
- hooks：2–3 条沉淀进跨卷钩子库的具体伏笔，每条 60 字以内（一笔未清的人情、一件转手的旧物、一条传开的风声、一个尚未深究的异常）。${people.length ? `\n本卷新出现的人：${people.join('、')}。` : ''}`;
