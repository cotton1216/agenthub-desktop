# WorkBuddy 与如意桌面会话历史同步说明（2026-12-27）

## 范围与效果
- 桌面端「Agent 会话」与手机原生 App（v1.3.4+）统一展示 **Codex、豆包、WorkBuddy、如意** 四类历史会话。
- **WorkBuddy** 定位为**本地历史只读同步 + 支持 @ 交接**：可查看正文、搜索、按类型筛选、置顶、未读角标、「刷新历史」重读源文件；也可在输入框通过「@ 智能体交接」把任务转交给 Codex、豆包或如意执行，**不开放直接输入直聊**（无公开 CLI/ACP，本期不逆向本地 SDK）。
- **如意（ruyi / dsh 二开）已于 2026-12-27 开放直接输入直聊**：默认走 `dsh --profile acp` 常驻 ACP 总线（续接 `session-<uuid>`、每轮 best-effort `session/close` 释放跨进程锁），ACP 进程启动/握手失败自动回退 `dsh --profile headless --json` 一次性通道；自动复用 `~/.xianxingtong/.credentials.yaml` 的网关 key 与 `ai.thchengtay.com` 模型网关（精简 patch 注入，详见 [修复记录](../修复记录/20261227-如意dsh会话ACP直聊与WorkBuddy限制说明.md)）。如意同样支持 @ 交接。
- 同步开关沿用「Agent 会话」顶部的「启用会话同步」总开关（默认关闭，隐私优先）；开启后进入页面、手动「立即同步」和后台周期同步（默认 1 分钟）都会同时增量同步四家历史。若本机未安装 Codex（无 `~/.codex/sessions`），自动跳过 Codex 不影响其余三家。

## 数据来源（全程只读，不改第三方客户端任何数据）
### WorkBuddy
- 元数据：`~/.workbuddy/workbuddy.db` 的 `sessions` 表（`DatabaseSync(path, { readOnly: true })` + `busy_timeout=1500`）。
  - 只收录 `deleted_at IS NULL OR deleted_at < 0`（未删除）且能在 `~/.workbuddy/projects/*/<id>.jsonl` 找到本地正文的会话（纯云端未落盘会话跳过）。默认上限最近 500 条。
  - 标题优先 `custom_title`，其次 `title`。
- 正文 JSONL：仅取 `type === 'message'` 且 `role` 为 `user`（`input_text` / `text` 块）或 `assistant`（`output_text` / `text` 块）的行；跳过 `function_call`、`function_call_result`、`reasoning`、`file-history-snapshot` 等噪音；剥离 `<system-reminder>` 块。
- 支持 `AGENTHUB_WORKBUDDY_HOME` 环境变量覆盖默认根目录（用于测试隔离）。

### 如意桌面端（如意AI.app，品牌标识 xianxingtong / dsh）
- 正文文件：`~/.xianxingtong/sessions/<编码cwd>/<目录>/session.v4.jsonl.zstd`（若存在也兼容扫描 `~/.dsh/sessions`）。默认上限最近 500 个真实会话（扫描全部文件缓存元数据后过滤截断）。**默认排除 `chat-import` 导入转储会话**（目录或 ID 以 `import-` 开头、或 `cwd` 含 `dsh-chat-import-workspace`），这类会话是插件从其他工具导入的历史暂存（首条消息常为「当前时间：…」转储），会淹没真实如意桌面会话；本机实测 566 个文件中仅 66 个为真实桌面交互会话。被排除的 import ID 会在每次 `syncAll` 时从 Hub 库中精准清除（不误删其他如意会话），如需包含可设 `AGENTHUB_RUYI_INCLUDE_IMPORTED=1`。同时默认排除 `digest-*`（如意记忆摘要消化器的后台转储会话，标题如「分支同步…」但内容为 session 转储 JSON）及无任何有效消息的正文空壳会话，所有被排除的 ID 都会自动从 Hub 库中清理。实测排除后本机保留约 34 个真实桌面聊天会话（小通、项目分析、会议纪要等干净标题）。
- **多帧 zstd 解压**：如意会话文件是持续追加压缩的多帧 zstd 流（直接 `zstdDecompressSync(整文件)` 只会解出第 1 帧 header）。实现 `decompressZstdFrames` 按 zstd 魔数 `28 B5 2F FD` 切分独立帧逐帧解压拼接，并对魔数误命中做逐帧容错。
  - 需要 Node ≥ 22.15 的 `zlib.zstdDecompressSync`；不支持时单会话记错误跳过，不影响桌面主进程。
  - 文件级元数据缓存以 `(path, mtimeMs, size)` 为 key，未变化不重解压；正文落库按 `source_signature` 跳过未变化会话，未变化时不触发 `loadMessages()` 重读文件。
- 过滤口径：
  - 用户消息 `type === 'user/message'`：**只收 `data.source.kind === 'user'`（或无 `source.kind` 时的真人 role=user）**，排除 `runtime-context`、`time-context`、`skill-catalog`、`schedule`、`agent-instructions` 等注入上下文。
  - 助手消息 `type === 'assistant/message'`：只取 `data.message.content` 中 `type === 'text'` 的块，跳过 `reasoning`、`tool-call` 及 `data.stream` 增量字段。
  - 标题：`type === 'session/title'` 取最后一条非空 `data.title`，缺省用首条用户正文前 80 字。
  - `externalId` 取首行 `type === 'session'` 的 `id`；会话 `agent_type` 统一为 `'ruyi'`。

## 通用安全与性能约束
- 单会话最多保留最近 400 条；单条正文 20000 字符截断；超过 20MB 的文件读尾部 8MB 窗口并丢弃半行；所有正文和标题经 `redactSecrets` 做密钥/Bearer/sk-/ghp_ 脱敏。
- 首次开启同步：全量正文落库约 3 秒（本机实测 473 个 WorkBuddy + 500 个如意会话约 3.15 秒）；循环每 20 条 `await setImmediate` 让出主进程事件循环避免桌面 UI 卡顿。
- 后续增量同步：签名未变化会话直接跳过正文读取，本机实测 973 个会话二次同步约 59ms。
- 未读基线：首次导入的历史老会话 `last_read_seq` 以当前末尾为已读基线（不会一次性冒出几百个未读红点）；仅最近 10 分钟内活跃且末尾为助手回复的新会话保留 1 条未读。本地补充消息（`local:` 前缀）在正文重建时自动保留。

## 端侧改动点
- 后端：`src/local-agent-history.mjs`（新增只读采集器）、`src/mw/agent-sessions.mjs`（放开白名单 + `syncExternalSessionHistory` 签名增量同步）、`src/agent-session-chat.mjs`（`syncAll` 与 `openSession` 接入，`openSession` 支持缓存为空懒加载与 `refresh=true` 强制重读源文件）。
- 桌面：`desktop/mw/pages/agent-sessions.mjs` 新增「如意」筛选胶囊与 WorkBuddy/如意的「刷新历史」按钮，开启按钮文案改为「启用会话同步」；`desktop/mw/agent-logos.mjs` 补如意兜底 SVG（官方 Logo 走 `mwAgentLogo` 真实图标缓存）。
- 原生 Android（1.3.4 / versionCode 210）：
  - `TabSwipeLogic.kt` 筛选 Tab 增加「如意」（位于 WorkBuddy 后、只看未读前），支持横滑切换与胶囊筛选。
  - `SessionDetailActivity.kt` 在 `workbuddy` / `ruyi` 会话正文为空时也触发一次 `mwAgentSessionOpen` 兜底加载。
- **2026-12-27 增补：如意直聊通道**：如意会话详情输入框已开放直接对话（PC / 手机 H5 / Android 原生 / iOS 筛选 Tab），后端走 dsh ACP 常驻总线 + headless 兜底，鉴权与 patch、错误码、开关与回滚详见 [修复记录](../修复记录/20261227-如意dsh会话ACP直聊与WorkBuddy限制说明.md)。WorkBuddy 仍维持只读 + @ 交接。
