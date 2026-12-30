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

## 活人通讯、独立生活线与通用好感对接

- **常驻活人准则与设定自动注入**：私聊与公共世界分别附带 `doc:mod:chat:guide:*` 常驻准则（`settings.rules` 优先覆盖）。私聊自动按当前角色视角从卡包 Lore 提取最多 3 条设定并剔除 `src='chat'` 自产回声记忆及与该角色无关的他人事件；公共世界可见已有好友、已有群、公开群聊与公开朋友圈及「近期刚私聊过」名单（绝不泄露 1v1 私聊正文）。
- **独立生活线（`chat_life`）**：支持 `近况 姓名｜在做 …｜小事 …｜心情 …｜避重复 …` 写入随分支回滚的个人生活切片与话题冷却词，不污染主剧情记忆。
- **跨卡通用智能好感对接（`chat_affinity` + `affinity.ts`）**：开启 `state` 且 `affinity !== 'off'` 时自动扫描真源好感字段（兼容角色字典、角色数组、扁平映射和单角色顶层字段，自动避开 `$vars` 与卡包 `derive` 派生汇总表），读取卡包上下限并通过 `engine.patchHeld` 的 `commit` 阶段结算。日常闲聊走平滑边际递减蓄力池，线上告白/灵魂深谈等重大转折走节点直通结算；支持 `smart` / `open` / `gentle` / `off` 四档、`affinityCap` 自定义上限、`affinityPath` 字段覆盖以及 `worldModel` 私聊与公共世界分模型配置。

## 一起听

- `cloud` 只经通讯面板调用。Windows 桥接程序读取网易云音乐的媒体会话，支持 `current`、`launch`、`play`、`pause`、`toggle`、`previous` 和 `next`。返回 `installed`、`running`、`session`、`title`、`artist`、`album`、`state` 和 `controls`。可用按钮由 `controls` 决定。未连接或读不到标题时不发消息。
- `Listening` 初始只预览。用户启用同步后，仅在当前会话可见且客户端处于播放状态时推送。相邻的相同标题、作者和类型只发一次。离开聊天会卸载播放器，暂停轮询，重新进入需再次开启同步。
- 音频消息使用 `{ t: "song", text, by }`。桌面播放记录带 `source: "music" | "podcast"`，只保存元数据。本地附件使用 `file`，直链使用 `url`，卡内声音按名称查找。这三种音源用 `episode: true` 表示播客。自动连播跳过桌面播放记录。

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
