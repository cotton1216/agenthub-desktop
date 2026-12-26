package com.cotton1216.agenthub.render

data class AutomationInfo(
    val isInstruction: Boolean,   // true=自动规划指令，false=自动规划执行结果
    val decision: String,         // DONT_NOTIFY / NOTIFY / ''
    val body: String              // 展示正文（instructions 或 heartbeat message，混合消息含前文）
)

object AutomationParser {
    private val codeFenceRegex = Regex("```[\\s\\S]*?```")
    private val instructionBlock = Regex("(?m)^<external_automation_run>\\s*\\n?([\\s\\S]*?)^</external_automation_run>[ \\t]*$")
    private val heartbeatTag = Regex("(?m)^<heartbeat>\\s*\\n?([\\s\\S]*?)^</heartbeat>[ \\t]*$")
    private val decisionTag = Regex("<decision>\\s*([\\s\\S]*?)\\s*</decision>")
    private val messageTag = Regex("<message>([\\s\\S]*?)</message>")
    private val instructionsTag = Regex("<instructions>([\\s\\S]*?)</instructions>")

    /** 从一段纯文本中解析自动化规划 XML；非自动化消息返回 null。解析规则与桌面 automation-format.mjs 对齐。 */
    fun parse(raw: String): AutomationInfo? {
        val text = raw.trim()
        if (!text.contains("<heartbeat>") && !text.contains("<external_automation_run>")) return null

        // 若整段都在代码围栏内则不当作 XML 卡片
        val strippedFences = codeFenceRegex.replace(text, "")
        val inCodeOnly = strippedFences.isBlank() && text.contains("```")
        if (inCodeOnly) return null

        val outer = instructionBlock.find(strippedFences)
        if (outer != null && text.startsWith("<external_automation_run>")) {
            val inner = outer.groupValues[1]
            val hbInner = heartbeatTag.find(inner)?.groupValues?.get(1) ?: inner
            val instructions = instructionsTag.find(hbInner)?.groupValues?.get(1)?.trim()
                ?: messageTag.find(hbInner)?.groupValues?.get(1)?.trim()
                ?: hbInner.trim()
            if (instructions.isEmpty()) return null
            return AutomationInfo(isInstruction = true, decision = "", body = instructions)
        }

        val hb = heartbeatTag.find(strippedFences) ?: return null
        val inner = hb.groupValues[1]
        val decision = decisionTag.find(inner)?.groupValues?.get(1)?.trim().orEmpty()
        val msg = messageTag.find(inner)?.groupValues?.get(1)?.trim().orEmpty()
        if (decision.isEmpty() || msg.isEmpty()) return null

        val body = if (strippedFences.trim() == hb.value.trim()) {
            msg
        } else {
            // 正文 Markdown + 末尾 heartbeat：正文保留在前，heartbeat 作为尾注一起展示
            val outside = strippedFences.replace(hb.value, "").trim()
            if (outside.isEmpty()) msg else "$outside\n\n$msg"
        }
        return AutomationInfo(isInstruction = false, decision = decision, body = body)
    }
}
