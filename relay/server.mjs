import { createServer } from 'node:http';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import {readFileSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { attachWsUpgrade } from '../src/net/ws-lite.mjs';
import { createCloudServerStore } from '../src/cloud/cloud-server-store.mjs';
import { createCloudHttpHandler } from '../src/cloud/cloud-http.mjs';
import { hubEnv } from '../src/env-compat.mjs';

const STATIC_FILES = {
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'application/javascript; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json; charset=utf-8'],
};

function safeEqual(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/**
 * Compere 移动端公网中继服务（零外部运行时依赖，只转发不落盘聊天数据）。
 * 角色：
 *  1. /ws/host —— 桌面端主动出站接入（hostKey 门禁 + deviceId 绑定）
 *  2. /ws/mobile —— 手机浏览器接入，首帧 {type:'connect-host', deviceId}，随后透明转发 JSON 对象到宿主
 */
export function createRelayServer({
  hostKey = hubEnv('AGENTHUB_RELAY_HOST_KEY') || '',
  publicDir = process.env.RELAY_PUBLIC_DIR || (existsSync(join(dirname(fileURLToPath(import.meta.url)), 'public')) ? join(dirname(fileURLToPath(import.meta.url)), 'public') : resolve(dirname(fileURLToPath(import.meta.url)), '..', 'desktop', 'generated', 'mobile-app')),
  idleMs = 180_000,
  maxMessageBytes = 8 * 1024 * 1024,
  cloudSync = null,
  log = (...args) => console.log('[agenthub-relay]', ...args),
} = {}) {
  // 云端会话库：默认开启（可通过 cloudSync:false 或 COMPERE_CLOUD_SYNC=0 关闭），数据独立于中继进程内存
  const cloudEnabled = cloudSync !== false && hubEnv('AGENTHUB_CLOUD_SYNC') !== '0';
  const cloudCfg = (cloudSync && typeof cloudSync === 'object') ? cloudSync : {};
  let cloudStore = null;
  let cloudHandler = null;
  let cloudPruneTimer = null;
  if (cloudEnabled) {
    const cloudDir = cloudCfg.dir || hubEnv('AGENTHUB_CLOUD_DIR') || join(homedir(), '.agenthub-cloud');
    cloudStore = createCloudServerStore({ filePath: join(cloudDir, 'cloud-sync.sqlite'), blobDir: join(cloudDir, 'blobs') });
    // 支持通过环境变量 JSON 预置账号令牌（写入时仅落 SHA-256 哈希）
    try {
      const rawTokens = hubEnv('AGENTHUB_CLOUD_TOKENS') || cloudCfg.bootstrapTokens || '';
      if (rawTokens) {
        const parsed = typeof rawTokens === 'string' ? JSON.parse(rawTokens) : rawTokens;
        if (Array.isArray(parsed)) {
          for (const item of parsed) cloudStore.issueToken({ token: item.token, accountId: item.accountId, label: item.label || '' });
        } else if (parsed && typeof parsed === 'object') {
          for (const [token, accountId] of Object.entries(parsed)) cloudStore.issueToken({ token, accountId: String(accountId) });
        }
      }
    } catch (err) { log('COMPERE_CLOUD_TOKENS 解析失败（忽略预置）', err?.message); }
    try {
      const adminUser = hubEnv('AGENTHUB_CLOUD_ADMIN_USERNAME');
      const adminPass = hubEnv('AGENTHUB_CLOUD_ADMIN_PASSWORD');
      if (adminUser && adminPass) {
        cloudStore.ensureAdminAccount({ accountId: hubEnv('AGENTHUB_CLOUD_ADMIN_ACCOUNT_ID') || '', username: adminUser, password: adminPass });
        log('云端管理员账号已就绪：' + adminUser);
      }
    } catch (err) { log('云端预置管理员失败', err?.message); }
    cloudHandler = createCloudHttpHandler({ store: cloudStore, log });
    try { cloudStore.pruneChanges(); cloudStore.pruneSendTasks?.(); } catch {}
    cloudPruneTimer = setInterval(() => { try { cloudStore.pruneChanges(); cloudStore.pruneSendTasks?.(); } catch {} }, 6 * 3600 * 1000);
    cloudPruneTimer.unref?.();
  }
  const onlineHosts = new Map(); // deviceId -> { socket, peer, authed, clients:Map<connId, client> , lastSeenAt }
  const clientsById = new Map(); // connId -> { connId, deviceId, hostRecord, peer, closed }

  function closeClient(client, code = 1000, reason = '') {
    if (client.closed) return;
    client.closed = true;
    clientsById.delete(client.connId);
    client.hostRecord?.clients.delete(client.connId);
    try { client.peer.close(code, reason); } catch {}
  }

  function handleHostTunnel(peer) {
    let authed = false;
    let hostRecord = null;
    const authTimer = setTimeout(() => {
      if (!authed) peer.close(4001, 'host auth timeout');
    }, 10_000);
    authTimer.unref?.();

    peer.on('message', raw => {
      let msg;
      try { msg = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { return; }
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'ping') { peer.send({ type: 'pong', t: msg.t }); return; }
      if (!authed) {
        if (msg.type !== 'host-auth') return;
        const deviceId = String(msg.deviceId || '');
        const secret = String(msg.secret || '');
        if (!/^[a-f0-9-]{32,40}$/i.test(deviceId) || secret.length < 32) {
          peer.send({ type: 'host-auth-error', error: '设备身份格式无效' });
          peer.close(4403, 'invalid device credentials');
          return;
        }
        if (hostKey && !safeEqual(msg.key || '', hostKey)) {
          peer.send({ type: 'host-auth-error', error: '中继接入密钥错误' });
          peer.close(4403, 'bad relay key');
          log('拒绝未授权宿主接入 deviceId=' + deviceId);
          return;
        }
        clearTimeout(authTimer);
        const existing = onlineHosts.get(deviceId);
        if (existing && existing.peer !== peer) {
          existing.peer.close(4009, 'replaced by newer connection');
          for (const client of [...existing.clients.values()]) {
            try { client.peer.send({ type: 'host-offline', error: '桌面端连接已切换，正在重连' }); } catch {}
            closeClient(client, 1013, 'host replaced');
          }
        }
        authed = true;
        hostRecord = { peer, deviceId, authed: true, clients: new Map(), lastSeenAt: Date.now() };
        onlineHosts.set(deviceId, hostRecord);
        peer.send({ type: 'host-auth-ok', deviceId, serverTime: Date.now() });
        log('宿主上线 deviceId=' + deviceId.slice(0, 8) + ' 当前在线宿主=' + onlineHosts.size);
        return;
      }
      if (!hostRecord) return;
      hostRecord.lastSeenAt = Date.now();
      if (msg.type === 'tun-send' && typeof msg.connId === 'string') {
        const client = clientsById.get(msg.connId);
        if (client && !client.closed && client.hostRecord === hostRecord) {
          try { client.peer.send(msg.data); } catch {}
        }
      } else if (msg.type === 'tun-close' && typeof msg.connId === 'string') {
        const client = clientsById.get(msg.connId);
        if (client && client.hostRecord === hostRecord) closeClient(client, 1000, 'session closed');
      }
    });

    peer.on('close', () => {
      clearTimeout(authTimer);
      if (!hostRecord || onlineHosts.get(hostRecord.deviceId) !== hostRecord) return;
      onlineHosts.delete(hostRecord.deviceId);
      for (const client of [...hostRecord.clients.values()]) {
        try { client.peer.send({ type: 'host-offline', error: '桌面端已离线或网络断开' }); } catch {}
        closeClient(client, 1013, 'host offline');
      }
      log('宿主离线 deviceId=' + hostRecord.deviceId.slice(0, 8) + ' 剩余在线=' + onlineHosts.size);
    });
  }

  function handleMobilePeer(peer) {
    let client = null;
    const openTimer = setTimeout(() => {
      if (!client) peer.close(4001, 'connect-host timeout');
    }, 10_000);
    openTimer.unref?.();

    peer.on('message', raw => {
      let msg;
      try { msg = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { return; }
      if (!msg || typeof msg !== 'object') return;
      if (!client) {
        if (msg.type !== 'connect-host') return;
        const deviceId = String(msg.deviceId || '');
        const hostRecord = onlineHosts.get(deviceId);
        if (!hostRecord || !hostRecord.authed) {
          peer.send({ type: 'host-offline', error: '桌面端当前不在线，请先打开电脑上的 Compere 并确认中继已连接' });
          peer.close(4404, 'host offline');
          return;
        }
        clearTimeout(openTimer);
        const connId = randomUUID();
        client = { connId, deviceId, hostRecord, peer, closed: false };
        clientsById.set(connId, client);
        hostRecord.clients.set(connId, client);
        try { hostRecord.peer.send({ type: 'tun-open', connId }); } catch {
          closeClient(client, 1013, 'host unreachable');
        }
        return;
      }
      if (client.closed) return;
      // 透明转发给宿主会话处理器（包括 hello/pair/rpc/ping）
      try {
        if (client.hostRecord.peer.readyState === 1) {
          client.hostRecord.peer.send({ type: 'tun-msg', connId: client.connId, data: msg });
        } else {
          peer.send({ type: 'host-offline', error: '桌面端连接不可用' });
          closeClient(client, 1013, 'host not open');
        }
      } catch {
        closeClient(client, 1013, 'forward error');
      }
    });

    peer.on('close', () => {
      clearTimeout(openTimer);
      if (client && !client.closed) {
        const hostRec = client.hostRecord;
        client.closed = true;
        clientsById.delete(client.connId);
        hostRec.clients.delete(client.connId);
        try {
          if (hostRec.peer.readyState === 1) hostRec.peer.send({ type: 'tun-close', connId: client.connId });
        } catch {}
      }
    });
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      if (cloudHandler && (url.pathname === '/cloud' || url.pathname.startsWith('/cloud/'))) {
        await cloudHandler(req, res, url);
        return;
      }
      if (url.pathname === '/healthz') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify({ ok: true, service: 'agenthub-relay', onlineHosts: onlineHosts.size, activeClients: clientsById.size, cloudSync: Boolean(cloudStore) }));
        return;
      }
      const mapped = url.pathname === '/' ? '/index.html' : url.pathname;
      const entry = STATIC_FILES[mapped];
      if (entry && req.method === 'GET') {
        const body = readFileSync(join(publicDir, entry[0]));
        res.writeHead(200, {
          'content-type': entry[1],
          'cache-control': entry[0] === 'index.html' ? 'no-cache' : 'public, max-age=300',
          'x-content-type-options': 'nosniff',
          'content-security-policy': "default-src 'self'; img-src data: blob:; connect-src 'self' ws: wss:; script-src 'self'; style-src 'self'; object-src 'none'; frame-ancestors 'none'",
        });
        res.end(body);
        return;
      }
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
    } catch {
      res.writeHead(500);
      res.end('Internal Error');
    }
  });

  const peers = new Set();
  const detach = attachWsUpgrade(server, {
    path: p => p === '/ws/host' || p === '/ws/mobile',
    maxPayloadBytes: maxMessageBytes,
    onConnection(peer, req) {
      peers.add(peer);
      peer.on('close', () => peers.delete(peer));
      const pathname = new URL(req.url || '/', 'http://localhost').pathname;
      if (pathname === '/ws/host') handleHostTunnel(peer);
      else handleMobilePeer(peer);
    },
  });

  const sweepTimer = setInterval(() => {
    const now = Date.now();
    for (const rec of onlineHosts.values()) {
      if (now - rec.lastSeenAt > idleMs) rec.peer.terminate();
    }
  }, 30_000);
  sweepTimer.unref?.();

  return {
    server,
    onlineHosts,
    cloudStore,
    start({ port = Number(process.env.PORT || process.env.RELAY_PORT || 43830), bindHost = process.env.RELAY_BIND_HOST || '127.0.0.1' } = {}) {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, bindHost, () => {
          server.off('error', reject);
          resolve({ port: server.address().port });
        });
      });
    },
    async stop() {
      clearInterval(sweepTimer);
      detach();
      for (const peer of [...peers]) peer.terminate();
      peers.clear();
      // 先结束 SSE 长连接，再关 HTTP 服务；closeAllConnections 兜底销毁 keep-alive 套接字，
      // 否则 server.close 会一直等待 /cloud/v1/events 等长连接，导致停机/测试拆除挂起。
      try { cloudHandler?.events?.closeAll?.(); } catch {}
      await new Promise(resolve => {
        let done = false;
        const finish = () => { if (done) return; done = true; clearTimeout(forceTimer); resolve(); };
        const forceTimer = setTimeout(() => {
          try { server.closeAllConnections?.(); } catch {}
          finish();
        }, 1000);
        forceTimer.unref?.();
        server.close(finish);
      });
      if (cloudPruneTimer) clearInterval(cloudPruneTimer);
      try { cloudStore?.close(); } catch {}
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const relay = createRelayServer();
  relay.start().then(({ port }) => {
    console.log(`[agenthub-relay] listening on 127.0.0.1:${port} (or configured host/port)`);
  }).catch(err => {
    console.error('[agenthub-relay] 启动失败：', err);
    process.exit(1);
  });
  const shutdown = () => relay.stop().then(() => process.exit(0));
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
