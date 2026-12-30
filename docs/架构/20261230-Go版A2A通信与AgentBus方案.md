# Compere Go 版 A2A 通信与 Agent Bus 方案

- 日期：2026-12-30
- 状态：设计评审稿
- 适用方向：Node 版封存后，Go 版本地 Hub、桌面端、移动 H5/Android、公网中继与外部 A2A Agent 互通
- 关联文档：
  - [`20261225-AgentHub多智能体调度与ACP-A2A接入设计.md`](./20261225-AgentHub多智能体调度与ACP-A2A接入设计.md)
  - 服务端 Go 重写方案与切换记录：`server-go` 工作树内 `docs/架构/20261230-服务端Go重写方案.md`、`docs/修复记录/20261230-服务端Go重写切换.md`（已随 PR#12 合入 `origin/main`）

---

## 1. 一页结论

A2A 适合解决 **Hub 与外部 Agent、Agent 与 Agent 之间的标准任务委派、状态查询、取消和产物回传**；但它不是本地 Hub 的内部消息总线，也不能替代会话队列、租约、幂等、事件流和 CLI/ACP 适配器。

Go 版建议采用：

> **内部统一 Agent Bus 为核心，A2A 作为边缘协议适配器；本地 CLI/ACP/app-server 由 Runtime Adapter 接入，公网 `server-go` 继续承担中继与云同步。**

目标链路：

```text
桌面端 / 移动 H5 / Android / 云端网页
              │  本机 HTTP + WebSocket/SSE，或经 server-go 中继
              ▼
      Go Compere Hub（本地 Agent Bus）
  鉴权 · 路由 · 幂等 · 队列 · 租约 · 事件 · 审计 · 交接
              │
      ┌───────┴────────────────────────┐
      │                                │
 Runtime Adapter                  A2A Server / Client
 Codex / 豆包 / 如意 / WorkBuddy   外部 A2A Agent / 其他 Hub
      │
      └─ app-server / ACP / CLI / 本地进程
```

已确认的现状：

1. Node 版已有 A2A Server 和 Client，实测本机 `http://127.0.0.1:43820/.well-known/agent-card.json` 可返回 Agent Card，`protocolVersion=0.3.0`，支持 streaming，不支持 pushNotifications。
2. 现有 Go 代码 `server-go/` 是**公网中继 + 云同步服务端**的等价重写，已合入 `main` 并切换生产；它包含 `/cloud/v1`、SSE、Markdown、静态资源、`/ws/host`、`/ws/mobile`，但不包含本地 CLI 适配器、Agent Bus、A2A Server/Client 或会话锁引擎。
3. 云端 `cloud_send_tasks` 可以把网页发信任务排队给在线桌面宿主，但真正调用 Codex/豆包/如意的执行逻辑仍在宿主侧。
4. A2A 的 `tasks/cancel` 只能取消 Hub 或远端 A2A Agent 认可的任务；**不能强制释放其他桌面进程持有的 OS flock、ACP 写句柄或 app-server 写锁**。

---

## 2. 背景、目标与非目标

### 2.1 用户目标

用户希望：

1. 在 Compere 桌面端、移动端或网页端发消息；
2. 消息经本机 Hub 路由给 Codex、豆包、如意、WorkBuddy 或外部 A2A Agent；
3. 多个智能体之间可以交接任务、回传进度和结果；
4. 同一智能体会话的消息有序、可排队、可取消、可重试、可审计；
5. 移动端不直接连接 CLI，只连接 Hub；
6. 后续只维护 Go 版，Node 版作为协议和实现参考封存。

### 2.2 设计目标

- **统一入口**：桌面、移动、网页、外部 A2A 都进入同一套任务和事件模型。
- **可靠投递**：先落库和写 outbox，再调度；客户端 `clientMsgId` 幂等去重。
- **会话有序**：同一会话严格 FIFO，不同会话可并行，适配器有独立并发上限。
- **可恢复**：Hub 重启后可恢复 queued/running 任务、租约和事件游标。
- **可取消**：支持 Hub 排队取消、适配器中断、A2A 取消和进程组兜底。
- **可观测**：任务状态、等待原因、锁冲突、重试、远程 A2A task ID 全链路可追踪。
- **安全默认**：本地 loopback、令牌鉴权、最小权限、移动端 RPC 白名单、外部 Agent 输出按不可信数据处理。
- **兼容迁移**：尽量保留现有移动 RPC 方法名和云端契约，降低 Android/H5/`server-go` 同步改造压力。

### 2.3 非目标

第一版不做：

- 不做无审批的多 Agent 自治协商或 DAG 自动编排；先做可追踪的显式交接和固定流程。
- 不假设所有 CLI 都原生支持 A2A；Codex/豆包/如意仍优先使用 app-server/ACP 等原生通道。
- 不把 A2A 端口直接暴露到公网；远程访问走 `server-go` 中继、HTTPS 反代和鉴权。
- 不承诺强制释放外部 Codex 桌面、ChatGPT.app、如意桌面或其他进程持有的锁。
- 不把云端数据库和本地 Hub 数据库做成同一个强一致数据库；云端是同步与中继面，本地 Hub 是执行与调度面。

---

## 3. 协议分工

| 协议/机制 | 定位 | 不负责什么 |
|---|---|---|
| **Agent Bus** | Hub 内部的任务、消息、队列、租约、事件、交接和审计核心 | 不直接替代具体 CLI 协议 |
| **A2A** | Hub 与外部 Agent、其他 Hub 之间的任务委派、流式状态、产物和取消 | 不是内部消息总线，不承担本地 CLI 进程管理 |
| **ACP / app-server** | 本地交互式 Agent 的常驻双向通道，如豆包 ACP、Codex app-server、如意 dsh ACP | 不负责跨 Agent 编排和移动端同步 |
| **CLI** | 兼容、兜底、一次性执行 | 不作为高并发主通道 |
| **WebSocket / SSE** | Hub 到桌面/移动/Web 的事件推送和断线补拉 | 不承载业务状态的唯一存储 |
| **`server-go` 中继** | 公网 WS 隧道、云端同步、网页控制台、发信队列 | 不执行本地 Agent 任务 |
| **MCP** | Agent 调用工具、数据和知识库 | 不承担 Agent 间任务编排 |

关键判断：**A2A 是边缘协议，不是核心总线。** 如果把所有内部消息都建模成 A2A task，会丢失会话 FIFO、本地锁、CLI 流式事件、移动游标和审计状态；如果只做内部 Bus 而不实现 A2A，又无法与外部标准 Agent 互通。因此两者需要分层。

---

## 4. 总体架构

### 4.1 本地 Go Hub 结构

建议在当前仓库新增独立 Go module：`hub-go/`，与 `server-go/` 平级。

```text
hub-go/
├── cmd/hub/main.go                  # 本地 Hub 入口：配置、DB、API、EventHub、Bus、适配器
├── internal/
│   ├── config/                      # 端口、数据目录、令牌、并发和超时配置
│   ├── api/                         # 桌面/移动 REST + WS/SSE、兼容 RPC
│   ├── bus/                         # 路由、调度、状态机、交接、幂等
│   ├── store/                       # SQLite：message/task/lease/outbox/audit
│   ├── eventhub/                    # 内存事件扇出 + outbox 补拉
│   ├── lease/                       # lease、fencing token、心跳和过期回收
│   ├── adapter/
│   │   ├── adapter.go               # RuntimeAdapter 接口
│   │   ├── codex/                   # codex app-server
│   │   ├── doubao/                  # doubao acp serve
│   │   ├── ruyi/                    # 如意 dsh ACP / 影子 fork
│   │   ├── workbuddy/               # 只读同步；直聊待验证
│   │   └── a2a/                     # 外部 A2A Agent 适配器
│   ├── a2aserver/                   # Hub 对外 A2A Server
│   ├── a2aclient/                   # 外部 A2A Agent Client
│   ├── remote/                      # 连接 server-go 的 host tunnel / send-task 认领
│   ├── security/                    # token、Origin、路径、SSRF、脱敏
│   └── migrate/                     # 从 Node mw_* 表只读导入
├── pkg/protocol/                    # 规范消息、事件、A2A 映射类型
└── test/                            # fake adapter、mock A2A、契约和 E2E
```

不建议把本地 CLI 适配器放进 `server-go/`：两者部署位置、信任边界、数据目录和升级节奏不同。`server-go` 是公网服务端，`hub-go` 是本机执行核心。

### 4.2 部署拓扑

```text
┌──────────────────────────────┐        ┌──────────────────────────────┐
│ 桌面 Electron / 浏览器 / H5    │        │ Android App                  │
│ 127.0.0.1:<hub-port>          │        │ LAN 或公网中继                │
└───────────────┬──────────────┘        └───────────────┬──────────────┘
                │ HTTP/WS/SSE                         │ WS/HTTPS
                ▼                                      ▼
┌──────────────────────────────────────────────────────────────────────┐
│                        本机 Go Compere Hub                            │
│ API / 兼容 RPC / Agent Bus / Store / EventHub / A2A Server / Client  │
└───────┬───────────────┬───────────────┬───────────────┬──────────────┘
        │               │               │               │
        ▼               ▼               ▼               ▼
   Codex app-server  豆包 ACP      如意 dsh ACP    外部 A2A Agent
        │               │               │               │
        └───────────────┴───────┬───────┴───────────────┘
                                │ 出站 WS/HTTPS
                                ▼
                  server-go（公网中继/云同步）
                  ah-relay.kfxh.work:443
```

默认安全边界：

- Go Hub API、A2A Server、CLI 适配器只监听 `127.0.0.1`。
- 手机访问优先走局域网配对或 `server-go` 的 `/ws/host` 隧道，不直接暴露 Hub 端口。
- 外部 A2A Agent 由用户显式添加 Card URL；Hub 主动出站调用。
- 公网 `server-go` 不直接执行 CLI，只做云端数据面、发信队列和隧道。

---

## 5. 核心领域模型

### 5.1 实体划分

| 实体 | 说明 | 关键字段 |
|---|---|---|
| `agent` | 智能体类型或外部 A2A Agent | `id`, `type`, `name`, `transport`, `endpoint`, `capabilities`, `auth_ref`, `enabled` |
| `agent_session` | Hub 中的会话，对应 CLI 线程、ACP session 或 A2A context | `id`, `agent_id`, `external_session_id`, `cwd`, `title`, `model`, `effort`, `status` |
| `message` | 会话消息或事件投影 | `id`, `session_id`, `session_seq`, `role`, `kind`, `body`, `parts`, `meta` |
| `task` | 可调度、可重试、可取消的工作单元 | `id`, `client_msg_id`, `session_id`, `parent_task_id`, `type`, `status`, `priority`, `idempotency_key` |
| `task_attempt` | 每次实际执行尝试 | `id`, `task_id`, `attempt_no`, `adapter`, `lease_token`, `fencing_token`, `status`, `error` |
| `handoff` | 智能体交接关系和回执 | `id`, `from_session_id`, `to_agent_id`, `to_session_id`, `task_id`, `status`, `receipt_message_id` |
| `lease` | 会话/适配器执行租约 | `id`, `queue_key`, `owner`, `lease_token`, `fencing_token`, `expires_at`, `heartbeat_at` |
| `outbox_event` | 待推送或可补拉事件 | `id`, `global_seq`, `session_seq`, `aggregate_id`, `type`, `payload`, `published_at` |
| `inbox_dedup` | 入站幂等记录 | `idempotency_key`, `source`, `request_hash`, `task_id`, `created_at` |
| `a2a_remote_task` | Hub Task 与远端 A2A Task/Context 映射 | `hub_task_id`, `remote_task_id`, `context_id`, `card_url`, `last_status` |
| `audit_log` | 安全和操作审计 | `actor`, `channel`, `action`, `target`, `request_id`, `result`, `created_at` |

本地 Go Hub 建议使用独立 SQLite 文件，例如：

```text
~/.compere/hub-go.sqlite
```

云端仍使用 `server-go` 管理的 `/var/lib/agenthub-cloud/cloud-sync.sqlite`。两者不做跨库 JOIN。

### 5.2 统一消息信封

桌面、移动、云端、A2A 入站消息先转换成统一信封，再进入 Bus：

```json
{
  "id": "msg_01J...",
  "clientMsgId": "c-20261230-0001",
  "sessionId": "sess_codex_xxx",
  "conversationId": "conv_xxx",
  "taskId": "task_xxx",
  "handoffId": "handoff_xxx",
  "from": {
    "kind": "user",
    "id": "binny",
    "channel": "desktop"
  },
  "to": [
    {
      "kind": "agent",
      "agentId": "codex",
      "sessionId": "sess_codex_xxx"
    }
  ],
  "type": "message",
  "role": "user",
  "body": "帮我检查这个锁等待方案",
  "parts": [
    { "kind": "text", "text": "帮我检查这个锁等待方案" }
  ],
  "replyTo": null,
  "idempotencyKey": "c-20261230-0001",
  "sessionSeq": 128,
  "at": "2026-12-30T18:00:00+08:00",
  "meta": {
    "workdir": "/Users/binny/workspace-sdd/agenthub-desktop",
    "model": "default",
    "effort": "high",
    "source": "desktop"
  }
}
```

`parts` 统一支持：

- `text`
- `thinking`
- `tool_call`
- `tool_result`
- `progress`
- `attachment`
- `artifact`
- `error`
- `data`

A2A 的 `TextPart`、`FilePart`、`DataPart` 只在 A2A 适配层与上述 canonical parts 互转，不把 A2A 原始 JSON 直接泄漏给前端或 CLI 适配器。

---

## 6. 任务状态机与事件模型

### 6.1 任务状态

```text
CREATED
  └─ QUEUED
       ├─ LEASED / RUNNING
       │    ├─ WAITING_INPUT
       │    ├─ WAITING_PERMISSION
       │    ├─ LOCK_WAITING
       │    ├─ SUCCEEDED
       │    ├─ FAILED
       │    └─ CANCELED
       └─ CANCELED（排队中取消）
```

建议状态值：

```text
queued
leased
running
waiting_input
waiting_permission
lock_waiting
retry_wait
succeeded
failed
canceled
dead_letter
```

失败原因至少区分：

```text
LOCK_CONFLICT
EXTERNAL_LOCK_HELD
TIMEOUT
IDLE_TIMEOUT
AUTH_REQUIRED
SESSION_NOT_FOUND
PROTOCOL_ERROR
ADAPTER_UNAVAILABLE
A2A_REMOTE_ERROR
A2A_TIMEOUT
CANCELED
PERMISSION_DENIED
INVALID_WORKDIR
ATTACHMENT_TOO_LARGE
```

### 6.2 事件流

所有消息、任务状态、进度、交接和回执都在同一个数据库事务内写业务表和 `outbox_event`。事件先落库，再由 EventHub 推给在线客户端。

事件示例：

```json
{
  "globalSeq": 10293,
  "sessionSeq": 128,
  "sessionId": "sess_codex_xxx",
  "taskId": "task_xxx",
  "type": "message.delta",
  "at": "2026-12-30T18:00:02+08:00",
  "payload": {
    "messageId": "msg_01J...",
    "delta": "正在读取",
    "kind": "assistant"
  }
}
```

事件类型：

- `task.created`
- `task.queued`
- `task.leased`
- `task.started`
- `task.progress`
- `message.delta`
- `message.completed`
- `tool.started`
- `tool.completed`
- `permission.requested`
- `lock.waiting`
- `lock.resolved`
- `handoff.created`
- `handoff.accepted`
- `handoff.receipt`
- `task.cancel_requested`
- `task.canceled`
- `task.succeeded`
- `task.failed`
- `lease.expired`

客户端重连时携带 `lastEventId` 或 `sinceSeq`：

- 全局事件用于通知和跨会话列表刷新；
- 会话内 `sessionSeq` 用于消息顺序和增量补拉；
- 重复事件按 `eventId` 或 `globalSeq` 幂等忽略。

---

## 7. Agent Bus 调度与消息流转

### 7.1 路由规则

入站消息按以下顺序解析目标：

1. 显式 `sessionId`：进入该会话队列。
2. `handoffId` 或 `@agent/session`：解析交接目标，创建子任务。
3. A2A `metadata.compere.sessionId`：续接指定 Hub 会话。
4. `metadata.compere.agentType`：按指定类型新建会话。
5. 无目标且没有默认 dispatcher：拒绝静默广播，要求用户选择智能体。
6. 外部 A2A Card 或 `a2a:<agentId>`：走 A2A Client 适配器。

路由必须在服务端强制校验，不能依赖前端隐藏入口。

### 7.2 普通发送流程

```mermaid
sequenceDiagram
    participant C as 桌面/移动/Web
    participant H as Go Hub API
    participant DB as SQLite + Outbox
    participant S as Scheduler
    participant A as Runtime Adapter
    participant X as Codex/豆包/如意

    C->>H: POST 消息（clientMsgId）
    H->>DB: 事务写入 message + task + outbox
    DB-->>H: taskId / sessionSeq / globalSeq
    H-->>C: 202 Accepted
    S->>DB: 按 session FIFO claim 任务
    S->>DB: 获取 lease + fencingToken
    S->>A: Send(task, leaseToken)
    A->>X: app-server / ACP / CLI
    X-->>A: 流式事件
    A->>DB: 追加消息/进度事件 + outbox
    H-->>C: WS/SSE 推送事件
    A-->>S: 完成/失败/取消
    S->>DB: 终态、释放 lease、写回执
```

关键规则：

- 同一 `sessionId` 同一时刻只允许一个活跃执行任务。
- 不同会话可并行，但每个 adapter 有 `maxConcurrentTurns` 和全局配额。
- 排队中的任务可取消；已进入外部进程的任务按适配器能力取消。
- 重复 `clientMsgId` 返回首次创建的 `taskId`，不重复执行。
- 事件推送失败不影响任务执行；客户端通过 outbox 补拉。

### 7.3 智能体交接流程

交接不是“再发一条聊天消息”，而是创建带父子关系的 `handoff + task`：

1. 来源会话发起 `@` 交接，选择一个或多个目标智能体；同一智能体分组一次只选一个目标会话或新建会话。
2. Bus 生成交接文档和上下文摘要：
   - 来源会话摘要；
   - 已确认决策和未解决问题；
   - 相关文件、目录、分支、测试结果；
   - 错误和已尝试方案；
   - 附件、产物路径、工作目录；
   - 权限和网络边界；
   - 回执方式。
3. 目标会话忙时进入该会话 FIFO，状态为 `queued` 或 `lock_waiting`。
4. 目标执行完成后写幂等回执到来源会话。
5. 默认只展示回执卡片；是否唤醒来源模型由策略和用户选择决定，避免 Agent 间无限循环。
6. 失败、取消、超时、重复回执都必须幂等。

交接任务应携带：

```json
{
  "handoffId": "handoff_xxx",
  "fromSessionId": "sess_a",
  "fromAgentId": "codex",
  "targetAgentId": "doubao",
  "targetSessionId": "sess_b",
  "mode": "continue|new_session|a2a",
  "workdir": "/Users/binny/workspace-sdd/agenthub-desktop",
  "contextDigest": "sha256:...",
  "contextDocumentPath": "~/.compere/handoffs/handoff_xxx.md",
  "replyMode": "card_only|wake_origin",
  "acceptPolicy": "auto_accept|require_confirm",
  "idempotencyKey": "handoff-xxx-attempt-1"
}
```

### 7.4 Agent 之间如何流转

- **内部智能体之间**：不允许各适配器互相直接调用；统一调用 Bus 的 handoff/task API，保证落库、鉴权、幂等和审计。
- **Hub 调外部 A2A Agent**：Bus 创建 `a2a` 适配器任务，A2A Client 完成发现、发送、流式接收、轮询、取消和产物下载。
- **外部 A2A Agent 调 Hub**：Hub A2A Server 鉴权后创建 Bus 任务，由对应本地适配器执行。
- **外部 A2A Agent 调外部 A2A Agent**：第一版不做开放代理；需要显式经过 Hub 编排，避免形成不可审计的 P2P 网络。

---

## 8. A2A Server 设计：Hub 对外提供标准协议

### 8.1 基本端点

默认配置：

```text
A2A_ENABLED=true
A2A_HOST=127.0.0.1
A2A_PORT=43820
A2A_TOKEN=<从环境变量或系统钥匙串读取，不写日志>
A2A_PROTOCOL_VERSION=0.3.0
```

兼容现有 Node 版路径：

- `GET /.well-known/agent-card.json`
- `GET /agent.json`（兼容旧路径）
- `POST /a2a`
- `POST /`（兼容部分旧客户端）

支持方法：

- `message/send`
- `message/stream`
- `tasks/get`
- `tasks/cancel`

可选实现 `tasks/list`，但需按目标 A2A 规范版本核对，避免客户端因字段差异失败。

### 8.2 Agent Card

示例：

```json
{
  "name": "Compere",
  "description": "Local-first multi-agent hub with Codex, Doubao, Ruyi, WorkBuddy and external A2A agents.",
  "url": "http://127.0.0.1:43820/a2a",
  "version": "go-hub-0.1.0",
  "protocolVersion": "0.3.0",
  "capabilities": {
    "streaming": true,
    "pushNotifications": false,
    "stateTransitionHistory": true
  },
  "defaultInputModes": ["text", "file"],
  "defaultOutputModes": ["text", "file", "data"],
  "skills": [
    {
      "id": "chat",
      "name": "Agent Session Chat",
      "description": "Continue an existing Compere agent session or create a new one.",
      "tags": ["chat", "agent", "session"]
    },
    {
      "id": "handoff",
      "name": "Handoff",
      "description": "Delegate a task to a registered agent or external A2A agent.",
      "tags": ["handoff", "delegation"]
    },
    {
      "id": "artifacts",
      "name": "Artifacts",
      "description": "Return text, files and structured artifacts from agent runs.",
      "tags": ["artifact", "file"]
    }
  ],
  "securitySchemes": {
    "bearerAuth": {
      "type": "http",
      "scheme": "bearer"
    }
  }
}
```

Agent Card 不应暴露内部数据库路径、CLI 绝对路径、token、密钥或本机目录结构。

### 8.3 鉴权与 Origin

- 本机 loopback 调用可按配置允许无 token，便于桌面端本地进程；但远程、局域网和中继访问必须 Bearer Token。
- Token 库存只存 SHA-256 哈希，明文从环境变量、配置文件（0600）或系统钥匙串读取。
- 拒绝浏览器跨源 `Origin` 请求，除非显式配置 CORS 白名单；A2A 主要是服务端到服务端协议，默认不需要浏览器 CORS。
- 所有请求记录 `request_id`、来源 IP、User-Agent、认证主体、方法、任务 ID 和结果；不记录 `Authorization` 和 token。
- 远程访问不要直接开放 `43820`；优先走 `server-go` 隧道、nginx HTTPS 反代或受信网络。

建议 Scope：

```text
a2a:message:send
a2a:tasks:read
a2a:tasks:cancel
a2a:sessions:read
a2a:handoff:start
a2a:artifacts:read
```

默认只授予 `message:send`、`tasks:read`、`tasks:cancel`；`handoff:start` 和 `artifacts:read` 需显式授权。

### 8.4 `message/send` 到 Bus 的映射

请求示例：

```json
{
  "jsonrpc": "2.0",
  "id": "req_001",
  "method": "message/send",
  "params": {
    "message": {
      "role": "user",
      "messageId": "a2a-msg-001",
      "parts": [
        { "kind": "text", "text": "检查这个方案并给出风险" }
      ]
    },
    "configuration": {
      "blocking": false,
      "acceptedOutputModes": ["text", "file", "data"]
    },
    "metadata": {
      "compere.sessionId": "sess_codex_xxx",
      "compere.agentType": "codex",
      "compere.mode": "continue",
      "compere.workdir": "/Users/binny/workspace-sdd/agenthub-desktop",
      "compere.clientMsgId": "a2a-msg-001"
    }
  }
}
```

服务端处理：

1. 鉴权、限流、body 大小和 parts 校验。
2. 忽略客户端伪造的 `accountId`、`deviceId`、`scope` 等安全字段，以认证上下文为准。
3. 用 `message.messageId` 或 `metadata.compere.clientMsgId` 做幂等键。
4. 校验 `sessionId` 归属、`workdir` 真实存在且在允许根目录内。
5. 写入 Hub `message + task + outbox`。
6. 返回 A2A Task，状态通常为 `submitted` 或 `working`。
7. 调度器按目标会话 FIFO 执行。

`metadata` 约定：

| 字段 | 说明 |
|---|---|
| `compere.sessionId` | 续接已有 Hub/Agent 会话 |
| `compere.conversationId` | Hub 会话分组，可与 sessionId 同时存在 |
| `compere.agentType` | 新建会话时指定 `codex` / `doubao` / `ruyi` |
| `compere.mode` | `chat`、`continue`、`new_session`、`handoff` |
| `compere.workdir` | 绝对工作目录，必须通过路径和存在性校验 |
| `compere.handoffId` | 交接任务幂等关联 |
| `compere.fromAgentId` | 来源智能体，仅作审计，不能越过鉴权 |
| `compere.clientMsgId` | 调用方幂等 ID |
| `compere.responseMode` | `card_only` 或 `wake_origin` |

### 8.5 `message/stream`

`message/stream` 使用 A2A SSE 帧返回任务状态和产物更新。Hub 内部 EventHub 事件按如下规则转换：

| Hub 事件 | A2A 事件/状态 |
|---|---|
| `task.created` / `task.queued` | `task/statusUpdate`，`submitted` |
| `task.leased` / `task.started` | `task/statusUpdate`，`working` |
| `message.delta` | 文本 artifact 更新或 status message，按 A2A 版本规范封装 |
| `tool.started` / `tool.completed` | `DataPart` 或结构化 artifact，不泄露敏感工具参数 |
| `permission.requested` | `input-required`，携带受限的权限请求摘要 |
| `task.succeeded` | `completed` + 最终 artifacts |
| `task.failed` | `failed` + 错误对象 |
| `task.canceled` | `canceled` |

注意：

- A2A SSE 是标准协议帧；云端 `/cloud/v1/events` 是 Compere 私有同步帧，二者不能混用。
- 客户端断连默认不取消任务，因为移动网络可能抖动；只有显式 `tasks/cancel` 或 `configuration.cancelOnDisconnect=true` 才取消。
- 断连后可通过 `tasks/get` 和 Hub `sinceSeq` 补拉。

### 8.6 `tasks/get` 与 `tasks/cancel`

`tasks/get` 返回：

- A2A `task.id`
- `contextId`
- 当前 `status`
- 最新 `status.message`
- `artifacts`
- `metadata.compere.hubTaskId`（授权范围内）
- 错误信息和可重试标记

`tasks/cancel` 的取消顺序：

1. 排队中任务：直接标记 `canceled`，不启动适配器。
2. Hub 已调度：先置 `cancelRequested=true`。
3. Codex：优先 `turn/interrupt` 或 app-server 取消。
4. 豆包/如意 ACP：先取消挂起权限，再发 `session/cancel`。
5. 外部 A2A：调用远端 `tasks/cancel`，并记录远端结果。
6. CLI 兜底：才终止 Hub 自己启动的进程组。
7. 取消完成后释放 lease、关闭流和定时器，保留部分输出。

---

## 9. A2A Client 设计：Hub 调用外部 Agent

### 9.1 Agent 注册

外部 A2A Agent 作为一种适配器类型：

```text
agentType = a2a:<agentId>
```

注册信息：

```json
{
  "id": "a2a_agent_001",
  "agentType": "a2a:external-research",
  "displayName": "外部调研 Agent",
  "cardUrl": "https://example.internal/.well-known/agent-card.json",
  "rpcUrl": "https://example.internal/a2a",
  "authType": "bearer",
  "authRef": "keychain:a2a-external-research",
  "allowedScopes": ["message:send", "tasks:read", "tasks:cancel"],
  "timeoutMs": 1800000,
  "streamIdleTimeoutMs": 300000,
  "maxConcurrentTasks": 1,
  "enabled": true,
  "allowHandoff": true,
  "allowArtifacts": true
}
```

Token 不应明文写入普通配置或日志；优先系统钥匙串，其次 0600 加密配置。

### 9.2 发现与调用

1. 拉取 Agent Card，校验 `name`、`protocolVersion`、`url`、`capabilities`。
2. Card 缓存带 ETag/TTL；连接失败时使用未过期缓存并标记 `stale`。
3. 优先使用 Card 中的 `url`，允许用户配置 RPC 地址覆盖。
4. 发起 `message/send`：
   - 普通任务使用非阻塞模式，拿到 remote task ID 后流式或轮询；
   - 小任务可使用 blocking 模式，但必须设置超时。
5. 流式模式消费 `message/stream`；远端不支持 streaming 时降级为 `tasks/get` 轮询。
6. 远端任务 ID 和 `contextId` 写入 `a2a_remote_task`，断线后可恢复。
7. 远端 artifact 下载到 Hub blob 存储，再通过统一附件模型展示；不把远端临时 URL 直接暴露给移动端。
8. 重试必须复用同一个 A2A `messageId` 和 Hub `idempotencyKey`；若已收到 remote task ID，不再盲目重新发送。

### 9.3 SSRF 与网络边界

- 用户显式添加的本机或内网 Agent 允许访问私有地址。
- 对来自外部输入、重定向或未显式信任的 Card URL，禁止访问云元数据地址 `169.254.169.254`、本机管理端口和非 HTTP(S) scheme。
- 跟随重定向时重新校验目标地址，禁止重定向到 `file://`、`gopher://` 等协议。
- 远程 A2A 响应中的 URL、文件和 DataPart 按不可信数据处理，不自动执行、不自动写入可执行目录。
- 外部 Agent 返回的工具调用请求不能绕过 Hub 权限；写文件、执行命令、访问密钥等操作必须走 Hub 审批策略。

### 9.4 结果与回执

外部 A2A 结果归一为：

- 文本：助手消息；
- 文件：附件/产物；
- 结构化 DataPart：artifact 卡片；
- 状态错误：失败回执；
- 取消：取消回执；
- 需要输入：`waiting_input`，在桌面/移动展示补充输入入口。

交接完成后，回执写回来源会话，并保留：

```json
{
  "remoteTaskId": "remote-task-xxx",
  "contextId": "ctx-xxx",
  "cardUrl": "https://...",
  "finalStatus": "completed",
  "artifactCount": 2,
  "durationMs": 48213,
  "error": null
}
```

---

## 10. 队列、租约、fencing 与会话锁

### 10.1 两级并发控制

1. **会话级 FIFO**：`queue_key = sessionId`，同一会话严格串行，避免并发写同一个 CLI 线程或 ACP session。
2. **适配器级并发**：`agentId/adapterType` 限制全局并发，例如 Codex app-server 可支持多会话，但每个会话仍串行；如意写句柄可能更保守。

调度器每次 claim 一个可运行任务：

```sql
BEGIN IMMEDIATE;

SELECT id, session_id, queue_key
FROM task
WHERE status = 'queued'
  AND queue_key NOT IN (
    SELECT queue_key FROM lease WHERE status = 'active'
  )
ORDER BY priority DESC, created_at ASC, id ASC
LIMIT 1;

UPDATE task
SET status = 'leased',
    lease_token = ?,
    fencing_token = ?,
    leased_at = ?
WHERE id = ?
  AND status = 'queued';

INSERT INTO lease (...) VALUES (...);

COMMIT;
```

### 10.2 Lease 与 fencing token

- 每个 attempt 获取随机 `leaseToken` 和单调递增的 `fencingToken`。
- Worker 心跳续租；超时后 lease 可被回收。
- 旧 worker 迟到的事件或完成写入必须携带 fencing token；数据库和事件层拒绝过期 token。
- 任务被重新调度时生成新的 attempt，旧 attempt 的取消、迟到输出和写操作不能覆盖新状态。

Lease 只保护 **Hub 自己的调度和写入**，不代表外部进程锁已经释放。

### 10.3 外部会话锁等待

当适配器识别到以下错误时进入 `lock_waiting`：

- Codex：`already has an active writer` / `thread is locked` 类错误；
- 如意：`already owned by an active write handle`；
- ACP：`session_busy` 或等价忙状态；
- 其他适配器返回明确的锁冲突错误。

状态卡展示：

- 被占用的会话/进程；
- 已等待时长；
- 锁类型：app-server writer、ACP write handle、OS flock、未知；
- 可执行操作：继续等待、取消等待、立即临时分支代跑、改派其他会话/Agent。

策略：

- **等待**：保留任务和 FIFO 位置，周期性探测锁状态。
- **取消等待**：取消 Hub 侧等待；若尚未发出 `turn/start`，通常不会打断外部持锁进程。
- **跳过并临时分支代跑**：仅当适配器支持 fork/ephemeral branch 时可用；这是绕开锁，不是释放锁。
- **改派**：创建新的 `auto` 会话或选择其他 Agent，不删除原回执。

### 10.4 A2A 与锁的边界

A2A 能做：

- 取消 Hub 自己创建且仍在执行的 A2A task；
- 向远端 A2A Agent 发送 `tasks/cancel`；
- 如果远端 Agent 实现了取消并释放其内部锁，锁可能随之释放。

A2A 不能做：

- 强制删除另一个 Codex 桌面进程持有的 OS flock；
- 强制关闭另一个 app-server 连接的写订阅；
- 绕过如意桌面进程持有的 ACP 写句柄；
- 保证外部进程收到取消后立即释放锁。

因此 UI 和文档中不能把“A2A 取消”描述成“强制解锁”。

### 10.5 取消分层

1. 排队中：Hub 直接取消，不启动适配器。
2. 适配器原生取消：Codex `turn/interrupt`、豆包/如意 `session/cancel`、A2A `tasks/cancel`。
3. 权限请求：先取消挂起权限，再取消 turn。
4. 进程组兜底：仅终止 Hub 自己 spawn 的进程组；不杀用户手动启动的第三方桌面 App。
5. 取消后保留已流式输出，标记 `canceled`，释放 lease 和订阅。

### 10.6 如意 MCP 能力对齐（P0 验收项）

**结论：Hub/移动端调用如意时必须能挂载用户已授权的企业 MCP 和本机 MCP；否则如意适配器只具备基础对话能力，不能视为完成。**

2026-12-30 本机核对到的现状：

- 桌面如意 App 使用 `~/.xianxingtong/profiles/desktop`，加载 `@xianxingtong/dsh-mcp-manager`、`@xianxingtong/dsh-mcp-catalog`、`@xianxingtong/dsh-enterprise-mcp` 等插件。
- Compere/Hub 当前拉起的是独立 `dsh --profile acp` 进程；该 profile 只包含 `@deepseek-ai/dsh-base` 与 `@deepseek-ai/dsh-acp-app`，且 `session/new`、`session/resume` 都显式传入 `mcpServers: []`。
- 因此 ACP 会话只具备 dsh 内置工具，不会自动获得桌面 profile 中的企业 MCP。
- 如意企业 MCP 不是普通本地 stdio 进程：`dsh-enterprise-mcp` 从 Agent Server 目录读取已授权服务，再以 `streamable-http` 方式连接 `/api/v2/openapi/execute/mcp-servers/{id}/calls`，请求头携带平台 Bearer token。
- dsh ACP 本身支持按会话传入 MCP 配置：stdio 类型要求绝对命令路径与 env；HTTP 类型支持 `{ type: "http", url, headers }`。初始连接或工具发现失败会回滚该 Agent 组装。

**2026-12-30 已落地的 Broker + ACP 注入切片**：`hub-go/internal/ruyimcp` 已能只读解析本机 IAM/企业启用偏好、刷新 IAM token、换取 ADP-admin 平台 token、拉取并过滤 6 个企业 MCP，生成 ACP HTTP `mcpServers` 配置；真实端点已通过 `initialize` 与 `tools/list` 验证。`hub-go/internal/ruyiacp` 已启动 dsh ACP、投影桌面模型补丁并在 `session/new` 注入全部 MCP；真实模型已实际调用 `mcp__ap_31ffdd9feaa0bb7e3dbce8a9__get_weather` 并基于工具结果回复。`session/resume` 已保留注入参数但尚未完成真实续接验收；健康探测隔离、能力快照和审计落库仍待补。

**2026-12-30 深夜移动链路切片**：`hub-go/internal/mobilehost` 已实现手机兼容 RPC、旧 `agenthub.sqlite` 只读/有限写入、生产 relay `/ws/host` 出站隧道、如意手机发送与企业 MCP 注入，以及 LAN `/ws` + H5 静态托管。模拟手机经公网 relay 完成 hello/RPC 列表/详情，Chrome 移动视口完成列表/详情/搜索验收，并真实通过手机 RPC 触发如意 `get_weather` 工具调用；Codex 手机发送固定走 queue + writeback，不再静默 ephemeral fork。本机已停止旧 Node 桌面宿主，Go 同时接管 relay 与 `:43821` LAN。实时事件、云同步 push/pull、交接执行器、分支审计 UI 和 FIFO/lease 仍为后续切片。

Go Hub 的 Ruyi Adapter 必须增加 **MCP Capability Broker**：

1. **凭据提供**：通过窄接口读取/刷新如意本机账号凭据；优先复用官方本地凭据与 token exchange 能力，避免在 Go 中复制易变的加密格式。token 只保存在本机密钥链或加密存储，不写日志、不上云、不经过移动端中继。
2. **目录与启用状态**：读取 Agent Server 的 `kind=tool` MCP 目录，并兼容桌面端 `mcp-manager/enterprise` 启用/禁用记录；只挂载当前账号已授权且用户未关闭的服务。
3. **Token 刷新**：按过期时间提前刷新；调用返回 401/会话失效时刷新一次并重试，仍失败则把该 MCP 标记为 `unauthorized`，不能静默伪装成“无工具”。
4. **按会话注入**：每次 `session/new` 和 `session/resume` 都传入当前会话可用的 `mcpServers`。当前如意 ACP 每轮结束会 `session/close` 释放写句柄，因此不能只在进程启动时挂载一次。
5. **故障隔离**：ACP HTTP MCP 初始连接失败可能导致整个 Agent 组装回滚；Broker 应先做受控探测，只把健康服务传入 ACP，失败服务进入能力状态面板并允许重试，避免一个 MCP 拖垮普通对话。
6. **本机 stdio MCP**：可继续支持 MCP Manager 中配置的本机命令，但命令必须是宿主绝对路径，由桌面 Hub 执行；手机端只展示工具、参数和结果，不能把手机当作 stdio MCP 宿主。
7. **能力快照**：会话详情展示 MCP 服务名、工具数、来源（企业网关/本机 stdio）、授权状态、最近刷新时间和错误；移动端与桌面端看到同一份能力快照。
8. **审计**：记录 MCP 服务 ID、工具名、会话 ID、授权来源和失败原因；不得记录 Authorization 头、完整 token 或敏感业务返回。

验收标准：

- 同一如意账号在桌面如意 App 可用的企业 MCP，在 Hub 桌面端和手机端发起的如意会话中也能发现并调用；
- 新建会话和恢复历史会话后，MCP 工具均重新挂载；
- token 过期后可自动刷新，业务工具调用可恢复；
- 用户在桌面端禁用的 MCP 不会在 Hub 会话中继续出现；
- 单个 MCP 不可用时，普通对话和其他 MCP 不受影响；
- 不通过抢占桌面如意 GUI 进程来继承工具，避免重新引入 ACP 写句柄锁冲突。

备选方案是维护一个同时包含 `dsh-acp-app`、账号、MCP Catalog、Enterprise MCP 和必要 web/connection 服务的混合 dsh profile，让 dsh 自己完成目录与挂载。该方案可作为短期 PoC，但会与如意插件版本、WebServer/Connection 依赖强耦合，不作为 Go 版主架构；主方案应把 MCP 发现、鉴权和注入收敛到 Hub Adapter。

---

## 11. 移动端、桌面端与云端链路

### 11.1 桌面端

桌面端可以逐步从 Electron 主进程 Node 执行层切换到 Go Hub：

- 第一阶段：Go Hub 提供 API 和兼容 RPC，桌面 UI 先对接只读会话、发送、交接和事件。
- 第二阶段：Codex/豆包/如意适配器迁入 Go Hub。
- 第三阶段：Electron 只负责窗口、托盘、本地文件选择和系统集成，不再承载业务调度。

为降低回归，Go Hub 可先实现现有方法名的兼容层：

```text
mwAgentSessions
mwAgentSession
mwAgentSessionSend
mwAgentSessionCreate
mwAgentSessionContinue
mwAgentSendQueue
mwAgentHandoffTargets
mwAgentHandoffStart
mwAgentHandoffs
```

### 11.2 移动 H5 / Android

移动端只连接 Hub，不直接连接 CLI、ACP 或外部 A2A：

- 局域网：配对码 + 设备 token，走 Hub HTTP/WS。
- 外网：经 `server-go` 的 `/ws/host`、`/ws/mobile` 透明隧道。
- 断线重连：使用 `sinceSeq` / `lastEventId` 补拉。
- 移动端 RPC 继续执行白名单；不得新增写文件、剪贴板、原生弹窗、清空数据、`mwMobileAccess*` 等高危接口。
- A2A 外部 Agent 的 token 和 Card 管理只在桌面或受信管理端完成，手机只看到 Hub 返回的目标列表和执行状态。

### 11.3 云端 `server-go`

现有 `server-go` 已覆盖：

- `/cloud/v1` 云端数据面；
- SSE 同步事件；
- 云端会话、消息、产物、blob、raw；
- `cloud_send_tasks` 网页发信队列；
- `/ws/host`、`/ws/mobile` 隧道；
- `/cloud` 控制台和移动 H5 静态资源。

Go 本地 Hub 作为宿主侧客户端：

1. 建立 `/ws/host` 连接，供手机 RPC 隧道访问；
2. 通过 `/cloud/v1/events` 或轮询感知 `send-task`；
3. 调用 `/cloud/v1/send-tasks/claim` 认领网页发信；
4. 进入本地 Agent Bus 执行；
5. 完成后调用 `complete`，并把会话/消息/产物推回云端；
6. 离线时任务在云端保留到 TTL 或过期，宿主上线后再认领。

`server-go` 不直接 import 本地 CLI 适配器，也不打开用户本机工作目录。

当前 `mobilehost` 已先实现第 1 步（`/ws/host` 隧道与手机 RPC），并以旧 SQLite 作为只读投影和手机新消息写入源；第 2–6 步的云端 send-task claim、事件回推和双向同步仍待接入。

---

## 12. 安全、权限与审计

### 12.1 认证与授权

- 本地 Hub API 使用设备 token 或本机配对 token；A2A 使用独立 Bearer Token。
- 手机配对码短期有效，token 只存哈希；设备可吊销。
- 云端账号与本地设备 token 隔离，不混用。
- 每个 token 绑定 scope、设备 ID、账号 ID 和可访问会话范围。
- 外部 A2A Agent 的 token 加密存储，不出现在 Agent Card、日志、消息和截图中。

### 12.2 输入与文件

- 所有工作目录必须是真实存在的绝对路径，禁止文件系统根目录作为工作目录。
- 禁止路径穿越、符号链接逃逸和隐藏目录敏感文件读取。
- 附件校验大小、MIME、魔数和文件名；大文件走 blob/分片，不直接塞 JSON。
- 外部 A2A 传入的本地路径默认不可信；远程 A2A 不能让 Hub 读取任意本机文件。
- 命令执行不使用 shell 字符串拼接；参数数组化，工作目录和环境变量白名单化。

### 12.3 外部 Agent 输出

外部 A2A Agent 返回的文本、文件、DataPart 和工具请求都视为不可信数据：

- 不自动执行其中的命令；
- 不自动授予文件、终端、网络或密钥权限；
- 不把外部文本当作 Hub 管理指令；
- 工具调用、删除、发布、安装依赖、访问生产数据等动作需要策略或人工确认。

### 12.4 审计

每个任务记录：

- 发起用户、设备、渠道和来源 IP；
- 入站协议：desktop/mobile/cloud/a2a；
- 目标 Agent、会话、工作目录和模型；
- 幂等键、任务 ID、attempt ID、远端 A2A task ID；
- 队列等待、锁等待、运行、取消、重试、失败和完成时间；
- 取消来源和适配器返回；
- 产物 hash、大小和存储位置；
- 权限批准记录。

审计日志不得包含 token、cookie、完整密钥、授权头或未脱敏的用户隐私文件内容。

---

## 13. 可观测性与前端状态

### 13.1 指标

建议暴露 `/healthz`、`/metrics` 或本机调试 JSON：

- 队列深度、最老任务等待时间；
- 每会话活跃任务数；
- 每适配器并发数、平均耗时、P95 耗时；
- 锁等待次数、等待时长、fork/skip 次数；
- 取消成功率和取消后残留任务数；
- A2A 发现成功率、远端延迟、轮询次数、流式断连次数；
- SSE/WS 连接数、事件推送延迟、补拉次数；
- SQLite WAL 大小、慢查询和写事务等待。

### 13.2 任务时间线

会话详情或任务卡片展示：

```text
已接收 → 已入队 → 等待会话锁 → 已获取执行权
→ 正在调用 Codex app-server → 流式输出
→ 等待权限 → 已完成 / 已取消 / 失败重试
```

锁等待卡片必须提供真实可执行动作：

- 继续等待；
- 取消等待；
- 立即临时分支代跑（如适配器支持）；
- 改派新会话；
- 查看占用方和诊断信息。

不能只显示“加载中”或“系统繁忙”。

---

## 14. 兼容与迁移

### 14.1 与 Node 版的关系

Node 版封存后，保留以下内容作为 Go 实现参考：

- `src/a2a-server.mjs`：A2A Server、Agent Card、SSE、鉴权和任务取消；
- `src/a2a-client.mjs`：外部 Card 发现、`message/send`、`tasks/get`、产物和回执；
- `src/agent-handoff.mjs`：交接文档、目标解析、回执路由和入站任务执行；
- `src/agent-session-chat.mjs`：直聊、新建会话、锁等待和 skip/fork；
- `src/codex-app-server.mjs`、`src/codex-bridge-runner.mjs`、`src/codex-turn-bus.mjs`：Codex app-server 和写锁处理；
- `src/doubao-acp-client.mjs`、`src/doubao-acp-bus.mjs`：豆包 ACP；
- `src/ruyi-acp-bus.mjs`、`src/ruyi-session-fork.mjs`：如意 ACP 和影子 fork；
- `src/remote/rpc-policy.mjs`、`src/remote/host-controller.mjs`：移动端 RPC 白名单和宿主接入；
- `server-go/`：已上线的 Go 中继和云同步服务。

Node 未合并分支不再主动合入 `main` 或发版，只作为行为和测试用例参考。

### 14.2 数据库迁移

建议分两步：

1. **只读导入历史**：Go Hub 读取现有 `~/.compere/compere.sqlite` 或旧 `~/.agenthub` 数据，把 `mw_agent_session`、`mw_agent_message`、`mw_handoff` 等投影到 Go 只读查询层或 `hub-go.sqlite`。
2. **新任务写 Go 库**：Go Bus 的 task、lease、outbox、audit 写新库；历史消息仍可从旧库或云端同步数据读取。

迁移期间：

- 不删除、不覆盖 Node 数据库；
- 不允许 Node Hub 和 Go Hub 同时写同一个 CLI 会话；
- 自动化测试使用临时 `COMPERE_HOME`、假 CLI 和假 A2A Server；
- 真实数据迁移前备份 SQLite 和 `blobs/`。

### 14.3 端口与共存

- 开发共存期：Go Hub API 使用 `127.0.0.1:43840`，A2A 使用 `127.0.0.1:43841`。
- 正式替换 Node 桌面宿主后：为兼容现有客户端，可复用 `43819`（Hub API）和 `43820`（A2A），但必须先确认旧进程已停止。
- 云端 `server-go` 继续使用 `127.0.0.1:43830`，nginx 反代不变。

---

## 15. 测试与验收

### 15.1 单元测试

- 消息信封和 A2A parts 双向转换；
- `clientMsgId`、A2A `messageId`、`handoffId` 幂等；
- 会话 FIFO、跨会话并行、适配器并发上限；
- lease 过期、fencing token 拒绝旧 worker；
- outbox 事件顺序、重连补拉和重复事件；
- 任务状态机非法流转拒绝；
- A2A Card 解析、协议版本兼容和错误码映射；
- token、Origin、scope、路径和 SSRF 校验；
- 锁冲突分类、取消等待、skip/fork 分支选择。

### 15.2 契约测试

- 用 `httptest` 起 mock A2A Server，覆盖 Card、`message/send`、`message/stream`、`tasks/get`、`tasks/cancel`。
- 用 mock A2A Client 验证 Hub A2A Server 的 SSE 帧、状态迁移和 artifact。
- 移植 Node 版 `test/a2a.test.mjs` 的关键断言作为 Go 契约用例。
- 保留移动端 RPC 方法名的兼容测试，确保当前 Android/H5 不强制升级即可连接。
- `server-go` 现有 `go test ./...`、`go vet ./...` 和云端契约测试保持通过。

### 15.3 集成测试

使用临时数据目录、随机端口、假 CLI/ACP/app-server 和 mock A2A Agent：

1. 桌面发送消息 → Bus 排队 → 假适配器收到 → 事件实时推送 → 消息落库。
2. 手机经 WS 发送同一 `clientMsgId` 两次 → 只执行一次。
3. 会话 A 忙时，会话 B 不被阻塞；会话 A 第二条消息 FIFO 排队。
4. 交接给外部 A2A Agent → 远端 task 完成 → 来源会话收到幂等回执。
5. 外部 A2A Agent 调用 Hub → 创建任务并流式返回状态。
6. 任务运行中取消 → 适配器收到取消 → 部分输出保留 → lease 释放。
7. 模拟锁冲突 → 出现 `lock_waiting` → 取消等待 / skip fork 两条路径均正确。
8. Hub 重启 → queued/running 任务恢复或标记失败，事件可补拉。
9. 移动端断线重连 → 从 `sinceSeq` 补齐事件，不重复插入消息。
10. 云端 `send-task` 经 `server-go` 认领、执行、complete，并回推事件。

### 15.4 安全测试

- 无 token 访问 A2A/API 返回 401；错误 token 返回 401。
- 浏览器 `Origin` 跨源请求默认拒绝。
- 移动端调用未白名单方法被拒绝。
- 外部 A2A Card 指向云元数据地址被拦截。
- `workdir=../../etc`、符号链接逃逸、绝对路径根目录被拒绝。
- 日志和事件中不出现 token、Authorization、密钥和完整敏感文件。
- 外部 A2A 返回的恶意链接、SVG、`javascript:`、文件路径和命令文本不被直接执行。

### 15.5 真机与真实 Agent 验收

自动化通过后，在用户明确要求时进行最小真实联调：

- Codex app-server：新建/续接、流式输出、打断、写锁等待和临时分支；
- 豆包 ACP：续接、权限、取消、404 回退策略；
- 如意 dsh ACP：写句柄、影子 fork、结果回写；
- 外部 mock/真实 A2A Agent：Card 发现、流式、取消、产物；
- Android/H5：局域网和公网中继两种链路；
- 云端网页：发信队列、宿主在线认领、完成后同步。

测试不得在未授权情况下调用真实模型、读取真实用户会话或污染 `~/.compere`。

---

## 16. 落地里程碑

### M0：契约与骨架

- 冻结 canonical message/event/task 模型；
- 定义 Go Hub API 和兼容 RPC 列表；
- 定义 A2A 映射、鉴权、metadata 和错误码；
- 建立 `hub-go/` module、配置、SQLite schema 和测试骨架。

### M1：Agent Bus 核心

- task/message/outbox/lease/audit 存储；
- 会话 FIFO、调度器、fencing、取消；
- EventHub + WS/SSE + 游标补拉；
- fake adapter 全链路测试。

### M2：A2A 双向适配

- Hub A2A Server：Card、send、stream、get、cancel；
- A2A Client：发现、认证、流式/轮询、取消、产物；
- mock A2A 契约测试；
- 外部 Agent 作为交接目标。

### M3：本地适配器

- 优先 Codex app-server；
- 再接豆包 ACP；
- 如意 dsh ACP 与影子 fork；
- 如意 MCP Capability Broker：企业 MCP 目录、token 刷新、按会话 `mcpServers` 注入、能力状态与故障隔离；
- WorkBuddy 先只读，直聊在验证 ACP 后接入；
- 锁等待、取消、skip/fork 状态机。

### M4：交接与多端兼容

- handoff/receipt/context document；
- 桌面和移动兼容 RPC；
- Android/H5 连接 Go Hub；
- 移动端白名单、配对和事件游标。

### M5：云端中继联动

- Go Hub 连接 `server-go` `/ws/host`；
- 认领 `/cloud/v1/send-tasks`；
- 云端消息、产物和 raw 同步；
- 离线任务、重试和宿主切换。

### M6：迁移与灰度

- Node 历史数据只读导入；
- 桌面端切 Go Hub 影子运行；
- test 工作树集成测试；
- 小范围真机验收；
- 备份、回滚和发布记录；
- 稳定后再清理 Node 本地运行时和旧部署件。

---

## 17. 待确认决策

| 决策点 | 建议默认值 | 说明 |
|---|---|---|
| Go Hub 代码位置 | 同仓新增 `hub-go/` nested module | 与 `server-go/` 平级，后续可拆独立仓 |
| 本地 API 端口 | 共存期 43840，替换后复用 43819 | 避免与 Node 同时运行冲突 |
| A2A 端口 | 共存期 43841，替换后复用 43820 | 保留现有客户端和测试习惯 |
| A2A 协议基线 | 先兼容实测 `0.3.0` | 实现前用目标版本规范补契约测试 |
| A2A 暴露方式 | 默认 loopback；远程走中继/TLS | 不直接公网开放 |
| 外部 A2A 权限 | 默认仅发消息/查状态/取消 | handoff、产物读取和文件能力显式授权 |
| 交接默认接受 | 内部已注册 Agent 可自动接受；外部 A2A 按 Agent 策略确认 | 兼顾效率与外部不可信边界 |
| 本地数据库 | 新建 `hub-go.sqlite`，只读导入旧库 | 不破坏 Node 数据和回滚能力 |
| 移动端兼容 | 先保留现有 RPC 方法名 | 降低 Android/H5 发版压力 |
| 云端 `server-go` | 保持独立部署，不混入本地适配器 | 云端和本机执行边界清晰 |

---

## 18. 附录：A2A 与 Hub 状态映射速查

| A2A 状态/动作 | Hub 状态/动作 | 备注 |
|---|---|---|
| `submitted` | `queued` / `created` | 已落库，尚未执行 |
| `working` | `leased` / `running` | 适配器或远端 Agent 正在执行 |
| `input-required` | `waiting_input` / `waiting_permission` | 需要补充输入或权限确认 |
| `completed` | `succeeded` | 写最终消息、产物和回执 |
| `failed` | `failed` | 保留错误码、部分输出和 attempt |
| `canceled` | `canceled` | 取消幂等，保留已产出内容 |
| `tasks/get` | 查询 task/message/artifact | 断线恢复和轮询降级 |
| `tasks/cancel` | 取消 Hub task 或远端 A2A task | 不保证释放外部 OS 锁 |
| `message/stream` | 订阅 Hub outbox 事件 | 按 A2A SSE 规范转换 |
| Agent Card | Agent 能力发现 | 不暴露内部敏感信息 |
| `contextId` | Hub conversation/session 映射 | 用于续接和断线恢复 |
| `metadata.compere.*` | Compere 扩展字段 | 安全字段以服务端鉴权上下文为准 |

---

## 19. 最终验收口径

Go 版 A2A 方案完成的最低标准不是“能返回一个 Agent Card”，而是：

1. 桌面/移动/云端消息能稳定进入 Go Hub；
2. Hub 能按会话 FIFO 调度 Codex/豆包/如意或外部 A2A Agent；
3. 外部 A2A Agent 能通过标准协议接收任务、流式返回、查询和取消；
4. 智能体交接有父子任务、上下文、回执和审计；
5. 重复消息、断线重连、取消、重试、锁等待和 lease 过期都有确定行为；
6. 移动端不接触 CLI 和 A2A Token，只通过 Hub 白名单 RPC/WS 通信；
7. 云端 `server-go` 与本地 `hub-go` 职责清晰，可分别回滚；
8. 如意适配器在桌面端和移动端均能挂载已授权企业 MCP，工具发现、调用、token 刷新、禁用状态和失败提示可验收；
9. 所有自动化测试使用假 CLI/假 A2A 和临时数据目录，不污染真实环境。
