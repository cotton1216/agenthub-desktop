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

另一终端需要设置相同的 `AGENTHUB_HOME`。服务只监听 `127.0.0.1:43819`，支持 `AGENTHUB_PORT` 覆盖。开发时可用 `npm run dev` 启动后台，监听 `src/daemon.mjs` 及其导入的 `src/` 模块变化自动重启；生产式手动启动仍用 `npm start`。以对应本机开发配置内的 Bearer 凭据调用接口；不要把凭据、仓库私有信息或真实业务数据贴进任务说明。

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

首次启动 Electron 需要已安装对应版本的运行库。默认写入 `~/.agenthub`，可通过 `AGENTHUB_HOME` 使用独立样例目录；首次启动如检测到旧目录 `~/Library/Application Support/AgentHubDev` 会自动迁移，若新目录已有数据则保留新目录、不覆盖旧数据。这个界面不启动 HTTP 服务，默认不读取其他客户端会话；只有在「Agent 会话」一级菜单中显式开启 Codex 本地会话同步后，才会读取本机 Codex 会话文件。任务和流转记录保存在本机 SQLite；退出不会丢失。它使用独立的演练任务表，不与 Worker API 的调度任务混用。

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

## 项目集空间：总调度 / 管理会话 / 工作会话

运行 `npm run desktop`，打开「项目集空间」。创建时只填项目集名称并选择一个实际存在的本机根目录。角色是会话级的：`dispatcher`（项目总调度，每个项目集仅保留一个）、`master`（Agent 管理会话）与 `worker`（工作会话），Agent 只是分组标签；每个 Agent 默认采用「1 个管理会话 + 至少 1 个工作会话」的会话级 M/W 架构。可以先整理 WBS/WP，再关联多个项目目录，或在一级菜单「Agent 团队」中邀请/登记总调度、管理会话和 Worker；拓扑页顶部固定展示项目总调度，下面按 Agent 分组展示各自的管理会话与工作会话。拓扑里的「编辑会话」可改名或调整 Agent 分组，不更换会话 ID、凭据、角色或已有任务归属；未给某个 Agent 登记管理会话时，拓扑会明确提示。已有项目集在首页点「绑定根目录」，不会把第一个关联仓库自动设为根，也不会改动原任务及历史；此版本绑定后不能在 UI 中改绑。派发时选总调度或管理会话作为该 WP 的派发与验收负责人，可派给本 Agent、其他 Agent 的会话或自己；API 派发还可用 `manager` 指定另一位总调度/管理会话承接验收权。任何角色的 WP 当前执行者都可以发起交接，交接只切换执行归属，不自动改 WP 验收负责人。

- **项目集规则**：打开「查看 / 编辑 AGENTS.md」直接读取根目录里的 UTF-8 Markdown 源文；保存写回同一路径。没有文件时可显式创建。外部修改后会拒绝覆盖并保留草稿；不读取符号链接或超过 256 KiB 的文件。
- **Agent 上下文**：Master 拆解指令、任务/交接卡及本机 `/mw/me` 提供根目录与规则路径，Agent 在本机读取，不自动附带规则正文或其他关联目录。复制后请核对哪些信息允许转发。项目集目录不是自动执行 cwd 或写入授权，实际执行仍选择任务仓库/工作树。旧「接入演练」不受影响。

- **拆解**：点「准备本轮拆解」填写本轮需求与目标，再复制拆解指令交给独立总调度或管理会话；这段需求不写入项目集基本信息，再把返回的 JSON 导入；也可手工新建。例如 `{"wbs":[{"title":"调度界面","wp":[{"title":"进度收件箱","scope":"只汇总 WP 进展","criteria":"能打开对应 WP"}]}]}`。
- **交接**：总调度、管理会话或工作会话只要当前是 WP 执行者，都可交给项目集内另一会话并填写接续说明。目标接受后同一 WP 切换归属，退回仍由原人负责；交接只改执行归属，不自动修改 WP 负责人。人工登记不等于外部进程已暂停或已接手。
- **对话**：拓扑的「与我对话」可打开操作者与指定会话的专属线程；Worker 的「与本 Agent 管理者对话」可选择本组管理会话，打开对应的双向线程，不依赖 WP 的阶段。所有会话窗口（线程消息、「与我对话」弹窗、Agent 会话详情）打开或切换会话时默认定位到最新一条消息；「加载更早消息」保持当前阅读位置不跳动；向上翻阅历史时后台轮询/立即同步不会强行拉到底部。无接入时可复制转发或人工登记；界面保存不代表已读。
- **上报**：进入已分配给 Worker 的 WP，点「向管理会话上报」，选择同 Agent 的管理会话或该 WP 负责人（总调度 / 管理会话），再填进展、阻塞或里程碑及本轮说明。上报进入 WP 的「阶段进度」、对应负责会话的收件箱及双方线程。交接完成后，原 Worker 的既有记录保留，但不能继续以原归属上报。这里只保存阶段报告，不自动推进验收或启动 Agent。

### 会话通信接口（本机开发接入）

桌面与后台须使用**同一绝对路径**的 `AGENTHUB_HOME`。先在桌面登记会话，通过「复制会话 ID」拿到非秘密 ID；在后台开发凭据文件中为每个 ID 添加独立随机凭据，再运行 `npm start`。遵循上方 `credentials.json` 的文件权限和本机限制：现有 `operator`、`workers` 字段保留（没有旧 Worker 时 `workers` 可为空对象），新增 `mwSessions` 为「会话 UUID → 独立 token」映射。每个 token 至少 32 字符，值必须不同。令牌不写进任务、聊天、仓库或命令参数。变更开发凭据后重启后台生效。

| 接口 | 用途 |
| --- | --- |
| `GET /mw/me` | 读取令牌对应会话、项目集 `project.root` / `project.agentsPath`、可通讯对象、手上的 WP 与版本。旧项目集未绑定时两个路径为 `null`。 |
| `GET /mw/inbox?after=0` | 读取发给自己的消息，按 `seq` 升序、每页最多 50 条。客户端处理后保存最大 `seq` 作为下次游标；不是已读回执。 |
| `POST /mw/messages` | 使用 `{to,body}` 发给对方，`to:null` 表示本机操作者。Worker 向 Master 上报时附 `wp, phase, revision`，其中 `phase` 为「进展」「阻塞」「里程碑」之一。发送身份从会话凭据确定，不能由请求指定。 |

这组协议不唤醒 Codex、豆包或 WorkBuddy，也不转发到厂商窗口；需要适配器或主动领取的 Agent 客户端轮询并回写。已打开的桌面对话约每两秒检查新消息。测试使用独立数据库和模拟会话，覆盖桌面 → 会话 → 桌面、进度隔离、跨空间限制与重启保留。没有运行第三方客户端或改动现有会话。

### 复用 Markdown 编辑器

`AGENTS.md` 已接入 `<markdown-editor>`。打开文件默认选中「只读预览」，点击「可视化」编辑常用 Markdown（标题、粗斜体、列表、引用、代码、表格及单元格内 `<br>` 换行），支持表格对齐与单元格内格式；模式切换顺序为「只读预览 / 可视化 / Markdown 源码」。包含任务清单、引用式链接、图片、HTML/注释（`<br>` 除外）或文档头等不支持可视化往返的结构时，点击可视化会留在源码模式，不篡改原文。预览不执行原始 HTML、不打开链接或加载图片。

- 组件入口：`desktop/components/markdown-editor.mjs`；样式：`desktop/components/markdown-editor.css`。桌面页面引入 `desktop/generated/markdown-editor.js` 和组件样式，使用 `<markdown-editor editor-label="文档标题"></markdown-editor>`。
- 接口：通过 `element.value` 传入并获取 Markdown 字符串，监听冒泡 `input` 更新业务状态；`element.readOnly` 控制编辑锁。组件不依赖 AgentHub IPC、文件名、文件路径或保存接口；业务页面负责文件读写、冲突处理与退出确认。
- `npm run desktop` 和 `npm run test:desktop` 会先打包组件与桌面前端；生成物不入库。可单独运行 `npm run build:editor` 或 `npm run build:app`。未经修改不会重写原始 Markdown；实际可视化编辑后，部分 Markdown 的标记写法可能由序列化器规范化。

## 需求驱动与本机项目索引

顶部栏右侧可切换界面主题（浅色 / 深色 / 系统，默认浅色并记住本机选择）、切换或新建项目集；顶部栏右侧的 ▴ 按钮可将顶栏收起为约 30px 细条（隐藏模块导航、主题与项目集切换，仅保留 AgentHub 标识、「顶栏已收起」提示与右侧 ▾ 展开按钮），收起状态保存在 `mw.headerCollapsed` 并在首帧前恢复，刷新后保持；当前项目集名称显示在左侧栏顶部。左侧菜单栏可点击项目集名称右侧的收起按钮收窄为图标栏，再次点击顶部箭头展开；收起状态保存在本机 `mw.sidebarCollapsed`，刷新或重启后保持，收起时仍可点击图标切换页面并保留「消息」未读角标。左侧导航提供「需求与交付」「Agent 团队」「Agent 会话」「消息」「任务看板」「WBS / WP」「规则索引」「Agents 列表」；「Agent 团队」与「Agent 会话」为并列独立一级菜单（直接点击进入各自页面，不再套「Agent 协作」外壳与页内横向标签）；「消息」是持久化消息列表，集中收纳 Agent 会话同步摘要（如“已同步 X 个会话，跳过 Y 个未变化文件…”）、CLI 桥接启动/停止/失败和会话通信失败提醒，支持全部/未读/同步/桥接/会话筛选、一键标为已读与清空，30 分钟内相同摘要自动合并避免刷屏，左侧菜单项右侧以红色未读角标显示未读条数；「Agents 列表」为普通一级菜单，不设侧栏子菜单，页面内列出根目录及各已索引项目的 `AGENTS.md`；未创建、空文件或不可读取的 `AGENTS.md` 在页面行按钮上以暖色虚线和状态文字区分；页面顶部汇总扫描项目数、非空与空的数量并与标题、操作和刷新按钮放在同一行，滚动时该行保持固定，仅项目列表滚动；根目录与项目使用同一行样式，并带斑马线交替底色与悬停/聚焦行高亮。点击文件后在右侧主内容区查看和编辑，不打开弹窗。文件栏和工具栏固定，仅正文滚动；有未保存更改时，离开前须保存或明确放弃。项目集目录内按相对路径组织，其他目录归入「外部项目」。
ain

左侧导航同时提供「规则索引」：自动扫描项目集根目录的 `index.md` 及 `index/` 下的 Markdown 文档（支持浅层子目录，跳过隐藏项、符号链接、非 Markdown 与常见依赖/构建目录），列表行与 Agents 列表共用同一索引页组件（路径、打开按钮、Markdown/状态标签依次排列），空文件与不可读取使用暖色虚线按钮和状态标签；点击后在右侧同一编辑器查看和保存；保存同样执行 256 KiB 上限、符号链接拒绝和外部修改冲突保护。

一级菜单（含「Agent 团队」「Agent 会话」「消息」「规则索引」「Agents 列表」）带内联 SVG 图标，支持拖动左侧手柄排序，也可聚焦手柄后按 ↑/↓ 调整；顺序保存在本机 `mw.menuOrder` 并在重启后保持，后续新增菜单自动追加到末尾。侧栏收起为图标栏时隐藏拖动手柄与文字，仅展示图标与未读角标，菜单顺序与当前页面保持不变。旧版菜单顺序中保存的合并键 `agent`（「Agent 协作」）会自动在原位置展开为相邻的 `team`（Agent 团队）与 `agentSessions`（Agent 会话），旧 `conversations` 键归入 `team`。

- Agents 列表支持更换索引路径和移出索引，不移动或删除磁盘文件；不再提供单独的手动选择项目入口，项目由自动扫描或「扫描根目录 / 扫描此索引目录」收录。打开软件、切换或新建项目集时会自动浅层扫描根目录并收录 Git 项目（根目录自身不重复收录；手动移出的目录不会被自动加回）；手动「扫描根目录 / 扫描此索引目录」发现的候选经勾选确认后入库。扫描两层，识别 `.git` 目录和 worktree 的 `.git` 文件，跳过隐藏项、符号链接、常见依赖及构建目录，不全盘扫描。
- 需求与交付：发布需求 → 指定总调度或管理会话 → 提交拆解 JSON → Hub 确认后才创建 WBS / WP → 跨 Agent 派发。可人工回填，也可由接入会话提交。任务看板按任务状态分列，并可按会话筛选执行、待接手和管理归属。外部 Agent 回传后，可点「刷新」查看最新状态。
- 新接入使用「Agent 团队」一级菜单中的两类邀请：①「邀请总调度」固定创建一个 `dispatcher` 会话；②「邀请 Agent 自注册」配置所属 Agent、1 个管理会话名称和每行一个工作会话名称，生成 Agent 接入包邀请。邀请 15 分钟内一次性使用；生成后桌面端会弹窗展示并自动复制一段可直接发给 Codex 的完整接入指令（内含一次性邀请码与 `/mw/register` 注册步骤），可再次点「复制接入指令并关闭」，请只交给对应本机会话，不贴到需求、任务卡或日志。`POST /mw/register` 收到 Agent 接入包邀请时一次创建全部会话并返回 `{agent, sessions:[{id,kind,name,token}]}`，每个会话保持独立 token，不共享权限；旧版单会话邀请仍兼容并返回 `{id,token}`。注册签发的新会话凭据单独保存；「断开 Agent 接入」按会话撤销自注册凭据，保留会话与历史。原静态测试凭据仍兼容，应通过开发配置移除。
- 需要启动 loopback 后台（`npm start`），与桌面使用相同 `AGENTHUB_HOME`。开发 `credentials.json` 仍需独立的 `operator` 与 `workers` 字段，自注册不需预填 `mwSessions`。目前接口不会自动启动或唤醒第三方客户端；实际 Agent 需自行调用或由明确接入的适配器调用。

| 本机接口 | 行为 |
| --- | --- |
| `POST /mw/register` | 用一次性邀请作 Bearer；总调度或 Agent 接入包邀请可直接传 `{}`，一次返回 `{agent,sessions:[{id,kind,name,token}]}`；旧版单会话邀请传 `{name}`，返回 `{id,token}`。角色与项目集以邀请为准。 |
| `GET /mw/me` | 用注册后会话凭据，读取分给自己的拆解需求、确认后可派发的 `availableWp`、现有 WP 与候选接手会话。 |
| `POST /mw/plan` | 受委派的总调度或管理会话提交 `{requirement,revision,text}`，其中 text 是 WBS / WP JSON 字符串；Hub 审核前不生效。 |
| `POST /mw/assign` | 原拆解总调度或管理会话对已确认方案中的待派发 WP 提交 `{wp,revision,target,manager?}`；`manager` 必须是本项目集的总调度或管理会话，默认调用者。 |
| `POST /mw/work` | 当前执行会话（任意角色）以 `{wp,revision,action,target?,note?}` 提交交接（offer、accept、return）或交付（submit）。不代跑任务。 |

## 会话中心（桌面本机）

「消息」页顶部的「项目集讨论」按钮、需求卡片的「打开需求会话」和 WP 的「打开 WP 会话」会在弹窗中打开对应的持久化线程（保留消息记录、@ 提及、参与会话管理与默认贴底滚动），不再占用「Agent 团队」或「Agent 会话」页面。每个上下文使用同一条持久化线程。新线程和尚未手动管理成员的旧线程会自动补齐默认参与会话：项目集讨论纳入项目总调度与各管理会话；需求线程纳入总调度、拆解负责人与各管理会话；WP 线程纳入总调度、验收 manager、当前 owner/接手会话与各管理会话。点击「管理参与会话」手动保存后不再自动改动，移出后停止访问和收取。

操作员发送时，输入框上方显示「发送后通知：…」：不 @ 任何人时按上下文默认投递——项目集讨论默认通知项目总调度（没有总调度时回退所有管理会话），需求讨论默认通知总调度与拆解负责人，WP 讨论默认通知总调度、验收 manager、当前 owner 与待接手会话；输入 `@` 或点「@ 提及会话」选择具体会话时，覆盖默认通知，只向被选会话各写入一条收件箱记录。默认对象已被移出线程成员时不再投递；没有任何默认收件人时拒绝静默发送并提示先用 @ 指定。以会话 ID 投递，发送时的显示名保留。只写入本机库时显示「待收件确认」；接入客户端主动轮询 `/mw/inbox?after=<游标>` 并确认后显示「Agent 已确认收到」，不代表人类已读或 Agent 已执行。不自动唤醒厂商进程；未连接场景可以复制手动转发。「Agent 团队」一级菜单的「复制收件指令」可生成可直接粘贴给当前 Agent 会话的收件箱轮询、确认与线程回写指令；Agent 通过接口回复时 `mentions=[]` 只写入线程，不自动广播。

| 接口 | 已绑定会话的用途 |
| --- | --- |
| `GET /mw/threads` | 只列出该会话获准参与的线程。 |
| `GET /mw/threads/:id?before=<seq>` | 读取线程、参与会话和最近 50 条消息；向前分页可附游标。 |
| `POST /mw/threads/:id` | `{request,body,mentions[]}`；由凭据确定发件方，mentions 为目标会话 ID，重试沿用原 request ID。 |
| `GET /mw/inbox?after=<seq>` | 对话提及会附 `thread_id`、`post_id`；同属旧收件箱的单调游标。 |
| `POST /mw/inbox/ack` | `{seq}` 确认自己的这条提及已收到；重复确认不重写时间。 |

当前只有本机数据库与 loopback API；不含账户同步、手机端、远端推送或自动重试策略。


## 桌面安装包构建（macOS / Windows）

仓库已内置 `electron-builder` 配置（`package.json` 顶层 `build` 字段）、应用图标 `build/icon.png` 和 GitHub Actions workflow（`.github/workflows/desktop-release.yml`）。

### GitHub 云端自动打包（推荐）

- **手动触发**：仓库 GitHub 页面 → `Actions` → 左侧「桌面安装包构建」→ `Run workflow`（选择 `main`）。这样不会每次 push 都消耗私有库 macOS 10 倍计费分钟。
- **打 tag 自动打包并发布 Release**：本地打 `v*` 标签并推送（如 `git tag v0.1.1 && git push origin v0.1.1`），流水线会自动并行执行：
  - `macos-latest`：先跑全量 `npm test` 单测门禁和 `npm run build`，再构建 **Apple Silicon（arm64）+ Intel（x64）** 的 `.dmg` 与 `.zip`（产物名 `AgentHub-0.1.1-mac-arm64.dmg`、`AgentHub-0.1.1-mac-x64.dmg` 等）；
  - `windows-latest`：先跑跨平台打包配置单测门禁（仓库部分旧领域单测依赖 POSIX 路径与文件锁行为，暂不在 Windows 门禁执行），再构建 **Windows x64** 的 NSIS 安装包 `.exe`（产物名 `AgentHub-Setup-0.1.1-win-x64.exe`，向导式安装、可自定义安装目录、自动建桌面快捷方式）。
- **产物获取**：手动触发时在对应 workflow 运行页底部 `Artifacts` 下载（保留 30 天）；打 `v*` tag 触发时，全平台构建成功后会自动创建同名 GitHub Release 并把所有 `.dmg` / `.zip` / `.exe` 上传为 Release 附件。
- **未签名说明**：当前默认产出未签名测试包（`CSC_IDENTITY_AUTO_DISCOVERY=false`、`notarize: false`）。Mac 首次打开请右键应用选「打开」或在「系统设置 → 隐私与安全性」点「仍要打开」；Windows 若弹 SmartScreen 蓝色提示点「仍要运行」即可。后续要正式免提示分发，可在仓库 Settings → Secrets and variables → Actions 配入 Apple Developer ID 证书（`CSC_LINK`/`CSC_KEY_PASSWORD` 与公证参数）并调整 workflow 签名步骤。
- **数据目录**：安装包运行后数据默认仍写入用户目录 `~/.agenthub`（Windows 为 `C:\Users\<用户>\.agenthub`），不会写入只读的 `.app` / 安装目录，也不会打包源码仓库数据。

### 本地手动打包

```bash
npm ci
npm run dist:mac   # 本机架构 Mac 包：dist/AgentHub-<版本>-mac-<架构>.dmg 与 .zip
# Windows 安装包请在 Windows 环境执行：
npm run dist:win   # 生成 dist/AgentHub-Setup-<版本>-win-x64.exe
```

本地 Mac 若已在钥匙串或环境里有签名证书但不希望签名，可加 `CSC_IDENTITY_AUTO_DISCOVERY=false npm run dist:mac`。`dist/` 与 `out/` 已加入 `.gitignore`，构建产物不入库；打包脚本内部会先执行 `npm run build` 生成 `desktop/generated/`，确保 `app.asar` 内包含完整前端产物。

## 本机智能体自动查找与接入（默认开启）

桌面端启动与新建项目集时，会自动探测本机已安装的智能体运行时（只检查可执行文件与应用包是否存在，不启动、不唤醒第三方客户端，也不读取 `~/.codex/sessions` 等历史会话库）。支持 CLI 桥接的运行时（当前为 **Codex** 与 **豆包**）会在当前项目集自动按标准接入包登记 `Codex`（`Codex 管理会话`、`Codex 工作会话`）和 `豆包`（`豆包 管理会话`、`豆包 工作会话`）分组，并预绑定 `auto` 独立新会话——首次收到消息时才由 CLI 新建专属会话，不会抢占 Codex 桌面已打开线程的写锁。

- **不自动启动桥接**：自动接入只完成「登记会话 + 预绑定 `auto`」，仍需点击「启动桥接」后才开始收发。
- **幂等且不打扰手动调整**：已有同名 Agent 分组时跳过；不覆盖已有或手动修改的绑定；被用户改名/删除过的适配器不会在下次重启时自动复活（可在「Agent 团队」→「本机智能体自动接入」卡片点「立即扫描并接入」手动补入）。工作目录取项目集 `root`（须存在且非根目录），否则回退用户主目录。
- **其它本机运行时展示状态**：Claude Code、CodeBuddy、WorkBuddy 桌面应用、仅桌面版豆包 App 等会在卡片「本机检测到」列表展示，标注「暂不支持桥接自动接入」，不创建空壳会话。候选可执行文件查找目录已覆盖 nvm 多版本 `bin`、`~/.local/bin`、Homebrew 与 `AGENTHUB_EXTRA_BIN_DIRS`，Dock 启动 `PATH` 精简也能找到豆包 CLI。
- **开关与环境变量**：卡片复选框可开关「启动/新建项目集自动接入」（默认开启）；环境变量 `AGENTHUB_LOCAL_AGENT_AUTO=0` 强制关闭、`1` 强制开启（优先级高于界面开关，烟测默认置 `0` 隔离旧场景）。

## 企业微信群会话消息通道（可选）

Agent Hub 可把一条发往企微内部群的消息绑定到已收录的 Codex 会话。群内用户回复时 `@智能机器人 #消息编号 回复内容`，应用按编号、群 ID 和用户 ID 归档，并在该 Codex 会话空闲时作为新一轮消息投递；在写入会话前繁忙时先排队；投递过程中若发生不确定失败则标记待核对，不自动重发，同一会话串行、不同会话独立。原统筹会话发消息后立即返回，不等待回复，也不替它解释“同意”或执行审批。可查询收件箱及投递状态。普通群消息不 @ 机器人不会进入回调。

启动前在企业微信创建 API 模式的**长连接智能机器人**并加入目标群；现有“消息推送”Webhook 只能发送、不能接收。环境变量：`AGENTHUB_WECOM_WEBHOOK`（建议轮换此前暴露的旧 key）、`AGENTHUB_WECOM_BOT_ID`、`AGENTHUB_WECOM_BOT_SECRET`、`AGENTHUB_WECOM_CHAT_ID`、`AGENTHUB_WECOM_USER_ID`。所有值只放在本机安全的运行环境中，不写入仓库。桌面端开启后才维持长连接，本机离线时收不到企微回复。

若要让桌面应用外的 Codex 会话调用，可另设 `AGENTHUB_WECOM_LOCAL_TOKEN`（32–256 位字母、数字、下划线或连字符）启用仅监听 `127.0.0.1:43821` 的本机入口，可用 `AGENTHUB_WECOM_LOCAL_PORT` 改端口。带 `Authorization: Bearer <本机令牌>` 调用：`POST /wecom/send`，JSON `{ "sessionId": "codex:<真实会话ID>", "body": "消息内容" }`；`GET /wecom/inbox?sessionId=codex:<真实会话ID>&after=0` 读取该会话回复与投递状态；`GET /wecom/messages/<12位编号>` 查看外发消息。令牌不要放入群消息、URL 或仓库。本机入口尚无每会话独立凭据，持有令牌的本机进程可查看所有已收录会话的企微收件箱，应只提供给可信本机进程。

## 本机 CLI 桥接（Agent 消息自动回写）

在「Agent 团队」一级菜单中默认绑定全部会话：桥接栏提供「默认绑定全部会话」按钮，且「启动时默认绑定全部」默认勾选，点击「启动桥接」时会先自动补齐未绑定会话再启动，不再因未绑定而报错。默认匹配规则：豆包名称的会话默认走豆包 CLI、其余默认走 Codex（也可统一指定）。Codex 新绑定默认勾选「优先新建独立线程」（可改为「优先匹配本机旧会话」），避免绑定到 Codex 桌面正打开并占用写锁的会话；豆包优先按名称、工作目录和最近更新时间一对一分配本机已有旧会话（通过只读 `doubao --list --limit 100 --json` 获取，互不重复），不足时标记为 `auto`。`auto` 在首次收到消息时自动新建专属会话并把真实 ID 写回绑定，后续消息自动续接。已手动绑定过的会话默认保留，也可在弹窗里选择「覆盖并重新匹配全部会话」。

每个会话卡片仍可单独「绑定 CLI」或「编辑绑定」：CLI 会话 ID 输入框支持下拉选择本机旧会话或填 `auto` 自动新建，并选择一个实际存在的本机工作目录（不能是文件系统根目录）。绑定信息保存在本机 SQLite（`mw_cli_binding`），不写入仓库或日志；可随时编辑或解除绑定。

- 点击团队页顶部的「启动桥接」后才会运行。桥接引擎运行在桌面端 Electron 主进程内，直接复用同一个本机 Hub 与 SQLite，不另起常驻服务、不新增 token，也不会自动启动或自动唤醒豆包、Codex、WorkBuddy 等客户端。
- 桥接每约 500ms 轮询本机数据库，并在桌面端通过界面发送线程或点对点消息后立即唤醒。**只处理启动之后的新消息**，启动前的历史消息不会自动补跑；上次异常退出残留的 `running` 回执会标为失败，等待手动重试。同一会话串行执行，不同会话并发执行。
- 被绑定会话收到的线程消息在 CLI 返回后以该会话自己的身份写回原线程，并确认原投递已收到；点对点消息以该会话身份回复给发件人（操作者发起的直接消息回复给操作者），已有同内容回复时不会重复写入。回写正文上限 3000 字符，超长截断并标注。
- 失败不会自动重跑：对应会话卡片显示失败原因和「重试」按钮，由用户手动重试；停止桥接或退出应用会中止正在执行的 CLI 并把该消息标为失败。解除绑定会清理该会话的绑定和桥接回执，正在执行的任务不会回写。
- 默认调用 Codex `app-server`（JSON-RPC over stdio）或 `doubao -C <工作目录> --resume <会话> --permission-mode ask_risky -p - --output-format json`。Codex 通过常驻 `codex app-server -c thread_unload_delay_secs=0` 子进程执行 `thread/start`（或 `thread/resume`）→ `thread/name/set`（新线程命名为 `AH · <会话名>`）→ `turn/start` → 订阅 `item/completed` / `turn/completed` 取最终答复 → 每轮结束 `thread/unsubscribe` 释放写锁（这样用户可在 Codex 桌面直接打开该线程查看/对话；`AH ·` 线程会进入 Codex 桌面侧边栏目录）。手动绑定旧 Codex 会话时，若该会话正被 Codex 桌面打开（报 `already has an active writer`），**仅切走标签页不会释放写锁**，回执会提示在 Codex 桌面关闭该标签页并稍候几秒再点「重试」，或点失败提示旁的「改绑 auto 新线程重试」按钮一键处理：按钮直接调用 `bindCli` upsert 把绑定改为 `auto` 并调用 `bridgeRetry` 重排失败消息（保留失败回执，不解除绑定），自动新建独立线程收发并回填真实线程 ID。请勿用「解绑」替代改绑——解绑会删除该会话全部桥接回执，早于启动游标的失败消息将失去重排依据而静默漏发。设置 `AGENTHUB_CODEX_TRANSPORT=exec` 可临时回退旧版无头 `codex exec` 方式（注意：exec 会话不进桌面侧边栏，且同样受单写者锁限制）。可用 `AGENTHUB_CODEX_CLI`、`AGENTHUB_DOUBAO_CLI` 覆盖可执行文件绝对路径；不经过 shell，超时（默认 10 分钟，可用 `AGENTHUB_BRIDGE_TIMEOUT_MS` 调整）会请求 `turn/interrupt` 并释放写锁。豆包与旧版 exec 失败会附带 stderr 摘要。Codex app-server 子进程由 `src/codex-turn-bus.mjs` 统一管理：桥接与「Agent 会话」Codex 直聊（含 `@` 交接新建会话）共享同一个常驻 app-server，停止桥接或直聊结束后，仅在无桥接运行且无在途轮次时才关闭子进程，退出应用时统一关闭。
- 桥接执行结果取决于本机 CLI 的安装、登录、权限模式与版本；真实模型回合若因权限提示或网络失败，会保留失败回执，不会声称对方已执行。自动化测试只使用临时假 CLI 脚本，不调用真实 Codex/豆包 CLI。

## Agent 会话（多来源 agent_type 与直接通信）

「Agent 会话」一级菜单提供 Hub 内的 Agent 会话列表与对话详情，每个会话在 Hub 中都带有 `agent_type` 字段（`codex`、`doubao`、`workbuddy` 等，老库自动按原 `provider` 迁移补齐）：

- **未读回复角标与已读游标**：以 `mw_agent_session.last_read_seq` 记录已读游标（跨重启持久化），统计 `seq` 大于游标的助手回复数。首次收录的历史会话默认标已读（仅最近 10 分钟内活跃且末条为助手回复的新会话保留末条未读）；左侧一级菜单「Agent 会话」右侧显示红色未读总数角标，会话行底部右侧显示该会话未读数胶囊且标题加粗。打开会话或页面可见时查看详情会自动清零该会话未读；左侧列表小标题栏右侧提供「只看未读」筛选和「全部已读」按钮（放在列表标题栏而非顶部单行工具栏，避免挤压吸顶单行布局）。
- 左侧会话列表固定头部提供二级 agent 类型筛选标签：`全部`、`Codex`、`豆包`、`WorkBuddy`（数据中出现其他 `agent_type` 时自动追加对应标签，类型标签栏保留背景框、超宽自动折行）；下方同行放置常驻搜索框与「只看置顶」，上方放置「会话 N / 消息 N」统计胶囊。「自动更新」下拉保留在顶部工具栏右侧。`全部` 混合展示所有类型会话，**置顶会话优先展示，其余按最近更新排序**；每行会话标题前与详情大标题前都显示对应配色的彩色胶囊（Codex 蓝、豆包橙、WorkBuddy 紫，其他类型绿），胶囊在会话名称左侧。
- **会话置顶（Codex 同步 + 本地手动）**：每行右侧与详情头部都有 📌 置顶按钮。Codex 会话同步时只读读取 `state_*.sqlite` 中 `threads.is_pinned` 自动设置置顶（即使会话文件未变化也会更新置顶状态）；豆包 CLI `--list` 不提供置顶字段，因此所有类型（含 Codex、豆包、WorkBuddy）都可以手动点击置顶/取消。手动操作后标记为本地手动状态（`pin_manual=1`），后续同步不会覆盖你的手动选择；若手动取消的会话在 Codex 里仍是置顶，悬停提示会说明，后端也支持 `followSource` 恢复跟随 Codex。豆包/豆包外部列表重复 upsert 不会清除本地置顶。
- Codex 本地文件同步**默认关闭**，显式点击「启用 Codex 同步」后才会读取本机 Codex 会话文件，并同时通过只读 `doubao --list --limit 100 --json` 收录本机豆包会话列表（豆包不可用时仅记录提醒，不影响 Codex 同步结果）。可随时「关闭同步」或输入「清空」删除已同步数据。
- 豆包会话首次打开（本地消息为空）时通过只读 `doubao --export <session_id>` 读取 `[{query,response}]` 历史并缓存到本机数据库；此后打开详情、切标签回来与点「刷新」都只读本机缓存，不再自动起进程导出（后台元数据同步刷新 `synced_at` 也不会触发重导）。需要最新豆包对话时点击详情头部「刷新历史」按钮显式重导；导出失败但已有缓存时展示缓存并提示。并发首次打开同一豆包会话共用同一个单飞导出任务，避免重复拉起多个 `--export` 进程。
- **本地表搜索与筛选**：类型标签下方常驻搜索框（`input.mw-agent-session-search`）支持按标题、工作目录、会话 ID 和本地消息正文搜索（SQLite 参数化 `LIKE` 并转义 `\ % _`，正文命中显示「匹配内容」摘要片段），联动二级类型标签与「只看置顶」复选框；搜索支持中文输入法组合输入与 250ms 防抖，重绘列表不丢输入框焦点。
- **详情头部吸顶单行小字**：会话详情窗口顶部为固定吸顶的单行紧凑头部——左侧最前为类型胶囊（Codex / 豆包等），其后为更新时间小胶囊（不再显示消息数，消息数统一在左侧会话列表行的 `N 条 · 时间` 中展示），中间为 13px 会话名（超长自动省略号，悬停可见完整标题、工作目录与精确更新时间），右侧为置顶与豆包「刷新历史」小按钮；长标题下三栏不重叠，窄屏自动收起时间胶囊。
- **本地会话表为准 + 持续后台更新**：进入「Agent 会话」页、切回该标签、搜索和点「刷新」都只查询本机 SQLite 会话表（`mw_agent_session` / `mw_agent_message`），不会重复拉起 `--list` 外部进程；页面每 4 秒只做一次本地查询，数据签名有变化才重绘并保留列表/详情滚动位置。同时 Electron 主进程里的 `src/agent-session-syncer.mjs` 按周期增量更新本地表：在 Codex 同步已开启时增量解析变化的 Codex rollout 文件与置顶状态，并运行只读 `doubao --list` 更新豆包元数据，**不自动 `--export` 历史**，也不往「消息」列表刷成功摘要（最近同步时间与本地会话表条数合并到页头「同步」统计的悬停提示中，不再单独占一行；仅在 Codex 会话目录不存在时显示提醒行）。顶部为固定在页面顶部的小字单行工具栏（高约 38px）：左侧显示「同步 已开启/未开启」状态胶囊与「立即同步 / 关闭同步 / 清空数据 / 刷新」操作按钮，右侧放「自动更新」下拉（完整显示选中频率）；「会话 / 消息」统计、类型筛选标签栏、搜索框与「只看置顶」全部移入左侧会话列表的吸顶头部（`.mw-agent-session-list-header`），滚动会话列表时筛选区保持固定。未开启同步的引导态也保持同样两栏骨架：左侧显示列表筛选头部与提示，右侧展示「启用 Codex 同步」引导卡片。工具条右侧「自动更新」下拉可选「每 1 分钟」（默认）/「每 5 分钟」/「已暂停」，保存到 `mw_setting` 持久化；Electron 侧可用环境变量 `AGENTHUB_AGENT_SYNC_INTERVAL_MS` 覆盖排程间隔（便于联调）。
- 同步结果不再弹出顶部瞬时横幅，而是写入左侧「消息」列表（含 `已同步 X 个会话，跳过 Y 个未变化文件，Z 个文件超过大小上限，仅处理最近 H / T 个文件` 等摘要），点击「消息」即可回看历史摘要。

### 在会话详情直接通信

- 详情底部固定「与该会话通信」输入框（支持 `Ctrl/⌘ + Enter` 发送）：对 `codex` 会话默认通过共享 `codex app-server`（`src/codex-turn-bus.mjs` + `src/codex-bridge-runner.mjs`）`thread/resume` + `turn/start` 真实续接对应本机线程（不再 spawn `codex exec resume` 长尾进程占锁，每轮结束 `thread/unsubscribe` 释放写锁；设置 `AGENTHUB_CODEX_TRANSPORT=exec` 可回退旧 `exec` 路径）；对 `doubao` 会话默认通过 `doubaoBus`（`src/doubao-acp-bus.mjs`）共享一个常驻 `doubao acp serve`（ACP v1 over stdio）子进程续接：新会话走 `session/new`，已有会话经 `session/list` 把外部 `conversationId` 映射为 ACP `sessionId` 后 `session/load` 加载（同进程内只加载一次，后续轮次直接 `session/prompt`；忽略 load 阶段的历史重放 `session/update`，只消费活跃轮次的增量事件）。若会话不在本机 ACP 索引（云端/跨设备会话，`session/load` 返回 404），会自动改用 CLI `--resume` 续接并在执行过程记录中标注、后续轮次缓存探测结果不再重复尝试；设置 `AGENTHUB_DOUBAO_TRANSPORT=cli`（或 `exec`）可临时回退旧 `runCliTurn` 每轮 spawn `doubao -p --resume` 的方式（注意：Agent 团队「本机 CLI 桥接」的豆包通道仍使用 `-p`）。原样传入输入文本，并优先在原会话 `cwd` 工作目录执行。
- **Codex 桥接与直聊同线程互斥**：总线按真实 Codex 线程 ID（非 `auto`）做跨通道串行锁。同一线程正被直聊执行时，桥接在领取（`bridgeClaim`）前暂缓消费，不标 `running`、不生成失败回执，待直聊结束释放锁后自动唤醒续投；同一线程正被桥接执行时，直聊在写入消息前立即报 409 提示「正由 CLI 桥接执行任务」，不写入消息、不并发起轮次。
- **Codex 直聊实时过程与 `turn/interrupt` 打断**：app-server 的 `commandExecution`、`agentMessage` / `item/agentMessage/delta`、`reasoning`、`fileChange` 通知经 `src/codex-app-server-events.mjs` 转换为实时进度事件落库；点击「打断」立即发送 JSON-RPC `turn/interrupt` 并释放写锁、保留已产生的部分输出，打断后可立即再次发送。
- **豆包直聊实时过程与 `session/cancel` 打断**：ACP 的 `agent_message_chunk`、`agent_thought_chunk`、`tool_call` / `tool_call_update` 实时映射到 Hub 进度卡（思考单独成步、不混入回复正文）；点击「打断」立即发送 `session/cancel` 通知并取消挂起的权限请求，保留已产生的部分输出且无需重启进程即可继续下一轮（若 5 秒内服务端未结束轮次才关闭并重启 ACP 子进程；整体或空闲超时也会重启进程防止后台继续跑无人接收的任务）。权限请求 `session/request_permission` 由 Hub 自动选择 `allow_once` 等允许项立即应答，不弹窗挂起；`--permission-mode` 与 `session/set_mode`（在 `availableModes` 中）按 Hub 的 `doubaoPermissionMode`（默认 `always_allow` → `bypass_permissions`）自动对齐。豆包进程异常退出或崩溃后自动在下轮重拉并重新 `session/load`；未登录（`-32000`）返回明确登录提示，会话忙（`-32901`）返回 409 不盲目重跑。
- 发送期间显示待处理气泡和状态提示，并锁定同一会话的并发发送（重复点击返回“上一条消息还在处理中”）；收到真实 CLI 回复后把用户提问与助手回答追加到 `mw_agent_message` 并滚到最新一条。CLI 失败时保留输入草稿、明确报错，同时把失败原因写入「消息」列表，**不伪造回复或成功状态**。
- Codex 文件后续更新重同步时，本地已追加消息与文件中已落盘的相同内容按 `role + 正文` 去重合并，尚未落盘的本地消息保留不丢。
- `workbuddy` 等暂无公开 CLI 会话续接通道的类型支持展示胶囊、筛选与已同步记录，底部明确提示暂不支持 CLI 直接对话，不伪造通信。
- **CLI 执行过程实时同步与「打断」**：Hub 内发起的每一轮 CLI 回合在开始时即写入用户提问与一条 `kind=progress`（`meta.status=running`）的进度卡片，随后按行解析 Codex 事件或豆包 `stream-json` 事件，节流（默认 200ms）更新当前阶段文本、工具执行步骤与输出摘要到本机会话表；主进程通过 `mw-agent-sessions-changed` 事件主动推送前端，前端只读本地表刷新（不触发 `--list`/`--export`），实时重绘会保留输入框焦点、光标与草稿。运行中输入区右侧出现「打断」按钮，点击立即中止并杀掉该 CLI 进程组；中止、超时或失败时已产生的部分文本会保留在进度卡片上并标记状态（`interrupted`/`failed`），完成后卡片可展开查看历史执行步骤。
- **豆包 CLI 超时治理**：Hub 会话直聊与交接派发改用 `doubao --output-format stream-json`（实时输出事件流，不再等到退出才一次性返回 JSON）与 `--permission-mode always_allow`（默认；避免非交互模式下 `ask_risky` 遇到工具风险确认无人应答而挂起；可用 `AGENTHUB_DOUBAO_PERMISSION_MODE` 覆盖）。默认总超时提高到 30 分钟（`AGENTHUB_CHAT_TIMEOUT_MS`），并新增 5 分钟无输出空闲超时（`AGENTHUB_CHAT_IDLE_TIMEOUT_MS`）自动终止并给出明确原因；「消息」页同步/桥接等其他桥接通道参数保持不变。
- **会话内 `@` 智能体交接与精确回执**：输入区上方「@ 智能体交接」（或在行首/空白后输入 `@`）打开目标选择器，目标包括已有 Codex/豆包会话、新建 Codex/豆包会话（`auto` 新起独立 CLI 会话后回填真实 ID）以及外部 A2A 智能体。派发时可填写交接工作目录（默认留空自动回退；显式填写时必须真实存在）、相关文档路径，并勾选：携带压缩历史与交接文档、需要回执（写回当前会话）、唤醒原会话模型继续处理（默认关闭，只在本会话显示回执卡片，不额外消耗一轮 token）。交接文档完整落盘到 `<AGENTHUB_HOME>/handoffs/<id>.md`（权限 0600，不写入 Git 仓库），发给目标的内联提示词长度受限；无论多少个交接并发乱序完成，回执都固定写回创建时记录的 `from_session`（`external_id='local:receipt-<id>'` 幂等），失败/取消也回写失败/取消回执卡片。目标选择器支持 ↑/↓ 方向键移动高亮、Enter 勾选/取消、Esc /「取消」按钮 / 点击外部关闭（保留已选 chips 与输入草稿），重开弹层自动刷新最新可选会话；运行中的交接卡提供「取消交接」（真正中止本轮执行），失败/取消的交接卡与回执卡提供「重试交接」（沿用原参数重发，保留原回执）。若交接目标正开在 Codex 桌面占用写锁，回执会提示在 Codex 桌面关闭该标签页后点「重试交接」或改派「新建 Codex 会话」，不再混用桥接的解绑/改绑指引；线程输入框的 `@ 提及会话` 同样支持 ↑/↓、Enter 与 Esc/点外部关闭。`workbuddy` 等无直聊通道的会话也可通过 `@ 智能体交接` 把任务派发给 Codex、豆包或 A2A 目标。
- **Codex 本地会话实时监听与数量上限**：Codex 会话枚举上限由 30 提高到 500 个文件（单文件 20 MB 上限不变）；同步开启时主进程内的 `src/codex-session-watcher.mjs` 监听 Codex `sessions` 目录文件变化（350ms 防抖、定向增量同步，不起外部 CLI），配合周期同步保持 Hub 本地会话表持续更新。**同一线程多段 rollout 合并**：Codex 在上下文压缩/跨天续接时会产生 `<线程ID>.jsonl` 与 `<线程ID>_<段ID>.jsonl` 多个分段文件（旧分段不删除），同步按文件名中的线程 ID 归组，按各段起始时间升序合并并按消息 `externalId`（或 `role+at+正文`）去重后整体写回（上限 400 条、超限单段单独跳过），`source_signature` 记录全部有效段签名用于未变跳过；文件监听或定向 `paths` 只传入其中一个分段路径时也会自动扩展同线程全部段一起重算，保证旧段绝不覆盖新段、续接后的最新消息实时可见；豆包桌面/App 内产生的对话仍需用户手动「立即同步」（`--list`）与「刷新历史」（`--export`），CLI 直聊部分由 Hub 实时落库。
- **Orca 风格换肤层（换皮不换骨）**：界面视觉由独立覆盖层 `desktop/styles/orca-skin.css` 统一收敛（最后加载）：浅色为中性锌灰、深色为炭灰细分割线分层，左侧一级菜单改细行导航，会话列表去斑马改当前行细蓝条，Codex/豆包等类型胶囊改为中性细标签，普通助手回复去外框裸排（交接/回执/进度卡保留色条底纹，用户消息保留紧凑气泡）；不改 DOM/JS、默认主题（仍浅色并记住本机选择）、吸顶单行工具栏布局与未读红角标。移除 `index.html` 中该样式表 `<link>` 即可一键恢复原视觉。
- **消息流胶囊与左对齐**：对话流中每一条消息 item 头部统一用胶囊标识身份（助手为对应智能体类型胶囊、用户为「用户」胶囊，交接卡 / 回执卡 / 实时进度分别用「交接」「回执」类型胶囊或类型胶囊 + 文字），身份紧贴气泡左侧固定对齐、状态徽标紧随其后、时间靠右，不再因气泡宽度不同导致名字忽左忽中；胶囊复用 `desktop/mw/components/agent-type-pill.mjs`，浅/深主题色均引用语义变量。
- **会话图片显示与放大**：开启 Codex 同步后，用户在 Codex 中粘贴/上传的图片附件（rollout `input_image`）会作为缩略图画廊显示在消息上方（存于 `meta.images`，不改写正文与去重键）；消息正文里 Markdown `![描述](本地路径或URL)` 引用的 PNG / JPEG / WebP / GIF / SVG 图片也会安全显示（本地相对路径按会话工作目录解析），模型输出的 `Path: …` / `文件路径：…`、行内代码路径或独立成行的图片路径/文件名同样会自动显示缩略预览（同一张图按内容去重；纯文件名找不到时静默忽略）。点击或聚焦按 Enter 可放大查看（Esc 关闭）。SVG 会在主进程清洗掉脚本、事件属性与外部引用后转为 `data:image/svg+xml` 显示，雨落、水波等 CSS/SMIL 动画可直接在会话中播放。所有图片统一经主进程 `mwAgentSessionImage` 校验文件魔数并转换为 `data:image/...` 返回，远程图片落盘缓存，页面 CSP 仍为 `img-src data:`；临时文件已被系统清理的图片显示友好占位。注意：`AGENTS.md` / 规则索引编辑器内的只读预览仍只显示「图片：…」文本、不加载图片。详见 `docs/修复记录/20261225-会话图片同步保留与预览显示.md`。
- **智能体 Logo 与本地缓存**：类型标签、彩色胶囊、会话行、详情头部和 `@` 交接目标行均显示对应智能体内置 SVG Logo；外部 A2A 提供方或 Agent Card 声明 `iconUrl` 时，经主进程拉取到 `<AGENTHUB_HOME>/logos/` 磁盘缓存（TTL 7 天、单图 512 KB 上限、SVG 去除脚本与外链引用、仅返回 `data:image/...` data URL，页面 CSP 仅放行 `img-src data:` 不加载远程图片，过期拉取失败回退旧缓存）。

### 标准 A2A 协议支持（服务端 + 客户端）

- Hub 之前自有的是 `/mw` 邀请/会话/线程协议；现在同时支持标准 **A2A（Agent2Agent）** 协议双向互通：
  - **A2A 服务端**：运行在 Electron 主进程（与 SQLite/会话运行时共享同一进程上下文），默认监听 `http://127.0.0.1:43820`（`AGENTHUB_A2A_PORT` 可覆盖，`0` 表示随机端口），可选 `AGENTHUB_A2A_TOKEN` Bearer 校验。对外提供 Agent Card：`http://127.0.0.1:43820/.well-known/agent-card.json`（兼容 `/agent.json`），JSON-RPC 端点 `http://127.0.0.1:43820/a2a`（兼容 `/`），支持 `message/send`（含 `configuration.blocking`）、`tasks/get`、`tasks/cancel`（真实中止底层 CLI 进程）以及 SSE `message/stream` 流式事件（task / status-update / artifact-update）。安全约束：只监听 loopback，拒绝非 `127.0.0.1` Host 和带 `Origin` 的浏览器跨源请求。
  - **外部 A2A 调用入站任务**：外部 A2A 客户端发来 `message/send` 时，若 `metadata.sessionId` 指向 Hub 内已有 Codex/豆包会话则续接该会话，否则按 `metadata.agentType`（默认 `codex`）新建会话执行；执行过程支持 `tasks/cancel` 打断，完成后把最终文本作为 artifact 返回。
  - **A2A 客户端（调外部 A2A 智能体）**：在「@ 智能体交接」面板底部输入对方 Agent Card URL 或 RPC 地址点「添加 A2A」，Hub 会拉取并缓存对方 Agent Card 与 Logo 到 `mw_a2a_agent` 表；后续像选择普通会话一样把它作为交接目标派发，返回结果作为回执写回原会话。

### Codex 同步与渲染安全约束

- 会话目录依次取 `AGENTHUB_CODEX_SESSIONS`、`$CODEX_HOME/sessions`、`~/.codex/sessions`；不修改 Codex 原始文件。
- 会话标题与 Codex 列表保持一致：只读读取 Codex 状态库 `state_*.sqlite`，优先 `threads.name`，为空时依次回退 `threads.title`、`sqlite/codex.db` 的 `local_thread_catalog.display_title`，再回退会话首条**非样板**用户消息（跳过 `# AGENTS.md instructions…`、`<environment_context>`、`<external_automation_run>`、`<heartbeat>`、`<turn_aborted>`、`Runtime-owned execution context` 等注入/心跳消息）。标题按线程 `id` 建索引（`loadCodexThreadTitleIndex`），因此分段文件路径与 `threads.rollout_path` 不一致时也能取到正确名称；Codex 中重命名会话后，即使会话文件没有变化，下次同步也会更新 Hub 中的标题。
- 每次最多读取最近 500 个 `.jsonl` 文件（按文件更新时间倒序，跳过隐藏项、符号链接和超过 20 MB 的单文件）；未变化的文件按修改时间与大小跳过。
- 只同步 `user` 与 `assistant` 文本消息，跳过系统/开发者指令、推理内容与工具调用；常见 Bearer、`sk-`、GitHub、Slack 令牌和 URL/键值形式的密码会替换为 `[已隐藏]`。单条消息最多保留 20000 字符，每个会话最多保留最近 400 条消息。
- 数据保存在本机 Hub SQLite（`mw_agent_session`、`mw_agent_message`、`mw_notice`、`mw_setting`）；同步文件本身不会被修改。
- 消息正文按只读 Markdown 富文本渲染（标题、粗体、列表、引用、行内代码、代码块、表格与分隔线），保留单行换行；原始 HTML 仅作为文本显示，链接渲染为不可点击样式，图片仅显示文字说明，不执行脚本或加载外部资源。

## 移动端与公网远程接入（手机扫码）

桌面右上角「📱 手机接入」按钮（顶栏收起按钮左侧的偏好区）打开配对弹窗，提供两个并排二维码与复制链接：

- **左侧「同一 Wi-Fi 扫码 · 直连最快」**：手机连与电脑相同的 Wi-Fi 后，用系统相机扫码直接打开 `http://<电脑局域网IP>:<端口>/?pair=...`，页面与 WebSocket 同源，不经公网、延迟最低（默认端口 `43821`，可用环境变量 `AGENTHUB_MOBILE_LAN_PORT` 覆盖，端口占用时自动回退）。
- **右侧「外网 / 出差扫码 · 经公网中继」**：出门在外（4G/5G/其他网络）扫码打开 `https://ah-relay.kfxh.work/?pair=...`，页面由公网中继下发，数据经电脑主动出站的 WSS 长连接加密转发（默认公网域名 `ah-relay.kfxh.work`，无需配置内网穿透或路由器端口映射）。

手机端支持：三 Tab（会话 / 通知 / 我的）、按 Codex/豆包/WorkBuddy 类型筛选与搜索、置顶与未读筛选、未读角标、Markdown 与图片预览（含正文路径图片与元数据图片，点击看大图），自动规划（heartbeat）指令与回执自动渲染为带「静默/需通知」标签的结构化卡片、Codex/豆包会话发消息与打断、置顶会话、豆包历史刷新、立即同步、断线自动重连与事件序号补拉（断档时自动全量刷新）。

安全机制：

- 一次性配对码 5 分钟过期、用后作废；配对成功给手机签发长期 `mobileToken`，磁盘 `<数据目录>/remote-access.json`（0600）只存 SHA-256 哈希；
- 首次配对成功后会自动清掉地址栏里的 `?pair=` 参数并保存登录态，刷新页面直接连入；换设备或令牌失效时在「我的 → 解除本机绑定」即可解绑；
- 桌面弹窗「已配对手机」列表可随时「吊销」某台手机，吊销会立即踢下在线连接并失效其 token；
- 手机端只放行 `rpc-policy.mjs` 白名单 RPC（**不允许**清空数据、改文件、动剪贴板、改中继密钥或生成配对码）；`mwAgentSessionSend` 带 `clientMsgId` 幂等防弱网重复发送；
- 中继只做加密隧道路由，不存会话消息；宿主隧道需同时持有设备 `deviceSecret` 与服务器密钥 `AGENTHUB_RELAY_HOST_KEY` 才能接入。默认本机公网中继密钥已随本机桌面配置自动写入；换电脑部署时可在弹窗底部填入与服务器 `/etc/agenthub-relay/env` 相同的密钥。

自建/运维公网中继与协议细节见 [移动端与公网中继接入方案](docs/架构/20261226-移动端与公网中继接入方案.md)。

### 原生 Android 与原生 iOS 客户端（推荐，替代 WebView 套壳）

为获得更好的滚动与富文本体验，另提供纯原生实现（不嵌 WebView），复用同一套 LAN / 公网中继 WS 协议与白名单 RPC：

- **原生 Android**（`native-android/`，纯 Kotlin View，包名 `com.cotton1216.agenthub`，可直接覆盖安装旧套壳版）：
  - 公网下载直链：`https://ah-relay.kfxh.work/dl/AgentHub-Native-1.0.0.apk`；首次覆盖安装后需重新扫码或粘贴一次配对链接（之后自动重连）。
  - 支持 App 内检查更新：拉取 `https://ah-relay.kfxh.work/dl/native-android-version.json`，比对 `versionCode` 后下载安装包、SHA-256 校验并通过 `FileProvider` 调系统安装器；「我的 → 检查更新」也可手动触发。
  - 富文本支持：Markdown（标题/粗体/列表/引用/链接）、代码高亮与横向滚动/一键复制、XML 语法高亮卡片、自动规划 XML 卡片、图片加载与全屏放大（远程图/本机路径图/内联图），以及「分支代执行」标签、发消息与打断。
  - 构建：`cd native-android && ./gradlew testDebugUnitTest assembleRelease`（建议 JDK 17/21，默认使用 `android/app/agenthub-dev.keystore` 签名）。详见 `native-android/README.md`。
- **原生 iOS**（`native-ios/`，SwiftUI + `URLSessionWebSocketTask`）：
  - 支持扫码（VisionKit）、配对链接/配对码，局域网与中继双通道，Markdown、代码、XML、图片与规划卡片渲染、未读角标与筛选、发消息与打断。
  - 本机验证：`xcodebuild -project native-ios/AgentHub.xcodeproj -scheme AgentHub -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build` 已通过并在模拟器实跑截图验收。
  - 真机签名 IPA 不在会话手搓，使用 Xcode 配置 Team 运行或 CI macOS runner 出包。详见 `native-ios/README.md`。


### Android 原生 App（Capacitor 壳 APK）

手机端已提供 Android 原生 App（包名 `com.cotton1216.agenthub`），复用 `desktop/mobile/` H5 与同一套 WS 传输/鉴权协议：

- **下载与安装**：GitHub Release（打 `android-v*` 标签后由 GitHub Actions 自动打包并发布 Release 资产）或公网直链（当前由服务器 `https://ah-relay.kfxh.work/dl/AgentHub-0.1.1-android.apk` 提供；腾讯云 COS 默认域名禁止公网分发 APK，若用 COS 需绑自定义域名）。本地构建与 CI 构建统一用项目内置开发证书签名，可直接覆盖安装。
- **配对方式**：桌面端「手机接入」弹窗复制**完整配对链接**（公网链接形如 `https://ah-relay.kfxh.work/?pair=...&deviceId=...&hostWs=...`，局域网链接形如 `http://192.168.x.x:43821/?pair=...`），打开 App 粘贴即可连接；原生壳也支持局域网 `ws://` 直连（LAN 网关放行本地壳 `localhost` Origin，其余 Origin 校验不变）。

本机构建与上传命令：

```bash
npm run build:android          # 自动选 JDK 17–21，cap sync 后打签名 release 包到 dist-android/
npm run upload:cos -- --file dist-android/AgentHub-0.1.1-android.apk   # 需先 source workspace-sdd/config/cos.env（COS 仅作对象存储备份，默认域名不能直接下载 APK）
```

手动在 GitHub 触发：Actions → `Android APK Release` → `Run workflow`（或推送标签 `git push origin android-v<版本号>`）。若希望 CI 同时传 COS，在仓库 Settings → Secrets and variables → Actions 配置 `TENCENTCLOUD_SECRET_ID`、`TENCENTCLOUD_SECRET_KEY`（Secrets）及 `TENCENTCLOUD_COS_BUCKET`、`TENCENTCLOUD_COS_REGION`（Variables 或 Secrets）即可自动追加 COS 上传。

## 桌面界面结构

- `desktop/mw/`：项目集工作台的前端源码，按职责拆分。`main.mjs` 只做启动与全局切换，`shell.mjs` 负责应用壳与导航，`menu-order.mjs` 负责一级菜单默认顺序与旧菜单迁移，`app-state.mjs`、`api.mjs`、`dialog.mjs`、`agents.mjs`、`chat.mjs`、`thread-dialog.mjs` 分别承载共享状态、接口调用、表单弹窗、AGENTS 编辑器、点对点会话和线程会话弹窗。
- `desktop/mw/pages/`：每个导航页一个模块（需求与交付 `requirements.mjs`、Agent 团队 `team.mjs`、Agent 会话 `agent-sessions.mjs`、消息 `notices.mjs`、任务看板 `board.mjs`、WBS / WP `plan.mjs`、规则索引 `rules.mjs`、Agents 列表 `index.mjs`），均由 `shell.mjs` 作为一级菜单直接挂载，不设 `agent-workspace` 标签外壳。
- `desktop/mw/components/`：可复用的会话组件：`thread-detail.mjs`（线程详情、参与会话与回复区，供弹窗复用）、`thread-composer.mjs`（输入框、提交状态与发送）、`mention-picker.mjs`（@ 提及选择与已选标签）、`thread-messages.mjs`（消息记录、翻页加载与复制转发）、`rich-text.mjs`（只读 Markdown 正文渲染）；共享渲染规则在 `desktop/components/markdown-preview.mjs`（`renderMarkdownPreview` 与保留换行的 `renderMarkdownMessage`）。
- 主题切换：页头右侧的「浅色 / 深色 / 系统」由 `desktop/mw/theme.mjs` 管理，偏好保存在 `localStorage: mw.theme`（默认浅色，`system` 跟随系统外观并响应系统变化）；`desktop/theme-init.js` 在首帧前设置 `html[data-theme]`，避免刷新闪烁。`desktop/styles/tokens.css` 同时维护浅色与深色两套语义变量，所有页面、弹窗、表单控件和 Markdown 编辑器的颜色都引用这些变量。
- `desktop/styles/`：`tokens.css` 放设计变量（含浅色与深色主题），`base.css` 放基础元素，`components.css` 放通用组件，`layout.css` 放应用外壳，`pages/` 放各页面样式。
ain
- 源码由 esbuild 打包到 `desktop/generated/mw.js`，`desktop/index.html` 只引用生成物；改动 `desktop/mw/` 后运行 `npm run build:app` 或直接 `npm run desktop`。
- `src/mw.mjs` 只负责组装 `openMw`，后端领域逻辑在 `src/mw/`：`database.mjs` 建表、`context.mjs` 提供共享查询与校验，`spaces.mjs`、`sessions.mjs`、`requirements.mjs`、`work.mjs`、`threads.mjs`、`messages.mjs`、`agent-sessions.mjs`、`notices.mjs`（消息中心持久化）、`cli-bindings.mjs`（CLI 绑定）、`bridge.mjs`（桥接回执与领取/重试/状态）各自负责一类业务；`src/agent-session-chat.mjs` 组合同步摘要通知、豆包会话收录/历史导出与 Codex/豆包会话内 CLI 直接通信；`src/codex-sessions.mjs` 负责 Codex 会话文件枚举、解析、脱敏与上限控制，`src/cli-adapters.mjs` 负责 Codex/豆包 CLI 查找、受控调用与 stderr 错误摘要，`src/codex-app-server.mjs` 负责 Codex app-server JSON-RPC 进程与协议通信，`src/codex-bridge-runner.mjs` 负责 app-server 轮次调度、实时事件转发与写锁释放，`src/codex-app-server-events.mjs` 转换 app-server 实时通知，`src/codex-turn-bus.mjs` 统一管理共享 app-server 生命周期与桥接/直聊同线程互斥，`src/doubao-acp-client.mjs` 与 `src/doubao-acp-bus.mjs` 负责豆包常驻 ACP 进程通信、权限自动应答、会话映射/加载与 `session/cancel` 打断，`src/bridge.mjs` 是运行在桌面主进程内的桥接引擎。
- `checks/desktop-smoke.mjs` 只做场景编排；`checks/smoke/harness.mjs` 管 Electron 与 CDP，`checks/smoke/scenario-*.mjs` 按项目集、需求闭环、会话、演练和真实豆包联调拆分。


> Codex 写锁说明：当原 Codex 线程正被 Codex 桌面等客户端后台进程持有写锁时，Hub 默认自动派生 `ephemeral` 临时分支（继承完整历史、不落盘不污染侧边栏）代执行并把回复写回原会话（消息标「分支代执行」），无需手动关闭 Codex 桌面标签页；可用环境变量 `AGENTHUB_CODEX_LOCK_STRATEGY` 设为 `fork`（默认）/ `queue` / `error` 调整。
