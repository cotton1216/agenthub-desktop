package com.cotton1216.agenthub.render

sealed class MdBlock {
    data class Heading(val level: Int, val text: String) : MdBlock()
    data class Code(val lang: String, val code: String) : MdBlock()
    data class XmlBlock(val xml: String) : MdBlock()
    data class Image(val src: String, val alt: String = "") : MdBlock()
    data class Quote(val lines: List<String>) : MdBlock()
    data class Bullets(val items: List<String>, val ordered: Boolean = false) : MdBlock()
    data class Paragraph(val text: String) : MdBlock()
    data class Automation(val info: AutomationInfo) : MdBlock()
    data class Table(val headers: List<String>, val rows: List<List<String>>, val aligns: List<Int>) : MdBlock()
    data class ProgressBar(val percent: Int) : MdBlock()
    data class Space(val dp: Int = 6) : MdBlock()
}

object MarkdownParser {
    private val imageLineRegex = Regex("^!\\[([^\\]]*)]\\(([^\\s)]+)(?:\\s+\"[^\"]*\")?\\)$")
    private val inlineImageTokenRegex = Regex("""!?\[([^\]]*)]\(([^\s)]+)(?:\s+"[^"]*")?\)""")
    private val mediaLinkLabelRegex = Regex("^(?:image|screenshot|photo|picture|图片|截图)$", RegexOption.IGNORE_CASE)
    private val richMediaCardRegex = Regex("<RichMediaCard>\\s*([\\s\\S]*?)\\s*</RichMediaCard>")
    private val urlInTagRegex = Regex("https?://[^\\s\"'\\]]+")

    private fun isImageLinkUrl(url: String): Boolean {
        val s = url.trim()
        return Regex("\\.(png|jpe?g|webp|gif|svg)(?:\\?|#|$)", RegexOption.IGNORE_CASE).containsMatchIn(s) ||
            s.contains("~tplv") || s.contains("doubaocdn.com/s/")
    }

    private fun isImageLinkToken(rawMatch: String, label: String, url: String): Boolean {
        return rawMatch.startsWith("!") || mediaLinkLabelRegex.matches(label.trim()) || isImageLinkUrl(url)
    }

    /**
     * 将消息正文切分为可原生渲染的块：
     * - 若整条是规划/心跳 XML，直接返回 Automation 卡片块
     * - 支持 fenced code（含 xml）、Markdown 标题、引用、无序/有序列表、独立图片、段落、正文内裸露 XML 标签块
     */
    fun parse(raw: String): List<MdBlock> {
        val auto = AutomationParser.parse(raw)
        if (auto != null) return listOf(MdBlock.Automation(auto))

        // 豆包富媒体卡片导出为 <RichMediaCard>{"refs":[...]}</RichMediaCard>，先展开成 Markdown 图片语法
        val expandedRaw = richMediaCardRegex.replace(raw) { m ->
            val urls = urlInTagRegex.findAll(m.groupValues[1]).map { it.value }.toList()
            if (urls.isEmpty()) "" else "\n\n" + urls.joinToString("\n\n") { "![Image]($it)" } + "\n\n"
        }
        val lines = expandedRaw.replace("\r\n", "\n").split('\n')
        val blocks = mutableListOf<MdBlock>()
        val para = StringBuilder()
        val bullets = mutableListOf<String>()
        val bulletsOrdered = mutableListOf<Boolean>()
        val quote = mutableListOf<String>()
        val xmlBare = StringBuilder()

        fun flushPara() {
            val s = para.toString().trim()
            if (s.isNotEmpty()) {
                // 段落中/独占一行的图片（含豆包导出的 [Image](url)、[Screenshot](url) 无感叹号链接）拆成独立图片块
                val buf = StringBuilder()
                fun pushPara() {
                    if (buf.isNotEmpty()) { blocks.add(MdBlock.Paragraph(buf.toString().trim())); buf.clear() }
                }
                for (sl in s.split('\n')) {
                    var last = 0
                    var lineChanged = false
                    for (m in inlineImageTokenRegex.findAll(sl)) {
                        val label = m.groupValues[1]
                        val url = m.groupValues[2]
                        if (!isImageLinkToken(m.value, label, url)) continue
                        val before = sl.substring(last, m.range.first).trim()
                        if (before.isNotEmpty()) {
                            if (buf.isNotEmpty()) buf.append('\n')
                            buf.append(before)
                            pushPara()
                        } else if (!lineChanged && last == 0) {
                            // 行首即图片，先收起此前段落缓冲
                            pushPara()
                        }
                        blocks.add(MdBlock.Image(url, label.trim()))
                        last = m.range.last + 1
                        lineChanged = true
                    }
                    val tail = if (lineChanged) sl.substring(last).trim() else sl
                    if (tail.isNotEmpty()) {
                        if (buf.isNotEmpty()) buf.append('\n')
                        buf.append(tail)
                    }
                }
                pushPara()
            }
            para.clear()
        }
        fun flushBullets() {
            if (bullets.isNotEmpty()) {
                // 同一段列表按是否有序区分（主流一段内一致，取首项类型）
                blocks.add(MdBlock.Bullets(bullets.toList(), bulletsOrdered.firstOrNull() ?: false))
                bullets.clear(); bulletsOrdered.clear()
            }
        }
        fun flushQuote() {
            if (quote.isNotEmpty()) { blocks.add(MdBlock.Quote(quote.toList())); quote.clear() }
        }
        fun flushBareXml() {
            if (xmlBare.isNotEmpty()) { blocks.add(MdBlock.XmlBlock(xmlBare.toString().trim())); xmlBare.clear() }
        }
        fun flushAll() { flushPara(); flushBullets(); flushQuote(); flushBareXml() }

        var i = 0
        while (i < lines.size) {
            val line = lines[i]
            val trimmed = line.trim()

            if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
                flushAll()
                val marker = if (trimmed.startsWith("```")) "```" else "~~~"
                val lang = trimmed.removePrefix(marker).trim()
                val codeLines = mutableListOf<String>()
                i++
                while (i < lines.size && !lines[i].trim().startsWith(marker)) {
                    codeLines.add(lines[i])
                    i++
                }
                val code = codeLines.joinToString("\n")
                if (lang.equals("xml", true) || (lang.isEmpty() && looksLikeXml(code))) {
                    blocks.add(MdBlock.XmlBlock(code))
                } else {
                    blocks.add(MdBlock.Code(lang, code))
                }
                i++
                continue
            }

            if (trimmed.isEmpty()) {
                flushAll()
                i++
                continue
            }

            val h = Regex("^(#{1,4})\\s+(.+)$").find(trimmed)
            if (h != null) {
                flushAll()
                blocks.add(MdBlock.Heading(h.groupValues[1].length, h.groupValues[2]))
                i++
                continue
            }

            if (trimmed.startsWith(">")) {
                flushPara(); flushBullets(); flushBareXml()
                quote.add(trimmed.removePrefix(">").trim())
                i++
                continue
            }

            // Unicode 字符画进度条（如 █████████░░░ 84%）直接识别为原生进度条块
            val bar = progressBarRegex.find(trimmed)
            if (bar != null) {
                flushAll()
                val solid = bar.groupValues[1].length
                val empty = bar.groupValues[2].length
                val pctStr = bar.groupValues.getOrNull(3).orEmpty()
                val pct = (pctStr.toIntOrNull() ?: if (solid + empty > 0) Math.round(solid * 100f / (solid + empty)) else 0).coerceIn(0, 100)
                blocks.add(MdBlock.ProgressBar(pct))
                i++
                continue
            }

            // Markdown 表格：当前行含 | 且下一行是分隔行（|:---|---:|）
            if (trimmed.contains('|') && i + 1 < lines.size && isTableSeparator(lines[i + 1].trim())) {
                flushAll()
                val headers = splitTableRow(trimmed)
                val seps = splitTableRow(lines[i + 1].trim())
                val aligns = (0 until headers.size).map { idx ->
                    val sep = seps.getOrNull(idx).orEmpty()
                    when {
                        sep.startsWith(":") && sep.endsWith(":") -> 1
                        sep.endsWith(":") -> 2
                        else -> 0
                    }
                }
                i += 2
                val rows = mutableListOf<List<String>>()
                while (i < lines.size) {
                    val rt = lines[i].trim()
                    if (rt.isEmpty() || !rt.contains('|') || rt.startsWith("```")) break
                    val cells = splitTableRow(rt)
                    val normalized = (0 until headers.size).map { idx -> cells.getOrNull(idx).orEmpty() }
                    rows.add(normalized)
                    i++
                }
                blocks.add(MdBlock.Table(headers, rows, aligns))
                continue
            }

            val ul = Regex("^[-*•]\\s+(.+)$").find(trimmed)
            val ol = Regex("^\\d+[.)]\\s+(.+)$").find(trimmed)
            if (ul != null || ol != null) {
                flushPara(); flushQuote(); flushBareXml()
                bullets.add((ul ?: ol)!!.groupValues[1])
                bulletsOrdered.add(ol != null)
                i++
                continue
            }

            // 裸露 XML 标签块（非规划 XML）：以 < 开头的行收集；多行属性尖括号未闭合时也继续收集
            val insideOpenBracket = xmlBare.isNotEmpty() && xmlBare.lastIndexOf('<') > xmlBare.lastIndexOf('>')
            if (trimmed.startsWith("<") || insideOpenBracket) {
                flushPara(); flushBullets(); flushQuote()
                xmlBare.append(line).append('\n')
                i++
                continue
            }

            flushBullets(); flushQuote(); flushBareXml()
            if (para.isNotEmpty()) para.append('\n')
            para.append(line)
            i++
        }
        flushAll()
        if (blocks.isEmpty()) blocks.add(MdBlock.Paragraph("（空消息）"))
        return blocks
    }


    private val progressBarRegex = Regex("^`?\\[?\\s*([█▓]{2,})\\s*([░▒]{1,})\\s*\\]?`?(?:\\s*([0-9]{1,3})%)?$")

    private fun isTableSeparator(line: String): Boolean {
        if (!line.contains('-')) return false
        val cells = splitTableRow(line)
        return cells.isNotEmpty() && cells.all { Regex("^:?-{3,}:?$").matches(it) }
    }

    private fun splitTableRow(line: String): List<String> {
        var t = line.trim()
        if (t.startsWith("|")) t = t.substring(1)
        if (t.endsWith("|")) t = t.substring(0, t.length - 1)
        return t.split(Regex("(?<!\\\\)\\|")).map { it.replace("\\|", "|").trim() }
    }

    fun looksLikeXml(text: String): Boolean {
        val t = text.trim()
        return t.startsWith("<") && t.endsWith(">") && Regex("</?[a-zA-Z_][\\w:.-]*[\\s>]").containsMatchIn(t)
    }
}
