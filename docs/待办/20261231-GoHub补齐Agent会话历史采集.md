# 2026-12-31 Go Hub 补齐 Agent 会话历史采集（手机/网页「消息不全」根因）

- 状态：**Codex 首批已完成并于 2026-12-31 10:50 灰度上线生产（PID 2140，随 PR#26 栈 `db0d572`）；豆包/如意/WorkBuddy 采集为第二批待办，真机视觉复验待用户确认**
- 关联：PR#25 `feat/go-hub-codex-lease`（`mobilehost` 只读旧 SQLite + 手机 RPC）、PR#26 `feat/go-cloud-sync`（云端 push/pull，已并入采集器）；同目录 `20261231-Go云端会话同步push-pull.md` 第 9–10 节；上线与验证证据见 `docs/修复记录/20261231-GoHub手机会话同步与Codex历史采集.md` 第八节。
- 登记时间：2026-12-31 09:25（CST）
- 最新进展（10:55）：`feat/go-session-sync` 4 提交（`8031e8e/c095c65/894c2f5/9b40579`）并入 PR#26（merge `db0d572`）。`sessioncollect` 移植 parser v6 Codex rollout 采集，`mwAgentSessionsSync` 接真实全量同步，详情 refresh/下拉触发定向同步（18s best-effort）+ anchor 增量 + 工具块，toggle 双写开关；31 测试 + race + 生产库副本两轮真数据 PASS。生产切换：备份二进制 `~/.compere/bin/compere-hub-go-mobile.bak-cloudsync-ef4bbbb-20261231-105018`、库副本 `/tmp/cs-verify/deploy/pre-deploy.sqlite`，停 Electron 68765 后按原参数重启；稳态 15s 一轮、`last_sync` 周期刷新、无锁错误、relay onlineHosts=1。**待办剩余**：① 真机复验 c6c1 详情/立即同步/下拉增量/工具块；② 豆包 `--list/--export`、如意/WorkBuddy 采集（非 codex 当前显式 unsupported，禁止假 ok）；③ 子代理双 session_meta 碰撞对 `01a2a6b3/01a2a6e0` 同 id 覆盖且每轮重写（Node 同病），按 `session_id`/`parent_thread_id` 合并分组或入 fork 黑名单；④ 2 个历史 seq 缺口会话（`01a2ac31`、`01a2b16b`）数据核查；⑤ PR#25/#26 评审合并后清理 `feat/go-session-sync` 分支与对应工作树（仅本机作者身份）。

## 1. 症状

- 真机 `33325df`（Compere 1.3.45/251，经生产 relay）打开 Codex 会话「ADP｜总统筹（接管）」`codex:01a2c6c1-d386-7202-a68e-a7cbcbab4e98`，详情只到 **12-30 23:36 的第 75 条**（`<turn_aborted>`），看不到当天早上的后续问答与 D13 发版过程；用户反馈「手机上看到消息不全」。
- 网页云端控制台 `https://ah-relay.kfxh.work/cloud/` 看到的也是同一冻结快照（云端只搬运本地库已有内容）。

## 2. 根因（已用库/rollout/代码三方证据确认）

1. **Go 守护进程 PID 99190 只接管「手机接入 + relay + 云端同步 + Codex 锁路由/适配器 + 如意 MCP」，没有移植 Agent 会话历史采集。** `hub-go/internal/` 仅有 `api/branchstore/codexadapter/codexlock/codexroute/config/mobilehost/runner/ruyiacp/ruyimcp`；全仓非测试代码中唯一写 `mw_agent_message` 的是 `mobilehost/store.go`（手机发消息时的本地回执插入），没有任何 Codex rollout 解析、豆包 `--list/--export`、如意/WorkBuddy 导入或定时 syncer（`cmd/hub/main.go` 无 sync/watch/export/rollout 接线，`--help` 也无对应一次性命令）。
2. 历史采集原本由 **Node/Electron 桌面**完成：`src/agent-session-syncer.mjs`（定时/增量）、`src/codex-session-watcher.mjs` + `src/codex-sessions.mjs`（rollout 监听/重解析、线程分段合并、工具块、置顶/fork 黑名单、source 签名）、`src/agent-session-chat.mjs` 的 `syncAll()`（Codex + 豆包 `--list/--export` + 热同步）。
3. 08:31 Node 桌面收到 SIGTERM 退出、08:36 起纯 Go 宿主上线后，`~/.compere/agenthub.sqlite` 的消息导入冻结：全库 `max(mw_agent_message.at)` 停在 **12-31 00:43:48**，Codex 类型停在 12-30 23:36:18（`synced_at` 最晚 00:46:24）。
4. 手机经 Go `mwAgentSession` 读同一个 SQLite；`mobilehost/store.go` 的 `messages()` **无 LIMIT/分页截断**（`fromSeq>0` 走 `seq>=?` 增量，否则全量 `ORDER BY seq`，`total=COUNT(*)`），所以「不全」不是手机丢消息或 RPC 截断，而是**库里就缺**。
5. **误导性缺陷**：`mobilehost/service.go` 中 `mwAgentSessionsSync` 是空实现，直接返回 `{ok:true,synced:true,syncedAt}`，手机点「立即同步」会提示成功但不采集；`mwAgentSessionOpen/Continue` 也只走只读 `sessionDetail`，不触发单会话增量。

### 2.1 手机端「刷新」到底触发了什么（2026-12-31 对照 Android 1.3.45 源码 + Go PR#25 核对）

**结论：当前 Go Hub 下，手机任何刷新都不会让 Hub 去拉取/解析智能体会话；要么只读本地 `mw_agent_*`，要么命中假同步空壳。**

| 手机操作 | 发出的 RPC（客户端位置） | Go 处理（`mobilehost/service.go`） | 是否拉智能体会话 |
| --- | --- | --- | --- |
| 列表下拉刷新；列表每 4s 轮询；回前台/重连后重载 | `mwAgentSessions`（`SessionsFragment.kt:335`、`:112-117`、`:771-779`、`:1055`） | `listSessions` → `Store.ListSessions` 只读 `mw_agent_session`（`:59-60`、`:106-115`） | 否 |
| 进会话详情；详情轮询（活跃 1.3s/空闲 4s，`SessionDetailActivity.kt:166-171,1226`）；详情下拉/状态条重试（带 `refresh`/`forceRefresh`，`:280-287,1432-1443`） | `mwAgentSession`（可带 `fromSeq` 增量、`refresh`、`forceRefresh`） | `sessionDetail` 只取 `id/fromSeq/includeTools`，**忽略 `refresh/forceRefresh`**，`Store.GetSession` 只读（`:61-62`、`:117-125`） | 否 |
| 旧版打开/继续 `mwAgentSessionOpen`/`mwAgentSessionContinue` | 安卓仅在 `doubao/workbuddy/ruyi` 且消息为空时调 `mwAgentSessionOpen`（`SessionDetailActivity.kt:1527-1535`）；Codex 不调 | 与 `mwAgentSession` 同一只读 `sessionDetail`（`:63-64`）；Node 版此处会触发单会话导出，Go 未移植 | 否 |
| 顶栏/「我的」页「立即同步」 | 先 `mwAgentSessionsToggle(enabled=true)` 再 `mwAgentSessionsSync`（`MainActivity.kt:267-275,355-373`；`ProfileFragment.kt:76-77`） | `toggleSessions` 只写设置项 `agent_sessions_enabled`（`:83-84,209-219`）；`mwAgentSessionsSync` 直接回 `{ok:true,synced:true,syncedAt}`（`:81-82`），不采集；手机却弹「会话同步完成」 | **否（假成功）** |
| 已读/置顶/改名/发送 | `mwAgentSessionMarkRead/Pin/Rename/Send` 等 | 写本地状态/回执；`Send` 走 codex/ruyi runner 发消息，不是历史采集 | 否 |

补充：

- 手机刷新期间唯一的写库是已读回执 `mwAgentSessionMarkRead`（更新 `last_read_seq`）等状态，不涉及拉历史。
- Go 云同步每 60s 的 pull 是从公网中继拉**云端镜像**写 `mw_cloud_*`（供网页/跨机），与手机读取的 `mw_agent_*` 严格隔离；它不会从本机 Codex rollout/豆包 CLI 采集，也不直接补手机会话列表。
- 因此手机刷新只能读出「采集器已写入 `agenthub.sqlite` 的行」；库不更新，刷多少遍都一样。当前唯一采集来源是 Electron PID 68765 内的 Node syncer。
- 要让「手机刷新/立即同步」真正触发拉取：把采集器移植进 `hub-go`，`mwAgentSessionsSync` 接真实 `SyncAll` 并返回计数、`mwAgentSessionOpen/Continue` 与 `refresh/forceRefresh` 接单会话增量；未就绪前 `mwAgentSessionsSync` 至少返回 `501 not_implemented`，禁止假 `ok`（见第 6 节）。

## 3. 缺口量化（目标会话）

- 原始 rollout `~/.codex/sessions/2026/12/30/rollout-2026-12-30T19-42-01-01a2c6c1-….jsonl` 在排查时仍被 Codex 桌面实时追加（mtime 09:16→09:21，1.83MB→4.21MB）；其中 `response_item/message` 共 **146 条**（user 49 / assistant 88 / developer 9），23:36 库截止后新增 **69 条**（含 developer 上下文；真实 user/assistant 约 62 条，覆盖 09:03–09:15 的 D13 决策、`A` 确认、后端合并 `!130` 合并提交 `9dcec901` 等）。
- 补采后库内该会话 **137 条 = 49 user + 88 assistant**（developer 按既有规则不入库），与 rollout 完全对齐。

## 4. 临时处置与验证（2026-12-31 09:16–09:29，未改 Go 代码、未重启 PID 99190）

- 09:16:50 一个 Compere Electron 桌面实例启动（PID 29556，可执行文件来自主工作树 `/Users/binny/workspace-sdd/agenthub-desktop` 的 `node_modules/electron`，`--remote-debugging-port=9222`；其 cwd 未在退出前留存），内置 Node syncer 自动补采；该实例约 09:24 前退出。
- **09:24 起的常驻采集进程是另一恢复会话拉起的 Electron（主进程 PID 68765、node 启动器 68763）**：cwd `/Users/binny/worktrees/wt-agenthub-desktop-restore-ux`，分支 `feat/cloud-resume-guided` @ `6e0c522`（== origin/main，PR#24 合并提交），环境变量 `AGENTHUB_MOBILE_LAN=0 AGENTHUB_MOBILE_RELAY=0`（不占 43821、不接中继 host），并在进程内关闭了 Node 云同步（避免与 Go 双写；注意 Go 会回写 `cloud-sync.json` 的 `enabled=true`，重启该 UI 后需再次确认其云同步未自启）。其本地会话 syncer 仍在运行，是当前唯一的历史采集来源。
  - 目标会话 75 → **137（09:21 补采对齐 rollout）→ 138（09:29 仍在增量）**；全库消息 32216 → 32284（Codex 仍在写）；会话 `source_size/synced_at` 随文件更新。
  - Go 云同步 60s 循环随后把增量推上云：服务端 `sessions 1193→1197`、`messages 32260→32325`，`lastSyncAt=09:24:23`，`cloud-sync.json` 的 `lastError=""`、`lastPushAt` 推进；幂等无重复。
  - 手机 Compere 列表（09:22 截图）已显示该会话 `12-31 09:21`、角标 **137 条**、预览为「后端合并请求 !130 已合并，合并提交为 9dcec901…」，证明手机经在线宿主读到补采数据；详情页返回列表重进或下拉刷新即可加载全量（Go 无截断，Android 端首屏 80 条后用「查看更早」本地展开）。
- 并发与端口：Go 仍持有 `*:43821`（LAN/WS）与 `127.0.0.1:43840`（本地 API），中继 host 仍是 `cb9b7f18`、`onlineHosts=1`（Electron 因 `MOBILE_RELAY=0` 未接管中继 host，无 4009 顶替）；Node 43819 未监听。
- **SQLite 写锁竞争（重复出现、可自愈）**：09:17:26 `database is locked (517)`、09:27:24 `database is locked (5) (SQLITE_BUSY)`，均发生在 Go 云同步 pull 写云端镜像/游标与 Electron syncer 大批量写 `mw_agent_message*` 并发时；下一轮 60s tick 自行恢复，未见数据损坏或重复（WAL + 服务端 `deviceId+originId+seq` 幂等）。这是第 6.4 条并发健壮性改造的直接证据。

## 5. 当前风险与使用约束

- **Electron 桌面一旦退出，历史采集再次停止**，手机/网页会重新停更（Go 不会补采）。在 Go 采集落地前，需要保持一个 Node/Electron 采集进程常开，或接受手动开桌面补采。
- 当前常驻 Electron（restore-ux）已由并行恢复会话在进程内关闭 Node 云同步并禁用手机 LAN/relay，云同步以 Go 单循环运行（09:24 后云端推进节奏与 Go 60s tick 对齐可佐证）；但 Go 会回写 `cloud-sync.json` 的 `enabled=true`，若该 Electron 重启，需重新确认 Node 云同步未自启，避免双循环共享 `cloud_pull_cursor`。已观测的 `database is locked (517)/(5)` 是 Go 云同步写与 Electron 采集写同库竞争，虽自愈且服务端幂等，仍需按第 6.4 条加 `busy_timeout`/短事务重试。
- 排查期间手机前台被切到第三方 App（`com.wind.iosstore`，Apple ID 验证码页；此前还有 `dev.idroid.panel`），**未对该页面做任何点击/输入**；手机 UI 复验在用户切回 Compere 后继续。

## 6. 永久方案（Go 侧，建议开新分支/PR，基于 PR#25 并在 PR#26 合并后 retarget）

1. **Codex 采集器 Go 化**：移植 `src/codex-sessions.mjs` 的 rollout 扫描/解析（mtime+size 签名缓存、同线程多段文件分组合并、最近窗口截断、tool blocks/meta、`source_signature`、parser version 自愈、置顶与 fork 影子黑名单），以及 `src/codex-session-watcher.mjs` 的文件监听 + 定时兜底；写入 `mw_agent_session/message/tool_block`，保持 `external_id`/`seq`/`kind`/`meta` 与 Node 完全兼容（含 `local:` 本地消息保留与 role+body 去重）。
2. **豆包/如意/WorkBuddy 采集**：移植 `agent-session-chat.syncAll()` 中豆包 `--list/--export`（含 `checkedAt` TTL、`sourceUpdatedAt` 口径、单飞去重）、如意本地历史、WorkBuddy 只读列表；CLI 调用走无 shell spawn + 超时/进程组约束。
3. **接线与 RPC**：把 `mobilehost/service.go` 的 `mwAgentSessionsSync` 接到真实 `SyncAll`（返回计数），`mwAgentSessionOpen/Continue` 触发单会话增量；在采集器未就绪前，`mwAgentSessionsSync` 至少返回明确的 `501 not_implemented`，**不得返回假 `ok`**。
4. **并发健壮性**：统一 SQLite `busy_timeout`（建议 ≥5000ms）与写事务短事务/重试，避免与外部采集器或云同步竞争 `database is locked (517)`；WAL 下读连接只读、写连接单飞。
5. **调度与开关**：复用 `cloud-sync.json` 同级配置或新增 `agent-sync` 段（interval、enabled、外部 CLI 路径），默认与现有 `agent_sync:auto_interval_ms` 语义对齐；提供 `--sync-sessions-once` 一次性补采命令便于运维。
6. **测试与验收**：`hub-go` 单测用临时 `CODEX_HOME`/假 rollout/假 CLI 覆盖多段合并、增量、置顶/fork 过滤、去重、锁重试；真机 `33325df` 验收：长会话进详情可展开全部、点「立即同步」有真实计数、断网/锁屏重连后增量补齐、云端控制台同步可见；并验证与 Go 云同步 60s 循环并发无持续锁错误。

## 7. 临时兜底（Go 采集上线前）

- 保持当前 Electron 桌面（09:24 起为 `~/worktrees/wt-agenthub-desktop-restore-ux` @ `6e0c522`，需保留 `AGENTHUB_MOBILE_LAN=0 AGENTHUB_MOBILE_RELAY=0` 并确认进程内云同步关闭）常开，由其 syncer 采集；该实例本属恢复 UX 临时用途，退出后需另起采集进程。或在服务器/本机用无头 Node 跑一次性 `openMw(<home>/agenthub.sqlite).syncAgentSessions()` / `createAgentSessionChat(...).syncAll({notifySummary:false})` 定时补采（仍依赖 Node，仅作过渡）。
- Go 云同步可独立 `--cloud-sync=off` 关闭而不影响手机 RPC/relay；回滚 Go 二进制仍按 `20261231-Go云端会话同步push-pull.md` 第 7 节备份路径执行。
