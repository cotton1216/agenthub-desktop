package com.cotton1216.agenthub.ui

/** 会话列表顶部筛选 tab 顺序与左右滑动映射（纯 Kotlin，便于 JVM 单测） */
object TabSwipeLogic {
    val KEYS = listOf("", "codex", "doubao", "workbuddy", "ruyi", "__unread__")
    val LABELS = listOf("全部", "Codex", "豆包", "WorkBuddy", "如意", "只看未读")
    private val UNREAD_INDEX: Int get() = KEYS.lastIndex

    fun selectedIndex(filterType: String, unreadOnly: Boolean): Int {
        if (unreadOnly) return UNREAD_INDEX
        val idx = KEYS.indexOf(filterType)
        return if (idx >= 0 && idx != UNREAD_INDEX) idx else 0
    }

    fun stateForIndex(index: Int): Pair<String, Boolean> {
        val safe = index.coerceIn(0, KEYS.lastIndex)
        return if (safe == UNREAD_INDEX) "" to true else KEYS[safe] to false
    }

    /** 手指向左滑 dx<0 切下一个 tab，向右滑 dx>0 切上一个 tab；首尾不循环 */
    fun targetIndex(current: Int, dxPx: Float, minSwipePx: Float): Int {
        val safe = current.coerceIn(0, KEYS.lastIndex)
        if (kotlin.math.abs(dxPx) < minSwipePx) return safe
        val next = if (dxPx < 0) safe + 1 else safe - 1
        return next.coerceIn(0, KEYS.lastIndex)
    }
}
