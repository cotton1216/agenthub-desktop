import { randomUUID } from 'node:crypto';

/**
 * 与传输无关的移动端会话桥接器：
 * - 局域网直连（每个 WsPeer 一个 session）和公网中继（每个 connId 虚拟 peer 一个 session）共用同一套逻辑
 * - 手机端所有业务操作统一通过 invokeMobileRpc 走白名单
 * - 事件带单调递增 seq + 本次进程 epoch；重连带 lastSeq 补拉，跨进程或缺口过大返回 resync 让客户端全量刷新
 */
export function createRemoteHostBridge({
  accessStore,
  invokeRpc,
  eventBufferSize = 500,
  authTimeoutMs = 12_000,
  now = () => Date.now(),
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  const epoch = randomUUID();
  let nextSeq = 1;
  const eventBuffer = [];
  const sessions = new Set();

  function pushEventTo(session, entry) {
    session.send({ type: 'event', seq: entry.seq, epoch, event: entry.event });
  }

  function replaySince(session, afterSeq) {
    if (!session.authenticated) return;
    const oldest = eventBuffer.length ? eventBuffer[0].seq : nextSeq;
    if (afterSeq < oldest - 1 || afterSeq > nextSeq) {
      session.send({ type: 'resync', reason: 'cursor-out-of-range' });
      return;
    }
    for (const entry of eventBuffer) {
      if (entry.seq > afterSeq) pushEventTo(session, entry);
    }
  }

  function createSession(sendFn, closeFn, meta = {}) {
    let closed = false;
    const session = {
      id: meta.connId || randomUUID(),
      channel: meta.channel || 'lan',
      authenticated: false,
      mobileDeviceId: null,
      mobileDeviceName: null,
      lastActivityAt: now(),
      send(obj) {
        if (closed) return;
        try { sendFn(obj); } catch { closeSession(); }
      },
      close(code = 1000, reason = '') {
        if (closed) return;
        closeSession(code, reason);
      },
      detach() {
        if (closed) return;
        closed = true;
        clearTimer(authTimer);
        sessions.delete(session);
      },
      handleRaw(raw) {
        if (closed) return;
        session.lastActivityAt = now();
        let msg = raw;
        if (typeof raw === 'string') {
          try { msg = JSON.parse(raw); } catch { return session.send({ type: 'error', error: '消息不是合法 JSON' }); }
        }
        if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;
        handleMessage(session, msg);
      },
    };

    const authTimer = setTimer(() => {
      if (!session.authenticated) closeSession(4001, '认证超时');
    }, authTimeoutMs);
    authTimer.unref?.();

    function closeSession(code = 1000, reason = '') {
      if (closed) return;
      closed = true;
      clearTimer(authTimer);
      sessions.delete(session);
      try { closeFn(code, reason); } catch {}
    }

    sessions.add(session);
    return session;
  }

  function handleMessage(session, msg) {
    if (msg.type === 'ping') {
      session.send({ type: 'pong', t: msg.t, serverTime: now() });
      return;
    }
    if (msg.type === 'pair') {
      try {
        const { device, token } = accessStore.pairWithCode(msg.code, msg.name || '手机浏览器');
        session.authenticated = true;
        session.mobileDeviceId = device.id;
        session.mobileDeviceName = device.name;
        session.send({ type: 'paired', token, mobileDeviceId: device.id, deviceId: accessStore.deviceId, name: device.name, serverTime: now() });
      } catch (error) {
        session.send({ type: 'auth-error', error: error?.message || '配对失败' });
      }
      return;
    }
    if (msg.type === 'hello') {
      if (session.authenticated) {
        session.send({ type: 'hello-ok', deviceId: accessStore.deviceId, serverTime: now() });
        return;
      }
      const device = accessStore.authenticate(msg.token);
      if (!device) {
        session.send({ type: 'auth-error', error: '手机令牌无效或已被吊销，请重新扫码配对' });
        session.close(4003, '认证失败');
        return;
      }
      session.authenticated = true;
      session.mobileDeviceId = device.id;
      session.mobileDeviceName = device.name;
      session.send({
        type: 'hello-ok',
        deviceId: accessStore.deviceId,
        mobileDeviceId: device.id,
        deviceName: device.name,
        serverTime: now(),
      });
      if (Number.isInteger(msg.afterSeq)) replaySince(session, msg.afterSeq);
      return;
    }
    if (msg.type === 'resume') {
      if (session.authenticated && Number.isInteger(msg.afterSeq)) replaySince(session, msg.afterSeq);
      return;
    }
    if (msg.type === 'rpc') {
      if (!session.authenticated) {
        session.send({ type: 'rpc-res', id: msg.id, error: '未认证，请先完成配对或登录', status: 401 });
        return;
      }
      const reqId = msg.id;
      Promise.resolve()
        .then(() => invokeRpc(msg.method, msg.params || {}, { mobileDeviceId: session.mobileDeviceId, sessionId: session.id }))
        .then(data => session.send({ type: 'rpc-res', id: reqId, data }))
        .catch(error => {
          const status = Number(error?.status) || 500;
          session.send({ type: 'rpc-res', id: reqId, error: error?.message || '本机操作失败', status, ...(error?.code ? { code: error.code } : {}) });
        });
      return;
    }
    // 未知类型忽略，避免无意义报错刷屏
  }

  function broadcast(reason = 'update', extra = {}) {
    const entry = { seq: nextSeq++, event: { reason, ...extra, at: now() } };
    eventBuffer.push(entry);
    while (eventBuffer.length > eventBufferSize) eventBuffer.shift();
    for (const session of sessions) {
      if (session.authenticated) pushEventTo(session, entry);
    }
    return entry.seq;
  }

  function kickDevice(mobileDeviceId, reason = '该设备已被吊销') {
    let count = 0;
    for (const session of [...sessions]) {
      if (session.mobileDeviceId === mobileDeviceId) {
        session.send({ type: 'auth-error', error: reason });
        session.close(4003, reason);
        count++;
      }
    }
    return count;
  }

  /**
   * 供中继出站隧道使用的多路复用器：relay 将多个手机 WS 连接映射为 connId。
   * tunnelSend(obj) 将对象通过宿主到中继的长连接发回中继。
   */
  function createTunnelRouter(tunnelSend) {
    const tunnels = new Map(); // connId -> { session }
    return {
      activeCount: () => tunnels.size,
      handleTunnelMessage(msg) {
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'tun-open' && typeof msg.connId === 'string') {
          if (tunnels.has(msg.connId)) return;
          const connId = msg.connId;
          const session = createSession(
            obj => tunnelSend({ type: 'tun-send', connId, data: obj }),
            () => {
              tunnels.delete(connId);
              tunnelSend({ type: 'tun-close', connId });
            },
            { connId, channel: 'relay' },
          );
          tunnels.set(connId, { session });
          return;
        }
        if (msg.type === 'tun-msg' && typeof msg.connId === 'string') {
          const rec = tunnels.get(msg.connId);
          if (!rec) {
            tunnelSend({ type: 'tun-close', connId: msg.connId });
            return;
          }
          rec.session.handleRaw(msg.data);
          return;
        }
        if (msg.type === 'tun-close' && typeof msg.connId === 'string') {
          const rec = tunnels.get(msg.connId);
          if (rec) {
            tunnels.delete(msg.connId);
            rec.session.detach();
          }
        }
      },
      closeAll() {
        for (const [, rec] of tunnels) rec.session.detach();
        tunnels.clear();
      },
    };
  }

  return {
    epoch,
    createSession,
    broadcast,
    kickDevice,
    createTunnelRouter,
    activeSessionCount: () => sessions.size,
    closeAll() {
      for (const session of [...sessions]) session.close(1001, '服务关闭');
    },
  };
}
