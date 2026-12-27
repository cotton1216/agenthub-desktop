package com.cotton1216.agenthub.ui

import com.cotton1216.agenthub.R

/** 模型默认图标映射：模型目录接口本身不返回 icon，按模型 ID 识别厂商匹配官方品牌矢量图标。 */
object ModelBrandIcon {
    fun keyFor(modelId: String): String {
        val s = modelId.lowercase()
        return when {
            s.contains("deepseek") -> "deepseek"
            s.contains("gemini") || s.contains("google") -> "gemini"
            s.contains("claude") || s.contains("anthropic") -> "claude"
            s.contains("qwen") || s.contains("qwq") -> "qwen"
            s.contains("gpt") || s.contains("codex") || s.contains("openai") ||
                Regex("(^|[/_-])o[1345]($|[/_-])").containsMatchIn(s) -> "openai"
            else -> "generic"
        }
    }

    fun resFor(modelId: String, agentType: String = "codex"): Int {
        if (modelId.isBlank()) {
            return if (agentType == "ruyi") R.drawable.agent_logo_ruyi else R.drawable.ic_model_openai
        }
        return when (keyFor(modelId)) {
            "openai" -> R.drawable.ic_model_openai
            "deepseek" -> R.drawable.ic_model_deepseek
            "claude" -> R.drawable.ic_model_claude
            "gemini" -> R.drawable.ic_model_gemini
            "qwen" -> R.drawable.ic_model_qwen
            else -> R.drawable.ic_model_generic
        }
    }

    /** 胶囊行展示短模型名（去掉 provider/ 前缀避免胶囊过宽） */
    fun shortLabel(modelId: String): String = if (modelId.contains('/')) modelId.substringAfterLast('/') else modelId
}
