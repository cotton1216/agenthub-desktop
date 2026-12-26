package com.cotton1216.agenthub.render

import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextPaint
import android.text.method.LinkMovementMethod
import android.text.style.ClickableSpan
import android.text.style.ForegroundColorSpan
import android.text.style.StyleSpan
import android.text.style.TypefaceSpan
import android.view.View
import android.widget.TextView
import com.cotton1216.agenthub.ui.dp

object RichText {
    /** 解析行内 **粗体**、`行内代码`、[label](url) 为 SpannableString */
    fun inline(text: String): SpannableStringBuilder {
        val ss = SpannableStringBuilder(text)
        // 链接 [label](url) -> 只保留 label 并加链接 span
        val linkRegex = Regex("\\[([^\\]]+)]\\((https?://[^\\s)]+)\\)")
        var result = text
        val matches = linkRegex.findAll(text).toList()
        if (matches.isNotEmpty()) {
            // 构建替换链接后的纯文本并记录各链接区间
            val clean = StringBuilder()
            val linkList = mutableListOf<Triple<Int, Int, String>>()
            var lastEnd = 0
            for (m in matches) {
                clean.append(text.substring(lastEnd, m.range.first))
                val start = clean.length
                clean.append(m.groupValues[1])
                linkList.add(Triple(start, clean.length, m.groupValues[2]))
                lastEnd = m.range.last + 1
            }
            clean.append(text.substring(lastEnd))
            val out = SpannableStringBuilder(clean.toString())
            for ((s, e, u) in linkList) out.setSpan(LinkSpanObj(u), s, e, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            return applyInlineStyles(out)
        }
        return applyInlineStyles(ss)
    }

    private fun applyInlineStyles(ss: SpannableStringBuilder): SpannableStringBuilder {
        val s = ss.toString()
        // `code`
        val codeRegex = Regex("`([^`\\n]+)`")
        for (m in codeRegex.findAll(s).toList().asReversed()) {
            ss.replace(m.range.first, m.range.last + 1, m.groupValues[1])
        }
        val afterCode = ss.toString()
        val codeRegex2 = Regex("`([^`\\n]+)`")
        for (m in codeRegex2.findAll(afterCode)) {
            ss.setSpan(TypefaceSpan("monospace"), m.range.first, m.range.last + 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            ss.setSpan(ForegroundColorSpan(Color.parseColor("#D97706")), m.range.first, m.range.last + 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        // 粗体 **...**
        val boldRegex = Regex("\\*\\*([^*\\n]+)\\*\\*")
        val cur = ss.toString()
        for (m in boldRegex.findAll(cur).toList().asReversed()) {
            val span = SpannableStringBuilder(m.groupValues[1])
            span.setSpan(StyleSpan(Typeface.BOLD), 0, span.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            ss.replace(m.range.first, m.range.last + 1, span)
        }
        return ss
    }

    fun setupLinkClickable(tv: TextView) {
        tv.movementMethod = LinkMovementMethod.getInstance()
    }

    private class LinkSpanObj(private val url: String) : ClickableSpan() {
        override fun onClick(widget: View) {
            val ctx = widget.context
            try {
                ctx.startActivity(android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse(url)))
            } catch (_: Exception) {}
        }

        override fun updateDrawState(ds: TextPaint) {
            ds.color = Color.parseColor("#2F6BFF")
            ds.isUnderlineText = false
        }
    }

    /** XML 标签语法着色：标签名蓝色、属性名橙色、属性值绿色、注释灰色 */
    fun highlightXml(xml: String): SpannableStringBuilder {
        val ss = SpannableStringBuilder(xml)
        val tagRegex = Regex("<(!--[\\s\\S]*?--|/?[a-zA-Z_][\\w:.-]*)((?:\\s+[a-zA-Z_][\\w:.-]*(?:\\s*=\\s*(?:\"[^\"]*\"|'[^']*'))?)*)(/?)>")
        for (m in tagRegex.findAll(xml)) {
            val fullStart = m.range.first
            val nameStart = fullStart + (if (xml.substring(fullStart).startsWith("</")) 2 else 1)
            val nameEnd = fullStart + m.groupValues[1].length + (if (m.groupValues[1].startsWith("!--")) 0 else (if (xml.substring(fullStart).startsWith("</")) 2 else 1))
            if (m.groupValues[1].startsWith("!--")) {
                ss.setSpan(ForegroundColorSpan(Color.parseColor("#8B949E")), fullStart, m.range.last + 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                continue
            }
            ss.setSpan(ForegroundColorSpan(Color.parseColor("#79C0FF")), nameStart, minOf(nameEnd, ss.length), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            ss.setSpan(ForegroundColorSpan(Color.parseColor("#7EE787")), fullStart, fullStart + 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            ss.setSpan(ForegroundColorSpan(Color.parseColor("#7EE787")), m.range.last, m.range.last + 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        val attrRegex = Regex("([a-zA-Z_][\\w:.-]*)=\\s*(\"[^\"]*\"|'[^']*')")
        for (m in attrRegex.findAll(xml)) {
            ss.setSpan(ForegroundColorSpan(Color.parseColor("#FFA657")), m.range.first, m.range.first + m.groupValues[1].length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            ss.setSpan(ForegroundColorSpan(Color.parseColor("#A5D6FF")), m.range.last - m.groupValues[2].length + 1, m.range.last + 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        return ss
    }

    fun codeHighlight(code: String): SpannableStringBuilder {
        val ss = SpannableStringBuilder(code)
        val strRegex = Regex("\"([^\"\\n]*)\"|'([^'\\n]*)'")
        for (m in strRegex.findAll(code)) {
            ss.setSpan(ForegroundColorSpan(Color.parseColor("#A5D6FF")), m.range.first, m.range.last + 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        val kwRegex = Regex("\\b(package|import|class|fun|val|var|return|if|else|when|for|while|public|private|def|async|await|function|const|let|new|null|true|false|void|int|String|override)\\b")
        for (m in kwRegex.findAll(code)) {
            ss.setSpan(ForegroundColorSpan(Color.parseColor("#FF7B72")), m.range.first, m.range.last + 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        return ss
    }
}
