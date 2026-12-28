import { build } from 'esbuild';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

const root = process.cwd();
const mobileOut = join(root, 'desktop/generated/mobile-app');
mkdirSync(mobileOut, { recursive: true });

await build({
  entryPoints: [join(root, 'desktop/mobile/main.mjs')],
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: 'es2022',
  outfile: join(mobileOut, 'app.js'),
  logLevel: 'warning',
});

for (const file of ['styles.css', 'manifest.webmanifest']) {
  copyFileSync(join(root, 'desktop/mobile', file), join(mobileOut, file));
}

// 静态资源指纹：app.js / styles.css 挂内容 hash，避免移动端浏览器或 Service Worker 拿着旧 JS 跑（改版后双击改名等入口失效）
const assetVersion = name => createHash('sha1').update(readFileSync(join(mobileOut, name))).digest('hex').slice(0, 10);
const versionedIndex = readFileSync(join(root, 'desktop/mobile/index.html'), 'utf8')
  .replace('href="/styles.css"', `href="/styles.css?v=${assetVersion('styles.css')}"`)
  .replace('src="/app.js"', `src="/app.js?v=${assetVersion('app.js')}"`);
writeFileSync(join(mobileOut, 'index.html'), versionedIndex);

// 同时产出可直接上传到公网服务器的独立 Relay 目录（单文件服务端 + 移动端静态页）
const relayOut = join(root, 'dist-relay');
const relayPublic = join(relayOut, 'public');
mkdirSync(relayPublic, { recursive: true });
await build({
  entryPoints: [join(root, 'relay/server.mjs')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outfile: join(relayOut, 'relay-server.mjs'),
  logLevel: 'warning',
});
for (const file of ['index.html', 'styles.css', 'app.js', 'manifest.webmanifest']) {
  copyFileSync(join(mobileOut, file), join(relayPublic, file));
}
writeFileSync(join(relayOut, 'package.json'), JSON.stringify({ name: 'agenthub-relay-runtime', private: true, type: 'module', version: '1.0.0' }, null, 2));
console.log('mobile-app & dist-relay built');
