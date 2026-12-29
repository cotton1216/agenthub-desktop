import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCloudEventHub } from '../src/cloud/cloud-events.mjs';
import { createCloudEventsClient } from '../src/cloud/events-client.mjs';
import { createRelayServer } from '../relay/server.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));

class FakeRes extends EventEmitter {
  constructor() {
    super();
    this.chunks = [];
    this.ended = false;
  }
  write(chunk) { this.chunks.push(String(chunk)); return true; }
  end() { this.ended = true; this.emit('close'); }
}

test('事件枢纽：按账号隔离推送，连接关闭后自动清理', () => {
  const hub = createCloudEventHub({ heartbeatMs: 60_000 });
  const a1 = new FakeRes();
  const a2 = new FakeRes();
  const b1 = new FakeRes();
  hub.subscribe('acc-a', a1);
  hub.subscribe('acc-a', a2);
  hub.subscribe('acc-b', b1);
  assert.equal(hub.count('acc-a'), 2);
  assert.equal(hub.totalConnections(), 3);

  const n = hub.publish('acc-a', { reason: 'push', deviceId: 'd1' });
  assert.equal(n, 2);
  assert.match(a1.chunks[0], /event: sync/);
  assert.match(a1.chunks[0], /"reason":"push"/);
  assert.equal(b1.chunks.length, 0, '其他账号连接不应收到事件');

  a1.emit('close');
  assert.equal(hub.count('acc-a'), 1);
  hub.publish('acc-a', { reason: 'send-task' });
  assert.equal(a1.chunks.length, 1, '已关闭连接不再写入');
  assert.equal(a2.chunks.length, 2);
  assert.equal(hub.publish('acc-empty', { reason: 'x' }), 0);
});

async function setupRelay(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ah-sse-'));
  const relay = createRelayServer({ hostKey: 'sse-test', publicDir: null, cloudSync: { dir }, log: () => {} });
  const { port } = await relay.start({ port: 0, bindHost: '127.0.0.1' });
  const base = `http://127.0.0.1:${port}`;
  const ownerToken = 'ahcs_owner_' + '1'.repeat(40);
  const otherToken = 'ahcs_other_' + '2'.repeat(40);
  relay.cloudStore.issueToken({ accountId: 'acc-owner', token: ownerToken, label: 'owner' });
  relay.cloudStore.issueToken({ accountId: 'acc-other', token: otherToken, label: 'other' });
  t.after(async () => { await relay.stop(); rmSync(dir, { recursive: true, force: true }); });
  return { base, ownerToken, otherToken };
}

async function openSse(base, token) {
  const ctrl = new AbortController();
  const res = await fetch(base + '/cloud/v1/events', {
    headers: { Authorization: 'Bearer ' + token, Accept: 'text/event-stream' },
    signal: ctrl.signal,
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /text\/event-stream/);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const queue = [];
  let waiter = null;
  const pump = () => {
    reader.read().then(({ value, done }) => {
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      let sep;
      while ((sep = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        const dataLine = block.split('\n').find(l => l.startsWith('data:'));
        if (dataLine) {
          const evt = JSON.parse(dataLine.slice(5).trim());
          if (waiter) { const w = waiter; waiter = null; w(evt); } else queue.push(evt);
        }
      }
      pump();
    }).catch(() => {});
  };
  pump();
  return {
    next(timeoutMs = 4000) {
      if (queue.length) return Promise.resolve(queue.shift());
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { waiter = null; reject(new Error('等待 SSE 事件超时')); }, timeoutMs);
        waiter = evt => { clearTimeout(timer); resolve(evt); };
      });
    },
    nextOrTimeout(timeoutMs = 700) {
      if (queue.length) return Promise.resolve(queue.shift());
      return new Promise(resolve => {
        const timer = setTimeout(() => { waiter = null; resolve(null); }, timeoutMs);
        waiter = evt => { clearTimeout(timer); resolve(evt); };
      });
    },
    close() { try { ctrl.abort(); } catch {} },
  };
}

async function api(base, token, method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

test('SSE 端到端：push 与网页发消息实时推送，且按账号隔离', async t => {
  const { base, ownerToken, otherToken } = await setupRelay(t);
  const mine = await openSse(base, ownerToken);
  const theirs = await openSse(base, otherToken);
  await sleep(150); // 等两个连接完成订阅

  // 1) 另一台设备 push 会话 → 本连接立刻收到 push 事件（带设备号，不含正文）
  const push = await api(base, ownerToken, 'POST', '/cloud/v1/push', {
    device: { deviceId: 'dev-sse-1', name: '测试机', platform: 'darwin' },
    sessions: [{
      key: 'dev-sse-1:codex-sse-0001', deviceId: 'dev-sse-1', originId: 'codex-sse-0001',
      agentType: 'codex', title: 'SSE 测试会话', updatedAt: Date.now(), messageCount: 1,
      messages: [{ seq: 1, role: 'user', body: '你好', hash: 'a'.repeat(64), at: Date.now() }],
    }],
  });
  assert.equal(push.status, 200, JSON.stringify(push.data));
  const evt1 = await mine.next();
  assert.equal(evt1.reason, 'push');
  assert.equal(evt1.deviceId, 'dev-sse-1');
  assert.ok(!JSON.stringify(evt1).includes('你好'), '事件帧不得携带消息正文');

  // 2) 网页发消息入队 → send-task 事件（桌面端据此立即认领）
  const send = await api(base, ownerToken, 'POST', '/cloud/v1/send', {
    deviceId: 'dev-sse-1', originId: 'codex-sse-0001', body: '网页来的消息', clientMsgId: 'cmid-sse-0001',
  });
  assert.equal(send.status, 200, JSON.stringify(send.data));
  const evt2 = await mine.next();
  assert.equal(evt2.reason, 'send-task');
  assert.equal(evt2.originId, 'codex-sse-0001');

  // 3) 其他账号的连接收不到任何事件
  const leaked = await theirs.nextOrTimeout(700);
  assert.equal(leaked, null, 'SSE 事件必须按账号隔离');

  mine.close();
  theirs.close();
});

test('SSE 鉴权：无令牌连接返回 401 而非升级为事件流', async t => {
  const { base } = await setupRelay(t);
  const res = await fetch(base + '/cloud/v1/events');
  assert.equal(res.status, 401);
  assert.match(res.headers.get('content-type') || '', /application\/json/);
});

test('事件客户端：解析跨块 SSE 帧、状态回调，流结束后指数退避重连', async t => {
  const encoder = new TextEncoder();
  const events = [];
  const states = [];
  let fetchCount = 0;
  let secondFetchGate = null;

  const fetchImpl = async () => {
    fetchCount += 1;
    if (fetchCount === 1) {
      const stream = new ReadableStream({
        start(controller) {
          // 故意拆成多个 chunk，验证跨块缓冲解析
          controller.enqueue(encoder.encode('event: sync\nda'));
          controller.enqueue(encoder.encode('ta: {"reason":"push","deviceId":"d1"}\n\n'));
          controller.close();
        },
      });
      return { ok: true, status: 200, body: stream };
    }
    // 第二次连接挂住不返回，模拟重连成功后保持长连
    return new Promise(resolve => { secondFetchGate = resolve; });
  };

  const client = createCloudEventsClient({
    baseUrl: 'http://cloud.example',
    getToken: () => 'ahcs_x',
    fetchImpl,
    reconnectBaseMs: 20,
    reconnectMaxMs: 100,
    jitterMs: 0,
    onEvent: evt => events.push(evt),
    onStateChange: v => states.push(v),
  });
  client.start();
  await sleep(120);
  assert.deepEqual(events, [{ reason: 'push', deviceId: 'd1' }]);
  assert.ok(states.includes(true), '应上报已连接状态');
  assert.ok(fetchCount >= 2, '流关闭后应自动重连');
  client.stop();
  assert.equal(client.connected, false);
  secondFetchGate?.();
});

test('事件客户端：401 时不抛未捕获异常并继续重试（等待令牌刷新）', async t => {
  let calls = 0;
  const client = createCloudEventsClient({
    baseUrl: 'http://cloud.example',
    getToken: () => 'ahcs_x',
    fetchImpl: async () => { calls += 1; return { ok: false, status: 401, body: null }; },
    reconnectBaseMs: 20,
    reconnectMaxMs: 60,
    jitterMs: 0,
    log: () => {},
  });
  client.start();
  await sleep(150);
  assert.ok(calls >= 2, '401 后应按退避重试，避免一次性中断');
  client.stop();
});
