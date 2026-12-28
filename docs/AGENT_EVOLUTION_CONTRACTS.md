# Agent 卡演化接口契约

本文记录数据、调用边界、变量来源和结果去向。共享字段以 [evolution.ts](../src/shared/evolution.ts)、[pack.ts](../src/shared/pack.ts) 和 [api.ts](../src/shared/api.ts) 为准。CLI 和 MCP 表列出编译器与服务端的对接约定。发布时可用的命令和工具分别由 CLI 帮助、MCP `tools/list` 确认。实际验证层级见交付验收报告。本文不包含 Skill、规则或提示词正文。

## 数据归属与版本

| 归属 | 内容 | 标识和可见范围 |
| --- | --- | --- |
| 基础卡包 | 原件位置、依赖、机制、代码、界面、能力索引 | `packId + version`，同版共享，加载后保持只读 |
| 审读工作区 | 原始有序输入、overlay、覆盖区间、分歧、预测与接续位置 | `CompileHandoff.inputs / overlay / dir / review / cursor / pack`。按 `rootJobId` 隔离 `workshopDir`，`dir` 只指本次产物 |
| 作业与发布 | 历次交接、工坊修订、可玩版、推荐版、证据快照 | `CompileLineage` 绑定作业链，`ReviewSnapshot` 绑定当次输入、成品和证据 |
| 故事库 | 机制修订、草稿、操作回执、任务、状态、认知、排程、记忆缓存 | `storyId` 与祖先链，候选修订在草稿引用后可在本幕使用 |
| 书库 | 公开资料、卡内改编、本局考据、服务用量 | 资料按卡、版本、来源种类及故事分隔。实际发生的外部账单独立于剧情回退 |

`paradise-pack/v2` 的原有文件与字段保留。下表各项对旧包均可缺省。新写入的资源随原有完整性清单校验。没有审读证据时，覆盖和验证状态保持未知。

| PACK_FILES | 相对路径 | 载荷 |
| --- | --- | --- |
| sources | `review/sources.json` | `SourceRef[]` |
| dependencies | `review/dependencies.json` | `DependencyGraph` |
| traces | `review/traces.jsonl` | 选填，按执行顺序排列的 `TraceRecord`，可逐段读取 |
| probes / evidence / reference | `review/probes.json`、`review/evidence.json`、`review/reference.json` | 探针覆盖、结构证据和原始对照。旧版内联轨迹仍可读取 |
| review | `review/ledger.json` | `ReviewLedger` |
| mechanisms | `rules/mechanisms.json` | `CardMechanism[]` |
| functions | `rules/functions.json` | `FunctionManifest[]` |
| templateContext | `rules/template-context.json` | `{ symbols?: Record<string, SymbolBinding>; shared?: string[]; locals?: Record<string, string[]> }` |
| views | `ui/views.json` | `ViewManifest[]` |

`PackManifest.capabilityIndex` 提供机制、动作、函数、任务、视图编号、绑定名和按情境发现的条目。函数的 `name` 保留原始 Unicode 字符串，`file` 是包内独立资源路径，`sha` 可校验文件。调用以原名查表，即使不同名称经文件名清理后相同，也各有映射。旧包没有映射表时才用原有文件名索引。

### 玩法版本、审读快照与完整性

[gate.ts](../src/shared/gate.ts) 的 `packVersions(manifest, files)` 使用 `IntegrityFile.files` 的文件名和 SHA-256 十六进制摘要。按名称排序，清单对象按键排序，数组保序。三个标识分别承担以下职责。

| 字段 | 内容与生成时机 |
| --- | --- |
| `PackManifest.version` | 版本前缀和玩法摘要。纳入玩法清单、能力绑定、可查原件 `review/sources.json`、运行资源及其他未单独分类的新增文件。排除版本自身、构建时间和工具名、旧来源编号全表和来源总数。规则、脚本、状态、页面、原件或调用入口改变均可产生新玩法版本 |
| `PackManifest.reviewVersion` | 绑定玩法版本及 `review/ledger.json`、依赖图、分流轨迹、探针、证据、原始对照、去向台账、待补和校验文件摘要。审读变动保留既有玩法绑定。旧包无此字段时沿用原 `version` 和完整性校验 |
| `integrity.json` | 对除自身以外的全部文件按原始字节计算 SHA-256，含 `pack.json`、`REPORT.md` 和全部审读文件。门禁核查缺失、多余、越界、符号链接和摘要差异。分离版本的包另复算两个版本。完整性校验本身不提供发行者身份认证 |

生成时先固定运行资源和紧凑清单，用 `packVersions` 取得玩法版本供试跑绑定。机制的预测、对照和实跑证据在构建时可用于分组，发布时随审读台账保存，避免写回规则文件。审读落盘后用同一函数取得最终两个版本，随后生成 `pack.json`、`REPORT.md` 和完整性清单。这三个文件不参与前两个摘要，避免自引用。报告单独变化仍须更新完整性清单。安装遇到相同玩法的不同审读版时，各自保留只读快照和原来的作业引用。`pack / pack.file` 支持 `reviewVersion` 定位。

`hashFile(file)` 分块读取字节。`readJsonLines<T>(file)` 按 UTF-8 增量解码，支持跨块字符和无结尾换行的末行。既有来源数组、依赖图、审读台账按成员验证。`DependencyGraph.traceFile?` 为 `{file: PACK_FILES.traces, records, events}`，各行 `{caseId, opening, phase, trace: [...事件]}`。同一场景可连续多行。事件保留 `kind / moduleId / event / scope / path / name? / system?`。合并边可带 `occurrences`，原事件保序留存。`TraceRef.record / event?` 从零开始，`count?` 表示该行连续事件数。门禁核对记录总数、事件总数、行内定位及清单摘要。缺少分流文件的旧包沿用原数据。

### 首编作业、接力与发布

以下为共享接口契约。具体可用的入口以对应服务版本注册结果为准。独立 CLI 和历史记录可缺少服务字段。新作业采用 `CompileJob = JobView & CompileLineage`。服务拥有谱系并持久化，面板和钩子按身份查询。

| 维度 | 字段语义 |
| --- | --- |
| 归属 | `id / rootJobId / parentJobId? / successorJobId? / attemptId` 标识当前节点、根、前后继和本次尝试。`inputFingerprint` 绑定原始输入顺序及内容。`workshopRevision` 绑定当前工坊输入、overlay 和审读修订。按根、修订和工作类型去重，重投返回已有尝试或后继 |
| 技术编译 | `JobView.state` 沿用 `running / ready / pending / failed / cancelled`。`install` 是意图，`installed` 是结果。仅编译可为 `ready` 且 `pack=null`，`handoff.pack` 仍能标识产物。技术失败保留具体错误、原件和最近可玩版 |
| 工作类型 | `stage` 可为 `compile / repair / review / diff / resume / recompile / verify / publish / install`。初次技术待补进入修复，零待补也进入审读。成品仅安装、已有主笔自行处理、查询和主动取消分别沿用对应意图 |
| 接力状态 | `handoffState` 区分 `queued / dispatched / claimed / reviewing / submitted / recompiling / verified / published`。无接手方为 `waiting_writer`，另有 `paused / failed / cancelled`。`assignee` 记 `kind / conversation? / model? / claimedAt?`，`waitReason` 和 `handoff.cursor` 保留阻因和恢复位置。派发、领取、回交、续编和发布各以实际回执推进 |
| 证据 | `review` 对应该次进度，`workshopProgress` 对应当前工作区。`captureReviewSnapshot(value)` 深拷贝并冻结 `pack / inputFingerprint / workshopRevision / progress / evidence / at`，可附只读证据路径与摘要 `file / hash`、公开说明 `preserved / enhancements / unresolved`。工作区 `handoff.review` 指向可写台账，历史节点不能据此覆盖自身快照 |
| 选版 | `PackRef = { id, version, reviewVersion? }`。`playablePack` 表示最近可开局的安装件，`recommendedPack` 指已发布的推荐增强版。书架 `ShelfPack`、详情 `PackDetail` 和交接回执共用该对引用。后继发布保留旧页已选版本、开场与表单值 |

`CompileEvidence.technical` 记录 `ready / installed / pending / problems?`，`engineVerified` 保存通过的用例编号、运行编号及基准分布，`subjective` 保存带身份的评价。三者可独立存在于不同进度。面板公开说明仅投影对应视角可见内容。

## 全来源、依赖与审读

- `SourceRef.id` 表示稳定的来源位置，`hash` 标识该位置的内容版本。原件定位用 `file / path / line / column / start / end`，文字范围按 UTF-16 左闭右开区间计，二进制大小看 `bytes`。原文由 `text` 或 `rawFile` 提供。关闭状态、所属体系、父来源及覆盖关系分别在 `enabled / systems / parent / overrides`。
- `DependencyGraph.nodes` 以 `id` 标识来源、变量或行为。路径只在对应的 `system + scope` 中解释。边 `from → to` 表示因果方向，附 `kind / phase / source / evidence / detail / caseId`。初始化、读取、写入、条件、显示、调用、事件、副作用、引用、覆盖和次序分别用 `init / read / write / condition / display / call / event / effect / reference / override / order`。未解析关系放在 `unresolved`。
- `ReviewLedger.coverage[sourceId]` 保留 `hash / ranges / complete / stale`。来源变化后，旧区间和依赖它的结论进入复查，其他来源保留接续点。问题与矛盾在 `questions / conflicts`，审读进度在 `progress`。装订结果取 `JobView.state / pack`，增强进度取 `JobView.review`，两者独立。
- `ReviewAnnotation.kind` 区分原文明示的 `fact`、运行取得的 `observation`、对意图的 `inference` 和主动新增的 `design`。每项有 `id / text / sources`，可引用先前结论与对应用例，失效项通过 `stale` 追踪。
- `BehaviorCase` 记录开场、基态、动作、参数、阶段、事件、视角、对照输入、预测、预期值与应变或不变项。结果同时保留 `baseline / actual / errors`。判定为 `equal / different / source_error / target_error / both_error / uncovered`，双方报错和缺样本分别记录。等价核对关注原行为，增强核对比较新增机制存在和撤去后可观察的选择、信息、互动及后果。

### 证据的产生与失效

`SourceRef.role` 可区分内容、结构和资源，`scope / phase / trace / behavior` 分别定位作用域、执行阶段、观察及原行为承接。`ReviewAnnotation` 可附受影响的 `openings / scenes`、`original / preserve / enhancement`、`counterEvidence / unresolved` 和实现编号 `mechanisms`。结论依赖的来源或观察改变时，沿依赖复查相关注解和用例，保留失效记录和未受影响的进度。

| 载体 | 证据边界 |
| --- | --- |
| `BehaviorCase.declared` | 外来声明与旧版未注明出处的结果保留备查。更新接口不接受调用者自授的引擎身份或实跑计数 |
| `runs: BehaviorRun[]` | 每次独立执行记录 `id / caseId / inputFingerprint / pack / mechanismVersions? / sourceHashes?` 及 `opening / before / perspective? / steps / seed / now / environment`。逐阶段观察在 `observations[].phase / value / trace? / perspective? / worldTime?`。错误带阶段、比较侧、用例和位置。已失效执行标 `stale` |
| `comparisons: BehaviorComparison[]` | 按 `source / target / sourceRunId / targetRunId` 串联 `rawOriginal → overlaid → slicedOrNative → installed`，保留每段 `status / differences / errors`。仅沙箱运行时注明环境。未安装或未执行的阶段没有对应实跑证据 |
| `result` | 引擎回执带 `origin='engine'` 和 `runId`。`verifiedRun(test, pack, sourceHash)` 复核回执、来源摘要、版本、观测和可检查预测的一致性，供进度汇总和门禁共用。空对象预测、缺少观测、已失效来源、悬空运行编号、仅自报成功均不能计入。实际预测比对由执行方负责 |
| `subjective: SubjectiveFeedback[]` | `by` 区分 `writer / reviewer / player`，可附 `excerpt / comparison / caseId / runIds / at`。真实玩家反馈缺失时保持缺失 |

`ReviewProgress` 分列 `read / interpreted / implemented / declared / executed / engineVerified / baselines / subjective`。新包的兼容计数 `verified` 与有效引擎通过数一致。未读、冲突和未覆盖状态继续保留，技术就绪独立报告。

### CLI 对接约定

`transpile` 表示编译器入口。原始输入集合按顺序传入，结构化结果走 stdout，进度和诊断走 stderr。读取窗口可连续取全。

| 命令 | 输入与结果 |
| --- | --- |
| `inspect <inputs...>`、`show <inputs...> --entry <id>`、`gate <pack>` | 沿用结构概览、原始条目定位和技术校验 |
| `sources <inputs...> [--query <q>]`（别名 `list`） | 缺省返回分页对象的 `sources`，带查询时另有 `hits`。无查询的 `--full` 返回整个摘要数组，含关闭但可启用的材料 |
| `source <inputs...> --id <sourceId> [--offset N --limit N] [--ledger <file>]`（别名 `show`） | 读取指定来源及位置，分段时保留总长和接续位置；带 `--ledger` 直接登记所取范围 |
| `trace <inputs...> --id <nodeId> [--probe] [--overlay <file>] [--scenarios <file>]` | 按实际依赖追踪相关节点、边及未解析项。`--probe` 启动隔离轨迹对照，`--scenarios` 读取 Scenario[] 的 JSON 文件 |
| `trace <packDir或traces.jsonl> --record N [--event N --count N]` | 按零基行号及行内事件定位并返回 `ref`，无需重编原件。按依赖节点查询时 `--events` 逐次还原观察，`--chain` 关联材料另有分页 |
| `review <inputs...> --ledger <file> [--update <file>] [--id <nodeId>] [--verify] [--overlay <file>] [--offset N --limit N]` | 默认读取 `ledger / progress / queue / delta / coverage` 和游标。`--section` 可单取 `related / cases / annotations / coverage / links / context / questions / conflicts / staleCases`。`--full` 无分区时导出完整台账。`--verify` 隔离执行行为用例 |
| `increment <definition-file> [--out <dir>]`（别名 `evolve`） | 编译一份机制定义，返回 `{ ok, artifact, file? }`（`--out` 落盘 `mechanism.json`）或带定位与 `resume` 的错误 |
| `compile <inputs...> --out <dir> [--overlay <file>] [--id <packId>] [--ledger <file>]` | 整卡编译，输出保留原字段并新增 `review: ReviewProgress`、`ledger`（工作区可写台账路径）与 `handoff: { inputs, overlay, dir, review, cursor, pack }`；成品 `review/ledger.json` 为只读快照，另写 `review/evidence.json`、`probes.json`、`reference.json`。技术待补项保留在 `pending.json` |

独立 CLI 的 [compile 与 gate](../src/transpiler/cli.ts) 分开判读。`compile.published` 表示审读台账通过修订检查并写回，工作区已更新时为 false。它与服务作业的 `handoffState=published` 含义不同。CLI 技术待补时仍可返回成品位置、待补清单、问题数组 `gate` 和 `ready=false`，退出码为 2。独立 `gate <pack>` 返回 `ok / checked / pending / pendingItems / problems`，校验不通过时退出 1。安装结果取对应服务作业的 `installed`，不由 CLI 台账写回推断。

## 增量编译和试算

整卡与游玩共用 `src/transpiler/incremental.ts` 导出的 `compileMechanism(definition, context?) → Promise<CardMechanism>`（兼容 `IncrementalCompiler`）。上下文可带基础版本、已有字段、函数、机制、状态、来源、取消信号与进度回调。表达式可用 `state / before / prepared / params`、`原名函数(参数)` 或 `program("原名", ...参数)`；`overlay.mechanisms` 为 `MechanismDefinition[]`（`readOverlay` 另支持 `{ file: "相对定义文件" }`，`view.file` 支持同目录 HTML）。编译失败抛出 `MechanismCompileError`，保留 `issue: EvolutionIssue`、`issues: EvolutionIssue[]` 及 `where / resume`。

| MechanismDefinition 字段 | 数据语义 |
| --- | --- |
| `id / title / description / sources / dependsOn` | 机制稳定编号、显示信息、依据和所依赖的能力 |
| `initial / fields / mappings / migrate` | 初始树、字段规则、对应关系、按序执行的状态变换。映射 `from` 为机制路径，`to` 为原卡权威路径，路径段为字面值。默认 `alias`，`copy / move` 描述迁移方式 |
| `actions / rules` | 兼容 overlay 的条件表达式和 `set`，动作的 `parameters / result` 描述参数及结果 Schema，`params` 可保留简写。编译为 `ActionRecord / RuleRecord` |
| `functions / scripts` | 函数按原名映射代码。事件脚本携带编号、代码、阶段、事件与按钮，产物为包含代码的 `ProgramRecord` |
| `tasks / views` | 任务沿用 `TaskRecord`，可附视角和输入输出 Schema。动态视图以 `id / title` 和字段路径、动作引用、页面内容或资源、依赖及数据描述 |
| `cases / schedules / beliefs` | 预测验证、排程与认知的输入。入库后的记录另有生效幕与记录编号 |
| `stores / bindings / capabilities` | 多体系初值、资源或变量绑定、可发现的能力说明。能力的来源编号与实际成员分开记录 |

快照保留幕初 `before`、准备后 `prepared` 和当前工作树 `state`。试算结果 `DryRunReport` 区分成功、变化、触发、用例、实际依赖、外部操作意图、失败位置、已完成部分和接续点。试算只返回意图，外部副作用不投递。试算通过本身不会提交故事。

### 变量地址与成员身份

`StateFile.stores[system][scope]` 是按原始层级保存的 JSON 对象树。`system` 和 `scope` 接受自定义名称，作用域区分全局、故事、角色、楼层、脚本及显示树等实际读写目标。叶子可为数组。`StateAddress.path` 为字面路径段，`stateAddressKey({system,scope,path})` 用完整三元组的 JSON 编码区分 `["a.b","c/d"]` 与 `["a","b","c/d"]`。同名或初值相同均不表示共享。旧 v2 继续按 `initial / locals / globals` 读取。开场可附 `OpeningRecord.stores / storeMode`，按原件声明分别替换或合并。

`StateMapping` 保留 `system / scope` 兼容字段。跨体系关系用 `fromSystem / fromScope / from` 与 `toSystem / toScope / to` 逐端定位。别名写入沿实际权威路径去重。`FieldRule`、`EvolutionChange` 和 `PageDelta` 带相同体系与作用域。历史未限定的映射仍按原树处理。

`IncrementalContext` 可携带已生效字段、映射、动作、函数、程序、规则、任务、视图、机制、状态和来源。成员归属用 `mechanismId`，机制内稳定身份用 `memberId`，实际调用使用生效的 `id`。匿名新增项保持独立，跨机制重名须能区分，有意修订按归属和稳定身份解析。动作、页面、任务和排程的引用均以合成后的有效包核对。

### 运行时能力与原件查取

本机 `CapabilityCatalog` 保存有效版本、索引、可迭代原件目录及按需依赖图。清单 `CapabilityIndex` 可附 `sourceCount`，新包省略全量 `sources`。旧清单中的该字段只留在本机。首幕和后续回合按当前开场、触发、人物、对象、状态和生效版本投影相关 `entries`。每个 `CapabilityEntry` 以 `kind / id / mechanismId? / revisionId?` 定位，关联 `openings / scenes / triggers / conditions / objects / relations / effects / perspectives`，可附 `address / parameters / result / invoke / destinations / sourceIds`。调用目标与来源编号均可核查。

`CapabilityQuery` 的 `story / head / turnToken / task / stamp` 绑定故事、分支、草稿、任务和生效版本。`perspective / opening / scene / trigger / object / relation / effect / query / kinds / ids / sourceIds` 作为筛选条件。`offset / limit` 控制本页，`range={id,start,end?}` 指定原件范围。任务视角、时标和可见性由服务端绑定，先作可见性投影再搜索、计数和分页。调用方不能通过改筛选条件扩大可见范围。

`CapabilityAnswer` 返回 `effective / perspective / opening? / entries / total / offset / next?`。原件片段 `sources?` 仅含获准查看的编号、类别、标题、摘要、范围、长度与文字。条目可能没有 `sourceIds` 或返回空数组，此时不推定已查过原件。没有相关能力时保留自由输入和正常叙事。MCP 外层 `turn_token` 进入内层 `turnToken`，服务合并外层范围与筛选参数。同名内外参数值冲突会拒绝。普通查设定不传 `capabilities`，回执为设定文本和可能附加的考据。

## MCP 对接约定

MCP 外层沿用 `turn_token / op_id / parent_revision / dry_run`，分别绑定 `EvolveInput.turnToken / opId / parentRevision / dryRun`。嵌套定义按共享类型命名。下表描述数据语义，文本包装由服务端负责。

| 工具 | 请求与返回的关联 |
| --- | --- |
| `rp_compile_card` | 原始路径或输入集合、overlay、卡包编号、安装选项，或已有作业编号。作业沿用 `JobView` 的技术状态、审读进度与交接路径 |
| `rp_new_story` | `NewStoryRequest` 的 `pack_id / version? / opening? / title? / player? / persona?` 对应 `StoryCreateInput`。与 `story.create` 共用选版逻辑，显式版本优先，缺省选择可用推荐版或可玩版。回传 `StoryCreated { id, panel, packId, version, openingId }` 的实际命中值，旧服务可能仅回传 `id / panel` |
| `rp_begin_turn`、`rp_more` | 令牌或行动、事件、上下文、导演选项。绑定故事、起点、有效版本、草稿、可用动作与视角资料。后续页由同一令牌取得 |
| `rp_evolve` | 令牌、操作号、父修订、证据、用例和定义。定义可由 `definition`、`file` 或 `part` 交付，分片含 `id / index / data / total? / final?`。中间回执含接收进度，完整回执 `EvolveResult` 含成功状态、操作号、机制与修订编号、动作参数、字段、视图、试算、有效版本或可接续错误。仅试算时不登记生效 |
| `rp_check` | 同一令牌、操作号、`action / params` 或原有判定字段。动作从本幕有效版本查找，结果和随机值进入操作记录 |
| `rp_commit_turn` | 令牌及原有正文、分项、状态、场景、记忆、选择、附件、插件结果。提交同时写入幕、修订引用、操作、状态、记忆和待办。结算错误保留可修正的草稿与诊断 |
| `rp_task` | 任务身份由故事与任务编号共同确定，领取和回交绑定原任务的基点、目标分支、修订、依赖、阶段、视角及结果格式。进度、取消、恢复由同一记录追踪 |
| `rp_search_lore`、`rp_recall` | 关键词、条目引用或检索问题。任务内沿用绑定视角和祖先链，主动回查单独记录。`rp_search_lore` 的 `LoreCapabilityRequest.capabilities` 查询返回 `CapabilityAnswer`，原有世界书查询语义保留 |
| `rp_save_research` | `key / summary / sources` 与来源种类、适用版本、查证时间、冲突记录。本局资料绑定故事和生效幕 |
| `rp_app` | `AppApi` 中的操作名、输入和结果。既有 `part`、`upload` 实现传输分段，分段大小不代表总量上限 |

### MCP 工具参数索引

下表列出 1.2.0 安装件 `tools/list` 的 21 个工具及外层字段。带 `?` 的字段在输入结构中可省略。具体操作仍需给出对应的身份或内容，例如提交既有行动要带同一令牌。只有 `rp_app` 限面板调用。编译与开局的文本回执含说明和末行 JSON。面板取 `structuredContent.ok` 及 `data`，大结果按 `parts` 描述取回并重组，文本 `ok` 不含业务数据。

| 工具 | 字段 |
| --- | --- |
| `rp_open_stage` | `story?` |
| `rp_app` | `op args?` |
| `rp_status` | 无 |
| `rp_compile_card` | `inputs? op_id? resume? cancel? background? path? overlay? pack_id? install? job?` |
| `rp_new_story` | `pack_id version? opening? title? player? persona?` |
| `rp_begin_turn` | `turn_token? action? event? ctx? full? director? world_time? worldTime?` |
| `rp_more` | `turn_token page? file? offset? limit?` |
| `rp_evolve` | `turn_token op_id? parent_revision? definition? file? part? sources? cases? dry_run? background?` |
| `rp_check` | `turn_token? op_id? dice? title? target? under? action? params?` |
| `rp_commit_turn` | `turn_token world_time? worldTime? ctx? prose? parts? state? scene? memory? choices? files? mods?` |
| `rp_patch_state` | `state reason?` |
| `rp_search_lore` | `story? head? perspective? task? query? ids? limit? turn_token? capabilities?` |
| `rp_recall` | `story? head? perspective? task? query limit?` |
| `rp_save_research` | `story? story_id? kind? version? checked_at? born_turn? conflicts? key summary sources?` |
| `rp_task` | `story? id? op? title? task? head? turn_token? phase? revision_id? perspective? prompts? schema? deps? progress? file? offset? limit? answer? files?` |
| `rp_attach` | `files` |
| `rp_mod` | `mod op text? id? files? story?` |
| `rp_seal` | `author line body chapter?` |
| `rp_bring` | `path? text? kind? name? pack_id? use?` |
| `rp_digest` | `story? way? part? memory? marks?` |
| `rp_resume` | `ticket` |

### 操作与分支

1. `EffectivePackMeta` 包含 `packId / basePackVersion / revisions / stamp`，可附 `reviewVersion / draft / viewStamp`。同一基础包按起点祖先链顺序合成生效修订，再接入草稿修订。视图指纹用于判断是否需要重新加载资源。
2. `MechanismRevision` 保留父修订、故事、基点、基础版本、来源、读写依赖、编译输入、产物、原卡映射和试算。草稿替换或撤回可解除引用。提交后用 `RevisionActivation.bornTurn + seq` 排序。其他分支没有该引用时不加载。
3. `TurnOpRecord` 用 `turnToken + opId` 作为重试身份，记录时间、随机值、依赖、输入、变化和回执。重复取回同一操作复用原结果，有意再次行动用新操作号。
4. `BackgroundTaskRecord` 用 `storyId / baseTurn / targetBranch / revisionId / phase / perspective` 定位工作。回收时按 `deps.reads / writes / versions` 复核，分叉、撤回、删除及取消状态随原任务判断。界面刷新引起的元数据变化不足以判定依赖冲突。
5. `due / snapshotId / effective` 关联决定发生时的材料、认知、场景和依赖版本，领取和追查沿用同一时点。`invocation` 保存触发程序、位置、实例与整条已答链，回交按 `resultSchema` 验证。格式错误保留原回答和接续点，替代用 `supersededBy` 关联。明确世界时标时，回合包和提交复用同一预推进结果。补算变更正文依据时保留草稿并返回差异。
6. `TurnView.pack`、操作的 `pack` 与修订的 `basePackId / basePackVersion` 保存当时的版本对。换版先做一致副本，`PackMigration` 关联 `from / to / baseTurn / successorTurn?`、沿用和应用的修订、`conflicts / resume`。历史缺字段时沿已知绑定恢复。只重算受影响的依赖，保留原线、已完成动作、草稿和已履约状态。已有修订维护独立于实验开关。

## AppApi 与观测

### 面板响应和资源分片

安装件上 `rp_app` 的业务结果在 `structuredContent`。先区分以下三种形态。界面资源由 `rp_open_stage._meta.ui.resourceUri` 定位，在 `resources/read` 里随本次启动信息和 CSP 一起返回。

| 结果 | 读取方式 |
| --- | --- |
| `ok: false` | 取 `error`，保留原操作位置。连接重建后旧分片编号会失效 |
| `ok: true` 且带 `data` | 直接取业务值，包括空值和布尔值 |
| `ok: true` 且带 `parts: { id, count }` | 同一服务中按 `index = 0 … count - 1` 调 `rp_app({ op: "part", args: { id, index } })`，依次拼接每片的字符串 `data` 后整体解析一次 JSON。失效后重新读取，写入类调用先核对已落盘结果和原操作编号 |

应用自己的分页和上述传输分片相互独立。例如 `font.get({ name, offset })` 的名称不含扩展名，`offset` 是原文件的字节偏移。还原业务值后再解码其中的 Base64 字段 `data`，按解码字节数推进，直到累计字节数等于 `size`。工具结果的字符串长度不适合作为下一次偏移。

| 操作或视图 | 增量字段 |
| --- | --- |
| `sync / pack.kit / page.boot / page.refresh` | 共享 `effective / dynamicViews`，`pack.kit` 可带故事编号。动作有 `mechanismId / revisionId / result`，`check` 支持 `turnToken / opId` |
| `pack.compile / job / job.cancel / pack` | 编译接受 `uploads? / upload? / path? / inputs? / overlay? / handoff? / install? / opId? / to? / model?`，返回 `{job}`。用 `job({id})` 取阶段、技术状态和接续位置。`job.cancel({id})` 主动中止作业并返回 `JobView`。书库 `compileJobs?`、详情 `reviewVersions? / jobId?` 用于恢复入口 |
| `job.handoff / job.resume / job.pause` | `JobRequest { id, attemptId?, workshopRevision?, stage?, opId? }`。派发可带 `to / model / fresh`，续办可带 `overlay / inputs / install`，均返回 `JobView`。暂停保留游标和产物 |
| `capabilities` | `CapabilityQuery` 加必填 `story`，返回按视角过滤的 `CapabilityAnswer` |
| `liveEvolution.set` | 全局传 `{global:boolean}`，单故事传 `{story,value}`。返回 `LiveEvolutionPolicy` |
| `press` | `AppApi.press.in = {story,button,scriptId?,baseline?,opId?,turnToken?}`，返回 `{text}`。可选的 `scriptId` 为脚本编号，限定同名原生按钮的监听目标。实际变化由 `page.refresh / sync` 核查 |
| `story.rebind` | `{story,packId,version?}` 返回 `{added,migration?,backup?}`。迁移有冲突时按报告保留原版、原线与续办位置 |
| `page.state / page.keep` | 兼容旧整树输入，新增 `baseline / changes / opId`。基线按 `story / head / rev / page / turnToken? / stamp?` 绑定。差量的 `after` 缺失表示删除，`null` 是值。冲突保留未合并操作并返回 `conflicts / refresh`，全局键按路径合并 |
| `task.list`、`task.cancel`、`task.resume` | 按 `story` 查询 `TaskView[]`，后两项另带 `id`，成功回执为 `null`，后续进度由任务视图刷新 |
| `inspect` | `revisions / operations / errors / tasks / diagnostics / comparisons / usage`，卷宗摘要不携带原始代码、鉴权头或凭据 |
| `memory.probe` | `story / query` 可带 `head / perspective / compare`。保留原命中和原文段，增加 `diagnostics / comparisons` |
| `memory.providers`、`memory.configure`、`memory.test` | 查询、保存 `config`，或以 `kind` 和可选配置做连通测试。返回公开配置或 `ProviderTestResult` |
| `research.remove` | 除卡包及条目编号外支持 `provenance`，仅作用于指定来源和版本 |
| `story.backup`、`story.restore` | 前者按故事生成 `BackupView`，后者接收 `file / title?`，返回新故事 `id` 和可选警告 |

`AppApi` 包含 `BaseAppApi` 与 `EvolutionAppApi`。服务以 `RegisteredAppApi` 声明已注册的操作集，`AppOp` 对输入校验表与处理函数表保持全覆盖检查。新增操作与相应服务注册、校验和处理同时生效。

### 原卡按钮的跨帧派发与重放

| 入口 | 解析及回执 |
| --- | --- |
| 页面 [getButtonEvent(name, targetScriptId?)](../src/page/helper.ts) | 显式目标优先，其次为调用脚本编号。无编号的消息帧或页面按启用脚本查找。当前按钮列表（含隐藏项）、`nativeButtons` 和脚本帧实时监听中任一匹配，即计该脚本一次。唯一归属返回 `编号_名称`，其余先返回 `_名称` |
| [事件派发](../src/page/events.ts) | 发出暂存的 `_名称` 时，在复制监听列表前重查当前归属。唯一命中则补编号，无命中按原自定义事件传递。多脚本同名时报出候选编号并停止派发，无服务写入。已带编号的事件沿用指定目标 |
| [CardPage](../src/page/main.ts)、[PageHandle](../src/page/port.ts)、[PageHost](../src/ui/page/host.ts) 的 `press(name, scriptId?)` | 返回 `Promise<boolean>`。没有页面句柄、无归属或显式目标不在归属集合时为 false。歧义由页面处理并返回 true，避免舞台再发送无目标请求。true 只表示页面已处理，实际错误见页面报告 |
| [页面到服务](../src/page/flow.ts) | 纯页内监听不调用服务。原生按钮以 `nativeButtons` 为准，旧包缺该字段时按 `native` 和按钮列表判断。先刷新待写差量，再通过 `pressPage` 传名称、脚本编号、基线、操作号和基线中的幕令牌。回执后重取状态，保留页内表现，回放时避免重复结算 |
| [引擎](../src/core/engine.ts)、[阶段](../src/sandbox/phases.ts)和[沙箱](../src/sandbox/prelude.ts) | 操作输入、草稿与后台任务重放保留目标。`PhaseInput.scriptId?` 随按钮进入 `SandboxEvent.scriptId?`。按监听的显式目标或所属脚本先筛队列，再执行一次性监听的移除与调用。其他脚本的监听、公共规则和模块加载保留。旧请求直接调用服务而未传编号时仍对同名监听广播 |

沙箱内的 `getButtonEvent(name, targetScriptId?)` 也可显式定向。缺省事件为 `button:名称`，有目标时按内部令牌识别目标。页面事件名、沙箱令牌和服务参数各用各自的表示。重投同一幕令牌和操作号复用原按钮回执，改选另一脚本属于新操作。

### 信使回执与重投

[Errands](../src/server/errands.ts) 送前写 `writers.carry`，原 `sentAt / heardAt` 仍供钩子与 `missed` 对照。普通投递沿用会话且不指定 `to / fresh` 时，同一目标和口令距送前记录不足 2,500 ms，或同一会话同一回执距成功完成不足 2,500 ms，均复用送达结果。命中不延长窗口，到期可主动重送。完成时刻只保留在当前进程，撤销、忘记会话或解除绑定时清理。编译作业仍按作业身份与当前交接记录判重。

### 实验开关与分项计量

`resolveLiveEvolution(global?, story?)` 输出 `{global,story,effective,source}`。书库缺省关闭。单故事 `inherit` 沿用书库并标 `source='global'`，`on / off` 覆盖并标 `source='story'`。旧档有生效修订也不推断为开启。书库、故事、回合包、诊断与 `EvolveResult` 共用 `liveEvolution`，偏好变化同步更新 `libraryStamp / storyStamp / packetStamp`。

同一操作先查回执。新实验工作在分片、读定义、试算、派发前核对所属故事的生效设置。关闭时暂停未挂入候选，保留材料、进度和费用。在途回交、恢复、采纳和挂入事务重新核对请求、分支与设置。已生效修订及既有规则继续运行。重新开启可从原位置继续。完整首编、普通叙事、排程、查证、撤回、恢复与历史兼容均独立于此开关。

`UsageLedger.category` 分为 `first_compile / normal_turn / live_evolution / external_memory`。`reusable` 表示可复用，`merged` 表示一次调用含多项工作且不能拆账，`local` 表示本地计算。使用 `requestId / rootJobId / attemptId / storyId / turn / revisionId / opId` 追溯归属，合并调用不重复计费。传输的 `bytes`、耗时 `ms`、估算词元、实际词元和真实账单分别保存。无数据保持未知。旧记录无法归类时保留原记录。

`WorldSchedule` 的 `due` 使用机制定义的世界时标，`key` 串联同一排程在时间线上的记录。`WorldSim.advance(head, until, { tree, pack, globals, store, symbols, signal, schedules?, onProgress? })` 为纯快照推进，返回 `tree / store / symbols / globals / events / decisions / effects / notices / journal`，新幕事务内通过 `sim.commit(turn, report)` 登记排程、认知、世界书修改与 world 任务，决策回交走 `finishTask(story, id, answer, () => sim.resolve(head, id, answer), head)`（分支变更留存后由后继显式 `adoptTask`）。人物认知 `CharacterBelief` 按 `character + bornTurn` 定位，`fact / hearsay / inference / false_belief` 分别表示事实、见闻、推断、误信；`new Perspective(story, head, character?)` 提供 `record / beliefs / materials / memories / relations / scene / passages / recall / lore`，人物认知通过 `perceived()` 投影，`@public` 与 `@director` 为资料视角。后台任务入口见 `backstage.ts`（`bindTaskLibrary / createTask / backgroundTask / taskList / cancelTask / resumeTask / taskProgress / taskSignal / reviewTask / finishTask / adoptTask`）。

动态 HTML 视图：`ViewManifest.paths` 按原路径绑定，`actions` 为可调用动作编号，`needs` 从 `ui.json` 同名数据包解包；修订视图不在基础包时随 `dynamicViews` 内联 `html`。隔离框架注入 `window.PT.current = { fields, data, actions, revisionId, resources }`，首载及刷新派发 `pt:refresh`（`event.detail` 同 `current`）；`data-pt-path` 元素自动更新显示值，`PT.check(action, params?, opId?)` 返回 `Promise<CheckRecord>`。

`MemoryProviderConfig` 的 `embedding` 与 `rerank` 可分别缺省。每项有启用状态、完整端点（客户端直发不自动拼接路径，仅允许 HTTPS 或回环 HTTP）、模型、可选版本及服务端环境变量名 `keyEnv`。面板只接收公开配置与可用状态。外发前按当前分支、有效内容和人物视角筛选。语义候选在融合前加入，重排在融合后、选取和去重前执行；`MemoryStore.probe({ query, head, perspective?, compare: true }, library)` 共用同一轮服务结果对照 `local → embedding → embedding+rerank`。服务不可用时保留本地检索和明确的调用诊断。

`RecallDiagnostics` 以 `trace / fused / reranked / selected / deduplicated / delivered / investigated / corrected` 分别记录各路命中、融合、重排、选取、去重、实际送达、追查、更正。外发条目编号、缓存命中、模型、耗时和错误可独立核对。`UsageLedger.estimatedTokens` 仅为估算，服务返回量用 `inputTokens / outputTokens / totalTokens`，真实扣费用 `cost / currency`。未提供的实际值保留缺失，零费用保留数值零。不同币种分开比较。

## 持久化与恢复

[SessionDB](../src/core/db.ts) 的 schema 版本为 5。已有库升级在写事务内先用独立读连接生成包含已提交 WAL 的一致快照，校验后调用同步 `beforeUpgrade(snapshot)`，钩子抛错使升级回滚。默认文件位于原库同级 `.backups/` 下，`upgradeSnapshot` 给出路径、字节数、时间和原版本。已有 v4 档无需转换正文或重建记忆索引。普通 `snapshot(destination)` 使用新文件，独立于书稿导出。

| 表 | 关联与用途 |
| --- | --- |
| `mechanism_revisions / revision_activations` | 定义与生效分离，后者按 `born_turn / seq` 关联修订和基础版本 |
| `turn_ops` | `turn_token / op_id` 唯一，未提交的操作可没有 `born_turn` |
| `tasks` | 增加 `story_id / base_turn / target_branch / revision_id / deps / perspective / progress / cancelled / updated_at`。旧记录按原故事和原任务幕补齐，不虚构历史机制版本 |
| `world_schedules / character_beliefs` | 按 `born_turn` 连接祖先链，激活、取消、误信或修正只影响本线 |
| `mem_embeddings` | 缓存键为 `mem_id / content_hash / model / model_version`，记忆删除时级联清理 |
| 书库 `research` | `public / adaptation / session` 分隔公开资料、卡内改编和本局事实。按 `version / checked_at / conflicts` 追溯。旧条目保留原更新时间，不补造查证时间 |
| 书库 `api_usage` | 调用身份、服务和模型、估算、实际词元、真实扣费、耗时及脱敏错误。无请求体和凭据列 |

完整故事备份还包含附件、所依赖的基础包版本、修订资源和本局关联资料。副本恢复使用独立故事身份、任务和令牌映射，保留原库与原资源。历史脚本状态以实际可追溯起点为准，缺失部分通过警告说明。

## 变量绑定位置

字段为数据路径，供对应入口的正文作者绑定。本轮新增、接续与失效时机见[变量与触发差量](PROMPT_CONTRACT_DELTAS.md)。原文按来源引用，下面各项不定义任何新正文。

| 入口 | 输入来源 | 结果去向 |
| --- | --- | --- |
| 前置钩子、信使 | `compilePhrase(target, intent)` 与 `compileOf(text)`，旧 `COMPILE[1]` 仍返回完整目标，`errandOf` 仍归入 `compile` | `repair` 保留原口令及路径。新增 `review / diff / resume / install` 只携带 `job:<id>`，按服务端实际作业读取阶段、修订和接手状态 |
| `paradise-transpile` | `CompileHandoff`、`SourceRef[]`、`DependencyGraph`、`ReviewLedger`、`PendingItem[]`、已有 overlay | 审读记录、行为用例、补编译输入、机制定义、能力和资源索引、`ReviewSnapshot` |
| `paradise-play` | 幕令牌、行动、`EffectivePackMeta`、`before / prepared / state / params`、角色可知资料、`CapabilityAnswer`、可用动作与视图、操作回执、`liveEvolution` | `CapabilityQuery`、`EvolveInput`、动作参数、任务结果、正文分项及本幕提交字段 |
| `paradise-keep` | 受分支与视角约束的记忆、原文位置、追查记录、考据版本和冲突 | 记忆补充、更正引用、来源与复查记录 |
| 角色任务、通讯与导演 | `BackgroundTaskRecord` 的人物、起点、版本、读写项，关联 `TaskRecord.parameters / result`、可见材料 | 任务身份、阶段、进度、结果、错误与接续点 |

逻辑调用 `evaluate / test / render / execute / inspect` 保留原签名。旧 `limits.steps / output / depth` 不参与执行。大段文字可由 `renderTo(template, env, write)` 按顺序接收增量片段。循环引用和重复状态报告 `LogicError('cycle')`，无进展报告 `stalled`，主动中止报告 `cancelled`，无法合并为单个字符串报告 `frame`。依赖隐藏宿主状态时，可使用 `LogicEnv.progressKey` 描述与执行有关的状态，避免把重复读取误判为停滞。
