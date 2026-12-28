/**
 * Agent 会话本地表的后台持续更新调度器。
 * 只负责定时触发增量元数据同步（不导出会话历史），单飞防重入，退出时可停止。
 */
export function createAgentSessionSyncer({
  runSync,
  shouldRun,
  getIntervalMs,
  onError,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  const DEFAULT_DELAY = 60_000;
  let timer = null;
  let stopped = true;
  let running = false;

  function currentDelay() {
    try {
      const ms = Number(getIntervalMs?.());
      return Number.isFinite(ms) && ms > 0 ? ms : DEFAULT_DELAY;
    } catch {
      return DEFAULT_DELAY;
    }
  }

  function schedule(delayMs) {
    if (stopped) return;
    if (timer) clearTimer(timer);
    const baseMs = delayMs === undefined ? currentDelay() : delayMs;
    timer = setTimer(() => { timer = null; void tick(); }, Math.max(1000, Number(baseMs) || DEFAULT_DELAY));
    timer?.unref?.();
  }

  async function tick() {
    if (stopped || running) return;
    const ms = Number(getIntervalMs?.()) || 0;
    if (ms > 0 && shouldRun?.()) {
      running = true;
      try {
        await runSync();
      } catch (error) {
        try { onError?.(error); } catch {}
      } finally {
        running = false;
      }
    }
    schedule();
  }

  return {
    start() {
      if (!stopped) return;
      stopped = false;
      schedule();
    },
    restart() {
      if (stopped) return;
      schedule();
    },
    stop() {
      stopped = true;
      if (timer) { clearTimer(timer); timer = null; }
    },
    // 测试与诊断用：立即执行一次检查
    tickNow: () => tick(),
    isRunning: () => running,
  };
}
