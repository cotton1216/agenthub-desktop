import { randomUUID } from 'node:crypto';

const MAX_ROWS = 500;
const DEDUP_WINDOW_MS = 30 * 60_000;
const KINDS = new Set(['info', 'success', 'warn', 'error']);
const SOURCES = new Set(['sync', 'bridge', 'conversation', 'system']);

export function createNotices(ctx) {
  const { all, one, write, tx } = ctx;

  function trimText(value, limit, fallback = '') {
    const text = typeof value === 'string' ? value.trim() : fallback;
    return text.slice(0, limit);
  }

  const summary = () => {
    const row = one('SELECT COUNT(*) AS total, SUM(CASE WHEN read_at IS NULL THEN 1 ELSE 0 END) AS unread FROM mw_notice');
    return { total: Number(row?.total || 0), unread: Number(row?.unread || 0) };
  };

  return {
    notices(data = {}) {
      const limit = Math.min(200, Math.max(1, Number(data?.limit) || 100));
      const unreadOnly = Boolean(data?.unreadOnly);
      const source = typeof data?.source === 'string' && SOURCES.has(data.source) ? data.source : null;
      const conditions = [];
      const args = [];
      if (unreadOnly) conditions.push('read_at IS NULL');
      if (source) { conditions.push('source=?'); args.push(source); }
      const where = conditions.length ? ' WHERE ' + conditions.join(' AND ') : '';
      const rows = all(`SELECT * FROM mw_notice${where} ORDER BY created_at DESC, rowid DESC LIMIT ?`, ...args, limit);
      const s = summary();
      return { rows, unread: s.unread, total: s.total };
    },

    noticeSummary: summary,

    addNotice(data = {}) {
      const source = SOURCES.has(data?.source) ? data.source : 'system';
      const kind = KINDS.has(data?.kind) ? data.kind : 'info';
      const title = trimText(data?.title, 200, '系统消息') || '系统消息';
      const body = trimText(data?.body, 4000);
      const now = Date.now();
      let savedId = randomUUID();
      tx(() => {
        const latest = one('SELECT id,source,kind,title,body,read_at,created_at FROM mw_notice ORDER BY created_at DESC, rowid DESC');
        if (latest && latest.source === source && latest.title === title && latest.body === body &&
            now - Number(latest.created_at) < DEDUP_WINDOW_MS) {
          savedId = latest.id;
          write('UPDATE mw_notice SET kind=?,created_at=? WHERE id=?', kind, now, savedId);
        } else {
          write(
            'INSERT INTO mw_notice(id,kind,source,title,body,created_at,read_at) VALUES (?,?,?,?,?,?,NULL)',
            savedId, kind, source, title, body, now,
          );
        }
        write('DELETE FROM mw_notice WHERE id NOT IN (SELECT id FROM mw_notice ORDER BY created_at DESC, rowid DESC LIMIT ?)', MAX_ROWS);
      });
      return one('SELECT * FROM mw_notice WHERE id=?', savedId);
    },

    markNoticesRead(data = {}) {
      const now = Date.now();
      if (data?.all) {
        write('UPDATE mw_notice SET read_at=? WHERE read_at IS NULL', now);
      } else if (Array.isArray(data?.ids) && data.ids.length) {
        for (const id of data.ids.slice(0, 200)) {
          if (typeof id === 'string' && id) write('UPDATE mw_notice SET read_at=? WHERE id=? AND read_at IS NULL', now, id);
        }
      }
      return summary();
    },

    clearNotices() {
      if (!one('SELECT 1 AS ok FROM mw_notice LIMIT 1')) return { ok: true, summary: summary() };
      write('DELETE FROM mw_notice');
      return { ok: true, summary: summary() };
    },
  };
}
