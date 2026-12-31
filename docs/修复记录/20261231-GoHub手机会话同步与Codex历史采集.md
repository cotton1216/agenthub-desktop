# 2026-12-31 Go Hub 手机会话同步与 Codex 历史采集

> 分支：`feat/go-session-sync`（base `feat/go-hub-codex-lease` @ `6be8570`，PR#25 栈）
> 提交：`8031e8e` 采集器包 → `c095c65` mobilehost 接线 → `894c2f5` main 装配
> 状态：**代码与测试完成、生产库副本真数据验证通过；尚未替换线上二进制、未重启 PID 99190**。线上仍由旧 Go 二进制 + Electron PID 68765 内置 Node 采集器兜底。

## 一、症状

- 手机 Compere 1.3.45（251）打开「ADP｜总统筹（接管）」（`codex:01a2c6c1-d386-7202-a68e-a7cbcbab4e98`）详情，消息停在 75 条（12-31 00:46 前后），而 Codex 桌面/rollout 已持续产生新消息；手机列表角标与详情条数不一致。
- 手机点「立即同步」提示成功（Toast「会话同步完成」），但详情仍缺消息。
- 用户追问：**「手机端刷新，会触发 hub 拉取智能体的会话吗？」**

## 二、根因（已用库、rollout、源码三方证据闭环）

1. 12-31 08:31 Node/Electron 桌面退出，08:36 起纯 Go 守护进程 PID 99190 接管手机 RPC/relay/LAN、云端 push/pull、Codex 锁路由与如意 MCP，但 **Go 版没有移植会话历史采集器**。`~/.compere/agenthub.sqlite` 的 `mw_agent_message` 导入一度冻结。
2. 手机端刷新动作本身**不会**触发外部采集。Android 1.3.45 的三条入口最终都打到 Go：
   - 「我的 → 立即同步」/列表页同步按钮 `MainActivity.triggerSync`：先 `mwAgentSessionsToggle{enabled:true}`（25s）再 `mwAgentSessionsSync`（120s），只判 `res.isSuccess`，成功即 Toast 并 `dispatchData("synced")`，不读响应字段。
   - 会话详情首次进入/下拉刷新：`mwAgentSession` 带 `refresh`（下拉还带 `forceRefresh`）、`fromSeq`、`anchorExternalId`、`includeTools`；普通 4s 轮询不带 refresh。
   - `mwAgentSessionOpen` 仅豆包/如意/WorkBuddy 且列表空时调用，**Codex 不调 Open**。
3. 旧 Go 实现里 `mwAgentSessionsSync` 是空壳，直接返回 `{ok:true,synced:true}`（假成功）；`mwAgentSession` 只读 SQLite。`Store.messages()` 无 LIMIT，因此**不是手机分页/缓存丢消息，而是库里缺数据**。
4. 09:16 起 Electron PID 68765（`wt-agenthub-desktop-restore-ux` @ `6e0c522`，`AGENTHUB_MOBILE_LAN=0 AGENTHUB_MOBILE_RELAY=0`）内置 Node syncer 自动补采，目标会话 75 → 144 → 149 → 154 条并继续增长；补采期间 Go 云同步写与 Electron 采集写同库竞争，09:17/09:27 出现两次 `database is locked (517)/(5) SQLITE_BUSY`，下一轮自愈。

### 手机刷新 → Hub 行为核对（改造前）

| 手机动作 | RPC | 旧 Go Hub 行为 | 是否拉取 Codex |
| --- | --- | --- | --- |
| 列表「立即同步」 | `mwAgentSessionsToggle` + `mwAgentSessionsSync` | 写全局开关；Sync 空实现返回 ok | 否（假成功） |
| 进详情/下拉刷新 | `mwAgentSession`（refresh/forceRefresh） | 只读库，refresh 参数被忽略 | 否 |
| 普通轮询（活跃 1.3s/空闲 4s） | `mwAgentSession`（无 refresh） | 只读库 | 否 |
| 列表轮询 | `mwAgentSessions` | 只读本地表 | 否（设计如此，外部同步由后台调度） |

## 三、改动

### 1. 新包 `hub-go/internal/sessioncollect`（仅标准库 + `modernc.org/sqlite`，无环）

严格移植 Node `src/codex-sessions.mjs` 与 `src/mw/agent-sessions.mjs` 同步主流程（`PARSER_VERSION='6'`）：

- **发现与解析**：rollout 目录递归发现（500/2000 文件池、20MB 阈值走 8MB 尾读、256KB 头读）；JSONL 解析：developer 丢弃、`environment_context` 剥离、reasoning 挂到 assistant `meta.blocks`（reasoning 在前）、function_call/custom_tool_call 与 output 工具事件、光栅图片魔数校验（拒 SVG/`javascript:`）、密钥脱敏、噪声标题过滤与 80 字标题截取、RFC3339/epoch 时间解析。
- **多段合并**：同线程（文件名 UUID 分组，双 UUID fork 名取第一个）跨天/压缩分段按 startedAt/mtime 排序合并、消息与工具事件去重；签名 = 组内文件按路径排序后 `absPath:mtime:size` 以 `|` 连接，与 Node 完全一致。
- **只读索引**：`state_N.sqlite` 与 `sqlite/codex.db` 的 `local_thread_catalog` 读取置顶/标题；`codex-fork-branches.json` 的 `__knownForkIds` 与各条目 forkId 黑名单（命中跳过并清理库内会话）。
- **写库语义**：签名未变且 parser 版本未过期时只更新标题/置顶（`pin_manual=1` 保护、上游改名走 `resolveTitleState` 状态机）；否则短事务全量 `DELETE` + 按 seq 1..N 重写；`UPSERT` 不覆盖 `last_read_seq`、不覆盖手动置顶；工具块旁表每会话最后 400 条、content 截 5000、name 截 120，输出 camelCase。
- **本地行保留**：`local:` 行三重去重（角色+trim 正文多重集、`local:turn-live-*` 前 24 字前缀双向模糊、30 分钟幽灵清理；handoff/receipt/progress 卡片保留），`mergeLocalInTime` 按 `at` 归位且不重排远端相对顺序。
- **并发与调度**：单飞信号量 + 后台 tick（间隔取 `mw_setting: agent_sync:auto_interval_ms`，允许 0/5000/15000/60000/300000，缺失默认 5s；0 暂停后台但手动 RPC 可用）；`busy_timeout` + 短事务 + `SQLITE_BUSY` 6 次指数退避重试；启用判定同时检查 `agent_sync:codex:enabled` 与 `agent_sessions_enabled`（缺失视为开）。
- **DDL 安全**：`NewWithDB` 先查 `sqlite_master`，仅当 `mw_agent_session` 不存在时才 `EnsureSchema`；生产库已有表结构，**跳过任何 DDL**，避免与 Electron 写者争锁。

### 2. `internal/mobilehost` 接线

- 新增 `SessionSyncer` 接口与 `Service.Syncer` 导出字段（不改 `NewService` 五参签名）。
- `mwAgentSessionsSync` 接真实 `SyncAll`：未装配返回 `-32003`，`DisabledError` 映射 `-32003`，其它错误 `-32004`，成功响应补 `ok:true,synced:true`（Android 只判 `isSuccess`，旧字段保留）。
- `mwAgentSession` 详情分别解析 `refresh`（`refresh`/`sourceRefresh`）与 `forceRefresh`（`forceRefresh`/`force_refresh`，因 `boolParam` 命中第一个键即返回，不能合并调用）；仅 `agent_type=codex` 时 best-effort 调 `SyncSession`，**18s 超时**（手机详情 RPC 25s），失败只回 `warning` 不阻断读库，对齐 Node `openSession`。
- 新增 `GetSessionWithAnchor`：anchor（`seq==fromSeq` 消息的 `external_id`）不匹配或缺失时 `incremental=false, historyRewritten=true` 并回全量；匹配时 `seq>=fromSeq` 增量（Android overlap 50，`fromSeq=maxSeq-50+1`，锚点消息真实存在）；`includeTools=true` 返回 `toolBlocks`（`seq/blockType/callId/name/content/isError/at`，`isError` 为 bool）与 `toolBlocksCount`。
- `mwAgentSessionsToggle` 同时写 `agent_sync:codex:enabled` 与 `agent_sessions_enabled`：Node `setAgentSync` 只写前者，而 Go 采集器两个键都检查；手机「立即同步」先 toggle 再 Sync，只写全局键会在全新库/曾关闭 Codex 同步时被禁用判定挡住。
- `Store.Rename` 修正为只改 `title` 与 `title_manual=1`，不再写 `title_source='mobile'`（否则下次采集因 incoming≠source 覆盖手机改名），并清洗控制字符。
- `Store.WriteDB()` 暴露 rw 连接供采集器复用（`ownsDB=false`，不另开写连接）。

### 3. `cmd/hub/main.go`

- `--session-sync`（默认 true）、`--codex-sessions-dir`（默认 `$CODEX_HOME/sessions` 或 `~/.codex/sessions`）。
- mobile-host 块用 `legacyStore.WriteDB()` 构造 collector 注入 `mobileService.Syncer`，`go collector.Run(ctx)` 后台调度，`defer Close()`；初始化失败仅日志，不影响手机读库。

## 四、验证

### 自动化（`/opt/homebrew/bin/go` 1.24.3 + GOTOOLCHAIN=auto，实际工具链 go1.26.0）

- `gofmt -l .` 无输出；`go vet ./...` 通过；`go test -count=1 ./...` 全部包通过。
- 两个相关包 31 个顶层测试用例全过，`go test -race` 对 `sessioncollect`/`mobilehost` 通过。
- `sessioncollect` 单测覆盖：UUID 文件名、角色过滤/reasoning 挂接/工具事件、environment 剥离与噪声标题、图片光栅校验拒 SVG、脱敏、列表 limit/排序、尾读、首采+工具块+设置、签名跳过、追加增量、多段合并、local 去重/幽灵/时间归位、fork 清理、state 置顶标题+手动保护+上游改名、双开关禁用、定向同步+防抖。
- `mobilehost/sync_test.go` 覆盖：Sync RPC 成功/未装配 `-32003`、详情 refresh 仅对 codex 触发且 force 透传、错误 anchor 降级全量、正确 anchor 增量、工具块 camelCase、toggle 双写、ruyi refresh 不触发 Codex 采集。

### 生产库副本真数据验证（不碰生产库、不碰真实 `~/.codex` 写）

- 用 Python `sqlite3` backup API 对 `/Users/binny/.compere/agenthub.sqlite` 做一致性副本到 `/tmp/cs-verify/prod-copy.sqlite`（不直接拷 WAL 三文件）；`CODEX_HOME` 指向真实 `~/.codex` 但 rollout/state 均只读，副本库可写。
- 门控测试 `TestVerifyAgainstProductionCopy`（默认 skip，需 `CS_VERIFY_DB`）连跑两轮：
  - 130 个 rollout、116 个分组；首轮 114 签名跳过，目标会话 `codex:01a2c6c1-…` 重写/校验为 **154 条连续 seq 1..154、400 个工具块**，标题 `ADP｜总统筹（接管）` 保留，末尾消息与线上实时对话一致。
  - 第二轮目标会话签名跳过（`syncedCount=0`），条数不漂移；定向 force 同步绕过 3s 防抖但仍签名跳过。
  - 153 个 codex 会话 `message_count` 与实际行数全部一致；仅 2 个历史会话（`01a2ac31…`、`01a2b16b…`，均为 Electron 早期写入、签名未变被跳过）存在 seq 缺口（2,3,5,6），非本次重写产生，不影响读取。
  - 全程 `errors=[]`。
- 副本中发现的**已知上游边界**（与 origin/main `6e0c522` 及 Node `6be8570` 行为一致，非本次回归）：Codex 子代理 rollout 可能含两条 `session_meta`（先子线程 id+父 `session_id`，后父线程 id），文件名 UUID 与最终 `externalId` 不同，导致两个文件名分组写同一 session id 并在每轮重写（生产库 `codex:01a2a6b3-5bb1…` 当前即被子代理文件 `…01a2a6e0….jsonl` 覆盖为 6 条）。后续按 `session_id`/`source.subagent.parent_thread_id` 合并分组或纳入 fork 黑名单处理。

### 未做的验证（部署前必须补）

- **未替换** `~/.compere/bin/compere-hub-go-mobile`，**未重启** PID 99190；未做真机详情页最终视觉复验（此前真机前台被切到 Apple ID 验证码页，未输入任何验证码，此后不得操作 `com.wind.iosstore`/`com.ipadownload`/`dev.idroid.panel`）。
- 未验证与 Electron PID 68765 并行写库的长期锁竞争表现；上线切换时应先停 Electron 采集器/桌面，再启动新二进制。

## 五、风险与回滚

- **风险 1：与 Electron 并行写同库触发 SQLITE_BUSY。** 采集器已带 `busy_timeout` 与 6 次指数退避；但上线窗口应停止 Electron 兜底实例（结束前确认并行恢复会话已完成），避免两个采集器同时全量重写。
- **风险 2：首次全量在大库上耗时。** 生产副本 130 文件全量约 0.6–0.9s（含 10MB 级文件）；`mwAgentSessionsSync` 手机端超时 120s、详情定向 18s 超时 best-effort；后台 tick 单飞，不会叠加。
- **风险 3：子代理会话覆盖（既有问题）。** 见上，本批保持与 Node 一致；受影响的是个别旧子代理会话，不影响 c6c1 等正常线程。
- **风险 4：豆包/如意/WorkBuddy 尚未移植。** 本批仅 Codex；这些类型手机「立即同步」仍只读库（`SyncSession` 对非 codex 返回 `unsupported`，不会假成功写库），为第二批。
- **回滚**：
  1. 代码层：功能分支独立，未合主干；线上二进制未替换，回滚无需操作。
  2. 部署后若异常：用备份 `~/.compere/bin/compere-hub-go-mobile.bak-6be8570-20261231-083543`（或部署前新做的备份）还原，按原参数 `--mobile-host --lan-listen :43821 --listen 127.0.0.1:43840` 重启 PID 99190；采集器只写 `mw_agent_*` 既有表且不做 DDL，回滚二进制后数据保持兼容（旧二进制只读这些表）。
  3. 必要时保留 Electron PID 68765 兜底采集。

## 六、证据

- 09:13 真机详情停在 seq75（23:36 turn_aborted）：https://aka.doubaocdn.com/s/4zS29BZNHo
- 09:22 真机列表经 Electron 补采后角标 137、预览 `!130` 合并：https://aka.doubaocdn.com/s/omFkda3tFV
- 排查期只读库/rollout 证据与 RPC 核对表另见 `feat/go-cloud-sync` 分支 `docs/待办/20261231-GoHub补齐Agent会话历史采集.md`（提交 `33f2c51`）；本分支基于 PR#25，集成时与该文档及 cloudsync 代码统一 rebase/堆叠。

## 七、后续（第二批）

1. 豆包 `--list/--export` 元数据与正文增量、如意/WorkBuddy 历史采集，`SyncSession` 按 provider 分派；未就绪前继续显式 `unsupported`/501，禁止假 ok。
2. 子代理 rollout 按 `session_id`/`parent_thread_id` 合并分组，消除同 id 覆盖与每轮重写。
3. 部署切换：备份二进制 → 停 Electron 采集兜底 → 按原参数重启 Go → 核对 healthz（relay `activeClients/onlineHosts`）、手机列表/详情、relay 与云端 push、日志无持续 `database is locked` → 真机复验 c6c1 拉取、下拉刷新、增量与工具块。
4. 与 `feat/go-cloud-sync`（PR#26）集成时，本分支需合入/cherry-pick 到其栈后再构建合并二进制（线上二进制同时承担云同步，`cmd/hub/main.go` 可能冲突）。
