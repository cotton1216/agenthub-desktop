package com.cotton1216.agenthub.cache

import android.os.Handler
import android.os.Looper
import com.cotton1216.agenthub.model.SessionItem
import com.cotton1216.agenthub.net.HubClient
import org.json.JSONObject
import java.util.ArrayDeque

/**
 * 会话列表详情预取器：在列表加载完成后对最前面的少量会话串行、限速拉取详情写入本地缓存。
 * - 不传 refresh:true（后台只读 Hub SQLite 快照，不触发豆包导出等重活）；
 * - 串行执行、每次间隔 250ms，并做 90s 节流，避免与前台详情请求抢占 WS；
 * - 拉到的详情同时进 SessionLocalCache 内存与磁盘缓存，用户点进列表首屏会话即「本地缓存秒开 + 静默增量」。
 */
class SessionDetailPrefetcher(
    private val hub: HubClient,
    private val cache: SessionLocalCache,
) {
    private val handler = Handler(Looper.getMainLooper())
    private val queue = ArrayDeque<SessionItem>()
    private val queuedIds = HashSet<String>()
    private val inFlightIds = HashSet<String>()
    private val attemptedAt = HashMap<String, Long>()
    private var generation = 0
    private var draining = false

    fun prefetchTop(items: List<SessionItem>, maxCount: Int = 8) {
        if (!hub.isOnline) return
        val now = System.currentTimeMillis()
        val candidates = items.filter { it.id.isNotBlank() && it.messageCount != 0L }.take(maxCount)
        for (item in candidates) {
            val busy = item.id in queuedIds || item.id in inFlightIds
            if (!SessionCacheMerger.shouldPrefetch(cache.getMemoryDetail(item.id)?.savedAt ?: 0L, now, busy, attemptedAt[item.id] ?: 0L)) continue
            if (queue.size >= 16) break
            queue.addLast(item)
            queuedIds.add(item.id)
        }
        if (!draining && queue.isNotEmpty()) drain(generation)
    }

    fun cancel() {
        generation += 1
        queue.clear()
        queuedIds.clear()
        draining = false
    }

    private fun drain(gen: Int) {
        if (gen != generation) return
        val next = queue.pollFirst()
        if (next == null) {
            draining = false
            return
        }
        draining = true
        queuedIds.remove(next.id)
        inFlightIds.add(next.id)
        attemptedAt[next.id] = System.currentTimeMillis()

        val cached = cache.getMemoryDetail(next.id)
        val fromSeq = SessionCacheMerger.nextFromSeq(cached?.messages.orEmpty())
        val params = JSONObject().put("id", next.id).put("includeTools", false).put("refresh", false)
        if (fromSeq > 0L) params.put("fromSeq", fromSeq)

        hub.rpc("mwAgentSession", params, timeoutMs = 20_000) { res ->
            inFlightIds.remove(next.id)
            val data = res.getOrNull()
            if (data != null) {
                try {
                    val arr = data.optJSONArray("messages")
                    val incoming = ArrayList<JSONObject>()
                    if (arr != null) for (i in 0 until arr.length()) arr.optJSONObject(i)?.let { incoming.add(it) }
                    val isFull = if (data.has("incremental")) !data.optBoolean("incremental") else (fromSeq <= 0L)
                    val merged = SessionCacheMerger.merge(
                        existing = cached?.messages.orEmpty(),
                        incoming = incoming,
                        isFull = isFull,
                        totalMessages = data.optLong("totalMessages", incoming.size.toLong()),
                        minSeq = data.optLong("minSeq", 0L),
                        maxSeq = data.optLong("maxSeq", 0L),
                    )
                    if (!merged.needsFullReload && merged.messages.isNotEmpty()) {
                        cache.saveDetail(next.id, data.optJSONObject("session") ?: cached?.session, merged.messages)
                    }
                } catch (_: Exception) {}
            }
            handler.postDelayed({ drain(gen) }, 250L)
        }
    }
}
