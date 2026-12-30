package cloudhttp

import _ "embed"

// 控制台静态资源由 server-go/scripts/export-console-assets.mjs 从仓库事实源
// src/cloud/cloud-console-assets.mjs 导出（构建期一次性生成，随仓库提交）。
// 与 Node 版 /cloud、/cloud/、/cloud/app.js、/cloud/styles.css 逐路由对应。

//go:embed assets/index.html
var embeddedConsoleHTML []byte

//go:embed assets/app.js
var embeddedConsoleJS []byte

//go:embed assets/styles.css
var embeddedConsoleCSS []byte
