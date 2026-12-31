# Go 本地 Hub：Codex 锁路由、分支审计与手机原线程写入根治

登记日期：2026-12-30
分支：`feat/go-hub-codex-lease`
工作树：`~/worktrees/wt-agenthub-desktop-go-codex-lease`
架构依据：[`docs/架构/20261230-Go版A2A通信与AgentBus方案.md`](../架构/20261230-Go版A2A通信与AgentBus方案.md)

## 1. 问题与已确认根因

手机端看不到 Codex `ADP｜总统筹（接管）`（Hub/Thread ID `01a2c6c1-d386-7202-a68e-a7cbcbab4e98`）相关分支，且手机消息在 Hub 投影里挂在原会话，但 Codex 原生执行落入一次性 fork。

已核验的根因：

1. ChatGPT 桌面端内置 CodexCLI app-server（当时 PID `37340`）长期持有 `~/.codex/thread-writer-locks/01a2c6c1-d386-7202-a68e-a7cbcbab4e98.lock` 的 OS flock；锁文件本身为 0 字节。
2. 旧 Node `chat-auto` 策略先等待 15 秒，超时后调用 `thread/fork`，参数为 `ephemeral:true, excludeTurns:true`。
3. ephemeral fork 不写 Codex `state_5.sqlite` 线程行、不生成 rollout、不进入桌面侧边栏；Hub 也没有独立会话行。
4. fork ID 被写入 `~/.compere/codex-fork-branches.json` 的 `__knownForkIds` 黑名单，同步器会跳过/清理这些 ID，导致手机和桌面都无法追溯“消息实际在哪个分支执行”。
5. 旧实现返回给 Hub 的 `cliSession` 仍是原 `threadId`，所以 Hub 消息挂回原会话，但没有把 fork 回合合并回原 Codex thread/rollout 的能力。
6. 持久手机分支 `01a2b52c-2882-7c00-85a1-a466f3b330f5`、`01a2b768-7a88-7db1-8acd-91e4dd7842db` 在本机 Hub 和生产云库均有数据；手机若仍看不到，需继续排查“只看未读”、Tab/搜索、App 缓存、宿主 RPC/中继连接，而不是继续从黑名单删 ID。

用户已明确决策：**后续只做 Go，不继续维护 Node 执行层**；Node 仅作为行为参考和当前仍在运行的旧宿主。

## 2. 本阶段已落地（M0 + M3 前置切片）

新增独立 Go module：`hub-go/`，与 `server-go/` 平级。

### 2.1 锁探测与策略

- `internal/codexlock`：只读、非阻塞探测 Codex thread writer lock；校验 thread UUID，防止路径穿越；支持 Unix `flock` 与 `lsof` 持有者解析；Windows 明确返回未实现，不把“无法探测”误判为空闲。
- `internal/codexroute`：
  - 默认 `queue`：保留等待位置并周期探测，超时返回 `codex-lock-busy`；
  - `persistent-fork` / `ephemeral-fork` 必须显式选择；
  - 旧 `chat-auto` 入参兼容映射为 `queue`，**不会静默 fork**；
  - 冲突响应带持有者 PID、已等待时长、建议动作（继续等待/取消/显式持久分支/显式临时分支/改派）。

### 2.2 分支审计

- `internal/branchstore`：`~/.compere/hub-go.sqlite` 新建 `codex_branch_run` 表，记录父会话/父线程、实际 fork 线程、模式、原因、策略、状态、客户端幂等 ID、提示/结果摘要、错误、持有者 PID、等待时长和时间戳。
- ephemeral fork 即使在 Codex 侧归档，Hub 审计记录仍保留，可在桌面/手机后续展示“原会话 → 临时分支 → 执行结果”。

### 2.3 Codex 适配器与执行编排

- `internal/codexadapter`：Codex app-server JSON-RPC over stdio 客户端，支持 `initialize`、`thread/resume`、`thread/fork`、`thread/name/set`、`turn/start`、`turn/interrupt`、`turn/completed` 通知等待、`thread/unsubscribe`、`thread/archive`、`thread/inject_items`，并内置 raw Responses API user/assistant history item 构造。
- `internal/runner`：把路由决策、适配器执行和分支审计串起来；原线程可执行时直接 resume/run；显式 fork 时先落审计记录，再 fork、执行、完成/失败/归档，并始终保留父线程 ID 与实际执行线程 ID。fork 成功后默认尝试把输入和结果通过 `thread/inject_items` 回写父线程；父线程锁占用时标记 `pending`，不并发强写，支持手动重试。

### 2.4 HTTP API 与入口

- `cmd/hub`：默认监听 `127.0.0.1:43840`，支持 `--check-lock <threadId>` 只读诊断，以及 `--ruyi-mcp-catalog` 输出脱敏企业 MCP 目录。
- API：
  - `GET /healthz`
  - `GET /v1/codex/locks/{threadId}`
  - `POST /v1/codex/turns/plan`
  - `POST /v1/codex/turns/run`
  - `GET /v1/codex/branch-runs?parentThreadId=...`
  - `POST /v1/codex/branch-runs`
  - `POST /v1/codex/branch-runs/{id}/writeback`
- 可选 `COMPERE_HUB_TOKEN` 做 Bearer/X-Hub-Token 鉴权；默认仅本机回环。

### 2.5 如意企业 MCP Capability Broker 第一切片

新增 `internal/ruyimcp`，先把“桌面 profile 为什么有 MCP、独立 ACP profile 为什么没有”的平台链路在 Go 侧打通：

- 只读解析 `~/.xianxingtong/.credentials.yaml` 中的 `ai-server-account/iam` 与 `mcp-manager/enterprise` 启用偏好；不回写桌面凭据。
- IAM access token 临期时用 refresh token 调 `/iam/api/oidc/token` 刷新（仅内存），再用 `audience=agent-platform-xxt`、`scope=agent-platform.session` 换取 resource assertion。
- 用 assertion 调 `https://ai.thchengtay.com/adp-admin/api/v2/auth/oidc/session` 换 Agent Server 平台 token。注意实际平台 Origin 是 `/adp-admin`，不是 `/aiserver`；后者该路由返回 404。
- 分页拉取 `/adp-admin/api/v2/openapi/catalog/resources?kind=tool`，按桌面规则过滤 `http`、`connection_revision/streamable_http`、`resource_direct/streamable_http`，应用 v2 `disabled` / v1 `enabled` 偏好。
- 生成与桌面一致的 MCP namespace `ap_<sha256(serverId)[:24]>`，并投影成 ACP `session/new|resume` 可直接传入的 `{type:"http", name, url, headers:[Authorization: Bearer ...]}`。
- 目录缓存 60 秒，平台 token 按 `expiresAt` 提前 60 秒刷新；每次 resume 都应重新调用 `ACPServers`，避免旧 token 注入。
- 新增 `internal/ruyiacp`：启动内置 dsh `--profile acp`，从桌面 `profiles/desktop/cordis.patch.yml` 投影 `llm-pi-ai` 与默认模型补丁，只读注入 `AI_SERVER_API_KEY`，在 `session/new`/`session/resume` 中携带 Broker 生成的 `mcpServers`；支持 `session/prompt` 与 `session/update` 事件收集。

## 3. 已执行验证

- `cd hub-go && /opt/homebrew/bin/go test ./...`：全部通过。
- `go vet ./...`：通过。
- `GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build ./...` 与 `GOOS=windows ... go build ./...`：通过。
- 真实锁只读诊断：`--check-lock 01a2c6c1-d386-7202-a68e-a7cbcbab4e98` 返回 `exists=true, locked=true, holderPid=37340`；未解锁、未 kill 进程。
- 临时数据目录 HTTP 冒烟：health、lock、queue 100ms 超时返回 409 `codex-lock-busy`、空分支列表返回 `[]` 均符合预期。
- 单元测试覆盖：锁文件持有/释放、等待超时不 fork、锁释放后恢复、显式 ephemeral fork 审计、chat-auto 降级 queue、SQLite 持久化、HTTP 409/401/201、假 Codex 流客户端握手与通知、runner 原线程/fork/超时路径、父线程锁占用时回写排队、resume/inject/unsubscribe 顺序、回写失败持久化、如意 IAM→平台 token→目录→ACP 配置链路与禁用过滤。
- 隔离 `CODEX_HOME=/tmp/codex-inject-home` 已验证 `thread/inject_items` 可把两条 raw message item 写入临时 rollout；新 app-server 进程需先 `thread/resume` 已存在线程，再注入。
- 真实如意账号只读联调（不输出 token）：`/tmp/compere-hub-go-ruyi -ruyi-mcp-catalog` 成功返回 6 个企业 MCP：北大法宝-pkulaw-feedback（22 tools）、天气预报（7）、太平洋信用险保理（8）、成语大全查询（1）、消息中心（3）、联调示例 · 平台健康检查（1）。
- 对“天气预报”端点完成标准 MCP streamable HTTP 握手：`initialize` 返回 `agent-platform-weather 1.0.0`，`notifications/initialized` 返回 202，`tools/list` 返回 7 个工具（含 `get_weather`），证明 Go Broker 生成的 Bearer 与 `/calls` 端点可被标准 MCP 客户端使用。
- 真实 dsh ACP 端到端冒烟：`/tmp/compere-hub-go-ruyi-acp --ruyi-mcp-acp-smoke --ruyi-mcp-acp-prompt ...` 成功 `session/new` 注入 6 个企业 MCP；模型实际发起 `mcp__ap_31ffdd9feaa0bb7e3dbce8a9__get_weather` 工具调用（状态 `in_progress -> completed`），并基于工具结果返回上海天气，`session/prompt` 以 `stopReason=end_turn` 结束。
- 新增假 ACP 子进程测试，覆盖 `session/new` 参数中的 MCP 配置、`--patch` 模型补丁参数、子进程 `AI_SERVER_API_KEY`/`DSH_HOME` 环境注入；`go test ./...`、`go vet ./...` 与 Linux/Windows 交叉编译通过。

## 4. 仍未完成（不能宣称手机端已根治）

当前运行中的手机链路仍由旧 Node Hub（PID 4580/4581，工作树 `wt-agenthub-desktop-restore-ux`）提供；Go Hub 尚未接管 43819/43820/43821，也未接入手机 WS/RPC，因此本阶段不会立即改变手机现有行为。

后续必须完成：

1. **M1 Agent Bus**：task、task_attempt、lease、fencing token、outbox、audit 表；会话级 FIFO、跨会话并行、取消和重启恢复。
2. **M3 Codex 适配器真实联调**：临时 `COMPERE_HOME`/`CODEX_HOME` + fake app-server 全链路；再在用户授权下做最小真实 Codex 联调，验证 resume、turn、unsubscribe、fork、archive。
3. **M4 兼容 RPC 与多端可见性**：实现 `mwAgentSessions`、`mwAgentSession`、`mwAgentSessionSend`、`mwAgentSessionContinue`、`mwAgentSendQueue`、`mwAgentHandoff*` 等；手机/桌面展示分支执行记录，不再把 fork ID 仅放入黑名单。
4. **M5 remote tunnel / server-go 联动**：Go Hub 连接 `server-go /ws/host`，认领云端 send-task，回推会话/消息/分支审计。
5. **原线程回写策略（协议切片已完成，调度/展示未完成）**：已用官方 `thread/inject_items` 实现显式 fork 结果回写和锁占用 pending；还需接入锁释放事件/定时重试、在手机和桌面展示“分支已回写/等待锁/失败原因”，并决定是否同时写 Hub canonical 消息与 Codex raw item，避免重复。不能再静默把回复伪装成原 Codex 原生回合。
6. **如意 MCP Capability Broker（P0，Go ACP 会话注入与真实工具调用已验证）**：`ruyimcp.ACPServers` 已接入 `internal/ruyiacp` 的 `session/new`，`session/resume` 也已保留同样的注入参数；真实 dsh 已成功调用企业天气预报 MCP，但真实 resume 续接、兼容 RPC/手机发送链路、健康探测隔离、能力快照、审计和 token 刷新失败提示仍待接入与验收。不能继续使用旧 Node 的 `dsh --profile acp` + `mcpServers: []` 路径作为生产宿主。
7. **M6 迁移与灰度**：只读导入旧 `mw_agent_*` 与 `~/.compere/codex-fork-branches.json`；Go Hub 影子运行、test 工作树集成、真机验收后再停旧 Node。

## 5. 风险与回滚

- 本阶段新增独立 `hub-go/` module 和 `~/.compere/hub-go.sqlite`，不修改旧 Node 数据库、Codex `~/.codex` 状态或生产 relay。
- 不删除锁文件、不 kill ChatGPT/Codex 桌面进程；外部进程持有的 flock 只能由其自身释放。
- 回滚方式：停止 `hub-go` 进程即可；如已生成 `hub-go.sqlite`，保留或删除该新文件均不影响旧 Node Hub。
- 未完成兼容 RPC 前，不要把手机/桌面默认端口切到 43840，也不要停止旧 Node Hub。

## 6. 2026-12-30 深夜补充：mobilehost 手机中继切片

已新增 `hub-go/internal/mobilehost` 并接入 `cmd/hub --mobile-host`：

- 已实现生产 relay `/ws/host` 出站连接、`host-auth`、心跳、`tun-open/tun-msg/tun-close` 多路复用、`4009` 后停止自动重连。
- 已兼容手机主要 RPC：会话列表、详情、打开/继续、发送、新建如意会话、已读、置顶、改名、模型设置、中断、同步、通知与看板空结构。
- 已只读打开旧 `agenthub.sqlite`，手机新消息和轻量设置走独立读写连接；消息使用 `go-mobile:<clientMsgId>:user|assistant|error` 做重试幂等。
- 如意发送已接 Go dsh ACP + 企业 MCP Broker；真实 relay 模拟手机完成普通回复和 `mcp__ap_31ffdd9feaa0bb7e3dbce8a9__get_weather` 工具调用并落库。
- Codex 手机发送已接 runner：默认 queue 15 秒、`Writeback=true`，不静默 ephemeral fork；锁占用时落错误助手消息并返回 busy。
- 已补 LAN `/ws` server 与测试，可用 `--lan-listen :43821` 接管局域网；当前旧 Node 仍占用 43821，故默认不启用。
- `go test ./...`、`go vet ./...` 通过；生产 relay 健康检查 `onlineHosts=1`，模拟手机列表 1191 条，目标 c6c1 置顶且 75 条消息可读。
- 已用 Chrome 移动视口打开生产 H5 实测：列表首屏可见 c6c1，详情渲染 75 个消息节点，搜索「手机分支」可找到 b52c 分支会话；截图已入修复记录。

### 6.1 下一步待办

1. 物理 Android 真机下拉刷新验收：Go 已同时接管公网 relay 与 `:43821` LAN（含 H5 静态托管），需真机确认原生 App 旧缓存/筛选、会话详情、如意发送和 LAN 地址重连。
2. 等 ChatGPT 桌面端释放 c6c1 写锁（或用户授权退出对应进程）后，从手机发最小 Codex 消息，验收原线程 resume、turn、unsubscribe 与 `thread/inject_items` 回写。
3. 停止旧 Node 桌面宿主后，用 `--lan-listen :43821` 接管局域网；验证手机 LAN 通道与公网 relay 通道切换。
4. 补实时事件 seq/epoch/buffer、云端同步 push/pull、网页 send-task claim、A2A 交接、通知/看板真实数据、分支审计手机/桌面 UI、Codex 中断总线。
5. 完成 FIFO/lease、锁释放事件触发的 writeback 自动重试、Canonical/raw 去重与灰度回滚演练。
6. 正式 Go-only 切换前处理 Node 本地扫描器与 Go 双写/重复投影问题；清理联调临时 access/token 和测试会话（仅清理本任务产生的数据）。

## 7. 2026-12-31 12:18 生产实证：手机发 c6c1 遇空闲长持锁，显式 fork 手机入口未接线

### 7.1 事件时间线

- 12:18:30 手机 Compere 向 `codex:01a2c6c1-d386-7202-a68e-a7cbcbab4e98`（标题「ADP｜总统筹（接管）」，cwd `/Users/binny/workspace-sdd`）发送「智能工作台为什么要默认关闭？不是通过菜单管理控制的嘛？哪来那么多控制点？」，clientMsgId `aaf3092b-c0c5-45e8-9a65-b15f2c31b6e9`，delivery=go-host，落库 seq215 user。
- 12:18:47 同 clientMsgId 落 seq216 assistant error（meta `source=go-codex,error=true`）：等待 15s 超时 `codex-lock-busy`，holder PID 59171。消息**未执行、不会自动重试**；`mw_agent_send_queue` 无该 clientMsgId 排队行（15s 超时即返回错误，并非后台持续 FIFO 排队）。
- 12:46 复查：该 user/error 两行已从 `mw_agent_message` 消失（按 clientMsgId、「写锁」文案、问题关键字均 0 命中），c6c1 投影恰为 225 条且 seq 1–225 连续；期间桌面端 12:31–12:45 的 11 条真实发版对话（查看进度/同意合入 dev/四期发版/技能重名等，seq215–225）被 sessioncollect 正常采集。判断采集器以 Codex rollout 为权威做投影对齐，**从未写入 rollout 的 Hub 本地失败行被清除**；队列无副本、H5 无重试按钮，失败消息在手机端会静默消失且无法一键重发。后续需在投影对齐时保留 `error`/`pending` 行（或提供按 clientMsgId 的幂等重发入口），不能让发送失败无痕迹。

### 7.2 锁性质（只读实证；未 kill 进程、未删锁文件）

- PID 59171 = `/Applications/ChatGPT.app` 内置 CodexCLI `codex app-server`（PPID 59159 node utility → 57746 ChatGPT 主进程，08:52:30 启动）；`lsof` 证实其 FD 47u 持有 `thread-writer-locks/01a2c6c1-….lock` 的 flock，同进程另持 13 个 thread 锁（共 14 个）。
- c6c1 今日 rollout 末事件为 `task_complete`（11:58:22）；另一活跃会话 ca3c 也于 12:20:38 `task_complete`；排查时 59171 CPU 0%、状态 S，近 4 分钟无任何 rollout 写入。**桌面端轮次均已结束，属 app-server 空闲长持（thread 未 unsubscribe / 桌面标签未关闭），不是死锁、也不是任务卡住**。
- 锁文件为 0 字节，互斥靠内核 flock；**手动 `rm` 锁文件无效（已打开 FD 仍持锁）且会让新进程创建新 inode 造成双写，禁止**。只能由持锁进程自身 close：关闭桌面端对应会话标签，或退出 ChatGPT App。

### 7.3 代码与入口缺口（运行二进制 sha256 前缀 `969c68dc`，10:50 部署）

- `internal/mobilehost/service.go` 的 `sendCodex` 硬编码 `Policy: codexroute.PolicyQueue, WaitTimeout: 15000`，不读取请求 policy；`codexroute.ParsePolicy` 全仓没有 mobilehost 调用方。
- 手机 H5 `desktop/mobile/main.mjs:1720` 发送仅传 `{id, body, clientMsgId}`；错误卡不渲染 `recommendedActions`（无 fork-ephemeral / 代跑 / 改派 / 取消按钮，grep 实证）；仅有 `meta.forked` 的「分支代执行」结果展示 pill（`main.mjs:1481`）。
- 底层能力已就绪且生产二进制可用（12:24 实测）：`GET /v1/codex/locks/{id}` 返 `locked:true,holderPid:59171`；`POST /v1/codex/turns/plan` 传 `queue` 超时返 busy、传 `ephemeral-fork` 立即返 `fork-ephemeral` 决策（plan 不执行）；`POST /v1/codex/turns/run` 为同步执行（默认 10min 超时），另有 `GET/POST /v1/codex/branch-runs` 与 `POST /v1/codex/branch-runs/{id}/writeback`。
- 但 HTTP API 只写 `~/.compere/hub-go.sqlite` 的 `codex_branch_run`（当时 0 行），**不写 legacy `agenthub.sqlite` 的 `mw_agent_message`，手机会话不直接可见**；fork 结果回写父线程在锁占用时为 `pending`，锁释放后的自动重试调度未实现（见第 4.5、6.1 节）。
- 结论：错误文案里的「可继续等待、取消、显式临时分支代跑或改派」是底层路由能力提示，**手机端当前没有触发入口，也没有后台排队续跑**；文案「默认继续排队等待」易被理解为后台 FIFO，需在 UI/文案上与「单次等待 15s 超时即失败」的实际行为对齐。

### 7.4 立即缓解（2026-12-31 午间，需用户选择，未擅自执行）

1. 在 Mac 的 ChatGPT 桌面端 c6c1 会话直接重发该问题：桌面端自己持锁，原地执行，回复由 sessioncollect（15s 一轮）采集回手机——零副作用首选。
2. 退出并重开 ChatGPT App 释放全部 flock（两个会话均已 task_complete；若 App 自动恢复标签可能重新持锁，重启后须先 `GET /v1/codex/locks/{id}` 复验为 unlocked，再让手机重发）；任何会话活跃期间不得重启。
3. 显式 ephemeral-fork 代跑：`POST /v1/codex/turns/run`（`policy:"ephemeral-fork"`, `writeback:true`），会在 `/Users/binny/workspace-sdd` 真实启动 Codex 执行（可能跑命令/改文件）；结果只进分支审计，手机会话暂不显示，需 writeback 成功并被采集或由人工转述。

### 7.5 后续开发待办（并入本任务）

- [ ] `mwAgentSessionSend` 透传 `lockStrategy/policy/waitTimeoutMs`（复用 `codexroute.ParsePolicy`），幂等沿用 clientMsgId；任何 fork 必须显式，禁止恢复静默 fork。
- [ ] H5/Android 错误卡渲染 `recommendedActions`：继续等待（倒计时 + 取消）、临时分支代跑、持久分支代跑、改派；展示 branchRunId、实际执行线程、writeback 状态与结果。
- [ ] `turns/run` 的 fork 执行结果经 mobilehost 回写 legacy 消息表，或由采集器识别 `codex_branch_run` 审计并投影到手机会话；明确 canonical/raw 去重，不把注入项伪装成原生回合。
- [ ] 锁释放事件 + 定时扫描触发 pending writeback 自动重试；验证 `thread/inject_items` 回写后 sessioncollect 能识别新回合。
- [ ] 桌面空闲长持锁缓解：lock probe 识别「holder 存活但 rollout 长时间无写入且无活跃 turn」时，在手机/桌面给出「引导关闭桌面会话标签 / 授权重启 ChatGPT App」动作；评估 Go 复用桌面 app-server 或与桌面端协商 `thread/unsubscribe`。
- [ ] FIFO/lease/取消总线（第 4.1 节）落地前，把错误文案改为与实际一致（单次等待超时即返回，不后台排队）。
- [ ] 验收：fake prober 全链路单测（锁释放恢复、显式 fork 审计、幂等重发、writeback pending→success）+ 真机 c6c1 锁释放后原线程 resume/turn/unsubscribe 验收（第 6.1.2 条）。
