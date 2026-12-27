// AgentHub 项目介绍、使用指南与版本记录数据
// 数据结构约定见 portal/README.md，新增其他项目时复制本文件修改即可。
window.PORTAL_PROJECTS = window.PORTAL_PROJECTS || {};
window.PORTAL_PROJECTS.agenthub = {
  slug: 'agenthub',
  name: 'AgentHub',
  repoUrl: 'https://github.com/cotton1216/agenthub-desktop',
  hero: {
    slogan: '统一管理 Codex、豆包、WorkBuddy、如意的本机多智能体协作中枢',
    desc: '把散在不同客户端里的 AI 智能体收拢到同一个工作台：只读同步真实会话、文件变更实时上屏、随时直聊或跨智能体 @ 交接。数据保存在你的电脑本地，扫码就能把整套工作台装进口袋。',
    badges: [
      { text: '桌面端 v0.1.2', type: 'blue' },
      { text: 'Android v1.3.9 (215)', type: 'green' },
      { text: 'Node.js ≥ 22.13', type: '' },
      { text: '支持 macOS / Windows / Android / iOS', type: 'purple' },
    ],
    banner: 'assets/hero-portal.png',
    ctas: [
      { text: '下载 Android 安装包', href: 'https://ah-relay.kfxh.work/dl/AgentHub-Native-1.3.9.apk', style: 'light', external: true },
      { text: '查看使用说明', to: 'guide', style: 'outline-light' },
      { text: 'GitHub 仓库', href: 'https://github.com/cotton1216/agenthub-desktop', style: 'outline-light', external: true },
    ],
  },
  features: [
    {
      icon: 'assets/logo-codex.png', title: '多智能体统一会话视图',
      desc: 'Codex、豆包、WorkBuddy、如意的本地历史会话统一汇入 Hub 会话库，展示各智能体官方真实 Logo。默认搜标题/目录、电脑端开启正文索引后可全文搜聊天正文，支持类型筛选、只看置顶与未读红点角标。',
    },
    {
      icon: 'assets/logo-doubao.png', title: '原生气泡与流式语音输入',
      desc: 'Android 原生 Kotlin 客户端（非 WebView 套壳）：我的消息与时间靠右、气泡随内容自适应宽度；语音说话实时转文字进输入框，确认后再发送。',
    },
    {
      icon: 'assets/logo-workbuddy.png', title: '写锁自动落盘分支代跑',
      desc: '桌面 Codex 标签页占着写锁也不用你手动去关。Hub 自动落盘正式持久分支（原名 · 手机分支）代跑，产出在桌面侧边栏同样可见。',
    },
    {
      icon: null, glyph: 'sync', title: '文件监听与秒级同步',
      desc: 'Codex 会话目录文件监听配合增量同步，多段上下文压缩文件自动归组合并，超 20MB 超长会话也能正常解析最近消息。',
    },
    {
      icon: 'assets/logo-ruyi.png', title: '会话内 @ 交接与标准 A2A',
      desc: '在任意会话里 @ 其他智能体即可交接任务，自动携带工作目录、相关文档与压缩历史摘要，回执精准路由回原会话，内置标准 A2A 服务端与客户端。',
    },
    {
      icon: null, glyph: 'shield', title: '本机存储与加密公网中继',
      desc: '会话主库只存本机 SQLite（~/.agenthub）。外网连接由电脑主动出站建立加密隧道，公网中继只做实时透传、不落盘保存聊天内容。',
    },
  ],
  galleries: [
    {
      id: 'desktop', label: '桌面端（浅色 / 深色）',
      items: [
        { title: '深色主题', sub: 'Linear 石墨深色 + 下划线类型 Tab + 中性类型胶囊', src: 'assets/desktop-dark.png' },
        { title: '浅色主题', sub: '纸感浅灰画布 + 品牌靛蓝强调 + 官方 Logo 会话列表', src: 'assets/desktop-light.png' },
      ],
    },
    {
      id: 'mobile', label: '原生 Android 移动端',
      items: [
        { title: '会话列表（v1.3.9 实拍）', sub: '下划线 Tab 跟手滑动切换、单指示器联动、本地缓存秒显与官方 Logo', src: 'assets/mobile-sessions.png' },
        { title: '聊天详情（v1.3.9 实拍）', sub: 'Codex 模型/推理强度切换、长规划折叠与悬浮回到底部', src: 'assets/mobile-detail.png' },
      ],
    },
  ],
  downloads: [
    {
      platform: 'Android（原生 Kotlin）', featured: true, badge: '推荐 · v1.3.9',
      desc: 'Android 8.0 及以上可用。全新 Linear 下划线筛选与品牌图标，支持左右滑切会话类型、App 内检查更新并保留配对信息。',
      link: 'https://ah-relay.kfxh.work/dl/AgentHub-Native-1.3.9.apk',
      linkLabel: '下载 AgentHub-Native-1.3.9.apk',
      sha256: 'e541a6190fb1bffbfbbb5ecc09948631a73033f177325eeb99bc93c951526e85',
    },
    {
      platform: '桌面端（macOS / Windows）', featured: false, badge: 'v0.1.2',
      desc: '可在 GitHub 仓库 Actions 页手动运行「桌面安装包构建」下载安装包（保留 30 天），或用源码 npm ci && npm run desktop 直接运行。',
      link: 'https://github.com/cotton1216/agenthub-desktop/actions',
      linkLabel: '前往 GitHub Actions 获取安装包',
    },
  ],
  faq: [
    {
      q: '首次安装 Hub，会自动扫描本地已安装的智能体客户端吗？',
      a: '会自动扫描（默认开启），但要分清四件事：① 扫描发现：桌面启动和新建项目集时自动检查本机 CLI 可执行文件与 .app 包是否存在，不启动也不唤醒第三方客户端；② 自动登记会话：只对 Codex CLI 和豆包 CLI 自动在当前项目集下建管理/工作会话并预绑定 auto 新线程（首次发消息才创建真实会话，不占桌面写锁）；③ 历史会话同步：「Agent 会话」页的 Codex 本地文件同步默认关闭，需要手动点「启用 Codex 同步」；④ 启动桥接收发：仍需手动点「启动桥接」。Claude Code、CodeBuddy、WorkBuddy 桌面应用等会被扫描展示在「本机检测到」里，但暂不自动创建桥接会话。',
    },
    {
      q: 'Hub 会把我的本地智能体会话上传到云端同步吗？',
      a: '不会上传到云端存档。会话主库只存在你电脑的本地 SQLite（~/.agenthub）。公网中继 ah-relay.kfxh.work 只是加密 WebSocket 隧道：手机外网请求时，数据实时从电脑本地库经隧道返回，中继服务器不写数据库、不落盘保存聊天消息。电脑关机离线时手机会提示「桌面不在线」，不会返回云端缓存的旧数据；电脑重新上线后手机从电脑本地库补拉。',
    },
    {
      q: '不同智能体的历史会话同步逻辑一样吗？',
      a: '目前支持四家：① Codex 走本地 rollout 文件增量解析（文件监听 + 定时同步，多段合并，超 20MB 读尾部，保留最近 400 条），可在 Hub 直接对话；② 豆包列表通过 doubao --list --limit 100 --cursor 游标分页拉取最近 300 条（可用 AGENTHUB_DOUBAO_LIST_PAGES 调整），正文在每次同步时自动对「无正文或源 updatedAt 有新进展」的会话小并发执行 doubao --export 增量补齐，打开会话也会按新鲜度自动刷新（无需手动点刷新历史），消息时间按会话最后活跃时间向前单调排列；③ WorkBuddy 读 ~/.workbuddy/workbuddy.db 未删且有本地 jsonl 正文的会话，推理摘要随消息 blocks 存储（详情可折叠展开），工具调用/结果独立入工具块旁表（详情「工具块」开关按需查看，不混入聊天正文）；④ 如意读 ~/.xianxingtong/sessions 下多帧 zstd 压缩的 session.v4.jsonl.zstd，聊天流只保留真人输入与助手文本（排除时间上下文/技能目录注入，且默认过滤 chat-import 导入暂存会话），工具调用与推理块同样按 blocks 模型旁路存储可展开查看。同步侧采用双节奏：桌面每 20 秒执行「热会话增量同步」（优先刷新最近 10 分钟活跃会话与豆包最新更新的少量会话），后台周期同步（默认 1 分钟）继续分批补齐历史正文。这四家列表、搜索、正文查看、Logo 筛选、最新正文摘要预览与「隐藏空会话」开关在桌面与手机（原生 1.3.8+）同步可见；如意（DeepSeek Harness/dsh 二开）已支持在 Hub 内直接对话（默认 dsh ACP 常驻通道、启动失败自动回退 headless，自动复用如意账号与模型网关），WorkBuddy 暂不支持直接直聊，仍可通过「@ 智能体交接」交给 Codex、豆包或如意执行。注意：这里同步的是豆包 CLI（跨目录未归档任务会话）与各家桌面工作会话，不是豆包手机/网页普通聊天 App 的云端闲聊历史。',
    },
    {
      q: '为什么我在 Codex 桌面打开的标签页发消息不回复？',
      a: 'Codex 对同一线程实行单写者锁，且「仅切走标签页不会释放写锁」。现在 Hub 默认会自动落盘正式持久分支（原名 · 手机分支）代跑，通常无需手动关标签页。如果仍遇到锁报错，可在桌面端点「重试」，避免使用「解绑」（解绑会删掉桥接回执索引）。',
    },
    {
      q: '手机端 App 的「检查更新」更新渠道是什么？为什么之前提示已是最新版本？',
      a: '更新渠道是自建静态清单 https://ah-relay.kfxh.work/dl/native-android-version.json（而非 GitHub Release，因为仓库是私有的）。客户端读取清单里的 versionCode 与 apkUrl 比对。v1.1.0~1.3.1 期间曾因发布脚本字段误写为 url 导致旧包检测异常，v1.3.2 起客户端已加固兼容（兼容 url 与数组更新日志字段），后续更新恢复正常。',
    },
  ],
  guide: [
    {
      id: 'install', title: '安装与启动',
      blocks: [
        { type: 'p', text: 'AgentHub 由「桌面端 Hub（Electron）」和「手机原生 App」组成。所有会话与凭据默认保存在电脑用户目录下的 ~/.agenthub（Windows 为 C:\\Users\\<用户>\\.agenthub）。' },
        { type: 'h3', text: '1. 安装 Android 手机端' },
        { type: 'p', text: '直接下载公网安装包并安装到手机（支持 Android 8.0+）：' },
        { type: 'linkbox', text: '下载 AgentHub-Native-1.3.9.apk（公网直链）', href: 'https://ah-relay.kfxh.work/dl/AgentHub-Native-1.3.9.apk' },
        { type: 'callout', tone: 'success', title: '覆盖安装保留配对', text: '已装过旧版原生 App 的设备可直接覆盖安装 1.3.9（或在 App 内「我的 → 检查更新」直接升级），已配对的信息会保留，无需重新扫码。' },
        { type: 'h3', text: '2. 安装或运行桌面端' },
        { type: 'steps', items: [
          { title: '下载安装包（macOS / Windows）', desc: '在仓库 GitHub Actions 页手动运行「桌面安装包构建」工作流，运行完成后在页面底部 Artifacts 下载（保留 30 天）。或推送 v* 标签自动打包并创建 Release。' },
          { title: '源码方式直接运行', desc: '本机已装 Node.js 22.13+ 时，克隆仓库执行 npm ci && npm run desktop 即可。' },
          { title: '首次打开拦截处理', desc: '当前安装包未配置商业代码签名。Windows SmartScreen 点「更多信息 → 仍要运行」；macOS 右键应用选「打开」或在「系统设置 → 隐私与安全性」点「仍要打开」。' },
        ] },
      ],
    },
    {
      id: 'pair', title: '手机扫码配对（局域网与公网）',
      blocks: [
        { type: 'steps', items: [
          { title: '打开电脑桌面端「📱 手机接入」', desc: '桌面顶栏点击「手机接入」按钮，弹窗里会并排展示两个二维码与复制链接。' },
          { title: '选择连接方式扫码', desc: '手机与电脑在同一 Wi-Fi 下：扫左侧「同一 Wi-Fi 扫码 · 直连最快」，延迟最低不走公网；在外使用 4G/5G 或其他网络：扫右侧「外网 / 出差扫码 · 经公网中继」。' },
          { title: '原生 App 扫码连接', desc: '在 App 首屏点击「📷 扫码配对」扫描二维码（也可复制配对链接粘贴进输入框后点「连接并配对」）。配对成功后自动进入会话列表，右上角显示「● 桌面在线」。' },
        ] },
        { type: 'callout', tone: 'info', title: '配对安全机制', text: '一次性配对码 5 分钟过期且用后作废；配对成功后手机持有独立 mobileToken。在电脑弹窗「已配对手机」里可随时吊销某台设备，吊销立即生效并踢下线。' },
        { type: 'h3', text: '手动粘贴配对链接格式' },
        { type: 'code', lang: 'text', text: '# 局域网直连（手机与电脑同一 Wi-Fi）\nhttp://<电脑局域网IP>:43821/?pair=<一次性配对码>\n\n# 公网中继（外网可用）\nhttps://ah-relay.kfxh.work/?pair=<一次性配对码>&deviceId=<宿主ID>&hostWs=wss%3A%2F%2Fah-relay.kfxh.work%2Fws%2Fmobile' },
      ],
    },
    {
      id: 'sync', title: '本地智能体发现与同步机制',
      blocks: [
        { type: 'p', text: '首次安装时 Hub 默认开启本机智能体扫描，但扫描、会话接入、历史同步、桥接收发是四个独立环节。了解它们的边界可以避免「为什么扫到了但没消息」的疑惑。' },
        { type: 'table', headers: ['环节', '默认状态', '具体行为'], rows: [
          ['扫描本机智能体', '开启', '只检查 CLI 可执行文件与 .app 应用包路径，不启动第三方客户端，不读取历史会话'],
          ['自动登记桥接会话', '开启（按项目集）', '新建/打开项目集时自动为 Codex CLI、豆包 CLI 建「管理会话 + 工作会话」并绑定 auto 独立新线程'],
          ['Agent 会话历史同步', '关闭', '需在「Agent 会话」页显式点击「启用会话同步」后才开始读取本地会话（Codex/豆包/WorkBuddy/如意四家共用同一开关）'],
          ['CLI 桥接收发', '关闭', '需到「Agent 团队」点「启动桥接」后才开始自动处理收到的消息'],
        ] },
        { type: 'h3', text: '不同智能体的同步策略差异' },
        { type: 'list', items: [
          'Codex：基于本地 rollout .jsonl 文件只读增量同步，配合 350ms 防抖文件监听与后台周期同步（默认 1 分钟，可选 5 分钟或暂停）；多段文件合并去重，超 20MB 大文件自动读头部元数据 + 尾部 8MB 内容，单会话最多保留最近 400 条并做密钥脱敏。',
          '豆包：列表通过只读 doubao --list 游标分页同步最近 300 个未归档会话元数据；正文在每次同步时对「本地无正文或源 updatedAt 有推进」的会话以并发 3、单轮最多 24 个自动 doubao --export 补齐（空会话 24 小时内不重复探测）。打开会话时若发现源会话有新消息也会自动刷新正文，无需手动点「刷新历史」。受 --export 格式限制无逐条时间戳，消息时间按会话最后活跃时间向前单调排列保证顺序稳定。',
          '直聊执行通道：Codex 统一走常驻 codex app-server（用完每轮释放写锁，同线程串行互斥）；豆包优先常驻 doubao acp serve（ACP 协议），云端会话不在本机 ACP 索引时自动回退 CLI --resume；如意（dsh 二开）优先常驻 dsh --profile acp（ACP v1，session/resume 续接同一 sessionId，每轮结束 session/close 释放会话锁），ACP 启动失败自动回退 dsh --profile headless --json 一次性通道。',
          'WorkBuddy / Codex / 如意：工具调用与结果按统一 blocks 模型解析后存独立工具块旁表（详情「工具块」开关可展开时间线卡片），推理摘要挂在消息 meta.blocks 中折叠展示；工具参数/输出脱敏截断，且永不进入正文全文搜索索引。',
          '如意（如意AI.app / xianxingtong，DeepSeek Harness/dsh 二开）：历史只读 ~/.xianxingtong/sessions 下 session.v4.jsonl.zstd 多帧压缩流，过滤 runtime-context / skill-catalog 等注入噪音，仅保留真人输入与助手正文（工具/推理块按 blocks 旁路存储）；直聊时从 profiles/desktop/cordis.patch.yml 提取 llm-pi-ai 与 agent-default-model 段生成精简 --patch（指向 ai.thchengtay.com 网关），API Key 从 .credentials.yaml 的 ai-server-account 记录读取并以 AI_SERVER_API_KEY 注入子进程，Hub 不保存账号密码，凭据失效时提示重新打开如意登录。',
          'WorkBuddy：只读 ~/.workbuddy/workbuddy.db 与本地 projects/*.jsonl 增量同步，跳过云端未落盘与已删会话，工具调用与推理块按 blocks 存储；无公开 CLI/ACP，本期不支持直接直聊，仅支持 @ 交接给 Codex/豆包/如意。',
          '端侧可用性：WorkBuddy 会话在手机与桌面只读展示并支持筛选、搜索、刷新历史与 @ 交接；如意会话支持直接输入直聊——Android 原生发送本就无类型白名单，桌面/中继后端更新后旧版 APK 即可发送（iOS 专属「如意」筛选 Tab 随 GitLab Runner 新版出包，旧包在「全部」Tab 也可发送；手机浏览器 H5 需随构建/OTA 更新）。',
        ] },
        { type: 'callout', tone: 'warn', title: '修改了 Agent 绑定后重启又复活？', text: '如果你手动删除或改名过某个自动接入的适配器分组，Hub 会记住你的手动调整，重启时不会自动重新创建；需要补回时可到「Agent 团队 → 本机智能体自动接入」手动点「立即扫描并接入」。' },
      ],
    },
    {
      id: 'daily', title: '日常使用技巧',
      blocks: [
        { type: 'list', items: [
          '聊天与语音：手机详情页底部点左侧麦克风，说话内容实时转成文字填入输入框（不会自动发出），确认文字无误后点蓝色「发送」。任务执行中输入栏会出现「打断」按钮，可立即中止当前回合并保留已生成内容。',
          '展开卡片不会自动折叠：进度卡、定时统筹指令卡点开「展开」后，后台定时刷新不会把它折回去；指令卡的展开/收起按钮在卡片右上角。',
          '写锁无感代跑：桌面 Codex 标签页开着不用关，手机发消息后若遇写锁会自动在「原名 · 手机分支」下继续执行，产物在桌面侧边栏同样可见。',
          '@ 智能体交接：桌面详情输入框输入 @ 或点「@ 智能体交接」，可勾选其他已有会话、新建独立 Codex/豆包会话或外部 A2A 智能体，并选择是否携带压缩历史与回执。',
          '未读与置顶：未读会话有红点角标，点进去查看后自动清零。会话行右侧 📌 可手动置顶，手动置顶优先级高于后台同步。',
          'App 内检查更新：手机「我的 → 检查更新」或进入时的自动检测会从公网 OTA 清单获取最新 APK，自动下载并校验 SHA-256 后调起系统安装器。',
        ] },
      ],
    },
    {
      id: 'guide-faq', title: '常见问题（FAQ）',
      faqRef: true,
      blocks: [],
    },
  ],
  releases: [
    {
      version: 'v1.3.9 (215)', date: '2026-12-27', tag: '当前最新', type: 'green',
      title: '移动端五大体验升级：模型/推理强度切换、丝滑滑切、回到底部、本地缓存增量与模型探测集成',
      items: [
        'Codex 会话手机端切换模型与推理强度（原生 Android / H5 / iOS 全支持）：后端通过 Codex app-server model/list 拉取模型目录与各模型真实 efforts 档位动态展示（如部分模型仅 low/high 两档），切换后从下一轮对话生效；非 Codex 会话不显示模型条，豆包 ACP 不支持 set_model。',
        '会话列表顶部 Tab 左右滑动切换全面丝滑化：手指拖动列表容器跟手位移（首尾 0.22 阻尼、中间 0.88）+ 单个下划线指示器实时插值，松手过阈值平滑滑切、未达阈值回弹；切 Tab 先读本地缓存秒显再后台刷新。',
        '规划详情回到底部与长规划阅读体验：详情页新增悬浮「↓ 回到底部」胶囊（带新消息提示），点击平滑滚回底部；长自动规划卡正文超 360 字默认折叠为 120dp 预览可一键展开/收起；用户离开底部阅读时后台增量刷新保持原滚动位置不再强行拽到底部。',
        '移动端会话本地缓存与增量同步（原生 Android / H5 / iOS）：会话列表与详情先秒显本地缓存再拉网络，详情按 fromSeq（overlap 50 条）增量拉取并原地合并更新 progress 卡片，缺口自动补全量；详情后台刷新指纹去重保留输入框光标，同时兼容主干思考摘要与工具块开关。',
        '集成 ai-model-prober-android 核心能力到原生 Android「我的 → 模型探测与可用性校验」：支持配置 OpenAI 兼容网关拉取模型列表、真实推理 SSE 首包校验、并发批量校验/取消/单条重试（401/403 自动中止整批，404 判不可用，非只看模型列表）；API Key 仅用 Android Keystore AES-256-GCM 加密存本机私有 SQLite 不上传不经 RPC；实测可用模型自动回填到会话模型选择器。',
        '发版说明：本版融合 origin/main 已上线的 1.3.8 执行治理与 blocks 模型（避免版本回退，versionCode 升至 215 / versionName 1.3.9），已合并并解决详情渲染与 RPC 白名单冲突；模型探测页按范围取舍内置在原生 Android，iOS 本轮含模型切换/滑切/缓存/回到底部四项能力。',
      ],
    },
    {
      version: 'v1.3.8 (214)', date: '2026-12-27', tag: '上一版', type: 'blue',
      title: '融合 Antumi 与 Orca 执行治理：发送排队续跑、独立 worktree 隔离与状态机收口',
      items: [
        '借鉴 Antumi「先起后发 + 状态机收口」（全部自研，不复制 AGPL 代码）：新增幂等 continueConversation 与结构化错误码 chat-busy / chat-not-running（IPC 与远程 RPC 全链路透传 code/status）；mw_wp 状态规则收口到纯函数 src/task-state.mjs，后端门禁与计划页按钮共用同一真源。',
        '忙时持久发送队列（mw_agent_send_queue）：会话上一条还在跑时新消息可排队（桌面与 Android 默认开启 queue），入队时不伪造已发消息；当前回合结束后按 FIFO 自动续跑，外部总线忙时 5 秒退避重试，App 重启后自动恢复未执行队列；桌面输入框上方展示排队横条并可一键取消。',
        '@ 智能体交接支持「独立工作树隔离执行」（Git worktree）：发起前校验仓库干净（untracked 也算脏，脏仓库报 repo-dirty 拒绝且不留半截交接记录）；每个交接目标在 ~/worktrees/wt-<仓库>-<功能>-<id> 下独立分支执行，回执卡附变更统计，卡片提供「🌿 工作树与变更」弹窗查看文件清单与 diff，并按安全判据清理（永不 --force、分支保留、未合并提交拒绝删目录；清理仅桌面本地开放）。',
        '原生 Android 1.3.8 (214)：文字与语音发送默认开启排队续跑，入队后状态栏与 Toast 明确提示排队位置。',
      ],
    },
    {
      version: 'v1.3.7 (213)', date: '2026-12-27', tag: '历史版本', type: 'blue',
      title: '借鉴 Orca：统一 Journal blocks 模型与本机正文全文索引授权开关',
      items: [
        '统一 blocks 内容块模型：Codex、WorkBuddy、如意的推理摘要写入消息 meta.blocks（详情默认折叠「思考摘要」，桌面与 Android 均可点开）；工具调用与工具结果单独存工具块旁表，不污染聊天流与 message_count。',
        '桌面与原生 Android 1.3.8 详情头部新增「工具块」开关：开启后按时间序把工具调用/结果渲染为可折叠卡片（默认只显摘要，点击展开全文，错误标红），后台轮询刷新不丢失展开状态。',
        '本机正文全文搜索索引授权开关（默认关闭，借鉴 Orca AI Vault Search opt-in）：未授权时只搜标题/目录/ID 且不建任何正文索引；桌面搜索行点「正文索引」开启后才创建独立 SQLite FTS5 索引文件（trigram 分词支持中文），只索引用户与助手聊天文本、绝不索引工具输出；关闭授权立即删除索引文件。',
        '隐私边界：正文索引开关只在电脑桌面本地暴露，远程/手机 RPC 白名单不含该方法（远程调用直接拒绝）；手机端搜索自动跟随电脑端授权状态并给出提示。',
      ],
    },
    {
      version: 'v1.3.6 (212)', date: '2026-12-27', tag: '功能更新', type: 'blue',
      title: '借鉴 Orca：隐藏空会话、正文摘要预览与 20 秒热会话同步',
      items: [
        '借鉴 Orca「Hide empty sessions」：桌面与原生 App 均新增「隐藏空会话」开关（默认开启，记忆本机偏好），过滤正文为 0 条的占位会话，勾选状态可一键切换查看全部。',
        '会话列表第二行直接展示最新一条正文摘要（压缩空白、截断 80 字），无需逐个点开即可辨认会话内容，桌面与手机端同步生效。',
        '桌面新增 20 秒热会话增量同步（AGENTHUB_HOT_SYNC_INTERVAL_MS 可调，0 关闭）：只拉豆包第 1 页最新会话并优先补导有源时间推进的少量会话，同时增量扫最近 10 分钟内有文件改动的 WorkBuddy / 如意本地会话；全量同步运行时自动让路，不刷消息中心通知。',
      ],
    },
    {
      version: 'v1.3.5 (211)', date: '2026-12-27', tag: '同步增强', type: 'blue',
      title: '豆包会话正文自动增量同步与时间顺序修复',
      items: [
        '修复豆包大量会话只同步标题、点开空白（此前 108 个中 97 个无正文）的问题：后台每次同步自动小并发补齐缺失正文（单轮最多 24 个，自动分批跑完）。',
        '豆包列表改游标分页默认拉最近 300 条，突破原硬编码 100 条上限。',
        '外部在豆包继续聊天后，Hub 同步或手机重新打开会话会按源 updatedAt 自动拉取最新正文，不再一直停在首次缓存的旧内容。',
        '修复豆包历史消息时间全显示成同一拉取时刻的问题，按会话最后活跃时间向前单调排列。',
      ],
    },
    {
      version: 'v1.3.4 (210)', date: '2026-12-27', tag: '跨端接入', type: 'blue',
      title: 'WorkBuddy 与如意桌面会话历史同步上线',
      items: [
        '统一会话中心正式接入 WorkBuddy 与如意（如意AI.app / xianxingtong）本地历史会话：桌面与手机均可查看正文、搜索、按类型筛选。',
        '支持「如意」独立筛选胶囊与横滑切换；WorkBuddy / 如意会话详情支持「刷新历史」与空缓存自动加载兜底。',
        '只读解析不改第三方数据：多帧 zstd 解压、注入上下文与工具调用噪音过滤、密钥脱敏、签名增量同步（未变化会话不重复读取正文）。',
      ],
    },
    {
      version: 'v1.3.3 (209)', date: '2026-12-27', tag: '列表与交互', type: 'blue',
      title: '会话列表胶囊化改版 & 横滑切 Tab & 按住说话',
      items: [
        '会话列表头像去彩圈、置顶与手机分支改为第二行胶囊、新增类型胶囊；顶部筛选 tab 支持在列表或标签栏左右滑动切换。',
        '长回复气泡撑满可用宽度、短气泡紧凑；语音改为微信式按住说话：松手发送、左滑取消、右滑转编辑。',
      ],
    },
    {
      version: 'v1.3.2 (208)', date: '2026-12-27', tag: '稳定性', type: 'blue',
      title: '各智能体接入官方真实 Logo & OTA 脚本加固',
      items: [
        '桌面端与移动端接入 Codex、豆包、WorkBuddy、如意的官方真实 Logo（从本机客户端图标与官方图标库提取，统一 256×256 圆形白底头像）。',
        '内置官方 Logo 本地资源，即使无 iconUrl 也能按智能体类型展示对应图标；会话列表头像与聊天气泡头像同步换新。',
        '客户端检查更新兼容旧的 url 字段与数组形式更新日志；修复 OTA 发布脚本权限、User-Agent 与 macOS mktemp 模板兼容问题。',
      ],
    },
    {
      version: 'v1.3.1 (207)', date: '2026-12-27', tag: '稳定性', type: 'blue',
      title: '修复展开卡片被自动折叠 & OTA 清单字段修复',
      items: [
        '修复消息展开后被后台刷新自动折叠的问题：展开状态按会话 ID + 消息 ID 持久记忆，心跳与进度重绘不再重置。',
        '指令卡「展开 / 收起」移至顶部 meta 行右侧，减少误触。',
        '修复 OTA 线上清单字段名从 1.1.0 起误写为 url 导致 App 内检查更新报「已是最新版本」的问题，线上清单恢复标准 apkUrl 格式。',
      ],
    },
    {
      version: 'v1.3.0 (206)', date: '2026-12-26', tag: '交互改版', type: 'orange',
      title: '微信式聊天气泡、输入框焦点治理与流式语音输入',
      items: [
        '用户消息靠右：蓝色圆头像 + 右对齐「我 + 时间」+ 浅蓝气泡严格按内容自适应宽度（wrap_content，上限约屏宽 72%）；智能体消息靠左白气泡。',
        '定时统筹指令折叠为小卡带头像左对齐；输入栏改为左麦克风、圆角输入框、发送与最右 ＋ 布局。',
        '接入原生 SpeechRecognizer 流式语音转文字进输入框（不自动发送），失败自动回退系统听写弹窗。',
        '修复输入框偶发无法输入与键盘焦点问题：移除全量重绘抢焦、未变化不重绘、正文长按复制。',
      ],
    },
    {
      version: 'v1.2.3 (205)', date: '2026-12-26', tag: '写锁与同步', type: 'purple',
      title: 'Codex 写锁落盘正式持久分支 & 超 20MB 长会话同步',
      items: [
        'Codex 写锁冲突代跑改为落盘正式持久分支（原名 · 手机分支），在桌面 Codex 侧边栏可见，同原线程优先复用同一分支。',
        '修复超 20MB 的 Codex 长会话被跳过导致手机端收不到同步的问题：改为头部元数据 + 尾部 8MB 窗口解析。',
      ],
    },
  ],
};
