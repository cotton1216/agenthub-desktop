package com.cotton1216.agenthub

import android.app.Activity
import android.app.AlertDialog
import android.app.Dialog
import android.app.TimePickerDialog
import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.view.WindowManager
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout
import com.cotton1216.agenthub.net.HubClient
import com.cotton1216.agenthub.net.ConnState
import com.cotton1216.agenthub.render.MessageCardBuilder
import com.cotton1216.agenthub.ui.*
import com.google.android.material.switchmaterial.SwitchMaterial
import org.json.JSONObject

/** 手机端「定时任务」双 Tab 页：Codex 原生定时开关 + Hub 通用定时任务管理。 */
class AutomationsActivity : Activity() {
    private val uiHandler = Handler(Looper.getMainLooper())
    private val hub by lazy { HubClient.get(this) }

    private var selectedTab = 0 // 0 Codex, 1 Hub
    private var codexItems: List<CodexAutomationUiItem> = emptyList()
    private var hubItems: List<HubAutomationUiItem> = emptyList()
    private var initialLoading = true
    private var lastConnectAttemptAt = 0L
    private var lastHubOnline = false
    private val hubListener = object : HubClient.Listener {
        override fun onStateChanged(state: ConnState, detail: String) {
            val online = state == ConnState.ONLINE
            if (online && !lastHubOnline && !isFinishing && !isDestroyed) {
                loadData(quiet = true)
            } else if (!online && !lastHubOnline && !isFinishing && !isDestroyed && !initialLoading) {
                renderEmptyAndTabs()
            }
            lastHubOnline = online
        }
        override fun onDataChanged(reason: String) {
            if ((reason == "hello-ok" || reason == "paired") && !isFinishing && !isDestroyed) {
                lastHubOnline = true
                loadData(quiet = true)
            }
        }
    }

    private val codexPendingIds = HashSet<String>()
    private val hubPendingIds = HashSet<String>()
    private val runningIds = HashSet<String>()

    private lateinit var codexTabBox: LinearLayout
    private lateinit var hubTabBox: LinearLayout
    private lateinit var codexTabTv: TextView
    private lateinit var hubTabTv: TextView
    private lateinit var codexIndicator: View
    private lateinit var hubIndicator: View
    private lateinit var codexPage: View
    private lateinit var hubPage: View
    private lateinit var codexBanner: TextView
    private lateinit var hubSummaryTv: TextView
    private lateinit var codexEmpty: TextView
    private lateinit var hubEmpty: TextView
    private lateinit var codexSrl: SwipeRefreshLayout
    private lateinit var hubSrl: SwipeRefreshLayout

    private val codexAdapter = CodexAdapter()
    private val hubAdapter = HubAdapter()

    private val pollRunnable = object : Runnable {
        override fun run() {
            if (!isFinishing && !isDestroyed) {
                if (hub.isOnline) loadData(quiet = true)
                uiHandler.postDelayed(this, 15_000L)
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        buildUi()
        lastHubOnline = hub.isOnline
        hub.addListener(hubListener)
        ensureConnected()
        loadData(quiet = false)
    }

    override fun onResume() {
        super.onResume()
        uiHandler.removeCallbacks(pollRunnable)
        uiHandler.postDelayed(pollRunnable, 15_000L)
    }

    override fun onPause() {
        uiHandler.removeCallbacks(pollRunnable)
        super.onPause()
    }

    override fun onDestroy() {
        hub.removeListener(hubListener)
        uiHandler.removeCallbacks(pollRunnable)
        super.onDestroy()
    }

    private fun switchTab(tab: Int) {
        selectedTab = tab
        renderTabs()
        codexPage.visibility = if (tab == 0) View.VISIBLE else View.GONE
        hubPage.visibility = if (tab == 1) View.VISIBLE else View.GONE
        loadData(quiet = true)
    }

    private fun renderTabs() {
        val accent = colorRes(R.color.ah_accent)
        val muted = colorRes(R.color.ah_muted)
        codexTabTv.text = if (initialLoading) "Codex 定时" else "Codex 定时 (${codexItems.size})"
        hubTabTv.text = if (initialLoading) "Hub 定时" else "Hub 定时 (${hubItems.size})"
        codexTabTv.setTextColor(if (selectedTab == 0) accent else muted)
        hubTabTv.setTextColor(if (selectedTab == 1) accent else muted)
        codexTabTv.setTypeface(null, if (selectedTab == 0) Typeface.BOLD else Typeface.NORMAL)
        hubTabTv.setTypeface(null, if (selectedTab == 1) Typeface.BOLD else Typeface.NORMAL)
        codexIndicator.visibility = if (selectedTab == 0) View.VISIBLE else View.INVISIBLE
        hubIndicator.visibility = if (selectedTab == 1) View.VISIBLE else View.INVISIBLE
    }

    private fun buildUi() {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(colorRes(R.color.ah_bg))
        }
        setContentView(root)
        WindowCompat.getInsetsController(window, root).isAppearanceLightStatusBars = !isNight()
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            val top = if (bars.top in 0..dp(120)) bars.top else 0
            val bottom = if (bars.bottom in 0..dp(80)) bars.bottom else 0
            v.setPadding(0, top, 0, bottom)
            insets
        }

        // 顶栏
        val topBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(10), dp(8), dp(12), dp(8))
            setBackgroundColor(colorRes(R.color.ah_surface))
        }
        topBar.addView(TextView(this).apply {
            text = "‹"
            textSize = 28f
            gravity = Gravity.CENTER
            setTextColor(colorRes(R.color.ah_text))
            setOnClickListener { finish() }
        }, LinearLayout.LayoutParams(dp(34), ViewGroup.LayoutParams.WRAP_CONTENT))
        topBar.addView(TextView(this).apply {
            text = "定时任务"
            textSize = 19f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(colorRes(R.color.ah_text))
        }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        topBar.addView(textBtn("刷新", colorRes(R.color.ah_accent), 14f) { loadData(quiet = false) })
        root.addView(topBar)
        root.addView(hLine())

        // 双 Tab 细下划线栏
        val tabsBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setBackgroundColor(colorRes(R.color.ah_surface))
        }
        fun buildTab(cellId: Int, onClick: () -> Unit): Triple<LinearLayout, TextView, View> {
            val box = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                gravity = Gravity.CENTER
                setPadding(dp(8), dp(10), dp(8), 0)
                setOnClickListener { onClick() }
            }
            val tv = TextView(this).apply {
                text = if (cellId == 0) "Codex 定时" else "Hub 定时"
                textSize = 14f
                gravity = Gravity.CENTER
                setPadding(0, 0, 0, dp(9))
            }
            val indicator = View(this).apply {
                setBackgroundColor(colorRes(R.color.ah_accent))
                visibility = View.INVISIBLE
            }
            box.addView(tv, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
            box.addView(indicator, LinearLayout.LayoutParams(dp(40), dp(2)))
            tabsBar.addView(box, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            return Triple(box, tv, indicator)
        }
        val c = buildTab(0) { switchTab(0) }
        codexTabBox = c.first; codexTabTv = c.second; codexIndicator = c.third
        val h = buildTab(1) { switchTab(1) }
        hubTabBox = h.first; hubTabTv = h.second; hubIndicator = h.third
        root.addView(tabsBar)
        root.addView(hLine())

        val bodyFrame = FrameLayout(this)
        codexPage = buildListPage(isCodex = true)
        hubPage = buildListPage(isCodex = false)
        bodyFrame.addView(codexPage, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        bodyFrame.addView(hubPage, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        root.addView(bodyFrame, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))

        switchTab(0)
    }

    private fun buildListPage(isCodex: Boolean): View {
        val page = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(colorRes(R.color.ah_bg))
        }
        val bannerRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(14), dp(10), dp(14), dp(6))
        }
        val hint = TextView(this).apply {
            text = if (isCodex) "直连桌面 Codex 原生调度，开关立即生效；点「查看会话」可打开对应线程"
            else "Hub 在线时按周期向目标会话发指令，忙碌自动排队"
            textSize = 11.5f
            setTextColor(colorRes(R.color.ah_muted))
        }
        bannerRow.addView(hint, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        if (isCodex) {
            codexBanner = hint
        } else {
            hubSummaryTv = hint
            bannerRow.addView(textBtn("+ 新建任务", colorRes(R.color.ah_accent), 13f) { showHubEditor(null) })
        }
        page.addView(bannerRow)

        val contentWrap = FrameLayout(this)
        val srl = SwipeRefreshLayout(this).apply {
            setColorSchemeColors(colorRes(R.color.ah_accent))
            setOnRefreshListener { loadData(quiet = false) }
        }
        if (isCodex) codexSrl = srl else hubSrl = srl
        val rv = RecyclerView(this).apply {
            layoutManager = LinearLayoutManager(this@AutomationsActivity)
            adapter = if (isCodex) codexAdapter else hubAdapter
            clipToPadding = false
            setPadding(0, dp(4), 0, dp(20))
        }
        srl.addView(rv)
        contentWrap.addView(srl, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        val emptyTv = TextView(this).apply {
            gravity = Gravity.CENTER
            textSize = 13.5f
            setTextColor(colorRes(R.color.ah_muted))
            setPadding(dp(28), dp(40), dp(28), 0)
            visibility = View.GONE
        }
        if (isCodex) codexEmpty = emptyTv else hubEmpty = emptyTv
        contentWrap.addView(emptyTv, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        page.addView(contentWrap, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        return page
    }

    // ---------------- 数据加载与 RPC ----------------

    private fun ensureConnected() {
        if (!hub.isOnline && hub.hasSession() && System.currentTimeMillis() - lastConnectAttemptAt > 4000L) {
            lastConnectAttemptAt = System.currentTimeMillis()
            hub.connectSaved()
        }
    }

    private fun loadData(quiet: Boolean) {
        ensureConnected()
        if (!hub.isOnline) {
            if (!quiet) toast("桌面未连接，请确认桌面端 AgentHub 在线后重试")
            codexSrl.isRefreshing = false
            hubSrl.isRefreshing = false
            renderEmptyAndTabs()
            return
        }
        if (!quiet) {
            if (::codexSrl.isInitialized) codexSrl.isRefreshing = true
        }
        hub.rpc("mwAutomationList", JSONObject(), timeoutMs = 25_000L) { res ->
            runOnUiThread {
                codexSrl.isRefreshing = false
                hubSrl.isRefreshing = false
                initialLoading = false
                res.onSuccess { data ->
                    val carr = data.optJSONArray("codex")
                    codexItems = if (carr != null) (0 until carr.length()).mapNotNull { carr.optJSONObject(it)?.let(CodexAutomationUiItem::fromJson) } else emptyList()
                    val harr = data.optJSONArray("hub")
                    hubItems = if (harr != null) (0 until harr.length()).mapNotNull { harr.optJSONObject(it)?.let(HubAutomationUiItem::fromJson) } else emptyList()
                    codexAdapter.notifyDataSetChanged()
                    hubAdapter.notifyDataSetChanged()
                    renderEmptyAndTabs()
                }.onFailure { err ->
                    renderEmptyAndTabs()
                    if (!quiet) toast(err.message ?: "加载定时任务失败")
                }
            }
        }
    }

    private fun renderEmptyAndTabs() {
        renderTabs()
        codexEmpty.visibility = if (codexItems.isEmpty()) View.VISIBLE else View.GONE
        codexEmpty.text = if (hub.isOnline) "暂无 Codex 原生定时任务\n可在桌面 Codex 对话中让 Codex 帮你创建定时任务" else "桌面未连接，暂无法读取 Codex 定时任务"
        val enabledCount = codexItems.count { it.enabled }
        codexBanner.text = "共 ${codexItems.size} 个 Codex 原生任务 · $enabledCount 个运行中 · 开关与桌面实时同步"

        hubEmpty.visibility = if (hubItems.isEmpty()) View.VISIBLE else View.GONE
        hubEmpty.text = if (hub.isOnline) "还没有 Hub 定时任务\n点右上角「+ 新建任务」，让任意会话定时帮你做事" else "桌面未连接，暂无法读取 Hub 定时任务"
        val hubOn = hubItems.count { it.enabled }
        hubSummaryTv.text = "共 ${hubItems.size} 个 · $hubOn 个运行中"
    }

    private fun toggleCodex(item: CodexAutomationUiItem, target: Boolean) {
        if (codexPendingIds.contains(item.id)) return
        codexPendingIds.add(item.id)
        codexAdapter.notifyDataSetChanged()
        hub.rpc("mwAutomationCodexToggle", JSONObject().put("id", item.id).put("enabled", target), timeoutMs = 20_000L) { res ->
            runOnUiThread {
                codexPendingIds.remove(item.id)
                res.onSuccess {
                    toast(if (target) "已开启 Codex 任务" else "已暂停 Codex 任务")
                    loadData(quiet = true)
                }.onFailure { err ->
                    toast("切换失败：${err.message}")
                    loadData(quiet = true)
                }
            }
        }
    }

    private fun toggleHub(item: HubAutomationUiItem, target: Boolean) {
        if (hubPendingIds.contains(item.id)) return
        hubPendingIds.add(item.id)
        hubAdapter.notifyDataSetChanged()
        hub.rpc("mwAutomationHubToggle", JSONObject().put("id", item.id).put("enabled", target), timeoutMs = 20_000L) { res ->
            runOnUiThread {
                hubPendingIds.remove(item.id)
                res.onSuccess { loadData(quiet = true) }
                    .onFailure { err -> toast("切换失败：${err.message}"); loadData(quiet = true) }
            }
        }
    }

    private fun runNowHub(item: HubAutomationUiItem) {
        if (runningIds.contains(item.id)) return
        runningIds.add(item.id)
        hubAdapter.notifyDataSetChanged()
        toast("正在向「${item.sessionTitle.ifEmpty { "目标会话" }}」投递指令…")
        hub.rpc("mwAutomationHubRunNow", JSONObject().put("id", item.id), timeoutMs = 180_000L) { res ->
            runOnUiThread {
                runningIds.remove(item.id)
                res.onSuccess { data ->
                    val ok = data.optBoolean("ok", false)
                    val msg = data.optString("message", if (ok) "已发送" else "执行失败")
                    toast(if (ok) msg else "执行未成功：$msg")
                    loadData(quiet = true)
                }.onFailure { err ->
                    // 超时或断线时 Hub 侧可能仍已完成/继续执行，给出准确提示并刷新状态
                    toast("下发结果：${err.message ?: "网络波动"}（可在对应会话查看实际回复）")
                    loadData(quiet = true)
                }
            }
        }
    }

    private fun confirmDeleteHub(item: HubAutomationUiItem) {
        AlertDialog.Builder(this)
            .setTitle("删除定时任务？")
            .setMessage("将删除 Hub 定时任务「${item.title}」，不会删除会话历史消息。")
            .setPositiveButton("删除") { _, _ ->
                hub.rpc("mwAutomationHubDelete", JSONObject().put("id", item.id)) { res ->
                    runOnUiThread {
                        res.onSuccess { toast("已删除"); loadData(quiet = true) }
                            .onFailure { err -> toast("删除失败：${err.message}") }
                    }
                }
            }
            .setNegativeButton("取消", null)
            .show()
    }

    private fun openSession(sessionId: String, title: String, agentType: String) {
        if (sessionId.isEmpty()) return
        MessageCardBuilder.setAgentType(sessionId, agentType)
        val intent = Intent(this, SessionDetailActivity::class.java)
        intent.putExtra("sessionId", sessionId)
        intent.putExtra("title", title.ifEmpty { "会话详情" })
        intent.putExtra("agentType", agentType.ifEmpty { "codex" })
        startActivity(intent)
    }

    // ---------------- 编辑器与会话选择 ----------------

    private fun showHubEditor(existing: HubAutomationUiItem?) {
        var titleVal = existing?.title ?: ""
        var bodyVal = existing?.body ?: ""
        var selectedSessionId = existing?.sessionId ?: ""
        var selectedSessionTitle = existing?.sessionTitle ?: ""
        var selectedAgentType = existing?.agentType ?: ""
        var freq = existing?.schedule?.freq ?: "DAILY"
        var intervalVal = (existing?.schedule?.interval ?: 5).toString()
        var hourVal = existing?.schedule?.hour ?: 9
        var minuteVal = existing?.schedule?.minute ?: 0
        val weekdaySet = LinkedHashSet<String>(existing?.schedule?.weekdays ?: listOf("MO", "WE", "FR"))
        var enabledVal = existing?.enabled ?: true

        val dialog = Dialog(this)
        val win: Window? = dialog.window
        win?.requestFeature(Window.FEATURE_NO_TITLE)
        win?.setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
        win?.addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
        win?.attributes?.dimAmount = 0.45f
        win?.attributes?.softInputMode = WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE

        val sheetRoot = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            val g = GradientDrawable().apply {
                setColor(colorRes(R.color.ah_surface))
                cornerRadii = floatArrayOf(dp(22).toFloat(), dp(22).toFloat(), dp(22).toFloat(), dp(22).toFloat(), 0f, 0f, 0f, 0f)
            }
            background = g
        }

        // 头部固定栏
        val head = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(18), dp(14), dp(12), dp(10))
            addView(TextView(this@AutomationsActivity).apply {
                text = if (existing == null) "新建 Hub 定时任务" else "编辑 Hub 定时任务"
                textSize = 17f
                setTypeface(typeface, Typeface.BOLD)
                setTextColor(colorRes(R.color.ah_text))
            }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            addView(textBtn("取消", colorRes(R.color.ah_muted), 14f) { dialog.dismiss() })
        }
        sheetRoot.addView(head)
        sheetRoot.addView(hLine())

        val formBox = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(4), dp(16), dp(12))
        }
        val scroll = ScrollView(this).apply { isVerticalScrollBarEnabled = false; addView(formBox) }
        sheetRoot.addView(scroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))

        fun fieldLabel(text: String) = TextView(this).apply {
            this.text = text
            textSize = 12.5f
            setTextColor(colorRes(R.color.ah_muted))
        }.also { formBox.addView(it, vmatchWrap(top = dp(12), bottom = dp(6))) }

        fun styledInput(initial: String, hintText: String, multi: Boolean = false) = EditText(this).apply {
            setText(initial)
            hint = hintText
            textSize = 14f
            setTextColor(colorRes(R.color.ah_text))
            setHintTextColor(colorRes(R.color.ah_muted))
            setPadding(dp(12), dp(10), dp(12), dp(10))
            background = roundBg(colorRes(R.color.ah_bg), dp(10).toFloat(), colorRes(R.color.ah_line), dp(1))
            if (multi) {
                inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE
                minLines = 3; maxLines = 6; gravity = Gravity.TOP
            } else {
                inputType = InputType.TYPE_CLASS_TEXT
                isSingleLine = true
            }
        }

        fieldLabel("任务名称")
        val titleEt = styledInput(titleVal, "例如：每晚 11 点整理今日工作周报")
        formBox.addView(titleEt, vmatchWrap())

        fieldLabel("目标会话（支持 Codex / 豆包 / 如意）")
        val targetBox = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(12), dp(12), dp(12), dp(12))
            background = roundBg(colorRes(R.color.ah_bg), dp(10).toFloat(), colorRes(R.color.ah_line), dp(1))
        }
        val targetTv = TextView(this).apply {
            textSize = 13.5f
            setTextColor(colorRes(R.color.ah_text))
            maxLines = 1
        }
        targetBox.addView(targetTv, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        targetBox.addView(TextView(this).apply { text = "›"; textSize = 20f; setTextColor(colorRes(R.color.ah_muted)) })
        fun renderTarget() {
            if (selectedSessionId.isEmpty()) {
                targetTv.text = "点击选择要接收定时指令的会话"
                targetTv.setTextColor(colorRes(R.color.ah_muted))
            } else {
                targetTv.text = "「${selectedSessionTitle.ifEmpty { selectedSessionId }}」· ${agentLabel(selectedAgentType)}"
                targetTv.setTextColor(colorRes(R.color.ah_text))
            }
        }
        renderTarget()
        targetBox.setOnClickListener {
            showSessionPicker { picked ->
                selectedSessionId = picked.id
                selectedSessionTitle = picked.title
                selectedAgentType = picked.agentType
                renderTarget()
            }
        }
        formBox.addView(targetBox, vmatchWrap())

        fieldLabel("定时发送的指令内容")
        val bodyEt = styledInput(bodyVal, "输入到时间后自动发给该会话的指令，例如：\n请检查当前项目进展并汇报阻塞项。", multi = true)
        formBox.addView(bodyEt, vmatchWrap())

        fieldLabel("执行周期")
        val freqRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        val freqTypes = listOf("MINUTELY" to "按分钟", "HOURLY" to "按小时", "DAILY" to "每天", "WEEKLY" to "每周")
        val freqChips = HashMap<String, TextView>()

        // 动态容器（后续构建）
        val intervalBox = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        val intervalEt = EditText(this).apply {
            setText(intervalVal)
            inputType = InputType.TYPE_CLASS_NUMBER
            isSingleLine = true
            textSize = 14f
            setTextColor(colorRes(R.color.ah_text))
            setPadding(dp(12), dp(10), dp(12), dp(10))
            background = roundBg(colorRes(R.color.ah_bg), dp(10).toFloat(), colorRes(R.color.ah_line), dp(1))
        }
        val timeBox = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(12), dp(10), dp(12), dp(10))
            background = roundBg(colorRes(R.color.ah_bg), dp(10).toFloat(), colorRes(R.color.ah_line), dp(1))
        }
        val timeTv = TextView(this).apply {
            textSize = 15f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(colorRes(R.color.ah_accent))
        }
        timeBox.addView(TextView(this).apply { text = "触发时刻（本地时间）"; textSize = 13f; setTextColor(colorRes(R.color.ah_muted)) }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        timeBox.addView(timeTv)

        val weekChips = HashMap<String, TextView>()
        val weekGroup = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        val previewTv = TextView(this).apply { textSize = 12.5f; setTextColor(colorRes(R.color.ah_accent)) }

        fun currentSchedule(): AutomationSchedule = AutomationSchedule(
            freq = freq,
            interval = if (freq == "MINUTELY" || freq == "HOURLY") (intervalEt.text.toString().trim().toIntOrNull()?.coerceAtLeast(1) ?: 1) else 1,
            hour = hourVal,
            minute = minuteVal,
            weekdays = WEEK_ORDER_LIST.filter { it in weekdaySet },
        )

        fun refreshScheduleViews() {
            for ((k, chip) in freqChips) {
                val active = k == freq
                chip.setTextColor(colorRes(if (active) R.color.ah_accent else R.color.ah_muted))
                chip.setBackground(roundBg(colorRes(if (active) R.color.ah_user_bubble else R.color.ah_bg), dp(16).toFloat(), colorRes(if (active) R.color.ah_accent else R.color.ah_line), dp(1)))
            }
            intervalBox.visibility = if (freq == "MINUTELY" || freq == "HOURLY") View.VISIBLE else View.GONE
            timeBox.visibility = if (freq == "DAILY" || freq == "WEEKLY") View.VISIBLE else View.GONE
            weekGroup.visibility = if (freq == "WEEKLY") View.VISIBLE else View.GONE
            timeTv.text = String.format(java.util.Locale.CHINA, "%02d:%02d", hourVal, minuteVal)
            for ((code, tv) in weekChips) {
                val on = code in weekdaySet
                tv.setTextColor(Color.WHITE.takeIf { on } ?: colorRes(R.color.ah_muted))
                tv.setBackground(roundBg(colorRes(if (on) R.color.ah_accent else R.color.ah_bg), dp(9).toFloat(), colorRes(if (on) R.color.ah_accent else R.color.ah_line), dp(1)))
            }
            previewTv.text = "周期预览：${currentSchedule().summaryText()}"
        }

        for ((code, label) in freqTypes) {
            val chip = TextView(this).apply {
                text = label
                textSize = 12.5f
                gravity = Gravity.CENTER
                setOnClickListener {
                    if (freq != code) {
                        // 切到分钟时给一个合理默认间隔
                        if (code == "MINUTELY" && (intervalEt.text.toString().toIntOrNull() ?: 1) <= 1) intervalEt.setText("5")
                        if (code == "DAILY" || code == "WEEKLY") intervalEt.setText("1")
                        freq = code
                        refreshScheduleViews()
                    }
                }
            }
            freqChips[code] = chip
            freqRow.addView(chip, LinearLayout.LayoutParams(0, dp(32), 1f).apply {
                if (code != "WEEKLY") rightMargin = dp(6)
            })
        }
        formBox.addView(freqRow, vmatchWrap(bottom = dp(6)))

        intervalBox.addView(TextView(this).apply {
            text = "间隔数量（分钟为 1~1440，小时为 1~168）"
            textSize = 12f
            setTextColor(colorRes(R.color.ah_muted))
        }, vmatchWrap(top = dp(6), bottom = dp(6)))
        intervalBox.addView(intervalEt, vmatchWrap())
        formBox.addView(intervalBox, vmatchWrap())

        val timeWrap = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        timeBox.setOnClickListener {
            TimePickerDialog(this, { _, h, m -> hourVal = h; minuteVal = m; refreshScheduleViews() }, hourVal, minuteVal, true).show()
        }
        timeWrap.addView(timeBox, vmatchWrap(top = dp(6)))
        formBox.addView(timeWrap, vmatchWrap())

        val weekRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        for ((idx, code) in WEEK_ORDER_LIST.withIndex()) {
            val tv = TextView(this).apply {
                text = AutomationSchedule.weekdayShort(code)
                textSize = 13f
                gravity = Gravity.CENTER
                setOnClickListener {
                    if (code in weekdaySet) weekdaySet.remove(code) else weekdaySet.add(code)
                    refreshScheduleViews()
                }
            }
            weekChips[code] = tv
            weekRow.addView(tv, LinearLayout.LayoutParams(0, dp(34), 1f).apply { if (idx < 6) rightMargin = dp(5) })
        }
        weekGroup.addView(weekRow, vmatchWrap(top = dp(6)))
        formBox.addView(weekGroup, vmatchWrap(top = dp(4)))
        formBox.addView(previewTv, vmatchWrap(top = dp(10)))

        refreshScheduleViews()
        intervalEt.addTextChangedListener(object : SimpleWatcher() {
            override fun afterTextChanged(s: Editable?) { previewTv.text = "周期预览：${currentSchedule().summaryText()}" }
        })

        val enableRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(2), dp(10), dp(2), dp(2))
            addView(TextView(this@AutomationsActivity).apply { text = "保存后立即启用"; textSize = 14f; setTextColor(colorRes(R.color.ah_text)) }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            val esw = SwitchMaterial(this@AutomationsActivity).apply { isChecked = enabledVal; styleSwitch(this); setOnCheckedChangeListener { _, c -> enabledVal = c } }
            addView(esw, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        }
        formBox.addView(enableRow, vmatchWrap(top = dp(6)))

        // 底部保存固定栏
        val footBox = LinearLayout(this).apply {
            setPadding(dp(16), dp(10), dp(16), dp(16))
        }
        val saveBtn = TextView(this).apply {
            text = if (existing == null) "创建定时任务" else "保存修改"
            textSize = 15f
            setTypeface(typeface, Typeface.BOLD)
            gravity = Gravity.CENTER
            setTextColor(Color.WHITE)
            background = roundBg(colorRes(R.color.ah_accent), dp(12).toFloat())
        }
        footBox.addView(saveBtn, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(46)))
        sheetRoot.addView(hLine())
        sheetRoot.addView(footBox)

        saveBtn.setOnClickListener {
            titleVal = titleEt.text.toString().trim()
            bodyVal = bodyEt.text.toString().trim()
            intervalVal = intervalEt.text.toString().trim()
            val s = currentSchedule()
            when {
                titleVal.isEmpty() -> { toast("请填写任务名称"); return@setOnClickListener }
                selectedSessionId.isEmpty() -> { toast("请选择目标会话"); return@setOnClickListener }
                bodyVal.isEmpty() -> { toast("请填写定时发送的指令内容"); return@setOnClickListener }
                (freq == "MINUTELY" || freq == "HOURLY") && (s.interval < 1) -> { toast("请填写有效的间隔分钟/小时数"); return@setOnClickListener }
                freq == "WEEKLY" && s.weekdays.isEmpty() -> { toast("请至少选择一个星期"); return@setOnClickListener }
            }
            saveBtn.isEnabled = false
            saveBtn.text = "正在保存…"
            val params = JSONObject()
                .put("title", titleVal)
                .put("sessionId", selectedSessionId)
                .put("body", bodyVal)
                .put("schedule", s.toJson())
                .put("enabled", enabledVal)
            val method: String
            if (existing != null) {
                method = "mwAutomationHubUpdate"
                params.put("id", existing.id)
            } else method = "mwAutomationHubCreate"
            hub.rpc(method, params, timeoutMs = 20_000L) { res ->
                runOnUiThread {
                    res.onSuccess {
                        dialog.dismiss()
                        toast(if (existing == null) "已创建定时任务" else "已保存修改")
                        switchTab(1)
                        loadData(quiet = true)
                    }.onFailure { err ->
                        saveBtn.isEnabled = true
                        saveBtn.text = if (existing == null) "创建定时任务" else "保存修改"
                        toast("保存失败：${err.message}")
                    }
                }
            }
        }

        dialog.setContentView(sheetRoot)
        win?.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, (resources.displayMetrics.heightPixels * 0.86f).toInt())
        win?.setGravity(Gravity.BOTTOM)
        dialog.show()
    }

    private fun showSessionPicker(onPick: (TargetSessionOption) -> Unit) {
        val dialog = Dialog(this)
        dialog.window?.setBackgroundDrawable(roundBg(colorRes(R.color.ah_surface), dp(18).toFloat()))
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(16), dp(16), dp(12))
        }
        root.addView(TextView(this).apply { text = "选择目标会话"; textSize = 16f; setTypeface(typeface, Typeface.BOLD); setTextColor(colorRes(R.color.ah_text)) })
        val searchEt = EditText(this).apply {
            hint = "搜索会话标题…"
            textSize = 14f
            isSingleLine = true
            setTextColor(colorRes(R.color.ah_text))
            setHintTextColor(colorRes(R.color.ah_muted))
            setPadding(dp(12), dp(8), dp(12), dp(8))
            background = roundBg(colorRes(R.color.ah_bg), dp(10).toFloat(), colorRes(R.color.ah_line), dp(1))
        }
        root.addView(searchEt, vmatchWrap(top = dp(12), bottom = dp(8)))
        val rows = mutableListOf<TargetSessionOption>()
        val listBox = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        val scroll = ScrollView(this).apply { addView(listBox) }
        root.addView(scroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(380)))

        var debounce: Runnable? = null
        fun renderList() {
            listBox.removeAllViews()
            if (rows.isEmpty()) {
                listBox.addView(TextView(this).apply { text = "未找到可通信的 Codex / 豆包 / 如意会话"; textSize = 13f; setTextColor(colorRes(R.color.ah_muted)); setPadding(0, dp(20), 0, dp(20)) })
            }
            for (opt in rows) {
                val item = LinearLayout(this).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = Gravity.CENTER_VERTICAL
                    setPadding(dp(4), dp(12), dp(4), dp(12))
                    setOnClickListener { onPick(opt); dialog.dismiss() }
                }
                item.addView(makePill(agentLabel(opt.agentType), colorRes(R.color.ah_user_bubble), colorRes(R.color.ah_accent)))
                item.addView(TextView(this).apply {
                    text = opt.title
                    textSize = 14f
                    maxLines = 1
                    ellipsize = android.text.TextUtils.TruncateAt.END
                    setTextColor(colorRes(R.color.ah_text))
                    setPadding(dp(10), 0, 0, 0)
                }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
                listBox.addView(item)
                listBox.addView(hLine())
            }
        }

        fun fetch(query: String) {
            hub.rpc("mwAutomationTargetSessions", JSONObject().put("query", query), timeoutMs = 15_000L) { res ->
                runOnUiThread {
                    res.onSuccess { rows.clear(); rows.addAll(TargetSessionOption.fromJsonArray(it.optJSONArray("rows"))); renderList() }
                }
            }
        }
        searchEt.addTextChangedListener(object : SimpleWatcher() {
            override fun afterTextChanged(s: Editable?) {
                debounce?.let { uiHandler.removeCallbacks(it) }
                val r = Runnable { fetch(s?.toString() ?: "") }
                debounce = r
                uiHandler.postDelayed(r, 280)
            }
        })
        dialog.setContentView(root)
        dialog.show()
        dialog.window?.setLayout((resources.displayMetrics.widthPixels * 0.92f).toInt(), ViewGroup.LayoutParams.WRAP_CONTENT)
        fetch("")
    }

    // ---------------- UI 小组件辅助 ----------------

    private fun hLine(): View = View(this).apply {
        setBackgroundColor(colorRes(R.color.ah_line))
        layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, maxOf(1, dp(1)))
    }

    private fun textBtn(label: String, color: Int, size: Float, onClick: () -> Unit) = TextView(this).apply {
        text = label
        textSize = size
        setTextColor(color)
        gravity = Gravity.CENTER
        setPadding(dp(8), dp(6), dp(8), dp(6))
        setOnClickListener { onClick() }
    }

    private fun styleSwitch(sw: SwitchMaterial) {
        sw.trackTintList = ColorStateList(
            arrayOf(intArrayOf(android.R.attr.state_checked), intArrayOf()),
            intArrayOf(colorRes(R.color.ah_accent), Color.parseColor("#D8D8DC")),
        )
        sw.thumbTintList = ColorStateList.valueOf(Color.WHITE)
    }

    private fun makeCard(): LinearLayout = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(14), dp(12), dp(14), dp(10))
        background = roundBg(colorRes(R.color.ah_surface), dp(12).toFloat(), colorRes(R.color.ah_line), dp(1))
    }

    private fun LinearLayout.addDotAndTitle(title: String, enabled: Boolean, switch: SwitchMaterial) {
        val row = LinearLayout(this@AutomationsActivity).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
        row.addView(View(this@AutomationsActivity).apply {
            background = roundBg(Color.parseColor(if (enabled) "#16A34A" else "#A1A1AA"), dp(4).toFloat())
        }, LinearLayout.LayoutParams(dp(8), dp(8)).apply { rightMargin = dp(8) })
        row.addView(TextView(this@AutomationsActivity).apply {
            text = title
            textSize = 15f
            setTypeface(typeface, Typeface.BOLD)
            maxLines = 2
            ellipsize = android.text.TextUtils.TruncateAt.END
            setTextColor(colorRes(R.color.ah_text))
        }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { rightMargin = dp(8) })
        row.addView(switch, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        addView(row, vmatchWrap())
    }

    private fun LinearLayout.addScheduleAndNext(scheduleText: String, nextRunAt: Long, extraTag: String = "") {
        val row = LinearLayout(this@AutomationsActivity).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
        row.addView(makePill(scheduleText, colorRes(R.color.ah_user_bubble), colorRes(R.color.ah_accent)))
        if (extraTag.isNotEmpty()) {
            row.addView(makePill(extraTag, colorRes(R.color.ah_bg), colorRes(R.color.ah_muted)), LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { leftMargin = dp(6) })
        }
        val nextText = if (nextRunAt > 0) "下次 " + formatAutomationTime(nextRunAt) else ""
        if (nextText.isNotEmpty()) {
            row.addView(TextView(this@AutomationsActivity).apply {
                text = nextText
                textSize = 11.5f
                gravity = Gravity.END
                setTextColor(colorRes(R.color.ah_muted))
            }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { leftMargin = dp(6) })
        }
        addView(row, vmatchWrap(top = dp(8)))
    }

    private fun openDotColor(lastStatus: String): Int = when (lastStatus) {
        "error" -> Color.parseColor("#EF4444")
        "skipped" -> Color.parseColor("#D97706")
        else -> colorRes(R.color.ah_muted)
    }

    // ---------------- 列表适配器 ----------------

    private inner class SimpleHolder(val box: LinearLayout) : RecyclerView.ViewHolder(box)

    private inner class CodexAdapter : RecyclerView.Adapter<SimpleHolder>() {
        override fun onCreateViewHolder(parent: ViewGroup, viewType: Int) = SimpleHolder(makeCard())
        override fun getItemCount() = codexItems.size
        override fun onBindViewHolder(holder: SimpleHolder, position: Int) {
            val item = codexItems[position]
            val ctx = this@AutomationsActivity
            val box = holder.box
            box.removeAllViews()
            box.layoutParams = RecyclerView.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                leftMargin = dp(12); rightMargin = dp(12); topMargin = dp(5); bottomMargin = dp(5)
            }
            val sw = SwitchMaterial(ctx)
            styleSwitch(sw)
            sw.isChecked = item.enabled
            val pending = codexPendingIds.contains(item.id)
            sw.isEnabled = !pending
            sw.alpha = if (pending) 0.5f else 1f
            box.addDotAndTitle(item.name, item.enabled, sw)
            box.addScheduleAndNext(item.scheduleText, item.nextRunAt, if (item.kind == "cron") "独立任务" else "线程内执行")
            if (item.prompt.isNotEmpty()) {
                box.addView(TextView(ctx).apply {
                    text = item.prompt
                    textSize = 12.5f
                    maxLines = 2
                    ellipsize = android.text.TextUtils.TruncateAt.END
                    setTextColor(colorRes(R.color.ah_muted))
                }, vmatchWrap(top = dp(8)))
            }
            val footer = LinearLayout(ctx).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
            if (!item.sessionId.isNullOrEmpty()) {
                footer.addView(textBtn("查看会话 ›", colorRes(R.color.ah_accent), 13f) {
                    openSession(item.sessionId, item.sessionTitle, "codex")
                })
            } else {
                footer.addView(TextView(ctx).apply {
                    text = if (item.targetThreadId.isNotEmpty()) "线程 ${item.targetThreadId.take(8)}…" else "独立项目任务"
                    textSize = 12f
                    setTextColor(colorRes(R.color.ah_muted))
                })
            }
            footer.addView(TextView(ctx).apply {
                text = if (item.enabled) "点击开关立即暂停" else "点击开关恢复运行"
                textSize = 11.5f
                gravity = Gravity.END
                setTextColor(colorRes(R.color.ah_muted))
            }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            box.addView(footer, vmatchWrap(top = dp(6)))

            sw.setOnCheckedChangeListener { _, isChecked ->
                if (isChecked != item.enabled) toggleCodex(item, isChecked)
            }
        }
    }

    private inner class HubAdapter : RecyclerView.Adapter<SimpleHolder>() {
        override fun onCreateViewHolder(parent: ViewGroup, viewType: Int) = SimpleHolder(makeCard())
        override fun getItemCount() = hubItems.size
        override fun onBindViewHolder(holder: SimpleHolder, position: Int) {
            val item = hubItems[position]
            val ctx = this@AutomationsActivity
            val box = holder.box
            box.removeAllViews()
            box.layoutParams = RecyclerView.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                leftMargin = dp(12); rightMargin = dp(12); topMargin = dp(5); bottomMargin = dp(5)
            }
            val sw = SwitchMaterial(ctx)
            styleSwitch(sw)
            sw.isChecked = item.enabled
            val pending = hubPendingIds.contains(item.id)
            sw.isEnabled = !pending
            sw.alpha = if (pending) 0.5f else 1f
            box.addDotAndTitle(item.title, item.enabled, sw)
            box.addScheduleAndNext(item.scheduleText, item.nextRunAt)

            val targetRow = LinearLayout(ctx).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
            targetRow.addView(makePill(agentLabel(item.agentType), colorRes(R.color.ah_bg), colorRes(R.color.ah_text)))
            targetRow.addView(TextView(ctx).apply {
                text = " " + (if (item.sessionTitle.isNotEmpty()) item.sessionTitle else item.sessionId)
                textSize = 12.5f
                maxLines = 1
                ellipsize = android.text.TextUtils.TruncateAt.END
                setTextColor(colorRes(R.color.ah_text))
            }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            if (!item.targetExists) {
                targetRow.addView(makePill("会话已删除", Color.parseColor("#FEF2F2"), Color.parseColor("#EF4444")))
            }
            box.addView(targetRow, vmatchWrap(top = dp(8)))

            box.addView(TextView(ctx).apply {
                text = item.body
                textSize = 12.5f
                maxLines = 2
                ellipsize = android.text.TextUtils.TruncateAt.END
                setTextColor(colorRes(R.color.ah_muted))
            }, vmatchWrap(top = dp(6)))

            if (item.lastMessage.isNotEmpty()) {
                box.addView(TextView(ctx).apply {
                    val t = if (item.lastRunAt > 0) " · " + formatAutomationTime(item.lastRunAt) else ""
                    text = "上次：${item.lastMessage}$t"
                    textSize = 11.5f
                    setTextColor(openDotColor(item.lastStatus))
                }, vmatchWrap(top = dp(6)))
            }

            val running = runningIds.contains(item.id)
            val footer = LinearLayout(ctx).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
            val runBtn = textBtn(if (running) "执行中…" else "立即执行", colorRes(if (running) R.color.ah_muted else R.color.ah_accent), 13f) {
                if (!running) runNowHub(item)
            }
            runBtn.setTypeface(null, Typeface.BOLD)
            footer.addView(runBtn, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { rightMargin = dp(10) })
            footer.addView(textBtn("编辑", colorRes(R.color.ah_text), 13f) { showHubEditor(item) })
            footer.addView(View(ctx), LinearLayout.LayoutParams(0, 1, 1f))
            footer.addView(textBtn("删除", Color.parseColor("#EF4444"), 13f) { confirmDeleteHub(item) })
            box.addView(footer, vmatchWrap(top = dp(4)))

            sw.setOnCheckedChangeListener { _, isChecked ->
                if (isChecked != item.enabled) toggleHub(item, isChecked)
            }
        }
    }

    private fun toast(msg: String) {
        Toast.makeText(this, msg, Toast.LENGTH_SHORT).show()
    }

    private open class SimpleWatcher : TextWatcher {
        override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
        override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
        override fun afterTextChanged(s: Editable?) {}
    }

    companion object {
        private val WEEK_ORDER_LIST = listOf("MO", "TU", "WE", "TH", "FR", "SA", "SU")
    }
}
