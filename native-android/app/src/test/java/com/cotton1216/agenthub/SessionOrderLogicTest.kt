package com.cotton1216.agenthub

import com.cotton1216.agenthub.ui.SessionOrderLogic
import org.junit.Assert.*
import org.junit.Test

class SessionOrderLogicTest {
    @Test
    fun scopeKeysAreValid() {
        assertEquals("all", SessionOrderLogic.scopeKey("", false))
        assertEquals("all:unread", SessionOrderLogic.scopeKey("", true))
        assertEquals("codex", SessionOrderLogic.scopeKey("codex", false))
        assertEquals("ruyi:unread", SessionOrderLogic.scopeKey("ruyi", true))
        for (s in listOf("all", "all:unread", "codex", "ruyi:unread")) {
            assertTrue(s.matches(Regex("^[a-zA-Z0-9:_-]{1,40}$")))
        }
    }

    @Test
    fun manualItemsKeepExactOrderAndOthersKeepOriginalRelativeOrder() {
        val input = listOf("A", "B", "C", "D", "E", "F")
        val out = SessionOrderLogic.applyOrder(input, listOf("E", "B")) { it }
        assertEquals(listOf("E", "B", "A", "C", "D", "F"), out)
    }

    @Test
    fun ignoresUnknownIdsAndEmptyManualIsNoop() {
        val input = listOf("A", "B", "C")
        assertEquals(input, SessionOrderLogic.applyOrder(input, emptyList()) { it })
        assertEquals(listOf("C", "A", "B"), SessionOrderLogic.applyOrder(input, listOf("gone-id", "C", "A")) { it })
    }

    @Test
    fun moveReordersMutableList() {
        val m = mutableListOf("A", "B", "C", "D")
        assertTrue(SessionOrderLogic.move(m, 3, 0))
        assertEquals(listOf("D", "A", "B", "C"), m)
        assertTrue(SessionOrderLogic.move(m, 0, 2))
        assertEquals(listOf("A", "B", "D", "C"), m)
        assertFalse(SessionOrderLogic.move(m, -1, 2))
        assertFalse(SessionOrderLogic.move(m, 1, 99))
    }
}
