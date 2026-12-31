# 2026-12-31 Go 本地 Hub 补齐云端会话同步 push/pull

- 状态：**已本机生产上线（2026-12-31 08:36 起 daemon PID 99190，60s 循环）；PR#26 Draft 堆叠 PR#25，待 PR#25 合并后 retarget main；待手机/网页多端真机复验**
- 分支：`feat/go-cloud-sync`（堆叠在 PR#25 `feat/go-hub-codex-lease` @ `6be8570` 之上；PR#25 合并 main 后 retarget 到 main）
- 工作树：`~/worktrees/wt-agenthub-desktop-go-cloud-sync`
- 关联：`docs/修复记录/20261230-Go手机中继接管与如意MCP移动链路.md`（其中「云端同步 push/pull」列为未完成项）；旧 Node 参考实现 `src/cloud/cloud-client.mjs`、`src/cloud/service.mjs`、`src/mw/cloud-sync.mjs`、`src/mw/agent-sessions.mjs`；服务端 `server-go/internal/cloudhttp/server.go`、`server-go/internal/store/sessions.go`

## 1. 背景与结论

旧 Node/Electron 桌面在 2026-12-31 00:49 前后被优雅停止后，云端会话同步（`/cloud/v1/push`、`/cloud/v1/changes`、`/cloud/v1/messages`）随之暂停；当时唯一在跑的 Go 宿主 PID 62697（`~/.compere/bin/compere-hub-go-mobile --mobile-host --lan-listen :43821 --listen 127.0.0.1:43840`）只接管了中继 `/ws/host` 隧道与 LAN H5，**不含任何 cloud 同步代码**（源码与二进制 `cloud`/`/cloud/v1` 命中为 0）。

服务端 `https://ah-relay.kfxh.work/healthz` 的 `cloudSync:true` 只是能力开关，不代表端侧在同步。最后一次成功同步为 `~/.compere/cloud-sync.json` 记录的 `lastPushAt=1798649182026` / `lastPullAt=1798649182048`（2026-12-31 00:46:22），pull 游标 `{"since":9105,"updatedAt":1798649182047}`。

本期在 Go Hub 主线补齐**会话 + 消息正文/meta** 的 push/pull 数据面，对齐旧 Node 协议，替代已封存的 Node 桌面同步循环。

## 2. 本期范围（一期）

- **push**：扫描旧库 `agenthub.sqlite` 的 `mw_agent_session` / `mw_agent_message`，按会话指纹做脏判定、增量窗口/全量快照、15 会话且 8MB 拆包，成功后才写游标。
- **pull**：`/cloud/v1/changes` 游标分页 → 按 `deviceId\x00originId` 去重 → `/cloud/v1/messages` 分页拉全 → 写本地 `mw_cloud_session` / `mw_cloud_message` 镜像；支持 `cursorExpired` 全量回退（`/cloud/v1/sessions` 翻页 + `since=0` 对齐游标）与安全游标（只推进到第一个未处理变更之前）。
- **配置复用**：直接读 `~/.compere/cloud-sync.json` 的账号令牌/设备身份（`ahcs_...`，0600，不明文打印），Go 宿主接管后无需重新登录；`AGENTHUB_CLOUD_*` / `COMPERE_CLOUD_*` 环境变量可覆盖。
- **调度与 CLI**：daemon 默认 `auto`（有令牌且 `enabled!==false` 即 60s 循环，启动 2s 后先跑一轮）；另提供一次性与只读演练模式。
- **测试**：脱敏、配置读写/0600/未知字段保留/env 覆盖、HTTP 客户端与错误解析、push 干净跳过/增量窗口/新会话全量/15 会话拆包/成功后才写状态/脱敏、pull changes 去重与安全游标/超上限不越界/404 跳过/游标过期全量回退、dry-run 零写入、旧 Node 状态导入的保守增量。

## 3. 关键实现决策

1. **独立推送状态键 `cloud_push_state_go:<id>`**：Go 自管 `{goV:1,quickSig,maxSeq,pushedCount,pushedAt,imported}`，不写 Node 的 `cloud_push_state:<id>`，避免与旧版本互相覆盖；首次遇到某会话时**只读导入**旧键的 `quickSig/maxSeq/pushedCount` 作为种子（标记 `imported:true`），push 成功后才落 Go 键。
2. **pull 游标继续共享 `cloud_pull_cursor`**：它是通用 change 游标，Node 回滚后也能续上。
3. **首次接管保守策略**：导入态会话在「消息计数收缩」时不走全量快照，只走增量窗口，避免 `fullSnapshot` 的 DELETE 语义删掉云端已有消息；seq 不连续/无状态/`maxSeq=0` 仍按全量处理。
4. **一期不传 `artifacts` 与 canonical `blocks`**：服务端在 `artifacts` 缺省时不删除云端产物，`blocks` 存 NULL；Web 仍按消息 body 渲染 Markdown。因此不做资产 blob 上传与 blocks 构建（见后续阶段）。
5. **指纹逐字段对齐 Node 实测**（`src/mw/agent-sessions.mjs` + `src/cloud/cloud-client.mjs`）：
   - `quickSig = JSON.stringify([title,cwd,preview,updated_at,message_count,pinned,unread,last_read_seq])`；
   - `preview` 是列表层「最后一条消息 body」折叠空白后**按 UTF-16 码元截 80 并追加 `…`**（推送 payload 的 600 截断对它是空操作）；
   - `pinned` 在指纹里是库内整数 `0/1`（不是布尔）；`cwd`/`updated_at` 的 SQL NULL 必须序列化为 `null`；
   - `unread` = `role='assistant' AND seq>last_read_seq` 计数；`updated_at` 真实库存在 INTEGER/REAL/NULL 混合存储，扫描用 `any` + 宽松转换，REAL 小数与 NULL 均保真。
6. **旧库访问独立连接**：`internal/cloudsync` 不依赖 `mobilehost`，自带 `LegacySource`（rw 连接 + `busy_timeout`；dry-run 用 `query_only=ON` 只读连接），只写 `mw_setting` 同步键与 `mw_cloud_*` 镜像，绝不改 `mw_agent_session/message`。
7. **并发与安全**：`Service` 互斥保证同一时刻只跑一轮；HTTP Bearer 鉴权、90s push 超时、错误体兼容 `{"error":"..."}` 与 `{"error":{"message":...}}`；令牌只进 Authorization 头，不进日志/结果 JSON。

## 4. CLI 与接线（`hub-go/cmd/hub/main.go`）

- `--cloud-sync=auto|on|off`（默认 `auto`；`on` 会忽略 `enabled:false`，`off` 完全不启动）
- `--cloud-sync-once`：跑一轮后退出（不启动 HTTP/relay/mobile 宿主）
- `--cloud-sync-dry-run`：只读库 + 只读 GET，**不 POST、不写状态/游标/镜像/配置**（可与 `--cloud-sync-once` 组合，单独出现也按一次性演练处理）
- `--cloud-sync-direction=both|push|pull`、`--cloud-sync-full-pull`、`--cloud-sync-max-sessions=60`
- daemon 模式独立于 `--mobile-host`，二者可并存；默认部署命令（含 `--mobile-host`）在替换新二进制并重启后会自动开启同步。

## 5. 验证记录（2026-12-31 上午，macOS XBB）

- `gofmt -l` 无输出；`go vet ./...` 通过；`go test ./...` 全绿（含 `internal/cloudsync` 全部用例）。构建必须 `GOTOOLCHAIN=auto /opt/homebrew/bin/go`（go.mod 声明 `go 1.26.0`，系统默认 1.24.3）。
- 临时只读二进制 `/tmp/compere-hub-cloudsync-dry`（**未覆盖** `~/.compere/bin/compere-hub-go-mobile`）对生产库 + 生产云做 dry-run：
  - 候选会话 **1190**（与 Node 最后一次 `scanned 1190` 一致；库内 1191 行，差额为 `auto:`/不支持类型）。
  - 指纹对齐后稳定轮次：**skippedClean=1190、scannedDirty=0、0 推送**；随后因 H5/手机打开会话产生 `last_read_seq/unread` 阅读态变化，出现 4–5 个真实脏会话（诊断逐字段确认仅 `unread/last_read_seq` 变化），计划增量推送 44 条、约 96KB、1 个批次，无全量快照。
  - pull：`GET /cloud/v1/changes?since=9105&limit=200` 鉴权通过，`changesPending=0`、`cursor=9105`、`fallbackFull=false`。
  - **零写入核查**：dry-run 前后 `cloud-sync.json` mtime 不变（`1798649182`）、`cloud_push_state_go:*` 键数 0、`cloud_pull_cursor` 仍为 `{"since":9105,...}`；旧库以 `query_only` 打开。
- 生产进程 PID 62697 全程未重启，`~/.compere/bin/compere-hub-go-mobile` 未替换，未对生产云端发起任何 POST。

## 6. 上线/切换步骤与执行记录（2026-12-31 08:34–08:38，已按顺序执行）

> 背景：原生产宿主 PID 62697 已于 **08:31:22 收到 SIGTERM 优雅退出**（日志 `收到退出信号，开始优雅停机…`，非崩溃；无 launchd/LaunchAgent 托管，不会自动拉起），故步骤 ③ 实际是「启动新宿主」而非「重启旧进程」。

1. **真实 pull（08:34:21，exit 0）**：`--cloud-sync-once --cloud-sync-direction pull` → `ok:true`，`pulledSessions=0、changesPending=0、cursor=9105、fallbackFull=false`；`mw_cloud_session=1193 / mw_cloud_message=32260` 行数不变（无破坏性写入），游标 `since=9105` 不变仅刷新 `updatedAt`，`cloud-sync.json` 原子更新 `lastPullAt`、`lastError=""`，令牌/账号/设备身份保留。
2. **真实 push（08:34:43，exit 0）**：`--cloud-sync-once --cloud-sync-direction push` → `scannedDirty=5、pushedSessionsCount=5、changedOnServer=5、messagesUpsertedOnServer=52、batches=1、estimatedBytes=111744`，1185 clean；成功后写入 5 个 `cloud_push_state_go:<id>`（含 quickSig/maxSeq/pushedCount/pushedAt），`lastPushAt` 更新、`lastError=""`。服务端 `GET /cloud/v1/stats`：`sessions=1193、messages=32260、devices=1、artifacts=602、blobBytes=49816456、lastSyncAt=1798677284179`（与本次 push 时刻一致）；`/cloud/v1/me` 为 `oymy`（admin，displayName binny）。
3. **幂等 + pull 回收（08:35:10，`direction=both`）**：第二轮 push `scannedDirty=0、skippedClean=1190、pushed=0、batches=0`（不再 POST）；首次 push 产生 5 条 changes（9106–9110），pull 实拉 `pulledSessions=5、changesPending=5`，安全游标 `9105→9110`；镜像行按 `deviceId+originId+seq` 原地 upsert，行数仍 1193/32260（无重复）。
4. **备份与安装（08:35:43）**：旧二进制（PR#25 `6be8570` 构建，17,113,506 字节，sha256 `1d3e76e5…c23d7`）备份为 `~/.compere/bin/compere-hub-go-mobile.bak-6be8570-20261231-083543`；新二进制（HEAD `4b3df55`，17,328,066 字节，`--help` 含 7 个 cloud-sync 参数）安装到 `~/.compere/bin/compere-hub-go-mobile`。
5. **启动与守护验证（08:36:21 起）**：以原参数 `--mobile-host --lan-listen :43821 --listen 127.0.0.1:43840`、原 cwd `~/worktrees/wt-agenthub-desktop-go-codex-lease/hub-go`、`setsid` 脱离启动，新 **PID 99190**（PPID=1，pidfile `~/.compere/logs/compere-hub-go-mobile.pid`，日志追加 `~/.compere/logs/compere-hub-go-mobile.log`）。启动日志含 `云端会话同步已启动 mode=auto interval=60s device=dev-579f8118b078489e` 与中继 `鉴权成功 deviceId=cb9b7f18`；`*:43821`（LAN H5，`GET /` 200、`<title>Compere</title>`）与 `127.0.0.1:43840`（HTTP 404 为正常根路径）监听正常；`/healthz` `onlineHosts=1`（验证时 `activeClients=0`，手机未在前台，打开即连）。
6. **持续循环**：首轮 08:36:23、次轮 08:37:24（间隔 60s）均 `push clean=1190/dirty=0/pushed=0`、`pull changesPending=0/cursor=9110`、`lastError=""`，日志无 locked/error/panic；`mobilehost` 与 `cloudsync` 两个连接共存于 WAL 库无锁冲突。
7. **多端复验已完成（2026-12-31 08:49–09:04，详见第 9 节）**：真机 1.3.45 读态变更实时上云、网页控制台跨端可读；模拟器为 12-28 旧调试夹具，升级 1.3.45 后仍需重新配对（非同步故障）。余：继续观察更多同步周期与断线重连；PR#25 合并 main 后将 PR#26 retarget。

## 7. 风险与回滚

- **风险**：首次真实 push 会把本机 1190 个会话的近期增量窗口与头部信息上传（当前指纹已对齐，预期仅上传后续变化，不会全量风暴）；Go 全量快照会把对应消息的 `blocks` 置空（一期不传 blocks），但正文/meta 与云端产物（artifacts）保留。
- **回滚**：
  - 配置级：`--cloud-sync=off` 或把 `cloud-sync.json` 的 `enabled` 置 `false` 后重启即可停止，不影响 relay/LAN。
  - 二进制级（最快回滚）：停 PID 99190，用备份 `~/.compere/bin/compere-hub-go-mobile.bak-6be8570-20261231-083543` 覆盖回 `~/.compere/bin/compere-hub-go-mobile` 并按原参数启动；或保留新二进制但加 `--cloud-sync=off` 重启（仅停同步，不影响 relay/LAN）。需要彻底回到 Node 桌面时，按 `docs/修复记录/20261230-Go手机中继接管与如意MCP移动链路.md` 从 `wt-agenthub-desktop-restore-ux` 启动旧 Node（Node 会继续用共享 `cloud_pull_cursor` 与原 `cloud_push_state:` 键，互不破坏）。
  - 数据级：Go 只新增 `cloud_push_state_go:*` 键与 `mw_cloud_*` 镜像写入，删除这些 Go 键即可回到「首次导入」状态；`mw_agent_session/message` 从不被本包修改；无 schema 变更（镜像表 `CREATE TABLE IF NOT EXISTS` + 幂等补 `blocks` 列）。

## 8. 后续阶段（本期不做）

- 资产 blob 上传与 `CLOUD_ASSET_VERSION` 预算/断点（参考 `src/cloud/cloud-assets.mjs`）、canonical blocks（`src/mw/canonical-store.mjs`，`CLOUD_BLOCKS_VERSION=1`）。
- SSE `/events` 实时触发拉取（当前 60s 轮询）；网页 `send-tasks/claim|complete` 与 agentChat 执行。
- raw 原始层同步（`raw-sync.mjs`）、云端恢复 resume-manager、`/cloud/v1/raw/*`。
- 手机 RPC / H5 暴露 `mw_cloud_*` 镜像（参考未合并分支 `fix/mobile-cloud-session-fallback` @ `bb4269a`），以及实时事件 seq/epoch/buffer 与 FIFO。
- 已删会话在 changes 中的 404 已做跳过推进；如后续遇到永久缺失但非 404 的错误，需要加死信/跳过策略避免游标停滞。

## 9. 真机 + 网页多端复验（2026-12-31 08:49–09:04，macOS XBB）

> 本轮**只做只读核验与模拟器升级，未改宿主代码/配置、未重启 PID 99190、未从网页/手机发送任何消息**；生产宿主始终为 08:36 启动的同一进程。

### 9.1 真机 `33325df`（小米 HyperOS 24122RKC7C，Compere 1.3.45/251，经生产 relay）

- 列表基线（08:49）：在线徽标「Compere 在线 · Android 原生客户端」，1189 个会话 / 5900 条未读（隐藏空会话；库内 `mw_agent_session` 1191 行）；目标会话「ach移动端」`doubao:38461932022507778`（251 条，cwd `/Users/binny/workspace-sdd`）蓝色角标 3。
- 已读回执闭环：点进详情完整渲染豆包工具调用时间线（Edit/Write/读文件等）。打开前后以只读 URI 查生产库，该会话 `last_read_seq` **245 → 251**（=max seq/消息总数），未读 **3 → 0**，证明手机已读经 mobilehost RPC 写回宿主 SQLite。
- 60s 守护 push（08:53:24 那轮）：`scannedDirty=1、pushedSessionsCount=1、messagesUpsertedOnServer=13、skippedClean=1189`，写入/更新 `cloud_push_state_go:doubao:38461932022507778`（`pushedAt=1798678404152`）；`cloud-sync.json` 的 `lastPushAt/lastPullAt` 推进、`lastError=""`。
- 服务端确认：`GET /cloud/v1/stats` 的 `lastSyncAt` 由 `1798677284179`（08:34:44）推进到 **`1798678404080`（08:53:24）**，总数仍 `sessions=1193 / messages=32260`（幂等 upsert，无重复）；分页会话接口该会话 `unread=0、lastReadSeq=251、messageCount=251、rev=66、syncedAt=1798678404080、deviceName="小徐的MacBook"、artifactCount=1`。
- 回到列表重拉：未读总数 **5900 → 5897（正好 −3）**，「ach移动端」角标消失；其余角标（PhoneRename 4、天气预报 MCP 2）保持不变。
- 链路健康：`/healthz` `onlineHosts=1、cloudSync=true`，`activeClients=1`（仅真机；模拟器未连入）。logcat 无 WS/RPC/鉴权错误，仅有详情页长工具时间线掉帧告警（见 9.4）。

### 9.2 网页云端控制台（跨端只读消费端）

- `https://ah-relay.kfxh.work/cloud/` 用设备令牌登录（`/cloud/v1/me` 200，`oymy`/小徐主账号/admin；令牌仅经 macOS 剪贴板注入，未打印、未写入仓库）。
- 顶部统计：**云端已归档 1193 个会话 · 32260 条消息 · 来自 1 台设备 · 602 个产物（附件占用 47.5 MB）· 最近同步 2026/12/31 08:53:24（源设备离线也可阅读）**。
- 打开「ach移动端」：`#detailPane` 渲染约 43.9 万字符云端正文，头部「共 251 条 / 原工作目录 /Users/binny/workspace-sdd」，含已上传产物 `KEK-WITNESS.md`（12 KB，可预览/下载）与离线可读提示；底部有「发送消息到该会话」队列框，**未点击发送**（Go 端网页 send-task claim/执行尚未实现，避免真实入队触发 CLI）。

### 9.3 模拟器 `emulator-5554`（AVD `ReadmePixel`，Android 34 arm64-v8a，1080×2400）——旧调试夹具，未完成配对（非同步故障）

- 升级前为 1.3.36(242) 深色旧 AgentHub，保留 12-28 缓存测试合成会话（`ws-s_1/2/3…`），一直「连接中…/离线中」。
- 从线上下载 `AgentHub-Native-1.3.45.apk`（6,388,693 字节，SHA256 与线上发布清单一致）后 `adb install -r`（签名兼容、数据保留）升级到 **1.3.45(251)**，界面已是 Compere 新品牌，仍离线。
- 根因（root 只读排查）：`/data/data/com.cotton1216.agenthub/shared_prefs/ah_native_prefs.xml` 是旧直连调试配置——`use_relay` 为空（不走生产中继）、`ws_url=ws://127.0.0.1:18872/ws`（模拟器自身回环，12-28 本地联调端口，早已无服务；`adb reverse` 映射也已不存在）、`token` 为 10 位一次性配对码（sha256 前缀 `4c5dc9b7`），在宿主 `~/.compere/remote-access.json` 的 11 台设备哈希中无匹配，且 `pairCodes=0`（码已消费/过期）。
- 网络排除：模拟器 ICMP 被禁但 `toybox nc ah-relay.kfxh.work 443` TCP 可达、`nc 10.0.2.2 43821`（宿主 LAN 口）`LAN_TCP_OK`，DNS/路由正常；问题纯粹是旧配对/服务器地址失效。
- 未现场配通的原因：当前 Go 守护进程（PR#25 构建）**没有 headless 签发配对码的 HTTP/CLI 入口**（`mobilehost` 只有消费配对码的 `PairWithCode`，配对码由桌面端 IPC/`mwMobileAccess*` 签发；本地 API `127.0.0.1:43840` 仅 `/healthz` 等，猜测的 pair 路由均 404）。无损配通需要桌面「手机接入」二维码/完整配对链接（桌面控制台当前未运行，贸然启动 Electron 可能与 PID 99190 争用 43821/43840）；另一条路是手工写 `remote-access.json` 设备哈希 + 重启宿主 + root 改应用 prefs，会短暂影响在线真机，收益仅为第二个冗余客户端，故本轮不做。模拟器保持开机停在 1.3.45 离线页，后续可用桌面完整配对链接（含 `wsUrl`/`deviceId` 的深链，原生壳拒绝裸配对码）或「我的」页重新配对。

### 9.4 观察项（非本次回归，建议另开性能问题）

- 真机在「ach移动端」251 条工具时间线详情页停留时，logcat 约每 4s 重复 `Choreographer: Skipped 120–164 frames`、Davey 约 1–2s（长工具块/Markdown 渲染开销）；无 WS/RPC/鉴权错误，不影响同步正确性。
- 网页控制台首次加载有 1 条 console error，疑为未登录态探测 `/cloud/v1/me` 的 401（登录后 `/me` 200，功能不受影响），待后续用 Chrome DevTools 复核。

## 10. 复验后续：手机「消息不全」根因是 Go 尚未接管历史采集（2026-12-31 09:13–09:24）

第 9 节验证的是「**已入库消息**的已读态 → 云端 → 网页/手机」这条链路；随后用户反馈手机会话内容不全，进一步排查确认这是另一个缺口，而非同步/分页故障：

- Go PID 99190 只做手机 RPC/relay/LAN、云端 push/pull、Codex 锁路由与如意 MCP，**没有移植 Codex rollout 监听重解析、豆包 `--list/--export`、如意/WorkBuddy 采集与定时 syncer**；`mobilehost/service.go` 的 `mwAgentSessionsSync` 是空实现（直接返回 `{ok:true,synced:true}`），`mwAgentSessionOpen/Continue` 只读库。
- Node/Electron 桌面 08:31 退出后 `~/.compere/agenthub.sqlite` 导入冻结在 12-31 00:46（目标 Codex 会话停在 23:36 的 75 条）；Go `mobilehost/store.go` 的 `messages()` 无 LIMIT，手机/网页读到的就是冻结快照。
- 09:16 一个 Compere Electron 桌面（主工作树 `main@66be78e`，CDP 9222）启动后内置 syncer 自动补采：目标会话 75→**137**（=rollout 49 user+88 assistant）、全库 32216→32281；Go 云同步 60s 循环随后推到云端 **1197 会话 / 32325 消息**（09:24:23，`lastError=""`），手机列表 09:22 已显示 137 条与 09:21 最新预览。期间 09:17:26 一次 `database is locked (517)`（Electron 大批量写与 Go pull 并发）下一轮自愈，中继 host 未被顶替。
- **临时约束**：Electron 退出后会再次停更；Go 采集器移植、`mwAgentSessionsSync` 接真实同步（或明确 501，禁止假 ok）、写锁 busy_timeout 重试等永久方案，见同目录 [20261231-GoHub补齐Agent会话历史采集.md](./20261231-GoHub补齐Agent会话历史采集.md)。
