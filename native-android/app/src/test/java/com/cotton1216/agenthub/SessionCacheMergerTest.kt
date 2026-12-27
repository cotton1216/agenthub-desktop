package com.cotton1216.agenthub

import com.cotton1216.agenthub.cache.SessionCacheMerger
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class SessionCacheMergerTest {
    private fun msg(seq: Long, body: String, at: Long = seq) = JSONObject().put("seq", seq).put("body", body).put("at", at)

    @Test
    fun `nextFromSeq 空缓存全量 非空按 maxSeq 减 overlap`() {
        assertEquals(0L, SessionCacheMerger.nextFromSeq(emptyList()))
        val list = listOf(msg(10, "a"), msg(42, "b"))
        assertEquals(1L, SessionCacheMerger.nextFromSeq(list, overlap = 50))
        assertEquals(3L, SessionCacheMerger.nextFromSeq(list, overlap = 40))
    }

    @Test
    fun `增量合并不重不漏且覆盖原地更新的 progress body`() {
        val cached = (1L..80L).map { msg(it, "old-$it") }
        val inc = (71L..85L).map { if (it == 75L) msg(it, "progress-updated") else msg(it, "new-$it") }
        val r = SessionCacheMerger.merge(cached, inc, isFull = false, totalMessages = 85, minSeq = 1, maxSeq = 85)
        assertFalse(r.needsFullReload)
        assertEquals(85, r.messages.size)
        assertEquals("progress-updated", r.messages.first { it.getLong("seq") == 75L }.getString("body"))
        assertEquals(1L, r.messages.first().getLong("seq"))
        assertEquals(85L, r.messages.last().getLong("seq"))
    }

    @Test
    fun `当增量窗口错过中段补录导致 seq 不完整时要求全量兜底`() {
        val cached = (1L..50L).map { msg(it, "old-$it") }
        // 服务端在 seq 2 位置补录了消息，导致总数 103 而 overlap 只覆盖到 61..105，老缓存缺中段补录
        val inc = (61L..105L).map { msg(it, "inc-$it") }
        val r = SessionCacheMerger.merge(cached, inc, isFull = false, totalMessages = 105, minSeq = 1, maxSeq = 105)
        assertTrue(r.needsFullReload)
        // 全量拉取后重新合并应恢复完整
        val full = SessionCacheMerger.merge(emptyList(), (1L..105L).map { msg(it, "full-$it") }, isFull = true, totalMessages = 105, minSeq = 1, maxSeq = 105)
        assertFalse(full.needsFullReload)
        assertEquals(105, full.messages.size)
    }

    @Test
    fun `超过缓存上限时只保留最新 N 条且不因总数超过上限触发全量`() {
        val cached = (1L..400L).map { msg(it, "m-$it") }
        val r = SessionCacheMerger.merge(cached, listOf(msg(401, "new")), isFull = false, totalMessages = 401, minSeq = 1, maxSeq = 401, maxCacheItems = 300)
        assertFalse(r.needsFullReload)
        assertEquals(300, r.messages.size)
        assertEquals(401L, r.messages.last().getLong("seq"))
        assertEquals(102L, r.messages.first().getLong("seq"))
    }

    @Test
    fun `全量旧快照不删除请求在途期间新增的更高seq消息且窗口内以快照为准`() {
        // 请求发出时缓存到 seq=80，在途期间实时事件已把缓存推进到 seq=85；
        // 随后返回的全量快照最大只到 seq=82（旧快照），不能把 83..85 抹掉，也不能把窗口内 82 的旧 body 回退。
        val cached = (1L..85L).map { msg(it, if (it == 82L) "stale-local-82" else "cached-$it") }
        val incoming = (1L..82L).map { msg(it, if (it == 82L) "snapshot-82" else "snap-$it") }
        val r = SessionCacheMerger.merge(cached, incoming, isFull = true, totalMessages = 82, minSeq = 1, maxSeq = 82)
        assertFalse(r.needsFullReload)
        assertEquals(85, r.messages.size)
        assertEquals(85L, r.messages.last().getLong("seq"))
        assertEquals("snapshot-82", r.messages.first { it.getLong("seq") == 82L }.getString("body"))
        assertEquals("cached-85", r.messages.last().getString("body"))
    }

    @Test
    fun `默认缓存上限扩到2000且全量重排快照不保留旧幽灵seq`() {
        assertEquals(2000, SessionCacheMerger.DEFAULT_MAX_CACHE_ITEMS)
        // 历史重排后服务端 seq 变为 1..50，本地旧缓存残留了 51..120 的旧消息：cleanReplace 必须全部丢弃旧残留
        val existing = (1L..120L).map { msg(it, "old-$it") }
        val snap = (1L..50L).map { msg(it, "rewritten-$it") }
        val clean = SessionCacheMerger.merge(existing, snap, isFull = true, totalMessages = 50, minSeq = 1, maxSeq = 50, preserveNewerExisting = false)
        assertEquals(50, clean.messages.size)
        assertEquals("rewritten-50", clean.messages.last().getString("body"))
        assertFalse(clean.needsFullReload)
    }

    @Test
    fun `detailCacheFingerprint 时间修正也会改变指纹触发缓存落盘`() {
        val old = listOf(JSONObject().put("seq", 1).put("body", "同样正文").put("at", 1000L).put("meta", JSONObject().put("timeApprox", true)))
        val fixed = listOf(JSONObject().put("seq", 1).put("body", "同样正文").put("at", 2000L).put("meta", JSONObject().put("timeApprox", false)))
        assertNotEquals(SessionCacheMerger.detailCacheFingerprint(old), SessionCacheMerger.detailCacheFingerprint(fixed))
        assertEquals(SessionCacheMerger.detailCacheFingerprint(fixed), SessionCacheMerger.detailCacheFingerprint(fixed))
    }

    @Test
    fun `renderWindow 只取最近窗口且保留隐藏条数`() {
        val big = (1..200).toList()
        val (win, hidden) = SessionCacheMerger.renderWindow(big, 80)
        assertEquals(80, win.size)
        assertEquals(120, hidden)
        assertEquals(200, win.last())
        val (all, zeroHidden) = SessionCacheMerger.renderWindow(big.take(50), 80)
        assertEquals(50, all.size)
        assertEquals(0, zeroHidden)
    }

    @Test
    fun `shouldPrefetch 对新鲜缓存或在途与刚尝试过的会话跳过`() {
        val now = 1_000_000L
        assertTrue(SessionCacheMerger.shouldPrefetch(memorySavedAt = 0L, now = now, inFlightOrQueued = false, lastAttemptAt = 0L))
        assertFalse(SessionCacheMerger.shouldPrefetch(memorySavedAt = now - 10_000L, now = now, inFlightOrQueued = false, lastAttemptAt = 0L))
        assertFalse(SessionCacheMerger.shouldPrefetch(memorySavedAt = 0L, now = now, inFlightOrQueued = true, lastAttemptAt = 0L))
        assertFalse(SessionCacheMerger.shouldPrefetch(memorySavedAt = 0L, now = now, inFlightOrQueued = false, lastAttemptAt = now - 5_000L))
    }
}
