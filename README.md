<div align="center">

# <img src="./build/icon.png" width="42" alt="" align="absmiddle" /> AgentHub

</div>

<p align="center"><em>统一管理 Codex、豆包、WorkBuddy、如意的本机多智能体协作中枢</em></p>

<p align="center">
  <img alt="Desktop" src="https://img.shields.io/badge/桌面端-v0.1.2-3D6FE0?style=flat-square&logo=electron&logoColor=white" />
  <img alt="Android" src="https://img.shields.io/badge/Android-v1.3.10%20(216)-3DDC84?style=flat-square&logo=android&logoColor=white" />
  <img alt="Node.js" src="https://img.shields.io/badge/Node.js-%3E%3D22.13-339933?style=flat-square&logo=nodedotjs&logoColor=white" />
  <img alt="Platforms" src="https://img.shields.io/badge/平台-macOS%20%7C%20Windows%20%7C%20Android%20%7C%20iOS-6C5CE7?style=flat-square" />
  <a href="#下载与安装"><img alt="下载" src="https://img.shields.io/badge/立即下载-公网直链安装包-FF6B35?style=flat-square" /></a>
</p>

<p align="center">
  <img alt="AgentHub 主视觉" src="./docs/assets/readme/hero.png" width="920" />
</p>

**AgentHub** 是本机优先的多智能体协作桌面控制台与移动端工作台。它把本机安装的 **Codex、豆包、WorkBuddy、如意（dsh）** 等智能体收拢到同一个会话中枢：自动发现本机 CLI 与桌面应用、只读同步真实历史会话、文件变更实时上屏、随时直聊或跨智能体 `@` 交接，并通过扫码把整套工作台装进口袋。所有会话数据保存在本机 SQLite（`~/.agenthub`），不强制上传云端。

- **统一会话视图**：以 Hub 本地会话库为准，官方真实 Logo 标识智能体类型，支持标题/目录/ID/正文全文搜索、类型筛选、置顶与未读角标提醒。
- **云端会话库与跨机恢复（桌面端 + 网页控制台）**：本地 Agent 会话默认自动增量同步到本机 Hub，云端同步默认每 60 秒自动双向增量推拉（在「云端同步」弹窗状态栏查看自动同步状态，「同步设置」内可暂停/调频与排障推送拉取）。在「Agent 会话」点「云端同步 → 网页查看 ↗」可一键打开线上网页控制台 [https://ah-relay.kfxh.work/cloud/](https://ah-relay.kfxh.work/cloud/)（自动把本机已存 `ahcs_` 令牌复制到剪贴板，网页「账号访问令牌」粘贴登录、「云端服务地址」留空即可；消息以富文本渲染 Markdown/表格/任务清单/代码高亮与复制/图片放大/规划卡片；本机内联图片与正文引用的本地产物文档经脱敏和魔数校验后自动上传至云端附件库并改写为 `cloud-blob:`，网页支持「产物库」按项目目录分组浏览、会话产物面板、Markdown/代码/PDF 在线预览下载，以及支持左右切换、默认完整适应不放大、滚轮缩放与拖拽的图片灯箱），也支持**多用户账号密码登录（scrypt 哈希、管理员创建/停用成员、按账号严格隔离数据）与网页直接发消息**（网页消息进入云端队列，由持有该会话的目标电脑桌面 Hub 每 4 秒自动认领执行，完成后自动刷新网页气泡；WorkBuddy 仅只读），或继续用访问令牌登录；另一台电脑、手机或平板登录同一账号即可浏览检索（源电脑离线也能看），并通过「在此设备恢复」在另一台安装如意/Codex 的电脑新建独立会话、自动注入「早期摘要 + 最近原文 + 目录映射」上下文重放继续干活（不接管源会话、不抢写锁），支持 WorkBuddy 只读历史跨机交接。详见 [云端会话同步与跨机恢复设计方案](./docs/设计方案/云端会话同步与跨机恢复设计方案.md)。
- **实时同步**：文件 watcher + 事件推送秒级上屏；Codex 多段 rollout 自动合并、超 20MB 长会话自动解析尾部消息，不再丢弃超长会话。
- **写锁不卡手（如意 & Codex）**：Codex 会话被桌面占用时自动 fork 持久分支（`原标题 · 手机分支`）代跑并跨轮复用同一分支、回切原会话后自动归档，杜绝侧边栏分支堆积；如意会话被如意桌面标签页持写锁时，自动用官方种子机制 fork 影子副本代跑（对会话列表隐藏），无需手动关闭如意桌面标签页，解锁后自动回到原会话（可用 `AGENTHUB_RUYI_FORK_ENABLED=0` 关闭）。
- **手机显示会话所在工作空间（v1.3.34，v1.3.35 精简版式）**：原生 Android 会话列表第二行在分支标签后显示工作空间短名浅灰小胶囊；详情页 header 内会话名正下方紧贴 10.5sp 小字路径（不带前缀、不单独占横条），点击查看完整绝对路径并一键复制；无目录信息的会话自动隐藏不占位。
- **手机图片全屏缩放与左右切换（v1.3.33）**：原生 Android 会话内图片点开进入全屏画廊（ViewPager2 + PhotoView），支持双指捏合缩放、双击放大、左右滑动跨消息切换当前会话图片，单击或右上角关闭返回；失败图片支持点击重试。
- **手机会话列表首屏近 30 条窗口（v1.3.24）**：原生 Android 与 H5 会话列表默认只展示最近 30 个会话（置顶与摘要排序在前），其余历史会话照常后台静默同步并缓存到手机本地（磁盘列表缓存与内存全量缓存均保留全量），底部点「加载更早」或滚到底即按 30 个/批本地秒展开；搜索、只看未读与手动排序自动展示全量匹配，不受窗口截断。
- **豆包列表真实时间与时区修正（1.3.32 后桌面端增量）**：受控实验证实豆包 `--list` 的 `+08:00` 是正确时区偏移，纠正此前「按 UTC 加 8 小时」导致的 `10:27` 显示成 `18:27` 问题；上游列表时间停滞但内容确有新增时按真实发现窗口推进列表时间，内容未变则保持不变；列表每行显示「日期 + 时分」（同年 `MM-dd HH:mm`，跨年 `yyyy-MM-dd HH:mm`）。
- **豆包真实时间与列表日期时分显示（v1.3.32）**：会话列表每行统一显示「日期 + 时分」，重写覆盖 `seq` 重排与签名比较（注：该版沿用的上游时间解析误把 `+08:00` 当 UTC 多加 8 小时，已在后续桌面端修正）。
- **豆包最新正文与列表摘要自动追更（v1.3.31）**：针对豆包 CLI `--list` 时间戳停滞导致的列表摘要停在旧消息、详情不更新问题，改为按导出校验时间 TTL 自动补导并支持打开会话/手机刷新立即强制重读；自动清理未吸收的旧流式重影残留并按真实时间归位，列表摘要只随真实新正文更新。
- **手机置顶与豆包显示精修（v1.3.25）**：会话行去掉右侧浅色大方块置顶按钮，置顶行仅在时间左侧显示一枚 13dp 细线小图钉，长按会话行弹「置顶/取消置顶」菜单；详情页右上角「已置顶」紫色胶囊收敛为透明底细线小图钉图标；豆包回复中的 `[Image](url)`、`[Screenshot](url)` 与 `<RichMediaCard>` 直接渲染为图片（Android + H5）；修复豆包列表时间偏差（早期对 `+08:00` 时区标签的解析偏差，已在后续版本中按受控实测纠正为按原偏移解析）与导出假时间（导出无逐条时间戳时不再伪造分钟倒推时间覆盖本机真实时间，真实直聊消息保留原时刻，未知时间的导出消息隐藏时刻标签仅保持顺序）。
- **手机新建智能体会话（v1.3.21，v1.3.22 增强）**：原生 Android 会话列表顶部与 H5 顶栏「＋ 新建」可新建 **Codex / 豆包 / 如意** 会话（自定义名称与工作目录），进入即可发消息，首发时自动在上游创建真实会话并迁移绑定；v1.3.22 起弹窗自动预填电脑项目默认目录，支持「浏览电脑目录」逐级查看 Mac 文件夹（Git 仓库优先）和点选最近使用目录胶囊直接映射到电脑目录；Codex 自动注入的 `<environment_context>` 系统环境消息不再显示为聊天气泡（存量同步自动清洗）；v1.3.24 起目录浏览弹窗可直接「＋ 新建文件夹」，手动填写家目录内新路径在创建会话时也会自动建目录（越界路径拒绝）；WorkBuddy 仅支持同步查看历史。
- **跨端原生体验**：原生 Android（Kotlin）支持微信式左右气泡、简洁输入栏（左侧「＋」附件、语音输入交给手机输入法）、展开状态记忆与 App 内检查更新；原生 iOS（SwiftUI）支持扫码配对与公网中继。

## 快速开始

环境要求：**Node.js ≥ 22.13**（使用内置 SQLite）。桌面端数据默认保存在 `~/.agenthub`，不会读取或改动第三方客户端原始会话文件。

```bash
git clone https://github.com/cotton1216/agenthub-desktop.git
cd agenthub-desktop
npm ci
npm run desktop
```

启动后在桌面端三步连接手机：

1. 点击顶栏 **「📱 手机接入」**，桌面展示「同一 Wi-Fi 直连」与「外网公网中继」两个二维码。
2. 手机安装下方表格中的 **Android 原生安装包**（或用 iOS 原生客户端）点击「扫码配对」。
3. 配对成功后即可浏览同步会话、发送消息与附件（语音输入可用手机键盘自带语音）、`@` 智能体交接；外出时自动走公网中继加密隧道，无需配置内网穿透。

   - **中继防互顶与快速切换**：若另一桌面实例以同一身份接入中继（中继返回关闭码 `4009`），本桌面停止自动重连避免互相顶下线，「手机接入」弹窗出现「改用这台桌面接入」按钮供手动接管；手机端识别「桌面端连接已切换」立即重连新宿主，切回前台自动做 5 秒活性探活，半开死链快速自愈。

## 下载与安装

| 平台 | 下载 / 获取方式 | 要求与说明 |
| --- | --- | --- |
| Android（推荐） | [下载 AgentHub-Native-1.3.10.apk](https://ah-relay.kfxh.work/dl/AgentHub-Native-1.3.10.apk) | Android 8.0+（API 26+）；支持 App 内检查更新与覆盖安装保留配对 |
| Windows | 仓库 **Actions** 页手动运行「桌面安装包构建」下载 Artifacts，或推送 `v*` tag 自动发布 | Windows 10/11 x64，NSIS 安装包；Actions 产物保留 30 天 |
| macOS | 同上：Actions Artifacts 或推送 `v*` tag 自动发布 | macOS 11+（Apple Silicon arm64 / Intel x64 `.dmg`） |
| iOS（原生） | Xcode 打开 `native-ios/AgentHub.xcodeproj` 编译安装 | iOS 17+，SwiftUI 原生工程；真机签名见 `native-ios/README.md` |
| 源码运行 | `npm ci && npm run desktop` | Node.js ≥ 22.13，数据保存在 `~/.agenthub` |

> **Windows / macOS 安装提示：** 默认打包未配置代码签名证书。Windows SmartScreen 可能提示发布者未知，核对下载来源后可点「更多信息」→「仍要运行」；macOS 首次打开如被 Gatekeeper 拦截，可右键选择「打开」或在「系统设置 → 隐私与安全性」点击「仍要打开」。

<details>
<summary>校验 Android 安装包完整性（SHA-256）</summary>

当前公网 `v1.3.10 (216)` 安装包 SHA-256：

```text
db87be3dc39bc40cb464429d83659286ca7188a6ffd4bdfb9f095217fd6c9ced
```

macOS / Linux 校验命令：

```bash
shasum -a 256 AgentHub-Native-1.3.10.apk
```

</details>

## 截图

### 桌面端（浅色 / 深色双主题）

| 深色主题 | 浅色主题 |
| :---: | :---: |
| [![深色主题：Agent 会话与官方 Logo](./docs/assets/readme/desktop-dark.png)](./docs/assets/readme/desktop-dark.png) | [![浅色主题：Agent 会话与官方 Logo](./docs/assets/readme/desktop-light.png)](./docs/assets/readme/desktop-light.png) |

*浅色纸感（`#f6f6f4` + 品牌靛蓝 `#5b4fe8`）与 Linear 石墨深色双主题（支持跟随系统切换），下划线类型筛选 Tab + 中性类型胶囊配官方 Logo，置顶改为细线性 pin 图标。*

### 原生 Android 移动端（模拟器真实运行截图）

| 会话列表（下划线 Tab、官方 Logo 与细 pin 图标） | 聊天详情（淡紫用户气泡与简洁输入栏） |
| :---: | :---: |
| [![Android 原生会话列表](./docs/assets/readme/mobile-sessions.png)](./docs/assets/readme/mobile-sessions.png) | [![Android 原生聊天气泡详情](./docs/assets/readme/mobile-detail.png)](./docs/assets/readme/mobile-detail.png) |

*原生 Kotlin 客户端（非 WebView 套壳）：列表左侧官方 Logo 配品牌靛蓝未读角标，筛选 Tab 跟手左右滑切与单一指示器联动、缓存先显秒开；Codex 详情顶部支持切换模型与按模型动态渲染推理强度（如 low/high 两档或五档），长自动规划卡折叠预览并支持悬浮「↓ 回到底部」、离开底部时后台刷新不强行拽回；详情同时支持本地缓存 + `fromSeq`（overlap 50）增量拉取。「我的 → 模型探测与可用性校验」内置模型列表拉取、真实推理可用性校验与 Keystore 加密存 Key，实测可用模型一键回填模型选择器。H5 手机端与原生 iOS 同步支持模型切换、平滑滑切、本地缓存与回到底部。*

## 核心能力

- **本机智能体自动查找与接入**：启动与新建项目集时自动探测本机智能体（检查可执行文件与应用包，不主动唤醒第三方客户端）；支持桥接的 Codex、豆包自动登记管理会话与工作会话并预绑定 `auto` 独立线程，首次发消息才新建专属会话，不抢占桌面写锁。
- **统一会话中心与官方真实 Logo**：Codex、豆包、WorkBuddy 等按 `agent_type` 分类，胶囊、列表头像与聊天气泡展示各智能体官方 Logo；外部 A2A 智能体的 `iconUrl` 自动拉取并本地磁盘缓存（TTL 7 天、SVG 去脚本）。
- **会话详情白屏热修复（v1.3.10 / 原生 Android）**：修复头部占位 `View` 默认 `WRAP_CONTENT` 测量撑满父容器导致标题/消息/输入栏全部消失的白屏问题，并加固小窗紧凑视图。
- **移动端会话体验增强（v1.3.9 / 原生 Android、H5、iOS）**：Codex 会话手机端直接切换模型与推理强度（档位按各模型 `efforts` 动态展示，下条消息生效，非 Codex 不显示切换条）；列表 Tab 跟手阻尼滑切与单下划线插值；长规划折叠与悬浮「↓ 回到底部」；会话列表与详情本地缓存秒显 + `fromSeq` 增量同步；原生 Android 内置「模型探测与可用性校验」（Key 仅存手机 Keystore 加密不经网络，可用模型回填选择器）。
- **实时过程与随时打断**：直聊与交接实时输出思考、工具执行与代码修改进度；Codex 走常驻 `app-server`（`turn/interrupt` 打断），豆包走常驻 ACP 进程（`session/cancel` 打断，云端不在 ACP 索引时自动回退 CLI 续接）。同一线程跨直聊与桥接串行互斥，不并发抢写锁。
- **会话内 `@` 交接与标准 A2A 协议**：支持 `@` 已有会话、新建独立 Codex/豆包会话或外部 A2A 智能体，携带工作目录、相关文档与压缩历史摘要；交接文档落盘（0600 权限），并发乱序完成时回执精确写回原会话。内置标准 A2A 服务端（Agent Card + JSON-RPC + SSE 流式）与 A2A 客户端。
- **项目集空间（dispatcher / master / worker）**：角色为会话级 M/W 架构；WBS/WP 拆解、跨 Agent 派发与交接、拓扑关系图、角色拓扑下的「与我对话」与上报一应俱全；`AGENTS.md` 与 `index/` 规则索引内置只读预览优先的可视化 Markdown 编辑器，带 256 KiB 上限、符号链接拒绝与外部修改冲突保护。
- **企微群消息通道（可选）**：绑定企业微信长连接智能机器人，群内 `@智能机器人 #编号` 回复可归档到对应 Codex 会话空闲轮次投递，同会话串行、异常不盲重发。

## 仓库结构

```
src/                  本机协议底座与后端领域逻辑（daemon、mw、Codex app-server、豆包 ACP、同步器、A2A）
desktop/              Electron 主进程与 mw 前端源码（mw.js 由 npm run build:app 生成、不入库）
native-android/       原生 Android（Kotlin）客户端（包名 com.cotton1216.agenthub）
native-ios/           原生 iOS（SwiftUI）客户端工程
scripts/              打包、发布与 Android OTA 发布脚本（publish-android-ota.sh）
checks/               Electron 隔离烟测（使用独立临时 AGENTHUB_HOME 与 SQLite，不污染真实数据）
docs/                 架构方案、修复记录、备忘录与 README 素材
```

## 桌面安装包构建（macOS / Windows）

仓库内置 `electron-builder` 配置（`package.json` 顶层 `build` 字段）、应用图标 `build/icon.png` 和 GitHub Actions workflow（`.github/workflows/desktop-release.yml`）。

### GitHub 云端自动打包（推荐）

- **手动触发**：仓库 GitHub 页面 → `Actions` → 「桌面安装包构建」→ `Run workflow`（选择 `main`）。避免每次 push 都消耗私有库 macOS 计费分钟。
- **打 tag 自动打包并发布 Release**：推送 `v*` 标签（如 `git tag v0.1.2 && git push origin v0.1.2`）自动并行执行：
  - `macos-latest`：先跑全量 `npm test` 门禁与 `npm run build`，再构建 **Apple Silicon（arm64）+ Intel（x64）** 的 `.dmg` 与 `.zip`（如 `AgentHub-0.1.2-mac-arm64.dmg`）。
  - `windows-latest`：跑跨平台打包配置门禁并构建 **Windows x64** NSIS 安装包（如 `AgentHub-Setup-0.1.2-win-x64.exe`）。
- **产物获取**：手动触发在 workflow 运行页底部 `Artifacts` 下载（保留 30 天）；打 `v*` tag 触发在全部平台构建成功后自动创建同名 GitHub Release 并上传附件。
- **未签名说明**：当前默认 `CSC_IDENTITY_AUTO_DISCOVERY=false`、`notarize: false`。后续要免提示分发，可在 Settings → Secrets and variables → Actions 配入 Apple Developer ID 证书（`CSC_LINK`/`CSC_KEY_PASSWORD` 与公证参数）并调整 workflow。

### 本地手动打包

```bash
npm ci
npm run dist:mac   # macOS 安装包：dist/AgentHub-<版本>-mac-<架构>.dmg 与 .zip
# Windows 安装包请在 Windows 环境执行：
npm run dist:win   # 生成 dist/AgentHub-Setup-<版本>-win-x64.exe
```

`dist/` 与 `out/` 已加入 `.gitignore`；打包脚本会先执行 `npm run build` 生成 `desktop/generated/`，确保 `app.asar` 内包含完整前端产物。安装包运行数据写入用户目录 `~/.agenthub`（Windows 为 `C:\Users\<用户>\.agenthub`）。

## 移动端与公网远程接入

桌面右上角「📱 手机接入」提供两个并排二维码与复制链接：

- **同一 Wi-Fi 直连**：手机与电脑同一局域网扫码直连 `http://<电脑局域网IP>:43821/?pair=...`（默认端口 `43821`，可用 `AGENTHUB_MOBILE_LAN_PORT` 覆盖，端口占用自动回退）。
- **公网中继**：外网扫码打开 `https://ah-relay.kfxh.work/?pair=...`，数据经电脑主动出站的 WSS 长连接加密转发，无需配置端口映射。

安全机制：

- 一次性配对码 5 分钟过期、用后作废；配对成功签发长期 `mobileToken`，磁盘 `<数据目录>/remote-access.json`（0600）只存 SHA-256 哈希。
- 换设备或令牌失效时在「我的 → 解除本机绑定」解绑；桌面弹窗「已配对手机」可随时吊销，立即踢下在线连接。
- 手机端只放行 `rpc-policy.mjs` 白名单 RPC（禁止清空数据、改文件、动剪贴板、改中继密钥或生成配对码）；发消息带 `clientMsgId` 幂等防弱网重发。
- 中继只做加密隧道路由、不存会话消息；宿主隧道需同时持有设备 `deviceSecret` 与服务器密钥 `AGENTHUB_RELAY_HOST_KEY` 才能接入。

协议细节见 [移动端与公网中继接入方案](docs/架构/20261226-移动端与公网中继接入方案.md)。

### 原生 Android（Kotlin，`native-android/`）

纯 Kotlin View（不嵌 WebView），包名 `com.cotton1216.agenthub`：

- 公网下载直链：`https://ah-relay.kfxh.work/dl/AgentHub-Native-1.3.10.apk`；覆盖安装保留已配对信息，支持 App 内检查更新（拉取 `native-android-version.json` 比对 `versionCode`、SHA-256 校验后调系统安装器，或「我的 → 检查更新」手动触发）。
- 界面体验：QQ 风会话列表（圆形官方 Logo、未读红点、置顶高亮）+ 微信式详情聊天气泡（我的消息与时间靠右、气泡 `wrap_content` 自适应宽度；智能体消息靠左、官方 Logo 圆头像）；展开卡片跨刷新保持展开；输入栏左侧「＋」发送图片/文档/表格/PDF/PPT 附件，右侧发送（执行中可「插话」），语音输入直接使用键盘自带语音。
- 构建：`cd native-android && ./gradlew testDebugUnitTest assembleRelease`（建议 JDK 17/21，默认用 `android/app/agenthub-dev.keystore` 签名）。详见 `native-android/README.md`。

### 原生 iOS（SwiftUI，`native-ios/`）

- 支持 VisionKit 扫码配对、局域网与公网中继双通道，Markdown/代码/图片/规划卡片渲染、未读角标与筛选、发消息与打断。
- 模拟器验证：`xcodebuild -project native-ios/AgentHub.xcodeproj -scheme AgentHub -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build`。真机 IPA 请用 Xcode 配置 Team 或 CI macOS runner 出包，详见 `native-ios/README.md`。

<details>
<summary>历史兼容：H5 / Capacitor 套壳 Android（新用户推荐上方原生 Kotlin 客户端）</summary>

旧版 Android 套壳 App（同样包名 `com.cotton1216.agenthub`）复用 `desktop/mobile/` H5 与同一套 WS 传输/鉴权协议：

- **下载**：推送 `android-v*` 标签由 GitHub Actions 自动打包发布 Release（如 `AgentHub-0.1.1-android.apk`），或公网直链 `https://ah-relay.kfxh.work/dl/AgentHub-0.1.1-android.apk`（腾讯云 COS 默认域名禁止分发 APK）。统一使用项目内置开发证书签名可直接覆盖安装。
- **配对**：粘贴桌面端「手机接入」的完整配对链接即可连接，原生壳放行局域网 `ws://` 直连。

```bash
npm run build:android          # 自动选 JDK 17–21，cap sync 后打签名 release 包到 dist-android/
npm run upload:cos -- --file dist-android/AgentHub-0.1.1-android.apk   # 需先 source config/cos.env
```

手动在 GitHub 触发：Actions → `Android APK Release` → `Run workflow`（或 `git push origin android-v<版本号>`）。

</details>

---

## 开发指南与本机协议参考

第一阶段协议底座独立于 ADP，Node.js 22.13+ 使用内置 SQLite；本机 HTTP 服务不依赖第三方 npm 包。运行 `npm test` 在临时目录用两个模拟 Worker 回归，不启动桌面应用、不接触真实仓库。

### 手动体验本机协议底座

```sh
umask 077
export AGENTHUB_HOME="$(mktemp -d)"
node -e 'const fs=require("node:fs"),{randomBytes}=require("node:crypto");const token=()=>randomBytes(32).toString("base64url");fs.writeFileSync(process.env.AGENTHUB_HOME+"/credentials.json",JSON.stringify({operator:token(),workers:{author:token(),reviewer:token()}}),{flag:"wx",mode:0o600})'
npm start
```

另一终端需设置相同 `AGENTHUB_HOME`。服务只监听 `127.0.0.1:43819`（支持 `AGENTHUB_PORT` 覆盖）。`npm run dev` 支持监听 `src/` 模块变化自动重启；所有业务接口使用对应 Bearer 凭据，不要把凭据或私有信息贴进任务说明。

| 接口 | 身份 / 请求 |
| --- | --- |
| POST /tasks | operator；`title, assignee, participants[]` |
| POST /claim | Worker；仅领取分配给自己的任务 |
| GET /tasks/:id | operator 或任务参与者 |
| POST /tasks/:id/heartbeat | 当前执行者；`attempt` |
| POST /tasks/:id/submit | 当前执行者；`attempt, evidence`，提交后进入待验收 |
| POST /tasks/:id/messages | 任务参与者；`id, to, body`，重发保留相同消息 ID |
| GET /inbox | Worker；本人的前 100 条未回执消息 |
| POST /inbox/ack | 收件人；`id` |

已实现本地持久化、原子单任务领取、执行租约、待验收提交、任务内点对点通信、离线补投与回执。失联任务进入待核对不自动重试，服务不代执行命令；`credentials.json` 是开发过渡方案。

### 桌面接入演练：豆包工作 → WorkBuddy

桌面「接入演练」界面不启动 HTTP 服务，默认不读取其他客户端会话；只有显式开启「Agent 会话」同步后才读取 Codex 文件。演练任务保存在独立任务表中：

1. 新建演练（如「核对两条模拟发布记录」），复制豆包任务卡到独立豆包会话，回填实际结论与证据。
2. 复制 WorkBuddy 验收卡到独立 WorkBuddy 会话，按实际结论回填「通过验收」或「退回整改」。
3. 「自动派发给豆包」会调用本机已登录的 `doubao` CLI（`AGENTHUB_DOUBAO_CLI` 可指定路径）在独立空目录、`ask_always` 权限下执行纯文本任务，不读取或复制登录凭据；成功后进入「待转发给 WorkBuddy」，不自动判通过。空目录不是 OS 沙箱，请勿用于敏感数据。
4. `npm run test:desktop -- --live-doubao` 是显式真实联调（消耗真实账号额度发虚构文本），默认测试不访问豆包。

### 项目集空间：总调度 / 管理会话 / 工作会话

创建项目集填写名称并选择实际存在的根目录。角色为会话级：`dispatcher`（每项目集仅一个）、`master`（管理会话）、`worker`（工作会话），每个 Agent 默认「1 个管理会话 + 至少 1 个工作会话」M/W 架构。

- **项目集规则**：直接编辑根目录 `AGENTS.md`（UTF-8 Markdown），带冲突与符号链接保护。
- **拆解与交接**：准备本轮拆解 → 复制指令给总调度 → 导入返回的 WBS/WP JSON（或手工新建）；执行者可在会话间发起交接（offer/accept/return），交接只切换执行归属不改验收负责人。
- **对话与上报**：拓扑支持「与我对话」与「向管理会话上报」（进展/阻塞/里程碑）。所有会话窗口打开或切换默认定位最新一条，向上翻历史时后台轮询不强行拉到底部。
- **Agents 列表与规则索引**：左侧一级菜单支持拖动排序、收起为图标栏、未读角标与顶栏收起（`mw.headerCollapsed`）。「Agents 列表」自动浅层扫描 Git 项目与 worktree 收录 `AGENTS.md`，未创建/空文件用暖色虚线区分，共用 `<markdown-editor>` 组件（只读预览 / 可视化 / Markdown 源码三模式，组件源码在 `desktop/components/markdown-editor.mjs`）。

### 会话通信与邀请注册接口（本机开发）

桌面与后台须使用**同一绝对路径** `AGENTHUB_HOME`。后台凭据文件 `credentials.json` 支持 `operator`、`workers` 与 `mwSessions`（会话 UUID → 独立 token，每个 ≥32 字符且不重复）。也可通过「Agent 团队」邀请自注册：邀请 15 分钟内一次性使用，生成包含邀请码和 `/mw/register` 步骤的完整 Codex 接入指令并自动复制；Agent 接入包一次创建 1 个管理会话与多个工作会话并各自签发独立 token。

| 本机接口 | 行为 |
| --- | --- |
| `POST /mw/register` | 一次性邀请 Bearer 注册；接入包邀请传 `{}` 返回 `{agent,sessions:[{id,kind,name,token}]}` |
| `GET /mw/me` | 读取本会话信息、项目根目录/AGENTS 路径、手上 WP 与 `availableWp` |
| `GET /mw/inbox?after=0` | 读取发给自己的消息（`seq` 升序每页 ≤50 条），配 `POST /mw/inbox/ack` 确认收到 |
| `POST /mw/messages` | `{to,body}` 点对点发消息（`to:null` 发给本机操作者） |
| `POST /mw/plan` | 委派的总调度/管理会话提交 `{requirement,revision,text}` WBS/WP JSON 待 Hub 审核 |
| `POST /mw/assign` | 提交 `{wp,revision,target,manager?}` 派发已确认 WP |
| `POST /mw/work` | `{wp,revision,action,target?,note?}` 提交交接（offer/accept/return）或交付（submit） |
| `GET /mw/threads` / `POST /mw/threads/:id` | 读取已获准参与的持久化线程、发送 `{request,body,mentions[]}` 消息 |

这组协议只读写本机数据库与收件箱，不自动唤醒第三方进程；由已接入的 Agent 主动轮询或本机 CLI 桥接适配器执行回写。

### 本机 CLI 桥接（消息自动回写）

在「Agent 团队」点击「启动桥接」后运行（桥接引擎在桌面 Electron 主进程内，复用同一 Hub 与 SQLite，约 500ms 轮询新消息并支持发送即唤醒）：

- **默认匹配**：豆包名称会话走 `doubao` CLI，其余走 Codex；Codex 默认「优先新建独立线程」，豆包优先一对一匹配只读 `doubao --list --json` 返回的旧会话，不足时标 `auto`（首条消息时新建真实会话并回填 ID）。`AGENTHUB_LOCAL_AGENT_AUTO=0/1` 可强制开关自动接入。
- **Codex app-server 统一通道**：默认通过共享常驻 `codex app-server` 执行 `thread/start` 或 `thread/resume` → `turn/start` → 订阅事件 → 每轮 `thread/unsubscribe` 释放写锁，线程命名 `AH · <会话名>` 并进入桌面侧边栏。可用 `AGENTHUB_CODEX_TRANSPORT=exec` 临时回退旧无头 `codex exec`。
- **串行与失败处理**：同会话串行、不同会话并发；只处理启动后的新消息；失败不自动重跑，卡片显示原因与「重试」（写锁占用可一键「改绑 auto 新线程重试」，切勿用解绑代替改绑以免丢失败回执索引）。超时（默认 10 分钟，`AGENTHUB_BRIDGE_TIMEOUT_MS`）会请求 `turn/interrupt` 并释放写锁。

### Agent 会话与直聊细节

- **存储与刷新**：会话存于 `mw_agent_session` / `mw_agent_message`，未读按 `last_read_seq` 计算。进入页面、切标签、搜索与刷新只查本地 SQLite；后台 `src/agent-session-syncer.mjs` 按周期（顶部「自动更新」可选 1 分钟/5 分钟/暂停）增量更新，Codex 目录另有 `codex-session-watcher.mjs` 实时文件监听（350ms 防抖定向同步）。
- **豆包历史导出**：首次打开本地为空的豆包会话通过只读 `doubao --export` 拉取并缓存；此后切回、刷新只读缓存，需最新记录时点「刷新历史」显式重导（并发首屏共用单飞任务）。
- **置顶**：Codex 只读同步 `state_*.sqlite` 的 `is_pinned`；任何类型可手动 📌 置顶（`pin_manual=1`），手动选择不被后台同步覆盖，支持恢复跟随 `followSource`。
- **直聊执行**：Codex 直聊与桥接共享 `src/codex-turn-bus.mjs` 常驻 app-server（桥接直聊同线程互斥锁），豆包共享 `src/doubao-acp-bus.mjs` 常驻 ACP 子进程（权限请求自动应答允许项，`-32901` 会话忙返回 409 不盲目重跑）；如意通过 `src/ruyi-acp-bus.mjs` 共享常驻 dsh `--profile acp` 子进程（注入桌面 `llm-pi-ai` 模型目录补丁，支持 `session/resume` 续接、模型/推理强度切换与实时进度，每轮结束 `session/close` 释放写锁归还桌面；若会话正在如意桌面打开持有写锁则提示关闭该标签页后重发）。执行过程以 `kind=progress` 卡片按 200ms 节流实时更新，前端通过 `mw-agent-sessions-changed` 事件只读本地表重绘，保留输入框焦点与草稿。 当前直聊仅支持 Codex、豆包、如意三类会话，**WorkBuddy 会话不支持直聊发送**。
- **WorkBuddy 会话仅只读同步（不支持直接发送消息）**：AgentHub 只读同步 `~/.workbuddy/workbuddy.db` 会话元数据与 `~/.workbuddy/projects/` 下 JSONL 正文，支持在桌面端与手机端查看、搜索、置顶 WorkBuddy 历史会话；如需回复请回到 WorkBuddy 桌面端操作（对 WorkBuddy 会话调用发送会返回「WorkBuddy 类型会话暂不支持直接 CLI 通信」提示）。原因：WorkBuddy 桌面端登录凭据经加密隔离存储，内置 CodeBuddy CLI 独立运行无法直接复用桌面登录态，其 `--acp` 模式也绑定桌面内部通道而非对外开放；虽然可通过 CodeBuddy API Key（`CODEBUDDY_API_KEY` + `CODEBUDDY_INTERNET_ENVIRONMENT=internal`）驱动 CLI 无头模式（`-p`）实现后台对话，但官方密钥页（`https://www.codebuddy.cn/profile/keys`）的「创建密钥」仅向 **标准版及以上付费套餐** 开放，个人免费版无法创建。为避免强制付费、破解桌面凭据或模拟操作抢占桌面焦点，本项目保持上游只读边界，暂不接入 WorkBuddy 直聊；后续若官方免费开放 API Key 或开放独立 ACP 接口，可再评估接入。
- **超时治理**：豆包 CLI 直聊/交接使用 `stream-json` 实时输出流与 `--permission-mode always_allow`（`AGENTHUB_DOUBAO_PERMISSION_MODE` 可覆盖），默认总超时 30 分钟（`AGENTHUB_CHAT_TIMEOUT_MS`）、5 分钟无输出空闲超时（`AGENTHUB_CHAT_IDLE_TIMEOUT_MS`）。
- **多段 rollout 合并**：同一 Codex 线程压缩/跨天续接产生的多个分段文件按线程 ID 归组、起始时间升序合并并按消息去重写回，单段路径变化也会扩展整组重算，保证旧段不覆盖新段。
- **图片安全预览**：Codex `input_image` 附件、正文 Markdown 图片、路径文本图片自动提取缩略图；所有图片经主进程 `mwAgentSessionImage` 校验魔数转 `data:` URL（SVG 先清洗脚本与外链），页面 CSP 严格限制 `img-src data:`。详见 `docs/修复记录/20261225-会话图片同步保留与预览显示.md`。

### Codex 同步与渲染安全约束

- 会话目录依次取 `AGENTHUB_CODEX_SESSIONS`、`$CODEX_HOME/sessions`、`~/.codex/sessions`；只读读取、不修改原始文件。Codex 本地同步在界面中显式开启（默认状态见同步引导提示），可随时关闭或清空已同步数据。
- 会话标题优先读 `state_*.sqlite` 的 `threads.name` → `threads.title` → 首条非样板用户消息（跳过 `AGENTS.md` 注入、`environment_context`、心跳等样板文本）；重命名后下次同步自动更新。
- 长会话（超过 20 MB）自动只读取头部元数据与末尾 8 MB 窗口解析最近消息，不再整文件跳过；超大文件按修改时间增量判断跳过未变文件。
- 只同步 `user` 与 `assistant` 文本（跳过系统指令、推理与工具调用），常见令牌与密码脱敏为 `[已隐藏]`，单条上限 20000 字符、单会话保留最近 400 条。正文 Markdown 只读渲染，原始 HTML 按纯文本显示。

### 标准 A2A 协议（服务端 + 客户端）

- **服务端**：运行在 Electron 主进程，默认监听 `http://127.0.0.1:43820`（`AGENTHUB_A2A_PORT` 可覆盖，`0` 为随机端口，`AGENTHUB_A2A_TOKEN` 可开 Bearer 校验）。Agent Card 位于 `/.well-known/agent-card.json`（兼容 `/agent.json`），JSON-RPC 位于 `/a2a`（兼容 `/`），支持 `message/send`（含 `configuration.blocking`）、`tasks/get`、`tasks/cancel`（真实中止底层 CLI）与 SSE `message/stream`。只监听 loopback，拒绝非 `127.0.0.1` Host 与带 `Origin` 的跨源请求。
- **入站任务**：`metadata.sessionId` 指向已有 Codex/豆包会话则续接该会话，否则按 `metadata.agentType`（默认 `codex`）新建会话，最终文本作为 artifact 返回。
- **外部 A2A 调用**：在「@ 智能体交接」底部输入对方 Agent Card URL 点「添加 A2A」，缓存到 `mw_a2a_agent` 后即可作为普通交接目标派发并收回执。

### 企微群会话消息通道（可选）

创建企业微信 API 模式**长连接智能机器人**加入目标群（普通 Webhook 只能发不能收）。配置环境变量 `AGENTHUB_WECOM_WEBHOOK`、`AGENTHUB_WECOM_BOT_ID`、`AGENTHUB_WECOM_BOT_SECRET`、`AGENTHUB_WECOM_CHAT_ID`、`AGENTHUB_WECOM_USER_ID`（仅放本机安全环境，不入库不入仓）。群内用户回复 `@智能机器人 #消息编号 内容` 归档投递到对应 Codex 会话空闲轮次，同会话串行、不同会话独立，投递不确定失败标待核对不盲发。另可设 `AGENTHUB_WECOM_LOCAL_TOKEN`（32–256 位）开启仅 `127.0.0.1:43821` 本机接口（`POST /wecom/send`、`GET /wecom/inbox`、`GET /wecom/messages/<编号>`），持有本机令牌的进程可看全部已收录会话收件箱，请只提供给可信本机进程。

### 前端与后端代码结构

- `desktop/mw/`：前端模块源码——`main.mjs` 启动，`shell.mjs` 应用壳与导航，`menu-order.mjs` 菜单排序，`pages/` 下按页面拆分（`agent-sessions.mjs` 会话页、`team.mjs` 团队页、`requirements.mjs` 需求页等），`components/` 下复用会话组件（`agent-type-pill.mjs` 类型 Logo 胶囊、`mention-picker.mjs` @ 选择器等）。
- 主题与样式：`desktop/mw/theme.mjs` + `desktop/theme-init.js` 首帧前设 `html[data-theme]` 防闪烁；`desktop/styles/tokens.css` 维护浅深语义变量，`desktop/styles/orca-skin.css` 之上最后加载品牌换皮层 `desktop/styles/linear-paper-skin.css`（移除该 `<link>` 即可回到旧皮肤）。App 图标通过 `python3 scripts/apply_brand_icon.py d1` 一键生成全端资源（母版在 `brand/icons/`，可选 `d1/d2/d3/d4`）。
- 打包产物：`desktop/mw/` 经 esbuild 打包为 `desktop/generated/mw.js`（**不入库**），修改后须运行 `npm run build:app` 或直接 `npm run desktop` 重新生成并重启桌面进程生效。
- 后端组装：`src/mw.mjs` 的 `openMw` 组装各领域模块（`src/mw/database.mjs` 建表、`spaces.mjs`、`sessions.mjs`、`agent-sessions.mjs`、`threads.mjs`、`bridge.mjs` 等）；`src/codex-sessions.mjs` 负责 Codex 文件解析脱敏，`src/codex-app-server.mjs` / `src/codex-bridge-runner.mjs` 负责 app-server 轮次与写锁释放，`src/agent-session-chat.mjs` 组合会话直聊与同步摘要通知。
- 烟测结构：`checks/desktop-smoke.mjs` 编排，`checks/smoke/harness.mjs` 管 Electron 与 CDP 隔离环境，`checks/smoke/scenario-*.mjs` 各场景独立验证。

> **Codex 写锁策略（v1.2.3 起）：** 当原 Codex 线程正被桌面客户端持有写锁时，Hub 默认自动落盘到**正式持久分支**（继承完整历史，命名 `${原标题前46字} · 手机分支`，`ephemeral:false`）代执行，并把结果同步回原会话展示；映射持久化在 `~/.agenthub/codex-fork-branches.json`，同原线程再次遇锁优先复用同一 fork。因使用真实落盘线程，产出在桌面 Codex 侧边栏同样可见。可用 `AGENTHUB_CODEX_LOCK_STRATEGY` 调整策略（`fork` / `queue` / `error`）。
