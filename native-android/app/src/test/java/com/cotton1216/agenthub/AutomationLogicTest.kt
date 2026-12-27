package com.cotton1216.agenthub

import com.cotton1216.agenthub.ui.*
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class AutomationLogicTest {
    @Test
    fun scheduleSummaryAndJsonRoundTrip() {
        val s = AutomationSchedule(freq = "WEEKLY", hour = 9, minute = 5, weekdays = listOf("WE", "MO", "FR"))
        assertEquals("每周一、三、五 09:05", s.summaryText())
        val back = AutomationSchedule.fromJson(s.toJson())
        assertEquals(s.freq, back.freq)
        assertEquals(s.weekdays, back.weekdays)
        assertEquals(5, back.minute)
        assertEquals("每 5 分钟", AutomationSchedule(freq = "MINUTELY", interval = 5).summaryText())
        assertEquals("每天 23:30", AutomationSchedule(freq = "DAILY", hour = 23, minute = 30).summaryText())
    }

    @Test
    fun parsesBackendDtosWithNullFields() {
        val codex = CodexAutomationUiItem.fromJson(JSONObject()
            .put("id", "a1").put("name", "ADP").put("status", "ACTIVE")
            .put("scheduleText", "每 5 分钟").put("sessionId", JSONObject.NULL)
            .put("nextRunAt", JSONObject.NULL).put("prompt", "hello"))
        assertTrue(codex.enabled)
        assertNull(codex.sessionId)
        assertEquals(0L, codex.nextRunAt)

        val hub = HubAutomationUiItem.fromJson(JSONObject()
            .put("id", "h1").put("title", "早报").put("body", "发早报")
            .put("enabled", false).put("sessionId", "doubao:1").put("agentType", "doubao")
            .put("lastRunAt", 1720000000000L).put("lastStatus", "sent")
            .put("schedule", JSONObject().put("freq", "DAILY").put("hour", 8).put("minute", 30)))
        assertFalse(hub.enabled)
        assertEquals("每天 08:30", hub.schedule.summaryText())
        assertEquals("sent", hub.lastStatus)

        val ts = 1720000000000L
        val s = formatAutomationTime(ts, ts + 3600_000L)
        assertTrue(s.startsWith("今天 ") || s.startsWith("MM") || s.contains(":"))
        assertEquals("", formatAutomationTime(0L))
    }
}
