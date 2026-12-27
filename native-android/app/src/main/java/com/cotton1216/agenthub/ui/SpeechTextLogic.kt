package com.cotton1216.agenthub.ui

/** 朗读前文本清洗与分片（纯 Kotlin，便于 JVM 单测） */
object SpeechTextLogic {
    fun cleanForSpeech(raw: String): String {
        if (raw.isBlank()) return ""
        var s = raw.replace("\r\n", "\n").replace("\r", "\n")
        // Markdown 图片与链接：图片不读 URL，链接保留文字、去掉 URL
        s = s.replace(Regex("!\\[[^\\]]*\\]\\([^)]*\\)"), "图片")
        s = s.replace(Regex("\\[([^\\]]+)\\]\\([^)]*\\)"), "$1")
        s = s.replace(Regex("https?://[^\\s\\)]+"), "链接")
        // 代码围栏标记与行内反引号、粗体斜体符号、标题与引用前缀
        s = s.replace(Regex("```[a-zA-Z0-9_-]*"), " ")
        s = s.replace("`", "").replace("**", "").replace("__", "")
        val lines = s.lines().map { line ->
            var t = line.trim()
            if (t.matches(Regex("^\\|?[\\s\\-:\\|]+\\|?$"))) return@map ""
            t = t.replace(Regex("^#{1,6}\\s*"), "")
            t = t.replace(Regex("^>+\\s*"), "")
            t = t.replace(Regex("^[-*+]\\s+"), "")
            t = t.replace(Regex("^\\d+[.、)]\\s+"), "")
            t.replace("*", "")
        }.filter { it.isNotBlank() }
        s = lines.joinToString("\n")
        // 去掉 emoji 等代理对字符与竖线装饰，避免 TTS 念出奇怪符号
        s = buildString {
            var i = 0
            while (i < s.length) {
                val ch = s[i]
                if (Character.isHighSurrogate(ch) && i + 1 < s.length && Character.isLowSurrogate(s[i + 1])) { i += 2; continue }
                val code = ch.code
                val isSymbolBlock = code in 0x2600..0x27BF || code in 0xFE00..0xFE0F || code in 0x2190..0x21FF
                if (!isSymbolBlock && ch != '|') append(ch)
                i++
            }
        }
        return s.replace(Regex("[ \\t]{2,}"), " ").replace(Regex("\\n{2,}"), "\n").trim()
    }

    /** 按标点/换行优先把长文拆成不超过 maxLen 的片段，避免超过 TTS 单次 4000 字上限 */
    fun chunkForSpeech(text: String, maxLen: Int = 3500): List<String> {
        val limit = maxOf(50, maxLen)
        val t = text.trim()
        if (t.isEmpty()) return emptyList()
        if (t.length <= limit) return listOf(t)
        val out = mutableListOf<String>()
        var buf = StringBuilder()
        val flush = {
            if (buf.isNotBlank()) out.add(buf.toString().trim())
            buf = StringBuilder()
        }
        for (line in t.split("\n")) {
            if (line.length > limit) {
                if (buf.isNotBlank()) flush()
                var rest = line
                while (rest.length > limit) {
                    val window = rest.substring(0, limit)
                    val cut = maxOf(window.lastIndexOf('。'), window.lastIndexOf('，'), window.lastIndexOf('、'), window.lastIndexOf(' '))
                    val end = if (cut >= limit / 3) cut + 1 else limit
                    out.add(rest.substring(0, end).trim())
                    rest = rest.substring(end).trimStart()
                }
                if (rest.isNotEmpty()) { buf = StringBuilder(rest); flush() }
            } else if (buf.length + line.length + 1 > limit) {
                flush()
                buf.append(line)
            } else {
                if (buf.isNotEmpty()) buf.append('\n')
                buf.append(line)
            }
        }
        flush()
        return out
    }
}
