import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultRelayWsFromLocation, DEFAULT_PUBLIC_RELAY_WS, httpToWsBase } from '../desktop/mobile/transport.mjs';
import { isAllowedLanWsOrigin } from '../src/remote/lan-server.mjs';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');

test('defaultRelayWsFromLocation 原生壳 localhost 回退默认公网中继，浏览器保持原域名', () => {
  const prevFlag = globalThis.__AGENTHUB_NATIVE_SHELL__;
  try {
    globalThis.__AGENTHUB_NATIVE_SHELL__ = true;
    assert.equal(defaultRelayWsFromLocation(new URL('https://localhost/')), DEFAULT_PUBLIC_RELAY_WS);
    assert.equal(defaultRelayWsFromLocation(new URL('capacitor://localhost')), DEFAULT_PUBLIC_RELAY_WS);
    assert.equal(defaultRelayWsFromLocation(new URL('http://192.168.1.10:43821/')), 'ws://192.168.1.10:43821/ws/mobile');

    globalThis.__AGENTHUB_NATIVE_SHELL__ = false;
    assert.equal(defaultRelayWsFromLocation(new URL('https://ah-relay.kfxh.work/')), 'wss://ah-relay.kfxh.work/ws/mobile');
    assert.equal(defaultRelayWsFromLocation(new URL('http://127.0.0.1:43821/')), 'ws://127.0.0.1:43821/ws/mobile');
    assert.equal(httpToWsBase('http://192.168.1.10:43821/'), 'ws://192.168.1.10:43821/ws');
  } finally {
    if (prevFlag === undefined) delete globalThis.__AGENTHUB_NATIVE_SHELL__;
    else globalThis.__AGENTHUB_NATIVE_SHELL__ = prevFlag;
  }
});

test('LAN WS Origin 校验保留同源校验并放行原生壳本地 Origin', () => {
  assert.equal(isAllowedLanWsOrigin('', '192.168.1.10:43821'), true);
  assert.equal(isAllowedLanWsOrigin('null', '192.168.1.10:43821'), true);
  assert.equal(isAllowedLanWsOrigin('http://192.168.1.10:43821', '192.168.1.10:43821'), true);
  assert.equal(isAllowedLanWsOrigin('https://localhost', '192.168.1.10:43821'), true);
  assert.equal(isAllowedLanWsOrigin('http://localhost:5173', '192.168.1.10:43821'), true);
  assert.equal(isAllowedLanWsOrigin('capacitor://localhost', '192.168.1.10:43821'), true);
  assert.equal(isAllowedLanWsOrigin('https://evil.example.com', '192.168.1.10:43821'), false);
  assert.equal(isAllowedLanWsOrigin('http://evil-localhost.example.com', '192.168.1.10:43821'), false);
  assert.equal(isAllowedLanWsOrigin('not a url', '192.168.1.10:43821'), false);
});

test('Android 工程配置、构建脚本与 GitHub Actions 工作流就绪', () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.equal(typeof pkg.scripts['build:android'], 'string');
  assert.ok(pkg.devDependencies['@capacitor/android'] || pkg.dependencies?.['@capacitor/android']);

  const capCfg = JSON.parse(readFileSync(join(root, 'capacitor.config.json'), 'utf8'));
  assert.equal(capCfg.appId, 'com.cotton1216.agenthub');
  assert.equal(capCfg.webDir, 'desktop/generated/mobile-app');
  assert.equal(capCfg.server.cleartext, true);

  assert.ok(existsSync(join(root, 'android/app/agenthub-dev.keystore')));
  const gradle = readFileSync(join(root, 'android/app/build.gradle'), 'utf8');
  assert.match(gradle, /signingConfigs/);
  assert.match(gradle, /ahVersionName/);
  assert.match(gradle, /buildToolsVersion "35\.0\.0"/);
  const manifest = readFileSync(join(root, 'android/app/src/main/AndroidManifest.xml'), 'utf8');
  assert.match(manifest, /usesCleartextTraffic="true"/);

  const wf = readFileSync(join(root, '.github/workflows/android-release.yml'), 'utf8');
  assert.match(wf, /android-v\*/);
  assert.match(wf, /java-version: '21'/);
  assert.match(wf, /build-android\.mjs/);
  assert.match(wf, /contents: write/);
  assert.match(wf, /gh release/);
  // 私钥/keystore 密码只用于项目 dev 证书，绝不引入 COS 明文密钥到仓库
  assert.ok(!wf.includes('AKID'));
});
