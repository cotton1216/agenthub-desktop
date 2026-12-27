package com.cotton1216.agenthub

import android.Manifest
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.drawable.GradientDrawable
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.inputmethod.InputMethodManager
import android.widget.ImageView
import androidx.core.content.ContextCompat
import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import android.util.Base64
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import android.widget.FrameLayout
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.widget.NestedScrollView
import com.cotton1216.agenthub.model.MessageItem
import com.cotton1216.agenthub.net.HubClient
import com.cotton1216.agenthub.net.HubReconnectLogic
import com.cotton1216.agenthub.cache.SessionCacheMerger
import com.cotton1216.agenthub.cache.SessionLocalCache
import com.cotton1216.agenthub.ui.ModelSelectorDialog
import com.cotton1216.agenthub.render.MessageCardBuilder
import com.cotton1216.agenthub.ui.*
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

private data class ToolBlockUi(val blockType: String, val name: String, val content: String, val isError: Boolean, val at: Long)
private data class MixedRow(val msg: MessageItem? = null, val tool: ToolBlockUi? = null, val at: Long)

private data class PendingFile(val localFile: File, val name: String, val size: Long, val mime: String)

class SessionDetailActivity : AppCompatActivity(), HubClient.Listener {

    private val handler = Handler(Looper.getMainLooper())
    private lateinit var sessionId: String
    private var agentType: String = "agent"
    private var titleText: String = ""
    private var pinned = false
    private var sending = false
    private var uploading = false
    /** 服务端权威 busy（详情接口返回 busy 字段时以其为准，避免历史僵尸 progress 卡片误判执行中） */
    private var serverBusy: Boolean? = null
    private var openedTriggered = false
    private var showTools = false
    private var toolBlocksCount = 0
    private lateinit var toolsTv: TextView

    private lateinit var titleTv: TextView
    private lateinit var pinTv: TextView
    private lateinit var messagesCol: LinearLayout
    private lateinit var scrollView: NestedScrollView
    private lateinit var inputEt: EditText
    private lateinit var sendBtn: TextView
    private lateinit var interruptBtn: TextView
    private lateinit var stateBarTv: TextView
    private lateinit var pendingBar: HorizontalScrollView
    private lateinit var pendingRow: LinearLayout
    private lateinit var headerView: LinearLayout
    private lateinit var composerWrap: LinearLayout
    private lateinit var micBtn: ImageView
    private var lastListFingerprint: String = ""
    private var sessionModel: String = ""
    private var sessionEffort: String = ""
    private lateinit var modelBar: LinearLayout
    private lateinit var modelChipTv: TextView
    private lateinit var effortChipTv: TextView
    private var backBottomBtn: TextView? = null
    private var backBtnVisible = false
    private var lastBarsTop = 0
    private var compactHeaderMode = false
    private var compactTinyMode = false
    private var tinyTipShown = false
    private var rootLayoutRef: ViewGroup? = null
    private val localCache by lazy { SessionLocalCache(applicationContext) }
    private var cachedRawMessages: List<org.json.JSONObject> = emptyList()
    private var detailRpcInFlight = false
    private var pendingDetailReload: Pair<Boolean, Boolean>? = null
    private var forceFullNext = false
    private var restoredCache = false
    private var detailFailCount = 0
    private val detailRetryRunnable = Runnable {
        val hub = HubClient.get(this)
        hub.ensureConnected()
        loadDetail(scrollBottom = false, quiet = cachedRawMessages.isNotEmpty())
    }
    private var freshNetworkArrived = false
    private var newBelowCount = 0
    private var lastMaxSeqSeen = 0L
    private var lastSavedCacheFp = ""
    private var isSessionRunningNow = false
    private var lastHubRefreshing = false
    // 增量 Diff 渲染与流式揭示状态：已挂载行按稳定 key 复用，不再每次全量 removeAllViews
    private val renderedRowViews = LinkedHashMap<String, View>()
    private val renderedRowFps = HashMap<String, String>()
    private val renderedFullTexts = HashMap<String, String>()
    private var initialPaintDone = false
    private var revealRunnable: Runnable? = null
    private var revealActiveKey: String? = null
    private var revealSlot: FrameLayout? = null
    private var revealMsg: MessageItem? = null
    private var revealFullText = ""
    private var revealShown = 0
    private var revealFollowBottom = false

    private data class DetailCell(
        val key: String,
        val fp: String,
        val msg: MessageItem? = null,
        val reasoning: String? = null,
        val tool: ToolBlockUi? = null,
    )

    // 按住说话（微信式悬浮层：松手发送、左下取消、右下编辑）
    private var voicePanel: VoiceHoldPanel? = null
    private var voiceHolding = false

    private val pendingFiles = mutableListOf<PendingFile>()
    private val MAX_FILE_BYTES = 30L * 1024L * 1024L
    private val CHUNK_BYTES = 512 * 1024

    private val pickImages = registerForActivityResult(ActivityResultContracts.GetMultipleContents()) { uris ->
        if (!uris.isNullOrEmpty()) prepareAttachments(uris)
    }
    private val pickFiles = registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        if (!uris.isNullOrEmpty()) prepareAttachments(uris)
    }

    private val pollRunnable = object : Runnable {
        override fun run() {
            loadDetail(scrollBottom = false, quiet = true)
            scheduleNextPoll()
        }
    }

    private val eventReload = Runnable { loadDetail(scrollBottom = true, quiet = true) }
    // 纯滚动到底部，不用 fullScroll(FOCUS_DOWN) 避免后台刷新抢走输入框焦点
    private val firstScrollRunnable = Runnable { scrollToBottomNow() }

    private val voicePermissionLauncher = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        Toast.makeText(this, if (granted) "麦克风权限已开启，请按住麦克风说话" else "需要麦克风权限才能语音输入", Toast.LENGTH_SHORT).show()
    }
    private val voiceIntentLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val texts = result.data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)
        if (result.resultCode == RESULT_OK && !texts.isNullOrEmpty() && texts[0].isNotBlank()) {
            val base = inputEt.text.toString().trimEnd()
            val merged = if (base.isEmpty()) texts[0] else "$base ${texts[0]}"
            inputEt.setText(merged)
            inputEt.setSelection(merged.length)
            inputEt.requestFocus()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        sessionId = intent.getStringExtra("sessionId").orEmpty()
        titleText = intent.getStringExtra("title") ?: "会话详情"
        agentType = intent.getStringExtra("agentType") ?: "agent"
        MessageCardBuilder.setAgentType(sessionId, agentType)

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(colorRes(R.color.ah_bg))
        }

        // 顶部单行：返回 + 类型胶囊（在前）+ 标题 + 置顶
        headerView = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(8), dp(8), dp(10), dp(8))
            setBackgroundColor(colorRes(R.color.ah_surface))
        }
        headerView.addView(TextView(this).apply {
            text = "‹"
            textSize = 28f
            gravity = Gravity.CENTER
            setTextColor(colorRes(R.color.ah_text))
            setOnClickListener { finish() }
        }, LinearLayout.LayoutParams(dp(36), ViewGroup.LayoutParams.WRAP_CONTENT))

        headerView.addView(typePillView())

        titleTv = TextView(this).apply {
            text = titleText
            textSize = 15f
            setTypeface(typeface, Typeface.BOLD)
            setSingleLine(true)
            ellipsize = android.text.TextUtils.TruncateAt.END
            setTextColor(colorRes(R.color.ah_text))
            gravity = Gravity.CENTER_VERTICAL
        }
        headerView.addView(titleTv, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
            marginStart = dp(4); marginEnd = dp(4)
        })

        pinTv = TextView(this).apply {
            textSize = 12f
            setTextColor(colorRes(R.color.ah_accent))
            setPadding(dp(8), dp(5), dp(8), dp(5))
            setBackground(roundBg(colorRes(R.color.ah_surface_2), dp(8).toFloat()))
            setOnClickListener { togglePin() }
        }
        updatePinText()
        toolsTv = TextView(this).apply {
            textSize = 11.5f
            setPadding(dp(8), dp(5), dp(8), dp(5))
            visibility = if (agentType == "doubao") View.GONE else View.VISIBLE
            setOnClickListener {
                showTools = !showTools
                updateToolsBtn()
                lastListFingerprint = ""
                loadDetail(scrollBottom = false, quiet = false)
            }
        }
        updateToolsBtn()
        headerView.addView(toolsTv)
        // Spacer must have explicit fixed-size LayoutParams; a bare View with default
        // WRAP_CONTENT measures itself to the parent's full AT_MOST width and height.
        headerView.addView(android.widget.Space(this), LinearLayout.LayoutParams(dp(6), dp(1)))
        headerView.addView(pinTv)
        root.addView(headerView)
        root.addView(View(this).apply { setBackgroundColor(colorRes(R.color.ah_line)) }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, maxOf(1, (resources.displayMetrics.density * 0.5f).toInt())))

        stateBarTv = TextView(this).apply {
            textSize = 11.5f
            minHeight = dp(26)
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
            gravity = Gravity.CENTER_VERTICAL
            setTextColor(colorRes(R.color.ah_muted))
            setPadding(dp(14), 0, dp(14), 0)
            text = "正在加载会话…"
            isClickable = true
            isFocusable = true
            setOnClickListener {
                val hub = HubClient.get(this@SessionDetailActivity)
                handler.removeCallbacks(detailRetryRunnable)
                detailFailCount = 0
                if (!hub.isOnline) hub.reconnect()
                forceFullNext = cachedRawMessages.isEmpty()
                loadDetail(scrollBottom = true, quiet = false)
            }
        }
        root.addView(stateBarTv)

        // 会话模型与推理强度切换胶囊（Codex 会话）：挂载到输入框正上方，不占用顶部消息区空间
        modelBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(10), dp(4), dp(10), 0)
            visibility = if (SessionListAndChatLogic.supportsModelSwitch(agentType)) View.VISIBLE else View.GONE
        }
        modelChipTv = TextView(this).apply {
            textSize = 11.5f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(colorRes(R.color.ah_accent))
            background = roundBg(colorRes(R.color.ah_surface_2), dp(13).toFloat())
            setPadding(dp(10), dp(4), dp(10), dp(4))
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
            setOnClickListener { openModelSelector() }
        }
        effortChipTv = TextView(this).apply {
            textSize = 11.5f
            maxLines = 1
            setTextColor(colorRes(R.color.ah_text))
            background = roundBg(colorRes(R.color.ah_surface_2), dp(13).toFloat())
            setPadding(dp(10), dp(4), dp(10), dp(4))
            setOnClickListener { openModelSelector() }
        }
        modelBar.addView(modelChipTv, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginEnd = dp(6) })
        modelBar.addView(effortChipTv, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        updateModelBar()
        root.addView(View(this).apply { setBackgroundColor(colorRes(R.color.ah_line)) }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, maxOf(1, (resources.displayMetrics.density * 0.5f).toInt())))

        // 消息滚动区
        scrollView = NestedScrollView(this)
        messagesCol = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(10), dp(4), dp(10), dp(14))
        }
        scrollView.addView(messagesCol)
        val scrollFrame = android.widget.FrameLayout(this)
        scrollFrame.addView(scrollView, android.widget.FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        backBottomBtn = TextView(this).apply {
            text = "↓ 回到底部"
            textSize = 12f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(colorRes(R.color.ah_accent))
            background = roundBg(colorRes(R.color.ah_surface), dp(18).toFloat(), colorRes(R.color.ah_line), dp(1))
            elevation = dp(4).toFloat()
            alpha = 0f
            visibility = View.GONE
            setPadding(dp(13), dp(7), dp(13), dp(7))
            setOnClickListener { scrollToBottomSmooth() }
        }
        scrollFrame.addView(backBottomBtn, android.widget.FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM or Gravity.END).apply {
            bottomMargin = dp(12); marginEnd = dp(14)
        })
        root.addView(scrollFrame, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        scrollView.setOnScrollChangeListener { _, _, _, _, _ -> updateBackBottomBtn() }
        scrollView.viewTreeObserver.addOnScrollChangedListener { updateBackBottomBtn() }
        messagesCol.viewTreeObserver.addOnGlobalLayoutListener { updateBackBottomBtn() }
        com.cotton1216.agenthub.render.MessageSpeaker.addListener(ttsIconListener)

        // 底部：待发送附件预览条 + 微信式输入栏（左语音麦克风、中圆角白底输入框、右发送与「＋」）
        composerWrap = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(colorRes(R.color.ah_surface))
        }
        pendingRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(dp(10), dp(8), dp(10), 0)
        }
        pendingBar = HorizontalScrollView(this).apply {
            isHorizontalScrollBarEnabled = false
            visibility = View.GONE
            addView(pendingRow)
        }
        composerWrap.addView(pendingBar, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))

        val composer = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.BOTTOM
            // LinearLayout 默认按首行文字基线对齐：多行输入时 TextView 按钮会被拉到输入框顶部，必须关掉基线对齐
            isBaselineAligned = false
            setPadding(dp(10), dp(8), dp(10), dp(10))
        }

        micBtn = ImageView(this).apply {
            setImageResource(R.drawable.ic_mic)
            setPadding(dp(9), dp(9), dp(9), dp(9))
            scaleType = ImageView.ScaleType.FIT_CENTER
            background = roundBg(colorRes(R.color.ah_surface), dp(20).toFloat(), colorRes(R.color.ah_line), dp(1))
            contentDescription = "按住说话"
            isClickable = true
            isLongClickable = true
            setOnLongClickListener { true }
            setOnTouchListener { _, ev ->
                when (ev.actionMasked) {
                    MotionEvent.ACTION_DOWN -> { micBtn.parent?.requestDisallowInterceptTouchEvent(true); handleVoiceDown(); true }
                    MotionEvent.ACTION_MOVE -> { voicePanel?.updateTouch(ev.rawX, ev.rawY); true }
                    MotionEvent.ACTION_UP -> { voicePanel?.endHold(false); micBtn.parent?.requestDisallowInterceptTouchEvent(false); true }
                    MotionEvent.ACTION_CANCEL -> { voicePanel?.endHold(true); micBtn.parent?.requestDisallowInterceptTouchEvent(false); true }
                    else -> true
                }
            }
        }
        composer.addView(micBtn, LinearLayout.LayoutParams(dp(40), dp(40)).apply { marginEnd = dp(8); gravity = Gravity.BOTTOM })

        inputEt = EditText(this).apply {
            hint = "发消息…"
            textSize = 15f
            minLines = 1
            maxLines = 5
            isFocusable = true
            isFocusableInTouchMode = true
            isCursorVisible = true
            setTextColor(colorRes(R.color.ah_text))
            setHintTextColor(colorRes(R.color.ah_muted))
            setPadding(dp(12), dp(10), dp(12), dp(10))
            background = roundBg(colorRes(R.color.ah_surface_2), dp(10).toFloat())
            // 显式夺回焦点并弹键盘，修复后台刷新后偶发点输入框无法打字
            setOnTouchListener { _, ev ->
                if (ev.action == MotionEvent.ACTION_UP && !inputEt.hasFocus()) inputEt.requestFocus()
                false
            }
            setOnClickListener { ensureInputFocused() }
        }
        composer.addView(inputEt, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginEnd = dp(8); gravity = Gravity.BOTTOM })

        interruptBtn = TextView(this).apply {
            text = "插话"
            textSize = 13.5f
            gravity = Gravity.CENTER
            setTextColor(Color.WHITE)
            background = roundBg(colorRes(R.color.ah_accent), dp(10).toFloat())
            setPadding(dp(11), dp(10), dp(11), dp(10))
            visibility = View.GONE
            setOnClickListener { interruptTurn() }
        }
        composer.addView(interruptBtn, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(40)).apply { marginEnd = dp(6); gravity = Gravity.BOTTOM })

        sendBtn = TextView(this).apply {
            text = "发送"
            textSize = 14f
            setTypeface(typeface, Typeface.BOLD)
            gravity = Gravity.CENTER
            setTextColor(Color.WHITE)
            background = roundBg(colorRes(R.color.ah_accent), dp(10).toFloat())
            setPadding(dp(14), dp(11), dp(14), dp(11))
            setOnClickListener { sendMessage() }
        }
        composer.addView(sendBtn, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(40)).apply { marginEnd = dp(8); gravity = Gravity.BOTTOM })

        composer.addView(TextView(this).apply {
            text = "＋"
            textSize = 22f
            gravity = Gravity.CENTER
            setTextColor(colorRes(R.color.ah_text))
            background = roundBg(colorRes(R.color.ah_surface), dp(20).toFloat(), colorRes(R.color.ah_line), dp(1))
            setOnClickListener { showAttachMenu() }
        }, LinearLayout.LayoutParams(dp(40), dp(40)).apply { gravity = Gravity.BOTTOM })

        composerWrap.addView(modelBar, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        composerWrap.addView(composer)
        root.addView(composerWrap)

        root.addOnLayoutChangeListener { _, left, top, right, bottom, _, _, _, _ ->
            updateWindowModeForSize(right - left, bottom - top)
        }
        rootLayoutRef = root
        setContentView(root)
        WindowCompat.getInsetsController(window, root).isAppearanceLightStatusBars = !isNight()
        ViewCompat.setOnApplyWindowInsetsListener(root) { _, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            lastBarsTop = if (bars.top in 0..dp(120)) bars.top else 0
            applyHeaderPadding()
            // adjustNothing 下窗口不缩放，直接用 translationY 将整条输入栏平移到键盘正上方（不改变布局高度，杜绝 LinearLayout 测量挤压）
            composerWrap.setPadding(0, 0, 0, if (ime.bottom > 0) 0 else bars.bottom)
            composerWrap.translationY = -ime.bottom.toFloat()
            scrollView.clipToPadding = false
            val composerH = maxOf(composerWrap.height, dp(72))
            val bottomPad = if (ime.bottom > 0) ime.bottom + composerH + dp(8) else 0
            scrollView.setPadding(0, 0, 0, bottomPad)
            if (ime.bottom > 0) {
                scrollView.post { scrollToBottomNow() }
            } else if (composerWrap.translationY != 0f) {
                composerWrap.translationY = 0f
            }
            insets
        }
        ViewCompat.requestApplyInsets(root)
    }

    private fun showAttachMenu() {
        AlertDialog.Builder(this)
            .setTitle("发送附件（已支持图片、PDF、表格、PPT 等）")
            .setItems(arrayOf("选择图片（可多选）", "选择文件（文档 / PDF / Excel / PPT 等）")) { _, which ->
                if (which == 0) pickImages.launch("image/*") else pickFiles.launch(arrayOf("*/*"))
            }
            .setNegativeButton("取消", null)
            .show()
    }

    private fun prepareAttachments(uris: List<Uri>) {
        if (pendingFiles.size + uris.size > 9) {
            Toast.makeText(this, "一次最多发送 9 个附件", Toast.LENGTH_SHORT).show()
        }
        val toAdd = uris.take((9 - pendingFiles.size).coerceAtLeast(0))
        if (toAdd.isEmpty()) return
        Toast.makeText(this, "正在读取附件…", Toast.LENGTH_SHORT).show()
        Thread {
            val added = mutableListOf<PendingFile>()
            val errors = mutableListOf<String>()
            val cacheDir = File(cacheDir, "picked").apply { mkdirs() }
            for (uri in toAdd) {
                try {
                    val name = queryDisplayName(uri)
                    val mime = contentResolver.getType(uri).orEmpty().ifEmpty { guessMime(name) }
                    val target = File(cacheDir, "${UUID.randomUUID().toString().take(8)}-$name")
                    var copied = 0L
                    contentResolver.openInputStream(uri)?.use { ins ->
                        FileOutputStream(target).use { out ->
                            val buf = ByteArray(64 * 1024)
                            var n = ins.read(buf)
                            while (n > 0) {
                                out.write(buf, 0, n)
                                copied += n
                                if (copied > MAX_FILE_BYTES) throw IllegalArgumentException("超过 30MB 上限")
                                n = ins.read(buf)
                            }
                        }
                    } ?: throw IllegalStateException("无法读取文件流")
                    if (copied <= 0) throw IllegalStateException("文件为空")
                    added.add(PendingFile(target, name, copied, mime))
                } catch (e: Exception) {
                    errors.add("${uri.lastPathSegment?.takeLast(16) ?: "文件"}: ${e.message ?: "读取失败"}")
                }
            }
            runOnUiThread {
                pendingFiles.addAll(added)
                renderPendingBar()
                errors.firstOrNull()?.let { Toast.makeText(this, "部分文件未添加：$it（限 30MB 内）", Toast.LENGTH_LONG).show() }
            }
        }.start()
    }

    private fun queryDisplayName(uri: Uri): String {
        var name = ""
        try {
            contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
                if (c.moveToFirst()) name = c.getString(0).orEmpty()
            }
        } catch (_: Exception) {}
        name = File(name.replace('\\', '/')).name.trim()
        if (name.isEmpty() || name.startsWith("image:")) name = "图片-${System.currentTimeMillis()}.jpg"
        return name.take(120)
    }

    private fun guessMime(name: String): String = when (name.substringAfterLast('.', "").lowercase()) {
        "pdf" -> "application/pdf"
        "doc" -> "application/msword"
        "docx" -> "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        "xls" -> "application/vnd.ms-excel"
        "xlsx" -> "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        "csv" -> "text/csv"
        "ppt" -> "application/vnd.ms-powerpoint"
        "pptx" -> "application/vnd.openxmlformats-officedocument.presentationml.presentation"
        "zip" -> "application/zip"
        "txt", "md" -> "text/plain"
        "png" -> "image/png"
        "jpg", "jpeg" -> "image/jpeg"
        "webp" -> "image/webp"
        else -> "application/octet-stream"
    }

    private fun renderPendingBar() {
        pendingRow.removeAllViews()
        pendingBar.visibility = if (pendingFiles.isEmpty()) View.GONE else View.VISIBLE
        pendingFiles.forEachIndexed { idx, pf ->
            val itemBox = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                background = roundBg(colorRes(R.color.ah_bg), dp(8).toFloat(), colorRes(R.color.ah_line), dp(1))
                setPadding(dp(8), dp(6), dp(6), dp(6))
            }
            val (tag, _, _) = fileBadgeStyle(pf.name)
            itemBox.addView(TextView(this).apply {
                text = tag; textSize = 10f; setTypeface(typeface, Typeface.BOLD)
                setTextColor(colorRes(R.color.ah_accent))
            }, layoutParams().apply { marginEnd = dp(5) })
            itemBox.addView(TextView(this).apply {
                text = pf.name
                textSize = 12f
                setTextColor(colorRes(R.color.ah_text))
                setSingleLine(true)
                ellipsize = android.text.TextUtils.TruncateAt.END
            }, LinearLayout.LayoutParams(dp(110), ViewGroup.LayoutParams.WRAP_CONTENT))
            itemBox.addView(TextView(this).apply {
                text = " ×"
                textSize = 14f
                setTextColor(colorRes(R.color.ah_muted))
                setOnClickListener {
                    if (sending) return@setOnClickListener
                    pendingFiles.removeAt(idx)
                    pf.localFile.delete()
                    renderPendingBar()
                }
            })
            pendingRow.addView(itemBox, layoutParams().apply { marginEnd = dp(8) })
        }
    }

    private fun typePillView(): View {
        val (dot, txt) = agentPillColors(agentType)
        return makePill(agentLabel(agentType), colorRes(R.color.ah_surface_2), colorRes(R.color.ah_muted)).also {
            it.layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                marginEnd = dp(4)
            }
        }
    }

    private fun updatePinText() {
        pinTv.text = if (pinned) "已置顶" else "置顶"
    }

    private fun updateToolsBtn() {
        if (!::toolsTv.isInitialized) return
        toolsTv.visibility = if (agentType == "doubao" || compactHeaderMode) View.GONE else View.VISIBLE
        toolsTv.text = if (showTools) "工具块 开(${toolBlocksCount})" else "工具块"
        toolsTv.setTextColor(colorRes(if (showTools) R.color.ah_surface else R.color.ah_accent))
        toolsTv.background = roundBg(colorRes(if (showTools) R.color.ah_accent else R.color.ah_surface_2), dp(8).toFloat())
    }

    private fun buildReasoningCard(contentText: String): View {
        val open = booleanArrayOf(false)
        val col = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = roundBg(colorRes(R.color.ah_surface_2), dp(8).toFloat())
            setPadding(dp(10), dp(6), dp(10), dp(6))
        }
        val title = TextView(this).apply {
            text = "思考摘要（${contentText.length} 字） · 点击展开"
            textSize = 11.5f
            setTextColor(colorRes(R.color.ah_muted))
        }
        val body = TextView(this).apply {
            text = contentText
            textSize = 12f
            setTextColor(colorRes(R.color.ah_text))
            setTextIsSelectable(true)
            visibility = View.GONE
            setPadding(0, dp(6), 0, 0)
        }
        col.addView(title)
        col.addView(body)
        col.setOnClickListener {
            open[0] = !open[0]
            body.visibility = if (open[0]) View.VISIBLE else View.GONE
            title.text = if (open[0]) "思考摘要 · 点击收起" else "思考摘要（${contentText.length} 字） · 点击展开"
        }
        return col
    }

    private fun buildToolBlockCard(t: ToolBlockUi): View {
        val open = booleanArrayOf(false)
        val isCall = t.blockType == "tool-call"
        val col = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = roundBg(colorRes(R.color.ah_surface_2), dp(8).toFloat(), colorRes(if (t.isError) android.R.color.holo_red_light else R.color.ah_line), dp(1))
            setPadding(dp(10), dp(6), dp(10), dp(6))
        }
        val peek = t.content.replace(Regex("\\s+"), " ").take(60)
        val title = TextView(this).apply {
            text = (if (isCall) "工具调用 · " else "工具结果 · ") + (t.name.ifEmpty { "tool" }) + (if (peek.isNotEmpty()) "  $peek" else "")
            textSize = 11.5f
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
            setTextColor(colorRes(if (t.isError) android.R.color.holo_red_light else R.color.ah_accent))
        }
        val body = TextView(this).apply {
            text = t.content
            textSize = 12f
            typeface = Typeface.MONOSPACE
            setTextColor(colorRes(R.color.ah_text))
            setTextIsSelectable(true)
            visibility = View.GONE
            setPadding(0, dp(6), 0, 0)
        }
        col.addView(title)
        col.addView(body)
        col.setOnClickListener {
            open[0] = !open[0]
            body.visibility = if (open[0]) View.VISIBLE else View.GONE
        }
        return col
    }

    private fun togglePin() {
        val hub = HubClient.get(this)
        hub.rpc("mwAgentSessionPin", JSONObject().put("id", sessionId).put("pinned", !pinned)) { res ->
            if (res.isSuccess) { pinned = !pinned; updatePinText() }
            else Toast.makeText(this, res.exceptionOrNull()?.message ?: "操作失败", Toast.LENGTH_SHORT).show()
        }
    }

    override fun onResume() {
        super.onResume()
        applyInputGestureExclusion(true)
        val hub = HubClient.get(this)
        hub.addListener(this)
        hub.ensureConnected()
        hub.checkAliveOnForeground()
        restoreFromCache()
        loadDetail(scrollBottom = true, quiet = false)
        scheduleNextPoll()
    }

    /** 输入栏左下（麦克风/取消）与右下（编辑/发送）常驻手势排除区：防止按住滑向按钮时触发系统侧滑返回 */
    private fun applyInputGestureExclusion(enable: Boolean) {
        if (android.os.Build.VERSION.SDK_INT < 29) return
        try {
            val host = window.decorView.findViewById<ViewGroup>(android.R.id.content) ?: return
            val apply = {
                try {
                    if (!enable || host.height <= 0) {
                        if (!enable) host.systemGestureExclusionRects = emptyList()
                    } else {
                        val w = host.width
                        val h = host.height
                        val zoneW = dp(210)
                        val zoneH = dp(110)
                        host.systemGestureExclusionRects = listOf(
                            android.graphics.Rect(0, h - zoneH, zoneW, h),
                            android.graphics.Rect(w - zoneW, h - zoneH, w, h)
                        )
                    }
                } catch (_: Exception) {}
            }
            apply()
            host.post(apply)
        } catch (_: Exception) {}
    }

    override fun onMultiWindowModeChanged(isInMultiWindowMode: Boolean) {
        super.onMultiWindowModeChanged(isInMultiWindowMode)
        val v = rootLayoutRef ?: return
        v.post { if (rootRefReadyCheck()) updateWindowModeForSize(v.width, v.height) }
    }

    private fun rootRefReadyCheck(): Boolean = ::headerView.isInitialized && ::composerWrap.isInitialized

    private fun applyHeaderPadding() {
        if (!::headerView.isInitialized) return
        val topInset = if (compactTinyMode) 0 else lastBarsTop
        val padH = if (compactHeaderMode) dp(6) else dp(8)
        val padEnd = if (compactHeaderMode) dp(8) else dp(10)
        val padV = if (compactTinyMode) dp(3) else dp(8)
        headerView.setPadding(padH, padV + topInset, padEnd, padV)
    }

    /** 极小自由窗口/小窗尺寸下切换紧凑视图，避免固定头部与工具条把小高度根容器全部占满并裁掉消息区 */
    private fun updateWindowModeForSize(w: Int, h: Int) {
        if (w <= 0 || h <= 0 || !rootRefReadyCheck()) return
        val density = resources.displayMetrics.density
        val wDp = w / density
        val hDp = h / density
        val nextCompactHeader = if (compactHeaderMode) wDp < 280f else wDp < 260f
        val nextTiny = if (compactTinyMode) hDp < 220f else hDp < 200f
        if (nextCompactHeader == compactHeaderMode && nextTiny == compactTinyMode) return
        compactHeaderMode = nextCompactHeader
        compactTinyMode = nextTiny
        android.util.Log.i(
            "SessionDetail",
            "window mode switch: ${w}x${h}px (${wDp}dp x ${hDp}dp) multiWindow=$isInMultiWindowMode pip=$isInPictureInPictureMode"
        )
        applyHeaderPadding()
        updateToolsBtn()
        pinTv.visibility = if (compactHeaderMode) View.GONE else View.VISIBLE
        modelBar.visibility = if (SessionListAndChatLogic.supportsModelSwitch(agentType)) View.VISIBLE else View.GONE
        stateBarTv.visibility = if (compactTinyMode) View.GONE else View.VISIBLE
        composerWrap.visibility = if (compactTinyMode) View.GONE else View.VISIBLE
        if (compactTinyMode && !tinyTipShown) {
            tinyTipShown = true
            Toast.makeText(this, "窗口过小已切紧凑视图；放大窗口可恢复输入与工具条", Toast.LENGTH_LONG).show()
        }
    }

    override fun onPause() {
        HubClient.get(this).removeListener(this)
        handler.removeCallbacks(pollRunnable)
        handler.removeCallbacks(eventReload)
        handler.removeCallbacks(detailRetryRunnable)
        voicePanel?.cancelAndDismiss()
        applyInputGestureExclusion(false)
        super.onPause()
    }

    private val ttsIconListener: () -> Unit = {
        if (::messagesCol.isInitialized) com.cotton1216.agenthub.render.MessageActionHelper.refreshSpeakerIcons(messagesCol)
    }

    override fun onDestroy() {
        com.cotton1216.agenthub.render.MessageSpeaker.removeListener(ttsIconListener)
        voicePanel?.cancelAndDismiss()
        com.cotton1216.agenthub.render.MessageSpeaker.stop()
        handler.removeCallbacksAndMessages(null)
        super.onDestroy()
    }

    private fun scheduleNextPoll() {
        handler.removeCallbacks(pollRunnable)
        val active = sending || isSessionRunningNow || lastHubRefreshing
        handler.postDelayed(pollRunnable, if (active) 1300 else 4000)
    }

    private fun restoreFromCache() {
        if (restoredCache || sessionId.isEmpty()) return
        restoredCache = true
        localCache.loadDetail(sessionId) { cached ->
            if (isFinishing || cached == null || cached.messages.isEmpty()) return@loadDetail
            if (cachedRawMessages.isNotEmpty()) return@loadDetail // 网络已抢先返回并渲染
            cachedRawMessages = cached.messages
            lastSavedCacheFp = cacheFingerprintOf(cached.messages)
            cached.session?.let { applySessionMeta(it) }
            val items = cached.messages.map { MessageItem.fromJson(it) }
                .sortedBy { if (it.at > 0) it.at else Long.MAX_VALUE }
            renderMessageItems(items, scrollBottom = true, keepScroll = false)
            lastMaxSeqSeen = SessionCacheMerger.maxSeqOf(cachedRawMessages)
            if (HubClient.get(this).isOnline && !freshNetworkArrived) {
                stateBarTv.text = "已显示本地缓存，同步最新中…"
            } else if (!HubClient.get(this).isOnline) {
                stateBarTv.text = "离线中 · 显示本地缓存"
            }
            updateBackBottomBtn()
        }
    }

    private fun applySessionMeta(session: org.json.JSONObject) {
        titleTv.text = session.optString("title").ifEmpty { titleText }
        val newType = session.optString("agent_type", agentType)
        if (newType != agentType) {
            agentType = newType
            MessageCardBuilder.setAgentType(sessionId, agentType)
        }
        pinned = session.optInt("pinned", 0) == 1 || session.optBoolean("pinned", false)
        sessionModel = session.optString("model", sessionModel)
        sessionEffort = session.optString("effort", sessionEffort)
        modelBar.visibility = if (SessionListAndChatLogic.supportsModelSwitch(agentType)) View.VISIBLE else View.GONE
        updateModelBar()
        updatePinText()
    }

    private fun effortLabel(eff: String): String = when (eff) {
        "" -> "默认强度"
        "none" -> "无"
        "minimal" -> "最低"
        "low" -> "低"
        "medium" -> "中"
        "high" -> "高"
        "xhigh" -> "极高"
        "max" -> "最高"
        else -> eff
    }

    private fun updateModelBar() {
        if (!::modelChipTv.isInitialized) return
        val shortName = com.cotton1216.agenthub.ui.ModelBrandIcon.shortLabel(sessionModel)
        modelChipTv.text = if (shortName.isEmpty()) "默认模型 ⌄" else "$shortName ⌄"
        val icon = androidx.core.content.ContextCompat.getDrawable(this, com.cotton1216.agenthub.ui.ModelBrandIcon.resFor(sessionModel, agentType))
        if (icon != null) {
            icon.setBounds(0, 0, dp(16), dp(16))
            modelChipTv.setCompoundDrawables(icon, null, null, null)
            modelChipTv.compoundDrawablePadding = dp(5)
        }
        effortChipTv.text = "推理：${effortLabel(sessionEffort)} ⌄"
    }

    private fun openModelSelector() {
        ModelSelectorDialog.show(this, sessionId, sessionModel, sessionEffort, agentType = agentType) { m, e ->
            sessionModel = m
            sessionEffort = e
            updateModelBar()
            localCache.updateSessionMeta(sessionId, org.json.JSONObject().put("id", sessionId).put("agent_type", agentType).put("title", titleTv.text.toString()).put("pinned", if (pinned) 1 else 0).put("model", m).put("effort", e))
        }
    }

    private fun distanceToBottomPx(): Int {
        val child = scrollView.getChildAt(0) ?: return 0
        val range = maxOf(child.height, scrollView.computeVerticalScrollRange())
        val offset = scrollView.computeVerticalScrollOffset()
        return (range - scrollView.height - offset).coerceAtLeast(0)
    }

    private fun updateBackBottomBtn() {
        val btn = backBottomBtn ?: return
        val dist = distanceToBottomPx()
        val show = dist > dp(360) || (newBelowCount > 0 && dist > dp(110))
        if (newBelowCount > 0) btn.text = "↓ $newBelowCount 条新消息" else btn.text = "↓ 回到底部"
        if (show == backBtnVisible) return
        backBtnVisible = show
        btn.animate().cancel()
        if (show) {
            btn.alpha = 1f
            btn.translationY = 0f
            btn.visibility = View.VISIBLE
        } else {
            btn.alpha = 0f
            btn.visibility = View.GONE
        }
    }

    private fun scrollToBottomSmooth() {
        newBelowCount = 0
        try {
            val child = scrollView.getChildAt(0) ?: return
            val target = maxOf(0, child.height - scrollView.height + scrollView.paddingBottom)
            scrollView.smoothScrollTo(0, target)
            handler.postDelayed({ updateBackBottomBtn() }, 320)
        } catch (_: Exception) {}
    }

    private fun loadDetail(scrollBottom: Boolean, quiet: Boolean) {
        val hub = HubClient.get(this)
        if (!hub.isOnline) {
            hub.ensureConnected()
            if (!voiceHolding && !sending) {
                stateBarTv.text = if (cachedRawMessages.isNotEmpty()) "离线中 · 显示本地缓存（点击重连）" else "连接未就绪，正在重连…（点击立即重连）"
            }
            if (cachedRawMessages.isEmpty()) scheduleDetailRetry()
            return
        }
        if (detailRpcInFlight) {
            pendingDetailReload = Pair(scrollBottom || (pendingDetailReload?.first == true), quiet && (pendingDetailReload?.second ?: true))
            return
        }
        detailRpcInFlight = true
        val useFull = forceFullNext
        forceFullNext = false
        val fromSeq = if (!useFull) SessionCacheMerger.nextFromSeq(cachedRawMessages) else 0L
        val params = org.json.JSONObject().put("id", sessionId).put("includeTools", showTools).put("refresh", true)
        if (fromSeq > 0L) {
            params.put("fromSeq", fromSeq)
            // 增量锚点：把本地 seq==fromSeq 那条消息的 external_id 带给 Hub 校验，
            // 一旦外部历史重排导致同 seq 换了消息，Hub 会直接回全量快照由本地整表替换，杜绝残留错位
            val anchorExt = cachedRawMessages.firstOrNull { it.optLong("seq", 0L) == fromSeq }?.optString("external_id").orEmpty()
            if (anchorExt.isNotEmpty()) params.put("anchorExternalId", anchorExt)
        }
        val requestedFromSeq = fromSeq

        hub.rpc("mwAgentSession", params, timeoutMs = 25_000) { res ->
            detailRpcInFlight = false
            val pending = pendingDetailReload
            pendingDetailReload = null
            val data = res.getOrNull() ?: run {
                val errText = res.exceptionOrNull()?.message ?: "加载失败"
                detailFailCount++
                // 空数据界面任何拉取失败都必须给出明确反馈并自动退避重试，不再因 quiet 静默卡在「正在加载会话…」
                if (cachedRawMessages.isEmpty()) {
                    stateBarTv.text = "$errText · 自动重试中（点击立即重试）"
                } else if (!quiet || !hub.isOnline) {
                    stateBarTv.text = "同步失败（显示本地缓存）· 点击重试"
                }
                if (pending != null) handler.postDelayed({ loadDetail(pending.first, pending.second || cachedRawMessages.isEmpty()) }, 350L)
                else scheduleDetailRetry()
                return@rpc
            }
            detailFailCount = 0
            handler.removeCallbacks(detailRetryRunnable)
            freshNetworkArrived = true
            lastHubRefreshing = data.optBoolean("refreshing", false)
            serverBusy = if (data.has("busy")) data.optBoolean("busy") else null
            val session = data.optJSONObject("session")
            if (session != null) applySessionMeta(session)

            val arr = data.optJSONArray("messages")
            val incoming = mutableListOf<org.json.JSONObject>()
            if (arr != null) for (i in 0 until arr.length()) arr.optJSONObject(i)?.let { incoming.add(it) }

            // 以服务端实际返回口径判断是否为全量快照（Hub 锚点不一致时会主动把增量请求降级为全量快照）
            val isFullSnapshot = if (data.has("incremental")) !data.optBoolean("incremental") else (requestedFromSeq <= 0L)
            val historyRewritten = data.optBoolean("historyRewritten", false)
            val merged = SessionCacheMerger.merge(
                existing = cachedRawMessages,
                incoming = incoming,
                isFull = isFullSnapshot,
                totalMessages = if (data.has("totalMessages")) data.optLong("totalMessages") else (if (isFullSnapshot) incoming.size.toLong() else 0L),
                minSeq = data.optLong("minSeq", 0L),
                maxSeq = data.optLong("maxSeq", 0L),
                preserveNewerExisting = !historyRewritten,
            )
            cachedRawMessages = merged.messages
            // 只有合并后内容真正变化才写手机磁盘缓存，避免空闲轮询每 4s 重写一次大 JSON
            val cacheFp = cacheFingerprintOf(merged.messages)
            if (cacheFp != lastSavedCacheFp) {
                lastSavedCacheFp = cacheFp
                session?.let { localCache.saveDetail(sessionId, it, merged.messages) }
            }

            val sortedList = merged.messages.map { MessageItem.fromJson(it) }
                .sortedBy { if (it.at > 0) it.at else Long.MAX_VALUE }
            val curMax = SessionCacheMerger.maxSeqOf(merged.messages)
            if (lastMaxSeqSeen > 0L && curMax > lastMaxSeqSeen && distanceToBottomPx() > dp(360)) {
                newBelowCount += (curMax - lastMaxSeqSeen).toInt().coerceAtMost(99)
            }
            lastMaxSeqSeen = curMax

            // 按真实发生时间 at 升序排列（增量补录的历史消息 seq 较大但 at 较早，不能按 seq 直接排）
            toolBlocksCount = data.optInt("toolBlocksCount", 0)
            val toolArr = if (showTools) data.optJSONArray("toolBlocks") else null
            val tools = mutableListOf<ToolBlockUi>()
            if (toolArr != null) {
                for (i in 0 until toolArr.length()) {
                    val o = toolArr.optJSONObject(i) ?: continue
                    tools.add(ToolBlockUi(o.optString("blockType"), o.optString("name"), o.optString("content"), o.optBoolean("isError", false), o.optLong("at", 0L)))
                }
            }
            updateToolsBtn()
            val runningProgressAts = sortedList.filter { it.isRunningProgress }.map { it.at }
            val running = SessionListAndChatLogic.computeDetailRunning(serverBusy, runningProgressAts, sending, System.currentTimeMillis())
            if (!voiceHolding) {
                stateBarTv.text = when {
                    uploading -> stateBarTv.text
                    sending -> "消息发送中，回复实时同步…"
                    running -> "正在执行，可直接点「插话」或输入内容后点「插话」"
                    else -> if (pendingFiles.isNotEmpty()) "已选 ${pendingFiles.size} 个附件，点「发送」发送" else ""
                }
            }
            isSessionRunningNow = running
            updateButtons(running)

            renderMessageItems(sortedList, if (showTools) tools else emptyList(), scrollBottom = scrollBottom, keepScroll = true)
            hub.rpc("mwAgentSessionMarkRead", org.json.JSONObject().put("id", sessionId), timeoutMs = 10_000) {}
            if (agentType in listOf("doubao", "workbuddy", "ruyi") && sortedList.isEmpty() && !openedTriggered) {
                openedTriggered = true
                hub.rpc("mwAgentSessionOpen", org.json.JSONObject().put("id", sessionId), timeoutMs = 120_000) { _ ->
                    handler.post {
                        forceFullNext = true
                        loadDetail(scrollBottom = true, quiet = true)
                    }
                }
            }
            if (merged.needsFullReload) {
                forceFullNext = true
                handler.post { loadDetail(scrollBottom = false, quiet = true) }
            } else if (pending != null) {
                handler.post { loadDetail(pending.first, pending.second) }
            }
        }
    }

    private fun scheduleDetailRetry() {
        handler.removeCallbacks(detailRetryRunnable)
        if (!isFinishing && !isDestroyed) {
            handler.postDelayed(detailRetryRunnable, HubReconnectLogic.detailRetryDelayMs(detailFailCount.coerceAtLeast(1)))
        }
    }

    private fun cacheFingerprintOf(list: List<JSONObject>): String = buildString {
        append(list.size).append(':').append(SessionCacheMerger.maxSeqOf(list)).append(':')
        for (m in list) append(m.optLong("seq")).append(':').append(m.optString("body").hashCode()).append(':')
    }

    private fun messageCellFp(m: MessageItem): String = buildString {
        append(m.kind).append(':').append(m.status).append(':').append(m.stepCount).append(':').append(m.forked).append(':')
            .append(m.body.hashCode()).append(':').append(m.currentText.hashCode()).append(':')
            .append(m.images.size).append(':').append(m.files.size).append(':').append(m.reasoning.hashCode()).append(':')
            .append(m.at).append(':').append(m.id)
    }

    private fun innerCardLp() = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)

    private fun setSlotChild(slot: FrameLayout, card: View) {
        slot.removeAllViews()
        slot.addView(card, innerCardLp())
        MessageSpeakerHolder.refresh(slot)
    }

    private object MessageSpeakerHolder {
        fun refresh(v: View) = com.cotton1216.agenthub.render.MessageActionHelper.refreshSpeakerIcons(v)
    }

    private fun finishActiveRevealNow() {
        revealRunnable?.let { handler.removeCallbacks(it) }
        revealRunnable = null
        val slot = revealSlot
        val fm = revealMsg
        val key = revealActiveKey
        revealActiveKey = null
        revealSlot = null
        revealMsg = null
        if (slot != null && fm != null && key != null && renderedRowViews[key] === slot) {
            setSlotChild(slot, com.cotton1216.agenthub.render.MessageCardBuilder.build(this, sessionId, fm) {})
        }
    }

    private fun renderMessageItems(list: List<MessageItem>, tools: List<ToolBlockUi> = emptyList(), scrollBottom: Boolean, keepScroll: Boolean) {
        val fp = buildString {
            append(titleTv.text).append(';').append(pinned).append(';').append(showTools).append(';')
            for (m in list) {
                append(m.seq).append(':').append(m.at).append(':').append(m.kind).append(':').append(m.status).append(':')
                    .append(m.stepCount).append(':').append(m.forked).append(':')
                    .append(m.body.hashCode()).append(':').append(m.currentText.hashCode()).append(':')
                    .append(m.images.size).append(':').append(m.files.size).append(':').append(m.reasoning.hashCode()).append('|')
            }
            for (t in tools) append('T').append(t.at).append(':').append(t.content.hashCode()).append('|')
        }
        if (fp == lastListFingerprint && messagesCol.childCount > 0) return
        lastListFingerprint = fp

        val hadInputFocus = inputEt.hasFocus()
        val oldScrollY = scrollView.scrollY
        val atBottom = !scrollView.canScrollVertically(1) || scrollBottom

        // 新一轮刷新到来时，先把上一轮未播完的打字机立即补全，保证任何时刻都不会残留半截文本
        finishActiveRevealNow()

        val cells = mutableListOf<DetailCell>()
        val usedKeys = HashSet<String>()
        fun uniqueKey(raw: String): String {
            var k = raw
            var n = 2
            while (!usedKeys.add(k)) k = "$raw#${n++}"
            return k
        }

        if (list.isEmpty() && tools.isEmpty()) {
            cells.add(DetailCell(key = "__empty__", fp = "empty"))
        } else {
            val rows = mutableListOf<MixedRow>()
            for (m in list) rows.add(MixedRow(msg = m, at = if (m.at > 0) m.at else Long.MAX_VALUE))
            if (showTools) for (t in tools) rows.add(MixedRow(tool = t, at = if (t.at > 0) t.at else Long.MAX_VALUE))
            rows.sortBy { it.at }
            for (r in rows) {
                val m = r.msg
                if (m != null) {
                    val baseKey = uniqueKey(if (m.seq > 0) "m_${m.seq}" else "m_at_${m.at}")
                    if (m.reasoning.isNotBlank()) cells.add(DetailCell(key = "$baseKey:r", fp = "r:${m.reasoning.hashCode()}", reasoning = m.reasoning))
                    cells.add(DetailCell(key = baseKey, fp = messageCellFp(m), msg = m))
                } else if (r.tool != null) {
                    val t = r.tool
                    cells.add(DetailCell(key = uniqueKey("t_${t.at}_${t.content.hashCode()}"), fp = "t:${t.name}:${t.isError}:${t.content.hashCode()}", tool = t))
                }
            }
        }

        val prevViews = HashMap(renderedRowViews)
        val prevFps = HashMap(renderedRowFps)
        val prevTexts = HashMap(renderedFullTexts)
        val presentKeys = prevViews.keys.filter { renderedRowViews[it]?.let { v -> messagesCol.indexOfChild(v) >= 0 } == true }.toSet()

        // 选一条最适合打字机流式揭示的回复（本批最后一条、纯文本/普通 Markdown 且无附件的新回复或前缀续写增长）
        var revealTargetCell: DetailCell? = null
        var revealStartChars = 0
        if (initialPaintDone) {
            for (c in cells) {
                val m = c.msg ?: continue
                if (m.isUser || m.isProgress || m.images.isNotEmpty() || m.files.isNotEmpty()) continue
                val txt = m.body
                if (txt.length < 8 || txt.contains("```")) continue
                val prevText = prevTexts[c.key]
                val isContinuation = prevText != null && prevViews[c.key] != null && txt.startsWith(prevText) && txt.length > prevText.length
                val isBrandNew = prevViews[c.key] == null && !presentKeys.contains(c.key)
                if (isContinuation) {
                    revealTargetCell = c
                    revealStartChars = prevText!!.length
                } else if (isBrandNew && prevText != txt) {
                    revealTargetCell = c
                    revealStartChars = minOf(txt.length, 12)
                }
            }
        }

        val desiredViews = mutableListOf<View>()
        val newViewsMap = LinkedHashMap<String, View>()
        val newFps = HashMap<String, String>()
        val newTexts = HashMap<String, String>()
        val newlyAddedViews = mutableListOf<View>()
        val allowAnimate = initialPaintDone

        for (c in cells) {
            val prevOuter = if (presentKeys.contains(c.key)) prevViews[c.key] else null
            val fpSame = prevOuter != null && prevFps[c.key] == c.fp
            val m = c.msg
            if (m == null) {
                val v: View = when {
                    c.reasoning != null -> buildReasoningCard(c.reasoning).apply {
                        layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                            topMargin = dp(4); bottomMargin = dp(2); marginStart = dp(34); marginEnd = dp(8)
                        }
                    }
                    c.tool != null -> buildToolBlockCard(c.tool).apply {
                        layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                            topMargin = dp(3); bottomMargin = dp(3); marginStart = dp(22); marginEnd = dp(8)
                        }
                    }
                    else -> TextView(this).apply {
                        text = "暂无消息"
                        textSize = 14f
                        gravity = Gravity.CENTER
                        setTextColor(colorRes(R.color.ah_muted))
                        setPadding(0, dp(50), 0, 0)
                    }
                }
                val finalV = if (fpSame) prevOuter!! else v
                desiredViews.add(finalV)
                newViewsMap[c.key] = finalV
                newFps[c.key] = c.fp
                if (allowAnimate && finalV !== prevOuter) newlyAddedViews.add(finalV)
                continue
            }

            // 消息气泡统一包一层固定槽位 FrameLayout：后续打字或内容更新只换槽内卡片，不动 messagesCol 的子视图顺序与位置
            val slot = (prevOuter as? FrameLayout) ?: FrameLayout(this).apply {
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
            }
            if (revealTargetCell?.key == c.key) {
                val startN = revealStartChars.coerceIn(0, m.body.length)
                if (!fpSame || revealStartChars < m.body.length) {
                    setSlotChild(slot, com.cotton1216.agenthub.render.MessageCardBuilder.build(this, sessionId, m.copy(body = m.body.take(startN))) {})
                }
            } else if (!fpSame) {
                setSlotChild(slot, com.cotton1216.agenthub.render.MessageCardBuilder.build(this, sessionId, m) {})
            }
            desiredViews.add(slot)
            newViewsMap[c.key] = slot
            newFps[c.key] = c.fp
            newTexts[c.key] = m.body
            if (allowAnimate && prevOuter == null) newlyAddedViews.add(slot)
        }

        // 增量 Diff 挂载：只移除消失的行、只移动位置变化的行，已就位的未变化 View 完全不动（不闪图、不打断选中态）
        val desiredSet = desiredViews.toHashSet()
        val toRemove = mutableListOf<View>()
        for (idx in 0 until messagesCol.childCount) {
            val ch = messagesCol.getChildAt(idx) ?: continue
            if (!desiredSet.contains(ch)) toRemove.add(ch)
        }
        for (v in toRemove) messagesCol.removeView(v)
        for ((idx, v) in desiredViews.withIndex()) {
            val cur = messagesCol.indexOfChild(v)
            if (cur != idx) {
                if (cur >= 0) messagesCol.removeViewAt(cur)
                val lp = if (v.layoutParams is LinearLayout.LayoutParams) v.layoutParams
                         else LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
                messagesCol.addView(v, idx, lp)
            }
        }

        renderedRowViews.clear(); renderedRowViews.putAll(newViewsMap)
        renderedRowFps.clear(); renderedRowFps.putAll(newFps)
        renderedFullTexts.clear(); renderedFullTexts.putAll(newTexts)

        if (allowAnimate) {
            for ((order, v) in newlyAddedViews.withIndex()) {
                v.animate().cancel()
                v.alpha = 0f
                v.translationY = dp(10).toFloat()
                v.animate().alpha(1f).translationY(0f).setDuration(240L).setStartDelay(minOf(order, 4) * 35L).start()
            }
        }

        com.cotton1216.agenthub.render.MessageActionHelper.refreshSpeakerIcons(messagesCol)
        initialPaintDone = true

        val rc = revealTargetCell
        if (rc != null && rc.msg != null && revealStartChars < rc.msg.body.length) {
            revealActiveKey = rc.key
            revealSlot = renderedRowViews[rc.key] as? FrameLayout
            revealMsg = rc.msg
            revealFullText = rc.msg.body
            revealShown = revealStartChars.coerceIn(0, revealFullText.length)
            revealFollowBottom = atBottom
            val tick = object : Runnable {
                override fun run() {
                    val slot = revealSlot ?: return
                    if (revealActiveKey == null) return
                    val targetLen = revealFullText.length
                    val remain = targetLen - revealShown
                    if (remain <= 0) {
                        finishActiveRevealNow()
                        return
                    }
                    val step = maxOf(5, (remain * 0.28).toInt() + 1)
                    revealShown = minOf(targetLen, revealShown + step)
                    val fm = revealMsg ?: return
                    val done = revealShown >= targetLen
                    val display = if (done) fm else fm.copy(body = revealFullText.take(revealShown))
                    setSlotChild(slot, com.cotton1216.agenthub.render.MessageCardBuilder.build(this@SessionDetailActivity, sessionId, display) {})
                    if (revealFollowBottom && !scrollView.isPressed) scrollToBottomNow()
                    if (!done) {
                        handler.postDelayed(this, 28L)
                    } else {
                        revealRunnable = null
                        revealActiveKey = null
                        revealSlot = null
                        revealMsg = null
                    }
                }
            }
            revealRunnable = tick
            handler.postDelayed(tick, 36L)
        }

        scrollView.post {
            if (revealRunnable != null) {
                if (atBottom && !scrollView.isPressed) scrollToBottomNow()
            } else if (atBottom) {
                scrollToBottomSmooth()
            } else if (keepScroll) {
                scrollView.scrollTo(0, oldScrollY)
            }
            updateBackBottomBtn()
        }
        if (hadInputFocus && !inputEt.hasFocus()) inputEt.requestFocus()
    }

    private fun updateButtons(running: Boolean) {
        // 执行中不锁死发送按钮：后端支持 queue=true 排队发送，仅上传附件时禁用以避免重复提交
        sendBtn.isEnabled = SessionListAndChatLogic.canSendNow(uploading)
        sendBtn.alpha = if (sendBtn.isEnabled) 1f else 0.55f
        interruptBtn.visibility = if (running && !uploading) View.VISIBLE else View.GONE
    }

    /** 在后台线程同步等待一次 RPC 结果（回调由 HubClient 主线程派发） */
    private fun awaitRpc(hub: HubClient, method: String, params: JSONObject, timeoutMs: Long): Result<JSONObject> {
        val latch = CountDownLatch(1)
        val ref = AtomicReference<Result<JSONObject>>()
        hub.rpc(method, params, timeoutMs = timeoutMs) { r ->
            ref.set(r)
            latch.countDown()
        }
        if (!latch.await(timeoutMs + 10_000L, TimeUnit.MILLISECONDS)) {
            return Result.failure(Exception("请求超时，请检查网络后重试"))
        }
        return ref.get() ?: Result.failure(Exception("请求无响应"))
    }

    private fun uploadOneFile(hub: HubClient, pf: PendingFile, fileIndex: Int, totalFiles: Int): JSONObject {
        val uploadId = UUID.randomUUID().toString().replace("-", "")
        val raf = java.io.RandomAccessFile(pf.localFile, "r")
        try {
            var offset = 0L
            val buf = ByteArray(CHUNK_BYTES)
            while (offset < pf.size) {
                val len = minOf(CHUNK_BYTES.toLong(), pf.size - offset).toInt()
                raf.seek(offset)
                raf.readFully(buf, 0, len)
                val b64 = Base64.encodeToString(if (len == buf.size) buf else buf.copyOf(len), Base64.NO_WRAP)
                val pct = ((offset + len) * 100L / pf.size).toInt()
                runOnUiThread {
                    stateBarTv.text = "正在上传附件 ${fileIndex + 1}/$totalFiles「${pf.name}」 $pct%"
                }
                val params = JSONObject()
                    .put("uploadId", uploadId)
                    .put("name", pf.name)
                    .put("size", pf.size)
                    .put("mime", pf.mime)
                    .put("offset", offset)
                    .put("dataBase64", b64)
                var lastErr = "上传失败"
                var okRes: JSONObject? = null
                // 分片级重试 3 次：服务端按 offset 幂等，重发同一块不会写重
                for (attempt in 1..3) {
                    val res = awaitRpc(hub, "mwAgentUploadChunk", params, 90_000L)
                    if (res.isSuccess) {
                        okRes = res.getOrNull()
                        break
                    }
                    lastErr = res.exceptionOrNull()?.message ?: "网络错误"
                    Thread.sleep(600L * attempt)
                }
                val json = okRes ?: throw IllegalStateException("上传「${pf.name}」失败：$lastErr")
                offset = json.optLong("received", offset + len)
                if (offset >= pf.size) {
                    return JSONObject()
                        .put("name", json.optString("name").ifEmpty { pf.name })
                        .put("path", json.optString("path"))
                        .put("size", json.optLong("size", pf.size))
                        .put("mime", json.optString("mime").ifEmpty { pf.mime })
                }
            }
            throw IllegalStateException("上传未完成")
        } finally {
            raf.close()
        }
    }

    private fun sendMessage() {
        val body = inputEt.text.toString().trim()
        if (body.isEmpty() && pendingFiles.isEmpty()) return
        if (uploading) return
        val hub = HubClient.get(this)
        if (!hub.isOnline) {
            Toast.makeText(this, "连接未就绪，请稍候重试", Toast.LENGTH_SHORT).show()
            return
        }
        val filesToSend = pendingFiles.toList()
        sending = true
        if (filesToSend.isNotEmpty()) uploading = true
        updateButtons(true)
        scheduleNextPoll()

        Thread {
            val uploadedArr = JSONArray()
            try {
                filesToSend.forEachIndexed { idx, pf ->
                    val uploaded = uploadOneFile(hub, pf, idx, filesToSend.size)
                    uploadedArr.put(uploaded)
                }
                runOnUiThread {
                    uploading = false
                    inputEt.setText("")
                    pendingFiles.removeAll(filesToSend)
                    filesToSend.forEach { it.localFile.delete() }
                    renderPendingBar()
                    stateBarTv.text = "消息发送中，回复实时同步…"
                    val clientMsgId = UUID.randomUUID().toString()
                    val params = JSONObject().put("id", sessionId).put("body", body).put("clientMsgId", clientMsgId).put("queue", true)
                    if (uploadedArr.length() > 0) params.put("attachments", uploadedArr)
                    hub.rpc("mwAgentSessionSend", params, timeoutMs = 15 * 60_000) { res ->
                        sending = false
                        updateButtons(false)
                        scheduleNextPoll()
                        val queuedObj = res.getOrNull()
                        if (queuedObj?.optBoolean("queued") == true) {
                            val pos = queuedObj.optInt("position", 1)
                            stateBarTv.text = "已加入排队（第 $pos 位），当前任务完成后自动执行"
                            Toast.makeText(this, "已加入排队（第 $pos 位），完成后自动发送", Toast.LENGTH_SHORT).show()
                        }
                        res.onFailure {
                            Toast.makeText(this, "发送失败：${it.message ?: "未知错误"}", Toast.LENGTH_LONG).show()
                        }
                        loadDetail(scrollBottom = true, quiet = true)
                    }
                }
            } catch (e: Exception) {
                runOnUiThread {
                    uploading = false
                    sending = false
                    updateButtons(false)
                    scheduleNextPoll()
                    stateBarTv.text = "附件上传失败，附件已保留可直接重试"
                    Toast.makeText(this, e.message ?: "附件上传失败", Toast.LENGTH_LONG).show()
                }
            }
        }.start()
    }

    private fun interruptTurn() {
        val hasDraft = inputEt.text.toString().isNotBlank() || pendingFiles.isNotEmpty()
        HubClient.get(this).rpc("mwAgentSessionInterrupt", JSONObject().put("id", sessionId), timeoutMs = 15_000) { res ->
            if (!res.isSuccess) {
                Toast.makeText(this, res.exceptionOrNull()?.message ?: "插话失败", Toast.LENGTH_SHORT).show()
                return@rpc
            }
            if (hasDraft) {
                // 插话：先停止当前轮，再把输入框草稿作为新一轮发送（queue=true 兜底串行，草稿仅在成功受理发送后清空）
                handler.postDelayed({
                    if (!uploading) sendMessage()
                }, 400L)
                Toast.makeText(this, "已停下当前轮，正在发送你的插话…", Toast.LENGTH_SHORT).show()
            } else {
                Toast.makeText(this, "已停止本轮执行，可继续输入", Toast.LENGTH_SHORT).show()
            }
            handler.postDelayed({ loadDetail(scrollBottom = false, quiet = true) }, 600L)
        }
    }


    private fun scrollToBottomNow() {
        try {
            val child = scrollView.getChildAt(0) ?: return
            val target = maxOf(0, child.height - scrollView.height + child.paddingBottom)
            scrollView.scrollTo(0, target)
        } catch (_: Exception) {}
    }

    private fun ensureInputFocused() {
        try {
            inputEt.isFocusable = true
            inputEt.isFocusableInTouchMode = true
            inputEt.requestFocus()
            val imm = getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager
            imm.showSoftInput(inputEt, InputMethodManager.SHOW_IMPLICIT)
        } catch (_: Exception) {}
    }

    // ---------- 按住说话（参考微信松手发送 / 取消 / 编辑悬浮交互） ----------
    private fun handleVoiceDown() {
        if (voicePanel?.isActive == true) return
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            voicePermissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
            return
        }
        try {
            val imm = getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager
            imm.hideSoftInputFromWindow(inputEt.windowToken, 0)
        } catch (_: Exception) {}
        micBtn.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
        val panel = voicePanel ?: createVoicePanel().also { voicePanel = it }
        val started = panel.beginHold()
        if (started) {
            voiceHolding = true
            updateMicVisual(true)
        } else {
            voiceHolding = false
            updateMicVisual(false)
            launchSystemVoiceIntent()
        }
    }

    private fun createVoicePanel(): VoiceHoldPanel =
        VoiceHoldPanel(this, object : VoiceHoldPanel.Callbacks {
            override fun onVoiceSend(text: String) {
                sendVoiceText(text)
            }

            override fun onVoiceEdit(text: String) {
                val clean = text.trim()
                if (clean.isEmpty()) return
                val base = inputEt.text.toString().trimEnd()
                val merged = if (base.isEmpty()) clean else "$base $clean"
                inputEt.setText(merged)
                inputEt.setSelection(merged.length)
                ensureInputFocused()
            }

            override fun onVoiceActiveChanged(active: Boolean) {
                voiceHolding = active
                updateMicVisual(active)
                if (!active && !isFinishing && !isDestroyed) {
                    loadDetail(scrollBottom = false, quiet = true)
                }
            }
        })

    private fun sendVoiceText(text: String) {
        val clean = text.trim()
        if (clean.isEmpty()) return
        if (sending || uploading) {
            Toast.makeText(this, "上一条消息仍在发送中，请稍候再试", Toast.LENGTH_SHORT).show()
            return
        }
        val hub = HubClient.get(this)
        if (!hub.isOnline) {
            Toast.makeText(this, "连接未就绪，请稍候重试", Toast.LENGTH_SHORT).show()
            return
        }
        sending = true
        updateButtons(true)
        scheduleNextPoll()
        stateBarTv.text = "语音消息发送中，回复实时同步…"
        val params = JSONObject()
            .put("id", sessionId)
            .put("body", clean)
            .put("clientMsgId", UUID.randomUUID().toString())
            .put("queue", true)
        hub.rpc("mwAgentSessionSend", params, timeoutMs = 15 * 60_000) { res ->
            sending = false
            updateButtons(false)
            scheduleNextPoll()
            val queuedObj = res.getOrNull()
            if (queuedObj?.optBoolean("queued") == true) {
                val pos = queuedObj.optInt("position", 1)
                stateBarTv.text = "语音消息已加入排队（第 $pos 位），完成后自动执行"
                Toast.makeText(this, "已加入排队（第 $pos 位）", Toast.LENGTH_SHORT).show()
            }
            res.onFailure {
                Toast.makeText(this, "发送失败：${it.message ?: "未知错误"}", Toast.LENGTH_LONG).show()
            }
            loadDetail(scrollBottom = true, quiet = true)
        }
    }

    private fun updateMicVisual(active: Boolean) {
        if (!::micBtn.isInitialized) return
        if (active) {
            micBtn.background = roundBg(Color.parseColor("#95EC69"), dp(20).toFloat())
            micBtn.setColorFilter(Color.parseColor("#14532D"))
        } else {
            micBtn.background = roundBg(colorRes(R.color.ah_surface), dp(20).toFloat(), colorRes(R.color.ah_line), dp(1))
            micBtn.setColorFilter(colorRes(R.color.ah_text))
        }
    }

    private fun launchSystemVoiceIntent() {
        try {
            val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, "zh-CN")
                putExtra(RecognizerIntent.EXTRA_PROMPT, "请说出要发送的内容")
            }
            voiceIntentLauncher.launch(intent)
        } catch (_: Exception) {
            Toast.makeText(this, "当前手机未安装语音识别服务，可改用键盘自带的语音输入", Toast.LENGTH_LONG).show()
        }
    }

    override fun onStateChanged(state: com.cotton1216.agenthub.net.ConnState, detail: String) {
        if (state == com.cotton1216.agenthub.net.ConnState.ONLINE) {
            handler.removeCallbacks(detailRetryRunnable)
            loadDetail(scrollBottom = true, quiet = cachedRawMessages.isNotEmpty())
        } else if (!sending && !voiceHolding) {
            stateBarTv.text = when (state) {
                com.cotton1216.agenthub.net.ConnState.HOST_OFFLINE -> if (cachedRawMessages.isNotEmpty()) "桌面端离线 · 显示本地缓存（自动重连中）" else "桌面端离线，正在自动重连…"
                com.cotton1216.agenthub.net.ConnState.CONNECTING, com.cotton1216.agenthub.net.ConnState.PAIRING -> if (cachedRawMessages.isNotEmpty()) "正在重连桌面端…" else "正在连接桌面端…"
                com.cotton1216.agenthub.net.ConnState.NEED_PAIR -> "设备未配对或授权已失效，请回首页重新配对"
                else -> if (cachedRawMessages.isNotEmpty()) "连接已断开 · 显示本地缓存" else "连接已断开，正在重连…"
            }
            if (state != com.cotton1216.agenthub.net.ConnState.NEED_PAIR && cachedRawMessages.isEmpty()) scheduleDetailRetry()
        }
    }

    override fun onDataChanged(reason: String) {
        handler.removeCallbacks(eventReload)
        handler.postDelayed(eventReload, 600)
    }
}
