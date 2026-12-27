import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openMw } from '../src/mw.mjs';
import { createMobileRpcInvoker } from '../src/remote/rpc-policy.mjs';
import { createSessionRefreshThrottler } from '../src/session-refresh-throttler.mjs';
import { MAX_CODEX_MESSAGES } from '../src/codex-sessions.mjs';
import { MAX_LOCAL_MESSAGES } from '../src/local-agent-history.mjs';

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'hub-stream-detail-'));
  const codexDir = join(root, 'sessions');
  mkdirSync(codexDir, { recursive: true });
  const db = openMw(join(root, 'test.sqlite'), { agentSessions: { codexSessionsDir: codexDir, codexHome: root } });
  t.after(() => { try { db.close(); } catch {} rmSync(root, { recursive: true, force: true }); });
  return db;
}

test('message caps raised beyond legacy 400 truncation', () => {
  assert.ok(MAX_CODEX_MESSAGES >= 1000);
  assert.ok(MAX_LOCAL_MESSAGES >= 1000);
});

test('detailOf anchorExternalId guards incremental merge against seq rewrite', t => {
  const db = setup(t);
  db.upsertExternalSession({ agentType: 'workbuddy', externalId: 's-anchor', title: '锚点测试', updatedAt: Date.now() });
  db.syncExternalSessionHistory({
    agentType: 'workbuddy', externalId: 's-anchor', title: '锚点测试', updatedAt: Date.now(),
    messages: Array.from({ length: 120 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', body: `m${i + 1}`, at: Date.now() + i, externalId: `ext-${i + 1}` })),
  }, { force: true });
  const id = 'workbuddy:s-anchor';

  const ok = db.agentSession({ id, fromSeq: 71, anchorExternalId: 'ext-71' });
  assert.equal(ok.incremental, true);
  assert.equal(ok.historyRewritten, false);
  assert.equal(ok.messages.length, 50);
  assert.equal(ok.messages[0].seq, 71);

  // 模拟外部历史前段插入/删减导致 seq 71 对应的消息变了：必须回退全量快照
  db.syncExternalSessionHistory({
    agentType: 'workbuddy', externalId: 's-anchor', title: '锚点测试', updatedAt: Date.now() + 1000,
    messages: [
      { role: 'user', body: '新插入的开头', at: Date.now() - 999999, externalId: 'ext-new' },
      ...Array.from({ length: 120 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', body: `m${i + 1}`, at: Date.now() + i, externalId: `ext-${i + 1}` })),
    ],
  }, { force: true });

  const mismatch = db.agentSession({ id, fromSeq: 71, anchorExternalId: 'ext-71' });
  assert.equal(mismatch.incremental, false);
  assert.equal(mismatch.historyRewritten, true);
  assert.equal(mismatch.messages.length, 121);
  assert.equal(mismatch.messages[0].external_id, 'ext-new');
});

test('mobile rpc policy sanitizes refresh and anchorExternalId', () => {
  const calls = [];
  const invoke = createMobileRpcInvoker({
    actions: { mwAgentSession: arg => { calls.push(arg); return { ok: true }; } },
    device: { mobileDeviceId: 'dev1', scopes: ['agent:read'] },
  });
  return invoke('mwAgentSession', { id: 's1', fromSeq: 30, anchorExternalId: 'ext-30', refresh: true }).then(() => {
    assert.deepEqual(calls[0], { id: 's1', fromSeq: 30, anchorExternalId: 'ext-30', refresh: true });
  });
});

test('session refresh throttler dedupes in-flight and throttles rapid repeats', async () => {
  let clock = 10000;
  let resolveFirst;
  const runs = [];
  const th = createSessionRefreshThrottler({
    now: () => clock,
    minIntervalMs: 4000,
    runRefresh: id => new Promise(r => { runs.push(id); resolveFirst = r; }),
  });
  assert.equal(th.kick('a'), true);
  await Promise.resolve(); await Promise.resolve();
  assert.equal(runs.length, 1);
  assert.equal(th.kick('a'), true, 'in-flight kick reports refreshing=true without second run');
  assert.equal(runs.length, 1);
  resolveFirst();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(th.kick('a'), false, 'after completion still within minIntervalMs should not kick again');
  clock += 4500;
  assert.equal(th.kick('a'), true);
});
