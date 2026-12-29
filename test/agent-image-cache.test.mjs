import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentImageCache } from '../src/agent-image-cache.mjs';

const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAUAAAAC0CAIAAABqhmJGAAACcUlEQVR42u3TQQ2AQAxFwdXCCRFYwApKkIAhnHAiOFhEkNB2Mz9PQdNp83pKKlpzAglgSQBLAlgCWFJBwNfTJSUMYAlgSQBLAlgCGGAJYEkASwJYAlgSwJIAlgAGWAJYEsCSAJYABlgCWBLAkgCWAJYEsCSAJYABlgCWBLAkgCWAJQEsCWBJAEsASwJYEsASwABLAEsCWBLAEsCSAJYEsAQwwBLAkgCWBLAEMMDSCIC7maUcwGYAmxnAZgawGcAAmwFsZgCbGcBmAJsZwGYGsBnAAJsBbGYAmxnAZgADbAawmQFsZn8AnvZNUX38iftYFBXAAhhggAEWwAJYAAtggAEGGGCAAQZYAAtgASyAAQYYYIABBhhgASyAAQYYYIABBhhgASyABbAABhhggAEGGGCABbAAFsACGGCAAQYYYIABFsACGGCAAQYYYIABFsACWAALYIABBhhggAEGWAALYAEsgAEGGGCQAAYJYAEsgAEGGGCAAQYYYAEsgAWwAAYYYIABBhhggAWwAAYYYIABBhhggAWwABbAAhhggAEGGGCAARbAAlgAC2CAAQYYYIABBlgAC2CAAQYYYIABBlgAC2ABLIABBhhggAEGGGABLIAFsAAGGGCAAQYYYIAFsAAGGGCAAQYYYIAFsAAWwAIYYIABBhhggAEWwAJYAAtggAEGWAALYAEsgAEGGGCAAQYYYAEsgAWwAAYYYIABBtjMAgawGcBmBrCZAWwGMMBmAJsZwGYGsBnAZgawmQFsBjDAZgCbGcBmBrAZwACbAWxmAJsZwGYAmxnAZgawGcAAm40HWFKVAJYAlgSwJIAlgCWl7wV5OBKydszZngAAAABJRU5ErkJggg==';
const PNG_BYTES = Buffer.from(PNG_B64, 'base64');

test('会话图片缓存：本地图片/相对路径读取、伪图片与缺失文件拒绝', async t => {
  const root = mkdtempSync(join(tmpdir(), 'agent-img-cache-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, 'project');
  const sub = join(cwd, 'shots');
  const { mkdirSync } = await import('node:fs');
  mkdirSync(sub, { recursive: true });
  writeFileSync(join(sub, 'ok.png'), PNG_BYTES);
  writeFileSync(join(sub, 'fake.png'), 'not a real image content');
  const cache = createAgentImageCache({ dataDir: join(root, 'data'), resolveSessionCwd: () => cwd });

  const r1 = await cache.load({ src: join(sub, 'ok.png'), sessionId: 's1' });
  assert.ok(r1.dataUrl.startsWith('data:image/png;base64,'));
  const r2 = await cache.load({ src: 'shots/ok.png', sessionId: 's1' });
  assert.equal(r2.dataUrl, r1.dataUrl, '相对路径按会话工作目录解析');
  const r3 = await cache.load({ src: 'file://' + join(sub, 'ok.png'), sessionId: 's1' });
  assert.equal(r3.dataUrl, r1.dataUrl);

  await assert.rejects(cache.load({ src: join(sub, 'fake.png') }), /不是支持的图片格式/);
  await assert.rejects(cache.load({ src: join(sub, 'gone.png') }), /不存在或临时文件已被系统清理/);
  await assert.rejects(cache.load({ src: 'http://evil.example.com/a.png' }), /仅支持 HTTPS/);
});

test('会话图片缓存：HTTPS 远程图片下载落盘后离线可读、非图片响应拒绝', async t => {
  const root = mkdtempSync(join(tmpdir(), 'agent-img-remote-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let calls = 0;
  const fetcher = async () => { calls += 1; return { ok: true, status: 200, arrayBuffer: async () => PNG_BYTES }; };
  const cache = createAgentImageCache({ dataDir: root, fetchImpl: fetcher });
  const a = await cache.load({ src: 'https://img.example.com/a.png' });
  assert.ok(a.dataUrl.startsWith('data:image/png;base64,'));
  assert.equal(calls, 1);
  const offline = createAgentImageCache({ dataDir: root, fetchImpl: async () => { throw new Error('offline'); } });
  const b = await offline.load({ src: 'https://img.example.com/a.png' });
  assert.equal(b.dataUrl, a.dataUrl, '内存清空后仍命中磁盘缓存');
  const bad = createAgentImageCache({ dataDir: root, fetchImpl: async () => ({ ok: true, status: 200, arrayBuffer: async () => Buffer.from('<html>no</html>') }) });
  await assert.rejects(bad.load({ src: 'https://img.example.com/not-img' }), /不是支持的图片格式/);
});

test('SVG 图片安全预览：剥离脚本/事件属性/外链但保留 CSS 动画，支持本地与远程与 data URL', async t => {
  const { parseSvgImage, parseDataImageUrl } = await import('../src/image-safety.mjs');
  const root = mkdtempSync(join(tmpdir(), 'agent-svg-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60" viewBox="0 0 120 60" onload="alert(1)"><style>@keyframes drift { from { opacity:0.3 } to { opacity:1 } } .m { animation: drift 2s infinite } @import url("https://evil.example/x.css");</style><script>alert(2)<\/script><rect class="m" width="100" height="40" fill="#2a7" href="https://evil.example/a"/><a href="#local"><circle cx="30" cy="30" r="10"/></a></svg>';
  writeFileSync(join(root, '山水图.svg'), svg, 'utf8');
  const cache = createAgentImageCache({ dataDir: join(root, 'data') });
  const r = await cache.load({ src: join(root, '山水图.svg') });
  assert.equal(r.mime, 'image/svg+xml');
  assert.ok(r.dataUrl.startsWith('data:image/svg+xml;base64,'));
  const decoded = Buffer.from(r.dataUrl.split(',')[1], 'base64').toString('utf8');
  assert.ok(!decoded.includes('<script') && !decoded.includes('onload=') && !decoded.includes('evil.example'), '脚本、事件属性、外链均清除');
  assert.ok(decoded.includes('@keyframes drift'), 'CSS 动画声明保留');
  assert.ok(decoded.includes('href="#local"'), '本地锚点引用保留');

  const viaData = parseDataImageUrl('data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64'));
  assert.ok(viaData?.dataUrl.startsWith('data:image/svg+xml;base64,') && !viaData.dataUrl.includes('script'), 'data:image/svg+xml 同样经清洗');
  const viaRemote = createAgentImageCache({ dataDir: join(root, 'remote'), fetchImpl: async () => ({ ok: true, status: 200, arrayBuffer: async () => Buffer.from(svg) }) });
  const rr = await viaRemote.load({ src: 'https://img.example.com/a.svg' });
  assert.equal(rr.mime, 'image/svg+xml');
  assert.equal(parseSvgImage('<svg xmlns="http://www.w3.org/2000/svg"/>')?.mime, 'image/svg+xml', '自闭合 svg 合法');
});

test('远程 RPC 取图根收敛：仅托管上传/图片缓存/会话 cwd 可读，拒绝任意本机路径与在线 URL；本地 IPC 不受限', async t => {
  const root = mkdtempSync(join(tmpdir(), 'agent-img-remote-guard-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, '.compere');
  const uploads = join(dataDir, 'mobile-uploads', 'abc');
  const imagesDir = join(dataDir, 'images');
  const cwd = join(root, 'workspace');
  const outside = join(root, 'secret-dir');
  mkdirSync(uploads, { recursive: true });
  mkdirSync(imagesDir, { recursive: true });
  mkdirSync(cwd, { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(uploads, 'shot.jpg'), PNG_BYTES);
  writeFileSync(join(imagesDir, 'cache.png'), PNG_BYTES);
  writeFileSync(join(cwd, 'cwd.png'), PNG_BYTES);
  writeFileSync(join(outside, 'secret.png'), PNG_BYTES);

  const cache = createAgentImageCache({ dataDir, resolveSessionCwd: () => cwd });
  const up = await cache.load({ src: join(uploads, 'shot.jpg'), sessionId: 's1' }, { remote: true });
  assert.ok(up.dataUrl.startsWith('data:image/'), 'mobile-uploads 托管目录可读');
  const im = await cache.load({ src: join(imagesDir, 'cache.png'), sessionId: 's1' }, { remote: true });
  assert.ok(im.dataUrl, 'images 缓存目录可读');
  const cw = await cache.load({ src: join(cwd, 'cwd.png'), sessionId: 's1' }, { remote: true });
  assert.ok(cw.dataUrl, '当前会话 cwd 可读');

  await assert.rejects(
    cache.load({ src: join(outside, 'secret.png'), sessionId: 's1' }, { remote: true }),
    /远程取图仅允许访问/
  , 'cwd 与托管目录之外的本机图片拒绝');
  await assert.rejects(
    cache.load({ src: 'https://evil.example.com/a.png', sessionId: 's1' }, { remote: true }),
    /远程取图不支持在线/
  , '远程入口不代理在线 URL（SSRF 收敛）');

  // 桌面本地 IPC（remote 缺省）维持原有宽能力：可读会话 cwd 之外的有效图片
  const local = createAgentImageCache({ dataDir, resolveSessionCwd: () => cwd });
  const ok = await local.load({ src: join(outside, 'secret.png'), sessionId: 's1' });
  assert.ok(ok.dataUrl.startsWith('data:image/'), '本地 IPC 不受远程根限制');
});
