package com.cotton1216.agenthub.ui

/** 会话手动排序纯逻辑：按保存的有序 ID 列表稳定排列，未纳入的会话保持原顺序排在后面 */
object SessionOrderLogic {
    fun scopeKey(filterType: String, unreadOnly: Boolean): String {
        val base = filterType.trim().ifBlank { "all" }
        return base + if (unreadOnly) ":unread" else ""
    }

    fun <T> applyOrder(items: List<T>, manualIds: List<String>, idOf: (T) -> String): List<T> {
        if (manualIds.isEmpty() || items.isEmpty()) return items
        val rank = HashMap<String, Int>(manualIds.size)
        for ((idx, id) in manualIds.withIndex()) if (id !in rank) rank[id] = idx
        val manualPart = ArrayList<T>()
        val rest = ArrayList<T>()
        for (item in items) {
            if (rank.containsKey(idOf(item))) manualPart.add(item) else rest.add(item)
        }
        manualPart.sortBy { rank[idOf(it)] ?: Int.MAX_VALUE }
        return manualPart + rest
    }

    fun <T> move(list: MutableList<T>, from: Int, to: Int): Boolean {
        if (from !in list.indices || to !in list.indices || from == to) return false
        val item = list.removeAt(from)
        list.add(to, item)
        return true
    }
}
