/**
 * 桌面端出站连接到中继服务（Relay）的长连接隧道客户端。
 * 使用 Node 22 原生 WebSocket 客户端，自动重连 + 应用层心跳保活。
 */
export function createRelayConnector({
  accessStore,
  hostBridge,
  relayUrl,
  relayKey = '',
  isEnabled = () => true,
  reconnectBaseMs = 1000,
  reconnectMaxMs = 20000,
  heartbeatMs = 20_000,
  idleTimeoutMs = 70_000,
  log = (...args) => console.warn('[relay-connector]', ...args),
}) {
  let ws = null;
  let stopped = false;
  let connected = false;
  let replaced = false; // 被另一实例以 4009 顶替：停止自动重连，等待用户手动接管
  let replacedAt = null;
  let lastCloseCode = 0;
  let state = 'idle'; // idle | connecting | connected | reconnecting | error | replaced
  let lastError = '';
  let lastConnectedAt = null;
  let retryMs = reconnectBaseMs;
  let reconnectTimer = null;
  let heartbeatTimer = null;
  let lastInboundAt = 0;
  let attempts = 0;

  const router = hostBridge.createTunnelRouter(obj => {
    if (ws && ws.readyState === WebSocket.OPEN) {
      try { ws.send(JSON.stringify(obj)); } catch {}
    }
  });

  function clearTimers() {
    if (reconnectTimer) clearTimeout(reconnectTimer);
    if (heartbeatTimer) clearTimeout(heartbeatTimer);
    reconnectTimer = null;
    heartbeatTimer = null;
  }

  function scheduleReconnect() {
    if (replaced) { state = 'replaced'; return; }
    if (stopped || !isEnabled()) { state = isEnabled() ? 'idle' : 'disabled'; return; }
    clearTimeout(reconnectTimer);
    state = 'reconnecting';
    const delay = Math.round(retryMs * (0.85 + Math.random() * 0.3));
    retryMs = Math.min(reconnectMaxMs, retryMs * 2);
    reconnectTimer = setTimeout(connect, delay);
    reconnectTimer.unref?.();
  }

  function connect() {
    if (replaced) { state = 'replaced'; return; }
    if (stopped || !isEnabled() || !relayUrl) { state = isEnabled() ? 'idle' : 'disabled'; return; }
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
    state = attempts > 0 ? 'reconnecting' : 'connecting';
    attempts++;
    lastInboundAt = Date.now();
    let socket;
    try {
      socket = new WebSocket(relayUrl);
    } catch (error) {
      lastError = error?.message || '中继地址无效';
      scheduleReconnect();
      return;
    }
    ws = socket;

    socket.addEventListener('open', () => {
      if (ws !== socket || stopped) return;
      lastInboundAt = Date.now();
      try {
        socket.send(JSON.stringify({
          type: 'host-auth',
          deviceId: accessStore.deviceId,
          secret: accessStore.deviceSecret,
          key: relayKey,
          name: 'AgentHub Desktop',
        }));
      } catch {}
      heartbeatTimer = setInterval(() => {
        if (ws !== socket || socket.readyState !== WebSocket.OPEN) return;
        if (Date.now() - lastInboundAt > idleTimeoutMs) {
          // 半开死链路上 socket.close() 的 close 事件可能迟迟不触发，不能只 close 干等：
          // 先清理定时器、状态与隧道并主动排定重连，旧 socket 后续回调因 ws !== socket 自动失效。
          clearTimers();
          connected = false;
          lastError = '中继心跳超时';
          if (ws === socket) ws = null;
          try { router.closeAll(); } catch {}
          try { socket.close(4000, '心跳超时'); } catch {}
          scheduleReconnect();
          return;
        }
        try { socket.send(JSON.stringify({ type: 'ping', t: Date.now() })); } catch {}
      }, heartbeatMs);
      heartbeatTimer.unref?.();
    });

    socket.addEventListener('message', event => {
      if (ws !== socket) return;
      lastInboundAt = Date.now();
      let msg;
      try { msg = typeof event.data === 'string' ? JSON.parse(event.data) : null; } catch { return; }
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'host-auth-ok') {
        connected = true;
        replaced = false;
        replacedAt = null;
        state = 'connected';
        lastError = '';
        lastConnectedAt = Date.now();
        retryMs = reconnectBaseMs;
        attempts = 0;
        return;
      }
      if (msg.type === 'host-auth-error') {
        lastError = msg.error || '中继鉴权失败';
        log(lastError);
        try { socket.close(4003, 'host auth failed'); } catch {}
        return;
      }
      if (msg.type === 'pong') return;
      if (msg.type === 'tun-open' || msg.type === 'tun-msg' || msg.type === 'tun-close') {
        router.handleTunnelMessage(msg);
      }
    });

    socket.addEventListener('error', () => {
      if (ws !== socket) return;
      lastError = '与中继连接异常';
    });

    socket.addEventListener('close', event => {
      if (ws !== socket) return;
      connected = false;
      ws = null;
      clearTimers();
      router.closeAll(); // 清理旧隧道上的虚拟手机会话
      lastCloseCode = Number(event?.code || 0);
      // 4009：中继「后来者赢」顶掉同 deviceId 旧宿主。若照样退避重连会与另一实例互相顶替，
      // 让手机反复收到 host-offline（借鉴 Alma PM-266）：进入 replaced 停止自动重连，交给用户手动接管。
      if (event.code === 4009) {
        replaced = true;
        replacedAt = Date.now();
        state = 'replaced';
        lastError = '已被另一桌面实例接管，已暂停自动重连（避免互相顶下线）';
        log(`中继连接被另一实例顶替 (4009)，停止自动重连${relayUrl ? '' : '（未配置中继地址）'}`);
        return;
      }
      if (event.code === 4403 || event.code === 4003) {
        lastError = lastError || '中继拒绝了桌面接入密钥';
        // 鉴权失败降低重试频率，避免死循环刷服务
        retryMs = Math.max(retryMs, 15000);
      }
      scheduleReconnect();
    });
  }

  return {
    start() {
      stopped = false;
      replaced = false;
      clearTimers();
      retryMs = reconnectBaseMs;
      attempts = 0;
      connect();
      return this.info();
    },
    takeOver() {
      // 用户显式点击「改用这台桌面接入」：清除 replaced 状态并立即重连抢回宿主位
      stopped = false;
      replaced = false;
      replacedAt = null;
      clearTimers();
      if (ws) { try { ws.close(1000, 'takeover restart'); } catch {} }
      ws = null;
      connected = false;
      router.closeAll();
      retryMs = reconnectBaseMs;
      attempts = 0;
      connect();
      return this.info();
    },
    restart({ url, key } = {}) {
      stopped = true;
      replaced = false;
      clearTimers();
      if (ws) { try { ws.close(1000, 'restart'); } catch {} }
      ws = null;
      connected = false;
      router.closeAll();
      // 允许闭包外部通过环境变量读取最新配置（通过重建对象处理）
      stopped = false;
      connect();
      return this.info();
    },
    stop() {
      stopped = true;
      clearTimers();
      if (ws) { try { ws.close(1000, 'shutdown'); } catch {} }
      ws = null;
      connected = false;
      state = 'idle';
      router.closeAll();
    },
    info() {
      return {
        url: relayUrl,
        running: !stopped && isEnabled(),
        connected: connected && Boolean(ws && ws.readyState === WebSocket.OPEN),
        state: ws && ws.readyState === WebSocket.CLOSING && connected ? 'reconnecting' : state,
        replaced,
        replacedAt,
        lastCloseCode,
        lastError,
        lastConnectedAt,
        activeTunnels: router.activeCount(),
      };
    },
  };
}
