# Compere Relay · Go 重写版（`server-go/`）

把线上 Node 单 bundle 中继/云同步服务（`relay/server.mjs` + `src/cloud/*` + `src/net/ws-lite.mjs`，
systemd `agenthub-relay`，`127.0.0.1:43830`，nginx 反代 `https://ah-relay.kfxh.work`）
用 Go **全量等价重写**，保持桌面端 / Android / H5 现有客户端契约不变。

> 状态：**M1–M5 已完成（存储层、HTTP 数据面 + SSE + 限流、Markdown 渲染、控制台/H5 静态资源、WS 隧道）**，
> 全部单测/`go vet` 通过，linux/amd64 与 darwin/arm64 静态二进制可交叉编译，真实二进制已在 43831
> 临时库冒烟通过。仅剩 **M6 契约回放、副本库联调与蓝绿切换（需明确批准）**。
> 当前**不接收线上流量、不部署、不重启**。
>
> 📌 **交接给 Trae / 新接手者先读**：[`../docs/备忘录/20261230-服务端Go重写-交接Trae.md`](../docs/备忘录/20261230-服务端Go重写-交接Trae.md)
> （含代码地图、命令、生产事实、红线、已知坑与在途工作树隔离）。
> 详见
> [`../docs/待办/20261230-服务端Go重写里程碑.md`](../docs/待办/20261230-服务端Go重写里程碑.md)
> 与 [`../docs/架构/20261230-服务端Go重写方案.md`](../docs/架构/20261230-服务端Go重写方案.md)。
> 副本库 E2E 脚本见 [`scripts/smoke/README.md`](scripts/smoke/README.md)。

## 设计原则

- **契约不变**：HTTP 路径、JSON 字段（camelCase）、SSE 事件帧、WS 握手/帧、错误体、限流与安全头全部对齐 Node 版。
- **同一份数据库**：直接打开 Node `node:sqlite` 写入的 `cloud-sync.sqlite`（WAL），v1 **不新增表/不做破坏性迁移**，只保留幂等的 `CREATE TABLE IF NOT EXISTS` 与缺列 `ALTER`，保证可一键回滚到 Node。
- **纯 Go SQLite**：`modernc.org/sqlite`，`CGO_ENABLED=0` 可交叉编译单文件静态二进制，服务器无需安装 Go / gcc。
- **不引 Web 框架 / ORM**：标准库 `net/http`（Go 1.22+ ServeMux）+ 显式 SQL；存储全部收敛在 `internal/store`，将来迁 Postgres 只改这一层。
- **账号隔离**：所有查询都带 `account_id`；blob 按 `sha256(accountId)[:16]/<sha>` 内容寻址；raw 层独立配额。

## 目录

```
server-go/
├── cmd/relay/main.go            # 入口：配置 + 存储 + cloudhttp + wsrelay + 静态资源 + 优雅停机
└── internal/
    ├── config/                  # 环境变量（变量名与 Node 版一致）
    ├── store/                   # 存储层：schema/迁移、账号令牌、会话消息、产物 blob、raw、发信队列
    ├── cloudhttp/               # /cloud/v1 路由、SSE、限流、安全头、控制台三件套 embed
    ├── cloudmarkdown/           # goldmark 安全 Markdown 渲染（消息 html + 产物预览 + 自动化卡片）
    ├── webassets/               # 移动 H5 四文件内嵌 + RELAY_PUBLIC_DIR 目录热替换
    └── wsrelay/                 # /ws/host、/ws/mobile（coder/websocket）隧道
```

## 构建与测试

需要 Go 1.26（`go.mod` 声明；`GOTOOLCHAIN=auto` 会自动下载匹配工具链）。

```bash
cd server-go
go test ./...                      # store/cloudhttp/cloudmarkdown/wsrelay/webassets 全部单测
go vet ./...
go build -o relay ./cmd/relay      # 本机二进制

# 交叉编译生产服务器（x86_64 Linux，静态单文件，约 12MB）
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 \
  go build -trimpath -ldflags "-s -w" -o relay-linux-amd64 ./cmd/relay
```

### 生产库副本兼容性冒烟（默认跳过）

```bash
# 先在服务器只读复制（或 sqlite3 .backup）到本地 /tmp/ah-cloud-copy/
AH_CLOUD_COPY=/tmp/ah-cloud-copy/cloud-sync.sqlite \
AH_CLOUD_TOKEN_FILE=$HOME/.compere/cloud-sync.json \
go test ./internal/store/ -run TestProductionCopySmoke -v
```

该测试用真实生产库副本验证：表结构/迁移、会话/消息/产物/变更读取，以及真实 `ahcs_` 令牌的 SHA-256 鉴权。

## 环境变量（与 Node 版相同）

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | `43830` | 监听端口 |
| `RELAY_BIND_HOST` | `127.0.0.1` | 监听地址（生产由 nginx 反代，不直接暴露） |
| `AGENTHUB_RELAY_HOST_KEY` | — | WS host 隧道共享密钥 |
| `AGENTHUB_CLOUD_DIR` | `~/.agenthub-cloud` | SQLite 与 `blobs/` 根目录（线上 `/var/lib/agenthub-cloud`） |
| `AGENTHUB_CLOUD_SYNC` | `true` | 是否启用云端数据面 |
| `AGENTHUB_CLOUD_TOKENS` | — | 预置令牌（逗号分隔） |
| `AGENTHUB_CLOUD_ADMIN_USERNAME/PASSWORD/ACCOUNT_ID` | — | 幂等预置管理员 |
| `RELAY_PUBLIC_DIR` | 内嵌 | 移动 H5 静态目录覆盖 |

## 密码与令牌兼容性

- 密码哈希格式 `s1:<16 字节 salt hex>:<scryptSync(password, saltHexString, 32).hex>`，
  参数 `N=16384 / r=8 / p=1`；**盐是 salt 的 hex 字符串本身（UTF-8 字节）**，不是解码后的字节。
  Go 用 `golang.org/x/crypto/scrypt` 以相同参数计算，已用 Node 固定向量校验一致。
- 令牌 `ahcs_` + 24 随机字节的 base64url（共 37 字符），库存 `sha256(明文令牌)`。

## 切换红线（务必遵守）

1. 开发/验证只在本地或服务器**副本库**（复制 `/var/lib/agenthub-cloud` 到测试目录、Go 监听 43831）进行。
2. 正式切 `43830` 前必须经用户明确批准；先停 Node 避免双写者，用 `sqlite3 .backup`/`VACUUM INTO` 做一致性备份。
3. 保留旧 systemd unit 与 `/opt/agenthub-relay/relay-server.mjs`，可一键回滚。
4. Go v1 只使用现有 schema（不新增迁移），保证 Node 旧版仍能打开同一库。
