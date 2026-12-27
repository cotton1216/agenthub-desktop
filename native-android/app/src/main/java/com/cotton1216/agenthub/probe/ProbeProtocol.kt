package com.cotton1216.agenthub.probe

import org.json.JSONArray
import org.json.JSONObject

object ProbeProtocol {
    const val DEFAULT_BASE_URL = "https://api.openai.com/v1"

    fun normalizeBaseUrl(raw: String): String {
        val t = raw.trim().trimEnd('/')
        return if (t.isEmpty()) DEFAULT_BASE_URL else t
    }

    fun endpoint(baseUrl: String, path: String): String {
        return normalizeBaseUrl(baseUrl) + "/" + path.trimStart('/')
    }

    /** 兼容 OpenAI `{data:[...]}` 与部分网关直接返回 `[...]` 的格式，按 id 去重排序。 */
    fun parseModels(body: String): List<ProbeModelInfo> {
        val trimmed = body.trim()
        if (trimmed.isEmpty()) return emptyList()
        val arr: JSONArray? = if (trimmed.startsWith("[")) {
            try { JSONArray(trimmed) } catch (_: Exception) { null }
        } else {
            try { JSONObject(trimmed).optJSONArray("data") } catch (_: Exception) { null }
        }
        if (arr == null) return emptyList()
        val map = LinkedHashMap<String, ProbeModelInfo>()
        for (i in 0 until arr.length()) {
            when (val item = arr.opt(i)) {
                is String -> {
                    val id = item.trim()
                    if (id.isNotEmpty()) map[id] = ProbeModelInfo(id, "")
                }
                is JSONObject -> {
                    val id = item.optString("id", "").trim()
                    if (id.isNotEmpty()) map[id] = ProbeModelInfo(id, item.optString("owned_by", ""))
                }
            }
        }
        return map.values.sortedBy { it.id }
    }

    fun extractErrorMessage(body: String): String {
        val t = body.trim()
        if (t.isEmpty()) return ""
        if (!t.startsWith("{")) return t.take(180)
        return try {
            val obj = JSONObject(t)
            val err = obj.opt("error")
            when (err) {
                is JSONObject -> err.optString("message", err.toString()).take(180)
                is String -> err.take(180)
                else -> obj.optString("message", t.take(180))
            }
        } catch (_: Exception) {
            t.take(180)
        }
    }
}
