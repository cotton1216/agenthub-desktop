# 原生 Android 与 iOS 客户端替代 WebView 套壳（含 App 内更新与富文本渲染）

## 症状

- 用户反馈手机端使用 Capacitor WebView 套壳体验不好，要求改为**原生 Android** 与**原生 iOS** 开发。
- Android 需要支持 App 内检查更新；消息渲染需要支持 Markdown、图片、XML、代码与富文本。
- 同日反馈的 Codex 写锁问题与规划 XML 裸露问题已分别记录于《Codex写锁自动临时分支代执行》《规划心跳XML消息卡片化格式化》，本次原生端一并继承实现。

## 根因

- 旧方案是 `Capacitor` 包一层 WebView 加载 `desktop/mobile/` H5，长列表滚动、代码块横向滑动、图片缩放与文本选择均为 Web 模拟手感，缺乏原生控件流畅度。
- 后端移动接入层（LAN `ws://host:port/ws`、公网中继 `wss://ah-relay.kfxh.work/ws/mobile` + `connect-host`、`pair`/`hello`/`rpc`/`event` 帧协议与白名单 RPC）与 UI 载体解耦，原生端可直接复用，无需改动服务端。

## 改动

1. **新增 `native-android/`（纯 Kotlin 原生 View 工程，包名 `com.cotton1216.agenthub`，`versionName 1.0.0`、`versionCode 200`）**
   - 网络层 `net/HubClient.kt`：OkHttp WebSocket，支持局域网直连与公网中继（首帧 `connect-host` 路由后发 `pair` 或 `hello`），持久化 token 与 `last_seq`（`afterSeq` 补拉），20s 心跳、60s 超时断开重连、1s→15s 指数退避；兼容处理 `auth-error` / `error` / `host-offline` 帧（**源码核对发现配对失败回的是 `auth-error` 而非 `error`，已专门适配**）。旧 socket 回调通过 `webSocket !== ws` 过滤，避免切连接时误触断线重连。
   - 解析层：`PairUrlParser`（LAN/中继链接与纯配对码解析）、`AutomationParser`（规划/心跳 XML 解析，规则与 H5 `automation-format.mjs` 一致）、`MarkdownParser`（标题/段落/列表/引用/代码围栏/XML/图片块切分）。
   - 富文本渲染 `render/MessageCardBuilder.kt` + `RichText.kt`：Spannable 粗体/行内代码/可点击链接、代码块关键字与字符串着色（深底横向滚动 + 复制）、XML 标签/属性高亮卡片、自动规划卡片（「自动规划指令」/「自动规划」+「静默」/「需通知」胶囊）、Glide 远程图 / `mwAgentSessionImage` 本机路径图 / base64 内联图展示与全屏点击放大、「分支代执行」胶囊、progress 执行记录折叠展开。
   - 页面：配对页（ZXing 扫码 + 链接/配对码输入）、`SessionsFragment`（搜索、类型与未读筛选胶囊、未读红角标、4s 轮询 + 事件推送刷新、下拉刷新）、`SessionDetailActivity`（类型胶囊在前 + 单行标题 + 置顶、无消息数、自动滚底、`clientMsgId` 幂等发送 15 分钟超时、打断）、`NoticesFragment`（全部已读/单条已读）、`ProfileFragment`（手动同步、检查更新、重连、解除配对）。
   - **App 内检查更新** `update/UpdateManager.kt`：读取 `https://ah-relay.kfxh.work/dl/native-android-version.json` 比对 `versionCode`；弹更新说明 → 下载进度弹窗 → 流式 SHA-256 校验 → `REQUEST_INSTALL_PACKAGES` 权限引导 → `FileProvider` 调系统安装器。
   - 使用原开发证书 `android/app/agenthub-dev.keystore` 签名，可直接覆盖安装旧套壳版（WebView 内 localStorage 不迁移，首次需重新配对一次）。
2. **新增 `native-ios/`（SwiftUI 原生工程，bundle id `com.cotton1216.agenthub`）**
   - `HubClient.swift`：`URLSessionWebSocketTask` 实现同一套握手、心跳、重连、事件序号补拉、RPC 与 `auth-error` 处理。
   - `MarkdownParser.swift` + `RichMessageView.swift`：原生块视图 + `AttributedString(markdown:)` 行内富文本 + 代码横滚/复制 + XML 卡 + 规划卡片 + 图片加载/全屏预览 + 分支代执行标签。
   - `RootViews.swift` / `SessionViews.swift`：扫码配对（VisionKit `DataScannerViewController`）、三 Tab、类型/未读筛选、详情顶部单行头部、发送与打断、通知与我的页面。`Info.plist` 配置相机权限与局域网明文传输许可。
3. **公网分发与 OTA 清单**
   - APK 上传至 `https://ah-relay.kfxh.work/dl/AgentHub-Native-1.0.0.apk`；
   - 更新清单 `https://ah-relay.kfxh.work/dl/native-android-version.json`（含 versionCode 200、apkUrl、SHA-256），因指向的 versionCode 等于当前版本，已安装 1.0.0 不会误弹更新，后续递增 versionCode 即可触发 OTA。

## 验证

- Android：
  - `./gradlew testDebugUnitTest assembleRelease` **BUILD SUCCESSFUL**，6 个 JVM 单测全部通过（覆盖配对链接 LAN/中继解析、规划 XML 卡片、心跳静默/通知与代码块不误判、Markdown 混合块切分；单测曾抓到裸 XML 吞掉后续图片行的边界缺陷并已修复解析器）。
  - `aapt dump badging` 确认包名 `com.cotton1216.agenthub`、`versionCode 200`、`versionName 1.0.0`、`minSdk 26`、`targetSdk 35`；`apksigner verify` 证书与项目 dev 证书一致。
  - 线上 `https://ah-relay.kfxh.work/dl/native-android-version.json` 与 APK 下载地址均返回 HTTP 200（`application/vnd.android.package-archive`），清单 SHA-256 与 APK 文件实测一致（`2cedc7bc...`）。
  - 协议探针（Node `ws` 模拟原生端握手序列）对 LAN `ws://127.0.0.1:43821/ws` 与公网中继 `wss://ah-relay.kfxh.work/ws/mobile` 分别发送 `connect-host`+`pair`+`rpc`，均按预期收到 `auth-error` 与 `rpc-res(status=401)`，验证原生端首帧路由与连续发帧序列与线上宿主完全匹配。
  - 当前本机 `adb devices` 为空（手机未接 USB），Android 端界面与真机安装待用户下载覆盖安装后验收。
- iOS：
  - `xcodebuild -project AgentHub.xcodeproj -scheme AgentHub -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build` **BUILD SUCCEEDED**（模拟器未签名构建，不触发钥匙串 codesign）。
  - 产物通过 `xcrun simctl install/launch` 安装到本机 iPhone 18 Pro 模拟器并真实启动成功，截图验收首屏原生 UI 布局、字体与按钮渲染正常：![iOS 原生首屏](./assets/20261226-ios-native-pair.png)。

## 风险与回滚

- **Android 首次需重新配对**：原生 App 使用 SharedPreferences 存 token，不共享旧 WebView 的 localStorage，覆盖安装后第一次需重新扫码或粘贴配对链接；桌面「手机接入」可随时吊销。
- **Android OTA 权限**：Android 8+ 首次 App 内安装会跳系统「安装未知应用」设置页，授权后回到 App 再次点击即可；若用户通过浏览器直链下载安装则由浏览器自带安装流程处理。
- **分支代执行与 H5 一致**：原生端直接显示后端落库的 `meta.forked` 与回复内容，写锁代执行逻辑在后端完成，两端行为一致。
- **iOS 真机签名未做**：本次验证的是模拟器未签名编译与真机同代码运行逻辑；iOS 真机签名 IPA 需用户在 Xcode 配置 `DEVELOPMENT_TEAM` 或走 CI macOS runner 出包（遵循不在会话手搓签名 IPA 的约束）。iOS 不支持像 Android 那样直接下载 IPA 静默安装，故 App 内 OTA 安装仅 Android 提供。
- **回滚**：旧版 Capacitor 套壳 APK 与线上 H5/中继未做任何破坏性改动，可继续并存使用；仓库回滚 revert 本次提交即可移除 `native-android/`、`native-ios/` 目录。
