# Codex 桥接写锁占用一键改绑 auto 重试

## 症状

用户在本机桌面端点「重试」多次（回执 attempts 分别达 6 次和 5 次）仍报：

> 桥接失败（2）：Codex 会话 01a29672 正在 Codex 桌面（或其他客户端）中打开并占用写锁。请先在 Codex 桌面关闭或切走该会话标签页，然后点击「重试」；也可解绑后改填 auto 新建独立线程。

本机实证：
- 线程 `01a29672-b980-7e23-8655-1eec25386b6d` 对应 Codex 桌面会话 `name='skill'`（标题「提示词的人物进展」），`cwd=/Users/binny/workspace-sdd`。
- `lsof` 显示该线程最新 rollout 文件被 PID **6540** 持有打开句柄（fd `19u`）。PID 6540 是 Codex 桌面（ChatGPT.app 内 Codex Aperitif）自带的 `codex ... app-server`（2026-12-24 启动）。Hub 绑定该会话的 `cli_session` 正指向它，失败回执为 `inbox=4`、`inbox=5`。

## 根因

1. **仅切走标签页不释放写锁**：Codex 桌面后台标签订阅由桌面自身常驻 `app-server` 维持，切换/切走标签页不会 `thread/unsubscribe`；而 Hub 的 `resumeThread` 写锁重试窗口仅约 2.4s（4 次 × 800ms），只要桌面标签未真正关闭，`thread/resume` 必然持续报 `already has an active writer`。
2. **旧提示「解绑后改填 auto」会导致失败消息静默漏发**：`src/mw/cli-bindings.mjs` 的 `unbindCli` 会执行 `DELETE FROM mw_bridge_receipt WHERE session=?` 清空该会话回执；而 `src/mw/bridge.mjs` 的 `bridgeClaim` 只认领 `(m.seq > after OR r.status='queued')` 的消息。一旦解绑删掉失败回执，`seq <= after`（桥接启动游标）的旧失败消息既无 `failed` 回执可被 `bridgeRetry` 重置为 `queued`，又不满足 `seq > after`，将永远无法被重新投递。

## 改动

- `src/codex-bridge-runner.mjs`：写锁错误文案改为明确说明「仅切走标签页不会释放写锁」，给出关闭标签页稍候重试或点「改绑 auto 新线程重试」两条路径，并警示不要点解绑。重试次数/间隔保持 4×800ms 不变。
- `desktop/mw/pages/team.mjs`：
  - 失败回执的 `lastError` 命中 `/占用写锁|active writer/i` 时，在「重试」旁渲染「改绑 auto 新线程重试」按钮（`.mw-bridge-rebind-auto`）。
  - 点击后实时查询 `mwCliBindings` 拿到当前 `adapter` 与 `workdir`，依次调用 `mwBindCli`（upsert `cliSession: 'auto'`）与 `mwBridgeRetry`，**完全绕过 `unbindCli`**，保留全部失败回执；桥接未运行时额外提示需点击「启动桥接」。
  - 同步修正桥接区说明段落。
- `desktop/styles/pages/team.css`：补 `.mw-bridge-rebind-auto` 紧凑按钮样式（引用 `tokens.css` 语义变量）。
- 测试：`test/bridge.test.mjs` 新增「写锁冲突时不解绑直接改绑 auto 保留失败回执并重发原消息到新线程」；烟测假 `app-server` 增加 `AGENTHUB_FAKE_CLI_BUSY_FILE` 按文件内容模拟指定线程持锁，项目集桥接场景验证失败提示 → 按钮出现 → 原线程持锁解除与否均改绑 auto 新线程 → 原消息正文在新 `turn/start` 送达并收到来自新线程的回写。

![失败回执旁的一键改绑按钮](assets/20261225-codex-lock-rebind-auto.png)

## 验证

- `npm test`：78/78 通过。
- `npm run test:desktop`：全场景通过（首次运行在无关的「向上翻看历史时立即同步保持当前位置」偶发失败，复跑全绿，与本次改动无关）。

## 风险与回滚

- 改绑 `auto` 后该会话后续消息将发往 Hub 新建的独立 Codex 线程（命名 `AH · <会话名>`），不再写回原 Codex 桌面线程；`auto` 首次运行成功后真实线程 ID 会回填绑定，后续轮次续接新线程。若用户希望继续写回原线程，选择「关闭标签页后重试」路径即可。
- 回滚：在 Hub 内点击该会话「编辑绑定」把 `cli_session` 改回原线程 ID 保存，或 revert 对应合并提交后重新构建。
