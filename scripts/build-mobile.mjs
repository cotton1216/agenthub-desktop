import { build } from 'esbuild';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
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

for (const file of ['index.html', 'styles.css', 'manifest.webmanifest']) {
  copyFileSync(join(root, 'desktop/mobile', file), join(mobileOut, file));
}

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
