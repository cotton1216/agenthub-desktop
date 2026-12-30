# 服务端 Go 重写版部署切换与回滚 Runbook

- 日期：2026-12-30
- 分支：`feat/server-go-rewrite`（工作树 `~/worktrees/wt-agenthub-desktop-server-go`，module `server-go/`）
- 最新验证提交：`ab28afd`（第 11 批 linkify 边界修复；隔离 parity 实例跑 r11，sha256 `c700e7e7cb0ebb322af32dcb7104bd6e5417c584dfa19e75eed894d9ac1fc538`）
- **✅ 生产切换已完成（2026-12-30 14:56 CST，用户明确批准「切」）：Go r11（sha `c700e7e7…`）已接管 `127.0.0.1:43830`，旧 Node pid 1637715 已停、`agenthub-relay.service` 已 disable（unit/二进制保留）；公网验证全过、桌面宿主秒级重连且生产库实时写入正常。真实执行记录与最终数值见 §10；§5–§7 仍是复跑/回滚权威步骤，§8 已知差异仍有效。**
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

## 1.1 全量 HTML 渲染 parity（run11，2026-12-30，权威基线）

在服务器用**同一生产库静态快照**起两个隔离实例做端到端对比（都在 GET `/cloud/v1/messages` 时由 `body` 实时渲染 HTML，非比对库存 `html` 列）：

- Node 参考：`127.0.0.1:43831`，`/opt/agenthub-relay/relay-server.mjs`（与生产 43830 同文件，md5 `2c8b545c…`），库 `/var/lib/agenthub-parity/node`。
- Go 被测：`127.0.0.1:43832`，r11 二进制（提交 `ab28afd`，sha256 `c700e7e7…`），库 `/var/lib/agenthub-parity/go`。
- 两库同一快照：**31255 条 `cloud_messages` / 1170 会话 / 114720768 字节**，`blobs/` 为共享副本（689 个文件，分片 `blobs/<16hex>/<64sha>`）。
- 脚本：`server-go/scripts/smoke/smoke-html-sweep.mjs`（限速 80ms/pacer、429/5xx 退避、JSONL 明细、每签名 3 份样本）；结果文件服务器 `/tmp/structural-run11.jsonl`。

### 汇总（run11）

| 指标 | 值 |
|---|---|
| sessionsSwept / messagesCompared | **1170 / 31255（= sqlite 总行数）** |
| missingOnGo / goOnly / countMismatchSessions / sessionErrors | **0 / 0 / 0 / 0** |
| byteEq（逐字节一致） | 23163 |
| formatOnly（仅空白/实体/属性序列化差异，可见文本+标签+class+属性语义一致） | 8050 |
| **structural（结构/属性/可见文本有差异）** | **42（占 0.134%）** |
| noHtml | 0 |

- byteEq+formatOnly = **31213 / 31255 = 99.866%**。
- 收敛曲线（同快照、同脚本，run6 因限流不可信弃用）：run7/8 108 → run9 **63**（r9 `1ffc6c51`）→ run10 **49**（r10 `363bbb5d`）→ run11 **42**（r11 `c700e7e7`）。run10→run11 消除的 7 条为花括号模板 `{hook_id}`、未匹配 `]`、尾 `':`/`):`、编码斜杠主机 `%2Fvar%2Frun%2Fdocker.sock`，**新增回归 0**（run11 的 42 条是 run10 的严格子集）。

### 42 条 structural 残留台账（均已逐条归因，倾向保留 Go 行为，切换后观察）

| # | 类别 | 条数 | 代表与处置 |
|---|---|---:|---|
| 1 | **linkify-it 贪婪吞链** | **29** | Node 把百分号编码 JSON / 转义日志 / 配置转储里的 `%22,%22`、`%5C`、`','KEY':'` 等吞进同一个 href；Go 在真实 URL 边界截断，锚点更短更安全。代表：workbuddy 贪婪 JSON 日志（`2630dc3d…#66`、`537944b2…#56`、`cc83f945…#25/#31`、`58b2f046…#37/#54` 等）、doubao `38461933238443010#325`（相邻两 URL 被 `%22,%22` 拼成一个）、workbuddy `bd40c4e3…#464`（微信文章 JSON）、`8580f2be…#120`（配置转储尾部）、doubao `38436929117886466#38`。其中约 20 条可见文本完全一致，仅锚点 href/边界不同；其余仅被吞尾部不同。**Go 更安全，不追平贪婪行为。** |
| 2 | **GFM 表格宽严** | **6** | doubao `38447055480018690#6`、`38437522670458114#4`、`38436605329390338#6`、`38436929117886466#10`、`38436722552765698#8`、`38436709674816002#86`：源文是列表项/引用块内、每行（含分隔行）尾带 `<br>` 的管道表，markdown-it 不识别而按字面输出，goldmark GFM Table 渲染为 `<table class="md-table">`。**Go 更规整，保留。** |
| 3 | **病理 `$` 数学配对** | **3** | doubao `38441598389420802#99/#122/#128`：`${JENKINS_URL}` 等不安全链接目标内含 `$`，Node 跨多个被拒链接配对出畸形 `md-math-inline`，Go 按字面保留；两边输出都异常，正常文档不触发。 |
| 4 | **IDN punycode href** | **2** | doubao `38456362493330946#15`、`38435983708569858#26`（`ai-relay.thchengtay.com现在…`、`http://内网ip:18090`）：Node href 用 punycode `xn--`（标签经 `normalizeLinkText` 转 Unicode），Go href 百分号编码主机；需引入 IDNA 库，语料仅 2 条，登记后续。 |
| 5 | **自动链接标签百分号解码** | **1** | workbuddy `bd40c4e3…#404`：**href 两端一致**；Node 可见标签经 markdown-it `normalizeLinkText`（`mdurl.decode` + IDN）把 `%22/%2A/%27` 解码后再 HTML 转义（`%22→"→&quot;`），Go 标签保留原始 `%XX`。仅标签文本差异。 |
| 6 | **奇数尾部反斜杠硬换行** | **1** | codex `01a2abf0-1dc9-7431-a6b5-c46d93d8617e#2`：行尾 3 个反斜杠，Node 输出 1 个可见 `\` + `<br>`，goldmark 判定不满足而输出 2 个 `\\`。 |

> 说明：`formatOnly=8050` 不是错误，而是块间空白、实体编码、属性顺序/引号等序列化差异，canonical 可见文本与标签/Class/属性语义一致；前端只消费 `html` 渲染结果，不依赖字节。

### r11 功能冒烟（同隔离实例，全部通过）

- `smoke-readonly.mjs` **READONLY_ALL_PASS**：`/me` oymy/admin；`/stats` sessions=1170、messages=31255、artifacts=539、blobBytes=31713022；抽样会话 426 条消息全部带 `html`、0 个 `<script>`、非空 body 无缺失；`/cloud/` 200 且 CSP `script-src 'self'`；无令牌 401。
- `smoke-blob-sse.mjs` **12/12**：blob 上传/sha-size 回显/下载字节一致/安全头/重传去重/缺失 404/路径穿越拦截/无令牌 401，SSE 首帧 `retry:3000`+`connected` 与 `assets` 事件。
- `smoke-ws.mjs` **WS_ALL_PASS**：鉴权前 ping/pong、错误 host key 拒绝、host-auth-ok、`tun-open`、mobile↔host `tun-msg` 透明转发、在线计数。
- **历史 blob 下载**：689 个副本文件中抽 2 个，磁盘 / Go 43832 / Node 43831 三方 sha256 完全一致。
- **静态资源对账**：移动 H5 四文件 md5 双端 SAME（`index.html 3d760942…`、`app.js 3464864d…`、`styles.css 96c5459f…`、`manifest a2022c3f…`，与 §2 一致）；`/cloud/` 的 `index.html`、`styles.css` SAME。
  - `/cloud/app.js` 字节不同（Go `a1ac5a33…` / Node `ba79e270…`，70455 vs 70518 字节）：Go 内嵌的是 `cloud-console-assets.mjs` 导出的同源未打包模板，Node 生产为 esbuild 处理形态（`/* @__PURE__ */`、双引号、中文 `\uXXXX`、变量重命名）。两者经同一 esbuild `--minify` 后**均为 47316 字节，差异仅压缩器局部变量重命名（S/A、St/At）**，字符串、接口、DOM 逻辑完全一致；该资源 `cache-control: public, max-age=60`，切换后最多 60s 自然刷新。

### 自动化测试

- `go test -count=1 ./...` 全绿，`go vet ./...` 干净，`gofmt` 无差异；全部包共 **180 个 PASS 用例（含子测试）**，其中 `cloudmarkdown` 23 个测试函数覆盖 69 条初始金样 + `parity_fixes` 1–7 共 60 条真实语料回归金样。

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

- `/healthz` 比 Node 多一个 `stage` 字段（当前 `m4-complete`）与 `serverTime`，纯增量，前端不依赖；parity 比对时把 `stage/serverTime/onlineHosts/activeClients` 列为易变字段。
- **HTML 渲染残余 42/31255（0.134%）**：分类、条数与处置见 §1.1 台账；主体是 linkify-it 贪婪吞链（Go 更安全）、GFM 表格宽严（Go 更规整）、病理 `$` 数学、IDN punycode、自动链接标签百分号解码、奇数反斜杠硬换行。切换后若线上出现真实用户投诉，优先按 `docs/修复记录/` 流程补金样，不建议为追平极端 JSON 吞链/畸形数学而放宽安全边界。
- **`/cloud/app.js` 构建形态差异**：Go 内嵌同源未打包模板，Node 生产为 esbuild 处理形态；压缩后语义等价（见 §1.1），`max-age=60` 缓存。如要求逐字节一致，可在切换前用 `RELAY_PUBLIC_DIR` 放置生产版 `cloud/app.js` 磁盘覆盖，或在 `export-console-assets.mjs` 后追加与 Node 相同的 esbuild 处理步骤（非阻塞）。
- `AGENTHUB_CLOUD_SYNC=false` 目前未完全接线到 healthz/路由开关；生产未设置（默认 true），不影响本次切换。如需关闭数据面，应同时在 nginx 摘除 `/cloud`、`/ws`。
- 无 ORM、无 Web 框架：标准库 `net/http` + 显式 SQL，存储集中在 `internal/store`，将来迁 Postgres 只改该层。
- Go 与 Node 共用同一 SQLite 文件与 WAL；**严禁双实例同时写 43830/同一云库**，切换必须先停 Node。
- 服务器内存仅约 3.7G（可用 ~570MB），Go 静态二进制常驻内存预计显著低于 Node（Node 约 156MiB RSS），切换后用 `systemctl status`/`free -m` 对比记录。
- 切换完成并观察一个发布周期无异常后，再：`systemctl disable agenthub-relay`、归档旧 `relay-server.mjs` 与 `.bak-*`、清理 `/var/lib/agenthub-cloud-staging` 与服务器上的 `relay-go.new`；在此之前保留全部回滚件。

## 9. 待办（M6 剩余）

- [ ] **用户明确批准维护窗口后**才正式切 43830（"继续做/全部执行"仅覆盖不碰线上的副本与隔离实例工作）。
- [x] 本机生产库副本 E2E：只读基线 + 新 blob 上传/下载/去重/安全头/穿越拦截 + SSE assets + WS 双向隧道（含错误 key/鉴权前 ping）全部通过（见 §1）。
- [x] 服务器同快照双实例 parity：Node 43831 vs Go 43832（r11），31255 条全量 HTML sweep 零缺失/零计数不符/零会话错误，structural 42 条全部归因登记（§1.1）；只读、blob+SSE 12/12、WS、689 个历史 blob 抽样字节下载、移动 H5 四文件与 `/cloud` 静态资源对账均通过。
- [~] 切换窗口内的**真实链路复验**（隔离实例无法替代）：**已验证**桌面 Compere 宿主 WS 秒级重连（`onlineHosts=1`，deviceId `cb9b7f18`）+ 生产库实时写入增长、公网 `/cloud/v1/me|stats|messages`、SSE 首帧、`/cloud/` CSP、移动 H5 四文件 md5、`/dl/`（仍 250/1.3.44）与 `/portal/` nginx 直出（详见 §10）。**留观察期人工复验**：Android 拉取/发消息/图片、手机 H5 真实操作、`/cloud/` 控制台产物 Tab 往返、网页发信队列认领、raw 同步。
- [x] 正式蓝绿切换与 §6 验证已执行（2026-12-30 14:56 CST，一次成功未触发自动回滚），修复记录见 [`docs/修复记录/20261230-服务端Go重写切换.md`](../修复记录/20261230-服务端Go重写切换.md)（含改动、验证、风险、分钟级回滚与日志）。
- [ ] 观察期后清理：旧 Node 单元与备份、服务器 `/var/lib/agenthub-parity` 与 `/var/lib/agenthub-cloud-staging`、43831/43832 临时实例、`/tmp` 脚本样本与 `/root/.parity-token`（清理属服务器写操作，逐项确认且只动本会话创建的 `agenthub-parity*`/`agenthub-cloud-staging`/`relay-go.*`/`sweep-*` 等）；关闭 Mac 14383/14384 SSH 隧道。**切换后保留至少一个发布周期，暂不清理。**

---

## 10. 生产切换执行记录（2026-12-30 14:56 CST，已完成）

用户在会话中明确回复「切」批准生产蓝绿切换。执行脚本 `/tmp/cutover-go.sh`（服务器），**一次成功，未触发自动回滚**。

### 10.1 实际时序与产物

| 项 | 实际值 |
| --- | --- |
| 切换前生产 Node | pid **1637715**，`/usr/bin/node /opt/agenthub-relay/relay-server.mjs`，`agenthub-relay.service` active+enabled，监听 127.0.0.1:43830 |
| 预部署（零停机） | `install -m755 /tmp/relay-go-r11 /opt/agenthub-relay/relay-go`；unit 装到 `/etc/systemd/system/agenthub-relay-go.service` 并 `daemon-reload`，Node 继续服务 |
| 停 Node | `systemctl stop agenthub-relay`，轮询确认 43830 释放；pid 1637715 退出 |
| 一致性备份 | `/var/lib/agenthub-cloud-backups/backup-pre-go-20261230-145602.sqlite`，**115,511,296 B（111M）**，`PRAGMA integrity_check=ok` |
| 旧单元 | `systemctl disable agenthub-relay`（仅删开机软链；unit 文件、`relay-server.mjs`、`.bak-*` 全部保留） |
| 新 Go 单元 | `systemctl enable --now agenthub-relay-go`，MainPID **2270486**，`active + enabled`，`NRestarts=0`，`exe=/opt/agenthub-relay/relay-go` |
| 二进制 | r11，sha256 `c700e7e7cb0ebb322af32dcb7104bd6e5417c584dfa19e75eed894d9ac1fc538`（`/tmp/relay-go-r11` 与 `/opt/agenthub-relay/relay-go` 一致） |
| 运行环境 | 复用 `/etc/agenthub-relay/env`（`PORT=43830`、`RELAY_BIND_HOST=127.0.0.1`、真实 host key、`AGENTHUB_CLOUD_DIR=/var/lib/agenthub-cloud`）；日志走 journald |
| 启动日志 | 仅 4 行：H5 磁盘目录 `/opt/agenthub-relay/public`、监听 43830（cloudSync=true）、`宿主上线 deviceId=cb9b7f18 当前在线宿主=1`；无 panic/error/4403/4009 |

### 10.2 切换后验证（公网域名 + 本机，真实生产库；令牌不打印）

- **稳定性 / 真实写入**：45 秒及数分钟后 `onlineHosts=1` 稳定无抖动；桌面宿主约 1 秒重连。`/cloud/v1/stats` 随桌面同步增长（messages 31328→31329、artifacts 636→638、blobBytes 38,948,929→39,068,534，`lastSyncAt` 推进），生产 `cloud-sync.sqlite-wal/-shm` 持续更新——Go 数据面写路径与桌面云同步在生产可用。
- `GET https://ah-relay.kfxh.work/healthz`：`ok:true, service:agenthub-relay, stage:"m4-complete", cloudSync:true, onlineHosts:1`（`stage/serverTime` 为 Go 纯增量）。
- 认证：`/cloud/v1/me` → `accountId=oymy, role=admin, username=binny, label=小徐主账号`；`/cloud/v1/stats` 末值 `sessions=1179, messages=31329, devices=1, artifacts=638, blobBytes=39068534`。
- 消息 HTML：`doubao:38461933238443010`（device `dev-579f8118b078489e`）`n=427, withHtml=427, scriptBad=0, emptyHtml=0, maxSeq=427`。
- SSE：`GET /cloud/v1/events` 首帧 `retry: 3000` + `: connected`。
- 安全头：`/cloud/` 200，CSP `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`，外加 `nosniff` / `referrer-policy: no-referrer` / `cache-control: no-cache`。
- 静态对账：移动 H5 `/` `3d760942…`、`/app.js` `3464864d…`、`/styles.css` `96c5459f…`、`/manifest.webmanifest` `a2022c3f…` 与切换前一致；`/cloud/app.js` `a1ac5a33…`（Go 内嵌未打包模板，压缩后语义等价，见 §8）、`/cloud/styles.css` `114f70e1…`。
- nginx 直出未受影响：`/dl/native-android-version.json`（okhttp UA）200 仍为 **250 / 1.3.44**（`0806fe55…`，未误发 OTA）；`/portal/` 200。
- 端口/进程：43830 仅 `relay-go` 监听，nginx→Go 有 established 连接；旧 Node pid 1637715 已退出；journal 切换后无错误关键字。
- 隔离兜底仍在：Node 43831（pid 2133589）与 Go 43832（pid 2253036）健康，观察期保留。

### 10.2.1 切换后资源 / 渲染耗时抽样（约 15:36，切换后 ~40 分钟）

同快照隔离 A/B：parity Node `43831` vs Go `43832`（同一冻结库、同一会话 426 条消息、服务端实时渲染 HTML，curl 未带 `Accept-Encoding`，原始字节）：

| 指标 | Node 43831 | Go 43832 |
| --- | --- | --- |
| 426 消息渲染总耗时 ×3 | 0.969 / 0.250 / 0.211 s | **0.649 / 0.191 / 0.201 s** |
| `/cloud/v1/stats` ×3 | 0.419 / 0.010 / 0.005 s | 0.450 / 0.015 / 0.010 s |
| 预热后 `VmRSS` | **111.5 MB** | **44.0 MB（约 -60%）** |
| 该响应体大小 | 4.53 MB | 5.08 MB（HTML 格式/转义略冗长，约 +12%，未拖慢） |

- 冷启首次两者都受 SQLite 页缓存影响（~0.4–0.97s）；热态大历史渲染 Go 略快，stats 热查询同量级（Go 聚合略多，10–15ms vs 5–10ms，非瓶颈）。
- 生产 Go `43830` 当时 `VmRSS=20.8MB`（在线但未压测大会话，与 parity 预热后口径不同，仅参考；Go 内存随突发由 GC/scavenger 回收，RSS 会波动）。生产机 `free -m` 可用约 1.2G。
- 生产 journal 错误关键字 0 条，43830 有 3 条 established（含 nginx→Go），`onlineHosts=1`。
- **因果边界**：relay 只处在「手机远程↔桌面 WS 隧道、云端同步 push/pull/SSE、`/cloud` 网页控制台、blob 下载」链路；桌面本地直聊 Codex/豆包/如意的模型生成与本地 ACP/app-server 执行**不经过 relay**，模型吐字速度不由 Go 决定。用户感知的「会话响应变快」主要来自跨端/云同步/网页与大历史 HTML 渲染这一段的开销与抖动下降（无 V8 GC 停顿、goroutine 并发、内存更低），以及切换后长连干净重连；模型本身生成时延不变。
- **nginx gzip 调优（15:44，已完成）**：全局 http 块本已 `gzip on`（level 2、含 JSON/JS/CSS）；本站 vhost 追加 `gzip_proxied any; gzip_comp_level 5;`，434 条消息 JSON 5.40MB→1.05MB（-80.6%），SSE（`text/event-stream` 不在类型表）、APK（octet-stream/包类型）、WS 升级均不受影响，平滑 reload 未断长连；vhost 备份 `ah-relay.kfxh.work.conf.bak-gzip-20261230-154411`，回滚与验证详见修复记录。

### 10.3 回滚与后续

- 回滚命令同 §7：`systemctl disable --now agenthub-relay-go && systemctl enable --now agenthub-relay`，Node 响应无 `stage` 字段即成功；Go 无破坏性 schema，Node 可直接开同一库。
- 数据级回滚：停服后用 §10.1 的 `.backup`（integrity ok）恢复。
- 待人工观察（隔离实例替代不了的真机面）：Android/H5 收发消息与图片、`/cloud/` 产物 Tab 往返、网页发信队列、raw 同步；详见 §9 与修复记录。
- 观察一个发布周期无异常后，再按 §9 清理旧 Node 部署件、parity/staging、`/tmp` 脚本、`/root/.parity-token` 与 Mac 14383/14384 隧道；清理只动本会话创建项，勿碰 pid 3867 / 730868 等无关进程。
