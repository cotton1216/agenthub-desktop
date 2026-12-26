/**
 * 移动端浏览器 WebSocket 传输层：
 * - 支持直连（LAN 网关）与中继（Relay /ws/mobile）两种通道，协议对上层完全一致
 * - RPC 请求按 id 匹配响应；推送事件携带 seq 与 epoch，重连自动带 afterSeq 补拉
 * - 心跳保活 + 断线指数退避重连
 */
export function httpToWsBase(httpUrl) {
  try {
    const u = new URL(httpUrl);
    u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
    u.pathname = '/ws';
    u.search = '';
    u.hash = '';
    return u.toString();
  } catch {
    return '';
  }
}

export const DEFAULT_PUBLIC_RELAY_WS = 'wss://ah-relay.kfxh.work/ws/mobile';

export function isNativeShell() {
  return Boolean(globalThis.Capacitor?.isNativePlatform?.()) || globalThis.__AGENTHUB_NATIVE_SHELL__ === true;
}

export function defaultRelayWsFromLocation(loc = globalThis.location) {
  // Capacitor 原生壳的 location 是 https://localhost（iOS 为 capacitor://localhost），不能据此推导中继域名
  if (isNativeShell() && (!loc?.host || loc.hostname === 'localhost' || loc.hostname === '127.0.0.1')) {
    return DEFAULT_PUBLIC_RELAY_WS;
  }
  const proto = loc.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${loc.host}/ws/mobile`;
}

export function wsBaseFromRelayHost(relayHostWsUrl) {
  try {
    const u = new URL(relayHostWsUrl);
    u.pathname = u.pathname.replace(/\/ws\/host\/?$/, '/ws/mobile');
    return u.toString();
  } catch {
    return '';
  }
}

export class MobileTransport {
  constructor({ onEvent, onState, onResync }) {
    this.ws = null;
    this.cfg = null; // { channel: 'lan'|'relay', wsUrl, deviceId }
    this.pending = new Map();
    this.rpcSeq = 1;
    this.authenticated = false;
    this.token = '';
    this.deviceId = '';
    this.lastSeq = null;
    this.epoch = null;
    this.manualClose = false;
    this.reconnectTimer = null;
    this.heartbeatTimer = null;
    this.retryMs = 1000;
    this.lastPongAt = 0;
    this.onEvent = onEvent || (() => {});
    this.onState = onState || (() => {});
    this.onResync = onResync || (() => {});
  }

  configure(cfg, { token = '', deviceId = '', lastSeq = null } = {}) {
    this.cfg = cfg;
    this.token = token;
    this.deviceId = deviceId || cfg.deviceId || '';
    this.lastSeq = Number.isInteger(lastSeq) ? lastSeq : null;
  }

  get connected() {
    return Boolean(this.ws && this.ws.readyState === WebSocket.OPEN && this.authenticated);
  }

  connect({ token, pairCode } = {}) {
    this.manualClose = false;
    if (token !== undefined) this.token = token;
    clearTimeout(this.reconnectTimer);
    clearInterval(this.heartbeatTimer);
    this.closeSocket();
    this.onState({ state: 'connecting', channel: this.cfg?.channel || '' });

    const wsUrl = this.cfg?.wsUrl;
    if (!wsUrl) {
      this.onState({ state: 'offline', error: '缺少连接地址' });
      return Promise.reject(new Error('缺少连接地址'));
    }
    const ws = new WebSocket(wsUrl);
    this.ws = ws;
    this.authenticated = false;

    const ready = new Promise((resolve, reject) => {
      this._readyResolve = resolve;
      this._readyReject = reject;
    });
    const openTimer = setTimeout(() => {
      if (!this.authenticated) {
        try { ws.close(4000, 'connect timeout'); } catch {}
        reject(new Error('连接桌面端超时'));
      }
    }, 8000);

    ws.addEventListener('open', () => {
      if (this.ws !== ws) return;
      this.lastPongAt = Date.now();
      try {
        if (this.cfg.channel === 'relay') {
          ws.send(JSON.stringify({ type: 'connect-host', deviceId: this.deviceId || this.cfg.deviceId || '' }));
        }
        if (pairCode) {
          ws.send(JSON.stringify({ type: 'pair', code: pairCode, name: mobileDeviceLabel() }));
        } else {
          ws.send(JSON.stringify({ type: 'hello', token: this.token, afterSeq: this.lastSeq ?? undefined }));
        }
      } catch {}
      this.heartbeatTimer = setInterval(() => {
        if (this.ws !== ws || ws.readyState !== WebSocket.OPEN) return;
        if (Date.now() - this.lastPongAt > 60_000) {
          try { ws.close(4000, 'heartbeat timeout'); } catch {}
          return;
        }
        try { ws.send(JSON.stringify({ type: 'ping', t: Date.now() })); } catch {}
      }, 20_000);
    });

    ws.addEventListener('message', event => {
      if (this.ws !== ws) return;
      this.lastPongAt = Date.now();
      let msg;
      try { msg = typeof event.data === 'string' ? JSON.parse(event.data) : null; } catch { return; }
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'paired') {
        clearTimeout(openTimer);
        this.authenticated = true;
        this.token = msg.token;
        this.retryMs = 1000;
        this.onState({ state: 'paired', token: msg.token, deviceId: msg.deviceId, mobileDeviceId: msg.mobileDeviceId, deviceName: msg.name, channel: this.cfg.channel });
        this.onState({ state: 'online', channel: this.cfg.channel, deviceName: msg.name });
        this._readyResolve?.(msg);
        return;
      }
      if (msg.type === 'hello-ok') {
        clearTimeout(openTimer);
        this.authenticated = true;
        this.retryMs = 1000;
        this.onState({ state: 'online', channel: this.cfg.channel, deviceName: msg.deviceName || '' });
        this._readyResolve?.(msg);
        return;
      }
      if (msg.type === 'auth-error') {
        clearTimeout(openTimer);
        this.onState({ state: 'auth-error', error: msg.error || '认证失败' });
        this._readyReject?.(new Error(msg.error || '认证失败'));
        this._readyResolve = null;
        try { ws.close(4003, 'auth error'); } catch {}
        return;
      }
      if (msg.type === 'host-offline') {
        clearTimeout(openTimer);
        const err = new Error(msg.error || '桌面端不在线');
        this.onState({ state: 'host-offline', error: err.message });
        this._readyReject?.(err);
        this._readyResolve = null;
        return;
      }
      if (msg.type === 'pong') return;
      if (msg.type === 'resync') {
        this.onResync(msg.reason || 'resync');
        return;
      }
      if (msg.type === 'event') {
        if (this.epoch && msg.epoch && this.epoch !== msg.epoch) {
          this.epoch = msg.epoch;
          this.lastSeq = msg.seq;
          this.onResync('epoch-changed');
          return;
        }
        this.epoch = msg.epoch || this.epoch;
        if (Number.isInteger(msg.seq)) this.lastSeq = msg.seq;
        this.onEvent(msg.event || {}, msg.seq);
        return;
      }
      if (msg.type === 'rpc-res') {
        const item = this.pending.get(msg.id);
        if (!item) return;
        this.pending.delete(msg.id);
        clearTimeout(item.timer);
        if (msg.error) item.reject(Object.assign(new Error(msg.error), { status: msg.status }));
        else item.resolve(msg.data);
      }
    });

    ws.addEventListener('close', () => {
      clearTimeout(openTimer);
      if (this.ws !== ws) return;
      this.authenticated = false;
      clearInterval(this.heartbeatTimer);
      for (const [, item] of this.pending) {
        clearTimeout(item.timer);
        item.reject(new Error('连接已断开，正在自动重连…'));
      }
      this.pending.clear();
      if (this.manualClose) return;
      this._readyReject?.(new Error('连接已断开'));
      this.scheduleReconnect();
    });

    ws.addEventListener('error', () => {
      // 详细错误以 close 事件为准
    });

    return ready;
  }

  scheduleReconnect() {
    if (this.manualClose) return;
    this.onState({ state: 'reconnecting', retryMs: this.retryMs });
    clearTimeout(this.reconnectTimer);
    const delay = this.retryMs;
    this.retryMs = Math.min(15000, Math.round(this.retryMs * 1.7));
    this.reconnectTimer = setTimeout(() => {
      if (this.manualClose) return;
      this.connect({ token: this.token }).catch(() => {});
    }, delay);
  }

  closeSocket() {
    if (this.ws) {
      const old = this.ws;
      this.ws = null;
      try { old.close(1000, 'switch'); } catch {}
    }
  }

  disconnect() {
    this.manualClose = true;
    clearTimeout(this.reconnectTimer);
    clearInterval(this.heartbeatTimer);
    for (const [, item] of this.pending) {
      clearTimeout(item.timer);
      item.reject(new Error('已断开连接'));
    }
    this.pending.clear();
    this.closeSocket();
  }

  call(method, params = {}) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.authenticated) {
      return Promise.reject(new Error('尚未连接到桌面端'));
    }
    const id = this.rpcSeq++;
    const isSend = method === 'mwAgentSessionSend';
    const timeoutMs = isSend ? 15 * 60_000 : method === 'mwAgentSessionsSync' || method === 'mwAgentSessionOpen' ? 120_000 : 25_000;
    const promise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(isSend ? '发送响应超时，正在后台核对结果…' : '请求响应超时'));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
    });
    try {
      this.ws.send(JSON.stringify({ type: 'rpc', id, method, params }));
    } catch (err) {
      const item = this.pending.get(id);
      this.pending.delete(id);
      clearTimeout(item?.timer);
      throw err;
    }
    return promise;
  }
}

function mobileDeviceLabel() {
  const ua = navigator.userAgent || '';
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/Android/i.test(ua)) return 'Android 手机';
  return '移动浏览器';
}
