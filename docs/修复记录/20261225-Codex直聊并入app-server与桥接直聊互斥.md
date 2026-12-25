# Codex 直聊并入 app-server 与桥接/直聊互斥

- 日期：2026-12-25
- 状态：已完成

## 症状

1. 用户在 Hub「Agent 会话」底部直聊绑定/同步的 Codex 线程（如总调度 `AH · 项目总调度`）时，Codex 桌面端同一对话框发消息被「已在另一个应用中打开 / 请先在那边关闭会话，才能在这里继续」拦截。
2. 「Agent 团队」CLI 桥接与「Agent 会话」直聊两条通道各自为政：桥接用常驻 `codex app-server`（每轮 `thread/unsubscribe` 释放写锁），直聊却走 `codex exec resume` 无头子进程，长跑期间持续占用 rollout 写锁，且两条通道没有跨通道互斥。
3. 直聊超时报错偶发误报「豆包 CLI 执行超时，请检查会话后重试」，且 Codex 直聊过程事件依赖 `exec --json`，与桥接的 app-server 事件格式不一致。

## 根因

- Hub 内同一 Codex 线程存在两条互不协调的写入路径：`agent-session-chat.mjs` 统一调用 `runCliTurn` → `codex exec resume`（无 `--json` 长跑持锁、无写锁释放协议），而 `bridge.mjs` 走 `codex-bridge-runner`（app-server + `thread/unsubscribe`）。
- 跨通道没有以真实 Codex 线程 ID（`cli_session`）为粒度的互斥锁：桥接只看 `active`（按 Hub 角色会话 ID 去重），直聊只看 `inFlight`（按 Agent 会话行 ID 去重），同一 `external_id` 可被两边同时执行，争抢单写者锁。

## 改动

1. **统一 Codex 通道到 app-server**
   - 新增 `src/codex-turn-bus.mjs`（`createCodexTurnBus`）：在 Electron 主进程内由 `desktop/main.mjs` 创建唯一实例并同时注入 `bridge` 与 `agentChat`（`@` 交接的 `sendMessage` / `sendNewSessionTurn` 自动复用同一总线）。
   - 总线共享一个惰性创建的 `createCodexBridgeRunner`（同一个常驻 `codex app-server -c thread_unload_delay_secs=0` 子进程）；按「桥接租约 + 在途轮次数」引用计数管理生命周期：停止桥接或直聊结束后，仅当无桥接租约且无在途轮次时才关闭 app-server 子进程，绝不因停止桥接误杀正在进行的直聊。应用退出（`will-quit`）统一 `codexBus.close()`。
   - `agent-session-chat.mjs`：Codex 直聊（含新建会话与 `kind:'new'` 交接目标）默认走 `codexBus.runTurn`（`AGENTHUB_CODEX_TRANSPORT=exec` 显式回退时保留旧 `runCliTurn` 路径；未传 `codexBus` 的注入测试也保持原 `runTurn` 行为）。豆包直聊不受影响。
2. **同一线程跨通道串行互斥与提示**
   - 总线按真实 `cliSession`（非 `'auto'`）维护内存线程锁（检查与占用之间无 `await`，Node 单线程下原子）。
   - **直聊撞桥接/他处直聊**：在写入用户消息前预检 `isThreadBusy`，立即抛 `409` 中文提示（区分「由 CLI 桥接执行任务」或「另一条直聊消息」，附已运行秒数），不写入会话消息、不伪造回复；锁在 `runTurn` 内原子二次获取兜底。
   - **桥接撞直聊**：`bridge.tick()` 在 `bridgeClaim` 前检查 `codexBus.isThreadBusy(binding.cliSession)`，若被直聊占用则本轮跳过（不标 `running`、不计 `failed`、不生成失败回执）。直聊锁释放时触发总线 `onThreadIdle` → `bridge.wake()` 立即消费排队消息（这不是失败自动重跑：消息从未被领取或失败，桥接失败仍只手动重试）。
   - 每轮结束（含超时、打断、异常）统一在 `runCodexTurn` 的 `finally` 中 `thread/unsubscribe` 释放写锁。
3. **直聊实时过程与 `turn/interrupt` 打断**
   - `src/codex-bridge-runner.mjs` 的 `runCodexTurn` 增加 `onEvent`、`idleTimeoutMs`、`timeoutStatus` 参数：监听匹配 `threadId` 的 app-server 通知并转发给 `createLiveTurnTracker`，直聊超时状态码传 `504`，并支持 5 分钟空闲超时。
   - 新增 `src/codex-app-server-events.mjs`：把 app-server camelCase 通知（`item/completed` 的 `agentMessage` / `commandExecution` / `reasoning` / `fileChange`、`item/agentMessage/delta`、`turn/started`、`turn/completed`）转换为 `cli-stream-events.mjs` 可识别的行；`cli-stream-events.mjs` 支持 `item.delta` 累加实时增量文本（后续 `item/completed` 完整文本覆盖，不重复）。
   - 打断：`signal` 触发后立即注册 `turn/interrupt` 调用并 `notifyWake()` 唤醒等待循环（不必等 250ms 轮询），`interruptSent` 单飞去重，`agent-session-chat` 把手动打断归一为 `499` / `status:'interrupted'`，保留已产生的部分输出；打断后写锁已释放，可立即再次发送。

## 验证

- 新增 `test/codex-turn-bus.test.mjs`（5 个用例，真实 fake app-server 子进程 JSON-RPC 测试）：
  1. 直聊走 app-server（`thread/resume` + `turn/start` + `thread/unsubscribe`），`commandExecution` 与文本增量实时进进度卡，最终消息 `meta.steps` 保留工具步骤，无 `exec` 调用，空闲后关闭 app-server 子进程；
  2. 手动打断发出 `turn/interrupt` 与 `thread/unsubscribe`、保留部分输出、`status:'interrupted'`，随后立即再发正常完成；
  3. 直聊占用时桥接同线程不 `claim`（不计失败），直聊自然结束后桥接自动唤醒并在 `thread/unsubscribe` 之后发起桥接 `turn/start`；
  4. 桥接占用时直聊立即报 409 且不写入会话消息、不并发第二个 `turn/start`；
  5. `AGENTHUB_CODEX_TRANSPORT=exec` 显式回退旧 `runTurn`。
- `npm test`：83/83 全部通过。
- `npm run test:desktop`：全部场景通过；更新烟测假 CLI 的 `app-server` 分支（支持直聊精确回复、交接回复、`SMOKE_LONG_RUNNING` 挂起与 `turn/interrupt`），新增断言确认直聊经 `app-server turn/start`、结束 `thread/unsubscribe`、打断发 `turn/interrupt` 且全程未 `spawn exec`。
  - 烟测截图 `20261225-codex-appserver-chat.png`（直聊回复与执行过程记录）：

    ![Codex app-server 直聊](assets/20261225-codex-appserver-chat.png)

  - 实时进度与打断截图 `20261225-cli-live-progress.png`（现已由 app-server 事件驱动）：

    ![app-server 直聊实时进度与打断](assets/20261225-cli-live-progress.png)

## 风险与回滚

- **并发占用窗口**：总线锁仅约束 Hub 内部桥接与直聊；若用户在 Codex 桌面手动打开同一 `cliSession` 并发对话，仍受 Codex 自身的单写者锁约束（会收到明确「占用写锁」提示）。建议绑定/直聊使用 `auto` 或 `AH ·` 独立线程。
- **内存锁生命周期**：线程锁存于 Electron 主进程内存，应用退出后自然清空；桥接在总线上的排队消息仅指尚未 `claim` 的新收件箱消息，不会自动重跑历史失败回执。
- **回滚方式**：临时回滚可设置环境变量 `AGENTHUB_CODEX_TRANSPORT=exec`（桥接与直聊同时回退旧 `exec` 路径，但会失去写锁互斥与 `turn/interrupt`）；代码层面可用 `git revert` 回退本功能提交。
