import { Fault } from './store.mjs';
import { AUTO_CLI_SESSION } from './cli-adapters.mjs';
import { createCodexBridgeRunner } from './codex-bridge-runner.mjs';

/**
 * Codex 统一执行总线（桥接与 Agent 会话直聊共用）：
 * - 共享一个惰性创建的常驻 app-server runner，引用计数归零（无桥接租约且无在途轮次）时关闭子进程；
 * - 按真实 Codex 线程 ID（非 auto）做跨通道互斥：同一线程同一时刻只允许一个轮次，避免桥接与直聊互抢写锁；
 * - 线程锁释放时通知订阅者（桥接借此立即 wake 消费因占用而暂缓领取的消息）。
 */
export function createCodexTurnBus({ env = process.env, runnerFactory = null } = {}) {
  let runner = null;
  let bridgeLeases = 0;
  let inFlightCalls = 0;
  const threadLocks = new Map();
  const idleListeners = new Set();

  const isRealThread = id => Boolean(id) && id !== AUTO_CLI_SESSION;
  const elapsedSeconds = info => Math.max(0, Math.round((Date.now() - info.startedAt) / 1000));

  function ensureRunner() {
    if (!runner) runner = runnerFactory ? runnerFactory() : createCodexBridgeRunner({ env });
    return runner;
  }

  function busyInfo(cliSession) {
    if (!isRealThread(cliSession)) return null;
    return threadLocks.get(cliSession) || null;
  }

  function busyError(cliSession, info = busyInfo(cliSession)) {
    if (!info) return null;
    const shortId = String(cliSession).slice(0, 8);
    const seconds = elapsedSeconds(info);
    const code = 'chat-busy';
    if (info.source === 'bridge') {
      const err = new Fault(409, 'Codex 会话 ' + shortId + ' 正在由「Agent 团队」CLI 桥接执行任务（已运行 ' + seconds + ' 秒）。为避免抢占写锁，本次未启动；请等桥接完成后再发送。');
      err.code = code; return err;
    }
    const err = new Fault(409, 'Codex 会话 ' + shortId + ' 正在执行另一条直聊消息（已运行 ' + seconds + ' 秒）。请等其完成或在对应会话点击「打断」后再发送。');
    err.code = code; return err;
  }

  function acquireThread(cliSession, { source = 'chat', label = '' } = {}) {
    if (!isRealThread(cliSession)) return null;
    const existing = threadLocks.get(cliSession);
    if (existing) throw busyError(cliSession, existing);
    const record = { source, label, startedAt: Date.now(), token: {} };
    threadLocks.set(cliSession, record);
    return { cliSession, token: record.token };
  }

  function releaseThread(lock) {
    if (!lock) return;
    const current = threadLocks.get(lock.cliSession);
    if (!current || current.token !== lock.token) return;
    threadLocks.delete(lock.cliSession);
    for (const fn of idleListeners) { try { fn(lock.cliSession); } catch {} }
  }

  async function closeRunnerIfIdle() {
    if (bridgeLeases > 0 || inFlightCalls > 0 || !runner) return;
    const target = runner;
    runner = null;
    await target.close().catch(() => {});
  }

  function acquireBridgeLease() {
    bridgeLeases += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      bridgeLeases = Math.max(0, bridgeLeases - 1);
      if (bridgeLeases === 0) closeRunnerIfIdle();
    };
  }

  async function runTurn({
    bin, cliSession, workdir, prompt, threadTitle, timeoutMs, idleTimeoutMs = 0,
    signal, onEvent, source = 'chat', label = '', contextFallback = '', lockStrategy,
    model = '', effort = '', queueTimeoutMs = 0, onLockWait = null, skipLockWaitSignal = null,
  }) {
    // 同步获取锁，保证同一线程的检查与占用之间无 await 穿插
    const lock = acquireThread(cliSession, { source, label });
    inFlightCalls += 1;
    try {
      return await ensureRunner().runCodexTurn({
        bin, cliSession, workdir, prompt, threadTitle: threadTitle || label,
        timeoutMs, idleTimeoutMs,
        timeoutStatus: 504,
        signal, onEvent, contextFallback, lockStrategy, model, effort,
        queueTimeoutMs, onLockWait, skipLockWaitSignal,
      });
    } finally {
      inFlightCalls -= 1;
      releaseThread(lock);
      closeRunnerIfIdle();
    }
  }

  function onThreadIdle(fn) {
    idleListeners.add(fn);
    return () => idleListeners.delete(fn);
  }

  async function close() {
    bridgeLeases = 0;
    const target = runner;
    runner = null;
    if (target) await target.close().catch(() => {});
  }

  return {
    runTurn,
    acquireBridgeLease,
    isThreadBusy: cliSession => busyInfo(cliSession),
    busyError,
    onThreadIdle,
    close,
    debugState: () => ({
      bridgeLeases,
      inFlightCalls,
      lockedThreads: [...threadLocks.keys()],
      hasRunner: Boolean(runner),
    }),
  };
}
