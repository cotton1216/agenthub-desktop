package com.cotton1216.agenthub

import com.cotton1216.agenthub.ui.formatListTimeValue
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Locale
import org.junit.Assert.*
import org.junit.Test

class ListTimeFormatTest {
    private fun ts(y: Int, m: Int, d: Int, h: Int, min: Int): Long =
        Calendar.getInstance().apply { set(y, m - 1, d, h, min, 0); set(Calendar.MILLISECOND, 0) }.timeInMillis

    @Test
    fun alwaysShowsDateAndTimeTogether() {
        val now = ts(2026, 12, 27, 22, 30)
        assertEquals("12-27 22:26", formatListTimeValue(ts(2026, 12, 27, 22, 26), now))
        assertEquals("12-26 13:27", formatListTimeValue(ts(2026, 12, 26, 13, 27), now))
        assertEquals("11-09 14:06", formatListTimeValue(ts(2026, 11, 9, 14, 6), now))
        assertEquals("2025-12-31 23:59", formatListTimeValue(ts(2025, 12, 31, 23, 59), now))
        assertEquals("", formatListTimeValue(0L, now))
    }
}
