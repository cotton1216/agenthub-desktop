/**
 * 本机正文全文搜索索引（借鉴 Orca aiVaultSearch 授权模型）：
 * - 默认 enabled=false；未获授权前绝不 new DatabaseSync 打开/创建索引文件，也绝不搜消息正文。
 * - 索引存放在独立的 SQLite 文件（默认与主库同目录的 session-body-index.sqlite），不写入主库。
 * - 使用 FTS5 trigram 分词支持中文/英文子串检索；仅索引聊天消息正文（kind='chat' 的用户/助手消息），工具输出不入索引。
 * - 关闭授权时关闭连接并删除独立索引文件，下次开启再重建。
 */
import { DatabaseSync } from 'node:sqlite';
import { existsSync, unlinkSync } from 'node:fs';

const SETTING_KEY = 'agent_body_index:enabled';

export function createBodySearchIndex({ indexFile, one, all, write, setting, setSetting, setSettingKey = SETTING_KEY } = {}) {
  let db = null;
  const enabled = () => setting(setSettingKey) === '1';

  function openDb() {
    if (!enabled()) throw Error('正文搜索索引未获授权');
    if (db) return db;
    const target = indexFile || ':memory:';
    const next = new DatabaseSync(target);
    next.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA busy_timeout=2000;
      CREATE TABLE IF NOT EXISTS idx_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS idx_row(rowid INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS idx_row_session ON idx_row(session_id);
      CREATE VIRTUAL TABLE IF NOT EXISTS body_fts USING fts5(body, tokenize='trigram');
    `);
    db = next;
    return db;
  }

  function closeDb({ removeFile = false } = {}) {
    if (db) { try { db.close(); } catch {} db = null; }
    if (removeFile && indexFile && indexFile !== ':memory:') {
      for (const suffix of ['', '-wal', '-shm']) {
        try { if (existsSync(indexFile + suffix)) unlinkSync(indexFile + suffix); } catch {}
      }
    }
  }

  const getMeta = (handle, key) => handle.prepare('SELECT value FROM idx_meta WHERE key=?').get(key)?.value;
  const setMeta = (handle, key, value) => handle.prepare('INSERT INTO idx_meta(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, String(value));

  function reindexSession(handle, sessionId) {
    const stale = handle.prepare('SELECT rowid FROM idx_row WHERE session_id=?').all(sessionId);
    const delFts = handle.prepare('DELETE FROM body_fts WHERE rowid=?');
    for (const r of stale) delFts.run(r.rowid);
    handle.prepare('DELETE FROM idx_row WHERE session_id=?').run(sessionId);
    const msgs = all(`SELECT body FROM mw_agent_message WHERE session=? AND kind='chat' AND role IN ('user','assistant') ORDER BY seq`, sessionId);
    const insRow = handle.prepare('INSERT INTO idx_row(session_id) VALUES (?)');
    const insFts = handle.prepare('INSERT INTO body_fts(rowid, body) VALUES (?, ?)');
    for (const m of msgs) {
      const body = String(m.body || '').trim();
      if (!body) continue;
      const info = insRow.run(sessionId);
      insFts.run(info.lastInsertRowid, body);
    }
  }

  /** 增量推进一批会话的索引；返回本批处理了多少个会话 */
  function tick(maxSessions = 20) {
    if (!enabled()) return 0;
    const handle = openDb();
    const lastId = Number(getMeta(handle, 'last_msg_id') || 0);
    const maxRow = one('SELECT MAX(id) AS m FROM mw_agent_message');
    const maxId = Number(maxRow?.m || 0);
    if (lastId >= maxId) return 0;
    const rows = all(`SELECT id, session FROM mw_agent_message WHERE id > ? AND kind='chat' ORDER BY id LIMIT 3000`, lastId);
    const batch = new Set();
    let coveredId = lastId;
    for (const row of rows) {
      const sid = String(row.session);
      if (!batch.has(sid)) {
        if (batch.size >= maxSessions) break;
        batch.add(sid);
      }
      coveredId = Number(row.id);
    }
    if (!batch.size) { setMeta(handle, 'last_msg_id', maxId); return 0; }
    handle.exec('BEGIN');
    try {
      for (const sid of batch) reindexSession(handle, sid);
      setMeta(handle, 'last_msg_id', Math.max(lastId, coveredId));
      handle.exec('COMMIT');
    } catch (e) {
      handle.exec('ROLLBACK');
      throw e;
    }
    return batch.size;
  }

  /** 将索引追平到最新（用于用户刚打开开关或点「立即建索引」，带轮数上限防超大库卡死） */
  function drainIndex({ maxRounds = 200, sessionsPerRound = 50 } = {}) {
    let rounds = 0;
    while (rounds < maxRounds && tick(sessionsPerRound) > 0) rounds++;
    return status({ tickSessions: 0 });
  }

  function status({ tickSessions = 10 } = {}) {
    const isOn = enabled();
    if (!isOn) {
      return {
        enabled: false,
        indexExists: indexFile && indexFile !== ':memory:' ? existsSync(indexFile) : false,
        indexedSessions: 0,
        totalSessions: Number(one('SELECT COUNT(*) AS c FROM mw_agent_session')?.c || 0),
        pending: false,
      };
    }
    if (tickSessions > 0) tick(tickSessions);
    const handle = openDb();
    const lastId = Number(getMeta(handle, 'last_msg_id') || 0);
    const maxId = Number(one('SELECT MAX(id) AS m FROM mw_agent_message')?.m || 0);
    return {
      enabled: true,
      indexExists: true,
      indexedSessions: Number(handle.prepare('SELECT COUNT(DISTINCT session_id) AS c FROM idx_row').get()?.c || 0),
      totalSessions: Number(one('SELECT COUNT(DISTINCT session) AS c FROM mw_agent_message WHERE kind=\'chat\'')?.c || 0),
      pending: lastId < maxId,
    };
  }

  /**
   * 返回命中的 sessionId 集合；若查询词过短（trigram <3 字符）返回 null，由调用方回退主表 LIKE（仅 enabled 时才会调用）。
   */
  function searchSessionIds(query, limit = 5000) {
    if (!enabled()) return new Set();
    const q = String(query || '').trim();
    if (q.length < 3) return null;
    tick(20); // 搜索前顺带推进一小批索引
    const handle = openDb();
    const matchExpr = '"' + q.replace(/"/g, '""') + '"';
    // 直接关联 FTS rowid 与映射表 rowid，走主键索引 O(1) 回查 session_id
    const stmt = handle.prepare(`
      SELECT DISTINCT r.session_id AS session_id
      FROM (SELECT rowid FROM body_fts WHERE body_fts MATCH ? LIMIT ?) f
      JOIN idx_row r ON r.rowid = f.rowid
      LIMIT ?
    `);
    try {
      const out = new Set(stmt.all(matchExpr, limit * 2, limit).map(r => String(r.session_id)));
      return out;
    } catch {
      return null; // FTS 语法异常时安全回退 LIKE
    }
  }

  function setEnabled(value) {
    const next = Boolean(value);
    if (next) {
      setSetting(setSettingKey, '1');
      openDb();
      drainIndex();
    } else {
      setSetting(setSettingKey, '0');
      closeDb({ removeFile: true });
    }
    return status({ tickSessions: 0 });
  }

  return { enabled, tick, drainIndex, status, searchSessionIds, setEnabled, close: () => closeDb({ removeFile: false }) };
}
