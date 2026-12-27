package com.cotton1216.agenthub

import com.cotton1216.agenthub.model.SessionItem
import com.cotton1216.agenthub.ui.SessionListAndChatLogic
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SessionListAndChatLogicTest {

    private fun item(id: String, type: String, unread: Int = 0) = SessionItem(
        id = id, agentType = type, title = id, cwd = "", updatedAt = 0L,
        messageCount = 1, pinned = false, unread = unread, snippet = "", preview = "",
    )

    @Test
    fun filterByTypeDropsForeignAgentSessions() {
        val mixed = listOf(item("c1", "codex"), item("r1", "ruyi"), item("r2", "ruyi"), item("d1", "doubao"))
        assertEquals(listOf("r1", "r2"), SessionListAndChatLogic.filterByType(mixed, "ruyi").map { it.id })
        assertEquals(4, SessionListAndChatLogic.filterByType(mixed, "").size)
    }

    @Test
    fun unreadMessagesUsesPerTypeSummaryInsteadOfGlobal() {
        val summary = JSONObject(
            """{"unreadMessages":4078,"byType":{"ruyi":{"messages":7,"sessions":3},"codex":{"messages":4000}}}"""
        )
        val ruyiList = listOf(item("r1", "ruyi", unread = 5))
        assertEquals(7, SessionListAndChatLogic.unreadMessagesFor(summary, "ruyi", ruyiList))
        assertEquals(4078, SessionListAndChatLogic.unreadMessagesFor(summary, "", ruyiList))
        // 后端缺 byType 时回退当前可见列表未读合计
        assertEquals(5, SessionListAndChatLogic.unreadMessagesFor(JSONObject("""{"unreadMessages":99}"""), "ruyi", ruyiList))
    }

    @Test
    fun computeDetailRunningPrefersAuthoritativeServerBusy() {
        val now = 1_800_000_000_000L
        val staleRunningCardAt = listOf(now - 90 * 60_000L)
        // 服务端明确不忙：即便本地缓存里有 1.5 小时前的 running 进度卡，也不应再判为正在执行
        assertFalse(SessionListAndChatLogic.computeDetailRunning(false, staleRunningCardAt, false, now))
        // 服务端忙碌：即使没有进度卡也判为执行中
        assertTrue(SessionListAndChatLogic.computeDetailRunning(true, emptyList(), false, now))
        // 老后端无 busy 字段：近期 running 卡仍视为执行中，超期僵尸卡忽略
        assertTrue(SessionListAndChatLogic.computeDetailRunning(null, listOf(now - 10_000L), false, now))
        assertFalse(SessionListAndChatLogic.computeDetailRunning(null, staleRunningCardAt, false, now))
        // 本地正在发送（含上传/首包请求）保持执行中
        assertTrue(SessionListAndChatLogic.computeDetailRunning(false, emptyList(), true, now))
    }

    @Test
    fun sendButtonEnabledUnlessUploading() {
        assertTrue(SessionListAndChatLogic.canSendNow(false))
        assertFalse(SessionListAndChatLogic.canSendNow(true))
    }
}
