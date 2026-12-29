# AgentHub 原生 Android 客户端

纯 Kotlin 原生 View（RecyclerView / Fragment / 自定义富文本块容器）实现，**不使用 WebView 或 Capacitor 套壳**，复用桌面局域网网关与公网中继的同一套 WebSocket 协议。

## 功能

- 扫码（ZXing）、粘贴完整配对链接或手动配对码配对；支持局域网直连（`ws://<host>:<port>/ws`）与公网中继（`wss://ah-relay.kfxh.work/ws/mobile` + `connect-host`）双通道。
- 自动持久化 `mobileToken` 与 `afterSeq` 事件序号，断线指数退避重连（1s→15s），20s 心跳、60s 无包自动重连。
- 会话列表：官方 Logo 头像不叠彩色圆底（无绿圈/蓝环）+ 右上角未读角标；第一行干净标题+右端时间，第二行类型胶囊（Codex 蓝/豆包暖橙/WorkBuddy 紫/如意青）+ 置顶胶囊 + 「手机分支」胶囊 + 摘要 + 消息数；顶部筛选 tab（全部/Codex/豆包/WorkBuddy/只看未读，互斥选中）支持在列表区或顶部 tab 栏左右滑动切换（首尾不循环、自动滚入选中胶囊、带切换位移动画）；三 Tab（会话 / 通知 / 我的）、搜索与下拉刷新；适配安全区。
- 详情页气泡宽度：长文本/列表在头像旁父容器可用上限宽度（约屏宽 80%+）内自然撑满、块级左右对齐，短消息仍紧凑收缩；按住左下麦克风弹出微信式悬浮层（暗色蒙层、中央绿气泡实时识别文字、松手直接发送、滑到底部左「取消」丢弃或右「编辑」转输入框追加草稿编辑，底部区域常驻系统手势排除防侧滑返回误触）；
- 列表行第二行显示分支标签与工作空间短名小胶囊（无 cwd 不显示）；详情页：类型胶囊在前 + 单行标题 + 置顶（无消息数），header 内会话名下方紧贴一行 10.5sp 灰字路径短行（无前缀、不单独占横条，点击弹窗查看完整路径并复制）；支持 Markdown（标题/粗体/列表/引用/链接）、代码块语法着色与横向滚动（一键复制）、XML 标签高亮卡片、自动规划 XML 卡片（静默/需通知）、图片（HTTP 图 Glide、base64 内联图、本机路径 `mwAgentSessionImage` 拉取）与点击全屏画廊预览（ViewPager2 + PhotoView：双指捏合缩放、双击放大、左右滑动跨消息切换、单击关闭、失败重试）；`meta.forked` 显示「分支代执行」胶囊；发送（`clientMsgId` 幂等、最长 15 分钟流式同步）与打断。
- **发送附件（拍照 / 拍视频 / 相册 / 文件）**：详情页输入框左侧「＋」弹出 Material3 底部附件面板，可**拍照**、**拍视频**（系统相机，运行时申请 `CAMERA` 权限，经 `FileProvider` 输出到 `cache/captures/`）、从系统相册多选图片 + 视频（Photo Picker `PickVisualMedia.ImageAndVideo`，最多 9 个），或经 SAF 选择文件（PDF/Word/Excel/PPT/ZIP/视频等）；单个 ≤100MB（桌面 Hub `src/remote/mobile-upload.mjs` 同步为 100MB，需新版后端生效，旧 Hub 仍为 30MB 并会明确报 413）。后台分块上传（WS 分片幂等重试）后随消息发送给 Codex/豆包；待发条显示图片/视频缩略图（视频带 ▶ 角标），消息内图片直接预览、视频/文件显示扩展名徽章卡片。需桌面端后端已包含 `mwAgentUploadChunk`。
- **App 内检查更新**：
  - 默认读取清单 `https://ah-relay.kfxh.work/dl/native-android-version.json`；
  - 对比 `BuildConfig.VERSION_CODE` 发现新版本后弹更新说明，支持后台线程下载进度展示、流式 **SHA-256 校验**、Android 8+ `REQUEST_INSTALL_PACKAGES` 未知来源安装授权引导，最后通过 `FileProvider` 调系统安装器覆盖安装；
  - 「我的 → 检查更新」可手动检查；冷启动后也会静默检查一次。

## 构建与测试

```bash
export JAVA_HOME=/Users/binny/.sdkman/candidates/java/21.0.5-tem   # 或 JDK 17
export ANDROID_HOME=/Users/binny/Library/Android/sdk
cd native-android
./gradlew testDebugUnitTest assembleRelease
# 产物：app/build/outputs/apk/release/app-release.apk
```

签名：默认复用 `../android/app/agenthub-dev.keystore`（包名 `com.cotton1216.agenthub`），可直接覆盖安装同签名的旧套壳版（旧版 WebView localStorage 中的配对信息不迁移，首次打开需重新扫码/粘贴链接配对一次，之后长期自动重连）。

## 发布新版本（OTA 流程）

1. 将 `app/build.gradle` 中 `versionCode` 加 1、修改 `versionName`，构建 `assembleRelease`；
2. 把 APK 上传到服务器 `/www/wwwroot/ah-dl/dl/AgentHub-Native-<version>.apk`；
3. 更新服务器 `/www/wwwroot/ah-dl/dl/native-android-version.json` 中的 `versionName`、`versionCode`、`apkUrl`、`sha256`（`shasum -a 256` 计算）与 `notes`；
4. 已安装旧版本的原生 App 在「我的 → 检查更新」或下次启动时即可收到提示并下载安装。

## 更新日志

### 1.3.3（versionCode 209）
- 会话列表头像去彩底：官方 Logo 会话不再垫豆包绿圆 / Codex 蓝圆，彻底去掉头像外圈绿底或蓝环。
- 第二行胶囊结构：「置顶」从标题右侧移入第二行胶囊区（暖黄），标题末尾 ` · 手机分支` 拆为浅蓝「手机分支」胶囊，新增各类型彩色胶囊；浅深双主题配色。
- 顶部筛选 tab 支持左右滑动切换：列表内容与顶部 tab 栏均可左滑下一项、右滑上一项（全部→Codex→豆包→WorkBuddy→只看未读），采用横向位移拦截避免误触会话行点击，纵向滚动、下拉刷新与点击不受影响。
- 会话气泡宽度优化：放宽气泡列最大宽度上限至头像旁可用宽度，长回复段落与列表统一对齐撑满父容器，短气泡仍随内容紧凑包裹（气泡内部统一 WRAP_CONTENT，避免多层 MATCH_PARENT 嵌套测量截断）。
- 语音输入升级为微信式按住说话：按住麦克风弹出全屏蒙层与中央绿气泡实时识别预览（不覆盖输入框草稿），松手直接发送；滑向左下「取消」松手丢弃，滑向右下「编辑」追加到输入框继续编辑；底部角落设置系统手势排除区防止侧滑返回误触，瞬时识别错误退避重试，不支持识别服务时回退系统听写弹窗。

### 1.3.2（versionCode 208）
- 接入各智能体官方真实 Logo：会话列表头像和聊天气泡头像改用官方圆形图标（Codex 蓝紫云朵、豆包卡通形象、WorkBuddy 绿猫、如意蓝绿标），Hub 桌面端同步生效。
- 包含 OTA 检查更新防呆加固：兼容历史 `url` 字段与数组 notes；若服务端有新版但清单缺下载地址会明确报错而非误报「已是最新版本」。

### 1.3.1（versionCode 207）
- 修复手动展开的定时统筹指令或进度卡步骤在后台刷新后自动折叠的问题：展开状态按消息稳定 ID 持久化保留，列表重绘后仍保持展开。
- 定时统筹指令的「展开/收起」入口合并到顶部信息行右侧，更紧凑。

### 1.3.0（versionCode 206）
- 会话页改版为左右角色气泡：我的消息靠右（上方右对齐「我+时间」、wrap_content 窄气泡、右侧头像），智能体消息靠左（左侧头像、白气泡、左上小字），去掉通栏大卡片与重复胶囊。
- 修复输入框偶发无法输入/选中异常：去掉后台刷新 `fullScroll` 抢焦点与每 4 秒全量重建（内容指纹未变不重绘），正文改长按复制避免选中 ActionMode 抢焦点。
- 底部改微信式布局（左麦克风、右「＋」），新增语音输入（原生流式听写转文字进输入框，不支持时自动回退系统听写）。

- **1.2.3（205，2026-12-26）**：配合后端写锁策略调整，Codex 写锁代执行由临时内存分支改为落盘持久正式分支（ephemeral:false），在 Codex 桌面侧边栏以「原会话名 · 手机分支」显示，同一原线程复用同一分支；气泡标签更新为「分支执行·桌面可见」，运行过程 meta 实时透传 forked 标记。
- 1.2.2（204）：执行中进度卡拆分为「默认折叠的结构化步骤列表 + currentText 完整 Markdown 正文」；修复行内代码样式从未生效的 bug；支持本地文件路径链接点击复制。

- 1.2.1（203）：改用 `adjustNothing` + 输入栏整体平移彻底解决键盘遮挡输入框；消息按真实时间 `at` 排序；定时统筹指令 `<external_automation_run>` 收纳为 2 行折叠卡片；进度条兼容反引号包裹。

- 1.2.0（202）：修复 1.1.0 键盘弹出时输入框被双重抬高推出屏幕的问题；原生渲染 Markdown 表格（对齐/斑马纹/横滑）、Unicode 字符进度条转原生进度条，支持有序列表编号与折行对齐。
- 1.1.0（201）：会话列表改 QQ 风格通栏行与未读角标；支持图片/文档/表格/PDF/PPT 分块上传与文件卡片。
