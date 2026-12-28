# 首编与游玩入口的变量和触发差量

2026-12-29 · 1.2.0 安装件。本文供正文作者核对数据绑定。未写入任何 Skill、钩子文案、规则或导演稿。字段展开见[接口契约](AGENT_EVOLUTION_CONTRACTS.md)，体验证据见[独立试玩](FIRST_COMPILE_BLIND_EVAL.md)。可选字段缺失表示本次没有提供该证据。

## 一、入口与领取

| 接收位置 | 触发及绑定来源 | 交付物和状态变化 |
| --- | --- | --- |
| 宿主前置钩子 | [compileOf](../src/shared/phrases.ts) 识别目标与意图。路径兼容旧 repair。五种作业意图为 repair、review、diff、resume、install，目标为 `job:<id>` | [compileRoute](../src/hooks/_shared.ts) 的 JSON 位于 `injectSteps[0].systemMessage.systemMessage`，含 `tool=rp_compile_card`、`arguments.job`、`skill=paradise-transpile`、`intent`。命中时另取 `rootJobId / attemptId / workshopRevision / stage / handoffState / successorJobId? / state / pending / installed`，无记录见 `found:false`，异常见 `error` |
| 领取和投递 | 事件的 `lastUserInput / invocationNum / conversationId / rootConversationId / modelName`。仅根对话或未带根编号的当前对话可写领取。待领节点需无后继、非运行中且阶段适配或处于等待主笔状态 | 领取对持久记录做条件更新，写 `assignee.kind / conversation / model / claimedAt`。信使投递、钩子领取、审读、材料回交、验证与发布各有独立状态。缺宿主、未选接手方、暂停或取消时保留 `waitReason / handoff.cursor` 和后继引用 |
| 面板与信使 | `pack.compile` 的 `uploads / upload / path / inputs / handoff / overlay / install / opId / to / model`，作业操作另取 `id / attemptId / workshopRevision / stage / opId` | 回执 `job` 进入 `job({id})`。接力、暂停、继续分别取 `job.handoff / job.pause / job.resume`。跨页重开取 `sync.library.compileJobs` 及 `PackDetail.jobId`。新对话选择与本局主笔身份分开记录 |
| 慢回执与重投 | 送前记录 `sentAt`，钩子写 `heardAt`。普通投递沿用同一会话和口令时另核对进程内的成功完成时间 | 在任一 2,500 ms 窗口内命中不重复投递。成功完成时间不覆盖送前时间，`missed` 沿用原比较。编译接力另按作业身份判重 |

## 二、paradise-transpile

| 节点 | 输入与读写位置 | 返回值及证据约束 |
| --- | --- | --- |
| 普通导入 | `rp_compile_card` 接收有序 `path / inputs`、`pack_id / install / op_id / background`，查询用 `job`，接续用 `resume / overlay`，取消用 `cancel` | 说明文本末行 JSON。技术 `state / installed / error` 独立于 `stage / handoffState`。技术待补和零待补分别有修复、审读入口。仅安装成品、仅查询、显式取消不构成新的主笔设计请求 |
| 同根接续 | `rootJobId / parentJobId / successorJobId / attemptId` 及 `inputFingerprint / workshopRevision / workshopDir`。独立 CLI 可缺少服务编号 | `handoff.inputs / overlay / dir / review / cursor / pack`。可写位置为工坊的 overlay 与台账。成品的 `review/ledger.json` 是历史快照，`workshopProgress` 是当下进度 |
| 台账与发布 | CLI 的 `published` 指工作区台账写回，`ready / gate / pending` 指技术结果。另查 `reviewSnapshot.evidence.technical` | `published=true` 可与 `ready=false` 同时出现。增强发布取服务端 `handoffState`，安装和选版取 `installed / playablePack / recommendedPack` |
| 按需取材 | CLI `inspect / sources / source / trace / review` 的 `id / offset / limit / next`。原文带 `--ledger` 登记区间。关联材料、分区、轨迹记录各有定位 | 原始顺序、启用状态、内容 hash、已取区间、缺件和未解析关系。观察边的重复次数与 `traceFile / record / event / count` 一起解释。分页不代表未返回部分不存在 |
| 解释与设计 | `ReviewAnnotation.kind` 取 fact、observation、inference、design。关联 `sources / dependsOn / conflicts / openings / scenes / original / enhancement / mechanisms / cases` | `preserve / counterEvidence / unresolved` 均为字符串数组。来源或依赖失效保留 `stale` 和待复查项。取过原文、形成判断、完成实现、引擎验证和主观反馈分别计数 |
| 整卡交付 | 定义的 `initial / fields / mappings / actions / rules / functions / programs / tasks / schedules / beliefs / views / bindings` 与实现资源。原件、补编声明、页面脚本、原生程序分别定位。变量取 `system × scope × literalPath`，共享以显式映射为据 | CLI `compile` 的 `pack` 为成品路径，`handoff.pack` 为版本引用，`ledger` 为工作台账。校验读 `ready / pending / gate`。服务回执另查 `installed / playablePack / recommendedPack`。增强结论依该版本证据和发布状态，单独出现推荐指针不能证明增强已完成 |
| 行为对照 | `BehaviorRun` 按 `caseId / inputFingerprint / pack / sourceHashes / opening / before / perspective / steps / seed / now / environment` 复核，按 rawOriginal、overlaid、slicedOrNative、installed 区分环境 | `runs / comparisons / result.origin / runId` 分离预测与实跑。变更选择、撤除及主观体验单列。`reviewSnapshot.evidence.technical / engineVerified / subjective` 分层，安装沙箱与实际书架分别核对。双方同拒仍可能触发汇总差异，保留分段状态、错误和运行编号 |

## 三、paradise-play

| 时机 | 可绑定输入 | 结果、重取与失效 |
| --- | --- | --- |
| 新开局 | `rp_new_story.pack_id / version? / opening? / player? / persona? / title?`。面板用 `story.create.packId / version / openingId / user / who / persona / title` | 取实际 `id / panel / packId / version / openingId`。显式选择保留，默认值按书架。此工具无随机种子字段。旧档换版另走 `story.rebind`，取 `backup / migration.conflicts / migration.resume` |
| 冷启动与接力 | `rp_resume.ticket` 或 `rp_begin_turn.turn_token / action / event / ctx / full / world_time`。续页取 `rp_more.page`。回合包能力段含 `effective / opening / perspective / liveEvolution / entries / lookup` | `effective.packId / basePackVersion / reviewVersion / revisions / draft / stamp / viewStamp` 区别基础版本、修订、视图和审读。更正、换版、分支和偏好改变均可能要求重取。首次或新对话没有旧 ctx |
| 自由行动改变意图 | `rp_search_lore` 外层 `story / head / task / perspective / turn_token`，可选 `capabilities` 内层 `turnToken / stamp / opening / scene / trigger / object / relation / effect / kinds / ids / query / sourceIds / range / offset / limit` | 有 capabilities 时取 JSON 的 `entries / sources / next`，普通查询取设定文本。内外层同名冲突会拒绝。条目 `invoke / parameters / effects / destinations` 说明调用与后果，来源编号可能为空。候选为空不限制自由行动 |
| 判定与提交 | `rp_check.turn_token / op_id / action / params`，脚本时点取 `before / prepared / state / params`。页面 `press`、动态视图 `PT.check`、任务和排程有各自操作身份 | 相同操作身份重用回执。拒绝也可能正常返回文本，提交正文成功不证明每项判定成立。有效变化、拒因、知情范围和待办分别核对。`rp_commit_turn` 的 `world_time / prose / parts / state / memory / scene / files / mods` 关联同一草稿。补时标导致依据变化时保留原稿和差异 |
| 页面与变量 | `page.boot / page.refresh` 的 `baseline / state / store / stores / globals / dynamicViews`。模板、宏、斜线命令按体系和字面路径寻址。脚本帧与消息帧分别确认事件来源 | `page.state / page.keep` 支持 `changes / opId / turnToken`，缺 after 表示删除，null 是值。冲突取 `changed / rev / conflicts / refresh`。按钮标签、DOM 回显与权威回写分开取证。刷新看 `pt:refresh` 及服务状态 |
| 跨帧按钮 | `getButtonEvent(name, targetScriptId?)` 依次取显式目标、调用脚本、启用脚本唯一归属。消息帧暂存的 `_名称` 在发出时按按钮表、`nativeButtons` 与实时监听重查。`CardPage / PageHandle / PageHost` 均支持 `press(name, scriptId?)` | 无归属的事件保留自定义派发。纯页内监听不投递。多目标未指定编号时报告歧义，页面返回已处理以阻止舞台再次直投。页面布尔回执与服务落账分别核对 |
| 原生按钮与后台重放 | `AppApi.press.in` 取 `story / button / scriptId? / baseline? / opId? / turnToken?`。操作记录、任务回交、`PhaseInput.scriptId?` 和 `SandboxEvent.scriptId?` 沿用本次目标 | 沙箱按目标先过滤同名监听，再处理一次性监听。直接无编号的旧服务请求保留广播。结果取服务 `text`、刷新后的状态及视图。同操作号重传复用原回执，改选目标另计一次操作。详见[按钮契约](AGENT_EVOLUTION_CONTRACTS.md#原卡按钮的跨帧派发与重放) |
| 实验能力 | 书库、故事、回合包的 `liveEvolution.{global,story,effective,source}`。单档取 inherit、on、off。旧设置缺失默认为关 | 关闭时无新实验设计、试算和挂入，已有机制、任务和首编仍可用。开启时才有新 `rp_evolve` 设计输入。试算、挂入、同幕调用及后台回交分别核对 `op_id / parent_revision / dry_run / revisionId / effective.draft / errors / resume` 与分支。切换后旧回执仍可取 |

## 四、整理、人物和导演

| 入口 | 依据 | 结果或修正 |
| --- | --- | --- |
| paradise-keep、旧档接续 | `rp_digest.story / way / part / marks / memory`，`rp_recall.story / head / task / perspective / query`，原文与记忆编号、祖先链、知情对象 | 召回默认给文本与引用，详细比较取 `inspect / memory.probe`。公开与秘密合并保留各自来源。更正或撤销涉及派生记忆、索引、已发任务和当前分支 |
| 后台领取和纠错 | `rp_task` 外层取 `story / id`。创建时以 `turn_token / head / task / revision_id / phase / perspective / prompts / schema / deps` 约束，领取与交回取 `op / progress / file / answer / files`。通讯另用 `aideOf` 的 `mod / story / serial` | `op=status` 的 `storyId / baseTurn / targetBranch / revisionId / resultSchema / progress / status`。校验失败可取 `result / error / progress.checkpoint`，修正后沿用原任务。按 `invocation.program / callSite / instance / answers` 区分连续调用 |
| 人物与导演 | 任务材料按 `phase / perspective / due / snapshotId / effective` 和 `deps` 定位。角色认知取 `character / kind / text / source / learnedAt / via / memId / supersedes` | 到期视角沿用至领取、查设定、召回和回交。事实、听闻、推断和误信分列。迟到的 retained、被替代及可采纳结果分别处理 |
| 考据 | `rp_save_research.kind / key / version / summary / sources / checked_at / conflicts`，本局另有 `story / born_turn` | public、adaptation、session 分层。实际核实时间与写入时间分离，缺失来源或核实时间不能证明完成核实 |
| 用量 | `usage[].category` 取 first_compile、normal_turn、live_evolution、external_memory。归属取 `requestId / rootJobId / attemptId / storyId / turn / revisionId / opId` | `local / reusable / merged / ms / bytes / estimatedTokens` 与服务返回的 `inputTokens / outputTokens / totalTokens / cost / currency` 分列。未提供的账单保持未知，实际零值保留。服务配置只显示可公开项 |

正文作者可优先复核四处绑定。旧游玩入口中即时创造的触发条件与实际开关存在差距。普通导入的零待补交接、按需能力查询、判定被拒后的正文与状态一致性也需要独立说明。以上只记录输入、触发条件与可观测结果，未向任何运行时拼接层追加指令。
