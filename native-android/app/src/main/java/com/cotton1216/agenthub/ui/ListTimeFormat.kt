package com.cotton1216.agenthub.ui

import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale

/** 会话列表行时间：日期与时分同时展示，避免只显示 HH:mm 看不出哪天、或只显示 MM-dd 看不出几点 */
fun formatListTimeValue(ts: Long, nowMs: Long = System.currentTimeMillis()): String {
    if (ts <= 0L) return ""
    val nowCal = Calendar.getInstance().apply { timeInMillis = nowMs }
    val cal = Calendar.getInstance().apply { timeInMillis = ts }
    val sameYear = nowCal.get(Calendar.YEAR) == cal.get(Calendar.YEAR)
    val pattern = if (sameYear) "MM-dd HH:mm" else "yyyy-MM-dd HH:mm"
    return SimpleDateFormat(pattern, Locale.CHINA).format(Date(ts))
}
