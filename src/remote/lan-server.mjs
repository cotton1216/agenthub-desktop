import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { attachWsUpgrade } from '../net/ws-lite.mjs';

const STATIC_FILES = {
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'application/javascript; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json; charset=utf-8'],
};

export function listLanIpv4() {
  const out = [];
  for (const items of Object.values(networkInterfaces())) {
    for (const item of items || []) {
      if ((item.family === 'IPv4' || item.family === 4) && !item.internal && item.address) out.push(item.address);
    }
  }
  return out;
}

/**
 * WebSocket Origin 校验：浏览器直连要求 Origin 的 host 与请求 Host 一致（防跨站 WS 劫持）；
 * 原生壳 WebView 页面运行在本地 localhost（Capacitor Android 默认 https://localhost，iOS 为 capacitor://localhost），
 * 额外放行 localhost / capacitor 本地壳 Origin。所有连接仍须通过配对码或 mobileToken 鉴权。
 */
export function isAllowedLanWsOrigin(originHeader, requestHost) {
  const origin = String(originHeader || '');
  if (!origin || origin === 'null') return true;
  try {
    const u = new URL(origin);
    if (u.host === requestHost) return true;
    if (u.hostname === 'localhost' && (u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'capacitor:')) return true;
    return false;
  } catch {
    return false;
  }
}

/**
 * 桌面端局域网移动网关：监听局域网地址提供移动端网页 + WebSocket RPC。
 * 所有 WebSocket 会话必须先通过一次性配对码或 mobileToken 鉴权（由 hostBridge 统一处理）。
 */
export function createLanGateway({
  hostBridge,
  accessStore,
  staticDir,
  bindHost = '0.0.0.0',
  preferredPort = 43821,
  env = process.env,
}) {
  let server = null;
  let boundPort = 0;
  let running = false;
  const sockets = new Set();

  const htmlCache = { html: null, at: 0 };
  function readStatic(name) {
    const p = join(staticDir, name);
    // 缓存 5s，兼顾开发与磁盘开销
    const now = Date.now();
    if (htmlCache[name] && now - htmlCache.at < 5000) return htmlCache[name].body;
    const body = readFileSync(p);
    htmlCache[name] = { body };
    htmlCache.at = now;
    return body;
  }

  server = createServer((req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      if (url.pathname === '/healthz') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify({ ok: true, service: 'agenthub-mobile', deviceId: accessStore.deviceId }));
        return;
      }
      const mapped = url.pathname === '/' || url.pathname === '/m' || url.pathname === '/m/' ? '/index.html' : url.pathname;
      const entry = STATIC_FILES[mapped];
      if (entry && req.method === 'GET') {
        const body = readStatic(entry[0]);
        res.writeHead(200, {
          'content-type': entry[1],
          'cache-control': 'no-cache',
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

  const detachUpgrade = attachWsUpgrade(server, {
    path: '/ws',
    verifyUpgrade(req) {
      // 防跨站 WebSocket 劫持：浏览器要求 Origin host 与请求 Host 一致，仅额外放行原生壳本地 Origin
      if (!isAllowedLanWsOrigin(req.headers.origin, req.headers.host)) return 403;
      return true;
    },
    onConnection(peer) {
      sockets.add(peer);
      const session = hostBridge.createSession(
        obj => peer.send(obj),
        (code, reason) => peer.close(code, reason),
        { channel: 'lan' },
      );
      peer.on('message', raw => session.handleRaw(raw));
      peer.on('close', () => { sockets.delete(peer); session.detach(); });
    },
  });

  return {
    start() {
      if (running) return Promise.resolve(this.info());
      return new Promise((resolve, reject) => {
        const onError = err => {
          if (preferredPort > 0) {
            preferredPort = 0; // 默认端口被占用时自动分配空闲端口
            server.once('error', reject);
            server.listen(0, bindHost, onListening);
            return;
          }
          reject(err);
        };
        const onListening = () => {
          server.off('error', onError);
          server.on('error', () => {});
          running = true;
          boundPort = server.address().port;
          resolve(this.info());
        };
        server.once('error', onError);
        server.listen(preferredPort, bindHost, onListening);
      });
    },
    info() {
      return {
        running,
        port: boundPort,
        lanUrls: boundPort ? listLanIpv4().map(ip => `http://${ip}:${boundPort}/`) : [],
        localUrl: boundPort ? `http://127.0.0.1:${boundPort}/` : '',
      };
    },
    async stop() {
      running = false;
      for (const peer of [...sockets]) peer.terminate();
      sockets.clear();
      detachUpgrade();
      if (!server) return;
      await new Promise(resolve => server.close(() => resolve()));
    },
  };
}
