package com.cotton1216.agenthub

import android.Manifest
import android.app.AlertDialog
import android.content.ClipData
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.provider.MediaStore
import android.speech.RecognitionListener
import android.view.MotionEvent
import android.view.inputmethod.InputMethodManager
import android.widget.ImageView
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
import android.widget.ScrollView
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import android.widget.FrameLayout
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.widget.NestedScrollView
import com.bumptech.glide.Glide
import com.google.android.material.bottomsheet.BottomSheetDialog
import com.cotton1216.agenthub.ui.WorkspaceLabel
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

private const val INITIAL_RENDER_WINDOW = 80
private const val RENDER_WINDOW_STEP = 120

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
    /** 会话名是否由本机手动改过（1=手动，上游改名后自动归零） */
    private var titleManual = 0
    private lateinit var pinTv: TextView
    private lateinit var messagesCol: LinearLayout
    private lateinit var scrollView: NestedScrollView
    private lateinit var inputEt: EditText
    private lateinit var sendBtn: TextView
    private lateinit var interruptBtn: TextView
    private lateinit var stateBarTv: TextView
    private lateinit var workspaceTv: TextView
    private var sessionCwd: String = ""
    private lateinit var pendingBar: HorizontalScrollView
    private lateinit var pendingRow: LinearLayout
    private lateinit var handoffBar: HorizontalScrollView
    private lateinit var handoffRow: LinearLayout
    /** 移动端 @ 智能体交接已选目标（每个智能体分组只保留一个，最多 5 个） */
    private val handoffTargets = mutableListOf<JSONObject>()
    private lateinit var headerView: LinearLayout
    private lateinit var composerWrap: LinearLayout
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
    private var didInitialSourceRefresh = false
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
    private var renderWindowLimit = INITIAL_RENDER_WINDOW
    private var suppressRevealOnce = false
    private var diskRestoreStarted = false
    private var cachedMetaApplied = false
    private var lastRenderInputMessages: List<MessageItem> = emptyList()
    private var lastRenderInputTools: List<ToolBlockUi> = emptyList()
    private var revealAnimator: android.animation.ValueAnimator? = null
    private var revealActiveKey: String? = null
    private var revealCardView: View? = null

    private data class DetailCell(
        val key: String,
        val fp: String,
        val msg: MessageItem? = null,
        val reasoning: String? = null,
        val tool: ToolBlockUi? = null,
        val loadMoreCount: Int = 0,
    )

    private val pendingFiles = mutableListOf<PendingFile>()
    private val MAX_FILE_BYTES = 100L * 1024L * 1024L
    private val CHUNK_BYTES = 512 * 1024

    // 相册：系统 Photo Picker，图片 + 视频多选（最多 9 个）
    private val pickMedia = registerForActivityResult(
        ActivityResultContracts.PickMultipleVisualMedia(9)
    ) { uris -> if (!uris.isNullOrEmpty()) prepareAttachments(uris) }
    // 文件：SAF 多选（PDF / Office / 压缩包 / 任意类型，含视频）
    private val pickFiles = registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        if (!uris.isNullOrEmpty()) prepareAttachments(uris)
    }
    // 拍照 / 拍视频：系统相机写入 FileProvider 输出文件
    private val takeCapture = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        handleCaptureResult(result.resultCode, result.data)
    }
    // 相机运行时权限（声明了 CAMERA 的机型上，先授权再拉起相机更稳；录像音频由系统相机 App 负责，不申请 RECORD_AUDIO）
    private val requestCameraPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { _ ->
        startCapture(captureKind)
    }
    private var captureKind: String = "photo"
    private var captureFile: File? = null

    private val pollRunnable = object : Runnable {
        override fun run() {
            loadDetail(scrollBottom = false, quiet = true)
            scheduleNextPoll()
        }
    }

    private val eventReload = Runnable { loadDetail(scrollBottom = true, quiet = true) }
    // 纯滚动到底部，不用 fullScroll(FOCUS_DOWN) 避免后台刷新抢走输入框焦点
    private val firstScrollRunnable = Runnable { scrollToBottomNow() }


    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        sessionId = intent.getStringExtra("sessionId").orEmpty()
        titleText = intent.getStringExtra("title") ?: "会话详情"
        agentType = intent.getStringExtra("agentType") ?: "agent"
        sessionCwd = WorkspaceLabel.normalize(intent.getStringExtra("cwd"))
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
            setOnLongClickListener { showTitleMenu(); true }
        }
        // 标题列（垂直）：会话名 + 紧贴下方的工作空间小字路径（无 cwd 时 GONE，标题自然居中）
        workspaceTv = TextView(this).apply {
            textSize = 10.5f
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
            gravity = Gravity.CENTER_VERTICAL
            setTextColor(colorRes(R.color.ah_muted))
            setOnClickListener { showWorkspaceDialog() }
        }
        val titleCol = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_VERTICAL
        }
        titleCol.addView(titleTv, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        titleCol.addView(workspaceTv, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            topMargin = dp(1)
        })
        headerView.addView(titleCol, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
            marginStart = dp(4); marginEnd = dp(4)
        })

        pinTv = TextView(this).apply {
            text = ""
            gravity = Gravity.CENTER
            background = null
            setCompoundDrawablesWithIntrinsicBounds(R.drawable.ic_pin_small, 0, 0, 0)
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
        headerView.addView(pinTv, LinearLayout.LayoutParams(dp(34), dp(34)))
        root.addView(headerView)
        // 顶栏底部流动光带（与主页一致）
        val flowH = maxOf(2, (resources.displayMetrics.density * 1.5f).toInt())
        root.addView(FlowLineView(this, flowH), LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, flowH))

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
                loadDetail(scrollBottom = true, quiet = false, sourceRefresh = true, forceSourceRefresh = true)
            }
        }
        renderWorkspaceLabel()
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

        // 底部：待发送附件预览条 + 微信式输入栏（左「＋」附件、中圆角输入框、右发送/插话；语音输入由手机输入法承担）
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
        handoffRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(10), dp(6), dp(10), 0)
        }
        handoffBar = HorizontalScrollView(this).apply {
            isHorizontalScrollBarEnabled = false
            addView(handoffRow)
        }
        composerWrap.addView(handoffBar, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        renderHandoffBar()

        val composer = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.BOTTOM
            // LinearLayout 默认按首行文字基线对齐：多行输入时 TextView 按钮会被拉到输入框顶部，必须关掉基线对齐
            isBaselineAligned = false
            setPadding(dp(10), dp(8), dp(10), dp(10))
        }

        val attachBtn = TextView(this).apply {
            text = "＋"
            textSize = 22f
            gravity = Gravity.CENTER
            setTextColor(colorRes(R.color.ah_text))
            background = roundBg(colorRes(R.color.ah_surface), dp(20).toFloat(), colorRes(R.color.ah_line), dp(1))
            contentDescription = "发送附件"
            setOnClickListener { showAttachMenu() }
        }
        composer.addView(attachBtn, LinearLayout.LayoutParams(dp(40), dp(40)).apply { marginEnd = dp(8); gravity = Gravity.BOTTOM })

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
            setTextColor(flowOnGradientText)
            background = flowGradientBg(dp(10).toFloat())
            setPadding(dp(14), dp(11), dp(14), dp(11))
            setOnClickListener { sendMessage() }
        }
        composer.addView(sendBtn, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(40)).apply { gravity = Gravity.BOTTOM })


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

    private fun handoffGroupKey(o: JSONObject): String {
        val kind = o.optString("kind")
        val ref = o.optString("ref")
        if (kind == "a2a") return "a2a:" + ref.trim().lowercase()
        val type = o.optString("agentType").trim().ifEmpty { if (kind == "new" && ref.startsWith("new:")) ref.removePrefix("new:") else "" }
        return if (type.isNotEmpty()) "type:$type" else ""
    }

    private fun applyHandoffSelection(chosen: List<JSONObject>) {
        val next = mutableListOf<JSONObject>()
        for (t in chosen) {
            val key = handoffGroupKey(t)
            if (key.isNotEmpty()) {
                val oldIdx = next.indexOfFirst { handoffGroupKey(it) == key }
                if (oldIdx >= 0) next.removeAt(oldIdx)
            }
            next.add(t)
        }
        handoffTargets.clear()
        handoffTargets.addAll(next.take(5))
        if (next.size > 5) Toast.makeText(this, "单次最多同时交接给 5 个目标", Toast.LENGTH_SHORT).show()
        renderHandoffBar()
    }

    private fun renderHandoffBar() {
        if (!::handoffRow.isInitialized) return
        handoffRow.removeAllViews()
        val entry = TextView(this).apply {
            text = if (handoffTargets.isEmpty()) "＠ 交接" else "＠ 交接（${handoffTargets.size}）"
            textSize = 12f
            setTextColor(if (handoffTargets.isEmpty()) colorRes(R.color.ah_text) else colorRes(R.color.ah_accent))
            setPadding(dp(10), dp(4), dp(10), dp(4))
            background = roundBg(
                if (handoffTargets.isEmpty()) colorRes(R.color.ah_surface_2) else colorRes(R.color.ah_surface_2),
                dp(12).toFloat(),
                if (handoffTargets.isEmpty()) colorRes(R.color.ah_line) else colorRes(R.color.ah_accent),
                dp(1)
            )
            setOnClickListener { showHandoffPicker() }
        }
        handoffRow.addView(entry, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginEnd = dp(6) })
        for (t in handoffTargets.toList()) {
            val label = t.optString("label").ifEmpty { t.optString("ref").ifEmpty { "目标" } }
            val chip = TextView(this).apply {
                text = "$label  ×"
                textSize = 12f
                maxLines = 1
                ellipsize = android.text.TextUtils.TruncateAt.END
                maxWidth = dp(180)
                setTextColor(colorRes(R.color.ah_accent))
                setPadding(dp(9), dp(4), dp(9), dp(4))
                background = roundBg(colorRes(R.color.ah_surface_2), dp(12).toFloat(), colorRes(R.color.ah_accent), dp(1))
                setOnClickListener {
                    val key = handoffGroupKey(t)
                    handoffTargets.removeAll { handoffGroupKey(it) == key && key.isNotEmpty() || it === t }
                    renderHandoffBar()
                }
            }
            handoffRow.addView(chip, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginEnd = dp(6) })
        }
        if (::sendBtn.isInitialized) sendBtn.text = if (handoffTargets.isNotEmpty()) "派发" else "发送"
        if (::inputEt.isInitialized) inputEt.hint = if (handoffTargets.isNotEmpty()) "输入要交接给所选智能体的任务内容…" else "发消息…"
    }

    private fun showHandoffPicker() {
        val hub = HubClient.get(this)
        if (!hub.isOnline) { Toast.makeText(this, "连接未就绪，请稍候重试", Toast.LENGTH_SHORT).show(); return }
        Toast.makeText(this, "正在加载交接目标…", Toast.LENGTH_SHORT).show()
        hub.rpc("mwAgentHandoffTargets", JSONObject().put("sourceSessionId", sessionId), timeoutMs = 20_000) { res ->
            runOnUiThread {
                val obj = res.getOrNull()
                if (obj == null) {
                    Toast.makeText(this, "加载交接目标失败：${res.exceptionOrNull()?.message ?: "网络错误"}", Toast.LENGTH_LONG).show()
                    return@runOnUiThread
                }
                val targets = mutableListOf<JSONObject>()
                fun takeArr(name: String, kind: String) {
                    val arr = obj.optJSONArray(name) ?: return
                    for (i in 0 until arr.length()) {
                        val o = arr.optJSONObject(i) ?: continue
                        val ref = o.optString("ref").ifEmpty { o.optString("sessionId").ifEmpty { o.optString("url") } }
                        if (ref.isEmpty()) continue
                        targets.add(JSONObject()
                            .put("kind", o.optString("kind").ifEmpty { kind })
                            .put("ref", ref)
                            .put("label", o.optString("label").ifEmpty { ref })
                            .put("agentType", o.optString("agentType"))
                            .put("subtitle", o.optString("subtitle")))
                    }
                }
                takeArr("sessions", "session"); takeArr("newOptions", "new"); takeArr("a2aAgents", "a2a")
                if (targets.isEmpty()) {
                    Toast.makeText(this, "当前没有可交接的目标", Toast.LENGTH_SHORT).show()
                    return@runOnUiThread
                }
                if (isFinishing || isDestroyed) return@runOnUiThread
                showHandoffTwoColumnDialog(targets)
            }
        }
    }

    /** 交接目标两列选择弹窗：左列智能体列表，右列所选智能体的会话列表（与桌面端主从结构一致）。 */
    private fun showHandoffTwoColumnDialog(targets: List<org.json.JSONObject>) {
        val ctx = this
        val allItems = targets.map { toHandoffPickerItem(it) }
        val byKey = HashMap<String, org.json.JSONObject>()
        for (o in targets) byKey["${o.optString("kind")}|${o.optString("ref")}"] = o

        var activeTab = HandoffPickerRules.ALL_TAB
        var workingSelected = handoffTargets.map { toHandoffPickerItem(it) }.distinctBy { it.key }.take(HandoffPickerRules.MAX_TARGETS)

        val rootCol = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(ctx.dp(14), ctx.dp(2), ctx.dp(14), ctx.dp(4))
        }

        val headerRow = LinearLayout(ctx).apply { orientation = LinearLayout.HORIZONTAL }
        headerRow.addView(TextView(ctx).apply {
            text = "智能体"
            textSize = 13.5f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(ctx.colorRes(R.color.ah_text))
        }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1.1f).apply { marginEnd = ctx.dp(8) })
        val sessionHeaderTv = TextView(ctx).apply {
            textSize = 13.5f
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(ctx.colorRes(R.color.ah_text))
        }
        headerRow.addView(sessionHeaderTv, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 2f))
        rootCol.addView(headerRow, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = ctx.dp(8) })

        val listHeightPx = (ctx.resources.displayMetrics.heightPixels * 0.42f).toInt().coerceIn(ctx.dp(230), ctx.dp(380))
        val bodyRow = LinearLayout(ctx).apply { orientation = LinearLayout.HORIZONTAL }

        val agentBox = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }
        val agentScroll = ScrollView(ctx).apply {
            isVerticalScrollBarEnabled = false
            addView(agentBox)
            setBackground(roundBg(ctx.colorRes(R.color.ah_surface_2), ctx.dp(10).toFloat()))
        }
        bodyRow.addView(agentScroll, LinearLayout.LayoutParams(0, listHeightPx, 1.1f).apply { marginEnd = ctx.dp(8) })

        val sessionBox = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }
        val sessionScroll = ScrollView(ctx).apply {
            isVerticalScrollBarEnabled = true
            addView(sessionBox)
        }
        bodyRow.addView(sessionScroll, LinearLayout.LayoutParams(0, listHeightPx, 2f))
        rootCol.addView(bodyRow)

        val statusTv = TextView(ctx).apply {
            textSize = 11f
            setTextColor(ctx.colorRes(R.color.ah_muted))
            setPadding(0, ctx.dp(8), 0, 0)
        }
        rootCol.addView(statusTv)

        lateinit var rebuildLists: () -> Unit

        fun makeAgentRow(col: HandoffPickerRules.AgentColumnItem): View {
            val active = activeTab == col.tabKey
            val row = LinearLayout(ctx).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(ctx.dp(6), ctx.dp(8), ctx.dp(5), ctx.dp(8))
                background = roundBg(
                    if (active) ctx.withAlpha(ctx.colorRes(R.color.ah_accent), 24) else ctx.colorRes(R.color.ah_surface_2),
                    ctx.dp(8).toFloat(),
                    if (active) ctx.colorRes(R.color.ah_accent) else null,
                    if (active) ctx.dp(1) else 0,
                )
                setOnClickListener {
                    if (activeTab != col.tabKey) {
                        activeTab = col.tabKey
                        rebuildLists()
                    }
                }
            }
            val logoRes = if (col.tabKey == HandoffPickerRules.ALL_TAB) 0 else agentLogoRes(col.tabKey)
            if (logoRes != 0) {
                row.addView(ImageView(ctx).apply { setImageResource(logoRes) }, LinearLayout.LayoutParams(ctx.dp(20), ctx.dp(20)).apply { marginEnd = ctx.dp(5) })
            } else {
                row.addView(TextView(ctx).apply {
                    text = if (col.tabKey == HandoffPickerRules.ALL_TAB) "▦" else col.label.take(1)
                    textSize = if (col.tabKey == HandoffPickerRules.ALL_TAB) 14f else 12f
                    gravity = Gravity.CENTER
                    setTextColor(ctx.colorRes(if (active) R.color.ah_accent else R.color.ah_text))
                }, LinearLayout.LayoutParams(ctx.dp(20), ctx.dp(20)).apply { marginEnd = ctx.dp(5) })
            }
            val shortName = if (col.tabKey == HandoffPickerRules.ALL_TAB) "全部" else col.label
            row.addView(TextView(ctx).apply {
                text = shortName
                textSize = 12f
                maxLines = 1
                ellipsize = android.text.TextUtils.TruncateAt.END
                if (active) setTypeface(typeface, Typeface.BOLD)
                setTextColor(ctx.colorRes(if (active) R.color.ah_accent else R.color.ah_text))
            }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            if (col.selectedCount > 0) {
                row.addView(TextView(ctx).apply {
                    text = "●"
                    textSize = 8f
                    setTextColor(ctx.colorRes(R.color.ah_accent))
                }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginEnd = ctx.dp(3) })
            }
            row.addView(TextView(ctx).apply {
                text = col.count.toString()
                textSize = 10f
                setTextColor(ctx.colorRes(R.color.ah_muted))
            })
            return row
        }

        fun makeSessionRow(item: HandoffPickerRules.TargetItem): View {
            val checked = HandoffPickerRules.isSelected(workingSelected, item)
            val row = LinearLayout(ctx).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(ctx.dp(8), ctx.dp(8), ctx.dp(8), ctx.dp(8))
                background = roundBg(
                    if (checked) ctx.withAlpha(ctx.colorRes(R.color.ah_accent), 20) else ctx.colorRes(R.color.ah_surface),
                    ctx.dp(8).toFloat(),
                    if (checked) ctx.colorRes(R.color.ah_accent) else ctx.colorRes(R.color.ah_line),
                    ctx.dp(1),
                )
                setOnClickListener {
                    val r = HandoffPickerRules.toggle(workingSelected, item)
                    if (r.limitExceeded) {
                        Toast.makeText(ctx, "单次最多同时交接给 ${HandoffPickerRules.MAX_TARGETS} 个目标", Toast.LENGTH_SHORT).show()
                    } else {
                        workingSelected = r.selected
                    }
                    rebuildLists()
                }
            }
            val textCol = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }
            textCol.addView(TextView(ctx).apply {
                text = item.label.ifEmpty { item.ref }
                textSize = 12.5f
                maxLines = 1
                ellipsize = android.text.TextUtils.TruncateAt.END
                if (checked) setTypeface(typeface, Typeface.BOLD)
                setTextColor(ctx.colorRes(if (checked) R.color.ah_accent else R.color.ah_text))
            })
            if (activeTab == HandoffPickerRules.ALL_TAB) {
                textCol.addView(TextView(ctx).apply {
                    text = HandoffPickerRules.labelForType(HandoffPickerRules.typeOf(item))
                    textSize = 10f
                    maxLines = 1
                    setTextColor(ctx.colorRes(R.color.ah_muted))
                })
            }
            row.addView(textCol, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            row.addView(TextView(ctx).apply {
                text = "✓"
                textSize = 11f
                gravity = Gravity.CENTER
                setTypeface(typeface, Typeface.BOLD)
                setTextColor(if (checked) Color.WHITE else Color.TRANSPARENT)
                background = roundBg(
                    if (checked) ctx.colorRes(R.color.ah_accent) else ctx.colorRes(R.color.ah_surface),
                    ctx.dp(4).toFloat(),
                    ctx.colorRes(if (checked) R.color.ah_accent else R.color.ah_line),
                    ctx.dp(1),
                )
            }, LinearLayout.LayoutParams(ctx.dp(18), ctx.dp(18)).apply { marginStart = ctx.dp(6) })
            return row
        }

        rebuildLists = {
            val cols = HandoffPickerRules.agentColumnItems(allItems, workingSelected)
            agentBox.removeAllViews()
            for (col in cols) {
                agentBox.addView(makeAgentRow(col), LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = ctx.dp(4) })
            }
            val currentLabel = cols.firstOrNull { it.tabKey == activeTab }?.label ?: "全部"
            sessionHeaderTv.text = if (activeTab == HandoffPickerRules.ALL_TAB) "会话列表（全部）" else "${currentLabel} 会话"
            sessionBox.removeAllViews()
            val visible = HandoffPickerRules.sessionItemsFor(allItems, activeTab)
            if (visible.isEmpty()) {
                sessionBox.addView(TextView(ctx).apply {
                    text = "该智能体下暂无可交接会话"
                    textSize = 12f
                    setTextColor(ctx.colorRes(R.color.ah_muted))
                    setPadding(ctx.dp(6), ctx.dp(14), ctx.dp(6), ctx.dp(14))
                })
            } else {
                for (it in visible) {
                    sessionBox.addView(makeSessionRow(it), LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = ctx.dp(6) })
                }
            }
            statusTv.text = "已选 ${workingSelected.size}/${HandoffPickerRules.MAX_TARGETS} · 同一智能体限选 1 个，跨智能体可多选"
        }
        rebuildLists()

        val dialog = AlertDialog.Builder(ctx)
            .setTitle("＠ 交接：选择智能体与会话")
            .setView(rootCol)
            .setNegativeButton("取消", null)
            .setPositiveButton("确定") { _, _ ->
                val chosen = workingSelected.mapNotNull { byKey[it.key] }
                applyHandoffSelection(chosen)
            }
            .create()
        dialog.show()
        dialog.window?.setLayout((ctx.resources.displayMetrics.widthPixels * 0.94f).toInt(), ViewGroup.LayoutParams.WRAP_CONTENT)
    }

    private fun toHandoffPickerItem(o: org.json.JSONObject): HandoffPickerRules.TargetItem {
        val kind = o.optString("kind")
        val ref = o.optString("ref")
        return HandoffPickerRules.TargetItem(
            key = "$kind|$ref",
            kind = kind,
            ref = ref,
            label = o.optString("label"),
            agentType = o.optString("agentType"),
            subtitle = o.optString("subtitle"),
        )
    }

    private fun dispatchHandoff(body: String, hub: HubClient) {
        if (pendingFiles.isNotEmpty()) { Toast.makeText(this, "交接暂不支持附带附件，请先移除附件或直接发送", Toast.LENGTH_LONG).show(); return }
        if (handoffTargets.isEmpty()) return
        if (sending) return
        sending = true
        updateButtons(false)
        scheduleNextPoll()
        val arr = JSONArray()
        for (t in handoffTargets) {
            val one = JSONObject().put("kind", t.optString("kind")).put("ref", t.optString("ref"))
            val label = t.optString("label"); if (label.isNotEmpty()) one.put("label", label)
            val at = t.optString("agentType"); if (at.isNotEmpty()) one.put("agentType", at)
            val sid = t.optString("sessionId"); if (sid.isNotEmpty()) one.put("sessionId", sid)
            arr.put(one)
        }
        val params = JSONObject()
            .put("sourceSessionId", sessionId)
            .put("body", body)
            .put("targets", arr)
            .put("clientMsgId", UUID.randomUUID().toString())
        hub.rpc("mwAgentHandoffStart", params, timeoutMs = 30_000) { res ->
            sending = false
            updateButtons(false)
            scheduleNextPoll()
            res.onSuccess {
                inputEt.setText("")
                handoffTargets.clear()
                renderHandoffBar()
                stateBarTv.text = "已派发交接，完成后回执会写回当前会话"
                Toast.makeText(this, "已派发交接", Toast.LENGTH_SHORT).show()
                loadDetail(scrollBottom = true, quiet = true)
            }
            res.onFailure {
                Toast.makeText(this, "交接失败：${it.message ?: "未知错误"}", Toast.LENGTH_LONG).show()
            }
        }
    }

    private fun showAttachMenu() {
        val dialog = BottomSheetDialog(this)
        val sheet = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = roundBg(colorRes(R.color.ah_surface), dp(22).toFloat())
            setPadding(dp(16), dp(8), dp(16), dp(16))
        }
        // 顶部拖拽条
        sheet.addView(View(this).apply {
            background = roundBg(colorRes(R.color.ah_line), dp(2).toFloat())
        }, LinearLayout.LayoutParams(dp(40), dp(4)).apply {
            gravity = Gravity.CENTER_HORIZONTAL
            bottomMargin = dp(12)
        })
        sheet.addView(TextView(this).apply {
            text = "发送附件"
            textSize = 16f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(colorRes(R.color.ah_text))
        })
        sheet.addView(TextView(this).apply {
            text = "拍照、拍视频，或从相册 / 文件选择 · 单个 ≤100MB，最多 9 个"
            textSize = 11.5f
            setTextColor(colorRes(R.color.ah_muted))
            setPadding(0, dp(3), 0, dp(14))
        })

        val night = isNight()
        val cameraTint = colorRes(R.color.ah_accent)
        val videoTint = if (night) Color.parseColor("#A78BFA") else Color.parseColor("#7C3AED")
        val galleryTint = if (night) Color.parseColor("#34D399") else Color.parseColor("#059669")
        val fileTint = if (night) Color.parseColor("#60A5FA") else Color.parseColor("#2563EB")

        val actions = listOf(
            AttachAction(R.drawable.ic_attach_camera, "拍照", cameraTint) {
                dialog.dismiss(); ensureCameraThen("photo")
            },
            AttachAction(R.drawable.ic_attach_video, "拍视频", videoTint) {
                dialog.dismiss(); ensureCameraThen("video")
            },
            AttachAction(R.drawable.ic_attach_gallery, "相册", galleryTint) {
                dialog.dismiss()
                pickMedia.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo))
            },
            AttachAction(R.drawable.ic_attach_file, "文件", fileTint) {
                dialog.dismiss(); pickFiles.launch(arrayOf("*/*"))
            },
        )
        val grid = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        actions.forEach { a ->
            grid.addView(buildAttachAction(a), LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        }
        sheet.addView(grid)

        sheet.addView(View(this).apply {
            setBackgroundColor(colorRes(R.color.ah_line))
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1)).apply {
            topMargin = dp(12); bottomMargin = dp(4)
        })
        sheet.addView(TextView(this).apply {
            text = "取消"
            textSize = 14f
            setTextColor(colorRes(R.color.ah_muted))
            gravity = Gravity.CENTER
            setPadding(0, dp(10), 0, dp(4))
            setOnClickListener { dialog.dismiss() }
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))

        dialog.setContentView(sheet)
        dialog.window?.setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
        dialog.window?.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
        dialog.findViewById<View>(com.google.android.material.R.id.design_bottom_sheet)?.setBackgroundColor(Color.TRANSPARENT)
        dialog.behavior.state = com.google.android.material.bottomsheet.BottomSheetBehavior.STATE_EXPANDED
        dialog.behavior.skipCollapsed = true
        dialog.show()
    }

    private data class AttachAction(val iconRes: Int, val label: String, val tint: Int, val onClick: () -> Unit)

    private fun buildAttachAction(a: AttachAction): View {
        val col = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(dp(2), dp(8), dp(2), dp(8))
            isClickable = true
            isFocusable = true
            val tv = android.util.TypedValue()
            context.theme.resolveAttribute(android.R.attr.selectableItemBackgroundBorderless, tv, true)
            setBackgroundResource(tv.resourceId)
            setOnClickListener { a.onClick() }
        }
        val box = FrameLayout(this).apply {
            background = roundBg(withAlpha(a.tint, 26), dp(16).toFloat())
        }
        val icon = ImageView(this).apply {
            setImageResource(a.iconRes)
            imageTintList = android.content.res.ColorStateList.valueOf(a.tint)
            scaleType = ImageView.ScaleType.CENTER_INSIDE
            setPadding(dp(13), dp(13), dp(13), dp(13))
        }
        box.addView(icon, FrameLayout.LayoutParams(dp(52), dp(52)))
        col.addView(box)
        col.addView(TextView(this).apply {
            text = a.label
            textSize = 12f
            setTextColor(colorRes(R.color.ah_text))
            gravity = Gravity.CENTER
            setPadding(0, dp(7), 0, 0)
        })
        return col
    }

    private fun ensureCameraThen(kind: String) {
        val granted = ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
        if (granted) startCapture(kind) else {
            captureKind = kind
            requestCameraPermission.launch(Manifest.permission.CAMERA)
        }
    }

    private fun startCapture(kind: String) {
        try {
            val dir = File(cacheDir, "captures").apply { mkdirs() }
            val isVideo = kind == "video"
            val ts = System.currentTimeMillis()
            val file = File(dir, if (isVideo) "VID_$ts.mp4" else "IMG_$ts.jpg")
            captureKind = kind
            captureFile = file
            val uri = FileProvider.getUriForFile(this, "$packageName.fileprovider", file)
            val intent = Intent(if (isVideo) MediaStore.ACTION_VIDEO_CAPTURE else MediaStore.ACTION_IMAGE_CAPTURE).apply {
                putExtra(MediaStore.EXTRA_OUTPUT, uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
                clipData = ClipData.newUri(contentResolver, "capture", uri)
            }
            takeCapture.launch(intent)
        } catch (e: Exception) {
            Toast.makeText(this, "无法启动相机：${e.message ?: "未找到可用相机应用"}", Toast.LENGTH_LONG).show()
        }
    }

    private fun handleCaptureResult(resultCode: Int, data: Intent?) {
        val file = captureFile
        val kind = captureKind
        captureFile = null
        if (resultCode != RESULT_OK) {
            file?.delete()
            return
        }
        if (file != null && file.exists() && file.length() > 0L) {
            if (file.length() > MAX_FILE_BYTES) {
                Toast.makeText(this, "文件超过 ${MAX_FILE_BYTES / 1024 / 1024}MB 上限", Toast.LENGTH_LONG).show()
                file.delete()
                return
            }
            val mime = if (kind == "video") guessMime(file.name) else "image/jpeg"
            addLocalPending(file, file.name, file.length(), mime)
            return
        }
        // 部分机型相机不写 EXTRA_OUTPUT，而是通过 data.data 返回缩略图
        val uri = data?.data
        if (uri != null) {
            prepareAttachments(listOf(uri))
        } else {
            Toast.makeText(this, "未获取到拍摄内容", Toast.LENGTH_SHORT).show()
        }
    }

    private fun addLocalPending(file: File, name: String, size: Long, mime: String) {
        if (pendingFiles.size >= 9) {
            Toast.makeText(this, "一次最多发送 9 个附件", Toast.LENGTH_SHORT).show()
            file.delete()
            return
        }
        pendingFiles.add(PendingFile(file, name, size, mime))
        renderPendingBar()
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
                                if (copied > MAX_FILE_BYTES) throw IllegalArgumentException("超过 ${MAX_FILE_BYTES / 1024 / 1024}MB 上限")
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
                errors.firstOrNull()?.let { Toast.makeText(this, "部分文件未添加：$it（单个 ≤${MAX_FILE_BYTES / 1024 / 1024}MB）", Toast.LENGTH_LONG).show() }
            }
        }.start()
    }

    private fun queryDisplayName(uri: Uri): String {
        var name = queryColumn(uri, OpenableColumns.DISPLAY_NAME)
        // 部分机型系统 Photo Picker 的 OpenableColumns 返回纯数字 media id（如 1000000088.mp4），
        // 再尝试同一授权 URI 上的 MediaStore 显示名列
        val idOnly = { n: String ->
            val base = n.substringBeforeLast('.', n)
            base.isNotEmpty() && base.all { it.isDigit() }
        }
        if (name.isBlank() || idOnly(name)) {
            val mediaName = queryColumn(uri, MediaStore.MediaColumns.DISPLAY_NAME)
            if (mediaName.isNotBlank() && !idOnly(mediaName)) name = mediaName
        }
        name = File(name.replace('\\', '/')).name.trim()
        if (name.isEmpty() || name.startsWith("image:") || idOnly(name)) {
            val mime = contentResolver.getType(uri).orEmpty().lowercase()
            val ext = when {
                mime.startsWith("video/") -> "mp4"
                mime.startsWith("image/") -> "jpg"
                else -> "bin"
            }
            val kind = if (mime.startsWith("video/")) "视频" else if (mime.startsWith("image/")) "图片" else "附件"
            name = "$kind-${System.currentTimeMillis()}-${UUID.randomUUID().toString().take(4)}.$ext"
        }
        return name.take(120)
    }

    private fun queryColumn(uri: Uri, column: String): String = try {
        contentResolver.query(uri, arrayOf(column), null, null, null)?.use { c ->
            if (c.moveToFirst()) c.getString(0).orEmpty() else ""
        }.orEmpty()
    } catch (_: Exception) {
        ""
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
        "heic", "heif" -> "image/heic"
        "mp4" -> "video/mp4"
        "m4v" -> "video/x-m4v"
        "mov" -> "video/quicktime"
        "3gp", "3g2" -> "video/3gpp"
        "mkv" -> "video/x-matroska"
        "webm" -> "video/webm"
        "avi" -> "video/x-msvideo"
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
            val isImage = pf.mime.startsWith("image/") || isImageFileName(pf.name, pf.mime)
            val isVideo = pf.mime.startsWith("video/") ||
                Regex("(?i)\\.(mp4|m4v|mov|3gp|3g2|mkv|webm|avi)$").containsMatchIn(pf.name)
            if (isImage || isVideo) {
                val thumb = FrameLayout(this).apply {
                    background = roundBg(colorRes(R.color.ah_surface_2), dp(8).toFloat())
                }
                val iv = ImageView(this).apply {
                    scaleType = ImageView.ScaleType.CENTER_CROP
                    Glide.with(this).load(pf.localFile).centerCrop().into(this)
                }
                thumb.addView(iv, FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT
                ))
                if (isVideo) {
                    thumb.addView(TextView(this).apply {
                        text = "▶"; textSize = 11f; setTextColor(Color.WHITE); gravity = Gravity.CENTER
                        background = roundBg(Color.parseColor("#99000000"), dp(9).toFloat())
                        setPadding(dp(5), dp(2), dp(5), dp(2))
                    }, FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT
                    ).apply { gravity = Gravity.CENTER })
                }
                itemBox.addView(thumb, LinearLayout.LayoutParams(dp(40), dp(40)).apply { marginEnd = dp(6) })
            } else {
                val (tag, _, _) = fileBadgeStyle(pf.name)
                itemBox.addView(TextView(this).apply {
                    text = tag; textSize = 10f; setTypeface(typeface, Typeface.BOLD)
                    setTextColor(colorRes(R.color.ah_accent))
                }, layoutParams().apply { marginEnd = dp(5) })
            }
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
        refreshStateBar()
    }

    /** 顶部状态条：发送/执行/待发附件计数；待发数量变化时立即刷新，不必等下一次详情轮询 */
    private fun refreshStateBar() {
        if (!::stateBarTv.isInitialized) return
        stateBarTv.text = when {
            uploading -> stateBarTv.text
            sending -> "消息发送中，回复实时同步…"
            isSessionRunningNow -> "正在执行，可直接点「插话」或输入内容后点「插话」"
            else -> if (pendingFiles.isNotEmpty()) "已选 ${pendingFiles.size} 个附件，点「发送」发送" else ""
        }
        stateBarTv.visibility = if (stateBarTv.text.isNullOrEmpty() || compactTinyMode) View.GONE else View.VISIBLE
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
        pinTv.text = ""
        pinTv.contentDescription = if (pinned) "已置顶" else "置顶"
        pinTv.compoundDrawableTintList = android.content.res.ColorStateList.valueOf(colorRes(if (pinned) R.color.ah_accent else R.color.ah_muted))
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

    /** 长按会话名：重命名 / 恢复跟随上游名（与桌面端同一套双向覆盖规则） */
    private fun showTitleMenu() {
        val items = if (titleManual == 1) arrayOf("重命名", "恢复跟随上游名") else arrayOf("重命名")
        AlertDialog.Builder(this)
            .setTitle("会话名称")
            .setItems(items) { _, which -> if (which == 0) promptRename() else followSourceTitle() }
            .setNegativeButton("取消", null)
            .show()
    }

    private fun promptRename() {
        val input = EditText(this).apply {
            setText(titleTv.text)
            setSelection(text.length)
            setSingleLine()
            setHint("会话名称")
            setTextColor(colorRes(R.color.ah_text))
            setPadding(dp(20), dp(12), dp(20), dp(12))
        }
        val dialog = AlertDialog.Builder(this)
            .setTitle("重命名会话")
            .setView(input)
            .setPositiveButton("保存", null)
            .setNegativeButton("取消", null)
            .create()
        dialog.setOnShowListener {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                val next = input.text.toString().trim()
                if (next.isEmpty()) {
                    Toast.makeText(this, "会话名不能为空", Toast.LENGTH_SHORT).show()
                    return@setOnClickListener
                }
                val hub = HubClient.get(this)
                hub.rpc("mwAgentSessionRename", JSONObject().put("id", sessionId).put("title", next)) { res ->
                    runOnUiThread {
                        if (res.isSuccess) {
                            titleTv.text = next
                            titleManual = 1
                            localCache.updateSessionMeta(sessionId, JSONObject().put("id", sessionId).put("agent_type", agentType).put("title", next))
                            Toast.makeText(this, "已改名", Toast.LENGTH_SHORT).show()
                            dialog.dismiss()
                        } else {
                            Toast.makeText(this, res.exceptionOrNull()?.message ?: "改名失败", Toast.LENGTH_SHORT).show()
                        }
                    }
                }
            }
        }
        dialog.show()
    }

    private fun followSourceTitle() {
        val hub = HubClient.get(this)
        hub.rpc("mwAgentSessionFollowSourceTitle", JSONObject().put("id", sessionId)) { res ->
            runOnUiThread {
                if (res.isSuccess) {
                    titleManual = 0
                    Toast.makeText(this, "已恢复跟随上游会话名", Toast.LENGTH_SHORT).show()
                    loadDetail(scrollBottom = false, quiet = true, sourceRefresh = true)
                } else {
                    Toast.makeText(this, res.exceptionOrNull()?.message ?: "操作失败", Toast.LENGTH_SHORT).show()
                }
            }
        }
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
        // 进入会话只做一次后台按需源检查（refresh=true，桌面端节流并按需导出）；轮询/事件触发仅读 Hub 本地库（refresh=false）
        loadDetail(scrollBottom = true, quiet = cachedRawMessages.isNotEmpty(), sourceRefresh = !didInitialSourceRefresh)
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
        stateBarTv.visibility = if (compactTinyMode || stateBarTv.text.isNullOrEmpty()) View.GONE else View.VISIBLE
        renderWorkspaceLabel()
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
        applyInputGestureExclusion(false)
        super.onPause()
    }

    private val ttsIconListener: () -> Unit = {
        if (::messagesCol.isInitialized) com.cotton1216.agenthub.render.MessageActionHelper.refreshSpeakerIcons(messagesCol)
    }

    override fun onDestroy() {
        com.cotton1216.agenthub.render.MessageSpeaker.removeListener(ttsIconListener)
        com.cotton1216.agenthub.render.MessageSpeaker.stop()
        finishActiveRevealNow()
        handler.removeCallbacksAndMessages(null)
        super.onDestroy()
    }

    private fun scheduleNextPoll() {
        handler.removeCallbacks(pollRunnable)
        // 仅本地正在发送/执行时高频轮询；Hub 后台源数据刷新不驱动 1.3s 高频重拉，避免刷与加载闪烁
        val active = sending || isSessionRunningNow
        handler.postDelayed(pollRunnable, if (active) 1300 else 4000)
    }

    private fun restoreFromCache() {
        if (sessionId.isEmpty()) return
        // 1) 进程内内存缓存同步读取：首帧即可带消息气泡上屏，不会先闪「正在加载」
        val mem = localCache.getMemoryDetail(sessionId)
        if (mem != null && mem.messages.isNotEmpty() && cachedRawMessages.isEmpty()) {
            applyCachedDetail(mem)
        }
        if (cachedRawMessages.isNotEmpty()) return
        // 2) 磁盘缓存异步读取；未命中前展示轻量骨架气泡而非整屏空白
        if (diskRestoreStarted) return
        diskRestoreStarted = true
        showSkeletonIfNeeded()
        localCache.loadDetail(sessionId) { cached ->
            if (isFinishing || isDestroyed) return@loadDetail
            if (cached == null || cachedRawMessages.isNotEmpty()) return@loadDetail
            restoredCache = true
            applyCachedDetail(cached)
        }
    }

    private fun applyCachedDetail(cached: SessionLocalCache.CachedDetail) {
        if (cached.messages.isEmpty()) return
        cachedRawMessages = ArrayList(cached.messages)
        restoredCache = true
        if (!cachedMetaApplied) {
            cachedMetaApplied = true
            cached.session?.let { applySessionMeta(it) }
            HubClient.get(this).rpc("mwAgentSessionMarkRead", org.json.JSONObject().put("id", sessionId), timeoutMs = 10_000) {}
        }
        stateBarTv.text = ""
        stateBarTv.visibility = View.GONE
        lastSavedCacheFp = SessionCacheMerger.detailCacheFingerprint(cachedRawMessages)
        val items = cachedRawMessages.map { MessageItem.fromJson(it) }
            .sortedWith(compareBy({ if (it.at > 0) it.at else Long.MAX_VALUE }, { it.seq }))
        renderMessageItems(items, emptyList(), scrollBottom = true, keepScroll = false)
    }

    /** 冷缓存未命中时的轻量骨架占位（避免消息区整屏空白；renderMessageItems 挂载时会自动移除这些非行 View） */
    private fun showSkeletonIfNeeded() {
        if (cachedRawMessages.isNotEmpty() || messagesCol.childCount > 0) return
        stateBarTv.text = "正在加载会话…"
        if (!compactTinyMode) stateBarTv.visibility = View.VISIBLE
        val screenW = resources.displayMetrics.widthPixels
        val ratios = floatArrayOf(0.62f, 0.48f, 0.70f, 0.54f, 0.40f)
        for ((idx, ratio) in ratios.withIndex()) {
            val w = (screenW * ratio).toInt().coerceAtLeast(dp(120))
            val bubble = TextView(this).apply {
                tag = "ah_skeleton"
                text = ""
                isClickable = false
                background = android.graphics.drawable.GradientDrawable().apply {
                    cornerRadius = dp(14).toFloat()
                    setColor(colorRes(R.color.ah_surface_2))
                }
                layoutParams = LinearLayout.LayoutParams(w, dp(42)).apply {
                    topMargin = dp(8); bottomMargin = dp(4)
                    marginStart = dp(16); marginEnd = dp(16)
                    gravity = if (idx % 3 == 1) Gravity.END else Gravity.START
                }
            }
            messagesCol.addView(bubble)
        }
    }

    private fun applySessionMeta(session: org.json.JSONObject) {
        titleTv.text = session.optString("title").ifEmpty { titleText }
        titleManual = session.optInt("title_manual", 0)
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
        val serverCwd = WorkspaceLabel.normalize(session.optString("cwd"))
        if (serverCwd.isNotEmpty()) sessionCwd = serverCwd
        renderWorkspaceLabel()
    }

    private fun renderWorkspaceLabel() {
        if (!::workspaceTv.isInitialized) return
        val show = WorkspaceLabel.isShowable(sessionCwd) && !compactTinyMode
        workspaceTv.visibility = if (show) View.VISIBLE else View.GONE
        if (show) {
            workspaceTv.text = WorkspaceLabel.tailPath(sessionCwd)
            workspaceTv.contentDescription = "工作空间：${WorkspaceLabel.normalize(sessionCwd)}"
        }
    }

    private fun showWorkspaceDialog() {
        val full = WorkspaceLabel.normalize(sessionCwd)
        if (full.isEmpty()) return
        val tv = TextView(this).apply {
            text = full
            textSize = 13f
            setTextIsSelectable(true)
            setPadding(dp(20), dp(10), dp(20), dp(4))
            setTextColor(colorRes(R.color.ah_text))
        }
        android.app.AlertDialog.Builder(this)
            .setTitle("工作空间路径")
            .setView(tv)
            .setPositiveButton("复制路径") { _, _ ->
                val cm = getSystemService(Context.CLIPBOARD_SERVICE) as android.content.ClipboardManager
                cm.setPrimaryClip(android.content.ClipData.newPlainText("workspace_cwd", full))
                Toast.makeText(this, "已复制工作空间路径", Toast.LENGTH_SHORT).show()
            }
            .setNegativeButton("关闭", null)
            .show()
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

    private fun loadDetail(scrollBottom: Boolean, quiet: Boolean, sourceRefresh: Boolean = false, forceSourceRefresh: Boolean = false) {
        val hub = HubClient.get(this)
        if (!hub.isOnline) {
            hub.ensureConnected()
            if (!sending) {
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
        if (sourceRefresh || forceSourceRefresh) didInitialSourceRefresh = true
        val useFull = forceFullNext
        forceFullNext = false
        val fromSeq = if (!useFull) SessionCacheMerger.nextFromSeq(cachedRawMessages) else 0L
        val params = org.json.JSONObject().put("id", sessionId).put("includeTools", showTools).put("refresh", sourceRefresh || forceSourceRefresh)
        if (forceSourceRefresh) params.put("forceRefresh", true)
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
                .sortedWith(compareBy({ if (it.at > 0) it.at else Long.MAX_VALUE }, { it.seq }))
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
            isSessionRunningNow = running
            refreshStateBar()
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

    private fun cacheFingerprintOf(list: List<JSONObject>): String =
        SessionCacheMerger.detailCacheFingerprint(list)

    private fun messageCellFp(m: MessageItem): String = buildString {
        append(m.kind).append(':').append(m.status).append(':').append(m.stepCount).append(':').append(m.forked).append(':')
            .append(m.body.hashCode()).append(':').append(m.currentText.hashCode()).append(':')
            .append(m.images.size).append(':').append(m.files.size).append(':').append(m.reasoning.hashCode()).append(':')
            .append(m.at).append(':').append(m.id)
    }

    private fun expandRenderWindowKeepingAnchor() {
        val topVisibleView = renderedRowViews.values.firstOrNull { it.bottom > scrollView.scrollY && it.top < scrollView.bottom }
        val anchorKey = topVisibleView?.let { v -> renderedRowViews.entries.firstOrNull { it.value === v }?.key }
        val relTop = if (topVisibleView != null) topVisibleView.top - scrollView.scrollY else 0
        suppressRevealOnce = true
        renderWindowLimit += RENDER_WINDOW_STEP
        renderMessageItems(lastRenderInputMessages, lastRenderInputTools, scrollBottom = false, keepScroll = true)
        if (anchorKey != null) {
            scrollView.post {
                scrollView.post {
                    val target = renderedRowViews[anchorKey]
                    if (target != null) scrollView.scrollTo(0, (target.top - relTop).coerceAtLeast(0))
                }
            }
        }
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

    /** 结束当前流式揭示：取消动画并取消绘制裁剪即显示全文（卡片存的就是完整文本，无需重建 View）。 */
    private fun finishActiveRevealNow() {
        val anim = revealAnimator
        val card = revealCardView
        revealAnimator = null
        revealActiveKey = null
        revealCardView = null
        anim?.cancel()
        card?.clipBounds = null
    }

    /**
     * 无抖动流式揭示：在 OnPreDraw（完成测量布局之后、首帧绘制之前）同步设置初始裁剪边界，
     * 保证第一帧就是裁剪后的画面，绝不先闪一帧全文再缩回；之后只沿整行下沿推进 clipBounds，不重排字体与高度。
     */
    private fun startClipReveal(card: View, key: String, resumeFromHeight: Int?) {
        val observer = card.viewTreeObserver
        observer.addOnPreDrawListener(object : android.view.ViewTreeObserver.OnPreDrawListener {
            override fun onPreDraw(): Boolean {
                if (card.viewTreeObserver.isAlive) card.viewTreeObserver.removeOnPreDrawListener(this)
                if (revealActiveKey != key || card.parent == null || card.width <= 0 || card.height <= 0) {
                    return true
                }
                startClipRevealNow(card, key, resumeFromHeight)
                return true
            }
        })
    }

    private fun startClipRevealNow(card: View, key: String, resumeFromHeight: Int?) {
        if (revealActiveKey != key) return
        // card 是包含头像行、正文气泡与操作栏的整体容器，按相对自身的垂直坐标收集所有文本行的下沿
        val cardLoc = IntArray(2).also { card.getLocationInWindow(it) }
        val lineBottoms = mutableListOf<Int>()
        val stack = ArrayDeque<View>()
        stack.add(card)
        while (stack.isNotEmpty()) {
            val v = stack.removeLast()
            if (v is TextView && v.text.isNotEmpty() && v.layout != null) {
                val loc = IntArray(2).also { v.getLocationInWindow(it) }
                val relTop = loc[1] - cardLoc[1]
                val layout = v.layout
                for (l in 0 until layout.lineCount) {
                    val bottom = relTop + v.totalPaddingTop + layout.getLineBottom(l) + dp(2)
                    if (bottom > 0) lineBottoms.add(bottom)
                }
            } else if (v is android.view.ViewGroup) {
                for (i in 0 until v.childCount) stack.add(v.getChildAt(i))
            }
        }
        val checkpoints = com.cotton1216.agenthub.render.StreamRevealLogic.sortedCheckpoints(lineBottoms, card.height)
        val startIdx = if (resumeFromHeight != null) {
            com.cotton1216.agenthub.render.StreamRevealLogic.startIndex(checkpoints, resumeFromHeight)
        } else {
            // 新气泡首帧直接展示到前两条行边界（含头像+气泡首行），不留光秃头部细条
            minOf(2, (checkpoints.size - 1).coerceAtLeast(0))
        }
        if (checkpoints.size < 2 || startIdx >= checkpoints.size - 1) {
            card.clipBounds = null
            if (revealActiveKey == key) {
                revealActiveKey = null
                revealCardView = null
            }
            return
        }
        card.clipBounds = android.graphics.Rect(0, 0, card.width, checkpoints[startIdx])
        val animator = android.animation.ValueAnimator.ofFloat(0f, 1f)
        animator.duration = com.cotton1216.agenthub.render.StreamRevealLogic.durationMsForRemainingLines(checkpoints.size - 1 - startIdx)
        animator.interpolator = android.view.animation.LinearInterpolator()
        animator.addUpdateListener { anim ->
            if (revealActiveKey != key) return@addUpdateListener
            val h = com.cotton1216.agenthub.render.StreamRevealLogic.clipHeightForProgress(checkpoints, startIdx, anim.animatedValue as Float)
            if (card.clipBounds?.bottom != h) {
                card.clipBounds = android.graphics.Rect(0, 0, card.width, h)
            }
        }
        animator.addListener(object : android.animation.AnimatorListenerAdapter() {
            override fun onAnimationEnd(animation: android.animation.Animator) {
                if (revealAnimator === animation) {
                    revealAnimator = null
                    revealActiveKey = null
                    revealCardView = null
                    card.clipBounds = null
                }
            }
        })
        revealAnimator = animator
        revealCardView = card
        animator.start()
    }

    private fun renderMessageItems(list: List<MessageItem>, tools: List<ToolBlockUi> = emptyList(), scrollBottom: Boolean, keepScroll: Boolean) {
        lastRenderInputMessages = list
        lastRenderInputTools = tools
        val suppressReveal = suppressRevealOnce
        suppressRevealOnce = false
        com.cotton1216.agenthub.render.MessageCardBuilder.updateSessionGallery(sessionId, list)
        val (visibleList, hiddenCount) = SessionCacheMerger.renderWindow(list, renderWindowLimit)
        val windowStartAt = visibleList.firstOrNull()?.at ?: 0L
        val visibleTools = if (hiddenCount > 0) tools.filter { it.at >= windowStartAt } else tools
        val fp = buildString {
            append(titleTv.text).append(';').append(pinned).append(';').append(showTools).append(';').append(renderWindowLimit).append(';')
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

        // 记录上一轮未播完的揭示位置供同一条回复续播；取消旧动画并解除裁剪即恢复完整文本，不重建 View
        val inFlightRevealKey = revealActiveKey
        val inFlightRevealBottom = revealCardView?.clipBounds?.bottom
        finishActiveRevealNow()

        val cells = mutableListOf<DetailCell>()
        val usedKeys = HashSet<String>()
        fun uniqueKey(raw: String): String {
            var k = raw
            var n = 2
            while (!usedKeys.add(k)) k = "$raw#${n++}"
            return k
        }

        if (visibleList.isEmpty() && visibleTools.isEmpty() && hiddenCount == 0) {
            cells.add(DetailCell(key = "__empty__", fp = "empty"))
        } else {
            if (hiddenCount > 0) {
                cells.add(DetailCell(key = "__load_more__", fp = "loadMore:$hiddenCount:$renderWindowLimit", loadMoreCount = hiddenCount))
            }
            val rows = mutableListOf<MixedRow>()
            for (m in visibleList) rows.add(MixedRow(msg = m, at = if (m.at > 0) m.at else Long.MAX_VALUE))
            if (showTools) for (t in visibleTools) rows.add(MixedRow(tool = t, at = if (t.at > 0) t.at else Long.MAX_VALUE))
            rows.sortWith(compareBy({ it.at }, { it.msg?.seq ?: 0L }))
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

        // 选一条最适合流式揭示的回复（本批最后一条、纯文本/普通 Markdown 且无附件的新回复或前缀续写增长）
        var revealTargetCell: DetailCell? = null
        var revealResumeHeight: Int? = null
        if (initialPaintDone && !suppressReveal) {
            for (c in cells) {
                val m = c.msg ?: continue
                if (m.isUser || m.isProgress || m.images.isNotEmpty() || m.files.isNotEmpty()) continue
                val txt = m.body
                if (txt.length < 8 || txt.contains("```")) continue
                // 含图片语法的内容不做逐字打字机重建：否则每 36ms 销毁重建整批 ImageView 和 Glide 请求，导致图片加载期间持续抖动
                val lowerTxt = txt.lowercase()
                if ("![" in lowerTxt || "[image](" in lowerTxt || "[screenshot](" in lowerTxt || "<richmediacard>" in lowerTxt) continue
                val prevText = prevTexts[c.key]
                val isContinuation = prevText != null && prevViews[c.key] != null && txt.startsWith(prevText) && txt.length > prevText.length
                val isBrandNew = prevViews[c.key] == null && !presentKeys.contains(c.key)
                if (isContinuation) {
                    revealTargetCell = c
                    revealResumeHeight = if (inFlightRevealKey == c.key) inFlightRevealBottom else null
                } else if (isBrandNew && prevText != txt) {
                    revealTargetCell = c
                    revealResumeHeight = null
                }
            }
        }

        val desiredViews = mutableListOf<View>()
        val newViewsMap = LinkedHashMap<String, View>()
        val newFps = HashMap<String, String>()
        val newTexts = HashMap<String, String>()
        val newlyAddedViews = mutableListOf<View>()
        val allowAnimate = initialPaintDone && !suppressReveal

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
                    c.loadMoreCount > 0 -> TextView(this).apply {
                        text = "查看更早的 ${c.loadMoreCount} 条历史消息"
                        textSize = 12f
                        gravity = Gravity.CENTER
                        setTextColor(colorRes(R.color.ah_muted))
                        setPadding(dp(12), dp(8), dp(12), dp(8))
                        background = android.graphics.drawable.GradientDrawable().apply {
                            cornerRadius = dp(14).toFloat()
                            setColor(colorRes(R.color.ah_surface_2))
                        }
                        layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                            gravity = Gravity.CENTER_HORIZONTAL
                            topMargin = dp(6); bottomMargin = dp(10)
                        }
                        setOnClickListener { expandRenderWindowKeepingAnchor() }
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
                // 全文一次构建：字号/粗体/行高/气泡宽高第一帧即最终值，流式阶段绝不重解析 Markdown 或重建 View
                if (!fpSame || slot.childCount == 0) {
                    setSlotChild(slot, com.cotton1216.agenthub.render.MessageCardBuilder.build(this, sessionId, m) {})
                }
            } else if (!fpSame) {
                setSlotChild(slot, com.cotton1216.agenthub.render.MessageCardBuilder.build(this, sessionId, m) {})
            }
            desiredViews.add(slot)
            newViewsMap[c.key] = slot
            newFps[c.key] = c.fp
            newTexts[c.key] = m.body
            if (allowAnimate && prevOuter == null && c.key != revealTargetCell?.key) newlyAddedViews.add(slot)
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
        if (rc != null) {
            val card = (renderedRowViews[rc.key] as? FrameLayout)?.getChildAt(0)
            if (card != null) {
                revealActiveKey = rc.key
                revealCardView = card
                startClipReveal(card, rc.key, revealResumeHeight)
            }
        }

        // 挂载完成后只做一次贴底：揭示过程高度不变，绝不再每帧追底导致页面上下抖动
        scrollView.post {
            if (atBottom && !scrollView.isPressed) {
                scrollToBottomNow()
            } else if (!atBottom && keepScroll) {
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
        if (handoffTargets.isNotEmpty()) { dispatchHandoff(body, hub); return }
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

    override fun onStateChanged(state: com.cotton1216.agenthub.net.ConnState, detail: String) {
        if (state == com.cotton1216.agenthub.net.ConnState.ONLINE) {
            handler.removeCallbacks(detailRetryRunnable)
            loadDetail(scrollBottom = true, quiet = cachedRawMessages.isNotEmpty(), sourceRefresh = !didInitialSourceRefresh)
        } else if (!sending) {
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
