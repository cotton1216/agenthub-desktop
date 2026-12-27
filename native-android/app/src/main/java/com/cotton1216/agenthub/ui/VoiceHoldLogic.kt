package com.cotton1216.agenthub.ui

/** 按住说话手势纯逻辑（便于 JVM 单元测试，不依赖 Android View 类） */
object VoiceHoldLogic {

    enum class HoldAction { SEND, CANCEL, EDIT }

    data class Bounds(val left: Float, val top: Float, val right: Float, val bottom: Float) {
        fun contains(x: Float, y: Float): Boolean = x >= left && x <= right && y >= top && y <= bottom
    }

    /** 命中左下「取消」返回 CANCEL，命中右下「编辑」返回 EDIT，其余位置（含中央气泡）默认松手发送 */
    fun actionAt(x: Float, y: Float, cancel: Bounds, edit: Bounds): HoldAction = when {
        cancel.contains(x, y) -> HoldAction.CANCEL
        edit.contains(x, y) -> HoldAction.EDIT
        else -> HoldAction.SEND
    }

    fun mergeVoiceText(committed: String, partial: String): String {
        val a = committed.trimEnd()
        val b = partial.trim()
        if (b.isEmpty()) return a
        return if (a.isEmpty()) b else "$a $b"
    }
}
