# 借鉴 Alma 落地 Relay 防互顶、手机前台活性与快照合并账本

- 日期：2026-12-27
- 参考仓库：`yetone/alma`（MIT），重点参考复盘 PM-266（Relay 互顶）、PM-267（手机假在线与回执时序）、PM-011（`threadStateLedger` 快照覆盖流式消息）。
- 分支 / 工作树：`feat/relay-resilience` / `~/worktrees/wt-agenthub-desktop-relay-resilience`

## 一、症状

1. 多桌面实例（如打包 App、dev Electron、遗留 daemon）共用 `~/.agenthub/remote-access.json` 同一 `deviceId` 时互相顶下线：中继向旧宿主连接上的所有手机发 `host-offline`（「桌面端连接已切换，正在重连」）并关闭手机连接，手机反复闪「桌面端离线 / 桌面端连接已切换」。
2. 手机端收到「宿主切换」信号后走 1s～15s 指数退避重连，切换空窗期长；切回前台时 `ensureConnected()` 对 `ONLINE` 直接返回，半开黑洞链路最长要等 35s 心跳超时才自愈。
3. 桌面会话详情同时存在 `openSession`、`refreshLive` 与 4s 轮询多条拉取路径，慢响应晚到会把已更新的消息列表覆盖回旧快照，或在切换会话瞬间写入上一个会话内容；Android 全量快照（`isFull=true`）直接丢弃 `existing`，可能抹掉请求在途期间追加的更高序号消息。

## 二、根因

1. `relay/server.mjs` 采用「后来者赢」策略，用 close code `4009` 顶掉同 `deviceId` 旧宿主；而 `src/remote/relay-connector.mjs` 的 `close` 处理只特判了 `4403`/`4003` 鉴权失败，对 `4009` 照样调 `scheduleReconnect()`（1s 起步退避），把对方再顶回去，形成互顶循环。
2. Android `HubClient` 未区分 `host-offline` 是「真离线」还是「宿主切换」，`handleHostOffline` 一律 `scheduleReconnect()`；前台恢复仅判断状态枚举，没有主动探活机制。核对源码确认：`connect-host` 与 `hello` 经同一 TCP/WebSocket 按序发送、Relay 与宿主隧道路由器均同步顺序处理（且中继不会给手机回隧道就绪帧），因此原握手顺序本身安全，**未**改动为等待确认帧。
3. 详情多路异步请求之间无请求序号账本与归属校验；Android `SessionCacheMerger.merge` 在 `isFull=true` 时不合并 `existing` 中任何消息。4s 轮询分支原先直接 `call('mwAgentSession', { id })` 未带 `includeTools`，开启工具块显示后会被轮询刷掉，本次一并修正。

## 三、改动

1. **Relay 4009 防互顶与手动接管**
   - `src/remote/relay-connector.mjs`：收到 close `4009` 进入 `state='replaced'`、`replaced=true`（`info()` 暴露 `replaced`/`replacedAt`/`lastCloseCode`），`scheduleReconnect` 与 `connect` 在 `replaced` 时直接返回；新增 `takeOver()` 清除 `replaced` 并立即重连。`start`/`restart`/`stop` 显式操作可解除 `replaced`。
   - `src/remote/host-controller.mjs`、`desktop/preload.cjs`：新增白名单 IPC `mwMobileAccessTakeOver`。
   - `desktop/mw/mobile-access.mjs`、`desktop/styles/components-mobile-access.css`：弹窗固定 DOM 节点 `#mAccessTakeoverBar`（3s 轮询不重建按钮），显示琥珀色提示与「改用这台桌面接入」按钮，公网中继胶囊显示「已被另一实例接管（已暂停自动重连）」。
2. **Android 前台活性与切换立即重连**
   - `HubReconnectLogic.kt`：新增 `isHostSwitchReason`（识别「已切换」/`replaced`）、`shouldProbeOnResume`（ONLINE 且超过 12s 未收帧）、`isProbeExpired`（5s 探活窗口无入站帧）纯函数。
   - `HubClient.kt`：`handleHostOffline` 与 `handleDisconnect` 识别切换信号立即 `reconnect()`（清 `reconnectAttempt` 立即建新连接，旧 socket 回调由 `webSocket !== ws` 自动隔离）；新增 `checkAliveOnForeground()`：离线态立即重连，ONLINE 久未收帧发 `ping` 并在 5s 无入站帧后 `ws.cancel()` 触发重连（任意入站帧到达即撤销超时定时器）。首页 `MainActivity.onResume` 与详情页 `SessionDetailActivity.onResume` 调用该方法。
3. **快照合并账本**
   - Android `SessionCacheMerger.merge`：`isFull=true` 时保留本地 `seq > 快照最大 seq` 的尾部消息，窗口内仍以快照为准。
   - 桌面新增 `desktop/mw/detail-snapshot-ledger.mjs`（单调递增 `seq` + `committedSeq` 校验），`agent-sessions.mjs` 的 `openSession`、`refreshLive`、`toggleToolBlocks`、4s 轮询统一经账本 `commit` 后才写 `detail`，且轮询改用 `fetchDetailWithTools(target)` 保留 `includeTools` 参数。

## 四、验证

- 单测：`npm test` **191/191 全绿**（新增 `test/relay-connector.test.mjs` 4009 停手与 `takeOver` 用例、`test/detail-snapshot-ledger.test.mjs` 乱序与切会话拒绝用例）。
- Android JVM 单测与构建：`./gradlew testDebugUnitTest assembleRelease` 全绿（`HubReconnectLogicTest` 新增前台探活/切换判定用例，`SessionCacheMergerTest` 新增全量快照保留尾部新消息用例），版本升级至 `1.3.18 (224)`。
- 桌面烟测：`npm run build && npm run test:desktop` 全绿；`scenario-mobile.mjs` 新增真实链路：测试中继对桌面发 `4009` 关闭 → 断言 `replaced=true` 且 1.2s 后中继 `onlineHosts` 无新宿主上线（未自动重连） → 弹窗显示接管条 → 点击「改用这台桌面接入」→ 桌面恢复 `connected`。
- 真实桌面重启后 CDP 检查 `mwMobileAccessStatus().relay` 正常连接公网中继：`connected: true, state: "connected", replaced: false`，`window.agentHub.mwMobileAccessTakeOver` 为 `function`，局域网服务 `running: true`；Android `1.3.18 (224)` OTA 已通过发布脚本线上 SHA-256 强校验。
- 截图：

![4009 被接管提示与手动接管按钮（烟测虚构数据）](./assets/20261227-relay-replaced-takeover.png)

## 五、风险与回滚

- **风险 1**：两台实例若都要用，后开的一台不会自动抢回，需要点「改用这台桌面接入」——这是预期防互顶行为，避免手机被反复踢下线。
- **风险 2**：手机前台探活 5s 无响应主动 `cancel` 重连，若服务器严重卡顿超过 5s 未回任何帧会触发一次重连；由于窗口内收到任何入站帧即撤销定时器，正常 WS 心跳（20s ping / pong）与 RPC 响应都能满足活性，误杀概率极低。
- **回滚**：
  - 桌面端：`git revert` 本合并提交后重启 Electron 即可；关闭弹窗开关重开也可临时恢复自动重连。
  - Android OTA：服务器保留上一版清单备份 `native-android-version.json.bak-latest` 与历史 APK（1.3.16 即 versionCode 222），但 Android 不允许低 versionCode 直接覆盖高 versionCode，回退应以发布更高 versionCode 的修复包为准。

## 六、未纳入本次的参考项（已记入待办）

- iOS 原生端收到 `host-offline` 当前只置状态不主动断开重连，且无前台探活，已记入 `docs/待办/移动端切换活性与离线推送后续项.md`。
- Alma 借鉴第 4 条「agent 跑完/提问且用户不在电脑前时经 Relay 推 APNs/FCM 锁屏通知」属跨端新特性，一并记入上述待办跟踪。
