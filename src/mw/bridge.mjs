export function createBridgeStore(ctx, { now = Date.now } = {}) {
  const { all, one, write, tx, space, missing } = ctx;

  return {
    bridgeMaxInboxSeq() {
      return one('SELECT COALESCE(MAX(seq),0) AS seq FROM mw_message').seq;
    },
    bridgeHasBindings() {
      return Boolean(one('SELECT 1 AS ok FROM mw_cli_binding LIMIT 1'));
    },
    bridgeRecoverStale() {
      write("UPDATE mw_bridge_receipt SET status='failed', error=?, updated=? WHERE status='running'",
        '上次桥接执行中断，可点击重试', now());
      return true;
    },
    bridgeClaim({ session, after = 0 }) {
      return tx(() => {
        const binding = one(`SELECT b.session,b.adapter,b.cli_session AS cliSession,b.workdir,b.updated,
            s.space,s.name,s.agent,s.kind
          FROM mw_cli_binding b JOIN mw_session s ON s.id=b.session WHERE b.session=?`, session ?? null);
        if (!binding) return null;
        if (one("SELECT inbox FROM mw_bridge_receipt WHERE session=? AND status='running' LIMIT 1", session)) return null;
        const task = one(`SELECT m.seq AS inbox,m.space,m.sender,m.recipient,m.body,m.at,m.wp,m.phase,
            d.post AS post_id,p.thread AS thread_id,p.sender_label,t.title AS thread_title,
            COALESCE(ps.agent || ' / ' || ps.name, '我（本机操作者）') AS sender_label_direct
          FROM mw_message m
          LEFT JOIN mw_thread_delivery d ON d.inbox=m.seq
          LEFT JOIN mw_thread_post p ON p.seq=d.post
          LEFT JOIN mw_thread t ON t.id=p.thread
          LEFT JOIN mw_bridge_receipt r ON r.inbox=m.seq
          LEFT JOIN mw_session ps ON ps.id=m.sender
          WHERE m.space=? AND m.recipient=? AND (m.sender IS NULL OR m.sender<>m.recipient)
            AND (r.inbox IS NULL OR r.status='queued')
            AND (m.seq>? OR r.status='queued')
            AND (d.inbox IS NULL OR (d.target=m.recipient AND EXISTS(
              SELECT 1 FROM mw_thread_member tm WHERE tm.thread=p.thread AND tm.session=m.recipient)))
          ORDER BY m.seq LIMIT 1`, binding.space, session, after);
        if (!task) return null;
        if (one('SELECT inbox FROM mw_bridge_receipt WHERE inbox=?', task.inbox)) {
          write("UPDATE mw_bridge_receipt SET status='running',attempts=attempts+1,error=NULL,updated=? WHERE inbox=?",
            now(), task.inbox);
        } else {
          write("INSERT INTO mw_bridge_receipt(inbox,session,status,attempts,error,updated) VALUES (?,?,'running',1,NULL,?)",
            task.inbox, session, now());
        }
        return { ...task, binding };
      });
    },
    bridgeDone({ inbox, session }) {
      write("UPDATE mw_bridge_receipt SET status='done',error=NULL,updated=? WHERE inbox=? AND session=?",
        now(), inbox, session);
      return true;
    },
    bridgeFail({ inbox, session, error }) {
      tx(() => {
        const text = String(error ?? 'CLI 执行失败').slice(0, 500);
        if (one('SELECT inbox FROM mw_bridge_receipt WHERE inbox=?', inbox)) {
          write("UPDATE mw_bridge_receipt SET status='failed',error=?,updated=? WHERE inbox=? AND session=?",
            text, now(), inbox, session);
        } else {
          write("INSERT INTO mw_bridge_receipt(inbox,session,status,attempts,error,updated) VALUES (?,?,'failed',1,?,?)",
            inbox, session, text, now());
        }
      });
      return true;
    },
    bridgeRetry(data) {
      const { id } = space(data?.id);
      if (!one('SELECT id FROM mw_session WHERE space=? AND id=?', id, data.session ?? null)) throw missing();
      write("UPDATE mw_bridge_receipt SET status='queued',error=NULL,updated=? WHERE session=? AND status='failed'",
        now(), data.session);
      return true;
    },
    bridgeStatus(id) {
      space(id);
      return all(`SELECT r.session,
          SUM(CASE WHEN r.status='queued' THEN 1 ELSE 0 END) AS queued,
          SUM(CASE WHEN r.status='running' THEN 1 ELSE 0 END) AS running,
          SUM(CASE WHEN r.status='failed' THEN 1 ELSE 0 END) AS failed,
          (SELECT error FROM mw_bridge_receipt e WHERE e.session=r.session AND e.status='failed'
            ORDER BY e.updated DESC LIMIT 1) AS lastError
        FROM mw_bridge_receipt r JOIN mw_session s ON s.id=r.session
        WHERE s.space=? GROUP BY r.session`, id);
    },
    bridgeDirectReplySent(task, body) {
      return Boolean(one(`SELECT seq FROM mw_message m WHERE m.space=? AND m.sender=? AND m.recipient IS ?
          AND m.body=? AND m.seq>? AND NOT EXISTS (SELECT 1 FROM mw_thread_delivery d WHERE d.inbox=m.seq) LIMIT 1`,
      task.space, task.recipient, task.sender ?? null, body, task.inbox));
    },
  };
}
