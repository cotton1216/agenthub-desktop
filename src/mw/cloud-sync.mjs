/**
 * 本地 SQLite 的云端镜像缓存与跨机恢复关联表读写（挂载在 openMw 上）。
 * 只写 mw_cloud_* 自有表，绝不覆盖或删除 mw_agent_session / mw_agent_message 里的真实会话。
 */
export function createCloudSyncMw(ctx) {
  const { one, all, write, tx } = ctx;

  function mapSession(r) {
    if (!r) return null;
    return {
      key: r.key,
      deviceId: r.device_id,
      deviceName: r.device_name,
      platform: r.platform,
      originId: r.origin_id,
      agentType: r.agent_type,
      title: r.title,
      cwd: r.cwd,
      model: r.model || '',
      effort: r.effort || '',
      updatedAt: Number(r.updated_at),
      messageCount: Number(r.message_count),
      preview: r.preview || '',
      pinned: Boolean(r.pinned),
      unread: Number(r.unread || 0),
      rev: Number(r.rev || 1),
      syncedAt: Number(r.synced_at),
      sourceExternalId: r.source_external_id || '',
    };
  }

  function mapMessage(r) {
    let meta = null;
    if (r.meta) { try { meta = typeof r.meta === 'string' ? JSON.parse(r.meta) : r.meta; } catch {} }
    let blocks = null;
    if (r.blocks) { try { blocks = typeof r.blocks === 'string' ? JSON.parse(r.blocks) : r.blocks; } catch {} }
    return { seq: Number(r.seq), role: r.role, kind: r.kind, body: r.body, at: Number(r.at), externalId: r.external_id || '', meta, blocks: Array.isArray(blocks) ? blocks : undefined };
  }

  function upsertCloudMirrorSession(s) {
    const key = `${s.deviceId}:${s.originId}`;
    const prev = one('SELECT rev, updated_at FROM mw_cloud_session WHERE key=?', key);
    // 防止旧快照乱序覆盖更新数据：rev 更小的过期变更只补不删，且不降低 updated_at
    const rev = Number(s.rev) || 1;
    const now = Date.now();
    write(`INSERT INTO mw_cloud_session(key,device_id,device_name,platform,origin_id,agent_type,title,cwd,model,effort,updated_at,message_count,preview,pinned,unread,rev,synced_at,source_external_id)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(key) DO UPDATE SET
        device_name=excluded.device_name,platform=excluded.platform,agent_type=excluded.agent_type,
        title=CASE WHEN excluded.rev>=mw_cloud_session.rev THEN excluded.title ELSE mw_cloud_session.title END,
        cwd=COALESCE(excluded.cwd,mw_cloud_session.cwd),
        updated_at=MAX(mw_cloud_session.updated_at,excluded.updated_at),message_count=excluded.message_count,
        preview=excluded.preview,pinned=excluded.pinned,unread=excluded.unread,rev=MAX(mw_cloud_session.rev,excluded.rev),
        synced_at=excluded.synced_at,source_external_id=excluded.source_external_id`,
    key, String(s.deviceId), String(s.deviceName || ''), String(s.platform || ''), String(s.originId), String(s.agentType || 'codex'),
      String(s.title || ''), s.cwd ? String(s.cwd) : null, String(s.model || ''), String(s.effort || ''),
      Math.max(0, Number(s.updatedAt) || now), Math.max(0, Number(s.messageCount) || 0), String(s.preview || '').slice(0, 1000),
      s.pinned ? 1 : 0, Math.max(0, Number(s.unread) || 0), rev, now, String(s.sourceExternalId || ''));
    return key;
  }

  function upsertCloudMirrorMessages(key, messages = [], { fullSnapshot = false, maxSeq = null } = {}) {
    tx(() => {
      if (fullSnapshot) {
        // 全量快照模式：先记录最大 seq，仅删除不在本次范围内的旧 seq
        const seqs = new Set(messages.map(m => Number(m.seq)));
        const existing = all('SELECT seq FROM mw_cloud_message WHERE session_key=?', key);
        for (const row of existing) {
          if (!seqs.has(Number(row.seq))) write('DELETE FROM mw_cloud_message WHERE session_key=? AND seq=?', key, Number(row.seq));
        }
      }
      for (const m of messages) {
        const blocksJson = Array.isArray(m.blocks) && m.blocks.length ? JSON.stringify(m.blocks).slice(0, 120_000) : null;
        write(`INSERT INTO mw_cloud_message(session_key,seq,role,kind,body,at,external_id,meta,blocks)
          VALUES(?,?,?,?,?,?,?,?,?)
          ON CONFLICT(session_key,seq) DO UPDATE SET role=excluded.role,kind=excluded.kind,body=excluded.body,at=excluded.at,external_id=excluded.external_id,meta=excluded.meta,blocks=excluded.blocks`,
        key, Number(m.seq), String(m.role || 'user'), String(m.kind || 'chat'), String(m.body || ''), Number(m.at) || 0,
          String(m.externalId || m.external_id || ''), m.meta ? JSON.stringify(m.meta) : null, blocksJson);
      }
    });
  }

  function listCloudMirrorSessions({ query = '', agentType = '', deviceId = '', limit = 60, offset = 0 } = {}) {
    const lim = Math.max(1, Math.min(200, Number(limit) || 60));
    const off = Math.max(0, Number(offset) || 0);
    const conds = ['1=1'];
    const args = [];
    if (agentType && agentType !== 'all') { conds.push('agent_type=?'); args.push(String(agentType).slice(0, 20)); }
    if (deviceId) { conds.push('device_id=?'); args.push(String(deviceId).slice(0, 64)); }
    const q = String(query || '').trim().slice(0, 200);
    if (q) {
      const like = '%' + q.replace(/[\\%_]/g, m => '\\' + m) + '%';
      conds.push(`(title LIKE ? ESCAPE '\\' OR COALESCE(cwd,'') LIKE ? ESCAPE '\\' OR preview LIKE ? ESCAPE '\\' OR EXISTS(SELECT 1 FROM mw_cloud_message m WHERE m.session_key=mw_cloud_session.key AND m.body LIKE ? ESCAPE '\\' LIMIT 1))`);
      args.push(like, like, like, like);
    }
    const where = conds.join(' AND ');
    const total = Number(one(`SELECT COUNT(*) AS c FROM mw_cloud_session WHERE ${where}`, ...args)?.c || 0);
    const rows = all(`SELECT * FROM mw_cloud_session WHERE ${where} ORDER BY pinned DESC, updated_at DESC LIMIT ? OFFSET ?`, ...args, lim, off);
    return { sessions: rows.map(mapSession), total };
  }

  function getCloudMirrorSession(key) {
    const r = one('SELECT * FROM mw_cloud_session WHERE key=?', String(key || ''));
    if (!r) return null;
    const msgs = all('SELECT * FROM mw_cloud_message WHERE session_key=? ORDER BY seq ASC', key);
    const distinctDevices = all('SELECT DISTINCT device_id, device_name FROM mw_cloud_session').map(d => ({ deviceId: d.device_id, deviceName: d.device_name }));
    return { session: mapSession(r), messages: msgs.map(mapMessage), devices: distinctDevices };
  }

  function cloudMirrorStats() {
    const s = one('SELECT COUNT(*) AS c, COALESCE(MAX(synced_at),0) AS mx FROM mw_cloud_session');
    const m = one('SELECT COUNT(*) AS c FROM mw_cloud_message');
    return { sessions: Number(s?.c || 0), messages: Number(m?.c || 0), lastSyncedAt: Number(s?.mx || 0) };
  }

  function saveCloudResumeLink(link) {
    write(`INSERT INTO mw_cloud_resume_link(local_session_id,source_key,origin_agent_type,target_adapter,source_cwd,target_workdir,package_hash,package_chars,status,created_at,updated_at,note,mode,raw_file,upstream_session_id)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(local_session_id) DO UPDATE SET status=excluded.status,updated_at=excluded.updated_at,package_hash=excluded.package_hash,package_chars=excluded.package_chars,note=excluded.note,mode=excluded.mode,raw_file=excluded.raw_file,upstream_session_id=excluded.upstream_session_id`,
    String(link.localSessionId), String(link.sourceKey || ''), String(link.originAgentType || ''), String(link.targetAdapter || ''),
      link.sourceCwd ? String(link.sourceCwd) : null, String(link.targetWorkdir || ''), String(link.packageHash || ''),
      Number(link.packageChars) || 0, String(link.status || 'created'), Number(link.createdAt || Date.now()), Date.now(), String(link.note || ''),
      String(link.mode || 'canonical'), String(link.rawFile || ''), String(link.upstreamSessionId || ''));
  }

  function getCloudResumeLink(localSessionId) {
    const r = one('SELECT * FROM mw_cloud_resume_link WHERE local_session_id=?', String(localSessionId || ''));
    if (!r) return null;
    return {
      localSessionId: r.local_session_id, sourceKey: r.source_key, originAgentType: r.origin_agent_type,
      targetAdapter: r.target_adapter, sourceCwd: r.source_cwd, targetWorkdir: r.target_workdir,
      packageHash: r.package_hash, packageChars: Number(r.package_chars), status: r.status,
      createdAt: Number(r.created_at), updatedAt: Number(r.updated_at), note: r.note || '',
      mode: r.mode || 'canonical', rawFile: r.raw_file || '', upstreamSessionId: r.upstream_session_id || '',
    };
  }

  function updateCloudResumeStatus(localSessionId, status, note = '') {
    write('UPDATE mw_cloud_resume_link SET status=?, note=?, updated_at=? WHERE local_session_id=?', String(status), String(note || ''), Date.now(), String(localSessionId));
  }

  function rebindCloudResumeLink(oldId, newId) {
    if (!oldId || !newId || oldId === newId) return;
    write('UPDATE OR REPLACE mw_cloud_resume_link SET local_session_id=?, updated_at=? WHERE local_session_id=?', String(newId), Date.now(), String(oldId));
  }

  return {
    upsertCloudMirrorSession, upsertCloudMirrorMessages, listCloudMirrorSessions,
    getCloudMirrorSession, cloudMirrorStats,
    saveCloudResumeLink, getCloudResumeLink, updateCloudResumeStatus, rebindCloudResumeLink,
  };
}
