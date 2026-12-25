import { existsSync, watch as fsWatch } from 'node:fs';
import { basename, join } from 'node:path';

/**
 * Codex rollout 本地文件实时监听器。
 * 监听 sessions 目录（含子目录）中的 .jsonl 变更，防抖后只增量同步变化的文件路径。
 */
export function createCodexSessionWatcher({
  syncPaths,
  fallbackSync,
  isEnabled = () => true,
  watchImpl = fsWatch,
  debounceMs = 350,
  onSynced = () => {},
  onError = () => {},
}) {
  let watcher = null;
  let currentDir = '';
  let pending = new Map();
  let timer = null;
  let flushing = false;
  let queuedAgain = false;
  let stopped = true;

  function clearPendingTimer() {
    if (timer) { clearTimeout(timer); timer = null; }
  }

  async function flush() {
    if (flushing) { queuedAgain = true; return; }
    const batch = [...pending.keys()];
    pending.clear();
    if (!batch.length) return;
    if (!isEnabled()) return;
    flushing = true;
    try {
      const result = await syncPaths(batch);
      if ((result?.synced || result?.renamed || result?.pinUpdated) && !stopped) {
        onSynced({ synced: result.synced || 0, syncedIds: result.syncedIds || [] });
      }
    } catch (error) {
      try { onError(error); } catch {}
    } finally {
      flushing = false;
      if (queuedAgain || pending.size) {
        queuedAgain = false;
        if (!timer && !stopped) timer = setTimeout(runTimer, debounceMs);
      }
    }
  }

  function runTimer() {
    timer = null;
    void flush();
  }

  function schedule() {
    if (stopped) return;
    clearPendingTimer();
    timer = setTimeout(runTimer, debounceMs);
  }

  function onWatchEvent(eventType, filename) {
    if (stopped || !isEnabled()) return;
    const rel = filename == null ? '' : String(filename);
    if (!rel || rel.startsWith('.')) return;
    if (!rel.endsWith('.jsonl')) return;
    const name = basename(rel);
    if (name.startsWith('.')) return;
    pending.set(join(currentDir, rel), true);
    schedule();
  }

  function stop() {
    stopped = true;
    clearPendingTimer();
    pending.clear();
    if (watcher) {
      try { watcher.close(); } catch {}
      watcher = null;
    }
  }

  function start(dir) {
    stop();
    if (!dir || !existsSync(dir)) return false;
    currentDir = dir;
    stopped = false;
    try {
      const w = watchImpl(dir, { recursive: true }, onWatchEvent);
      if (w && typeof w.on === 'function') {
        w.on('error', error => {
          try { onError(error); } catch {}
          stop();
        });
      }
      watcher = w;
      return true;
    } catch (error) {
      stopped = true;
      watcher = null;
      try { onError(error); } catch {}
      return false;
    }
  }

  return {
    start,
    stop,
    status: () => ({ active: Boolean(watcher) && !stopped, directory: currentDir, pending: pending.size }),
  };
}
