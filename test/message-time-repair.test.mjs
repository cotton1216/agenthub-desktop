import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openMw } from '../src/mw.mjs';
import { withMonotonicTimes } from '../src/agent-session-chat.mjs';

test('withMonotonicTimes 末锚点后跨小时消息铺满真实终点 end 而非压进 30s×N 分钟', () => {
  const anchorAt = 1798406474000; // 23:21:14 附近的锚点
  const end = anchorAt + 8 * 3600_000 + 12 * 60_000; // 8 小时后的真实终点（过去时刻则不超过 now）
  const cappedEnd = Math.min(Date.now(), end);
  const msgs = [{ role: 'user', body: '锚点问题' }, ...Array.from({ length: 7 }, (_, i) => ({ role: i % 2 ? 'user' : 'assistant', body: '后续消息' + i }))];
  const before = [{ seq: 1, role: 'user', body: '锚点问题', at: anchorAt, external_id: 'local:turn-user-300' }];
  const out = withMonotonicTimes(msgs, cappedEnd, before);
  assert.equal(out[0].at, anchorAt);
  assert.equal(out[0].meta.timeApprox, false);
  for (let i = 1; i < out.length; i++) {
    assert(out[i].at > out[i - 1].at, `seq ${i} 严格递增`);
    assert.equal(out[i].meta.timeApprox, true, '非锚点始终标记近似时间');
  }
  assert(out[out.length - 1].at > anchorAt + 3600_000, `最后一条不应被压进锚点后几分钟，实际偏移 ${(out.at(-1).at - anchorAt) / 60000} 分钟`);
});

test('updateLocalMessage 支持回写完成 at 且一次性迁移修复存量直聊错误时间', t => {
  const dir = mkdtempSync(join(tmpdir(), 'local-at-fix-'));
  t.after(() => { try { rmSync(dir, { recursive: true, force: true }); } catch {} });
  const file = join(dir, 'mw.sqlite');
  const db = openMw(file, { agentSessions: { codexSessionsDir: join(dir, 'codex'), codexHome: join(dir, 'codex-home') } });
  try {
    const row = db.upsertExternalSession({ agentType: 'codex', externalId: 'ext-time-1', title: '时间修复测试', cwd: dir, messages: [] });
    const base = Date.now() - 60_000;
    db.appendSessionMessages(row.id, [
      { role: 'user', body: '问', at: base, externalId: 'local:turn-user-t1', meta: { timeApprox: false } },
      { role: 'assistant', body: '答', at: base + 1, externalId: 'local:turn-live-t1', meta: { status: 'completed', durationMs: 42_000, steps: [] } },
    ]);
    const sid = db.updateLocalMessage('local:turn-live-t1', { body: '答（更新）', kind: 'chat', meta: { status: 'completed', durationMs: 42_000, steps: [] }, at: base + 42_000 });
    assert.equal(sid, row.id);
    const detail1 = db.agentSession({ id: row.id });
    const liveMsg = detail1.messages.find(m => m.external_id === 'local:turn-live-t1');
    assert.equal(liveMsg.at, base + 42_000, '完成时刻应写入 at');

    // 模拟一条旧库残留的卡在提问瞬间的助手行，触发 force 迁移
    db.appendSessionMessages(row.id, [
      { role: 'user', body: '旧问', at: base, externalId: 'local:turn-user-old1' },
      { role: 'assistant', body: '旧答', at: base + 1, externalId: 'local:turn-live-old1', meta: { status: 'completed', durationMs: 31_000 } },
    ]);
    const r1 = db.repairLocalTurnTimestamps({ force: true });
    assert(r1.fixed >= 1);
    const fixedMsg = db.agentSession({ id: row.id }).messages.find(m => m.external_id === 'local:turn-live-old1');
    assert(fixedMsg.at >= base + 31_000, `存量助手行应推进到完成时刻，实际 ${fixedMsg.at - base}ms`);
    assert.equal(fixedMsg.meta.timeApprox, false);
    const again = db.repairLocalTurnTimestamps();
    assert.equal(again.fixed, 0, '非 force 重复执行被幂等标记跳过');
  } finally {
    db.close();
  }
});
