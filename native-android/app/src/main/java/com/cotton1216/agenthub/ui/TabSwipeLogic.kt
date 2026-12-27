package com.cotton1216.agenthub.ui

import kotlin.math.abs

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
        if (abs(dxPx) < minSwipePx) return safe
        val next = if (dxPx < 0) safe + 1 else safe - 1
        return next.coerceIn(0, KEYS.lastIndex)
    }

    /** 中间区域 1:1 跟手避免松手回跳感；首尾越界 0.25 橡皮筋阻尼（纯 Kotlin，便于单测） */
    fun rubberBandDx(dxPx: Float, widthPx: Int, atStart: Boolean, atEnd: Boolean): Float {
        val w = widthPx.coerceAtLeast(1)
        val limited = dxPx.coerceIn(-w * 1.2f, w * 1.2f)
        val outOfBounds = (limited > 0f && atStart) || (limited < 0f && atEnd)
        return if (outOfBounds) limited * 0.25f else limited
    }

    /**
     * 松手结算目标 tab：位移达到页宽 15%（且不小于 64px）或方向一致的横向甩动（≥1200px/s 且位移同向）即切页。
     * 首尾越界不切页，回弹到当前页。
     */
    fun targetIndexForDrag(current: Int, count: Int, dxPx: Float, velocityX: Float, widthPx: Int): Int {
        if (count <= 1) return 0
        val safe = current.coerceIn(0, count - 1)
        val w = widthPx.coerceAtLeast(1).toFloat()
        val threshold = (w * 0.15f).coerceAtLeast(64f)
        val flingForward = velocityX <= -1200f && dxPx < -8f
        val flingBackward = velocityX >= 1200f && dxPx > 8f
        val next = when {
            dxPx <= -threshold || flingForward -> safe + 1
            dxPx >= threshold || flingBackward -> safe - 1
            else -> safe
        }
        return next.coerceIn(0, count - 1)
    }

    /** 拖动时下划线指示器进度：0=停在当前 tab，1=完全到达相邻 tab（夹紧在合法索引区间） */
    fun indicatorProgress(current: Int, count: Int, dxPx: Float, widthPx: Int): Float {
        if (count <= 1) return 0f
        val safe = current.coerceIn(0, count - 1)
        val w = widthPx.coerceAtLeast(1).toFloat()
        val step = (-dxPx / (w * 0.72f)).coerceIn(-1f, 1f)
        return (safe + step).coerceIn(0f, (count - 1).toFloat())
    }

    /** 解析持久化的顶部 Tab 顺序（逻辑索引序列），非法/缺失项自动按默认顺序补齐 */
    fun sanitizeTabOrder(raw: String?): List<Int> {
        val n = KEYS.size
        val parsed = raw?.split(',')?.mapNotNull { it.trim().toIntOrNull() }.orEmpty()
        val out = mutableListOf<Int>()
        for (i in parsed) if (i in 0 until n && !out.contains(i)) out.add(i)
        for (i in 0 until n) if (!out.contains(i)) out.add(i)
        return out
    }

    fun moveInOrder(order: MutableList<Int>, from: Int, to: Int): Boolean {
        if (from !in order.indices || to !in order.indices || from == to) return false
        val item = order.removeAt(from)
        order.add(to, item)
        return true
    }
}
