---
name: paradise-transpile
description: 把任意架构的酒馆角色卡（.png / .webp / .json / .charx，含纯文字卡、MVU、小白X、酒馆助手、原生变量、EJS 提示词模板、预设、Galgame 前端与自定义体系）真编译并全面进化为乐园书库的原生 Agent 卡包。玩家要转译、导入、更新、补编译、首编审读、差异复核或增强整张卡，或消息里出现「补编译 / 首编审读 / 差异复核 / 断点续审 / 已有产物」与 job:<id> 时使用。
---

# 角色卡真编译与首编进化

目标不是把 SillyTavern 角色卡硬塞进兼容壳，而是完成从“单次回复 + 前端外挂拼凑”到“乐园书库原生 Agent 作品”的实质进化：彻底清理在乐园书库里跑不通或自相矛盾的旧 ST 壳子与臃肿变量咒语，完整守住原卡的核心设定、人物美术、开场与作者留白，再交付玩家从第 1 幕起就能**亲手点出来、肉眼看出来、并在后续回合吃到真实后果**的原生玩法与精致界面。

**首编进化是默认核心体验。** 装订台拖入原卡后本地自动跑出的纯技术拆包产物（`playablePack`）仅用于摸底、查源与兜底试玩，绝不等于已完成进化。零技术待办的卡（含纯文字卡）同样必须走完摸底、提交《整卡进化计划》、按计划全量实现与实态验收，再发布为推荐增强版（`recommendedPack`）。

---

## 零、铁律与反偷懒红线（触犯任一条即判任务失败 / 0 分）

1. **严禁先斩后奏（计划审批硬闸门）**：完成原卡摸底后，**必须先向玩家宣布并提交《整卡进化计划》，停下等待玩家明确敲定**，再开始改写 `overlay` 与编译发布。除非玩家已在前文明确批准该计划，否则严禁跳过计划确认直接发布推荐版。
2. **严禁带病搬运旧 ST 壳子**：任何在乐园书库环境下无法运行、依赖旧酒馆私有 `/api/` 或不存在的管理接口（如 `installExtension / setPreset / rotateChatMessages`）、残留宿主安装弹窗、或会在运行时不断报错/冲突的旧 ST 正则、脚本、压缩前端壳子，**必须退役（`drop`）、剥离或原生重写**，严禁原封不动迁进成品包。
3. **严禁假进化与双轨协议打架**：加两三个没人调的 `rp_check` 动作或凑数字段，却把旧世界书里教主笔手写 `<UpdateVariable>` / `<JSONPatch>` / `_.set()` / 伪单上下文暗房的臃肿指令原样留着（导致主笔继续按旧规矩绕开原生机制），属于彻底失职。原生机制接管后，必须用 `drop: "native-equivalent"` 或 `mode: "native-rewrite"`（必填 `note`）彻底清理旧协议，确保规则与提示词只有**唯一真相源**。
4. **严禁丢弃人物美术与交付简陋表单**：重塑前端界面时，背景图可按需简化或由舞台装帧承担，但**原卡所有人物美术、立绘、表情差分与 CG 资源严禁丢弃**，必须通过 `needs` / `assets` / `PT.current` 完整接入原生界面。原生 `views/*.html` 必须具备与题材匹配的高完成度视觉排版与交互体验，**严禁交付简陋粗糙的裸 `<input>` 测试表单**。
5. **严禁中途缩水与“CLI 绿灯即完工”**：玩家敲定《整卡进化计划》后，必须按清单逐项全量落地，不得悄悄删减难点模块；通过 `gate` 绝不代表可流畅游玩，必须再过 **`audit <pack>` 实态体检**，核查第一幕真实回合包、前端零破壳子、零双轨冲突、美术与视图完整度，且不得对未实测部分夸口。

---

## 一、阶段一：接手摸底并提交《整卡进化计划》（未敲定前不得发布）

### 1.1 接手作业与核对现状

单张卡摸底或首编用 `rp_compile_card({ path })`；原卡与配套世界书、预设等按原始顺序传 `rp_compile_card({ inputs: [主卡路径, 配套路径, ...] })`。

收到 `补编译 / 首编审读 / 差异复核 / 断点续审 / 已有产物` 加 `job:<id>`，或前置钩子注入的路由 JSON 时，先查原作业：

```
rp_compile_card({ job: "job:<id>" })
```

核对回执末尾 JSON 的三组独立状态：
- **技术拆包**：`state`（`running / ready / pending / failed / cancelled`）、`installed`、`pending`、`error`。装订台已经自动跑完的技术拆包产物与工坊目录（`handoff.dir`、`handoff.review`、`handoff.overlay`）正是摸底的起点。
- **作业谱系**：`rootJobId / parentJobId / successorJobId / attemptId / workshopRevision / stage / handoffState / waitReason` 与 `handoff`（`inputs / overlay / dir / review / cursor / pack`）。后续 CLI 审读写入 `handoff.review`（可写台账），成品包内的 `review/ledger.json` 为只读快照。
- **双版本**：`version` 是玩法版本，`reviewVersion` 是审读版本。服务端回执中 `installed === true` 且 `handoffState === "published"` 才表示推荐增强版已正式入库。

### 1.2 全量摸底（先看清原卡底细与所有暗雷）

用 `rp_status({})` 取编译器路径，在下列每行前加 `node "<编译器路径>"`，`<inputs...>` 按原始顺序逐个加引号：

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
audit <pack> [--full]
```

**摸底必须做到以下四件事：**
1. **读懂整卡结构与意图**：用 `inspect`、`sources`、`source --id --ledger <handoff.review>` 分页读全人设、作者备注、各开场初态、常驻及关闭但可启用的世界书、变量协议、模板、预设、正则、脚本与素材。未读区间保持未读，不批量标已读。
2. **先体检技术拆包底本**：如果已有装订台生成的 `handoff.dir`（或临时纯技术拆包产物），立即执行 `audit <handoff.dir>`，直接摸出：
   - 第一幕实际发给主笔的总字数、最大条目 Top 8、以及残留的旧协议指令；
   - 已启用正则/脚本里的旧酒馆私有端点、不可用管理 API、残留安装弹窗与超大黑盒压缩包（例如 Zstd / Base64 内嵌前端壳子）；
   - 原卡全部图片/人物立绘/媒体与数据包分布。
3. **拆开黑盒前端看清真相**：遇到 Zstd / gzip / Base64 压缩在正则或扩展里的前端代码，**必须解压检查**内部是否包含会报错的旧 ST 写回逻辑、无法运行的宿主接口、以及哪些是必须 100% 保留的人物立绘/UI 美术资源。
4. **分清“要守的魂”与“要拆的屎山”**：沿着人物欲望、冲突、知情边界与世界规律，辨别哪些是作者刻意保留的留白与节奏，哪些只是当年受限于 ST 单回复而被迫凑出来的笨重变量指令、伪暗房与脆弱正则壳。

### 1.3 向玩家正式宣布并提交《整卡进化计划》（强制停顿点）

摸底完成后，**停在改动之前**，向玩家提交一份具体、直白、可逐项验收的**《整卡进化计划》**，必须写清以下四张明牌清单（禁止空洞口号与模糊措辞）：

1. **旧 ST 壳子与臃肿协议清理清单**
   - 逐项点名哪些在乐园书库跑不通、会报错、或纯属旧宿主胶水的正则/脚本/条目将被 `drop`，哪些含旧协议的世界书条目将通过 `mode: "native-rewrite"` 重写为精简原生规则，哪些单回复伪暗房将拆成独立视角 `rp_task` / `rp_seal`。
   - 写清预计削减的冗余上下文体量，确保主笔只面对一套清晰、不打架的规则。
2. **人物美术保留与原生界面改造方案**
   - 明确列出原卡中发现的全部人物美术/立绘/差分/CG 资产（位置与数量），说明如何 **100% 保留并接入新界面**；说明背景图如何处理（保留、简化或换用舞台装帧）。
   - 具体说明要建造哪些原生 `views` 面板、视觉风格定位（贴合题材的配色/版式/信息层次，绝非简陋表单）、玩家能亲手操作的按钮与绑定的 `rp_check` 动作。
3. **真正影响游玩体验的核心原生进化清单**
   - 每一项都必须回答三个问题：① **玩家从第 1 幕起怎么亲手感知到它**（界面可见 / 按钮可点 / 选择直接触发不同分支与反馈）；② **它比原酒馆卡强在哪里**（真确定性计算、自动状态机/排程、真视角隔离暗房、跨回合真实后果，而非拿放大镜找的细微改动）；③ **撤掉它玩家会少掉什么**。
   - 纯文字卡同样聚焦可感知深度：人物认知差异（事实/听闻/推断/误信）、信息传播与交叉核对、条件回忆、独立视角暗房与真实文件交付，不强造无意义数值。
4. **原味保留边界与待玩家拍板的取舍**
   - 明确列出原封不动守住的人设、世界观、开场初态、叙事节奏与作者留白；若有多种改造方向或取舍（例如某些旧 HUD 是彻底重做还是双模式并存），直接请玩家拍板。

**提交《整卡进化计划》后立即结束本轮等待玩家回复。只有收到玩家明确敲定（或调整确认）后，才进入阶段二。**

---

## 二、阶段二：按敲定计划零缩水实施

玩家敲定计划后，严格逐条落实计划里的每一项，不得私自降级、跳过难点或遗漏约定项。

### 2.1 技术根基与 `overlay` 写法

- **多架构三元组隔离**：MVU、小白X、酒馆助手、原生变量、EJS、预设常同卡并存。所有变量按 **`system × scope × literalPath`** 独立寻址（`stores[system][scope]`），同名字段不默认互通；查明真实数据流或声明显式映射（`fromSystem / fromScope / from → toSystem / toScope / to`）后再关联。
- **脚本与正则按职责净化**：浏览器表现层（安全且在乐园书库可正常工作的表现代码）留页面层，数值、条件与确定性副作用拆进规则层；**无法运行或纯属旧 ST 兼容垃圾的壳子直接 `drop` 或用原生 `views` 彻底替换**，绝不用空壳函数伪装兼容。
- **彻底清理双轨协议（善用 `mode: "native-rewrite"`）**：
  - 整条属于旧宿主协议且已由原生机制完整替代的条目/脚本/正则，填 `drop` 并写清 `note`（`host-recap / host-flicker / host-check / host-config / native-equivalent`）。
  - 既含核心世界观/判定口径、又混着旧 EJS 变量更新指令的条目，在 `overlay.entries[id]` 中使用 **`mode: "native-rewrite"` + `text`（或 `file`）+ 必填 `note`** 直接改写成干净的原生说明与 `rp_check` 调用指引——这样会记录进审计台账并跳过与旧 ST 废弃文本的逐字对比，同时仍严格检验模板求值与零旧协议残留。

工坊 `overlay.json` 结构示例：

```json
{
  "spec": "paradise-overlay/v1",
  "symbols": { "当前章节": { "js": "getvar('进度.章节') ?? 1" } },
  "entries": {
    "42": { "text": "保留设定并改为引导主笔调用 rp_check 结算的原生文本", "mode": "native-rewrite", "note": "原条目混有 MVU JSONPatch 模板，现由原生动作与自动规则接管" },
    "99": { "drop": "native-equivalent", "note": "纯单回复变量更新指令，已由原生机制替代" }
  },
  "scripts": { "s3": { "drop": "host-check", "note": "仅用于旧酒馆扩展自检与冲突弹窗，乐园书库不可用" } },
  "regexes": { "r7": { "drop": "native-equivalent", "note": "旧 ST 压缩壳子，已由保留人物立绘的原生视图替代" } },
  "openings": { "o1": { "text": "改正后的开场" } },
  "state": { "initial": { "进度": { "章节": 1 } } },
  "mechanisms": [],
  "layout": { "marks": ["letter"], "parts": [{ "name": "backseat", "title": "后排的闲话", "where": "after" }] }
}
```

待办项处理速查：

| 待办类型 | 处理方式 |
| --- | --- |
| `external-symbol`、`missing-entry` | 查赋值与引用，用 `symbols` 的 `js / value / logic` 绑定；确有缺件如实记录，不编造原文。 |
| `dynamic-template`、`syntax`、`reference-mismatch` | 原意保留的模板按同输入逐字对齐；确属旧宿主变量协议改写为原生规则的，用 `mode: "native-rewrite"` + `note`。 |
| `host-api`、`residue` | 改接到原生读写、字段规则、动作或任务；不可用的旧宿主管理逻辑直接剥离。 |
| `host-panel-entangled` | 拆开环境自检与真实规则，去掉旧宿主弹窗，保留有效业务逻辑。 |

### 2.2 在 `overlay.mechanisms` 中落盘实质性原生增强

每项机制可内联或用 `{"file": "相对定义文件.json"}` 引用，给定稳定 `id`：

- **状态与映射**：`initial` 写主树初值，`stores` 写多体系初值（`stores[system][scope]`）。`fields` 声明 `{ path, type, system?, scope?, min?, max?, step?, values?, readonly?, nullable?, note? }`（注意 `step` 为单次最大步长，勿误卡合法批量操作）。`mappings` 声明字面路径段映射（`alias / copy / move`）；`migrate` 写状态迁移步骤。
- **动作、规则与代码**：`actions` 写 `id / title / description / parameters / result / requires / set`；`rules` 的 `kind` 取 `derive / correct / trigger / constraint`，`phase` 默认 `commit`（可选 `open / prepare / commit / button`）。`functions` 保留原始 Unicode 函数名（非标识符用 `program("原名", ...)`）；`scripts` 写 `id / code / phases / events / buttons`。
- **任务、排程与认知**：`tasks` 写 `id / title / program / phases / perspective / parameters / result / note`（把原卡单回复伪暗房进化为真视角隔离推演）；`schedules` 写 `key / due` 与可选 `action / event / params / when / perspective / deps / payload`；`beliefs` 按人物写 `character / kind / text / source / memId / supersedes`。
- **精致原生视图（`views`）与人物美术保护**：
  - `views` 写 `id / title / paths / actions / data / needs` 及 `html` 或同目录 `file`；
  - 视图通过监听 `pt:refresh` 读 `PT.current`（包含当前状态、资源包 `PT.current.resources` 等），按钮调 `await PT.check(action, params, opId)` 与主笔自然语言共享同一套权威动作；
  - **人物美术保留铁律**：凡原卡自带人物立绘、差分、头像、CG（位于扩展数据包 `bundles`、内嵌 `assets` 或稳定资源映射表），新视图必须通过 `needs` 或 `assets` 完整接通并优雅呈现；背景可化繁为简，**人物美术一张不丢**；
  - **视觉完成度铁律**：视图必须有清晰的布局层次、题材匹配的字体/色板/卡片/动效与明确的状态反馈，禁止裸 HTML 表单或简陋 debug 页面。
- **冷启动可发现性（关键）**：`bindings` 绑定资源与变量；`capabilities` 明确标注 `openings / scenes / triggers / conditions / objects / relations / effects / perspectives / invoke / destinations / sourceIds`，确保全新主笔开局不用猜就能自然调对每一项原生能力。
- **真本事、版式与舞台**：按需在 `overlay` 中补正 `agent`、`layout`、`csp` 与自带舞台 `look`（`base / accent / accent2 / emblem / tagline / motif / why / hud / css`）。

### 2.3 维护审读台账与可推翻对照用例

用 `review <inputs...> --ledger <handoff.review> --update <更新文件.json>` 维护台账：
- `annotations` 区分 `fact / observation / inference / design`，其中 `preserve`、`counterEvidence`、`unresolved` 均为 `string[]`。
- 为每项核心机制编写能推翻自己判断的 `BehaviorCase`（含 `id / sources / prediction / opening / before / action / params / phase / event / perspective / expected / changed / unchanged` 与 `variant`），用 `increment` 与 `compile` 实跑并核对 `engineVerified`（带 `origin: "engine"` 与有效观测）。

---

## 三、阶段三：三关实态验收与对照计划交付

发布前必须连续通过以下**三关**，任一关不过都先修完再重跑，绝不带着问题发布：

1. **第一关 · 完整性门禁**：整卡编译后，将 CLI `compile` 回执中的 **`pack` 目录**（不是外层目录）传给 `gate <pack>`，确认零待补、零完整性问题。
2. **第二关 · 实态体检（必须执行）**：对同一个 **`pack` 目录**运行 `audit <pack>`，逐项核查输出 JSON：
   - `shells.errors === 0`，且每一条 `shells.findings`（含 `absent-host-api / opaque-bundle / host-banner-residue`）都已确认清零或有明确已核查说明；
   - `firstTurn.dualTrackConflicts.length === 0`（确认主笔第 1 幕实际收到的提示词里，没有任何旧协议指令与原生机制打架）；
   - 检查 `firstTurn.openings` 的 `totalChars` 与 `largestEntries`，确认无遗漏清理的臃肿旧规则占满上下文；
   - 检查 `art` 与 `views`：原卡人物美术资源零丢失，所有原生视图无空壳、无断链动作/数据包、无简陋表单警告。
3. **第三关 · 同根发布**：沿同根作业调用：

```
rp_compile_card({ job: "job:<根作业编号>", resume: true, overlay: "<工坊 overlay 路径>" })
```

核对回执中 `installed === true`、`handoffState === "published"`、`playablePack` 与 `recommendedPack` 的版本引用一致。

### 交付汇报格式（对照计划逐项交卷）

向玩家汇报时必须包含：
1. 入库编号、玩法版本与审读版本、可用开场；
2. **《整卡进化计划》逐项验收对照表**：对照玩家当初敲定的每一条，列明落地方式与验证层级（`引擎已实测` / `仅隔离试算` / `待玩家在面板实看`），**不提前剧透隐藏底牌**，**不吹嘘未验证效果**；
3. `audit` 实态体检结论摘要（旧壳子清零情况、首回合字符体量、人物美术保留核对、零双轨冲突确认）。

另有酒馆 `.jsonl` 旧档或已有故事需要换到新版时，卡入库后按 paradise-keep 用 `rp_bring` 迁入或用 `rp_rebind` 安全备份并换版。
