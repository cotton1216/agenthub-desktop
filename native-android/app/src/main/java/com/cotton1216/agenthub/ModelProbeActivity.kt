package com.cotton1216.agenthub

import android.app.Activity
import android.app.AlertDialog
import android.graphics.Color
import android.graphics.Typeface
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import com.cotton1216.agenthub.probe.*
import com.cotton1216.agenthub.ui.*
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/**
 * 模型探测与可用性校验页（原生 View 实现，集成 ai-model-prober-android 核心协议）。
 * API Key 经 Android Keystore AES 加密只存本机，直连配置的模型网关，不经过中继 RPC。
 */
class ModelProbeActivity : Activity() {
    private val uiHandler = Handler(Looper.getMainLooper())
    private val runner = ModelProbeRunner()
    private val pool: ExecutorService = Executors.newFixedThreadPool(3)
    private val db by lazy { ProbeDatabase(this) }

    private var configs: List<ProbeConfig> = emptyList()
    private var activeConfigId: Long = 0L
    private var allModels: List<ProbeModelInfo> = emptyList()
    private val visibleModels = mutableListOf<ProbeModelInfo>()
    private val checks = HashMap<String, ModelCheckRecord>()
    private val checkingIds = HashSet<String>()
    private var query = ""

    private lateinit var configChipsBar: LinearLayout
    private lateinit var configInfoBox: LinearLayout
    private lateinit var summaryTv: TextView
    private lateinit var batchBtn: TextView
    private lateinit var rv: RecyclerView
    private lateinit var adapter: ModelRowAdapter

    private val batchRunning = AtomicBoolean(false)
    private var batchStopFlag = AtomicBoolean(false)
    private val batchRemaining = AtomicInteger(0)
    private val batchTotal = AtomicInteger(0)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        buildUi()
        reloadConfigs(selectFirstIfNeeded = true)
    }

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

    private fun buildUi() {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(colorRes(R.color.ah_surface))
        }

        val topBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(10), dp(8), dp(14), dp(6))
            addView(TextView(this@ModelProbeActivity).apply {
                text = "‹"
                textSize = 28f
                setTextColor(colorRes(R.color.ah_text))
                setPadding(dp(6), 0, dp(10), 0)
                setOnClickListener { finish() }
            })
            addView(TextView(this@ModelProbeActivity).apply {
                text = "模型探测"
                textSize = 18f
                setTypeface(typeface, Typeface.BOLD)
                setTextColor(colorRes(R.color.ah_text))
            }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            addView(TextView(this@ModelProbeActivity).apply {
                text = "+ 配置"
                textSize = 14f
                setTypeface(typeface, Typeface.BOLD)
                setTextColor(colorRes(R.color.ah_accent))
                setPadding(dp(12), dp(6), dp(8), dp(6))
                setOnClickListener { showConfigEditor(null) }
            })
        }
        root.addView(topBar)
        root.addView(View(this).apply { setBackgroundColor(colorRes(R.color.ah_line)) }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, maxOf(1, dp(1))))

        val chipsHsv = HorizontalScrollView(this).apply { isHorizontalScrollBarEnabled = false }
        configChipsBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(dp(12), dp(8), dp(12), dp(4))
        }
        chipsHsv.addView(configChipsBar)
        root.addView(chipsHsv)

        configInfoBox = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        root.addView(configInfoBox, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            leftMargin = dp(12); rightMargin = dp(12); bottomMargin = dp(6)
        })

        val toolbar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(12), dp(2), dp(12), dp(4))
        }
        toolbar.addView(EditText(this).apply {
            hint = "搜索模型名…"
            textSize = 13f
            setSingleLine(true)
            setPadding(dp(12), 0, dp(12), 0)
            background = roundBg(colorRes(R.color.ah_surface_2), dp(9).toFloat())
            setTextColor(colorRes(R.color.ah_text))
            setHintTextColor(colorRes(R.color.ah_muted))
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
                override fun afterTextChanged(s: Editable?) {
                    query = s?.toString()?.trim().orEmpty()
                    applyFilter()
                }
            })
        }, LinearLayout.LayoutParams(0, dp(34), 1f).apply { rightMargin = dp(8) })

        batchBtn = TextView(this).apply {
            text = "校验全部"
            textSize = 13f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(Color.WHITE)
            gravity = Gravity.CENTER
            background = roundBg(colorRes(R.color.ah_accent), dp(9).toFloat())
        }
        batchBtn.setOnClickListener {
            if (batchRunning.get()) stopBatch() else startBatchCheck()
        }
        toolbar.addView(batchBtn, LinearLayout.LayoutParams(dp(90), dp(34)))
        root.addView(toolbar)

        summaryTv = TextView(this).apply {
            textSize = 11.5f
            setTextColor(colorRes(R.color.ah_muted))
            setPadding(dp(14), dp(2), dp(14), dp(6))
            text = "探测工具已集成：先配置 Base URL 与 Key，再点「探测模型列表」"
        }
        root.addView(summaryTv)

        val modelRowAdapter = ModelRowAdapter()
        this@ModelProbeActivity.adapter = modelRowAdapter
        rv = RecyclerView(this).apply {
            layoutManager = LinearLayoutManager(this@ModelProbeActivity)
            adapter = modelRowAdapter
        }
        root.addView(rv, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        setContentView(root)
    }

    private fun reloadConfigs(selectFirstIfNeeded: Boolean) {
        configs = db.listConfigs()
        if (configs.none { it.id == activeConfigId }) {
            activeConfigId = if (selectFirstIfNeeded) configs.firstOrNull()?.id ?: 0L else 0L
            allModels = emptyList()
        }
        if (activeConfigId > 0L) checks.clear().also { checks.putAll(db.loadCheckResults(activeConfigId)) }
        renderConfigArea()
        applyFilter()
    }

    private fun renderConfigArea() {
        configChipsBar.removeAllViews()
        if (configs.isEmpty()) {
            configChipsBar.addView(TextView(this).apply {
                text = "尚未添加 API 配置"
                textSize = 12.5f
                setTextColor(colorRes(R.color.ah_muted))
            })
        }
        for (cfg in configs) {
            val sel = cfg.id == activeConfigId
            configChipsBar.addView(TextView(this).apply {
                text = cfg.name
                textSize = 12.5f
                if (sel) setTypeface(typeface, Typeface.BOLD)
                setTextColor(if (sel) Color.WHITE else colorRes(R.color.ah_text))
                background = roundBg(if (sel) colorRes(R.color.ah_accent) else colorRes(R.color.ah_surface_2), dp(15).toFloat())
                setPadding(dp(12), dp(5), dp(12), dp(5))
                setOnClickListener {
                    if (activeConfigId != cfg.id) {
                        stopBatch()
                        activeConfigId = cfg.id
                        allModels = emptyList()
                        checks.clear(); checks.putAll(db.loadCheckResults(activeConfigId))
                        renderConfigArea()
                        applyFilter()
                    }
                }
            }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { rightMargin = dp(8) })
        }

        configInfoBox.removeAllViews()
        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(12), dp(10), dp(12), dp(10))
            background = roundBg(colorRes(R.color.ah_surface), dp(12).toFloat(), colorRes(R.color.ah_line), dp(1))
        }
        val current = configs.firstOrNull { it.id == activeConfigId }
        if (current == null) {
            card.addView(TextView(this).apply {
                text = "配置 OpenAI 兼容接口的 Base URL（如 https://api.openai.com/v1 或内网网关地址）与 API Key。Key 使用 Android Keystore 加密保存在本机，明文不上传。"
                textSize = 12f
                setTextColor(colorRes(R.color.ah_muted))
                setLineSpacing(0f, 1.3f)
            })
            val btn = TextView(this).apply {
                text = "新增 API 配置"
                textSize = 13.5f
                setTypeface(typeface, Typeface.BOLD)
                setTextColor(Color.WHITE)
                gravity = Gravity.CENTER
                background = roundBg(colorRes(R.color.ah_accent), dp(10).toFloat())
                setOnClickListener { showConfigEditor(null) }
            }
            card.addView(btn, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(38)).apply { topMargin = dp(10) })
        } else {
            card.addView(TextView(this).apply {
                text = current.baseUrl + if (current.hasKey) " · 已配置 Key" else " · 无 Key（本地网关）"
                textSize = 12f
                setTextColor(colorRes(R.color.ah_muted))
                maxLines = 1
            })
            val actions = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
            fun smallBtn(label: String, accent: Boolean, danger: Boolean = false, onClick: () -> Unit) {
                val c = if (danger) Color.parseColor("#EF4444") else if (accent) colorRes(R.color.ah_accent) else colorRes(R.color.ah_text)
                actions.addView(TextView(this).apply {
                    text = label
                    textSize = 12.5f
                    setTypeface(typeface, Typeface.BOLD)
                    setTextColor(c)
                    background = roundBg(colorRes(R.color.ah_surface_2), dp(8).toFloat())
                    setPadding(dp(11), dp(6), dp(11), dp(6))
                    setOnClickListener { onClick() }
                }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { rightMargin = dp(8); topMargin = dp(8) })
            }
            smallBtn("探测列表", accent = true) { probeModelList() }
            smallBtn("编辑", accent = false) { showConfigEditor(db.loadConfigWithKey(current.id)) }
            smallBtn("删除", accent = false, danger = true) { confirmDelete(current) }
            card.addView(actions)
        }
        configInfoBox.addView(card)
    }

    private fun applyFilter() {
        visibleModels.clear()
        val q = query.lowercase()
        for (m in allModels) if (q.isEmpty() || m.id.lowercase().contains(q)) visibleModels.add(m)
        adapter.notifyDataSetChanged()
        updateSummary()
    }

    private fun updateSummary(progressText: String? = null) {
        val avail = checks.values.count { it.status == CheckStatus.AVAILABLE }
        val unavailable = checks.values.count { it.status == CheckStatus.UNAVAILABLE }
        summaryTv.text = progressText ?: if (allModels.isEmpty()) {
            "配置好接口后点「探测列表」获取模型；已缓存的校验结果在下次拉取列表后自动显示"
        } else {
            "共 ${allModels.size} 个模型（当前显示 ${visibleModels.size}） · 实测可用 $avail · 不可用 $unavailable · 点单条可重试校验"
        }
    }

    private fun probeModelList() {
        val cfg = db.loadConfigWithKey(activeConfigId) ?: return
        summaryTv.text = "正在请求 ${cfg.baseUrl}/models …"
        Thread {
            try {
                val models = runner.fetchModels(cfg.baseUrl, cfg.apiKey)
                val cached = db.loadCheckResults(cfg.id)
                uiHandler.post {
                    if (isFinishing) return@post
                    allModels = models
                    checks.clear(); checks.putAll(cached)
                    applyFilter()
                    Toast.makeText(this, "获取到 ${models.size} 个模型${if (cached.isNotEmpty()) "，已恢复上次校验缓存" else ""}", Toast.LENGTH_SHORT).show()
                }
            } catch (e: Exception) {
                uiHandler.post {
                    if (isFinishing) return@post
                    summaryTv.text = "获取模型失败：${e.message ?: e.javaClass.simpleName}"
                    Toast.makeText(this, "获取失败：${e.message}", Toast.LENGTH_LONG).show()
                }
            }
        }.start()
    }

    private fun checkSingle(modelId: String) {
        val cfg = db.loadConfigWithKey(activeConfigId) ?: return
        if (checkingIds.contains(modelId)) return
        checkingIds.add(modelId)
        updateItemById(modelId)
        pool.execute {
            val outcome = runner.checkModel(cfg.baseUrl, cfg.apiKey, modelId, batchStopFlag)
            db.saveCheckResult(cfg.id, modelId, outcome)
            uiHandler.post {
                if (isFinishing) return@post
                checkingIds.remove(modelId)
                checks[modelId] = ModelCheckRecord(modelId, outcome.status, outcome.detail, outcome.latencyMs, System.currentTimeMillis())
                updateItemById(modelId)
                updateSummary()
            }
        }
    }

    private fun startBatchCheck() {
        if (allModels.isEmpty()) {
            Toast.makeText(this, "请先点「探测列表」获取模型", Toast.LENGTH_SHORT).show()
            return
        }
        val cfg = db.loadConfigWithKey(activeConfigId) ?: return
        val stopFlag = AtomicBoolean(false)
        batchStopFlag = stopFlag
        batchRunning.set(true)
        val list = allModels.toList()
        batchTotal.set(list.size)
        batchRemaining.set(list.size)
        batchBtn.text = "停止校验"
        updateSummary("准备校验 ${list.size} 个模型…")

        val completedCount = AtomicInteger(0)
        var submitted = 0
        for (m in list) {
            pool.execute {
                if (stopFlag.get()) {
                    finishOne(null)
                    return@execute
                }
                val modelId = m.id
                uiHandler.post { if (!isFinishing) { checkingIds.add(modelId); updateItemById(modelId) } }
                val outcome = runner.checkModel(cfg.baseUrl, cfg.apiKey, modelId, stopFlag)
                if (!stopFlag.get()) {
                    db.saveCheckResult(cfg.id, modelId, outcome)
                    uiHandler.post {
                        if (isFinishing) return@post
                        checks[modelId] = ModelCheckRecord(modelId, outcome.status, outcome.detail, outcome.latencyMs, System.currentTimeMillis())
                        checkingIds.remove(modelId)
                        updateItemById(modelId)
                        if (outcome.abortBatch && batchRunning.get()) {
                            Toast.makeText(this, "API Key 鉴权失败（401/403），已自动停止整批校验", Toast.LENGTH_LONG).show()
                            stopBatch()
                        }
                    }
                } else {
                    uiHandler.post { checkingIds.remove(modelId); updateItemById(modelId) }
                }
                finishOne(completedCount)
            }
            submitted++
        }
    }

    private fun finishOne(counter: AtomicInteger?) {
        val left = batchRemaining.decrementAndGet()
        val done = batchTotal.get() - left
        val cur = counter?.incrementAndGet() ?: done
        if (left <= 0) {
            uiHandler.post {
                if (!batchRunning.get()) return@post
                batchRunning.set(false)
                checkingIds.clear()
                batchBtn.text = "校验全部"
                adapter.notifyDataSetChanged()
                updateSummary()
            }
        } else {
            uiHandler.post {
                if (batchRunning.get()) {
                    val avail = checks.values.count { it.status == CheckStatus.AVAILABLE }
                    updateSummary("正在校验 $done/${batchTotal.get()} · 已测出可用 $avail（点「停止校验」可随时中断）")
                }
            }
        }
    }

    private fun stopBatch() {
        if (!batchRunning.get()) return
        batchStopFlag.set(true)
        batchRunning.set(false)
        runner.cancelAll()
        checkingIds.clear()
        batchBtn.text = "校验全部"
        adapter.notifyDataSetChanged()
        updateSummary("已停止校验 · 已完成的 ${checks.values.count { it.status == CheckStatus.AVAILABLE }} 个可用模型结果已缓存")
    }

    private fun updateItemById(modelId: String) {
        val idx = visibleModels.indexOfFirst { it.id == modelId }
        if (idx >= 0) adapter.notifyItemChanged(idx)
    }

    private fun showConfigEditor(existing: ProbeConfig?) {
        val wrap = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(6), dp(20), dp(4))
        }
        fun input(hintText: String, value: String, password: Boolean = false): EditText {
            return EditText(this).apply {
                hint = hintText
                setText(value)
                textSize = 14f
                setSingleLine(true)
                inputType = if (password) InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD else InputType.TYPE_TEXT_VARIATION_URI
            }
        }
        val nameEt = input("配置名称（如 内网 DeepSeek 网关）", existing?.name.orEmpty())
        val urlEt = input("Base URL（如 https://api.openai.com/v1）", existing?.baseUrl.orEmpty())
        val keyEt = input("API Key（内网免密可留空）", if (existing != null) "" else "", password = true).apply {
            if (existing != null) hint = if (existing.hasKey) "已保存 Key，留空保持不变" else "API Key（可留空）"
        }
        wrap.addView(nameEt, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = dp(8) })
        wrap.addView(urlEt, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = dp(8) })
        wrap.addView(keyEt)

        AlertDialog.Builder(this)
            .setTitle(if (existing == null) "新增 API 配置" else "编辑 API 配置")
            .setView(wrap)
            .setPositiveButton("保存") { _, _ ->
                val name = nameEt.text.toString().trim().ifEmpty { urlEt.text.toString().trim().substringAfter("://").take(20) }
                val url = urlEt.text.toString().trim()
                if (!url.startsWith("http://") && !url.startsWith("https://")) {
                    Toast.makeText(this, "Base URL 需以 http:// 或 https:// 开头", Toast.LENGTH_LONG).show()
                    return@setPositiveButton
                }
                val keyInput = keyEt.text.toString().trim()
                val keepKey = existing != null && keyInput.isEmpty()
                val newId = db.saveConfig(existing?.id ?: 0L, name, url, keyInput, keepKey)
                activeConfigId = newId
                allModels = emptyList()
                checks.clear()
                reloadConfigs(selectFirstIfNeeded = false)
                activeConfigId = newId
                renderConfigArea()
                Toast.makeText(this, "已保存，正在自动探测模型列表…", Toast.LENGTH_SHORT).show()
                probeModelList()
            }
            .setNegativeButton("取消", null)
            .show()
    }

    private fun confirmDelete(cfg: ProbeConfig) {
        AlertDialog.Builder(this)
            .setTitle("删除配置「${cfg.name}」？")
            .setMessage("将同时清除该配置下缓存的可用性校验结果。")
            .setPositiveButton("删除") { _, _ ->
                stopBatch()
                db.deleteConfig(cfg.id)
                if (activeConfigId == cfg.id) activeConfigId = 0L
                reloadConfigs(selectFirstIfNeeded = true)
            }
            .setNegativeButton("取消", null)
            .show()
    }

    override fun onDestroy() {
        stopBatch()
        runner.cancelAll()
        pool.shutdownNow()
        super.onDestroy()
    }

    inner class ModelRowAdapter : RecyclerView.Adapter<ModelRowAdapter.VH>() {
        inner class VH(val row: LinearLayout) : RecyclerView.ViewHolder(row)

        override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): VH {
            val row = LinearLayout(parent.context).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(14), dp(10), dp(14), dp(10))
            }
            return VH(row)
        }

        override fun getItemCount(): Int = visibleModels.size

        override fun onBindViewHolder(holder: VH, position: Int) {
            val m = visibleModels[position]
            val row = holder.row
            row.removeAllViews()
            val info = LinearLayout(this@ModelProbeActivity).apply { orientation = LinearLayout.VERTICAL }
            info.addView(TextView(this@ModelProbeActivity).apply {
                text = m.id
                textSize = 13.5f
                setTypeface(typeface, Typeface.BOLD)
                setTextColor(colorRes(R.color.ah_text))
                maxLines = 1
            })
            val rec = checks[m.id]
            val subText = when {
                checkingIds.contains(m.id) -> "正在发起推理校验…"
                rec != null -> "${rec.detail.take(38)} · ${rec.latencyMs}ms"
                m.ownedBy.isNotEmpty() -> m.ownedBy
                else -> "点右侧按钮实测推理可用性"
            }
            info.addView(TextView(this@ModelProbeActivity).apply {
                text = subText
                textSize = 11f
                setTextColor(colorRes(R.color.ah_muted))
                maxLines = 1
            }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(2) })
            row.addView(info, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginEnd = dp(8) })

            val isChecking = checkingIds.contains(m.id)
            val statusText = if (isChecking) "校验中" else (rec?.status?.label ?: "未校验")
            val statusColor = if (isChecking) colorRes(R.color.ah_accent) else when (rec?.status) {
                CheckStatus.AVAILABLE -> Color.parseColor("#16A34A")
                CheckStatus.UNAVAILABLE -> Color.parseColor("#DC2626")
                CheckStatus.UNKNOWN -> Color.parseColor("#D97706")
                CheckStatus.UNSUPPORTED -> colorRes(R.color.ah_muted)
                null -> colorRes(R.color.ah_muted)
            }
            row.addView(TextView(this@ModelProbeActivity).apply {
                text = statusText
                textSize = 11.5f
                setTypeface(typeface, Typeface.BOLD)
                setTextColor(statusColor)
                background = roundBg(withAlpha(statusColor, 24), dp(11).toFloat())
                setPadding(dp(9), dp(3), dp(9), dp(3))
                setOnClickListener { if (!checkingIds.contains(m.id)) checkSingle(m.id) }
            }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginStart = dp(8) })

            row.setOnClickListener { if (!checkingIds.contains(m.id)) checkSingle(m.id) }
        }
    }
}
