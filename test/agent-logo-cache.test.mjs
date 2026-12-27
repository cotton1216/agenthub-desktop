import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentLogoCache } from '../src/agent-logo-cache.mjs';

function response(bytes, contentType, ok = true) {
  return {
    ok,
    status: ok ? 200 : 404,
    headers: { get: k => (k.toLowerCase() === 'content-type' ? contentType : null) },
    body: null,
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  };
}

test('Logo 磁盘缓存：远程图标落盘后断网可读、TTL 内不重复请求、data URL 缓存', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hub-logo-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let calls = 0;
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const fetcher = async () => { calls += 1; return response(pngBytes, 'image/png'); };

  const cache = createAgentLogoCache({ dataDir: root, fetchImpl: fetcher });
  const first = await cache.getLogo({ type: 'a2a', url: 'https://example.com/logo.png' });
  assert.equal(first.dataUrl, 'data:image/png;base64,' + pngBytes.toString('base64'));
  assert.equal(calls, 1);

  const second = await cache.getLogo({ type: 'a2a', url: 'https://example.com/logo.png' });
  assert.equal(second.dataUrl, first.dataUrl);
  assert.equal(calls, 1, 'TTL 内命中磁盘缓存，不重新发起网络请求');

  // 断网环境下用新实例读取，依然命中缓存
  const offline = createAgentLogoCache({ dataDir: root, fetchImpl: async () => { throw new Error('offline'); } });
  const third = await offline.getLogo({ type: 'a2a', url: 'https://example.com/logo.png' });
  assert.equal(third.dataUrl, first.dataUrl);
  assert.ok(readdirSync(offline.directory()).length >= 2);

  // SVG data URL 消毒脚本后缓存
  const svg = `<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><circle cx="8" cy="8" r="6" onload="x()"/></svg>`;
  const svgData = 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
  const svgCached = await cache.getLogo({ type: 'other', url: svgData });
  const decoded = Buffer.from(svgCached.dataUrl.split(',')[1], 'base64').toString('utf8');
  assert.ok(!decoded.includes('<script'));
  assert.ok(!decoded.includes('onload='));
  assert.match(decoded, /<circle/);
});

test('Logo 缓存安全校验：拒绝非本机 HTTP、HTML 伪装与超大图标', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hub-logo-sec-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const htmlFetcher = async () => response(Buffer.from('<html><body>fake</body></html>'), 'text/html');
  const cache = createAgentLogoCache({ dataDir: root, fetchImpl: htmlFetcher });
  await assert.rejects(cache.getLogo({ type: 'a2a', url: 'http://internal.example.com/a.png' }), /仅允许本机地址/);
  await assert.rejects(cache.getLogo({ type: 'a2a', url: 'https://example.com/a.png' }), /不是图片/);

  const big = Buffer.alloc(600 * 1024, 0x89);
  const bigCache = createAgentLogoCache({ dataDir: root, fetchImpl: async () => response(big, 'image/png') });
  await assert.rejects(bigCache.getLogo({ type: 'a2a', url: 'https://example.com/big.png' }), /512 KB/);

  // 本机 loopback HTTP 允许
  const loopCache = createAgentLogoCache({ dataDir: root, fetchImpl: async () => response(Buffer.from([1, 2, 3]), 'image/png') });
  const ok = await loopCache.getLogo({ type: 'a2a', url: 'http://127.0.0.1:43819/icon.png' });
  assert.match(ok.dataUrl, /^data:image\/png;base64,/);
});

test('内置官方 Logo：未传 iconUrl 时按 agentType 返回本地官方 PNG dataURL（含如意别名 dsh）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-logo-builtin-'));
  const repoBuiltin = fileURLToPath(new URL('../src/assets/agent-logos', import.meta.url));
  const cache = createAgentLogoCache({ dataDir: dir, builtinDir: repoBuiltin });
  for (const [type, name] of [['codex', 'codex'], ['doubao', 'doubao'], ['workbuddy', 'workbuddy'], ['ruyi', 'ruyi'], ['dsh', 'ruyi']]) {
    const r = await cache.getLogo({ type, url: '' });
    assert.ok(r.dataUrl.startsWith('data:image/png;base64,'), `${type} 应有官方 PNG dataURL`);
    assert.equal(r.builtin, true);
    assert.ok(Buffer.from(r.dataUrl.split(',')[1], 'base64').length > 5000);
  }
  const other = await cache.getLogo({ type: 'a2a', url: '' });
  assert.equal(other.dataUrl, '');
  assert.equal(other.builtin, true);
  rmSync(dir, { recursive: true, force: true });
});
