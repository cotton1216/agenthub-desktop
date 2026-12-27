package com.cotton1216.agenthub.ui

import android.app.Activity
import android.app.AlertDialog
import android.graphics.Color
import android.graphics.Typeface
import android.text.InputType
import android.text.TextUtils
import android.view.Gravity
import android.view.ViewGroup
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import com.cotton1216.agenthub.R
import com.cotton1216.agenthub.net.HubClient
import com.cotton1216.agenthub.probe.ProbeDatabase
import org.json.JSONArray
import org.json.JSONObject

/** 会话级模型与推理强度选择弹窗：左右两列（左列带品牌图标的模型列表，右列推理强度档位），支持 Codex 与如意会话。 */
object ModelSelectorDialog {
    private data class EffortOption(val value: String, val label: String)
    private data class ModelOption(
        val id: String,
        val name: String,
        val description: String,
        val defaultEffort: String,
        val efforts: List<EffortOption>,
        val isDefault: Boolean = false,
    )

    @Volatile
    private var cachedCatalog: Map<String, List<ModelOption>> = emptyMap()

    private fun defaultEffortOptions(): List<EffortOption> = listOf(
        EffortOption("", "默认"), EffortOption("low", "低"), EffortOption("medium", "中"),
        EffortOption("high", "高"), EffortOption("xhigh", "极高"), EffortOption("max", "最高"),
    )

    private fun parseModels(res: JSONObject): List<ModelOption> {
        val arr = res.optJSONArray("models") ?: JSONArray()
        val list = ArrayList<ModelOption>()
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            val id = o.optString("id", "").trim()
            if (id.isEmpty()) continue
            val defaultEffort = o.optString("defaultEffort", "medium").ifEmpty { "medium" }
            val effArr = o.optJSONArray("efforts")
            val effs = LinkedHashSet<String>()
            effArr?.let { for (j in 0 until it.length()) it.optString(j)?.let { s -> if (s.isNotBlank()) effs.add(s) } }
            effs.add(defaultEffort)
            val labelMap = mapOf("none" to "无", "minimal" to "最低", "low" to "低", "medium" to "中", "high" to "高", "xhigh" to "极高", "max" to "最高")
            list.add(
                ModelOption(
                    id = id,
                    name = o.optString("name", id).ifEmpty { id },
                    description = o.optString("description", ""),
                    defaultEffort = defaultEffort,
                    efforts = effs.map { EffortOption(it, labelMap[it] ?: it) },
                    isDefault = o.optBoolean("isDefault", false),
                )
            )
        }
        return list
    }

    fun show(
        activity: Activity,
        sessionId: String,
        currentModel: String,
        currentEffort: String,
        agentType: String = "codex",
        onSaved: (String, String) -> Unit,
    ) {
        val ctx = activity
        var selectedModel = currentModel
        var selectedEffort = currentEffort
        val verifiedIds = ProbeDatabase(ctx).availableModelIds().toSet()
        val isRuyi = agentType == "ruyi"

        val rootCol = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(ctx.dp(14), ctx.dp(2), ctx.dp(14), ctx.dp(4))
        }

        // 两列标题行（与下方左右两列严格等宽对齐）
        val headerRow = LinearLayout(ctx).apply { orientation = LinearLayout.HORIZONTAL }
        val leftHeader = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        leftHeader.addView(TextView(ctx).apply {
            text = "模型"
            textSize = 13.5f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(ctx.colorRes(R.color.ah_text))
        }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        val manualBtn = TextView(ctx).apply {
            text = "手动输入"
            textSize = 12f
            setTextColor(ctx.colorRes(R.color.ah_accent))
            setPadding(ctx.dp(6), ctx.dp(2), 0, ctx.dp(2))
        }
        leftHeader.addView(manualBtn, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        headerRow.addView(leftHeader, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1.25f).apply { marginEnd = ctx.dp(10) })
        headerRow.addView(TextView(ctx).apply {
            text = "推理强度"
            textSize = 13.5f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(ctx.colorRes(R.color.ah_text))
        }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        rootCol.addView(headerRow, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = ctx.dp(6) })

        // 左右两列主体：各自独立 ScrollView，固定合适高度不挤占弹窗按钮
        val listHeightPx = (ctx.resources.displayMetrics.heightPixels * 0.40f).toInt().coerceIn(ctx.dp(230), ctx.dp(370))
        val bodyRow = LinearLayout(ctx).apply { orientation = LinearLayout.HORIZONTAL }
        val modelBox = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }
        val modelScroll = ScrollView(ctx).apply { addView(modelBox) }
        bodyRow.addView(modelScroll, LinearLayout.LayoutParams(0, listHeightPx, 1.25f).apply { marginEnd = ctx.dp(10) })

        val effortBox = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }
        val effortScroll = ScrollView(ctx).apply { addView(effortBox) }
        bodyRow.addView(effortScroll, LinearLayout.LayoutParams(0, listHeightPx, 1f))
        rootCol.addView(bodyRow)

        val statusTv = TextView(ctx).apply {
            textSize = 11f
            setTextColor(ctx.colorRes(R.color.ah_muted))
            text = "正在读取可用模型…"
            setPadding(0, ctx.dp(8), 0, 0)
        }
        rootCol.addView(statusTv)

        lateinit var rebuild: (List<ModelOption>) -> Unit
        val defaultLabelRef = arrayOf("")

        fun modelOptions(all: List<ModelOption>): List<ModelOption> {
            val opts = ArrayList<ModelOption>()
            val defDesc = defaultLabelRef[0].ifEmpty { "跟随智能体默认配置" }
            opts.add(ModelOption("", "默认模型", defDesc, "", defaultEffortOptions(), isDefault = true))
            if (selectedModel.isNotEmpty() && all.none { it.id == selectedModel }) {
                opts.add(ModelOption(selectedModel, ModelBrandIcon.shortLabel(selectedModel), "自定义模型标识", "medium", defaultEffortOptions()))
            }
            opts.addAll(all)
            return opts
        }

        fun currentEfforts(all: List<ModelOption>): List<EffortOption> {
            return modelOptions(all).firstOrNull { it.id == selectedModel }?.efforts ?: defaultEffortOptions()
        }

        rebuild = { all: List<ModelOption> ->
            val opts = modelOptions(all)
            modelBox.removeAllViews()
            for (opt in opts) {
                val selected = opt.id == selectedModel
                val row = LinearLayout(ctx).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = Gravity.CENTER_VERTICAL
                    setPadding(ctx.dp(6), ctx.dp(7), ctx.dp(6), ctx.dp(7))
                    background = roundBg(
                        if (selected) ctx.withAlpha(ctx.colorRes(R.color.ah_accent), 22) else ctx.colorRes(R.color.ah_surface),
                        ctx.dp(9).toFloat(),
                        if (selected) ctx.colorRes(R.color.ah_accent) else ctx.colorRes(R.color.ah_line),
                        ctx.dp(1),
                    )
                    setOnClickListener {
                        selectedModel = opt.id
                        val available = opt.efforts.map { it.value }
                        if (selectedEffort.isNotEmpty() && selectedEffort !in available) selectedEffort = opt.defaultEffort
                        rebuild(all)
                    }
                }
                val iconView = ImageView(ctx).apply {
                    setImageResource(ModelBrandIcon.resFor(opt.id, agentType))
                }
                row.addView(iconView, LinearLayout.LayoutParams(ctx.dp(24), ctx.dp(24)).apply { marginEnd = ctx.dp(6) })

                val textCol = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }
                textCol.addView(TextView(ctx).apply {
                    text = opt.name
                    textSize = 12f
                    maxLines = 1
                    ellipsize = TextUtils.TruncateAt.END
                    if (selected) setTypeface(typeface, Typeface.BOLD)
                    setTextColor(if (selected) ctx.colorRes(R.color.ah_accent) else ctx.colorRes(R.color.ah_text))
                })
                val isVerified = opt.id in verifiedIds || opt.name in verifiedIds || ModelBrandIcon.shortLabel(opt.id) in verifiedIds
                val subText = when {
                    opt.id.isEmpty() -> opt.description
                    opt.isDefault -> "推荐默认模型"
                    isVerified -> "本机实测可用"
                    isRuyi -> opt.description
                    else -> ""
                }
                if (subText.isNotEmpty()) {
                    textCol.addView(TextView(ctx).apply {
                        text = subText
                        textSize = 10f
                        maxLines = 1
                        ellipsize = TextUtils.TruncateAt.END
                        setTextColor(ctx.colorRes(if (isVerified && opt.id.isNotEmpty()) R.color.ah_accent else R.color.ah_muted))
                    })
                }
                row.addView(textCol, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
                if (selected) {
                    row.addView(TextView(ctx).apply {
                        text = "✓"
                        textSize = 13f
                        setTypeface(typeface, Typeface.BOLD)
                        setTextColor(ctx.colorRes(R.color.ah_accent))
                    }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginStart = ctx.dp(3) })
                }
                modelBox.addView(row, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = ctx.dp(5) })
            }

            effortBox.removeAllViews()
            val effs = currentEfforts(all)
            if (selectedEffort.isNotEmpty() && effs.none { it.value == selectedEffort }) {
                effortBox.addView(TextView(ctx).apply {
                    text = "当前模型未声明「${effortDisplayLabel(selectedEffort)}」，保存后按兼容情况执行"
                    textSize = 10.5f
                    setTextColor(ctx.colorRes(R.color.ah_muted))
                }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = ctx.dp(6) })
            }
            for (e in effs) {
                val isSel = e.value == selectedEffort
                val tv = TextView(ctx).apply {
                    text = e.label
                    textSize = 12.5f
                    gravity = Gravity.CENTER
                    if (isSel) setTypeface(typeface, Typeface.BOLD)
                    setTextColor(if (isSel) Color.WHITE else ctx.colorRes(R.color.ah_text))
                    background = roundBg(
                        if (isSel) ctx.colorRes(R.color.ah_accent) else ctx.colorRes(R.color.ah_surface_2),
                        ctx.dp(18).toFloat(),
                    )
                    setOnClickListener {
                        selectedEffort = e.value
                        rebuild(all)
                    }
                }
                effortBox.addView(tv, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ctx.dp(36)).apply { bottomMargin = ctx.dp(7) })
            }
        }

        manualBtn.setOnClickListener {
            val input = EditText(ctx).apply {
                setText(selectedModel)
                hint = if (isRuyi) "例如 aiServer/deepseek-v4-pro" else "例如 gpt-5.2-codex / deepseek-v4-pro"
                inputType = InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
                setSingleLine(true)
            }
            AlertDialog.Builder(ctx)
                .setTitle("输入模型标识")
                .setView(input)
                .setPositiveButton("确定") { _, _ ->
                    val m = input.text.toString().trim()
                    selectedModel = m
                    rebuild(cachedCatalog[agentType] ?: emptyList())
                }
                .setNegativeButton("取消", null)
                .show()
        }

        val dialog = AlertDialog.Builder(ctx)
            .setTitle(if (isRuyi) "切换如意模型与推理强度" else "切换模型与推理强度")
            .setView(rootCol)
            .setNegativeButton("取消", null)
            .setPositiveButton("应用", null)
            .create()
        dialog.setOnShowListener {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                if (selectedModel.length > 80) {
                    Toast.makeText(ctx, "模型标识过长（上限 80 字符）", Toast.LENGTH_SHORT).show()
                    return@setOnClickListener
                }
                val applyBtn = dialog.getButton(AlertDialog.BUTTON_POSITIVE)
                applyBtn.isEnabled = false
                val params = JSONObject().put("id", sessionId).put("model", selectedModel).put("effort", selectedEffort)
                HubClient.get(ctx).rpc("mwAgentSessionSetModel", params, timeoutMs = 15_000) { res ->
                    applyBtn.isEnabled = true
                    val data = res.getOrNull()
                    if (data != null) {
                        dialog.dismiss()
                        Toast.makeText(ctx, "已切换模型，下条消息生效", Toast.LENGTH_SHORT).show()
                        onSaved(selectedModel, selectedEffort)
                    } else {
                        Toast.makeText(ctx, res.exceptionOrNull()?.message ?: "保存失败", Toast.LENGTH_SHORT).show()
                    }
                }
            }
        }
        dialog.show()

        rebuild(cachedCatalog[agentType] ?: emptyList())
        HubClient.get(ctx).rpc("mwAgentSessionModels", JSONObject().put("refresh", false).put("agentType", agentType), timeoutMs = 30_000) { res ->
            if (dialog.isShowing) {
                val data = res.getOrNull()
                if (data != null) {
                    val models = parseModels(data)
                    defaultLabelRef[0] = data.optString("defaultModelLabel", "").ifEmpty { "" }
                    if (models.isNotEmpty()) {
                        cachedCatalog = cachedCatalog + (agentType to models)
                        statusTv.text = if (data.optBoolean("stale", false)) "目录离线，使用缓存兜底 · 共 ${models.size} 个模型" else "共 ${models.size} 个可用模型 · 左侧选模型，右侧选强度"
                        rebuild(models)
                    } else {
                        statusTv.text = "未获取到目录，可点左上「手动输入」填写模型标识"
                    }
                } else {
                    statusTv.text = res.exceptionOrNull()?.message ?: "获取模型目录失败，可点「手动输入」"
                }
            }
        }
    }

    private fun effortDisplayLabel(v: String): String = mapOf(
        "none" to "无", "minimal" to "最低", "low" to "低", "medium" to "中",
        "high" to "高", "xhigh" to "极高", "max" to "最高",
    )[v] ?: v
}
