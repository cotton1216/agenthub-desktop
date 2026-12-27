/** 移动端 H5 会话本地缓存合并与横向滑动手势纯函数（无 DOM 依赖，可被 Node 单测直接导入）。 */

export const DEFAULT_MAX_CACHE_ITEMS = 300;
export const DEFAULT_OVERLAP = 50;

export function maxSeqOf(messages) {
  let max = 0;
  for (const m of Array.isArray(messages) ? messages : []) {
    const s = Number(m?.seq) || 0;
    if (s > max) max = s;
  }
  return max;
}

export function nextFromSeq(cachedMessages, overlap = DEFAULT_OVERLAP) {
  const maxSeq = maxSeqOf(cachedMessages);
  if (maxSeq <= 0) return 0;
  return Math.max(1, maxSeq - Math.max(1, overlap) + 1);
}

export function mergeSessionMessages(existing, incoming, { isFull = false, totalMessages = 0, minSeq = 0, maxSeq = 0, maxCacheItems = DEFAULT_MAX_CACHE_ITEMS } = {}) {
  const prev = Array.isArray(existing) ? existing : [];
  const inc = Array.isArray(incoming) ? incoming : [];
  const bySeq = new Map();
  if (!isFull) {
    for (const m of prev) {
      const seq = Number(m?.seq) || 0;
      if (seq > 0) bySeq.set(seq, m);
    }
  }
  const serverBodies = new Set();
  for (const m of inc) {
    const seq = Number(m?.seq) || 0;
    if (seq > 0) {
      bySeq.set(seq, m);
      serverBodies.add(m?.body);
    }
  }
  const sorted = [...bySeq.values()].sort((a, b) => (Number(a.seq) || 0) - (Number(b.seq) || 0));
  const trimmed = sorted.length > maxCacheItems ? sorted.slice(sorted.length - maxCacheItems) : sorted;
  // 尚未落库的乐观发送消息保留在末尾；服务端已出现同正文时移除乐观副本避免重复
  const optimistic = (isFull ? prev : prev)
    .filter(m => m?.localOptimistic && !serverBodies.has(m.body));
  const merged = [...trimmed, ...optimistic];

  if (isFull || totalMessages <= 0) return { messages: merged, needsFullReload: false };
  const realCount = trimmed.length;
  let needsFull = false;
  if (totalMessages <= maxCacheItems) {
    needsFull = realCount !== totalMessages || (minSeq > 0 && Number(trimmed[0]?.seq || 0) !== minSeq);
  } else {
    needsFull = maxSeq > 0 && Number(trimmed[trimmed.length - 1]?.seq || 0) < maxSeq;
  }
  return { messages: merged, needsFullReload: needsFull };
}

export function mergeDetailPayload(currentDetail, responseData, requestedFromSeq = 0) {
  const curMsgs = Array.isArray(currentDetail?.messages) ? currentDetail.messages : [];
  const inc = Array.isArray(responseData?.messages) ? responseData.messages : [];
  const isFull = !(requestedFromSeq > 0);
  const totalMessages = Number.isFinite(Number(responseData?.totalMessages)) ? Number(responseData.totalMessages) : (isFull ? inc.length : 0);
  const { messages, needsFullReload } = mergeSessionMessages(curMsgs, inc, {
    isFull,
    totalMessages,
    minSeq: Number(responseData?.minSeq) || 0,
    maxSeq: Number(responseData?.maxSeq) || 0,
  });
  return {
    detail: { ...responseData, session: responseData?.session || currentDetail?.session || null, messages },
    needsFullReload,
  };
}

export function rubberBandDx(dx, width, atStart, atEnd) {
  const w = Math.max(1, Number(width) || 1);
  const limited = Math.max(-w * 1.2, Math.min(w * 1.2, Number(dx) || 0));
  const outOfBounds = (limited > 0 && atStart) || (limited < 0 && atEnd);
  return outOfBounds ? limited * 0.22 : limited * 0.88;
}

export function swipeTargetIndex(current, count, dx, velocity = 0, width = 360) {
  if (count <= 1) return 0;
  const cur = Math.max(0, Math.min(count - 1, current));
  const w = Math.max(1, Number(width) || 1);
  const threshold = Math.max(56, w * 0.16);
  const forward = (dx <= -threshold && dx < -threshold * 0.35) || (velocity <= -1100 && dx < 0);
  const backward = (dx >= threshold && dx > threshold * 0.35) || (velocity >= 1100 && dx > 0);
  const next = forward ? cur + 1 : backward ? cur - 1 : cur;
  return Math.max(0, Math.min(count - 1, next));
}

export function indicatorProgressForDrag(current, count, dx, width = 360) {
  if (count <= 1) return 0;
  const cur = Math.max(0, Math.min(count - 1, current));
  const w = Math.max(1, Number(width) || 1);
  const step = Math.max(-1, Math.min(1, -dx / (w * 0.72)));
  return Math.max(0, Math.min(count - 1, cur + step));
}
