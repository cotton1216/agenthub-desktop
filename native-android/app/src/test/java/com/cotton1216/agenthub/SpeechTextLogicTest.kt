package com.cotton1216.agenthub

import com.cotton1216.agenthub.ui.SpeechTextLogic
import org.junit.Assert.*
import org.junit.Test

class SpeechTextLogicTest {
    @Test
    fun cleansMarkdownLinksEmojisAndUrls() {
        val out = SpeechTextLogic.cleanForSpeech("# 标题\n请看 [文档说明](https://example.com/a) 和 https://foo.bar\n**重点** `code` ⚠️ 注意")
        assertFalse(out.contains("http"))
        assertFalse(out.contains("**"))
        assertFalse(out.contains("```"))
        assertTrue(out.contains("文档说明"))
        assertTrue(out.contains("重点"))
        assertFalse(out.contains("⚠️"))
    }

    @Test
    fun chunksLongTextWithinLimitAndPreservesAllContent() {
        val text = (1..80).joinToString("\n") { "第${it}行这是一段用于测试长文本分片的正文内容，包含足够长度。" }
        val chunks = SpeechTextLogic.chunkForSpeech(text, maxLen = 200)
        assertTrue(chunks.size > 1)
        assertTrue(chunks.all { it.length <= 200 })
        val joined = chunks.joinToString(" ")
        for (i in 1..80) assertTrue("missing line $i", joined.contains("第${i}行"))
    }

    @Test
    fun singleHugeParagraphAlsoSplits() {
        val huge = "这是一句没有换行的话。".repeat(200)
        val chunks = SpeechTextLogic.chunkForSpeech(huge, maxLen = 300)
        assertTrue(chunks.size >= 2)
        assertTrue(chunks.all { it.length <= 300 })
    }
}
