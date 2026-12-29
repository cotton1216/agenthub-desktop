/**
 * 会话双模存储：
 * - 原始层 mw_raw_source / mw_raw_event：按平台原样留存事件流/导出文本，恢复时优先回放原始形态；
 * - 适配层 mw_canonical_session / mw_canonical_message / mw_canonical_block：
 *   跨平台统一的会话、消息与内容块模型，供 Hub 多端展示、搜索、云端同步使用。
 *
 * 设计约束：
 * - 适配层是现有 mw_agent_session / mw_agent_message / mw_agent_tool_block 的「投影」，
 *   现有前端与 RPC 契约不变；投影可随时由旧表重建（backfillCanonicalSessions）。
 * - 原始层只追加、不解析改写 payload（除 JSON 行的轻量索引字段外），格式漂移时重跑解析即可。
 * - 本模块只依赖 ctx 的 one/all/write/tx，不直接持有 db，便于在既有事务内调用。
 */
import { createHash } from 'node:crypto';

export const CANONICAL_PARSER_VERSION = 'canonical-v1';

export function sha256Text(text) {
  return createHash('sha256').update(String(text ?? '')).digest('hex');
}

/** 兼容 ISO8601 字符串与 epoch 毫秒/秒，返回毫秒时间戳；无法解析返回 null */
export function parseEventTime(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 1e12 ? Math.trunc(value) : Math.trunc(value * 1000);
  }
  const text = String(value);
  if (/^\d+$/.test(text)) return parseEventTime(Number(text));
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? ms : null;
}

function safeJsonParse(text, fallback = null) {
  if (!text) return fallback;
  try { return JSON.parse(text); } catch { return fallback; }
}

function stableDedupeKey(role, externalId, seq, text) {
  if (externalId) return `ext:${String(externalId)}`;
  return `seq:${seq}:${sha256Text(`${role}\n${text}`).slice(0, 24)}`;
}

/**
 * 原始层：把一份原始文本（Codex rollout JSONL、如意 JSONL、豆包导出 JSON 等）按行/逐条留存。
 * 同一 sourceId 下 line_no 唯一，重复同步只追加新行，天然增量、幂等。
 *
 * @param {object} ctx { one, write }
 * @param {object} opts
 * @param {string} opts.agentType codex/doubao/ruyi/workbuddy...
 * @param {string} opts.format codex-rollout-jsonl / ruyi-jsonl / doubao-export-json / generic-text
 * @param {string} [opts.externalId]
 * @param {string} [opts.sourcePath]
 * @param {number} [opts.mtime]
 * @param {number} [opts.size]
 * @param {string} [opts.parserVersion]
 * @param {string} opts.text 原始文件/导出全文
 * @param {boolean} [opts.jsonLines=true] 为 true 时逐行解析事件索引字段；false 时整段作为 line_no=1
 * @returns {{sourceId:string, inserted:number, eventCount:number, sha256:string}}
 */
/** 只保留文件名（禁止路径分隔符与 ..），用于跨机回放时还原原始 rollout 文件名/日期目录 */
export function safeRawSourceName(name) {
  const base = String(name || '').split(/[\\/]/).pop().trim();
  if (!base || base === '.' || base === '..') return '';
  return /^[A-Za-z0-9._-]{1,200}$/.test(base) ? base : '';
}

export function captureRawText(ctx, opts = {}) {
  const { one, write } = ctx;
  const agentType = String(opts.agentType || 'unknown');
  const format = String(opts.format || 'generic-text');
  const sourcePath = String(opts.sourcePath || '');
  const sourceName = safeRawSourceName(opts.sourceName || sourcePath);
  const externalId = String(opts.externalId || '');
  const originalText = typeof opts.text === 'string' ? opts.text : '';
  // 单源原始文本上限 2000 万字符，防止异常导出撑爆本机 SQLite；截断处加标记
  const MAX_RAW_CHARS = 20_000_000;
  const text = originalText.length > MAX_RAW_CHARS
    ? originalText.slice(0, MAX_RAW_CHARS) + '\n[hub raw capture truncated]'
    : originalText;
  const sourceId = `raw:${agentType}:${sha256Text(sourcePath || externalId || format).slice(0, 24)}`;
  const now = Date.now();
  const fileHash = sha256Text(originalText);

  const existing = one('SELECT id,event_count FROM mw_raw_source WHERE id=?', sourceId);
  if (!existing) {
    write(
      `INSERT INTO mw_raw_source(id,agent_type,format,external_id,source_path,source_name,source_mtime,source_size,sha256,event_count,captured_at,parser_version)
       VALUES (?,?,?,?,?,?,?,?,?,0,?,?)`,
      sourceId, agentType, format, externalId, sourcePath, sourceName,
      Number(opts.mtime) || 0, Number(opts.size) || Buffer.byteLength(text, 'utf8'),
      fileHash, now, String(opts.parserVersion || CANONICAL_PARSER_VERSION),
    );
  }

  const lines = opts.jsonLines === false
    ? (text.trim() ? [text] : [])
    : text.split(/\r?\n/).filter(line => line.trim().length > 0);
  const truncated = originalText.length !== text.length;

  let inserted = 0;
  lines.forEach((line, index) => {
    const lineNo = index + 1;
    let eventKind = '';
    let eventType = '';
    let eventExternalId = '';
    let at = null;
    const trimmed = line.length > 2_000_000 ? line.slice(0, 2_000_000) : line;
    if (opts.jsonLines !== false) {
      const rec = safeJsonParse(trimmed);
      if (rec && typeof rec === 'object') {
        eventKind = String(rec.type || rec.kind || '').slice(0, 80);
        eventType = String(rec.payload?.type || rec.event || '').slice(0, 80);
        eventExternalId = String(
          rec.payload?.id || rec.payload?.call_id || rec.payload?.item_id || rec.id || '',
        ).slice(0, 300);
        at = parseEventTime(rec.timestamp || rec.at || rec.time);
      }
    }
    const info = write(
      `INSERT OR IGNORE INTO mw_raw_event(source_id,line_no,event_kind,event_type,external_id,at,payload,payload_sha256)
       VALUES (?,?,?,?,?,?,?,?)`,
      sourceId, lineNo, eventKind, eventType, eventExternalId, at, trimmed, sha256Text(trimmed),
    );
    inserted += Number(info?.changes || 0);
  });

  const eventCount = Number(one('SELECT COUNT(*) AS n FROM mw_raw_event WHERE source_id=?', sourceId)?.n || 0);
  write(
    `UPDATE mw_raw_source SET external_id=CASE WHEN ?='' THEN external_id ELSE ? END,
       source_mtime=?,source_size=?,sha256=?,event_count=?,captured_at=?,parser_version=? WHERE id=?`,
    externalId, externalId,
    Number(opts.mtime) || 0, Number(opts.size) || Buffer.byteLength(text, 'utf8'),
    fileHash, eventCount, now, String(opts.parserVersion || CANONICAL_PARSER_VERSION), sourceId,
  );
  return { sourceId, inserted, eventCount, sha256: fileHash, truncated };
}

/**
 * 把一条 mw_agent_message 行 + 解析后的 meta 转成统一内容块。
 * 块类型：text / thinking / attachment / progress / system_note
 */
export function blocksFromMessage(row, meta) {
  const blocks = [];
  const kind = String(row.kind || 'chat');
  const metaObj = meta && typeof meta === 'object' ? meta : {};

  const metaBlocks = Array.isArray(metaObj.blocks) ? metaObj.blocks : [];
  let usedMetaText = false;
  for (const b of metaBlocks) {
    if (!b || typeof b !== 'object') continue;
    const type = String(b.type || '');
    const text = String(b.text ?? b.content ?? '');
    if (type === 'reasoning' || type === 'thinking') {
      if (text.trim()) blocks.push({ block_type: 'thinking', payload: { text } });
    } else if (type === 'text' || type === 'markdown') {
      if (text.trim()) {
        blocks.push({ block_type: 'text', payload: { text, format: type === 'markdown' ? 'markdown' : 'plain' } });
        usedMetaText = true;
      }
    }
  }

  const body = String(row.body ?? '');
  if (!usedMetaText && body.trim()) {
    blocks.push({ block_type: 'text', payload: { text: body, format: 'markdown' } });
  }

  if (Array.isArray(metaObj.images) && metaObj.images.length) {
    for (const image of metaObj.images.slice(0, 8)) {
      const src = typeof image === 'string' ? image : (image?.src || image?.url || '');
      if (!src) continue;
      blocks.push({
        block_type: 'attachment',
        payload: { kind: 'image', src, mime: image?.mime || '' },
      });
    }
  }

  if (Array.isArray(metaObj.steps) && metaObj.steps.length) {
    blocks.push({ block_type: 'progress', payload: { steps: metaObj.steps } });
  }

  if (kind === 'handoff' || kind === 'receipt') {
    blocks.push({
      block_type: 'system_note',
      payload: { card: kind, from: metaObj.fromSessionId || '', to: metaObj.targetSessionId || '', status: metaObj.status || '' },
    });
  }

  if (!blocks.length) {
    blocks.push({ block_type: 'text', payload: { text: body, format: 'markdown' } });
  }
  return blocks;
}

function timeSourceOf(row, meta) {
  const ext = String(row.external_id || '');
  if (ext.startsWith('local:')) return 'local';
  if (meta?.timeApprox === true) return 'approx';
  if (meta?.timeSource === 'received') return 'received';
  return 'source';
}

/**
 * 适配层投影：从现有 mw_agent_session/message/tool_block 重建某会话的 canonical 数据。
 * 幂等：先删该会话 canonical 行再写；raw_source_id 按 agent_type + external_id/source_path 关联。
 * 调用方应在事务内调用（函数自身不开事务）。
 */
export function projectSessionToCanonical(ctx, sessionId, { now = Date.now(), parserVersion = CANONICAL_PARSER_VERSION } = {}) {
  const { one, all, write } = ctx;
  const session = one('SELECT * FROM mw_agent_session WHERE id=?', sessionId);
  if (!session) return null;

  const messages = all('SELECT * FROM mw_agent_message WHERE session=? ORDER BY seq', sessionId);
  const toolBlocks = all('SELECT * FROM mw_agent_tool_block WHERE session=? ORDER BY seq', sessionId);

  const raw = one(
    `SELECT id FROM mw_raw_source
     WHERE agent_type=? AND (external_id=? OR (? != '' AND source_path=?))
     ORDER BY captured_at DESC LIMIT 1`,
    session.agent_type, session.external_id || '', session.source_path || '', session.source_path || '',
  );

  const contentHash = sha256Text(
    messages.map(m => [m.seq, m.role, m.body, m.at, m.external_id, m.kind, m.meta || ''].join('\u0001')).join('\u0002')
    + '||tools:' + toolBlocks.map(t => [t.seq, t.block_type, t.call_id, t.name, t.content, t.is_error, t.at].join('\u0001')).join('\u0002'),
  );

  write(
    `INSERT INTO mw_canonical_session(
       id,agent_type,external_id,raw_source_id,title,cwd,model,effort,started_at,updated_at,parser_version,content_hash,updated_canonical_at
     ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET
       agent_type=excluded.agent_type,external_id=excluded.external_id,raw_source_id=excluded.raw_source_id,
       title=excluded.title,cwd=excluded.cwd,model=excluded.model,effort=excluded.effort,
       started_at=excluded.started_at,updated_at=excluded.updated_at,parser_version=excluded.parser_version,
       content_hash=excluded.content_hash,updated_canonical_at=excluded.updated_canonical_at`,
    session.id, session.agent_type, session.external_id || '', raw?.id || null,
    session.title || '', session.cwd || null, '', '',
    session.started_at || null, session.updated_at || null, parserVersion, contentHash, now,
  );

  write('DELETE FROM mw_canonical_block WHERE session_id=?', sessionId);
  write('DELETE FROM mw_canonical_message WHERE session_id=?', sessionId);

  let turnSeq = 0;
  let lastRole = '';
  let blockCount = 0;

  for (const row of messages) {
    if (row.role === 'user' && lastRole !== 'user') turnSeq += 1;
    lastRole = row.role;
    const meta = safeJsonParse(row.meta, null);
    const blocks = blocksFromMessage(row, meta);
    const dedupeKey = stableDedupeKey(row.role, row.external_id, row.seq, row.body);
    const info = write(
      `INSERT INTO mw_canonical_message(
         session_id,seq,turn_seq,role,kind,at,time_source,external_id,dedupe_key,text,meta
       ) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      sessionId, Number(row.seq), turnSeq, row.role, row.kind || 'chat',
      row.at || null, timeSourceOf(row, meta), row.external_id || '', dedupeKey,
      String(row.body ?? ''), row.meta || null,
    );
    const messageId = Number(info.lastInsertRowid);
    blocks.forEach((block, idx) => {
      write(
        `INSERT INTO mw_canonical_block(message_id,session_id,idx,block_type,role,name,call_id,status,payload)
         VALUES (?,?,?,?,?,?,?,?,?)`,
        messageId, sessionId, idx, block.block_type, row.role,
        block.name || '', block.call_id || '', block.status || '',
        JSON.stringify(block.payload ?? {}),
      );
      blockCount += 1;
    });
  }

  // 工具调用/结果在旧表中独立于消息 seq，统一挂为 message_id=NULL 的会话级块，按工具时序排列
  for (const tool of toolBlocks) {
    const isCall = tool.block_type === 'tool-call';
    write(
      `INSERT INTO mw_canonical_block(message_id,session_id,idx,block_type,role,name,call_id,status,payload)
       VALUES (NULL,?,?,?,?,?,?,?,?)`,
      sessionId, Number(tool.seq) + 100000,
      isCall ? 'tool_call' : 'tool_result',
      isCall ? 'assistant' : 'tool',
      tool.name || '', tool.call_id || '',
      tool.is_error ? 'error' : (isCall ? 'running' : 'done'),
      JSON.stringify({
        content: String(tool.content || ''),
        isError: Boolean(tool.is_error),
        at: tool.at || null,
      }),
    );
    blockCount += 1;
  }

  return {
    sessionId,
    messages: messages.length,
    toolEvents: toolBlocks.length,
    blocks: blockCount,
    contentHash,
    rawSourceId: raw?.id || null,
  };
}

/**
 * 存量回填：把缺少 canonical 投影或内容哈希过期的会话批量重建。
 * 每个会话独立事务，单批失败不影响其余会话。
 */
export function backfillCanonicalSessions(ctx, { limit = 200, agentType = '', now = Date.now() } = {}) {
  const { all, one, tx } = ctx;
  const params = [];
  // 回填只负责“缺失投影”的会话；已有投影的内容过期由各同步链路在写库后实时重建。
  let where = `c.id IS NULL`;
  if (agentType) { where += ' AND s.agent_type=?'; params.push(agentType); }
  const rows = all(
    `SELECT s.id FROM mw_agent_session s
     LEFT JOIN mw_canonical_session c ON c.id=s.id
     WHERE ${where} ORDER BY s.updated_at DESC LIMIT ?`,
    ...params, Number(limit),
  );
  const processed = [];
  const errors = [];
  for (const row of rows) {
    try {
      const result = tx(() => projectSessionToCanonical(ctx, row.id, { now }));
      if (result) processed.push(result);
    } catch (error) {
      errors.push({ id: row.id, message: error?.message || String(error) });
    }
  }
  const remaining = Number(one(
    `SELECT COUNT(*) AS n FROM mw_agent_session s LEFT JOIN mw_canonical_session c ON c.id=s.id WHERE c.id IS NULL${agentType ? ' AND s.agent_type=?' : ''}`,
    ...(agentType ? [agentType] : []),
  )?.n || 0);
  return { processed: processed.length, remaining, errors: errors.slice(0, 10), items: processed.slice(0, 20) };
}

/** 读取单个会话的 canonical 投影（云端/多端同步与诊断用） */
export function getCanonicalSession(ctx, sessionId) {
  const { one, all } = ctx;
  const session = one('SELECT * FROM mw_canonical_session WHERE id=?', sessionId);
  if (!session) return null;
  const messages = all(
    'SELECT * FROM mw_canonical_message WHERE session_id=? ORDER BY seq', sessionId,
  ).map(message => {
    const blocks = all(
      'SELECT idx,block_type,role,name,call_id,status,payload FROM mw_canonical_block WHERE message_id=? ORDER BY idx',
      message.id,
    ).map(block => ({ ...block, payload: safeJsonParse(block.payload, {}) }));
    return { ...message, meta: safeJsonParse(message.meta, null), blocks };
  });
  const sessionBlocks = all(
    'SELECT idx,block_type,role,name,call_id,status,payload FROM mw_canonical_block WHERE session_id=? AND message_id IS NULL ORDER BY idx',
    sessionId,
  ).map(block => ({ ...block, payload: safeJsonParse(block.payload, {}) }));
  return { ...session, messages, sessionBlocks };
}

/* ===================== 原始层读取 / 云端下载落库（M3b） ===================== */

/** 列出本机 raw 源（上云推送用），按最近捕获倒序 */
export function listRawSources(ctx, { limit = 200, agentType = '' } = {}) {
  const { all } = ctx;
  const lim = Math.min(1000, Math.max(1, Number(limit) || 200));
  if (agentType) {
    return all(
      'SELECT * FROM mw_raw_source WHERE agent_type=? ORDER BY captured_at DESC LIMIT ?',
      String(agentType).slice(0, 40), lim,
    );
  }
  return all('SELECT * FROM mw_raw_source ORDER BY captured_at DESC LIMIT ?', lim);
}

export function getRawSource(ctx, sourceId) {
  const { one } = ctx;
  return one('SELECT * FROM mw_raw_source WHERE id=?', String(sourceId || ''));
}

/** 按 line_no 游标分页读取 raw 事件（上云分批用） */
export function listRawEvents(ctx, { sourceId, afterLine = 0, limit = 200 } = {}) {
  const { all } = ctx;
  const lim = Math.min(500, Math.max(1, Number(limit) || 200));
  const after = Math.max(0, Number(afterLine) || 0);
  return all(
    `SELECT line_no,event_kind,event_type,external_id,at,payload,payload_sha256
     FROM mw_raw_event WHERE source_id=? AND line_no>? ORDER BY line_no ASC LIMIT ?`,
    String(sourceId || ''), after, lim,
  );
}

/**
 * 云端下载的 raw 源落库：保留云端 sourceId（内容哈希 ID 在不同机器可能因路径不同而不同，
 * 云端 ID 是跨机恢复的关联键）。已存在则只更新元数据，不覆盖本机事件。
 */
export function upsertRawSource(ctx, source = {}) {
  const { one, write } = ctx;
  const id = String(source.id || source.sourceId || '');
  if (!id || id.length > 200) throw new Error('无效的 raw sourceId');
  const existing = one('SELECT id FROM mw_raw_source WHERE id=?', id);
  const now = Date.now();
  const sourceName = safeRawSourceName(source.sourceName || source.source_name || '');
  if (!existing) {
    write(
      `INSERT INTO mw_raw_source(id,agent_type,format,external_id,source_path,source_name,source_mtime,source_size,sha256,event_count,captured_at,parser_version)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      id,
      String(source.agentType || source.agent_type || 'unknown').slice(0, 40),
      String(source.format || 'generic-text').slice(0, 80),
      String(source.externalId || source.external_id || '').slice(0, 300),
      // 云端不保存本机绝对路径；下载后留空，恢复时按 source_name/external_id 重新定位
      '',
      sourceName,
      Number(source.sourceMtime || source.source_mtime) || 0,
      Number(source.totalBytes || source.source_size || source.sourceSize) || 0,
      String(source.sourceSha256 || source.sha256 || '').slice(0, 128),
      Number(source.eventCount || source.event_count) || 0,
      Number(source.capturedAt || source.captured_at) || now,
      String(source.parserVersion || source.parser_version || CANONICAL_PARSER_VERSION),
    );
  } else {
    write(
      `UPDATE mw_raw_source SET agent_type=?,format=?,external_id=?,source_name=COALESCE(NULLIF(?, ''), source_name),sha256=?,event_count=?,parser_version=? WHERE id=?`,
      String(source.agentType || source.agent_type || 'unknown').slice(0, 40),
      String(source.format || 'generic-text').slice(0, 80),
      String(source.externalId || source.external_id || '').slice(0, 300),
      sourceName,
      String(source.sourceSha256 || source.sha256 || '').slice(0, 128),
      Number(source.eventCount || source.event_count) || 0,
      String(source.parserVersion || source.parser_version || CANONICAL_PARSER_VERSION),
      id,
    );
  }
  return { sourceId: id, inserted: !existing };
}

/** 批量写入云端下载的 raw 事件（INSERT OR IGNORE 幂等），返回新增条数 */
export function insertRawEvents(ctx, sourceId, events = []) {
  const { write, one, tx } = ctx;
  const id = String(sourceId || '');
  if (!id || !Array.isArray(events)) return { inserted: 0 };
  let inserted = 0;
  tx(() => {
    for (const ev of events.slice(0, 500)) {
      const lineNo = Math.floor(Number(ev?.lineNo ?? ev?.line_no));
      if (!Number.isFinite(lineNo) || lineNo <= 0) continue;
      const payload = typeof ev?.payload === 'string' ? ev.payload : JSON.stringify(ev?.payload ?? '');
      const info = write(
        `INSERT OR IGNORE INTO mw_raw_event(source_id,line_no,event_kind,event_type,external_id,at,payload,payload_sha256)
         VALUES (?,?,?,?,?,?,?,?)`,
        id, lineNo,
        String(ev.eventKind || ev.event_kind || '').slice(0, 80),
        String(ev.eventType || ev.event_type || '').slice(0, 80),
        String(ev.externalId || ev.external_id || '').slice(0, 300),
        ev.at == null ? null : Number(ev.at),
        payload,
        String(ev.payloadSha256 || ev.payload_sha256 || sha256Text(payload)).slice(0, 128),
      );
      inserted += Number(info?.changes || 0);
    }
    const count = Number(one('SELECT COUNT(*) AS n FROM mw_raw_event WHERE source_id=?', id)?.n || 0);
    write('UPDATE mw_raw_source SET event_count=? WHERE id=?', count, id);
  });
  return { inserted, eventCount: Number(one('SELECT event_count AS n FROM mw_raw_source WHERE id=?', id)?.n || 0) };
}
