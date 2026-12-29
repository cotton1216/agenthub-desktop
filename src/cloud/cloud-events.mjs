/**
 * 云端账号维度的进程内 SSE 事件枢纽（relay 单进程部署，无需外部 pub/sub）。
 *
 * 桌面端与网页控制台通过 GET /cloud/v1/events（Bearer 鉴权）建立长连接，
 * 云端发生跨设备数据变更（另一台设备 push、网页发消息、raw/资产上传等）时，
 * 服务端向该账号的所有连接推送一帧 `event: sync`，客户端据此即时拉取，
 * 把跨机同步从 60s 轮询缩短到秒级；轮询保留作为断线/丢帧兜底。
 *
 * 安全：事件只携带类型、时间与计数，绝不包含消息正文、令牌或密钥；
 * 连接按 accountId 隔离，账号之间互不可见。
 */
export function createCloudEventHub({ heartbeatMs = 25_000 } = {}) {
  /** @type {Map<string, Set<import('node:http').ServerResponse>>} */
  const clients = new Map();

  function subscribe(accountId, res) {
    if (!accountId || !res) return () => {};
    let set = clients.get(accountId);
    if (!set) {
      set = new Set();
      clients.set(accountId, set);
    }
    set.add(res);

    const heartbeat = setInterval(() => {
      try { res.write(': ping\n\n'); } catch { /* 连接已关闭，close 事件会清理 */ }
    }, heartbeatMs);
    heartbeat.unref?.();

    const cleanup = () => {
      clearInterval(heartbeat);
      const current = clients.get(accountId);
      if (!current) return;
      current.delete(res);
      if (!current.size) clients.delete(accountId);
    };
    res.on('close', cleanup);
    res.on('error', cleanup);
    return cleanup;
  }

  function publish(accountId, event) {
    const set = clients.get(accountId);
    if (!set || !set.size) return 0;
    const payload = `event: sync\ndata: ${JSON.stringify(event || {})}\n\n`;
    let delivered = 0;
    for (const res of [...set]) {
      try {
        res.write(payload);
        delivered += 1;
      } catch {
        // 写失败的连接由 close/error 清理
      }
    }
    return delivered;
  }

  function count(accountId) {
    return clients.get(accountId)?.size || 0;
  }

  function totalConnections() {
    let n = 0;
    for (const set of clients.values()) n += set.size;
    return n;
  }

  /** 关闭全部 SSE 长连接（relay 优雅停机/测试拆除时调用，避免 server.close 被长连接挂住）。 */
  function closeAll() {
    for (const set of clients.values()) {
      for (const res of [...set]) {
        try { res.end(); } catch {}
        try { res.destroy(); } catch {}
      }
    }
    clients.clear();
  }

  return { subscribe, publish, count, totalConnections, closeAll };
}
