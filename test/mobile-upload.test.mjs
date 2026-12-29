import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, existsSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createMobileUploadManager, resolveVerifiedAttachments, sanitizeUploadName, MAX_ATTACHMENT_BYTES } from '../src/remote/mobile-upload.mjs';
import { createMobileRpcInvoker } from '../src/remote/rpc-policy.mjs';

function makeTmp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ah-upload-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('分块上传合并字节一致、中文文件名保留扩展名且防路径穿越', t => {
  const root = makeTmp(t);
  const mgr = createMobileUploadManager({ rootDir: root });
  const full = Buffer.alloc(70000, 0x41);
  for (let i = 0; i < 70000; i += 1000) full[i] = i % 256;
  const uploadId = 'upload-abc-12345';
  const chunkBytes = 25000;
  let res;
  for (let offset = 0; offset < full.length; offset += chunkBytes) {
    const part = full.subarray(offset, Math.min(full.length, offset + chunkBytes));
    res = mgr.handleChunk({ uploadId, name: '../../季报 2026.pdf', size: full.length, offset, dataBase64: part.toString('base64'), mime: 'application/pdf' }, { mobileDeviceId: 'dev-1' });
    assert.equal(res.received, Math.min(full.length, offset + part.length));
  }
  assert.equal(res.done, true);
  assert.equal(res.name, '季报 2026.pdf');
  assert.ok(existsSync(res.path));
  assert.ok(res.path.startsWith(root));
  assert.deepEqual(readFileSync(res.path), full);

  // 完成后的重复 chunk 幂等返回原文件，不重复写
  const again = mgr.handleChunk({ uploadId, name: '季报 2026.pdf', size: full.length, offset: 0, dataBase64: full.subarray(0, 100).toString('base64') }, { mobileDeviceId: 'dev-1' });
  assert.equal(again.done, true);
  assert.equal(again.path, res.path);
});

test('重复分片幂等、跳块偏移报错、非法 uploadId 与超大文件拒绝', t => {
  const root = makeTmp(t);
  const mgr = createMobileUploadManager({ rootDir: root, maxFileBytes: 1000, maxChunkBytes: 512 });
  const a = Buffer.from('hello');
  assert.throws(() => mgr.handleChunk({ uploadId: '../bad', name: 'a.txt', size: 10, offset: 0, dataBase64: a.toString('base64') }, {}), /uploadId/);
  assert.throws(() => mgr.handleChunk({ uploadId: 'ok-upload-1', name: 'a.txt', size: 5000, offset: 0, dataBase64: a.toString('base64') }, {}), /大小/);
  assert.throws(() => mgr.handleChunk({ uploadId: 'ok-upload-1', name: 'a.txt', size: 10, offset: 5, dataBase64: a.toString('base64') }, {}), /失效|不连续/);
  mgr.handleChunk({ uploadId: 'ok-upload-1', name: 'a.txt', size: 10, offset: 0, dataBase64: a.toString('base64') }, {});
  // 重复 offset 0 分片不追加
  const dup = mgr.handleChunk({ uploadId: 'ok-upload-1', name: 'a.txt', size: 10, offset: 0, dataBase64: a.toString('base64') }, {});
  assert.equal(dup.received, 5);
  assert.throws(() => mgr.handleChunk({ uploadId: 'ok-upload-1', name: 'a.txt', size: 10, offset: 6, dataBase64: 'YWJjZA==' }, {}), /不连续/);
  const rest = mgr.handleChunk({ uploadId: 'ok-upload-1', name: 'a.txt', size: 10, offset: 5, dataBase64: Buffer.from('12345').toString('base64') }, {});
  assert.equal(rest.done, true);
  assert.equal(readFileSync(rest.path, 'utf8'), 'hello12345');
  assert.equal(sanitizeUploadName('..\\..\\x.pdf'), 'x.pdf');
});

test('附件路径必须在 mobile-uploads 根目录内，拒绝伪造系统文件路径', t => {
  const root = makeTmp(t);
  const rootDir = join(root, 'mobile-uploads');
  const mgr = createMobileUploadManager({ rootDir });
  const f = mgr.handleChunk({ uploadId: 'verify-up-1', name: 'table.xlsx', size: 4, offset: 0, dataBase64: Buffer.from('1234').toString('base64') }, {});
  const ok = resolveVerifiedAttachments([{ name: 'table.xlsx', path: f.path, size: 4 }], rootDir);
  assert.equal(ok.length, 1);
  assert.throws(() => resolveVerifiedAttachments([{ name: 'passwd', path: '/etc/passwd', size: 10 }], rootDir), /不在允许的上传目录/);
  assert.throws(() => resolveVerifiedAttachments([{ name: 'none.pdf', path: join(rootDir, 'ghost.pdf'), size: 10 }], rootDir), /不存在/);
});

test('createMobileRpcInvoker 支持分块上传并拦截伪造附件后透传给 sendMessage', async t => {
  const dataDir = makeTmp(t);
  let received = null;
  const invoke = createMobileRpcInvoker({
    dataDir,
    actions: {
      mwAgentSessionSend: args => { received = args; return { ok: true }; },
    },
  });
  const up = await invoke('mwAgentUploadChunk', { uploadId: 'rpc-up-1234', name: '演示.pptx', size: 3, offset: 0, dataBase64: Buffer.from([1,2,3]).toString('base64') }, { mobileDeviceId: 'm1' });
  assert.equal(up.done, true);

  const r = await invoke('mwAgentSessionSend', { id: 's1', body: '看文件', clientMsgId: 'c1', attachments: [{ name: up.name, path: up.path, size: 3, mime: 'application/vnd.ms-powerpoint' }] });
  assert.equal(r.ok, true);
  assert.equal(received.attachments.length, 1);
  assert.equal(received.attachments[0].name, '演示.pptx');

  await assert.rejects(
    () => invoke('mwAgentSessionSend', { id: 's1', body: 'hack', clientMsgId: 'c2', attachments: [{ name: 'p', path: '/etc/passwd', size: 3 }] }),
    /不在允许的上传目录/
  );
});

test('默认单文件上限 100MB，视频 mime 原样保留且校验边界一致', t => {
  const root = makeTmp(t);
  const rootDir = join(root, 'mobile-uploads');
  mkdirSync(rootDir, { recursive: true });
  const mgr = createMobileUploadManager({ rootDir });
  assert.equal(mgr.maxFileBytes, MAX_ATTACHMENT_BYTES);
  assert.equal(MAX_ATTACHMENT_BYTES, 100 * 1024 * 1024);

  // 稀疏文件：stat 大小即 100MB，但不实际占用磁盘
  const sparse = (p, size) => { writeFileSync(p, Buffer.alloc(0)); truncateSync(p, size); };
  const clip = join(rootDir, 'clip.mp4');
  sparse(clip, MAX_ATTACHMENT_BYTES);
  const ok = resolveVerifiedAttachments(
    [{ name: 'clip.mp4', path: clip, size: MAX_ATTACHMENT_BYTES, mime: 'video/mp4' }],
    rootDir,
  );
  assert.equal(ok.length, 1);
  assert.equal(ok[0].mime, 'video/mp4');
  assert.equal(ok[0].size, MAX_ATTACHMENT_BYTES);

  const over = join(rootDir, 'big.mov');
  sparse(over, MAX_ATTACHMENT_BYTES + 1);
  assert.throws(
    () => resolveVerifiedAttachments([{ name: 'big.mov', path: over, size: MAX_ATTACHMENT_BYTES + 1, mime: 'video/quicktime' }], rootDir),
    /大小/,
  );
});
