package com.cotton1216.agenthub.render

import android.app.Dialog
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Typeface
import android.text.method.LinkMovementMethod
import android.util.Base64
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import com.bumptech.glide.Glide
import com.cotton1216.agenthub.R
import com.cotton1216.agenthub.model.MessageItem
import com.cotton1216.agenthub.net.HubClient
import com.cotton1216.agenthub.ui.*
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap

object MessageCardBuilder {
    private val timeFmt = SimpleDateFormat("MM-dd HH:mm", Locale.CHINA)
    private val imageDataCache = ConcurrentHashMap<String, String>()
    private val bareImagePathRegex = Regex("(/[\\w./\\-()\\u4e00-\\u9fa5]+\\.(?:png|jpe?g|webp|gif))", RegexOption.IGNORE_CASE)

    fun build(ctx: android.content.Context, sessionId: String, msg: MessageItem, onChanged: () -> Unit): View {
        val container = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
        }

        if (msg.isProgress) {
            return buildProgressComposite(ctx, sessionId, msg, onChanged)
        }

        // 定时自动化统筹指令（<external_automation_run>）：收纳为浅底紧凑折叠卡，默认仅显示 2 行摘要，点击展开全文
        if (msg.isUser && msg.body.contains("<external_automation_run>")) {
            val autoInfo = AutomationParser.parse(msg.body)
            if (autoInfo != null && autoInfo.isInstruction) {
                return buildAutomationInstructionCard(ctx, msg, autoInfo)
            }
        }

        val isUser = msg.isUser
        val bubbleBg = if (isUser) ctx.colorRes(R.color.ah_user_bubble) else ctx.colorRes(R.color.ah_surface)
        val bubbleStroke = if (isUser) null else ctx.colorRes(R.color.ah_line)

        val card = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(ctx.dp(12), ctx.dp(10), ctx.dp(12), ctx.dp(10))
            background = roundBg(bubbleBg, ctx.dp(14).toFloat(), bubbleStroke, ctx.dp(1))
        }

        // 顶部 meta 行：类型胶囊 + 时间 + 分支代执行标记
        val metaRow = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val typeName = if (isUser) "你" else agentLabel(agentTypeCache[sessionId] ?: "agent")
        if (isUser) {
            metaRow.addView(ctx.makePill("我", ctx.withAlpha(ctx.colorRes(R.color.ah_accent), 32), ctx.colorRes(R.color.ah_accent)))
        } else {
            val (dot, textC) = agentPillColors(agentTypeCache[sessionId] ?: "codex")
            metaRow.addView(ctx.makePill(typeName, ctx.withAlpha(dot, 34), textC))
        }
        if (msg.forked) {
            metaRow.addView(ctx.makePill("分支执行·桌面可见", ctx.withAlpha(Color.parseColor("#F59E0B"), 42), Color.parseColor("#B45309")), layoutParams().apply { marginStart = ctx.dp(6) })
        }
        val timeTv = TextView(ctx).apply {
            text = if (msg.at > 0) timeFmt.format(Date(msg.at)) else ""
            textSize = 11f
            setTextColor(ctx.colorRes(R.color.ah_muted))
        }
        metaRow.addView(timeTv, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
            gravity = Gravity.END
        })
        card.addView(metaRow)

        // 正文块
        val bodyCol = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }
        // 自动生成的附件占位文本（如纯图片时的 [图片] xxx.png）不再重复显示成文字行
        val nonEmptyLines = msg.body.lines().map { it.trim() }.filter { it.isNotEmpty() }
        val onlyPlaceholderText = nonEmptyLines.isNotEmpty() && nonEmptyLines.all { it.startsWith("[图片] ") || it.startsWith("[文件] ") }
        val effectiveBody = if (onlyPlaceholderText) "" else msg.body
        if (effectiveBody.isNotBlank()) {
            renderBlocks(ctx, sessionId, bodyCol, effectiveBody, msg.images, onChanged)
        } else {
            for (src in msg.images) {
                bodyCol.addView(buildImageView(ctx, sessionId, src), vmatchWrap(top = ctx.dp(6), bottom = ctx.dp(4)))
            }
        }
        card.addView(bodyCol, vmatchWrap(top = ctx.dp(6)))

        // 非图片附件渲染为文件卡片（PDF/Excel/PPT/Word/ZIP 等）
        val nonImageFiles = msg.files.filter { !isImageFileName(it.name, it.mime) }
        for (f in nonImageFiles) {
            card.addView(buildFileCard(ctx, f), vmatchWrap(top = ctx.dp(6), bottom = ctx.dp(2)))
        }

        if (isUser) {
            val lp = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
            lp.setMargins(ctx.dp(20), ctx.dp(4), ctx.dp(4), ctx.dp(4))
            container.addView(card, lp)
        } else {
            val lp = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
            lp.setMargins(ctx.dp(4), ctx.dp(4), ctx.dp(20), ctx.dp(4))
            container.addView(card, lp)
        }
        return container
    }

    private val agentTypeCache = ConcurrentHashMap<String, String>()
    fun setAgentType(sessionId: String, type: String) { agentTypeCache[sessionId] = type }


    private fun buildProgressComposite(ctx: android.content.Context, sessionId: String, msg: MessageItem, onChanged: () -> Unit): View {
        val outer = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }
        val running = msg.status == "running"
        val statusText = when (msg.status) {
            "running" -> "正在执行…"
            "interrupted" -> "已打断"
            "failed" -> "执行异常"
            else -> "执行完成"
        }
        val card = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(ctx.dp(11), ctx.dp(8), ctx.dp(11), ctx.dp(8))
            background = roundBg(ctx.colorRes(R.color.ah_surface_2), ctx.dp(12).toFloat())
        }
        val header = LinearLayout(ctx).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
        val statusTitle = TextView(ctx).apply {
            val toolHint = if (running && msg.runningTool.isNotEmpty()) " · ${msg.runningTool}" else ""
            text = "${if (running) "⚡" else "✓"} $statusText" + (if (msg.steps.isNotEmpty()) " · ${msg.steps.size} 步" else "") + toolHint
            textSize = 12.5f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(if (running) ctx.colorRes(R.color.ah_accent) else ctx.colorRes(R.color.ah_muted))
        }
        header.addView(statusTitle, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))

        val stepsBox = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
        }
        val toggleTv = TextView(ctx).apply {
            text = "展开步骤"
            textSize = 11.5f
            setTextColor(ctx.colorRes(R.color.ah_accent))
            visibility = if (msg.steps.isNotEmpty()) View.VISIBLE else View.GONE
            setPadding(ctx.dp(8), ctx.dp(2), 0, ctx.dp(2))
        }
        header.addView(toggleTv)
        card.addView(header)

        // 步骤列表默认收起，点击展开后按结构化 {name, title} 渲染，不铺原始 shell 命令长串
        for (st in msg.steps) {
            val row = LinearLayout(ctx).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.TOP }
            val icon = TextView(ctx).apply {
                text = if (st.status == "done") "✓" else "●"
                textSize = 11.5f
                setTextColor(if (st.status == "done") Color.parseColor("#22C55E") else ctx.colorRes(R.color.ah_accent))
            }
            row.addView(icon, LinearLayout.LayoutParams(ctx.dp(16), ViewGroup.LayoutParams.WRAP_CONTENT))
            val label = TextView(ctx).apply {
                val prefix = if (st.name.isNotEmpty()) "${st.name}  " else ""
                text = "$prefix${st.title}"
                textSize = 12f
                maxLines = 3
                ellipsize = android.text.TextUtils.TruncateAt.END
                setLineSpacing(0f, 1.15f)
                setTextColor(ctx.colorRes(R.color.ah_text))
            }
            row.addView(label, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            stepsBox.addView(row, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                topMargin = ctx.dp(5)
            })
        }
        card.addView(stepsBox)
        card.setOnClickListener {
            if (msg.steps.isEmpty()) return@setOnClickListener
            val show = stepsBox.visibility != View.VISIBLE
            stepsBox.visibility = if (show) View.VISIBLE else View.GONE
            toggleTv.text = if (show) "收起步骤" else "展开步骤"
        }
        outer.addView(card, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            setMargins(ctx.dp(8), ctx.dp(4), ctx.dp(8), ctx.dp(4))
        })

        // 模型已产出的正式回复正文：单独用完整 Markdown 富文本渲染（粗体/代码/列表/表格全部生效）
        val replyText = msg.currentText.ifBlank { fallbackProgressText(msg.body) }
        if (replyText.isNotBlank()) {
            val bodyCard = LinearLayout(ctx).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(ctx.dp(12), ctx.dp(10), ctx.dp(12), ctx.dp(10))
                background = roundBg(ctx.colorRes(R.color.ah_surface), ctx.dp(14).toFloat(), ctx.colorRes(R.color.ah_line), ctx.dp(1))
            }
            renderBlocks(ctx, sessionId, bodyCard, replyText, msg.images, onChanged)
            outer.addView(bodyCard, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                setMargins(ctx.dp(8), ctx.dp(4), ctx.dp(20), ctx.dp(6))
            })
        }
        return outer
    }

    /** 兜底：旧数据无 meta.currentText 时，剔除原始工具命令行与尾部同步提示后尽量还原正文 */
    private fun fallbackProgressText(raw: String): String {
        if (raw.isBlank()) return ""
        val kept = raw.replace("\r\n", "\n").lines().filter { line ->
            val t = line.trim()
            !t.startsWith("> Command ") && !t.startsWith("> Command'") &&
                !(t.startsWith("- ") && (t.contains("`Bash`") || t.contains("`Read`") || t.contains("`Edit`") || t.startsWith("- ✓") || t.startsWith("- ●"))) &&
                t != "---" && !t.startsWith("*实时同步中")
        }
        return kept.joinToString("\n").trim()
    }

    fun renderBlocks(ctx: android.content.Context, sessionId: String, parent: LinearLayout, body: String, extraImages: List<String> = emptyList(), onChanged: () -> Unit = {}) {
        val blocks = MarkdownParser.parse(body)
        for (b in blocks) {
            when (b) {
                is MdBlock.Heading -> {
                    parent.addView(TextView(ctx).apply {
                        text = RichText.inline(b.text)
                        textSize = when (b.level) { 1 -> 20f; 2 -> 17f; 3 -> 15.5f; else -> 14.5f }
                        setTypeface(typeface, Typeface.BOLD)
                        setTextColor(ctx.colorRes(R.color.ah_text))
                        setPadding(0, ctx.dp(4), 0, ctx.dp(4))
                    }, vmatchWrap(bottom = ctx.dp(2)))
                }
                is MdBlock.Paragraph -> {
                    parent.addView(TextView(ctx).apply {
                        text = RichText.inline(b.text)
                        textSize = 14.5f
                        setLineSpacing(ctx.dp(3).toFloat(), 1.0f)
                        setTextColor(ctx.colorRes(R.color.ah_text))
                        setTextIsSelectable(true)
                        RichText.setupLinkClickable(this)
                    }, vmatchWrap(top = ctx.dp(2), bottom = ctx.dp(2)))
                }
                is MdBlock.Bullets -> {
                    val listBox = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }
                    b.items.forEachIndexed { idx, item ->
                        val itemRow = LinearLayout(ctx).apply {
                            orientation = LinearLayout.HORIZONTAL
                            gravity = Gravity.TOP
                        }
                        itemRow.addView(TextView(ctx).apply {
                            text = if (b.ordered) "${idx + 1}." else "•"
                            textSize = 13.5f
                            setTypeface(typeface, if (b.ordered) android.graphics.Typeface.BOLD else android.graphics.Typeface.NORMAL)
                            setTextColor(if (b.ordered) ctx.colorRes(R.color.ah_accent) else ctx.colorRes(R.color.ah_muted))
                        }, LinearLayout.LayoutParams(ctx.dp(if (b.ordered) 22 else 16), ViewGroup.LayoutParams.WRAP_CONTENT))
                        itemRow.addView(TextView(ctx).apply {
                            text = RichText.inline(item)
                            textSize = 13.5f
                            setLineSpacing(0f, 1.15f)
                            setTextColor(ctx.colorRes(R.color.ah_text))
                        }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
                        listBox.addView(itemRow, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                            topMargin = ctx.dp(3)
                        })
                    }
                    parent.addView(listBox, vmatchWrap(top = ctx.dp(2), bottom = ctx.dp(4), left = ctx.dp(4)))
                }
                is MdBlock.Table -> parent.addView(buildMarkdownTable(ctx, b), vmatchWrap(top = ctx.dp(6), bottom = ctx.dp(6)))
                is MdBlock.ProgressBar -> parent.addView(buildNativeProgressBar(ctx, b.percent), vmatchWrap(top = ctx.dp(4), bottom = ctx.dp(4)))
                is MdBlock.Quote -> {
                    val row = LinearLayout(ctx).apply { orientation = LinearLayout.HORIZONTAL }
                    val bar = View(ctx).apply { setBackgroundColor(ctx.colorRes(R.color.ah_accent)) }
                    row.addView(bar, LinearLayout.LayoutParams(ctx.dp(3), ViewGroup.LayoutParams.MATCH_PARENT))
                    row.addView(TextView(ctx).apply {
                        text = RichText.inline(b.lines.joinToString("\n"))
                        textSize = 13.5f
                        setTextColor(ctx.colorRes(R.color.ah_muted))
                        setPadding(ctx.dp(8), ctx.dp(2), 0, ctx.dp(2))
                    }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
                    parent.addView(row, vmatchWrap(top = ctx.dp(4), bottom = ctx.dp(4)))
                }
                is MdBlock.Code -> parent.addView(codeCard(ctx, b.lang.ifEmpty { "code" }, RichText.codeHighlight(b.code)), vmatchWrap(top = ctx.dp(5), bottom = ctx.dp(5)))
                is MdBlock.XmlBlock -> parent.addView(codeCard(ctx, "XML", RichText.highlightXml(b.xml)), vmatchWrap(top = ctx.dp(5), bottom = ctx.dp(5)))
                is MdBlock.Image -> parent.addView(buildImageView(ctx, sessionId, b.src), vmatchWrap(top = ctx.dp(6), bottom = ctx.dp(6)))
                is MdBlock.Automation -> parent.addView(buildAutomationCard(ctx, sessionId, b.info), vmatchWrap(top = ctx.dp(4), bottom = ctx.dp(4)))
                is MdBlock.Space -> parent.addView(View(ctx), LinearLayout.LayoutParams(1, ctx.dp(b.dp)))
            }
        }

        // 额外内联图片画廊（meta.images）
        for (src in extraImages) {
            parent.addView(buildImageView(ctx, sessionId, src), vmatchWrap(top = ctx.dp(6), bottom = ctx.dp(4)))
        }

        // 正文纯文本里提到的本机图片路径（未被 Markdown 图片语法覆盖时）
        val mdCovered = blocks.filterIsInstance<MdBlock.Image>().map { it.src }.toSet()
        val barePaths = bareImagePathRegex.findAll(body).map { it.groupValues[1] }.distinct().filter { it !in mdCovered }.toList()
        for (p in barePaths.take(4)) {
            parent.addView(buildImageView(ctx, sessionId, p), vmatchWrap(top = ctx.dp(6), bottom = ctx.dp(4)))
        }
    }

    private fun copyToClipboard(ctx: android.content.Context, label: String, text: String) {
        val cm = ctx.getSystemService(android.content.Context.CLIPBOARD_SERVICE) as android.content.ClipboardManager
        cm.setPrimaryClip(android.content.ClipData.newPlainText(label, text))
        Toast.makeText(ctx, "已复制", Toast.LENGTH_SHORT).show()
    }

    private fun codeCard(ctx: android.content.Context, langLabel: String, styled: CharSequence): View {
        val rawText = styled.toString()
        val box = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            background = roundBg(ctx.codeBgColor(), ctx.dp(10).toFloat())
            setPadding(ctx.dp(10), ctx.dp(6), ctx.dp(10), ctx.dp(8))
        }
        val bar = LinearLayout(ctx).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
        bar.addView(TextView(ctx).apply {
            text = langLabel
            textSize = 11f
            setTextColor(Color.parseColor("#9DA7B3"))
        }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        bar.addView(TextView(ctx).apply {
            text = "复制"
            textSize = 11f
            setTextColor(Color.parseColor("#79C0FF"))
            setPadding(ctx.dp(8), ctx.dp(2), ctx.dp(4), ctx.dp(2))
            setOnClickListener { copyToClipboard(ctx, langLabel, rawText) }
        })
        box.addView(bar)

        val hsv = HorizontalScrollView(ctx).apply { isHorizontalScrollBarEnabled = false }
        val codeTv = TextView(ctx).apply {
            text = styled
            typeface = Typeface.MONOSPACE
            textSize = 12f
            setTextColor(ctx.codeTextColor())
            setPadding(0, ctx.dp(6), 0, 0)
            setTextIsSelectable(true)
        }
        hsv.addView(codeTv)
        box.addView(hsv)
        return box
    }

    private fun buildAutomationCard(ctx: android.content.Context, sessionId: String, info: AutomationInfo): View {
        val accent = if (info.isInstruction) Color.parseColor("#8B5CF6") else ctx.colorRes(R.color.ah_accent)
        val card = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(ctx.dp(10), ctx.dp(8), ctx.dp(10), ctx.dp(8))
            background = roundBg(ctx.withAlpha(accent, 18), ctx.dp(10).toFloat(), ctx.withAlpha(accent, 90), ctx.dp(1))
        }
        val head = LinearLayout(ctx).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
        head.addView(ctx.makePill(if (info.isInstruction) "自动规划指令" else "自动规划", ctx.withAlpha(accent, 40), accent))
        if (info.decision.isNotEmpty()) {
            val isNotify = info.decision == "NOTIFY"
            val pillC = if (isNotify) Color.parseColor("#2F6BFF") else Color.parseColor("#6B7280")
            val label = if (isNotify) "需通知" else "静默"
            head.addView(ctx.makePill(label, ctx.withAlpha(pillC, 36), pillC), layoutParams().apply { marginStart = ctx.dp(6) })
        }
        card.addView(head)
        renderBlocks(ctx, sessionId, card, info.body, emptyList())
        return card
    }

    private fun buildImageView(ctx: android.content.Context, sessionId: String, src: String): View {
        val frame = FrameLayout(ctx)
        val iv = ImageView(ctx).apply {
            adjustViewBounds = true
            scaleType = ImageView.ScaleType.FIT_START
            background = roundBg(ctx.colorRes(R.color.ah_surface_2), ctx.dp(8).toFloat())
        }
        val loading = TextView(ctx).apply {
            text = "图片加载中…"
            textSize = 12f
            setTextColor(ctx.colorRes(R.color.ah_muted))
            setPadding(ctx.dp(12), ctx.dp(16), ctx.dp(12), ctx.dp(16))
        }
        frame.addView(loading)
        frame.addView(iv, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))

        when {
            src.startsWith("data:image/") -> {
                val bmp = decodeDataUrl(src)
                if (bmp != null) { iv.setImageBitmap(bmp); loading.visibility = View.GONE }
            }
            src.startsWith("http://") || src.startsWith("https://") -> {
                iv.layoutParams = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ctx.dp(180))
                Glide.with(iv).load(src).fitCenter().into(iv)
                loading.visibility = View.GONE
            }
            else -> {
                // 本机路径通过 RPC 拉 dataUrl
                val cacheKey = "$sessionId:$src"
                val cached = imageDataCache[cacheKey]
                if (cached != null) {
                    val bmp = decodeDataUrl(cached)
                    if (bmp != null) { iv.setImageBitmap(bmp); loading.visibility = View.GONE }
                } else {
                    HubClient.get(ctx).rpc("mwAgentSessionImage", JSONObject().put("src", src).put("sessionId", sessionId)) { res ->
                        val dataUrl = res.getOrNull()?.optString("dataUrl").orEmpty()
                        if (dataUrl.startsWith("data:image/")) {
                            imageDataCache[cacheKey] = dataUrl
                            val bmp = decodeDataUrl(dataUrl)
                            if (bmp != null) {
                                iv.setImageBitmap(bmp)
                                loading.visibility = View.GONE
                            } else { loading.text = "图片解码失败" }
                        } else {
                            loading.text = "图片暂不可用（点击重试）"
                            loading.setOnClickListener { iv.post { } }
                        }
                    }
                }
            }
        }

        iv.setOnClickListener {
            val drawable = iv.drawable ?: return@setOnClickListener
            showLightbox(ctx, drawable)
        }
        frame.setOnClickListener { iv.callOnClick() }
        return frame
    }

    private fun decodeDataUrl(dataUrl: String): Bitmap? = try {
        val idx = dataUrl.indexOf("base64,")
        if (idx < 0) null else {
            val bytes = Base64.decode(dataUrl.substring(idx + 7), Base64.DEFAULT)
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
        }
    } catch (_: Exception) { null }

    private fun showLightbox(ctx: android.content.Context, drawable: android.graphics.drawable.Drawable) {
        val dialog = Dialog(ctx, android.R.style.Theme_Black_NoTitleBar_Fullscreen)
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE)
        val iv = ImageView(ctx).apply {
            setImageDrawable(drawable)
            scaleType = ImageView.ScaleType.FIT_CENTER
            setBackgroundColor(Color.BLACK)
            setOnClickListener { dialog.dismiss() }
        }
        dialog.setContentView(iv)
        dialog.show()
    }

    private fun buildFileCard(ctx: android.content.Context, f: com.cotton1216.agenthub.model.MessageFile): View {
        val (tagText, tagBg, tagFg) = fileBadgeStyle(f.name)
        val card = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(ctx.dp(10), ctx.dp(9), ctx.dp(12), ctx.dp(9))
            background = roundBg(ctx.colorRes(R.color.ah_surface), ctx.dp(10).toFloat(), ctx.colorRes(R.color.ah_line), ctx.dp(1))
        }
        card.addView(TextView(ctx).apply {
            text = tagText
            textSize = 11f
            setTypeface(typeface, android.graphics.Typeface.BOLD)
            setTextColor(tagFg)
            gravity = Gravity.CENTER
            background = roundBg(tagBg, ctx.dp(7).toFloat())
        }, LinearLayout.LayoutParams(ctx.dp(42), ctx.dp(42)))

        val info = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }
        info.addView(TextView(ctx).apply {
            text = f.name
            textSize = 13.5f
            setTypeface(typeface, android.graphics.Typeface.BOLD)
            setSingleLine(true)
            ellipsize = android.text.TextUtils.TruncateAt.END
            setTextColor(ctx.colorRes(R.color.ah_text))
        })
        info.addView(TextView(ctx).apply {
            text = formatFileSize(f.size)
            textSize = 11.5f
            setTextColor(ctx.colorRes(R.color.ah_muted))
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = ctx.dp(2) })
        card.addView(info, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = ctx.dp(10) })

        card.setOnClickListener {
            android.app.AlertDialog.Builder(ctx)
                .setTitle(f.name)
                .setMessage("大小：${formatFileSize(f.size)}\n已保存到电脑：\n${f.path}")
                .setPositiveButton("复制路径") { _, _ ->
                    val cm = ctx.getSystemService(android.content.Context.CLIPBOARD_SERVICE) as android.content.ClipboardManager
                    cm.setPrimaryClip(android.content.ClipData.newPlainText("file path", f.path))
                    Toast.makeText(ctx, "路径已复制", Toast.LENGTH_SHORT).show()
                }
                .setNegativeButton("关闭", null)
                .show()
        }
        return card
    }


    private fun buildMarkdownTable(ctx: android.content.Context, b: MdBlock.Table): View {
        val outer = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            background = roundBg(ctx.colorRes(R.color.ah_surface), ctx.dp(10).toFloat(), ctx.colorRes(R.color.ah_line), ctx.dp(1))
        }
        val hsv = android.widget.HorizontalScrollView(ctx).apply { isHorizontalScrollBarEnabled = false }
        val table = android.widget.TableLayout(ctx).apply {
            isStretchAllColumns = false
            setPadding(0, ctx.dp(2), 0, ctx.dp(2))
        }

        fun makeCell(cellText: String, align: Int, isHeader: Boolean, zebraEven: Boolean): TextView = TextView(ctx).apply {
            text = RichText.inline(cellText)
            textSize = 12.5f
            maxWidth = ctx.dp(240)
            gravity = when (align) {
                1 -> Gravity.CENTER
                2 -> Gravity.END or Gravity.CENTER_VERTICAL
                else -> Gravity.START or Gravity.CENTER_VERTICAL
            }
            setPadding(ctx.dp(10), ctx.dp(8), ctx.dp(10), ctx.dp(8))
            setTextColor(if (isHeader) ctx.colorRes(R.color.ah_accent) else ctx.colorRes(R.color.ah_text))
            if (isHeader) setTypeface(typeface, android.graphics.Typeface.BOLD)
            setBackgroundColor(
                when {
                    isHeader -> if (ctx.isNight()) ctx.colorRes(R.color.ah_surface_2) else android.graphics.Color.parseColor("#EEF3FF")
                    zebraEven -> ctx.colorRes(R.color.ah_surface)
                    else -> if (ctx.isNight()) ctx.colorRes(R.color.ah_surface) else android.graphics.Color.parseColor("#F8FAFC")
                }
            )
        }

        val headRow = android.widget.TableRow(ctx)
        b.headers.forEachIndexed { idx, h ->
            headRow.addView(makeCell(h, b.aligns.getOrNull(idx) ?: 0, true, true))
        }
        table.addView(headRow)

        val headDivider = View(ctx).apply { setBackgroundColor(ctx.colorRes(R.color.ah_accent)) }
        table.addView(headDivider, android.widget.TableLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, maxOf(2, (ctx.resources.displayMetrics.density).toInt())))

        b.rows.forEachIndexed { rIdx, rowCells ->
            val tr = android.widget.TableRow(ctx)
            for (c in 0 until b.headers.size) {
                tr.addView(makeCell(rowCells.getOrNull(c).orEmpty(), b.aligns.getOrNull(c) ?: 0, false, rIdx % 2 == 0))
            }
            table.addView(tr)
            if (rIdx < b.rows.lastIndex) {
                val sep = View(ctx).apply { setBackgroundColor(ctx.colorRes(R.color.ah_line)) }
                table.addView(sep, android.widget.TableLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, maxOf(1, (ctx.resources.displayMetrics.density * 0.6f).toInt())))
            }
        }
        hsv.addView(table)
        outer.addView(hsv)
        return outer
    }

    private fun buildNativeProgressBar(ctx: android.content.Context, percent: Int): View {
        val wrap = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(ctx.dp(2), ctx.dp(4), ctx.dp(2), ctx.dp(4))
        }
        val trackHeight = ctx.dp(10)
        val track = android.widget.FrameLayout(ctx).apply {
            background = roundBg(ctx.colorRes(R.color.ah_surface_2), ctx.dp(6).toFloat())
        }
        val fill = View(ctx).apply {
            background = roundBg(ctx.colorRes(R.color.ah_accent), ctx.dp(6).toFloat())
        }
        track.addView(fill, android.widget.FrameLayout.LayoutParams(0, trackHeight))
        track.post {
            val w = (track.width * percent / 100f).toInt().coerceIn(0, track.width)
            (fill.layoutParams as android.widget.FrameLayout.LayoutParams).width = w
            fill.requestLayout()
        }
        wrap.addView(track, LinearLayout.LayoutParams(0, trackHeight, 1f))
        wrap.addView(TextView(ctx).apply {
            text = "$percent%"
            textSize = 12.5f
            setTypeface(typeface, android.graphics.Typeface.BOLD)
            setTextColor(ctx.colorRes(R.color.ah_accent))
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            marginStart = ctx.dp(10)
        })
        return wrap
    }


    private fun buildAutomationInstructionCard(ctx: android.content.Context, msg: MessageItem, info: AutomationInfo): View {
        val outer = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }
        val card = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(ctx.dp(10), ctx.dp(8), ctx.dp(10), ctx.dp(8))
            background = roundBg(ctx.colorRes(R.color.ah_surface_2), ctx.dp(12).toFloat(), ctx.colorRes(R.color.ah_line), ctx.dp(1))
        }
        val head = LinearLayout(ctx).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
        val purple = Color.parseColor("#8B5CF6")
        head.addView(ctx.makePill("定时统筹指令", ctx.withAlpha(purple, 36), purple))
        val timeTv = TextView(ctx).apply {
            text = if (msg.at > 0) timeFmt.format(Date(msg.at)) else ""
            textSize = 11f
            setTextColor(ctx.colorRes(R.color.ah_muted))
        }
        head.addView(timeTv, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
            marginStart = ctx.dp(8); gravity = Gravity.CENTER_VERTICAL
        })
        val toggleTv = TextView(ctx).apply {
            text = "展开"
            textSize = 11.5f
            setTextColor(ctx.colorRes(R.color.ah_accent))
        }
        head.addView(toggleTv)
        card.addView(head)

        val bodyTv = TextView(ctx).apply {
            text = info.body
            textSize = 12.5f
            maxLines = 2
            ellipsize = android.text.TextUtils.TruncateAt.END
            setLineSpacing(0f, 1.2f)
            setTextColor(ctx.colorRes(R.color.ah_text))
        }
        card.addView(bodyTv, vmatchWrap(top = ctx.dp(6)))

        var expanded = false
        card.setOnClickListener {
            expanded = !expanded
            bodyTv.maxLines = if (expanded) 1000 else 2
            bodyTv.ellipsize = if (expanded) null else android.text.TextUtils.TruncateAt.END
            toggleTv.text = if (expanded) "收起" else "展开"
        }
        outer.addView(card, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            setMargins(ctx.dp(4), ctx.dp(4), ctx.dp(36), ctx.dp(4))
        })
        return outer
    }

}
