import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openMw } from '../src/mw.mjs';
import { createMobileRpcInvoker } from '../src/remote/rpc-policy.mjs';

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'hub-session-order-'));
  const codexDir = join(root, 'sessions');
  mkdirSync(codexDir, { recursive: true });
  const db = openMw(join(root, 'test.sqlite'), { agentSessions: { codexSessionsDir: codexDir, codexHome: root } });
  t.after(() => { try { db.close(); } catch {} rmSync(root, { recursive: true, force: true }); });
  return db;
}

test('session manual order save/get/clear and sanitize', async (t) => {
  const db = setup(t);
  assert.deepEqual(db.getAgentSessionOrder(), { orders: {} });

  const r1 = db.setAgentSessionOrder({ scope: 'all', ids: ['codex:b', 'codex:a', 'codex:b', '', 'doubao:c'] });
  assert.equal(r1.count, 3);
  const got = db.getAgentSessionOrder();
  assert.deepEqual(got.orders.all, ['codex:b', 'codex:a', 'doubao:c']);

  db.setAgentSessionOrder({ scope: 'ruyi', ids: ['ruyi:2', 'ruyi:1'] });
  assert.deepEqual(Object.keys(db.getAgentSessionOrder().orders).sort(), ['all', 'ruyi']);

  assert.throws(() => db.setAgentSessionOrder({ scope: 'bad scope!', ids: ['a'] }), /无效的排序范围/);
  assert.throws(() => db.setAgentSessionOrder({ scope: 'all', ids: 'not-array' }), /缺少排序会话列表/);

  // 空数组清除该 scope
  db.setAgentSessionOrder({ scope: 'all', ids: [] });
  assert.deepEqual(db.getAgentSessionOrder().orders, { ruyi: ['ruyi:2', 'ruyi:1'] });

  // 移动端 RPC 白名单与参数收敛
  const invoke = createMobileRpcInvoker({
    actions: {
      mwAgentSessionOrderGet: () => db.getAgentSessionOrder(),
      mwAgentSessionOrderSave: d => db.setAgentSessionOrder(d),
    },
  });
  await invoke('mwAgentSessionOrderSave', { scope: 'codex', ids: ['codex:1', 'codex:2'], evil: 'x' });
  const viaRpc = await invoke('mwAgentSessionOrderGet', { hack: true });
  assert.deepEqual(viaRpc.orders.codex, ['codex:1', 'codex:2']);
});
