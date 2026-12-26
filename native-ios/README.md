# AgentHub 原生 iOS 客户端（SwiftUI）

纯 SwiftUI 原生实现（`URLSessionWebSocketTask` + `LazyVStack` 富文本块视图 + `AsyncImage`/base64 图片），不嵌 WebView。与桌面局域网网关、公网中继复用同一套 JSON WS 协议。

## 功能

- 扫码配对（VisionKit `DataScannerViewController` 识别二维码）、粘贴完整配对链接或输入配对码；支持局域网 `ws://` 与公网中继 `wss://`（`connect-host` 首帧路由）。
- 长期 token 存储与自动重连、事件 `revision` 通知实时刷新。
- 会话 / 通知 / 我的三 Tab，类型筛选胶囊、只看未读、搜索、未读角标、下拉刷新、立即同步。
- 详情页顶部类型胶囊 + 单行标题 + 置顶（无消息数）；原生 Markdown 渲染（`AttributedString(markdown:)`）、代码块深底横滚与复制、XML 块展示、规划 XML 卡片（静默/需通知）、图片预览与全屏放大、「分支代执行」标签、发消息与打断。

## 编译验证（模拟器，无需签名）

```bash
cd native-ios
xcodebuild -project AgentHub.xcodeproj -scheme AgentHub \
  -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' \
  CODE_SIGNING_ALLOWED=NO build
```

可将产物 `Debug-iphonesimulator/AgentHub.app` 用 `xcrun simctl install` / `xcrun simctl launch` 装进本机 iOS 模拟器运行验收。

## 真机运行与出包

- 本机开发调试：用 Xcode 打开 `AgentHub.xcodeproj`，在 Signing & Capabilities 选择你的 Team（`DEVELOPMENT_TEAM` 默认留空避免把个人证书信息写进仓库），直接 Run 到真机。
- 正式 IPA / TestFlight 分发：**不要在自动会话里手动 codesign 打包签名 IPA**（钥匙串访问易被环境阻断），走 Xcode Cloud / GitHub Actions macOS runner 或本机 Xcode Organizer 归档导出。
