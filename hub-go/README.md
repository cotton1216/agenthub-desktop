# Compere Go Hub（hub-go）

`hub-go/` 是 Compere 本机执行核心的 Go 重写模块，与公网中继 `server-go/` 平级。`server-go` 负责公网数据面、云同步和隧道；`hub-go` 负责本机 CLI/ACP 适配器、会话 FIFO、lease/fencing、锁等待、分支执行审计、事件总线和兼容 RPC。

当前分支 `feat/go-hub-codex-lease` 先落地 Codex 写锁与分支可见性的第一阶段：

- 只读探测 `~/.codex/thread-writer-locks/<threadId>.lock` 的 OS flock 状态和持有者 PID；
- 默认 `queue` 策略：等待外部写锁释放，超时返回 `codex-lock-busy`，**不再静默创建 ephemeral fork**；
- `persistent-fork` / `ephemeral-fork` 必须显式选择，且每次分支执行写入 `~/.compere/hub-go.sqlite` 的 `codex_branch_run` 审计表；
- 内置 Codex app-server JSON-RPC 客户端（initialize、resume、fork、turn、interrupt、unsubscribe、archive）；
- 本机 HTTP API 默认监听 `127.0.0.1:43840`，不直接暴露到局域网。

## 本地验证

```bash
cd hub-go
/opt/homebrew/bin/go test ./...
/opt/homebrew/bin/go vet ./...

# 只读检查真实线程锁（不会解锁、不会 kill 进程）
/opt/homebrew/bin/go run ./cmd/hub --check-lock 01a2c6c1-d386-7202-a68e-a7cbcbab4e98

# 使用临时数据目录启动 API
rm -rf /tmp/hub-go-smoke
/opt/homebrew/bin/go run ./cmd/hub --home /tmp/hub-go-smoke --listen 127.0.0.1:43840
```

常用接口：

```text
GET  /healthz
GET  /v1/codex/locks/{threadId}
POST /v1/codex/turns/plan
POST /v1/codex/turns/run
GET  /v1/codex/branch-runs?parentThreadId=<uuid>
POST /v1/codex/branch-runs
```

## 关键边界

1. 锁文件是 0 字节 OS flock 文件；不能删除或强制解锁，也不能 kill 用户正在使用的 ChatGPT/Codex 桌面进程。
2. Codex `ephemeral:true` fork 不写 `state_5.sqlite`、rollout 或桌面侧边栏；Hub 必须自己保存分支执行记录，不能只依赖 Codex 同步器。
3. 当前尚未接入 Electron 兼容 RPC、手机 WS 隧道、relay host tunnel、FIFO/lease 调度和如意 MCP Broker；因此本阶段不会立即改变正在运行的旧 Node Hub 手机链路。
4. 测试使用临时目录和 fake executor，禁止测试直接调用真实模型或写入真实 `~/.compere`、`~/.codex`。

完整架构与里程碑见 `docs/架构/20261230-Go版A2A通信与AgentBus方案.md`。
