# 原生 Android 会话列表改 QQ 风格、安全区修复与文件附件发送

## 症状

1. 用户安装原生 Android 1.0.0 后截图反馈「列表好丑」：
   - 会话卡片一个个宽窄不一（`智能体中台` 卡片仅半屏宽，长标题卡片更宽）；
   - 顶部「● 在线 · AgentHub 桌面」与系统时间重叠，右上「立即同步」与状态栏 WiFi/电量图标重叠；
   - 置顶使用 emoji 📌 显示偏小错位、标题后拥挤；卡片外框+大圆角显得笨重。
2. 用户要求参考 QQ 会话列表设计，并支持发送图片、文档、表格、PDF、PPT 等文件。

## 根因

1. `SessionAdapter.onCreateViewHolder` 创建的根 `LinearLayout` 未显式指定 `RecyclerView.LayoutParams`，RecyclerView 默认生成 `WRAP_CONTENT` 宽高，导致整个列表项宽度随子内容收缩，外层 `MATCH_PARENT` 卡片也跟着忽宽忽窄。
2. App `targetSdk 35` 在 Android 15 强制开启 edge-to-edge，但 1.0.0 未处理 `WindowInsets` 状态栏/导航栏/软键盘 inset，导致自绘顶栏直接画进系统状态栏。
3. 后端 `mwAgentSessionSend` 仅接收纯文本（`rpc-policy.mjs` 清洗器只保留 `id/body`），且移动端无文件上传 RPC，无法把手机文件交给电脑上的 Codex/豆包。

## 改动

### 后端（桌面宿主侧，局域网直连与公网中继共用）

- 新增 `src/remote/mobile-upload.mjs`：基于现有 WS RPC 的分块上传器（`mwAgentUploadChunk`）。
  - 每块原始字节 ≤ 1MB（原生端取 512KB，base64 后约 700KB，远小于中继 `maxMessageBytes=8MB` 和 LAN `maxPayloadBytes=16MB` 上限，**无需修改公网 Nginx 上传限制**，公网与局域网协议完全一致）。
  - 按 `uploadId + mobileDeviceId` 隔离写入 `<AGENTHUB_HOME>/mobile-uploads/<deviceKey>/<uploadId>.part`；严格按 `offset` 顺序写入，**同一块重复发送幂等忽略**（客户端分片超时重发不会写坏文件），跳块拒绝；收齐 `size` 校验落盘字节数后原子 rename 为带唯一短后缀的正式文件名（同名文件不互相覆盖）。
  - 单文件默认上限 30MB，文件名经 `sanitizeUploadName` 去路径分隔符与控制字符、截断保留扩展名，防止路径穿越；30 分钟惰性清理过期 `.part`。
- `src/remote/rpc-policy.mjs`：
  - 白名单与清洗器新增 `mwAgentUploadChunk`；
  - `mwAgentSessionSend` 放行 `attachments`（≤9 项），并在调用 `actions.mwAgentSessionSend` 前调用 `resolveVerifiedAttachments` 做 **realpath 根目录白名单校验**——附件 `path` 必须位于 `<AGENTHUB_HOME>/mobile-uploads/` 目录下且真实存在，拒绝伪造客户端传 `/etc/passwd` 等任意系统文件路径。
  - `src/remote/host-controller.mjs` 传入 `dataDir: home` 初始化上传目录。
- `src/agent-session-chat.mjs` `sendMessage`：
  - 支持仅发附件（`text` 为空且 `attachments` 非空时不再报「请输入要发送的消息内容」）；
  - 落库用户消息：`body` 为用户输入（为空时生成 `[图片]/[文件] 名称` 供列表 snippet 展示），`kind='chat'`，`meta.images` 写入图片本地路径（供图片缩略图渲染），`meta.files` 写入全部附件 `{name,path,size,mime}`（供文件卡片渲染）；
  - 传给 Codex/豆包 CLI 的 `prompt` 在正文后附加附件清单（文件名、大小、类型提示与本机绝对路径，图片提示可用 `view_image` 查看，未附文字时提示先概括处理附件内容）。

### 原生 Android（versionCode 201 / versionName 1.1.0）

- **QQ 风格会话列表**（`SessionsFragment.kt` / `SessionAdapter`）：
  - item 根容器显式 `RecyclerView.LayoutParams(MATCH_PARENT, WRAP_CONTENT)`，彻底修复宽度不一；
  - 通栏行去掉孤立圆角大卡片外框：左侧正圆类型头像（Codex 蓝 `C`、豆包绿 `豆`、WorkBuddy 橙 `W` 等）+ **右上角叠放红色未读角标（>99 显示 99+）**；右侧第一行 16sp 标题（未读加粗）+ 右端时间（`HH:mm` / `昨天 HH:mm` / `MM-dd`），第二行单行摘要 + 右端 `N条` 消息数；置顶行浅底色区分并配小「置顶」标签（不再用错位 emoji）；行间 0.5dp 从头像右侧缩进的细分割线；点击水波纹反馈。
- **安全区适配**：`MainActivity` 通过 `ViewCompat.setOnApplyWindowInsetsListener` 给顶部加 `bars.top`、底部导航加 `bars.bottom`；`SessionDetailActivity` 顶部 header 加状态栏 inset、底部输入容器加 `max(导航栏, 软键盘)` inset，弹键盘不再遮挡输入框；浅色模式状态栏图标设为深色。
- **发送附件**（`SessionDetailActivity.kt`）：
  - 输入框左侧「＋」按钮弹出「选择图片（可多选）」/「选择文件（PDF/Word/Excel/PPT 等）」；选择后立即复制到本地缓存并保留真实文件名与 MIME 后缀（确保模型识别 `.pdf`/`.xlsx` 类型），输入框上方横向滚动显示待发送附件卡（可 × 删除），最多 9 个、单个 30MB 上限。
  - 后台线程 512KB 分块串行上传，UI 实时显示「正在上传附件 i/n xx%」；每个分片失败自动重试 3 次（依赖服务端 offset 幂等保证安全）；全部上传完成后再调 `mwAgentSessionSend` 携带 `attachments`；上传失败保留已选附件与输入文字可直接重试。
  - 消息气泡渲染：图片附件直接显示缩略图（点击全屏），非图片附件显示扩展名彩色徽章文件卡片（PDF 红 / XLS 绿 / PPT 橙 / DOC 蓝 / ZIP 紫），点击可查看保存路径并复制路径。

## 验证

- 后端 `node --test test/mobile-upload.test.mjs test/remote-access.test.mjs test/remote-e2e.test.mjs test/agent-session-chat.test.mjs`：**16/16 全部通过**（含 70KB 多块合并字节一致、中文名与 `../../` 清洗、重复块幂等、跳块拒绝、30MB 超限、伪造 `/etc/passwd` 路径拦截、白名单 invoker 端到端透传；原有移动端配对/中继/聊天回归 12 项全过）。
- 原生 `./gradlew testDebugUnitTest assembleRelease`：**BUILD SUCCESSFUL**，6 个 JVM 单测通过，Release 签名 APK 产出。

## 风险与回滚

- **需桌面端同步更新**：发附件依赖桌面新 RPC `mwAgentUploadChunk`，已随本次合并重启桌面生效；若桌面未升级，1.1.0 发附件会明确提示操作未开放（QQ 列表和布局修复不依赖后端仍可正常使用）。
- **存储占用**：上传文件保存在 `<AGENTHUB_HOME>/mobile-uploads/` 长期保留以便后续对话上下文追溯，用户可定期手动清理；未完成 `.part` 超过 30 分钟自动清理。
- **大附件超时**：`mwAgentSessionSend` 超时仍为 15 分钟，大 PDF/Excel 解析耗时较长属正常，期间可点打断。
- **回滚**：revert 对应 main 提交即可；1.0.0 APK 仍保留在公网 `/dl/AgentHub-Native-1.0.0.apk` 可直链回装。
