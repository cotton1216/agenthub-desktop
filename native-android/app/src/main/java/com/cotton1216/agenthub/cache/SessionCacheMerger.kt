package com.cotton1216.agenthub.cache

import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.max

/**
 * 会话消息本地缓存的增量合并纯逻辑（不依赖 Android 框架，可纯 JVM 单测）。
 *
 * 为什么合并后要核对完整性：
 * 1. 消息按 `seq` 唯一，运行中的 progress 消息会在原 `seq` 上原地更新 body —— 因此拉取时用 overlap 覆盖最近若干条；
 * 2. 补录历史可能 seq 更大而 at 更早 —— 合并后展示排序仍由调用方按 `at` 升序；
 * 3. 若本地缓存与增量窗口覆盖不到服务端真实区间（比如跨设备删改导致 seq 空洞），则标记 needsFullReload 兜底全量拉一次。
 */
object SessionCacheMerger {
    const val DEFAULT_MAX_CACHE_ITEMS = 2000
    const val DEFAULT_OVERLAP = 50

    data class MergeResult(
        val messages: List<JSONObject>,
        val needsFullReload: Boolean,
    )

    fun maxSeqOf(messages: List<JSONObject>): Long {
        var m = 0L
        for (msg in messages) {
            val s = msg.optLong("seq", 0L)
            if (s > m) m = s
        }
        return m
    }

    /** 详情落盘指纹：包含 at 与影响时间/状态展示的 meta 字段，保证服务端只修正时间也会重写手机缓存。 */
    fun detailCacheFingerprint(list: List<JSONObject>): String = buildString {
        append(list.size).append(':').append(maxSeqOf(list)).append(':')
        for (m in list) {
            val meta = m.optJSONObject("meta")
            append(m.optLong("seq")).append(':')
                .append(m.optLong("at")).append(':')
                .append(m.optString("kind")).append(':')
                .append(m.optString("body").hashCode()).append(':')
                .append(meta?.optString("status").orEmpty()).append(':')
                .append(meta?.optInt("stepCount", -1) ?: -1).append(':')
                .append(meta?.optBoolean("timeApprox", false) == true).append('|')
        }
    }

    /** 首屏只挂载最近 limit 条卡片（返回展示子列表与隐藏条数），limit<=0 表示不截断。 */
    fun <T> renderWindow(list: List<T>, limit: Int): Pair<List<T>, Int> {
        if (limit <= 0 || list.size <= limit) return Pair(list, 0)
        return Pair(list.subList(list.size - limit, list.size), list.size - limit)
    }

    /** 列表后台详情预取节流：内存 90s 内已新鲜、在途或刚尝试过的不重复预取。 */
    fun shouldPrefetch(memorySavedAt: Long, now: Long, inFlightOrQueued: Boolean, lastAttemptAt: Long, ttlMs: Long = 90_000L): Boolean {
        if (inFlightOrQueued) return false
        if (memorySavedAt > 0L && now - memorySavedAt < ttlMs) return false
        if (lastAttemptAt > 0L && now - lastAttemptAt < ttlMs) return false
        return true
    }

    /** 返回下一次增量请求的 fromSeq；返回 0 表示本地无可用缓存、应全量拉取。 */
    fun nextFromSeq(cachedMessages: List<JSONObject>, overlap: Int = DEFAULT_OVERLAP): Long {
        val maxSeq = maxSeqOf(cachedMessages)
        if (maxSeq <= 0L) return 0L
        return max(1L, maxSeq - overlap.coerceAtLeast(1) + 1L)
    }

    fun merge(
        existing: List<JSONObject>,
        incoming: List<JSONObject>,
        isFull: Boolean,
        totalMessages: Long,
        minSeq: Long,
        maxSeq: Long,
        maxCacheItems: Int = DEFAULT_MAX_CACHE_ITEMS,
        preserveNewerExisting: Boolean = true,
    ): MergeResult {
        val bySeq = LinkedHashMap<Long, JSONObject>()
        if (!isFull) {
            for (m in existing) if (m.optLong("seq", 0L) > 0L) bySeq[m.optLong("seq", 0L)] = m
        } else {
            // 借鉴 Alma threadStateLedger：全量快照只覆盖其窗口内的序号；
            // 请求在途期间通过实时事件/并发写入追加到本地、序号高于快照最大 seq 的消息不能被旧快照抹掉。
            val snapshotMaxSeq = maxSeqOf(incoming)
            if (preserveNewerExisting && snapshotMaxSeq > 0L) {
                for (m in existing) {
                    val s = m.optLong("seq", 0L)
                    if (s > snapshotMaxSeq) bySeq[s] = m
                }
            }
        }
        for (m in incoming) if (m.optLong("seq", 0L) > 0L) bySeq[m.optLong("seq", 0L)] = m

        val sortedAll = bySeq.entries.sortedBy { it.key }
        val trimmed = if (sortedAll.size > maxCacheItems) sortedAll.takeLast(maxCacheItems) else sortedAll
        val merged = trimmed.map { it.value }

        if (isFull) return MergeResult(merged, false)
        if (totalMessages <= 0L) return MergeResult(merged, false)
        val needsFull = if (totalMessages <= maxCacheItems.toLong()) {
            merged.size.toLong() != totalMessages ||
                (minSeq > 0L && merged.firstOrNull()?.optLong("seq", 0L) != minSeq)
        } else {
            maxSeq > 0L && (merged.lastOrNull()?.optLong("seq", 0L) ?: 0L) < maxSeq
        }
        return MergeResult(merged, needsFull)
    }

    fun toJsonArray(list: List<JSONObject>): JSONArray {
        val arr = JSONArray()
        for (m in list) arr.put(m)
        return arr
    }
}
