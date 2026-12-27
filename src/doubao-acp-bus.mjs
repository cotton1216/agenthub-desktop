import { homedir } from 'node:os';
import { Fault } from './store.mjs';
import { AUTO_CLI_SESSION } from './cli-adapters.mjs';
import {
  createDoubaoAcpClient,
  doubaoAcpModeFor,
  doubaoPermissionLevelFor,
} from './doubao-acp-client.mjs';

const DEFAULT_TIMEOUT_MS = 30 * 60_000;
const LOAD_TIMEOUT_MS = 90_000;
const LIST_PAGE_LIMIT = 50;

function blockText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(b => blockText(b?.text ?? b?.content)).filter(Boolean).join('');
  return content && typeof content.text === 'string' ? content.text : '';
}

function shortId(id) {
  return String(id || '').slice(0, 8) || '(空)';
}

export function friendlyDoubaoAcpError(error, sessionId = '', phase = 'prompt') {
  if (error?.status === 499) return new Fault(499, error.message || '已被手动打断');
  if (phase === 'prompt' && error?.status === 504) return new Fault(504, '豆包 ACP 执行超时，请检查会话后重试');
  const code = error?.code ?? error?.rpcError?.code;
  const raw = String(error?.message || '未知错误');
  if (code === -32000) return new Fault(401, '豆包未登录或登录已过期，请先在终端执行 doubao login 后重试');
  if (code === -32901 || /session_busy|session_already_open/i.test(raw)) {
    return new Fault(409, '豆包会话 ' + shortId(sessionId) + ' 正忙（可能正在豆包桌面或其他任务中执行，或已被其他进程占用），请稍后重试');
  }
  if (code === -32002 || /sessionnotfound|session not found|resource not found/i.test(raw)) {
    const err = new Fault(404, '豆包会话 ' + shortId(sessionId) + ' 不在本机 ACP 索引中');
    err.acpFallbackSafe = true;
    return err;
  }
  if (/different working directory/i.test(raw)) {
    return new Fault(409, '豆包会话记录的工作目录与当前工作目录不一致，无法加载续接（' + raw + '）');
  }
  if (code === -32800) return new Fault(499, '已被手动打断');
  if (error instanceof Fault) return error;
  return new Fault(502, '豆包 ACP 调用失败：' + raw);
}

/**
 * 豆包直聊 ACP 总线：在主进程共享一个常驻 `doubao acp serve` 进程。
 * - 新会话用 session/new，已有会话用 session/list 映射 + session/load 续接（忽略 load 的历史重放）；
 * - 流式 session/update 仅在活跃轮次内转发给 Hub 实时进度卡；
 * - session/cancel 立即打断并保留部分输出，超时未响应才重启整个 ACP 进程。
 */
export function createDoubaoAcpBus({
  env = process.env,
  clientFactory = null,
  spawnImpl,
  homedirImpl = homedir,
  cancelGraceMs = 5000,
} = {}) {
  let client = null;
  let offClient = null;
  const loadedSessions = new Map();
  const loadPromises = new Map();
  const resolvedExternal = new Map();
  const acpUnavailableExternal = new Set();
  const activeTurns = new Map();
  const busyKeys = new Set();

  const handleNotification = msg => {
    if (msg?.method === '__acpClosed' || msg?.method === '__doubaoAcpClosed') {
      const detail = msg.params?.message || '豆包 ACP 进程已退出';
      cleanupClient();
      for (const turn of activeTurns.values()) turn.lastActivityAt = 0;
      void detail;
      return;
    }
    if (msg?.method !== 'session/update') return;
    const params = msg.params || {};
    const sessionId = params.sessionId;
    if (!sessionId) return;
    const turn = activeTurns.get(sessionId);
    // 没有活动轮次时收到的 session/update 均为 session/load 历史重放或后台杂项，直接忽略。
    if (!turn) return;
    turn.lastActivityAt = Date.now();
    const update = params.update || {};
    if (update.sessionUpdate === 'agent_message_chunk') {
      const text = blockText(update.content);
      if (text) {
        const key = update.messageId || 'main';
        turn.chunks.set(key, (turn.chunks.get(key) || '') + text);
      }
    }
    try { turn.onEvent?.(JSON.stringify({ sessionId, update })); } catch {}
  };

  const cleanupClient = () => {
    try { offClient?.(); } catch {}
    offClient = null;
    if (client) {
      try { client.close(); } catch {}
    }
    client = null;
    loadedSessions.clear();
    loadPromises.clear();
  };

  const getClient = (bin, acpMode) => {
    if (client && !client.isClosed?.()) return client;
    cleanupClient();
    const args = ['acp', 'serve', '--permission-mode', acpMode];
    client = clientFactory
      ? clientFactory({ bin, env, cwd: homedirImpl(), args })
      : createDoubaoAcpClient({ bin, env, cwd: homedirImpl(), args, spawnImpl: spawnImpl || undefined });
    offClient = client.onNotification(handleNotification);
    return client;
  };

  async function listAllSessions(activeClient) {
    const all = [];
    let cursor = null;
    for (let page = 0; page < LIST_PAGE_LIMIT; page++) {
      const res = await activeClient.call('session/list', cursor ? { cursor } : {}, { timeoutMs: 60_000 });
      if (Array.isArray(res?.sessions)) all.push(...res.sessions);
      if (!res?.nextCursor) break;
      cursor = res.nextCursor;
    }
    return all;
  }

  async function resolveExistingTarget(activeClient, externalId, workdir, label) {
    const cached = resolvedExternal.get(externalId);
    if (cached) return cached;
    let items = [];
    try { items = await listAllSessions(activeClient); } catch {}
    let item = items.find(s => s?.sessionId === externalId)
      || items.find(s => s?.sessionId === 'conversation-' + externalId);
    if (!item && label) {
      const candidates = items.filter(s => s?.title === label && (!s.cwd || !workdir || s.cwd === workdir));
      if (candidates.length === 1) item = candidates[0];
    }
    // session/list 未收录时回退直接按 externalId 尝试 session/load（兼容已持久化在 ACP store 的会话）。
    const target = item
      ? { sessionId: String(item.sessionId), cwd: item.cwd || workdir }
      : { sessionId: externalId, cwd: workdir };
    return target;
  }

  async function applySessionPermission(activeClient, sessionId, result, acpMode, permissionLevel) {
    try {
      const modes = result?.modes;
      const available = modes?.availableModes;
      if (modes && modes.currentModeId !== acpMode && (!Array.isArray(available) || available.some(m => m?.id === acpMode))) {
        await activeClient.call('session/set_mode', { sessionId, modeId: acpMode }, { timeoutMs: 15_000 });
      }
    } catch {}
    try {
      await activeClient.call('session/set_config_option', { sessionId, configId: '_permissions', value: permissionLevel }, { timeoutMs: 15_000 });
    } catch {}
  }

  async function loadExistingSession(activeClient, target, acpMode, permissionLevel) {
    if (loadedSessions.has(target.sessionId)) return;
    if (loadPromises.has(target.sessionId)) return loadPromises.get(target.sessionId);
    const p = (async () => {
      const res = await activeClient.call('session/load', {
        sessionId: target.sessionId,
        cwd: target.cwd,
        mcpServers: [],
      }, { timeoutMs: LOAD_TIMEOUT_MS });
      loadedSessions.set(target.sessionId, target.cwd);
      await applySessionPermission(activeClient, target.sessionId, res, acpMode, permissionLevel);
    })();
    loadPromises.set(target.sessionId, p);
    try { return await p; } finally { loadPromises.delete(target.sessionId); }
  }

  async function ensureExistingSession(activeClient, externalId, workdir, label, acpMode, permissionLevel) {
    if (acpUnavailableExternal.has(externalId)) {
      const err = new Fault(404, '豆包会话 ' + shortId(externalId) + ' 不在本机 ACP 索引中');
      err.acpFallbackSafe = true;
      throw err;
    }
    let target = await resolveExistingTarget(activeClient, externalId, workdir, label);
    try {
      await loadExistingSession(activeClient, target, acpMode, permissionLevel);
      resolvedExternal.set(externalId, target);
      acpUnavailableExternal.delete(externalId);
      return target;
    } catch (error) {
      const friendly = friendlyDoubaoAcpError(error, target.sessionId, 'load');
      // 缓存映射失效（例如外部记录被重建）时清缓存并重新从 session/list 解析一次。
      if (friendly.status === 404) {
        if (resolvedExternal.has(externalId)) {
          resolvedExternal.delete(externalId);
          try {
            const refreshed = await resolveExistingTarget(activeClient, externalId, workdir, label);
            await loadExistingSession(activeClient, refreshed, acpMode, permissionLevel);
            resolvedExternal.set(externalId, refreshed);
            acpUnavailableExternal.delete(externalId);
            return refreshed;
          } catch (retryErr) {
            const retryFriendly = friendlyDoubaoAcpError(retryErr, externalId, 'load');
            if (retryFriendly.status === 404) acpUnavailableExternal.add(externalId);
            throw retryFriendly;
          }
        }
        // 云端/跨设备会话不在本设备 ACP 索引中：记入本进程负缓存，后续轮次直接交上层回退 CLI，不再反复探测。
        acpUnavailableExternal.add(externalId);
      }
      throw friendly;
    }
  }

  async function runTurn({
    bin, cliSession, workdir, prompt, permissionMode = 'always_allow',
    timeoutMs = DEFAULT_TIMEOUT_MS, idleTimeoutMs = 0, onEvent = null, signal, label = '',
  } = {}) {
    if (!bin || typeof bin !== 'string') throw new Fault(400, '未找到豆包 CLI');
    if (signal?.aborted) throw new Fault(499, '已被手动打断');
    const externalId = cliSession && cliSession !== AUTO_CLI_SESSION ? String(cliSession) : '';
    const acpMode = doubaoAcpModeFor(permissionMode);
    const permissionLevel = doubaoPermissionLevelFor(permissionMode);
    const budgetMs = Math.max(1000, Number(timeoutMs) || DEFAULT_TIMEOUT_MS);
    const idleMs = Math.max(0, Number(idleTimeoutMs) || 0);

    if (externalId && busyKeys.has(externalId)) {
      throw new Fault(409, '豆包会话 ' + shortId(externalId) + ' 正在处理上一条消息，请稍候再发送');
    }

    const activeClient = getClient(bin, acpMode);
    try {
      await activeClient.ensureReady();
    } catch (error) {
      cleanupClient();
      throw error instanceof Fault ? error : new Fault(502, '豆包 ACP 进程启动失败：' + (error.message || String(error)));
    }

    let sessionId = externalId || '';
    let sessionCwd = workdir;
    let sessionCreatedHere = false;
    const markBusy = () => {
      busyKeys.add(sessionId);
      if (externalId) busyKeys.add(externalId);
    };

    try {
      if (externalId) {
        markBusy();
        const target = await ensureExistingSession(activeClient, externalId, workdir, label, acpMode, permissionLevel);
        sessionId = target.sessionId;
        sessionCwd = target.cwd || workdir;
        busyKeys.add(sessionId);
      } else {
        const created = await activeClient.call('session/new', { cwd: workdir, mcpServers: [] }, { timeoutMs: 60_000 });
        sessionId = String(created?.sessionId || '');
        if (!sessionId) throw new Fault(502, '豆包 ACP session/new 未返回会话 ID');
        sessionCwd = workdir;
        sessionCreatedHere = true;
        loadedSessions.set(sessionId, sessionCwd);
        markBusy();
        await applySessionPermission(activeClient, sessionId, created, acpMode, permissionLevel);
        if (sessionCreatedHere) resolvedExternal.set(sessionId, { sessionId, cwd: sessionCwd });
      }

      if (signal?.aborted) throw new Fault(499, '已被手动打断');
      if (activeTurns.has(sessionId)) throw new Fault(409, '豆包会话正在执行另一条回复，请稍候再试');

      const turn = { chunks: new Map(), lastActivityAt: Date.now(), onEvent, settled: false };
      activeTurns.set(sessionId, turn);
      let aborted = signal?.aborted === true;
      let interruptedNote = String(signal?.reason || '已被手动打断');
      let timedOut = false;
      let interruptPromise = null;
      let graceTimer = null;

      const interrupt = () => {
        if (interruptPromise) return interruptPromise;
        interruptPromise = (async () => {
          try { activeClient.cancelPermissionsForSession(sessionId); } catch {}
          try { activeClient.notify('session/cancel', { sessionId }); } catch {}
          graceTimer = setTimeout(() => {
            if (!turn.settled) {
              // 服务端迟迟未响应 session/cancel 时重启进程，释放会话与资源；下一轮自动重开进程并重新 load。
              cleanupClient();
            }
          }, cancelGraceMs);
          graceTimer.unref?.();
        })();
        return interruptPromise;
      };

      const onAbort = () => {
        if (aborted || turn.settled) return;
        aborted = true;
        void interrupt();
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) onAbort();

      const idleTimer = idleMs > 0 ? setInterval(() => {
        if (turn.settled || aborted) return;
        if (Date.now() - turn.lastActivityAt > idleMs) {
          timedOut = true;
          cleanupClient();
        }
      }, Math.min(5000, Math.max(200, Math.floor(idleMs / 2)))) : null;
      idleTimer?.unref?.();

      try {
        const result = await activeClient.call('session/prompt', {
          sessionId,
          prompt: [{ type: 'text', text: String(prompt ?? '') }],
        }, { timeoutMs: budgetMs });
        if (result?.stopReason === 'cancelled' || aborted || signal?.aborted) {
          throw new Fault(499, interruptedNote);
        }
        const text = [...turn.chunks.values()].map(s => String(s).trim()).filter(Boolean).join('\n\n');
        return { text, cliSession: sessionId };
      } catch (error) {
        if (error?.status === 504 && !timedOut && !aborted) {
          // 整体预算超时：重启 ACP 进程以防后台继续执行已脱离 Hub 的任务。
          cleanupClient();
          timedOut = true;
        }
        if (aborted || signal?.aborted || error?.status === 499 || (error?.code === -32800 && aborted)) {
          throw new Fault(499, interruptedNote);
        }
        if (timedOut || error?.status === 504) throw new Fault(504, '豆包 ACP 执行超时，请检查会话后重试');
        throw friendlyDoubaoAcpError(error, sessionId, 'prompt');
      } finally {
        turn.settled = true;
        if (idleTimer) clearInterval(idleTimer);
        if (graceTimer) clearTimeout(graceTimer);
        signal?.removeEventListener('abort', onAbort);
        activeTurns.delete(sessionId);
      }
    } finally {
      busyKeys.delete(externalId);
      if (sessionId) busyKeys.delete(sessionId);
    }
  }

  return {
    runTurn,
    isSessionBusy: externalId => Boolean(externalId) && busyKeys.has(String(externalId)),
    close: cleanupClient,
    activeProcess: () => Boolean(client && !client.isClosed?.()),
  };
}
