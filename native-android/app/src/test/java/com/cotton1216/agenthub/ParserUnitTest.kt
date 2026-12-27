package com.cotton1216.agenthub

import com.cotton1216.agenthub.net.PairUrlParser
import com.cotton1216.agenthub.render.AutomationParser
import com.cotton1216.agenthub.render.MarkdownParser
import com.cotton1216.agenthub.render.MdBlock
import org.junit.Assert.*
import org.junit.Test

class ParserUnitTest {
    @Test
    fun parseLanPairUrl() {
        val t = PairUrlParser.parse("http://192.168.31.120:43821/?pair=482910")
        assertNotNull(t)
        assertEquals(false, t!!.useRelay)
        assertEquals("ws://192.168.31.120:43821/ws", t.wsUrl)
        assertEquals("482910", t.code)
    }

    @Test
    fun parseRelayPairUrl() {
        val u = "https://ah-relay.kfxh.work/?pair=123456&deviceId=cb9b7f18&hostWs=wss%3A%2F%2Fah-relay.kfxh.work%2Fws%2Fmobile"
        val t = PairUrlParser.parse(u)
        assertNotNull(t)
        assertEquals(true, t!!.useRelay)
        assertEquals("wss://ah-relay.kfxh.work/ws/mobile", t.wsUrl)
        assertEquals("cb9b7f18", t.hostDeviceId)
        assertEquals("123456", t.code)
    }

    @Test
    fun parseCodeWithManualLan() {
        val t = PairUrlParser.parse("482910", manualServer = "192.168.1.8:43821")
        assertNotNull(t)
        assertEquals("ws://192.168.1.8:43821/ws", t!!.wsUrl)
        assertNull(PairUrlParser.parse("482910")) // 缺路由参数应拒绝
    }

    @Test
    fun automationInstructionCard() {
        val raw = """
<external_automation_run><heartbeat>
<automation_id>ca45b6cd-xxxx</automation_id>
<current_time_iso>2026-12-26T03:57:58Z</current_time_iso>
<instructions>
每5分钟统筹 ADP 至用户叫停。
</instructions>
</heartbeat>
</external_automation_run>
        """.trimIndent()
        val info = AutomationParser.parse(raw)
        assertNotNull(info)
        assertTrue(info!!.isInstruction)
        assertEquals("每5分钟统筹 ADP 至用户叫停。", info.body)
    }

    @Test
    fun heartbeatSilentAndNotify() {
        val s = AutomationParser.parse("<heartbeat>\n<decision>DONT_NOTIFY</decision>\n<message>进度 30/37，无变化</message>\n</heartbeat>")
        assertNotNull(s)
        assertFalse(s!!.isInstruction)
        assertEquals("DONT_NOTIFY", s.decision)
        assertEquals("进度 30/37，无变化", s.body)

        // 代码块中的 XML 不卡片化
        val fenced = MarkdownParser.parse("```xml\n<heartbeat>\n<decision>NOTIFY</decision>\n<message>x</message>\n</heartbeat>\n```")
        assertTrue(fenced.first() is MdBlock.XmlBlock)
    }

    @Test
    fun markdownMixedBlocks() {
        val md = """
## 标题
这是一段 **粗体** 与 `code` 文本
- 第一项
- 第二项
```kotlin
fun main() = println("hi")
```
<root>
  <item id="1">hello</item>
</root>
![图](https://example.com/a.png)
        """.trimIndent()
        val blocks = MarkdownParser.parse(md)
        assertTrue(blocks.any { it is MdBlock.Heading })
        assertTrue(blocks.any { it is MdBlock.Bullets && it.items.size == 2 })
        assertTrue(blocks.any { it is MdBlock.Code && it.lang == "kotlin" })
        assertTrue(blocks.any { it is MdBlock.XmlBlock && it.xml.contains("<item") })
        assertTrue(blocks.any { it is MdBlock.Image && it.src == "https://example.com/a.png" })
    }

    @Test
    fun markdownTableAndAlignments() {
        val md = """
**进度如下**
| 状态 | 数量 |
| --- | ---: |
| ✅ 已完成 | **31** |
| 暂缓 | 4 |
普通下一行文本
        """.trimIndent()
        val blocks = MarkdownParser.parse(md)
        val table = blocks.filterIsInstance<MdBlock.Table>().firstOrNull()
        assertNotNull("应当识别 Markdown 表格", table)
        assertEquals(listOf("状态", "数量"), table!!.headers)
        assertEquals(listOf(0, 2), table.aligns)
        assertEquals(2, table.rows.size)
        assertEquals(listOf("✅ 已完成", "**31**"), table.rows[0])
        assertTrue(blocks.any { it is MdBlock.Paragraph && it.text == "普通下一行文本" })
    }

    @Test
    fun unicodeProgressBarAndOrderedList() {
        val md = "██████████████████████░░░░ 84%\n\n1. 第一项\n2. 第二项"
        val blocks = MarkdownParser.parse(md)
        val bar = blocks.filterIsInstance<MdBlock.ProgressBar>().firstOrNull()
        assertNotNull(bar)
        assertEquals(84, bar!!.percent)
        val ul = blocks.filterIsInstance<MdBlock.Bullets>().firstOrNull()
        assertNotNull(ul)
        assertTrue(ul!!.ordered)
        assertEquals(listOf("第一项", "第二项"), ul.items)
    }

    @Test
    fun backtickedProgressBarAndRealCodexProgressReply() {
        val md = """
## ADP 整体进度：84%（31/37）

`█████████████████░░░` 84%

| 状态 | 数量 |
|---|---:|
| ✅ 已完成 | 31 |
| ⏸️ 暂缓 | 4 |

### 最近完成

- ✅ 共享测试环境恢复

| 任务 | 当前状态 |
|---|---|
| 智能工作台对外开放 | 等待星桥模型联验 |
        """.trimIndent()
        val blocks = MarkdownParser.parse(md)
        val bar = blocks.filterIsInstance<MdBlock.ProgressBar>().firstOrNull()
        assertNotNull("反引号包裹的进度条也应识别", bar)
        assertEquals(84, bar!!.percent)
        assertEquals(2, blocks.filterIsInstance<MdBlock.Table>().size)
    }

    @Test
    fun externalAutomationInlineOpenTag() {
        val raw = "<external_automation_run><heartbeat>\n  <automation_id>ca45</automation_id>\n  <instructions>每5分钟统筹 ADP\n第二行指令</instructions>\n</heartbeat>\n</external_automation_run>"
        val info = AutomationParser.parse(raw)
        assertNotNull(info)
        assertTrue(info!!.isInstruction)
        assertEquals("每5分钟统筹 ADP\n第二行指令", info.body)
        val blocks = MarkdownParser.parse(raw)
        assertEquals(1, blocks.size)
        assertTrue(blocks[0] is MdBlock.Automation)
    }

    @Test
    fun progressCurrentTextMarkdownBlocks() {
        val ct = """
给你同步一下当前实际进展：

**已经完成并合入 `main`（已推 GitHub）：**
1. **Codex 写锁问题已根治并实测验证**：根因是 `~/.codex/thread-writer-locks/*.lock` 的 **OS flock 文件锁**。
2. **规划/心跳 XML 裸标签问题**：已改成结构化卡片，已合入 `main`。

**原生客户端进展：**
- 纯原生 Kotlin Android 与 SwiftUI iOS。
        """.trimIndent()
        val blocks = MarkdownParser.parse(ct)
        val bullets = blocks.filterIsInstance<MdBlock.Bullets>()
        assertEquals(2, bullets.size)
        assertTrue(bullets[0].ordered)
        assertFalse(bullets[1].ordered)
        assertEquals(2, bullets[0].items.size)
        assertTrue(bullets[0].items[0].contains("**Codex 写锁问题已根治并实测验证**"))
        assertTrue(blocks.filterIsInstance<MdBlock.Paragraph>().size >= 2)
    }

    private fun assertFalse(v: Boolean) = org.junit.Assert.assertFalse(v)

    @Test
    fun doubaoBareImageLinksAndRichCardRenderAsImages() {
        val body = "截图如下：\n\n[Image](https://aka.doubaocdn.com/s/aaa)\n[Image](https://aka.doubaocdn.com/s/bbb)\n[Screenshot](https://aka.doubaocdn.com/s/ccc)"
        val blocks = MarkdownParser.parse(body)
        val imgs = blocks.filterIsInstance<MdBlock.Image>()
        assertEquals(3, imgs.size)
        assertEquals("https://aka.doubaocdn.com/s/aaa", imgs[0].src)
        assertEquals("https://aka.doubaocdn.com/s/ccc", imgs[2].src)
        assertTrue(blocks.filterIsInstance<MdBlock.Paragraph>().none { it.text.contains("[Image]") || it.text.contains("[Screenshot]") })

        val card = """前文 <RichMediaCard>{"refs":["https://aka.doubaocdn.com/s/r1","https://aka.doubaocdn.com/s/r2"]}</RichMediaCard> 后文"""
        val cblocks = MarkdownParser.parse(card)
        assertEquals(2, cblocks.filterIsInstance<MdBlock.Image>().size)
        assertTrue(cblocks.none { it is MdBlock.XmlBlock })

        val normalLink = MarkdownParser.parse("详见 [官网文档](https://example.com/guide) 说明")
        assertEquals(0, normalLink.filterIsInstance<MdBlock.Image>().size)
        assertTrue(normalLink.filterIsInstance<MdBlock.Paragraph>().any { it.text.contains("[官网文档](https://example.com/guide)") })
    }
}
