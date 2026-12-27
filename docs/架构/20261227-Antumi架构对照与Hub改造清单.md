# Antumi 架构对照与 AgentHub 改造清单

> 调研对象：[flyhero/antumi](https://github.com/flyhero/antumi)（AGPL-3.0-only），本地克隆后逐包阅读代码与文档。
> 调研日期：2026-12-27。antumi 版本 `0.24.0`（2026-12-26 发布）。
> 结论先行：**架构与工程做法参考价值最高，代码不可复用（AGPL 传染）**；它与 AgentHub 是同形态产品（本地优先的多智能体工作台），但**不是** BS 多用户平台，不能当平台底座。

---

## 1. Antumi 事实基线（实测，非官网口径）

| 项目 | 实测值 |
| --- | --- |
| 代码量 | 约 **35.8 万行** TS/TSX（已排除 `*.test.ts`），4,358 个文件 |
| 测试 | **1,376 个测试文件**（与源码同目录，`vitest`） |
| 分层 | `protocol` 2.5 万行 / `core` 12.7 万行 / `desktop` 14.6 万行 / `daemon` 1,072 行 / `plugin-sdk` 1,280 行 |
| 端 | Electron 44 + React 19（桌面）、React Native + Expo（Android）、ArkTS（鸿蒙手机 / 鸿蒙 PC）、网页网关（浏览器） |
| 技术栈 | JSON-RPC 2.0 over WebSocket（带 token，仅 127.0.0.1）、NDJSON over Unix Socket / named pipe、`node:sqlite`、zod |
| Agent 接入 | 24 个 descriptor + adapter，ACP 系只写 dialect，自有协议写 driver |
| 发版节奏 | CHANGELOG 共 **141 个版本条目**，日更级 |
| CI | 6 个 workflow（ci / release / android-release / markdown-themes / issue-claim…） |
| 许可证 | AGPL-3.0-only + TRADEMARK.md（商标另有限制） |

对照 AgentHub 现状（`main` 分支实测）：`src/*.mjs` 约 1.26 万行，`desktop/` 约 4.1 万行，45 个测试文件，**全仓 `grep worktree` 命中 0**。体量差约 6 倍，但两者解决的问题域高度重叠——差距主要在“任务隔离 + 验收闭环 + 多端”这三块。

---

## 2. 能力对照与判定

判定口径：🟢 设计与契约可直接照做（重写实现）｜🟡 需按 Hub 模型改造｜🔴 不适用或有害。

| # | 能力 | Antumi 做法（出处） | Hub 现状 | 判定 |
| --- | --- | --- | --- | --- |
| 1 | 进程边界 | `daemon` 独持全部 Agent 进程与 PTY，缓存最近输出供重连回放；`core` 不依赖 Electron，可无头运行；客户端只是客户端（`docs/ARCHITECTURE.md` §进程边界） | 已有 `src/daemon.mjs`，但 Agent 进程归属与“UI/后端重启不断线”需核对 | 🟢 |
| 2 | 类型单一真源 | `packages/protocol` 先定 zod schema 再实现 handler；`PROTOCOL_VERSION` 与 `DAEMON_PROTOCOL_VERSION` 双版本，可选字段向后兼容 | 无类型层，跨进程靠约定 | 🟡 先做“契约子集 + 校验”，不追求全量类型化 |
| 3 | 任务状态机 | `pending→running→review→done`，返工走 `running`，重做走 `abandoned`+继承新任务；规则只在 `checkMove`/`checkStart`/`manualMoves`，UI 只调用 | **勘误（落地时核对代码）**：`src/mw/work.mjs` 的 `mw_wp` **已有** `planned/active/handoff/review/done` 状态与 `review` 验收态（含角色校验、`revision` 乐观锁），只是规则写在 switch 里且 `desktop/mw/pages/plan.mjs` 手写了一遍按钮判断造成规则漂移 | ✅ 已落地 `src/task-state.mjs` 纯函数收口 |
| 4 | 任务分支隔离 | 开任务即建 worktree + 分支；“worktree 可能是 Agent 工作的唯一副本”，只在**可证明为空**时才删，从不 `--force`，分支保留（`AGENTS.md` §Safety、`packages/protocol/src/worktree.ts`） | **完全没有** worktree | 🟢 见 P0-2 |
| 5 | 委派隔离 | 委派可只读分析，也可在独立 worktree 开发；**caller 必须已提交干净**才能起分支（`core/src/delegation-worktree.ts: committedHead`） | 有 `mw_handoff` + `agent-handoff.mjs`，无分支隔离 | 🟢 见 P0-2 |
| 6 | 会话发送契约 | 两步：`conversations.continue` 起会话 → `send {queue:true}`；停着的会话返回 `chat-not-running`，回合中不带 queue 返回 `chat-busy`（`docs/ARCHITECTURE.md` §通信与版本） | `codex-turn-bus.mjs` + `codex-fork-lock` 有互斥基础，无统一“先起后发”契约 | 🟢 见 P0-3 |
| 7 | 反身份越权 | `ownsProcess`：按进程表父子链校验“你是不是 daemon 为这条会话启动的进程后代”，不信任可被继承的环境变量（`core/src/agent-process-check.ts`，issue #65 产物） | 未做 | 🟢 见 P1-2 |
| 8 | 团队 | 队长（只读：读码、出计划、分工、合并）/ 开发（各自 worktree 写）/ 评审（只读）；成员数不设上限，受并发上限排队（`core/src/squad-*.ts`、`docs/GETTING-STARTED.md` §团队） | 有 `mw_thread` 群聊，无角色与只读约束 | 🟡 见 P1-1 |
| 9 | 并发治理 | 全局“同时运行 Agent 数”默认 20（1–50）；**单会话在外的委派 + 团队调用 + 派出的任务合计 ≤10** | 无 | 🟢 |
| 10 | 通道会话锁死 | 飞书/钉钉/Slack 里的 Agent 默认无工具、不加载用户 MCP 与技能、环境变量清空后启动（`spawnPipeClean`、`capabilities.lockdown`） | 有 `wecom-channel.mjs`，无锁死 | 🟢 见 P1-3 |
| 11 | 多端接入 | 手机走独立网关子进程 + Noise 配对 + E2E 加密，权限在 core 按 `MOBILE_METHODS` 兜底；网页走 `web-gateway`，按 `webMayCall` 收口（`docs/MOBILE.md`、`docs/WEB.md`） | **勘误（落地时核对代码）**：`src/remote/rpc-policy.mjs` **已有** `MOBILE_RPC_METHODS` 白名单 + 参数 sanitizer + `createMobileRpcInvoker`，远程调用在 handler 前拦截；本轮补齐了队列/worktree 新方法的受控白名单与 `code` 错误码透传 | ✅ 已核验并补强 |
| 12 | 多机 | `MULTI-HOST`：一个界面同时连本机/WSL/SSH 多台，数据各在各处，无中心服务器；用 `hostId` 识别“同一台机器” | 走 relay + a2a，路线不同 | 🟡 只借 `hostId` 去重思路 |
| 13 | 插件体系 | 插件后端是短命进程，只能经 `plugin-host.ts` 的方法表调用，逐条查访问范围；`PLUGIN_INTERFACE_VERSION` 独立于应用版本 | 无 | 🔴 远期，现阶段抄不动 |
| 14 | 数据与多租户 | 单用户本地 `~/.antumi`，`node:sqlite` 同步，无租户/鉴权/配额/集群调度 | Hub 本地库同构 | 🔴 BS 平台不能沿用 |

---

## 3. 优先做哪三件（P0）

### P0-1 状态机收口，先有“验收”这一态

原调研判断有误（已按代码核实修订）：`src/mw/work.mjs` 的 `mw_wp` 已具备 `planned→active→handoff→review→done` 闭环（`submit` 进 `review`、`approve/rework` 验收或打回，note 必填，`revision` 乐观锁防并发覆盖）。真实问题是状态判断分散在 `work.mjs` 与 `plan.mjs` 两处容易漂移。本轮将规则收口到纯函数 `src/task-state.mjs`（`canMove`/`canStart`/`manualMoves`/`wpUiActionPlan`），后端 `work.mjs` 门禁与前端 `plan.mjs` 按钮统一调用。

照做要点：
- 状态集合与迁移表落到单一模块（新增 `src/mw/task-state.mjs`），只暴露 `canMove(from,to,ctx)`、`canStart(task)`、`manualMoves(task)` 三个纯函数。
- 渲染层不得自行判断按钮可用性，一律问这三个函数——antumi 这条纪律是它 141 个版本还能保持一致的根因。
- 返工复用同一 worktree；重做则废弃旧任务 + 新建继承标题/详情/依赖的新任务，并改写下游依赖。
- 量级：**M**（1 个新模块 + 桌面端 3 处按钮判断改写 + 迁移脚本）。

### P0-2 任务级 worktree 隔离（当前最大缺口）

现状：多个 Agent 在同一工作目录并行，互相踩文件；`grep worktree` 全仓为 0。

照做要点（顺序不要颠倒）：
1. 开任务前校验 caller 干净：`git rev-parse --verify HEAD` 成功且 `status --porcelain=v2 -z --untracked-files=all` 为空（untracked 也算脏），否则拒绝并说明原因——直接对应 `delegation-worktree.ts: committedHead`。
2. worktree 命名沿用你的规范 `wt-<仓库>-<功能>`，路径归集到 `~/worktrees`；**不要**学 antumi 放数据目录，你的规范更好找。
3. 删除判据照抄它的不变量：可证明为空才删（无未提交、无未被任何 ref 包含的提交、内部无嵌套 worktree），永不 `--force`，分支保留；用户手动清理是唯一例外。
4. 验收看 diff 的“分支起点”取分支创建时的 commit，而不是当前 HEAD，否则会把别人的改动算进来。
- 量级：**L**（新增 `src/worktree.mjs` + `mw_wp`/`mw_handoff` 加 `worktreePath`/`branch`/`baseCommit` 三列 + 清理脚本）。

### P0-3 统一“先起会话再发消息”的契约

现状：会话可能停着、回合可能正忙，调用方各自猜状态，于是出现“消息进了黑洞”和“写锁占用”这类问题。

照做要点：
- 对外只保留一条路径：`continue()` → `send({queue:true})`；`continue` 在会话已运行（含回合中）时原样返回、不重启不打断。
- 明确两个错误码语义：`chat-not-running`（会话停着，需先 continue）、`chat-busy`（回合中且未带 queue）；调用方不需要知道内部状态，只知道这两条规则。
- 重启后 `sessionId` 换新属正常，但上游 provider 的会话 id 要续用，否则上下文丢失——Hub 的 `codex-app-server` 常驻方案里要把这两层 id 分开存。
- 量级：**S**（`src/mw/agent-sessions.mjs` + `src/codex-turn-bus.mjs` 收口，预计 1 天内可落）。

---

## 4. P1 / P2 备选

| 优先级 | 事项 | 落点 | 量级 |
| --- | --- | --- | --- |
| P1-1 | 团队三角色：队长只读、开发写各自 worktree、评审只读；成员确认请求汇总到“等我处理” | `src/mw/threads.mjs`（`mw_thread_member` 加 role）、`src/agent-handoff.mjs` | M |
| P1-2 | 反身份越权：校验调用方是否为该会话启动进程的后代，不信环境变量 | `src/bridge.mjs`、`src/daemon.mjs` | S |
| P1-3 | 通道会话锁死：无工具、不加载用户技能/MCP、清环境变量；需要放开时按接入单独开关 | `src/wecom-channel.mjs`、`src/wecom-delivery.mjs` | S |
| P1-4 | 并发上限显式化：全局同时运行数 + 单会话在外委派/团队/任务合计上限 | `src/mw/agent-sessions.mjs` | S |
| P2-1 | ~~多端方法白名单~~（已存在 `MOBILE_RPC_METHODS`）：本轮补充 `queue` 参数与队列查询/取消、`continue`、只读 worktree 查看进白名单；**工作树清理接口刻意不进远程白名单**防误删目录 | `src/remote/rpc-policy.mjs` | ✅ 已完成 |
| P2-2 | 契约校验层：核心 RPC 入参用 zod/JSON Schema 校验，版本号可协商 | 新增 `src/contract/` | M |

---

## 5. 不可照搬清单（照搬会出事）

| 项 | 原因 |
| --- | --- |
| 直接 fork 或复制代码 | AGPL-3.0-only：对外提供网络服务即触发源码开放义务，与闭源商业化冲突。**只学设计，重写实现。** |
| 商标与品牌资产 | 另有 `TRADEMARK.md`，图标、名称、Agent logo 均不可沿用。 |
| 单用户数据模型 | 无租户、无鉴权、无配额，`~/.antumi` 一人一份；BS 平台要的是“用户 → 空间 → 运行时”的隔离层。 |
| `node:sqlite` 同步写主线程 | antumi 自己也在文档里约束“重活不能上 core 主线程”；多用户场景它会直接成为瓶颈。 |
| “并发 = 20 个本地进程排队” | 这不是调度器，只是进程数闸门；BS 平台需要队列、优先级、超时回收与配额分摊。 |
| 桌面为壳的发布形态 | 它 90% 的复杂度在 Electron/鸿蒙壳与本地替身上，服务端形态用不上。 |

---

## 6. 它已经踩过的坑，可直接当 Bug 清单

1. **空闲 30 分钟就回收 Agent 会话**，所以“Agent 退出 ≠ 任务完成”，任务状态必须由人（或明确规则）推进。
2. **worktree 可能是唯一副本**——清理逻辑必须先证明为空，宁可留垃圾也不能误删。
3. **Agent 自己起的后台服务会继承会话身份**，进而以 A 会话身份调 B 会话的工具（issue #65）→ 必须做进程树校验。
4. **daemon socket 只有“连接被拒”才证明失效**，超时或 EPERM 什么都不证明，误判会重启掉正在跑的 Agent。
5. **本机 WebSocket 任何网页都能连**，必须绑定 127.0.0.1 + token，且 token 落盘 0600。
6. **Electron 主进程绝不能加载原生模块**（node-pty 只进 daemon），否则升级即崩。
7. **复制的机器镜像带着原机 `host-id`**，会让两台机器被认成一台 → 克隆后删掉再启动。
8. **额度耗尽 / 多账号切换**要在会话层做，不能靠用户重开——它做了自动切换到有额度的账号。

---

## 7. 阅读路线（约半天）

| 顺序 | 文件 | 看什么 |
| --- | --- | --- |
| 1 | `docs/ARCHITECTURE.md` | 全文最值钱：进程边界、任务模型、验收流程被写成了可执行规格 |
| 2 | `AGENTS.md` §Principles / §Safety | 工程纪律：插件化阈值、无轮询、成本随变更而非历史增长、worktree 不变量 |
| 3 | `packages/protocol/src/task.ts`、`worktree.ts` | 状态机与 worktree 数据形状 |
| 4 | `packages/core/src/delegation-worktree.ts` | 委派起分支的脏检查与失败拒绝语义 |
| 5 | `packages/core/src/agent-process-check.ts` | `ownsProcess` 反越权链 |
| 6 | `packages/core/src/agents/codex/codex-app-server.ts` | 常驻 app-server + 串行互斥 + `thread/unsubscribe` 释放写锁，与 Hub 同题 |
| 7 | `docs/MOBILE.md`、`docs/WEB.md` | 网关 + 方法白名单的权限收口方式 |

---

## 8. 一句话结论

把 Antumi 当作 **AgentHub 的“已完成参考实现 + 设计审查清单”**：P0 三件事（状态机、worktree 隔离、先起后发契约）能在两周内把它最痛的三个缺口补上；但不要把它当 BS 平台底座，也不要复制任何代码（AGPL）。
