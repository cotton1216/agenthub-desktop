# AgentHub Desktop — 本机协议底座

第一阶段开发切片，独立于 ADP。Node.js 22.13+，使用内置 SQLite；无 npm 依赖。运行 `npm test` 会在临时目录用两个模拟 Worker 完成回归，不启动桌面应用、不接触真实仓库。

## 手动体验

使用模拟数据。首次运行生成独立的本机开发配置（不会输出凭据）：

```sh
umask 077
export AGENTHUB_HOME="$(mktemp -d)"
node -e 'const fs=require("node:fs"),{randomBytes}=require("node:crypto");const token=()=>randomBytes(32).toString("base64url");fs.writeFileSync(process.env.AGENTHUB_HOME+"/credentials.json",JSON.stringify({operator:token(),workers:{author:token(),reviewer:token()}}),{flag:"wx",mode:0o600})'
npm start
```

另一终端需要设置相同的 `AGENTHUB_HOME`。服务只监听 `127.0.0.1:43819`，支持 `AGENTHUB_PORT` 覆盖。以对应本机开发配置内的 Bearer 凭据调用接口；不要把凭据、仓库私有信息或真实业务数据贴进任务说明。

| 接口 | 身份 / 请求 |
| --- | --- |
| POST /tasks | operator；`title, assignee, participants[]` |
| POST /claim | Worker；仅领取分配给自己的任务 |
| GET /tasks/:id | operator 或任务参与者 |
| POST /tasks/:id/heartbeat | 当前执行者；`attempt` |
| POST /tasks/:id/submit | 当前执行者；`attempt, evidence`，提交后进入待验收 |
| POST /tasks/:id/messages | 任务参与者；`id, to, body`，重发应保留相同消息 ID |
| GET /inbox | Worker；本人的前 100 条未回执消息 |
| POST /inbox/ack | 收件人；`id` |

已实现：本地持久化、原子单任务领取、执行租约、待验收提交、任务内点对点通信、离线补投、回执。未实现：桌面壳和系统常驻、钥匙串与短期任务令牌、依赖调度、工作树资源锁、接管外部进程、附件与正式验收、Codex 适配和执行沙箱。失联任务进入待核对，不自动重试；目前不允许服务代执行命令。凭据文件是开发过渡方案，不是生产形态。
