# 服务端 Go 重写版部署切换与回滚 Runbook

- 日期：2026-12-30
- 分支：`feat/server-go-rewrite`（工作树 `~/worktrees/wt-agenthub-desktop-server-go`，module `server-go/`）
- 最新验证提交：`80dc0fa`（M4c 完成 + 代码围栏换行修复）
- 目标：用纯 Go 静态二进制 `relay-go` 等价替换线上 Node 单 bundle `relay-server.mjs`，**客户端契约不变**（桌面 / Android / H5 / `/cloud` 控制台 / WS 隧道 / SSE）。
- 线上：`root@123.207.201.177`（ssh 别名 `as`），systemd `agenthub-relay.service`，`127.0.0.1:43830`，nginx 反代 `https://ah-relay.kfxh.work`。

> **红线**
> 1. 未经用户明确批准，**不得**重启/停止线上 `agenthub-relay`、不得覆盖 `/opt/agenthub-relay/relay-server.mjs`、不得改 `/etc/agenthub-relay/env` 与 nginx。
> 2. 开发期只在本机临时目录或服务器**副本库 + 43831** 验证；正式切 `43830` 必须有批准的维护窗口。
> 3. 切换前必须做一致性备份；保留旧 unit 与 `relay-server.mjs`，保证一键回滚。
> 4. 与在途发版 **#127（Android 1.3.45(251) OTA + 公网 H5 四文件）** 错开窗口；`/dl/` OTA 与 `/portal/` 由 nginx 直出，不经 Go。

---

## 1. 已完成的本机验证（2026-12-30）

- `go test -count=1 ./...` 全绿：`store` / `cloudhttp`（含 HTTP 端到端 Markdown 用例）/ `cloudmarkdown`（11 例）/ `wsrelay`（7 例）/ `webassets`（4 例）；`go vet ./...` 干净；`gofmt` 无差异。
- Node 规格基线（工作树软链主仓 `node_modules` 后）：`node --test test/cloud-*.test.mjs test/ws-lite.test.mjs test/relay-connector.test.mjs` → **57 tests / 57 pass / 0 fail**；其中 `cloud-markdown` + `cloud-artifacts` 13 项。
- 交叉编译：`CGO_ENABLED=0 GOOS=linux GOARCH=amd64` 与 `GOOS=darwin GOARCH=arm64` 均成功，`-trimpath -ldflags="-s -w"` 约 **12MB** 静态单文件，服务器无需 Go/gcc。
- **生产库只读副本全服务器冒烟**（`/tmp/ah-cloud-copy/cloud-sync.sqlite`，Go 监听 `127.0.0.1:43831`，真实 `ahcs_` 令牌，不触生产）：
  - `/healthz`：`service=agenthub-relay, cloudSync=true, stage=m4-complete`。
  - 真实令牌 `/cloud/v1/me` → `accountId=oymy, role=admin, label=小徐主账号`。
  - `/cloud/v1/stats` 与生产基线一致：**sessions=1166、messages=31103、devices=1、artifacts=470、blobBytes=28363072**。
  - 首个会话 `messages` 返回 422 条，**422 条全部带安全 `html`，0 个 `<script>`，非空 body 无缺失 html**；嵌套代码围栏、任务框、表格、图片均正确，代码块换行与原文一致。
  - `/cloud/` 200 且 CSP 含 `script-src 'self'`（无 `unsafe-inline`）；无令牌 `/cloud/v1/me` → 401（独立 curl 复核，冒烟脚本末尾那次 200 是脚本仍带 token 的瑕疵）。
- **副本库写入面 E2E（2026-12-30 追加，仅写 `/tmp` 副本，12/12 通过）**：
  - SSE `GET /cloud/v1/events` 首帧 `retry: 3000` + `: connected`；上传 blob 后实时收到 `event: sync`、`reason:"assets"` 且带 sha 前 12 位。
  - `POST /cloud/v1/blobs`（`X-Content-Sha256` 校验）→ `GET /cloud/v1/blobs/<sha>` 字节逐字一致，响应头 `Content-Type`、`Cache-Control: private, max-age=3600`、`X-Content-Type-Options: nosniff`、`Content-Security-Policy: default-src 'none'; sandbox` 正确；同内容重传 `deduped=true`；不存在 sha → 404；编码路径穿越 `..%2f..%2fetc%2fpasswd` 不返回系统文件；无令牌 → 401。
- **WS 隧道 E2E（副本库，8/8 通过）**：鉴权前 host `ping` 即回 `pong`；错误 `key` 收 `host-auth-error`「中继接入密钥错误」并关闭；正确 `secret`(≥32 位) + `key===AGENTHUB_RELAY_HOST_KEY` 后 `host-auth-ok`；`tun-open` → mobile 消息透明封装 `tun-msg`（mobile 侧 `ping` 也透传，与 Node 一致）→ host `tun-send` 内层对象原样到达 mobile；`/healthz` 在线计数 `hosts=1 clients=1`；SIGTERM 优雅停机 exit 0、43831 释放。
  - 契约注意：host 首帧同时需要 `secret`（设备格式校验，≥32 字符）与 `key`（共享密钥，比对环境变量 `AGENTHUB_RELAY_HOST_KEY`）；生产 env 已设该变量，桌面端现网本就携带 `key`，切 Go 后沿用同一值即可，**无需改客户端**。
- 仍未在副本覆盖：生产原有 634 个 blob 文件未复制（副本 `blobs/` 初始为空），故"历史附件字节下载"留待服务器 43831 staging 用真实 `blobs/` 目录复核；blob 读写代码路径与上述新上传下载完全相同，且 `cloudhttp` 单测已覆盖。

---

## 2. 生产现状（只读核对）

- unit `/etc/systemd/system/agenthub-relay.service`：
  `Type=simple`、`EnvironmentFile=/etc/agenthub-relay/env`、
  `ExecStart=/usr/bin/node /opt/agenthub-relay/relay-server.mjs`、
  `Restart=always RestartSec=2 NoNewPrivileges=true PrivateTmp=true`。
- `/etc/agenthub-relay/env` **仅 4 个键**：`PORT`、`RELAY_BIND_HOST`、`AGENTHUB_RELAY_HOST_KEY`、`AGENTHUB_CLOUD_DIR`（值已掩码；**无** `AGENTHUB_CLOUD_TOKENS` / `ADMIN_*` / `RELAY_PUBLIC_DIR`，账号与令牌都在云库内）。
- 监听 `127.0.0.1:43830`（切换时 Node pid 1637715）；部署目录 `/opt/agenthub-relay/`：`relay-server.mjs`（445054B，md5 `2c8b545cd9a7d099466f10a67c0ac9c7`，**勿覆盖**）、`package.json`、`public/`（移动 H5 四文件）、多个 `.bak-*`。
- 云库 `/var/lib/agenthub-cloud/cloud-sync.sqlite`（约 109–114MB，WAL），`blobs/` 634 文件约 28MB。
- nginx `/www/server/panel/vhost/nginx/ah-relay.kfxh.work.conf`：
  - `client_max_body_size 16m`；`location ^~ /dl/ { root /www/wwwroot/ah-dl; }`（OTA，直出）；`location /portal/` 直出；
  - 其余 `location / { proxy_pass http://127.0.0.1:43830; proxy_http_version 1.1; Upgrade/Connection 头; proxy_read_timeout 3600s; proxy_buffering off; }`（SSE/WS 已就绪，**Go 同端口同协议，nginx 无需改动**）。
- 服务器 `x86_64`，Node v22.21.1，**未安装 Go**；磁盘剩余约 19G、内存可用约 570MB。

### 线上 H5 四文件 md5（Go 内嵌副本与之逐字节一致；磁盘 `public/` 优先热替换）

| 文件 | md5 |
|---|---|
| `index.html` | `3d7609421d09fc8320915fa9e0328c60` |
| `app.js` | `3464864dab43293bcec626b5e255f5a0` |
| `styles.css` | `96c5459fdf6f5e9d6ee854477d03a426` |
| `manifest.webmanifest` | `a2022c3f58ccb6afb9ffbc6f2efcebbb` |

---

## 3. 本机构建并上传（批准后执行；不影响线上）

```bash
cd ~/worktrees/wt-agenthub-desktop-server-go/server-go
export PATH=/opt/homebrew/bin:$PATH
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 \
  go build -trimpath -ldflags="-s -w" -o /tmp/relay-go-linux-amd64 ./cmd/relay
shasum -a 256 /tmp/relay-go-linux-amd64        # 记录 sha256

# 上传为新文件，绝不覆盖 relay-server.mjs
scp /tmp/relay-go-linux-amd64 as:/opt/agenthub-relay/relay-go.new
ssh as 'chmod +x /opt/agenthub-relay/relay-go.new && ls -l /opt/agenthub-relay/relay-go.new'
```

---

## 4. 服务器副本库 + 43831  staging（批准后执行；不动 43830）

```bash
ssh as
# 4.1 复制一份云库（含 blobs）到独立目录；Node 仍在运行，cp 三个 sqlite 文件即可，
#     Go 打开时会做 WAL 恢复。若服务器有 sqlite3，更稳妥用 .backup（见 §5.1）。
mkdir -p /var/lib/agenthub-cloud-staging
cp -a /var/lib/agenthub-cloud/. /var/lib/agenthub-cloud-staging/

# 4.2 用生产 env 的密钥，但覆盖端口/云目录，前台或 nohup 在 43831 启动
bash -c 'set -a; source /etc/agenthub-relay/env; set +a;
         export PORT=43831 RELAY_BIND_HOST=127.0.0.1
         export AGENTHUB_CLOUD_DIR=/var/lib/agenthub-cloud-staging
         exec /opt/agenthub-relay/relay-go.new'
# 另开一个 ssh 窗口验证（见 §6 清单，把域名换成 127.0.0.1:43831）
# 验证完 Ctrl-C 或 pkill -f relay-go.new；staging 目录可保留供复查。
```

> staging 启动时会像 Node 一样立即执行一次 14 天变更流水/发信任务清理（仅作用于副本库），并启动 6h 定时器；不影响生产库。

---

## 5. 正式切换（需用户明确批准 + 维护窗口）

### 5.1 停 Node 并做一致性备份

```bash
ssh as
systemctl stop agenthub-relay                 # 先停 Node，避免双写者
TS=$(date +%Y%m%d-%H%M%S)
# 推荐：在线备份 API（停服后也可直接 cp -a 整个目录，含 -wal/-shm）
if command -v sqlite3 >/dev/null; then
  sqlite3 /var/lib/agenthub-cloud/cloud-sync.sqlite \
    ".backup '/var/lib/agenthub-cloud/backup-pre-go-$TS.sqlite'"
else
  cp -a /var/lib/agenthub-cloud /var/lib/agenthub-cloud.bak-$TS
fi
ls -lh /var/lib/agenthub-cloud/backup-pre-go-$TS.sqlite 2>/dev/null || ls -ld /var/lib/agenthub-cloud.bak-$TS
```

### 5.2 安装 Go unit 并启动

```bash
# 本机先把单元文件传上去（仓库内 server-go/deploy/agenthub-relay-go.service）
scp ~/worktrees/wt-agenthub-desktop-server-go/server-go/deploy/agenthub-relay-go.service \
    as:/etc/systemd/system/agenthub-relay-go.service

ssh as
mv /opt/agenthub-relay/relay-go.new /opt/agenthub-relay/relay-go
chmod +x /opt/agenthub-relay/relay-go
systemctl daemon-reload
systemctl enable --now agenthub-relay-go
sleep 1
systemctl --no-pager status agenthub-relay-go | head -12
journalctl -u agenthub-relay-go -n 30 --no-pager
curl -s http://127.0.0.1:43830/healthz; echo
```

- unit 复用 `/etc/agenthub-relay/env`，`ExecStart=/opt/agenthub-relay/relay-go`；二进制同级有 `public/`，H5 自动走磁盘目录（也可在 unit 里显式 `Environment=RELAY_PUBLIC_DIR=/opt/agenthub-relay/public`）。
- 旧 `agenthub-relay.service` 暂不 disable、`relay-server.mjs` 与所有 `.bak-*` 保留，用于回滚。
- nginx **无需 reload**（同端口、同 `proxy_pass`，WS/SSE 配置不变）。

### 5.3 切换后观察

- `journalctl -u agenthub-relay-go -f`：无 `打开云端存储失败`、无 panic；出现 `agenthub-relay-go 监听 http://127.0.0.1:43830`。
- 观察桌面端/Android 重连（WS `host-auth-ok`、SSE `retry: 3000`）、手机 H5 打开、`/cloud/` 控制台登录与产物 Tab。
- 与 #127 发版错开：若同时部署新 H5，先确认 Go 内嵌/磁盘 H5 与新包一致，避免覆盖回旧版。

---

## 6. 切换后验证清单（本机，令牌不打印明文）

```bash
TOKEN=$(node -e 'console.log(require(process.env.HOME+"/.compere/cloud-sync.json").token)')

curl -s https://ah-relay.kfxh.work/healthz; echo
curl -s -H "Authorization: Bearer $TOKEN" https://ah-relay.kfxh.work/cloud/v1/me; echo
curl -s -H "Authorization: Bearer $TOKEN" https://ah-relay.kfxh.work/cloud/v1/stats; echo

# 控制台与 H5
curl -s -o /dev/null -w '/cloud/ %{http_code} %{content_type}\n' https://ah-relay.kfxh.work/cloud/
curl -s -o /dev/null -w '/        %{http_code} %{content_type}\n' https://ah-relay.kfxh.work/
curl -s https://ah-relay.kfxh.work/app.js | md5          # 期望 3464864dab43293bcec626b5e255f5a0
curl -s https://ah-relay.kfxh.work/styles.css | md5      # 期望 96c5459fdf6f5e9d6ee854477d03a426

# 消息 html（原始 body 不变 + 安全 html）
curl -s -H "Authorization: Bearer $TOKEN" \
  "https://ah-relay.kfxh.work/cloud/v1/messages?deviceId=dev-579f8118b078489e&originId=doubao:38461933238443010" \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);const m=j.messages[0];console.log("n=",j.messages.length,"hasHtml=",!!m.html,"script=",/<script/i.test(m.html||""))})'

# SSE 首帧（应见 retry: 3000 与 : connected）
curl -sN --max-time 3 -H "Authorization: Bearer $TOKEN" https://ah-relay.kfxh.work/cloud/v1/events | head -5

# /dl 与 /portal 仍由 nginx 直出（不走 Go）
curl -s -o /dev/null -w '/dl/ manifest %{http_code}\n' -A 'okhttp/4.12.0' https://ah-relay.kfxh.work/dl/native-android-version.json
```

手工冒烟：桌面 Compere 在线状态与历史会话、Android 拉取/发消息/图片、手机 H5 发信与产物页、`/cloud/` 控制台会话↔产物导航、WS 隧道（手机连桌面）。

---

## 7. 回滚（分钟级）

```bash
ssh as
systemctl disable --now agenthub-relay-go     # 停 Go（Conflicts 也会确保 Node 不被同时拉起）
systemctl enable --now agenthub-relay          # 立即恢复 Node 旧版
sleep 1
curl -s http://127.0.0.1:43830/healthz; echo
journalctl -u agenthub-relay -n 20 --no-pager
```

- 若 Go 启动时改过库：Go v1 **不新增破坏性 schema**（仅 `CREATE TABLE IF NOT EXISTS` 与幂等缺列 `ALTER`，对旧 Node 透明），Node 可直接打开同一库；标准 WAL 文件兼容。
- 若需要回到切换前数据：停服后用 §5.1 的备份恢复（`sqlite3 backup` 回灌，或停服后 `rm -rf` 现库并 `mv` 备份目录为 `cloud-sync`，**操作前再次确认备份完整**）。
- 回滚后 nginx、`/dl/`、`/portal/` 均无需改动。

---

## 8. 已知差异与注意

- `/healthz` 比 Node 多一个 `stage` 字段（当前 `m4-complete`），纯增量，前端不依赖。
- `AGENTHUB_CLOUD_SYNC=false` 目前未完全接线到 healthz/路由开关；生产未设置（默认 true），不影响本次切换。如需关闭数据面，应同时在 nginx 摘除 `/cloud`、`/ws`。
- 无 ORM、无 Web 框架：标准库 `net/http` + 显式 SQL，存储集中在 `internal/store`，将来迁 Postgres 只改该层。
- Go 与 Node 共用同一 SQLite 文件与 WAL；**严禁双实例同时写 43830/同一云库**，切换必须先停 Node。
- 服务器内存仅约 3.7G（可用 ~570MB），Go 静态二进制常驻内存预计显著低于 Node（Node 约 156MiB RSS），切换后用 `systemctl status`/`free -m` 对比记录。
- 切换完成并观察一个发布周期无异常后，再：`systemctl disable agenthub-relay`、归档旧 `relay-server.mjs` 与 `.bak-*`、清理 `/var/lib/agenthub-cloud-staging` 与服务器上的 `relay-go.new`；在此之前保留全部回滚件。

## 9. 待办（M6 剩余）

- [ ] 用户批准维护窗口（含是否先做服务器 43831 副本 staging）。
- [x] 本机生产库副本 E2E：只读基线 + 新 blob 上传/下载/去重/安全头/穿越拦截 + SSE assets + WS 双向隧道（含错误 key/鉴权前 ping）全部通过（见 §1）。
- [ ] 服务器副本库 + 43831 staging 联调（含**真实 634 个历史 blobs 下载**、桌面/Android/H5 真机、网页发信、raw）。
- [ ] 正式蓝绿切换与 §6 验证，补 `docs/修复记录/20261230-服务端Go重写切换.md`（症状/根因不适用，重点记改动、验证、风险、回滚与截图/日志）。
- [ ] 观察期后清理旧 Node 单元与备份（仅在确认稳定后）。
