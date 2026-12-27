# AgentHub 跨端 UI 与品牌图标重设计方案（提案稿）

- 日期：2026-12-27
- 分支：`feat/ui-visual-redesign`（基于 `origin/main` e9d6d15，未改生产代码）
- 交付物：4 张高保真效果板 PNG、3 款品牌图标 SVG 矢量母版与 1024px PNG

## 1. 参考风格筛选（来自附件 10 种风格 + Impeccable 等 Skill）

| 参考方向 | 适合借鉴的部分 | 是否作为主风格 |
| --- | --- | --- |
| **Linear** | 紧凑的信息密度、极淡分割线、精确字重层级、图标轨道（Rail）+ 侧栏 + 主区三栏骨架、快捷键（⌘K）心智 | ✅ 骨架首选 |
| **Notion** | 暖白/纸面阅读底色、正文去框排版、轻量标签与块级卡片 | ✅ 阅读体验首选 |
| **Figma** | 1.5–1.7px 统一描边的线性工具图标、克制的面板分隔 | ✅ 图标体系参考 |
| **Supabase** | 翡翠绿作为在线/运行状态色很干净；主色也偏深绿 | ⚪ 仅借用状态绿 `#10B981` |
| **Stripe** | 紫调精致，但渐变光晕偏营销官网、大屏留白多 | ❌ 不适合工具型桌面软件 |
| **Apple 原生** | 材质与圆角质感好，但大留白、大标题会浪费 PC 信息密度 | ⚪ 仅参考圆角与材质过渡 |
| **Airbnb / Spotify** | 强品牌红 / 荧光绿个性太跳，长时间看会话易疲劳 | ❌ |
| **IBM Carbon / 奢侈克制** | 0px 直角严肃工程感过重 / 金衬线偏奢侈品海报 | ❌ |

**推荐结论：Linear 精密骨架 × Notion 纸面阅读 × Figma 线性工具图标**，主色沿用并收敛为靛蓝紫 `#4F46E5`（深色模式 `#6D6AF8`），提供浅色与深色双主题。

## 2. Impeccable 及其他 Skill 怎么用

- **Impeccable**（`pbakaus/impeccable`）：文中列 21 个指令，官方新版已扩充到约 **24 个命令**，并新增原生移动端适配 playbook（如 `ios`/`android`/`adaptive` 与 `audit.native`）。它的强项是**改现有界面**：先 `init`（PRODUCT.md）和 `document`（DESIGN.md）确定上下文，再 `critique`/`audit`（只评不改），最后针对性调 `layout`、`distill`、`quieter`、`typeset`、`colorize`、`adapt`、`polish`。本方案的效果稿正是按 `distill`（去胶囊堆砌）、`quieter`（降噪）、`typeset`（层级）、`extract`（抽 Token）的思路做的。
- **UI-UX-pro-max-skill**：适合从 0 到 1 定风格系统，本项目已有产品，不必重来。
- **Taste Skill / redesign-skill**：可参考其对“高级感留白、弹簧动效”的要求，但部分风格偏展示型网页。
- **Better Icons / Lucide**：推荐直接在仓库内置一份 **Lucide 线性 SVG 图标子集（MIT License）**，离线可用，彻底替换 emoji（📌、💬、🔔、⚙️）与零散自绘小图标；智能体头像继续用项目已有的官方真实 Logo（`agent-logos.mjs` / `agent_logo_*.png`）。
- 当前**尚未在本机安装任何第三方 Skill**；如需要可后续安装 Impeccable 辅助逐页验收。

## 3. 现状诊断（为什么显得简陋）

1. **品牌图标**
   - PC/macOS/Windows 共用 `build/icon.png`：蓝渐变圆角块 + 老式斜角高光 + 三白点连线 + 粗黑体「AH」，像模板剪贴画。
   - Android 直接引用 `drawable/ic_launcher.xml`：蓝底 + 矩形块拼出的「AI」，**没有 `mipmap-anydpi-v26` Adaptive Icon（前景/背景分层）**，被系统圆形或方圆形蒙版裁剪后比例失衡。
   - iOS `native-ios/AgentHub` 尚未配置 `Assets.xcassets` / AppIcon。
2. **PC 桌面页**
   - 原生 macOS 灰标题栏 + 第二行一长排带边框的 HTML 灰框按钮和下拉框（项目集空间、接入演练、浅色/深色/系统、手机接入、项目集下拉、+新建、孤立 `↑`），视觉嘈杂。
   - 侧栏 `99+`/`44` 大红角标、emoji 📌，右侧大片灰底留白只放一张白框卡，存在“灰框套灰框”。
3. **手机端**
   - H5 移动端底栏使用 emoji（💬/🔔/⚙️）。
   - 原生 Android 1.3.3 刚加了彩色类型胶囊 + 黄色置顶胶囊 + 蓝色手机分支胶囊，单个列表项同时出现 3 种颜色胶囊，视觉偏杂（1.3.3 的左右滑切 tab、按住说话、气泡宽度交互本身已验证好用，全部保留）。

## 4. 新设计方案（对应效果图 02–04）

### Design Token
| Token | 浅色 | 深色（Linear 式） |
| --- | --- | --- |
| 窗口/主阅读纸面 | `#FFFFFF` / `#FAFAFC` | `#121318` |
| 侧栏 / 图标轨道 | `#FAFAFC` / `#F6F6F8` | `#14151B` / `#101116` |
| 分割线（0.5–1px） | `#E8E8ED`（内缩） | `#24252F` |
| 主文字 / 次文字 | `#17171C` / `#7C7C88` | `#EDEDF2` / `#8B8C99` |
| 品牌强调 | `#4F46E5`（浅底 `#ECEBFF`） | `#6D6AF8` |
| 在线状态 | `#10B981`（6px 圆点） | `#34D399` |
| 圆角规范 | 按钮 7–8px、卡片 11–12px、输入卡 14px、图标 squircle | 同左 |
| 图标线宽 | 1.7px（小尺寸 1.8–2px） | 同左 |

### PC 端（02 浅色 / 03 深色）
- 开启 `titleBarStyle: 'hiddenInset'`，将默认灰标题栏与顶栏融合成一行 50px 顶栏（左侧红黄绿灯留位 → 项目集切换 pill → 分段控件「项目集空间 / 接入演练」→ 右侧 `⌘K` 搜索胶囊 + 3 个无框线性图标按钮 + 唯一实心主色按钮 `+ 新建`）。
- 主体改为经典三栏：**58px 线性图标轨道（Rail）** + **266px 会话侧栏**（搜索、文字筛选 tab、置顶/最近分组、官方 Logo 头像、6px 未读蓝点、细 pin 图标）+ **自适应主会话区**（居中最大宽 900px）。
- 消息流：用户气泡浅灰圆角，助手正文去框排版，计划/步骤收进 1px 细边卡片，代码/diff 用深石墨色块；执行轨迹折叠成一行可展开。底部悬浮圆角输入卡（模型/分支 chip 低饱和灰）。
- 实施原则：**尽量不改业务 DOM 与 JS 逻辑**，新增一层换皮 CSS（延续现有 `orca-skin.css` 换皮不换骨模式），仅顶栏与 rail 需要少量结构调整；回滚只需移除样式引用。

### 手机端（04 列表 + 详情）
- 列表：白底 + 0.5px 内缩分割线替代圆角卡片框；顶部「桌面在线」大横幅收敛为标题下方一行状态小字；筛选 tab 改为**下划线指示器**，**保留 1.3.3 左右滑切手势**并让下划线跟手滑动。
- 降噪取舍：**去掉彩色类型文字胶囊**（官方 Logo 已一眼识别），置顶改小号灰色线性 pin 图标，仅给「手机分支」保留极浅的中性 mono 标签；未读改品牌靛蓝小圆角数字徽标（普通未读用 7px 小蓝点）。
- 详情页：用户气泡浅靛蓝 `#EEF0FF`，助手正文白纸舒展排版（14px / 1.68 行高），代码与 diff 用深色块，执行过程折叠成一行。底部输入框收拢为胶囊（`+` / 输入 / 麦克风 / 圆形发送），底部导航 emoji 换 1.7px 线性 SVG。按住说话交互保留，仅升级浮层配色。

## 5. 品牌图标方案（01 对比板）

- **A · 立方棱面（推荐）**：深石墨底 + 三块分离的靛蓝紫等距立方切面，寓意多个智能体模块聚合为一个 Hub。深色/浅色 Dock 均压得住，小尺寸（20–48px）最干净。
- **B · 晶格星核**：明亮靛蓝渐变底 + 3 个圆角方块与右下星核圆点，轻快、亲和，强调多任务与协作空间。
- **C · 棱锋几何**：蓝紫渐变底 + 纯几何切角字母 A（非字体），品牌首字母直属性强。

### 定稿后落地范围
- PC：替换 `build/icon.png`（1024px），生成 `.icns`（macOS）与 `.ico`（Windows）；`desktop/main.mjs` 窗口 icon 与门户 `portal/public/assets/icon.png` 视确认同步替换。
- Android：新增 `mipmap-anydpi-v26/ic_launcher.xml`（`<background>` 纯色/渐变 + `<foreground>` 矢量，主体控制在内圈 66dp 安全区），API 26 以下用 legacy mipmap PNG；替换 `AndroidManifest.xml` 引用。发布 OTA 需 `versionCode` 从 209 升至 210 并递增 `versionName`。
- iOS：补齐 `Assets.xcassets/AppIcon.appiconset` 与 `project.pbxproj` 引用；出包按规范推分支走 GitLab Runner，不在会话内手搓签名包。

## 6. 待确认选项

1. 视觉主基调：A 推荐「浅色纸感 + Linear 深色双主题」，还是只做其一 / 更偏纯深色极客？
2. 列表降噪：是否接受去掉 1.3.3 的彩色类型胶囊（保留官方 Logo + 细 pin + 中性分支小标签）？
3. 品牌图标选 A / B / C，主色是否维持 `#4F46E5`？
4. 代码改造覆盖端：仅 PC Electron + 原生 Android，还是连同 H5/Capacitor、iOS 原生、门户 `portal/` 一起换？
5. 是否在本机/Codex 安装 Impeccable Skill 用于后续逐页 `audit` / `polish`？
