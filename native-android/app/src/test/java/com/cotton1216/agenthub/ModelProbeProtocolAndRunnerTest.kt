package com.cotton1216.agenthub

import com.cotton1216.agenthub.probe.*
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ModelProbeProtocolAndRunnerTest {
    @Test
    fun `解析 models 兼容 data 包裹与纯数组并去重排序`() {
        val a = ProbeProtocol.parseModels("""{"data":[{"id":"b-model","owned_by":"openai"},{"id":"a-model"},{"id":"b-model"}]}""")
        assertEquals(listOf("a-model", "b-model"), a.map { it.id })
        val b = ProbeProtocol.parseModels("""["m2","m1","m1"]""")
        assertEquals(listOf("m1", "m2"), b.map { it.id })
        assertTrue(ProbeProtocol.parseModels("not json").isEmpty())
    }

    @Test
    fun `模型类型分流与响应判定`() {
        assertEquals(ModelKind.EMBEDDING, ModelCheckProtocol.kindOf("text-embedding-3-large"))
        assertEquals(ModelKind.UNSUPPORTED, ModelCheckProtocol.kindOf("dall-e-3"))
        assertEquals(ModelKind.UNSUPPORTED, ModelCheckProtocol.kindOf("whisper-1"))
        assertEquals(ModelKind.CHAT, ModelCheckProtocol.kindOf("deepseek-v4-pro"))
        assertEquals(CheckStatus.AVAILABLE, ModelCheckProtocol.evaluatePayload("""{"choices":[{"delta":{"content":""}}]}""")?.status)
        assertNull(ModelCheckProtocol.evaluatePayload("""{"id":"chatcmpl-1","choices":[]}"""))
        val err401 = ModelCheckProtocol.classifyHttpError(401, "Unauthorized", """{"error":{"message":"Invalid API key"}}""")
        assertEquals(CheckStatus.UNKNOWN, err401.status)
        assertTrue(err401.abortBatch)
        val nf = ModelCheckProtocol.classifyHttpError(404, "Not Found", """{"error":{"message":"The model `x` does not exist"}}""")
        assertEquals(CheckStatus.UNAVAILABLE, nf.status)
        assertFalse(nf.abortBatch)
    }

    @Test
    fun `SSE 首包到达即判可用并断流关闭连接`() {
        MockWebServer().use { server ->
            server.start()
            // 第一块有效 JSON 后故意卡住不结束，验证探测客户端读到首包就立刻返回而不等整段结束
            val sse = "data: {\"id\":\"c1\"}\n\n" +
                "data: {\"choices\":[{\"delta\":{\"role\":\"assistant\"}}]}\n\n" +
                "data: {\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}\n\n"
            server.enqueue(MockResponse().setResponseCode(200).setHeader("Content-Type", "text/event-stream").setChunkedBody(sse, 64).setSocketPolicy(SocketPolicy.KEEP_OPEN))
            val runner = ModelProbeRunner()
            val t0 = System.currentTimeMillis()
            val outcome = runner.checkModel(server.url("/v1/").toString(), "sk-test", "gpt-test")
            assertEquals(CheckStatus.AVAILABLE, outcome.status)
            assertTrue("首包判定应在 3 秒内完成（未等挂起的流结束）", System.currentTimeMillis() - t0 < 3000)
            val req = server.takeRequest()
            assertEquals("POST", req.method)
            assertEquals("/v1/chat/completions", req.path)
            assertEquals("Bearer sk-test", req.getHeader("Authorization"))
            val body = JSONObject(req.body.readUtf8())
            assertEquals(1, body.getInt("max_tokens"))
            assertTrue(body.getBoolean("stream"))
        }
    }

    @Test
    fun `max_tokens 不兼容时自动改用 max_completion_tokens 重试成功`() {
        MockWebServer().use { server ->
            server.start()
            server.enqueue(MockResponse().setResponseCode(400).setBody("""{"error":{"message":"Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead."}}"""))
            server.enqueue(MockResponse().setResponseCode(200).setHeader("Content-Type", "text/event-stream").setBody("data: {\"choices\":[{\"delta\":{\"content\":\"ok\"}}]}\n\n"))
            val runner = ModelProbeRunner()
            val outcome = runner.checkModel(server.url("/v1").toString(), "sk-x", "o-series")
            assertEquals(CheckStatus.AVAILABLE, outcome.status)
            val r1 = JSONObject(server.takeRequest().body.readUtf8())
            val r2 = JSONObject(server.takeRequest().body.readUtf8())
            assertEquals(1, r1.getInt("max_tokens"))
            assertEquals(1, r2.getInt("max_completion_tokens"))
            assertFalse(r2.has("max_tokens"))
        }
    }

    @Test
    fun `401 鉴权失败不触发重试且返回中止批次标记`() {
        MockWebServer().use { server ->
            server.start()
            server.enqueue(MockResponse().setResponseCode(401).setBody("""{"error":{"message":"Invalid API key"}}"""))
            val runner = ModelProbeRunner()
            val outcome = runner.checkModel(server.url("/v1").toString(), "bad-key", "gpt-5")
            assertEquals(CheckStatus.UNKNOWN, outcome.status)
            assertTrue(outcome.abortBatch)
            assertEquals(1, server.requestCount)
        }
    }

    @Test
    fun `向量模型走 embeddings 接口并校验 data`() {
        MockWebServer().use { server ->
            server.start()
            server.enqueue(MockResponse().setResponseCode(200).setHeader("Content-Type", "application/json").setBody("""{"data":[{"embedding":[0.1,0.2]}]}"""))
            val runner = ModelProbeRunner()
            val outcome = runner.checkModel(server.url("/v1").toString(), "sk-x", "text-embedding-3-small")
            assertEquals(CheckStatus.AVAILABLE, outcome.status)
            assertEquals("/v1/embeddings", server.takeRequest().path)
        }
    }
}
