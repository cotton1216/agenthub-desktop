import { existsSync, readdirSync, watch as fsWatch } from 'node:fs';
import { basename, join } from 'node:path';

/**
 * 如意会话文件实时监听器。
 *
 * 如意（dsh）把每个会话以 zstd 多帧压缩 JSONL 写到：
 *   <root>/{cwdDir}/{sessionDir}/session.v4.jsonl.zstd
 * 默认根目录为 ~/.xianxingtong/sessions 与 ~/.dsh/sessions（见 ruyiSessionDirs）。
 *
 * 与 Codex watcher 同一思路：递归监听根目录，防抖后只触发一次定向全量扫描
 * （scanRuyiSessions 内部有 mtime+size 缓存，未变化文件不会重复解压），
 * 把如意客户端里的新对话/追加消息从「最长 20s 热同步 + 15s 外部节流」缩短到秒级。
 *
 * 平台差异：macOS/Windows 原生支持 recursive；Linux 不支持时降级为手动递归监听
 * 目录树，并定时补扫新出现的会话目录。
 */

const RUYI_SESSION_FILE = 'session.v4.jsonl.zstd';
const MANUAL_RESCAN_MS = 4_000;
const MAX_WALK_DEPTH = 5;

function isRuyiSessionFile(filename) {
  const name = basename(String(filename || ''));
  if (!name || name.startsWith('.')) return false;
  return name === RUYI_SESSION_FILE || (name.endsWith('.zstd') && name.includes('session'));
}

export function createRuyiSessionWatcher({
  watchDirs = () => [],
  sync,
  isEnabled = () => true,
  watchImpl = fsWatch,
  readDirImpl = readdirSync,
  debounceMs = 600,
  rescanMs = MANUAL_RESCAN_MS,
  onSynced = () => {},
  onError = () => {},
}) {
  /** @type {Map<string, {close:()=>void, manual?:boolean}>} */
  const watchers = new Map();
  let roots = [];
  let pending = false;
  let timer = null;
  let rescanTimer = null;
  let flushing = false;
  let queuedAgain = false;
  let stopped = true;

  function clearPendingTimer() {
    if (timer) { clearTimeout(timer); timer = null; }
  }

  function schedule() {
    if (stopped) return;
    clearPendingTimer();
    timer = setTimeout(runTimer, debounceMs);
    timer?.unref?.();
  }

  function runTimer() {
    timer = null;
    void flush();
  }

  async function flush() {
    if (flushing) { queuedAgain = true; return; }
    if (!pending) return;
    if (!isEnabled()) { pending = false; return; }
    pending = false;
    flushing = true;
    try {
      const result = await sync?.();
      if (!stopped && result?.skipped !== 'disabled') {
        onSynced({ synced: true, ruyiCount: Number(result?.ruyiCount || 0) });
      }
    } catch (error) {
      try { onError(error); } catch {}
    } finally {
      flushing = false;
      if (queuedAgain) {
        queuedAgain = false;
        pending = true;
        if (!timer && !stopped) schedule();
      }
    }
  }

  function handleEvent(eventType, filename) {
    if (stopped || !isEnabled()) return;
    // 部分平台事件不带文件名：目录变更同样触发一次（扫描内部有 mtime+size 缓存，成本低）。
    if (filename != null && !isRuyiSessionFile(filename)) return;
    pending = true;
    schedule();
  }

  function closeAllWatchers() {
    for (const [key, w] of watchers) {
      try { w?.close?.(); } catch {}
      watchers.delete(key);
    }
  }

  function watchOneDir(dir, { manual = false } = {}) {
    if (watchers.has(dir)) return;
    let w;
    try {
      w = watchImpl(dir, manual ? {} : { recursive: true }, handleEvent);
    } catch (error) {
      // 平台不支持 recursive（旧版 Linux inotify）：降级手动递归。
      if (!manual) {
        watchTree(dir);
        return;
      }
      try { onError(error); } catch {}
      return;
    }
    if (!w || typeof w.on !== 'function') {
      if (!manual) watchTree(dir);
      return;
    }
    const entry = { close: () => w.close?.(), manual };
    watchers.set(dir, entry);
    w.on('error', error => {
      try { onError(error); } catch {}
      if (!manual) {
        // 递归监听整体失败：关闭后降级手动树。
        try { w.close?.(); } catch {}
        watchers.delete(dir);
        watchTree(dir);
      } else {
        stop();
      }
    });
  }

  function listSubDirs(dir, depth) {
    if (depth > MAX_WALK_DEPTH) return [];
    let entries = [];
    try { entries = readDirImpl(dir, { withFileTypes: true }); } catch { return []; }
    const dirs = [];
    for (const ent of entries) {
      if (!ent?.isDirectory?.() || ent.name.startsWith('.')) continue;
      const child = join(dir, ent.name);
      dirs.push(child);
      // 如意目录固定两层（cwdDir/sessionDir），但兼容更深的会话布局。
      dirs.push(...listSubDirs(child, depth + 1));
    }
    return dirs;
  }

  function watchTree(root) {
    if (!existsSync(root)) return;
    const allDirs = [root, ...listSubDirs(root, 0)];
    for (const dir of allDirs) watchOneDir(dir, { manual: true });
  }

  function startRescan() {
    if (rescanTimer) return;
    rescanTimer = setInterval(() => {
      if (stopped || !isEnabled()) return;
      for (const root of roots) {
        if (!existsSync(root)) continue;
        const allDirs = [root, ...listSubDirs(root, 0)];
        for (const dir of allDirs) {
          if (!watchers.has(dir)) watchOneDir(dir, { manual: true });
        }
      }
    }, rescanMs);
    rescanTimer.unref?.();
  }

  function start(dirs) {
    stop();
    const resolved = (Array.isArray(dirs) ? dirs : watchDirs?.() || [])
      .map(d => String(d || ''))
      .filter(Boolean);
    roots = resolved.filter(d => existsSync(d));
    stopped = false;
    for (const root of roots) watchOneDir(root);
    // 只要有一个根走了手动模式，就需要定时补扫新目录。
    if ([...watchers.values()].some(w => w.manual)) startRescan();
    return roots.length > 0;
  }

  function stop() {
    stopped = true;
    clearPendingTimer();
    if (rescanTimer) { clearInterval(rescanTimer); rescanTimer = null; }
    pending = false;
    queuedAgain = false;
    closeAllWatchers();
  }

  function status() {
    return {
      active: !stopped && watchers.size > 0,
      roots,
      watchedDirs: watchers.size,
      manual: [...watchers.values()].some(w => w.manual),
      pending,
    };
  }

  return { start, stop, status };
}
