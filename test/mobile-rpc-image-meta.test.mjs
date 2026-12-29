import test from 'node:test';
import assert from 'node:assert/strict';
import { createMobileRpcInvoker } from '../src/remote/rpc-policy.mjs';

// 远程手机 RPC 经 host-bridge 注入 { mobileDeviceId, sessionId } 作为第三参，
// 普通方法（含 mwAgentSessionImage）以 (clean, meta) 调 action；桌面本地 IPC 只传 data、无 meta。
// 取图 action 依赖该标记区分远程根收敛与本地宽能力，这里锁定透传契约。
test('mwAgentSessionImage 远程调用把 mobileDeviceId meta 透传给 action', async () => {
  const calls = [];
  const invoker = createMobileRpcInvoker({
    dataDir: '',
    actions: {
      mwAgentSessionImage: async (clean, meta) => {
        calls.push({ clean, meta });
        return { dataUrl: 'data:image/png;base64,AA==', mime: 'image/png' };
      },
    },
  });
  const out = await invoker(
    'mwAgentSessionImage',
    { src: '/Users/binny/.compere/mobile-uploads/a.jpg', sessionId: 's1' },
    { mobileDeviceId: 'dev-1', sessionId: 's1' }
  );
  assert.ok(out.dataUrl.startsWith('data:image/'));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].meta.mobileDeviceId, 'dev-1');
  assert.equal(calls[0].meta.sessionId, 's1');
  assert.equal(calls[0].clean.src, '/Users/binny/.compere/mobile-uploads/a.jpg');
  assert.equal(calls[0].clean.sessionId, 's1');
});

test('未在移动端白名单的方法仍被拒绝（安全回归）', async () => {
  const invoker = createMobileRpcInvoker({
    dataDir: '',
    actions: { mwAgentSessionImage: async () => ({}) },
  });
  await assert.rejects(
    invoker('mwSecretShell', { x: 1 }, { mobileDeviceId: 'dev-1' }),
    /未对移动端开放/
  );
});
