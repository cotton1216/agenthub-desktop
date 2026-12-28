package com.cotton1216.agenthub

import com.cotton1216.agenthub.ui.HandoffPickerRules
import com.cotton1216.agenthub.ui.HandoffPickerRules.TargetItem
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HandoffPickerRulesTest {
    private fun item(kind: String, ref: String, label: String, type: String = "") =
        TargetItem("$kind|$ref", kind, ref, label, type)

    @Test
    fun `agent column orders known agents first and counts selections`() {
        val all = listOf(
            item("session", "d1", "豆包会话", "doubao"),
            item("new", "new:codex", "新建 Codex 会话"),
            item("session", "c1", "Codex会话", "codex"),
            item("a2a", "https://a/card", "外部助手"),
        )
        val cols = HandoffPickerRules.agentColumnItems(all, listOf(all[0], all[3]))
        assertEquals(listOf("all", "codex", "doubao", "a2a"), cols.map { it.tabKey })
        assertEquals("全部智能体", cols[0].label)
        assertEquals(4, cols[0].count)
        assertEquals(2, cols[0].selectedCount)
        assertEquals(1, cols[2].selectedCount)
        assertEquals(1, cols[3].selectedCount)
        assertEquals("外部 A2A", cols[3].label)
    }

    @Test
    fun `session column filters by selected agent and puts new options first`() {
        val all = listOf(
            item("session", "c1", "Codex旧会话", "codex"),
            item("session", "d1", "豆包会话", "doubao"),
            item("new", "new:codex", "新建 Codex 会话"),
        )
        val codexOnly = HandoffPickerRules.sessionItemsFor(all, "codex")
        assertEquals(listOf("new:codex", "c1"), codexOnly.map { it.ref })
        assertEquals(3, HandoffPickerRules.sessionItemsFor(all, "all").size)
        assertTrue(HandoffPickerRules.sessionItemsFor(all, "ruyi").isEmpty())
    }

    @Test
    fun `toggle replaces same agent group and allows cross agent multi select up to 5`() {
        val c1 = item("session", "c1", "Codex1", "codex")
        val cNew = item("new", "new:codex", "新建 Codex")
        val d1 = item("session", "d1", "豆包1", "doubao")
        val r1 = HandoffPickerRules.toggle(emptyList(), c1)
        assertTrue(r1.changed)
        val r2 = HandoffPickerRules.toggle(r1.selected, cNew)
        assertEquals(listOf(cNew), r2.selected)
        val r3 = HandoffPickerRules.toggle(r2.selected, d1)
        assertEquals(2, r3.selected.size)
        val r4 = HandoffPickerRules.toggle(r3.selected, cNew)
        assertFalse(r4.selected.any { it.ref == "new:codex" })
        assertEquals(listOf(d1), r4.selected)
        // 已选满 5 个不同分组时，新增第 6 个分组被拒绝，但同组替换不受限
        val five = (1..5).map { item("session", "s$it", "会话$it", "t$it") }
        val sixth = item("session", "s6", "会话6", "t6")
        assertTrue(HandoffPickerRules.toggle(five, sixth).limitExceeded)
        val replaceSame = five[0].copy(ref = "s0-new", key = "session|s0-new")
        val okReplace = HandoffPickerRules.toggle(five, replaceSame)
        assertTrue(okReplace.changed && !okReplace.limitExceeded)
        assertEquals(5, okReplace.selected.size)
    }
}
