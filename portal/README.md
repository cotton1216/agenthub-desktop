# 项目门户（Projects Portal）

多项目产品介绍与使用说明门户，采用 **History API path 路由**（非 `#` hash 路由），支持后续接入更多项目的介绍与使用说明。

## 线上入口与路由表

线上挂载在 `https://ah-relay.kfxh.work/portal/` 下（复用现有域名与 HTTPS 证书，通过 nginx `location ^~ /portal/` 独立静态托管，不影响 `/dl/` 安装包分发与中继 `/` 反代）：

| 路径 | 内容 |
| --- | --- |
| `/portal/` | 门户总览页（展示已注册的全部项目卡片） |
| `/portal/agenthub` | Compere（原 AgentHub）产品介绍页（Hero、特性、桌面/手机截图画廊、下载、FAQ） |
| `/portal/agenthub/guide` | Compere 使用说明书（安装、扫码配对、智能体同步机制、日常技巧、FAQ） |
| `/portal/agenthub/releases` | 版本更新记录时间线 |

本地 `node portal/server.mjs` 启动后同时支持根路径（`http://127.0.0.1:5173/agenthub`）与 `/portal/` 前缀（`http://127.0.0.1:5173/portal/agenthub`）。默认端口 5173（遵循本机前端预览固定 5173 规范，若被占用不会抢占，请释放后用默认端口，或 `PORT=xxxx` 临时覆盖）。nginx 侧 `try_files` 回退到 `/portal/index.html`，因此直接刷新多级路径不会 404。

## 目录结构

```
portal/
├── server.mjs          # 零依赖本地静态服务器（SPA fallback + /portal 前缀模拟）
├── deploy.sh           # 一键部署到服务器（自动备份 nginx、nginx -t 校验失败自动回滚、线上路由验证）
├── public/             # 部署目录（自包含静态资源，无外部 CDN 依赖）
│   ├── index.html      # SPA 入口（自动识别挂载 base，支持多级 path 加载资源）
│   ├── styles.css      # 视觉设计 Token 与响应式样式
│   ├── app.js          # 路由、页面渲染、画廊切换、Lightbox、复制与目录高亮
│   ├── assets/         # 图标、官方 Logo、主视觉与桌面/手机实拍截图
│   └── projects/
│       ├── manifest.js # 项目注册表（新增项目在此加一项）
│       └── agenthub.js # Compere 项目介绍、使用说明、版本记录数据
```

## 如何新增下一个项目

只需三步，无需改动框架代码：

1. **在 `public/projects/manifest.js` 数组中添加一项**：
   ```js
   {
     slug: 'my-project',           // 决定路由：/portal/my-project
     name: '我的新项目',
     tagline: '一句话简介',
     icon: 'assets/my-icon.png',   // 图片放入 public/assets/
     badges: [{ text: 'v1.0.0', type: 'blue' }],
     summary: '门户卡片上的项目介绍摘要',
   }
   ```
2. **新建 `public/projects/my-project.js`**，写入 `window.PORTAL_PROJECTS['my-project'] = { ... }`，结构参照 `agenthub.js`：
   - `hero`：`slogan`、`desc`、`badges`、`banner`、`ctas`（`to` 走站内路由，`href` 跳外链）
   - `features`：特性卡片列表（`icon` 写 `assets/logo-xxx.png`（裸文件名也会自动补 `assets/` 前缀），或用 `glyph: 'sync' | 'shield'` 内置图标）
   - `galleries`：分组截图画廊（点击可放大）
   - `downloads`：平台下载卡（可带 `sha256` 复制按钮）
   - `faq`：常见问题折叠列表
   - `guide`：使用说明章节数组，每节 `id`、`title` 与 `blocks` 内容块：
     - `{ type: 'p' | 'h3', text }` 段落 / 小标题
     - `{ type: 'list', items: [...] }` 无序列表
     - `{ type: 'steps', items: [{ title, desc }] }` 编号步骤卡
     - `{ type: 'callout', tone: 'info'|'warn'|'success', title, text }` 提示框
     - `{ type: 'code', lang, text }` 带复制按钮的代码块
     - `{ type: 'table', headers, rows }` 表格
     - `{ type: 'linkbox', text, href }` 下载/跳转按钮
   - `releases`：版本记录数组 `{ version, date, tag, type, title, items }`
3. **运行 `bash portal/deploy.sh`** 部署上线，新项目的 `/portal/my-project` 与 `/portal/my-project/guide` 即刻生效。

## 部署说明

```bash
bash portal/deploy.sh          # 默认使用 ssh 别名 as（root@123.207.201.177）
bash portal/deploy.sh <别名>    # 也可指定其他 ssh 别名
```

脚本行为：
- 静态文件同步到服务器 `/www/wwwroot/ah-portal/portal/`。
- 幂等维护 `/www/server/panel/vhost/nginx/ah-relay.kfxh.work.conf` 中 `# BEGIN project-portal` ~ `# END project-portal` 标记块。
- 每次修改 nginx 前自动备份原配置为 `.bak-portal-<时间戳>`；若 `nginx -t` 或 `reload` 失败自动恢复原配置并中止。
- 部署后自动请求全部线上路由做 HTTP 200 校验。
