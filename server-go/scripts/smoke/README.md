# 冒烟脚本（副本库 / 43831 staging）

这些脚本是 M6 联调的可复现版本，**只允许对临时副本库或服务器 43831 staging 运行**，
禁止直接对生产 `127.0.0.1:43830` / `/var/lib/agenthub-cloud` 跑写入用例（`smoke-blob-sse.mjs`
会上传一个 200KB 测试 blob 并产生一条 SSE 事件）。

## 一键（本机副本）

```bash
# 1) 先准备副本目录（只读复制生产库；方法见 docs/备忘录/20261230-服务端Go部署切换与回滚Runbook.md §4）
#    例如：scp as:/var/lib/agenthub-cloud/cloud-sync.sqlite* /tmp/ah-cloud-copy/
#    （最好连同 -wal/-shm；有 blobs/ 也一并复制以验证历史附件下载）
# 2) 运行（自动构建/启动/跑三类用例/优雅停机）
chmod +x run-local-copy.sh
COPY_DIR=/tmp/ah-cloud-copy ./run-local-copy.sh
```

真实令牌默认从 `~/.compere/cloud-sync.json` 读取（不打印明文），也可用 `AH_TOKEN` 覆盖。
默认端口 `43831`、测试 host key `0123456789abcdef0123456789abcdef`，可用 `PORT` / `HOST_KEY` / `BIN` 覆盖。

## 分步

```bash
# 先以副本库启动服务（示例）
PORT=43831 RELAY_BIND_HOST=127.0.0.1 \
AGENTHUB_CLOUD_DIR=/tmp/ah-cloud-copy \
AGENTHUB_RELAY_HOST_KEY=0123456789abcdef0123456789abcdef \
./relay-go-darwin

# 另一个终端
SMOKE_BASE=http://127.0.0.1:43831 node smoke-readonly.mjs   # 只读基线 + 401
SMOKE_BASE=http://127.0.0.1:43831 node smoke-blob-sse.mjs   # 写入面 + SSE
SMOKE_BASE=http://127.0.0.1:43831 SMOKE_HOST_KEY=0123... node smoke-ws.mjs
```

## 用例覆盖

| 脚本 | 覆盖 |
|---|---|
| `smoke-readonly.mjs` | healthz、`/me`、`/stats`（与生产基线对账）、会话列表、消息 `html` 覆盖率与 XSS 子串、产物、`/cloud/` CSP、无令牌 401 |
| `smoke-blob-sse.mjs` | SSE 首帧/`assets` 实时事件、blob 上传下载逐字一致、去重、安全响应头、缺失 404、路径穿越拦截、无令牌 401 |
| `smoke-ws.mjs` | 鉴权前 ping、错误 key 拒绝、`host-auth-ok`、host 直回 pong、`tun-open`/双向 `tun-msg`/`tun-send`、健康计数 |

> 历史 634 个生产 blob 的字节下载不在本机空 `blobs/` 副本覆盖范围内，需在服务器 staging
> 复制完整 `blobs/` 后用 `smoke-readonly` + 手动下载抽样复核。
