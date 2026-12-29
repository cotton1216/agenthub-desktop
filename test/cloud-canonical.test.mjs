import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRelayServer } from '../relay/server.mjs';
import { createCloudHttpClient, pushLocalSessionsToCloud, pullCloudSessionsToLocal, sanitizeBlocksForCloud } from '../src/cloud/cloud-client.mjs';
import { openMw } from '../src/mw.mjs';

const BLOB_SHA = 'a'.repeat(64);

test('sanitizeBlocksForCloud：附件 src 白名单、密钥脱敏、类型与数量收敛', () => {
  const blocks = sanitizeBlocksForCloud([
    { block_type: 'thinking', payload: { text: '密钥 sk-abcdefghijklmnopqrstuvwxyz 不要上传' } },
    { block_type: 'attachment', payload: { kind: 'image', src: `cloud-blob:${BLOB_SHA}`, mime: 'image/png' } },
    { block_type: 'attachment', payload: { kind: 'image', src: '/Users/binny/secret.png' } },
    { block_type: 'attachment', payload: { kind: 'image', src: 'data:image/png;base64,AAAA' } },
    { block_type: 'attachment', payload: { kind: 'image', src: 'https://cdn.example.com/a.png' } },
    { block_type: 'evil_type', payload: { x: 1 } },
    { block_type: 'progress', payload: { steps: [{ title: 's1' }] } },
  ], { redactEnabled: true });

  const types = blocks.map(b => b.block_type);
  assert.deepEqual(types, ['thinking', 'attachment', 'attachment', 'progress']);
  const thinking = blocks.find(b => b.block_type === 'thinking');
  assert.ok(!thinking.payload.text.includes('sk-abcdefghijklmnopqrstuvwxyz'));
  assert.match(thinking.payload.text, /sk-<REDACTED>/);
  const attachments = blocks.filter(b => b.block_type === 'attachment');
  assert.equal(attachments.length, 2);
  assert.ok(attachments.every(b => /^(https:\/\/|cloud-blob:)/.test(b.payload.src)));
});

test('云端 canonical blocks 端到端：推送→服务端校验存储→拉取进本地镜像', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-cloud-canon-'));
  const relay = createRelayServer({ hostKey: 'cloud-canon-test', publicDir: null, cloudSync: { dir }, log: () => {} });
  try {
    const { port } = await relay.start({ port: 0, bindHost: '127.0.0.1' });
    const base = `http://127.0.0.1:${port}`;
    const token = 'ahcs_canon_test_' + 'b'.repeat(40);
    relay.cloudStore.issueToken({ accountId: 'acc-canon', token, label: 'canon' });

    const fixedNow = Date.now();
    const settings = new Map();
    const fakeMessages = [
      { seq: 1, role: 'user', kind: 'chat', body: '请分析这个会话', at: fixedNow - 2000 },
      {
        seq: 2, role: 'assistant', kind: 'chat', at: fixedNow - 1000,
        body: '分析完成，结论如下。',
        meta: {
          blocks: [{ type: 'reasoning', text: '先看步骤，api_key=sk-1234567890abcdefghijklmnopqrstuvwxyz' }],
          images: [
            { src: `cloud-blob:${BLOB_SHA}`, name: 'chart.png', mime: 'image/png' },
            { src: '/Users/binny/local-only.png', name: 'local.png', mime: 'image/png' },
          ],
          steps: [{ key: 's1', title: '读取数据', status: 'done' }],
        },
      },
    ];
    const mw = {
      agentSessions: () => ({ sessions: [{
        id: 'codex:canon-1', agent_type: 'codex', external_id: 'ext-canon-1', title: 'canonical 云端会话',
        cwd: dir, preview: '分析完成', updated_at: fixedNow, message_count: 2, pinned: 0, unread: 0, last_read_seq: 0,
      }] }),
      agentSession: ({ id }) => ({ session: { id, title: 'canonical 云端会话', cwd: dir }, messages: fakeMessages }),
      getAgentSetting: k => settings.get(k) || null,
      setAgentSetting: (k, v) => settings.set(k, v),
    };
    const client = createCloudHttpClient({ baseUrl: base, token, fetchImpl: fetch });
    const device = { deviceId: 'dev-canon-mac', name: 'Canon Mac', platform: 'darwin' };

    const pushed = await pushLocalSessionsToCloud({ mw, client, device });
    assert.equal(pushed.pushedSessionsCount, 1);
    const state = JSON.parse(settings.get('cloud_push_state:codex:canon-1'));
    assert.equal(state.blocksV, 1);

    // HTTP 拉取：blocks 随消息返回，本机路径附件被清洗，密钥被脱敏
    const res = await fetch(`${base}/cloud/v1/messages?deviceId=dev-canon-mac&originId=codex%3Acanon-1`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(res.status, 200);
    const payload = await res.json();
    const m2 = payload.messages.find(m => m.seq === 2);
    assert.ok(Array.isArray(m2.blocks), '服务端应返回 blocks');
    const types = m2.blocks.map(b => b.block_type);
    assert.ok(types.includes('thinking'));
    assert.ok(types.includes('progress'));
    const attachments = m2.blocks.filter(b => b.block_type === 'attachment');
    assert.equal(attachments.length, 1, '仅保留 cloud-blob 附件，本机路径不上云');
    assert.equal(attachments[0].payload.src, `cloud-blob:${BLOB_SHA}`);
    const thinking = m2.blocks.find(b => b.block_type === 'thinking');
    assert.ok(!JSON.stringify(thinking).includes('sk-1234567890abcdefghijklmnopqrstuvwxyz'));

    // 服务端校验：非法块类型丢弃、payload 体积收敛，不影响消息入库
    relay.cloudStore.pushSessions({
      accountId: 'acc-canon',
      device: { deviceId: 'dev-canon-mac' },
      sessions: [{
        originId: 'codex:canon-2', agentType: 'codex', title: '校验会话', updatedAt: fixedNow, fullSnapshot: true,
        messages: [{
          seq: 1, role: 'user', body: 'hi', at: fixedNow,
          blocks: [
            { block_type: 'text', payload: { text: 'ok' } },
            { block_type: 'not-allowed', payload: {} },
            { block_type: 'thinking', payload: { text: 'x'.repeat(30000) } },
          ],
        }],
      }],
    });
    const checked = relay.cloudStore.getMessages({ accountId: 'acc-canon', deviceId: 'dev-canon-mac', originId: 'codex:canon-2' });
    const stored = checked.messages[0].blocks;
    assert.equal(stored.length, 2);
    assert.equal(stored[0].block_type, 'text');
    assert.ok(stored[1].payload.text.length <= 20000);

    // 拉取到真实 openMw 本地云端镜像：blocks 可被 getCloudMirrorSession 读回
    const localDb = join(dir, 'local.sqlite');
    const localMw = openMw(localDb, { agentSessions: { codexSessionsDir: join(dir, 'none'), codexHome: join(dir, 'home') } });
    try {
      const pulled = await pullCloudSessionsToLocal({ mw: localMw, client, maxSessionsPerRun: 20 });
      assert.ok(pulled.pulledSessions >= 1);
      const mirror = localMw.getCloudMirrorSession('dev-canon-mac:codex:canon-1');
      assert.ok(mirror, '镜像会话存在');
      const localM2 = mirror.messages.find(m => m.seq === 2);
      assert.ok(Array.isArray(localM2.blocks));
      assert.ok(localM2.blocks.some(b => b.block_type === 'thinking'));
    } finally {
      localMw.close();
    }
  } finally {
    await relay.stop().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
});
