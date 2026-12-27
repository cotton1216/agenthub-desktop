/**
 * 详情页按会话粒度的后台源数据刷新节流器（非阻塞）：
 * - 同一 sessionId 同时最多一个在途刷新，避免并发打爆豆包 CLI / 本地文件解析；
 * - 完成后至少间隔 minIntervalMs 才再次触发，空闲期间重复轮询只做轻量库读取；
 * - kick 立即返回当前是否处于刷新中（refreshing），由调用方通过后续轮询拿到落库新数据。
 */
export function createSessionRefreshThrottler({ runRefresh, minIntervalMs = 4000, now = () => Date.now() } = {}) {
  const state = new Map();

  function prune(t) {
    if (state.size < 500) return;
    for (const [k, v] of state) {
      if (!v.running && t - v.at > 10 * 60_000) state.delete(k);
    }
  }

  function kick(sessionId, payload = {}) {
    if (!sessionId || typeof runRefresh !== 'function') return false;
    const id = String(sessionId);
    const t = now();
    const cur = state.get(id);
    if (cur?.running) return true;
    if (cur && t - cur.at < minIntervalMs) return false;

    prune(t);
    const entry = { at: t, running: true, task: null };
    entry.task = Promise.resolve()
      .then(() => runRefresh(id, payload))
      .catch(() => {})
      .finally(() => {
        if (state.get(id) === entry) {
          entry.running = false;
          entry.at = now();
        }
      });
    state.set(id, entry);
    return true;
  }

  return { kick, _size: () => state.size };
}
