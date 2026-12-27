import { randomUUID } from 'node:crypto';

const COLS = 'id,session_id,body,workdir,attachments_json,user_kind,user_meta_json,status,error,created_at,started_at,finished_at';

export function createSendQueue(ctx) {
  const { all, one, write } = ctx;
  const rowToObj = row => row && ({ ...row, attachments: (() => { try { return JSON.parse(row.attachments_json || '[]'); } catch { return []; } })() });

  return {
    enqueueAgentSend(data = {}) {
      const id = data.id || randomUUID();
      const now = Date.now();
      write(
        `INSERT INTO mw_agent_send_queue(id,session_id,body,workdir,attachments_json,user_kind,user_meta_json,status,created_at)
         VALUES (?,?,?,?,?,?,?, 'queued', ?)`,
        id, String(data.sessionId || ''), String(data.body || ''), data.workdir || null,
        JSON.stringify(Array.isArray(data.attachments) ? data.attachments.slice(0, 9) : []),
        data.userKind || null, data.userMeta && typeof data.userMeta === 'object' ? JSON.stringify(data.userMeta) : null, now,
      );
      const pos = Number(one("SELECT COUNT(*) AS c FROM mw_agent_send_queue WHERE session_id=? AND status='queued'", String(data.sessionId || ''))?.c || 1);
      return { ...rowToObj(one(`SELECT ${COLS} FROM mw_agent_send_queue WHERE id=?`, id)), position: pos };
    },
    nextQueuedSend(sessionId) {
      return rowToObj(one(`SELECT ${COLS} FROM mw_agent_send_queue WHERE session_id=? AND status='queued' ORDER BY created_at ASC, rowid ASC LIMIT 1`, sessionId));
    },
    markSendQueueStatus(id, status, error = null) {
      const now = Date.now();
      const startedAt = status === 'running' ? now : null;
      const finishedAt = ['done', 'failed', 'canceled'].includes(status) ? now : null;
      if (startedAt !== null) write(`UPDATE mw_agent_send_queue SET status=?,error=NULL,started_at=? WHERE id=?`, status, startedAt, id);
      else if (finishedAt !== null) write(`UPDATE mw_agent_send_queue SET status=?,error=?,finished_at=? WHERE id=?`, status, error ? String(error).slice(0, 1000) : null, finishedAt, id);
      else write(`UPDATE mw_agent_send_queue SET status=?,error=? WHERE id=?`, status, error ? String(error).slice(0, 1000) : null, id);
      return rowToObj(one(`SELECT ${COLS} FROM mw_agent_send_queue WHERE id=?`, id));
    },
    requeueSendQueueItem(id) {
      write(`UPDATE mw_agent_send_queue SET status='queued',error=NULL,started_at=NULL WHERE id=?`, id);
    },
    countQueuedAgentSends(sessionId) {
      return Number(one("SELECT COUNT(*) AS c FROM mw_agent_send_queue WHERE session_id=? AND status IN ('queued','running')", sessionId)?.c || 0);
    },
    listAgentSendQueue({ sessionId, limit = 30 } = {}) {
      const lim = Math.min(100, Math.max(1, Number(limit) || 30));
      const rows = sessionId
        ? all(`SELECT ${COLS} FROM mw_agent_send_queue WHERE session_id=? AND (status IN ('queued','running') OR finished_at > ?) ORDER BY created_at DESC LIMIT ?`, sessionId, Date.now() - 10 * 60_000, lim)
        : all(`SELECT ${COLS} FROM mw_agent_send_queue WHERE status IN ('queued','running') OR finished_at > ? ORDER BY created_at DESC LIMIT ?`, Date.now() - 10 * 60_000, lim);
      return rows.map(rowToObj);
    },
    cancelAgentSendQueue(id) {
      write("UPDATE mw_agent_send_queue SET status='canceled',finished_at=? WHERE id=? AND status='queued'", Date.now(), id);
      return rowToObj(one(`SELECT ${COLS} FROM mw_agent_send_queue WHERE id=?`, id));
    },
    recoverInterruptedSendQueue() {
      write("UPDATE mw_agent_send_queue SET status='queued',started_at=NULL WHERE status='running'");
      return all("SELECT DISTINCT session_id FROM mw_agent_send_queue WHERE status='queued'").map(r => r.session_id);
    },
  };
}
