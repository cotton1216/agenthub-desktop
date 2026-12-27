package com.cotton1216.agenthub.ui

/**
 * 会话工作空间（cwd）展示格式化纯逻辑：
 * 列表展示叶子目录短名，详情展示末两段路径，点击弹窗查看/复制完整绝对路径。
 * 兼容 macOS/Linux 正斜杠与 Windows 反斜杠路径；空值、字符串 "null" 或磁盘根目录不展示。
 */
object WorkspaceLabel {
    private val DRIVE_ROOT = Regex("^[A-Za-z]:\$")

    fun normalize(cwd: String?): String {
        val raw = cwd?.trim().orEmpty()
        if (raw.isEmpty() || raw == "null") return ""
        return raw
    }

    fun isShowable(cwd: String?): Boolean {
        val full = normalize(cwd)
        if (full.isEmpty()) return false
        val stripped = full.trimEnd('/', '\\')
        if (stripped.isEmpty()) return false // "/" 根目录
        if (DRIVE_ROOT.matches(stripped)) return false // "C:\\" 盘符根目录
        return true
    }

    /** 叶子目录名，如 /Users/binny/workspace-sdd/agenthub-desktop -> agenthub-desktop */
    fun shortName(cwd: String?): String {
        if (!isShowable(cwd)) return ""
        val parts = normalize(cwd).split('/', '\\').filter { it.isNotBlank() }
        return parts.lastOrNull().orEmpty()
    }

    /** 末 maxSegments 段相对路径，如 workspace-sdd/agenthub-desktop，长路径保留更具辨识度的尾部 */
    fun tailPath(cwd: String?, maxSegments: Int = 2): String {
        if (!isShowable(cwd)) return ""
        val n = if (maxSegments <= 0) 2 else maxSegments
        val parts = normalize(cwd).split('/', '\\').filter { it.isNotBlank() }
        return parts.takeLast(n).joinToString("/")
    }
}
