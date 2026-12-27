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
/** 首尾边界橡皮筋阻尼：中间区域 0.88 跟手，越界后按 0.22 阻尼衰减（纯 Kotlin，便于单测） */
    fun rubberBandDx(dxPx: Float, widthPx: Int, atStart: Boolean, atEnd: Boolean): Float {
        val w = widthPx.coerceAtLeast(1)
        val limited = dxPx.coerceIn(-w * 1.2f, w * 1.2f)
        val outOfBounds = (limited > 0f && atStart) || (limited < 0f && atEnd)
        return if (outOfBounds) limited * 0.22f else limited * 0.88f
    }

    /**
     * 松手结算目标 tab：位移达到页宽 16%（且不小于 64px 等效）或横向甩动速度 ≥ 1100px/s 即切页。
     * 首尾越界不切页，回弹到当前页。
     */
    fun targetIndexForDrag(current: Int, count: Int, dxPx: Float, velocityX: Float, widthPx: Int): Int {
        if (count <= 1) return current.coerceIn(0, (count - 1).coerceAtLeast(0))
        val safe = current.coerceIn(0, count - 1)
        val w = widthPx.coerceAtLeast(1).toFloat()
        val threshold = (w * 0.16f).coerceAtLeast(56f)
        val forward = dxPx <= -threshold || velocityX <= -1100f
        val backward = dxPx >= threshold || velocityX >= 1100f
        val next = when {
            forward && dxPx < -threshold * 0.35f || (velocityX <= -1100f && dxPx < 0f) -> safe + 1
            backward && dxPx > threshold * 0.35f || (velocityX >= 1100f && dxPx > 0f) -> safe - 1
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
}
