package com.cotton1216.agenthub.ui

/** 会话列表首屏窗口：默认只显示最近 N 条（30），其余保留在本地缓存中，按需展开。 */
object SessionListWindowLogic {
    const val DEFAULT_PAGE_SIZE = 30

    fun <T> window(full: List<T>, displayLimit: Int, expandAll: Boolean = false): List<T> =
        if (expandAll || displayLimit >= full.size) full else full.take(displayLimit.coerceAtLeast(0))

    fun remainingCount(fullSize: Int, visibleSize: Int): Int = (fullSize - visibleSize).coerceAtLeast(0)
}
