package com.cotton1216.agenthub.net

import java.net.URI
import java.net.URLDecoder

data class PairTarget(
    val useRelay: Boolean,
    val wsUrl: String,          // LAN: ws://ip:port/ws 或 中继 wss://.../ws/mobile
    val hostDeviceId: String,   // 中继模式下必填（宿主 deviceId）
    val code: String            // 配对码（已配对重连走 token，无需 code）
)

object PairUrlParser {
    const val DEFAULT_RELAY_WS = "wss://ah-relay.kfxh.work/ws/mobile"

    fun queryParams(query: String?): Map<String, String> {
        if (query.isNullOrBlank()) return emptyMap()
        return query.split('&').mapNotNull { part ->
            val idx = part.indexOf('=')
            if (idx <= 0) return@mapNotNull null
            val k = urlDecode(part.substring(0, idx))
            val v = urlDecode(part.substring(idx + 1))
            k to v
        }.toMap()
    }

    private fun urlDecode(s: String): String = try {
        URLDecoder.decode(s, "UTF-8")
    } catch (_: Exception) {
        s
    }

    /**
     * 支持两种链接：
     *  LAN: http://192.168.x.x:43821/?pair=123456
     *  中继: https://ah-relay.kfxh.work/?pair=123456&deviceId=xxx&hostWs=wss%3A%2F%2F...%2Fws%2Fmobile
     * 也支持纯配对码（manualWsUrl 指向 LAN ws 或填了 hostDeviceId 时走默认中继）。
     */
    fun parse(input: String, manualServer: String = "", manualHostDeviceId: String = ""): PairTarget? {
        val text = input.trim()
        if (text.isEmpty()) return null

        val uri = try { if (text.contains("://")) URI(text) else null } catch (_: Exception) { null }
        if (uri != null) {
            val params = queryParams(uri.rawQuery)
            val code = params["pair"] ?: return null
            val deviceId = params["deviceId"].orEmpty().ifEmpty { manualHostDeviceId.trim() }
            if (deviceId.isNotEmpty()) {
                val relayWs = params["hostWs"]?.takeIf { it.startsWith("ws") } ?: run {
                    // 由链接 origin 推导 wss://<host>/ws/mobile（若配置了自定义域名）
                    val scheme = if (uri.scheme == "https") "wss" else "ws"
                    val port = if (uri.port > 0) ":${uri.port}" else ""
                    "$scheme://${uri.host}$port/ws/mobile"
                }
                return PairTarget(true, relayWs, deviceId, code)
            }
            val scheme = if (uri.scheme == "https") "wss" else "ws"
            val port = if (uri.port > 0) ":${uri.port}" else ""
            val wsUrl = "$scheme://${uri.host}$port/ws"
            return PairTarget(false, wsUrl, "", code)
        }

        // 非完整 URL：纯配对码 + 手动服务器 / 宿主 ID
        val code = text.replace(Regex("\\s+"), "")
        if (code.length < 4 || !code.all { it.isLetterOrDigit() }) return null
        val manual = manualServer.trim()
        if (manual.isNotEmpty()) {
            val m = if (manual.startsWith("http")) manual else "http://$manual"
            val mUri = try { URI(m) } catch (_: Exception) { null } ?: return null
            val port = if (mUri.port > 0) ":${mUri.port}" else ""
            val scheme = if (mUri.scheme == "https") "wss" else "ws"
            return PairTarget(false, "$scheme://${mUri.host}$port/ws", "", code)
        }
        if (manualHostDeviceId.isNotBlank()) {
            return PairTarget(true, DEFAULT_RELAY_WS, manualHostDeviceId.trim(), code)
        }
        return null
    }
}
