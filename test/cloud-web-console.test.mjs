import assert from 'node:assert/strict';
import test from 'node:test';
import { createDesktopActions } from '../desktop/actions.mjs';
import { MOBILE_RPC_METHODS } from '../src/remote/rpc-policy.mjs';

function makeDeps(serverUrl, token = 'ahcs_test_fake_token') {
  const opened = [];
  const copied = [];
  const actions = createDesktopActions({
    mw: {}, store: {}, agentChat: {},
    cloudSyncService: { publicConfig: () => ({ serverUrl, token }) },
    clipboard: { writeText: v => copied.push(v) },
    openExternal: async url => { opened.push(url); },
  });
  return { actions, opened, copied };
}

test('cloudSyncOpenWebConsole 打开 HTTPS 控制台并复制登录令牌到剪贴板', async () => {
  const { actions, opened, copied } = makeDeps('https://ah-relay.kfxh.work/');
  const r = await actions.cloudSyncOpenWebConsole();
  assert.deepEqual(r, { ok: true, url: 'https://ah-relay.kfxh.work/cloud/', tokenCopied: true });
  assert.deepEqual(opened, ['https://ah-relay.kfxh.work/cloud/']);
  assert.deepEqual(copied, ['ahcs_test_fake_token']);
});

test('cloudSyncOpenWebConsole 允许本机回环 HTTP 与无令牌场景', async () => {
  const { actions, opened, copied } = makeDeps('http://127.0.0.1:8787', '');
  const r = await actions.cloudSyncOpenWebConsole();
  assert.equal(r.url, 'http://127.0.0.1:8787/cloud/');
  assert.equal(r.tokenCopied, false);
  assert.deepEqual(copied, []);
  assert.deepEqual(opened, ['http://127.0.0.1:8787/cloud/']);
});

test('cloudSyncOpenWebConsole 拒绝非 HTTPS 公网地址与非法地址，不打开外链', async () => {
  for (const bad of ['http://evil.example.com', 'javascript:alert(1)', 'not-a-url', '']) {
    const { actions, opened, copied } = makeDeps(bad);
    await assert.rejects(() => actions.cloudSyncOpenWebConsole(), err => err.status === 400);
    assert.deepEqual(opened, []);
    assert.deepEqual(copied, []);
  }
});

test('cloudSyncOpenWebConsole 不进入移动端远程调用白名单', () => {
  assert.equal(MOBILE_RPC_METHODS.has('cloudSyncOpenWebConsole'), false);
});
