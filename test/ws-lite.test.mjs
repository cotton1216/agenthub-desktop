import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { attachWsUpgrade } from '../src/net/ws-lite.mjs';

test('纯 Node WebSocket 服务端与原生客户端互通（长文本、多字节、多客户端与主动关闭）', async () => {
  const server = http.createServer();
  const detach = attachWsUpgrade(server, {
    path: '/ws',
    verifyUpgrade(req) { return req.url.startsWith('/ws'); },
    onConnection(peer) {
      peer.on('message', raw => peer.send({ echo: String(raw) }));
    },
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    const c1 = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const c2 = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    await Promise.all([once(c1, 'open'), once(c2, 'open')]);

    const echoOf = ws => {
      const inbox = [];
      ws.addEventListener('message', e => inbox.push(JSON.parse(e.data).echo));
      return async payload => {
        ws.send(payload);
        for (let i = 0; i < 200; i++) {
          if (inbox.length) return inbox.shift();
          await new Promise(r => setTimeout(r, 5));
        }
        throw new Error('echo timeout');
      };
    };
    const e1 = echoOf(c1);
    const e2 = echoOf(c2);
    assert.equal(await e1('hello'), 'hello');
    assert.equal(await e2('第二条连接'), '第二条连接');
    const big = '数据包🚀abc'.repeat(20000); // > 64KB 触发 16-bit 扩展长度
    assert.equal(await e1(big), big);
    c1.close(1000, 'done');
    await once(c1, 'close');
    assert.equal(await e2('仍然在线'), '仍然在线');
    c2.close();
  } finally {
    detach();
    server.close();
  }
});
