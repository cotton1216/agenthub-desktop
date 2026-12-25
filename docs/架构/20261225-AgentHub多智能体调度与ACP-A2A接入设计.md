# AgentHub 多智能体调度与 ACP / A2A 接入设计

> 用途：给 AgentHub 桌面项目的开发会话阅读，作为后续多智能体调度、跨智能体协作、会话接入与并发治理的设计基线。
>
> 当前基线：`agenthub-desktop` 主工作树 `main`，`cd6853c`（2026-12-25）。
>
> 说明：文中“现状”均已对照当前代码与 `docs/修复记录/`；标为“建议/待做”的内容不是已实现能力，落地前需再核对代码。

---

## 1. 核心结论

AgentHub 的核心不应只是“把多个 CLI 输出拼到一个聊天窗口”，而应是：

> **统一会话、任务、上下文、权限、锁、事件、回执和审计；ACP / app-server 负责交互式 Agent 接入，A2A 负责跨 Agent 委派，MCP 负责工具与数据，CLI 只作为兼容通道。**

当前 Hub 已经完成了几块关键基础：

- Codex 直聊与桥接统一走共享常驻 `codex app-server`，并做同线程互斥；
- 豆包直聊已经切到常驻 `doubao acp serve`，含权限自动应答、`session/cancel` 打断、ACP 404 自动回退 CLI；
- `@` 交接、精确回执、实时进度卡、打断保留部分输出；
- 标准 A2A 服务端 + 客户端，可作为 `@` 交接目标；
- 会话文件增量同步、置顶、消息中心、Logo 缓存等。

下一步需要做的不是“再接几个 CLI”，而是把 Codex 与豆包两套各自实现的进程/锁/事件/会话管理，收敛成**一套统一的 Runtime Adapter + 会话级 Turn Bus**，再按同一套接口接入 WorkBuddy、如意/dsh 和更多外部 A2A Agent。

协议分工建议：

- **ACP / app-server**：本地交互式 Agent 的常驻双向通道（会话加载、流式更新、取消、权限请求）。
- **A2A**：Hub 与外部 Agent、Agent 与 Agent 之间的任务委派、状态查询、取消和结果回传。
- **MCP**：Agent 调用工具、数据和知识库，不承担 Agent 编排。
- **CLI**：兼容和兜底；目标已支持 ACP / 原生 app-server 时优先常驻协议通道。

---

## 2. 当前已具备的能力（现状基线）

### 2.1 Codex 直聊与桥接

- 直聊走共享常驻 `codex app-server`：`thread/resume` → `turn/start`，每轮结束（含超时/中止/失败）`thread/unsubscribe` 释放写锁；`turn/interrupt` 打断并保留部分输出。
- 桥接默认也走同一 `codex app-server`（`thread/start` 新建 `auto` 线程、`thread/name/set` 命名为 `AH · <会话名>`），`AGENTHUB_CODEX_TRANSPORT=exec` 可临时回退旧 `codex exec`。
- `src/codex-turn-bus.mjs` 管理共享进程引用计数与**线程级互斥**：直聊占用时桥接消息排队等待 `onThreadIdle`，不计失败；桥接占用时直聊预检返回 `409` 且不写消息。
- 写锁冲突提示明确，并提供「改绑 auto 新线程重试」（保留原回执，避免早于启动游标的失败消息漏发）。
- 相关模块：`src/codex-app-server.mjs`、`src/codex-bridge-runner.mjs`、`src/codex-app-server-events.mjs`、`src/codex-turn-bus.mjs`。

### 2.2 豆包 ACP 直聊

- 直聊默认走共享常驻 `doubao acp serve`（ACP v1 over stdio），`src/doubao-acp-bus.mjs` + `src/doubao-acp-client.mjs`。
- 新会话 `session/new`；已有会话经 `session/list` 把外部 `conversationId` 映射为 ACP `sessionId` 后 `session/load`（`cwd` 取自会话记录、`mcpServers: []`）。load 阶段的历史重放 `session/update` 一律忽略，只消费活跃轮次。
- `session/request_permission` 自动选 `allow_once` 或首个 `allow*` 项应答；其它反向请求回 `-32601` 防挂起。
- 打断：先取消挂起权限请求，再发 `session/cancel`，归一并保留部分输出（`499`），进程存活可续聊；超过 5s 宽限、整体/空闲超时才重启进程。
- 权限模式映射：`always_allow → bypass_permissions`、`ask_risky → auto`、`ask_always → default`，通过启动参数与 `session/set_mode` 对齐。
- 错误归一：`-32000` 未登录、`-32901` / `session_busy` → `409` 不盲目重跑、`-32002` 不在本机 ACP 索引。
- `session/load` 返回 `-32002` 的云端/跨设备会话自动回退 CLI `--resume` 续接并缓存探测结果；`AGENTHUB_DOUBAO_TRANSPORT=cli` 可整体回退旧 `runCliTurn`。
- 注意：**Agent 团队「本机 CLI 桥接」的豆包通道仍走 `runCliTurn`（`-p`）**，尚未切到 ACP。

### 2.3 会话内 `@` 智能体交接与精确回执

- 输入区 `@` 或「@ 智能体交接」选择目标：已有 Codex / 豆包会话、新建 Codex / 豆包会话（`auto` 新起独立会话后回填真实 ID）、外部 A2A 智能体。
- 交接文档落盘 `<AGENTHUB_HOME>/handoffs/<id>.md`（`0600`，不入 Git），内联 prompt 长度受限（≤18500 字符）。
- 回执固定写回创建时的 `from_session`（`local:receipt-<id>` 幂等）；默认只显示回执卡片、不唤醒原会话模型，用户勾选「唤醒原会话模型继续处理」且源会话空闲可直聊时才真正投递；失败/取消只写失败回执、不唤醒。
- `workdir` 留空按 `sourceSession.cwd → 项目集根目录 → homedir()` 回退；显式传入不存在目录报 `400`。
- `workbuddy` 等无直聊通道的会话也可作为来源发起 `@` 交接。

### 2.4 标准 A2A（服务端 + 客户端）

- 服务端跑在 Electron 主进程，默认 `127.0.0.1:43820`（`AGENTHUB_A2A_PORT` / `AGENTHUB_A2A_TOKEN` 可配）。
- Agent Card：`/.well-known/agent-card.json`（兼容 `/agent.json`）；JSON-RPC：`/a2a`（兼容 `/`）。
- 支持 `message/send`（含 `blocking`）、`tasks/get`、`tasks/cancel`（真实 abort 杀进程组）、SSE `message/stream`。
- 安全约束：只监听 loopback，拒绝非 `127.0.0.1` Host 和带 `Origin` 的请求。
- 客户端：可在 `@` 交接面板添加外部 Agent Card URL / RPC 地址，缓存到 `mw_a2a_agent` 表并作为交接目标，结果作为回执写回原会话。

### 2.5 其他相关能力

- 实时进度：`src/live-turn-runner.mjs` 节流落盘，`src/cli-stream-events.mjs` 归一化 Codex / 豆包事件；消息 `kind`（`chat`/`progress`/`handoff`/`receipt`）与 `meta` 持久化。
- 消息写入以 `external_id='local:'` 开头，重同步时按 `role+body` 多重集去重并保留本地行。
- 会话同步：`src/codex-session-watcher.mjs` 监听 rollout 增量同步，`src/agent-session-syncer.mjs` 定时增量同步；不自动读真实 CLI，测试用临时目录。
- 会话类型：`codex` / `doubao` / `workbuddy` 胶囊、置顶、搜索、消息中心。
- 角色与接入包：`dispatcher` / `master` / `worker`，`/mw/register` 一次签发独立 token。
- 本机 CLI 桥接：`src/bridge.mjs` 运行在桌面主进程，桥接回执 `mw_bridge_receipt`，同会话串行、多会话并发。

### 2.6 目前尚未具备

- **WorkBuddy**：只有会话同步与类型展示，**没有直聊通道**，只能作为 `@` 交接的来源。
- **如意 / dsh**：未接入（无会话同步、无直聊、无 ACP）。
- **统一 Runtime Adapter 抽象**：Codex 与豆包各自实现了一套 bus / 锁 / 事件 / 取消，尚未抽取公共接口。
- **任务编排**：只有单次 `@` 交接和回执，还没有 DAG、依赖、并行、审批、重试编排。
- **桥接豆包通道**：仍为 CLI `-p`，未统一到 ACP。

---

## 3. 目标架构

```text
桌面端 / Web / IDE
        │
Agent Hub 控制面
会话、任务、编排、权限、审计、配额、上下文、产物、事件总线
        │
Agent Runtime Adapter
CLI / ACP / app-server / HTTP / A2A
        │
Codex、豆包、WorkBuddy、如意/dsh、外部 A2A Agent
```

### 3.1 Hub 控制面职责

- 会话和任务状态管理；
- 智能体注册、能力声明与路由；
- 并发、队列、写锁、超时、取消；
- 上下文压缩、交接文档、产物管理；
- 权限确认、审批、审计、脱敏；
- 流式事件归一化、持久化、前端推送；
- 失败回执、重试、改绑；
- A2A 服务端 / 客户端。

### 3.2 Runtime Adapter 职责

每个智能体适配器只处理协议差异：

- 进程启动、复用、引用计数、退出清理；
- 握手、认证、能力发现；
- 会话创建 / 加载 / 恢复 / 列表；
- 发送消息、流式事件、取消；
- 反向请求（权限、文件、终端）；
- 超时、空闲超时、错误码映射。

适配器不再各自实现交接、回执、队列、审计，统一交给控制层。

---

## 4. 统一 Agent 能力模型

建议注册时声明：

```json
{
  "agentId": "doubao",
  "displayName": "豆包",
  "transport": "acp",
  "endpoint": "stdio://doubao acp serve",
  "capabilities": {
    "chat": true,
    "streaming": true,
    "cancel": true,
    "resume": true,
    "listSessions": true,
    "loadSession": true,
    "permissionRequest": true,
    "fileAccess": false,
    "shell": false
  },
  "session": {
    "mode": "native|external|auto",
    "supportsFork": false,
    "supportsResume": true,
    "writeLock": "perSession"
  },
  "permissions": {
    "defaultMode": "auto",
    "allowedTools": [],
    "deniedTools": [],
    "network": "local-only"
  },
  "limits": {
    "timeoutMs": 1800000,
    "idleTimeoutMs": 300000,
    "maxConcurrentTurns": 1
  }
}
```

能力声明必须参与实际决策，而不只是 UI 展示：

- 是否可恢复已有会话；
- 是否支持流式输出和取消；
- 是否支持 `@` 交接 / 作为直聊目标；
- 权限请求如何处理；
- 同一会话是否允许并发；
- 超时、重试、失败回退策略。

---

## 5. 会话、任务、Turn、Handoff 模型

- **Session**：长期对话上下文，对应 Codex 线程、ACP session、外部 A2A 任务或 Hub 本地记录。
- **Task**：可调度、可重试、可取消的工作单元；一个 Session 可含多个 Task。
- **Turn / Run**：一次实际执行，包含输入、流式文本、工具调用、权限请求、耗时、错误、产物。
- **Handoff**：从原会话派发给目标 Agent 的交接记录与回执。

交接结构建议：

```json
{
  "handoffId": "handoff_xxx",
  "fromSessionId": "session_a",
  "targetAgentId": "codex",
  "targetSessionId": "auto",
  "workdir": "/path/to/project",
  "context": {
    "summary": "压缩后的历史摘要",
    "documents": ["docs/需求.md"],
    "handoffDocPath": "~/.agenthub/handoffs/handoff_xxx.md"
  },
  "replyMode": "card_only|wake_origin",
  "status": "queued|running|waiting_permission|succeeded|failed|canceled"
}
```

统一任务状态：

```text
QUEUED
RUNNING
WAITING_PERMISSION
WAITING_INPUT
SUCCEEDED
FAILED
CANCELED
```

失败原因至少区分：`LOCK_CONFLICT`、`TIMEOUT`、`IDLE_TIMEOUT`、`AUTH_REQUIRED`、`SESSION_NOT_FOUND`、`PROTOCOL_ERROR`、`CANCELED`。

---

## 6. 统一事件协议

现在 `src/cli-stream-events.mjs` 已有 Codex / 豆包两套归一分支；下一步抽象为统一事件：

```json
{
  "eventId": "evt_xxx",
  "sessionId": "session_xxx",
  "taskId": "task_xxx",
  "turnId": "turn_xxx",
  "type": "text_delta|tool_start|tool_result|permission_request|status|error|done",
  "timestamp": "2026-12-25T18:00:00+08:00",
  "payload": {}
}
```

前端需要：

- 文本增量、工具步骤、思考单独成步不混入正文；
- 当前阶段、耗时、权限确认、中断；
- 失败保留部分输出；
- 消息原地更新，不重复追加；
- 事件幂等、乱序与断线重连恢复。

现有约束保持不变：实时刷新只调本地只读 IPC（`mwAgentSessions` / `mwAgentSession` / `mwAgentHandoffs`），不得调 `mwAgentSessionOpen` 或 `mwAgentSessionsSync`；消息内部不得出现按钮/输入框。

---

## 7. 并发、队列、锁与取消

### 7.1 会话级串行写入

同一会话同一时刻只允许一个写入者。直聊、桥接、`@` 交接、重试、改绑全部经过同一个会话级 Turn Bus。

规则：

1. 目标会话忙时，新消息排队或返回 `409`，不另起进程抢锁。
2. 桥接消息在目标忙时保留待投递，不标失败。
3. 结束、超时、异常、取消后必须释放订阅与写锁。
4. 改绑 `auto` 新线程不得删除原回执。
5. 区分“锁文件存在”和“真实写句柄占用”，以进程句柄 / 非阻塞锁 / 协议状态为准。
6. 跨通道（直聊 vs 桥接、ACP vs CLI 回退）必须共用同一把会话锁。

### 7.2 取消分层

1. ACP：先取消挂起权限，再 `session/cancel`。
2. Codex：`turn/interrupt`。
3. A2A：`tasks/cancel` 并触发真实 abort。
4. CLI：最后才杀进程组。
5. 取消后清理队列、定时器、监听、临时文件与未完成回执。

取消结果要区分：已取消保留部分输出 / 取消失败 / 进程已退出 / 取消后仍有延迟事件。

---

## 8. 各智能体接入策略

### 8.1 Codex — 保持 `app-server` 原生通道

**现状**：已完成直聊 + 桥接统一共享 `app-server`，含线程锁、打断、事件、写锁释放。

**建议**：不要把 Codex 改成 `codex-acp` 适配器。Codex CLI `0.162.1` 本体无 `acp` 子命令，标准 ACP 依赖 `@agentclientprotocol/codex-acp`，而现有 `app-server` 已覆盖线程、打断、事件和锁。多一层适配只会增加进程和故障点。

### 8.2 豆包 — 保持 ACP 常驻通道，补齐收口

**现状**：直聊已切 ACP，含权限应答、打断、404 回退、错误归一。

**待收口**：

- 把 Agent 团队「本机 CLI 桥接」的豆包通道也评估迁到 ACP（或明确保留 `-p` 的理由）。
- 接入统一 Turn Bus 接口，与 Codex 共享同一套锁/队列/取消语义。
- 核对 `session/load` 顺序、`cwd`、`mcpServers`、重放过滤、权限模式映射等细节在重构后不回归。

### 8.3 WorkBuddy / CodeBuddy — 下一个新接入目标

**现状**：Hub 只有 `workbuddy` 会话类型和同步展示，无直聊通道。

本机探测结论（需在实现前复核版本）：

- `codebuddy 2.191.9` 支持 `codebuddy --acp`、`codebuddy-acp-server`、`--acp-transport streamable-http`，也可经 `codebuddy --serve` 的 `/api/v1/acp`。
- 握手成功，`loadSession: true`，认证方式包括 `iOA` / `external` / `internal` / `selfhosted`。

接入前必须验证：

1. 现有登录态是否可直接使用，是否要 `authenticate`；
2. `session/new`、`session/load`、`session/prompt`、`session/cancel` 的真实行为；
3. 权限请求、文件、终端、MCP 工具的反向请求应答；
4. 会话存储位置、写锁、并发限制；
5. 超时、取消、断连、进程重启后的恢复。

未验证认证与权限边界前，不默认开放高风险工具。实现优先复用豆包 ACP 客户端经验，避免再写第三套协议代码。

### 8.4 如意 / dsh — 先只读同步，再评估直聊

已知情况：

- 如意源码：`~/workspace-sdd/ai-server-desktop`，运行时 `DSH_HOME=/Users/binny/.xianxingtong`。
- 会话目录：`.../sessions/--<工作目录编码>--/session-<uuid>/`，主文件 `session.v4.jsonl.zstd`。
- 桌面宿主本地监听 `127.0.0.1:51820`。
- 全局 `dsh` 为 Node 22 运行 `0.2.2-rc.1`，包声明要求 Node 24.22+，存在运行时不一致；全局 `dsh` 与如意内置 runtime 不是同一份，不要混用。

建议三步：

1. **只读同步**：解压 zstd，提取 user/assistant 文本、工具事件、元数据，增量同步到 Hub；不写如意会话文件、不抢锁。
2. **直聊 / 桥接**：优先用如意内置 runtime 或同源产物，`headless --json`；正在被桌面宿主占用的会话做锁探测和排队；默认 `auto` 新建独立会话避免抢锁。
3. **ACP / 宿主通道**：验证 `dsh acp`；若要操作桌面已打开会话，优先走如意宿主自身通道或本地服务。

### 8.5 外部 A2A Agent — 扩展编排与治理

**现状**：服务端 + 客户端已可用，可作为 `@` 目标并回写回执。

**待补**：认证方式（OAuth / mTLS / Token）配置化、重试与幂等键、超时与取消级联、任务状态查询与断线恢复、审计与配额、远程部署安全边界。

---

## 9. 上下文与交接文档

`@` 交接固定携带：

- 来源会话压缩摘要；
- 最近目标、已确认决策、未解决问题；
- 相关文件、目录、分支、提交、测试结果；
- 错误信息、已尝试方案、当前阻塞；
- 产物路径；
- 权限边界、工作目录、网络限制；
- 回执方式；
- 完整交接文档路径。

约束：

- 小文件摘录，大文件只传路径/符号/差异/摘要；
- 不把整个仓库或完整日志无差别塞 prompt；
- 交接文档 `0600`，不写入业务 Git；
- 凭证、Token、隐私脱敏；
- 回执默认仅卡片展示，显式勾选才唤醒原会话；
- 失败 / 取消 / 重复 / 乱序回执都幂等。

---

## 10. 多智能体编排

第一版不做完全自治协商，先做可追踪、可取消、可重试、可审计的固定编排。

推荐模式：

- 顺序：需求分析 → 编码 → 测试 → 评审 → 修复；
- 并行：多个 Agent 分别做架构调研 / 现状分析 / 测试方案，最后汇总；
- 循环：编码 → 测试 → 失败分析 → 回编码 → 再测试（需最大轮数与预算）；
- 人工审批：删除、强推、发布部署、改权限、访问生产数据、外发敏感信息、高成本长任务。

编排器需要：DAG/依赖、并行度控制、单任务与总超时、重试退避熔断、级联取消、产物收集、人工审批、日志事件审计、会话写锁排队、成本 token 统计。

动态路由按能力、负载、权限、历史成功率选择目标，但必须保留人工指定、强制接管和失败回退，不能让模型绕过权限与审批。

---

## 11. 安全、权限与审计

每个任务记录：发起人、来源会话与交接 ID、目标 Agent、会话 ID、工作目录、模型与 CLI/协议版本、权限模式、工具调用、文件变更、命令、网络访问、开始/结束/取消/失败/重试时间、回执、产物、错误码、日志位置。

安全约束：

- A2A 仅 loopback，拒绝浏览器 Origin；远程访问必须 Token / mTLS 等认证；
- 外部 Agent 图标与资源缓存、清洗、限大小，CSP 只放行 `data:`；
- 凭证、Token、会话数据库、交接文档不入 Git、不进日志、不进普通消息；
- 生产目录、密钥、删除、发布、权限变更必须人工审批；
- 工具 allow/deny 与最小权限；
- 日志脱敏；
- 权限与鉴权在主进程/服务端强制，不能依赖前端隐藏按钮。

---

## 12. 建议落地顺序

### P0：抽象统一 Runtime Adapter 与会话级 Turn Bus

目标：把 `codex-turn-bus.mjs` 与 `doubao-acp-bus.mjs` 的共性抽出来，不改变现有行为。

主要工作：

1. 定义 `AgentRuntimeAdapter` 接口：`start`、`initialize`、`listSessions`、`loadSession`、`send`、`cancel`、`events`、`healthCheck`、`dispose`。
2. 抽出 `SessionTurnBus`：会话级互斥、排队、引用计数、空闲回收、取消、超时、事件归一。
3. Codex 与豆包改为实现该接口，保留原有环境变量回退（`AGENTHUB_CODEX_TRANSPORT`、`AGENTHUB_DOUBAO_TRANSPORT`）。
4. 把 `cli-stream-events.mjs` 的两套分支收敛为统一事件类型，前端进度卡不改渲染。
5. 补 fake 适配器单测，保证现有 `npm test` 与 `npm run test:desktop` 全绿。

验收：

- Codex / 豆包现有直聊、打断、写锁、交接、回执、404 回退行为无回归；
- 同一会话直聊与桥接仍严格互斥；
- 新增适配器只需实现接口，不再改动交接和回执逻辑。

### P1：WorkBuddy 接入 ACP

目标：让 `workbuddy` 从“只能同步和当交接来源”变成可直聊 / 可被交接执行。

主要工作：

1. 隔离环境验证 `codebuddy --acp` 登录态、会话列表与加载、权限与工具边界；
2. 复用 ACP 客户端封装接入 WorkBuddy，新增 `workbuddy-acp-bus` 或在通用 bus 上配置；
3. 打通 `agent-session-chat` 的 `workbuddy` 分支、进度卡、打断、错误归一；
4. 增加 fake ACP server 单测与桌面烟测；真实环境只做人工最小验收。

验收：新会话、已有会话续接、流式输出、取消、权限应答、交接回执全部可用；锁冲突行为与 Codex / 豆包一致。

### P2：豆包桥接通道统一 + 如意只读同步

主要工作：

1. 评估并推进桥接豆包通道从 `-p` 切到 ACP（注意桥接无交互场景的权限策略）。
2. 如意 `session.v4.jsonl.zstd` 只读增量解析，新增 `agent_type`。
3. 如意桌面占用会话锁探测与提示；`auto` 新建独立会话。
4. 验证如意内置 runtime、`DSH_HOME`、profile、凭证、`headless --json`、`dsh acp`。

验收：不改写如意会话文件、不影响桌面端运行中任务；能否直聊给出明确结论与错误提示。

### P3：多 Agent 编排与 A2A 规模化

主要工作：

1. DAG、并行、依赖、重试、熔断、人工审批、预算与并发上限；
2. 产物、上下文、成本、审计统一；
3. 外部 A2A 认证、流式、取消、重连；
4. 主管 Agent 路由与失败回退；
5. 任务看板、执行轨迹、回执与回滚。

---

## 13. 测试与验收要求

### 13.1 单元测试（`npm test`）

- 适配器握手 / 能力解析 / 协议版本；
- `session/new`、`session/load`、`session/prompt`、`session/cancel`；
- 事件归一化、重放过滤、思考与正文分离；
- 权限请求与拒绝、反向请求 `-32601`；
- 会话忙 `409`、排队、释放锁、`onThreadIdle` 唤醒；
- 超时、空闲超时、进程退出、取消；
- 交接 ID 幂等、并发回执、乱序回执、失败回执；
- 增量同步、去重、游标恢复；
- A2A Agent Card、JSON-RPC、SSE、鉴权、loopback 限制；
- 改绑 `auto` 不删回执、不丢消息。

所有测试用临时 `AGENTHUB_HOME`、假 CLI / 假 ACP 进程，不调用真实模型、不读真实用户会话。

### 13.2 桌面烟测（`npm run test:desktop`）

新建会话、发送消息、实时文本与工具步骤、中断保留部分输出、会话恢复、`@` 交接与回执、锁冲突 / 改绑 / 重试、A2A 自连接、菜单 / 胶囊 / Header 收起、截图放 `docs/修复记录/assets/`。

Electron 主进程、preload、IPC、A2A 端口或原生进程管理改动后，需要完全退出并重开 App，仅刷新窗口可能不生效。

### 13.3 真实环境验收

只在用户明确要求时，用隔离工作目录和测试账号手动验证；默认测试不联网。

---

## 14. 代码落点

以下为当前仓库实际路径（`cd6853c`），重构前先 Read 核对。

### 14.1 协议与执行

- `src/cli-adapters.mjs`：Codex / 豆包 CLI 查找与受控调用
- `src/cli-stream-events.mjs`：Codex / 豆包事件归一
- `src/codex-app-server.mjs`：Codex app-server JSON-RPC 客户端
- `src/codex-bridge-runner.mjs`：Codex 轮次执行、事件转发、打断、释放写锁
- `src/codex-app-server-events.mjs`：app-server 通知转进度
- `src/codex-turn-bus.mjs`：共享 app-server 引用计数与线程锁
- `src/doubao-acp-client.mjs`：豆包 ACP stdio 客户端与权限应答
- `src/doubao-acp-bus.mjs`：豆包常驻 ACP 生命周期、load 映射、取消、超时恢复
- `src/live-turn-runner.mjs`：实时进度节流落盘
- `src/agent-session-chat.mjs`：会话同步、历史导出、直聊入口
- `src/agent-handoff.mjs`：交接文档与回执路由
- `src/bridge.mjs`：主进程桥接引擎
- `src/a2a-server.mjs`、`src/a2a-client.mjs`：A2A 服务端与客户端
- `src/agent-session-syncer.mjs`、`src/codex-session-watcher.mjs`、`src/codex-sessions.mjs`、`src/cli-sessions.mjs`
- `src/agent-logo-cache.mjs`

建议新增：

```text
src/runtime/agent-runtime-adapter.mjs
src/runtime/session-turn-bus.mjs
src/runtime/task-state-machine.mjs
src/runtime/permission-policy.mjs
src/runtime/acp-client.mjs        （从 doubao-acp-client 泛化）
src/runtime/acp-bus.mjs           （从 doubao-acp-bus 泛化）
```

### 14.2 桌面与前端

- `desktop/main.mjs`、`desktop/preload.cjs`
- `desktop/mw/pages/agent-sessions.mjs`、`desktop/mw/components/thread-*`、`mention-picker`、`agent-type-pill.mjs`
- 样式在 `desktop/styles/pages/` 与 `components.css`，颜色只引用 `tokens.css`。

### 14.3 文档

- 架构与设计：`docs/架构/`
- 修复记录：`docs/修复记录/`，并在 `docs/修复记录/README.md` 登记（含症状、根因、改动、验证、风险、回滚、必要截图）
- 备忘录：`docs/备忘录/`
- 待办：`docs/待办/`，由 `docs/待办/todo.md` 跟踪进展
- 行为变化同步 `README.md`；架构/流程约束变化同步 `AGENTS.md`

---

## 15. 风险与边界

1. **协议不是万能**：ACP / app-server / A2A 的能力差异大，不能假设行为一致，要按能力声明路由。
2. **协议取消不等于底层锁释放**：仍要处理订阅关闭、进程退出、异常残留。
3. **CLI 与协议版本漂移**：豆包、WorkBuddy、Codex、dsh 参数和输出会变，需要版本探测与回退开关。
4. **如意会话格式是内部格式**：`session.v4.jsonl.zstd` 只读解析也要版本兼容、损坏隔离。
5. **多 Agent 并发放大成本与权限风险**：必须有并发上限、预算、审批、审计、级联取消。
6. **自动唤醒原会话要谨慎**：失败 / 取消 / 重复 / 过期回执不自动触发模型，避免循环。
7. **安全边界不能靠前端**：权限、鉴权、路径校验、工作目录、审计必须在主进程或服务端强制。

---

## 16. 给开发会话的执行建议

先做最小闭环：

1. 从当前 `main` 创建功能工作树：`~/worktrees/wt-agenthub-desktop-<任务短名>`。
2. 先抽象 `AgentRuntimeAdapter` 与 `SessionTurnBus`，让 Codex 与豆包接入，行为保持不变。
3. 跑 `npm test` 与 `npm run test:desktop`，确认无回归。
4. 再做 WorkBuddy ACP：先只验证握手与会话加载，再放开权限。
5. 每完成一小步提交到功能分支；测试通过后在主工作树 `git merge --ff-only <功能分支>` 合入 `main`。
6. 修复类改动补 `docs/修复记录/` 并在 README 登记；设计调整更新本目录文档。
7. 桌面主进程 / preload / IPC / A2A 端口 / 原生进程改动后，完全退出并重开 App 验收。

不要在一个分支里同时改 Codex、豆包、WorkBuddy、如意、A2A 和前端 UI；按 P0（抽象收敛）→ P1（WorkBuddy）→ P2（豆包桥接收口 + 如意）→ P3（编排）分阶段合入，避免多工作树并行时覆盖彼此的会话锁、桥接和交接逻辑。