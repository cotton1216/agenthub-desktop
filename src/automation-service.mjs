import { Fault } from './store.mjs';
import { buildHubRruleFromSchedule, describeRrule, nextRunFromRrule, scheduleFromRrule } from './schedule-rrule.mjs';
import { defaultCodexHome, getCodexAutomation, listCodexAutomations, setCodexAutomationStatus } from './automations-codex.mjs';

export const HUB_SENDABLE_AGENT_TYPES = new Set(['codex', 'doubao', 'ruyi']);
const UUID_ONLY = /^[0-9a-fA-F-]{36}$/;

/**
 * 统一调度服务：管理 Codex 原生定时（只开关与查看）+ Hub 自建通用定时任务（CRUD/启停/立即执行/定时投递）。
 */
export function createAutomationService({
  mw,
  agentChat,
  codexHome = defaultCodexHome(),
  now = () => Date.now(),
  intervalMs = 10_000,
  overdueGraceMs = 10 * 60_000,
  logger = console,
} = {}) {
  let timer = null;
  let startupTimer = null;
  const runningTasks = new Map();

  const sessionLookup = threadId => {
    try { return mw.findAgentSessionByExternal({ externalId: threadId }); } catch { return null; }
  };

  function getSessionDetail(sessionId) {
    try { return mw.agentSession({ id: String(sessionId || '') }); } catch { return null; }
  }

  function normalizeScheduleInput(data) {
    if (data?.schedule && typeof data.schedule === 'object') {
      const rrule = buildHubRruleFromSchedule(data.schedule);
      return rrule;
    }
    if (typeof data?.rrule === 'string' && data.rrule.trim()) {
      // 兼容直接传 RRULE 字符串（也走严格 schedule 重建，防任意文本）
      const parsed = scheduleFromRrule(data.rrule);
      const canonical = buildHubRruleFromSchedule(parsed);
      return canonical;
    }
    return buildHubRruleFromSchedule({ freq: 'MINUTELY', interval: 30 });
  }

  function validateHubPayload(data, existing = null) {
    const title = String(data?.title ?? existing?.title ?? '').trim().slice(0, 120);
    if (!title) throw new Fault(400, '请填写任务名称');
    const sessionId = String(data?.sessionId ?? existing?.session_id ?? '').trim().slice(0, 200);
    if (!sessionId) throw new Fault(400, '请选择目标会话');
    const detail = getSessionDetail(sessionId);
    const session = detail?.session;
    if (!session) throw new Fault(400, '所选目标会话不存在或已被删除');
    if (!HUB_SENDABLE_AGENT_TYPES.has(session.agent_type)) {
      throw new Fault(400, '该会话类型暂不支持定时发送（支持 Codex、豆包、如意会话）');
    }
    const body = String(data?.body ?? existing?.body ?? '').trim().slice(0, 10000);
    if (!body) throw new Fault(400, '请填写定时发送的指令内容');
    let rrule;
    try {
      rrule = data?.schedule || data?.rrule
        ? normalizeScheduleInput(data)
        : (existing ? existing.rrule : buildHubRruleFromSchedule({ freq: 'MINUTELY', interval: 30 }));
    } catch (error) {
      throw new Fault(400, error?.message || '周期规则无效');
    }
    const enabled = data?.enabled !== undefined ? Boolean(data.enabled) : Boolean(existing?.enabled ?? true);
    return { title, sessionId, agentType: session.agent_type, body, rrule, enabled };
  }

  function decorateHub(row) {
    const detail = getSessionDetail(row.session_id);
    const session = detail?.session || null;
    return {
      source: 'hub',
      id: row.id,
      title: row.title,
      name: row.title,
      body: row.body,
      prompt: row.body,
      sessionId: row.session_id,
      sessionTitle: session?.title || '',
      targetExists: Boolean(session),
      agentType: row.agent_type || session?.agent_type || '',
      enabled: Boolean(row.enabled),
      rrule: row.rrule,
      schedule: scheduleFromRrule(row.rrule),
      scheduleText: describeRrule(row.rrule),
      lastRunAt: row.last_run_at || null,
      nextRunAt: row.next_run_at || null,
      lastStatus: row.last_status || '',
      lastMessage: row.last_message || '',
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  function computeNext(rrule, fromMs, anchorMs = null) {
    return nextRunFromRrule(rrule, fromMs, { anchorMs }) || fromMs + 3_600_000;
  }

  async function executeHubTask(task, { manual = false } = {}) {
    if (runningTasks.has(task.id)) {
      return { ok: false, busy: true, message: '该任务正在执行中，请稍候' };
    }
    const promise = (async () => {
      try {
        const detail = getSessionDetail(task.session_id);
        const session = detail?.session;
        if (!session) {
          const msg = '目标会话已删除，任务已自动暂停';
          const updated = mw.recordScheduledTaskResult(task.id, { lastStatus: 'error', lastMessage: msg, disable: true });
          return { ok: false, message: msg, task: updated ? decorateHub(updated) : null };
        }
        if (!HUB_SENDABLE_AGENT_TYPES.has(session.agent_type)) {
          const msg = '会话类型不支持直接通信，任务已自动暂停';
          const updated = mw.recordScheduledTaskResult(task.id, { lastStatus: 'error', lastMessage: msg, disable: true });
          return { ok: false, message: msg, task: updated ? decorateHub(updated) : null };
        }
        const res = await agentChat.sendMessage({ id: task.session_id, body: task.body, queue: true });
        const queued = Boolean(res?.queued);
        const msg = queued ? '会话忙碌，已自动加入发送队列' : (manual ? '立即执行成功，指令已发送' : '定时指令已自动发送');
        const updated = mw.recordScheduledTaskResult(task.id, {
          lastRunAt: now(), lastStatus: queued ? 'queued' : 'sent', lastMessage: msg,
        });
        return { ok: true, queued, message: msg, task: updated ? decorateHub(updated) : null };
      } catch (error) {
        const msg = String(error?.message || '定时发送失败').slice(0, 200);
        const updated = mw.recordScheduledTaskResult(task.id, {
          lastRunAt: now(), lastStatus: 'error', lastMessage: msg,
        });
        return { ok: false, message: msg, task: updated ? decorateHub(updated) : null };
      }
    })();
    runningTasks.set(task.id, promise);
    try { return await promise; } finally { runningTasks.delete(task.id); }
  }

  async function tickOnce() {
    const t = now();
    const due = mw.listDueScheduledTasks(t, 5);
    for (const task of due) {
      const nextRun = computeNext(task.rrule, t, task.created_at);
      if (!mw.claimDueScheduledTask(task.id, task.next_run_at, nextRun)) continue;
      if (t - Number(task.next_run_at) > overdueGraceMs) {
        mw.recordScheduledTaskResult(task.id, {
          lastStatus: 'skipped',
          lastMessage: '桌面休眠或离线错过触发，已自动顺延到下一次',
        });
        continue;
      }
      await executeHubTask(task);
    }
    return due.length;
  }

  return {
    listAll() {
      const t = now();
      return {
        now: t,
        codex: listCodexAutomations({ codexHome, sessionLookup, nowMs: t }),
        hub: mw.listScheduledTasks().map(decorateHub),
      };
    },

    listTargetSessions(data = {}) {
      const query = String(data?.query || '').trim().slice(0, 100);
      let list = [];
      try {
        const res = mw.agentSessions({ query, agentType: 'all' });
        list = Array.isArray(res?.sessions) ? res.sessions : (Array.isArray(res) ? res : []);
      } catch {
        list = [];
      }
      return {
        rows: list
          .filter(s => HUB_SENDABLE_AGENT_TYPES.has(s.agent_type))
          .slice(0, 100)
          .map(s => ({
            id: s.id,
            title: s.title || s.id,
            agentType: s.agent_type,
            externalId: s.external_id || '',
          })),
      };
    },

    setCodexEnabled(data = {}) {
      const id = String(data?.id || '');
      if (!UUID_ONLY.test(id)) throw new Fault(400, '无效的 Codex 任务 ID');
      try {
        const item = setCodexAutomationStatus({
          id,
          status: data?.enabled ? 'ACTIVE' : 'PAUSED',
          codexHome,
          sessionLookup,
          nowMs: now(),
        });
        return { ok: true, item };
      } catch (error) {
        throw new Fault(error?.status || 400, error?.message || '切换 Codex 定时任务失败');
      }
    },

    getCodexById(id) {
      return getCodexAutomation(id, { codexHome, sessionLookup, nowMs: now() });
    },

    createHub(data = {}) {
      const v = validateHubPayload({ ...data, enabled: data?.enabled !== undefined ? data.enabled : true });
      const t = now();
      const nextRunAt = v.enabled ? computeNext(v.rrule, t, t) : null;
      const row = mw.insertScheduledTask({ ...v, nextRunAt, now: t });
      return { ok: true, task: decorateHub(row) };
    },

    updateHub(data = {}) {
      const id = String(data?.id || '');
      const existing = mw.getScheduledTask(id);
      if (!existing) throw new Fault(404, '定时任务不存在');
      const v = validateHubPayload(data, existing);
      const t = now();
      const scheduleChanged = v.rrule !== existing.rrule;
      const nextRunAt = v.enabled ? computeNext(v.rrule, t, scheduleChanged ? t : existing.created_at) : null;
      const row = mw.updateScheduledTask(id, { ...v, nextRunAt, now: t });
      return { ok: true, task: decorateHub(row) };
    },

    toggleHub(data = {}) {
      const id = String(data?.id || '');
      const existing = mw.getScheduledTask(id);
      if (!existing) throw new Fault(404, '定时任务不存在');
      const enabled = Boolean(data?.enabled);
      const t = now();
      const nextRunAt = enabled ? computeNext(existing.rrule, t, t) : null;
      const row = mw.updateScheduledTask(id, { enabled, nextRunAt, now: t });
      return { ok: true, task: decorateHub(row) };
    },

    deleteHub(data = {}) {
      const id = String(data?.id || '');
      const ok = mw.deleteScheduledTask(id);
      if (!ok) throw new Fault(404, '定时任务不存在或已删除');
      return { ok: true, deleted: true, id };
    },

    async runNowHub(data = {}) {
      const id = String(data?.id || '');
      const existing = mw.getScheduledTask(id);
      if (!existing) throw new Fault(404, '定时任务不存在');
      return executeHubTask(existing, { manual: true });
    },

    tickOnce,
    start() {
      if (timer) return;
      startupTimer = setTimeout(() => { tickOnce().catch(e => logger.warn?.('[automations] tick 异常', e?.message)); }, 8000);
      startupTimer.unref?.();
      timer = setInterval(() => { tickOnce().catch(e => logger.warn?.('[automations] tick 异常', e?.message)); }, intervalMs);
      timer.unref?.();
    },
    stop() {
      if (startupTimer) { clearTimeout(startupTimer); startupTimer = null; }
      if (timer) { clearInterval(timer); timer = null; }
    },
  };
}
