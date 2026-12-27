package com.cotton1216.agenthub.probe

/** 模型探测的纯数据模型（移植自 ai-model-prober-android，不依赖 Compose/协程）。 */
data class ProbeConfig(
    val id: Long = 0L,
    val name: String,
    val baseUrl: String,
    val hasKey: Boolean = false,
    val apiKey: String = "",
)

enum class ModelKind { CHAT, EMBEDDING, UNSUPPORTED }

enum class CheckStatus(val label: String) {
    AVAILABLE("可用"),
    UNAVAILABLE("不可用"),
    UNKNOWN("未判定"),
    UNSUPPORTED("不支持校验"),
}

data class CheckOutcome(
    val status: CheckStatus,
    val detail: String = "",
    val abortBatch: Boolean = false,
    val latencyMs: Long = 0L,
)

data class ProbeModelInfo(val id: String, val ownedBy: String = "")

data class ModelCheckRecord(
    val modelId: String,
    val status: CheckStatus,
    val detail: String,
    val latencyMs: Long,
    val checkedAt: Long,
)
