# AgentHub Desktop — 项目协作说明

本文件是 AgentHub Desktop 仓库的根目录 `AGENTS.md`，供参与本项目的开发者与 Coding Agent 阅读。它同时会被桌面端「Agents 列表」读取和编辑，请保持为合法 UTF-8 Markdown，不要把凭据、令牌或真实业务数据写进来。

## 项目定位

- AgentHub Desktop 是本机协作控制台：Electron 桌面壳 + 原生 HTML/CSS/JS 前端，使用 Node.js 内置 SQLite 做本机持久化，用本机 loopback HTTP 服务承载 Worker / 项目集通信协议。
- 独立于 ADP，不自动启动或唤醒豆包、Codex、WorkBuddy 等第三方客户端；所有跨客户端流转都需要用户明确触发或对应 Agent 主动调用接口。
- 入口文档见 `README.md`；本文件只记录开发时必须遵守的结构、流程和约束，功能细节以 `README.md` 为准。

## 技术栈与常用命令

- 运行环境：Node.js >= 22.13，`package.json` 为 ESM（`"type": "module"`）。
- 依赖：Electron 44.7.0、esbuild 0.28.2、ProseMirror、markdown-it；后端 loopback 服务只用 Node 内置模块和 SQLite。
- 运行与构建：

```sh
npm test                 # Node 单元/接口测试（不启动桌面、不接触真实仓库）
npm run test:desktop     # 真实 Electron + CDP 桌面冒烟（先构建前端）
npm run desktop          # 构建并启动桌面端
npm start                # 启动本机 HTTP 服务（127.0.0.1:43819，可用 AGENTHUB_PORT 覆盖）
npm run dev              # 开发模式启动后台，监听 src/ 变化自动重启
npm run build:app        # 只打包 desktop/mw → desktop/generated/mw.js
npm run build:editor     # 只打包 markdown-editor → desktop/generated/markdown-editor.js
npm run build:relay      # 生成手机静态页 desktop/generated/mobile-app 与公网自包含部署包 dist-relay/
```

- `desktop/generated/` 是构建产物，不入库；改动 `desktop/mw/` 或组件后必须重新构建或直接运行带 `pre*` 钩子的脚本。
- 桌面端使用独立数据目录：默认 `~/.agenthub`，仍可用 `AGENTHUB_HOME` 覆盖；首次启动检测到旧目录 `~/Library/Application Support/AgentHubDev` 会自动迁移，测试和验收必须用临时 `AGENTHUB_HOME`，不要污染用户真实数据。
- `npm run test:desktop -- --live-doubao` 会创建真实豆包会话，仅在明确要求真实联调时运行。

## 代码结构与架构约束

不要把所有逻辑堆进一个文件；按职责拆分并保持单一入口。

- `desktop/main.mjs`：Electron 主进程、窗口、IPC 注册；仅暴露白名单操作到 `desktop/preload.cjs`。业务 `actions` 工厂在 `desktop/actions.mjs`（`createDesktopActions(deps)`），手机远程接入总控在 `src/remote/host-controller.mjs`（弹窗模块 `desktop/mw/mobile-access.mjs`）。
- 移动端与中继：`desktop/mobile/` 是独立打包到 `desktop/generated/mobile-app/` 的手机 H5（不依赖桌面 `mw/` 全局状态）；`src/net/ws-lite.mjs` 是纯 Node RFC 6455 服务端（零新增 npm 运行时依赖，客户端统一用原生全局 `WebSocket`）；`src/remote/` 负责 LAN 网关、配对/令牌哈希（`access-store.mjs`）、RPC 白名单与 `clientMsgId` 幂等（`rpc-policy.mjs`）、会话桥与事件补拉（`host-bridge.mjs`）、出站隧道（`relay-connector.mjs`）；`relay/server.mjs` 为独立部署的公网中继（默认线上 `https://ah-relay.kfxh.work`，WS 入口 `/ws/host` 与 `/ws/mobile`）。**安全约束**：手机端不得新增写文件、剪贴板、原生弹窗、清空数据或 `mwMobileAccess*` 接口到 `MOBILE_RPC_METHODS`；长期 token 与配对码只存 SHA-256 哈希；LAN `/ws` 必须保留 Origin-Host 一致性校验；中继日志/URL 不得记录长期 token。
- `desktop/mw/`：项目集工作台前端源码。`main.mjs` 启动，`shell.mjs` 应用壳和侧栏导航，`menu-order.mjs` 一级菜单顺序与旧菜单迁移，`app-state.mjs` 共享状态，`api.mjs` 调 preload 接口，`router.mjs` 负责页面切换，`dialog.mjs` 弹窗，`agents.mjs` AGENTS.md 编辑器与文件状态，`chat.mjs` 点对点会话，`space-actions.mjs` 项目集级动作（刷新、加载等），`dom.mjs` / `constants.mjs` 放通用 DOM helper 与常量。
- `desktop/mw/pages/`：一个导航页一个模块（`requests`、`team`、`agent-sessions`、`notices`、`board`、`plan`、`index`、`rules`）；一级菜单键 `team` 对应 `team.mjs` 的 `graph()`，一级菜单键 `agentSessions` 对应 `agent-sessions.mjs` 的 `agentSessionsPage()`，两者均由 `shell.mjs` 直接渲染，不再复制共享状态或全局导航逻辑。
- `desktop/mw/components/`：可复用会话组件（`thread-detail`、`thread-composer`、`mention-picker`、`thread-messages`、`rich-text`）、共享索引页组件 `index-list`（Agents 列表与规则索引共用头部、统计、文档按钮和行结构）以及 `desktop/components/markdown-editor.*` 与 `markdown-preview.mjs`（只读 Markdown 预览规则）。
- `desktop/styles/`：`tokens.css` 设计变量，`base.css` 基础元素，`components.css` 通用组件，`layout.css` 外壳布局，`pages/` 各页面样式；新增样式放进对应层级，避免堆在 `index.html` 内联样式里。
- `desktop/index.html`：只保留页面骨架和脚本入口，动态内容由 `desktop/mw/` 渲染。
- `src/`：本机服务与领域逻辑。`daemon.mjs` 入口，`store.mjs`、`manual.mjs`、`doubao.mjs`、`data-home.mjs`（默认数据目录与旧目录迁移）、`project-root.mjs`、`project-index.mjs`、`codex-sessions.mjs`（Codex 会话枚举、解析与脱敏）为支撑模块；`src/mw.mjs` 只做 `openMw` 组装，`src/mw/` 按领域拆分：`database.mjs` 建表、`context.mjs` 共享查询/校验、`spaces.mjs` 项目集与索引、`sessions.mjs` 会话、`requirements.mjs` 需求与拆解、`work.mjs` 派发/交接/验收、`threads.mjs` 线程、`messages.mjs` 消息与收件箱、`agent-sessions.mjs` Agent 会话同步设置与只读存取、`cli-bindings.mjs` CLI 会话绑定校验与快照、`bridge.mjs` 桥接回执/领取/重试/状态、`handoffs.mjs` 交接与回执记录、`a2a.mjs` A2A 智能体与任务存取；`src/cli-adapters.mjs` 负责 Codex/豆包 CLI 查找与受控调用，`src/codex-app-server.mjs`（app-server JSON-RPC 进程客户端）与 `src/codex-bridge-runner.mjs`（app-server 轮次执行、实时 `onEvent` 转发、`turn/interrupt` 与写锁释放）与 `src/codex-app-server-events.mjs`（通知转进度行）负责 Codex app-server 轮次执行，`src/codex-turn-bus.mjs` 管理共享 app-server 引用计数与桥接/直聊线程锁，`src/doubao-acp-client.mjs`（豆包 ACP stdio JSON-RPC 客户端与权限自动应答）与 `src/doubao-acp-bus.mjs`（共享常驻 `doubao acp serve` 会话生命周期、`session/load` 映射、`session/cancel` 打断与超时/崩溃恢复）负责豆包直聊 ACP 通道，`src/bridge.mjs` 是运行在 Electron 主进程内的桥接引擎，`src/agent-session-syncer.mjs` 是运行在 Electron 主进程内的 Agent 会话本地表持续增量同步调度器；`src/codex-session-watcher.mjs` 监听 Codex rollout 文件变化并单文件增量同步，`src/cli-stream-events.mjs` 归一化 Codex/豆包流式事件，`src/live-turn-runner.mjs` 节流落盘实时进度，`src/agent-handoff.mjs` 负责任务交接与回执路由，`src/a2a-server.mjs`（主进程内 A2A HTTP/SSE 服务）与 `src/a2a-client.mjs` 负责 A2A 互通，`src/agent-logo-cache.mjs` 负责 Logo 本地磁盘缓存。
- `test/`：Node 测试，一个领域/模块一组测试，使用隔离临时目录；`checks/`：桌面冒烟。`checks/desktop-smoke.mjs` 只做场景编排，`checks/smoke/harness.mjs` 管 Electron/CDP 与公共 helper，`checks/smoke/scenario-*.mjs` 按项目集、需求闭环、会话、演练、真实豆包联调拆分。 烟测默认注入 `AGENTHUB_MOBILE_LAN_PORT=0`（随机端口）与 `AGENTHUB_MOBILE_RELAY=0`，禁止在自动化测试中连接真实公网中继或真实 CLI；`scenario-mobile.mjs` 使用进程内临时 Relay + 本地假 CLI 验证局域网与中继双通道。

新增功能时先想清楚属于哪个层级：后端领域逻辑进 `src/mw/` 对应模块并补 `test/`；前端页面逻辑进 `desktop/mw/pages/`，跨页复用的放 `desktop/mw/components/` 或 `desktop/mw/` 共享模块；对应样式放 `desktop/styles/pages/` 或 `components.css`。

## 项目集空间与 Agents 列表约定

- 侧栏顶部显示当前项目集名称并替换固定文案「项目集空间」；导航组只保留一个「Agents 列表」一级入口，不设侧栏子菜单；根目录与各已索引项目的 `AGENTS.md` 统一在 Agents 列表页面内展示。
- 顶栏（`.app-header` / `#appHeader`）支持收起/展开：`#mwHeaderToggle` 切换 `html.is-header-collapsed`（顶栏压缩为细条，隐藏 `.app-nav`、`.app-preferences` 与副标题，保留 `.app-brand`、提示文字与展开按钮，按钮 `margin-left: auto` 靠右），状态存 `localStorage: mw.headerCollapsed`（`'1'`/`'0'`），由 `desktop/theme-init.js` 在首帧前写入 class，`shell.mjs` 的 `bindShell()` 同步 `aria-expanded`/`aria-label` 与图标 `▴`/`▾`；
- 侧栏菜单栏支持收起/展开：`#mwSidebarToggle` 切换 `#mwLayout.is-sidebar-collapsed`（`grid-template-columns: 62px minmax(0,1fr)`），状态存 `localStorage: mw.sidebarCollapsed`（`'1'`/`'0'`）；收起后隐藏项目集标题、拖动手柄与 `.mw-menu-label`，仅展示 `.mw-menu-icon` 内联 SVG 图标和未读角标，点击图标切页并保持收起。菜单按钮的 `aria-label`/`title` 为菜单文字，SVG 不含文本节点、文字放在 `.mw-menu-label` 中，保证 `button.textContent` 仍严格等于菜单名；展开后恢复拖拽排序与完整标题。
- 「Agent 团队」（`data-menu-key="team"`）与「Agent 会话」（`data-menu-key="agentSessions"`）是两个并列一级菜单，直接渲染各自页面，不再设「Agent 协作」一级入口、`agent-workspace.mjs` 外壳或页内横向切换标签（`app.page` 直接用 `team` / `agentSessions`，删除 `app.agentTab`）。旧 `mw.menuOrder` 中的 `agent` 键由 `normalizeMenuOrder` 在原位置展开为相邻的 `team` 与 `agentSessions`，旧 `conversations` 键归入 `team`。项目/需求/WP 线程由 `space-actions.openProjectThread` 打开 `thread-dialog.mjs` 弹窗（复用 `components/thread-detail.mjs`），「消息」页提供「项目集讨论」入口；弹窗关闭统一走 `closeThreadDialog` 同步清理视图，不用异步 `close` 事件回调关闭新弹窗。
- 「消息」一级菜单（`notices`）：同步摘要、CLI 桥接启停/失败和会话通信失败写入 SQLite 表 `mw_notice`（领域逻辑 `src/mw/notices.mjs`），30 分钟内相同 `source+title+body` 合并更新时间防刷屏，最多保留 500 条；侧栏未读角标与消息页通过 `mw-notices-changed` 自定义事件和定时轮询刷新。同步摘要不得只弹 `notify()` 瞬时横幅。
- 界面主题：页头「浅色 / 深色 / 系统」由 `desktop/mw/theme.mjs` 管理，偏好存 `localStorage: mw.theme`（默认浅色，`system` 跟随 `prefers-color-scheme`），`desktop/theme-init.js` 在首帧前写入 `html[data-theme]`；所有页面、弹窗、表单控件和 Markdown 编辑器的颜色必须引用 `tokens.css` 的语义变量并同时维护浅/深两套值，不要在组件或页面样式中新增硬编码颜色。
- 一级菜单支持排序：每个一级菜单项左侧有拖动手柄（`span.mw-menu-drag`，`draggable`、`role=button`、`tabIndex=0`），支持拖动或用 ↑/↓ 键调整顺序，结果保存到 `localStorage: mw.menuOrder`，新菜单自动追加；「Agents 列表」作为普通一级项参与排序。
- 「规则索引」为独立导航菜单，自动扫描根目录 `index.md` 与 `index/` 下的 Markdown 文档（浅层子目录、跳过隐藏项/符号链接/依赖与构建目录，上限 200 个），展示相对路径、空文件/不可读取状态与文档统计；点击条目复用右侧 Markdown 编辑器查看和保存，后端只允许访问 `index.md` 与 `index/`，并沿用 256 KiB、符号链接及外部修改冲突保护。
- `AGENTS.md` 状态：`missing` 未创建、`empty` 空文件、`invalid` 不可读取、`ok` 正常。非 `ok` 状态在 Agents 列表页面行按钮上用暖色虚线与状态文字区分；保存后即时更新状态和统计。
- Agents 列表使用固定头部 + 独立滚动列表：滚动长列表时标题、统计徽标（扫描项目 / 非空 / 空）、「扫描根目录 / 扫描此索引目录」和「刷新」行保持不动，只滚动项目行。项目行采用斑马线交替底色，悬停或键盘聚焦时整行高亮并在左侧显示蓝色标记。
- 根目录与普通项目使用同一行样式（根目录带「根目录」标签），不要回退成大号路径 + 独立「查看 / 编辑 AGENTS.md」按钮的旧布局。
- 不再提供「＋ 选择本机项目」手动入口；项目由打开软件/切换/新建/刷新/绑定根目录时自动浅层扫描 + 手动「扫描根目录 / 扫描此索引目录」确认收录。自动扫描必须排除根目录自身、隐藏项、符号链接、常见依赖和构建目录；不要全盘扫描。
- 通过「移出索引 / 更换路径」移除的目录写入跳过记录，后续自动扫描不得再加回；重新手动加入时清除跳过记录。移除/更换索引只改本机记录，不移动或删除磁盘文件。
- 在 Agents 列表或规则索引页面点击文档后，在右侧主内容区编辑，不弹窗；文件栏、模式栏和工具栏固定，仅正文滚动；有未保存修改时离开前必须保存或明确放弃；外部修改冲突时拒绝覆盖并保留草稿。
- `markdown-editor` 打开文件默认选中只读预览；模式顺序为「只读预览 / 可视化 / Markdown 源码」；支持表格（含对齐与单元格内 `<br>`）可视化编辑；对任务清单、引用式链接、图片、HTML/注释（`<br>` 除外）、文档头等不能无损往返的结构点击可视化时留在源码模式，不篡改原文；不要在预览里执行原始 HTML、打开链接或加载图片。
- 其他页面（需求与交付、任务看板、WBS / WP、Agent 团队、Agent 会话）的「刷新」按钮统一收进各自页头，不要另起一行大标题。
- 「Agent 会话」页顶部标题统计、同步/关闭同步/清空数据/刷新按钮（`.mw-agent-session-topbar-head`）与二级类型标签、搜索框、只看置顶、自动更新下拉（`.mw-agent-session-toolbar`）统一收敛在顶部固定单行小字栏 `.mw-agent-session-topbar`（`position: sticky; top: 0`、`flex-wrap: nowrap`、控件高约 26px、字号 11–12px）；重绘只替换 `headSlot` 内容，常驻 `toolbar`/`searchInput` 不移动不重建避免输入失焦；`.mw-agent-type-tabs` 带软色背景容器（`var(--surface-accent-soft)` 底 + `var(--line-accent-strong)` 边，未选标签 `var(--surface)` 胶囊、选中标签 `var(--blue-solid)`）；同步状态与最近更新时间写入页头「同步」统计的 `title` 悬停提示，`.mw-agent-sessions-note` 仅在 Codex 目录缺失等警告场景显示，不再常驻信息行。
- 会话消息滚动统一复用 `desktop/mw/scroll-position.mjs`：打开或切换会话默认贴底（最新一条），「加载更早消息」前插后保持原阅读锚点，用户向上翻阅时轮询/同步不强拉到底部。

## 角色、接入与交接约定

- 角色属于会话而非 Agent：`dispatcher`（项目总调度，每个项目集最多 1 个）、`master`（Agent 管理会话）、`worker`（工作会话）；Agent 名称只是分组标签。每个 Agent 接入包固定包含 1 个管理会话和至少 1 个工作会话，组成会话级 M/W 架构。
- 接入分两类：`邀请总调度`（固定 dispatcher）和 `邀请 Agent 自注册`（配置 Agent、1 个管理会话名称和多个工作会话名称）。`/mw/register` 对接入包一次创建全部会话并分别签发独立 token，返回 `{agent,sessions:[{id,kind,name,token}]}`；不得让一个 token 同时具备多个角色。保留旧版单会话邀请与 `{id,token}` 返回格式兼容。
- 职责链：项目总调度拆解需求并派发；Agent 管理会话在 Agent 内协调/派发；工作会话执行并上报；WP 验收权归派发时指定的 manager（只能是总调度或管理会话）。`/mw/assign` 可传 `manager` 显式指定验收负责人，默认调用者。
- 交接只切换 WP 当前 owner：任何角色只要是当前 owner 就可发起 `offer`，目标会话可 `accept` 或 `return`；交接不自动改 manager、不自动改变其他 WP。`assign` 仅总调度/管理会话可执行，`approve`/`rework` 仅 WP manager 可执行。
- 上报路径：Worker 可向同 Agent 管理会话或当前 WP 负责人（总调度/管理会话）上报阶段进度；Worker 之间不能直接消息；总调度与管理会话可对话全部会话。拓扑页顶部固定展示项目总调度，下方按 Agent 分组展示管理会话与工作会话；`.mw-team` 只统计 Agent 分组。
- 会话线程默认参与与通知：未手动管理成员（`revision=0`）的线程在创建、读取、列表和发送时自动补齐默认成员——`project` 为总调度 + 各管理会话，`requirement` 再加拆解负责人，`wp` 再加验收 manager、当前 owner 与待接手 target；手动 `threadMembers` 保存后（`revision>0`）不得再自动补回。操作员未 @ 时的默认收件人：`project` 为总调度（无总调度回退所有管理会话），`requirement` 为总调度 + 拆解负责人，`wp` 为总调度 + 验收 manager + 当前 owner + 待接手 target，且只保留当前线程成员；没有任何默认收件人时拒绝静默发送并提示用 @。Agent API 回复 `mentions=[]` 仍只写线程、不广播；会话输入框需显示「发送后通知」对象，一级菜单「Agent 团队」提供「复制收件指令」生成 `/mw/inbox` 轮询与线程回写指令，但仍然不自动唤醒第三方客户端。
- 本机 CLI 桥接：不自动启动，必须由用户在一级菜单「Agent 团队」中显式点击「启动桥接」。默认绑定全部会话（「默认绑定全部会话」按钮与「启动时默认绑定全部」勾选，默认勾选存 `localStorage: mw.bridgeAutoBindAll`）：`src/cli-sessions.mjs` 仅在用户显式操作或绑定下拉打开时读取本机旧会话（Codex rollout 头信息 + 只读标题库，豆包只读 `--list --limit 100 --json`），默认（`preferNewCodex=true`）Codex 新绑定优先写 `'auto'` 新建独立线程，避免抢占 Codex 桌面已打开会话的写锁（也可选 `'0'` 按名称/目录/更新时间匹配不重复旧 `cliSession`），豆包按名称/目录/更新时间一对一匹配旧会话、不足时写 `'auto'`。Codex 桥接默认走常驻 `codex app-server -c thread_unload_delay_secs=0`（`src/codex-app-server.mjs` + `src/codex-bridge-runner.mjs`）：`auto` 用 `thread/start` 新建并用 `thread/name/set` 命名为 `AH · <会话名>`（`source='vscode'`，可被 Codex 桌面侧边栏目录收录），已有 ID 用 `thread/resume(excludeTurns=true)` 续接，`turn/start`（`approvalPolicy='never'`）后订阅 `item/completed`/`turn/completed` 的 `agentMessage` 文本，每轮结束（含超时/中止/失败）必须 `thread/unsubscribe` 释放写锁；遇 `already has an active writer` 明确提示仅切走标签页不释放写锁、需在 Codex 桌面关闭标签页并稍候后手动重试，同时在失败回执旁显示「改绑 auto 新线程重试」按钮（走 `mwBindCli` upsert 覆盖 `cliSession='auto'` + `mwBridgeRetry`，不得用 `unbindCli` 避免删除回执导致早于启动游标的失败消息静默漏发）（`AGENTHUB_CODEX_TRANSPORT=exec` 可临时回退旧 `exec`）。`auto` 获得的真实会话 ID 经 `persistAutoCliSession` 回填持久化、后续续接；豆包不带 `--resume` 新建、`--resume` 续接均用 `--output-format json` 解析 `result.content` 与 `session_id`；引擎运行在 Electron 主进程，复用同一个 `openMw` 和 SQLite，不新增独立进程或 token，不自动唤醒第三方客户端。`mw_cli_binding` 只允许把已有会话绑定到 `codex`/`doubao` 的 CLI 会话，工作目录必须是真实存在的绝对路径且不能是文件系统根目录；绑定/解除绑定要中止该会话当前执行任务，解除绑定同时清理该会话回执。`mw_bridge_receipt` 按 inbox 消息记录 `queued`/`running`/`done`/`failed`、`attempts` 与 `error`；失败不自动重跑，只能手动重试；同一会话串行、多会话并发；启动时记录 `bridgeMaxInboxSeq()` 只处理启动后的新消息，并把残留 `running` 标为失败，历史消息不补跑。线程回写用 `request='bridge-<inbox>'` 幂等并 `acknowledgeThread`，点对点回复按已有同内容去重。CLI 调用必须无 shell `spawn`、cwd 为绑定工作目录、stdin 传提示词、超时/中止杀进程组并限制输出大小；测试用 `AGENTHUB_CODEX_CLI`/`AGENTHUB_DOUBAO_CLI` 指向临时假脚本，禁止调用真实 CLI 或读取真实 Codex 会话。「本机智能体自动查找与自动接入」（默认开启，`mw_setting` 键 `local_agents:auto_onboard_enabled` 与 `local_agents:auto_onboarded:<spaceId>`，可用 `AGENTHUB_LOCAL_AGENT_AUTO=0/1` 覆盖）只允许纯文件探测可执行文件/应用包并自动登记 Codex/豆包标准包会话与 `cli_session='auto'` 绑定，绝不 spawn/唤醒第三方客户端、不自动启动桥接、不读取真实 `~/.codex/sessions` 历史库，且不得覆盖已有绑定或复活用户已改名/删除的分组。
- Agent 会话多类型与直接通信：`mw_agent_session` 含 `agent_type` 列（迁移时按原 `provider` 回填，`SESSION_COLUMNS` 返回给前端）；「Agent 会话」页二级标签固定以「全部」开头并包含 `Codex`/`豆包`/`WorkBuddy`（以及数据中额外出现的类型），每行与详情用 `.mw-agent-type-pill.is-codex/.is-doubao/.is-workbuddy` 彩色胶囊展示，且胶囊放在会话名称前面（列表行 `.mw-agent-session-row-top` 与详情头部 `.mw-agent-session-detail-title` 中胶囊均在标题文字左侧）；详情头部为吸顶单行小字紧凑布局，中间 `.mw-agent-session-detail-title` 内胶囊紧贴标题左侧）。同步开启/立即同步走 `src/agent-session-chat.mjs`（Codex 文件同步 + 豆包 `--list` 元数据 upsert），摘要写入「消息」列表；豆包会话详情仅在本地无缓存消息或显式点「刷新历史」（`openSession({id, refresh:true})`）时调 `doubao --export <session_id>` 拉历史，平时只读本地消息缓存（同会话并发 `--export` 单飞去重）。详情底部输入框仅对 `codex`/`doubao` 开放：Codex 默认走 `codexBus.runTurn`（共享常驻 app-server，`thread/resume`+`turn/start`，每轮结束含打断/超时都 `thread/unsubscribe` 释放写锁，点打断立即发 `turn/interrupt` 并保留部分输出；`AGENTHUB_CODEX_TRANSPORT=exec` 回退旧 `runCliTurn`），豆包默认走注入的 `doubaoBus.runTurn`（常驻 `doubao acp serve`，详见下条 ACP 约束，不伪造回复）；总线按非 `auto` 的真实 `cliSession` 跨通道互斥——直聊占用时桥接在 `bridgeClaim` 前暂缓且不计失败、待 `onThreadIdle` 唤醒续投（区别于失败不自动重跑），桥接占用时直聊预检抛 409 且不写消息；本地消息 `external_id` 以 `local:` 开头，Codex 文件重解析或豆包重导出时与导入消息按 `role+body`（兼容 `text`）多重集去重并保留未落盘本地消息。`workbuddy` 等无 CLI 适配的类型不支持直接对话，但可通过输入区 `@ 智能体交接` 把任务派发给其他智能体。
- 豆包直聊 ACP 约束：Electron 主进程通过 `createDoubaoAcpBus` 共享单个常驻 `doubao acp serve --permission-mode <模式>` 子进程（`desktop/main.mjs` 注入 `agentChat` 并在 `will-quit` 关闭），设置 `AGENTHUB_DOUBAO_TRANSPORT=cli`（或 `exec`）回退旧 `runCliTurn`；本机 CLI 桥接的豆包通道仍走 `runCliTurn`，不受此开关影响。`initialize` 必须带 `protocolVersion: 1` 与非空 `clientInfo.name`，`clientCapabilities.fs`/`terminal` 置 `false` 让豆包使用本地工具。外部 `--list` 的 `external_id` 是 `conversationId`，`session/load` 需经 `session/list` 匹配 `sessionId === externalId` 或 `sessionId === "conversation-"+externalId`（或标题+cwd 唯一匹配），加载 `cwd` 必须传会话记录自身的 `item.cwd` 且 `mcpServers: []`；同一进程内已加载会话缓存于 `loadedSessions` 不重复 load，进程退出后清空并在下轮自动重启重拉。`session/load` 返回响应前会重放全量历史 `session/update`，因此只在 `activeTurns` 有该 `sessionId` 活跃轮次时才消费转发给进度卡（`adapter="doubao-acp"` 分支进 `cli-stream-events.mjs`），重放一律忽略；`agent_thought_chunk` 只进思考步骤不进回复正文。服务端反向请求必须应答：`session/request_permission` 自动选 `allow_once` 或首个 `allow*` 项返回 `{ outcome: { outcome: "selected", optionId } }`（取消/打断时对挂起权限回 `cancelled`），其它反向请求回 `-32601` 防挂起。打断先调 `client.cancelPermissionsForSession` 再发 `session/cancel` 通知，归一为 `status=499` 保留部分输出且进程存活可续聊；超过 `cancelGraceMs`（默认 5s）未结束、整体超时或空闲超时才关闭重启 ACP 进程。`-32901`/`session_busy` 映射 409 不盲目自动重跑，`-32000` 映射未登录提示。`session/load` 返回 `-32002`（不在本机 ACP 索引的云端/跨设备会话）时标记 `acpFallbackSafe` 404 并在总线写入负缓存 `acpUnavailableExternal`（避免每轮重复探测），`agent-session-chat.mjs` 在尚未发出 prompt 的 404 上安全自动回退 `runTurn`（`--resume`）并复用同一 tracker/打断信号（`doubao-acp` 解析器兼容 `acpFallbackNote` 标记与 `stream-json` 行）；409/499/504 绝不回退。测试与烟测必须使用临时假 ACP 脚本，禁止调用真实豆包模型。
- Agent 会话置顶：`mw_agent_session` 含 `pinned`（生效置顶）、`pin_manual`（本机手动改过）、`source_pinned`（最近一次读到的 Codex `threads.is_pinned`）三列，`database.mjs` 用 `ALTER TABLE` 兼容旧库；列表统一 `ORDER BY pinned DESC, updated_at DESC, id DESC`，行内与详情头部用 `.mw-agent-session-pin`（`<span role=button>`，不嵌套 button）切换。Codex 同步通过 `src/codex-sessions.mjs` 的 `loadCodexThreadPins`（只读、缺 `is_pinned` 列时返回空 Map）读取置顶：未手动改过时跟随 `is_pinned`（含 rollout 文件未变化的分支），`pin_manual=1` 时只更新 `source_pinned` 不改 `pinned`；`setAgentSessionPin`（IPC `mwAgentSessionPin`）负责手动置顶/取消及 `followSource` 恢复跟随，`upsertExternalSession` 冲突更新不触碰置顶列。
- Agent 会话本地表搜索与持续更新：「Agent 会话」进入页面、切回标签、搜索和点「刷新」只读本地 SQLite（`mwAgentSessions` 接收 `{query, agentType, pinnedOnly}` 走 SQL `LIKE ... ESCAPE '\'` 过滤，`snippetFor` 生成正文命中摘要），**不得**在进页面或「刷新」时自动调外部 CLI 同步；页面前端每 4 秒只查本地表并按签名对比决定是否重绘。外部增量同步由独立模块 `src/agent-session-syncer.mjs` 在 Electron 主进程定时执行（`syncAll({ notifySummary: false })`：只增量同步 Codex 文件/置顶与豆包 `--list` 元数据，不 `--export` 历史、不写成功通知到 `mw_notice`，`syncAll` 用单飞 Promise 防并发），间隔选项 `0/60000/300000` 存 `mw_setting: agent_sync:auto_interval_ms`（IPC `mwAgentSessionAutoSync`），可用 `AGENTHUB_AGENT_SYNC_INTERVAL_MS` 覆盖排程间隔。常驻搜索框不随列表重绘重建，支持中文输入法 composition 事件与 250ms 防抖。
- 会话详情实时过程、打断与本地消息保留：`mw_agent_message` 扩展 `kind`（默认 `chat`，另有 `progress`/`handoff`/`receipt`）与 `meta` JSON 列（`ALTER TABLE` 迁移）。所有 Hub 本地写入的交接卡、回执卡、进度卡与临时本地消息 `external_id` 必须以 `'local:'` 开头，否则重同步 rollout 会被清理；`syncAgentSessions` 与 `replaceSessionMessages` 重插本地行时必须保留原 `external_id`、`kind`、`meta`、`at` 与 `role` 并做 `role+body` 多重集去重。`runCliTurn`/`spawnTurn` 支持 `onEvent(line)` 行级回调、`idleTimeoutMs` 与无 shell 进程组中止；手动打断对外归一为 `status=499`（IPC `mwAgentSessionSend` 把 499 转成 `{interrupted:true}` 正常返回）。前端实时刷新只能调本地只读 IPC（`mwAgentSessions`/`mwAgentSession`/`mwAgentHandoffs`），不得调用 `mwAgentSessionOpen`（可能 `--export`）或 `mwAgentSessionsSync`（会 `--list`）；重绘须恢复 composer 焦点与光标。详情头部 `.mw-agent-session-detail-head` 为吸顶固定单行小字（`position: sticky; top: 0`，CSS Grid `auto minmax(0,1fr) auto` 三栏不重叠：左侧 `N 条`/短更新时间胶囊、中间类型胶囊 + 13px 省略号标题、右侧 `.mw-agent-session-detail-actions` 内 11px 置顶/刷新历史按钮；不渲染独立 cwd 行，cwd 与完整时间放头部 `title` 提示，窄屏 ≤900px 隐藏时间胶囊）；`.mw-agent-message` 内部不得出现 `<button>`/`<input>`/`<textarea>`（只读断言）；每条消息头部 `.mw-agent-message-head` 必须 `justify-content: flex-start` 左对齐（禁止 `space-between` 把名字顶到气泡中间），首个元素为身份胶囊（助手 `typePill(session.agent_type)`，用户/交接/回执用 `labelPill`，统一由 `desktop/mw/components/agent-type-pill.mjs` 导出并复用列表/详情的 `typePill`），时间 `<time>` 用 `margin-left: auto` 靠右，交接卡「查看目标会话」及交接/回执卡的「取消交接」「重试交接」操作项（`.mw-agent-action-btn`）统一使用 `<span role="button">`（不用 `<button>`）；交接卡的取消/重试按钮文案在失败/取消回执正文或按钮文字中出现时，烟测「重试交接」查找按具体卡片定位避免误点。
- `@` 交接与回执路由：`src/agent-handoff.mjs` 交接文档写 `<dataDir>/handoffs/<id>.md`（0600，不入 Git），内联 prompt ≤18500 字符；回执始终写回创建时固定的 `from_session`（`local:receipt-<id>` 幂等），`injectCli=true` 且源会话空闲可直聊时才把回执发给源会话 CLI 唤醒模型，失败/取消只写失败回执不唤醒模型防循环。`workdir` 留空时自动回退（`sourceSession.cwd` → 项目集根目录函数 `fallbackWorkdir` → `homedir()`，跳过不存在或根目录路径），显式传入不存在的目录则报 400。目标支持 `session`/`new`/`a2a` 三种 `kind`。
  - 交接取消/重试与 `@` 选择器约束：`cancel({id})` 无活动控制器但记录仍为 `running` 时兜底落库 `canceled`，取消回执文案统一「已取消交接，本轮执行已中止」；`retry({id})`（IPC `mwAgentHandoffRetry`）按原 `mw_handoff` 参数新建交接记录执行并保留原失败回执。Codex 写锁 409 在 `agent-session-chat.mjs` 直聊/交接层改写为关闭桌面标签页后重发/点「重试交接」或改派新建会话的指引（不含「解绑」「改绑 auto」字样），`codex-bridge-runner.mjs` 的桥接专属写锁文案不改以保留桥接「改绑 auto」按钮与测试契约。`handoff-composer` 弹层支持 ↑/↓（`.is-highlighted` 局部高亮不整树重绘）、Enter（排除 Shift/Ctrl/Meta）勾选保持打开、Esc/「取消」/外部点击关闭并保留 chips 与草稿，重开时 `_targetsAt=0` 强制后台刷新候选且 `_targetsInflight` 单飞去重；`mention-picker` 支持 ↑/↓、Enter、Esc 与外部点击关闭。
- A2A 与 Logo 安全约束：A2A 服务跑在 Electron 主进程（默认 `127.0.0.1:43820`，`AGENTHUB_A2A_PORT`/`AGENTHUB_A2A_TOKEN` 可配），必须校验 Host 为 `127.0.0.1:<port>` 且拒绝带 `Origin` 的请求；`tasks/cancel` 必须触发真实 `AbortController.abort` 杀进程组。Logo 展示优先用内置无文字内联 SVG（`desktop/mw/agent-logos.mjs`），胶囊 `textContent` 必须严格等于类型文字（Logo 内不含文本节点，烟测断言）；远程/图标 URL 一律经 `agent-logo-cache.mjs` 落盘缓存并返回 `data:` URL，CSP 仅设 `img-src data:`（不开放远程图片），Logo `<img>` 不得放进 `.mw-agent-message-body`。
- 数据库变更需兼容旧库：`mw_session.kind` 检查约束、`mw_wp.manager` 列与 `mw_invite.sessions` 列通过 `database.mjs` 的迁移补齐；旧 WP 无 manager 时仍回退到首次 `assign` 事件 actor；Agent 会话同步表（`mw_setting`、`mw_agent_session`、`mw_agent_message`）与 CLI 桥接表（`mw_cli_binding`、`mw_bridge_receipt`）使用 `CREATE TABLE IF NOT EXISTS` 兼容旧库。

## 项目集与后端行为约束

- 项目集 `root` 是项目集根目录；`mw_directory` 中不得出现根目录自身，读取、扫描、查询和渲染都要过滤。
- Agent 会话同步（Codex 本地文件）默认关闭，只能由用户显式开启；不要自动在启动、后台服务或测试中读取真实 `~/.codex/sessions` 或 `~/.codex/state_*.sqlite`。同步只保留 `user`/`assistant` 文本与合法光栅 `input_image` 图片附件（存 `meta.images`，不改写 `body` 去重键，单消息最多 4 张、单图 base64 ≤3,000,000 字符，PNG/JPEG/WebP/GIF 需过魔数校验、拒绝 SVG；`meta` 列持久化，重解析版本键 `agent_sync:codex:parser_version` 用于一次性补扫历史）、跳过系统/推理/工具调用并做脱敏，测试用 `AGENTHUB_CODEX_SESSIONS` 与 `CODEX_HOME` 指向临时虚构目录；限制最近 500 个文件与单文件 20 MB，且不修改 Codex 原文件。会话标题只读读取 `state_*.sqlite` 的 `threads.name`（缺省依次回退 `threads.title`、`sqlite/codex.db` 目录展示标题、首条非样板用户消息；跳过 `# AGENTS.md instructions`、`<environment_context>`、`<external_automation_run>`、`<heartbeat>`、`<turn_aborted>`、`Runtime-owned execution context` 等样板内容），通过 `loadCodexThreadTitleIndex` 按线程 `id` 与路径双索引查询，不得改写 Codex 数据库。同一 Codex 线程的多个 rollout 分段文件（文件名 `<线程UUID>.jsonl` 与 `<线程UUID>_<段UUID>.jsonl`）必须按 `codexThreadIdFromPath` 归组、按段起始时间升序合并并按消息 `externalId`（兜底 `role+at+text`）去重后整体写回，禁止逐段覆盖写回；文件未变跳过依据 `source_signature`（全部有效段路径+mtime+size 综合签名）与 `PARSER_VERSION`（当前 `'3'`），定向 `syncAgentSessions({paths})` 也必须扩展同线程全部段一起重算，超限段单独跳过不冻结其余段。Agent 会话消息正文使用只读 Markdown 富文本渲染（复用 `markdown-preview.mjs` 的 `renderMarkdownMessage`，保留换行），不执行原始 HTML、不打开链接；`markdown-editor` 编辑器/规则索引预览仍不加载图片（`renderMarkdownPreview` 只输出「图片：…」文本）。会话内图片（`meta.images` 画廊与正文 Markdown 图片槽 `.mw-md-image-slot`）统一由 `desktop/mw/components/message-images.mjs` 调 IPC `mwAgentSessionImage`（后端 `src/agent-image-cache.mjs`：本地路径按数据库会话自身 `cwd` 解析并经 `realpath`/大小/魔数校验，远程仅允许 `https:` 或本机回环 `http:` 并落盘缓存到 `<dataDir>/images/`）转为 `data:image/...` 后设置到 JS 创建的 `<img>` 上（SVG 允许预览但必须先经 `src/image-safety.mjs` 的 `sanitizeSvgText` 剥离 `<script>`/`on*` 属性/`foreignObject`/DOCTYPE/外部 href 引用与 `@import`，仅保留 `#锚点` 与声明式动画，靠 `<img>` 的 `data:image/svg+xml` 安全模式渲染，CSP `img-src data:` 不放宽）；图片型 Markdown 链接（如 `[Image](...png~tplv...)`，经 `isImageLinkSource` 判定）在会话消息里同样走 `.mw-md-image-slot` 预览，普通链接仍为 `.markdown-preview-link`；文本里的 `Path:`/`文件路径：`/反引号路径/独立行图片路径由纯函数 `desktop/mw/components/session-image-paths.mjs` 的 `extractImagePaths` 提取（最多 6 个，去重），经 `hydratePathImages` 加载并按最终 `dataUrl` 去重，无斜杠裸文件名加载失败静默移除；点击放大弹窗用挂在 `document.body` 的 `<dialog>`（不在 `.mw-agent-message` 内），消息卡内仍不得出现 `<button>`/`<input>`/`<textarea>`。
- 企业微信会话通道：`src/mw/wecom.mjs` 在同一 SQLite 中持久化“12 位消息编号 → 已收录 Codex 会话”，按白名单群/成员及引用消息编号去重路由；`src/wecom-channel.mjs` 负责群推送和官方智能机器人长连接；`src/wecom-delivery.mjs` 在会话空闲时通过 `agentChat.sendMessage` 投递新一轮，写入会话前忙时排队，投递中出现 409 或其他不确定失败均落状态待核对且不盲重试；`src/wecom-local-server.mjs` 仅在显式配置独立令牌后监听 loopback，外发请求立即返回、收件箱按会话查询。不得把企微群回复视为内置工具审批，也不得自动读取普通未 @ 机器人的群消息。测试使用假 SDK 与虚构凭据，不发送真实群消息。
- 本机接口只监听 loopback，遵循 `AGENTHUB_HOME`；凭据仅存本机开发配置，不写入任务、聊天、仓库、日志或命令参数。
- 派发、交接、验收、需求拆解、对话、上报只做真实状态记录；界面保存成功不代表对方客户端已读或已执行。不要伪造自动唤醒、自动接收或自动执行业务。
- Agent 会话未读提醒口径：未读数 = `mw_agent_message` 中 `role='assistant' AND seq > mw_agent_session.last_read_seq` 的条数；游标持久化且单调递增，首次导入默认全部已读（仅 10 分钟内有助手新回复的收录会话保留末条未读）。一级菜单 `agentSessions` 角标由 `shell.mjs` 的 `refreshAgentSessionsBadge()` 维护；「只看未读」与「全部已读」固定放在列表小标题栏 `.mw-agent-pane-tools` 内，不要塞回顶部单行工具栏以免挤压搜索框或撑成两行。
- 任何会读取/写入用户目录或文件的接口都要校验路径、符号链接、大小限制（`AGENTS.md` 读取/保存上限 256 KiB）并给出明确错误提示。

## 开发流程（必须遵守）

1. **先建工作树**：新任务或代码改动在 `~/worktrees/wt-agenthub-desktop-<功能名>` 中进行，分支从当前 `main` 切出；主工作树 `/Users/binny/workspace-sdd/agenthub-desktop` 保持在 `main`，不要在主干直接试错。
2. **安装依赖不复用污染**：工作树没有 `node_modules` 时可临时 `ln -s /Users/binny/workspace-sdd/agenthub-desktop/node_modules node_modules`；提交前删除软链接，并确保 `desktop/generated/` 等构建产物未入库。桌面安装包用 `electron-builder`（配置在 `package.json` 顶层 `build`，图标 `build/icon.png` 入库，`dist/` 与 `out/` 不入库）；打包前必须执行 `npm run build` 保证 `desktop/generated/` 进入 `app.asar`；GitHub Actions workflow 位于 `.github/workflows/desktop-release.yml`，默认未签名构建，手动触发或推 `v*` tag 触发。
3. **小步提交**：每完成一个可验证的小步就提交到功能分支，提交信息用简洁中文说明用户可见变化，例如「Agents 列表增加斑马线与悬停行高亮」。
4. **测试通过再合并**：至少运行 `npm test` 与 `npm run test:desktop`；改动 UI 时同步增加或更新 `checks/smoke/` 断言，并重新生成 `docs/修复记录/assets/` 对应截图。通过后在主工作树 `git merge --ff-only <功能分支>` 合入 `main`。
5. **不改写历史**：不要 `git reset --hard`、不要强推、不要覆盖他人分支或在其他工作树中做跨任务改动；合并前先确认 `main` 未被其他会话推进（被推进时先 rebase/同步功能分支并重跑测试）。
6. **不虚报完成**：测试失败先定位根因，修复后再跑；无法完成时如实说明阻塞与影响范围。

## 测试与验收

- 单元测试：`npm test`，覆盖 `test/` 下 daemon / 演练 / Markdown 编辑器 / 项目集 / 线程 / 项目索引 / 项目根逻辑。
- 桌面冒烟：`npm run test:desktop`，使用独立临时 SQLite 与 Electron 实例；会通过 CDP 验证真实布局、IPC、按钮、悬停状态和流程。测试中不得写系统剪贴板、不得访问厂商客户端或真实仓库；CLI 桥接烟测使用临时假 CLI（`AGENTHUB_CODEX_CLI` / `AGENTHUB_DOUBAO_CLI`），不调用真实 Codex 或豆包。
- UI 改动必须验证真实渲染效果：标题/统计/刷新是否同排、固定头部滚动行为、长列表滚动、悬停/聚焦高亮、斑马线、空状态样式、窄屏是否溢出。必要时在独立 `AGENTHUB_HOME` 下截图目视检查。
- 截图放 `docs/修复记录/assets/日期-简短名称.png`，文件名与修复记录对应；截图应使用临时虚构数据，不包含真实客户/仓库路径。
- 涉及真实豆包联调时只在用户明确要求下运行 `npm run test:desktop -- --live-doubao`，默认测试不联网、不启动豆包。

## 文档与修复记录

- 项目文档统一放 `docs/` 下按用途分类；操作类备忘录放 `docs/备忘录/`，修复记录放 `docs/修复记录/`。
- 修复 bug 后必须新增或更新 `docs/修复记录/日期-简短标题.md`，并在 `docs/修复记录/README.md` 登记；记录至少包含：症状、根因、改动、验证、风险与回滚。有报错页、落地页或后台配置截图时附在 `docs/修复记录/assets/` 并在文中引用。
- 用户可感知的行为变化同步更新 `README.md`；新增或调整架构/工作流约束时同步更新本 `AGENTS.md`。
- 待办任务记录到 `docs/待办/` 并在 `docs/待办/README.md` 维护索引与进展（当前项目尚未建立待办目录时，需要时再创建，不要散落在工作区根目录）。

## 数据与隐私

- 不把令牌、`credentials.json`、真实仓库私有信息、客户数据或真实业务记录写进代码、注释、测试夹具、任务描述或提交历史。
- 测试和演示使用虚构样例与临时目录；需要分享任务卡/提示词时先提醒用户核对可外发范围。
- 改动涉及 `AGENTHUB_HOME` 下已有数据时优先向后兼容，数据库结构变更要有迁移/容错处理并在测试中覆盖重启或旧数据场景。
