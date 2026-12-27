package com.cotton1216.agenthub

import com.cotton1216.agenthub.ui.SessionListWindowLogic
import org.junit.Assert.assertEquals
import org.junit.Test

class SessionListWindowLogicTest {
    @Test
    fun defaultWindowShows30AndKeepsRemainder() {
        val items = (1..85).toList()
        val shown = SessionListWindowLogic.window(items, 30)
        assertEquals(30, shown.size)
        assertEquals((1..30).toList(), shown)
        assertEquals(55, SessionListWindowLogic.remainingCount(items.size, shown.size))
    }

    @Test
    fun expandingAddsNext30AndSearchOrSortShowsAll() {
        val items = (1..85).toList()
        assertEquals(60, SessionListWindowLogic.window(items, 60).size)
        assertEquals(85, SessionListWindowLogic.window(items, 120).size)
        assertEquals(85, SessionListWindowLogic.window(items, 30, expandAll = true).size)
        assertEquals(0, SessionListWindowLogic.remainingCount(20, 20))
    }
}
