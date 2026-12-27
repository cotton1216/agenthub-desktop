# 借鉴 UI-SKILLS 落地 Stripe 门户与 Linear 桌面精修（2026-12-27）

## 背景与借鉴来源
用户提供今日头条文章《10 种顶级 UI 设计风格 Skills》（https://m.toutiao.com/is/rj7wU9QSazM/ ），询问是否可借鉴。10 种风格不做混用，而是按场景精选 4 套并制定项目规范 `docs/设计方案/20261227-Hub专用UI风格Skill借鉴规范.md`：
- 桌面骨架：01 Linear 极简（与既有 `linear-paper-skin.css` 同源延续）
- 会话正文阅读：02 Notion 温暖极简
- 工具调用 / 代码块：04 Supabase 终端美学
- 门户官网：05 Stripe 精致信任感（首屏 Hero 局部借 Apple 大留白）
- 不采用为主风格：Figma 纯黑白、Airbnb 红、Spotify 绿、IBM 0 圆角、奢侈金衬线。

## 落地改动
1. **门户 `portal/public/styles.css`（追加 Stripe 精修层，已部署线上）**：
   - 圆角收敛：`--radius: 12px`、`--radius-sm: 10px`、按钮 `8px`（原 18px / 11px）。
   - 阴影改蓝紫多层阴影（静置柔和、悬停 `0 12px 32px rgba(91,79,232,0.12)` 并 `translateY(-2px)`）。
   - 首屏 Hero 由原偏亮的深蓝渐变改为深靛紫渐变（`#110e2c -> #221a54 -> #3c2ba6` + 紫色径向高光），标题 `600` 半粗 + 负字距 `-0.028em`，slogan 用 `400` 轻字重 `#ddd8ff` 形成层次。
   - 使用说明页 `page-banner` 同步深靛紫，增加键盘 `:focus-visible` 焦点环。
2. **桌面 `desktop/styles/linear-paper-skin.css`（追加精修层，已随桌面加载生效）**：
   - 深色画布对齐 `#0f1012`、卡片 `#17171b`、边框改半透明 `rgba(255,255,255,0.075)`。
   - 状态徽章（`.mw-agent-status-badge`）改为 Linear 式 6px 彩色小圆点 + 文字（运行中琥珀脉冲、完成绿、失败红、取消灰），弱化大色块。
   - 工具块标签改 Pill 胶囊；`.mw-agent-tool-code` 与 `.mw-rich-text pre` 统一深墨底 `#0d1117` + JetBrains Mono/SF Mono 等宽字体栈。
   - 助手正文行高 `1.7`、段落间距 `8px`（Notion 阅读感）；补 `:focus-visible` 焦点环。
3. **顺手修复存量 P0 bug**：CDP 截图验收时发现桌面点开会话报 `result is not defined`，已修复并单独落档 `docs/修复记录/20261227-会话详情打开报result-is-not-defined.md`。

## 实测证据
- 门户：本地 1440 桌面 + 390 手机视口验收后，`bash portal/deploy.sh` 部署线上，6 个路由全部 HTTP 200，线上 CSS 确认包含精修层标识；另用 Chrome 对线上地址实截了手机视口图。
- 桌面：Electron 重载加载正式 CSS 文件（非内联注入），浅色与深色模式均正常渲染会话正文与工具块，`pageerror` 为空；截图后已将主题恢复为浅色。

### 门户桌面首屏与卡片
![门户桌面首屏](assets/20261227-portal-stripe-desktop.png)

### 门户线上手机视口
![门户线上手机](assets/20261227-portal-stripe-online-mobile.png)

### 桌面端浅色与深色
![桌面浅色](assets/20261227-desktop-linear-light.png)
![桌面深色](assets/20261227-desktop-linear-dark.png)

## 风险与回滚
- 均为 CSS 末尾追加覆盖层，不改 DOM 与布局尺寸契约；桌面回滚删除 `linear-paper-skin.css` 末尾「2026-12-27 Skill 精修层」段落，门户回滚删除 `styles.css` 末尾「Stripe 精致门户精修层」段落并重新执行 `bash portal/deploy.sh`。
