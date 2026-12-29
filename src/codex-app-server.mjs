import { spawn } from 'node:child_process';
import { Fault } from './store.mjs';

const MAX_STDOUT_BUFFER = 8 * 1024 * 1024;
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 20_000;

const stripAnsi = text => String(text || '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/[\r\n]+/g, ' ').trim();

export function rpcErrorMessage(error, fallback = 'Codex app-server 调用失败') {
  const raw = error?.message ?? error?.error?.message ?? String(error ?? '');
  try {
    const parsed = JSON.parse(raw);
    if (parsed?.message) return String(parsed.message);
  } catch {}
  return raw || fallback;
}

/**
 * 单个 codex app-server 子进程的 JSON-RPC（stdio 换行分隔）客户端。
 * 实例生命周期与进程一致；close() 后需重新创建实例。
 */
export function createCodexAppServerClient({
  bin,
  env = process.env,
  cwd,
  args = ['app-server', '-c', 'thread_unload_delay_secs=0'],
  handshakeTimeoutMs = DEFAULT_HANDSHAKE_TIMEOUT_MS,
  spawnImpl = spawn,
}) {
  let child = null;
  let readyPromise = null;
  let closed = false;
  let nextId = 1;
  let stdoutBuffer = '';
  let stderrTail = '';
  const pending = new Map();
  const listeners = new Set();

  const emitLocal = msg => {
    for (const listener of listeners) {
      try { listener(msg); } catch {}
    }
  };

  const killProcess = target => {
    if (!target?.pid) return;
    const grouped = process.platform !== 'win32';
    const send = sig => { try { if (grouped) process.kill(-target.pid, sig); else target.kill(sig); } catch {} };
    send('SIGTERM');
    const timer = setTimeout(() => send('SIGKILL'), 1500);
    timer.unref?.();
  };

  const rejectAllPending = error => {
    for (const item of pending.values()) {
      item.cleanup?.();
      item.reject(error);
    }
    pending.clear();
  };

  const writeMessage = payload => {
    if (!child || child.stdin.destroyed || !child.stdin.writable) {
      throw new Fault(502, 'Codex app-server 连接已断开');
    }
    try {
      child.stdin.write(JSON.stringify(payload) + '\n');
    } catch (error) {
      throw new Fault(502, 'Codex app-server 写入失败：' + (error.message || '连接已关闭'));
    }
  };

  const rawRequest = (method, params, timeoutMs, signal) => new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Fault(499, String(signal.reason || 'Codex app-server 请求已取消')));
      return;
    }

    let id;
    let timer = null;
    let onAbort = null;
    const entry = {
      resolve,
      reject,
      timer,
      cleanup: () => {
        if (timer) clearTimeout(timer);
        if (onAbort && signal) signal.removeEventListener('abort', onAbort);
      },
    };

    try {
      id = nextId++;
      writeMessage({ jsonrpc: '2.0', id, method, params });
    } catch (error) {
      reject(error);
      return;
    }

    timer = setTimeout(() => {
      if (!pending.has(id)) return;
      pending.delete(id);
      entry.cleanup();
      reject(new Fault(502, 'Codex app-server 请求超时（' + method + '）'));
    }, Math.max(1000, timeoutMs || DEFAULT_HANDSHAKE_TIMEOUT_MS));
    timer.unref?.();
    entry.timer = timer;

    onAbort = () => {
      if (!pending.has(id)) return;
      pending.delete(id);
      entry.cleanup();
      reject(new Fault(499, String(signal.reason || 'Codex app-server 请求已取消')));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    pending.set(id, entry);
  });

  const handleLine = line => {
    const text = line.trim();
    if (!text) return;
    let msg;
    try { msg = JSON.parse(text); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    if (msg.id !== undefined && (Object.hasOwn(msg, 'result') || Object.hasOwn(msg, 'error'))) {
      const entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);
      entry.cleanup?.();
      if (msg.error) {
        const err = new Fault(502, rpcErrorMessage(msg.error));
        err.code = msg.error.code;
        err.rpcError = msg.error;
        entry.reject(err);
      } else {
        entry.resolve(msg.result);
      }
      return;
    }
    if (msg.method) {
      // 服务端主动请求需要给出响应，避免对端一直等待；桥接采用 approvalPolicy=never，不弹人工审批。
      if (msg.id !== undefined) {
        try {
          writeMessage({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Compere bridge does not handle server request: ' + msg.method } });
        } catch {}
        return;
      }
      for (const listener of listeners) {
        try { listener(msg); } catch {}
      }
    }
  };

  const spawnChild = () => {
    const grouped = process.platform !== 'win32';
    const proc = spawnImpl(bin, args, {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: grouped,
      windowsHide: true,
    });
    child = proc;
    stdoutBuffer = '';
    stderrTail = '';
    proc.stdout.on('data', chunk => {
      if (child !== proc) return;
      stdoutBuffer += chunk.toString('utf8');
      if (stdoutBuffer.length > MAX_STDOUT_BUFFER) {
        const error = new Fault(502, 'Codex app-server 输出缓冲超限，已重启连接');
        rejectAllPending(error);
        killProcess(proc);
        return;
      }
      let index;
      while ((index = stdoutBuffer.indexOf('\n')) >= 0) {
        const line = stdoutBuffer.slice(0, index);
        stdoutBuffer = stdoutBuffer.slice(index + 1);
        handleLine(line);
      }
    });
    proc.stderr.on('data', chunk => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-2000);
    });
    proc.stdin.on('error', () => {});
    proc.on('error', error => {
      if (child !== proc) return;
      const message = error.code === 'ENOENT'
        ? '无法启动 Codex CLI，请检查安装路径和可执行权限'
        : 'Codex app-server 启动失败：' + (error.message || '未知错误');
      rejectAllPending(new Fault(400, message));
      readyPromise = null;
      child = null;
      emitLocal({ method: '__codexAppServerClosed', params: { message } });
    });
    proc.on('close', code => {
      if (child !== proc) return;
      child = null;
      readyPromise = null;
      const detail = stripAnsi(stderrTail).slice(-300);
      const message = 'Codex app-server 已退出（退出码 ' + code + '）' + (detail ? '：' + detail : '');
      rejectAllPending(new Fault(502, message));
      emitLocal({ method: '__codexAppServerClosed', params: { message } });
    });
  };

  async function ensureReady() {
    if (closed) throw new Fault(502, 'Codex app-server 客户端已关闭');
    if (readyPromise) return readyPromise;
    if (!child) spawnChild();
    readyPromise = (async () => {
      await rawRequest('initialize', {
        clientInfo: { name: 'compere-desktop', title: 'Compere', version: '1.0.0' },
      }, handshakeTimeoutMs);
      writeMessage({ jsonrpc: '2.0', method: 'initialized', params: {} });
      return true;
    })().catch(async error => {
      readyPromise = null;
      const failedChild = child;
      child = null;
      killProcess(failedChild);
      const tail = stripAnsi(stderrTail).slice(-200);
      throw new Fault(error.status || 502, (error.message || 'Codex app-server 初始化失败') + (!error.message && tail ? '：' + tail : ''));
    });
    return readyPromise;
  }

  async function call(method, params = {}, { timeoutMs = 60_000, signal = null } = {}) {
    await ensureReady();
    if (signal?.aborted) throw new Fault(499, String(signal.reason || 'Codex app-server 请求已取消'));
    if (!child) throw new Fault(502, 'Codex app-server 连接已断开');
    return rawRequest(method, params, timeoutMs, signal);
  }

  function onNotification(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  async function close() {
    if (closed) return;
    closed = true;
    const target = child;
    child = null;
    readyPromise = null;
    listeners.clear();
    rejectAllPending(new Fault(502, 'Codex app-server 客户端已关闭'));
    killProcess(target);
  }

  return { ensureReady, call, onNotification, close };
}
