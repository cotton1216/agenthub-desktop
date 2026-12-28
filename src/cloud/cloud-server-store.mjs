import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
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
  `);
  try { chmodSync(filePath, 0o600); } catch {}

  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const tx = fn => {
    db.exec('BEGIN IMMEDIATE');
    try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
  };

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
    return { accountId: row.account_id, label: row.label };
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
    const kind = clip(m?.kind || 'chat', 24) || 'chat';
    const at = Math.max(0, Math.floor(Number(m?.at) || 0));
    const ext = clip(m?.external_id || m?.externalId || '', 200);
    return { seq, role, kind, body, at, external_id: ext, metaJson, hash: sha256Hex(`${seq}\0${role}\0${kind}\0${body}\0${at}\0${metaJson || ''}`) };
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
            run(`INSERT INTO cloud_messages(account_id,device_id,origin_id,seq,role,kind,body,at,external_id,meta_json,hash)
              VALUES(?,?,?,?,?,?,?,?,?,?,?)
              ON CONFLICT(account_id,device_id,origin_id,seq) DO UPDATE SET role=excluded.role,kind=excluded.kind,body=excluded.body,at=excluded.at,external_id=excluded.external_id,meta_json=excluded.meta_json,hash=excluded.hash`,
            accountId, deviceId, originId, m.seq, m.role, m.kind, m.body, m.at, m.external_id, m.metaJson, m.hash);
            messagesUpserted += 1;
          }
          if (prev) changed = true;
        } else {
          for (const m of incomingMsgs) {
            const existing = one('SELECT hash FROM cloud_messages WHERE account_id=? AND device_id=? AND origin_id=? AND seq=?', accountId, deviceId, originId, m.seq);
            if (existing && existing.hash === m.hash) continue;
            run(`INSERT INTO cloud_messages(account_id,device_id,origin_id,seq,role,kind,body,at,external_id,meta_json,hash)
              VALUES(?,?,?,?,?,?,?,?,?,?,?)
              ON CONFLICT(account_id,device_id,origin_id,seq) DO UPDATE SET role=excluded.role,kind=excluded.kind,body=excluded.body,at=excluded.at,external_id=excluded.external_id,meta_json=excluded.meta_json,hash=excluded.hash`,
            accountId, deviceId, originId, m.seq, m.role, m.kind, m.body, m.at, m.external_id, m.metaJson, m.hash);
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
    return { seq: Number(r.seq), role: r.role, kind: r.kind, body: r.body, at: Number(r.at), externalId: r.external_id || '', meta, hash: r.hash };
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
    return {
      sessions: Number(s?.c || 0), messages: Number(m?.c || 0), devices: Number(d?.c || 0),
      artifacts: Number(a?.c || 0), blobBytes: Number(b?.bytes || 0), lastSyncAt: Number(s?.lastSync || 0),
    };
  }

  return {
    db, issueToken, authenticate, revokeToken, listTokens,
    pushSessions, listSessions, listArtifacts, getArtifactPreview, getMessages, pullChanges, pruneChanges, stats,
    putBlob, getBlob, close: () => { try { db.close(); } catch {} },
  };
}
