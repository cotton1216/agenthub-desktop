import { randomUUID } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { Fault } from '../store.mjs';
import { createBodySearchIndex } from './body-search-index.mjs';
import { hubEnv } from '../env-compat.mjs';

const LOCAL_EXTERNAL_PREFIX = 'local:';
const LOCAL_TURN_GHOST_MS = 30 * 60 * 1000;

function localRemainder(existingLocal, incoming, { now = Date.now() } = {}) {
  const bodyOf = m => String(m.body ?? m.text ?? '').trim();
  const norm = s => String(s || '').replace(/\s+/g, '');
  const counts = new Map();
  for (const m of incoming) {
    const key = m.role + '\u0000' + bodyOf(m);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  let rest = [];
  for (const m of existingLocal) {
    const key = m.role + '\u0000' + bodyOf(m);
    const count = counts.get(key) || 0;
    if (count > 0) counts.set(key, count - 1);
    else rest.push(m);
  }

  // 二遍：Hub 实时流式正文与最终导出正文常因过程行/截断略有差异导致精确匹配漏配，
  // 对本轮本地实时回复（local:turn-live-*）按非空白前 24 字前缀做一对一去重，避免旧回复重影残留。
  const used = new Uint8Array(incoming.length);
  const nextRest = [];
  for (const m of rest) {
    const ext = String(m.external_id || '');
    const isTurnLive = m.kind === 'chat' && ext.startsWith('local:turn-live-');
    const nLocal = norm(m.body);
    const prefix = nLocal.slice(0, 24);
    let matched = false;
    if (isTurnLive && prefix.length >= 8) {
      for (let j = 0; j < incoming.length; j++) {
        if (used[j] || incoming[j].role !== m.role) continue;
        const nIn = norm(incoming[j].body ?? incoming[j].text);
        if (nIn.startsWith(prefix) || (nIn.length >= 8 && nLocal.startsWith(nIn.slice(0, 24)))) {
          used[j] = 1;
          matched = true;
          break;
        }
      }
    }
    if (!matched) nextRest.push(m);
  }

  // 三遍：超过 30 分钟的本地直聊轮次占位仍未被上游吸收，说明上游已有其它呈现或本轮已终结，
  // 不再永久挂在会话末尾污染预览；handoff/receipt/progress 卡片仍完整保留。
  return nextRest.filter(m => {
    const ext = String(m.external_id || '');
    const kind = m.kind || 'chat';
    const isTurnLocal = ext.startsWith('local:turn-live-') || ext.startsWith('local:turn-user-');
    if (kind === 'chat' && isTurnLocal && Number(m.at) > 0 && now - Number(m.at) > LOCAL_TURN_GHOST_MS) return false;
    return true;
  });
}

/** 将保留的本地行（交接/回执/尚未入上游的新消息）按真实 at 归位插入远端序列，绝不改变远端消息自身相对顺序 */
function mergeLocalInTime(remoteRows, localItems) {
  const out = [...remoteRows];
  const sortedLocals = [...localItems].sort((a, b) => (Number(a.at) || 0) - (Number(b.at) || 0));
  for (const local of sortedLocals) {
    const la = Number(local.at) || 0;
    let insertAt = out.length;
    // 从尾部向前找第一个时间晚于本地行的位置；远端即使个别时间戳乱序也保持其原相对顺序
    for (let i = out.length - 1; i >= 0; i--) {
      if ((Number(out[i].at) || 0) > la) insertAt = i;
      else break;
    }
    out.splice(insertAt, 0, local);
  }
  return out;
}
import {
  codexThreadIdFromPath,
  codexTitleFromMessages,
  defaultCodexHome,
  defaultCodexSessionsDir,
  listCodexSessionFiles,
  listSpecificCodexFiles,
  loadCodexThreadPins,
  loadCodexThreadTitleIndex,
  MAX_CODEX_FILES,
  MAX_CODEX_FILE_BYTES,
  MAX_CODEX_MESSAGES,
  parseCodexSessionFile,
  parseCodexSessionTail,
} from '../codex-sessions.mjs';
import { defaultForkMapFile, loadKnownCodexForkIds } from '../codex-fork-map.mjs';
import {
  CANONICAL_PARSER_VERSION,
  backfillCanonicalSessions,
  captureRawText,
  getCanonicalSession,
  getRawSource,
  insertRawEvents,
  listRawEvents,
  listRawSources,
  projectSessionToCanonical,
  upsertRawSource,
} from './canonical-store.mjs';

const PROVIDER = 'codex';
const ENABLED_KEY = 'agent_sync:codex:enabled';
const LAST_SYNC_KEY = 'agent_sync:codex:last_sync';
const PARSER_VERSION_KEY = 'agent_sync:codex:parser_version';
const PARSER_VERSION = '6';

function threadGroupKey(file) {
  const uuid = codexThreadIdFromPath(file.path);
  return uuid ? `tid:${uuid.toLowerCase()}` : `file:${resolve(file.path)}`;
}

function segmentOrder(left, right) {
  const la = left.parsed.startedAt ?? left.file.mtime ?? 0;
  const ra = right.parsed.startedAt ?? right.file.mtime ?? 0;
  return la - ra || (left.file.mtime - right.file.mtime) || left.file.path.localeCompare(right.file.path);
}

function mergeSegmentParses(segments) {
  const ordered = [...segments].sort(segmentOrder);
  const latestFile = ordered.reduce((best, item) => (
    (item.file.mtime > best.mtime || (item.file.mtime === best.mtime && item.file.path > best.path)) ? item.file : best
  ), ordered[0].file);
  const seen = new Set();
  const merged = [];
  for (const item of ordered) {
    for (const message of item.parsed.messages) {
      const key = message.externalId
        ? `id:${message.externalId}`
        : `msg:${message.role}\u0000${message.at ?? ''}\u0000${message.text}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(message);
    }
  }
  // 段间已按段起始时间升序，段内保持 rollout 文件原始行序（消息时间戳可能有同毫秒/微小乱序，文件顺序才是权威顺序）
  const pickLast = key => {
    for (let i = ordered.length - 1; i >= 0; i -= 1) {
      const value = ordered[i].parsed[key];
      if (value !== null && value !== undefined && value !== '') return value;
    }
    return null;
  };
  const startedValues = ordered.map(item => item.parsed.startedAt).filter(v => typeof v === 'number');
  const updatedValues = ordered.map(item => item.parsed.updatedAt).filter(v => typeof v === 'number');
  const startedAt = startedValues.length ? Math.min(...startedValues) : latestFile.mtime;
  const updatedAt = updatedValues.length ? Math.max(...updatedValues) : latestFile.mtime;
  const messages = merged.length > MAX_CODEX_MESSAGES ? merged.slice(-MAX_CODEX_MESSAGES) : merged;
  const toolSeen = new Set();
  const toolEvents = [];
  for (const item of ordered) {
    for (const ev of (Array.isArray(item.parsed.toolEvents) ? item.parsed.toolEvents : [])) {
      const key = `${ev.type}\u0000${ev.callId || ev.externalId || ''}\u0000${ev.at || ''}`;
      if (toolSeen.has(key)) continue;
      toolSeen.add(key);
      toolEvents.push(ev);
    }
  }
  return {
    externalId: ordered.map(item => item.parsed.externalId).filter(Boolean).at(-1) || '',
    title: codexTitleFromMessages(merged, basename(latestFile.path, '.jsonl')),
    cwd: pickLast('cwd'),
    modelProvider: pickLast('modelProvider'),
    originator: pickLast('originator'),
    cliVersion: pickLast('cliVersion'),
    startedAt,
    updatedAt,
    messages,
    toolEvents,
  };
}

function signatureOfFiles(files) {
  return [...files]
    .sort((a, b) => a.path.localeCompare(b.path))
    .map(f => `${resolve(f.path)}:${f.mtime}:${f.size}`)
    .join('|');
}
const SESSION_COLUMNS = 'id,agent_type,provider,external_id,title,cwd,model_provider,originator,cli_version,started_at,updated_at,message_count,synced_at,pinned,pin_manual,source_pinned,last_read_seq,title_manual,title_source';

/**
 * 会话名的双向覆盖判定（谁最后改谁生效）：
 * - 上游没给名字（如本地直聊会话、Codex 标题索引缺失）→ 完全保留本地标题
 * - 当前标题为空 → 直接用上游名
 * - 上游名与「上次见到的上游名」不同 → 上游改过名，覆盖本地并清掉手动标记
 * - 上游名没变 → 保留本地（包括用户在本机手动改过的名字）
 */
function resolveTitleState({ incomingTitle, rowTitle = '', rowSource = '', rowManual = 0 }) {
  const incoming = String(incomingTitle || '').trim();
  const source = String(rowSource || '');
  const manual = Number(rowManual) ? 1 : 0;
  const current = String(rowTitle || '');
  if (!incoming) return { title: current, source, manual };
  if (!current) return { title: incoming, source: incoming, manual: 0 };
  if (incoming !== source) return { title: incoming, source: incoming, manual: 0 };
  return { title: current, source, manual };
}
export const __resolveTitleState = resolveTitleState;
const UNREAD_SUBQUERY = '(SELECT COUNT(*) FROM mw_agent_message m WHERE m.session=mw_agent_session.id AND m.role=\'assistant\' AND m.seq>mw_agent_session.last_read_seq)';

function toMessage(row) {
  let meta = null;
  if (row.meta) { try { meta = JSON.parse(row.meta); } catch {} }
  return { seq: row.seq, role: row.role, body: row.body, at: row.at, external_id: row.external_id, kind: row.kind || 'chat', meta };
}

const MODEL_KEY_PREFIX = 'agent_session_model:';
const EFFORT_KEY_PREFIX = 'agent_session_effort:';
export const ALLOWED_SESSION_EFFORTS = new Set(['', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

export function createAgentSessions(ctx, { codexSessionsDir, codexHome, indexFile, forkMapFile } = {}) {
  const { all, one, write, tx, dbFile } = ctx;
  const sessionIdAliases = new Map();
  const resolveAlias = rawId => {
    let id = String(rawId || '');
    for (let i = 0; i < 4; i++) {
      const next = sessionIdAliases.get(id);
      if (!next || next === id) break;
      id = next;
    }
    return id;
  };
  const directory = () => codexSessionsDir || defaultCodexSessionsDir();
  const homeDir = () => codexHome || defaultCodexHome();
  const setting = key => one('SELECT value FROM mw_setting WHERE key=?', key)?.value;
  const setSetting = (key, value) => write(
    'INSERT INTO mw_setting(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
    key, String(value),
  );
  const resolvedIndexFile = indexFile || hubEnv('AGENTHUB_BODY_INDEX_FILE')
    || (dbFile && dbFile !== ':memory:' ? join(dirname(dbFile), 'session-body-index.sqlite') : ':memory:');
  const bodyIndex = createBodySearchIndex({ indexFile: resolvedIndexFile, one, all, write, setting, setSetting });

  function writeToolBlocks(sessionId, toolEvents) {
    write('DELETE FROM mw_agent_tool_block WHERE session=?', sessionId);
    if (!Array.isArray(toolEvents) || !toolEvents.length) return;
    for (const ev of toolEvents.slice(-400)) {
      if (!ev || (ev.type !== 'tool-call' && ev.type !== 'tool-result')) continue;
      const content = String(ev.type === 'tool-call' ? (ev.input || '') : (ev.output || '')).slice(0, 5000);
      write(
        'INSERT INTO mw_agent_tool_block(session,seq,block_type,call_id,name,content,is_error,at) VALUES (?,?,?,?,?,?,?,?)',
        sessionId, Number(one('SELECT COALESCE(MAX(seq),0)+1 AS n FROM mw_agent_tool_block WHERE session=?', sessionId)?.n || 1),
        ev.type, ev.callId || null, ev.name ? String(ev.name).slice(0, 120) : null, content, ev.isError ? 1 : 0, Number(ev.at) || null,
      );
    }
  }

  function toolBlocksOf(sessionId) {
    return all('SELECT seq,block_type,call_id,name,content,is_error,at FROM mw_agent_tool_block WHERE session=? ORDER BY seq', sessionId)
      .map(r => ({
        seq: Number(r.seq), blockType: r.block_type, callId: r.call_id || null, name: r.name || null,
        content: r.content || '', isError: Boolean(r.is_error), at: r.at || null,
      }));
  }
  // 2026-12-28 起按用户明确要求默认开启自动同步；仅显式暂停或清空数据（存 '0'）时关闭。
  const enabled = () => setting(ENABLED_KEY) !== '0';
  const directoryExists = () => {
    try { return statSync(directory()).isDirectory(); } catch { return false; }
  };

  function attachSessionModel(session) {
    if (!session) return session;
    session.model = String(setting(MODEL_KEY_PREFIX + session.id) || '');
    session.effort = String(setting(EFFORT_KEY_PREFIX + session.id) || '');
    return session;
  }

  function detailOf(id, { fromSeq, includeTools = false, anchorExternalId } = {}) {
    const session = attachSessionModel(one(`SELECT ${SESSION_COLUMNS} FROM mw_agent_session WHERE id=?`, id));
    if (!session) throw new Fault(404, 'Agent 会话不存在或已清空');
    session.unread = Number(one(`SELECT COUNT(*) AS n FROM mw_agent_message WHERE session=? AND role='assistant' AND seq>?`, id, session.last_read_seq)?.n || 0);
    let incremental = Number.isInteger(fromSeq) && fromSeq > 0;
    let historyRewritten = false;
    // 同步重写会按 1..N 重排 seq：校验客户端 overlap 起点处的 external_id 是否仍一致，
    // 不一致说明历史发生重排/删改，直接回退全量快照（由手机端整表替换），避免旧 seq 残留错位与幽灵重复。
    if (incremental && typeof anchorExternalId === 'string' && anchorExternalId.length > 0) {
      const anchorRow = one('SELECT external_id FROM mw_agent_message WHERE session=? AND seq=?', id, fromSeq);
      if (!anchorRow || String(anchorRow.external_id || '') !== anchorExternalId) {
        incremental = false;
        historyRewritten = true;
      }
    }
    const messages = (incremental
      ? all('SELECT seq,role,body,at,external_id,kind,meta FROM mw_agent_message WHERE session=? AND seq>=? ORDER BY seq', id, fromSeq)
      : all('SELECT seq,role,body,at,external_id,kind,meta FROM mw_agent_message WHERE session=? ORDER BY seq', id)).map(toMessage);
    const stats = one('SELECT COUNT(*) AS total, COALESCE(MAX(seq),0) AS maxSeq, COALESCE(MIN(seq),0) AS minSeq FROM mw_agent_message WHERE session=?', id) || {};
    const toolBlocksCount = Number(one('SELECT COUNT(*) AS c FROM mw_agent_tool_block WHERE session=?', id)?.c || 0);
    return {
      session, messages,
      totalMessages: Number(stats.total || 0), maxSeq: Number(stats.maxSeq || 0), minSeq: Number(stats.minSeq || 0), incremental, historyRewritten,
      toolBlocksCount,
      ...(includeTools ? { toolBlocks: toolBlocksOf(id) } : {}),
    };
  }

  function unreadSummary() {
    const rows = all(`SELECT agent_type AS agentType, (SELECT COUNT(*) FROM mw_agent_message m WHERE m.session=s.id AND m.role='assistant' AND m.seq>s.last_read_seq) AS n FROM mw_agent_session s`);
    const summary = { unreadMessages: 0, unreadSessions: 0, byType: {} };
    for (const r of rows) {
      const n = Number(r.n || 0);
      const type = r.agentType || 'codex';
      if (!summary.byType[type]) summary.byType[type] = { messages: 0, sessions: 0 };
      summary.byType[type].messages += n;
      summary.unreadMessages += n;
      if (n > 0) {
        summary.unreadSessions += 1;
        summary.byType[type].sessions += 1;
      }
    }
    return summary;
  }

  function autoSyncMs() {
    const raw = setting('agent_sync:auto_interval_ms');
    if (raw === undefined || raw === null || raw === '') return 5_000;
    return Number(raw) || 0;
  }

  function snippetFor(sessionId, query) {
    const pattern = '%' + query.replace(/[\\%_]/g, ch => '\\' + ch) + '%';
    const row = one(`SELECT body FROM mw_agent_message WHERE session=? AND body LIKE ? ESCAPE '\\' ORDER BY seq LIMIT 1`, sessionId, pattern);
    if (!row?.body) return '';
    const text = String(row.body).replace(/\s+/g, ' ').trim();
    const idx = text.toLowerCase().indexOf(query.toLowerCase());
    const start = idx > 0 ? Math.max(0, idx - 28) : 0;
    const slice = text.slice(start, start + 110);
    return (start > 0 ? '…' : '') + slice + (start + 110 < text.length ? '…' : '');
  }

  function state(params = {}) {
    const opts = typeof params === 'string' ? { query: params } : (params || {});
    const q = String(opts.query || '').trim().slice(0, 200);
    const type = typeof opts.agentType === 'string' && opts.agentType ? opts.agentType : 'all';
    const pinnedOnly = Boolean(opts.pinnedOnly);
    const unreadOnly = Boolean(opts.unreadOnly);
    const hideEmpty = Boolean(opts.hideEmpty);
    const where = [];
    const args = [];
    if (type !== 'all') { where.push('agent_type=?'); args.push(type); }
    if (pinnedOnly) where.push('pinned=1');
    if (hideEmpty) where.push('message_count > 0');
    if (unreadOnly) where.push(`EXISTS (SELECT 1 FROM mw_agent_message m WHERE m.session=mw_agent_session.id AND m.role='assistant' AND m.seq>mw_agent_session.last_read_seq)`);
    const bodyIndexEnabled = bodyIndex.enabled();
    if (q) {
      const pattern = '%' + q.replace(/[\\%_]/g, ch => '\\' + ch) + '%';
      const metaLike = `(title LIKE ? ESCAPE '\\' OR COALESCE(cwd,'') LIKE ? ESCAPE '\\' OR external_id LIKE ? ESCAPE '\\')`;
      if (!bodyIndexEnabled) {
        // 未获本机正文索引授权：只匹配标题/目录/ID，绝不扫描消息正文
        where.push(metaLike);
        args.push(pattern, pattern, pattern);
      } else {
        bodyIndex.tick(15);
        const ids = bodyIndex.searchSessionIds(q);
        if (ids && ids.size > 0) {
          const idList = [...ids].slice(0, 2000);
          where.push(`(${metaLike} OR mw_agent_session.id IN (${idList.map(() => '?').join(',')}))`);
          args.push(pattern, pattern, pattern, ...idList);
        } else if (ids && ids.size === 0) {
          where.push(metaLike);
          args.push(pattern, pattern, pattern);
        } else {
          // 极短查询（<3 字符，trigram 不适用）或回退场景：仅在授权开启时使用主表 LIKE
          where.push(`(${metaLike} OR EXISTS (SELECT 1 FROM mw_agent_message m WHERE m.session=mw_agent_session.id AND m.kind='chat' AND m.body LIKE ? ESCAPE '\\'))`);
          args.push(pattern, pattern, pattern, pattern);
        }
      }
    }
    const previewSubquery = `(SELECT body FROM mw_agent_message pm WHERE pm.session=mw_agent_session.id ORDER BY pm.seq DESC LIMIT 1)`;
    const sql = `SELECT ${SESSION_COLUMNS}, ${UNREAD_SUBQUERY} AS unread_count, ${previewSubquery} AS preview_body FROM mw_agent_session${where.length ? ' WHERE ' + where.join(' AND ') : ''} ORDER BY pinned DESC, updated_at DESC, id DESC`;
    const sessions = all(sql, ...args).map(row => {
      row.unread = Number(row.unread_count || 0);
      attachSessionModel(row);
      delete row.unread_count;
      const text = String(row.preview_body || '').replace(/\s+/g, ' ').trim();
      delete row.preview_body;
      row.preview = text.length > 80 ? text.slice(0, 80) + '…' : text;
      return row;
    });
    if (q && bodyIndexEnabled) {
      const lower = q.toLowerCase();
      for (const row of sessions) {
        const hitMeta = String(row.title || '').toLowerCase().includes(lower)
          || String(row.cwd || '').toLowerCase().includes(lower)
          || String(row.external_id || '').toLowerCase().includes(lower);
        row.snippet = hitMeta ? '' : snippetFor(row.id, q);
      }
    }
    return {
      enabled: enabled(),
      directory: directory(),
      directoryExists: directoryExists(),
      lastSyncAt: Number(setting(LAST_SYNC_KEY)) || null,
      autoSyncMs: autoSyncMs(),
      lastAutoSyncAt: Number(setting('agent_sync:last_auto_sync_at')) || null,
      lastAutoSummary: setting('agent_sync:last_auto_summary') || '',
      maxFiles: MAX_CODEX_FILES,
      maxFileBytes: MAX_CODEX_FILE_BYTES,
      totalSessions: Number(one('SELECT COUNT(*) AS c FROM mw_agent_session')?.c || 0),
      query: q,
      agentType: type,
      pinnedOnly,
      unreadOnly,
      hideEmpty,
      bodyIndex: bodyIndex.status({ tickSessions: 0 }),
      unreadSummary: unreadSummary(),
      sessions,
    };
  }

  /** 一次性修复存量本地直聊时间：助手回复行 at 曾被固定在提问瞬间、新建会话首轮用户行曾被写成完成时刻。 */
  function repairLocalTurnTimestamps({ force = false } = {}) {
    if (!force && setting('agent_local_at_fix_v1') === '1') return { fixed: 0 };
    const now = Date.now();
    let fixed = 0;
    tx(() => {
      const liveRows = all("SELECT external_id, at, meta FROM mw_agent_message WHERE external_id LIKE 'local:turn-live-%' AND kind='chat'");
      for (const r of liveRows) {
        let metaObj = null;
        try { metaObj = r.meta ? JSON.parse(r.meta) : null; } catch { metaObj = null; }
        const dur = Number(metaObj?.durationMs) || 0;
        if (dur < 500 || metaObj?.status === 'running') continue;
        const newAt = Math.min(now, Math.round(Number(r.at) + dur));
        if (!(newAt > Number(r.at))) continue;
        write('UPDATE mw_agent_message SET at=?, meta=? WHERE external_id=?', newAt, JSON.stringify({ ...(metaObj || {}), timeApprox: false, finishedAt: newAt }), r.external_id);
        fixed += 1;
      }
      const legacyNewRows = all("SELECT session, seq, at, meta FROM mw_agent_message WHERE kind='chat' AND external_id LIKE 'local:%' AND external_id NOT LIKE 'local:turn-%' AND json_extract(meta,'$.durationMs') IS NOT NULL ORDER BY session, seq");
      for (const r of legacyNewRows) {
        let metaObj = null;
        try { metaObj = JSON.parse(r.meta || '{}'); } catch { metaObj = {}; }
        const dur = Number(metaObj?.durationMs) || 0;
        if (dur < 500 || !Array.isArray(metaObj?.steps)) continue;
        const prev = one('SELECT seq, role, at FROM mw_agent_message WHERE session=? AND seq=?', r.session, Number(r.seq) - 1);
        const newAssistantAt = Math.min(now, Math.round(Number(r.at) + dur));
        if (newAssistantAt <= Number(r.at)) continue;
        write('UPDATE mw_agent_message SET at=? WHERE session=? AND seq=?', newAssistantAt, r.session, Number(r.seq));
        if (prev && prev.role === 'user' && Math.abs(Number(prev.at) - Number(r.at)) <= 5000) {
          write('UPDATE mw_agent_message SET at=? WHERE session=? AND seq=?', Math.max(1, Math.round(Number(r.at) - dur)), r.session, Number(prev.seq));
        }
        fixed += 1;
      }
      setSetting('agent_local_at_fix_v1', '1');
    });
    return { fixed };
  }

  const api = {
    repairLocalTurnTimestamps,
    agentSessions: params => state(params),

    findAgentSessionByExternal(data) {
      const ext = String(data?.externalId || '').trim();
      if (!ext) return null;
      const row = one('SELECT id,title,agent_type,external_id FROM mw_agent_session WHERE external_id=? ORDER BY updated_at DESC LIMIT 1', ext);
      return row ? { id: row.id, title: row.title, agentType: row.agent_type, externalId: row.external_id } : null;
    },

    agentSession(data) {
      const id = typeof data === 'string' ? data : data?.id;
      if (typeof id !== 'string' || !id || id.length > 200) throw new Fault(400, '无效的会话 ID');
      const resolvedId = resolveAlias(id);
      const rawFrom = typeof data === 'object' && data !== null ? Number(data.fromSeq) : NaN;
      const fromSeq = Number.isInteger(rawFrom) && rawFrom > 0 && rawFrom <= 2_000_000_000 ? rawFrom : undefined;
      const includeTools = Boolean(data && typeof data === 'object' && data.includeTools);
      const anchorExternalId = typeof data === 'object' && data !== null && typeof data.anchorExternalId === 'string'
        ? data.anchorExternalId.slice(0, 300) : undefined;
      return detailOf(resolvedId, { fromSeq, includeTools, anchorExternalId });
    },

    agentSessionSetModel(data) {
      const id = typeof data?.id === 'string' ? data.id : '';
      if (!id || id.length > 200) throw new Fault(400, '无效的会话 ID');
      const session = one(`SELECT ${SESSION_COLUMNS} FROM mw_agent_session WHERE id=?`, id);
      if (!session) throw new Fault(404, 'Agent 会话不存在');
      const model = String(data?.model ?? '').trim();
      if (model.length > 80 || (model && !/^[\w.:/-]+$/.test(model))) {
        throw new Fault(400, '模型标识只能包含字母、数字、点、下划线、冒号、斜杠或短横线（80 字以内）');
      }
      const effort = String(data?.effort ?? '').trim().toLowerCase();
      if (!ALLOWED_SESSION_EFFORTS.has(effort)) throw new Fault(400, '不支持的推理强度');
      setSetting(MODEL_KEY_PREFIX + id, model);
      setSetting(EFFORT_KEY_PREFIX + id, effort);
      attachSessionModel(session);
      return { id, model, effort, session };
    },

    bodySearchIndex(data = {}) {
      if (data && typeof data === 'object' && data.enabled !== undefined) {
        return bodyIndex.setEnabled(Boolean(data.enabled));
      }
      return bodyIndex.status({ tickSessions: 0 });
    },

    closeBodySearchIndex() {
      bodyIndex.close();
    },

    setAgentSync(data) {
      setSetting(ENABLED_KEY, data?.enabled ? '1' : '0');
      return state();
    },

    syncAgentSessions({ paths } = {}) {
      if (!enabled()) throw new Fault(409, '请先启用 Codex 本地会话同步');
      if (!directoryExists()) throw new Fault(404, '未找到 Codex 会话目录：' + directory());
      const targeted = Array.isArray(paths);
      const listing = targeted
        ? (() => { const files = listSpecificCodexFiles(directory(), paths); return { total: files.length, files, truncated: false }; })()
        : listCodexSessionFiles(directory(), { limit: MAX_CODEX_FILES });
      // 同一 Codex 线程在压缩/跨天续接时会拆成多个 rollout 文件：必须把同线程所有段合并后整体写回，避免旧段覆盖新段
      const pool = listCodexSessionFiles(directory(), { limit: MAX_CODEX_FILES * 4 }).files;
      const primaryPaths = new Set(listing.files.map(f => resolve(f.path)));
      const targetUuids = new Set();
      if (targeted) {
        for (const raw of paths) {
          const uuid = codexThreadIdFromPath(typeof raw === 'string' ? raw : '');
          if (uuid) targetUuids.add(uuid.toLowerCase());
        }
      }
      const selectedFilesMap = new Map();
      for (const file of pool) {
        const full = resolve(file.path);
        const uuid = codexThreadIdFromPath(full).toLowerCase();
        const inTarget = targeted
          ? (primaryPaths.has(full) || (uuid && targetUuids.has(uuid)))
          : primaryPaths.has(full);
        if (inTarget) selectedFilesMap.set(full, file);
      }
      for (const file of listing.files) selectedFilesMap.set(resolve(file.path), file);
      const groups = new Map();
      for (const file of selectedFilesMap.values()) {
        const key = threadGroupKey(file);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(file);
      }
      const titleIndex = loadCodexThreadTitleIndex(homeDir());
      const codexPins = loadCodexThreadPins(homeDir());
      const now = Date.now();
      const applyPinToRow = (row, externalId) => {
        if (!codexPins.has(externalId)) return false;
        const sourcePinned = codexPins.get(externalId) ? 1 : 0;
        const nextPinned = row.pin_manual ? row.pinned : sourcePinned;
        if (row.source_pinned === sourcePinned && row.pinned === nextPinned) return false;
        write('UPDATE mw_agent_session SET source_pinned=?,pinned=? WHERE id=?', sourcePinned, nextPinned, row.id);
        return true;
      };
      const parserStale = setting(PARSER_VERSION_KEY) !== PARSER_VERSION;
      const result = {
        totalFiles: listing.total,
        handledFiles: targeted ? selectedFilesMap.size : listing.files.length,
        truncated: listing.truncated,
        synced: 0,
        renamed: 0,
        pinUpdated: 0,
        skipped: 0,
        tooLarge: 0,
        largeTail: 0,
        errors: [],
        syncedIds: [],
      };
      const knownForkIds = loadKnownCodexForkIds(forkMapFile || defaultForkMapFile(process.env));
      if (knownForkIds.size > 0) {
        // 清理历史上已被旧进程/未归档窗口同步进库的 fork 影子会话残留（连同消息与工具块），保证黑名单收敛
        const forkExternalIds = [...knownForkIds].map(id => id.toLowerCase());
        const forkPh = forkExternalIds.map(() => '?').join(',');
        const staleRows = all(`SELECT id FROM mw_agent_session WHERE provider='codex' AND LOWER(external_id) IN (${forkPh})`, ...forkExternalIds);
        if (staleRows.length > 0) {
          const ids = staleRows.map(r => r.id);
          const idPh = ids.map(() => '?').join(',');
          tx(() => {
            write(`DELETE FROM mw_agent_message WHERE session IN (${idPh})`, ...ids);
            write(`DELETE FROM mw_agent_tool_block WHERE session IN (${idPh})`, ...ids);
            write(`DELETE FROM mw_agent_session WHERE id IN (${idPh})`, ...ids);
          });
          result.forkPurged = (result.forkPurged || 0) + ids.length;
        }
      }
      for (const rawGroupFiles of groups.values()) {
        // 超限长会话不再直接丢弃：单文件超上限时读取尾部窗口解析最近消息，保持桌面长会话实时同步到手机
        const groupFiles = rawGroupFiles;
        const key = threadGroupKey(groupFiles[0]);
        const keyUuid = key.startsWith('tid:') ? groupFiles.map(f => codexThreadIdFromPath(f.path)).find(Boolean) || '' : '';
        if (knownForkIds.size > 0 && groupFiles.some(f => knownForkIds.has(String(codexThreadIdFromPath(f.path) || '').toLowerCase()))) {
          // 代跑产生的「· 手机分支」fork 副本不作为独立会话同步进 Hub（内容已归属原 threadId 展示），避免重复刷屏
          result.skipped++;
          continue;
        }
        const signature = signatureOfFiles(groupFiles);
        const latestMtime = Math.max(...groupFiles.map(f => f.mtime));
        const totalSize = groupFiles.reduce((sum, f) => sum + f.size, 0);
        const latestFile = groupFiles.reduce((best, f) => (
          (f.mtime > best.mtime || (f.mtime === best.mtime && f.path > best.path)) ? f : best
        ), groupFiles[0]);
        const existing = keyUuid
          ? one('SELECT id,external_id,title,title_source,title_manual,source_signature,pinned,pin_manual,source_pinned FROM mw_agent_session WHERE provider=? AND external_id=?', PROVIDER, keyUuid)
          : one('SELECT id,external_id,title,title_source,title_manual,source_signature,pinned,pin_manual,source_pinned FROM mw_agent_session WHERE provider=? AND source_path=?', PROVIDER, latestFile.path);
        let codexTitle = '';
        if (keyUuid && titleIndex.byId.has(keyUuid)) codexTitle = titleIndex.byId.get(keyUuid);
        if (!codexTitle) {
          for (const f of groupFiles) {
            const byPath = titleIndex.byPath.get(resolve(f.path));
            if (byPath) { codexTitle = byPath; break; }
          }
        }
        if (existing && !parserStale && existing.source_signature === signature) {
          let changed = false;
          if (codexTitle) {
            const next = resolveTitleState({
              incomingTitle: codexTitle,
              rowTitle: existing.title,
              rowSource: existing.title_source,
              rowManual: existing.title_manual,
            });
            if (next.title !== existing.title || next.source !== (existing.title_source || '') || next.manual !== Number(existing.title_manual || 0)) {
              write('UPDATE mw_agent_session SET title=?,title_source=?,title_manual=?,synced_at=? WHERE id=?',
                next.title, next.source, next.manual, now, existing.id);
              if (next.title !== existing.title) result.renamed++;
              changed = true;
            }
          }
          if (applyPinToRow(existing, existing.external_id)) {
            result.pinUpdated++;
            changed = true;
          }
          if (!changed) result.skipped++;
          continue;
        }
        const parsedSegments = [];
        let parseFailed = false;
        for (const f of groupFiles) {
          try {
            if (f.size > MAX_CODEX_FILE_BYTES) result.largeTail += 1;
            parsedSegments.push({
              file: f,
              parsed: f.size > MAX_CODEX_FILE_BYTES ? parseCodexSessionTail(f.path, f) : parseCodexSessionFile(f.path, f),
            });
          } catch (error) {
            parseFailed = true;
            if (result.errors.length < 5) result.errors.push({ file: basename(f.path), message: error.message });
            break;
          }
        }
        if (parseFailed) continue;
        const parsed = mergeSegmentParses(parsedSegments);
        if (!parsed.messages.length && !parsed.externalId) {
          result.skipped++;
          continue;
        }
        // 原始层：把本次解析的 rollout 文件原样留存（超 20MB 的尾部解析文件跳过全文留存，避免双倍内存/IO）
        for (const seg of parsedSegments) {
          if (seg.file.size > MAX_CODEX_FILE_BYTES) continue;
          try {
            captureRawText(ctx, {
              agentType: PROVIDER,
              format: 'codex-rollout-jsonl',
              externalId: parsed.externalId,
              sourcePath: seg.file.path,
              mtime: seg.file.mtime,
              size: seg.file.size,
              parserVersion: PARSER_VERSION,
              text: readFileSync(seg.file.path, 'utf8'),
            });
          } catch (error) {
            result.rawErrors = result.rawErrors || [];
            if (result.rawErrors.length < 5) result.rawErrors.push({ file: basename(seg.file.path), message: error.message });
          }
        }
        const id = `${PROVIDER}:${parsed.externalId}`;
        if (!codexTitle && titleIndex.byId.has(parsed.externalId)) codexTitle = titleIndex.byId.get(parsed.externalId);
        const localRows = all(`SELECT role,body,at,external_id,kind,meta FROM mw_agent_message WHERE session=? AND external_id LIKE ? ORDER BY seq`, id, LOCAL_EXTERNAL_PREFIX + '%');
        const incomingTitle = codexTitle || parsed.title;
        const prevRow = one('SELECT title,title_source,title_manual FROM mw_agent_session WHERE id=?', `${PROVIDER}:${parsed.externalId}`);
        const titleState = resolveTitleState({
          incomingTitle,
          rowTitle: prevRow?.title,
          rowSource: prevRow?.title_source,
          rowManual: prevRow?.title_manual,
        });
        const title = titleState.title;
        const sourcePinned = codexPins.get(parsed.externalId) ? 1 : 0;
        const keptLocal = localRemainder(localRows, parsed.messages, { now });
        const totalSeq = parsed.messages.length + keptLocal.length;
        const isNewRow = !one('SELECT id FROM mw_agent_session WHERE id=?', id);
        const mergedRows = mergeLocalInTime(
          parsed.messages.map(message => ({ role: message.role, body: message.text, at: Number(message.at) || now, externalId: message.externalId || null, kind: 'chat', meta: message.meta ? JSON.stringify(message.meta) : null, fromLocal: false })),
          keptLocal.map(message => ({ role: message.role, body: message.body, at: Number(message.at) || now, externalId: message.external_id || (LOCAL_EXTERNAL_PREFIX + randomUUID()), kind: message.kind || 'chat', meta: message.meta || null, fromLocal: true })),
        );
        const lastMsg = mergedRows.at(-1);
        const recentActive = parsed.updatedAt && (now - Number(parsed.updatedAt) <= 10 * 60 * 1000);
        // 首次导入默认以当前末尾为已读基线；最近 10 分钟内刚更新的新会话若末尾是助手回复，保留该条未读角标
        const initialReadSeq = !isNewRow ? null : (recentActive && lastMsg?.role === 'assistant' ? totalSeq - 1 : totalSeq);
        tx(() => {
          write(
            `INSERT INTO mw_agent_session(
              id,agent_type,provider,external_id,title,cwd,model_provider,originator,cli_version,source_path,
              source_mtime,source_size,started_at,updated_at,message_count,synced_at,pinned,pin_manual,source_pinned,last_read_seq,source_signature,title_manual,title_source
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET
              agent_type=excluded.agent_type,provider=excluded.provider,external_id=excluded.external_id,title=excluded.title,cwd=excluded.cwd,
              title_manual=excluded.title_manual,title_source=excluded.title_source,
              model_provider=excluded.model_provider,originator=excluded.originator,cli_version=excluded.cli_version,
              source_path=excluded.source_path,source_mtime=excluded.source_mtime,source_size=excluded.source_size,
              source_signature=excluded.source_signature,
              started_at=excluded.started_at,updated_at=excluded.updated_at,message_count=excluded.message_count,
              synced_at=excluded.synced_at,source_pinned=excluded.source_pinned,
              pinned=CASE WHEN mw_agent_session.pin_manual=1 THEN mw_agent_session.pinned ELSE excluded.pinned END`,
            id, PROVIDER, PROVIDER, parsed.externalId, title, parsed.cwd, parsed.modelProvider, parsed.originator,
            parsed.cliVersion, latestFile.path, latestMtime, totalSize, parsed.startedAt, parsed.updatedAt,
            parsed.messages.length, now, sourcePinned, 0, sourcePinned, initialReadSeq ?? 0, signature,
            titleState.manual, titleState.source,
          );
          write('DELETE FROM mw_agent_message WHERE session=?', id);
          let seq = 0;
          mergedRows.forEach(message => {
            seq += 1;
            write(
              'INSERT INTO mw_agent_message(session,seq,role,body,at,external_id,kind,meta) VALUES (?,?,?,?,?,?,?,?)',
              id, seq, message.role, message.body, message.at, message.externalId, message.kind, message.meta,
            );
          });
          writeToolBlocks(id, parsed.toolEvents);
          write('UPDATE mw_agent_session SET message_count=?,updated_at=MAX(COALESCE(updated_at,0),?) WHERE id=?', seq, parsed.updatedAt || now, id);
          projectSessionToCanonical(ctx, id);
        });
        result.synced++;
        result.syncedIds.push(id);
      }
      if (!targeted) { setSetting(LAST_SYNC_KEY, now); setSetting(PARSER_VERSION_KEY, PARSER_VERSION); }
      return { ...state(), sync: result };
    },

    setAgentAutoSync(data) {
      const ms = Number(data?.intervalMs);
      // 自动更新频率支持 5 秒 / 15 秒 / 1 分钟 / 5 分钟 / 暂停（0）
      if (![0, 5_000, 15_000, 60_000, 300_000].includes(ms)) throw new Fault(400, '无效的自动更新间隔');
      setSetting('agent_sync:auto_interval_ms', ms);
      return state();
    },

    setAgentSessionPin(data) {
      const id = typeof data?.id === 'string' ? data.id : '';
      if (!id || id.length > 300) throw new Fault(400, '无效的会话 ID');
      const session = one('SELECT id,source_pinned FROM mw_agent_session WHERE id=?', id);
      if (!session) throw new Fault(404, 'Agent 会话不存在或已清空');
      if (data.followSource) {
        write('UPDATE mw_agent_session SET pin_manual=0,pinned=? WHERE id=?', session.source_pinned, id);
      } else {
        write('UPDATE mw_agent_session SET pinned=?,pin_manual=1 WHERE id=?', data.pinned ? 1 : 0, id);
      }
      return state();
    },

    /**
     * 手动改名（桌面/手机/网页共用同一 RPC）：写本地标题并记 title_manual=1。
     * 与置顶不同的是，这里不锁死标题——上游一旦改名（title_source 变化），同步会按「谁后改谁生效」覆盖回来。
     */
    renameAgentSession(data) {
      const id = typeof data?.id === 'string' ? data.id : '';
      if (!id || id.length > 300) throw new Fault(400, '无效的会话 ID');
      const session = one('SELECT id,title FROM mw_agent_session WHERE id=?', id);
      if (!session) throw new Fault(404, 'Agent 会话不存在或已清空');
      const raw = String(data?.title ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
      const title = raw.slice(0, 120);
      if (!title) throw new Fault(400, '会话名不能为空');
      write('UPDATE mw_agent_session SET title=?,title_manual=1 WHERE id=?', title, id);
      return { ...state(), renamed: { id, title, previous: session.title } };
    },

    /** 放弃本地手动改名，恢复跟随上游名（下次同步或立即取回 title_source） */
    followSourceTitle(data) {
      const id = typeof data?.id === 'string' ? data.id : '';
      if (!id || id.length > 300) throw new Fault(400, '无效的会话 ID');
      const session = one('SELECT id,title,title_source FROM mw_agent_session WHERE id=?', id);
      if (!session) throw new Fault(404, 'Agent 会话不存在或已清空');
      const source = String(session.title_source || '').trim();
      if (source) write('UPDATE mw_agent_session SET title=?,title_manual=0 WHERE id=?', source, id);
      else write('UPDATE mw_agent_session SET title_manual=0 WHERE id=?', id);
      return { ...state(), renamed: { id, title: source || session.title, previous: session.title, followSource: true } };
    },

    /** 移动端会话手动排序：按 scope 存储有序会话 ID 数组到 mw_setting，空数组表示清除（恢复默认） */
    getAgentSessionOrder() {
      const prefix = 'agent_session_manual_order:';
      const rows = all('SELECT key,value FROM mw_setting WHERE key LIKE ?', prefix + '%');
      const orders = {};
      for (const r of rows || []) {
        const scope = String(r.key || '').slice(prefix.length);
        if (!/^[a-zA-Z0-9:_-]{1,40}$/.test(scope)) continue;
        try {
          const arr = JSON.parse(String(r.value || '[]'));
          if (Array.isArray(arr) && arr.length) {
            orders[scope] = arr.map(x => String(x)).filter(Boolean).slice(0, 600);
          }
        } catch { /* 忽略损坏的本地配置 */ }
      }
      return { orders };
    },

    setAgentSessionOrder(data) {
      const scope = String(data?.scope ?? '').trim();
      if (!/^[a-zA-Z0-9:_-]{1,40}$/.test(scope)) throw new Fault(400, '无效的排序范围 scope');
      if (!Array.isArray(data?.ids)) throw new Fault(400, '缺少排序会话列表 ids');
      const seen = new Set();
      const ids = [];
      for (const raw of data.ids) {
        const id = String(raw ?? '').trim();
        if (!id || id.length > 300 || seen.has(id)) continue;
        seen.add(id);
        ids.push(id);
        if (ids.length >= 600) break;
      }
      const key = 'agent_session_manual_order:' + scope;
      if (ids.length === 0) write('DELETE FROM mw_setting WHERE key=?', key);
      else setSetting(key, JSON.stringify(ids));
      return { ok: true, scope, count: ids.length, updatedAt: Date.now() };
    },

    /**
     * 新建一个尚未绑定上游 CLI 会话的占位会话行：external_id 以 'auto:' 开头保证 UNIQUE(provider,external_id) 不冲突；
     * 首条消息发出后由 bindPendingSessionExternalId 原子迁移主键 id、external_id 及消息外键到真实上游 ID。
     */
    createPendingSession({ agentType, title, cwd }) {
      if (!['codex', 'doubao', 'ruyi'].includes(agentType)) throw new Fault(400, '该智能体类型不支持新建直聊会话（当前支持 Codex、豆包与如意）');
      const token = randomUUID();
      const externalId = `auto:${token}`;
      const id = `${agentType}:${externalId}`;
      const now = Date.now();
      const safeTitle = String(title || '').trim().slice(0, 80) || `${agentType === 'codex' ? 'Codex' : agentType === 'doubao' ? '豆包' : '如意'} 新会话`;
      const safeCwd = typeof cwd === 'string' && cwd.trim() ? cwd.trim() : null;
      write(
        `INSERT INTO mw_agent_session(
          id,agent_type,provider,external_id,title,cwd,model_provider,originator,cli_version,source_path,
          source_mtime,source_size,started_at,updated_at,message_count,synced_at
        ) VALUES (?,?,?,?,?,?,NULL,NULL,NULL,?,?,0,?,?,0,?)`,
        id, agentType, agentType, externalId, safeTitle, safeCwd, `local:pending:${token}`, now, now, now, now,
      );
      return one(`SELECT ${SESSION_COLUMNS} FROM mw_agent_session WHERE id=?`, id);
    },

    /** 占位会话首发拿到上游真实 sessionId 后：按 INSERT 新父行→迁移子表→DELETE 旧父行 顺序迁移（满足即时 FK 约束与 seq 唯一约束）。 */
    bindPendingSessionExternalId({ id, externalId }) {
      const oldRow = one('SELECT * FROM mw_agent_session WHERE id=?', String(id || ''));
      const cleanExternalId = String(externalId || '').trim();
      if (!oldRow || !cleanExternalId || cleanExternalId.startsWith('auto:')) return { id: String(id || ''), bound: false };
      const newId = `${oldRow.agent_type}:${cleanExternalId}`;
      if (oldRow.external_id === cleanExternalId && oldRow.id === newId) return { id: newId, bound: true };
      tx(() => {
        const existingTarget = one('SELECT id FROM mw_agent_session WHERE id=?', newId);
        if (!existingTarget) {
          write(
            `INSERT INTO mw_agent_session(
              id,agent_type,provider,external_id,title,cwd,model_provider,originator,cli_version,source_path,
              source_mtime,source_size,started_at,updated_at,message_count,synced_at,pinned,pin_manual,source_pinned,source_signature,last_read_seq
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
            newId, oldRow.agent_type, oldRow.provider, cleanExternalId, oldRow.title, oldRow.cwd,
            oldRow.model_provider, oldRow.originator, oldRow.cli_version, oldRow.source_path,
            oldRow.source_mtime, oldRow.source_size, oldRow.started_at, oldRow.updated_at,
            oldRow.message_count, oldRow.synced_at, oldRow.pinned, oldRow.pin_manual,
            oldRow.source_pinned, oldRow.source_signature, oldRow.last_read_seq,
          );
          write('UPDATE mw_agent_message SET session=? WHERE session=?', newId, oldRow.id);
          write('UPDATE mw_agent_tool_block SET session=? WHERE session=?', newId, oldRow.id);
        } else if (existingTarget.id !== oldRow.id) {
          // 同步器已抢先按真实 external_id 建过行：逐条迁移目标中不存在的消息，再清理旧行残留
          const msgs = all('SELECT * FROM mw_agent_message WHERE session=? ORDER BY seq ASC', oldRow.id) || [];
          for (const m of msgs) {
            const dup = m.external_id
              ? one('SELECT id FROM mw_agent_message WHERE session=? AND external_id=? LIMIT 1', newId, m.external_id)
              : one('SELECT id FROM mw_agent_message WHERE session=? AND seq=? LIMIT 1', newId, m.seq);
            if (!dup) {
              const nextSeq = Number(one('SELECT COALESCE(MAX(seq),0) AS maxSeq FROM mw_agent_message WHERE session=?', newId)?.maxSeq || 0) + 1;
              write('INSERT INTO mw_agent_message(session,seq,role,body,at,external_id,kind,meta) VALUES (?,?,?,?,?,?,?,?)',
                newId, nextSeq, m.role, m.body, m.at, m.external_id, m.kind, m.meta);
            }
          }
          write('DELETE FROM mw_agent_message WHERE session=?', oldRow.id);
          write('DELETE FROM mw_agent_tool_block WHERE session=?', oldRow.id);
        }
        write('UPDATE mw_agent_send_queue SET session_id=? WHERE session_id=?', newId, oldRow.id);
        write('DELETE FROM mw_agent_session WHERE id=?', oldRow.id);
      });
      if (oldRow.id !== newId) {
        sessionIdAliases.set(oldRow.id, newId);
        while (sessionIdAliases.size > 500) sessionIdAliases.delete(sessionIdAliases.keys().next().value);
      }
      return { id: newId, bound: true };
    },

    upsertExternalSession({ agentType, externalId, title, cwd, updatedAt }) {
      if (!['codex', 'doubao', 'workbuddy', 'ruyi'].includes(agentType)) throw new Fault(400, '不支持的 agent_type');
      if (typeof externalId !== 'string' || !externalId.trim() || externalId.length > 200) throw new Fault(400, '无效的会话 ID');
      const id = `${agentType}:${externalId.trim()}`;
      const now = Date.now();
      const safeTitle = String(title || '').trim().slice(0, 300) || `${agentType} 会话 ${externalId.trim().slice(0, 8)}`;
      const safeCwd = typeof cwd === 'string' && cwd.trim() ? cwd.trim() : null;
      const cleanUpdatedAt = Math.min(Number(updatedAt) || now, now);
      tx(() => {
        const countRow = one('SELECT COUNT(*) AS count FROM mw_agent_message WHERE session=?', id);
        const prevRow = one('SELECT updated_at,title,title_source,title_manual FROM mw_agent_session WHERE id=?', id);
        const prevUpdated = Number(prevRow?.updated_at || 0);
        const titleState = resolveTitleState({
          incomingTitle: safeTitle,
          rowTitle: prevRow?.title,
          rowSource: prevRow?.title_source,
          rowManual: prevRow?.title_manual,
        });
        // 正常会话只允许向上游推进的 MAX 合并（保留已确认的新增内容活跃时间，不被停滞的上游时间拉回）；
        // 仅对超出当前时刻 5 分钟以上的异常未来时间允许回落，历史 +8h 偏移由 timeVersion=3 导出清洗负责下修。
        const futureSkew = prevUpdated > now + 5 * 60_000 && cleanUpdatedAt > 0 && cleanUpdatedAt <= now;
        const nextUpdated = futureSkew ? cleanUpdatedAt : Math.max(prevUpdated, cleanUpdatedAt);
        write(
          `INSERT INTO mw_agent_session(
            id,agent_type,provider,external_id,title,cwd,model_provider,originator,cli_version,source_path,
            source_mtime,source_size,started_at,updated_at,message_count,synced_at,title_manual,title_source
          ) VALUES (?,?,?,?,?,?,NULL,NULL,NULL,?,?,0,NULL,?,?,?,?,?)
          ON CONFLICT(id) DO UPDATE SET
            agent_type=excluded.agent_type,title=excluded.title,title_manual=excluded.title_manual,title_source=excluded.title_source,
            cwd=COALESCE(excluded.cwd,mw_agent_session.cwd),source_mtime=excluded.source_mtime,
            updated_at=?,synced_at=excluded.synced_at`,
          id, agentType, agentType, externalId.trim(), titleState.title, safeCwd, `${agentType}://${externalId.trim()}`,
          nextUpdated, cleanUpdatedAt, Number(countRow?.count || 0), now,
          titleState.manual, titleState.source,
          nextUpdated,
        );
      });
      return one(`SELECT ${SESSION_COLUMNS} FROM mw_agent_session WHERE id=?`, id);
    },

    /** 外部本地文件会话的元数据 + 正文增量同步：签名未变时只刷元数据（不触发 loadMessages），避免重复读写消息表 */
    syncExternalSessionHistory(entry, { force = false } = {}) {
      const { agentType, externalId } = entry || {};
      if (!['workbuddy', 'ruyi'].includes(agentType)) throw new Fault(400, '不支持的本地历史会话类型');
      if (typeof externalId !== 'string' || !externalId.trim() || externalId.length > 200) throw new Fault(400, '无效的会话 ID');
      const id = `${agentType}:${externalId.trim()}`;
      const now = Date.now();
      const cleanId = externalId.trim();
      const safeTitle = String(entry.title || '').trim().slice(0, 300) || `${agentType} 会话 ${cleanId.slice(0, 8)}`;
      const safeCwd = typeof entry.cwd === 'string' && entry.cwd.trim() ? entry.cwd.trim() : null;
      const updatedAt = Number(entry.updatedAt) || now;
      const sourceMtime = Number(entry.sourceMtime) || now;
      const sourceSize = Number(entry.sourceSize) || 0;
      const sourcePath = typeof entry.sourcePath === 'string' ? entry.sourcePath : `${agentType}://${cleanId}`;
      // v5 起解析器会额外产出 meta.blocks 与工具块旁表，前缀升级让旧签名自动平滑重导一次
      const signature = 'v5:' + String(entry.signature || `${sourceMtime}:${sourceSize}:${safeTitle}`);
      const sourcePinned = entry.sourcePinned ? 1 : 0;
      const existing = one('SELECT id, source_signature, last_read_seq, message_count, pin_manual, pinned, title, title_source, title_manual FROM mw_agent_session WHERE id=?', id);
      const titleState = resolveTitleState({
        incomingTitle: safeTitle,
        rowTitle: existing?.title,
        rowSource: existing?.title_source,
        rowManual: existing?.title_manual,
      });
      if (existing && existing.source_signature === signature && !force) {
        const titleChanged = existing.title !== titleState.title;
        write(
          `UPDATE mw_agent_session SET title=?, title_source=?, title_manual=?, cwd=COALESCE(?,cwd), source_path=?, source_mtime=?, source_size=?, updated_at=MAX(COALESCE(updated_at,0),?), synced_at=?
           WHERE id=?`,
          titleState.title, titleState.source, titleState.manual, safeCwd, sourcePath, sourceMtime, sourceSize, updatedAt, now, id,
        );
        if (sourcePinned && !existing.pin_manual && !existing.pinned) write('UPDATE mw_agent_session SET pinned=1 WHERE id=?', id);
        return { id, changed: false, titleChanged, messageCount: Number(existing.message_count || 0) };
      }
      const rawLoaded = typeof entry.loadMessages === 'function' ? entry.loadMessages() : entry.messages;
      const rawMessages = Array.isArray(rawLoaded) ? rawLoaded : rawLoaded?.messages;
      const toolEvents = entry.toolEvents || (!Array.isArray(rawLoaded) ? rawLoaded?.toolEvents : null) || [];
      // 原始层：如意 JSONL（解压后）等本地文件形态原样留存，供跨机恢复回放
      const rawText = entry.rawText || (!Array.isArray(rawLoaded) ? rawLoaded?.rawText : '') || '';
      if (rawText) {
        try {
          captureRawText(ctx, {
            agentType,
            format: agentType === 'ruyi' ? 'ruyi-jsonl' : 'workbuddy-json',
            externalId: cleanId, sourcePath, mtime: sourceMtime, size: sourceSize,
            parserVersion: signature, text: rawText,
          });
        } catch {}
      }
      const startedAt = Number(entry.startedAt) || null;
      const cleanMessages = [];
      for (const m of (Array.isArray(rawMessages) ? rawMessages : [])) {
        if (!m || (m.role !== 'user' && m.role !== 'assistant')) continue;
        const body = String(m.body ?? '').trim();
        if (!body) continue;
        cleanMessages.push({ role: m.role, body, at: Number(m.at) || updatedAt, externalId: m.externalId ? String(m.externalId).slice(0, 300) : null, meta: m.meta ? JSON.stringify(m.meta) : null });
      }
      const localRows = existing ? all('SELECT role, body, at, external_id, kind, meta FROM mw_agent_message WHERE session=? AND external_id LIKE ? ORDER BY seq', id, `${LOCAL_EXTERNAL_PREFIX}%`) : [];
      const keptLocal = localRemainder(localRows, cleanMessages.map(m => ({ role: m.role, body: m.body })), { now });
      const totalSeq = cleanMessages.length + keptLocal.length;
      const mergedRows = mergeLocalInTime(
        cleanMessages.map((message, idx) => ({ role: message.role, body: message.body, at: Number(message.at) || updatedAt, externalId: message.externalId || `sync:${idx + 1}`, kind: 'chat', meta: message.meta || null })),
        keptLocal.map(message => ({ role: message.role, body: message.body, at: Number(message.at) || now, externalId: message.external_id || (LOCAL_EXTERNAL_PREFIX + randomUUID()), kind: message.kind || 'chat', meta: message.meta || null })),
      );
      const lastMsg = mergedRows.at(-1);
      const recentActive = updatedAt && (now - updatedAt <= 10 * 60 * 1000);
      const initialReadSeq = !existing ? (recentActive && lastMsg?.role === 'assistant' ? Math.max(0, totalSeq - 1) : totalSeq) : 0;
      tx(() => {
        write(
          `INSERT INTO mw_agent_session(
            id,agent_type,provider,external_id,title,cwd,model_provider,originator,cli_version,source_path,
            source_mtime,source_size,started_at,updated_at,message_count,synced_at,pinned,pin_manual,source_pinned,last_read_seq,source_signature,title_manual,title_source
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(id) DO UPDATE SET
            agent_type=excluded.agent_type,provider=excluded.provider,title=excluded.title,cwd=COALESCE(excluded.cwd,mw_agent_session.cwd),
            title_manual=excluded.title_manual,title_source=excluded.title_source,
            source_path=excluded.source_path,source_mtime=excluded.source_mtime,source_size=excluded.source_size,
            started_at=COALESCE(mw_agent_session.started_at,excluded.started_at),updated_at=MAX(COALESCE(mw_agent_session.updated_at,0),excluded.updated_at),
            message_count=excluded.message_count,synced_at=excluded.synced_at,
            pinned=CASE WHEN mw_agent_session.pin_manual=1 THEN mw_agent_session.pinned ELSE excluded.pinned END,
            source_pinned=excluded.source_pinned,source_signature=excluded.source_signature`,
          id, agentType, agentType, cleanId, titleState.title, safeCwd, null, null, null, sourcePath, sourceMtime, sourceSize, startedAt, updatedAt,
          cleanMessages.length, now, sourcePinned, 0, sourcePinned, initialReadSeq, signature, titleState.manual, titleState.source,
        );
        write('DELETE FROM mw_agent_message WHERE session=?', id);
        let seq = 0;
        mergedRows.forEach(message => {
          seq += 1;
          write(
            'INSERT INTO mw_agent_message(session,seq,role,body,at,external_id,kind,meta) VALUES (?,?,?,?,?,?,?,?)',
            id, seq, message.role, message.body, message.at, message.externalId, message.kind, message.meta,
          );
        });
        writeToolBlocks(id, toolEvents);
        write('UPDATE mw_agent_session SET message_count=?,updated_at=MAX(COALESCE(updated_at,0),?) WHERE id=?', totalSeq, updatedAt, id);
        projectSessionToCanonical(ctx, id);
      });
      return { id, changed: true, titleChanged: !existing || existing.title !== titleState.title, messageCount: totalSeq };
    },

    removeExternalSessions(agentType, externalIds) {
      const ids = [...new Set((Array.isArray(externalIds) ? externalIds : []).filter(x => typeof x === 'string' && x.trim()).map(x => `${agentType}:${x.trim()}`))].slice(0, 2000);
      if (!ids.length) return 0;
      let removed = 0;
      tx(() => {
        for (let i = 0; i < ids.length; i += 200) {
          const chunk = ids.slice(i, i + 200);
          const ph = chunk.map(() => '?').join(',');
          write(`DELETE FROM mw_agent_message WHERE session IN (${ph})`, ...chunk);
          removed += Number(write(`DELETE FROM mw_agent_session WHERE agent_type=? AND id IN (${ph})`, agentType, ...chunk)?.changes || 0);
        }
      });
      return removed;
    },

    replaceSessionMessages(id, messages, { touchUpdated = false, updatedAt = null } = {}) {
      const now = Date.now();
      const localRows = all(`SELECT role,body,at,external_id,kind,meta FROM mw_agent_message WHERE session=? AND external_id LIKE ? ORDER BY seq`, id, LOCAL_EXTERNAL_PREFIX + '%');
      const clean = (Array.isArray(messages) ? messages : []).filter(m => m && (m.role === 'user' || m.role === 'assistant') && (String(m.body ?? '').trim() || m.meta?.images?.length));
      const keptLocal = localRemainder(localRows, clean, { now });
      const mergedRows = mergeLocalInTime(
        clean.map(m => ({ role: m.role, body: String(m.body), at: m.at ? Number(m.at) : now, externalId: m.externalId ? String(m.externalId) : null, kind: 'chat', meta: m.meta ? JSON.stringify(m.meta) : null })),
        keptLocal.map(m => ({ role: m.role, body: m.body, at: Number(m.at) || now, externalId: m.external_id || (LOCAL_EXTERNAL_PREFIX + randomUUID()), kind: m.kind || 'chat', meta: m.meta || null })),
      );
      tx(() => {
        write('DELETE FROM mw_agent_message WHERE session=?', id);
        write('DELETE FROM mw_agent_tool_block WHERE session=?', id);
        let seq = 0;
        for (const m of mergedRows) {
          seq += 1;
          write(
            'INSERT INTO mw_agent_message(session,seq,role,body,at,external_id,kind,meta) VALUES (?,?,?,?,?,?,?,?)',
            id, seq, m.role, m.body, m.at, m.externalId || `export:${seq}`, m.kind, m.meta,
          );
        }
        const explicitUpdatedAt = Number(updatedAt) > 0 ? Number(updatedAt) : 0;
        write('UPDATE mw_agent_session SET message_count=?,synced_at=?,last_read_seq=MIN(last_read_seq,?),updated_at=CASE WHEN ? > 0 THEN ? WHEN ? THEN ? ELSE updated_at END WHERE id=?', seq, now, seq, explicitUpdatedAt, explicitUpdatedAt, touchUpdated ? 1 : 0, now, id);
        projectSessionToCanonical(ctx, id);
      });
      return detailOf(id);
    },

    /** 将豆包会话列表时间校准到上游源时间与本地真实直聊时间（允许下修此前被重导时刻污染的 updated_at） */
    setSessionUpdatedAt(id, at) {
      const ts = Number(at) || 0;
      write('UPDATE mw_agent_session SET updated_at=? WHERE id=?', ts, id);
      return ts;
    },

    appendSessionMessages(id, items) {
      const now = Date.now();
      const clean = (Array.isArray(items) ? items : []).filter(m => m && (m.role === 'user' || m.role === 'assistant') && String(m.body ?? '').trim());
      tx(() => {
        let seq = Number(one('SELECT COALESCE(MAX(seq),0) AS maxSeq FROM mw_agent_message WHERE session=?', id)?.maxSeq || 0);
        for (const m of clean) {
          seq += 1;
          write(
            'INSERT INTO mw_agent_message(session,seq,role,body,at,external_id,kind,meta) VALUES (?,?,?,?,?,?,?,?)',
            id, seq, m.role, String(m.body), Number(m.at) || now, m.externalId ? String(m.externalId) : LOCAL_EXTERNAL_PREFIX + randomUUID(), typeof m.kind === 'string' && m.kind ? m.kind.slice(0, 40) : 'chat', m.meta ? JSON.stringify(m.meta) : null,
          );
        }
        write('UPDATE mw_agent_session SET message_count=?,updated_at=? WHERE id=?', seq, now, id);
        projectSessionToCanonical(ctx, id);
      });
      return detailOf(id);
    },

    updateLocalMessage(externalId, { body, kind, meta, at } = {}) {
      if (typeof externalId !== 'string' || !externalId.startsWith(LOCAL_EXTERNAL_PREFIX)) return 0;
      const row = one('SELECT session FROM mw_agent_message WHERE external_id=?', externalId);
      if (!row) return 0;
      const hasAt = Number(at) > 0;
      write(
        'UPDATE mw_agent_message SET body=COALESCE(?,body),kind=COALESCE(?,kind),meta=CASE WHEN ? THEN ? ELSE meta END,at=CASE WHEN ? THEN ? ELSE at END WHERE external_id=?',
        body == null ? null : String(body), kind || null, meta !== undefined ? 1 : 0, meta ? JSON.stringify(meta) : null,
        hasAt ? 1 : 0, hasAt ? Number(at) : 0, externalId,
      );
      if (hasAt) write('UPDATE mw_agent_session SET updated_at=MAX(COALESCE(updated_at,0),?) WHERE id=?', Number(at), row.session);
      try { projectSessionToCanonical(ctx, row.session); } catch {}
      return row.session;
    },

    listRunningProgressMessages(sessionId = null) {
      const cols = 'session, external_id, body, at, meta';
      const cond = "kind='progress' AND json_extract(meta, '$.status')='running'";
      const rows = sessionId
        ? all(`SELECT ${cols} FROM mw_agent_message WHERE session=? AND ${cond}`, sessionId)
        : all(`SELECT ${cols} FROM mw_agent_message WHERE ${cond}`);
      return rows.map(r => ({ sessionId: r.session, externalId: r.external_id, body: r.body, at: r.at, meta: r.meta }));
    },

    agentSessionUnread() {
      return unreadSummary();
    },

    markAgentSessionRead(data = {}) {
      if (data?.all) {
        write('UPDATE mw_agent_session SET last_read_seq=(SELECT COALESCE(MAX(seq),0) FROM mw_agent_message m WHERE m.session=mw_agent_session.id)');
        return unreadSummary();
      }
      const id = typeof data?.id === 'string' ? data.id : '';
      if (!id || id.length > 300) throw new Fault(400, '无效的会话 ID');
      if (!one('SELECT id FROM mw_agent_session WHERE id=?', id)) throw new Fault(404, 'Agent 会话不存在或已清空');
      const seqArg = data.seq != null && Number.isFinite(Number(data.seq)) ? Number(data.seq) : null;
      write('UPDATE mw_agent_session SET last_read_seq=MAX(last_read_seq,COALESCE(?,(SELECT COALESCE(MAX(seq),0) FROM mw_agent_message WHERE session=?))) WHERE id=?', seqArg, id, id);
      return unreadSummary();
    },

    getAgentSetting(key) {
      return setting(String(key));
    },
    setAgentSetting(key, value) {
      setSetting(String(key), value);
    },

    /** 原始层文本留存（豆包导出/如意 JSONL 等适配层之外的平台原始形态） */
    mwRawCaptureText(data = {}) {
      const text = String(data?.text ?? '');
      if (!text) return { inserted: 0 };
      return captureRawText(ctx, {
        agentType: String(data?.agentType || 'unknown').slice(0, 40),
        format: String(data?.format || 'generic-text').slice(0, 80),
        externalId: String(data?.externalId || '').slice(0, 300),
        sourcePath: String(data?.sourcePath || ''),
        mtime: Number(data?.mtime) || 0,
        size: Number(data?.size) || Buffer.byteLength(text, 'utf8'),
        parserVersion: String(data?.parserVersion || CANONICAL_PARSER_VERSION),
        text,
        jsonLines: data?.jsonLines !== false,
      });
    },

    /* ===== 原始层读取/下载落库（M3b 云端 raw 同步与恢复，仅主进程内部调用，不放 preload/手机白名单） ===== */
    mwRawListSources(data = {}) {
      return { sources: listRawSources(ctx, { limit: data?.limit, agentType: data?.agentType }) };
    },
    mwRawGetSource(data = {}) {
      return getRawSource(ctx, String(data?.sourceId || ''));
    },
    mwRawListEvents(data = {}) {
      return {
        events: listRawEvents(ctx, {
          sourceId: String(data?.sourceId || ''),
          afterLine: data?.afterLine,
          limit: data?.limit,
        }),
      };
    },
    mwRawUpsertSource(data = {}) {
      return upsertRawSource(ctx, data?.source || data || {});
    },
    mwRawInsertEvents(data = {}) {
      return insertRawEvents(ctx, String(data?.sourceId || ''), Array.isArray(data?.events) ? data.events : []);
    },

    /** 存量会话回填 canonical 适配层（分批，每会话独立事务）；桌面启动后后台调用 */
    mwCanonicalBackfill(data = {}) {
      const limit = Math.min(1000, Math.max(1, Number(data?.limit) || 200));
      const agentType = typeof data?.agentType === 'string' ? data.agentType.slice(0, 40) : '';
      return backfillCanonicalSessions(ctx, { limit, agentType });
    },

    /** 读取会话的 canonical 统一结构（云端同步/多端适配/诊断） */
    mwCanonicalSession(data = {}) {
      const id = typeof data?.id === 'string' ? data.id : '';
      if (!id) throw new Fault(400, '无效的会话 ID');
      const canonical = getCanonicalSession(ctx, id);
      if (!canonical) throw new Fault(404, '适配结构不存在，可先执行 mwCanonicalBackfill');
      return canonical;
    },

    clearAgentSessions() {
      tx(() => {
        write('DELETE FROM mw_agent_message');
        write('DELETE FROM mw_agent_session');
        write('DELETE FROM mw_raw_event');
        write('DELETE FROM mw_raw_source');
        setSetting(ENABLED_KEY, '0');
        write('DELETE FROM mw_setting WHERE key=?', LAST_SYNC_KEY);
      });
      return state();
    },
  };
  try { repairLocalTurnTimestamps(); } catch {}
  return api;
}
