// WS 隧道 E2E：鉴权前 ping、错误 key 拒绝、host 鉴权、host 直回 pong、
// tun-open、mobile→host 透传 tun-msg、host→mobile tun-send、在线计数。
//
// 用法（服务端需用同一 HOST_KEY 启动）：
//   SMOKE_BASE=http://127.0.0.1:43831 SMOKE_HOST_KEY=0123... node smoke-ws.mjs
const httpBase = process.env.SMOKE_BASE || 'http://127.0.0.1:43831';
const base = httpBase.replace(/^http/, 'ws');
const KEY = process.env.SMOKE_HOST_KEY || '0123456789abcdef0123456789abcdef';
const id = '12345678-1234-1234-1234-123456789012';
const fail = (m) => { console.error('FAIL', m); process.exit(2); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
setTimeout(() => fail('global timeout'), 8000);

function nextMsg(ws, pred) {
  return new Promise((res, rej) => {
    const to = setTimeout(() => rej(new Error('wait timeout')), 3000);
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (!pred || pred(m)) { clearTimeout(to); res(m); }
    };
    ws.onerror = rej;
  });
}
async function openHost(authMsg) {
  const ws = new WebSocket(base + '/ws/host');
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  if (authMsg) ws.send(JSON.stringify(authMsg));
  return ws;
}

// 0) 鉴权前 host ping 也直接回 pong
{
  const ws = await openHost(null);
  ws.send(JSON.stringify({ type: 'ping', t: 42 }));
  const pong = await nextMsg(ws, (m) => m.type === 'pong');
  if (pong.t !== 42) fail('pre-auth pong ' + JSON.stringify(pong));
  console.log('PASS pre-auth host ping/pong');
  ws.close();
  await sleep(150);
}

// 1) 错误 key
{
  const ws = await openHost({ type: 'host-auth', deviceId: id, secret: KEY, key: 'wrong-key' });
  const msg = await nextMsg(ws, (m) => m.type === 'host-auth-error');
  if (!/密钥/.test(msg.error || '')) fail('wrong-key ' + JSON.stringify(msg));
  console.log('PASS wrong host key rejected:', msg.error);
  ws.close();
  await sleep(200);
}

// 2) 正确 key 上线
const host = await openHost({ type: 'host-auth', deviceId: id, secret: KEY, key: KEY });
const auth = await nextMsg(host, (m) => m.type === 'host-auth-ok');
if (auth.deviceId !== id) fail('auth ' + JSON.stringify(auth));
console.log('PASS HOST_AUTH ok');

// 3) host 侧 ping 服务端直回
host.send(JSON.stringify({ type: 'ping', t: 5 }));
const hpong = await nextMsg(host, (m) => m.type === 'pong');
if (hpong.t !== 5) fail('host pong ' + JSON.stringify(hpong));
console.log('PASS host direct ping/pong');

// 4) mobile 接入
const mobile = new WebSocket(base + '/ws/mobile');
await new Promise((r, j) => { mobile.onopen = r; mobile.onerror = j; });
mobile.send(JSON.stringify({ type: 'connect-host', deviceId: id }));
const tunOpen = await nextMsg(host, (m) => m.type === 'tun-open');
if (!tunOpen.connId) fail('tun-open ' + JSON.stringify(tunOpen));
console.log('PASS HOST_TUN_OPEN', tunOpen.connId.slice(0, 8));

// 5) mobile 消息透明封装 tun-msg
mobile.send(JSON.stringify({ type: 'hello', t: 1 }));
const fwd = await nextMsg(host, (m) => m.type === 'tun-msg' && m.connId === tunOpen.connId);
if (fwd.data.type !== 'hello' || fwd.data.t !== 1) fail('fwd ' + JSON.stringify(fwd));
console.log('PASS MOBILE_TO_HOST tun-msg (transparent)');

// 6) host tun-send 内层原样到 mobile
host.send(JSON.stringify({ type: 'tun-send', connId: tunOpen.connId, data: { type: 'pong', t: 1 } }));
const reply = await nextMsg(mobile, (m) => m.type === 'pong' && m.t === 1);
if (reply.type !== 'pong') fail('reply ' + JSON.stringify(reply));
console.log('PASS HOST_TO_MOBILE inner data');

// 7) 健康计数
const h = await fetch(httpBase + '/healthz').then((r) => r.json());
if (h.onlineHosts !== 1 || h.activeClients !== 1) fail('health counts ' + JSON.stringify(h));
console.log('PASS HEALTH counts', JSON.stringify({ hosts: h.onlineHosts, clients: h.activeClients }));

host.close(); mobile.close();
await sleep(300);
console.log('WS_ALL_PASS');
process.exit(0);
