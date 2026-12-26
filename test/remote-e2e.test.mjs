import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { createRemoteHostController } from '../src/remote/host-controller.mjs';
import { createRelayServer } from '../relay/server.mjs';

function createTestRpcClient(url) {
  const ws = new WebSocket(url);
  const inbox = [];
  const waiters = [];
  ws.addEventListener('message', e => {
    const msg = JSON.parse(e.data);
    inbox.push(msg);
    for (const w of [...waiters]) {
      if (w.pred(msg)) {
        clearTimeout(w.timer);
        waiters.splice(waiters.indexOf(w), 1);
        w.resolve(msg);
      }
    }
  });
  const ready = new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  const next = (pred, timeoutMs = 3000) => {
    const found = inbox.find(m => (typeof pred === 'function' ? pred(m) : m.type === pred));
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('等待消息超时 ' + JSON.stringify(pred) + ' inbox=' + JSON.stringify(inbox.map(i => i.type)))), timeoutMs);
      waiters.push({ pred: m => (typeof pred === 'function' ? pred(m) : m.type === pred), resolve, timer });
    });
  };
  let rpcSeq = 0;
  const rpc = (method, params = {}) => {
    const id = ++rpcSeq;
    const p = next(m => m.type === 'rpc-res' && m.id === id);
    ws.send(JSON.stringify({ type: 'rpc', id, method, params }));
    return p.then(r => {
      if (r.error) throw Object.assign(new Error(r.error), { status: r.status });
      return r.data;
    });
  };
  return {
    ws, ready, inbox, next, rpc,
    send: obj => ws.send(JSON.stringify(obj)),
    close: () => ws.close(1000, 'bye'),
    closed: () => once(ws, 'close'),
  };
}

test('端到端：局域网直连与中继隧道共享配对/会话能力，重连补拉与宿主离线通知正常', async () => {
  const home = mkdtempSync(join(tmpdir(), 'ah-e2e-home-'));
  const staticDir = join(home, 'mobile-static');
  mkdirSync(staticDir, { recursive: true });
  writeFileSync(join(staticDir, 'index.html'), '<!doctype html><title>AH Mobile</title>');
  writeFileSync(join(staticDir, 'app.js'), 'window.__ok=1;');
  writeFileSync(join(staticDir, 'styles.css'), 'body{}');

  const calls = { sessions: 0, send: 0 };
  const actions = {
    mwAgentSessions: () => { calls.sessions++; return { sessions: [{ id: 's1', title: '测试会话' }] }; },
    mwAgentSessionSend: ({ id, body }) => { calls.send++; return { id, body, reply: '收到：' + body }; },
    mwAgentSessionsClear: () => ({ cleared: true }),
  };

  // 1. 启动真实 Relay 服务（随机端口，强制 hostKey 校验）
  const relay = createRelayServer({ hostKey: 'relay-master-key-0123456789', publicDir: staticDir, log: () => {} });
  const { port: relayPort } = await relay.start({ port: 0, bindHost: '127.0.0.1' });

  // 2. 启动桌面宿主控制器（LAN 绑定回环 0 端口 + 出站连接本地 Relay）
  const controller = createRemoteHostController({
    home,
    staticDir,
    actions,
    env: { AGENTHUB_RELAY_URL: `ws://127.0.0.1:${relayPort}/ws/host`, AGENTHUB_RELAY_KEY: 'relay-master-key-0123456789', AGENTHUB_MOBILE_LAN_PORT: '0' },
    lanBindHost: '127.0.0.1',
  });
  await controller.start();

  try {
    const info = controller.desktopMethods.mwMobileAccessStatus();
    assert.ok(info.lan.port > 0, '局域网网关已启动');
    assert.equal(controller.accessStore.deviceId.length, 36);

    // 等宿主隧道连上本地 Relay
    for (let i = 0; i < 50; i++) {
      if (controller.desktopMethods.mwMobileAccessStatus().relay.connected) break;
      await new Promise(r => setTimeout(r, 20));
    }
    assert.equal(controller.desktopMethods.mwMobileAccessStatus().relay.connected, true, '宿主已连上中继');

    // 错误 hostKey 的伪造宿主不能抢占在线 deviceId
    const badHost = new WebSocket(`ws://127.0.0.1:${relayPort}/ws/host`);
    await once(badHost, 'open');
    badHost.send(JSON.stringify({ type: 'host-auth', deviceId: controller.accessStore.deviceId, secret: 'x'.repeat(32), key: 'wrong-key' }));
    const [badEv] = await once(badHost, 'message');
    const badReply = JSON.parse(typeof badEv.data === 'string' ? badEv.data : badEv.data.toString());
    assert.equal(badReply.type, 'host-auth-error');
    assert.equal(relay.onlineHosts.get(controller.accessStore.deviceId).peer !== undefined, true);

    // 3. 局域网直连客户端：配对 -> RPC -> 黑名单拒绝
    const lanBase = `http://127.0.0.1:${info.lan.port}`;
    const health = await (await fetch(lanBase + '/healthz')).json();
    assert.equal(health.ok, true);
    const htmlRes = await fetch(lanBase + '/');
    assert.equal(htmlRes.headers.get('content-security-policy') !== null, true);

    const lanPair = controller.desktopMethods.mwMobileAccessPairCode();
    const cLan = createTestRpcClient(`ws://127.0.0.1:${info.lan.port}/ws`);
    await cLan.ready;
    cLan.send({ type: 'pair', code: lanPair.code, name: '局域网测试手机' });
    const lanPaired = await cLan.next('paired');
    const list1 = await cLan.rpc('mwAgentSessions');
    assert.equal(list1.sessions[0].id, 's1');
    await assert.rejects(() => cLan.rpc('mwAgentSessionsClear'), /未对移动端开放/);

    // 4. 公网中继路径客户端：用配对链接里的参数通过中继配对新设备
    const relayPair = controller.desktopMethods.mwMobileAccessPairCode();
    assert.ok(relayPair.relaySvg.includes('<svg'));
    const cRelay = createTestRpcClient(`ws://127.0.0.1:${relayPort}/ws/mobile`);
    await cRelay.ready;
    cRelay.send({ type: 'connect-host', deviceId: controller.accessStore.deviceId });
    cRelay.send({ type: 'pair', code: relayPair.code, name: '外网测试手机' });
    const relayPaired = await cRelay.next('paired');
    assert.ok(relayPaired.token);
    const sres = await cRelay.rpc('mwAgentSessions');
    assert.equal(sres.sessions.length, 1);

    // 事件同时推送给局域网与中继两个客户端
    controller.broadcast('chat', { sessionId: 's1', tag: 'live-both' });
    await cLan.next(m => m.type === 'event' && m.event.tag === 'live-both');
    await cRelay.next(m => m.type === 'event' && m.event.tag === 'live-both');

    // 5. 吊销中继上的手机 -> 该手机立即收到 auth-error 并断开，之后 token 也失效
    controller.desktopMethods.mwMobileAccessRevoke({ id: relayPaired.mobileDeviceId });
    await cRelay.closed();
    assert.equal(controller.accessStore.authenticate(relayPaired.token), null);

    // 6. 模拟手机断开后错过事件 -> 重连带 afterSeq 补拉
    const lastSeqBefore = [...cLan.inbox].reverse().find(m => m.type === 'event')?.seq || 0;
    controller.broadcast('chat', { sessionId: 's1', tag: 'missed-1' });
    controller.broadcast('chat', { sessionId: 's1', tag: 'missed-2' });
    cLan.close();
    await cLan.closed();

    const cLan2 = createTestRpcClient(`ws://127.0.0.1:${info.lan.port}/ws`);
    await cLan2.ready;
    cLan2.send({ type: 'hello', token: lanPaired.token, afterSeq: lastSeqBefore });
    await cLan2.next('hello-ok');
    await cLan2.next(m => m.type === 'event' && m.event.tag === 'missed-1');
    await cLan2.next(m => m.type === 'event' && m.event.tag === 'missed-2');

    // 7. 宿主关闭（模拟关机）-> 中继立刻给在线手机推 host-offline 并关闭手机连接；后续新手机连入收到离线提示
    cRelay.close();
    await controller.stop();
    // controller.stop 断开了隧道，此时用手机连接中继应收到 host-offline
    const cOffline = createTestRpcClient(`ws://127.0.0.1:${relayPort}/ws/mobile`);
    await cOffline.ready;
    cOffline.send({ type: 'connect-host', deviceId: controller.accessStore.deviceId });
    const offMsg = await cOffline.next('host-offline');
    assert.ok(offMsg.error.includes('不在线'));
    await cOffline.closed();
    cLan2.close();
  } finally {
    await controller.stop();
    await relay.stop();
    rmSync(home, { recursive: true, force: true });
  }
});
