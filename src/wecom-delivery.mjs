import { Fault } from './store.mjs';

export function createWecomDelivery({ mw, agentChat, codexBus, intervalMs = 500, onChanged = () => {} } = {}) {
  let timer = null;
  let running = false;
  let ticking = false;
  const active = new Set();
  const activeJobs = new Set();

  async function deliver(item) {
    if (!mw.wecomClaimDelivery(item.seq)) return;
    active.add(item.sessionId);
    try {
      const text = `企业微信回复（消息 #${item.id}）\n原消息：${item.originalMessage}\n用户回复：${item.body}`;
      await agentChat.sendMessage({ id: item.sessionId, body: text,
        userKind: 'chat', userMeta: { source: 'wecom', messageId: item.id, replySeq: item.seq } });
      mw.wecomDeliveryStatus(item.seq, 'delivered');
      onChanged({ sessionId: item.sessionId, id: item.id, seq: item.seq });
    } catch (error) {
      // sendMessage may persist a local user row before it discovers an external writer lock.
      // Do not retry an ambiguous 409 or the reply could be injected twice.
      mw.wecomDeliveryStatus(item.seq, 'failed', error instanceof Fault ? error.message : 'Codex 会话投递失败');
    } finally { active.delete(item.sessionId); }
  }

  async function tick() {
    if (!running || ticking) return;
    ticking = true;
    try {
      const candidates = mw.wecomPendingDelivery();
      const selected = new Set();
      for (const item of candidates) {
        if (active.has(item.sessionId) || selected.has(item.sessionId)) continue;
        selected.add(item.sessionId);
        let session;
        try { session = mw.agentSession({ id: item.sessionId }).session; }
        catch {
          if (mw.wecomClaimDelivery(item.seq)) mw.wecomDeliveryStatus(item.seq, 'failed', '来源会话不存在');
          continue;
        }
        if (codexBus?.isThreadBusy(session.external_id) || agentChat.isBusy(item.sessionId)) continue;
        const job = deliver(item).catch(() => {
          try { mw.wecomDeliveryStatus(item.seq, 'failed', '投递过程异常，请检查会话状态'); } catch {}
        });
        activeJobs.add(job);
        void job.finally(() => activeJobs.delete(job));
      }
    } finally { ticking = false; }
  }
  function wake() {
    if (!running) return;
    void tick().catch(() => { /* Preserve queued records for the next tick. */ });
  }
  return {
    start() {
      if (running) return;
      mw.wecomRecoverDelivery();
      running = true;
      timer = setInterval(wake, intervalMs);
      timer.unref?.();
      wake();
    },
    async stop() {
      running = false;
      clearInterval(timer);
      timer = null;
      await Promise.allSettled([...activeJobs]);
    },
    wake,
    status: () => ({ running, activeSessions: [...active] }),
  };
}
