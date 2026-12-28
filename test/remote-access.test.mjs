import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { createRemoteAccessStore } from '../src/remote/access-store.mjs';
import { createMobileRpcInvoker } from '../src/remote/rpc-policy.mjs';
import { createRemoteHostBridge } from '../src/remote/host-bridge.mjs';

function makeFakePeer() {
  const inbox = [];
  let closeInfo = null;
  return {
    inbox,
    send(obj) { inbox.push(obj); },
    close(code, reason) { closeInfo = { code, reason }; },
    get closeInfo() { return closeInfo; },
    next(type) {
      const found = inbox.find(m => !type || m.type === type);
      if (found) return found;
      return null;
    },
  };
}

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'ah-remote-'));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('配对码一次性消费、令牌只存哈希、吊销立即踢下线', () => {
  const { dir, cleanup } = tempDir();
  try {
    let t = 1_000_000;
    const store = createRemoteAccessStore({ filePath: join(dir, 'remote-access.json'), now: () => t });
    const { code } = store.issuePairCode({ ttlMs: 60_000 });
    const { token, device } = store.pairWithCode(code, 'iPhone 15');
    assert.ok(token.length >= 40);
    assert.ok(!readFileSync(join(dir, 'remote-access.json'), 'utf8').includes(token), '明文令牌不得写入磁盘');

    // 同一配对码不可重复使用
    assert.throws(() => store.pairWithCode(code, '第二台'), /已使用|已过期/);
    // 过期配对码拒绝
    const p2 = store.issuePairCode({ ttlMs: 1000 });
    t += 2000;
    assert.throws(() => store.pairWithCode(p2.code), /已过期|无效/);

    // 正常鉴权与吊销
    assert.equal(store.authenticate(token)?.id, device.id);
    assert.equal(store.revokeDevice(device.id), true);
    assert.equal(store.authenticate(token), null);

    // 重启后已配对令牌仍然有效（哈希持久化）
    const store2 = createRemoteAccessStore({ filePath: join(dir, 'remote-access.json') });
    const pair3 = store2.pairWithCode(store2.issuePairCode().code, 'iPad');
    const store3 = createRemoteAccessStore({ filePath: join(dir, 'remote-access.json') });
    assert.equal(store3.authenticate(pair3.token)?.name, 'iPad');
  } finally { cleanup(); }
});

test('移动端 RPC 白名单拒绝危险操作，mwAgentSessionSend 按 clientMsgId 幂等去重', async () => {
  let sendCalls = 0;
  const actions = {
    mwAgentSessions: q => ({ q, ok: true }),
    mwAgentSessionSend: ({ id, body }) => { sendCalls++; return { id, body }; },
    mwAgentSessionsClear: () => { throw new Error('不应被调用'); },
    mwChooseRoot: () => ({ secret: true }),
  };
  const invoke = createMobileRpcInvoker({ actions });
  assert.deepEqual(await invoke('mwAgentSessions', { query: 'abc', agentType: 'codex', extraEvil: 1 }), { q: { query: 'abc', agentType: 'codex', pinnedOnly: false, unreadOnly: false }, ok: true });
  await assert.rejects(() => invoke('mwAgentSessionsClear'), /未对移动端开放/);
  await assert.rejects(() => invoke('mwChooseRoot'), /未对移动端开放/);

  const p1 = invoke('mwAgentSessionSend', { id: 's1', body: 'hello', clientMsgId: 'm1' });
  const p2 = invoke('mwAgentSessionSend', { id: 's1', body: 'hello', clientMsgId: 'm1' });
  await Promise.all([p1, p2]);
  assert.equal(sendCalls, 1, '同一 clientMsgId 并发重试只触发一次 CLI 发送');
});

test('移动端 @ 交接白名单：mwAgentHandoffStart 参数收敛、幂等去重且不向手机开放隔离工作树', async () => {
  let startCalls = 0;
  let lastPayload = null;
  const actions = {
    mwAgentHandoffStart: clean => { startCalls++; lastPayload = clean; return { handoffs: [{ id: 'h1' }] }; },
  };
  const invoke = createMobileRpcInvoker({ actions });
  const args = {
    sourceSessionId: 'sess-1',
    body: '请核对登录方案',
    targets: [{ kind: 'new', ref: 'new:codex', label: '新建 Codex 会话', agentType: 'codex', evil: 'x' }, { kind: 'a2a', ref: 'http://127.0.0.1:1/a2a' }],
    isolateWorktree: true,
    injectCli: true,
    workdir: '/repo',
  };
  const r1 = invoke('mwAgentHandoffStart', { ...args, clientMsgId: 'h-m1' });
  const r2 = invoke('mwAgentHandoffStart', { ...args, clientMsgId: 'h-m1' });
  const [a, b] = await Promise.all([r1, r2]);
  assert.deepEqual(a, { handoffs: [{ id: 'h1' }] });
  assert.deepEqual(b, a);
  assert.equal(startCalls, 1, '同一 clientMsgId 重试只发起一次交接');
  assert.equal(lastPayload.targets.length, 2);
  assert.equal(lastPayload.targets[0].evil, undefined);
  assert.equal(lastPayload.isolateWorktree, undefined, '隔离工作树仅桌面端可用');
  assert.equal(lastPayload.injectCli, true);
  assert.equal(lastPayload.workdir, '/repo');
  assert.equal(lastPayload.body, '请核对登录方案');
});

test('hostBridge：配对后立即可调 RPC、事件广播带 seq 并支持断线按游标补拉', async () => {
  const { dir, cleanup } = tempDir();
  try {
    const store = createRemoteAccessStore({ filePath: join(dir, 'remote-access.json') });
    const bridge = createRemoteHostBridge({
      accessStore: store,
      invokeRpc: async (method, params) => ({ method, params }),
    });

    // 未认证直接发 RPC 被拒
    const p0 = makeFakePeer();
    const s0 = bridge.createSession(p0.send, p0.close);
    s0.handleRaw(JSON.stringify({ type: 'rpc', id: 1, method: 'mwAgentSessions', params: {} }));
    assert.equal(p0.next('rpc-res').status, 401);
    s0.close();

    // 配对
    const { code } = store.issuePairCode();
    const p1 = makeFakePeer();
    const s1 = bridge.createSession(p1.send, p1.close);
    s1.handleRaw({ type: 'pair', code, name: 'Pixel' });
    const paired = p1.next('paired');
    assert.ok(paired?.token);
    assert.equal(s1.authenticated, true);

    // RPC 正常调用
    s1.handleRaw({ type: 'rpc', id: 9, method: 'mwAgentSessions', params: { query: 'x' } });
    await new Promise(r => setTimeout(r, 10));
    const res = p1.inbox.filter(m => m.type === 'rpc-res').find(m => m.id === 9);
    assert.equal(res.data.method, 'mwAgentSessions');

    // 断开期间产生 3 个事件，重连后带 afterSeq 补拉
    bridge.broadcast('chat', { sessionId: 'a' }); // seq 1
    bridge.broadcast('chat', { sessionId: 'a' }); // seq 2
    bridge.broadcast('chat', { sessionId: 'a' }); // seq 3
    const beforeDisconnectSeq = bridge.broadcast('sync', {}); // seq 4
    s1.close();

    const p2 = makeFakePeer();
    const s2 = bridge.createSession(p2.send, p2.close);
    s2.handleRaw({ type: 'hello', token: paired.token, afterSeq: beforeDisconnectSeq });
    assert.ok(p2.next('hello-ok'));
    bridge.broadcast('chat', { sessionId: 'c' }); // seq 5 实时到达
    await new Promise(r => setTimeout(r, 5));
    const seqs = p2.inbox.filter(m => m.type === 'event').map(m => m.seq);
    assert.ok(seqs.includes(5));

    // afterSeq=0 早于最新缓冲区头部但缓冲仍覆盖 seq 1 时直接补齐；负游标越界才触发 resync
    const p3 = makeFakePeer();
    const s3 = bridge.createSession(p3.send, p3.close);
    s3.handleRaw({ type: 'hello', token: paired.token, afterSeq: 0 });
    assert.ok(p3.inbox.some(m => m.type === 'event' && m.seq === 1));
    const p4 = makeFakePeer();
    const s4 = bridge.createSession(p4.send, p4.close);
    s4.handleRaw({ type: 'hello', token: paired.token, afterSeq: -5 });
    assert.ok(p4.next('resync'));
    s4.close();
    s3.close();
    s2.close();
    assert.ok(once);
  } finally { cleanup(); }
});
