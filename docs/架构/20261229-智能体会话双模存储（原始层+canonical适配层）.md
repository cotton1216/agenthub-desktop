# 智能体会话双模存储设计：原始层 + canonical 统一适配层

- 日期：2026-12-29
- 分支：`feat/canonical-session-storage`（从 `origin/main` 66be78e 切出）
- 状态：M1/M2/M3a/M3b/M3c 已落地（本地双模 + 云端 canonical 镜像 + raw 按需上云 + 恢复分叉含多分页完整链；全量 **307** 单测通过；协议级 E2E 与隔离双 Electron 桌面 GUI 真机验收均已用真实 codex app-server 验证分页会话 raw resume + 首发成功，截图见 `docs/修复记录/assets/20261229-m3c-*.png`）；M3 剩余网页 blocks 渲染与常驻 app-server 发现时效观察/跨机复验，M4 多端读取切换与 GC 待做
- 关联：`docs/架构/20261225-AgentHub多智能体调度与ACP-A2A接入设计.md`、`src/mw/database.mjs`、`src/mw/canonical-store.mjs`

## 1. 要解决的问题

各智能体（Codex / 豆包 / 如意 / WorkBuddy）的会话原始形态差异很大：

- **Codex**：`~/.codex/sessions/**/rollout-*.jsonl`，逐行 JSON 事件流（`session_meta` / `response_item`：message、reasoning、function_call、function_call_output、custom_tool_call 等），带写锁与文件增量。
- **豆包**：`doubao --export <conversationId>` 导出的 JSON 消息数组（`role/content` 结构），列表元数据来自 `doubao --list --json`。
- **如意**：`~/.xianxingtong` 下 zstd 压缩的 JSONL（dsh 事件格式，`parseRuyiV4Text` 解析）。
- **WorkBuddy**：本机 SQLite/本地库只读（CodeBuddy API Key 直聊已收费，不做直聊）。

Hub 现有 `mw_agent_session` / `mw_agent_message` / `mw_agent_tool_block` 是**为展示服务的扁平投影**：消息只有 `role/body/kind/meta(JSON)`，工具块独立成表，历史上多次为兼容各平台在解析器里打补丁（`PARSER_VERSION`、时间口径 `timeVersion`、`meta.blocks` 等）。

这带来两个结构性问题：

1. **跨设备恢复失真**：投影丢失了平台原始事件（reasoning、function_call 原文、custom_tool_call、时间戳原始字段、附件结构），跨机恢复只能用 canonical 文本编译「恢复提示包」新建会话，无法还原平台原生会话。
2. **多端展示/搜索/同步口径不统一**：桌面、Android、H5/Web、云端各自消费扁平表，新平台接入要在每个端重复适配。

## 2. 设计目标与非目标

### 目标

1. **原始层（raw）**：Hub 本机 SQLite 内原样留存各平台导出/事件流（按源文件/会话分组、按行/整段留存、带哈希与解析版本），作为恢复与审计的权威来源。
2. **适配层（canonical）**：统一的会话 / 消息 / 内容块（block）结构，桌面、Android、Web、云端展示、搜索、同步只消费 canonical。
3. **恢复分叉**：
   - **同平台同机/换机**：优先用 raw 回放原始形态（Codex rollout writer、如意 fork seed 等），做到原生会话还原；
   - **跨平台**：用 canonical 编译恢复包（现有 `src/cloud/recovery-package.mjs` 升级），在目标平台新建会话注入。
4. **投影兼容**：现有 `mw_agent_session/message/tool_block` 保留为兼容投影层，前端契约在 M1/M2 不变，可平滑迁移。
5. 存量数据可分批回填，不阻塞启动与同步；raw 留存遵守既有脱敏与体积约束。

### 非目标（本期不做）

- 不改变 `~/.codex`、`~/.xianxingtong`、豆包等上游文件/CLI 的任何写入，只读捕获。
- 不做云端 raw 全量上传（体积与隐私风险，M3 先做 canonical 上云，raw 按需加密上传）。
- 不强制三端 UI 立刻切换 canonical 读取；投影层对 UI 透明，切换按端逐步进行。
- 不做历史 raw 的无限保留与 GC（保留策略见 §7，后续补）。

## 3. 三层结构

```
平台原始形态（rollout jsonl / doubao export json / ruyi jsonl / workbuddy db）
        │  只读捕获 captureRawText()
        ▼
┌──────────────────────────────┐
│ 原始层 mw_raw_source/event   │  原样 payload + sha256 + 行号 + 时间索引
└──────────────────────────────┘
        │  projectSessionToCanonical()（幂等重建）
        ▼
┌──────────────────────────────┐
│ 适配层 mw_canonical_session  │  统一会话：标题/cwd/model/时间/内容哈希
│       mw_canonical_message   │  统一消息：seq/turn/role/kind/time_source/dedupe_key/text
│       mw_canonical_block     │  统一内容块：text/thinking/attachment/progress/system_note/tool
└──────────────────────────────┘
        │  现有投影（兼容）
        ▼
mw_agent_session / mw_agent_message / mw_agent_tool_block
        │
        ▼
桌面 mw 页面 · Android · Web · 云端镜像（M3 起）
```

**恢复方向与展示方向相反**：展示走 canonical（或现有投影），恢复优先回 raw，raw 不可用时才用 canonical 编译。

## 4. 表结构（`src/mw/database.mjs`，均 `CREATE TABLE IF NOT EXISTS`，旧库自动迁移）

### 4.1 原始层

- `mw_raw_source`：一个原始来源一行。
  - `id = raw:<agentType>:<sha256(sourcePath|externalId)前24位>`，幂等主键；
  - `agent_type`、`format`（`codex-rollout-jsonl` / `doubao-export-json` / `ruyi-jsonl` / `workbuddy-json` / `generic-text`）；
  - `external_id`、`source_path`、`source_mtime/source_size`、`sha256`（整段原文哈希）、`event_count`、`captured_at`、`parser_version`。
- `mw_raw_event`：逐行/逐事件留存。
  - `source_id` 外键 `ON DELETE CASCADE`；`line_no` 与 `source_id` 联合唯一（增量追加 `INSERT OR IGNORE`，文件增长只补新行）；
  - 索引字段 `event_kind`（行 `type`，如 `response_item`/`session_meta`）、`event_type`（`payload.type`，如 `message`/`function_call`）、`external_id`（payload.id/call_id/item_id）、`at`（解析出的事件时间）；
  - `payload` 原文（单行超 200 万字符截断）、`payload_sha256`。
  - `jsonLines:false`（豆包整段 JSON）时整段存为 `line_no=1`。

### 4.2 适配层

- `mw_canonical_session`：`id` 主键外键到 `mw_agent_session.id`（CASCADE），含 `agent_type/external_id/raw_source_id/title/cwd/model/effort/started_at/updated_at/parser_version/content_hash/updated_canonical_at`。
- `mw_canonical_message`：外键会话 CASCADE，`UNIQUE(session_id, seq)`；字段 `turn_seq/role/kind/at/time_source`（`source` 上游时间 / `received` 本机接收 / `approx` 插值 / `local` 本地直聊）、`external_id/dedupe_key`、`text`（纯文本兜底）、`meta` JSON、`raw_event_id`（回链原始事件，便于审计与恢复）。
- `mw_canonical_block`：消息内容块，`message_id` 可空（会话级工具块 `message_id=NULL`，`idx = tool.seq + 100000`），`block_type`：
  - `text`（正文/markdown）、`thinking`（reasoning/思考）、`attachment`（图片/文件）、`progress`（步骤/进度）、`system_note`（交接/回执/状态卡片）、`tool_call` / `tool_result`；
  - `role/name/call_id/status` + `payload` JSON；`UNIQUE(message_id, idx)`。

## 5. 写入链路（M1/M2 已接线）

统一入口 `src/mw/canonical-store.mjs`：

- `captureRawText(ctx, opts)`：raw 增量留存（source upsert + event 行幂等插入 + count 回写）。单源文本上限 2000 万字符，超出截断并打 `[hub raw capture truncated]` 标记。
- `blocksFromMessage(row, meta)`：把现有 `mw_agent_message` 行 + `meta.blocks/images/steps` 映射为 canonical blocks（正文兜底 text；reasoning/thinking→thinking；images→attachment；steps→progress；handoff/receipt→system_note）。
- `projectSessionToCanonical(ctx, sessionId)`：**幂等重建单会话**（upsert session → 删旧 message/block → 按 seq 重写；content_hash 覆盖消息+工具事件；自动关联 `raw_source_id`）。函数自身不开事务，由调用方在既有写事务内执行。
- `backfillCanonicalSessions(ctx, {limit, agentType})`：只补 `mw_canonical_session` 缺失的会话，每会话独立事务，返回 `{processed,remaining,errors,items}`。
- `getCanonicalSession(ctx, id)`：读取会话 + messages[].blocks + 会话级 sessionBlocks，payload 反序列化。

挂钩点（`src/mw/agent-sessions.mjs`，均在对应写事务内投影）：

1. **Codex 同步** `syncAgentSessions`：每个 ≤20MB 的 rollout 段 `readFileSync` 后 `captureRawText`（失败计入 `result.rawErrors`，不中断同步；超 20MB 尾部文件跳过全文留存，沿用既有尾部解析）；主事务 `writeToolBlocks` 后投影。
2. **通用外部会话** `upsertExternalSession`（豆包/WorkBuddy 元数据与正文）事务末尾投影。
3. **`replaceSessionMessages`**（豆包导出、替换正文）事务末尾投影。
4. **`appendSessionMessages`**（增量追加）事务末尾投影。
5. **`updateLocalMessage`**（本地直聊流式占位更新）后 try/catch 投影。
6. **`syncExternalSessionHistory`**（如意/WorkBuddy 本地文件）：`entry.rawText` 或 `loadMessages()` 返回的 `rawText` 非空时留存 raw（如意为 zstd 解压后的 JSONL，`readRuyiSessionById` 已随结果返回 `rawText`），事务末尾投影。
7. **`clearAgentSessions`** 事务内清空 `mw_raw_event/mw_raw_source`（canonical 表随会话外键 CASCADE）。

豆包原始导出：`exportDoubaoHistory`（`src/agent-session-chat.mjs`）保留 CLI stdout 原文挂在解析结果数组的非枚举属性 `rawText` 上，`exportDoubaoIntoCache` 捕获为 `doubao-export-json` 整段 raw（`jsonLines:false`）。

新增 action：

- `mwRawCaptureText(data)`：主进程内部/未来通道复用的 raw 留存入口（**不加入 preload 渲染白名单**，避免 webview 任意写库）。
- `mwCanonicalBackfill({limit, agentType})`：分批回填，limit 夹 1–1000（默认 200）。
- `mwCanonicalSession({id})`：读取 canonical 会话，不存在时 404 提示先回填。

桌面启动（`desktop/main.mjs`）：启动 12s 后后台分批 `mwCanonicalBackfill({limit:100})`，每批间隔 1.5s，最多 50 批；`AGENTHUB_CANONICAL_BACKFILL=0` 可关闭。`desktop/preload.cjs` 仅放行 `mwCanonicalBackfill` / `mwCanonicalSession` 两个只读/维护接口；**不加入 `MOBILE_RPC_METHODS`**（移动端/云端通道在 M3 统一评估）。

## 6. 读取与恢复（规划）

### 6.1 展示

- M1/M2：UI 仍读现有投影表，canonical 仅作为旁路权威结构与回填产物，零前端改动、零行为变化。
- 后续：桌面详情/搜索可切到 `mwCanonicalSession` 读取 blocks；Android/Web 经 RPC/云端拿 canonical JSON；现有投影表保留一个版本周期用于回滚。

### 6.2 恢复矩阵

| 场景 | 优先路径 | 兜底 |
|---|---|---|
| 同平台同机（原文件还在） | 现有 `source_path` 直接续接（Codex app-server `thread/resume`、如意 `session/resume`） | — |
| 同平台换机（raw 已上云/随备份） | 下载 raw → 按平台 writer 回放：Codex 写回 `~/.codex/sessions/.../rollout-*.jsonl`（参考 `src/codex-fork-map.mjs` 的 fork seed 写法）；如意用 `JsonlSessionPersistence` + `buildForkSeed` 落盘（参考 `src/ruyi-session-fork.mjs`），再 resume | canonical 编译恢复包 |
| 跨平台（如 Codex→豆包） | canonical blocks 编译为目标平台提示词/恢复包（升级 `src/cloud/recovery-package.mjs`、`resume-manager.mjs`），新建会话注入 | 仅文本摘要 |
| raw 缺失/被截断 | canonical 投影重建恢复包 | — |

恢复包必须继续遵守现有约束：`workdir` 必须在 `os.homedir()` 下且真实存在；不把源机 `cliSession/external_id` 传给目标 CLI；目标平台不支持的 block（如 function_call 原文）降级为文本附件。

## 7. 体积、隐私与生命周期

- raw 是**本机敏感数据**（可能含代码、命令、文件内容）：只存本机 SQLite（`~/.compere/agenthub.sqlite`，目录 0700）；M3 上云必须走既有脱敏（`redactSecrets`，默认开）+ 账号隔离 + 按需加密，禁止把 raw 放进现有 `mw_cloud_*` 明文镜像。
- 单源 2000 万字符截断、单行 200 万字符截断；Codex 超 20MB 文件不做全文留存（与解析上限一致），仅保留尾部/投影。
- 后续 GC：`clearAgentSessions` 已级联清理；待补按 `captured_at`/源文件 mtime 的保留期策略与「仅 canonical 不存 raw」开关。
- `mw_raw_source.sha256` 与 `mw_raw_event.payload_sha256` 用于校验与增量去重；raw 写入全部 `INSERT OR IGNORE`，重复同步不产生重复事件。

## 8. 测试与验证

- 新增 `test/canonical-store.test.mjs` 6 个用例：
  1. Codex 同步双写（source/event 行数、payload 原样、canonical 消息/块、raw_source_id 关联）+ 二次同步幂等；
  2. 删除 canonical 后 backfill 重建且只补缺失；
  3. `replaceSessionMessages` 后 canonical 同步刷新（豆包/如意导出链路）；
  4. `captureRawText` 非 JSONL 整段留存与幂等追加；
  5. `blocksFromMessage` 覆盖正文/思考/图片/进度/交接卡；
  6. 如意 `syncExternalSessionHistory` 留存 `rawText` 并投影 + `mwRawCaptureText` action。
- 全量 `npm test`：**290/290 通过**（基线 284 + 6）。
- `npm run build:app` 通过；`node --check` 全部改动文件。
- 尚未做桌面 CDP 真机冒烟（投影层对 UI 透明，启动回填为后台任务；合入前补一次临时 `COMPERE_HOME` 启动验证，确认迁移与回填无告警）。

## 9. 里程碑

- [x] **M1**：5 张表 schema + `canonical-store.mjs`（捕获/投影/回填/读取）+ Codex 全链路 + 单测。
- [x] **M2**：豆包导出 stdout、如意 JSONL 的 raw 捕获；通用/替换/追加/本地更新/外部历史各写路径投影；启动后台回填；preload 放行。
- [x] **M3a**：云端 canonical blocks 镜像往返（`mw_cloud_message.blocks` + 服务端分级截断 + 客户端脱敏，扁平 body 保留兼容；`test/cloud-canonical.test.mjs`）。
- [x] **M3b**：raw 按需上云/下载（`cloud_raw_sources/events` 两表、账号配额 512MB、4 个鉴权路由、`src/cloud/raw-sync.mjs`、默认关闭 + 推送前 `redactSecrets`、桌面手动卡片；`test/cloud-raw.test.mjs`）。
- [x] **M3c**：恢复链路分叉（`recovery-package.mjs` blocks 渲染；`src/cloud/raw-restore.mjs` Codex rollout 重建落盘 + 不覆盖/0600/meta 校验；`resume-manager` 的 `mode=auto|raw|canonical` 与 `rawRestorer` 注入，失败自动回退 canonical 包；桌面向导恢复方式选择；`test/cloud-raw-restore.test.mjs` 12 例）。
- [x] **M3c 补丁（真机探针后）**：同一 thread 的**全部 rollout 分页**按 `externalId` 聚合恢复；`mw_raw_source`/`cloud_raw_sources` 新增仅 basename 的 `source_name` 列（旧库 ALTER 平滑迁移，服务端严格拒绝路径分隔符），恢复时保留原始文件名与 `sessions/YYYY/MM/DD/` 日期目录（续页后缀 UUID 只存在于文件名，无法从事件内容重建）；内容相同幂等复用、不同追加 `-restored-N`；service 钩子对分页血缘缺失/`modelProviderNotConfigured` 给出可解释原因并自动回退 canonical。
- [x] **M3c GUI 真机验收补丁（2026-12-29）**：隔离双 Electron + 本地 relay CDP 全链路验收通过（A 推送 2 源 86 事件 → B raw 下载/恢复/真实首发）。两处修复：① `mw_cloud_resume_link` 补 `mode/raw_file/upstream_session_id` 三列（DDL + ALTER 迁移 + 读写映射，此前恢复方式只在 IPC 返回值中、未持久化）；② `mode='raw'` 显式选择时 hook 返回 `handled:false` 改为抛 `raw_unavailable`，不再静默回退 canonical；`auto` 回退语义不变。详见 `docs/修复记录/20261229-M3c真机验收恢复链接持久化与raw模式回退.md`。
- [ ] **M3 收尾**：云端网页控制台 blocks 渲染（CSP/白名单约束不变）；桌面 GUI 端到端验收（隔离 `COMPERE_HOME`+`CODEX_HOME`+本地 relay，见待办文档验证手册）；**fork 父链依赖**（分叉会话引用另一 thread 的父 rollout，当前只恢复目标 thread 分页，缺父文件时 app-server 报 `missing source rollout`，自动回退 canonical；后续可解析血缘一并恢复）；常驻 app-server 已启动后投放文件的发现时效（若复用旧进程未识别，需在 raw 首发前重启 codex 总线）；如意 raw 回放（`JsonlSessionPersistence` + `buildForkSeed`）；raw 脱敏/不脱敏开关与告知。
- [ ] **M4**：桌面/Android/Web 详情逐步切 canonical 读取；raw 保留期 GC 与开关；真机/CDP 验收与发版文档。

### 9.1 M3c 恢复分叉数据流

```
云端镜像 mw_cloud_message.blocks ──┐
                                  ├─→ resume-manager.executeResume({mode})
云端 raw 源 cloud_raw_*（脱敏事件）─┘        │
                                            ├─ mode=auto/raw 且 rawRestorer 可用
                                            │    → restoreCodexRawForResume
                                            │      listRawSources 按 externalId 匹配【全部分页】
                                            │      → 逐页 downloadRawSourceToLocal（幂等）
                                            │      → reconstructJsonl + session_meta 校验
                                            │      → 按 source_name 原文件名/日期目录原子写
                                            │        ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl
                                            │        （同内容幂等复用，异内容 -restored-N，0600，绝不覆盖）
                                            │      → mw.upsertExternalSession(codex:<threadId>)
                                            │      → agentChat.sendMessage → app-server thread/resume
                                            │    失败/不支持（含如意/fork 父链缺失/provider 缺失）→ 自动回退 ↓
                                            └─ canonical（默认跨平台路径）
                                                 buildRecoveryPackage（blocks 紧凑渲染 + 摘要 + 最近原文）
                                                 → agentChat.createSession（全新独立 ID，不传源 cliSession）
                                                 → cloud_resume_pending 注入首发
```

- raw 回放是唯一允许恢复原始 session id 的路径，且仅限同平台（Codex→Codex）；跨平台一律 canonical 新建会话。
- 云端 raw 为**脱敏后**事件流；服务端不存本机绝对路径（`source_path` 不上云），只存仅 basename 的 `source_name`（严格字符集、拒绝路径分隔符），恢复日期目录由文件名时间戳 `rollout-YYYY-MM-DDTHH-MM-SS-` 推导，目标根目录由 `CODEX_HOME`/`~/.codex` 推导。
- 恢复链接 `mw_cloud_resume_link` 新增 `mode/raw_file/upstream_session_id` 语义（复用既有列，`note` 记录文件路径，无需迁移）。
- **真机协议探针结论（codex-cli 0.180.0，2026-12-29）**：
  1. app-server `thread/resume` 会扫描 `CODEX_HOME/sessions/` 发现投放的 rollout，无需写 `thread_history_1.sqlite` 投影库；
  2. 分页会话（续页文件名带 `_<pageUuid>`、首行 `history_base` 边界）必须**整链同目录恢复**，缺任一页报 `invalid paginated history lineage ... missing source rollout`；续页后缀 UUID 是纯文件系统页 ID，不出现在事件内容中，因此必须靠 `source_name` 保留；
  3. 自定义 `model_provider`（如 `custom`）要求目标 `CODEX_HOME/config.toml` 有同名 provider 配置，否则 `modelProviderNotConfigured`；同机回放天然满足，跨机需目标机自备；
  4. fork/续接会话还要求父 thread 的 rollout 同在（血缘），当前未自动恢复父链，失败安全回退 canonical；
  5. 探针与 Hub 代码 E2E（临时 relay + 双临时 Hub 库 + 真实 app-server）均已验证分页两页恢复后 `thread/resume` 返回 `initialTurnsPage` 等历史游标。

## 10. 风险与回滚

- **迁移风险**：5 张表全部 `CREATE TABLE IF NOT EXISTS` 新增，不改既有表结构与写入契约；旧库启动自动建表，回滚代码后新表闲置不影响旧版本。
- **体积风险**：raw 会显著增大 SQLite（Codex 全量 JSONL 可能数百 MB）。已有单源/单行截断与 20MB 跳过；M3 前需在真实数据目录统计 `mw_raw_*` 体积并补 GC/开关。
- **投影一致性**：投影在业务写事务内执行，失败会随事务回滚（Codex 主事务）或被 try/catch 隔离（本地更新）；`backfillCanonicalSessions` 可随时幂等重建，canonical 层损坏不影响现有展示表。
- **回滚方式**：`git revert` 本分支合并即可；新增表保留在库中无副作用，如需彻底清理可 `DROP TABLE mw_canonical_block, mw_canonical_message, mw_canonical_session, mw_raw_event, mw_raw_source;`（会删除原始留存，谨慎）。
