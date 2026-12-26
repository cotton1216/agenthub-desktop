# 20261226 Android 原生壳 APK 打包、签名分发与 LAN 原生 Origin 放行

## 背景与问题

1. 用户要求把 **AgentHub 手机端** 打成 Android APK 上传 COS，并接入 GitHub 自动打包（若支持自动上传则直接传 GitHub Release）。
2. 实施过程中遇到四个具体障碍：
   - **Gradle JDK 版本不符**：本机 shell 的 `JAVA_HOME` 指向 SDKMAN `current`（Java 25），Gradle 8.11.1 报 `Unsupported class file major version 69`；`java -version` 输出版本串在 stderr 且退出码为 0，首版探测函数误读 stdout 导致误判未找到 JDK。
   - **Build Tools 版本不一致**：本机 SDK 装有 `35.0.0`/`36.0.0` 无 `34.0.0`，AGP 与 `:capacitor-android` 子模块默认请求 `build-tools 34.0.0`，`assembleRelease` 报 `Failed to find Build Tools revision 34.0.0`。
   - **原生壳配对与局域网 Origin 边界**：Capacitor Android WebView 页面 Origin 为 `https://localhost`（iOS 为 `capacitor://localhost`），直接连局域网 `ws://<LAN-IP>:43821/ws` 会被旧 `verifyUpgrade` 的严格 Host 相等检查 403 拒绝；裸配对码在原生壳 `https://localhost` 下也无法推导正确 LAN/公网地址（公网 `connect-host` 还必须有 `deviceId`）。
   - **腾讯云 COS 默认域名禁止公网分发 APK**：用 `scripts/upload-cos.mjs` 上传 APK 成功（PutObject 200），但公网匿名 GET 返回 **HTTP 403 `DownloadForbidden`**：`The APK/IPA file is not allowed to be distributed in a public network using COS default domain, please use custom domain instead.` 这是 COS 平台策略（非 ACL 问题，之前通用文本/探针对象公网读 200 不代表 APK 可读）。

## 改动

1. **Capacitor 7 原生壳与构建**
   - 新增 `@capacitor/core`、`@capacitor/android`、`@capacitor/cli`（7.6.11）与 `capacitor.config.json`（`appId: com.cotton1216.agenthub`，`webDir: desktop/generated/mobile-app`，`androidScheme: https`，`server.cleartext: true`）。
   - 提交完整 `android/` 工程（忽略 `build/`、`.gradle/`、`assets/public/`、`local.properties` 等生成物）；`AndroidManifest.xml` 开启 `usesCleartextTraffic="true"`（局域网 `ws://` 必需）；替换启动图标为项目 `build/icon.png` 多尺寸资源。
   - `android/app/build.gradle` 支持 `ahVersionName`/`ahVersionCode` 参数，显式 `buildToolsVersion "35.0.0"`；debug 与 release 统一用项目内置开发证书 `android/app/agenthub-dev.keystore`（口令 `android`，仅开发分发，非 Play 商店上架密钥），保证本机与 CI 产物可互相覆盖安装。
   - 新增 `scripts/build-android.mjs`（`npm run build:android`）：构建 H5 产物 → `cap sync android` → 自动选择 JDK 17–21（`spawnSync` 合并 stderr 解析 `java -version`，跳过 SDKMAN Java 25）→ `./gradlew assembleRelease` → 输出 `dist-android/AgentHub-<version>-android.apk`。
2. **传输与配对适配**
   - `desktop/mobile/transport.mjs`：新增 `DEFAULT_PUBLIC_RELAY_WS` 与 `isNativeShell()`；`defaultRelayWsFromLocation` 在原生壳且 host 为 localhost 时返回 `wss://ah-relay.kfxh.work/ws/mobile`，浏览器行为不变。
   - `desktop/mobile/main.mjs`：原生壳下裸配对码提示改用完整配对链接并拒绝解析（完整链接自带 `hostWs`/`deviceId` 或 LAN origin，公网/局域网均可靠），优化原生壳占位与提示文案；浏览器页面逻辑不变。
   - `src/remote/lan-server.mjs`：抽出导出 `isAllowedLanWsOrigin(origin, requestHost)`，保留 `Origin.host === req.headers.host`，额外放行 hostname 为 `localhost` 的 `http:`/`https:` 及 `capacitor:` 协议 Origin，拒绝其它跨源 Origin；连接仍必须经配对码/token 鉴权。
3. **分发与自动化**
   - 新增零依赖流式 `scripts/upload-cos.mjs`（`npm run upload:cos`）与 `.github/workflows/android-release.yml`（`ubuntu-latest` + JDK 21 + Node 22 + Android SDK 34/35 build-tools，`npm ci` → `build-android.mjs` → `upload-artifact` → 可选 COS 上传（Secrets 配置后启用）→ release job 用工作流内置 `github.token` 执行 `gh release create/upload --clobber`；触发方式：tag `android-v*` 或 `workflow_dispatch`）。
   - 因 COS 默认域名禁止下载 APK，额外在公网服务器 `ah-relay.kfxh.work` Nginx 配置独立 `location ^~ /dl/`（静态根目录 `/www/wwwroot/ah-dl`，`Content-Type: application/vnd.android.package-archive`、`Content-Disposition: attachment`），不影响 `/` 与 `/ws` 反代；服务器原配置备份于 `/root/nginx-backups/`。
4. **测试与文档**：新增 `test/android-shell.test.mjs`（3 项：原生壳 relay 推导、LAN Origin 白名单、工程/脚本/工作流配置校验）。

## 验证

- `test/android-shell.test.mjs` 3/3 通过；全量 `npm test` 通过（123 pass / 0 fail）；`npm run test:desktop` 全部烟测组通过（含移动端局域网直连与中继通道端到端验证）。
- 本机 `npm run build:android` 成功，产物 `dist-android/AgentHub-0.1.1-android.apk` 约 3.1 MB（3,264,637 字节），`versionName=0.1.1`、`versionCode=101`、applicationId `com.cotton1216.agenthub`。
- `apksigner verify --print-certs` 通过，签名者 DN `CN=AgentHub Dev, OU=Dev, O=AgentHub, L=Shanghai, ST=Shanghai, C=CN`，证书 SHA-256 `e807ec6b599d30db74024a4e85862a0e2b54646c946c149a44d214e566f4cb07`。
- APK 内 `assets/public/app.js` 已确认打包进 `wss://ah-relay.kfxh.work/ws/mobile` 与原生壳标识逻辑。
- 公网直链 `https://ah-relay.kfxh.work/dl/AgentHub-0.1.1-android.apk` 返回 HTTP 200、正确 MIME 与附件头，下载后 SHA-256 与本地文件完全一致（`b5cbe06c8d2033c173d60f6ac3f3d10028da492e1072b1b593fa02d4780e5a55`）；`https://ah-relay.kfxh.work/healthz` 正常（`onlineHosts:1`）。
- COS 上传本身返回 PutObject 200（对象 `apphub/agenthub-desktop/android/0.1.1/AgentHub-0.1.1-android.apk`），但 COS 默认域名公网 GET 返回 `DownloadForbidden`，故不作为对外下载链接；若需 COS 公网直链，须为桶绑定已备案自定义域名。
- 当前无 adb 连接的 Android 真机（`adb devices` 为空），真机安装与配对联调待手机下载安装后验收。

## 风险与回滚

- **证书用途限制**：`agenthub-dev.keystore` 仅用于开发内部分发（口令公开在构建脚本内），正式上架 Google Play 必须另建并保护正式签名密钥（建议经 Play App Signing）。若后续更换证书，用户需卸载旧包重装（不可覆盖安装）。
- **明文局域网流量**：Android `usesCleartextTraffic=true` 与 LAN `/ws` 本地 Origin 放行是为了局域网 `ws://` 直连；公网中继始终走 WSS 加密，且所有 WS 连接仍须配对码/token 鉴权。
- **Nginx 回滚**：恢复 `/root/nginx-backups/ah-relay.kfxh.work.conf.<时间戳>` 中最新备份后执行 `nginx -t && nginx -s reload`（注意 reload 后旧 worker 有几秒退出窗口，验证稍等 2–3 秒），即可移除 `/dl/` 下载入口；删除 `/www/wwwroot/ah-dl/dl/AgentHub-0.1.1-android.apk` 可撤下该版本包。
