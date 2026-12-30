# Go 版 Codex 静默 fork 与分支不可见根治（第一阶段）

日期：2026-12-30
分支：`feat/go-hub-codex-lease`
工作树：`~/worktrees/wt-agenthub-desktop-go-codex-lease`
状态：**Go 锁路由/分支审计/`thread/inject_items` 原线程回写切片、如意企业 MCP Broker 与 Go ACP 注入已完成；真实 dsh ACP 已成功调用企业天气预报 MCP。尚未切换运行中的旧 Node Hub，手机 RPC/relay 隧道端到端仍待接入和真机验收。**

## 1. 症状

- 手机端看不到 Codex `ADP｜总统筹（接管）`（`01a2c6c1-d386-7202-a68e-a7cbcbab4e98`）相关分支会话或会话消息。
- 手机发送消息后，Hub 投影把回复挂在原会话，但 Codex 原生执行实际落在一次性 ephemeral fork。
- 这些 fork 在手机和桌面侧边栏都不可见；旧实现还会把 fork ID 自动写入 `~/.compere/codex-fork-branches.json` 的 `__knownForkIds` 黑名单。
- 用户明确要求：后续走 Go，不再维护 Node 执行层。

## 2. 根因

1. ChatGPT 桌面端内置 CodexCLI app-server（排查时 PID `37340`）持续持有原线程的 OS flock：
   `~/.codex/thread-writer-locks/01a2c6c1-d386-7202-a68e-a7cbcbab4e98.lock`。
2. 旧 Node `chat-auto` 在等待原线程锁 15 秒后，静默调用 `thread/fork`，参数为 `ephemeral:true, excludeTurns:true`。
3. ephemeral fork 不写 Codex `state_5.sqlite` 线程行、不生成 rollout、不进入桌面侧边栏；Hub 也没有独立会话行。
4. fork ID 进入 `__knownForkIds` 后，同步器会跳过/清理对应 Hub 会话、消息和工具块，导致“执行发生过但用户看不到分支”。
5. 旧实现返回给 Hub 的 `cliSession` 仍是原 `threadId`，只把 Hub 消息挂回原会话；没有把 ephemeral fork 回合合并回原 Codex thread/rollout 的能力。
6. 黑名单本身不是外部系统添加，而是旧 Node 代码在 `e40e84d`、`65970d5` 等提交中引入并由运行中 Hub 自动维护；它原本用于避免 fork 被同步成重复 Codex 会话，但把“隐藏重复原生会话”和“隐藏 Hub 侧执行记录”混在了一起。

## 3. 本次改动（Go 第一阶段）

新增独立 Go module `hub-go/`，与已上线的 `server-go/` 平级：

- `internal/codexlock`：只读非阻塞探测 Codex flock，校验 UUID 防路径穿越，解析持有者 PID；不删除锁、不 kill 外部进程。
- `internal/codexroute`：
  - 默认 `queue` 等待，超时返回 `codex-lock-busy`；
  - 显式 `persistent-fork` / `ephemeral-fork` 才允许分支代跑；
  - 旧 `chat-auto` 入参兼容降级为 `queue`，禁止静默 fork；
  - 返回等待时长、持有者 PID 和建议动作。
- `internal/branchstore`：新增 `codex_branch_run` SQLite 审计表，保存父线程、实际 fork、模式、状态、幂等 ID、提示/结果摘要、错误、持有者和等待时长；Codex 侧归档后 Hub 记录仍保留。
- `internal/codexadapter`：Codex app-server JSON-RPC 客户端，覆盖 resume/fork/turn/interrupt/unsubscribe/archive。
- `internal/runner`：串联路由、适配器和审计；原线程可执行时直接执行，显式 fork 时先落审计再执行，成功/失败/归档均更新记录；fork 成功后通过官方 `thread/inject_items` 把“手机/分支输入 + 分支结果”追加回原 Codex thread 的模型可见历史。
- 回写安全策略：回写前只读探测原线程锁；锁仍被外部 ChatGPT/Codex app-server 持有时标记 `writebackStatus=pending`，不强行 resume、不删锁、不 kill 进程；锁释放后可通过 `POST /v1/codex/branch-runs/{id}/writeback` 重试。回写前会 resume 父线程，完成后 unsubscribe，避免 Hub 长期持有订阅/写句柄。
- `internal/api` + `cmd/hub`：本机 API 默认 `127.0.0.1:43840`，提供锁状态、路由规划、执行入口、分支审计查询和回写重试；支持可选 Token；`--ruyi-mcp-catalog` 可只读输出企业 MCP 目录。
- `internal/ruyimcp`：如意企业 MCP Capability Broker，完成本地凭据只读解析（含 `AI_SERVER_API_KEY`）、IAM refresh/resource assertion、ADP-admin 平台 token exchange、企业 MCP 目录分页与启用状态过滤、MCP namespace 生成，以及 ACP `mcpServers` HTTP 配置投影。
- `internal/ruyiacp`：Go 如意 dsh ACP 适配器，启动内置 `dsh --profile acp`，从桌面 profile 投影模型补丁并注入模型 Key；`session/new`/`session/resume` 携带企业 MCP 配置，支持 `session/prompt` 与 `session/update` 工具事件收集。
- `docs/架构/20261230-Go版A2A通信与AgentBus方案.md` 随分支纳入，作为后续 M1–M6 实施依据。

## 4. 验证

已执行并通过：

```bash
cd hub-go
/opt/homebrew/bin/go test ./...
/opt/homebrew/bin/go test -race ./internal/codexadapter ./internal/runner ./internal/api
/opt/homebrew/bin/go vet ./...
GOOS=linux GOARCH=amd64 CGO_ENABLED=0 /opt/homebrew/bin/go build ./...
GOOS=windows GOARCH=amd64 CGO_ENABLED=0 /opt/homebrew/bin/go build ./...
```

真实锁只读诊断：

```bash
/tmp/compere-hub-go --check-lock 01a2c6c1-d386-7202-a68e-a7cbcbab4e98
# exists=true, locked=true, holderPid=37340
```

临时数据目录 HTTP 冒烟：

- `GET /healthz` 返回 `stage=m0-m3-codex-lock-route`；
- `GET /v1/codex/locks/{id}` 正确返回锁状态与 PID；
- `POST /v1/codex/turns/plan` 在 queue 超时后返回 HTTP 409 `codex-lock-busy`，且 `silentForkDisabled=true`；
- `GET /v1/codex/branch-runs` 空结果返回 `{"items":[],"count":0}`；
- 单元测试覆盖锁持有/释放、等待超时不 fork、锁释放恢复、显式 ephemeral fork 审计、chat-auto 降级、SQLite 持久化、HTTP 401/409/201、JSON-RPC 流客户端、极快 `turn/completed` 通知不丢失、runner 编排、父线程锁占用时回写排队、resume/inject/unsubscribe 顺序、回写失败持久化和关键包 `-race` 检测。
- 隔离 `CODEX_HOME=/tmp/codex-inject-home` 真机协议冒烟：Codex CLI `0.180.0` app-server 中 `thread/start` 后调用 `thread/inject_items` 返回 `{}`，两条 raw Responses API message item 已写入临时 rollout；新 app-server 进程中先 `thread/resume` 已存在线程，再 `thread/inject_items` 同样成功。该验证未触碰真实 `~/.codex`，也未对 `01a2c6c1...` 调用写操作。
- 如意 MCP Broker 真实账号只读联调：Go CLI 成功读取 6 个企业 MCP；使用 Go 同一 Token 链路对“天气预报”MCP endpoint 完成 `initialize`、`notifications/initialized`、`tools/list`，返回 7 个工具。验证过程未输出 access token，未修改 `~/.xianxingtong/.credentials.yaml`。
- 如意 Go ACP 真实工具调用联调：`--ruyi-mcp-acp-smoke --ruyi-mcp-acp-prompt` 启动独立 dsh ACP 进程并注入 6 个企业 MCP；模型返回工具调用 `mcp__ap_31ffdd9feaa0bb7e3dbce8a9__get_weather`，事件状态从 `in_progress` 到 `completed`，随后基于工具结果返回上海晴、4℃、湿度 41% 等信息，`session/prompt` 返回 `stopReason=end_turn`。该验证只创建临时 ACP 会话工作目录并在结束后关闭 session，未操作手机 RPC，也未切换生产宿主。
- 新增假 ACP 子进程单测：校验 `session/new` 收到 `mcpServers`、启动参数包含模型 `--patch`、子进程获得 `AI_SERVER_API_KEY` 与正确 `DSH_HOME`；`go test ./...`、`go vet ./...`、Linux/Windows 交叉编译均通过。

Codex 真实模型 turn 未在本切片执行，未写入真实 `~/.compere` 数据库；HTTP 冒烟使用 `/tmp/hub-go-smoke`。真实 `c6c1` 仍被外部 PID `37340` 持锁，当前只会记录 pending，不会强行回写。如意 ACP 验证会调用真实模型与企业 MCP，但不经过手机/桌面 Hub 会话库，因此不会产生手机可见消息。

## 5. 风险与回滚

- 当前 Go Hub 尚未接管手机链路，旧 Node Hub 仍在运行；本提交不会立刻改变手机端现有行为。
- 新增 `~/.compere/hub-go.sqlite` 仅在启动 Go Hub 时创建；不修改旧 `agenthub.sqlite`、`codex-fork-branches.json` 或 Codex `~/.codex` 状态。
- 锁文件是 OS flock，不能通过删除文件解锁；强制删除或 kill ChatGPT/Codex 桌面进程可能中断用户正在进行的 ADP 任务。
- 回滚：停止 `hub-go` 进程即可；新 SQLite 文件可保留或删除，不影响旧 Node Hub。
- `thread/inject_items` 已验证可写入 Codex rollout 和模型可见历史，但它不是重新执行原 turn，也不会自动让外部 ChatGPT 桌面端已加载的内存线程立刻刷新；外部进程持锁时必须等待其释放或由用户在桌面端处理该线程，不能并发强写。
- 如意企业 MCP 已在 Go ACP 适配器的独立冒烟中完成真实工具调用，但尚未进入兼容 RPC、手机发送链路、会话库与 relay host tunnel；旧 Node Hub 仍是手机链路的实际宿主。后续必须完成 RPC/隧道接入、真实 `session/resume` 验收、手机/桌面分支记录展示、FIFO/lease、pending 回写自动重试/状态展示和灰度切换，才能宣布手机端端到端根治。

## 6. 后续验收口径

1. 手机发送到被外部锁占用的 Codex 会话时，默认进入可等待状态卡，不出现未知 ephemeral fork。
2. 用户显式选择临时分支后，手机和桌面都能看到“原会话 → 分支执行”的审计记录与结果。
3. 锁释放后新消息回到原 Codex thread；分支结果是否合并回原线程有明确、可审计策略。
4. 旧 `__knownForkIds` 不再承担“隐藏 Hub 执行记录”的职责；同步器只过滤 Codex 原生重复会话，不删除 Hub 审计。
5. 如意会话通过 Go MCP Capability Broker 挂载桌面 profile 可用的企业 MCP，而不是 `dsh --profile acp` + `mcpServers: []`；独立 ACP 冒烟已验证真实工具调用，手机端到端仍需 RPC/隧道接入后验收。
