package com.cotton1216.agenthub

import com.cotton1216.agenthub.render.StreamRevealLogic
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class StreamRevealLogicTest {
    @Test
    fun checkpointsAreFilteredSortedAndEndAtFullHeight() {
        val pts = StreamRevealLogic.sortedCheckpoints(listOf(30, 0, -5, 18, 30, 120, 999), 120)
        assertEquals(listOf(18, 30, 120), pts)
        assertTrue(StreamRevealLogic.sortedCheckpoints(emptyList(), 0).isEmpty())
    }

    @Test
    fun startIndexResumesWithoutHidingAlreadyRevealedLines() {
        val pts = listOf(20, 44, 68, 92, 120)
        assertEquals(0, StreamRevealLogic.startIndex(pts, null))
        assertEquals(1, StreamRevealLogic.startIndex(pts, 50)) // 50 在 44 行下方、68 行上方 -> 停在 44，不回退到 20
        assertEquals(0, StreamRevealLogic.startIndex(pts, 5)) // 还没到第一条下沿时从 0 起播
        assertEquals(4, StreamRevealLogic.startIndex(pts, 999))
    }

    @Test
    fun clipHeightIsMonotonicAndOnlyReturnsLineBoundaries() {
        val pts = listOf(20, 44, 68, 120)
        var prev = 0
        for (i in 0..100) {
            val h = StreamRevealLogic.clipHeightForProgress(pts, 1, i / 100f)
            assertTrue("高度必须单调不减: $h >= $prev", h >= prev)
            assertTrue("只能取整行边界: $h", h in pts)
            prev = h
        }
        assertEquals(pts.last(), StreamRevealLogic.clipHeightForProgress(pts, 1, 1f))
        assertEquals(pts[1], StreamRevealLogic.clipHeightForProgress(pts, 1, 0f))
    }

    @Test
    fun durationIsBoundedAndScalesWithLines() {
        assertEquals(240L, StreamRevealLogic.durationMsForRemainingLines(1))
        assertEquals(600L, StreamRevealLogic.durationMsForRemainingLines(10))
        assertEquals(1500L, StreamRevealLogic.durationMsForRemainingLines(200))
    }
}
