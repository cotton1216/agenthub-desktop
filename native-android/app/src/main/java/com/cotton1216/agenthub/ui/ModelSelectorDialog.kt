package com.cotton1216.agenthub.ui

import android.app.Activity
import android.app.AlertDialog
import android.graphics.Typeface
import android.text.InputType
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import com.cotton1216.agenthub.R
import com.cotton1216.agenthub.net.HubClient
import com.cotton1216.agenthub.probe.ProbeDatabase
import org.json.JSONArray
import org.json.JSONObject

/** 会话级模型与推理强度选择弹窗（Codex 会话）：实时拉取 model/list + 本机实测可用模型，确认后保存到桌面 mw_setting。 */
object ModelSelectorDialog {
    private data class EffortOption(val value: String, val label: String)
    private data class ModelOption(
        val id: String,
        val name: String,
        val description: String,
        val defaultEffort: String,
        val efforts: List<EffortOption>,
    )

    @Volatile
    private var cachedCatalog: List<ModelOption>? = null

    private fun defaultEffortOptions(includeDefaultLabel: Boolean = true): List<EffortOption> {
        val base = listOf(
            EffortOption("low", "低"), EffortOption("medium", "中"),
            EffortOption("high", "高"), EffortOption("xhigh", "极高"), EffortOption("max", "最高"),
        )
        return if (includeDefaultLabel) listOf(EffortOption("", "默认")) + base else base
    }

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
            list.add(ModelOption(id, o.optString("name", id).ifEmpty { id }, o.optString("description", ""), defaultEffort, effs.map { EffortOption(it, labelMap[it] ?: it) }))
        }
        return list
    }

    fun show(activity: Activity, sessionId: String, currentModel: String, currentEffort: String, onSaved: (String, String) -> Unit) {
        val ctx = activity
        var selectedModel = currentModel
        var selectedEffort = currentEffort

        val container = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(ctx.dp(18), ctx.dp(4), ctx.dp(18), ctx.dp(10))
        }
        val scrollView = ScrollView(ctx).apply { addView(container) }
        val statusTv = TextView(ctx).apply {
            textSize = 12f
            setTextColor(ctx.colorRes(R.color.ah_muted))
            text = "正在读取可用模型…"
        }
        container.addView(statusTv, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = ctx.dp(8) })

        val modelBox = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }
        val effortBox = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }

        val modelHeaderRow = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = android.view.Gravity.CENTER_VERTICAL
            addView(TextView(ctx).apply {
                text = "模型"
                textSize = 13f
                setTypeface(typeface, Typeface.BOLD)
                setTextColor(ctx.colorRes(R.color.ah_text))
            }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        }
        val manualBtn = TextView(ctx).apply {
            text = "手动输入"
            textSize = 12f
            setTextColor(ctx.colorRes(R.color.ah_accent))
            setPadding(ctx.dp(8), ctx.dp(4), 0, ctx.dp(4))
        }
        modelHeaderRow.addView(manualBtn)
        container.addView(modelHeaderRow)
        container.addView(modelBox, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = ctx.dp(12) })

        container.addView(TextView(ctx).apply {
            text = "推理强度（Effort）"
            textSize = 13f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(ctx.colorRes(R.color.ah_text))
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = ctx.dp(6) })
        container.addView(effortBox, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = ctx.dp(10) })

        lateinit var rebuild: (List<ModelOption>) -> Unit
        val verifiedHint = ProbeDatabase(ctx).availableModelIds().take(12)
        if (verifiedHint.isNotEmpty()) {
            container.addView(TextView(ctx).apply {
                text = "已在本机模型探测中实测可用的模型，也可点「手动输入」直接填入："
                textSize = 11f
                setTextColor(ctx.colorRes(R.color.ah_muted))
            })
            val chipsWrap = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }
            for (chunk in verifiedHint.chunked(2)) {
                val r = LinearLayout(ctx).apply { orientation = LinearLayout.HORIZONTAL }
                for (m in chunk) {
                    r.addView(TextView(ctx).apply {
                        text = m
                        textSize = 11.5f
                        maxLines = 1
                        ellipsize = android.text.TextUtils.TruncateAt.END
                        setTextColor(ctx.colorRes(R.color.ah_accent))
                        background = roundBg(ctx.colorRes(R.color.ah_surface_2), ctx.dp(12).toFloat())
                        setPadding(ctx.dp(8), ctx.dp(4), ctx.dp(8), ctx.dp(4))
                        setOnClickListener {
                            selectedModel = m
                            if (selectedEffort.isEmpty()) selectedEffort = "medium"
                            rebuild(cachedCatalog ?: emptyList())
                        }
                    }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { rightMargin = ctx.dp(6); topMargin = ctx.dp(6) })
                }
                chipsWrap.addView(r)
            }
            container.addView(chipsWrap, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = ctx.dp(8) })
        }

        fun modelOptions(all: List<ModelOption>): List<ModelOption> {
            val opts = ArrayList<ModelOption>()
            opts.add(ModelOption("", "默认模型（跟随 Codex 配置）", "使用账号默认模型与默认推理强度", "", defaultEffortOptions(true)))
            if (selectedModel.isNotEmpty() && all.none { it.id == selectedModel }) {
                opts.add(ModelOption(selectedModel, selectedModel, "自定义模型标识", "medium", defaultEffortOptions(false)))
            }
            opts.addAll(all)
            return opts
        }

        fun currentEfforts(all: List<ModelOption>): List<EffortOption> {
            return modelOptions(all).firstOrNull { it.id == selectedModel }?.efforts ?: defaultEffortOptions(true)
        }

        rebuild = { all: List<ModelOption> ->
            val opts = modelOptions(all)
            modelBox.removeAllViews()
            for (opt in opts) {
                val selected = opt.id == selectedModel
                val row = LinearLayout(ctx).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = android.view.Gravity.CENTER_VERTICAL
                    setPadding(ctx.dp(10), ctx.dp(8), ctx.dp(10), ctx.dp(8))
                    background = roundBg(if (selected) ctx.withAlpha(ctx.colorRes(R.color.ah_accent), 22) else ctx.colorRes(R.color.ah_surface), ctx.dp(9).toFloat(), if (selected) ctx.colorRes(R.color.ah_accent) else ctx.colorRes(R.color.ah_line), ctx.dp(1))
                    setOnClickListener {
                        selectedModel = opt.id
                        val available = opt.efforts.map { it.value }
                        if (selectedEffort.isNotEmpty() && selectedEffort !in available) selectedEffort = opt.defaultEffort
                        rebuild(all)
                    }
                }
                val textCol = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }
                textCol.addView(TextView(ctx).apply {
                    text = opt.name
                    textSize = 13.5f
                    if (selected) setTypeface(typeface, Typeface.BOLD)
                    setTextColor(if (selected) ctx.colorRes(R.color.ah_accent) else ctx.colorRes(R.color.ah_text))
                })
                if (opt.description.isNotEmpty()) {
                    textCol.addView(TextView(ctx).apply {
                        text = opt.description
                        textSize = 11f
                        maxLines = 1
                        ellipsize = android.text.TextUtils.TruncateAt.END
                        setTextColor(ctx.colorRes(R.color.ah_muted))
                    })
                }
                row.addView(textCol, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
                if (selected) {
                    row.addView(TextView(ctx).apply {
                        text = "✓"
                        textSize = 15f
                        setTypeface(typeface, Typeface.BOLD)
                        setTextColor(ctx.colorRes(R.color.ah_accent))
                    }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginStart = ctx.dp(6) })
                }
                modelBox.addView(row, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = ctx.dp(5) })
            }

            effortBox.removeAllViews()
            val effs = currentEfforts(all)
            if (selectedEffort.isNotEmpty() && effs.none { it.value == selectedEffort }) {
                effortBox.addView(TextView(ctx).apply {
                    text = "当前模型未声明支持强度「$selectedEffort」，保存后按 Codex 兼容情况执行"
                    textSize = 11f
                    setTextColor(ctx.colorRes(R.color.ah_muted))
                }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = ctx.dp(4) })
            }
            for (rowEffs in effs.chunked(4)) {
                val r = LinearLayout(ctx).apply { orientation = LinearLayout.HORIZONTAL }
                for (e in rowEffs) {
                    val isSel = e.value == selectedEffort
                    val tv = TextView(ctx).apply {
                        text = e.label
                        textSize = 12.5f
                        gravity = android.view.Gravity.CENTER
                        if (isSel) setTypeface(typeface, Typeface.BOLD)
                        setTextColor(if (isSel) android.graphics.Color.WHITE else ctx.colorRes(R.color.ah_text))
                        background = roundBg(if (isSel) ctx.colorRes(R.color.ah_accent) else ctx.colorRes(R.color.ah_surface_2), ctx.dp(16).toFloat())
                        setOnClickListener {
                            selectedEffort = e.value
                            rebuild(all)
                        }
                    }
                    r.addView(tv, LinearLayout.LayoutParams(0, ctx.dp(32), 1f).apply { rightMargin = ctx.dp(6); bottomMargin = ctx.dp(6) })
                }
                effortBox.addView(r)
            }
        }

        manualBtn.setOnClickListener {
            val input = EditText(ctx).apply {
                setText(selectedModel)
                hint = "例如 gpt-5.2-codex / deepseek-v4-pro"
                inputType = InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
                setSingleLine(true)
            }
            AlertDialog.Builder(ctx)
                .setTitle("输入模型标识")
                .setView(input)
                .setPositiveButton("确定") { _, _ ->
                    val m = input.text.toString().trim()
                    selectedModel = m
                    rebuild(cachedCatalog ?: emptyList())
                }
                .setNegativeButton("取消", null)
                .show()
        }

        val dialog = AlertDialog.Builder(ctx)
            .setTitle("切换模型与推理强度")
            .setView(scrollView)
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

        rebuild(cachedCatalog ?: emptyList())
        HubClient.get(ctx).rpc("mwAgentSessionModels", JSONObject().put("refresh", false), timeoutMs = 30_000) { res ->
            if (dialog.isShowing) {
                val data = res.getOrNull()
                if (data != null) {
                    val models = parseModels(data)
                    if (models.isNotEmpty()) {
                        cachedCatalog = models
                        statusTv.text = if (data.optBoolean("stale", false)) "使用缓存模型目录（Codex 在线目录暂不可达）" else "共 ${models.size} 个可用模型 · 切换后从下一轮对话生效"
                        rebuild(models)
                    } else {
                        statusTv.text = "未获取到目录，可点「手动输入」填写模型标识"
                    }
                } else {
                    statusTv.text = res.exceptionOrNull()?.message ?: "获取模型目录失败，可点「手动输入」"
                }
            }
        }
    }
}
