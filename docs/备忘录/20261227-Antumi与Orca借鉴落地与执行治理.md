# 融合 Antumi 与 Orca：执行治理、worktree 隔离与排队契约备忘录（2026-12-27）

## 1. 参考来源与版权边界
- 参考调研：豆包线程 `xEbivxTjQeS9zY4Ii`（对 `flyhero/antumi` 的架构调研与改造清单）与开源项目 `stablyai/orca`。
- **版权红线**：Antumi 采用 **AGPL-3.0-only** 许可证。本项目只借鉴其架构设计思想（纯函数状态机收口、worktree 隔离执行、先起后发消息契约），**全部代码在 AgentHub Desktop 自研重写，未复制 Antumi 任何源码**。
- Orca 已借鉴并落地的能力：统一 Journal blocks 消息模型（思考/工具块/文本结构化）、隐藏空会话与内容预览、热会话高频同步、本机正文全文索引（默认关闭、显式授权开启，保护隐私）。

## 2. 调研清单核对与勘误（避免误改已有正确逻辑）
对照源码核查后，修订了外部调研清单中的两处误判（详见 `docs/架构/20261227-Antumi架构对照与Hub改造清单.md`）：
1. **WP 状态机并非“残缺无 review 态”**：`src/mw/work.mjs` 的 `mw_wp` 已具备完整五态 `planned / active / handoff / review / done` 和 `review` 验收态（含角色校验、`revision` 乐观锁、`required` note 必填校验）。真实问题是状态判断规则散落在后端 `work.mjs` 和前端 `desktop/mw/pages/plan.mjs` 两处手写比较，容易不一致。因此本次**保持原 5 态枚举不变**（不破坏现有 UI 标签和历史数据），只将规则抽成纯函数模块收口。
2. **远程方法白名单并非“不存在”**：`src/remote/rpc-policy.mjs` 早已有 `MOBILE_RPC_METHODS` Set 与 `createMobileRpcInvoker` 参数清洗器。本次在其基础上增量扩充安全方法并补 sanitizer。

## 3. 本轮落地能力
### 3.1 纯函数任务状态机收口（`src/task-state.mjs`）
- 导出 `WP_STATES`、`WP_ACTION_META`、`wpActionCheck(action, ctx)`、`canMove`、`canStart`、`manualMoves`、`wpUiActionPlan`。
- 后端 `src/mw/work.mjs` 各流转分支统一改调 `wpActionCheck` 校验角色与状态，不通过时仍抛出原文案 Fault `409`「当前角色或状态不允许此操作，请刷新核对」，`required` note 校验保持不变。
- 前端 `desktop/mw/pages/plan.mjs` 按钮可用性改由 `uiActions` 统一驱动，消除前后端规则漂移。

### 3.2 会话忙时排队契约与先起后发（`src/mw/send-queue.mjs` / `src/agent-session-chat.mjs`）
- 新增 SQLite 表 `mw_agent_send_queue` 及 DAO；`sendMessage(options)` 支持 `queue: true`：
  - 空闲时直接执行；忙时写入持久化队列并返回 `{ queued: true, queueId, position, session }`，**入队阶段不写 `mw_agent_message`**，避免半截消息污染会话。
  - 不带 `queue` 的调用保持原有忙时拒绝文案不变，但错误附带结构化 `code: 'chat-busy'`。
- 回合结束在 `finally` 中通过 `queueMicrotask` 自动触发 `drainSendQueue` 按 FIFO 串行消费；遇外部总线忙或回合锁冲突退回 `queued` 并 5 秒退避重试（防忙等死循环）；普通失败标 `failed` 继续后续条目。
- `recoverInterruptedSendQueue` 在启动时把上次崩溃遗留的 `running` 队列项恢复为 `queued` 并延迟 2.5 秒续跑（先落库再起进程）。
- 新增 `continueConversation({ id })`（幂等续接检查，未绑定 `external_id` 抛 `chat-not-running`）、`listSendQueue`、`cancelQueuedSend`。
- 桌面直聊与 Android 1.3.8 文字/语音发送默认传 `queue: true`；桌面输入框上方渲染排队横条（`#1/#2` 序号、取消排队按钮），Android 收到 `queued` 返回时更新状态栏提示排队位置。
- `codex-turn-bus.mjs` 忙错误同样打 `code='chat-busy'`；IPC (`desktop/main.mjs` / `desktop/mw/api.mjs`) 与远程 RPC (`src/remote/host-bridge.mjs`) 错误回包透传 `code` / `status`。

### 3.3 Git worktree 隔离执行与 diff 验收（`src/worktree.mjs` / `src/agent-handoff.mjs`）
- 交接面板新增可选项「独立工作树隔离执行（Git worktree，防并行互踩，脏仓库拒绝）」，默认关闭，用户显式勾选后生效。
- 派发前**预检**（在任何交接落库之前）：非 Git 仓库抛 `not-git-repo`，工作区有未提交改动抛 `repo-dirty`，不会留下半截交接记录。
- 每个非 A2A 目标单独创建独立目录 `wt-<repo>-<slug>-<tag>` 和分支 `wt/<slug>-<tag>`，固定起点 `baseCommit`，交接记录的 `workdir` 更新为该隔离目录后再执行。
- 执行结束后基于固定 `baseCommit` 统计已提交、未提交及 untracked 变更（`files / fileCount / additions / deletions / patch`），回执卡片附带工作树路径、分支与变更摘要。
- 交接卡片和回执卡片渲染「🌿 工作树与变更」按钮，点击弹窗展示完整 diff、文件清单和安全检查结果。
- **安全不变量（安全清理）**：`worktreeSafetyCheck` 在存在未提交/未跟踪文件、嵌套 worktree、非登记 worktree、或 HEAD 包含未合并到其他分支的提交时一律判 `safe: false` 拒绝删除；`removeWorktreeIfSafe` **永不使用 `--force`**，且**只删工作树目录、永远保留分支**。不自动后台清理，只在用户显式点击「安全清理工作树」时执行。

### 3.4 远程 RPC 白名单与手机端边界
- `MOBILE_RPC_METHODS` 新增：`mwAgentSessionContinue`、`mwAgentSendQueue`、`mwAgentSendQueueCancel`、`mwAgentHandoffWorktree`。
- **刻意不开放** `mwAgentHandoffWorktreeCleanup` 到手机白名单，防止手机端远程误删目录；清理仅限桌面本机用户确认后执行。
- sanitizer 严格过滤参数，`mwAgentSessionSend` 仅在 `arg.queue === true` 时透传 `queue: true`，并保留原有 `clientMsgId` 幂等去重。

## 4. 验证证据
1. **单元测试**：新增 `test/agent-governance.test.mjs`（6 个用例覆盖状态机矩阵、worktree 全生命周期与 4 类拒绝清理场景、队列排队/顺序/取消/不落半截消息/崩溃恢复/续接校验、交接隔离脏拒与回执摘要、远程白名单与 sanitizer），全量 `npm test` **163/163 通过**。
2. **桌面 Electron CDP 实测**（0 JS 报错）：
   - `window.agentHub.mwAgentSessionSend` 对不存在的会话返回 `{ error: '会话不存在或尚未建立…', code: 'chat-not-running', status: 409 }`，结构化错误码透传验证通过。
   - 排队横条正确渲染并显示 `#1`、`#2` 序号；点击「取消排队」实测横条消息数减少。
   - 交接面板勾选「独立工作树隔离执行」实测 `checked=true`。
   - 点击「🌿 工作树与变更」弹窗成功展示目录、分支 `wt/task-demo01`、起点提交、变更统计（2 个文件 +3/-0）、安全提示（存在未提交文件）及完整 diff。
   - 演示结束后已清理全部临时会话、演示队列行、演示交接记录与 `/tmp` 演示仓库，未留后台自动执行任务。

### 排队横条与取消排队实测
![排队横条](assets/20261227-antumi-queue.png)

### 独立工作树 diff 验收弹窗
![工作树diff弹窗](assets/20261227-antumi-worktree-diff.png)

### 交接面板独立工作树勾选
![交接隔离勾选](assets/20261227-antumi-handoff-wt-check.png)

## 5. Android 发版
- Android **1.3.8 (versionCode 214)** 已通过 `./gradlew testReleaseUnitTest assembleRelease` 构建，并用 `scripts/publish-android-ota.sh` 发布至 OTA 服务器。
- 线上地址：`https://ah-relay.kfxh.work/dl/AgentHub-Native-1.3.8.apk`（SHA256 与本地包校验一致）。
- 门户介绍页已同步更新至 v1.3.8 并执行部署。

## 6. 风险与回滚
- **队列自动 drain**：开启排队的会话在当前回合结束后会自动续发队列中的消息，这是设计目标；若用户不希望自动续发，可点击横条上的「取消排队」。桌面代码回滚只需 `git revert` 对应 merge commit 并重新执行 `npm run build:app`；数据库新表 `mw_agent_send_queue` 与旧代码兼容（旧代码不读写该表）。
- **worktree 隔离**：默认关闭，不影响既有 @ 交接流程；隔离目录和分支由用户显式确认且通过安全检查后才清理，无数据丢失风险。
