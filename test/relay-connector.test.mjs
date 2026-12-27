import test from 'node:test';
import assert from 'node:assert/strict';
import { createRelayConnector } from '../src/remote/relay-connector.mjs';

test('relay-connector 心跳超时在半开 close 无回包时主动断开并重连，不假报在线', async t => {
  const OriginalWebSocket = globalThis.WebSocket;
  const sockets = [];

  class FakeWebSocket {
    static OPEN = 1;
    static CONNECTING = 0;
    static CLOSING = 2;
    constructor(url) {
      this.url = url;
      this.readyState = FakeWebSocket.CONNECTING;
      this.listeners = {};
      this.closedCodes = [];
      sockets.push(this);
    }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    emit(type, ev = {}) { for (const fn of this.listeners[type] || []) fn(ev); }
    send() {}
    openAndAuth() {
      this.readyState = FakeWebSocket.OPEN;
      this.emit('open');
      this.emit('message', { data: JSON.stringify({ type: 'host-auth-ok' }) });
    }
    close(code) {
      this.closedCodes.push(code);
      // 模拟半开死链路：只进入 CLOSING，永不触发 close 事件
      this.readyState = FakeWebSocket.CLOSING;
    }
  }

  globalThis.WebSocket = FakeWebSocket;
  t.after(() => { globalThis.WebSocket = OriginalWebSocket; });

  const accessStore = { deviceId: '12345678-1234-1234-1234-123456789012', deviceSecret: 'x'.repeat(40) };
  const hostBridge = { createTunnelRouter: () => ({ handleTunnelMessage() {}, closeAll() {}, activeCount: () => 0 }) };
  const connector = createRelayConnector({
    accessStore,
    hostBridge,
    relayUrl: 'wss://relay.example.test/ws/host',
    heartbeatMs: 40,
    idleTimeoutMs: 90,
    reconnectBaseMs: 30,
    reconnectMaxMs: 60,
  });

  connector.start();
  assert.equal(sockets.length, 1);
  sockets[0].openAndAuth();
  assert.equal(connector.info().connected, true);

  // 90ms 无入站帧后应进入重连而不是卡在 connected + CLOSING
  const deadline = Date.now() + 1500;
  while (sockets.length < 2 && Date.now() < deadline) await new Promise(r => setTimeout(r, 20));
  assert.ok(sockets.length >= 2, `心跳超时后应新建连接，实际 sockets=${sockets.length}`);
  assert.ok(sockets[0].closedCodes.includes(4000));
  assert.equal(connector.info().connected, false, '旧 socket 不应再被报告为 connected');

  sockets[sockets.length - 1].openAndAuth();
  assert.equal(connector.info().connected, true);
  connector.stop();
});
