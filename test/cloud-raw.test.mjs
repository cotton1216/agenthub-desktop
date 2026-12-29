import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRelayServer } from '../relay/server.mjs';
import { createCloudServerStore } from '../src/cloud/cloud-server-store.mjs';
import { createCloudHttpClient } from '../src/cloud/cloud-client.mjs';
import { pushRawSourcesToCloud, pullRawSourcesToLocal, downloadRawSourceToLocal } from '../src/cloud/raw-sync.mjs';
import { openMw } from '../src/mw.mjs';
import { MOBILE_RPC_METHODS } from '../src/remote/rpc-policy.mjs';

const RAW_ID = 'raw:codex:abcdef0123456789';

function makeCodexJsonl() {
  return [
    JSON.stringify({ type: 'session_meta', timestamp: '2026-12-29T10:00:00Z', payload: { id: 'sess-1', cwd: '/Users/binny/proj' } }),
    JSON.stringify({ type: 'response_item', timestamp: '2026-12-29T10:00:05Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '帮我看下这个 bug，密钥 sk-abcdefghijklmnopqrstuvwxyz 别外泄' }] } }),
    JSON.stringify({ type: 'response_item', timestamp: '2026-12-29T10:00:20Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '好的，已定位。' }] } }),
  ].join('\n');
}

test('raw 上云/下载端到端：openMw 捕获 → 推送脱敏 → 云端分页/隔离 → 第二台机器下载落库', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-cloud-raw-'));
  const relay = createRelayServer({ hostKey: 'cloud-raw-test', publicDir: null, cloudSync: { dir }, log: () => {} });
  let mwA = null;
  let mwB = null;
  try {
    const { port } = await relay.start({ port: 0, bindHost: '127.0.0.1' });
    const base = `http://127.0.0.1:${port}`;
    const tokenA = 'ahcs_raw_test_a_' + 'a'.repeat(40);
    const tokenB = 'ahcs_raw_test_b_' + 'b'.repeat(40);
    relay.cloudStore.issueToken({ accountId: 'acc-raw-a', token: tokenA, label: 'raw-a' });
    relay.cloudStore.issueToken({ accountId: 'acc-raw-b', token: tokenB, label: 'raw-b' });

    // 机器 A：真实 openMw 捕获 raw
    mwA = openMw(join(dir, 'a.sqlite'), { agentSessions: { codexSessionsDir: join(dir, 'none-a'), codexHome: join(dir, 'home-a') } });
    const captured = mwA.mwRawCaptureText({
      agentType: 'codex', format: 'codex-rollout-jsonl', externalId: 'sess-1',
      sourcePath: '/Users/binny/.codex/sessions/2026/12/29/rollout-1.jsonl',
      text: makeCodexJsonl(),
    });
    assert.equal(captured.inserted, 3);
    const sourceId = captured.sourceId;
    assert.match(sourceId, /^raw:codex:[a-f0-9]{24}$/);

    const clientA = createCloudHttpClient({ baseUrl: base, token: tokenA });
    const pushed = await pushRawSourcesToCloud({ mw: mwA, client: clientA, redactEnabled: true });
    assert.equal(pushed.pushedSources, 1);
    assert.equal(pushed.pushedEvents, 3);
    assert.equal(pushed.errors.length, 0);

    // 云端元数据与事件：脱敏生效，且不保存本机绝对路径
    const sources = relay.cloudStore.listRawSources({ accountId: 'acc-raw-a' });
    assert.equal(sources.sources.length, 1);
    assert.equal(sources.sources[0].sourceId, sourceId);
    assert.equal(sources.sources[0].eventCount, 3);
    // M3c：仅上传 basename，保留文件名供跨机还原分页链；绝不上传绝对路径
    assert.equal(sources.sources[0].sourceName, 'rollout-1.jsonl');
    assert.equal('sourcePath' in sources.sources[0], false);
    assert.equal(mwA.mwRawGetSource({ sourceId }).source_name, 'rollout-1.jsonl');
    const page1 = relay.cloudStore.getRawEvents({ accountId: 'acc-raw-a', sourceId, afterLine: 0, limit: 2 });
    assert.equal(page1.events.length, 2);
    assert.equal(page1.hasMore, true);
    assert.equal(page1.nextAfterLine, 2);
    assert.ok(!page1.events.some(e => e.payload.includes('sk-abcdefghijklmnopqrstuvwxyz')));
    assert.ok(page1.events.some(e => e.payload.includes('sk-<REDACTED>')));
    const page2 = relay.cloudStore.getRawEvents({ accountId: 'acc-raw-a', sourceId, afterLine: 2, limit: 200 });
    assert.equal(page2.events.length, 1);
    assert.equal(page2.hasMore, false);
    assert.ok(!JSON.stringify(page1.source).includes('/Users/binny'));

    // HTTP 路由可用（鉴权 + 分页参数）
    const httpRes = await fetch(`${base}/cloud/v1/raw/events?sourceId=${encodeURIComponent(sourceId)}&afterLine=0&limit=1`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(httpRes.status, 200);
    const httpJson = await httpRes.json();
    assert.equal(httpJson.ok, true);
    assert.equal(httpJson.events.length, 1);

    // 幂等：再次推送全部跳过
    const second = await pushRawSourcesToCloud({ mw: mwA, client: clientA, redactEnabled: true });
    assert.equal(second.skippedClean, 1);
    assert.equal(second.pushedEvents, 0);

    // 账号隔离：账号 B 看不到 A 的 raw
    const clientB = createCloudHttpClient({ baseUrl: base, token: tokenB });
    const listB = await clientB.listRawSources();
    assert.equal(listB.sources.length, 0);
    const forbidden = await fetch(`${base}/cloud/v1/raw/events?sourceId=${encodeURIComponent(sourceId)}`, {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert.equal(forbidden.status, 404);

    // 机器 B：全新本地库，按需下载并保留云端 sourceId
    mwB = openMw(join(dir, 'b.sqlite'), { agentSessions: { codexSessionsDir: join(dir, 'none-b'), codexHome: join(dir, 'home-b') } });
    const pulled = await pullRawSourcesToLocal({ mw: mwB, client: clientA });
    assert.equal(pulled.remoteCount, 1);
    assert.equal(pulled.results[0].skipped, false);
    assert.equal(pulled.results[0].downloadedEvents, 3);
    const localSource = mwB.mwRawGetSource({ sourceId });
    assert.ok(localSource, '下载后源 ID 与云端一致（跨机恢复关联键）');
    assert.equal(localSource.source_name, 'rollout-1.jsonl', '下载后保留原始文件名');
    const localEvents = mwB.mwRawListEvents({ sourceId, afterLine: 0, limit: 500 }).events;
    assert.equal(localEvents.length, 3);
    assert.equal(localEvents[0].line_no, 1);
    assert.ok(localEvents[1].payload.includes('sk-<REDACTED>'));

    // 重复下载跳过
    const again = await downloadRawSourceToLocal({ mw: mwB, client: createCloudHttpClient({ baseUrl: base, token: tokenA }), sourceId });
    assert.equal(again.skipped, true);

    // 安全红线：raw 管理 IPC 不得进入手机 RPC 白名单
    for (const method of ['cloudSyncRawPush', 'cloudSyncRawList', 'cloudSyncRawDownload', 'cloudSyncRawPull']) {
      assert.equal(MOBILE_RPC_METHODS.has(method), false, `${method} 不得对手机开放`);
    }
  } finally {
    mwA?.close();
    mwB?.close();
    await relay.stop().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
});

test('raw 服务端：配额预检整批拒绝、非法 sourceId 400、prepare 幂等更新', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-cloud-raw-quota-'));
  try {
    const store = createCloudServerStore({
      filePath: join(dir, 'q.sqlite'),
      blobDir: join(dir, 'blobs'),
      rawQuotaBytesPerAccount: 300,
    });
    try {
      assert.throws(() => store.prepareRawSources({ accountId: 'acc-q', sources: [{ sourceId: 'bad id!!' }] }), /无效/);

      const prepared = store.prepareRawSources({
        accountId: 'acc-q',
        sources: [{ sourceId: RAW_ID, agentType: 'codex', format: 'jsonl', externalId: 's1', sourceName: 'rollout-2026-12-24T10-34-39-s1.jsonl', eventCount: 1 }],
      });
      assert.equal(prepared.sources[0].exists, false);
      assert.equal(store.listRawSources({ accountId: 'acc-q' }).sources[0].sourceName, 'rollout-2026-12-24T10-34-39-s1.jsonl');
      // 再次 prepare 走更新；非法 sourceName（路径穿越）被清空而不是原样存储
      const again = store.prepareRawSources({
        accountId: 'acc-q',
        sources: [{ sourceId: RAW_ID, agentType: 'codex', format: 'jsonl', externalId: 's1', sourceName: '../../etc/evil.jsonl', eventCount: 2 }],
      });
      assert.equal(again.sources[0].exists, true);
      // 非法 sourceName（路径穿越）被丢弃，不覆盖已存的合法文件名
      assert.equal(store.listRawSources({ accountId: 'acc-q' }).sources[0].sourceName, 'rollout-2026-12-24T10-34-39-s1.jsonl');

      assert.throws(
        () => store.putRawEvents({ accountId: 'acc-q', sourceId: RAW_ID, events: [{ lineNo: 1, payload: 'x'.repeat(500) }] }),
        err => err.status === 413 && err.code === 'raw_quota_exceeded',
      );
      // 被拒绝的批次不得落库
      assert.equal(store.listRawSources({ accountId: 'acc-q' }).sources[0].eventCount, 2);
      const events = store.getRawEvents({ accountId: 'acc-q', sourceId: RAW_ID });
      assert.equal(events.events.length, 0);

      // 配额内小批次可写入，且重复 line_no 幂等
      const ok = store.putRawEvents({ accountId: 'acc-q', sourceId: RAW_ID, events: [{ lineNo: 1, payload: 'hello' }] });
      assert.equal(ok.inserted, 1);
      const dup = store.putRawEvents({ accountId: 'acc-q', sourceId: RAW_ID, events: [{ lineNo: 1, payload: 'hello-different' }] });
      assert.equal(dup.inserted, 0);
      const list = store.listRawSources({ accountId: 'acc-q' });
      assert.equal(list.sources[0].eventCount, 1);
      assert.ok(list.usageBytes > 0);

      // 未注册源 404
      assert.throws(
        () => store.putRawEvents({ accountId: 'acc-q', sourceId: 'raw:codex:deadbeefdeadbeef', events: [{ lineNo: 1, payload: 'a' }] }),
        err => err.status === 404,
      );
    } finally {
      store.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
