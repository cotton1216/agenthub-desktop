import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createRelayServer } from '../relay/server.mjs';
import { openMw } from '../src/mw.mjs';
import { createCloudSyncService } from '../src/cloud/service.mjs';
import { pushLocalSessionsToCloud } from '../src/cloud/cloud-client.mjs';
import { createCloudHttpClient } from '../src/cloud/cloud-client.mjs';
import { MOBILE_RPC_METHODS } from '../src/remote/rpc-policy.mjs';
import { createDesktopActions } from '../desktop/actions.mjs';
import { CLOUD_CONSOLE_JS, CLOUD_CONSOLE_HTML } from '../src/cloud/cloud-console-assets.mjs';

async function api(base, token, method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

async function setupRelay(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), `ah-multiuser-${prefix}-`));
  const relay = createRelayServer({ hostKey: 'multiuser-test', publicDir: null, cloudSync: { dir }, log: () => {} });
  const { port } = await relay.start({ port: 0, bindHost: '127.0.0.1' });
  const base = `http://127.0.0.1:${port}`;
  const ownerToken = 'ahcs_owner_' + '1'.repeat(40);
  relay.cloudStore.issueToken({ accountId: 'acc-owner', token: ownerToken, label: 'owner-legacy' });
  t.after(async () => { await relay.stop(); rmSync(dir, { recursive: true, force: true }); });
  return { base, relay, dir, ownerToken };
}

test('多用户账号：一次性管理员引导、scrypt 哈希、登录限流外鉴权、改密/重置/停用联动与角色权限', async t => {
  const { base, relay, ownerToken } = await setupRelay(t, 'auth');
  const store = relay.cloudStore;

  // 未初始化管理员前，普通成员端点与 Bootstrap 均可用性检查
  const boot = await api(base, ownerToken, 'POST', '/cloud/v1/accounts/bootstrap', { username: 'Xubinbin', password: 'OwnerPass#2026', displayName: '小徐' });
  assert.equal(boot.status, 200, JSON.stringify(boot.data));
  assert.equal(boot.data.account.accountId, 'acc-owner', 'Bootstrap 绑定到现有令牌的数据账号，已有云端数据不变');
  assert.equal(boot.data.account.username, 'xubinbin', '用户名规范为小写');
  assert.equal(boot.data.account.role, 'admin');
  assert.ok(!JSON.stringify(boot.data).includes('OwnerPass') && !JSON.stringify(boot.data).includes('s1:'), '响应绝不回传密码或哈希');

  const boot2 = await api(base, ownerToken, 'POST', '/cloud/v1/accounts/bootstrap', { username: 'other', password: 'OtherPass#2026' });
  assert.equal(boot2.status, 409, '只能引导一次管理员');

  const row = store.db.prepare('SELECT password_hash FROM cloud_accounts WHERE username=?').get('xubinbin');
  assert.match(row.password_hash, /^s1:[0-9a-f]{32}:[0-9a-f]{64}$/, '密码使用带随机盐的 scrypt 哈希存储');

  // 密码登录（匿名无需 Bearer）
  const badLogin = await api(base, '', 'POST', '/cloud/v1/auth/login', { username: 'xubinbin', password: 'wrong-password' });
  assert.equal(badLogin.status, 401);
  const unknownLogin = await api(base, '', 'POST', '/cloud/v1/auth/login', { username: 'nobody-user', password: 'wrong-password' });
  assert.equal(unknownLogin.status, 401);

  const adminLogin = await api(base, '', 'POST', '/cloud/v1/auth/login', { username: 'xubinbin', password: 'OwnerPass#2026' });
  assert.equal(adminLogin.status, 200);
  const adminToken = adminLogin.data.token;
  assert.ok(adminToken.startsWith('ahcs_'));
  assert.equal(adminLogin.data.role, 'admin');

  // 弱密码拒绝
  const weak = await api(base, adminToken, 'POST', '/cloud/v1/accounts', { username: 'weakuser', password: '123' });
  assert.equal(weak.status, 400);

  const createAlice = await api(base, adminToken, 'POST', '/cloud/v1/accounts', { username: 'alice', password: 'AlicePass#1' });
  assert.equal(createAlice.status, 200);
  assert.equal(createAlice.data.account.accountId, 'alice');
  const dupAlice = await api(base, adminToken, 'POST', '/cloud/v1/accounts', { username: 'ALICE', password: 'AlicePass#1' });
  assert.equal(dupAlice.status, 409, '用户名大小写不敏感且唯一');
  const createBob = await api(base, adminToken, 'POST', '/cloud/v1/accounts', { username: 'bob', password: 'BobPass#123' });
  assert.equal(createBob.status, 200);

  const aliceLogin = await api(base, '', 'POST', '/cloud/v1/auth/login', { username: 'alice', password: 'AlicePass#1' });
  const aliceToken = aliceLogin.data.token;

  // 普通成员无管理员权限
  assert.equal((await api(base, aliceToken, 'POST', '/cloud/v1/accounts', { username: 'eve', password: 'EvePass#123' })).status, 403);
  assert.equal((await api(base, aliceToken, 'POST', '/cloud/v1/accounts/update', { targetAccountId: 'bob', status: 'disabled' })).status, 403);
  const aliceList = await api(base, aliceToken, 'GET', '/cloud/v1/accounts');
  assert.equal(aliceList.data.accounts.length, 1);
  assert.equal(aliceList.data.accounts[0].accountId, 'alice');

  // 管理员列表不泄露哈希
  const adminList = await api(base, adminToken, 'GET', '/cloud/v1/accounts');
  assert.equal(adminList.data.accounts.length, 3);
  assert.ok(!JSON.stringify(adminList.data).includes('s1:'));

  // 修改自己的密码：旧密码错误 400，改成功后旧密码失效
  assert.equal((await api(base, aliceToken, 'POST', '/cloud/v1/accounts/password', { oldPassword: 'bad', newPassword: 'AliceNewPass#1' })).status, 400);
  assert.equal((await api(base, aliceToken, 'POST', '/cloud/v1/accounts/password', { oldPassword: 'AlicePass#1', newPassword: 'AliceNewPass#1' })).status, 200);
  assert.equal((await api(base, '', 'POST', '/cloud/v1/auth/login', { username: 'alice', password: 'AlicePass#1' })).status, 401);
  assert.equal((await api(base, '', 'POST', '/cloud/v1/auth/login', { username: 'alice', password: 'AliceNewPass#1' })).status, 200);

  // 管理员重置 alice 密码并吊销旧令牌
  const reset = await api(base, adminToken, 'POST', '/cloud/v1/accounts/update', { targetAccountId: 'alice', action: 'reset-password', newPassword: 'AliceReset#9' });
  assert.equal(reset.status, 200);
  assert.equal((await api(base, aliceToken, 'GET', '/cloud/v1/me')).status, 401, '重置密码后旧令牌立即失效');

  // 管理员不能停用自己；停用 bob 后其已有令牌也全部失效
  assert.equal((await api(base, adminToken, 'POST', '/cloud/v1/accounts/update', { targetAccountId: 'acc-owner', status: 'disabled' })).status, 400);
  const bobToken = (await api(base, '', 'POST', '/cloud/v1/auth/login', { username: 'bob', password: 'BobPass#123' })).data.token;
  assert.equal((await api(base, bobToken, 'GET', '/cloud/v1/me')).status, 200);
  assert.equal((await api(base, adminToken, 'POST', '/cloud/v1/accounts/update', { targetAccountId: 'bob', status: 'disabled' })).status, 200);
  assert.equal((await api(base, bobToken, 'GET', '/cloud/v1/me')).status, 401, '停用账号后该账号存量令牌一并拒绝');
  assert.equal((await api(base, '', 'POST', '/cloud/v1/auth/login', { username: 'bob', password: 'BobPass#123' })).status, 401);

  // 原有 ownerToken 不受影响
  assert.equal((await api(base, ownerToken, 'GET', '/cloud/v1/me')).status, 200);
});

test('跨账号数据隔离与发送任务队列：越权投递 404、跨账号/跨设备认领隔离、幂等与忙时重队', async t => {
  const { base, relay, ownerToken } = await setupRelay(t, 'queue');
  const adminToken = (await api(base, ownerToken, 'POST', '/cloud/v1/accounts/bootstrap', { username: 'admin', password: 'AdminPass#2026' })).status === 200 ? '' : '';
  void adminToken;
  const adminLogin = await api(base, '', 'POST', '/cloud/v1/auth/login', { username: 'admin', password: 'AdminPass#2026' });
  const ownerWebToken = adminLogin.data.token;
  await api(base, ownerWebToken, 'POST', '/cloud/v1/accounts', { username: 'carol', password: 'CarolPass#1' });
  const carolToken = (await api(base, '', 'POST', '/cloud/v1/auth/login', { username: 'carol', password: 'CarolPass#1' })).data.token;

  // 分别向 owner(acc-owner) 与 carol 账号直接推入云端会话
  relay.cloudStore.pushSessions({
    accountId: 'acc-owner',
    device: { deviceId: 'dev-owner-1', name: 'Owner Mac', platform: 'darwin' },
    sessions: [{ originId: 'sess-owner-1', agentType: 'codex', title: 'Owner 私有会话', updatedAt: Date.now(), messageCount: 2, preview: 'owner' }],
  });
  relay.cloudStore.pushSessions({
    accountId: 'carol',
    device: { deviceId: 'dev-carol-1', name: 'Carol PC', platform: 'darwin' },
    sessions: [
      { originId: 'sess-carol-1', agentType: 'doubao', title: 'Carol 会话', updatedAt: Date.now(), messageCount: 2, preview: 'carol' },
      { originId: 'sess-wb-1', agentType: 'workbuddy', title: 'WorkBuddy 会话', updatedAt: Date.now(), messageCount: 1, preview: 'wb' },
    ],
  });

  // Carol 看不到 owner 的会话，也不能向 owner 会话投递发送任务
  const carolMsgs = await api(base, carolToken, 'GET', '/cloud/v1/messages?deviceId=dev-owner-1&originId=sess-owner-1');
  assert.equal(carolMsgs.status, 404);
  const crossSend = await api(base, carolToken, 'POST', '/cloud/v1/send', { deviceId: 'dev-owner-1', originId: 'sess-owner-1', body: '越权测试', clientMsgId: 'cross-client-msg-001' });
  assert.equal(crossSend.status, 404);
  assert.equal(relay.cloudStore.listSendTasks({ accountId: 'acc-owner' }).tasks.length, 0, '越权投递不生成任何任务');

  // WorkBuddy 只读不可网页直发
  const wbSend = await api(base, carolToken, 'POST', '/cloud/v1/send', { deviceId: 'dev-carol-1', originId: 'sess-wb-1', body: 'hi', clientMsgId: 'wb-client-msg-0001' });
  assert.equal(wbSend.status, 400);

  // Owner 对自己的会话投递：幂等 + 跨账号/跨设备认领隔离
  const enq = await api(base, ownerWebToken, 'POST', '/cloud/v1/send', { deviceId: 'dev-owner-1', originId: 'sess-owner-1', body: '请核对部署状态', clientMsgId: 'owner-client-msg-0001' });
  assert.equal(enq.status, 200);
  assert.equal(enq.data.task.status, 'queued');
  const dupEnq = await api(base, ownerWebToken, 'POST', '/cloud/v1/send', { deviceId: 'dev-owner-1', originId: 'sess-owner-1', body: '请核对部署状态', clientMsgId: 'owner-client-msg-0001' });
  assert.equal(dupEnq.data.deduped, true);
  assert.equal(dupEnq.data.task.id, enq.data.task.id);

  // Carol 即使伪造 owner 的 deviceId 也认领不到（SQL 强制 account_id 过滤）
  const carolClaim = await api(base, carolToken, 'POST', '/cloud/v1/send-tasks/claim', { deviceId: 'dev-owner-1', limit: 5 });
  assert.equal(carolClaim.data.tasks.length, 0);
  // Carol 完成 owner 任务返回 404
  assert.equal((await api(base, carolToken, 'POST', '/cloud/v1/send-tasks/complete', { id: enq.data.task.id, ok: true, result: 'hacked' })).status, 404);

  // 同账号其它设备 deviceId 不匹配时也认领不到（device_id 隔离）
  const wrongDevClaim = await api(base, ownerWebToken, 'POST', '/cloud/v1/send-tasks/claim', { deviceId: 'dev-owner-2', limit: 5 });
  assert.equal(wrongDevClaim.data.tasks.length, 0);
  const claim1 = await api(base, ownerWebToken, 'POST', '/cloud/v1/send-tasks/claim', { deviceId: 'dev-owner-1', limit: 5 });
  assert.equal(claim1.data.tasks.length, 1);
  const taskId = claim1.data.tasks[0].id;
  // 已 running 的任务不会被重复认领
  const claim2 = await api(base, ownerWebToken, 'POST', '/cloud/v1/send-tasks/claim', { deviceId: 'dev-owner-1', limit: 5 });
  assert.equal(claim2.data.tasks.length, 0);

  // 忙时退回队列：进入 queued 且 not_before 推迟，立即认领不到
  const requeue = await api(base, ownerWebToken, 'POST', '/cloud/v1/send-tasks/complete', { id: taskId, requeue: true });
  assert.equal(requeue.data.requeued, true);
  assert.equal((await api(base, ownerWebToken, 'POST', '/cloud/v1/send-tasks/claim', { deviceId: 'dev-owner-1', limit: 5 })).data.tasks.length, 0);
  // 到期后完成执行
  relay.cloudStore.db.prepare('UPDATE cloud_send_tasks SET not_before=0 WHERE id=?').run(taskId);
  const claim3 = await api(base, ownerWebToken, 'POST', '/cloud/v1/send-tasks/claim', { deviceId: 'dev-owner-1', limit: 5 });
  assert.equal(claim3.data.tasks.length, 1);
  assert.equal(claim3.data.tasks[0].attempts, 2);
  await api(base, ownerWebToken, 'POST', '/cloud/v1/send-tasks/complete', { id: taskId, ok: true, result: '已完成部署核对' });
  const listOwner = await api(base, ownerWebToken, 'GET', '/cloud/v1/send-tasks?deviceId=dev-owner-1');
  assert.equal(listOwner.data.tasks[0].status, 'completed');
  assert.equal(listOwner.data.tasks[0].result, '已完成部署核对');
});

test('桌面 Hub 密码登录与 pollWebSends 全链路：认领→本地直聊→立即推回云端→回报完成', async t => {
  const { base, relay, dir, ownerToken } = await setupRelay(t, 'hub');
  const hubHome = mkdtempSync(join(tmpdir(), 'ah-hub-home-'));
  t.after(() => rmSync(hubHome, { recursive: true, force: true }));

  const mw = openMw(join(hubHome, 'mw.sqlite'), { agentSessions: { codexSessionsDir: join(hubHome, 'no-codex'), codexHome: join(hubHome, 'no-codex-home') } });
  t.after(() => { try { mw.close(); } catch {} });
  const local = mw.upsertExternalSession({ agentType: 'codex', externalId: 'ext-web-1', title: '网页测试目标会话', cwd: dir });
  mw.appendSessionMessages(local.id, [{ role: 'user', body: '最初问题' }, { role: 'assistant', body: '最初回答' }]);

  const sentCalls = [];
  let busyOnce = true;
  const agentChat = {
    sendMessage: async ({ id, body }) => {
      sentCalls.push({ id, body });
      if (busyOnce) { busyOnce = false; const e = new Error('Codex 会话正在执行另一条直聊消息'); e.status = 409; e.code = 'chat-busy'; throw e; }
      mw.appendSessionMessages(local.id, [
        { role: 'user', body, externalId: `local:turn-user-${Date.now()}` },
        { role: 'assistant', body: '这是网页发来的消息得到的真实回复', externalId: `local:turn-live-${Date.now()}` },
      ]);
      return { reply: '这是网页发来的消息得到的真实回复' };
    },
  };

  const service = createCloudSyncService({ mw, agentChat, homeDir: hubHome, log: () => {} });
  await service.saveConfig({ serverUrl: base, token: ownerToken, autoPush: false, autoPull: false });
  service.stopTimer();
  t.after(() => service.stopTimer());
  const deviceId = service.publicConfig().deviceId;
  await pushLocalSessionsToCloud({ mw, client: createCloudHttpClient({ baseUrl: base, token: ownerToken }), device: { deviceId, name: 'Owner Mac', platform: 'darwin' }, maxSessionsPerRun: 5 });

  // 用账号密码登录测试（loginWithPassword 换取新令牌与 accountId）
  await api(base, ownerToken, 'POST', '/cloud/v1/accounts/bootstrap', { username: 'owner2', password: 'Owner2Pass#9' });
  const loginService = createCloudSyncService({ mw: {}, agentChat: {}, homeDir: mkdtempSync(join(tmpdir(), 'ah-login-home-')), log: () => {} });
  const lr = await loginService.loginWithPassword({ username: 'owner2', password: 'Owner2Pass#9', serverUrl: base });
  assert.equal(lr.ok, true);
  assert.equal(lr.config.configured, true);
  assert.equal(lr.config.accountId, 'acc-owner', '密码登录绑定到管理员原有数据账号');
  loginService.stopTimer();
  // 从网页（同账号另一令牌）向目标会话发送消息
  const owner2Login = await api(base, '', 'POST', '/cloud/v1/auth/login', { username: 'owner2', password: 'Owner2Pass#9' });
  const webToken = owner2Login.data.token;
  const enq = await api(base, webToken, 'POST', '/cloud/v1/send', { deviceId: deviceId, originId: local.id, body: '从网页发出的核对请求', clientMsgId: 'web-hub-e2e-msg-001' });
  assert.equal(enq.status, 200);
  const tid = enq.data.task.id;

  // 第一次认领：遇 409 忙自动回队，不调用成功执行
  const p1 = await service.pollWebSends();
  assert.equal(p1.claimed, 1);
  assert.equal(sentCalls.length, 1);
  assert.equal(relay.cloudStore.listSendTasks({ accountId: 'acc-owner', originId: local.id }).tasks[0].status, 'queued');

  // 模拟稍后重试（not_before 置 0）
  relay.cloudStore.db.prepare('UPDATE cloud_send_tasks SET not_before=0 WHERE id=?').run(tid);
  const p2 = await service.pollWebSends();
  assert.equal(p2.claimed, 1);
  assert.equal(sentCalls.length, 2);

  const doneTask = relay.cloudStore.listSendTasks({ accountId: 'acc-owner', originId: local.id }).tasks[0];
  assert.equal(doneTask.status, 'completed');
  assert.equal(doneTask.result, '这是网页发来的消息得到的真实回复');

  // 云端消息已包含网页发出的提问与回复（证明 completed 前已先推上云）
  const msgs = await api(base, webToken, 'GET', `/cloud/v1/messages?deviceId=${deviceId}&originId=${local.id}`);
  assert.equal(msgs.status, 200);
  const bodies = msgs.data.messages.map(m => m.body);
  assert.ok(bodies.includes('从网页发出的核对请求'));
  assert.ok(bodies.includes('这是网页发来的消息得到的真实回复'));

  // 新 IPC 均不得进入手机远程调用白名单
  assert.equal(MOBILE_RPC_METHODS.has('cloudSyncLoginPassword'), false);
  assert.equal(MOBILE_RPC_METHODS.has('cloudSyncChangePassword'), false);
  const actions = createDesktopActions({ mw: {}, store: {}, agentChat: {}, cloudSyncService: { loginWithPassword: async () => ({ ok: true, config: { configured: true } }) } });
  assert.deepEqual(await actions.cloudSyncLoginPassword({}), { configured: true });

  assert.ok(CLOUD_CONSOLE_HTML.includes('id="loginPasswordPane"') && CLOUD_CONSOLE_HTML.includes('id="accountsBtn"'));
  assert.ok(CLOUD_CONSOLE_JS.includes('/cloud/v1/auth/login') && CLOUD_CONSOLE_JS.includes('data-web-send="1"'));
  assert.ok(CLOUD_CONSOLE_JS.includes('<div class="web-send-bar">'), '网页发送卡片必须包裹吸底 web-send-bar 容器');
});
