# AgentHub Desktop — 本机协议底座

第一阶段开发切片，独立于 ADP。Node.js 22.13+，使用内置 SQLite；本机 HTTP 服务不依赖第三方 npm 包。运行 `npm test` 会在临时目录用两个模拟 Worker 完成回归，不启动桌面应用、不接触真实仓库。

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

已实现：本地持久化、原子单任务领取、执行租约、待验收提交、任务内点对点通信、离线补投、回执。未实现：桌面与 Worker API 的统一任务中心、系统常驻、钥匙串与短期任务令牌、依赖调度、工作树资源锁、接管外部进程、附件与正式验收、Codex 适配和执行沙箱。失联任务进入待核对，不自动重试；目前不允许服务代执行命令。凭据文件是开发过渡方案，不是生产形态。

## 桌面接入演练：豆包工作 → WorkBuddy

在本仓运行：

```sh
npm ci
npm run desktop
```

首次启动 Electron 需要已安装对应版本的运行库。默认写入 `~/Library/Application Support/AgentHubDev`，可通过 `AGENTHUB_HOME` 使用独立样例目录。这个界面不启动 HTTP 服务，不读取其他客户端会话。任务和流转记录保存在本机 SQLite；退出不会丢失。它使用独立的演练任务表，不与 Worker API 的调度任务混用。

1. 新建演练，例如「核对两条模拟发布记录」。范围：只处理样例「A：已提供截图」「B：未提供截图」，不访问任何仓库或外部地址。验收标准：逐项列出 A、B 的状态，B 不得判为通过。
2. 复制豆包任务卡，手工贴到**独立的豆包工作会话**；收到实际结果后，按顺序登记已转发并填写结论、证据。复制不会改变任务状态。
3. 复制 WorkBuddy 验收卡，粘贴到**独立的 WorkBuddy 会话**。卡片包含原始验收标准与豆包结果。按 WorkBuddy 的实际结论回填「通过验收」或「退回整改」，必须写明依据。退回后下一份豆包卡会附上退回原因。
4. 所有流转均由用户登记，不代表客户端已自动收件、自动回调或身份验证；不要把真实代码、令牌或内部地址放进首轮样例。

验证：`npm test` 运行本机通信与演练状态测试；`npm run test:desktop` 使用独立临时 SQLite 与 Electron 实例验证桌面流程，不写入系统剪贴板、不连接厂商客户端。当前仍是人工接入演练，Worker CLI、统一任务列表和自动适配尚未交付。

### 自动派发给豆包（仍可手动）

创建任务仍只保存，不发给任何客户端。进入「待转发给豆包」后，选「自动派发给豆包」→ 核对完整提示词 → 确认。适配器调用本机已登录的 `doubao`（实测 2.41.1），每次启动新会话，不续接旧会话；无需读取或复制登录凭据。桌面进程从 PATH 查找，或在启动前将 `AGENTHUB_DOUBAO_CLI` 指向本机 CLI 绝对路径。手动入口「复制任务卡 / 登记已转发」继续保留。

自动流程仅用于可外发的纯文本样例：使用独立空目录、`ask_always`，不启用审批绕过；回传必须为成功、无工具调用的文本。空目录不是 OS 沙箱，事后检查也不替代权限隔离；不要用于真实仓库或敏感数据。成功后保存会话编号和原始文本，直接进入「待转发给 WorkBuddy」，不自动判通过。异常、超时或中断后不自动重跑；先核对豆包侧，再恢复派发或走手动。运行中桌面窗口不会退出，单实例最多运行一项豆包演练。

`npm run test:desktop -- --live-doubao` 是显式真实联调，会使用当前账号创建新的豆包会话，仅发送自带的虚构文本，需已登录及联网。默认测试不访问豆包。

### 任务关联目录与实际运行目录

新建演练时可通过「选择项目目录」设置本机项目空间，或保留「独立演练」。已创建的任务在「待转发给豆包」时也能更换目录；更换会作废之前生成的派发确认。项目关联路径只存本地，不自动出现在复制任务卡或 CLI 提示词中。派发确认弹窗同时列出关联目录和实际运行位置；当前纯文本演练仍在独立空目录运行。正式允许 Agent 操作项目代码之前，需要另行选择并验证工作树、分支、读写范围与执行隔离。
