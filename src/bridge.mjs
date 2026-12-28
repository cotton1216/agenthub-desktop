import { Fault } from './store.mjs';
import { AUTO_CLI_SESSION, bridgePrompt, resolveCli, runCliTurn } from './cli-adapters.mjs';
import { createCodexBridgeRunner } from './codex-bridge-runner.mjs';
import { hubEnv } from './env-compat.mjs';

const MAX_REPLY_LENGTH = 3000;
const DEFAULT_POLL_MS = 500;

function clipReply(text) {
  if (text.length <= MAX_REPLY_LENGTH) return text;
  const suffix = '\n…（内容过长已截断）';
  return text.slice(0, MAX_REPLY_LENGTH - suffix.length) + suffix;
}

export function createBridge({
  mw, env = process.env, runTurn = null, resolve = resolveCli,
  codexRunTurn = null,
  codexBus = null,
  pollMs = DEFAULT_POLL_MS,
  timeoutMs = Number(hubEnv('AGENTHUB_BRIDGE_TIMEOUT_MS', env)) > 0 ? Number(hubEnv('AGENTHUB_BRIDGE_TIMEOUT_MS', env)) : 10 * 60_000,
}) {
  let defaultCodexRunner = null;
  let bridgeLeaseRelease = null;
  let offBusIdle = null;
  const codexRunnerTurn = () => {
    if (codexRunTurn) return codexRunTurn;
    if (!defaultCodexRunner) defaultCodexRunner = createCodexBridgeRunner({ env });
    return defaultCodexRunner.runCodexTurn;
  };
  const runnerFor = adapter => {
    if (runTurn) return runTurn;
    if (adapter === 'codex' && hubEnv('AGENTHUB_CODEX_TRANSPORT', env) !== 'exec') {
      if (codexBus) return args => codexBus.runTurn({ ...args, source: 'bridge', label: args.threadTitle || '' });
      return codexRunnerTurn();
    }
    return runCliTurn;
  };
  let running = false;
  let timer = null;
  let after = 0;
  let pendingWake = false;
  let ticking = false;
  const active = new Map();

  const sameBinding = (task, current) => Boolean(current) &&
    current.adapter === task.binding.adapter &&
    current.cliSession === task.binding.cliSession &&
    current.workdir === task.binding.workdir;

  async function execute(task, controller) {
    try {
      const bin = resolve(task.binding.adapter, env);
      const runner = runnerFor(task.binding.adapter);
      const result = await runner({
        adapter: task.binding.adapter,
        bin,
        cliSession: task.binding.cliSession,
        workdir: task.binding.workdir,
        prompt: bridgePrompt(task),
        threadTitle: 'AH · ' + (task.binding.name || '会话'),
        env,
        timeoutMs,
        signal: controller.signal,
      });
      const raw = typeof result === 'string' ? result : result?.text;
      const createdSession = typeof result === 'string' ? null : result?.cliSession;
      if (task.binding.cliSession === AUTO_CLI_SESSION) {
        if (!createdSession || createdSession === AUTO_CLI_SESSION) {
          throw new Fault(502, '自动新建 CLI 会话未返回有效会话 ID，未回写');
        }
        mw.persistAutoCliSession({ session: task.recipient, cliSession: createdSession });
        const current = mw.cliBinding({ session: task.recipient });
        if (!current || current.adapter !== task.binding.adapter || current.workdir !== task.binding.workdir ||
            (current.cliSession !== createdSession && current.cliSession !== AUTO_CLI_SESSION)) {
          throw new Fault(409, 'CLI 绑定已变更，回复未回写');
        }
        task.binding = { ...task.binding, cliSession: current.cliSession };
      }
      const body = clipReply(String(raw ?? '').trim());
      if (!body) throw new Fault(502, 'CLI 没有返回文本，未回写');
      if (controller.signal.aborted) throw new Fault(502, controller.signal.reason || '桥接已停止，执行被中断');
      if (!sameBinding(task, mw.cliBinding({ session: task.recipient }))) {
        throw new Fault(409, 'CLI 绑定已变更，回复未回写');
      }
      const identity = mw.identity(task.recipient);
      if (task.thread_id) {
        mw.threadSend({
          id: task.space,
          thread: task.thread_id,
          request: 'bridge-' + task.inbox,
          body,
          mentions: [],
        }, identity.user);
        mw.acknowledgeThread(identity.user, task.inbox);
      } else if (!mw.bridgeDirectReplySent(task, body)) {
        mw.sessionMessage(identity, { to: task.sender ?? null, body });
      }
      mw.bridgeDone({ inbox: task.inbox, session: task.recipient });
    } catch (error) {
      const message = controller.signal.aborted
        ? (controller.signal.reason || '桥接已停止，执行被中断')
        : (error instanceof Fault ? error.message : 'CLI 执行异常，未回写');
      try {
        // 解除绑定后旧任务不应再留下失败回执。
        if (mw.cliBinding({ session: task.recipient })) {
          mw.bridgeFail({ inbox: task.inbox, session: task.recipient, error: message });
          if (!controller.signal.aborted) mw.addNotice?.({ kind: 'error', source: 'bridge', title: 'CLI 桥接消息执行失败', body: message });
        }
      } catch {}
    }
  }

  function schedule(delay) {
    clearTimeout(timer);
    timer = setTimeout(() => { timer = null; tick(); }, delay);
    timer.unref?.();
  }

  function launch(task) {
    const controller = new AbortController();
    const job = { controller };
    active.set(task.recipient, job);
    job.promise = execute(task, controller).finally(() => {
      if (active.get(task.recipient) === job) active.delete(task.recipient);
      wake();
    });
  }

  function tick() {
    if (!running || ticking) return;
    ticking = true;
    try {
      for (const binding of mw.cliBindings()) {
        if (!running || active.has(binding.session)) continue;
        // 直聊占用同一 Codex 线程时暂缓 claim（不计失败、不标 running），待直聊释放后 wake 立即续投
        if (binding.adapter === 'codex' && codexBus && hubEnv('AGENTHUB_CODEX_TRANSPORT', env) !== 'exec' && codexBus.isThreadBusy(binding.cliSession)) continue;
        let task;
        try { task = mw.bridgeClaim({ session: binding.session, after }); }
        catch (error) { console.error('无法领取 CLI 桥接消息', error); continue; }
        if (task) launch(task);
      }
    } finally {
      ticking = false;
      if (!running) return;
      if (pendingWake) { pendingWake = false; schedule(0); }
      else schedule(pollMs);
    }
  }

  function wake() {
    if (!running) return;
    if (ticking) { pendingWake = true; return; }
    schedule(0);
  }

  function start() {
    if (running) return status();
    if (!mw.bridgeHasBindings()) throw new Fault(409, '请先为至少一个会话绑定 CLI 会话');
    for (const binding of mw.cliBindings()) resolve(binding.adapter, env);
    mw.bridgeRecoverStale();
    after = mw.bridgeMaxInboxSeq();
    running = true;
    if (codexBus) {
      if (!bridgeLeaseRelease) bridgeLeaseRelease = codexBus.acquireBridgeLease();
      if (!offBusIdle) offBusIdle = codexBus.onThreadIdle(() => { if (running) wake(); });
    }
    wake();
    return status();
  }

  async function stop() {
    running = false;
    clearTimeout(timer);
    timer = null;
    pendingWake = false;
    const jobs = [...active.values()];
    for (const job of jobs) job.controller.abort('桥接已停止，执行被中断');
    if (jobs.length) await Promise.allSettled(jobs.map(job => job.promise));
    bridgeLeaseRelease?.(); bridgeLeaseRelease = null;
    offBusIdle?.(); offBusIdle = null;
    if (defaultCodexRunner) {
      const runner = defaultCodexRunner;
      defaultCodexRunner = null;
      await runner.close();
    }
    return status();
  }

  function cancel(session, reason = 'CLI 绑定已变更，执行被中断') {
    active.get(session)?.controller.abort(reason);
  }

  function status() {
    return { running, active: [...active.keys()] };
  }

  return { start, stop, wake, cancel, status };
}
