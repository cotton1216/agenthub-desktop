/**
 * M3b 原始层 raw 云端同步编排：
 * - 推送：本机 mw_raw_source/mw_raw_event 分批上传，推送前逐事件过密钥脱敏（默认开启）；
 *   按 (source,line_no) 幂等，按源记录推送位点，体积预算耗尽时留下轮续传。
 * - 拉取/下载：恢复链路按需下载指定 raw 源到本机（保留云端 sourceId 作为跨机关联键），
 *   不进 mw_cloud_* 明文消息镜像，不提供网页浏览，不加入手机 RPC 白名单。
 * 注意：raw 同步默认关闭（cloud-sync.json: rawSyncEnabled=false），属于用户显式开启的高级能力。
 */
import { redactSecrets } from './redact.mjs';

export const RAW_SYNC_VERSION = 1;
export const DEFAULT_RAW_BYTES_PER_RUN = 32 * 1024 * 1024;
export const RAW_EVENTS_PER_PAGE = 200;

function redactEventForCloud(ev, redactEnabled) {
  if (!redactEnabled) return ev;
  const out = { ...ev };
  if (typeof out.payload === 'string') out.payload = redactSecrets(out.payload);
  for (const key of ['eventKind', 'eventType', 'externalId']) {
    if (typeof out[key] === 'string') out[key] = redactSecrets(out[key]);
  }
  return out;
}

function sourceStateKey(sourceId) {
  return `cloud_raw_push_state:${sourceId}`;
}

/**
 * 推送本机 raw 源到云端。
 * @param {object} opts
 * @param {object} opts.mw 本机 mw 动作集合（mwRawListSources/mwRawListEvents/mwGetSetting/setAgentSetting）
 * @param {object} opts.client createCloudHttpClient
 * @param {boolean} [opts.redactEnabled=true]
 * @param {number} [opts.maxSourcesPerRun=20]
 * @param {number} [opts.maxBytesPerRun=32MB]
 * @param {string[]|null} [opts.onlySourceIds]
 */
export async function pushRawSourcesToCloud({
  mw,
  client,
  redactEnabled = true,
  maxSourcesPerRun = 20,
  maxBytesPerRun = DEFAULT_RAW_BYTES_PER_RUN,
  onlySourceIds = null,
} = {}) {
  if (!mw || !client) throw new Error('pushRawSourcesToCloud 缺少 mw/client');
  const listed = mw.mwRawListSources?.({ limit: 500 })?.sources || [];
  const allowSet = onlySourceIds ? new Set(onlySourceIds.map(String)) : null;
  const sources = listed.filter(s => !allowSet || allowSet.has(String(s.id)));

  const stats = {
    candidates: sources.length,
    scannedDirty: 0,
    pushedSources: 0,
    pushedEvents: 0,
    pushedBytes: 0,
    skippedClean: 0,
    queuedNextRun: 0,
    quotaExceeded: false,
    errors: [],
  };

  let byteBudget = Math.max(1024 * 1024, Number(maxBytesPerRun) || DEFAULT_RAW_BYTES_PER_RUN);
  let processed = 0;

  for (const src of sources) {
    if (processed >= maxSourcesPerRun) {
      stats.queuedNextRun += sources.length - processed;
      break;
    }
    let state = null;
    try { state = JSON.parse(mw.getAgentSetting(sourceStateKey(src.id)) || 'null'); } catch {}
    const sig = `${src.event_count}:${src.sha256}:${src.source_size}`;
    if (state && state.v === RAW_SYNC_VERSION && state.sig === sig) {
      stats.skippedClean += 1;
      continue;
    }
    stats.scannedDirty += 1;

    try {
      await client.prepareRawSources([{
        sourceId: src.id,
        agentType: src.agent_type,
        format: src.format,
        externalId: src.external_id,
        sourceName: src.source_name || '',
        sourceSha256: src.sha256,
        eventCount: src.event_count,
      }]);
    } catch (err) {
      stats.errors.push({ sourceId: src.id, stage: 'prepare', message: err?.message || String(err) });
      continue;
    }

    let afterLine = 0;
    let sourceEvents = 0;
    let sourceBytes = 0;
    let budgetCut = false;
    let pages = 0;
    try {
      while (pages < 5000) {
        const page = mw.mwRawListEvents({ sourceId: src.id, afterLine, limit: RAW_EVENTS_PER_PAGE })?.events || [];
        if (!page.length) break;
        const events = page.map(ev => redactEventForCloud({
          lineNo: ev.line_no,
          eventKind: ev.event_kind,
          eventType: ev.event_type,
          externalId: ev.external_id,
          at: ev.at,
          payload: ev.payload,
          payloadSha256: ev.payload_sha256,
        }, redactEnabled));

        // 本轮字节预算：预算不足时按行截断本批，剩余下轮续传
        let batch = events;
        let batchBytes = events.reduce((n, e) => n + Buffer.byteLength(e.payload, 'utf8'), 0);
        if (batchBytes > byteBudget) {
          batch = [];
          batchBytes = 0;
          for (const ev of events) {
            const size = Buffer.byteLength(ev.payload, 'utf8');
            if (batchBytes + size > byteBudget) break;
            batch.push(ev);
            batchBytes += size;
          }
          budgetCut = true;
        }
        if (!batch.length) {
          stats.queuedNextRun += 1;
          break;
        }

        const res = await client.putRawEvents(src.id, batch);
        sourceEvents += Number(res.inserted || 0);
        sourceBytes += batchBytes;
        byteBudget -= batchBytes;
        afterLine = batch[batch.length - 1].lineNo;
        pages += 1;

        if (budgetCut || batch.length < page.length) {
          stats.queuedNextRun += 1;
          break;
        }
        if (page.length < RAW_EVENTS_PER_PAGE) break;
      }
    } catch (err) {
      if (err?.code === 'raw_quota_exceeded' || Number(err?.status) === 413) {
        stats.quotaExceeded = true;
        stats.errors.push({ sourceId: src.id, stage: 'events', message: err?.message || String(err) });
        break;
      }
      stats.errors.push({ sourceId: src.id, stage: 'events', message: err?.message || String(err) });
      continue;
    }

    // 只有确认本地已无后续事件才写完成位点，否则下轮按 line_no 续传（服务端幂等）
    const tail = mw.mwRawListEvents({ sourceId: src.id, afterLine, limit: 1 })?.events || [];
    if (!tail.length && !budgetCut) {
      mw.setAgentSetting(sourceStateKey(src.id), JSON.stringify({
        v: RAW_SYNC_VERSION, sig, eventCount: src.event_count, pushedAt: Date.now(),
      }));
      stats.pushedSources += 1;
    } else {
      stats.queuedNextRun += 1;
    }
    stats.pushedEvents += sourceEvents;
    stats.pushedBytes += sourceBytes;
    processed += 1;
  }

  return stats;
}

/**
 * 下载单个云端 raw 源到本机 mw_raw_*（保留云端 sourceId）。
 * 已存在且事件数一致时默认跳过；force=true 仍走分页（INSERT OR IGNORE 幂等）。
 */
export async function downloadRawSourceToLocal({ mw, client, sourceId, force = false } = {}) {
  if (!mw || !client || !sourceId) throw new Error('downloadRawSourceToLocal 缺少 mw/client/sourceId');
  const existing = mw.mwRawGetSource?.({ sourceId });
  if (!force && existing) {
    const listed = await client.listRawSources(1000);
    const remoteMeta = (listed.sources || []).find(s => s.sourceId === sourceId);
    if (remoteMeta && Number(existing.event_count) >= Number(remoteMeta.eventCount)) {
      return { sourceId, skipped: true, downloadedEvents: 0, eventCount: Number(remoteMeta.eventCount) };
    }
  }
  let afterLine = 0;
  let downloadedEvents = 0;
  let sourceMeta = null;
  let pages = 0;

  while (pages < 5000) {
    const out = await client.getRawEvents({ sourceId, afterLine, limit: RAW_EVENTS_PER_PAGE });
    if (!out) throw Object.assign(new Error('云端 raw 源不存在或不属于当前账号'), { status: 404 });
    sourceMeta = out.source;
    if (!out.events?.length) break;
    mw.mwRawUpsertSource({ source: sourceMeta });
    const ins = mw.mwRawInsertEvents({ sourceId, events: out.events });
    downloadedEvents += Number(ins.inserted || 0);
    afterLine = out.nextAfterLine;
    pages += 1;
    if (!out.hasMore) break;
  }

  return { sourceId, skipped: false, downloadedEvents, eventCount: Number(sourceMeta?.eventCount || 0) };
}

/** 列出云端 raw 源并把本机缺失/不全的源下载下来（恢复前可手动调用） */
export async function pullRawSourcesToLocal({ mw, client, limit = 200, onlySourceIds = null } = {}) {
  const listed = await client.listRawSources(limit);
  const remote = listed.sources || [];
  const allowSet = onlySourceIds ? new Set(onlySourceIds.map(String)) : null;
  const results = [];
  for (const source of remote) {
    if (allowSet && !allowSet.has(source.sourceId)) continue;
    const local = mw.mwRawGetSource?.({ sourceId: source.sourceId });
    if (local && Number(local.event_count) >= Number(source.eventCount)) {
      results.push({ sourceId: source.sourceId, skipped: true });
      continue;
    }
    results.push(await downloadRawSourceToLocal({ mw, client, sourceId: source.sourceId }));
  }
  return {
    remoteCount: remote.length,
    results,
    usageBytes: Number(listed.usageBytes || 0),
    quotaBytes: Number(listed.quotaBytes || 0),
  };
}
