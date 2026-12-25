import { createTurnStreamState, ingestTurnLine, streamStateSnapshot, liveProgressMarkdown } from './cli-stream-events.mjs';

/**
 * 跟踪一个正在执行的 CLI 回合：
 * - 按行解析 stdout 事件；
 * - 节流（默认 250ms）把实时 Markdown 快照与步骤 meta 写入本地会话表并触发 onUpdate；
 * - close() 先停止后续调度并等待所有挂起写入落库，避免最终回复被旧进度覆盖。
 */
export function createLiveTurnTracker({ adapter, onUpdate, intervalMs = 250 }) {
  const state = createTurnStreamState();
  const step = Math.max(60, Number(intervalMs) || 250);
  let dirty = false;
  let timer = null;
  let closed = false;
  let chain = Promise.resolve();

  function enqueueWrite(fn) {
    chain = chain.then(fn).catch(() => {});
    return chain;
  }

  function flush() {
    if (!dirty || closed) return;
    dirty = false;
    const body = liveProgressMarkdown(state);
    const meta = { ...streamStateSnapshot(state), status: 'running' };
    enqueueWrite(() => onUpdate({ body, meta, live: true }));
  }

  function onLine(line) {
    if (closed) return;
    ingestTurnLine(state, adapter, line);
    dirty = true;
    if (!timer) {
      timer = setTimeout(() => { timer = null; flush(); }, step);
      timer.unref?.();
    }
  }

  async function finish(finalBody, finalMeta) {
    closed = true;
    if (timer) { clearTimeout(timer); timer = null; }
    dirty = false;
    const snap = streamStateSnapshot(state);
    const mergedMeta = { ...snap, ...finalMeta };
    enqueueWrite(() => onUpdate({ body: finalBody, meta: mergedMeta, live: false }));
    await chain;
    return snap;
  }

  return { state, onLine, finish };
}
