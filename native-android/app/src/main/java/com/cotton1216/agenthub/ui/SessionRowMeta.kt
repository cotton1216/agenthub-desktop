package com.cotton1216.agenthub.ui

/** 首页会话行标题拆分：把后端分支后缀「 · 手机分支」从主标题拆到第二行胶囊展示 */
object SessionRowMeta {

    data class TitleParts(val title: String, val branchTag: String?)

    fun splitBranchSuffix(raw: String): TitleParts {
        val trimmed = raw.trim()
        val m = Regex("""\s*·\s*([^\s·]{1,8}分支)\s*$""").find(trimmed) ?: return TitleParts(trimmed, null)
        val head = trimmed.substring(0, m.range.first).trimEnd()
        if (head.isEmpty()) return TitleParts(trimmed, null)
        return TitleParts(head, m.groupValues[1])
    }
}
