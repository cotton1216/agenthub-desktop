package com.cotton1216.agenthub.ui

import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale

data class AutomationSchedule(
    val freq: String = "MINUTELY",
    val interval: Int = 1,
    val hour: Int = 9,
    val minute: Int = 0,
    val weekdays: List<String> = listOf("MO"),
) {
    fun toJson(): JSONObject = JSONObject()
        .put("freq", freq)
        .put("interval", interval)
        .put("hour", hour)
        .put("minute", minute)
        .put("weekdays", JSONArray(weekdays))

    fun summaryText(): String {
        val hm = String.format(Locale.CHINA, "%02d:%02d", hour, minute)
        return when (freq) {
            "MINUTELY" -> if (interval <= 1) "每分钟" else "每 ${interval} 分钟"
            "HOURLY" -> if (interval <= 1) "每小时（第 ${minute} 分）" else "每 ${interval} 小时（第 ${minute} 分）"
            "DAILY" -> (if (interval <= 1) "每天" else "每 ${interval} 天") + " $hm"
            "WEEKLY" -> {
                if (weekdays.size >= 7) "每天 $hm"
                else {
                    val names = WEEK_ORDER.filter { it in weekdays }.joinToString("、") { weekdayShort(it) }
                    "每周$names $hm"
                }
            }
            else -> "自定义周期"
        }
    }

    companion object {
        val WEEK_ORDER = listOf("MO", "TU", "WE", "TH", "FR", "SA", "SU")

        fun weekdayShort(code: String): String = when (code.uppercase()) {
            "MO" -> "一"; "TU" -> "二"; "WE" -> "三"; "TH" -> "四"
            "FR" -> "五"; "SA" -> "六"; "SU" -> "日"; else -> code
        }

        fun fromJson(o: JSONObject?): AutomationSchedule {
            if (o == null) return AutomationSchedule()
            val freq = when (o.optString("freq", "MINUTELY").uppercase()) {
                "MINUTELY", "HOURLY", "DAILY", "WEEKLY" -> o.optString("freq").uppercase()
                else -> "MINUTELY"
            }
            val interval = o.optInt("interval", if (freq == "MINUTELY") 5 else 1).coerceAtLeast(1)
            val hour = o.optInt("hour", 9).coerceIn(0, 23)
            val minute = o.optInt("minute", 0).coerceIn(0, 59)
            val daysArr = o.optJSONArray("weekdays")
            val days = if (daysArr != null) {
                (0 until daysArr.length()).map { daysArr.optString(it, "").uppercase() }.filter { it in WEEK_ORDER }.distinct()
            } else emptyList()
            return AutomationSchedule(
                freq = freq,
                interval = interval,
                hour = hour,
                minute = minute,
                weekdays = days.ifEmpty { listOf("MO") },
            )
        }
    }
}

data class CodexAutomationUiItem(
    val id: String,
    val name: String,
    val prompt: String,
    val kind: String,
    val enabled: Boolean,
    val scheduleText: String,
    val targetThreadId: String,
    val sessionId: String?,
    val sessionTitle: String,
    val nextRunAt: Long,
) {
    companion object {
        fun fromJson(o: JSONObject) = CodexAutomationUiItem(
            id = o.optString("id", ""),
            name = o.optString("name", "").ifEmpty { "未命名 Codex 任务" },
            prompt = o.optString("prompt", ""),
            kind = o.optString("kind", "heartbeat"),
            enabled = o.optBoolean("enabled", o.optString("status") == "ACTIVE"),
            scheduleText = o.optString("scheduleText", "自定义周期"),
            targetThreadId = o.optString("targetThreadId", ""),
            sessionId = if (o.isNull("sessionId")) null else o.optString("sessionId", "").ifEmpty { null },
            sessionTitle = o.optString("sessionTitle", ""),
            nextRunAt = if (o.isNull("nextRunAt")) 0L else o.optLong("nextRunAt", 0L),
        )
    }
}

data class HubAutomationUiItem(
    val id: String,
    val title: String,
    val body: String,
    val sessionId: String,
    val sessionTitle: String,
    val agentType: String,
    val enabled: Boolean,
    val schedule: AutomationSchedule,
    val scheduleText: String,
    val lastRunAt: Long,
    val nextRunAt: Long,
    val lastStatus: String,
    val lastMessage: String,
    val targetExists: Boolean,
) {
    companion object {
        fun fromJson(o: JSONObject) = HubAutomationUiItem(
            id = o.optString("id", ""),
            title = o.optString("title", "未命名任务"),
            body = o.optString("body", ""),
            sessionId = o.optString("sessionId", ""),
            sessionTitle = o.optString("sessionTitle", ""),
            agentType = o.optString("agentType", ""),
            enabled = o.optBoolean("enabled", false),
            schedule = AutomationSchedule.fromJson(o.optJSONObject("schedule")),
            scheduleText = o.optString("scheduleText", "自定义周期"),
            lastRunAt = if (o.isNull("lastRunAt")) 0L else o.optLong("lastRunAt", 0L),
            nextRunAt = if (o.isNull("nextRunAt")) 0L else o.optLong("nextRunAt", 0L),
            lastStatus = o.optString("lastStatus", ""),
            lastMessage = o.optString("lastMessage", ""),
            targetExists = o.optBoolean("targetExists", true),
        )
    }
}

data class TargetSessionOption(val id: String, val title: String, val agentType: String) {
    companion object {
        fun fromJsonArray(arr: JSONArray?): List<TargetSessionOption> {
            if (arr == null) return emptyList()
            return (0 until arr.length()).map { i ->
                val o = arr.optJSONObject(i) ?: JSONObject()
                TargetSessionOption(o.optString("id", ""), o.optString("title", "未命名会话"), o.optString("agentType", "codex"))
            }.filter { it.id.isNotEmpty() }
        }
    }
}

fun formatAutomationTime(ts: Long, nowMs: Long = System.currentTimeMillis()): String {
    if (ts <= 0L) return ""
    val target = Calendar.getInstance().apply { timeInMillis = ts }
    val now = Calendar.getInstance().apply { timeInMillis = nowMs }
    val tomorrow = Calendar.getInstance().apply { timeInMillis = nowMs; add(Calendar.DAY_OF_YEAR, 1) }
    val sameDay = { c: Calendar -> c.get(Calendar.YEAR) == target.get(Calendar.YEAR) && c.get(Calendar.DAY_OF_YEAR) == target.get(Calendar.DAY_OF_YEAR) }
    val hm = SimpleDateFormat("HH:mm", Locale.CHINA).format(Date(ts))
    return when {
        sameDay(now) -> "今天 $hm"
        sameDay(tomorrow) -> "明天 $hm"
        else -> SimpleDateFormat("MM-dd HH:mm", Locale.CHINA).format(Date(ts))
    }
}
