---
name: paradise-transpile
description: 把任意架构的酒馆角色卡（.png / .webp / .json / .charx，含纯文字卡、MVU、小白X、酒馆助手、原生变量、EJS 提示词模板、预设、Galgame 前端与自定义体系）真编译并全面进化为乐园书库的原生 Agent 卡包。玩家要转译、导入、更新、补编译、首编审读、差异复核或增强整张卡，或消息里出现「补编译 / 首编审读 / 差异复核 / 断点续审 / 已有产物」与 job:<id> 时使用。
---

# 角色卡真编译与首编进化

目标不是把酒馆角色卡搬进模拟器，而是完成从单次回复时代到原生 Agent 时代的全面进化：先完整守住原卡的玩法、页面、节奏与留白（**=**），再针对这张卡独有的魅力设计出玩家能亲手试出来、且在后续回合留下真实后果的专属增强（**+**）。

**首编进化是默认核心体验。** 哪怕玩家关闭边玩边扩展，首次编译发布的推荐版也要让新对话在第一次有意义的行动和重逢时体现出这张卡独有的深度。技术门禁清零并入库即成为可玩版（`playablePack`），零技术待办的卡（尤其是纯文字卡）同样继续完成审读、设计与验证，最终发布为推荐增强版（`recommendedPack`）。值得一次做好的机制在首编落进卡包，不留给游玩中的 `rp_evolve` 补交付。

## 一、接手作业、分清状态与按需读全来源

单张卡用 `rp_compile_card({ path })`；原卡与配套世界书、预设等一起编，按原始顺序传 `rp_compile_card({ inputs: [主卡路径, 配套路径, ...] })`，可带 `overlay`、`pack_id`。只编不装传 `install: false`，后台先取作业号传 `background: true`。

收到 `补编译 / 首编审读 / 差异复核 / 断点续审 / 已有产物` 加 `job:<id>`，或前置钩子注入的路由 JSON（含 `tool / arguments.job / intent / rootJobId / stage / handoffState`）时，先查原作业：

```
rp_compile_card({ job: "job:<id>" })
```

先核对回执末尾 JSON 里的三组独立信息，不混为一谈：
- **技术编译**：`state`（`running / ready / pending / failed / cancelled`）、`installed`、`pending`、`error`。`running` 继续跟进，玩家叫停传 `cancel: true`。
- **作业谱系与首编接力**：`rootJobId / parentJobId / successorJobId / attemptId / workshopRevision / stage / handoffState / waitReason` 与 `handoff`（`inputs / overlay / dir / review / cursor / pack`）。后续所有 CLI 审读与写回都指向 `handoff.review`（工坊可写台账），成品包内的 `review/ledger.json` 是只读历史快照；查当前工作区进度看 `workshopProgress`，查本版交付证据看 `reviewSnapshot`。`handoff.dir` 是本次产物目录，单独传给 `path` 只做安装。
- **双版本与发布判断**：`version` 是玩法版本，`reviewVersion` 是审读版本（只更新台账不破坏已有存档绑定）。服务端回执中 `installed === true` 且 `handoffState === "published"` 才表示推荐增强版已正式发布；CLI 的 `published` 仅代表工作区台账写回成功，可能与 `ready: false` 并存，不代表已入库。

用 `rp_status({})` 取编译器路径，在下列每行前加 `node "<编译器路径>"`，`<inputs...>` 按原始顺序逐个加引号；stdout 为结构化 JSON，stderr 为进度与诊断：

```
inspect <inputs...> [--offset N --limit N] [--full]
sources|list <inputs...> [--query text] [--offset N --limit N] [--full]
source|show <inputs...> --id sourceId [--offset N --limit N] [--ledger file]
show <inputs...> --entry id|uid|title
trace <inputs...> --id nodeId [--probe] [--overlay file] [--scenarios file] [--chain]
trace <packDir或traces.jsonl> --record N [--event N --count N]
review <inputs...> --ledger file [--update file] [--id nodeId] [--section name] [--verify] [--overlay file] [--offset N --limit N]
increment|evolve <definition-file> [--out dir]
compile <inputs...> --out dir [--overlay file] [--id packId] [--ledger file]
gate <pack>
```

**按需分页取材，保留完整覆盖。** 先看 `inspect` 的结构、警告与依赖节点，再用 `sources` 分页浏览或 `--query` 定位线索；读原文用 `source --id`（UTF-16 左闭右开区间，按 `next` 续读至 `null`）并带 `--ledger <handoff.review>` 直接登记实际读过的区间。`review` 支持 `--section`（`related / cases / annotations / coverage / links / context / questions / conflicts / staleCases`）与 `--offset / --limit` 分段取数，避免把大卡全量台账一次倒进上下文。大卡按开场和关键因果链组织顺序，逐段补全人物、作者备注、示例、各开场初态、关闭但可启用的世界书、变量协议、模板、预设顺序与位置、正则、脚本内部数据、页面按钮、素材和外部依赖。未读的区间保持未读，不批量标已读。

## 二、追清原卡行为与补齐技术待办（=）

从玩家能看到的变化倒推完整因果：用 `trace --id` 查进出边（`init / read / write / condition / display / call / event / effect / reference / override / order`）和 `unresolved`；已编译大卡可直接用 `trace <packDir或traces.jsonl> --record N [--event N --count N]` 按观察边 `occurrences` 与 `traceFile` 精准回查原始事件，无需重编原件。动态拼接或运行时读写用 `--probe` 隔离观察，必要时给 `--scenarios`（`Scenario[]` JSON，含 `name / opening / phase / input / world`）。

- **多架构按三元组隔离**：MVU、小白X、酒馆助手、原生变量、EJS、预设与自定义体系常在同一卡并存。所有变量按 **`system × scope × literalPath`** 独立寻址（`stores[system][scope]`），同名字段哪怕初值相同也不默认互通；查明真实数据流或声明显式映射（`fromSystem / fromScope / from → toSystem / toScope / to`）后再关联。
- **脚本按职责拆解，原件与补编分离**：浏览器层（DOM、观察器、媒体、布局、页面事件）留在页面层，数值、条件与确定性副作用拆进规则层，通过页面桥接同步状态与跨帧按钮。不按脚本标题丢弃功能，不用无效果的空壳函数假装兼容；保留原始基准与补编视图分离对照。

存在 `pending.json` 技术待办时，按 `source` 定位原文与赋值处，把等价实现写进工坊 `overlay`：

```json
{
  "spec": "paradise-overlay/v1",
  "symbols": { "当前章节": { "js": "getvar('进度.章节') ?? 1" } },
  "entries": { "42": { "text": "改写后的条目全文" } },
  "scripts": { "s3": { "code": "分离自检后的功能代码" } },
  "regexes": { "r7": { "find": "/修正后的表达式/g" } },
  "openings": { "o1": { "text": "改正后的开场" } },
  "state": { "initial": { "进度": { "章节": 1 } } },
  "mechanisms": [],
  "layout": { "marks": ["letter"], "parts": [{ "name": "backseat", "title": "后排的闲话", "where": "after" }] }
}
```

条目按编号、uid 或完整标题，开场按 `o1` 等编号，正则与脚本优先用清单编号。原样保留人设、世界观、各开场独立初态、业务字段、自由开局、原页面与演出。

| 待办类型 | 处理方式 |
| --- | --- |
| `external-symbol`、`missing-entry` | 查赋值与引用，用 `symbols` 的 `js / value / logic` 绑定；核对配套原件，确有缺件如实记录，不编造原文。 |
| `dynamic-template`、`syntax`、`reference-mismatch` | 把动态分支写成明确条件，按原意修语法，用同输入逐字对照原模板。 |
| `host-api`、`residue` | 把宿主调用与单回复变量协议接到原生读写、字段规则、动作或任务，保留条件、时序与更新尺度。 |
| `host-panel-entangled` | 拆开环境自检与真实规则，保留混在设置或状态转述里的业务逻辑。 |

仅对确有原生承接且属于纯宿主胶水的项在 `entries / sections / regexes / scripts` 填 `drop` 并写 `note` 依据（`host-recap / host-flicker / host-check / host-config / native-equivalent`）；拿不准就保留。

## 三、读懂作者意图并形成可证伪的判断

沿着人物的欲望、矛盾、知情边界与世界规律，区分两件事：哪些是作者刻意保留的留白、含糊或节奏，哪些是受限于 ST 单次回复而被迫挤成文字的妥协。同题材的两张卡可能乐趣完全相反（例如一张重在追查证词矛盾，一张重在让多重主观解释并存），绝不套用固定题材模板或关键词清单强塞数值系统。

用 `review <inputs...> --ledger <handoff.review> --update <更新文件.json>` 维护审读台账：
- `read: [{ id, hash, start, end }]` 或 `coverage` 仅登记实际读过的区间。
- `annotations` 每条用 `id / kind / text / sources` 区分四类依据：`fact`（原文明示）、`observation`（运行观察）、`inference`（意图推断）、`design`（新增设计）；按需附 `dependsOn / conflicts / cases / openings / scenes / original / preserve / enhancement / counterEvidence / unresolved / mechanisms`。其中 **`preserve`、`counterEvidence`、`unresolved` 均为字符串数组（`string[]`）**。
- 尚待核查的疑问与矛盾记入 `questions / conflicts`，解决后写入 `resolved`；来源或实现变更导致 `stale` / `staleCases` 时，仅复查受影响项并用原编号重交。

## 四、针对这张卡设计原生增强（+）

从玩家第一次有意义的行动及后续重逢倒推：撤去这项增强重放同一选择，玩家会少掉哪些真实选择、可核查信息、人物认知差异或长期后果？说清这层差别，再把触发条件、确定性计算、开放视角推演、原页面联动与冷启动发现入口串成闭环。

- **纯文字卡**同样能深度进化：利用人物认知（事实/听闻/推断/误信）、信息传播与交叉核对、条件性回忆、独立视角任务与真实文件交付撑起玩法，不必强造数值。
- **重机制卡**优先核对各开场初态、跨体系变量边界、原页面与自由行动同写权威状态，让脚本算清确定部分，把人物权衡交给独立视角任务。

### 在 `overlay.mechanisms` 中落盘机制

每项机制可直接内联或用 `{"file": "相对定义文件.json"}` 引用，给定稳定 `id`，按需配置下列字段（整卡与开启实验后的 `rp_evolve` 共用这套定义）：

- **状态与映射**：`initial` 写主树初值，`stores` 写多体系初值（`stores[system][scope]`）。`fields` 按 `{ path, type, system?, scope?, min?, max?, step?, values?, readonly?, nullable?, note? }` 声明约束（`path` 为字面路径段数组；注意 `step` 在运行器中是**单次最大变化步长**，避免误卡合法批量操作）。`mappings` 按字面路径段声明 `from / to` 及可选的 `fromSystem / fromScope / toSystem / toScope`，默认 `mode: "alias"` 共享权威值，`copy / move` 用于迁移。`migrate` 按序执行状态迁移操作。
- **动作、规则与代码**：`actions` 写 `id / title / description / parameters / result / requires / set`（参数与结果用 JSON Schema，可简写 `params`）。`rules` 的 `kind` 取 `derive / correct / trigger / constraint`，`phase` 默认 `commit`（可选 `open / prepare / commit / button`）。表达式可用 `before / prepared / state / params`；`functions` 保留原始 Unicode 函数名，合法标识符直接调用，其他名字用 `program("原名", ...)`；`scripts` 写 `id / code / phases / events / buttons`。
- **任务、排程、认知与视图**：`tasks` 写 `id / title / program / phases / perspective / parameters / result / note`；`schedules` 写 `key / due` 与可选 `action / event / params / when / perspective / deps / payload`；`beliefs` 按人物写 `character / kind / text / source / memId / supersedes`。`views` 写 `id / title / paths / actions / data / needs` 及 `html` 或同目录 `view.file`，页面监听 `pt:refresh` 读 `PT.current`，按钮用 `await PT.check(action, params, opId)` 与原卡自然语言共享同一套动作。
- **冷启动可发现性（关键）**：`bindings` 绑定资源与变量；`capabilities` 声明冷启动新对话如何发现并调用这些机制（按 `openings / scenes / triggers / conditions / objects / relations / effects / perspectives / invoke / destinations / sourceIds` 标注），确保没有编译上下文的新主笔也能从回合包或 `rp_search_lore({ capabilities })` 自然找到并用对。
- **真本事、版式与舞台**：按需在 `overlay` 中补正 `agent`（`exchange / web / image / files / code / delegate / clock / initiative`）、`layout`（`parts / marks / frame`）、`csp` 与自带舞台 `look`（`base / accent / accent2 / emblem / tagline / motif / why / hud / css`）。

## 五、用可推翻的预测验证并发布

先写能推翻自己判断的 `BehaviorCase`（放入台账 `cases` 或机制 `cases`）：写明 `id / sources / prediction / opening / before / action / params / phase / event / perspective / expected / changed / unchanged`。用 `variant` 测“换一个关键选择后的差异”；机制内未填 `variant` 的用例在整卡验证时自动与“撤去该机制”对照。

- 单个定义先用 `increment <definition-file>` 检查语法与编译错误；用 `review ... --ledger <handoff.review> --verify --overlay <overlay>` 或整卡 `compile` 实跑用例。
- 区分声明与引擎实证：只有带 `origin: "engine"`、对应有效 `runId`、来源 hash 未失效且含具体观测与可检验预测的运行才会计入 `engineVerified`。空对象预测、缺观测或自报结果不会算作通过。
- 对照四段基准（`rawOriginal → overlaid → slicedOrNative → installed`），分别审视 `equal / different / source_error / target_error / both_error / uncovered` 以及 `review/reference.json`、`probes.json`、`evidence.json`；发现问题先修理解或实现再重验。

整卡编译后，将 CLI `compile` 回执中的 **`pack` 路径**（不是外层工作目录）传给 `gate <pack>` 确认零待补零问题；再沿同根作业调用：

```
rp_compile_card({ job: "job:<根作业编号>", resume: true, overlay: "<工坊 overlay 路径>" })
```

核对回执中 `installed === true`、`handoffState === "published"`、`playablePack` 与 `recommendedPack` 的版本引用一致。

向玩家简明汇报：入库编号、玩法版本与审读版本、开场、保留了哪些原体验与取消项依据、新增了哪些可从何处尝试的玩法（**不提前剧透隐藏底牌**）；明确分清哪些已实测、哪些仅隔离试算、哪些待查。中断接力时留下 `job:<id>` 与审读游标。另有酒馆 `.jsonl` 旧档时，卡入库后按 paradise-keep 用 `rp_bring` 迁入。
