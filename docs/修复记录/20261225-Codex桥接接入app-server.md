# Codex 桥接接入 app-server（解决 Codex 桌面看不到消息）

## 症状

- 用户在 AgentHub 中通过桥接给 Codex 会话发消息，Codex 桌面客户端里看不到对应会话或新消息。
- 桥接回执只有笼统的「Codex CLI 执行失败（退出码 1）；请检查登录、网络或权限提示」，误导用户去排查登录与网络。

## 根因（本机只读诊断 + 实测确认）

1. **目标会话被 Codex 桌面持有写锁，CLI 根本没写进去**：
   - 本机 `~/.agenthub/agenthub.sqlite` 中当时唯一一条绑定指向 Codex 会话 `01a29672…`（桌面中名为 `skill` 的会话），唯一桥接回执为 `failed`，消息发出后 **377ms** 即退出（退出码 1）；Codex `state_5.sqlite` 中该会话 `updated_at` 停在消息发出前。
   - 同参数终端复现拿到 stderr 原文：`thread/resume failed: thread 01a29672-... already has an active writer`。Codex 有单写者机制（`~/.codex/thread-writer-locks/<id>.lock` 文件锁），正在被 Codex 桌面打开的会话不允许外部 `codex exec resume` 写入。
   - 原 `src/cli-adapters.mjs` 直接丢弃 stderr，导致真实原因被掩盖成「登录、网络或权限提示」。
2. **无头 `codex exec` 新建的会话不进 Codex 桌面侧边栏目录**：
   - 桌面侧边栏目录 `~/.codex/sqlite/codex.db` 的 `local_thread_catalog` 只收录 `source='vscode'` 且 `archived=0` 的线程（`originator`、`thread_source` 不限）；`codex exec` 产生的 `source='exec'` 会话 0 条进入目录。

## 改动

- **新增 `src/codex-app-server.mjs`**：独立负责 `codex app-server -c thread_unload_delay_secs=0` 子进程的 stdio 换行 JSON-RPC 通信（`initialize` + `initialized` 握手、请求 ID 匹配、超时、通知订阅、服务端请求回 `-32601` 防挂起、异常退出与 `close()` 时杀进程组清理）。
- **新增 `src/codex-bridge-runner.mjs`**：负责 Codex 桥接轮次生命周期：
  - `auto` 用 `thread/start`（`approvalPolicy='never'`、`sandbox='workspace-write'`、`ephemeral=false`）新建线程，并用 `thread/name/set` 命名为 `AH · <会话名>`，再以真实线程 ID 经 `persistAutoCliSession` 回填绑定；
  - 已有会话用 `thread/resume`（`excludeTurns=true`）续接；
  - `turn/start` 后按 `threadId` + `turnId` 收集 `item/completed` 与 `turn/completed` 中的 `agentMessage` 文本（忽略 reasoning 等内部项）；非 `completed` 状态或超时报明确错误，超时/中止发送 `turn/interrupt`；
  - `finally` 中始终 `thread/unsubscribe` 释放写锁（实测约 2 秒内释放），因此用户可以在 Codex 桌面侧边栏点开 `AH · …` 线程直接查看，甚至可以自己发消息；
  - 遇到 `already has an active writer` 先短暂重试（覆盖刚 unsubscribe 的锁释放窗口），仍占用则返回明确中文提示（关闭/切走 Codex 桌面标签页后点「重试」，或改绑 `auto`）。
- **改 `src/bridge.mjs`**：Codex 默认走上述 app-server runner（保留豆包走 `runCliTurn`；`AGENTHUB_CODEX_TRANSPORT=exec` 可回退）；「停止桥接」关闭 app-server 客户端与进程，重启桥接会按需重新拉起。
- **改 `src/cli-adapters.mjs`**：捕获 stderr（上限 64KB），非零退出附带末尾错误摘要，不再盲猜登录/网络。
- **默认绑定与界面（`src/cli-sessions.mjs`、`src/mw/cli-bindings.mjs`、`desktop/mw/pages/team.mjs`）**：
  - `bindAllCli` 与 `matchDefaultBindings` 新增 `preferNewCodex`；默认绑定弹窗新增「Codex 会话来源」选项（默认「优先新建独立线程」，手动也可选匹配旧会话）；「启动时默认绑定全部」补齐 Codex 时也默认使用 `auto`；
  - 更新桥接栏说明，讲清 `AH ·` 线程在 Codex 桌面侧边栏可见、写锁释放与桌面占用处理方法。

## 验证

- 真实协议探针（在 `/tmp` 下新建独立探针线程，未写入任何用户既有会话）：
  - `thread/start` → `thread/name/set` → `turn/start` 约 17 秒 `completed`，回复「收到」；
  - `thread/unsubscribe` 后写锁文件释放；再次 `thread/resume` 提问上下文问题，模型准确回答上一轮内容，证明跨轮上下文连续；
  - 两个独立 app-server 并发 resume 同一线程时后者准确收到 `already has an active writer`；
  - 新建的 `source='vscode'` 探针线程随后被桌面目录 `local_thread_catalog` 收录（`originator` 不限），确认侧边栏收录条件满足。
- `npm test`：51 项全部通过（新增 `test/codex-app-server.test.mjs` 覆盖真实 stdio JSON-RPC 帧解析、乱序响应/通知、只取最终答复、超时/中止 interrupt + unsubscribe、app-server 中途退出立即失败；更新 `test/bridge.test.mjs` 覆盖默认 app-server 调用、`preferNewCodex`、写锁冲突回执与恢复、stderr 透传）。
- `npm run test:desktop`：全部通过（假 CLI 支持 app-server JSON-RPC，烟测断言日志包含 `thread/resume` 与 `thread/unsubscribe`）。

## 截图

![Codex app-server 桥接](assets/20261225-codex-appserver-bridge.png)

## 风险与回滚

- Codex 桌面侧边栏 `local_thread_catalog` 由桌面进程定时扫描同步，新建 `AH ·` 线程在桌面上出现有分钟级延迟（实测约 1–2 分钟），切换/刷新桌面列表可更快看到。
- 若用户手动绑定了 Codex 桌面正打开的会话，首次执行仍会返回写锁占用提示（这是 Codex 单写者设计，不是 Hub 故障），关闭/切走桌面标签后点「重试」即可；使用 `auto` 独立线程可避免抢占用户自己的会话。
- `approvalPolicy='never'` 下桥接自动回合不会弹审批，越权操作会被沙箱自动拒绝，适合无人值守后台执行。
- 回滚方式：代码层面可将环境变量 `AGENTHUB_CODEX_TRANSPORT=exec` 切回旧无头 `exec` 桥接（受上述桌面可见性限制），或 `git revert` 本次合并提交。已有绑定数据（`mw_cli_binding`）结构未变，无需数据库迁移。
