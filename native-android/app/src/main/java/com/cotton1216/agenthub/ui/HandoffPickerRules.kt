package com.cotton1216.agenthub.ui

/**
 * 交接目标两列选择弹窗的纯规则（不依赖 Android 框架，便于 JVM 单元测试）：
 * - 第一列智能体列表（含「全部」入口、数量与已选数）
 * - 第二列会话列表（按所选智能体过滤；新建项排前）
 * - 勾选规则：同一智能体分组自动替换旧项，跨智能体可多选，总数上限 5 个
 */
object HandoffPickerRules {
    const val MAX_TARGETS = 5
    const val ALL_TAB = "all"
    const val A2A_TAB = "a2a"

    data class TargetItem(
        val key: String,
        val kind: String,
        val ref: String,
        val label: String,
        val agentType: String,
        val subtitle: String = "",
    )

    data class AgentColumnItem(
        val tabKey: String,
        val label: String,
        val count: Int,
        val selectedCount: Int,
    )

    data class ToggleResult(
        val selected: List<TargetItem>,
        val changed: Boolean,
        val limitExceeded: Boolean = false,
    )

    fun typeOf(kind: String, ref: String, agentType: String): String {
        if (kind == "a2a") return A2A_TAB
        val t = agentType.trim()
        if (t.isNotEmpty()) return t
        return if (kind == "new" && ref.startsWith("new:")) ref.removePrefix("new:") else ""
    }

    fun typeOf(t: TargetItem): String = typeOf(t.kind, t.ref, t.agentType)

    fun groupKey(t: TargetItem): String {
        if (t.kind == "a2a") return "a2a:" + t.ref.trim().lowercase()
        val type = typeOf(t)
        return if (type.isNotEmpty()) "type:$type" else ""
    }

    fun labelForType(type: String): String = when (type.lowercase()) {
        ALL_TAB -> "全部智能体"
        "codex" -> "Codex"
        "doubao" -> "豆包"
        "workbuddy" -> "WorkBuddy"
        "ruyi", "dsh" -> "如意"
        A2A_TAB -> "外部 A2A"
        else -> type.ifEmpty { "其他" }
    }

    fun orderedTypeKeys(all: List<TargetItem>): List<String> {
        val keys = LinkedHashSet<String>()
        for (preferred in listOf("codex", "doubao", "ruyi", "workbuddy")) {
            if (all.any { typeOf(it) == preferred }) keys.add(preferred)
        }
        for (t in all) {
            val k = typeOf(t)
            if (k.isNotEmpty() && k != A2A_TAB) keys.add(k)
        }
        if (all.any { typeOf(it) == A2A_TAB }) keys.add(A2A_TAB)
        return keys.toList()
    }

    fun agentColumnItems(all: List<TargetItem>, selected: List<TargetItem>): List<AgentColumnItem> {
        val list = mutableListOf(
            AgentColumnItem(ALL_TAB, labelForType(ALL_TAB), all.size, selected.size)
        )
        for (k in orderedTypeKeys(all)) {
            list.add(
                AgentColumnItem(
                    tabKey = k,
                    label = labelForType(k),
                    count = all.count { typeOf(it) == k },
                    selectedCount = selected.count { typeOf(it) == k },
                )
            )
        }
        return list
    }

    /** 第二列会话列表：只返回指定 tabKey 下目标，新建项在前、已有会话在后并保持原顺序。 */
    fun sessionItemsFor(all: List<TargetItem>, tabKey: String, query: String = ""): List<TargetItem> {
        val q = query.trim().lowercase()
        return all.withIndex()
            .filter { (_, t) ->
                (tabKey == ALL_TAB || typeOf(t) == tabKey) &&
                    (q.isEmpty() || t.label.lowercase().contains(q) || t.subtitle.lowercase().contains(q) || labelForType(typeOf(t)).lowercase().contains(q))
            }
            .sortedWith(compareBy({ it.value.kind != "new" }, { it.index }))
            .map { it.value }
    }

    fun isSelected(current: List<TargetItem>, item: TargetItem): Boolean = current.any { it.key == item.key }

    fun toggle(current: List<TargetItem>, item: TargetItem, max: Int = MAX_TARGETS): ToggleResult {
        if (isSelected(current, item)) {
            return ToggleResult(current.filterNot { it.key == item.key }, changed = true)
        }
        val g = groupKey(item)
        val withoutSameGroup = if (g.isEmpty()) current.toList() else current.filterNot { groupKey(it) == g }
        if (withoutSameGroup.size >= max) {
            return ToggleResult(current.toList(), changed = false, limitExceeded = true)
        }
        return ToggleResult(withoutSameGroup + item, changed = true)
    }
}
