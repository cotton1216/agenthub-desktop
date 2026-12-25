import { Fault } from './store.mjs';
import { AUTO_CLI_SESSION } from './cli-adapters.mjs';
import { createCodexAppServerClient, rpcErrorMessage } from './codex-app-server.mjs';
import { appServerNotificationToTurnLine } from './codex-app-server-events.mjs';

const DEFAULT_TIMEOUT_MS = 10 * 60_000;
const RESUME_RETRY_TIMES = 4;
const RESUME_RETRY_DELAY_MS = 800;
const sleep = ms => new Promise(resolve => { const t = setTimeout(resolve, ms); t.unref?.(); });

const clipTitle = value => String(value || '会话').replace(/[\r\n]+/g, ' ').trim().slice(0, 60) || '会话';

export const isActiveWriterError = error => /active writer|thread-store conflict/i.test(error?.message || rpcErrorMessage(error));
const isThreadNotFoundError = error => /no rollout found|thread not found|not found for thread|unknown thread/i.test(error?.message || rpcErrorMessage(error));

function friendlyThreadError(error, threadId) {
  const shortId = String(threadId || '').slice(0, 8);
  const raw = rpcErrorMessage(error);
  if (isActiveWriterError(error)) {
    return new Fault(409, 'Codex 会话 ' + shortId + ' 正在 Codex 桌面（或其他客户端）中打开并占用写锁（仅切走标签页不会释放写锁）。可在 Codex 桌面关闭该会话标签页、稍候几秒后再点「重试」；或点下方「改绑 auto 新线程重试」直接新建独立线程收发（保留失败回执，请勿点「解绑」以免清空回执导致原失败消息不再重发）。');
  }
  if (isThreadNotFoundError(error)) {
    return new Fault(404, '找不到 Codex 会话 ' + shortId + ' 的本地记录，请解绑后改填 auto 自动新建独立线程。');
  }
  return error instanceof Fault ? error : new Fault(502, 'Codex app-server 调用失败：' + raw);
}

function agentTextsFromItems(items) {
  if (!Array.isArray(items)) return [];
  return items
    .filter(item => item && item.type === 'agentMessage' && typeof item.text === 'string')
    .map(item => item.text.trim())
    .filter(Boolean);
}

/**
 * Codex 桥接轮次执行器：复用一个常驻 codex app-server 进程，按线程 resume/start + turn/start 执行，
 * 每轮结束通过 thread/unsubscribe 释放写锁，使线程可在 Codex 桌面侧边栏出现并被用户直接打开。
 */
export function createCodexBridgeRunner({ env = process.env, clientFactory = null } = {}) {
  let client = null;

  const getClient = (bin, cwd) => {
    if (!client) {
      client = clientFactory
        ? clientFactory({ bin, env, cwd })
        : createCodexAppServerClient({ bin, env, cwd });
    }
    return client;
  };

  async function resumeThread(activeClient, threadId, workdir) {
    for (let attempt = 0; attempt < RESUME_RETRY_TIMES; attempt++) {
      try {
        return await activeClient.call('thread/resume', {
          threadId, cwd: workdir, excludeTurns: true, approvalPolicy: 'never', sandbox: 'workspace-write',
        }, { timeoutMs: 60_000 });
      } catch (error) {
        if (isActiveWriterError(error) && attempt < RESUME_RETRY_TIMES - 1) {
          await sleep(RESUME_RETRY_DELAY_MS);
          continue;
        }
        throw friendlyThreadError(error, threadId);
      }
    }
    throw new Fault(502, 'Codex 会话恢复失败');
  }

  async function runCodexTurn({
    bin, cliSession, workdir, prompt, threadTitle, timeoutMs = DEFAULT_TIMEOUT_MS,
    idleTimeoutMs = 0, timeoutStatus = 502, onEvent = null, signal,
  }) {
    if (!bin || typeof bin !== 'string') throw new Fault(400, '未找到 Codex CLI');
    if (signal?.aborted) throw new Fault(499, String(signal.reason || '执行已中止'));
    const activeClient = getClient(bin, workdir);
    await activeClient.ensureReady();

    let threadId = cliSession && cliSession !== AUTO_CLI_SESSION ? cliSession : null;
    if (!threadId) {
      try {
        const started = await activeClient.call('thread/start', {
          cwd: workdir, approvalPolicy: 'never', sandbox: 'workspace-write', ephemeral: false,
        }, { timeoutMs: 60_000 });
        threadId = started?.thread?.id;
      } catch (error) {
        throw friendlyThreadError(error, 'new');
      }
      if (!threadId) throw new Fault(502, 'Codex app-server 新建线程未返回会话 ID');
      if (threadTitle) {
        try {
          await activeClient.call('thread/name/set', { threadId, name: clipTitle(threadTitle) }, { timeoutMs: 15_000 });
        } catch {}
      }
    } else {
      await resumeThread(activeClient, threadId, workdir);
    }

    const completedMessages = [];
    let completedTurn = null;
    let serverFailure = null;
    let wakeWaiter = null;
    let lastActivityAt = Date.now();
    const idleMs = Number(idleTimeoutMs) > 0 ? Number(idleTimeoutMs) : 0;
    const emitLine = obj => {
      if (!onEvent || !obj) return;
      try { onEvent(JSON.stringify(obj)); } catch {}
    };
    const notifyWake = () => { const fn = wakeWaiter; wakeWaiter = null; fn?.(); };
    const off = activeClient.onNotification(msg => {
      if (msg?.method === '__codexAppServerClosed') {
        serverFailure = new Fault(502, msg.params?.message || 'Codex app-server 中途退出，轮次未完成');
        notifyWake();
        return;
      }
      const params = msg?.params;
      if (!params || params.threadId !== threadId) return;
      lastActivityAt = Date.now();
      emitLine(appServerNotificationToTurnLine(msg.method, params));
      if (msg.method === 'item/completed' && params.item?.type === 'agentMessage' && typeof params.item.text === 'string') {
        completedMessages.push({ turnId: params.turnId || params.item.turnId || null, text: params.item.text.trim() });
      }
      if (msg.method === 'turn/completed' && params.turn?.id) {
        completedTurn = params.turn;
        notifyWake();
      }
    });

    emitLine({ type: 'thread.started', thread_id: threadId });
    const startedAt = Date.now();
    const budgetMs = Math.max(1000, timeoutMs || DEFAULT_TIMEOUT_MS);
    let turnId = null;
    let interruptPromise = null;
    let onAbort = null;
    const sendInterrupt = () => {
      if (!turnId) return Promise.resolve();
      if (!interruptPromise) {
        interruptPromise = activeClient.call('turn/interrupt', { threadId, turnId }, { timeoutMs: 5000 }).catch(() => {});
      }
      return interruptPromise;
    };
    try {
      const turnStart = await activeClient.call('turn/start', {
        threadId,
        cwd: workdir,
        input: [{ type: 'text', text: String(prompt ?? '') }],
        approvalPolicy: 'never',
        sandboxPolicy: { type: 'workspaceWrite' },
      }, { timeoutMs: 60_000 });
      turnId = turnStart?.turn?.id;
      if (!turnId) throw new Fault(502, 'Codex turn/start 未返回轮次 ID');
      onAbort = () => { sendInterrupt(); notifyWake(); };
      if (signal) {
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      }

      while (Date.now() - startedAt < budgetMs) {
        if (serverFailure) throw serverFailure;
        if (signal?.aborted) throw new Fault(499, String(signal.reason || '执行已中止'));
        if (idleMs && Date.now() - lastActivityAt > idleMs) {
          throw new Fault(timeoutStatus, 'Codex 会话空闲超时（超过 ' + Math.round(idleMs / 1000) + ' 秒无新进展），已尝试中断');
        }
        const matched = completedTurn?.id === turnId ? completedTurn : null;
        if (matched) {
          if (matched.status !== 'completed') {
            const detail = matched.error?.message || (matched.error ? rpcErrorMessage(matched.error) : '状态 ' + (matched.status || '未知'));
            throw new Fault(502, 'Codex 会话执行未完成：' + detail);
          }
          const fromTurn = agentTextsFromItems(matched.items);
          const fromEvents = completedMessages
            .filter(item => !item.turnId || item.turnId === turnId)
            .map(item => item.text)
            .filter(Boolean);
          const text = (fromTurn.length ? fromTurn.join('\n\n') : fromEvents.join('\n\n')).trim();
          return { text, cliSession: threadId };
        }
        await new Promise(resolve => {
          wakeWaiter = resolve;
          const t = setTimeout(() => { if (wakeWaiter === resolve) wakeWaiter = null; resolve(); }, 250);
          t.unref?.();
        });
      }
      throw new Fault(timeoutStatus, 'Codex 会话执行超时（' + Math.round(budgetMs / 1000) + ' 秒），已尝试中断');
    } catch (error) {
      if (turnId && (signal?.aborted || /超时/.test(error?.message || ''))) await sendInterrupt();
      if (signal?.aborted) throw new Fault(499, String(signal.reason || '执行已中止'));
      if (error instanceof Fault) throw error;
      throw new Fault(502, 'Codex app-server 执行异常：' + rpcErrorMessage(error));
    } finally {
      off();
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
      // 释放本会话写锁，让用户可以在 Codex 桌面直接打开并阅读/继续对话。
      await activeClient.call('thread/unsubscribe', { threadId }, { timeoutMs: 8000 }).catch(() => {});
    }
  }

  async function close() {
    const target = client;
    client = null;
    if (target) await target.close().catch(() => {});
  }

  return { runCodexTurn, close };
}
