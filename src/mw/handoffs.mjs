import { randomUUID } from 'node:crypto';

const COLS = 'id,from_session,from_label,target_kind,target_ref,target_label,target_agent_type,target_session,body,workdir,doc_paths,doc_path,include_context,need_receipt,inject_cli,status,reply,error,created_at,finished_at';
const cleanDocPaths = list => (Array.isArray(list) ? list : []).filter(x => typeof x === 'string' && x.trim()).map(x => x.trim()).slice(0, 20);

export function createHandoffs(ctx) {
  const { all, one, write } = ctx;
  const wtKey = id => `handoff_worktree:${id}`;
  const rowToObj = row => row && ({
    ...row,
    doc_paths: (() => { try { return JSON.parse(row.doc_paths || '[]'); } catch { return []; } })(),
    include_context: Boolean(row.include_context),
    need_receipt: Boolean(row.need_receipt),
    inject_cli: Boolean(row.inject_cli),
  });
  return {
    createHandoffRecord(data) {
      const id = data?.id || randomUUID();
      const now = Date.now();
      write(
        `INSERT INTO mw_handoff(id,from_session,from_label,target_kind,target_ref,target_label,target_agent_type,target_session,body,workdir,doc_paths,include_context,need_receipt,inject_cli,status,created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'running', ?)`,
        id, data.fromSessionId, String(data.fromLabel || ''), data.targetKind, String(data.targetRef || ''),
        String(data.targetLabel || ''), data.targetAgentType || null, data.targetSessionId || null,
        String(data.body || ''), data.workdir || null, JSON.stringify(cleanDocPaths(data.docPaths)),
        data.includeContext === false ? 0 : 1, data.needReceipt === false ? 0 : 1, data.injectCli ? 1 : 0, now,
      );
      return rowToObj(one(`SELECT ${COLS} FROM mw_handoff WHERE id=?`, id));
    },
    updateHandoffRecord(id, patch = {}) {
      const fields = [];
      const args = [];
      const set = (col, val) => { fields.push(col + '=?'); args.push(val); };
      if (patch.status !== undefined) set('status', patch.status);
      if (patch.workdir !== undefined) set('workdir', patch.workdir);
      if (patch.docPath !== undefined) set('doc_path', patch.docPath);
      if (patch.targetSessionId !== undefined) set('target_session', patch.targetSessionId);
      if (patch.reply !== undefined) set('reply', patch.reply);
      if (patch.error !== undefined) set('error', patch.error);
      if (patch.status && patch.status !== 'running') set('finished_at', Date.now());
      if (fields.length) write(`UPDATE mw_handoff SET ${fields.join(',')} WHERE id=?`, ...args, id);
      return rowToObj(one(`SELECT ${COLS} FROM mw_handoff WHERE id=?`, id));
    },
    setHandoffWorktreeInfo(id, info) {
      write('INSERT INTO mw_setting(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', wtKey(String(id)), JSON.stringify(info || null));
      return info || null;
    },
    getHandoffWorktreeInfo(id) {
      const raw = one('SELECT value FROM mw_setting WHERE key=?', wtKey(String(id)))?.value;
      if (!raw) return null;
      try { return JSON.parse(raw); } catch { return null; }
    },
    getHandoff(id) {
      return rowToObj(one(`SELECT ${COLS} FROM mw_handoff WHERE id=?`, id));
    },
    listHandoffs({ sessionId, limit = 50 } = {}) {
      const lim = Math.min(200, Math.max(1, Number(limit) || 50));
      if (sessionId) {
        return all(`SELECT ${COLS} FROM mw_handoff WHERE from_session=? OR target_session=? ORDER BY created_at DESC LIMIT ?`, sessionId, sessionId, lim).map(rowToObj);
      }
      return all(`SELECT ${COLS} FROM mw_handoff ORDER BY created_at DESC LIMIT ?`, lim).map(rowToObj);
    },
  };
}
