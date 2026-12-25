const TASK_COLS = 'id,context_id,session_id,kind,state,input_text,output_text,error,meta,created_at,updated_at';
const AGENT_COLS = 'url,name,card_json,icon_url,logo_cached,created_at,updated_at';

export function createA2aStore(ctx) {
  const { all, one, write } = ctx;
  const taskObj = row => row && ({ ...row, meta: (() => { try { return row.meta ? JSON.parse(row.meta) : null; } catch { return null; } })() });
  const agentObj = row => row && ({ ...row, card: (() => { try { return JSON.parse(row.card_json); } catch { return null; } })() });
  return {
    upsertA2aTask(data) {
      const now = Date.now();
      write(
        `INSERT INTO mw_a2a_task(id,context_id,session_id,kind,state,input_text,output_text,error,meta,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET state=excluded.state,output_text=excluded.output_text,error=excluded.error,
           session_id=COALESCE(excluded.session_id,mw_a2a_task.session_id),meta=COALESCE(excluded.meta,mw_a2a_task.meta),updated_at=excluded.updated_at`,
        data.id, data.contextId || null, data.sessionId || null, data.kind || 'chat', data.state || 'submitted',
        String(data.inputText ?? ''), String(data.outputText ?? ''), data.error || null,
        data.meta ? JSON.stringify(data.meta) : null, data.createdAt || now, now,
      );
      return taskObj(one(`SELECT ${TASK_COLS} FROM mw_a2a_task WHERE id=?`, data.id));
    },
    getA2aTask(id) {
      return taskObj(one(`SELECT ${TASK_COLS} FROM mw_a2a_task WHERE id=?`, id));
    },
    listA2aTasks({ limit = 50 } = {}) {
      return all(`SELECT ${TASK_COLS} FROM mw_a2a_task ORDER BY created_at DESC LIMIT ?`, Math.min(200, Math.max(1, Number(limit) || 50))).map(taskObj);
    },
    saveA2aAgent({ url, name, card, iconUrl }) {
      const now = Date.now();
      write(
        `INSERT INTO mw_a2a_agent(url,name,card_json,icon_url,logo_cached,created_at,updated_at)
         VALUES (?,?,?,?,0,?,?)
         ON CONFLICT(url) DO UPDATE SET name=excluded.name,card_json=excluded.card_json,icon_url=excluded.icon_url,updated_at=excluded.updated_at`,
        url, name, JSON.stringify(card || {}), iconUrl || null, now, now,
      );
      return agentObj(one(`SELECT ${AGENT_COLS} FROM mw_a2a_agent WHERE url=?`, url));
    },
    markA2aAgentLogo(url, cached) {
      write('UPDATE mw_a2a_agent SET logo_cached=?,updated_at=? WHERE url=?', cached ? 1 : 0, Date.now(), url);
    },
    listA2aAgents() {
      return all(`SELECT ${AGENT_COLS} FROM mw_a2a_agent ORDER BY name,url`).map(agentObj);
    },
    removeA2aAgent(url) {
      write('DELETE FROM mw_a2a_agent WHERE url=?', url);
      return true;
    },
  };
}
