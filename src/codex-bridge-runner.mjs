import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Fault } from './store.mjs';
import { AUTO_CLI_SESSION } from './cli-adapters.mjs';
import { createCodexAppServerClient, rpcErrorMessage } from './codex-app-server.mjs';
import { appServerNotificationToTurnLine } from './codex-app-server-events.mjs';
import {
  defaultForkMapFile,
  KNOWN_FORK_IDS_KEY,
  normalizeKnownForkIds,
  readForkMapData,
  rememberKnownForkId,
  shouldArchiveForkOnReturn,
  shouldAutoArchiveFork,
  writeForkMapData,
} from './codex-fork-map.mjs';
import { hubEnv } from './env-compat.mjs';

const DEFAULT_TIMEOUT_MS = 10 * 60_000;
const RESUME_RETRY_TIMES = 3;
const RESUME_RETRY_DELAY_MS = 500;
const DEFAULT_LOCK_QUEUE_MS = 60_000;
const sleep = ms => new Promise(resolve => { const t = setTimeout(resolve, ms); t.unref?.(); });

const clipTitle = value => String(value || '会话').replace(/[\r\n]+/g, ' ').trim().slice(0, 60) || '会话';

export const isActiveWriterError = error => /active writer|thread-store conflict/i.test(error?.message || rpcErrorMessage(error));
const isThreadNotFoundError = error => /no rollout found|thread not found|not found for thread|unknown thread/i.test(error?.message || rpcErrorMessage(error));

function friendlyThreadError(error, threadId) {
  const shortId = String(threadId || '').slice(0, 8);
  const raw = rpcErrorMessage(error);
  if (isActiveWriterError(error)) {
    const fault = new Fault(409, 'Codex 会话 ' + shortId + ' 占用写锁（写锁由 Codex 桌面或其他客户端后台进程以 OS 文件锁常驻持有，仅切走标签页不会释放写锁；持久分支代执行也未成功）。可直接点「重试」，或改绑 auto 新线程重试绕过桌面占用（新线程与桌面原会话不共享后续消息）。');
    fault.code = 'codex-lock-busy';
    return fault;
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

  const sleepAbortable = (ms, signal) => new Promise((resolve, reject) => {
    const onAbort = () => { clearTimeout(t); reject(new Fault(499, String(signal?.reason || '执行已中止'))); };
    const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
  });

  const anyAbortSignal = (...signals) => {
    const list = signals.filter(Boolean);
    if (!list.length) return undefined;
    if (list.length === 1) return list[0];
    return AbortSignal.any(list);
  };

  async function resumeThreadOnce(activeClient, threadId, workdir, model = '', signal = null) {
    return activeClient.call('thread/resume', {
      threadId, cwd: workdir, excludeTurns: true, approvalPolicy: 'never', sandbox: 'workspace-write',
      ...(model ? { model } : {}),
    }, { timeoutMs: 60_000, signal });
  }

  async function resumeThread(activeClient, threadId, workdir, {
    signal, skipLockWaitSignal = null, lockStrategy = 'fork', model = '', queueTimeoutMs = 0, onLockWait = null,
  } = {}) {
    const abortFault = () => {
      if (signal?.aborted) return new Fault(499, String(signal.reason || '执行已中止'));
      if (skipLockWaitSignal?.aborted) {
        const fault = new Fault(409, '已跳过等待原线程写锁，立即使用临时分支代跑');
        fault.code = 'codex-lock-busy';
        fault.skipLockWait = true;
        return fault;
      }
      return null;
    };

    if (lockStrategy === 'queue') {
      // 排队等锁模式：最长等待 queueTimeoutMs（默认 DEFAULT_LOCK_QUEUE_MS）并指数退避，适合等待短暂 turn 结束。
      const budget = Math.max(1000, Number(queueTimeoutMs) || DEFAULT_LOCK_QUEUE_MS);
      const waitSignal = anyAbortSignal(signal, skipLockWaitSignal);
      const startedAt = Date.now();
      let delay = 1500;
      let lastErr = null;
      while (Date.now() - startedAt < budget) {
        const aborted = abortFault();
        if (aborted) throw aborted;
        try {
          return await resumeThreadOnce(activeClient, threadId, workdir, model, waitSignal);
        } catch (error) {
          const abortedAfterCall = abortFault();
          if (abortedAfterCall) throw abortedAfterCall;
          if (!isActiveWriterError(error)) throw friendlyThreadError(error, threadId);
          lastErr = error;
          const waitedMs = Date.now() - startedAt;
          try { onLockWait?.({ waitedMs, budgetMs: budget }); } catch {}
          const remaining = budget - (Date.now() - startedAt);
          if (remaining <= 0) break;
          try {
            await sleepAbortable(Math.min(delay, 8000, remaining), waitSignal);
          } catch (waitError) {
            const abortedDuringSleep = abortFault();
            if (abortedDuringSleep) throw abortedDuringSleep;
            throw waitError;
          }
          delay = Math.min(Math.round(delay * 1.5), 8000);
        }
      }
      const shortId = String(threadId || '').slice(0, 8);
      const fault = new Fault(409, 'Codex 会话 ' + shortId + ' 正被 Codex 桌面端或其它客户端占用写锁，等待 '
        + Math.round(budget / 1000) + ' 秒后仍未释放。请在 Codex 桌面端关闭该会话标签页（必要时退出 Codex 桌面）后点重试；'
        + 'Hub 不会在 Codex 侧边栏新建会话。');
      fault.code = 'codex-lock-busy';
      throw fault;
    }
    for (let attempt = 0; attempt < RESUME_RETRY_TIMES; attempt++) {
      if (signal?.aborted) throw new Fault(499, String(signal.reason || '执行已中止'));
      try {
        return await resumeThreadOnce(activeClient, threadId, workdir, model, signal);
      } catch (error) {
        if (isActiveWriterError(error) && attempt < RESUME_RETRY_TIMES - 1) {
          await sleepAbortable(RESUME_RETRY_DELAY_MS, signal);
          continue;
        }
        throw error;
      }
    }
    throw new Fault(502, 'Codex 会话恢复失败');
  }

  const forkMapFile = defaultForkMapFile(env);

  function readForkMap() {
    return readForkMapData(forkMapFile);
  }

  function saveForkBranch(threadId, forkId) {
    try {
      const map = readForkMap();
      map[threadId] = { forkId, updatedAt: Date.now() };
      map[KNOWN_FORK_IDS_KEY] = normalizeKnownForkIds([...(Array.isArray(map[KNOWN_FORK_IDS_KEY]) ? map[KNOWN_FORK_IDS_KEY] : []), forkId]);
      writeForkMapData(forkMapFile, map);
    } catch {}
  }

  /** 归档完成后把指向该 forkId 的活跃映射标记为已归档（下次写锁不再复用旧分支），并永久保留在影子线程黑名单中。 */
  function markForkBranchArchived(forkId) {
    try {
      const map = readForkMap();
      let touched = false;
      for (const [key, entry] of Object.entries(map)) {
        if (key.startsWith('__')) continue;
        if (entry && typeof entry === 'object' && entry.forkId === forkId && !entry.archived) {
          map[key] = { forkId, archived: true, updatedAt: Date.now() };
          touched = true;
        }
      }
      const known = Array.isArray(map[KNOWN_FORK_IDS_KEY]) ? map[KNOWN_FORK_IDS_KEY] : [];
      if (touched || !known.includes(forkId)) {
        map[KNOWN_FORK_IDS_KEY] = normalizeKnownForkIds([...known, forkId]);
        writeForkMapData(forkMapFile, map);
      }
    } catch {}
  }

  /**
   * 写锁占用兜底：fork 出 ephemeral=false 持久正式分支（继承原线程历史、落盘到 ~/.codex、写入 Codex 线程索引），
   * 并在 Codex 桌面侧边栏以「原会话名 · 手机分支」显示，避免 ephemeral 临时分支在手机有记录而桌面完全不可见的问题。
   * 首次 fork 附 Hub 本地补充上下文；后续复用同一持久分支时该分支历史已含此前轮次，不再重复注入。
   */
  async function forkPersistentThread(activeClient, threadId, workdir, threadTitle) {
    const forked = await activeClient.call('thread/fork', {
      threadId,
      cwd: workdir,
      approvalPolicy: 'never',
      sandbox: 'workspace-write',
      ephemeral: false,
      excludeTurns: true,
    }, { timeoutMs: 60_000 });
    const forkId = forked?.thread?.id;
    if (!forkId) throw new Fault(502, 'Codex thread/fork 未返回分支 ID');
    const branchTitle = `${clipTitle(threadTitle || '会话').slice(0, 46)} · 手机分支`;
    try {
      await activeClient.call('thread/name/set', { threadId: forkId, name: branchTitle }, { timeoutMs: 15_000 });
    } catch {}
    saveForkBranch(threadId, forkId);
    return forkId;
  }

  /**
   * 临时分支（ephemeral:true）：不写入 Codex 线程目录、不在桌面侧边栏显示、不命名「手机分支」，
   * 仅用于 Hub 直聊在原线程被桌面写锁占用时一次性代跑；forkId 只进同步黑名单，跑完即弃。
   */
  async function forkEphemeralThread(activeClient, threadId, workdir) {
    const forked = await activeClient.call('thread/fork', {
      threadId,
      cwd: workdir,
      approvalPolicy: 'never',
      sandbox: 'workspace-write',
      ephemeral: true,
      excludeTurns: true,
    }, { timeoutMs: 60_000 });
    const forkId = forked?.thread?.id;
    if (!forkId) throw new Fault(502, 'Codex thread/fork（临时分支）未返回分支 ID');
    rememberKnownForkId(forkMapFile, forkId);
    return forkId;
  }

  function buildPromptWithFallback(prompt, contextFallback) {
    const extra = String(contextFallback || '').trim();
    if (!extra) return String(prompt ?? '');
    return '<hub_recent_turns>\n以下是原会话近期在 Hub 侧额外完成的对话轮次（未写入原 Codex 线程历史），供你保持上下文连续：\n'
      + extra.slice(0, 12000) + '\n</hub_recent_turns>\n\n' + String(prompt ?? '');
  }

  async function executeTurnOnThread(activeClient, {
    execThreadId, workdir, prompt, model = '', effort = '', timeoutMs = DEFAULT_TIMEOUT_MS,
    idleTimeoutMs = 0, timeoutStatus = 502, onEvent = null, signal,
  }) {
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
      if (!params || params.threadId !== execThreadId) return;
      // 执行线程的 thread/started 已由入口以原 threadId 发出，忽略 forkId 广播避免覆盖会话 ID。
      if (msg.method === 'thread/started') return;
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

    const startedAt = Date.now();
    const budgetMs = Math.max(1000, timeoutMs || DEFAULT_TIMEOUT_MS);
    let turnId = null;
    let interruptPromise = null;
    let onAbort = null;
    const sendInterrupt = () => {
      if (!turnId) return Promise.resolve();
      if (!interruptPromise) {
        interruptPromise = activeClient.call('turn/interrupt', { threadId: execThreadId, turnId }, { timeoutMs: 5000 }).catch(() => {});
      }
      return interruptPromise;
    };
    try {
      if (signal?.aborted) throw new Fault(499, String(signal.reason || '执行已中止'));
      const turnStart = await activeClient.call('turn/start', {
        threadId: execThreadId,
        cwd: workdir,
        input: [{ type: 'text', text: String(prompt ?? '') }],
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
        approvalPolicy: 'never',
        sandboxPolicy: { type: 'workspaceWrite' },
      }, { timeoutMs: 60_000, signal });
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
          return { text };
        }
        await new Promise(resolve => {
          wakeWaiter = resolve;
          const t = setTimeout(() => { if (wakeWaiter === resolve) wakeWaiter = null; resolve(); }, 250);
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
      // 释放当前实际执行线程的订阅（原线程或 ephemeral 临时分支），不遗留写锁。
      await activeClient.call('thread/unsubscribe', { threadId: execThreadId }, { timeoutMs: 8000 }).catch(() => {});
    }
  }

  /**
   * Codex 桥接轮次执行器：复用常驻 codex app-server 进程，按线程 resume/start + turn/start 执行。
   * 写锁策略（COMPERE_CODEX_LOCK_STRATEGY，兼容旧 AGENTHUB_CODEX_LOCK_STRATEGY；直聊默认由调用方传 chat-auto）：
   * - 'chat-auto'（Hub 直聊默认）：先按 queueTimeoutMs（默认 15s）退避等待原线程写锁释放，
   *   超时后用 ephemeral:true 临时分支代跑（不进 Codex 侧边栏、不建持久「手机分支」），回复归属原会话；
   * - 'ephemeral-fork'：不等待，直接用 ephemeral 临时分支代跑；
   * - 'fork'（CLI 桥接默认/旧行为）：原线程被桌面/其它客户端常驻 OS flock 写锁占用时，fork 持久正式分支
   *   （ephemeral:false，命名「· 手机分支」）继承完整历史代执行并回写原会话，跨轮复用；
   * - 'queue'：最长等待 queueTimeoutMs（默认 60s）退避重试写锁释放，超时抛 codex-lock-busy，不建分支；
   * - 'error'：保持旧行为直接报 409（供改绑 auto 兜底链路使用）。
   */
  const threadQueues = new Map();

  /**
   * 同一真实 threadId 串行执行入口：跨桥接/直聊或外部并发调用进入同一 runner 时依次排队，
   * 防止同时 resume 冲突后各自 fork 出多个同名「· 手机分支」。auto 新线程互不阻塞。
   */
  function runCodexTurn(options = {}) {
    const key = options?.cliSession && options.cliSession !== AUTO_CLI_SESSION ? String(options.cliSession) : '';
    if (!key) return runCodexTurnInner(options);
    const prev = threadQueues.get(key) || Promise.resolve();
    const task = prev.then(() => runCodexTurnInner(options), () => runCodexTurnInner(options));
    const tracked = task.catch(() => {});
    threadQueues.set(key, tracked);
    tracked.then(() => { if (threadQueues.get(key) === tracked) threadQueues.delete(key); });
    return task;
  }

  async function runCodexTurnInner({
    bin, cliSession, workdir, prompt, threadTitle, timeoutMs = DEFAULT_TIMEOUT_MS,
    idleTimeoutMs = 0, timeoutStatus = 502, onEvent = null, signal, contextFallback = '', lockStrategy,
    model = '', effort = '', queueTimeoutMs = 0, onLockWait = null, skipLockWaitSignal = null,
  }) {
    if (!bin || typeof bin !== 'string') throw new Fault(400, '未找到 Codex CLI');
    if (signal?.aborted) throw new Fault(499, String(signal.reason || '执行已中止'));
    const strategy = String(lockStrategy || hubEnv('AGENTHUB_CODEX_LOCK_STRATEGY', env) || 'fork').toLowerCase();
    const queueBudgetMs = Math.max(1000, Number(queueTimeoutMs)
      || (strategy === 'chat-auto' ? 15_000 : DEFAULT_LOCK_QUEUE_MS));
    const activeClient = getClient(bin, workdir);
    await activeClient.ensureReady();

    const emitLine = obj => {
      if (!onEvent || !obj) return;
      try { onEvent(JSON.stringify(obj)); } catch {}
    };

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
      emitLine({ type: 'thread.started', thread_id: threadId });
      const { text } = await executeTurnOnThread(activeClient, {
        execThreadId: threadId, workdir, prompt, model, effort, timeoutMs, idleTimeoutMs, timeoutStatus, onEvent, signal,
      });
      return { text, cliSession: threadId };
    }

    const waitForLock = strategy === 'queue' || strategy === 'chat-auto';
    try {
      await resumeThread(activeClient, threadId, workdir, {
        signal,
        skipLockWaitSignal,
        lockStrategy: waitForLock ? 'queue' : 'default',
        queueTimeoutMs: queueBudgetMs,
        onLockWait,
        model,
      });
      // 原线程恢复直连成功：顺手归档此前代跑遗留的闲置持久分支，让桌面侧边栏回到干净状态
      if (shouldArchiveForkOnReturn(env)) {
        const entry = readForkMap()[threadId];
        const staleForkId = entry && !entry.archived ? String(entry.forkId || '') : '';
        if (staleForkId) {
          try {
            await activeClient.call('thread/archive', { threadId: staleForkId }, { timeoutMs: 15_000 });
            markForkBranchArchived(staleForkId);
          } catch {}
        }
      }
    } catch (error) {
      if (signal?.aborted || error?.status === 499) throw new Fault(499, String(signal?.reason || '执行已中止'));
      const lockError = isActiveWriterError(error) || error?.code === 'codex-lock-busy';
      if (lockError && strategy === 'fork') {
        const knownEntry = readForkMap()[threadId];
        const knownForkId = (knownEntry && !knownEntry.archived ? knownEntry.forkId : '') || '';
        let forkId = null;
        let isNewFork = false;
        if (knownForkId) {
          // 优先复用该原线程此前创建的持久分支（未归档时），避免每次写锁都在桌面侧边栏新增一个分支会话
          try {
            await resumeThread(activeClient, knownForkId, workdir, { signal, lockStrategy: 'default', model });
            forkId = knownForkId;
          } catch (resumeForkErr) {
            if (signal?.aborted) throw new Fault(499, String(signal?.reason || '执行已中止'));
            forkId = null;
          }
        }
        if (!forkId) {
          try {
            forkId = await forkPersistentThread(activeClient, threadId, workdir, threadTitle);
            isNewFork = true;
          } catch (forkErr) {
            throw friendlyThreadError(forkErr, threadId);
          }
        }
        try {
          emitLine({ type: 'thread.started', thread_id: threadId, forkThreadId: forkId });
          const finalPrompt = isNewFork ? buildPromptWithFallback(prompt, contextFallback) : String(prompt ?? '');
          const { text } = await executeTurnOnThread(activeClient, {
            execThreadId: forkId,
            workdir,
            model,
            effort,
            prompt: finalPrompt,
            timeoutMs,
            idleTimeoutMs,
            timeoutStatus,
            onEvent,
            signal,
          });
          // 对外仍归属原 threadId，保证下次桌面释放写锁后自动回到原线程续接。
          return { text, cliSession: threadId, viaFork: true, forkThreadId: forkId };
        } finally {
          // 自动回收手机分支：executeTurnOnThread 已在 finally 释放 thread/unsubscribe 订阅后，归档该 fork 线程使其不再堆积在桌面侧边栏；
          // 归档成功才标记映射为已归档；若桌面打开该分支占着写锁导致归档被拒，则保留映射供下次继续复用同一分支，不会越建越多。
          if (shouldAutoArchiveFork(env)) {
            try {
              await activeClient.call('thread/archive', { threadId: forkId }, { timeoutMs: 15_000 });
              markForkBranchArchived(forkId);
            } catch {}
          }
        }
      }

      // 直聊默认策略 chat-auto（或显式 ephemeral-fork）：
      // 排队等锁超时后只用 ephemeral 临时分支代跑——不进 Codex 桌面侧边栏、不命名「手机分支」、
      // 不建立持久复用映射；回复对外仍归属原 threadId，Hub 侧消息完整挂在原会话。
      if (lockError && (strategy === 'chat-auto' || strategy === 'ephemeral-fork')) {
        let forkId = '';
        try {
          forkId = await forkEphemeralThread(activeClient, threadId, workdir);
          emitLine({ type: 'thread.started', thread_id: threadId, forkThreadId: forkId, ephemeral: true });
          const { text } = await executeTurnOnThread(activeClient, {
            execThreadId: forkId,
            workdir,
            model,
            effort,
            prompt: buildPromptWithFallback(prompt, contextFallback),
            timeoutMs,
            idleTimeoutMs,
            timeoutStatus,
            onEvent,
            signal,
          });
          try { await activeClient.call('thread/archive', { threadId: forkId }, { timeoutMs: 8000 }); } catch {}
          return { text, cliSession: threadId, viaFork: true, ephemeralFork: true, forkThreadId: forkId };
        } catch (forkErr) {
          if (signal?.aborted) throw new Fault(499, String(signal?.reason || '执行已中止'));
          if (forkId) { try { await activeClient.call('thread/archive', { threadId: forkId }, { timeoutMs: 5000 }); } catch {} }
          const fault = friendlyThreadError(forkErr, threadId);
          if (isActiveWriterError(forkErr) || error?.code === 'codex-lock-busy') {
            fault.code = 'codex-lock-busy';
            fault.message = 'Codex 桌面端正在占用该会话写锁，临时分支代跑也未能启动。请在 Codex 桌面关闭该会话标签页（必要时退出 Codex）后点重试；Hub 不会在 Codex 侧边栏新建会话。';
          }
          throw fault;
        }
      }

      if (error?.code === 'codex-lock-busy') throw error;
      const friendly = friendlyThreadError(error, threadId);
      if (lockError) friendly.code = 'codex-lock-busy';
      throw friendly;
    }

    if (signal?.aborted) throw new Fault(499, String(signal.reason || '执行已中止'));
    emitLine({ type: 'thread.started', thread_id: threadId });
    const { text } = await executeTurnOnThread(activeClient, {
      execThreadId: threadId, workdir, prompt, model, effort, timeoutMs, idleTimeoutMs, timeoutStatus, onEvent, signal,
    });
    return { text, cliSession: threadId };
  }

  async function close() {
    const target = client;
    client = null;
    if (target) await target.close().catch(() => {});
  }

  return { runCodexTurn, close };
}
