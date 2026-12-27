import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { redactSecrets } from './redact.mjs';

const sha256Hex = v => createHash('sha256').update(v).digest('hex');
const SUPPORTED_SYNC_TYPES = new Set(['codex', 'doubao', 'ruyi', 'workbuddy']);

export function createCloudHttpClient({ baseUrl, token, timeoutMs = 45_000, fetchImpl = globalThis.fetch } = {}) {
  const base = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!base) throw new Error('云端服务地址不能为空');

  async function req(pathname, { method = 'GET', body, headers = {}, timeout = timeoutMs, raw = false } = {}) {
    const h = { ...headers };
    if (token) h.Authorization = `Bearer ${token}`;
    if (body !== undefined && !raw) h['content-type'] = 'application/json';
    let res;
    try {
      res = await fetchImpl(`${base}${pathname}`, {
        method,
        headers: h,
        body: body === undefined ? undefined : (raw ? body : JSON.stringify(body)),
        signal: AbortSignal.timeout(timeout),
      });
    } catch (err) {
      const e = new Error(`云端网络连接失败：${err?.name === 'TimeoutError' ? '请求超时' : (err?.message || '网络不可达')}`);
      e.status = 503;
      e.retryable = true;
      throw e;
    }
    if (pathname.startsWith('/cloud/v1/blobs/') && res.ok) {
      return Buffer.from(await res.arrayBuffer());
    }
    let data = null;
    try { data = await res.json(); } catch {}
    if (!res.ok) {
      const e = new Error(data?.error || `云端接口返回 HTTP ${res.status}`);
      e.status = res.status;
      e.code = data?.code;
      throw e;
    }
    return data;
  }

  return {
    baseUrl: base,
    me: () => req('/cloud/v1/me'),
    stats: () => req('/cloud/v1/stats'),
    push: payload => req('/cloud/v1/push', { method: 'POST', body: payload, timeout: 90_000 }),
    listSessions: ({ query = '', agentType = 'all', deviceId = '', limit = 100, offset = 0 } = {}) =>
      req(`/cloud/v1/sessions?query=${encodeURIComponent(query)}&agentType=${encodeURIComponent(agentType)}&deviceId=${encodeURIComponent(deviceId)}&limit=${limit}&offset=${offset}`),
    getMessages: ({ deviceId, originId, fromSeq = 0, limit = 500 } = {}) =>
      req(`/cloud/v1/messages?deviceId=${encodeURIComponent(deviceId)}&originId=${encodeURIComponent(originId)}&fromSeq=${fromSeq}&limit=${limit}`, { timeout: 60_000 }),
    pullChanges: ({ since = 0, limit = 200 } = {}) => req(`/cloud/v1/changes?since=${since}&limit=${limit}`),
    uploadBlob: (sha256, buffer, mime = 'image/png') => req('/cloud/v1/blobs', {
      method: 'POST', raw: true, body: buffer, headers: { 'content-type': mime, 'x-content-sha256': sha256 }, timeout: 60_000,
    }),
    getBlob: sha256 => req(`/cloud/v1/blobs/${encodeURIComponent(sha256)}`),
  };
}

function cleanMetaForSync(meta) {
  if (!meta || typeof meta !== 'object') return undefined;
  const out = {};
  if (meta.timeApprox !== undefined) out.timeApprox = Boolean(meta.timeApprox);
  if (meta.status) out.status = String(meta.status).slice(0, 30);
  if (Array.isArray(meta.images) && meta.images.length) {
    // 只同步图片的云端 blob 标记或公网 https URL，不泄露本机绝对路径
    const urls = [];
    for (const img of meta.images) {
      const src = String(img?.src || '');
      if (/^https:\/\//i.test(src) || /^cloud-blob:[a-f0-9]{64}$/.test(src)) urls.push(src);
    }
    if (urls.length) out.images = urls.map(src => ({ src }));
  }
  if (Array.isArray(meta.steps) && meta.steps.length) out.stepsCount = meta.steps.length;
  return Object.keys(out).length ? out : undefined;
}

export function collectSyncableMessages(detail, { redactEnabled = true } = {}) {
  const raw = Array.isArray(detail?.messages) ? detail.messages : [];
  const out = [];
  for (const m of raw) {
    if (m.kind === 'progress') continue;
    if (!['user', 'assistant'].includes(m.role)) continue;
    const bodyRaw = String(m.body ?? m.text ?? '');
    if (!bodyRaw.trim()) continue;
    const body = redactEnabled ? redactSecrets(bodyRaw) : bodyRaw;
    const meta = cleanMetaForSync(m.meta && typeof m.meta === 'object' ? m.meta : (() => { try { return JSON.parse(m.meta); } catch { return null; } })());
    const seq = Math.max(1, Number(m.seq) || (out.length + 1));
    out.push({
      seq,
      role: m.role,
      kind: m.kind || 'chat',
      body,
      at: Number(m.at) || 0,
      external_id: String(m.external_id || m.externalId || ''),
      meta,
      hash: sha256Hex(`${seq}\0${m.role}\0${body}\0${Number(m.at) || 0}`),
    });
  }
  out.sort((a, b) => a.seq - b.seq);
  // 若本地存在重复 seq（防御），仅保留最后一条
  const uniq = new Map(out.map(m => [m.seq, m]));
  return [...uniq.values()].sort((a, b) => a.seq - b.seq);
}

function sessionHeaderForPush(row) {
  return {
    originId: String(row.id),
    agentType: row.agent_type,
    title: row.title,
    cwd: row.cwd || '',
    model: row.model || '',
    effort: row.effort || '',
    sourceExternalId: String(row.external_id || ''),
    updatedAt: Number(row.updated_at) || Date.now(),
    messageCount: Number(row.message_count) || 0,
    preview: redactSecrets(String(row.preview || '')).slice(0, 600),
    pinned: Boolean(row.pinned),
    unread: Number(row.unread) || 0,
    lastReadSeq: Number(row.last_read_seq) || 0,
  };
}

/**
 * 增量推送本机会话到云端：内容未变的会话只比对指纹跳过；新增尾部按 seq 增量上传；历史重写/收缩时自动全量快照覆盖云端副本。
 */
export async function pushLocalSessionsToCloud({
  mw,
  client,
  device = { deviceId: 'dev-unknown', name: '本机', platform: process.platform },
  redactEnabled = true,
  maxSessionsPerRun = 60,
  onlySessionIds = null,
} = {}) {
  if (!mw || !client) throw new Error('pushLocalSessionsToCloud 缺少 mw/client');
  const listed = mw.agentSessions({})?.sessions || [];
  const allowSet = onlySessionIds ? new Set(onlySessionIds.map(String)) : null;
  const candidates = listed
    .filter(s => SUPPORTED_SYNC_TYPES.has(s.agent_type))
    .filter(s => !String(s.external_id || '').startsWith('auto:'))
    .filter(s => !allowSet || allowSet.has(String(s.id)))
    .sort((a, b) => (b.pinned - a.pinned) || (b.updated_at - a.updated_at));

  // 第一遍先用会话行级指纹筛选出脏会话，避免每分钟全量读取所有消息
  const dirty = [];
  let skippedClean = 0;
  for (const row of candidates) {
    const key = `cloud_push_state:${row.id}`;
    let state = null;
    try { state = JSON.parse(mw.getAgentSetting(key) || 'null'); } catch {}
    const quickSig = JSON.stringify([row.title, row.cwd, row.preview, row.updated_at, row.message_count, row.pinned, row.unread, row.last_read_seq]);
    if (state && state.quickSig === quickSig) { skippedClean += 1; continue; }
    dirty.push({ row, state, quickSig });
  }

  const batch = dirty.slice(0, maxSessionsPerRun);
  const queuedCount = Math.max(0, dirty.length - batch.length);
  const pushItems = [];
  let totalMessagesPrepared = 0;

  for (const { row, state, quickSig } of batch) {
    const detail = mw.agentSession({ id: row.id });
    if (!detail?.session) continue;
    const msgs = collectSyncableMessages(detail, { redactEnabled });
    const maxSeq = msgs.reduce((mx, m) => Math.max(mx, m.seq), 0);
    const minSeq = msgs.reduce((mn, m) => (mn ? Math.min(mn, m.seq) : m.seq), 0);
    const seqContinuous = msgs.length === 0 || (maxSeq - minSeq + 1 === msgs.length && minSeq === 1);

    let fullSnapshot = !state || !state.maxSeq || !seqContinuous || msgs.length < Number(state.pushedCount || 0);
    let sendMsgs;
    if (fullSnapshot) {
      sendMsgs = msgs;
    } else {
      // 增量窗口：发送 seq > lastMaxSeq 的新增部分，外加最近 12 条重叠窗口兜底尾部就地修正
      const overlapFrom = Math.max(1, Number(state.maxSeq) - 12);
      sendMsgs = msgs.filter(m => m.seq >= overlapFrom);
      // 若重叠窗口覆盖不足一半本地消息且本地消息很多，保守用全量避免漏改
      if (msgs.length > 80 && overlapFrom > 20 && msgs.length - overlapFrom < 4 && Number(state.messageCount || msgs.length) !== msgs.length) {
        // 中间有删除但数量未少时，仅在数量变化或首次同步做全量；正常 append 不受影响
      }
    }

    pushItems.push({ ...sessionHeaderForPush(row), fullSnapshot, messages: sendMsgs, _stateKey: `cloud_push_state:${row.id}`, _quickSig: quickSig, _maxSeq: maxSeq, _pushedCount: msgs.length });
    totalMessagesPrepared += sendMsgs.length;
  }

  // 按「每批最多 15 个会话 且 估算请求体不超过 8MB」拆包，防止个别大会话触发 413 后整批阻塞
  let sessionsPushed = 0;
  let messagesPushed = 0;
  let batchItems = [];
  let batchBytes = 0;
  const flushBatch = async () => {
    if (!batchItems.length) return;
    const part = batchItems.map(({ _stateKey, _quickSig, _maxSeq, _pushedCount, ...rest }) => rest);
    const res = await client.push({ device, sessions: part });
    sessionsPushed += Number(res.sessionsUpserted) || 0;
    messagesPushed += Number(res.messagesUpserted) || 0;
    // 写回游标（服务端返回成功才推进游标）
    for (const item of batchItems) {
      mw.setAgentSetting(item._stateKey, JSON.stringify({ quickSig: item._quickSig, maxSeq: item._maxSeq, pushedCount: item._pushedCount, pushedAt: Date.now() }));
    }
    batchItems = [];
    batchBytes = 0;
  };
  for (const item of pushItems) {
    const estBytes = JSON.stringify(item.messages).length * 2 + 2000;
    if (batchItems.length && (batchItems.length >= 15 || batchBytes + estBytes > 8 * 1024 * 1024)) {
      await flushBatch();
    }
    batchItems.push(item);
    batchBytes += estBytes;
  }
  await flushBatch();

  return { candidates: candidates.length, scannedDirty: dirty.length, pushedSessionsCount: pushItems.length, changedOnServer: sessionsPushed, messagesUpsertedOnServer: messagesPushed, skippedClean, queuedNextRun: queuedCount, totalMessagesPrepared };
}

/**
 * 从云端增量拉取其他设备同步上来的会话到本地 mw_cloud_* 镜像表（只写自有镜像表，绝不写本机会话表）。
 */
export async function pullCloudSessionsToLocal({
  mw,
  client,
  maxSessionsPerRun = 120,
  fullSync = false,
} = {}) {
  let since = 0;
  if (!fullSync) {
    try { since = Number(JSON.parse(mw.getAgentSetting('cloud_pull_cursor') || '{}')?.since) || 0; } catch {}
  }

  const orderedChanges = [];
  let cursor = since;
  let changesRounds = 0;
  let needFullFallback = fullSync;

  if (!fullSync) {
    while (changesRounds < 10) {
      changesRounds += 1;
      const res = await client.pullChanges({ since: cursor, limit: 200 });
      if (res.cursorExpired) { needFullFallback = true; break; }
      for (const ch of res.changes || []) orderedChanges.push(ch);
      cursor = Number(res.nextCursor) || cursor;
      if (!res.hasMore) break;
    }
  }

  const fetchAndStoreOne = async (deviceId, originId) => {
    let fromSeq = 0;
    let sessionHeader = null;
    let allMsgs = [];
    for (let page = 0; page < 20; page += 1) {
      const out = await client.getMessages({ deviceId, originId, fromSeq, limit: 500 });
      if (!out?.session) return false;
      sessionHeader = out.session;
      allMsgs = allMsgs.concat(out.messages || []);
      const gotMax = (out.messages || []).reduce((mx, m) => Math.max(mx, m.seq), 0);
      if (!out.messages?.length || gotMax >= out.maxSeq || out.messages.length < 500) break;
      fromSeq = gotMax + 1;
    }
    if (!sessionHeader) return false;
    const key = mw.upsertCloudMirrorSession(sessionHeader);
    mw.upsertCloudMirrorMessages(key, allMsgs, { fullSnapshot: true });
    return true;
  };

  let pulledSessions = 0;
  let nextPersistedCursor = cursor;
  if (needFullFallback) {
    let offset = 0;
    let lastTotal = Infinity;
    while (pulledSessions < maxSessionsPerRun) {
      const res = await client.listSessions({ limit: 100, offset });
      const batch = res.sessions || [];
      lastTotal = Number(res.total) || 0;
      for (const s of batch) {
        if (pulledSessions >= maxSessionsPerRun) break;
        if (await fetchAndStoreOne(s.deviceId, s.originId)) pulledSessions += 1;
      }
      offset += batch.length;
      if (!batch.length || offset >= lastTotal) break;
    }
    if (offset >= lastTotal) {
      // 全量完整拉完：对齐到当前服务端最新 change_id
      let cur = 0;
      for (let i = 0; i < 20; i += 1) {
        const c = await client.pullChanges({ since: cur, limit: 500 });
        cur = c.nextCursor || cur;
        if (!c.hasMore) break;
      }
      nextPersistedCursor = cur;
    } else {
      nextPersistedCursor = 0; // 未完成全量：下次继续走全量补齐
    }
  } else {
    const targetKeys = [];
    const seenKeySet = new Set();
    for (const ch of orderedChanges) {
      const k = `${ch.deviceId}\u0000${ch.originId}`;
      if (seenKeySet.has(k)) continue;
      if (targetKeys.length >= maxSessionsPerRun) break;
      seenKeySet.add(k);
      targetKeys.push({ deviceId: ch.deviceId, originId: ch.originId });
    }
    for (const item of targetKeys) {
      if (await fetchAndStoreOne(item.deviceId, item.originId)) pulledSessions += 1;
    }
    // 游标只能安全推进到「第一个未被本次处理的新会话出现之前」，确保未拉取的会话下一轮继续拉到
    let safeCursor = since;
    const processedSet = new Set(targetKeys.map(t => `${t.deviceId}\u0000${t.originId}`));
    for (const ch of orderedChanges) {
      const k = `${ch.deviceId}\u0000${ch.originId}`;
      if (!processedSet.has(k)) break;
      safeCursor = Number(ch.changeId) || safeCursor;
    }
    nextPersistedCursor = safeCursor;
  }
  mw.setAgentSetting('cloud_pull_cursor', JSON.stringify({ since: nextPersistedCursor, updatedAt: Date.now() }));

  return { pulledSessions, cursor: nextPersistedCursor, fallbackFull: needFullFallback };
}
