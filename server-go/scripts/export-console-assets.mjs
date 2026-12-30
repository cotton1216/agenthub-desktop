// 从仓库事实源 src/cloud/cloud-console-assets.mjs 导出 /cloud 控制台最终静态资源，
// 写入 internal/cloudhttp/assets/ 供 go:embed 内嵌。
//
// 为什么需要这一步：控制台 HTML/CSS/JS 是手工维护的模板字符串（JS 资产在模块加载时
// 内联 buildArtifactGroups/mergeArtifactRows 的函数源码），Go 侧不重写这 1500+ 行前端，
// 而是在构建期导出逐字节一致的产物并内嵌，保证 /cloud 控制台与 Node 版完全同源。
//
// 用法（在仓库根或任意目录）：node server-go/scripts/export-console-assets.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url)); // server-go/scripts
const repoRoot = resolve(here, '..', '..');
const srcUrl = pathToFileURL(resolve(repoRoot, 'src/cloud/cloud-console-assets.mjs')).href;

const { CLOUD_CONSOLE_HTML, CLOUD_CONSOLE_CSS, CLOUD_CONSOLE_JS } = await import(srcUrl);

const outDir = resolve(here, '..', 'internal/cloudhttp/assets');
mkdirSync(outDir, { recursive: true });
writeFileSync(resolve(outDir, 'index.html'), CLOUD_CONSOLE_HTML);
writeFileSync(resolve(outDir, 'styles.css'), CLOUD_CONSOLE_CSS);
writeFileSync(resolve(outDir, 'app.js'), CLOUD_CONSOLE_JS);

console.log(
  'exported console assets ->',
  outDir,
  { html: CLOUD_CONSOLE_HTML.length, css: CLOUD_CONSOLE_CSS.length, js: CLOUD_CONSOLE_JS.length },
);
