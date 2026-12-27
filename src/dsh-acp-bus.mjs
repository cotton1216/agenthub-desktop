import { homedir } from 'node:os';
import { Fault } from './store.mjs';
import { createAcpClient } from './acp-client.mjs';
import {
  DSH_AGENT_TYPE,
  DSH_CHATABLE_TYPES,
  DSH_DEFAULT_TIMEOUT_MS,
  DSH_RESUME_TIMEOUT_MS,
  DSH_NEW_TIMEOUT_MS,
  DSH_CLOSE_TIMEOUT_MS,
  prepareDshRuntime,
  friendlyDshError,
  realpathSafe,
} from './dsh-common.mjs';

export {
  DSH_AGENT_TYPE,
  DSH_CHATABLE_TYPES,
  DSH_HOME_ENV,
  DSH_CLI_ENV,
  DSH_TRANSPORT_ENV,
  resolveDshHome,
  readDshAccountKey,
  extractTopLevelSection,
  buildDshPatchContent,
  prepareDshRuntime,
  friendlyDshError,
  parseDshHeadlessOutput,
} from './dsh-common.mjs';

function blockText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(b => blockText(b?.text ?? b?.content)).filter(Boolean).join('');
  return content && typeof content.text === 'string' ? content.text : '';
}

function shortId(id) {
  return String(id || '').slice(0, 8) || '(空)';
}

/**
 * 如意 / DeepSeek Harness 直聊 ACP 总线：常驻单个 `dsh --profile acp` 进程，
 * 按 sessionId resume → prompt → best-effort close，忙碌会话互斥，权限请求自动放行一次。
 * 接口与 createDoubaoAcpBus 对齐，供 agent-session-chat 以同一套 runTurn/isSessionBusy/close 接入。
 */
export function createDshAcpBus({
  env = process.env,
  clientFactory = null,
  spawnImpl,
  homedirImpl = homedir,
  patchDir = '',
  cancelGraceMs = 5000,
} = {}) {
  let client = null;
  let offClient = null;
  const activeTurns = new Map();
  const busyKeys = new Set();

  const handleNotification = msg => {
    if (msg?.method === '__acpClosed' || msg?.method === '__doubaoAcpClosed') {
      cleanupClient();
      for (const turn of activeTurns.values()) turn.lastActivityAt = 0;
      return;
    }
    if (msg?.method !== 'session/update') return;
    const params = msg.params || {};
    const sessionId = params.sessionId;
    if (!sessionId) return;
    const turn = activeTurns.get(sessionId);
    // resume 不回放历史；没有活动轮次时的 update 均为后台杂项，直接忽略。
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

  function cleanupClient() {
    try { offClient?.(); } catch {}
    offClient = null;
    if (client) {
      try { client.close(); } catch {}
    }
    client = null;
  }

  function getClient(bin, runtime) {
    if (client && !client.isClosed?.()) return client;
    cleanupClient();
    client = clientFactory
      ? clientFactory({ bin, env: runtime.env, cwd: homedirImpl(), args: runtime.acpArgs })
      : createAcpClient({
        bin,
        env: runtime.env,
        cwd: homedirImpl(),
        args: runtime.acpArgs,
        agentLabel: '如意/dsh',
        spawnImpl: spawnImpl || undefined,
      });
    offClient = client.onNotification(handleNotification);
    return client;
  }

  async function closeSessionBestEffort(activeClient, sessionId) {
    if (!sessionId || activeClient?.isClosed?.()) return;
    try {
      await activeClient.call('session/close', { sessionId }, { timeoutMs: DSH_CLOSE_TIMEOUT_MS });
    } catch {
      // 关闭失败不影响本轮结果；进程退出时 dsh 也会清理全部会话。
    }
  }

  async function runTurn({
    bin,
    cliSession,
    workdir,
    sessionCwd = '',
    prompt,
    timeoutMs = DSH_DEFAULT_TIMEOUT_MS,
    idleTimeoutMs = 0,
    onEvent = null,
    signal,
    label = '',
    runtime: runtimeOverride = null,
  } = {}) {
    if (!bin || typeof bin !== 'string') throw new Fault(400, '未找到 dsh CLI（可设置 AGENTHUB_DSH_CLI 指向 dsh 可执行文件）');
    if (signal?.aborted) throw new Fault(499, '已被手动打断');
    const externalId = cliSession && cliSession !== 'auto' ? String(cliSession) : '';
    const budgetMs = Math.max(1000, Number(timeoutMs) || DSH_DEFAULT_TIMEOUT_MS);
    const idleMs = Math.max(0, Number(idleTimeoutMs) || 0);

    if (externalId && busyKeys.has(externalId)) {
      throw new Fault(409, `如意会话 ${shortId(externalId)} 正在处理上一条消息，请稍候再发送`);
    }
    // 同步占位：避免并发调用在进程启动/握手的 await 窗口内同时进入同一会话。
    if (externalId) busyKeys.add(externalId);

    let sessionId = externalId;
    let activeClient;
    try {
      const runtime = runtimeOverride || prepareDshRuntime(env, { patchDir, bin });
      try {
        activeClient = getClient(bin, runtime);
        await activeClient.ensureReady();
      } catch (error) {
        cleanupClient();
        // 启动/握手阶段失败时会话尚未建立，允许上层安全回退 headless CLI 通道。
        if (error instanceof Fault && error.status === 502) error.dshFallbackSafe = true;
        throw error instanceof Fault ? error : new Fault(502, '如意/dsh ACP 进程启动失败：' + (error.message || String(error)));
      }

      let sessionCwdResolved = realpathSafe(sessionCwd || workdir || homedirImpl());
      const markBusy = () => {
        if (sessionId) busyKeys.add(sessionId);
        if (externalId) busyKeys.add(externalId);
      };
      markBusy();
      if (externalId) {
        // dsh 要求 cwd 与持久化会话 header.cwd 一致，且必须是绝对路径。
        try {
          await activeClient.call('session/resume', { sessionId: externalId, cwd: sessionCwdResolved, mcpServers: [] }, { timeoutMs: DSH_RESUME_TIMEOUT_MS });
        } catch (error) {
          throw friendlyDshError(error, externalId, 'resume');
        }
      } else {
        if (!workdir) throw new Fault(400, '找不到可用的工作目录来启动 dsh 会话');
        sessionCwdResolved = realpathSafe(workdir);
        try {
          const created = await activeClient.call('session/new', { cwd: sessionCwdResolved, mcpServers: [] }, { timeoutMs: DSH_NEW_TIMEOUT_MS });
          sessionId = String(created?.sessionId || '');
          if (!sessionId) throw new Fault(502, 'dsh ACP session/new 未返回会话 ID');
        } catch (error) {
          throw friendlyDshError(error, '', 'new');
        }
      }

      if (signal?.aborted) throw new Fault(499, '已被手动打断');
      if (activeTurns.has(sessionId)) throw new Fault(409, '如意会话正在执行另一条回复，请稍候再试');

      const turn = { chunks: new Map(), lastActivityAt: Date.now(), onEvent, settled: false };
      activeTurns.set(sessionId, turn);
      let aborted = signal?.aborted === true;
      let interruptedNote = String(signal?.reason || '已被手动打断');
      let timedOut = false;
      let graceTimer = null;

      const interrupt = () => {
        try { activeClient.cancelPermissionsForSession(sessionId); } catch {}
        try { activeClient.notify('session/cancel', { sessionId }); } catch {}
        graceTimer = setTimeout(() => {
          if (!turn.settled) cleanupClient();
        }, cancelGraceMs);
        graceTimer.unref?.();
      };
      const onAbort = () => {
        if (aborted || turn.settled) return;
        aborted = true;
        interrupt();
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
          cleanupClient();
          timedOut = true;
        }
        if (aborted || signal?.aborted || error?.status === 499) {
          throw new Fault(499, interruptedNote);
        }
        if (timedOut || error?.status === 504) throw new Fault(504, '如意 / dsh ACP 执行超时，请检查会话后重试');
        throw friendlyDshError(error, sessionId, 'prompt');
      } finally {
        turn.settled = true;
        if (idleTimer) clearInterval(idleTimer);
        if (graceTimer) clearTimeout(graceTimer);
        signal?.removeEventListener('abort', onAbort);
        activeTurns.delete(sessionId);
        // 释放会话占用（保留常驻进程，下一轮重新 resume）；进程已被清理时调用会静默失败。
        await closeSessionBestEffort(activeClient, sessionId);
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
