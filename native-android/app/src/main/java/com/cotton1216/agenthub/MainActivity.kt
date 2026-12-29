package com.cotton1216.agenthub

import android.app.AlertDialog
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.fragment.app.Fragment
import com.google.android.material.bottomnavigation.BottomNavigationView
import com.cotton1216.agenthub.net.ConnState
import com.cotton1216.agenthub.net.HubClient
import com.cotton1216.agenthub.net.PairTarget
import com.cotton1216.agenthub.net.PairUrlParser
import com.cotton1216.agenthub.ui.*
import com.cotton1216.agenthub.net.HubReconnectLogic
import com.cotton1216.agenthub.update.UpdateInfo
import com.cotton1216.agenthub.update.UpdateManager
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import org.json.JSONObject

class MainActivity : AppCompatActivity(), HubClient.Listener {

    private val handler = Handler(Looper.getMainLooper())
    private lateinit var root: LinearLayout
    private var pairView: View? = null
    private var mainView: View? = null
    private var containerId: Int = 0
    private var statusPill: TextView? = null
    private var statusBanner: TextView? = null
    private var bottomNav: BottomNavigationView? = null
    private var currentTab = 0
    private var showingPair = false

    private val scanLauncher = registerForActivityResult(ScanContract()) { result ->
        val content = result.contents
        if (!content.isNullOrBlank()) {
            linkInput?.setText(content)
            handlePairInput(content, "")
        }
    }

    private var linkInput: EditText? = null
    private var manualServerInput: EditText? = null
    private var hostDeviceInput: EditText? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val hub = HubClient.get(this)
        hub.addListener(this)
        root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            // 流光层：极光垫底，表面色改由各子视图承担
            background = AuroraDrawable(this@MainActivity)
        }
        setContentView(root)
        ViewCompat.setOnApplyWindowInsetsListener(root) { _, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            root.setPadding(0, bars.top, 0, 0)
            bottomNav?.let { nav -> nav.setPadding(nav.paddingLeft, nav.paddingTop, nav.paddingRight, bars.bottom) }
            WindowCompat.getInsetsController(window, root).isAppearanceLightStatusBars = !isNight()
            WindowCompat.getInsetsController(window, root).isAppearanceLightNavigationBars = !isNight()
            insets
        }

        if (hub.hasSession()) {
            showMain()
            hub.connectSaved()
        } else {
            showPair("扫码或在电脑端「手机接入」复制配对链接粘贴到这里。")
        }

        // 先恢复更新检查的节流状态（跨进程/重建生效），再延迟静默检查一次；
        // 反复重建 Activity 时 UpdateManager 会去重/节流，不会每次都请求清单。
        UpdateManager.init(this)
        handler.postDelayed({ silentCheckUpdate() }, 4000)
    }

    override fun onDestroy() {
        // 移除尚未执行的静默检查回调，避免 Activity 销毁后仍发起请求/弹窗
        handler.removeCallbacksAndMessages(null)
        updateDialog?.dismiss()
        updateDialog = null
        HubClient.get(this).removeListener(this)
        super.onDestroy()
    }

    override fun onResume() {
        super.onResume()
        val hub = HubClient.get(this)
        if (!hub.hasSession() && !showingPair) showPair("")
        else if (hub.hasSession()) hub.checkAliveOnForeground()
    }

    private fun showPair(subtitle: String) {
        showingPair = true
        root.removeAllViews()
        pairView = null
        mainView = null

        val scroll = ScrollView(this)
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(24), dp(48), dp(24), dp(32))
        }
        box.addView(android.widget.ImageView(this).apply {
            setImageResource(R.mipmap.ic_launcher)
            scaleType = android.widget.ImageView.ScaleType.FIT_CENTER
        }, LinearLayout.LayoutParams(dp(72), dp(72)))

        box.addView(TextView(this).apply {
            text = "连接你的 Compere"
            textSize = 24f
            setTypeface(typeface, android.graphics.Typeface.BOLD)
            setTextColor(colorRes(R.color.ah_text))
        }, vmatchWrap(top = dp(20), bottom = dp(8)))

        val subTv = TextView(this).apply {
            text = subtitle.ifEmpty { "原生客户端 · 支持局域网直连与公网中继" }
            textSize = 13.5f
            setTextColor(colorRes(R.color.ah_muted))
        }
        box.addView(subTv, vmatchWrap(bottom = dp(16)))
        statusBanner = subTv

        val pairCard = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(16), dp(16), dp(16))
            background = roundBg(colorRes(R.color.ah_surface), dp(14).toFloat(), colorRes(R.color.ah_line), dp(1))
        }

        fun labeledInput(hint: String, initial: String = ""): EditText {
            val tv = TextView(this).apply {
                text = hint
                textSize = 12.5f
                setTextColor(colorRes(R.color.ah_muted))
            }
            pairCard.addView(tv, vmatchWrap(top = dp(8), bottom = dp(4)))
            val et = EditText(this).apply {
                setText(initial)
                textSize = 14f
                setTextColor(colorRes(R.color.ah_text))
                setHintTextColor(colorRes(R.color.ah_muted))
                setPadding(dp(12), dp(10), dp(12), dp(10))
                background = roundBg(colorRes(R.color.ah_bg), dp(8).toFloat(), colorRes(R.color.ah_line), dp(1))
            }
            pairCard.addView(et, vmatchWrap(bottom = dp(6)))
            return et
        }

        val scanBtn = TextView(this).apply {
            text = "扫码配对"
            textSize = 15f
            gravity = Gravity.CENTER
            setTypeface(typeface, android.graphics.Typeface.BOLD)
            setTextColor(Color.WHITE)
            background = roundBg(colorRes(R.color.ah_accent), dp(10).toFloat())
            setPadding(0, dp(12), 0, dp(12))
            setOnClickListener {
                val opts = ScanOptions().apply {
                    setPrompt("扫描电脑端「手机接入」二维码")
                    setBeepEnabled(false)
                    setOrientationLocked(true)
                }
                scanLauncher.launch(opts)
            }
        }
        pairCard.addView(scanBtn, vmatchWrap(bottom = dp(8)))

        linkInput = labeledInput("配对链接（推荐，包含局域网或公网中继参数）", "https://ah-relay.kfxh.work/")
        // 不预填具体链接避免误点，改 placeholder
        linkInput?.setText("")
        linkInput?.hint = "粘贴配对链接，如 http://192.168.x.x:43821/?pair=..."

        manualServerInput = labeledInput("局域网地址（选填，仅在纯配对码模式下使用，如 192.168.1.8:43821）")
        hostDeviceInput = labeledInput("公网中继宿主 deviceId（选填，纯配对码走中继时填）")

        val pairBtn = TextView(this).apply {
            text = "连接并配对"
            textSize = 15f
            gravity = Gravity.CENTER
            setTypeface(typeface, android.graphics.Typeface.BOLD)
            setTextColor(flowOnGradientText)
            background = flowGradientBg(dp(10).toFloat())
            setPadding(0, dp(12), 0, dp(12))
            setOnClickListener {
                val link = linkInput?.text?.toString().orEmpty()
                handlePairInput(link, manualServerInput?.text?.toString().orEmpty(), hostDeviceInput?.text?.toString().orEmpty())
            }
        }
        pairCard.addView(pairBtn, vmatchWrap(top = dp(10)))

        box.addView(pairCard, vmatchWrap())
        box.addView(TextView(this).apply {
            text = "提示：电脑端打开 Compere →「手机接入」可查看双二维码（局域网 / 公网中继）。"
            textSize = 12f
            setTextColor(colorRes(R.color.ah_muted))
        }, vmatchWrap(top = dp(14)))

        scroll.addView(box)
        root.addView(scroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        pairView = scroll
    }

    private fun ctxTint(): Int = colorRes(R.color.ah_surface_2)

    private fun handlePairInput(link: String, manualServer: String, manualHostDeviceId: String = "") {
        val target: PairTarget? = PairUrlParser.parse(link, manualServer, manualHostDeviceId)
        if (target == null) {
            Toast.makeText(this, "配对参数不完整：请扫码、粘贴完整配对链接，或补填局域网地址/宿主ID", Toast.LENGTH_LONG).show()
            return
        }
        statusBanner?.text = "正在连接 ${target.wsUrl} …"
        HubClient.get(this).pair(target)
    }

    private fun showMain() {
        showingPair = false
        root.removeAllViews()
        pairView = null

        val mainCol = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }

        // 顶部连接状态条 + 立即同步按钮
        val bar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(14), dp(10), dp(12), dp(10))
            setBackgroundColor(withAlpha(colorRes(R.color.ah_surface), 0xE6))
        }
        bar.addView(android.widget.ImageView(this).apply {
            setImageResource(R.mipmap.ic_launcher)
            scaleType = android.widget.ImageView.ScaleType.FIT_CENTER
        }, LinearLayout.LayoutParams(dp(34), dp(34)).apply { marginEnd = dp(10) })
        val headTextCol = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        headTextCol.addView(TextView(this).apply {
            text = "Compere"
            textSize = 15f
            setTypeface(typeface, android.graphics.Typeface.BOLD)
            setTextColor(colorRes(R.color.ah_text))
            applyFlowText(colorRes(R.color.ah_text))
        })
        statusPill = TextView(this).apply {
            text = "连接中…"
            textSize = 11.5f
            setTypeface(typeface, android.graphics.Typeface.NORMAL)
            setTextColor(colorRes(R.color.ah_muted))
            setOnClickListener {
                val hub = HubClient.get(this@MainActivity)
                if (!hub.isOnline && hub.hasSession()) {
                    hub.reconnect()
                    Toast.makeText(this@MainActivity, "正在重连桌面端…", Toast.LENGTH_SHORT).show()
                }
            }
        }.also { headTextCol.addView(it) }
        bar.addView(headTextCol, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))

        val syncBtn = TextView(this).apply {
            text = "立即同步"
            textSize = 12f
            gravity = Gravity.CENTER
            setTextColor(colorRes(R.color.ah_accent))
            background = roundBg(colorRes(R.color.ah_surface), dp(8).toFloat(), colorRes(R.color.ah_line), dp(1))
            setPadding(dp(11), dp(6), dp(11), dp(6))
            setOnClickListener { triggerSync(this) }
        }
        bar.addView(syncBtn)
        mainCol.addView(bar)
        mainCol.addView(FlowLineView(this, maxOf(2, (resources.displayMetrics.density * 1.5f).toInt())), LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, maxOf(2, (resources.displayMetrics.density * 1.5f).toInt())))

        containerId = View.generateViewId()
        val container = FrameLayout(this)
        container.id = containerId
        mainCol.addView(container, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))

        val nav = BottomNavigationView(this).apply {
            val tintStates = arrayOf(intArrayOf(android.R.attr.state_checked), intArrayOf())
            val tintColors = intArrayOf(colorRes(R.color.ah_accent), colorRes(R.color.ah_muted))
            itemActiveIndicatorColor = android.content.res.ColorStateList.valueOf(android.graphics.Color.TRANSPARENT)
            itemIconTintList = android.content.res.ColorStateList(tintStates, tintColors)
            itemTextColor = android.content.res.ColorStateList(tintStates, tintColors)
            itemRippleColor = android.content.res.ColorStateList.valueOf(withAlpha(colorRes(R.color.ah_accent), 30))
            setBackgroundColor(withAlpha(colorRes(R.color.ah_surface), 0xF2))
            labelVisibilityMode = com.google.android.material.navigation.NavigationBarView.LABEL_VISIBILITY_LABELED
            menu.add(0, 1001, 0, "会话").setIcon(R.drawable.ic_tab_chat)
            menu.add(0, 1005, 1, "进展").setIcon(R.drawable.ic_tab_board)
            menu.add(0, 1004, 2, "定时").setIcon(R.drawable.ic_tab_clock)
            menu.add(0, 1003, 3, "我的").setIcon(R.drawable.ic_tab_me)
            setOnItemSelectedListener { item ->
                when (item.itemId) {
                    1001 -> switchTab(0)
                    1005 -> switchTab(1)
                    1004 -> switchTab(2)
                    1003 -> switchTab(3)
                }
                true
            }
        }
        bottomNav = nav
        mainCol.addView(android.view.View(this).apply { setBackgroundColor(colorRes(R.color.ah_line)) }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, maxOf(1, (resources.displayMetrics.density * 0.5f).toInt())))
        mainCol.addView(nav)

        root.addView(mainCol, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        mainView = mainCol
        switchTab(currentTab)
        renderConnState()
    }

    private fun switchTab(index: Int) {
        currentTab = index
        val frag: Fragment = when (index) {
            0 -> SessionsFragment()
            1 -> BoardFragment()
            2 -> AutomationsFragment(showBack = false)
            else -> ProfileFragment()
        }
        supportFragmentManager.beginTransaction()
            .replace(containerId, frag)
            .commitNowAllowingStateLoss()
    }

    private fun renderConnState() {
        val hub = HubClient.get(this)
        val (s, detail) = hub.getState()
        val pill = statusPill ?: return
        when (s) {
            ConnState.ONLINE -> {
                pill.text = "在线 · ${hub.deviceName}"
                pill.setTextColor(colorRes(R.color.ah_green))
            }
            ConnState.HOST_OFFLINE -> {
                pill.text = "桌面端离线 · 点我重连"
                pill.setTextColor(Color.parseColor("#D97706"))
            }
            ConnState.NEED_PAIR, ConnState.DISCONNECTED -> {
                pill.text = "未连接"
                pill.setTextColor(colorRes(R.color.ah_muted))
            }
            else -> {
                pill.text = "● 连接中…"
                pill.setTextColor(colorRes(R.color.ah_accent))
            }
        }
    }

    fun triggerSync(btn: TextView) {
        val hub = HubClient.get(this)
        btn.isEnabled = false
        btn.text = "同步中…"
        hub.rpc("mwAgentSessionsToggle", JSONObject().put("enabled", true), timeoutMs = 25_000) {
            hub.rpc("mwAgentSessionsSync", JSONObject(), timeoutMs = 120_000) { res ->
                runOnUiThread {
                    btn.isEnabled = true
                    btn.text = "立即同步"
                    if (res.isSuccess) {
                        Toast.makeText(this, "会话同步完成", Toast.LENGTH_SHORT).show()
                        hub.dispatchData("synced")
                    } else {
                        Toast.makeText(this, res.exceptionOrNull()?.message ?: "同步失败", Toast.LENGTH_LONG).show()
                    }
                }
            }
        }
    }

    // ---- HubClient.Listener ----
    override fun onStateChanged(state: ConnState, detail: String) {
        if (state == ConnState.ONLINE) {
            if (showingPair || mainView == null) showMain()
            else renderConnState()
        } else {
            renderConnState()
        }
    }

    override fun onDataChanged(reason: String) {}

    override fun onPairError(message: String) {
        runOnUiThread {
            Toast.makeText(this, "配对失败：$message", Toast.LENGTH_LONG).show()
            statusBanner?.text = "配对失败：$message（请核对配对码或重新扫码）"
        }
    }

    override fun onNeedPair(message: String) {
        runOnUiThread {
            Toast.makeText(this, message, Toast.LENGTH_SHORT).show()
            showPair("登录已失效：$message，请重新配对。")
        }
    }

    // ---- App 内检查更新 ----
    private var pendingUpdate: UpdateInfo? = null
    private var updateDialog: AlertDialog? = null

    private fun silentCheckUpdate() {
        UpdateManager.checkUpdate(this, manual = false) { hasUpdate, info, _ ->
            runOnUiThread {
                if (isFinishing || isDestroyed) return@runOnUiThread
                if (hasUpdate && info != null && !UpdateManager.isDismissed(info.versionCode)) {
                    promptUpdate(info, false)
                }
            }
        }
    }

    fun manualCheckUpdate() {
        Toast.makeText(this, "正在检查更新…", Toast.LENGTH_SHORT).show()
        UpdateManager.checkUpdate(this, manual = true) { hasUpdate, info, error ->
            runOnUiThread {
                if (isFinishing || isDestroyed) return@runOnUiThread
                when {
                    hasUpdate && info != null -> promptUpdate(info, true)
                    error != null -> AlertDialog.Builder(this)
                        .setTitle("检查更新")
                        .setMessage("检查失败：$error\n（首次发布时可稍后再试）")
                        .setPositiveButton("知道了", null).show()
                    else -> Toast.makeText(this, "已是最新版本", Toast.LENGTH_SHORT).show()
                }
            }
        }
    }

    private fun promptUpdate(info: UpdateInfo, manual: Boolean) {
        // 多个回调/重建场景下避免叠出多个更新弹窗
        if (updateDialog?.isShowing == true) return
        pendingUpdate = info
        var choseDownload = false
        val dlg = AlertDialog.Builder(this)
            .setTitle("发现新版本 v${info.versionName}")
            .setMessage(info.notes.ifEmpty { "原生客户端体验优化与问题修复。" })
            .setPositiveButton("立即下载更新") { _, _ ->
                choseDownload = true
                startDownload(info)
            }
            .apply {
                if (!info.force) {
                    setNegativeButton("稍后再说") { _, _ ->
                        // 记住该版本已被关闭：后续静默检查不再反复弹；手动检查仍会展示
                        UpdateManager.markDismissed(info.versionCode)
                    }
                }
            }
            .setCancelable(!info.force)
            .create()
        updateDialog = dlg
        dlg.setOnDismissListener {
            if (updateDialog === dlg) updateDialog = null
            // 静默弹窗被返回键 / 点外部 / 系统销毁关闭时也记住该版本，避免下次冷启动复弹；
            // 用户主动点「立即下载」、手动检查触发或强制更新不做静默记忆。
            if (!choseDownload && !manual && !info.force) {
                UpdateManager.markDismissed(info.versionCode)
            }
        }
        dlg.show()
    }

    private fun startDownload(info: UpdateInfo) {
        // 若已下载且校验文件存在直接安装
        val cached = UpdateManager.findDownloaded(this, info.versionCode)
        if (cached != null) {
            if (UpdateManager.installApk(this, cached)) return
            Toast.makeText(this, "请在系统设置中允许 Compere「安装未知应用」，返回后再次点击", Toast.LENGTH_LONG).show()
            return
        }

        val progressBar = android.widget.ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 100
            progress = 0
        }
        val msgTv = TextView(this).apply { text = "正在下载安装包… 0%"; setPadding(dp(20), dp(12), dp(20), dp(4)) }
        val box = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; addView(msgTv); addView(progressBar, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginStart = dp(20); marginEnd = dp(20); bottomMargin = dp(20) }) }
        val dlg = AlertDialog.Builder(this).setTitle("下载更新 v${info.versionName}").setView(box).setCancelable(false).create()
        dlg.show()

        Thread {
            try {
                val file = UpdateManager.downloadApk(this, info) { pct ->
                    runOnUiThread {
                        if (dlg.isShowing) {
                            progressBar.progress = pct
                            msgTv.text = "正在下载安装包… $pct%"
                        }
                    }
                }
                runOnUiThread {
                    if (dlg.isShowing) dlg.dismiss()
                    if (!UpdateManager.installApk(this, file)) {
                        Toast.makeText(this, "请授权「安装未知应用」权限后重新点击更新", Toast.LENGTH_LONG).show()
                    }
                }
            } catch (e: Exception) {
                runOnUiThread {
                    if (dlg.isShowing) dlg.dismiss()
                    AlertDialog.Builder(this).setTitle("下载失败").setMessage(e.message ?: "网络错误")
                        .setPositiveButton("重试") { _, _ -> startDownload(info) }
                        .setNegativeButton("取消", null).show()
                }
            }
        }.start()
    }
}
