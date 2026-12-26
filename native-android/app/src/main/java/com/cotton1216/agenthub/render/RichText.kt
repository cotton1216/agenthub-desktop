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
    private val codeInlineRegex = Regex("`([^`\\n]+)`")
    private val linkRegex = Regex("\\[([^\\]]+)]\\(((?:https?://[^\\s)]+|</[^>]+>|/[^\\s)]+))\\)")
    private val boldRegex = Regex("\\*\\*([^*\\n]+)\\*\\*")

    /** 解析行内 **粗体**、`行内代码`、[label](url 或本地路径) 为 SpannableString */
    fun inline(text: String): SpannableStringBuilder {
        val out = SpannableStringBuilder()
        appendInlineCode(out, text)
        return out
    }

    private fun appendInlineCode(out: SpannableStringBuilder, text: String) {
        var last = 0
        for (m in codeInlineRegex.findAll(text)) {
            if (m.range.first > last) appendLinkAndBold(out, text.substring(last, m.range.first), true)
            val part = SpannableStringBuilder(m.groupValues[1])
            part.setSpan(TypefaceSpan("monospace"), 0, part.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            part.setSpan(ForegroundColorSpan(Color.parseColor("#E08A1E")), 0, part.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            out.append(part)
            last = m.range.last + 1
        }
        if (last < text.length) appendLinkAndBold(out, text.substring(last), true)
    }

    private fun appendLinkAndBold(out: SpannableStringBuilder, text: String, allowBold: Boolean) {
        var last = 0
        for (m in linkRegex.findAll(text)) {
            if (m.range.first > last) appendBoldOnly(out, text.substring(last, m.range.first), allowBold)
            val rawUrl = m.groupValues[2].trim().removePrefix("<").removeSuffix(">")
            val spanText = SpannableStringBuilder(m.groupValues[1])
            spanText.setSpan(LinkSpanObj(rawUrl), 0, spanText.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            out.append(spanText)
            last = m.range.last + 1
        }
        if (last < text.length) appendBoldOnly(out, text.substring(last), allowBold)
    }

    private fun appendBoldOnly(out: SpannableStringBuilder, text: String, allowBold: Boolean) {
        if (!allowBold) { out.append(text); return }
        var last = 0
        for (m in boldRegex.findAll(text)) {
            if (m.range.first > last) out.append(text.substring(last, m.range.first))
            val part = SpannableStringBuilder()
            appendLinkAndBold(part, m.groupValues[1], false)
            part.setSpan(StyleSpan(Typeface.BOLD), 0, part.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            out.append(part)
            last = m.range.last + 1
        }
        if (last < text.length) out.append(text.substring(last))
    }

    fun setupLinkClickable(tv: TextView) {
        tv.movementMethod = LinkMovementMethod.getInstance()
    }

    private class LinkSpanObj(private val url: String) : ClickableSpan() {
        override fun onClick(widget: View) {
            val ctx = widget.context
            try {
                if (url.startsWith("http://") || url.startsWith("https://")) {
                    ctx.startActivity(android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse(url)))
                } else {
                    val cm = ctx.getSystemService(android.content.Context.CLIPBOARD_SERVICE) as android.content.ClipboardManager
                    cm.setPrimaryClip(android.content.ClipData.newPlainText("file_path", url))
                    android.widget.Toast.makeText(ctx, "路径已复制：$url", android.widget.Toast.LENGTH_SHORT).show()
                }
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
