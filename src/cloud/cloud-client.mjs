import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { redactSecrets } from './redact.mjs';
import { CLOUD_ASSET_VERSION, DEFAULT_ASSET_BUDGET_BYTES, prepareSessionCloudAssets } from './cloud-assets.mjs';
import { blocksFromMessage } from '../mw/canonical-store.mjs';

/** canonical blocks 云端协议版本：升级后强制一次全量快照，把 blocks 回填到服务端旧消息 */
export const CLOUD_BLOCKS_VERSION = 1;
const CLOUD_BLOCK_TYPES = new Set(['text', 'thinking', 'attachment', 'progress', 'system_note', 'tool_call', 'tool_result']);
const CLOUD_SAFE_SRC = /^(https:\/\/|cloud-blob:[a-f0-9]{64}$)/i;

function sanitizeBlockValue(value, { redactEnabled = true, depth = 0 } = {}) {
  if (depth > 6) return '';
  if (typeof value === 'string') return redactEnabled ? redactSecrets(value) : value;
  if (Array.isArray(value)) return value.slice(0, 100).map(item => sanitizeBlockValue(item, { redactEnabled, depth: depth + 1 }));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value).slice(0, 50)) out[k] = sanitizeBlockValue(v, { redactEnabled, depth: depth + 1 });
    return out;
  }
  return value;
}

/**
 * 把 canonical blocks 清洗为可上云形态：
 * - 类型白名单、数量上限；
 * - 字符串统一过密钥脱敏；
 * - 附件 src 只允许 https / cloud-blob（本机路径与 data: URL 不上云，资产流水线应已完成转存）。
 */
export function sanitizeBlocksForCloud(blocks, { redactEnabled = true } = {}) {
  if (!Array.isArray(blocks)) return undefined;
  const out = [];
  for (const b of blocks.slice(0, 200)) {
    if (!b || typeof b !== 'object') continue;
    const type = String(b.block_type || b.type || 'text');
    if (!CLOUD_BLOCK_TYPES.has(type)) continue;
    const payload = sanitizeBlockValue(b.payload && typeof b.payload === 'object' ? b.payload : {}, { redactEnabled });
    if (type === 'attachment') {
      const src = String(payload.src || '');
      if (!CLOUD_SAFE_SRC.test(src)) continue;
    }
    if (type === 'progress' && Array.isArray(payload.steps)) payload.steps = payload.steps.slice(0, 50);
    out.push({
      idx: Number.isFinite(Number(b.idx)) ? Number(b.idx) : out.length,
      block_type: type,
      role: String(b.role || '').slice(0, 20),
      name: String(b.name || '').slice(0, 160),
      call_id: String(b.call_id || b.callId || '').slice(0, 200),
      status: String(b.status || '').slice(0, 30),
      payload,
    });
  }
  return out.length ? out : undefined;
}

const sha256Hex = v => createHash('sha256').update(v).digest('hex');
const SUPPORTED_SYNC_TYPES = new Set(['codex', 'doubao', 'ruyi', 'workbuddy']);

export function createCloudHttpClient({ baseUrl, token, timeoutMs = 45_000, fetchImpl = globalThis.fetch } = {}) {
  const base = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!base) throw new Error('云端服务地址不能为空');

  async function req(pathname, { method = 'GET', body, headers = {}, timeout = timeoutMs, raw = false, anon = false } = {}) {
    const h = { ...headers };
    if (token && !anon) h.Authorization = `Bearer ${token}`;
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
    login: (username, password) => req('/cloud/v1/auth/login', { method: 'POST', body: { username, password }, anon: true }),
    claimWebSends: (deviceId, limit = 3) => req('/cloud/v1/send-tasks/claim', { method: 'POST', body: { deviceId, limit } }),
    completeWebSend: payload => req('/cloud/v1/send-tasks/complete', { method: 'POST', body: payload }),
    changeCloudPassword: (oldPassword, newPassword) => req('/cloud/v1/accounts/password', { method: 'POST', body: { oldPassword, newPassword } }),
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
    // M3b 原始层 raw
    prepareRawSources: sources => req('/cloud/v1/raw/prepare', { method: 'POST', body: { sources }, timeout: 60_000 }),
    putRawEvents: (sourceId, events) => req('/cloud/v1/raw/events', { method: 'POST', body: { sourceId, events }, timeout: 120_000 }),
    listRawSources: (limit = 200) => req(`/cloud/v1/raw/sources?limit=${limit}`),
    getRawEvents: ({ sourceId, afterLine = 0, limit = 200 } = {}) =>
      req(`/cloud/v1/raw/events?sourceId=${encodeURIComponent(sourceId)}&afterLine=${afterLine}&limit=${limit}`, { timeout: 120_000 }),
  };
}

function cleanMetaForSync(meta) {
  if (!meta || typeof meta !== 'object') return undefined;
  const out = {};
  if (meta.timeApprox !== undefined) out.timeApprox = Boolean(meta.timeApprox);
  if (meta.status) out.status = String(meta.status).slice(0, 30);
  if (Array.isArray(meta.images) && meta.images.length) {
    // 只同步图片的云端 blob 标记或公网 https URL，不泄露本机绝对路径；保留安全名称与 MIME
    const imgs = [];
    for (const img of meta.images) {
      const src = String(img?.src || '');
      if (!/^https:\/\//i.test(src) && !/^cloud-blob:[a-f0-9]{64}$/.test(src)) continue;
      const item = { src };
      if (img?.name) item.name = String(img.name).slice(0, 160);
      if (img?.mime) item.mime = String(img.mime).slice(0, 60);
      imgs.push(item);
    }
    if (imgs.length) out.images = imgs;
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
    const meta = cleanMetaForSync(m.meta && typeof m.meta === 'object' ? m.meta : (() => { try { return JSON.parse(m.meta); } catch { return null; } })());
    if (!bodyRaw.trim() && !meta?.images?.length) continue;
    const body = redactEnabled ? redactSecrets(bodyRaw) : bodyRaw;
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
  assetBudgetBytes = DEFAULT_ASSET_BUDGET_BYTES,
  dataDir = '',
} = {}) {
  if (!mw || !client) throw new Error('pushLocalSessionsToCloud 缺少 mw/client');
  const listed = mw.agentSessions({})?.sessions || [];
  const allowSet = onlySessionIds ? new Set(onlySessionIds.map(String)) : null;
  const candidates = listed
    .filter(s => SUPPORTED_SYNC_TYPES.has(s.agent_type))
    .filter(s => !String(s.external_id || '').startsWith('auto:'))
    .filter(s => !allowSet || allowSet.has(String(s.id)))
    .sort((a, b) => (b.pinned - a.pinned) || (b.updated_at - a.updated_at));

  // 第一遍先用会话行级指纹筛选出脏会话；资产版本升级或上轮预算未传完时也必须重跑补齐 blob
  const dirty = [];
  let skippedClean = 0;
  for (const row of candidates) {
    const key = `cloud_push_state:${row.id}`;
    let state = null;
    try { state = JSON.parse(mw.getAgentSetting(key) || 'null'); } catch {}
    const quickSig = JSON.stringify([row.title, row.cwd, row.preview, row.updated_at, row.message_count, row.pinned, row.unread, row.last_read_seq]);
    const assetsPending = state?.assetV !== CLOUD_ASSET_VERSION || state?.assetDone === false;
    const blocksPending = state?.blocksV !== CLOUD_BLOCKS_VERSION;
    if (state && state.quickSig === quickSig && !assetsPending && !blocksPending) { skippedClean += 1; continue; }
    dirty.push({ row, state, quickSig, assetsPending, blocksPending });
  }

  const batch = dirty.slice(0, maxSessionsPerRun);
  const queuedCount = Math.max(0, dirty.length - batch.length);
  const pushItems = [];
  const assetBudget = { usedBytes: 0, maxBytes: assetBudgetBytes, quotaFull: false };
  const assetShaCache = new Map();
  let totalMessagesPrepared = 0;

  for (const { row, state, quickSig, assetsPending, blocksPending } of batch) {
    const detail = mw.agentSession({ id: row.id });
    if (!detail?.session) continue;
    let detailForSync = detail;
    let artifacts = [];
    let assetDone = false;
    if (!assetBudget.quotaFull || !assetsPending) {
      try {
        const assetRes = await prepareSessionCloudAssets({
          detail,
          cwd: row.cwd || detail?.session?.cwd || '',
          dataDir,
          redactEnabled,
          uploadBlob: (sha, buffer, mime) => client.uploadBlob(sha, buffer, mime),
          budget: assetBudget,
          shaCache: assetShaCache,
        });
        if (assetRes.bodyBySeq.size || assetRes.metaBySeq.size) {
          detailForSync = {
            ...detail,
            messages: (detail.messages || []).map(m => {
              const seq = Number(m.seq) || 0;
              const b = assetRes.bodyBySeq.get(seq);
              const mt = assetRes.metaBySeq.get(seq);
              return (b !== undefined || mt !== undefined)
                ? { ...m, ...(b !== undefined ? { body: b } : {}), ...(mt !== undefined ? { meta: mt } : {}) }
                : m;
            }),
          };
        }
        artifacts = assetRes.artifacts;
        assetDone = assetRes.complete && !assetBudget.quotaFull;
      } catch {
        assetDone = false; // 资产异常绝不阻塞正文同步
      }
    }
    const msgs = collectSyncableMessages(detailForSync, { redactEnabled });
    // canonical blocks：从资产改写后的消息行现场构建，保证图片引用与脱敏口径和正文一致
    const blocksBySeq = new Map();
    for (const m of (detailForSync.messages || [])) {
      const seq = Math.max(1, Number(m.seq) || 0);
      let meta = m.meta;
      if (typeof meta === 'string') { try { meta = JSON.parse(meta); } catch { meta = null; } }
      const blocks = sanitizeBlocksForCloud(blocksFromMessage(m, meta), { redactEnabled });
      if (blocks) blocksBySeq.set(seq, blocks);
    }
    for (const m of msgs) {
      const blocks = blocksBySeq.get(Number(m.seq));
      if (blocks) m.blocks = blocks;
    }
    const maxSeq = msgs.reduce((mx, m) => Math.max(mx, m.seq), 0);
    const minSeq = msgs.reduce((mn, m) => (mn ? Math.min(mn, m.seq) : m.seq), 0);
    const seqContinuous = msgs.length === 0 || (maxSeq - minSeq + 1 === msgs.length && minSeq === 1);
    const assetBackfill = state?.assetV !== CLOUD_ASSET_VERSION || state?.assetDone === false;

    let fullSnapshot = !state || !state.maxSeq || !seqContinuous || msgs.length < Number(state.pushedCount || 0) || assetBackfill || blocksPending;
    let sendMsgs;
    if (fullSnapshot) {
      sendMsgs = msgs;
    } else {
      // 增量窗口：发送 seq > lastMaxSeq 的新增部分，外加最近 12 条重叠窗口兜底尾部就地修正
      const overlapFrom = Math.max(1, Number(state.maxSeq) - 12);
      sendMsgs = msgs.filter(m => m.seq >= overlapFrom);
    }

    pushItems.push({
      ...sessionHeaderForPush(row), fullSnapshot, messages: sendMsgs,
      artifacts, artifactsComplete: assetDone,
      _stateKey: `cloud_push_state:${row.id}`, _quickSig: quickSig, _maxSeq: maxSeq, _pushedCount: msgs.length, _assetDone: assetDone, _blocksV: CLOUD_BLOCKS_VERSION,
    });
    totalMessagesPrepared += sendMsgs.length;
  }

  // 按「每批最多 15 个会话 且 估算请求体不超过 8MB」拆包，防止个别大会话触发 413 后整批阻塞
  let sessionsPushed = 0;
  let messagesPushed = 0;
  let batchItems = [];
  let batchBytes = 0;
  const flushBatch = async () => {
    if (!batchItems.length) return;
    const part = batchItems.map(({ _stateKey, _quickSig, _maxSeq, _pushedCount, _assetDone, ...rest }) => rest);
    const res = await client.push({ device, sessions: part });
    sessionsPushed += Number(res.sessionsUpserted) || 0;
    messagesPushed += Number(res.messagesUpserted) || 0;
    // 写回游标（服务端返回成功才推进游标）
    for (const item of batchItems) {
      mw.setAgentSetting(item._stateKey, JSON.stringify({
        quickSig: item._quickSig, maxSeq: item._maxSeq, pushedCount: item._pushedCount,
        assetV: CLOUD_ASSET_VERSION, assetDone: item._assetDone, blocksV: item._blocksV, pushedAt: Date.now(),
      }));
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

  return { candidates: candidates.length, scannedDirty: dirty.length, pushedSessionsCount: pushItems.length, changedOnServer: sessionsPushed, messagesUpsertedOnServer: messagesPushed, skippedClean, queuedNextRun: queuedCount, totalMessagesPrepared, uploadedAssetBytes: assetBudget.usedBytes, assetsComplete: !assetBudget.quotaFull };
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
