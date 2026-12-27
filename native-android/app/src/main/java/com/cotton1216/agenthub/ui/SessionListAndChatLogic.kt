package com.cotton1216.agenthub.ui

import com.cotton1216.agenthub.model.SessionItem
import org.json.JSONObject

/** 纯逻辑：列表类型兜底过滤 / 分类型未读统计 / 详情执行中状态判定，便于 JVM 单元测试 */
object SessionListAndChatLogic {
    /** 无权威 busy 字段时，本地 progress running 卡片的保守有效时长（超过视为历史僵尸卡片） */
    const val RUNNING_PROGRESS_TTL_MS: Long = 3 * 60 * 1000L

    /** 支持会话级模型与推理强度切换的智能体（Codex app-server 与如意 ACP） */
    fun supportsModelSwitch(agentType: String): Boolean = agentType == "codex" || agentType == "ruyi"

    fun filterByType(items: List<SessionItem>, filterType: String): List<SessionItem> =
        if (filterType.isEmpty()) items else items.filter { it.agentType == filterType }

    fun unreadMessagesFor(unreadSummary: JSONObject?, filterType: String, visibleItems: List<SessionItem>): Int {
        if (filterType.isEmpty()) {
            return unreadSummary?.optInt("unreadMessages", visibleItems.sumOf { it.unread })
                ?: visibleItems.sumOf { it.unread }
        }
        val typed = unreadSummary?.optJSONObject("byType")?.optJSONObject(filterType)
        if (typed != null && typed.has("messages")) return typed.optInt("messages", 0)
        return visibleItems.sumOf { it.unread }
    }

    fun computeDetailRunning(
        serverBusy: Boolean?,
        runningProgressAts: List<Long>,
        sending: Boolean,
        nowMs: Long,
        ttlMs: Long = RUNNING_PROGRESS_TTL_MS,
    ): Boolean {
        if (serverBusy != null) return serverBusy || sending
        if (sending) return true
        return runningProgressAts.any { at -> at > 0L && nowMs - at <= ttlMs }
    }

    fun canSendNow(uploading: Boolean): Boolean = !uploading
}
