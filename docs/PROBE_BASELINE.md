# 阶段 A · 独立目录探针

2026-12-28，1.2.0 工作树（HEAD `33a17e6`，含未提交修改）。从仓库外临时目录以绝对路径执行 `node scripts/probe-env.mjs`，退出码 0，逐行输出 JSON。环境与大卡探针直接使用已有构建。合成反例单独构建当前源码到临时目录，便于后续按组复查。旧记录的服务摘要为 `8b0f1afe4e0c99ca022a1d0a40259b820bdf8fc6356ea35263c71c5f9d2090f1`，当时列出 20 个工具。

| 本轮构建 | SHA-256 |
| --- | --- |
| dist/server/index.mjs | `6c9848f6e8d5f96cef6bd088953395f1d26273ebe6097c90c78810c87fd82fc9` |
| dist/courier/main.mjs | `3ee713feddc31a5830d50ed6d1fe4c6b7f5f5ba1ea8feeb398bd6e75003d0824` |
| dist/tools/transpile.mjs | `54a9e6adca25fc9c149c7092555986790b7a95eacef3678adccc3c9752dfe193` |
| dist/server/program-runner.mjs | `a79d5b15d93bb79d6c87664b16e0d969da9d78e7aa7e01f296c21d5a89257dc1` |

每次新建系统临时目录，子进程工作目录、HOME、USERPROFILE、应用目录、下载目录和临时目录都在其中。启动前另起 Node 核对 `os.homedir() === process.cwd()`，因为服务启动会写主目录的定位文件。传入 `--data-dir` 及同值环境变量，首次 sync 核对 `library.paths.data` 后才写合成偏好。两次启动共用该临时数据，退出后清理。未读取玩家存档或使用外部卡。

## [已实测] 本机

| 项目 | 观测 |
| --- | --- |
| 运行环境 | Windows 10.0.26100 x64，Node v24.22.1，内置 node:sqlite 返回 SQLite 3.53.4 |
| SQLite | `PRAGMA journal_mode=WAL` 返回 wal，写入 FTS5 表后存在 -wal 文件，第二个只读连接 MATCH 命中 1 条 |
| 子进程树 | 收到孙进程就绪信号后检查两级 PID 存活，对探针子进程执行 `taskkill /PID <pid> /T /F` 返回 0。退出后两级 PID 均返回 ESRCH。只验证主动终止普通本地进程树 |

## [已实测] 构建产物的 stdio 服务

客户端用逐行 JSON-RPC，声明 MCP Apps HTML 能力。两次 initialize 的 `result.protocolVersion` 均为 `2025-06-18`，`result.serverInfo.version` 为 `1.2.0`。发送 notifications/initialized 后，tools/list 的 `result.tools` 有 21 项，重连前后相同。tools/call 调用 rp_status 返回非空 `result.content[].text`。

```text
rp_app rp_attach rp_begin_turn rp_bring rp_check rp_commit_turn rp_compile_card
rp_digest rp_evolve rp_mod rp_more rp_new_story rp_open_stage rp_patch_state
rp_recall rp_resume rp_save_research rp_seal rp_search_lore rp_status rp_task
```

下表中 App 字段均相对 `tools/call → rp_app → result.structuredContent`，输入为 `arguments.{op,args}`。

| 操作 | 观测与使用建议 |
| --- | --- |
| sync → pref → sync | 写入临时键 ui.probe，返回 ok=true，下一次从 `data.library.prefs["ui.probe"]` 精确读回 |
| pref → sync → part | 同键换成含中文、非 BMP 字符与尾标的合成值，值本身 UTF-8 共 1,050,003 字节。sync 返回 `parts.id` 和 `parts.count=3`。依次以该 id 和 index 0、1、2 取 part，顺序拼接各段 `data` 字符串后一次 JSON.parse，值逐字相等。样本大小不能推作载荷上限 |
| 取消通知 | 发出另一次 sync 后立即发送 `notifications/cancelled`，params.requestId 指向该次请求。ping 成功，在收到 ping 回包时已收到目标请求的 result。存在完成竞态，未证实执行中断或回滚 |
| 关闭再连接 | 关闭 stdin，服务退出码 0。新进程重新握手，旧 id 的 part(0) 返回 `ok=false` 且 `error` 为字符串。重新 sync 获得 3 段并完整复原偏好，服务再次正常退出。重新取只读快照可恢复，写操作的重放安全性未验证 |

## [已实测] 信使与专用配置可见性

调用者进程未列出 `ANTIGRAVITY_LS_ADDRESS`、`ANTIGRAVITY_CSRF_TOKEN`、`ANTIGRAVITY_AGENTAPI_EXE`、`PLUGIN_DATA`。独立进程以临时 PLUGIN_DATA 启动 `node dist/courier/main.mjs`，明确提示无宿主地址，退出 0，未留下 courier.json。未读取已安装插件的信使卡片。

当前进程含 embed 或 rerank 的变量名共 0 项。EMBEDDING 与 RERANK 两组的 URL、API_KEY、MODEL、PROBE_JSON 名称均不存在。Windows 用户级和机器级环境注册表分别用 `(Get-Item -LiteralPath $key).GetValueNames()` 枚举名称，两处匹配 embed 或 rerank 和上述三项宿主变量的数量均为 0。未读取注册表值、通用凭证或真实书库配置。

## [未验证] 只读源码核对的协议分支

- `src/shared/api.ts` 与 `src/server/app-api.ts` 中 PART_BYTES 为 640000，按序列化内容判断是否拆分。片段缓存在进程内，读取刷新时间，清扫时删除闲置超过 10 分钟的项。未等待实测过期。
- `src/courier/main.ts` 接收携带 x-courier-key 的 HTTP POST。`/hello` 取版本，`/look` 用 id，`/recent` 取近期会话，`/send` 用 to、phrase、model，`/open` 用 phrase、title、model、project、environment。成功为 200 和 data，失败分支为 400、403 或 502 和 error。复核时源码调用 recent(24)，未见旧记录所述 20000 字节断开逻辑。
- `src/courier/host.ts` 以 Connect JSON 调用 ConversationService。GetConversation 输入 conversationId，ListConversations 读 conversations[]，CreateConversation 发送 prompt[].text，可带 model、projectId、environmentId，读取 conversation。映射 metadata.projectId、metadata.environmentId、annotations.title、state.runState 等。发送使用 agentapi send-message --as-user。本次未向宿主发消息。

## [未验证] 宿主与外部服务

没有在真实宿主内执行会话创建或消息投递。独立视角是否隔离、模型能否看到连续回执、宿主自动分段和重连、长任务取消均待真实宿主验证。上述 stdio 结果只覆盖脚本客户端与服务之间的链路。

两类服务均未发请求。请求字段、向量维度、排序结果、usage、价格、认证失败及限流载荷均无实测依据。

接入时在本机进程中按服务文档设置相应变量，再运行一次 `node scripts/probe-env.mjs --external`。可单独配置任一服务。

| 变量前缀 | _URL | _API_KEY | _PROBE_JSON |
| --- | --- | --- | --- |
| EMBEDDING | 完整 HTTPS 端点 | Bearer 凭证 | 含目标模型与单条合成短文本的合法 JSON 请求体 |
| RERANK | 完整 HTTPS 端点 | Bearer 凭证 | 含目标模型、合成查询和两条合成候选的合法 JSON 请求体 |

例如前缀 EMBEDDING 对应 `EMBEDDING_URL`、`EMBEDDING_API_KEY`、`EMBEDDING_PROBE_JSON`。仅配置可信端点，正文不得含秘密或玩家资料。每个提供端点与正文的服务各发一次指定请求和一次空对象请求，可能产生费用。无密钥时省略认证头，不跟随跳转。输出 HTTP 状态、常见字段路径、类型、数组长度与首项形状，未知键合并为下划线，不打印正文、向量、凭证或地址。空对象仅用于观察错误形状，不保证触发指定错误。真实费用须另查供应商账单。

## [已实测] 外部大卡的默认堆故障

**在生成卡包文件内容时耗尽堆。** 两次带阶段标记的默认堆运行都已经完成探针、依赖构图、参考对照和依赖图 JSON 序列化。均未进入成品台账合并、写盘或 gate。堆中此时同时有来源、图、轨迹及已生成的多份大字符串。GC 时机影响最后成功的文件，不能把触发最后一次分配的单个文件判为唯一根因。

同一外部输入，工作目录为仓库外的全新临时目录。使用上表 CLI 和 runner，按白名单传入进程启动所需系统变量，重定向 HOME、应用数据和临时路径，未传 NODE_OPTIONS。下列 PowerShell 变量仅表示本机绝对路径，$cli 指向已有构建，$inputFile 指向外部原件。标准输出和错误流均直接接入临时文件，字节数按文件大小计，含尾部 LF。

```powershell
node $cli review $inputFile --ledger ledger.json --offset 0 --limit 1
node $cli compile $inputFile --out pristine --id probe
```

| 运行 | 进程耗时 | 退出码与最后位置 |
| --- | ---: | --- |
| review 空台账单行 | 5,987 ms | 0，stdout 21,401,184 B，落盘台账 37,998,401 B |
| compile 原构建、无启动标志 | 107,065 ms | 134，stdout 0 B，stderr 含 `Reached heap limit` 和 `JavaScript heap out of memory`，末次 Mark-Compact 后仍为 2109.0 MB |
| 默认堆加阶段标记 | 81,115 ms | 134，已完成 probes，尚未进入 mergeReview，末次 Mark-Compact 后 2112.7 MB |
| 默认堆细分标记 | 66,738 ms | 134，已完成 dependencies，未进入 probes，中间包含 evidence，末次 Mark-Compact 后 1951.5 MB |
| 仅诊断一次放堆 | 93,247 ms | 2，stdout 3,091 B，写盘与 gate 完成，ready=false，pending=2 |

**采样方法。** 仓库外临时 `--import` 模块用 `node:module.registerHooks` 只给主 CLI 的加载结果插入同步采样点，构建文件未改动。取 `performance.now()` 的相对毫秒数、`process.memoryUsage().heapUsed`、`process.resourceUsage().maxRSS × 1024`。不强制 GC，不保存堆快照。默认 V8 heap_size_limit 2,348,810,240 B，诊断运行单独加 `--max-old-space-size=6144` 后为 6,643,777,536 B。所有数为主进程值，heapUsed 为采样点快照，maxRSS 为截至该点的进程驻留峰值，不含沙箱子进程。诊断放堆仅用于取得待补包和观察后段。

| 默认堆第一次采样 | 相对 ms | heapUsed B | maxRSS B |
| --- | ---: | ---: | ---: |
| compileScripts 前 | 6,200 | 159,040,048 | 663,506,944 |
| buildDependencyGraph 前 | 65,126 | 696,717,072 | 1,278,111,744 |
| buildDependencyGraph 后 | 73,561 | 1,707,739,688 | 2,083,311,616 |
| 来源序列化前 | 77,819 | 1,200,000,272 | 2,112,602,112 |
| 来源已存入 files，依赖序列化前 | 78,129 | 1,481,897,576 | 2,650,996,736 |
| 依赖序列化后 | 79,846 | 2,048,236,752 | 4,141,428,736 |
| probes 序列化前 | 80,050 | 2,063,681,000 | 4,141,428,736 |
| probes 序列化后 | 80,686 | 2,215,404,816 | 4,141,428,736 |

| 诊断堆后段 | 相对 ms | heapUsed B | maxRSS B |
| --- | ---: | ---: | ---: |
| mergeReview 前 | 78,441 | 2,244,635,496 | 4,729,819,136 |
| review 序列化前 | 79,640 | 2,320,040,688 | 4,729,819,136 |
| 摘要遍历到依赖文件前 | 79,849 | 2,408,400,960 | 4,729,819,136 |
| 依赖文件摘要后 | 81,284 | 3,324,648,368 | 5,252,169,728 |
| writePack 前 | 83,810 | 3,900,849,376 | 5,818,417,152 |
| gate 前 | 85,873 | 3,901,381,408 | 5,828,300,800 |
| gate 读依赖前 | 87,461 | 2,393,274,480 | 5,858,762,752 |
| 读成字符串后，JSON.parse 前 | 88,330 | 3,303,354,256 | 5,888,245,760 |
| 解析后 | 91,075 | 4,195,961,048 | 5,888,245,760 |
| gate 完成 | 92,432 | 3,019,496,040 | 5,888,245,760 |

原依赖文件解码后为 458,122,439 个 UTF-16 码元。仅摘要处理这一串时 heapUsed 增加 916,247,408 B，量级与另一份双字节串相符。旧 gate 全文读取和解析又分别增加约 910 MB 和 893 MB。后续复查需同时覆盖构图、序列化、哈希、写盘和加载，分开计量各段。

### 产物与边分布

只统计包目录内普通文件，共 65 个，合计 **807,101,078 B**，含 integrity.json 自身。其余 33 个文件按总量记录，避免暴露样本资源名。

| 固定路径 | B | 固定路径 | B |
| --- | ---: | --- | ---: |
| review/dependencies.json | 482,530,896 | review/sources.json | 154,879,479 |
| review/probes.json | 76,160,492 | review/ledger.json | 39,644,791 |
| review/reference.json | 12,914,176 | review/evidence.json | 9,793,702 |
| lore/index.jsonl | 7,078,446 | pack.json | 4,887,144 |
| ui/worldbook.json.gz | 2,111,896 | ledger.jsonl | 233,726 |
| state/schema.json | 80,316 | ui/regexes.json | 63,507 |
| ui/ui.json | 28,044 | rules/layout.json | 19,380 |
| integrity.json | 6,195 | ui/card.json | 5,745 |
| REPORT.md | 5,628 | rules/programs.json | 4,792 |
| core/sections.json | 3,555 | state/init.json | 1,562 |
| ui/look.json | 864 | verify.json | 728 |
| pending.json | 649 | rules/agent.json | 604 |
| openings/index.json | 504 | rules/tasks.json | 224 |
| rules/template-context.json | 102 | rules/actions.json | 3 |
| rules/functions.json | 3 | rules/mechanisms.json | 3 |
| rules/rules.json | 3 | ui/views.json | 3 |
| 其余 33 个文件 | 16,643,916 | | |

能力索引 54,737 个来源 ID，共 4,335,814 个 UTF-16 码元。probes 含 115 条覆盖记录、75 条场景轨迹、834,810 个有序事件。依赖图有 78,249 个节点、2,277,393 条边、2,112 条 unresolved。按单条边重新 JSON 序列化后累加 UTF-8 大小，不计数组标点，共 462,872,972 B，其中观察边 447,884,022 B。

| kind | 总边 | 其中 observation |
| --- | ---: | ---: |
| read | 1,645,403 | 1,641,855 |
| event | 596,506 | 595,902 |
| condition | 13,622 | 0 |
| init | 10,143 | 0 |
| override | 5,415 | 5,415 |
| write | 2,768 | 378 |
| display | 1,817 | 0 |
| order | 1,497 | 450 |
| reference | 142 | 0 |
| call | 61 | 44 |
| effect | 19 | 2 |

fact 共 33,347 条，observation 共 2,244,046 条。仅在统计时从每条 observation 去掉 caseId 与 detail，保留其余字段后以 JSON 为键得到 72,666 种组合。该数用于估计重复程度。原始 caseId、顺序、细节和每次发生的读写仍需逐条可回查。

单行 review 的 queue 实际只有 1 项，total=54,737，next=1。把各字段值单独序列化，coverage 为 10,247,411 B，context 为 8,167,405 B，links 为 2,828,133 B，queue 本身为 157,794 B。分页只切了队列。stdout 还含绝对台账路径，换目录时字节数会随路径变化。

**[未验证]** 本轮已有构建未能用默认堆完成该样本，放堆后的包仍不可用。未用该包安装、开局或验证重开。后续构建的修复效果须另记。

## [仅离线单测] 8.3 合成反例与复验入口

执行 `node scripts/probe-counterexamples.mjs` 和 `node scripts/probe-counterexamples.mjs --strict`。两次 JSONL 诊断一致，表中九组共 **40 项，4 项符合预期，36 项不符，探针异常 0**。普通模式退出 0 表示采集完整，严格模式退出 2 表示基线未通过。意外异常会记为 error 并退出 1。未知组名直接报错。每行含 id、status、actual、expected，另有 evidence 与汇总。局部复验可用 `node scripts/probe-counterexamples.mjs operations writes --strict`，其他组名见下表。

脚本通过现有 esbuild 和 inline 插件临时打包工作树的 CLI、沙箱 runner 和入口依赖。每个 probe 使用新建书库，明确要求重启处关闭引擎重新打开。使用真实 CompileDesk 子进程、AppDesk 的指定操作、编译器、引擎、SQLite、沙箱、备份与恢复路径。测试客户端提供合成卡、overlay、台账读区间、正文、操作及任务答案。未调用模型，不代表独立主笔的审读、真实玩家、浏览器、信使或 MCP 端到端行为。与上方已有构建分开计量，合成探针读到的共享类型和 gate 可能包含同期 A2 修改。

| 组名 | 输入、入口与修复前观测 | 同入口复验目标 |
| --- | --- | --- |
| publish | CompileDesk.start → finished → 续编 → job。首版 0/5，无动作。后继 5/5，含新增动作。重查首版已变成 5/5，按其包版本从 AppDesk 开局仍无动作。AppDesk 和引擎未指定版本均命中后继，首次行动提交并重启得 1。 | 首版保持 0/5，推荐命中后继，显式旧版仍可玩。后两项对照当前已成立。 |
| variables | MVU 与小白 X 的 x 分别为 55 和 0，及同为 0 的对照。读取、第二体系写 1、重启再读，两例均从 0/0 变 1/1。显式 alias 写入并重开后两路径均为 56。 | 独立体系分别为 55/0 → 55/1、0/0 → 0/1。显式映射仍应同步。 |
| audit | mergeReview 接受自报 equal、悬空来源、悬空用例，三次各计 verified=1 且完成。空对象预测也报 equal。准备后 x=7，正式 copy 得 y=7，审读却以 0 通过并判 7 为 different。原脚本与补编实际写 5/8，commit 对照仍报一次 equal，未标差异。仅改标题后原写入 5 消失。加入页面观察器后 pending=0，安装成功，首幕 commit 报 MutationObserver 错。 | 核对独立实跑证据，准备阶段和正式结果一致，区分补编前后，保留确定性写入，页面职责单独验证。 |
| members | 整卡对 view、task、schedule 的悬空引用均定位，增量 dryRun 均放过。按钮监听先加 1，声明规则再乘 2，审读 2，press 仅 1。连续追加匿名规则重开仅剩 b，计数 1/1。跨机制同名动作接受第二项后只剩第二个归属。 | 增量同样定位，按钮实得 2，匿名计数 2/1，同名冲突不得无声覆盖。 |
| operations | 余额 5，回合外扣 2，每次重启，操作号 p/p/q 得 3/1/−1，前两次回执不同。最大值 3 传 7，原卡普通判定接受，overlay 普通判定拒绝，两者排程均扣至 −2。单次跨阈的页面预览和排程在提交后均累计触发 2 次。 | 余额 3/3/1，重传取回原回执。越界不生效，余额仍为 5。两条跨阈路径各触发 1 次。 |
| writes | 旧 page.boot 后扣费至 3，新增字段为 1，另取新页，再以旧 rev 调 page.state 只改昵称。重启昵称更新，但余额回滚到 5，新增字段消失。回退、另开分支并切回的昵称隔离成立。甲组包后乙经 page.keep 写全局值 42，甲未改全局直接提交，重启键消失。 | 保留扣费、新增字段和全局键，分支继续独立。 |
| world | begin 指定 21，包未见时标 10 的天气，草稿仍旧，提交后更新。重启领取时标 1 的决定却含 10 的消息。公开记录在前合并时，乙的领取材料和按任务视角追查都含秘密。反序合并时乙连公开部分也丢失。取消后任务 cancelled，排程 waiting。隐藏决策依据后回答 retained，排程 waiting，无接替任务。 | 落笔前更新，早期决定看不到后来消息，合并顺序不改变可见范围。取消、依据失效均有明确后继状态。 |
| tasks | 两个程序非阻塞地分别发起生成，实际领取两个不同请求，均归 A 和 task-a。单程序连续等待两次，每次答 2 后重启，两个任务均 done，sum 仍为 0。整数 schema 的独立任务接受 JSON 字符串并结束。 | 分别归 A/B，重放复用前答，sum=4。类型错误可修正后再提交整数。 |
| upgrade | 整卡同编号升级时已有局部修订，rebind 因基础版本不匹配拒绝。本局值 3 和动作仍在，新增字段 7 与动作未到达。独立目录恢复仍是旧版。另测不同编号改绑，当前包可用，早期幕 packOf 返回空，备份查找旧版本时报告缺少有效的基础卡包，未生成可恢复包。 | 合流后旧修订和新动作共存，历史按原 ID 与版本读取，独立恢复相同。 |

**[未验证]** 基线 AppApi 没有 `liveEvolution.set`，脚本单列 `policy=unavailable`。旧版原有修订入口可运行，无法确认实验关闭语义。接口落地后同一脚本会按故事设置 on/off 并核对 effective，严格模式也会对缺失接口报错。真实宿主的任务接力、运行用量、浏览器回放及换版后费用保留另由集成阶段验证。
