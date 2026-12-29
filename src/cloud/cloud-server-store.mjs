import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, timingSafeEqual, scryptSync } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const CLOUD_TOKEN_PREFIX = 'ahcs_';
const HEX64 = /^[a-f0-9]{64}$/;
const SAFE_ID = /^[A-Za-z0-9:_.-]{1,200}$/;

export function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
}

function safeEq(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  return ba.length === bb.length && ba.length > 0 && timingSafeEqual(ba, bb);
}

function clip(v, n) {
  return String(v ?? '').slice(0, n);
}

function likeEscape(s) {
  return String(s || '').replace(/[\\%_]/g, m => '\\' + m);
}

function cleanArtifactName(raw, fallback = '附件') {
  const s = String(raw || '').trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 180);
  return s && s !== '.' && s !== '..' ? s : fallback;
}

/**
 * 云端会话同步存储（服务端专用）：
 * - 令牌只保存 SHA-256 哈希，账号维度 account_id 严格隔离所有查询与写入；
 * - 会话与消息按 (account_id, device_id, origin_id) 归属源设备，源机本地删改不会自动级联清空云端历史；
 * - 增量变更记录 cloud_changes 供其他桌面端按游标增量拉取。
 */
export function createCloudServerStore({
  filePath,
  blobDir = join(dirname(filePath), 'blobs'),
  maxBlobBytes = 12 * 1024 * 1024,
  quotaBytesPerAccount = 2 * 1024 * 1024 * 1024,
  rawQuotaBytesPerAccount = 512 * 1024 * 1024,
  now = () => Date.now(),
} = {}) {
  if (!filePath) throw new Error('cloud server store requires filePath');
  mkdirSync(dirname(filePath), { recursive: true });
  mkdirSync(blobDir, { recursive: true });
  const db = new DatabaseSync(filePath);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS cloud_tokens(
      token_hash TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      revoked INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_cloud_tokens_account ON cloud_tokens(account_id, revoked);
    CREATE TABLE IF NOT EXISTS cloud_sessions(
      account_id TEXT NOT NULL,
      device_id TEXT NOT NULL,
      device_name TEXT NOT NULL DEFAULT '',
      platform TEXT NOT NULL DEFAULT '',
      origin_id TEXT NOT NULL,
      agent_type TEXT NOT NULL,
      title TEXT NOT NULL,
      cwd TEXT,
      model TEXT NOT NULL DEFAULT '',
      effort TEXT NOT NULL DEFAULT '',
      source_external_id TEXT NOT NULL DEFAULT '',
      updated_at INTEGER NOT NULL,
      message_count INTEGER NOT NULL DEFAULT 0,
      preview TEXT NOT NULL DEFAULT '',
      pinned INTEGER NOT NULL DEFAULT 0,
      unread INTEGER NOT NULL DEFAULT 0,
      last_read_seq INTEGER NOT NULL DEFAULT 0,
      rev INTEGER NOT NULL DEFAULT 1,
      content_sig TEXT NOT NULL DEFAULT '',
      synced_at INTEGER NOT NULL,
      PRIMARY KEY(account_id, device_id, origin_id)
    );
    CREATE INDEX IF NOT EXISTS idx_cloud_sessions_list ON cloud_sessions(account_id, updated_at DESC);
    CREATE TABLE IF NOT EXISTS cloud_messages(
      account_id TEXT NOT NULL,
      device_id TEXT NOT NULL,
      origin_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      role TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'chat',
      body TEXT NOT NULL,
      at INTEGER NOT NULL,
      external_id TEXT NOT NULL DEFAULT '',
      meta_json TEXT,
      hash TEXT NOT NULL,
      PRIMARY KEY(account_id, device_id, origin_id, seq)
    );
    CREATE TABLE IF NOT EXISTS cloud_changes(
      change_id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id TEXT NOT NULL,
      device_id TEXT NOT NULL,
      origin_id TEXT NOT NULL,
      rev INTEGER NOT NULL,
      at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_cloud_changes_pull ON cloud_changes(account_id, change_id);
    CREATE TABLE IF NOT EXISTS cloud_artifacts(
      account_id TEXT NOT NULL,
      device_id TEXT NOT NULL,
      origin_id TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      name TEXT NOT NULL,
      mime TEXT NOT NULL DEFAULT 'application/octet-stream',
      size INTEGER NOT NULL DEFAULT 0,
      kind TEXT NOT NULL DEFAULT 'other',
      seq INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY(account_id, device_id, origin_id, sha256)
    );
    CREATE INDEX IF NOT EXISTS idx_cloud_artifacts_list ON cloud_artifacts(account_id, updated_at DESC);
    CREATE TABLE IF NOT EXISTS cloud_blobs(
      account_id TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      size INTEGER NOT NULL,
      mime TEXT NOT NULL DEFAULT 'application/octet-stream',
      created_at INTEGER NOT NULL,
      PRIMARY KEY(account_id, sha256)
    );
    CREATE TABLE IF NOT EXISTS cloud_accounts(
      account_id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      display_name TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL DEFAULT 'user',
      status TEXT NOT NULL DEFAULT 'active',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      last_login_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_cloud_accounts_username ON cloud_accounts(username, status);
    CREATE TABLE IF NOT EXISTS cloud_send_tasks(
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      device_id TEXT NOT NULL,
      origin_id TEXT NOT NULL,
      body TEXT NOT NULL,
      client_msg_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued',
      attempts INTEGER NOT NULL DEFAULT 0,
      not_before INTEGER NOT NULL DEFAULT 0,
      result TEXT NOT NULL DEFAULT '',
      error TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      claimed_at INTEGER NOT NULL DEFAULT 0,
      finished_at INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      UNIQUE(account_id, client_msg_id)
    );
    CREATE INDEX IF NOT EXISTS idx_cloud_send_claim ON cloud_send_tasks(account_id, device_id, status, not_before, created_at);
    CREATE INDEX IF NOT EXISTS idx_cloud_send_web_list ON cloud_send_tasks(account_id, device_id, origin_id, created_at DESC);
    /* M3b 原始层 raw 上云：账号隔离，仅用于同平台回放/跨平台恢复；不进消息镜像、不提供网页明文浏览 */
    CREATE TABLE IF NOT EXISTS cloud_raw_sources(
      account_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      agent_type TEXT NOT NULL DEFAULT '',
      format TEXT NOT NULL DEFAULT '',
      external_id TEXT NOT NULL DEFAULT '',
      source_name TEXT NOT NULL DEFAULT '',
      source_sha256 TEXT NOT NULL DEFAULT '',
      event_count INTEGER NOT NULL DEFAULT 0,
      total_bytes INTEGER NOT NULL DEFAULT 0,
      payload_version INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY(account_id, source_id)
    );
    CREATE TABLE IF NOT EXISTS cloud_raw_events(
      account_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      line_no INTEGER NOT NULL,
      event_kind TEXT NOT NULL DEFAULT '',
      event_type TEXT NOT NULL DEFAULT '',
      external_id TEXT NOT NULL DEFAULT '',
      at INTEGER,
      payload TEXT NOT NULL,
      payload_sha256 TEXT NOT NULL DEFAULT '',
      PRIMARY KEY(account_id, source_id, line_no)
    );
    CREATE INDEX IF NOT EXISTS idx_cloud_raw_events_line ON cloud_raw_events(account_id, source_id, line_no);
  `);
  try { chmodSync(filePath, 0o600); } catch {}

  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const tx = fn => {
    db.exec('BEGIN IMMEDIATE');
    try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
  };

  // M3a：云端消息携带 canonical blocks（旧库平滑加列）
  const cloudMessageCols = all('PRAGMA table_info(cloud_messages)').map(c => c.name);
  if (!cloudMessageCols.includes('blocks_json')) {
    db.exec('ALTER TABLE cloud_messages ADD COLUMN blocks_json TEXT');
  }
  // M3c：raw 源文件名（仅 basename，用于跨机还原分页 rollout 文件名/日期目录；旧库平滑加列）
  const rawSourceCols = all('PRAGMA table_info(cloud_raw_sources)').map(c => c.name);
  if (rawSourceCols.length && !rawSourceCols.includes('source_name')) {
    db.exec("ALTER TABLE cloud_raw_sources ADD COLUMN source_name TEXT NOT NULL DEFAULT ''");
  }

  const tokenHashOf = token => sha256Hex(String(token || ''));

  function issueToken({ accountId, label = '', token = '' } = {}) {
    const acc = clip(accountId, 80).trim();
    if (!/^[A-Za-z0-9_.@-]{1,80}$/.test(acc)) throw new Error('accountId 只能包含字母数字 _ . @ -');
    const plain = String(token || '').trim() || (CLOUD_TOKEN_PREFIX + randomBytes(24).toString('base64url'));
    if (plain.length < 32 || plain.length > 200) throw new Error('token 长度需在 32~200 之间');
    const h = tokenHashOf(plain);
    run('INSERT INTO cloud_tokens(token_hash,account_id,label,created_at,revoked) VALUES(?,?,?,?,0) ON CONFLICT(token_hash) DO UPDATE SET account_id=excluded.account_id,label=excluded.label,revoked=0',
      h, acc, clip(label, 120), now());
    return { token: plain, tokenHash: h, accountId: acc };
  }

  function authenticate(token) {
    const raw = String(token || '').trim();
    if (raw.length < 32 || raw.length > 200) return null;
    const h = tokenHashOf(raw);
    const row = one('SELECT token_hash,account_id,label FROM cloud_tokens WHERE token_hash=? AND revoked=0', h);
    if (!row || !safeEq(row.token_hash, h)) return null;
    const acct = one('SELECT account_id,username,display_name,role,status FROM cloud_accounts WHERE account_id=?', row.account_id);
    if (acct && acct.status !== 'active') return null;
    return { accountId: row.account_id, label: row.label, role: acct?.role || 'user', username: acct?.username || '', displayName: acct?.display_name || '' };
  }

  function revokeToken({ token = '', tokenHash = '' } = {}) {
    const h = tokenHash || tokenHashOf(token);
    if (!h) return false;
    const r = run('UPDATE cloud_tokens SET revoked=1 WHERE token_hash=?', h);
    return Number(r.changes) > 0;
  }

  function listTokens({ accountId = '' } = {}) {
    const rows = accountId
      ? all('SELECT token_hash,account_id,label,created_at,revoked FROM cloud_tokens WHERE account_id=? ORDER BY created_at DESC', accountId)
      : all('SELECT token_hash,account_id,label,created_at,revoked FROM cloud_tokens ORDER BY created_at DESC LIMIT 200');
    return rows.map(r => ({ tokenPrefix: r.token_hash.slice(0, 10), accountId: r.account_id, label: r.label, createdAt: r.created_at, revoked: Boolean(r.revoked) }));
  }

  function blobPath(accountId, sha) {
    const scope = sha256Hex(String(accountId)).slice(0, 16);
    return join(blobDir, scope, sha);
  }

  function putBlob({ accountId, sha256, mime = 'application/octet-stream', buffer }) {
    const sha = String(sha256 || '').toLowerCase();
    if (!HEX64.test(sha)) throw Object.assign(new Error('无效的图片哈希'), { status: 400 });
    if (!Buffer.isBuffer(buffer) || buffer.length === 0 || buffer.length > maxBlobBytes) {
      throw Object.assign(new Error('图片大小不合法'), { status: 400 });
    }
    if (sha256Hex(buffer) !== sha) throw Object.assign(new Error('图片内容哈希校验不一致'), { status: 400 });
    const used = Number(one('SELECT COALESCE(SUM(size),0) AS s FROM cloud_blobs WHERE account_id=?', accountId)?.s || 0);
    const existing = one('SELECT size FROM cloud_blobs WHERE account_id=? AND sha256=?', accountId, sha);
    if (!existing && used + buffer.length > quotaBytesPerAccount) {
      throw Object.assign(new Error('账号云端附件配额已满'), { status: 507 });
    }
    const p = blobPath(accountId, sha);
    mkdirSync(dirname(p), { recursive: true });
    if (!existsSync(p)) writeFileSync(p, buffer, { mode: 0o600 });
    run('INSERT INTO cloud_blobs(account_id,sha256,size,mime,created_at) VALUES(?,?,?,?,?) ON CONFLICT(account_id,sha256) DO NOTHING',
      accountId, sha, buffer.length, clip(mime, 100) || 'application/octet-stream', now());
    return { sha256: sha, size: buffer.length, deduped: Boolean(existing) };
  }

  function getBlob({ accountId, sha256 }) {
    const sha = String(sha256 || '').toLowerCase();
    if (!HEX64.test(sha)) return null;
    const meta = one('SELECT size,mime FROM cloud_blobs WHERE account_id=? AND sha256=?', accountId, sha);
    if (!meta) return null;
    const p = blobPath(accountId, sha);
    if (!existsSync(p)) return null;
    return { path: p, size: statSync(p).size, mime: meta.mime || 'application/octet-stream' };
  }

  const ALLOWED_BLOCK_TYPES = new Set(['text', 'thinking', 'attachment', 'progress', 'system_note', 'tool_call', 'tool_result']);

  /** 校验并裁剪 canonical blocks：类型白名单、数量/体积上限、payload 字符串截断；非法块丢弃而非整批失败 */
  function cleanBlocks(blocks) {
    if (!Array.isArray(blocks)) return null;
    const out = [];
    // 分级截断：先限字符串长度与集合规模；payload 整体仍超预算时进一步压缩，保证最终是合法 JSON
    const capStrings = (v, depth = 0, maxStr = 6000) => {
      if (depth > 6) return '';
      if (typeof v === 'string') return v.length > maxStr ? v.slice(0, maxStr) : v;
      if (Array.isArray(v)) return v.slice(0, 60).map(item => capStrings(item, depth + 1, maxStr));
      if (v && typeof v === 'object') {
        const o = {};
        for (const [k, val] of Object.entries(v).slice(0, 30)) o[k] = capStrings(val, depth + 1, maxStr);
        return o;
      }
      return v;
    };
    for (const b of blocks.slice(0, 200)) {
      if (!b || typeof b !== 'object') continue;
      const type = clip(b.block_type || b.type || 'text', 30);
      if (!ALLOWED_BLOCK_TYPES.has(type)) continue;
      let payload = {};
      if (b.payload && typeof b.payload === 'object') {
        payload = capStrings(b.payload);
        let ps = JSON.stringify(payload);
        if (ps.length > 12_000) {
          payload = capStrings(b.payload, 0, 1200);
          ps = JSON.stringify(payload);
        }
        if (ps.length > 12_000 && payload && typeof payload === 'object' && !Array.isArray(payload)) {
          const keys = Object.keys(payload).slice(0, 8);
          const slim = {};
          for (const k of keys) slim[k] = payload[k];
          payload = slim;
        }
      }
      out.push({
        idx: Math.max(0, Math.floor(Number(b.idx) || 0)),
        block_type: type,
        role: clip(b.role || '', 20),
        name: clip(b.name || '', 160),
        call_id: clip(b.call_id || b.callId || '', 200),
        status: clip(b.status || '', 30),
        payload,
      });
    }
    return out.length ? JSON.stringify(out) : null;
  }

  function cleanMessage(m) {
    const seq = Math.max(1, Math.floor(Number(m?.seq) || 0));
    const role = clip(m?.role || 'user', 20) === 'assistant' ? 'assistant' : (clip(m?.role || 'user', 20) === 'user' ? 'user' : clip(m?.role, 20));
    const body = String(m?.body ?? '');
    if (body.length > 200_000) throw Object.assign(new Error('单条消息正文超过 20 万字符上限'), { status: 413 });
    let metaJson = null;
    if (m?.meta && typeof m.meta === 'object') {
      const s = JSON.stringify(m.meta);
      if (s.length <= 20_000) metaJson = s;
    }
    const blocksJson = cleanBlocks(m?.blocks);
    const kind = clip(m?.kind || 'chat', 24) || 'chat';
    const at = Math.max(0, Math.floor(Number(m?.at) || 0));
    const ext = clip(m?.external_id || m?.externalId || '', 200);
    return { seq, role, kind, body, at, external_id: ext, metaJson, blocksJson, hash: sha256Hex(`${seq}\0${role}\0${kind}\0${body}\0${at}\0${metaJson || ''}\0${blocksJson || ''}`) };
  }

  function pushSessions({ accountId, device = {}, sessions = [] } = {}) {
    if (!Array.isArray(sessions)) throw Object.assign(new Error('sessions 必须为数组'), { status: 400 });
    if (sessions.length > 50) throw Object.assign(new Error('单次最多推送 50 个会话'), { status: 413 });
    const ts = now();
    const deviceId = clip(device.deviceId || '', 64);
    if (!SAFE_ID.test(deviceId)) throw Object.assign(new Error('device.deviceId 不合法'), { status: 400 });
    const deviceName = clip(device.name || '未知设备', 120);
    const platform = clip(device.platform || '', 40);

    let sessionsUpserted = 0;
    let messagesUpserted = 0;

    tx(() => {
      for (const s of sessions) {
        const originId = clip(s.originId || '', 200);
        if (!SAFE_ID.test(originId)) throw Object.assign(new Error('session.originId 不合法'), { status: 400 });
        const agentType = ['codex', 'doubao', 'ruyi', 'workbuddy'].includes(s.agentType) ? s.agentType : String(s.agentType || 'codex').slice(0, 20);
        const incomingMsgs = Array.isArray(s.messages) ? s.messages.map(cleanMessage) : [];
        const maxSeqIncoming = incomingMsgs.reduce((mx, m) => Math.max(mx, m.seq), 0);
        const msgSig = incomingMsgs.map(m => `${m.seq}:${m.hash.slice(0, 16)}`).join(',');
        const fullSnapshot = Boolean(s.fullSnapshot);
        const updatedAt = Math.max(0, Math.floor(Number(s.updatedAt) || ts));
        const preview = clip(s.preview || '', 1000);
        const title = clip(s.title || '', 300) || `${agentType} 会话`;
        const cwd = s.cwd ? clip(s.cwd, 500) : null;
        // 产物元数据严格校验，且只接受已在本账号 blob 库真实存在的 sha256，避免指向不存在或越权附件
        const hasArtifacts = Array.isArray(s.artifacts);
        const incomingArts = hasArtifacts ? s.artifacts.slice(0, 200).map(a => {
          const sha = String(a?.sha256 || '').toLowerCase();
          if (!HEX64.test(sha)) return null;
          const b = getBlob({ accountId, sha256: sha });
          if (!b) return null;
          const kind = ['image', 'markdown', 'doc', 'code', 'other'].includes(a.kind) ? a.kind : 'other';
          const name = cleanArtifactName(a.name, kind === 'image' ? '图片' : '附件');
          return { sha256: sha, name, mime: b.mime, size: b.size, kind, seq: Math.max(0, Math.floor(Number(a.seq) || 0)) };
        }).filter(Boolean) : [];
        const artSig = hasArtifacts ? sha256Hex(incomingArts.map(a => a.sha256 + ':' + a.name).sort().join(',')) : '';
        const contentSig = sha256Hex(JSON.stringify([
          title, cwd, s.model || '', s.effort || '', s.sourceExternalId || '',
          updatedAt, Number(s.messageCount) || incomingMsgs.length, preview,
          s.pinned ? 1 : 0, Number(s.unread) || 0, Number(s.lastReadSeq) || 0,
          fullSnapshot ? `full:${maxSeqIncoming}:${msgSig}` : `inc:${msgSig}`,
          artSig,
        ]));

        const prev = one('SELECT rev,content_sig FROM cloud_sessions WHERE account_id=? AND device_id=? AND origin_id=?', accountId, deviceId, originId);
        let rev = prev ? prev.rev : 0;
        let changed = !prev || prev.content_sig !== contentSig;

        if (fullSnapshot) {
          // 全量快照：云端镜像以源端当前消息集为准（仅替换云端副本，绝不反向改动源机）
          run('DELETE FROM cloud_messages WHERE account_id=? AND device_id=? AND origin_id=?', accountId, deviceId, originId);
          for (const m of incomingMsgs) {
            run(`INSERT INTO cloud_messages(account_id,device_id,origin_id,seq,role,kind,body,at,external_id,meta_json,blocks_json,hash)
              VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
              ON CONFLICT(account_id,device_id,origin_id,seq) DO UPDATE SET role=excluded.role,kind=excluded.kind,body=excluded.body,at=excluded.at,external_id=excluded.external_id,meta_json=excluded.meta_json,blocks_json=excluded.blocks_json,hash=excluded.hash`,
            accountId, deviceId, originId, m.seq, m.role, m.kind, m.body, m.at, m.external_id, m.metaJson, m.blocksJson, m.hash);
            messagesUpserted += 1;
          }
          if (prev) changed = true;
        } else {
          for (const m of incomingMsgs) {
            const existing = one('SELECT hash FROM cloud_messages WHERE account_id=? AND device_id=? AND origin_id=? AND seq=?', accountId, deviceId, originId, m.seq);
            if (existing && existing.hash === m.hash) continue;
            run(`INSERT INTO cloud_messages(account_id,device_id,origin_id,seq,role,kind,body,at,external_id,meta_json,blocks_json,hash)
              VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
              ON CONFLICT(account_id,device_id,origin_id,seq) DO UPDATE SET role=excluded.role,kind=excluded.kind,body=excluded.body,at=excluded.at,external_id=excluded.external_id,meta_json=excluded.meta_json,blocks_json=excluded.blocks_json,hash=excluded.hash`,
            accountId, deviceId, originId, m.seq, m.role, m.kind, m.body, m.at, m.external_id, m.metaJson, m.blocksJson, m.hash);
            messagesUpserted += 1;
            changed = true;
          }
        }

        if (hasArtifacts) {
          if (fullSnapshot && s.artifactsComplete !== false) {
            run('DELETE FROM cloud_artifacts WHERE account_id=? AND device_id=? AND origin_id=?', accountId, deviceId, originId);
          }
          for (const a of incomingArts) {
            run(`INSERT INTO cloud_artifacts(account_id,device_id,origin_id,sha256,name,mime,size,kind,seq,updated_at)
              VALUES(?,?,?,?,?,?,?,?,?,?)
              ON CONFLICT(account_id,device_id,origin_id,sha256) DO UPDATE SET name=excluded.name,mime=excluded.mime,size=excluded.size,kind=excluded.kind,seq=excluded.seq,updated_at=excluded.updated_at`,
            accountId, deviceId, originId, a.sha256, a.name, a.mime, a.size, a.kind, a.seq, ts);
          }
        }

        if (prev && prev.content_sig === contentSig) changed = false;
        if (changed) {
          rev = prev ? prev.rev + 1 : 1;
          const msgCount = fullSnapshot
            ? incomingMsgs.length
            : Math.max(Number(one('SELECT COALESCE(MAX(seq),0) AS mx FROM cloud_messages WHERE account_id=? AND device_id=? AND origin_id=?', accountId, deviceId, originId)?.mx || 0), Number(s.messageCount) || 0);
          run(`INSERT INTO cloud_sessions(account_id,device_id,device_name,platform,origin_id,agent_type,title,cwd,model,effort,source_external_id,updated_at,message_count,preview,pinned,unread,last_read_seq,rev,content_sig,synced_at)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(account_id,device_id,origin_id) DO UPDATE SET
              device_name=excluded.device_name,platform=excluded.platform,agent_type=excluded.agent_type,title=excluded.title,
              cwd=COALESCE(excluded.cwd,cloud_sessions.cwd),model=excluded.model,effort=excluded.effort,source_external_id=excluded.source_external_id,
              updated_at=MAX(cloud_sessions.updated_at,excluded.updated_at),message_count=excluded.message_count,preview=excluded.preview,
              pinned=excluded.pinned,unread=excluded.unread,last_read_seq=excluded.last_read_seq,rev=excluded.rev,content_sig=excluded.content_sig,synced_at=excluded.synced_at`,
          accountId, deviceId, deviceName, platform, originId, agentType, title, cwd, clip(s.model, 80), clip(s.effort, 30),
            clip(s.sourceExternalId || '', 200), updatedAt, msgCount, preview, s.pinned ? 1 : 0, Math.max(0, Number(s.unread) || 0),
            Math.max(0, Number(s.lastReadSeq) || 0), rev, contentSig, ts);
          run('INSERT INTO cloud_changes(account_id,device_id,origin_id,rev,at) VALUES(?,?,?,?,?)', accountId, deviceId, originId, rev, ts);
          sessionsUpserted += 1;
        }
      }
    });

    return { ok: true, sessionsUpserted, messagesUpserted, serverTime: ts };
  }

  function mapSessionRow(r) {
    if (!r) return null;
    return {
      key: `${r.device_id}:${r.origin_id}`,
      deviceId: r.device_id,
      deviceName: r.device_name,
      platform: r.platform,
      originId: r.origin_id,
      agentType: r.agent_type,
      title: r.title,
      cwd: r.cwd,
      model: r.model || '',
      effort: r.effort || '',
      sourceExternalId: r.source_external_id || '',
      updatedAt: Number(r.updated_at),
      messageCount: Number(r.message_count),
      preview: r.preview || '',
      pinned: Boolean(r.pinned),
      unread: Number(r.unread || 0),
      lastReadSeq: Number(r.last_read_seq || 0),
      artifactCount: Number(r.artifact_count || 0),
      rev: Number(r.rev || 1),
      syncedAt: Number(r.synced_at),
    };
  }

  function mapMessageRow(r) {
    let meta = null;
    if (r.meta_json) { try { meta = JSON.parse(r.meta_json); } catch {} }
    let blocks = null;
    if (r.blocks_json) { try { blocks = JSON.parse(r.blocks_json); } catch {} }
    return { seq: Number(r.seq), role: r.role, kind: r.kind, body: r.body, at: Number(r.at), externalId: r.external_id || '', meta, blocks: Array.isArray(blocks) ? blocks : undefined, hash: r.hash };
  }

  function listSessions({ accountId, query = '', agentType = '', deviceId = '', limit = 50, offset = 0 } = {}) {
    const lim = Math.max(1, Math.min(200, Number(limit) || 50));
    const off = Math.max(0, Math.floor(Number(offset) || 0));
    const conds = ['account_id=?'];
    const args = [accountId];
    if (agentType && agentType !== 'all') { conds.push('agent_type=?'); args.push(clip(agentType, 20)); }
    if (deviceId) { conds.push('device_id=?'); args.push(clip(deviceId, 64)); }
    const q = clip(query, 200).trim();
    if (q) {
      const like = `%${likeEscape(q)}%`;
      conds.push(`(title LIKE ? ESCAPE '\\' OR COALESCE(cwd,'') LIKE ? ESCAPE '\\' OR origin_id LIKE ? ESCAPE '\\' OR EXISTS(SELECT 1 FROM cloud_messages m WHERE m.account_id=cloud_sessions.account_id AND m.device_id=cloud_sessions.device_id AND m.origin_id=cloud_sessions.origin_id AND m.body LIKE ? ESCAPE '\\' LIMIT 1))`);
      args.push(like, like, like, like);
    }
    const where = conds.join(' AND ');
    const total = Number(one(`SELECT COUNT(*) AS c FROM cloud_sessions WHERE ${where}`, ...args)?.c || 0);
    const rows = all(`SELECT cloud_sessions.*, (SELECT COUNT(*) FROM cloud_artifacts a WHERE a.account_id=cloud_sessions.account_id AND a.device_id=cloud_sessions.device_id AND a.origin_id=cloud_sessions.origin_id) AS artifact_count FROM cloud_sessions WHERE ${where} ORDER BY pinned DESC, updated_at DESC LIMIT ? OFFSET ?`, ...args, lim, off);
    return { sessions: rows.map(mapSessionRow), total, offset: off, limit: lim, serverTime: now() };
  }

  function getMessages({ accountId, deviceId, originId, fromSeq = 0, limit = 500 } = {}) {
    const lim = Math.max(1, Math.min(1000, Number(limit) || 500));
    const from = Math.max(0, Number(fromSeq) || 0);
    const sess = one('SELECT * FROM cloud_sessions WHERE account_id=? AND device_id=? AND origin_id=?', accountId, clip(deviceId, 64), clip(originId, 200));
    if (!sess) return null;
    const rows = all('SELECT * FROM cloud_messages WHERE account_id=? AND device_id=? AND origin_id=? AND seq>=? ORDER BY seq ASC LIMIT ?',
      accountId, sess.device_id, sess.origin_id, from, lim);
    const maxSeq = Number(one('SELECT COALESCE(MAX(seq),0) AS mx FROM cloud_messages WHERE account_id=? AND device_id=? AND origin_id=?', accountId, sess.device_id, sess.origin_id)?.mx || 0);
    const artCount = Number(one('SELECT COUNT(*) AS c FROM cloud_artifacts WHERE account_id=? AND device_id=? AND origin_id=?', accountId, sess.device_id, sess.origin_id)?.c || 0);
    return { session: mapSessionRow({ ...sess, artifact_count: artCount }), messages: rows.map(mapMessageRow), maxSeq, serverTime: now() };
  }

  function pullChanges({ accountId, since = 0, limit = 200 } = {}) {
    const lim = Math.max(1, Math.min(500, Number(limit) || 200));
    const s = Math.max(0, Math.floor(Number(since) || 0));
    const oldest = Number(one('SELECT COALESCE(MIN(change_id),0) AS m FROM cloud_changes WHERE account_id=?', accountId)?.m || 0);
    if (s > 0 && oldest > 0 && s < oldest - 1) {
      return { cursorExpired: true, changes: [], nextCursor: s, hasMore: false, serverTime: now() };
    }
    const rows = all('SELECT change_id,device_id,origin_id,rev,at FROM cloud_changes WHERE account_id=? AND change_id>? ORDER BY change_id ASC LIMIT ?', accountId, s, lim);
    const changes = rows.map(r => ({ changeId: Number(r.change_id), deviceId: r.device_id, originId: r.origin_id, rev: Number(r.rev), at: Number(r.at) }));
    const nextCursor = changes.length ? changes[changes.length - 1].changeId : s;
    return { cursorExpired: false, changes, nextCursor, hasMore: changes.length === lim, serverTime: now() };
  }

  function pruneChanges({ maxAgeMs = 14 * 24 * 3600 * 1000 } = {}) {
    run('DELETE FROM cloud_changes WHERE at < ?', now() - maxAgeMs);
  }

  function listArtifacts({ accountId, query = '', kind = '', deviceId = '', originId = '', limit = 100, offset = 0 } = {}) {
    const lim = Math.max(1, Math.min(300, Number(limit) || 100));
    const off = Math.max(0, Math.floor(Number(offset) || 0));
    const conds = ['a.account_id=?'];
    const args = [accountId];
    if (kind && kind !== 'all') {
      if (kind === 'doc') conds.push(`a.kind IN ('markdown','doc')`);
      else { conds.push('a.kind=?'); args.push(clip(kind, 20)); }
    }
    if (deviceId) { conds.push('a.device_id=?'); args.push(clip(deviceId, 64)); }
    if (originId) { conds.push('a.origin_id=?'); args.push(clip(originId, 200)); }
    const q = clip(query, 200).trim();
    if (q) {
      const like = `%${likeEscape(q)}%`;
      conds.push(`(a.name LIKE ? ESCAPE '\\' OR COALESCE(s.title,'') LIKE ? ESCAPE '\\' OR COALESCE(s.cwd,'') LIKE ? ESCAPE '\\')`);
      args.push(like, like, like);
    }
    const where = conds.join(' AND ');
    const total = Number(one(`SELECT COUNT(*) AS c FROM cloud_artifacts a LEFT JOIN cloud_sessions s ON s.account_id=a.account_id AND s.device_id=a.device_id AND s.origin_id=a.origin_id WHERE ${where}`, ...args)?.c || 0);
    const rows = all(`SELECT a.sha256,a.name,a.mime,a.size,a.kind,a.seq,a.updated_at,a.device_id,a.origin_id,
        s.title AS session_title,s.cwd AS session_cwd,s.agent_type AS agent_type,s.device_name AS device_name
      FROM cloud_artifacts a LEFT JOIN cloud_sessions s ON s.account_id=a.account_id AND s.device_id=a.device_id AND s.origin_id=a.origin_id
      WHERE ${where} ORDER BY a.updated_at DESC, a.seq DESC LIMIT ? OFFSET ?`, ...args, lim, off);
    return {
      ok: true,
      total, offset: off, limit: lim, serverTime: now(),
      artifacts: rows.map(r => ({
        sha256: r.sha256, name: r.name, mime: r.mime, size: Number(r.size), kind: r.kind, seq: Number(r.seq),
        updatedAt: Number(r.updated_at), deviceId: r.device_id, originId: r.origin_id,
        sessionTitle: r.session_title || '（会话未同步标题）', cwd: r.session_cwd || '', agentType: r.agent_type || '', deviceName: r.device_name || '',
      })),
    };
  }

  function getArtifactPreview({ accountId, sha256, renderMarkdown }) {
    const sha = String(sha256 || '').toLowerCase();
    if (!HEX64.test(sha)) return null;
    const blob = getBlob({ accountId, sha256: sha });
    if (!blob) return null;
    const maxPreview = 2 * 1024 * 1024;
    const isText = blob.mime.startsWith('text/') || ['application/json', 'application/javascript', 'application/xml'].includes(blob.mime);
    if (!isText) return { ok: true, kind: 'binary', size: blob.size, mime: blob.mime };
    let raw;
    try {
      const full = readFileSync(blob.path);
      raw = full.subarray(0, maxPreview).toString('utf8');
      if (blob.mime === 'text/markdown') {
        const html = typeof renderMarkdown === 'function' ? renderMarkdown(raw) : '';
        return { ok: true, kind: 'markdown', size: blob.size, mime: blob.mime, html, truncated: blob.size > maxPreview };
      }
      return { ok: true, kind: 'text', size: blob.size, mime: blob.mime, text: raw, truncated: blob.size > maxPreview };
    } catch {
      return { ok: true, kind: 'binary', size: blob.size, mime: blob.mime };
    }
  }

  function stats({ accountId }) {
    const s = one('SELECT COUNT(*) AS c, COALESCE(MAX(synced_at),0) AS lastSync FROM cloud_sessions WHERE account_id=?', accountId);
    const m = one('SELECT COUNT(*) AS c FROM cloud_messages WHERE account_id=?', accountId);
    const d = one('SELECT COUNT(DISTINCT device_id) AS c FROM cloud_sessions WHERE account_id=?', accountId);
    const a = one('SELECT COUNT(*) AS c FROM cloud_artifacts WHERE account_id=?', accountId);
    const b = one('SELECT COALESCE(SUM(size),0) AS bytes FROM cloud_blobs WHERE account_id=?', accountId);
    const rs = one('SELECT COUNT(*) AS c FROM cloud_raw_sources WHERE account_id=?', accountId);
    const re = one('SELECT COUNT(*) AS c, COALESCE(SUM(LENGTH(payload)),0) AS bytes FROM cloud_raw_events WHERE account_id=?', accountId);
    return {
      sessions: Number(s?.c || 0), messages: Number(m?.c || 0), devices: Number(d?.c || 0),
      artifacts: Number(a?.c || 0), blobBytes: Number(b?.bytes || 0), lastSyncAt: Number(s?.lastSync || 0),
      rawSources: Number(rs?.c || 0), rawEvents: Number(re?.c || 0), rawBytes: Number(re?.bytes || 0),
      rawQuotaBytes: rawQuotaBytesPerAccount,
    };
  }

  // ==================== M3b 原始层 raw 上云（账号隔离、体积配额、幂等分批） ====================
  const RAW_SOURCE_ID_RE = /^raw:[A-Za-z0-9_-]{1,40}:[A-Za-z0-9]{8,80}$/;
  // 只接受纯文件名（拒绝任何路径分隔符/穿越片段），用于跨机还原分页链；
  // 云端输入不可信，不做 basename 提取（避免 ../../x 被洗成合法文件名）
  function safeCloudSourceName(name) {
    const base = String(name || '').trim();
    if (!base || base === '.' || base === '..' || /[\\/]/.test(base)) return '';
    return /^[A-Za-z0-9._-]{1,200}$/.test(base) ? base : '';
  }
  const RAW_MAX_EVENTS_PER_BATCH = 200;
  const RAW_MAX_EVENT_CHARS = 2_000_000;
  const RAW_MAX_BATCH_CHARS = 6_000_000;

  function normalizeRawSourceId(value) {
    const id = String(value || '').trim();
    if (!RAW_SOURCE_ID_RE.test(id)) throw Object.assign(new Error('无效的 raw sourceId'), { status: 400 });
    return id;
  }

  function rawUsageBytes(accountId) {
    return Number(one('SELECT COALESCE(SUM(LENGTH(payload)),0) AS bytes FROM cloud_raw_events WHERE account_id=?', accountId)?.bytes || 0);
  }

  /** 注册/更新 raw 源元数据（不含事件）；不接收 source_path，避免本机绝对路径上云 */
  function prepareRawSources({ accountId, sources = [] } = {}) {
    if (!Array.isArray(sources) || !sources.length) throw Object.assign(new Error('缺少 sources'), { status: 400 });
    if (sources.length > 100) throw Object.assign(new Error('单批最多 100 个 raw 源'), { status: 400 });
    const ts = now();
    const out = [];
    tx(() => {
      for (const item of sources) {
        const sourceId = normalizeRawSourceId(item?.sourceId || item?.id);
        const existing = one('SELECT * FROM cloud_raw_sources WHERE account_id=? AND source_id=?', accountId, sourceId);
        const agentType = clip(item?.agentType || item?.agent_type || 'unknown', 40);
        const format = clip(item?.format || 'generic-text', 80);
        const externalId = clip(item?.externalId || item?.external_id || '', 300);
        const sourceName = safeCloudSourceName(item?.sourceName || item?.source_name);
        const sourceSha = clip(item?.sourceSha256 || item?.sha256 || '', 128);
        const eventCount = Math.max(0, Math.floor(Number(item?.eventCount || item?.event_count) || 0));
        if (!existing) {
          run(
            `INSERT INTO cloud_raw_sources(account_id,source_id,agent_type,format,external_id,source_name,source_sha256,event_count,total_bytes,payload_version,created_at,updated_at)
             VALUES (?,?,?,?,?,?,?,?,0,1,?,?)`,
            accountId, sourceId, agentType, format, externalId, sourceName, sourceSha, eventCount, ts, ts,
          );
        } else {
          run(
            `UPDATE cloud_raw_sources SET agent_type=?,format=?,external_id=?,
               source_name=COALESCE(NULLIF(?, ''), source_name),
               source_sha256=?,event_count=?,updated_at=?
             WHERE account_id=? AND source_id=?`,
            agentType, format, externalId, sourceName, sourceSha, eventCount, ts, accountId, sourceId,
          );
        }
        out.push({ sourceId, exists: Boolean(existing), eventCount });
      }
    });
    return { ok: true, sources: out, usageBytes: rawUsageBytes(accountId), quotaBytes: rawQuotaBytesPerAccount, serverTime: ts };
  }

  /** 分批上传 raw 事件；INSERT OR IGNORE 按 (source,line_no) 幂等；整批配额预检，超限整批拒绝 */
  function putRawEvents({ accountId, sourceId, events = [] } = {}) {
    const sid = normalizeRawSourceId(sourceId);
    const source = one('SELECT * FROM cloud_raw_sources WHERE account_id=? AND source_id=?', accountId, sid);
    if (!source) throw Object.assign(new Error('raw 源未注册，请先调用 prepare'), { status: 404 });
    if (!Array.isArray(events) || !events.length) throw Object.assign(new Error('缺少 events'), { status: 400 });
    if (events.length > RAW_MAX_EVENTS_PER_BATCH) throw Object.assign(new Error('单批最多 200 条事件'), { status: 400 });

    const cleaned = [];
    let incomingBytes = 0;
    for (const ev of events) {
      const lineNo = Math.floor(Number(ev?.lineNo ?? ev?.line_no));
      if (!Number.isFinite(lineNo) || lineNo <= 0 || lineNo > 10_000_000) continue;
      let payload = typeof ev?.payload === 'string' ? ev.payload : JSON.stringify(ev?.payload ?? '');
      if (payload.length > RAW_MAX_EVENT_CHARS) payload = payload.slice(0, RAW_MAX_EVENT_CHARS);
      incomingBytes += Buffer.byteLength(payload, 'utf8');
      cleaned.push({
        lineNo,
        eventKind: clip(ev?.eventKind || ev?.event_kind || '', 80),
        eventType: clip(ev?.eventType || ev?.event_type || '', 80),
        externalId: clip(ev?.externalId || ev?.external_id || '', 300),
        at: ev?.at == null ? null : Math.floor(Number(ev.at)) || null,
        payload,
        payloadSha: sha256Hex(payload),
      });
    }
    if (!cleaned.length) return { ok: true, inserted: 0, sourceId: sid };
    if (incomingBytes > RAW_MAX_BATCH_CHARS * 2) throw Object.assign(new Error('单批事件体积过大，请减小分批'), { status: 413 });

    const used = rawUsageBytes(accountId);
    if (used + incomingBytes > rawQuotaBytesPerAccount) {
      throw Object.assign(new Error(`raw 原始层云端配额已用满（${Math.round(used / 1024 / 1024)}MB / ${Math.round(rawQuotaBytesPerAccount / 1024 / 1024)}MB），请在桌面端关闭 raw 上云或清理旧源`), { status: 413, code: 'raw_quota_exceeded' });
    }

    let inserted = 0;
    const ts = now();
    tx(() => {
      for (const ev of cleaned) {
        const info = run(
          `INSERT OR IGNORE INTO cloud_raw_events(account_id,source_id,line_no,event_kind,event_type,external_id,at,payload,payload_sha256)
           VALUES (?,?,?,?,?,?,?,?,?)`,
          accountId, sid, ev.lineNo, ev.eventKind, ev.eventType, ev.externalId, ev.at, ev.payload, ev.payloadSha,
        );
        inserted += Number(info.changes || 0);
      }
      const agg = one('SELECT COUNT(*) AS c, COALESCE(SUM(LENGTH(payload)),0) AS bytes, MAX(line_no) AS maxLine FROM cloud_raw_events WHERE account_id=? AND source_id=?', accountId, sid);
      run('UPDATE cloud_raw_sources SET event_count=?,total_bytes=?,updated_at=? WHERE account_id=? AND source_id=?',
        Number(agg?.c || 0), Number(agg?.bytes || 0), ts, accountId, sid);
    });
    const agg = one('SELECT event_count,total_bytes FROM cloud_raw_sources WHERE account_id=? AND source_id=?', accountId, sid);
    return {
      ok: true, sourceId: sid, inserted, eventCount: Number(agg?.event_count || 0),
      totalBytes: Number(agg?.total_bytes || 0), usageBytes: rawUsageBytes(accountId), quotaBytes: rawQuotaBytesPerAccount, serverTime: ts,
    };
  }

  function mapRawSourceRow(r) {
    if (!r) return null;
    return {
      sourceId: r.source_id, agentType: r.agent_type, format: r.format, externalId: r.external_id,
      sourceName: r.source_name || '',
      sourceSha256: r.source_sha256, eventCount: Number(r.event_count || 0), totalBytes: Number(r.total_bytes || 0),
      payloadVersion: Number(r.payload_version || 1), createdAt: Number(r.created_at || 0), updatedAt: Number(r.updated_at || 0),
    };
  }

  function listRawSources({ accountId, limit = 200 } = {}) {
    const lim = Math.max(1, Math.min(1000, Math.floor(Number(limit) || 200)));
    const rows = all('SELECT * FROM cloud_raw_sources WHERE account_id=? ORDER BY updated_at DESC LIMIT ?', accountId, lim);
    return { sources: rows.map(mapRawSourceRow), usageBytes: rawUsageBytes(accountId), quotaBytes: rawQuotaBytesPerAccount };
  }

  /** 下载分页：按 line_no 升序，afterLine 游标；服务端不做脱敏（脱敏在推送前客户端完成） */
  function getRawEvents({ accountId, sourceId, afterLine = 0, limit = 200 } = {}) {
    const sid = normalizeRawSourceId(sourceId);
    const source = one('SELECT * FROM cloud_raw_sources WHERE account_id=? AND source_id=?', accountId, sid);
    if (!source) return null;
    const lim = Math.max(1, Math.min(500, Math.floor(Number(limit) || 200)));
    const after = Math.max(0, Math.floor(Number(afterLine) || 0));
    const rows = all(
      `SELECT line_no,event_kind,event_type,external_id,at,payload,payload_sha256
       FROM cloud_raw_events WHERE account_id=? AND source_id=? AND line_no>? ORDER BY line_no ASC LIMIT ?`,
      accountId, sid, after, lim,
    );
    const events = rows.map(r => ({
      lineNo: r.line_no, eventKind: r.event_kind, eventType: r.event_type, externalId: r.external_id,
      at: r.at, payload: r.payload, payloadSha256: r.payload_sha256,
    }));
    const nextAfterLine = events.length ? events[events.length - 1].lineNo : after;
    const maxLine = Number(one('SELECT COALESCE(MAX(line_no),0) AS m FROM cloud_raw_events WHERE account_id=? AND source_id=?', accountId, sid)?.m || 0);
    return {
      source: mapRawSourceRow(source), events, nextAfterLine,
      hasMore: nextAfterLine < maxLine, maxLine, serverTime: now(),
    };
  }

  // ==================== 多用户账号（用户名 + 密码）与严格账号隔离 ====================
  const USERNAME_RE = /^[a-z0-9_.@-]{2,64}$/;
  const ACCOUNT_ID_RE = /^[A-Za-z0-9_.@-]{1,80}$/;
  const DUMMY_SALT = '0123456789abcdef0123456789abcdef';

  function hashPassword(password) {
    const pwd = String(password || '');
    if (pwd.length < 8 || pwd.length > 128) throw Object.assign(new Error('密码长度需在 8~128 位之间'), { status: 400 });
    const salt = randomBytes(16).toString('hex');
    const digest = scryptSync(pwd, salt, 32).toString('hex');
    return `s1:${salt}:${digest}`;
  }

  function verifyPassword(password, stored) {
    const parts = String(stored || '').split(':');
    const salt = parts[0] === 's1' ? parts[1] : DUMMY_SALT;
    const expectedHex = parts[0] === 's1' ? parts[2] : '';
    const actual = scryptSync(String(password || ''), salt || DUMMY_SALT, 32);
    if (!expectedHex || expectedHex.length !== actual.length * 2) {
      // 用户不存在时也完成一次 scrypt 计算，避免时间侧信道泄露账号是否存在
      if (!stored) scryptSync(String(password || ''), DUMMY_SALT, 32);
      return false;
    }
    const expected = Buffer.from(expectedHex, 'hex');
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  }

  function normUsername(raw) {
    const u = String(raw || '').trim().toLowerCase();
    if (!USERNAME_RE.test(u)) throw Object.assign(new Error('用户名需为 2~64 位小写字母、数字或 _ . @ -'), { status: 400 });
    return u;
  }

  function mapAccountPublic(r) {
    if (!r) return null;
    return {
      accountId: r.account_id, username: r.username, displayName: r.display_name || '',
      role: r.role, status: r.status, createdAt: Number(r.created_at), updatedAt: Number(r.updated_at), lastLoginAt: Number(r.last_login_at || 0),
    };
  }

  function countAdmins() {
    return Number(one("SELECT COUNT(*) AS c FROM cloud_accounts WHERE role='admin' AND status='active'")?.c || 0);
  }

  function createAccount({ username, password, accountId = '', displayName = '', role = 'user' } = {}) {
    const u = normUsername(username);
    const accId = accountId ? String(accountId).trim() : u;
    if (!ACCOUNT_ID_RE.test(accId)) throw Object.assign(new Error('accountId 只能包含字母数字 _ . @ -'), { status: 400 });
    const r = role === 'admin' ? 'admin' : (role === 'user' ? 'user' : (() => { throw Object.assign(new Error('角色只能是 admin 或 user'), { status: 400 }); })());
    const ph = hashPassword(password);
    if (one('SELECT account_id FROM cloud_accounts WHERE username=?', u)) {
      throw Object.assign(new Error('该用户名已存在'), { status: 409 });
    }
    if (one('SELECT account_id FROM cloud_accounts WHERE account_id=?', accId)) {
      throw Object.assign(new Error('该数据账号已绑定其它登录名'), { status: 409 });
    }
    const ts = now();
    run('INSERT INTO cloud_accounts(account_id,username,password_hash,display_name,role,status,created_at,updated_at,last_login_at) VALUES(?,?,?,?,?,?,?,?,0)',
      accId, u, ph, clip(displayName, 80).trim(), r, 'active', ts, ts);
    return mapAccountPublic(one('SELECT * FROM cloud_accounts WHERE account_id=?', accId));
  }

  function loginWithPassword({ username, password } = {}) {
    const u = String(username || '').trim().toLowerCase();
    const row = USERNAME_RE.test(u) ? one('SELECT * FROM cloud_accounts WHERE username=?', u) : null;
    const ok = verifyPassword(password, row?.password_hash || '');
    if (!row || !ok || row.status !== 'active') return null;
    run('UPDATE cloud_accounts SET last_login_at=? WHERE account_id=?', now(), row.account_id);
    return { accountId: row.account_id, username: row.username, displayName: row.display_name || '', role: row.role };
  }

  function bootstrapAdmin({ accountId, username, password, displayName = '' } = {}) {
    return tx(() => {
      if (countAdmins() > 0) throw Object.assign(new Error('管理员已初始化，请由现有管理员创建账号'), { status: 409 });
      const u = normUsername(username);
      const accId = String(accountId || '').trim();
      if (!ACCOUNT_ID_RE.test(accId)) throw Object.assign(new Error('无效的目标账号'), { status: 400 });
      const ph = hashPassword(password);
      const ts = now();
      const byUser = one('SELECT * FROM cloud_accounts WHERE username=?', u);
      const byAcc = one('SELECT * FROM cloud_accounts WHERE account_id=?', accId);
      if (byUser && byUser.account_id !== accId) throw Object.assign(new Error('该用户名已被其它数据账号占用'), { status: 409 });
      const target = byAcc || byUser;
      if (target) {
        run('UPDATE cloud_accounts SET username=?,password_hash=?,display_name=COALESCE(NULLIF(?,\'\'),display_name),role=\'admin\',status=\'active\',updated_at=? WHERE account_id=?',
          u, ph, clip(displayName, 80).trim(), ts, target.account_id);
      } else {
        run('INSERT INTO cloud_accounts(account_id,username,password_hash,display_name,role,status,created_at,updated_at,last_login_at) VALUES(?,?,?,?,?,?,?,?,0)',
          accId, u, ph, clip(displayName, 80).trim(), 'admin', 'active', ts, ts);
      }
      return mapAccountPublic(one('SELECT * FROM cloud_accounts WHERE account_id=?', accId));
    });
  }

  // 供环境变量预置管理员（幂等）：不存在则创建，存在则按参数确保角色为 admin
  function ensureAdminAccount({ accountId, username, password, displayName = '' } = {}) {
    const u = normUsername(username);
    const accId = String(accountId || u).trim();
    const existing = one('SELECT * FROM cloud_accounts WHERE username=?', u) || one('SELECT * FROM cloud_accounts WHERE account_id=?', accId);
    const ph = hashPassword(password);
    const ts = now();
    if (existing) {
      run('UPDATE cloud_accounts SET password_hash=?,role=\'admin\',status=\'active\',updated_at=? WHERE account_id=?', ph, ts, existing.account_id);
      return mapAccountPublic(one('SELECT * FROM cloud_accounts WHERE account_id=?', existing.account_id));
    }
    run('INSERT INTO cloud_accounts(account_id,username,password_hash,display_name,role,status,created_at,updated_at,last_login_at) VALUES(?,?,?,?,?,?,?,?,0)',
      accId, u, ph, clip(displayName, 80).trim(), 'admin', 'active', ts, ts);
    return mapAccountPublic(one('SELECT * FROM cloud_accounts WHERE account_id=?', accId));
  }

  function getAccountRow(accountId) {
    return one('SELECT * FROM cloud_accounts WHERE account_id=?', String(accountId || ''));
  }

  function listAccounts({ accountId = '', isAdmin = false } = {}) {
    const rows = isAdmin
      ? all('SELECT * FROM cloud_accounts ORDER BY created_at ASC LIMIT 500')
      : (getAccountRow(accountId) ? [getAccountRow(accountId)] : []);
    return { accounts: rows.map(mapAccountPublic), adminExists: countAdmins() > 0 };
  }

  function changePassword({ accountId, oldPassword, newPassword }) {
    const row = getAccountRow(accountId);
    if (!row) throw Object.assign(new Error('当前账号尚未设置登录密码（可通过管理员初始化或令牌继续使用）'), { status: 400 });
    if (!verifyPassword(oldPassword, row.password_hash)) throw Object.assign(new Error('原密码不正确'), { status: 400 });
    run('UPDATE cloud_accounts SET password_hash=?,updated_at=? WHERE account_id=?', hashPassword(newPassword), now(), row.account_id);
    return { ok: true };
  }

  function adminUpdateAccount({ actorAccountId, targetAccountId, password, role, status, displayName, revokeTokens = false } = {}) {
    const acc = String(targetAccountId || '');
    const row = getAccountRow(acc);
    if (!row) throw Object.assign(new Error('账号不存在'), { status: 404 });
    const nextRole = role !== undefined ? (role === 'admin' || role === 'user' ? role : null) : row.role;
    if (!nextRole) throw Object.assign(new Error('角色只能是 admin 或 user'), { status: 400 });
    const nextStatus = status !== undefined ? (status === 'active' || status === 'disabled' ? status : null) : row.status;
    if (!nextStatus) throw Object.assign(new Error('状态只能是 active 或 disabled'), { status: 400 });
    if (acc === String(actorAccountId) && (nextRole !== 'admin' || nextStatus !== 'active')) {
      throw Object.assign(new Error('不能降级或停用自己的管理员账号'), { status: 400 });
    }
    const ph = password ? hashPassword(password) : row.password_hash;
    run('UPDATE cloud_accounts SET password_hash=?,role=?,status=?,display_name=?,updated_at=? WHERE account_id=?',
      ph, nextRole, nextStatus, displayName !== undefined ? clip(displayName, 80).trim() : row.display_name, now(), acc);
    if (revokeTokens) run('UPDATE cloud_tokens SET revoked=1 WHERE account_id=?', acc);
    return mapAccountPublic(getAccountRow(acc));
  }

  function adminResetAccountPassword({ targetAccountId, newPassword, revokeTokens = true } = {}) {
    const acc = String(targetAccountId || '');
    if (!getAccountRow(acc)) throw Object.assign(new Error('账号不存在'), { status: 404 });
    run('UPDATE cloud_accounts SET password_hash=?,updated_at=? WHERE account_id=?', hashPassword(newPassword), now(), acc);
    if (revokeTokens) run('UPDATE cloud_tokens SET revoked=1 WHERE account_id=?', acc);
    return mapAccountPublic(getAccountRow(acc));
  }

  // ==================== 网页消息发送任务队列（account_id + device_id 双重隔离） ====================
  const WEB_SEND_TYPES = new Set(['codex', 'doubao', 'ruyi']);

  function mapSendTask(r) {
    if (!r) return null;
    return {
      id: r.id, deviceId: r.device_id, originId: r.origin_id, body: r.body,
      clientMsgId: r.client_msg_id, status: r.status, attempts: Number(r.attempts || 0),
      result: r.result || '', error: r.error || '', notBefore: Number(r.not_before || 0),
      createdAt: Number(r.created_at), claimedAt: Number(r.claimed_at || 0), finishedAt: Number(r.finished_at || 0), updatedAt: Number(r.updated_at),
    };
  }

  function enqueueSendTask({ accountId, deviceId, originId, body, clientMsgId } = {}) {
    const did = String(deviceId || '').trim();
    const oid = String(originId || '').trim();
    const text = String(body || '').trim();
    const cmid = String(clientMsgId || '').trim();
    if (!did || !oid || did.length > 64 || oid.length > 200) throw Object.assign(new Error('缺少有效的目标设备或会话标识'), { status: 400 });
    if (!text || text.length > 20000) throw Object.assign(new Error('消息内容需为 1~20000 字'), { status: 400 });
    if (!/^[A-Za-z0-9_.:-]{8,120}$/.test(cmid)) throw Object.assign(new Error('clientMsgId 格式无效'), { status: 400 });

    const sess = one('SELECT agent_type,title FROM cloud_sessions WHERE account_id=? AND device_id=? AND origin_id=?', accountId, did, oid);
    if (!sess) throw Object.assign(new Error('云端会话不存在或不属于当前账号'), { status: 404 });
    if (!WEB_SEND_TYPES.has(sess.agent_type)) {
      throw Object.assign(new Error('该类型会话暂不支持网页直接发消息（WorkBuddy 仅支持只读，或可在桌面端跨机恢复）'), { status: 400 });
    }
    const existing = one('SELECT * FROM cloud_send_tasks WHERE account_id=? AND client_msg_id=?', accountId, cmid);
    if (existing) return { task: mapSendTask(existing), deduped: true };

    const ts = now();
    const id = randomBytes(12).toString('hex');
    run(`INSERT INTO cloud_send_tasks(id,account_id,device_id,origin_id,body,client_msg_id,status,attempts,not_before,result,error,created_at,claimed_at,finished_at,updated_at)
         VALUES(?,?,?,?,?,?, 'queued',0,0,'','',?,0,0,?)`, id, accountId, did, oid, text, cmid, ts, ts);
    return { task: mapSendTask(one('SELECT * FROM cloud_send_tasks WHERE id=?', id)), deduped: false };
  }

  function claimSendTasks({ accountId, deviceId, limit = 3 } = {}) {
    const did = String(deviceId || '').trim();
    if (!did) throw Object.assign(new Error('缺少 deviceId'), { status: 400 });
    const ts = now();
    const lim = Math.max(1, Math.min(10, Math.floor(Number(limit) || 3)));
    return tx(() => {
      // 过期队列清理：24 小时未投递的 queued、20 分钟未回报的 running（前 3 次尝试自动回队）
      run("UPDATE cloud_send_tasks SET status='failed',error='超过 24 小时未被目标电脑接收，消息已过期',finished_at=?,updated_at=? WHERE account_id=? AND status='queued' AND created_at<?", ts, ts, accountId, ts - 86400000);
      const stale = all("SELECT id,attempts FROM cloud_send_tasks WHERE account_id=? AND status='running' AND claimed_at<?", accountId, ts - 20 * 60000);
      for (const s of stale) {
        if (Number(s.attempts) < 3) run("UPDATE cloud_send_tasks SET status='queued',not_before=?,claimed_at=0,updated_at=? WHERE id=? AND account_id=?", ts + 30000, ts, s.id, accountId);
        else run("UPDATE cloud_send_tasks SET status='failed',error='目标电脑执行超时未回报结果',finished_at=?,updated_at=? WHERE id=? AND account_id=?", ts, ts, s.id, accountId);
      }
      const rows = all("SELECT * FROM cloud_send_tasks WHERE account_id=? AND device_id=? AND status='queued' AND not_before<=? ORDER BY created_at ASC LIMIT ?", accountId, did, ts, lim);
      const claimed = [];
      for (const r of rows) {
        const up = run("UPDATE cloud_send_tasks SET status='running',claimed_at=?,attempts=attempts+1,updated_at=? WHERE id=? AND account_id=? AND status='queued'", ts, ts, r.id, accountId);
        if (Number(up.changes) === 1) claimed.push(mapSendTask(one('SELECT * FROM cloud_send_tasks WHERE id=?', r.id)));
      }
      return { tasks: claimed, serverTime: ts };
    });
  }

  function completeSendTask({ accountId, id, ok = false, result = '', error = '', requeue = false } = {}) {
    const row = one('SELECT * FROM cloud_send_tasks WHERE id=? AND account_id=?', String(id || ''), accountId);
    if (!row) throw Object.assign(new Error('发送任务不存在'), { status: 404 });
    if (row.status !== 'running') return { ok: true, task: mapSendTask(row), ignored: true };
    const ts = now();
    if (requeue && Number(row.attempts) < 15) {
      run("UPDATE cloud_send_tasks SET status='queued',not_before=?,claimed_at=0,error='会话忙，稍后自动重试',updated_at=? WHERE id=? AND account_id=?", ts + 12000, ts, row.id, accountId);
      return { ok: true, requeued: true };
    }
    const finalOk = Boolean(ok) && !requeue;
    run('UPDATE cloud_send_tasks SET status=?,result=?,error=?,finished_at=?,updated_at=? WHERE id=? AND account_id=?',
      finalOk ? 'completed' : 'failed', finalOk ? clip(result, 12000) : '', finalOk ? '' : clip(error || '目标电脑执行失败', 1000), ts, ts, row.id, accountId);
    return { ok: true, task: mapSendTask(one('SELECT * FROM cloud_send_tasks WHERE id=?', row.id)) };
  }

  function listSendTasks({ accountId, deviceId = '', originId = '', limit = 30 } = {}) {
    const conds = ['account_id=?'];
    const args = [accountId];
    if (deviceId) { conds.push('device_id=?'); args.push(clip(deviceId, 64)); }
    if (originId) { conds.push('origin_id=?'); args.push(clip(originId, 200)); }
    const lim = Math.max(1, Math.min(100, Math.floor(Number(limit) || 30)));
    const rows = all(`SELECT * FROM cloud_send_tasks WHERE ${conds.join(' AND ')} ORDER BY created_at DESC LIMIT ?`, ...args, lim);
    return { tasks: rows.map(mapSendTask) };
  }

  function pruneSendTasks() {
    const cutoff = now() - 7 * 86400000;
    run("DELETE FROM cloud_send_tasks WHERE status IN ('completed','failed') AND finished_at>0 AND finished_at<?", cutoff);
  }

  return {
    db, issueToken, authenticate, revokeToken, listTokens,
    pushSessions, listSessions, listArtifacts, getArtifactPreview, getMessages, pullChanges, pruneChanges, stats,
    putBlob, getBlob,
    prepareRawSources, putRawEvents, listRawSources, getRawEvents,
    createAccount, loginWithPassword, bootstrapAdmin, ensureAdminAccount, getAccountRow, listAccounts, countAdmins,
    changePassword, adminUpdateAccount, adminResetAccountPassword,
    enqueueSendTask, claimSendTasks, completeSendTask, listSendTasks, pruneSendTasks,
    close: () => { try { db.close(); } catch {} },
  };
}
