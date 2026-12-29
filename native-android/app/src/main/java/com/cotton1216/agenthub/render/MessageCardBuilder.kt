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

    /** 跨列表重绘保留的展开状态集合（key 为消息稳定标识），避免后台刷新重建 View 后被自动折叠 */
    private val expandedCards = ConcurrentHashMap.newKeySet<String>()
    private fun stableMsgKey(sessionId: String, msg: MessageItem): String {
        val base = msg.id.ifBlank {
            if (msg.seq > 0) "seq${msg.seq}" else "${msg.at}:${msg.role}:${msg.body.hashCode()}"
        }
        return "$sessionId:$base"
    }

    private val imageDataCache = ConcurrentHashMap<String, String>()
    /** 会话内全部可预览图片的有序去重列表，供点开大图后左右滑动切换 */
    private val sessionGallerySources = ConcurrentHashMap<String, List<String>>()

    private fun bareImagePathsOf(body: String): List<String> {
        val bodyWithoutLinks = body.replace(Regex("""!?\[[^\]]*]\([^)]*\)"""), "")
        val mdCovered = MarkdownParser.parse(body).filterIsInstance<MdBlock.Image>().map { it.src }.toSet()
        return bareImagePathRegex.findAll(bodyWithoutLinks).map { it.groupValues[1] }.distinct().filter { it !in mdCovered }.toList()
    }

    private fun extractImageSources(m: MessageItem): List<String> {
        val out = ArrayList<String>()
        fun add(s: String?) {
            val v = s?.trim().orEmpty()
            if (v.isNotEmpty() && v !in out) out.add(v)
        }
        MarkdownParser.parse(m.body).forEach { if (it is MdBlock.Image) add(it.src) }
        m.images.forEach { add(it) }
        bareImagePathsOf(m.body).forEach { add(it) }
        return out
    }

    /** 会话详情每次渲染前同步当前已加载消息的图片画廊集合 */
    fun updateSessionGallery(sessionId: String, messages: List<MessageItem>) {
        val out = ArrayList<String>()
        for (m in messages) for (s in extractImageSources(m)) if (s !in out) out.add(s)
        sessionGallerySources[sessionId] = out
    }
    private val bareImagePathRegex = Regex("(/[\\w./\\-()\\u4e00-\\u9fa5]+\\.(?:png|jpe?g|webp|gif))", RegexOption.IGNORE_CASE)
    /** 上限宽度容器：短消息按内容自然收缩；长文本在 AT_MOST cap 下自然撑满可用宽度 */
    private class MaxWidthLinearLayout(ctx: android.content.Context, private val maxWidthPx: Int) : LinearLayout(ctx) {
        override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
            val specSize = MeasureSpec.getSize(widthMeasureSpec)
            val cap = if (specSize <= 0) maxWidthPx else minOf(specSize, maxWidthPx)
            super.onMeasure(MeasureSpec.makeMeasureSpec(cap, MeasureSpec.AT_MOST), heightMeasureSpec)
        }
    }

    private fun chatAvatar(ctx: android.content.Context, isUser: Boolean, sessionId: String): View {
        val size = ctx.dp(36)
        if (!isUser) {
            val logoRes = agentLogoRes(agentTypeCache[sessionId] ?: "codex")
            if (logoRes != 0) {
                return android.widget.ImageView(ctx).apply {
                    setImageResource(logoRes)
                    scaleType = android.widget.ImageView.ScaleType.FIT_CENTER
                    layoutParams = LinearLayout.LayoutParams(size, size)
                }
            }
        }
        return TextView(ctx).apply {
            text = if (isUser) "我" else agentAvatarChar(agentTypeCache[sessionId] ?: "codex")
            gravity = Gravity.CENTER
            textSize = 13f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(Color.WHITE)
            val bg = android.graphics.drawable.GradientDrawable().apply {
                shape = android.graphics.drawable.GradientDrawable.OVAL
                setColor(if (isUser) ctx.colorRes(R.color.ah_accent) else agentAvatarColor(agentTypeCache[sessionId] ?: "codex"))
            }
            background = bg
            layoutParams = LinearLayout.LayoutParams(size, size)
        }
    }


    private fun bubbleDrawable(ctx: android.content.Context, color: Int, isUser: Boolean): android.graphics.drawable.GradientDrawable {
        val r = ctx.dp(14).toFloat()
        val small = ctx.dp(4).toFloat()
        return android.graphics.drawable.GradientDrawable().apply {
            setColor(color)
            // 顺序：左上, 右上, 右下, 左下（小尾巴角朝向头像一侧）
            cornerRadii = if (isUser) floatArrayOf(r, r, small, small, r, r, r, r)
                          else floatArrayOf(small, small, r, r, r, r, r, r)
        }
    }

    private fun screenBubbleMax(ctx: android.content.Context): Int {
        val screenW = ctx.resources.displayMetrics.widthPixels
        // 头像 36dp + 左右边距约 38dp 之外全部留给气泡列，长内容可撑满头像旁父容器宽度
        return (screenW - ctx.dp(76)).coerceAtLeast(ctx.dp(200))
    }

    /** 把气泡与 meta（名字+时间）包装为左右对齐行；meta 在气泡上方 wrap_content，不会撑大气泡 */
    private fun wrapInAvatarRow(ctx: android.content.Context, card: View, isUser: Boolean, sessionId: String, metaText: String, metaTime: String, trailing: TextView? = null, actionBar: View? = null): View {
        val row = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.TOP
        }
        val avatar = chatAvatar(ctx, isUser, sessionId)
        val metaRow = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = if (isUser) Gravity.END else Gravity.START
        }
        val accent = ctx.colorRes(R.color.ah_accent)
        metaRow.addView(TextView(ctx).apply {
            text = metaText
            textSize = 11.5f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(if (isUser) accent else ctx.colorRes(R.color.ah_muted))
        })
        if (metaTime.isNotEmpty()) {
            metaRow.addView(TextView(ctx).apply {
                text = metaTime
                textSize = 11f
                setTextColor(ctx.colorRes(R.color.ah_muted))
                setPadding(ctx.dp(6), 0, 0, 0)
            })
        }
        if (trailing != null) {
            metaRow.addView(trailing, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                marginStart = ctx.dp(10)
            })
        }

        val maxColW = screenBubbleMax(ctx)
        // 带 maxWidth 的包装容器承载 metaRow + card，宽度随内容收缩
        val outerCol = MaxWidthLinearLayout(ctx, maxColW).apply {
            orientation = LinearLayout.VERTICAL
            addView(metaRow, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = ctx.dp(3)
                gravity = if (isUser) Gravity.END else Gravity.START
            })
            addView(card, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
                gravity = if (isUser) Gravity.END else Gravity.START
            })
            if (actionBar != null) {
                addView(actionBar, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
                    gravity = if (isUser) Gravity.END else Gravity.START
                    topMargin = ctx.dp(2)
                })
            }
        }

        if (isUser) {
            row.addView(View(ctx), LinearLayout.LayoutParams(0, 1, 1f))
            row.addView(outerCol, wrapWrap(left = ctx.dp(14), right = ctx.dp(8)))
            row.addView(avatar)
        } else {
            row.addView(avatar)
            row.addView(outerCol, wrapWrap(left = ctx.dp(8), right = ctx.dp(14)))
            row.addView(View(ctx), LinearLayout.LayoutParams(0, 1, 1f))
        }
        return row
    }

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
                return buildAutomationInstructionCard(ctx, sessionId, msg, autoInfo)
            }
        }

        val isUser = msg.isUser
        val bubbleBg = if (isUser) {
            ctx.colorRes(R.color.ah_user_bubble)
        } else {
            ctx.colorRes(R.color.ah_surface)
        }

        val card = MaxWidthLinearLayout(ctx, screenBubbleMax(ctx)).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(ctx.dp(11), ctx.dp(9), ctx.dp(11), ctx.dp(9))
            background = bubbleDrawable(ctx, bubbleBg, isUser)
        }

        val originText = when (msg.kind) {
            "handoff-in" -> "交接自「${msg.fromLabel.ifEmpty { "来源会话" }}」"
            "handoff" -> "发送至「${msg.targetLabel.ifEmpty { "目标智能体" }}」"
            "receipt" -> "来自「${msg.targetLabel.ifEmpty { "交接回执" }}」"
            else -> ""
        }
        if (originText.isNotEmpty()) {
            val originSource = if (msg.kind == "handoff-in" && msg.fromAgentType.isNotEmpty()) agentLabel(msg.fromAgentType) + " · " else ""
            val originTv = TextView(ctx).apply {
                text = originSource + originText
                textSize = 11.5f
                setTypeface(typeface, Typeface.BOLD)
                setTextColor(ctx.colorRes(R.color.ah_accent))
                setPadding(0, 0, 0, ctx.dp(4))
            }
            card.addView(originTv, wrapWrap(bottom = ctx.dp(2)))
        }

        if (msg.forked) {
            val forkTag = TextView(ctx).apply {
                text = "分支执行 · 桌面可见"
                textSize = 10.5f
                setTextColor(if (ctx.isNight()) Color.parseColor("#FBBF24") else Color.parseColor("#B45309"))
                setPadding(0, 0, 0, ctx.dp(4))
            }
            card.addView(forkTag, wrapWrap(bottom = ctx.dp(2)))
        }

        // 正文块
        val bodyCol = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }
        val nonEmptyLines = msg.body.lines().map { it.trim() }.filter { it.isNotEmpty() }
        val onlyPlaceholderText = nonEmptyLines.isNotEmpty() && nonEmptyLines.all { it.startsWith("[图片] ") || it.startsWith("[文件] ") }
        val effectiveBody = if (onlyPlaceholderText) "" else msg.body
        if (effectiveBody.isNotBlank()) {
            renderBlocks(ctx, sessionId, bodyCol, effectiveBody, msg.images, onChanged, onLongPressBlock = { anchor -> MessageActionHelper.showMenu(ctx, anchor, cleanCopyText(msg)) })
        } else {
            for (src in msg.images) {
                bodyCol.addView(buildImageView(ctx, sessionId, src), imageWrap(ctx, top = ctx.dp(2)))
            }
        }
        card.addView(bodyCol, wrapWrap())

        val nonImageFiles = msg.files.filter { !isImageFileName(it.name, it.mime) }
        for (f in nonImageFiles) {
            card.addView(buildFileCard(ctx, f), wrapWrap(top = ctx.dp(6), bottom = ctx.dp(2)))
        }

        val msgText = cleanCopyText(msg)
        val onMsgLongPress: (View) -> Unit = { anchor -> MessageActionHelper.showMenu(ctx, anchor, msgText) }
        card.setOnLongClickListener { onMsgLongPress(it); true }

        val metaName = if (isUser) "我" else agentLabel(agentTypeCache[sessionId] ?: "codex")
        val metaTime = if (msg.at > 0 && !msg.timeApprox) timeFmt.format(Date(msg.at)) else ""
        val ttsTag = sessionId + ":" + msg.at + ":" + msg.body.hashCode()
        val actionBar = MessageActionHelper.buildInlineActionBar(ctx, msgText, ttsTag)
        val row = wrapInAvatarRow(ctx, card, isUser, sessionId, metaName, metaTime, actionBar = actionBar)
        row.setPadding(0, ctx.dp(3), 0, ctx.dp(3))
        row.setOnLongClickListener { onMsgLongPress(it); true }
        return row
    }

    private val agentTypeCache = ConcurrentHashMap<String, String>()
    fun setAgentType(sessionId: String, type: String) { agentTypeCache[sessionId] = type }


    /** 复制/分享/朗读用正文：自动化消息取解析后的正文而非 <heartbeat> 原始 XML */
    private fun cleanCopyText(msg: MessageItem): String {
        val raw = msg.body.ifBlank { msg.currentText }
        if (raw.contains("<heartbeat") || raw.contains("<automation")) {
            val parsed = AutomationParser.parse(msg.body)
            if (parsed != null && parsed.body.isNotBlank()) return parsed.body
        }
        return raw
    }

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

        val stepsKey = stableMsgKey(sessionId, msg) + ":steps"
        val initialShowSteps = expandedCards.contains(stepsKey)
        val stepsBox = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            visibility = if (initialShowSteps) View.VISIBLE else View.GONE
        }
        val toggleTv = TextView(ctx).apply {
            text = if (initialShowSteps) "收起步骤" else "展开步骤"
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
            if (show) expandedCards.add(stepsKey) else expandedCards.remove(stepsKey)
            stepsBox.visibility = if (show) View.VISIBLE else View.GONE
            toggleTv.text = if (show) "收起步骤" else "展开步骤"
        }
        outer.addView(card, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            setMargins(ctx.dp(44), ctx.dp(3), ctx.dp(24), ctx.dp(3))
        })

        // 模型已产出的正式回复正文：单独用完整 Markdown 富文本渲染（粗体/代码/列表/表格全部生效）
        val replyText = msg.currentText.ifBlank { fallbackProgressText(msg.body) }
        if (replyText.isNotBlank()) {
            val bodyCard = LinearLayout(ctx).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(ctx.dp(11), ctx.dp(9), ctx.dp(11), ctx.dp(9))
                background = bubbleDrawable(ctx, ctx.colorRes(R.color.ah_surface), false)
            }
            renderBlocks(ctx, sessionId, bodyCard, replyText, msg.images, onChanged, onLongPressBlock = { anchor -> MessageActionHelper.showMenu(ctx, anchor, replyText.ifBlank { msg.body }) })
            outer.addView(bodyCard, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                setMargins(ctx.dp(44), ctx.dp(3), ctx.dp(24), ctx.dp(5))
            })
        }
        val progText = replyText.ifBlank { msg.body }.ifBlank { statusText }
        val progTag = sessionId + ":prog:" + msg.at + ":" + progText.hashCode()
        val progBar = MessageActionHelper.buildInlineActionBar(ctx, progText, progTag)
        if (progBar != null) {
            outer.addView(progBar, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                setMargins(ctx.dp(44), ctx.dp(1), ctx.dp(24), ctx.dp(4))
            })
        }
        outer.setOnLongClickListener { MessageActionHelper.showMenu(ctx, it, progText); true }
        card.setOnLongClickListener { MessageActionHelper.showMenu(ctx, it, progText); true }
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

    fun renderBlocks(ctx: android.content.Context, sessionId: String, parent: LinearLayout, body: String, extraImages: List<String> = emptyList(), onChanged: () -> Unit = {}, onLongPressBlock: ((View) -> Unit)? = null) {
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
                        if (onLongPressBlock != null) setOnLongClickListener { onLongPressBlock.invoke(it); true }
                    }, vmatchWrap(bottom = ctx.dp(2)))
                }
                is MdBlock.Paragraph -> {
                    val tv = TextView(ctx).apply {
                        text = RichText.inline(b.text)
                        textSize = 15f
                        setLineSpacing(ctx.dp(2).toFloat(), 1.0f)
                        setTextColor(ctx.colorRes(R.color.ah_text))
                        // 不开启 selectable，避免长按选中文本 ActionMode 与输入框焦点互抢导致无法打字；改为长按复制
                        isFocusable = false
                        isFocusableInTouchMode = false
                        RichText.setupLinkClickable(this)
                        setOnLongClickListener {
                            if (onLongPressBlock != null) onLongPressBlock.invoke(this)
                            else copyToClipboard(ctx, "文本", b.text)
                            true
                        }
                    }
                    parent.addView(tv, wrapWrap(top = ctx.dp(1), bottom = ctx.dp(1)))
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
                            if (onLongPressBlock != null) setOnLongClickListener { onLongPressBlock.invoke(it); true }
                        }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
                        listBox.addView(itemRow, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                            topMargin = ctx.dp(3)
                        })
                    }
                    parent.addView(listBox, wrapWrap(top = ctx.dp(1), bottom = ctx.dp(3)))
                }
                is MdBlock.Table -> parent.addView(buildMarkdownTable(ctx, b), wrapWrap(top = ctx.dp(4), bottom = ctx.dp(4)))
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
                        if (onLongPressBlock != null) setOnLongClickListener { onLongPressBlock.invoke(it); true }
                    }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
                    parent.addView(row, vmatchWrap(top = ctx.dp(4), bottom = ctx.dp(4)))
                }
                is MdBlock.Code -> parent.addView(codeCard(ctx, b.lang.ifEmpty { "code" }, RichText.codeHighlight(b.code), onLongPressBlock), vmatchWrap(top = ctx.dp(5), bottom = ctx.dp(5)))
                is MdBlock.XmlBlock -> parent.addView(codeCard(ctx, "XML", RichText.highlightXml(b.xml), onLongPressBlock), vmatchWrap(top = ctx.dp(5), bottom = ctx.dp(5)))
                is MdBlock.Image -> parent.addView(buildImageView(ctx, sessionId, b.src), imageWrap(ctx, top = ctx.dp(6), bottom = ctx.dp(6)))
                is MdBlock.Automation -> parent.addView(buildAutomationCard(ctx, sessionId, b.info, onLongPressBlock), vmatchWrap(top = ctx.dp(4), bottom = ctx.dp(4)))
                is MdBlock.Space -> parent.addView(View(ctx), LinearLayout.LayoutParams(1, ctx.dp(b.dp)))
            }
        }

        // 额外内联图片画廊（meta.images）
        for (src in extraImages) {
            parent.addView(buildImageView(ctx, sessionId, src), imageWrap(ctx, top = ctx.dp(6), bottom = ctx.dp(4)))
        }

        // 正文纯文本里提到的本机图片路径（未被 Markdown 图片语法覆盖时）
        // 先把 [..](url) 链接整体去掉再扫本机裸路径，避免把 http URL 末尾的 /xxx.png 当成独立本机路径重复渲染成失败卡
        val barePaths = bareImagePathsOf(body)
        for (p in barePaths.take(4)) {
            parent.addView(buildImageView(ctx, sessionId, p), imageWrap(ctx, top = ctx.dp(6), bottom = ctx.dp(4)))
        }
    }

    private fun copyToClipboard(ctx: android.content.Context, label: String, text: String) {
        val cm = ctx.getSystemService(android.content.Context.CLIPBOARD_SERVICE) as android.content.ClipboardManager
        cm.setPrimaryClip(android.content.ClipData.newPlainText(label, text))
        Toast.makeText(ctx, "已复制", Toast.LENGTH_SHORT).show()
    }

    private fun codeCard(ctx: android.content.Context, langLabel: String, styled: CharSequence, onLongPress: ((View) -> Unit)? = null): View {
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
            setTextIsSelectable(false)
            if (onLongPress != null) setOnLongClickListener { onLongPress.invoke(it); true }
        }
        if (onLongPress != null) box.setOnLongClickListener { onLongPress.invoke(it); true }
        hsv.addView(codeTv)
        box.addView(hsv)
        return box
    }

    private fun buildAutomationCard(ctx: android.content.Context, sessionId: String, info: AutomationInfo, onLongPressBlock: ((View) -> Unit)? = null): View {
        val accent = if (info.isInstruction) Color.parseColor("#8B5CF6") else ctx.colorRes(R.color.ah_accent)
        val card = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(ctx.dp(10), ctx.dp(8), ctx.dp(10), ctx.dp(8))
            background = roundBg(ctx.withAlpha(accent, if (ctx.isNight()) 30 else 14), ctx.dp(8).toFloat())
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
        val autoKey = sessionId + ":auto:" + info.body.hashCode()
        val longPlan = info.body.length > 360
        var expanded = expandedCards.contains(autoKey)
        val bodyHolder = android.widget.FrameLayout(ctx)
        val innerCol = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }
        renderBlocks(ctx, sessionId, innerCol, info.body, emptyList(), onLongPressBlock = onLongPressBlock)
        if (onLongPressBlock != null) card.setOnLongClickListener { onLongPressBlock.invoke(it); true }
        bodyHolder.addView(innerCol, android.widget.FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        card.addView(bodyHolder, layoutParams().apply { topMargin = ctx.dp(4) })
        val toggleTv = TextView(ctx).apply {
            textSize = 11.5f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(ctx.colorRes(R.color.ah_accent))
            setPadding(0, ctx.dp(6), 0, ctx.dp(2))
        }
        fun applyPlanState(exp: Boolean) {
            expanded = exp
            if (exp) expandedCards.add(autoKey) else expandedCards.remove(autoKey)
            bodyHolder.layoutParams.height = if (!longPlan || exp) ViewGroup.LayoutParams.WRAP_CONTENT else ctx.dp(120)
            bodyHolder.requestLayout()
            toggleTv.text = if (exp) "收起规划 ↑" else "展开规划全文 ↓"
        }
        applyPlanState(expanded)
        if (longPlan) {
            toggleTv.setOnClickListener { applyPlanState(!expanded) }
            card.addView(toggleTv)
        }
        return card
    }

    /** 有界预览图内存缓存：气泡因其他文本变化重建时，已加载过的图片立即同步显示，不再闪灰框或触发布局跳动 */
    private val previewImageCache = java.util.concurrent.ConcurrentHashMap<String, android.graphics.drawable.Drawable>()

    private fun putPreviewCache(key: String, d: android.graphics.drawable.Drawable) {
        if (previewImageCache.size >= 36) {
            val it = previewImageCache.keys.iterator()
            if (it.hasNext()) { val k = it.next(); previewImageCache.remove(k) }
        }
        previewImageCache[key] = d
    }

    /**
     * 图片预览卡固定宽度：取气泡内容最大宽（扣除气泡左右内边距 11dp*2），手机约 262dp，平板封顶 300dp。
     * 不能用 MATCH_PARENT 依赖 wrap_content 气泡：短文本（如“图里有什么”）会把气泡列压成文字宽度，
     * MATCH_PARENT 图片框随之变窄，固定 190dp 高度下横图被 CENTER_INSIDE 缩成中间一条、上下大片留白。
     */
    private fun imagePreviewWidth(ctx: android.content.Context): Int =
        (screenBubbleMax(ctx) - ctx.dp(22)).coerceIn(ctx.dp(160), ctx.dp(300))

    /** 图片预览卡在垂直布局中的固定宽 LayoutParams，保留与其他块一致的上下间距 */
    private fun imageWrap(ctx: android.content.Context, top: Int = 0, bottom: Int = 0): LinearLayout.LayoutParams =
        LinearLayout.LayoutParams(imagePreviewWidth(ctx), ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            setMargins(0, top, 0, bottom)
        }

    private fun buildImageView(ctx: android.content.Context, sessionId: String, src: String): View {
        val previewH = ctx.dp(190)
        val frame = FrameLayout(ctx).apply {
            background = roundBg(ctx.colorRes(R.color.ah_surface_2), ctx.dp(10).toFloat())
            minimumHeight = previewH
            minimumWidth = imagePreviewWidth(ctx)
        }
        val iv = ImageView(ctx).apply {
            // 固定尺寸容器 + CENTER_INSIDE：图片加载完成前后高度和宽度都不变，杜绝图片落地引起的列表高度跳变与抖动
            adjustViewBounds = false
            scaleType = ImageView.ScaleType.CENTER_INSIDE
            layoutParams = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, previewH)
        }
        // 防复用串图守卫 showDrawable 依赖 iv.tag==src；data: 与本地 RPC 分支也必须在发起前设置，
        // 否则 RPC 成功后会因 tag 为 null 被直接 return，永久停在“图片加载中…”
        iv.tag = src
        val loading = TextView(ctx).apply {
            text = "图片加载中…"
            textSize = 12f
            gravity = Gravity.CENTER
            setTextColor(ctx.colorRes(R.color.ah_muted))
            layoutParams = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, previewH)
        }
        frame.addView(iv)
        frame.addView(loading)

        val previewW = ctx.dp(540)
        val previewHeight = ctx.dp(190)

        fun showDrawable(d: android.graphics.drawable.Drawable) {
            if (iv.tag != src) return
            iv.setImageDrawable(d)
            loading.visibility = View.GONE
            loading.setOnClickListener(null)
        }

        when {
            src.startsWith("data:image/") -> {
                val bmp = decodeDataUrl(src)
                if (bmp != null) showDrawable(android.graphics.drawable.BitmapDrawable(ctx.resources, bmp))
            }
            src.startsWith("http://") || src.startsWith("https://") -> {
                previewImageCache[src]?.let { cached ->
                    showDrawable(cached)
                } ?: run {
                    iv.tag = src
                    fun startLoad() {
                        loading.text = "图片加载中…"
                        loading.visibility = View.VISIBLE
                        loading.setOnClickListener(null)
                        Glide.with(ctx)
                            .load(src)
                            .fitCenter()
                            .override(previewW, previewHeight)
                            .diskCacheStrategy(com.bumptech.glide.load.engine.DiskCacheStrategy.ALL)
                            .into(object : com.bumptech.glide.request.target.CustomTarget<android.graphics.drawable.Drawable>(previewW, previewHeight) {
                                override fun onResourceReady(resource: android.graphics.drawable.Drawable, transition: com.bumptech.glide.request.transition.Transition<in android.graphics.drawable.Drawable>?) {
                                    putPreviewCache(src, resource)
                                    showDrawable(resource)
                                }
                                override fun onLoadFailed(errorDrawable: android.graphics.drawable.Drawable?) {
                                    if (iv.tag != src) return
                                    loading.text = "图片加载失败，点击重试"
                                    loading.visibility = View.VISIBLE
                                    loading.setOnClickListener { startLoad() }
                                }
                                override fun onLoadCleared(placeholder: android.graphics.drawable.Drawable?) {}
                            })
                    }
                    startLoad()
                }
            }
            else -> {
                val cacheKey = "$sessionId:$src"
                val cachedDrawableKey = "local:$cacheKey"
                previewImageCache[cachedDrawableKey]?.let { showDrawable(it) } ?: run {
                    val cached = imageDataCache[cacheKey]
                    var retryLoad: (() -> Unit)? = null
                    val finishLocal: (String) -> Unit = { dataUrl ->
                        val bmp = decodeDataUrl(dataUrl)
                        if (bmp != null) {
                            val d = android.graphics.drawable.BitmapDrawable(ctx.resources, bmp)
                            putPreviewCache(cachedDrawableKey, d)
                            showDrawable(d)
                        } else {
                            loading.text = "图片解码失败，点击重试"
                            loading.visibility = View.VISIBLE
                            loading.setOnClickListener { retryLoad?.invoke() }
                        }
                    }
                    fun startLocalLoad() {
                        imageDataCache[cacheKey]?.let { finishLocal(it); return }
                        loading.text = "图片加载中…"
                        loading.visibility = View.VISIBLE
                        loading.setOnClickListener(null)
                        HubClient.get(ctx).rpc("mwAgentSessionImage", JSONObject().put("src", src).put("sessionId", sessionId)) { res ->
                            val dataUrl = res.getOrNull()?.optString("dataUrl").orEmpty()
                            iv.post {
                                if (iv.tag != src) return@post
                                if (dataUrl.startsWith("data:image/")) {
                                    imageDataCache[cacheKey] = dataUrl
                                    finishLocal(dataUrl)
                                } else {
                                    loading.text = "图片加载失败，点击重试"
                                    loading.visibility = View.VISIBLE
                                    // 真正重新发起 RPC；旧实现绑定 iv.callOnClick()，而无图时 openFull 直接 return，重试无效
                                    loading.setOnClickListener { startLocalLoad() }
                                }
                            }
                        }
                    }
                    retryLoad = { startLocalLoad() }
                    if (cached != null) finishLocal(cached) else startLocalLoad()
                }
            }
        }

        val openFull = View.OnClickListener {
            if (iv.drawable == null) return@OnClickListener
            val gallery = sessionGallerySources[sessionId].orEmpty()
            val items = if (src in gallery) gallery else listOf(src)
            val start = items.indexOf(src).coerceAtLeast(0)
            ImageGalleryDialog.show(ctx, sessionId, items, start)
        }
        iv.setOnClickListener(openFull)
        frame.setOnClickListener(openFull)
        return frame
    }

    private fun decodeDataUrl(dataUrl: String): Bitmap? = try {
        val idx = dataUrl.indexOf("base64,")
        if (idx < 0) null else {
            val bytes = Base64.decode(dataUrl.substring(idx + 7), Base64.DEFAULT)
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
        }
    } catch (_: Exception) { null }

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


    private fun buildAutomationInstructionCard(ctx: android.content.Context, sessionId: String, msg: MessageItem, info: AutomationInfo): View {
        val outer = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }
        val card = MaxWidthLinearLayout(ctx, (ctx.resources.displayMetrics.widthPixels * 0.78f).toInt() - ctx.dp(44)).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(ctx.dp(10), ctx.dp(7), ctx.dp(10), ctx.dp(8))
            background = bubbleDrawable(ctx, ctx.colorRes(R.color.ah_surface_2), false)
        }
        val instrKey = stableMsgKey(sessionId, msg) + ":instr"
        var expanded = expandedCards.contains(instrKey)

        val bodyTv = TextView(ctx).apply {
            text = info.body
            textSize = 12.5f
            maxLines = if (expanded) 1000 else 2
            ellipsize = if (expanded) null else android.text.TextUtils.TruncateAt.END
            setLineSpacing(0f, 1.2f)
            setTextColor(ctx.colorRes(R.color.ah_text))
        }
        card.addView(bodyTv)
        val instrFullText = msg.body.ifBlank { info.body.ifBlank { msg.currentText } }
        val onInstrLp: (View) -> Unit = { anchor -> MessageActionHelper.showMenu(ctx, anchor, instrFullText) }
        bodyTv.setOnLongClickListener { onInstrLp(it); true }
        card.setOnLongClickListener { onInstrLp(it); true }

        val applyExpand = { exp: Boolean ->
            bodyTv.maxLines = if (exp) 1000 else 2
            bodyTv.ellipsize = if (exp) null else android.text.TextUtils.TruncateAt.END
            if (exp) expandedCards.add(instrKey) else expandedCards.remove(instrKey)
        }
        card.setOnClickListener {
            expanded = !expanded
            applyExpand(expanded)
            // 通知外部 meta 行的「展开/收起」文字同步刷新（通过 tag 存的引用）
            (card.tag as? Runnable)?.run()
        }
        val toggleTv = TextView(ctx).apply {
            text = if (expanded) "收起" else "展开"
            textSize = 11.5f
            setTextColor(ctx.colorRes(R.color.ah_accent))
            setPadding(ctx.dp(6), 0, 0, 0)
        }
        card.tag = Runnable { toggleTv.text = if (bodyTv.maxLines > 2) "收起" else "展开" }
        toggleTv.setOnClickListener {
            expanded = !expanded
            applyExpand(expanded)
            toggleTv.text = if (expanded) "收起" else "展开"
        }
        val instrTag = sessionId + ":instr:" + msg.at + ":" + info.body.hashCode()
        val instrBar = MessageActionHelper.buildInlineActionBar(ctx, instrFullText, instrTag)
        val instrRow = wrapInAvatarRow(ctx, card, false, sessionId, "定时统筹指令", if (msg.at > 0) timeFmt.format(Date(msg.at)) else "", toggleTv, actionBar = instrBar)
        instrRow.setOnLongClickListener { onInstrLp(it); true }
        return instrRow
    }

}
