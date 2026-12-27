package com.cotton1216.agenthub.probe

import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.IOException
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.SSLException

/**
 * 同步阻塞式模型探测执行器（供后台线程池调用，无需协程，OkHttp 取消即断流）。
 * 移植自 ai-model-prober-android 的 ModelProber + ModelChecker：
 * - `/models` 拉取模型列表；
 * - 对话模型走 `max_tokens:1` 流式请求，首个有效 choices 分片即判可用并关闭连接；
 * - 首包参数不兼容自动换 `max_completion_tokens` 重试一次；
 * - 401/403 返回 abortBatch 供批量任务立刻停止；支持用户手动停止时立即取消在途 Call。
 */
class ModelProbeRunner(
    private val client: OkHttpClient = defaultClient(),
) {
    private val activeCalls = java.util.concurrent.ConcurrentHashMap.newKeySet<Call>()

    fun cancelAll() {
        val snapshot = activeCalls.toList()
        activeCalls.clear()
        for (c in snapshot) c.cancel()
    }

    private fun <T> withTrackedCall(request: Request, block: (Call) -> T): T {
        val call = client.newCall(request)
        activeCalls.add(call)
        return try {
            block(call)
        } finally {
            activeCalls.remove(call)
        }
    }

    private fun buildRequest(url: String, apiKey: String, jsonBody: Pair<String, org.json.JSONObject>? = null): Request? {
        val base = ProbeProtocol.normalizeBaseUrl(url)
        if (!base.startsWith("http://", ignoreCase = true) && !base.startsWith("https://", ignoreCase = true)) return null
        val builder = Request.Builder().url(if (jsonBody != null) ProbeProtocol.endpoint(base, jsonBody.first) else ProbeProtocol.endpoint(base, "models"))
        if (apiKey.isNotBlank()) builder.header("Authorization", "Bearer ${apiKey.trim()}")
        // 探测只读首包即关闭流，不复用 Keep-Alive 连接，避免网关空闲超时回收连接池引发 unexpected end of stream
        builder.header("Connection", "close")
        if (jsonBody != null) {
            builder.post(jsonBody.second.toString().toRequestBody(JSON_MEDIA))
            builder.header("Accept", "text/event-stream, application/json")
        } else {
            builder.get().header("Accept", "application/json")
        }
        return builder.build()
    }

    fun fetchModels(baseUrl: String, apiKey: String): List<ProbeModelInfo> {
        val req = buildRequest(baseUrl, apiKey, null) ?: throw IOException("Base URL 无效，请以 http:// 或 https:// 开头")
        return withTrackedCall(req) { call ->
            call.execute().use { resp ->
                val body = try { resp.body?.string().orEmpty() } catch (_: IOException) { "" }
                if (!resp.isSuccessful) throw IOException(ProbeProtocol.extractErrorMessage(body).ifEmpty { "HTTP ${resp.code}" })
                ProbeProtocol.parseModels(body)
            }
        }
    }

    fun checkModel(baseUrl: String, apiKey: String, modelId: String, stopFlag: AtomicBoolean? = null): CheckOutcome {
        val start = System.currentTimeMillis()
        fun withLatency(o: CheckOutcome) = if (o.latencyMs > 0L) o else o.copy(latencyMs = System.currentTimeMillis() - start)
        if (stopFlag?.get() == true) return CheckOutcome(CheckStatus.UNKNOWN, "已停止校验", false, 0L)
        return when (ModelCheckProtocol.kindOf(modelId)) {
            ModelKind.UNSUPPORTED -> withLatency(CheckOutcome(CheckStatus.UNSUPPORTED, "图像/语音/向量重排等非对话类型，跳过自动校验"))
            ModelKind.EMBEDDING -> withLatency(checkEmbedding(baseUrl, apiKey, modelId, stopFlag))
            ModelKind.CHAT -> {
                val first = attemptChat(baseUrl, apiKey, modelId, useMaxCompletionTokens = false, stopFlag)
                val outcome = when (first) {
                    is Attempt.Done -> first.outcome
                    is Attempt.HttpError -> {
                        if (ModelCheckProtocol.shouldRetryWithMaxCompletionTokens(first.code, first.body) && stopFlag?.get() != true) {
                            verdictOf(attemptChat(baseUrl, apiKey, modelId, useMaxCompletionTokens = true, stopFlag))
                        } else ModelCheckProtocol.classifyHttpError(first.code, first.message, first.body)
                    }
                }
                withLatency(outcome)
            }
        }
    }

    private fun verdictOf(attempt: Attempt): CheckOutcome = when (attempt) {
        is Attempt.Done -> attempt.outcome
        is Attempt.HttpError -> ModelCheckProtocol.classifyHttpError(attempt.code, attempt.message, attempt.body)
    }

    private sealed interface Attempt {
        data class Done(val outcome: CheckOutcome) : Attempt
        data class HttpError(val code: Int, val message: String, val body: String) : Attempt
    }

    private fun attemptChat(baseUrl: String, apiKey: String, modelId: String, useMaxCompletionTokens: Boolean, stopFlag: AtomicBoolean?): Attempt {
        val payload = ModelCheckProtocol.chatPayload(modelId, useMaxCompletionTokens)
        val req = buildRequest(baseUrl, apiKey, "chat/completions" to payload)
            ?: return Attempt.Done(CheckOutcome(CheckStatus.UNKNOWN, "Base URL 无效：$baseUrl"))
        return try {
            withTrackedCall(req) { call ->
                call.execute().use { resp -> handleChatResponse(resp, stopFlag) }
            }
        } catch (e: Exception) {
            if (stopFlag?.get() == true) Attempt.Done(CheckOutcome(CheckStatus.UNKNOWN, "已停止校验"))
            else Attempt.Done(CheckOutcome(CheckStatus.UNKNOWN, friendlyNetworkMessage(e)))
        }
    }

    private fun handleChatResponse(resp: Response, stopFlag: AtomicBoolean?): Attempt {
        if (!resp.isSuccessful) {
            val body = try { resp.body?.string().orEmpty() } catch (_: Exception) { "" }
            return Attempt.HttpError(resp.code, resp.message, body)
        }
        val rBody = resp.body ?: return Attempt.Done(CheckOutcome(CheckStatus.UNKNOWN, "空响应"))
        val contentType = resp.header("Content-Type").orEmpty().lowercase()
        if (!contentType.contains("event-stream")) {
            val text = try { rBody.string() } catch (e: IOException) { return Attempt.Done(CheckOutcome(CheckStatus.UNKNOWN, "读取响应失败：${e.message}")) }
            return Attempt.Done(ModelCheckProtocol.evaluatePayload(text) ?: CheckOutcome(CheckStatus.UNKNOWN, "响应未返回有效的 choices"))
        }
        val source = rBody.source()
        var lines = 0
        while (lines < 512) {
            if (stopFlag?.get() == true) return Attempt.Done(CheckOutcome(CheckStatus.UNKNOWN, "已停止校验"))
            val line = try { source.readUtf8Line() } catch (e: IOException) {
                if (stopFlag?.get() == true) return Attempt.Done(CheckOutcome(CheckStatus.UNKNOWN, "已停止校验"))
                return Attempt.Done(CheckOutcome(CheckStatus.UNKNOWN, "读取响应中断：${e.message.orEmpty()}"))
            } ?: break
            lines++
            val t = line.trim()
            if (t.isEmpty()) continue
            if (t.startsWith("data:")) {
                val payload = t.removePrefix("data:").trim()
                if (payload == "[DONE]") break
                ModelCheckProtocol.evaluatePayload(payload)?.let { return Attempt.Done(it) }
            } else if (t.startsWith("{")) {
                ModelCheckProtocol.evaluatePayload(t)?.let { return Attempt.Done(it) }
            }
        }
        return Attempt.Done(CheckOutcome(CheckStatus.UNKNOWN, "响应未返回有效的 choices"))
    }

    private fun checkEmbedding(baseUrl: String, apiKey: String, modelId: String, stopFlag: AtomicBoolean?): CheckOutcome {
        val req = buildRequest(baseUrl, apiKey, "embeddings" to ModelCheckProtocol.embeddingPayload(modelId))
            ?: return CheckOutcome(CheckStatus.UNKNOWN, "Base URL 无效：$baseUrl")
        return try {
            withTrackedCall(req) { call ->
                call.execute().use { resp ->
                    val text = try { resp.body?.string().orEmpty() } catch (_: Exception) { "" }
                    if (!resp.isSuccessful) ModelCheckProtocol.classifyHttpError(resp.code, resp.message, text)
                    else {
                        val hasData = try { (org.json.JSONObject(text).optJSONArray("data")?.length() ?: 0) > 0 } catch (_: Exception) { false }
                        if (hasData) CheckOutcome(CheckStatus.AVAILABLE, "向量请求成功")
                        else ModelCheckProtocol.evaluatePayload(text) ?: CheckOutcome(CheckStatus.UNKNOWN, "响应未返回有效向量")
                    }
                }
            }
        } catch (e: Exception) {
            if (stopFlag?.get() == true) CheckOutcome(CheckStatus.UNKNOWN, "已停止校验")
            else CheckOutcome(CheckStatus.UNKNOWN, friendlyNetworkMessage(e))
        }
    }

    companion object {
        private val JSON_MEDIA = "application/json; charset=utf-8".toMediaType()

        fun defaultClient(): OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(12, TimeUnit.SECONDS)
            .writeTimeout(10, TimeUnit.SECONDS)
            .callTimeout(30, TimeUnit.SECONDS)
            .retryOnConnectionFailure(false)
            .build()

        fun friendlyNetworkMessage(e: Throwable): String = when (e) {
            is SocketTimeoutException -> "连接或首包超时"
            is UnknownHostException -> "无法解析服务器域名"
            is ConnectException -> "连接被拒绝，请确认网关地址与端口可达"
            is SSLException -> "TLS/证书握手失败：${e.message.orEmpty().take(80)}"
            else -> "网络错误：${(e.message ?: e.javaClass.simpleName).take(100)}"
        }
    }
}
