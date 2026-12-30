#!/usr/bin/env bash
# 本机“生产库副本”一键冒烟：在临时副本目录上启动 Go 二进制（默认 127.0.0.1:43831），
# 依次跑只读基线、blob+SSE、WS 隧道，结束后优雅停机。
#
# 安全：只允许指向副本目录；拒绝直接使用生产 /var/lib/agenthub-cloud，也不连接线上 43830。
#
# 前置：
#   1) 已准备云库副本目录（含 cloud-sync.sqlite，建议连同 -wal/-shm，以及可选 blobs/）。
#      复制方法见 docs/备忘录/20261230-服务端Go部署切换与回滚Runbook.md §4。
#   2) 真实令牌在 ~/.compere/cloud-sync.json（只读，不打印），或用 AH_TOKEN 显式传入。
#
# 用法：
#   COPY_DIR=/tmp/ah-cloud-copy ./run-local-copy.sh
#   PORT=43831 HOST_KEY=0123... BIN=/tmp/relay-go-darwin COPY_DIR=/tmp/ah-cloud-copy ./run-local-copy.sh
set -euo pipefail

COPY_DIR="${COPY_DIR:-/tmp/ah-cloud-copy}"
PORT="${PORT:-43831}"
BIND="${RELAY_BIND_HOST:-127.0.0.1}"
HOST_KEY="${HOST_KEY:-0123456789abcdef0123456789abcdef}"
BIN="${BIN:-/tmp/relay-go-darwin}"
HERE="$(cd "$(dirname "$0")" && pwd)"
SERVER_GO="$(cd "$HERE/../.." && pwd)"

case "$COPY_DIR" in
  /var/lib/agenthub-cloud|/var/lib/agenthub-cloud/*)
    echo "拒绝：COPY_DIR 指向生产目录 $COPY_DIR。请先复制到 /tmp 等临时目录。" >&2
    exit 2 ;;
esac
[ -f "$COPY_DIR/cloud-sync.sqlite" ] || { echo "缺少 $COPY_DIR/cloud-sync.sqlite（先准备副本）" >&2; exit 2; }

if [ ! -x "$BIN" ]; then
  echo "==> 未找到 $BIN，使用本机 go 构建…"
  (cd "$SERVER_GO" && export PATH="/opt/homebrew/bin:$PATH" && \
    CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o "$BIN" ./cmd/relay)
fi

if [ -z "${AH_TOKEN:-}" ]; then
  AH_TOKEN="$(node -e 'try{console.log(require(process.env.HOME+"/.compere/cloud-sync.json").token||"")}catch(e){console.log("")}')"
fi
[ -n "$AH_TOKEN" ] || { echo "缺少 AH_TOKEN 或 ~/.compere/cloud-sync.json" >&2; exit 2; }
export AH_TOKEN SMOKE_BASE="http://$BIND:$PORT" SMOKE_HOST_KEY="$HOST_KEY"

echo "==> 启动 Go 副本服务：$SMOKE_BASE  cloudDir=$COPY_DIR"
PORT="$PORT" RELAY_BIND_HOST="$BIND" AGENTHUB_CLOUD_DIR="$COPY_DIR" \
  AGENTHUB_RELAY_HOST_KEY="$HOST_KEY" "$BIN" >"/tmp/relay-smoke-$PORT.log" 2>&1 &
SRV=$!
cleanup() { kill -TERM "$SRV" 2>/dev/null || true; wait "$SRV" 2>/dev/null || true; }
trap cleanup EXIT

for _ in $(seq 1 50); do
  curl -sf "http://$BIND:$PORT/healthz" >/dev/null 2>&1 && break
  sleep 0.2
done
curl -sf "http://$BIND:$PORT/healthz" >/dev/null || { echo "服务未就绪，日志："; cat "/tmp/relay-smoke-$PORT.log" >&2; exit 1; }

echo "===== [1/3] 只读基线 ====="
node "$HERE/smoke-readonly.mjs"
echo "===== [2/3] blob + SSE（会向副本写测试 blob） ====="
node "$HERE/smoke-blob-sse.mjs"
echo "===== [3/3] WS 隧道 ====="
node "$HERE/smoke-ws.mjs"

echo "==> 全部冒烟通过；服务日志：/tmp/relay-smoke-$PORT.log"
