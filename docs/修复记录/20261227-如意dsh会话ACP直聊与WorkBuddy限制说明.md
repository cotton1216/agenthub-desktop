# 如意（dsh 二开）会话接入直聊，WorkBuddy 维持只读 + @ 交接

> 分支：`feat/dsh-acp-chat`（基于 `origin/main` `af820d6`）
> 日期：2026-12-27
> 关联备忘录：[WorkBuddy 与如意桌面会话同步说明](../备忘录/20261227-WorkBuddy与如意桌面会话同步说明.md)

## 症状

- 手机端（Android 原生，经 relay 隧道连桌面后端）打开 **WorkBuddy** 会话「磁盘占用分析」，在输入框发消息，底部 toast：
  > 发送失败：WorkBuddy 类型会话暂不支持直接 CLI 通信（当前支持 Codex 与豆包）
- 用户同时追问：**如意**（`agent_type=ruyi`，如意 AI 桌面端，本质是 DeepSeek Harness / `dsh` 的二开）是否也有同样限制；并要求支持 **deepseek harness（dsh）**，因为如意端就是 dsh 二开。

![WorkBuddy 发送被旧白名单拒绝](../assets/20261227-如意dsh直聊前WorkBuddy拒绝toast.webp)

## 结论（先回答三个问题）

1. **WorkBuddy 本期仍不支持直接输入直聊**：它没有公开的 CLI/ACP 通道（本地是 `~/.workbuddy/workbuddy.db` + JSONL 历史，属只读采集），本期不逆向其本地 SDK。仍可查看正文/搜索/筛选/置顶，并通过输入区 **@ 智能体交接** 把任务派给 Codex、豆包或如意执行。toast 与各端文案已从「当前支持 Codex 与豆包」更新为「当前支持 Codex、豆包与如意」，但 WorkBuddy 自身发送仍被明确拒绝（400，不进入任何 CLI 通道）。
2. **如意此前确实有同样限制**：旧白名单只有 `codex`/`doubao`，`ruyi` 被拒。
3. **已落地如意 / dsh 直聊**：默认走官方 **ACP v1 常驻总线**（`dsh --profile acp`，stdio JSON-RPC），复用如意账号与 `ai.thchengtay.com` 模型网关；ACP 进程启动/握手失败时自动回退 **headless 一次性通道**（`dsh --profile headless --json`）。Hub 数据类型仍用历史同步已有的 `ruyi`（`mw_agent_session.agent_type` 校验白名单不含 `dsh`，不新增数据类型），仅 CLI 适配器内部名映射为 `dsh`。

## 根因

- 直聊入口 `src/agent-session-chat.mjs` 的 `SUPPORTED_CHAT_TYPES` 仅 `codex`/`doubao`，`ruyi` 与 `workbuddy` 都在入口被 400 拒绝；`src/agent-handoff.mjs` 的交接目标集合 `CHATABLE` 同样不含 `ruyi`。
- 如意 AI 桌面端 = `@deepseek-ai/dsh`（本机全局 `dsh 0.2.2-rc.1`）二开，`DSH_HOME=~/.xianxingtong`，自带官方 ACP profile（`@deepseek-ai/dsh-acp`）。实测：
  - `DSH_HOME=~/.xianxingtong dsh --profile acp` 握手成功，`agentInfo = deepseek-harness-acp 0.0.1`；
  - `session/list` 直接返回如意全部会话，`sessionId` 与 Hub 采集的 `mw_agent_session.external_id`（`session-<uuid>`）完全一致，`cwd` 一致，**无需 ID 映射、无需改动如意安装**；
  - `session/resume` 入参 `{sessionId, cwd, mcpServers:[]}`，`cwd` 必须是绝对路径且与持久化会话 header.cwd 同目录，否则 JSON-RPC `-32602`：`session is already active: <id>` / `session is not resumable: <id>` / `session cwd does not match: <cwd>`；
  - 权限反向请求 `session/request_permission` 的选项 ID 是**连字符** `allow-once` / `reject-once`（豆包是下划线 `allow_once`，客户端需同时兼容）；
  - 每轮 `session/prompt` 后 best-effort `session/close` 可释放与如意桌面 App 之间的跨进程会话锁。
- 模型鉴权：如意把网关账号存在 `~/.xianxingtong/.credentials.yaml`（`ai-server-account/account` 段，`payload.apiKey.value`，`sk-` 开头），网关 `https://ai.thchengtay.com/aiserver/v1`，默认模型 `deepseek-v4-pro`（见 `profiles/desktop/cordis.patch.yml` 的 `llm-pi-ai` 与 `agent-default-model` 段）。Hub 不保存账号密码，只在子进程环境变量 `AI_SERVER_API_KEY` 中注入读取到的 key，并写一份只含网关/provider/model 配置的精简 patch（`hub-dsh-acp.patch.yml`，0600），不复制整份如意配置、不打印密钥。

## 改动

### 后端（主进程 / 领域层）

- **新增 `src/acp-client.mjs`**：把豆包 `doubao-acp-client.mjs` 里通用的 ACP v1 stdio JSON-RPC client 抽成 `createAcpClient({bin,env,cwd,args,agentLabel,...})`，错误文案用 `agentLabel` 参数化；权限自动应答同时兼容 `allow_once`/`allow-once`（按 optionId 精确匹配 → `kind`/`optionId` 以 `allow` 开头 → `options[0]` 兜底），无 allow 项回 `cancelled`；其它服务端请求回 `-32601`；stdout 按行 JSON、8MB 缓冲、exit 时 rejectAllPending。
- `src/doubao-acp-client.mjs` 改为薄包装（固定 `agentLabel='豆包'`、默认 `['acp','serve']`），并 re-export 旧工具函数，保持既有引用与测试不变。
- **新增 `src/dsh-common.mjs`**（不依赖 cli-adapters，避免循环引用）：
  - 常量：`DSH_AGENT_TYPE='ruyi'`、`DSH_CHATABLE_TYPES=new Set(['ruyi'])`、环境变量 `AGENTHUB_DSH_HOME` / `AGENTHUB_DSH_CLI` / `AGENTHUB_DSH_TRANSPORT`，以及各阶段超时（resume 90s / new 60s / close 10s / 整轮 30min）。
  - `resolveDshHome`：显式 `AGENTHUB_DSH_HOME` → `~/.xianxingtong`（存在）→ `~/.dsh`。
  - `readDshAccountKey(home)`：行扫描 `.credentials.yaml`，严格按顶层 record 段隔离提取 `ai-server-account/account` 的 `apiKey.value` 与 `expiresAt`（防止串取 `mcp-manager` 等其它 record），并有 `sk-` 正则兜底；**返回值禁止落日志/测试夹具/提交**。
  - `extractTopLevelSection` / `buildDshPatchContent`：从 `profiles/desktop/cordis.patch.yml` 原样提取 `llm-pi-ai`、`agent-default-model` 两段，解析 provider/model（默认 `aiServer` / `deepseek-v4-pro`），追加 `- id: acp` 覆盖段；无 desktop patch（纯官方 dsh）时 `content=null` 走内置默认。
  - `prepareDshRuntime(env,{homeDir,patchDir,bin})`：写 0600 的 `hub-dsh-acp.patch.yml`，构造子进程 env（`DSH_HOME`、`AI_SERVER_API_KEY` 仅当读到且 env 未显式设置时注入、增强 PATH 含 dsh 所在目录与 `~/.nvm/versions/node/*/bin`），返回 `acpArgs`/`headlessArgs`（`--profile acp|headless --patch <file>`）与脱敏诊断字段（`model`/`credentialPresent`/`credentialExpiresAt`/`patchSource`/`patchWarning`）。
  - `friendlyDshError(error,sessionId,phase)`：`already active`→409 占用（引导关闭如意标签或走 @交接新建）；`not resumable/does not exist`→404；`cwd does not match`→409；`401/INVALID_API_KEY/unauthorized`→401 引导重新登录如意；`429`→429；`-32602`→400；`-32603` 网关/网络→502；其余 502。
  - `parseDshHeadlessOutput`：解析 headless `--json` 的 NDJSON（`session`/`status`/`final`/`error`，兼容 delta/message 事件与纯文本兜底），非零退出用 stderr 归一化。
- **新增 `src/dsh-acp-bus.mjs`**：`createDshAcpBus({env,clientFactory,spawnImpl,homedirImpl,patchDir,cancelGraceMs})`，接口与豆包 bus 对齐（`runTurn/isSessionBusy/close/activeProcess`）。
  - 常驻单进程、按 `externalId` 的 `busyKeys` 互斥；**busy 占位在 `ensureReady` 的 await 之前同步加入**，消除并发首包竞态，外层 `try/finally` 释放。
  - 有 `externalId` 走 `session/resume {sessionId,cwd:realpath(sessionCwd||workdir),mcpServers:[]}`（90s），无则 `session/new`（60s）；`session/update` 仅在活跃轮次内聚合 `agent_message_chunk`（按 messageId 分块拼接），并把原始 update 透传给进度卡；`session/prompt` 整轮预算 30min。
  - 打断：先 `cancelPermissionsForSession` 再发 `session/cancel` 通知，5s 宽限后清理进程；每轮 `finally` best-effort `session/close`（10s，失败静默）释放跨进程锁，常驻进程保留供下一轮重新 resume。
  - 启动/握手阶段失败统一打 `dshFallbackSafe=true`（此时会话尚未建立，可安全回退 headless，不会重复执行任务）。
- `src/cli-adapters.mjs`：`SPECS` 新增 `dsh`（name「如意/dsh」，envKey `AGENTHUB_DSH_CLI`，headless 参数 `--profile headless --json --permission-mode workspace-write --approval-policy never [--session-id <id>] -`，`outputFile:false`）；`runCliTurn` 透传 `patchFile`，dsh 结果走 `parseDshHeadlessOutput`；`spawnTurn` 非零退出的 Fault 挂载 `stdout/stderr/exitCode` 供归一化。
- `src/agent-session-chat.mjs`：
  - `SUPPORTED_CHAT_TYPES` 加 `ruyi`，错误文案改「当前支持 Codex、豆包与如意」；`CLI_ADAPTER_BY_TYPE={ruyi:'dsh'}`；构造参数加 `dshBus/dshPatchDir`。
  - `AGENTHUB_DSH_TRANSPORT=exec|cli|headless` 可强制不走 ACP（直接 headless CLI）。
  - **如意工作目录候选顺序改为 `[session.cwd, workdir, fallbackWorkdir, homedir()]`**（`session.cwd` 优先，因 resume 强校验同目录；手机 RPC 清洗会丢弃 workdir，桌面/手机都以采集到的会话 cwd 为准）。
  - 进度卡 tracker adapter 用 `dsh-acp`，`invokeTurn` 走 `dshBus.runTurn({...,sessionCwd:session.cwd||targetDir,runtime:dshRuntime})`；`turnArgs.adapter='dsh'`、env 用 runtime.env、带 `patchFile`。
  - 回退：仅当 `turnErr.dshFallbackSafe===true`、未 abort、且 `cliSession!=='auto'` 时，用同一 tracker/信号回退 `runTurn(turnArgs)`（headless），并写 info 消息与进度备注；**409/404/401 等业务错误绝不回退**，避免重复执行或重复扣费。
  - 超时/空回复/默认异常文案中性化，不再写死 Codex/豆包。
- `src/agent-handoff.mjs`：`CHATABLE` 加入 `DSH_CHATABLE_TYPES`（ruyi），目标拒绝文案改「Codex/豆包/如意」；目标列表过滤、回执注入源会话、A2A 入站 `executeInboundTask` 的校验随之自动放开。`new` 类交接仍只支持 codex/doubao（如意前端无新建入口，本期不接）。
- `src/cli-stream-events.mjs`：ACP 分支条件扩为 `doubao-acp || dsh-acp`（标准 ACP update 共用）；无 update 时为 dsh-acp 增加 headless NDJSON 兼容（`status`→步骤、`final`→正文/错误、`error`→isError）。
- `desktop/main.mjs`：创建 `dshPatchDir=<dataDir>/dsh-acp` 与 `dshBus`，注入 `createAgentSessionChat`，`will-quit` 关闭。`createAgentSessionChat` 全仓仅此一个装配点（remote host-controller 不创建，手机 RPC 隧道转发到桌面 actions，`mwAgentSessionSend` 无类型白名单）。

### 前端 / 端侧

- **PC** `desktop/mw/pages/agent-sessions.mjs`：`CHATABLE_TYPES` 加 `ruyi`；composer 头部对如意显示专门通道说明（ACP 常驻 + 复用账号网关 + 启动失败回退 headless，占用/失效给明确提示）；非 chatable 文案改为「当前支持 Codex、豆包与如意；WorkBuddy 可通过 @ 交接」；类型胶囊/Logo/刷新按钮本已支持 ruyi。
- **手机 H5** `desktop/mobile/main.mjs`：`TYPE_CLASS` 对 `ruyi/dsh` 返回中性 `ruyi` 样式，`supported=['codex','doubao','ruyi']`，不支持提示改为「当前支持 Codex / 豆包 / 如意；WorkBuddy 可在桌面端通过 @ 交接」；`styles.css` 补 `.m-pill.is-ruyi`。
- **iOS** `native-ios/AgentHub/SessionViews.swift`：筛选 Tab 在 WorkBuddy 后补「如意」（`filterType="ruyi"`）；发送逻辑本就无类型白名单，旧包在「全部」Tab 也能看到并发送如意会话，仅缺专属筛选 Tab（需随 GitLab Runner 出包）。
- **Android 原生** `SessionDetailActivity.kt`：发送走 `mwAgentSessionSend`，本就无类型白名单，**后端部署更新后 Android 即可直接发如意**（截图场景随之解除）；无需重新出 APK。
- **门户** `portal/public/projects/agenthub.js`：FAQ 更新为如意已支持直聊（ACP/headless/凭据/patch 机制），WorkBuddy 仍只读 + 交接。

## 验证

### 自动化测试（`node --test`，工作树 Node v22.23.2）

- 新增 `test/dsh-common.test.mjs`（10 例）：类型集合、`resolveDshHome` 三分支、凭据段隔离、顶层段提取、patch 剔除 desktop 段并追加 acp 覆盖、runtime 注入/不覆盖已有 key、headless 输出解析（成功/404/401/409/纯文本/429）、错误归一化（cwd/5xx）。
- 新增 `test/dsh-acp.test.mjs`（10 例，fake `dsh --profile acp` 子进程，JSON-RPC over stdio）：
  - resume 既有会话 → 流式分片聚合 → 每轮 `session/close` → 同进程复用且 close 后下轮重新 resume；
  - `session/new` 新会话；
  - 反向权限请求自动选择连字符 `allow-once`；
  - `already-active`/`not resumable`/cwd 不符/prompt 401 分别归一为 409/404/409/401；
  - 同 `externalId` 并发第二发立即 409（验证同步占位）；手动 abort 下发 `session/cancel` 并返回 499；
  - 进程启动即退出报 502 且 `dshFallbackSafe=true`；
  - `createAgentSessionChat` 集成：ruyi 走 dshBus 且 **resume cwd 强制取 `session.cwd`**（故意传其它 workdir 验证）；未注入 bus 时走 headless `runTurn`（`adapter='dsh'`、注入 `DSH_HOME` 与 patchFile）；ACP 启动失败自动回退 headless 并写通道切换提示；workbuddy 仍 400 且不进入 dsh 通道。
- `test/agent-handoff.test.mjs` 新增 1 例：如意会话出现在 `handoff.targets()` 且可作为 `session` 目标执行完成，WorkBuddy 仍被过滤。
- 全量：`npm test` → **174 tests / 174 pass / 0 fail**（工作树 `node_modules` 为空时软链主仓同 commit 依赖；`automation-format`、`markdown-editor` 两个文件仅因缺 `markdown-it` 报模块找不到，补齐依赖后 11/11 通过，与本次改动无关）。
- 构建：`npm run build` 通过，`desktop/generated/mw.js`（435.2kb）、`markdown-editor.js`（741.6kb）与手机 H5 / `dist-relay` 均成功产出（`desktop/generated/` 不入库）。

- **合入最新 `origin/main` 复验（2026-12-27）**：功能分支基于 `af820d6`，期间 main 合入 5 个提交（Journal blocks 模型 + 本机正文全文索引、Antumi/Orca 发送排队与状态机治理，HEAD `5fa7f13`）。`git merge origin/main` 仅 `portal/public/projects/agenthub.js` 一处 FAQ 文本冲突（保留 main 的 blocks / 原生 1.3.8 表述，合入如意直聊与 WorkBuddy 限制结论），其余文件自动合并；合并后补两处语义适配：① 外层排队入口 `sendMessage` 的类型拒绝文案同步为「当前支持 Codex、豆包与如意」（否则 WorkBuddy 在排队入口仍弹旧 toast）；② `peekExternalBusy` 增加 `dshBus.isSessionBusy` 门控，使如意与 Codex/豆包一致地进入队列 defer 重试，而非把「外部总线忙」误记为队列项失败。合并后全量 **184 tests / 184 pass / 0 fail**，`npm run build` 通过（`desktop/generated/mw.js` 452.9kb，手机 H5 与 dist-relay 正常产出）。

- **再次合入最新 `origin/main` 复验（2026-12-27 晚，主干 HEAD `411464e` / 移动端 1.3.9）**：第一次合并后主干又推进 19 个提交（移动端模型切换/丝滑滑切/回到底部/本地缓存/模型探测、Stripe 门户与 Linear 皮肤、会话详情 `result is not defined` 修复、排队序号与交接卡按钮修复等）。双方改动交集 8 个文件，`git merge-tree` 预演与实际 `git merge origin/main` 均只有 **2 处内容冲突**，已解决：
  1. `native-ios/AgentHub/SessionViews.swift`：主干把筛选 Tab 重构为 `ForEach(tabLabels.indices)` + `currentTabIndex()/selectTab(at:)` + 跟手滑切/下划线动画，新 `tabKeys/tabLabels` 已含 `ruyi`/`如意` 项，`logoImageName` 保留 `case "ruyi","dsh": return "LogoRuyi"`；本分支此前在旧手写 `filterTab` 列表中仅新增的一行「如意」按钮被该重构等价覆盖，且旧 `filterTab` 方法已被主干删除，故该文件取主干版（`--theirs`），如意筛选 Tab 与 Logo 不丢、也不会因引用已删方法而编译失败。
  2. `docs/修复记录/README.md`：顶部索引双方各新增一条（1.3.9 上线、如意直聊），两条均保留。
  - 其余 6 个交集文件为自动合并，已逐个人工语义复核（不仅看无冲突标记）：`desktop/mobile/main.mjs` 中 1.3.9 的乐观本地消息、`clientMsgId` 幂等、本地缓存与滑切，同本分支 `supported=['codex','doubao','ruyi']`、如意不支持提示文案、类型 Tab 数组共存，发送仍走 `mwAgentSessionSend`；`src/agent-session-chat.mjs` 中发送排队（`chatBusy/fromQueueGate`、`drainSendQueue`、附件透传）与本分支 dsh 总线（`useDshAcp`、`peekExternalBusy` 的 dsh 门控、`dshBus.runTurn` 的 `sessionCwd/runtime`、headless 安全回退）共存，函数无重复定义，且 codex 专属 `model/effort` 仅对 codex 透传，ruyi 模型仍由 dsh patch 的 `deepseek-v4-pro` 决定；`desktop/mw/pages/agent-sessions.mjs`、`portal/public/projects/agenthub.js`、`AGENTS.md`、`desktop/mobile/styles.css` 中如意入口/说明与 1.3.9、blocks、皮肤表述并存。RPC 层 `src/remote/rpc-policy.mjs` 仍放行 `mwAgentSessionSend` 并按 `clientMsgId` 幂等去重，`desktop/actions.mjs`、`desktop/preload.cjs`、H5 `transport.mjs` 通道完好，本功能未新增任何 RPC/IPC 方法。
  - 复验结果：`npm test`（`node --test`，Node v22.23.2）**192 tests / 192 pass / 0 fail**（含主干新增 `mobile-cache-swipe`、`session-model-and-incremental` 等用例，本分支 dsh 20 例与 handoff ruyi 用例全部通过）；`npm run build` 通过（`desktop/generated/mw.js` 452.9kb、`markdown-editor.js` 741.6kb，`mobile-app & dist-relay built`；构建产物均被 gitignore，未污染工作区）。合并提交 `5a71322`，已推送 `origin/feat/dsh-acp-chat`。
  - 仍未做：真实 `session-<uuid>` 会话的 resume→prompt 写测试（沿用上文「未覆盖项」，建议指定非重要如意会话验收）；未建 PR、未合入 main/dev、未发版。

### 真实链路烟测（基于实际运行证据，2026-12-27）

- 预检（不发起模型请求）：真实 `~/.xianxingtong/.credentials.yaml` 可读，`sk-` key 长度 67，`expiresAt=2026-12-28T02:10:09.917Z`（北京时间 10:10，烟测时约剩 22h）；`buildDshPatchContent` 提取成功，`provider=aiServer`、`model=deepseek-v4-pro`、含网关 `https://ai.thchengtay.com/aiserver/v1` 与 `apiKeyEnv: AI_SERVER_API_KEY`，并追加 `- id: acp` 覆盖段；`dsh` 二进制在位（`~/.nvm/versions/node/v22.21.1/bin/dsh`）。
- **端到端 ACP 烟测（隔离，不污染真实如意会话）**：用临时 `DSH_HOME=/tmp/dsh-smoke-home-<ts>`（写入由真实 desktop patch 提取的精简配置）+ 显式注入真实 `AI_SERVER_API_KEY`，`createDshAcpBus` 走 `session/new` 发「只回复两个汉字：pong」：
  - **3435ms 返回，正文精确为 `pong`**，`cliSession=ee7e53bd-34c4-436b-b8e6-9b6a24be420e`，证明「凭据 → 网关 → 精简 patch → ACP 握手/会话/流式聚合/close」全链路可用；烟测后临时 home/cwd/patch 目录已删除。
- 生产形态 runtime 组装（不 spawn）：不设 `AGENTHUB_DSH_HOME` 时正确解析到 `~/.xianxingtong`，`credentialPresent=true`、子进程 `AI_SERVER_API_KEY` 与读取值一致（仅布尔比对，未打印密钥）、`DSH_HOME`/增强 `PATH`（含 nvm bin）/ACP 与 headless 参数均正确。
- **未覆盖项（如实说明）**：未对**真实 `session-<uuid>` 会话**做 resume→prompt 写测试，避免向用户真实如意工作会话写入消息、或与正在运行的如意桌面 App 抢跨进程锁。resume 的参数/cwd/错误映射已由 fake ACP 集成测试覆盖，且此前已用真实 `DSH_HOME` 实测 `session/list` 与 Hub `external_id` 完全一致；真实 resume 与「如意 App 正打开该会话」的 409 占用路径建议在用户指定的非重要会话上验收（或直接在桌面端打开一个如意会话发一条消息）。另：`session/new`（auto 新建）在临时 home 返回的是裸 UUID，而历史同步/`session/list` 的真实会话 ID 为 `session-<uuid>`；当前产品对 ruyi 没有「新建会话」入口（`sendNewSessionTurn` 不接 ruyi），所有发送均续接已有 `session-<uuid>`，该差异不影响线上路径。

## 风险与回滚

- **风险**：
  1. **跨进程会话锁**：若如意桌面 App 正打开目标会话，`session/resume` 可能返回 `already active`，Hub 归一为 409 并提示「在如意中关闭该会话标签后重试，或用 @ 交接派发到新会话」；每轮 `session/close` 已尽量释放锁，但 App 侧仍持有锁时以 App 为准。
  2. **凭据有效期与刷新**：Hub 只读取本机登录态中的 apiKey，不执行 refresh token 刷新；网关返回 401/`INVALID_API_KEY` 时提示打开「如意 AI」重新登录。`expiresAt` 临近时需重新登录如意。
  3. **单常驻 ACP 进程承载全部如意会话**（与豆包 bus 同构）：某会话卡死触发整体超时/取消宽限超时会重启该子进程，其他在跑轮次收到进程退出错误，下轮自动重连并重新 resume，不静默丢会话；会话级 `busyKeys` 互斥，不会并发写同一会话。
  4. **权限自动放行**：与豆包直聊一致，Hub 对 dsh 的 `session/request_permission` 自动选 `allow-once`（不弹人工审批），属本地单机受控执行；如需更严格可后续接权限模式。
  5. **通道切换**：桌面端仅 `Cmd+R` 刷新渲染层不会加载新主进程代码，需完全退出并重启 AgentHub 桌面端；手机 H5 需随 `npm run build` 产物部署/OTA，iOS 筛选 Tab 需 GitLab Runner 出包（`test-*`→ios-test-install，`dev`→ios-release，不手搓 xcodebuild）；Android 原生无需出包，后端（桌面/relay 所连主机）更新后即生效。
  6. 无数据库表结构变更（`agent_type='ruyi'` 与历史同步早已存在），无新的对外端口。
- **回滚**：
  - 运行时软回退：设置环境变量 `AGENTHUB_DSH_TRANSPORT=headless`（或 `cli`/`exec`）并完全重启桌面端，即强制走 headless 一次性通道、不启动 ACP 常驻进程（仍依赖本机 dsh 与如意登录态）。
  - 代码回滚：revert 本次 `feat/dsh-acp-chat` 提交即可完全移除 dsh ACP/headless 接入与前端入口，恢复「仅 Codex/豆包可直聊、如意与 WorkBuddy 只读 + @交接」的旧行为；不涉及数据迁移，回滚后已同步的如意历史会话仍可正常只读查看。
