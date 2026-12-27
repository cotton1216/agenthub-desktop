import { randomUUID } from 'node:crypto';

/**
 * Hub 自建定时任务（mw_scheduled_task）数据访问层。
 * 只负责 SQL 存取与单飞占位，业务校验与 RRULE 计算放在上层 automation-service。
 */
export function createScheduledTasks(ctx) {
  const { one, all, write } = ctx;

  const api = {
    listScheduledTasks() {
      return all('SELECT * FROM mw_scheduled_task ORDER BY enabled DESC, created_at DESC, rowid DESC');
    },

    getScheduledTask(id) {
      return one('SELECT * FROM mw_scheduled_task WHERE id=?', String(id || '')) || null;
    },

    listDueScheduledTasks(nowMs, limit = 5) {
      return all(
        'SELECT * FROM mw_scheduled_task WHERE enabled=1 AND next_run_at IS NOT NULL AND next_run_at<=? ORDER BY next_run_at ASC LIMIT ?',
        nowMs,
        Math.max(1, Math.min(50, limit)),
      );
    },

    insertScheduledTask(data) {
      const id = randomUUID();
      write(
        `INSERT INTO mw_scheduled_task(id,title,session_id,agent_type,body,rrule,enabled,next_run_at,last_run_at,last_status,last_message,created_at,updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        id,
        data.title,
        data.sessionId,
        data.agentType || '',
        data.body,
        data.rrule,
        data.enabled ? 1 : 0,
        data.nextRunAt ?? null,
        null,
        '',
        '',
        data.now,
        data.now,
      );
      return api.getScheduledTask(id);
    },

    updateScheduledTask(id, patch = {}) {
      const cur = api.getScheduledTask(id);
      if (!cur) return null;
      const next = {
        title: patch.title !== undefined ? patch.title : cur.title,
        session_id: patch.sessionId !== undefined ? patch.sessionId : cur.session_id,
        agent_type: patch.agentType !== undefined ? patch.agentType : cur.agent_type,
        body: patch.body !== undefined ? patch.body : cur.body,
        rrule: patch.rrule !== undefined ? patch.rrule : cur.rrule,
        enabled: patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : cur.enabled,
        next_run_at: patch.nextRunAt !== undefined ? patch.nextRunAt : cur.next_run_at,
        updated_at: patch.now ?? cur.updated_at,
      };
      write(
        `UPDATE mw_scheduled_task SET title=?, session_id=?, agent_type=?, body=?, rrule=?, enabled=?, next_run_at=?, updated_at=? WHERE id=?`,
        next.title, next.session_id, next.agent_type, next.body, next.rrule, next.enabled, next.next_run_at, next.updated_at, id,
      );
      return api.getScheduledTask(id);
    },

    /** 乐观锁抢占本次到期触发，避免并发 tick 重复投递 */
    claimDueScheduledTask(id, expectedNextRunAt, nextRunAt) {
      const res = write(
        'UPDATE mw_scheduled_task SET next_run_at=? WHERE id=? AND enabled=1 AND next_run_at=?',
        nextRunAt,
        String(id),
        expectedNextRunAt,
      );
      return Number(res?.changes || 0) === 1;
    },

    recordScheduledTaskResult(id, { lastRunAt = null, lastStatus = '', lastMessage = '', disable = false, nextRunAt } = {}) {
      const cur = api.getScheduledTask(id);
      if (!cur) return null;
      write(
        `UPDATE mw_scheduled_task SET last_run_at=?, last_status=?, last_message=?,
           enabled=?, next_run_at=? WHERE id=?`,
        lastRunAt ?? cur.last_run_at,
        String(lastStatus || '').slice(0, 32),
        String(lastMessage || '').slice(0, 300),
        disable ? 0 : cur.enabled,
        disable ? null : (nextRunAt !== undefined ? nextRunAt : cur.next_run_at),
        String(id),
      );
      return api.getScheduledTask(id);
    },

    deleteScheduledTask(id) {
      const res = write('DELETE FROM mw_scheduled_task WHERE id=?', String(id || ''));
      return Number(res?.changes || 0) > 0;
    },
  };
  return api;
}
