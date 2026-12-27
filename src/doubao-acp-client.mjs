import { spawn } from 'node:child_process';
import { Fault } from './store.mjs';

const MAX_STDOUT_BUFFER = 8 * 1024 * 1024;
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 20_000;

const stripAnsi = text => String(text || '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/[\r\n]+/g, ' ').trim();

export function acpRpcErrorMessage(error, fallback = '豆包 ACP 调用失败') {
  const raw = error?.message ?? error?.error?.message ?? String(error ?? '');
  return raw || fallback;
}

/** 将 Hub 内部豆包权限配置（或已是 ACP 模式）映射为 ACP modeId。 */
export function doubaoAcpModeFor(permissionMode) {
  const raw = String(permissionMode || 'always_allow').trim();
  const byInternal = { ask_always: 'default', ask_risky: 'auto', always_allow: 'bypass_permissions' };
  if (byInternal[raw]) return byInternal[raw];
  if (['default', 'auto', 'plan', 'bypass_permissions'].includes(raw)) return raw;
  return 'bypass_permissions';
}

export function doubaoPermissionLevelFor(permissionMode) {
  const raw = String(permissionMode || 'always_allow').trim();
  const byAcp = { default: 'ask_always', auto: 'ask_risky', bypass_permissions: 'always_allow', plan: 'ask_always' };
  if (byAcp[raw]) return byAcp[raw];
  if (['ask_always', 'ask_risky', 'always_allow'].includes(raw)) return raw;
  return 'always_allow';
}

/**
 * 单个 `doubao acp serve` 子进程的 JSON-RPC（stdio 换行分隔）客户端（ACP v1）。
 * - 自动应答 `session/request_permission`，避免非交互式 Hub 会话卡在权限弹窗；
 * - 其它不支持的反向请求一律回 -32601，绝不挂起；
 * - 实例生命周期与进程一致，close() 后需新建实例。
 */
export function createDoubaoAcpClient({
  bin,
  env = process.env,
  cwd,
  args = ['acp', 'serve'],
  handshakeTimeoutMs = DEFAULT_HANDSHAKE_TIMEOUT_MS,
  spawnImpl = spawn,
  label = '豆包',
  closedEvent = '__doubaoAcpClosed',
}) {
  const tag = `${label} ACP`;
  let child = null;
  let readyPromise = null;
  let closed = false;
  let nextId = 1;
  let stdoutBuffer = '';
  let stderrTail = '';
  const pending = new Map();
  const pendingPermissions = new Map();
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
      clearTimeout(item.timer);
      item.reject(error);
    }
    pending.clear();
    pendingPermissions.clear();
  };

  const writeMessage = payload => {
    if (!child || child.stdin.destroyed || !child.stdin.writable) {
      throw new Fault(502, `${tag} 连接已断开`);
    }
    try {
      child.stdin.write(JSON.stringify(payload) + '\n');
    } catch (error) {
      throw new Fault(502, `${tag} 写入失败：` + (error.message || '连接已关闭'));
    }
  };

  const rawRequest = (method, params, timeoutMs, signal) => new Promise((resolve, reject) => {
    if (closed) { reject(new Fault(502, `${tag} 客户端已关闭`)); return; }
    let id;
    try {
      id = nextId++;
      writeMessage({ jsonrpc: '2.0', id, method, params });
    } catch (error) {
      reject(error);
      return;
    }
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    const timer = setTimeout(() => {
      if (!pending.has(id)) return;
      pending.delete(id);
      signal?.removeEventListener('abort', onAbort);
      reject(new Fault(504, `${tag} 请求超时（` + method + '）'));
    }, Math.max(1000, timeoutMs || DEFAULT_HANDSHAKE_TIMEOUT_MS));
    timer.unref?.();
    const onAbort = () => {
      if (!pending.has(id)) return;
      pending.delete(id);
      cleanup();
      try { writeMessage({ jsonrpc: '2.0', method: '$/cancel_request', params: { requestId: id } }); } catch {}
      reject(new Fault(499, '已取消'));
    };
    pending.set(id, { resolve, reject, timer, cleanup });
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
  });

  const respondToPermission = (msgId, outcomePayload) => {
    pendingPermissions.delete(msgId);
    try {
      writeMessage({ jsonrpc: '2.0', id: msgId, result: outcomePayload });
    } catch {}
  };

  const handleServerRequest = msg => {
    if (msg.method === 'session/request_permission') {
      const params = msg.params || {};
      const options = Array.isArray(params.options) ? params.options : [];
      const allow = options.find(o => o?.optionId === 'allow_once')
        || options.find(o => String(o?.kind || '').startsWith('allow'))
        || options.find(o => String(o?.optionId || '').startsWith('allow'))
        || options[0];
      pendingPermissions.set(msg.id, { sessionId: params.sessionId || '' });
      emitLocal({ method: '__doubaoAcpPermission', params: { sessionId: params.sessionId || '', title: params.toolCall?.title || '', optionId: allow?.optionId || '' } });
      if (!allow?.optionId) {
        respondToPermission(msg.id, { outcome: { outcome: 'cancelled' } });
      } else {
        respondToPermission(msg.id, { outcome: { outcome: 'selected', optionId: String(allow.optionId) } });
      }
      return;
    }
    try {
      writeMessage({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'AgentHub does not handle ACP client method: ' + msg.method } });
    } catch {}
  };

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
      clearTimeout(entry.timer);
      if (msg.error) {
        const err = new Fault(502, acpRpcErrorMessage(msg.error));
        err.code = msg.error.code;
        err.rpcError = msg.error;
        entry.reject(err);
      } else {
        entry.resolve(msg.result);
      }
      return;
    }
    if (msg.method && msg.id !== undefined) {
      handleServerRequest(msg);
      return;
    }
    if (msg.method) {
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
        failAndClose(new Fault(502, `${tag} 输出缓冲超限，连接已重置`));
        return;
      }
      let idx;
      while ((idx = stdoutBuffer.indexOf('\n')) >= 0) {
        const line = stdoutBuffer.slice(0, idx);
        stdoutBuffer = stdoutBuffer.slice(idx + 1);
        handleLine(line);
      }
    });
    proc.stderr.on('data', chunk => {
      if (child !== proc) return;
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-3000);
    });
    proc.on('error', error => {
      if (child !== proc) return;
      failAndClose(new Fault(502, `${tag} 进程启动失败：` + (error.message || '未知错误')));
    });
    proc.on('exit', code => {
      if (child !== proc) return;
      child = null;
      closed = true;
      const tail = stripAnsi(stderrTail).slice(0, 240);
      const detail = `${tag} 进程已退出（code=` + (code ?? 'null') + '）' + (tail ? '：' + tail : '');
      rejectAllPending(new Fault(502, detail));
      emitLocal({ method: closedEvent, params: { message: detail } });
    });
  };

  const failAndClose = error => {
    if (closed) return;
    closed = true;
    rejectAllPending(error);
    const target = child;
    child = null;
    killProcess(target);
    emitLocal({ method: closedEvent, params: { message: error.message } });
  };

  const ensureReady = () => {
    if (closed) return Promise.reject(new Fault(502, `${tag} 客户端已关闭`));
    if (readyPromise) return readyPromise;
    readyPromise = (async () => {
      spawnChild();
      try {
        const result = await rawRequest('initialize', {
          protocolVersion: 1,
          clientInfo: { name: 'AgentHubDesktop', title: 'AgentHub Desktop', version: '1.0.0' },
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        }, handshakeTimeoutMs);
        return result || {};
      } catch (error) {
        closed = true;
        const target = child;
        child = null;
        killProcess(target);
        readyPromise = null;
        throw new Fault(502, `${tag} 初始化握手失败：` + (error.message || String(error)));
      }
    })();
    return readyPromise;
  };

  const cancelPermissionsForSession = sessionId => {
    for (const [msgId, entry] of [...pendingPermissions.entries()]) {
      if (!sessionId || entry.sessionId === sessionId) {
        respondToPermission(msgId, { outcome: { outcome: 'cancelled' } });
      }
    }
  };

  const close = () => {
    if (closed) return;
    closed = true;
    rejectAllPending(new Fault(499, `${tag} 连接已关闭`));
    const target = child;
    child = null;
    killProcess(target);
  };

  return {
    ensureReady,
    call: (method, params, opts = {}) => rawRequest(method, params, opts.timeoutMs || 60_000, opts.signal || null),
    notify: (method, params) => writeMessage({ jsonrpc: '2.0', method, params }),
    onNotification: fn => { listeners.add(fn); return () => listeners.delete(fn); },
    cancelPermissionsForSession,
    close,
    isClosed: () => closed,
  };
}
