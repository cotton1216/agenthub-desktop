package com.cotton1216.agenthub.probe

import org.json.JSONArray
import org.json.JSONObject

/** 与 ai-model-prober-android 对齐的可用性校验协议：请求体构造与响应/错误判定（纯 org.json，便于单测）。 */
object ModelCheckProtocol {
    private val nonChatKeywords = listOf(
        "dall-e", "flux", "sdxl", "stable-diffusion", "image", "vision-gen", "midjourney",
        "tts", "whisper", "speech", "voice", "audio", "transcribe",
        "video", "sora", "wanx", "cogvideo", "kling", "veo",
        "rerank", "bge-reranker", "jina-reranker",
        "moderation", "guard", "safety",
    )
    private val embeddingKeywords = listOf("embed", "embedding", "bge-", "text-embedding", "e5-", "gte-", "jina-embeddings")

    fun kindOf(modelId: String): ModelKind {
        val m = modelId.lowercase()
        if (nonChatKeywords.any { it in m }) return ModelKind.UNSUPPORTED
        if (embeddingKeywords.any { it in m }) return ModelKind.EMBEDDING
        return ModelKind.CHAT
    }

    fun chatPayload(modelId: String, useMaxCompletionTokens: Boolean = false): JSONObject {
        val obj = JSONObject()
            .put("model", modelId)
            .put("stream", true)
            .put("messages", JSONArray().put(JSONObject().put("role", "user").put("content", "ping")))
        if (useMaxCompletionTokens) obj.put("max_completion_tokens", 1) else obj.put("max_tokens", 1)
        return obj
    }

    fun embeddingPayload(modelId: String): JSONObject {
        return JSONObject().put("model", modelId).put("input", "ping")
    }

    /** 返回非 null 代表判定结论已明确；null 代表只是普通中间分片，继续读下一行。 */
    fun evaluatePayload(payload: String): CheckOutcome? {
        val t = payload.trim()
        if (t.isEmpty()) return null
        if (!t.startsWith("{")) {
            return if (t.contains("error", ignoreCase = true)) CheckOutcome(CheckStatus.UNKNOWN, t.take(120)) else null
        }
        val obj = try { JSONObject(t) } catch (_: Exception) { return null }
        val err = obj.optJSONObject("error")
        if (err != null) {
            val msg = err.optString("message", err.toString())
            val code = (err.opt("code") as? Number)?.toInt() ?: 0
            return classifyBodyError(msg, code)
        }
        val choices = obj.optJSONArray("choices")
        if (choices != null && choices.length() > 0) {
            return CheckOutcome(CheckStatus.AVAILABLE, "推理请求成功")
        }
        val output = obj.opt("output")
        if (output != null && output != JSONObject.NULL) {
            return CheckOutcome(CheckStatus.AVAILABLE, "推理请求成功")
        }
        return null
    }

    fun classifyHttpError(code: Int, message: String, body: String): CheckOutcome {
        val detail = httpErrorDetail(code, message, body)
        val msg = detail.lowercase()
        return when {
            code == 404 || isModelNotFoundText(msg) -> CheckOutcome(CheckStatus.UNAVAILABLE, detail)
            code == 401 || code == 403 -> CheckOutcome(CheckStatus.UNKNOWN, detail, abortBatch = true)
            code == 400 || code == 422 -> {
                if (isParamIncompatible(msg)) CheckOutcome(CheckStatus.UNKNOWN, detail)
                else CheckOutcome(CheckStatus.UNAVAILABLE, detail)
            }
            code == 429 -> CheckOutcome(CheckStatus.UNKNOWN, "限流或额度不足：$detail")
            code in 500..599 -> CheckOutcome(CheckStatus.UNKNOWN, detail)
            else -> CheckOutcome(CheckStatus.UNKNOWN, detail)
        }
    }

    private fun classifyBodyError(message: String, code: Int): CheckOutcome {
        val msg = message.lowercase()
        return when {
            isModelNotFoundText(msg) -> CheckOutcome(CheckStatus.UNAVAILABLE, message)
            code == 401 || code == 403 || "invalid api key" in msg || "unauthorized" in msg ->
                CheckOutcome(CheckStatus.UNKNOWN, message, abortBatch = true)
            isParamIncompatible(msg) -> CheckOutcome(CheckStatus.UNKNOWN, message)
            else -> CheckOutcome(CheckStatus.UNAVAILABLE, message)
        }
    }

    fun httpErrorDetail(code: Int, message: String, body: String): String {
        val extracted = ProbeProtocol.extractErrorMessage(body)
        return if (extracted.isNotEmpty()) "HTTP $code · $extracted" else "HTTP $code · $message"
    }

    fun isModelNotFoundText(msg: String): Boolean {
        return ("model" in msg && ("not found" in msg || "does not exist" in msg || "not exist" in msg || "no such model" in msg)) ||
            "模型不存在" in msg || "无权访问该模型" in msg
    }

    fun isParamIncompatible(msg: String): Boolean {
        val hasParam = "max_tokens" in msg || "max_completion_tokens" in msg || "temperature" in msg ||
            "top_p" in msg || "stream" in msg || "response_format" in msg || "reasoning" in msg || "unsupported" in msg
        return hasParam && ("unsupported" in msg || "not support" in msg || "invalid" in msg ||
            "unrecognized" in msg || "unknown parameter" in msg || "deprecated" in msg || "不支持" in msg)
    }

    fun shouldRetryWithMaxCompletionTokens(code: Int, body: String): Boolean {
        if (code != 400 && code != 422) return false
        val msg = ProbeProtocol.extractErrorMessage(body).lowercase().ifEmpty { body.lowercase() }
        return "max_tokens" in msg && ("max_completion_tokens" in msg || isParamIncompatible(msg))
    }
}
