# 运行时插件接口

插件随乐园书库构建。开关、设置、故事数据都独立于编译好的卡包。添加一个新的 TypeScript 实现需要重新构建乐园，使用现有插件时可以随时切换。

## 注册与作用域

1. 在 `src/mods/<id>/` 实现 `src/core/mods.ts` 的 `Mod`，在 `src/mods/index.ts` 的 `MODS` 登记。必填字段为稳定的 `id`、显示名称 `title` 和用途与开销说明 `line`。开关由框架生成。
2. 有界面时，在 `src/mods/ui.ts` 的 `MOD_PANELS` 登记同一编号。可提供 `Settings`、`drawer`（含 `Body` 和可选 `badge`）和 `Watch`。运行时关闭后，舞台移除对应抽屉与观察组件。
3. `src/shared/mods.ts` 合并内置默认值、书库偏好 `mods`、故事配置 `cfg.mods`。开关初值为关，故事层的 `on: null` 恢复跟随。设置按字段合并，只有 `defaults` 已声明且类型相符的字段生效。传 `settings: null` 清除该层设置。

## 数据流

| 时机 | 入口 | 数据和行为 |
| --- | --- | --- |
| 取包 | `mute`、`docs`、`scene` | 以草稿基点为 `at.head`。停用项以 `lore:` 或 `sec:` 标识。常驻文档 ID 以 `doc:mod:<id>:` 开头，逐幕文档以 `mod:<id>:` 开头。每段对话各自记录已读内容。 |
| 落盘 | `rp_commit_turn.mods[<id>]` → `land(at, given, turn)` | 沿用取包时的开关。此处 `at.head` 是旧幕，`turn` 是新幕。插件写入各用一个 SQLite 保存点，失败回滚本插件的写入，回执报告原因。 |
| 检索 | `recall(at, query)` | `rp_recall` 以指定分支检索。通讯记录附知情范围，延后送达的事件在送达前不进入普通检索。 |
| 推演 | `at.ask`、`task` | 工作挂到一幕，阶段名为 `mod:<id>`。插件关闭时这些待办不出现在回合包里。 |
| 界面刷新 | `view`、`stamp`、`at.touch()` | 摘要和错误进 `story.mods`。定时送达可由 `stamp` 触发，写入后调用 `touch()`。插件刷新与原卡页面重新挂载分开。 |

`tables` 提供可重复执行的建表语句。随剧情变化的行存 `born_turn`，查询前以 `story.db.useBranch(at.head)` 选中分支，联接临时表 `chain`。删除分支会按 `born_turn` 清理。旧故事可以按需建表。通讯的置顶、草稿、已读位置和收藏索引放在故事偏好 `chat:local`，展示收藏时再核对分支和撤回状态。

## 面板与独立对话

面板输入类型在 `src/shared/api.ts`，运行时校验在 `src/server/app-api.ts`。每个插件校验自己的 `op` 和 `input`。

| 操作 | 输入 | 返回 |
| --- | --- | --- |
| `mod.set` | `{ story?, mods: { [id]: { on?, settings? } } }` | 成功返回 `null`。省略故事编号时写书库默认值。 |
| `mod.call` | `{ story?, mod, op, input? }` | 有故事编号时调用 `panel`，省略时调用 `shelf`。返回 JSON。 |
| `mod.ring` | `{ story, mod, fresh? }` | 信使投递结果 `Carried`。 |
| `writer.models` | `{ refresh?: boolean }` | 当前账号的 `{ defaultId, families }`。每个系列返回 `id`、`name`、`defaultId` 和 `variants`。每个可选组合为 `{ id, effort, label }`，不支持单独设置思考强度时后两项为空。 |
| `writer.list` | `{}` | `talks` 是最近对话，`models` 是历史记录，`lastModel` 是上次正文或续接实际使用的模型。 |
| `rp_mod` | `{ story?, mod, op, text?, id?, files? }` | 由 `tool` 接收，返回文字或带图结果。后台使用带订单序号的故事编号。 |

信使的 `/models` 调用宿主的 `LanguageServerService.GetAvailableModels`。手动刷新传 `forceRefresh: true`。从 `response.agentModelSorts[].groups[].modelIds` 依次取出对话模型，排除 `models` 中禁用和内部条目。只用 `groupedModels` 标注清单内已有的组合。面板把具体组合的 `id` 写入 `ui.writer.model` 或 `writer.set.model`，通过 `CreateConversation.model` 或 `agentapi send-message --as-user --model` 投递。读取失败时显示原因。旧版自动档位仍兼容。自动新开、手动新开和重试创建主笔对话前均核对具体型号，失效时保留口令并要求重选。

`writer.lastMain` 只保存上次正文或续接回执中的实际型号。升级时从旧回执中读取，之后同一对话里的推演不会覆盖它。

插件调用 `at.ring()` 后，`aide.brief` 返回本次资料或 `null`。后台对话以 `<故事编号>/<插件编号>` 单独绑定，序号区分不同任务。状态依次为 `out`、`taken`、`idle`。资料按页交付，`about` 保存任务对应的上下文，回写以任务发起时的分支为准。处理期间到达的新事件可接在同一次工作中。关闭插件会撤销尚未完成的后台任务。

通讯通过 `aide.recipient(at)` 先选本次知情视角，再用同一视角的已读记录生成资料。切换视角时分别保存对话归属、任务依赖和文档批次，仍只保留一个活动订单。旧存档能从唯一的已完成订单回执确认对话时，首次接回会补发完整资料。复用前核对所属故事、分支、资料依赖和宿主状态。对话被删除或归档后新开时也会重新交付完整资料。通讯不再按累计估算字数换对话。

`at.ring(delayMs)` 将同一故事、同一插件的连发合并，提前派发时撤销原定通知。群消息依次交给各收件人，进行中的订单可直接接续同一人的新消息。手动将通讯口令贴到主笔或其他角色的对话时，钩子终止这次领取，原口令仍可在正确的对话里使用。

通讯的 `open` 返回可见快照，`lines` 按会话、检索词和游标读取历史，`send` 写入消息，`queue` 写入音频分享。连发合并通知通讯后台。朋友圈的可见范围、评论和点赞在服务端筛选。原卡兼容模式按卡号和版本保存，`omitPanels` 只影响原卡页本次挂载。导入可传 `{ records, fields: { sender, peer, text, clock } }`，无消息编号时按相同记录的出现次序区分连续气泡。

## 活人通讯、精确模型、连发合并与通用好感对接

- **精确模型与思考强度**：信使在岗时，通讯设置的「私聊模型」与「世界 / 群聊模型」均直接接入 `ModelPicker` 选择宿主当前账号的精确模型 ID 与思考强度（留空分别跟随主笔模型 / 私聊模型）。
- **连发防抖与打字续期**：`settings.delay` 默认 8 秒（可配 0–60 秒），发送消息后等待合并，期间继续在输入框敲字（`local.typing`）会自动顺延计时器，也可点「立即发」（`flush`）立刻触发；语音通话仍走即时派发。
- **常驻活人准则与设定自动注入**：私聊与公共世界分别附带 `doc:mod:chat:guide:*` 常驻准则（`settings.rules` 优先覆盖）。私聊自动按当前角色视角从卡包 Lore 提取最多 3 条设定并剔除 `src='chat'` 自产回声记忆及与该角色无关的他人事件；公共世界可见已有好友、已有群、公开群聊与公开朋友圈及「近期刚私聊过」名单（绝不泄露 1v1 私聊正文）。
- **独立生活线（`chat_life`）**：支持 `近况 姓名｜在做 …｜小事 …｜心情 …｜避重复 …` 写入随分支回滚的个人生活切片与话题冷却词，不污染主剧情记忆。
- **跨卡通用智能好感对接（`chat_affinity` + `affinity.ts`）**：开启 `state` 且 `affinity !== 'off'` 时自动扫描真源好感字段（兼容角色字典、角色数组、扁平映射和单角色顶层字段，自动避开 `$vars` 与卡包 `derive` 派生汇总表），读取卡包上下限并通过 `engine.patchHeld` 的 `commit` 阶段结算。日常闲聊走平滑边际递减蓄力池，线上告白/灵魂深谈等重大转折走节点直通结算；支持 `smart` / `open` / `gentle` / `off` 四档、`affinityCap` 自定义上限与 `affinityPath` 字段覆盖。

## 一起听

- 一起听采用**邀请同意制、真听音频采样与持续陪伴会话**：玩家从网易云音乐、本地音频、卡内音频或直链发起 `listen.invite` 后，聊天区只发出一条一起听邀请卡片，等待对方用 `一起听 姓名｜同意｜附言`（或 `婉拒`）回应，同意附言会直接作为真实对话气泡送出；进入 `active` 后，顶部常驻双人头像与实时累计计时陪伴条，切歌、换集或暂停/播放均通过服务端 `listenHub` 与 `listen.track` 静默更新当前曲目，**绝不往聊天里刷出新气泡或程序提示**，也不受窗口最小化或切走页面影响。
- **真实音频收听（默认开启，可在设置关闭）**：本地音频直接将真实文件路径递给后台角色用读文件工具听全曲；网易云音乐在 Windows 10 (20348+) / Windows 11 上使用原生 WASAPI 进程回环（`PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE`）**仅捕获 `cloudmusic.exe` 进程树输出**（完全隔离其他应用声音），后台维护 25 秒轻量 16kHz 单声道环形缓冲，需要回应或定时陪听时瞬时落盘切片并写入简报供角色真正听完再评价；无音频样本时严禁凭歌名编造旋律或唱腔细节。
- **定时陪听搭话（默认每 5 分钟，可配关闭 / 3 / 5 / 8 / 12 分钟）**：仅当一起听进行中、音乐正在播放且久未发言时由服务端静默唤醒一次，角色可按真实听感自然冒 1~2 句，也可写 `一起听 姓名｜继续` 安静陪伴。玩家主动点「结束一起听」时毫秒级停止捕音与计时器、清理临时切片，并通知对方自然收尾一句（取消未同意的邀请则不打扰对方）。
- 保留 `queue` 单曲分享（勾选「仅分享单曲到聊天」）与音频消息 `{ t: "song", text, by }` 兼容。

## 通讯主题

主题包为 UTF-8 JSON，字段是 `spec: "paradise-chat/v1"`、`name`、`css`。书库偏好的 `chat.settings.skins` 保存自定义主题，`skin` 保存所选 ID，空串表示唯一的默认主题。预览作用域为 `.pt-chat-sample`，应用作用域为 `.pt-chat-app`。支持直接导入 CSS，也可经工坊解析器转换可识别的酒馆主题颜色和常用气泡选择器。酒馆扩展脚本和工坊外壳布局不属于通讯主题格式。

```css
:scope {
  --pt-chat-blue: #295fe5;
  --pt-chat-bg: #f3f5f9;
  --pt-chat-surface: #ffffff;
  --pt-chat-ink: #162033;
  --pt-chat-muted: #57667d;
  --pt-chat-line: #e4e8ef;
  --pt-chat-own: var(--pt-chat-blue);
  --pt-chat-reply: var(--pt-chat-surface);
}
.pt-chat-bubble { border-radius: 16px; }
```

## 回归

`npm run typecheck`、`npm test`、`npm run e2e`。单独检查插件时，先运行 `npm run build`，再运行 `node tests/e2e/run.mjs chat mods art`。浏览器用例共用同一构建和截图目录，运行时不要并行重建。Windows 上已打开网易云并能看到系统媒体信息时，可以在运行前设置 `$env:PT_TEST_NETEASE='1'` 加跑真实客户端只读用例。浏览器使用临时书库和模拟宿主。
