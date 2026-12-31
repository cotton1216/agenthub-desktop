# 2026-12-31 Go 本地 Hub 补齐云端会话同步 push/pull

- 状态：**编码 + 单测 + 真机只读 dry-run 完成，待确认后真实跑一轮并替换部署**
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

## 6. 上线/切换步骤（**待用户明确确认后执行**）

1. 先在维护窗口跑一次真实**只拉取**：`compere-hub-go-mobile --home ~/.compere --cloud-sync-once --cloud-sync-direction pull`（只 GET + 写本地镜像/游标，不 POST），核对 `mw_cloud_*` 行数与 `cloud_pull_cursor`。
2. 再跑一次真实 `push`（或 `both`）：`--cloud-sync-once --cloud-sync-direction push`，观察首批增量/全量统计、服务端 `/cloud/v1/stats` 与 `lastError`；确认无大量 fullSnapshot。
3. 用新二进制替换 `~/.compere/bin/compere-hub-go-mobile` 并按原参数重启 PID 62697（会短暂断开手机 relay/LAN 宿主，秒级重连）；daemon 自动进入 60s 循环，日志关键字 `云端会话同步已启动` / `[cloud-sync]`。
4. 真机/网页端核对云端会话列表、消息正文与未读；观察一个同步周期。

## 7. 风险与回滚

- **风险**：首次真实 push 会把本机 1190 个会话的近期增量窗口与头部信息上传（当前指纹已对齐，预期仅上传后续变化，不会全量风暴）；Go 全量快照会把对应消息的 `blocks` 置空（一期不传 blocks），但正文/meta 与云端产物（artifacts）保留。
- **回滚**：
  - 配置级：`--cloud-sync=off` 或把 `cloud-sync.json` 的 `enabled` 置 `false` 后重启即可停止，不影响 relay/LAN。
  - 二进制级：停 Go 宿主，按 `docs/修复记录/20261230-Go手机中继接管与如意MCP移动链路.md` 的回滚从 `wt-agenthub-desktop-restore-ux` 重启旧 Node 桌面（Node 会继续用共享 `cloud_pull_cursor` 与原 `cloud_push_state:` 键，互不破坏）。
  - 数据级：Go 只新增 `cloud_push_state_go:*` 键与 `mw_cloud_*` 镜像写入，删除这些 Go 键即可回到「首次导入」状态；`mw_agent_session/message` 从不被本包修改；无 schema 变更（镜像表 `CREATE TABLE IF NOT EXISTS` + 幂等补 `blocks` 列）。

## 8. 后续阶段（本期不做）

- 资产 blob 上传与 `CLOUD_ASSET_VERSION` 预算/断点（参考 `src/cloud/cloud-assets.mjs`）、canonical blocks（`src/mw/canonical-store.mjs`，`CLOUD_BLOCKS_VERSION=1`）。
- SSE `/events` 实时触发拉取（当前 60s 轮询）；网页 `send-tasks/claim|complete` 与 agentChat 执行。
- raw 原始层同步（`raw-sync.mjs`）、云端恢复 resume-manager、`/cloud/v1/raw/*`。
- 手机 RPC / H5 暴露 `mw_cloud_*` 镜像（参考未合并分支 `fix/mobile-cloud-session-fallback` @ `bb4269a`），以及实时事件 seq/epoch/buffer 与 FIFO。
- 已删会话在 changes 中的 404 已做跳过推进；如后续遇到永久缺失但非 404 的错误，需要加死信/跳过策略避免游标停滞。
