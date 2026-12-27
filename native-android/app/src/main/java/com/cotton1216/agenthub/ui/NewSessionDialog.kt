package com.cotton1216.agenthub.ui

import android.app.AlertDialog
import android.content.Context
import android.text.Editable
import android.text.TextWatcher
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import com.cotton1216.agenthub.net.HubClient
import com.cotton1216.agenthub.R
import org.json.JSONObject

/** 原生「新建会话」弹窗：选择智能体类型、输入标题，支持浏览电脑目录与常用目录快填（首发消息后自动建立上游会话）。 */
object NewSessionDialog {
    private data class TypeOption(val type: String, val label: String)

    private val OPTIONS = listOf(
        TypeOption("codex", "Codex"),
        TypeOption("doubao", "豆包"),
        TypeOption("ruyi", "如意"),
    )

    fun show(activity: android.app.Activity, agentTypes: List<String> = listOf("codex", "doubao", "ruyi"), onCreated: (sessionId: String, title: String, agentType: String) -> Unit) {
        val supported = OPTIONS.filter { agentTypes.isEmpty() || agentTypes.contains(it.type) }
        if (supported.isEmpty()) {
            Toast.makeText(activity, "当前暂无可新建会话的智能体类型", Toast.LENGTH_SHORT).show()
            return
        }
        var selectedType = supported.first().type
        var settingWorkdir = false
        var workdirEditedByUser = false
        val ctx: Context = activity
        val hub = HubClient.get(ctx)
        val dp = { v: Int -> ctx.dp(v) }

        val container = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(8), dp(16), dp(4))
        }

        val typeRow = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
        }
        val typeButtons = mutableMapOf<String, TextView>()
        fun refreshTypeButtons() {
            for ((t, tv) in typeButtons) {
                val active = t == selectedType
                tv.setBackgroundColor(if (active) ctx.colorRes(R.color.ah_accent) else ctx.colorRes(R.color.ah_surface_2))
                tv.setTextColor(if (active) android.graphics.Color.WHITE else ctx.colorRes(R.color.ah_text))
            }
        }
        supported.forEachIndexed { idx, opt ->
            val tv = TextView(ctx).apply {
                text = opt.label
                textSize = 14f
                gravity = Gravity.CENTER
                setPadding(dp(8), dp(9), dp(8), dp(9))
                setOnClickListener {
                    selectedType = opt.type
                    refreshTypeButtons()
                }
            }
            typeButtons[opt.type] = tv
            typeRow.addView(tv, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                if (idx < supported.size - 1) marginEnd = dp(8)
            })
        }
        refreshTypeButtons()
        container.addView(label(ctx, "智能体类型"))
        container.addView(typeRow)

        container.addView(label(ctx, "会话标题（选填，留空则由首条消息生成）"))
        val titleInput = EditText(ctx).apply {
            hint = "例如：本周工作安排"
            textSize = 14f
            setTextColor(ctx.colorRes(R.color.ah_text))
            setHintTextColor(ctx.colorRes(R.color.ah_muted))
            background = roundBg(ctx.colorRes(R.color.ah_surface_2), dp(8).toFloat(), ctx.colorRes(R.color.ah_line), dp(1))
            setPadding(dp(10), dp(8), dp(10), dp(8))
            maxLines = 1
        }
        container.addView(titleInput, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))

        // 工作目录：标题行 + 浏览按钮 + 输入框 + 常用目录胶囊
        val dirLabelRow = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, dp(12), 0, dp(4))
        }
        dirLabelRow.addView(label(ctx, "工作目录（电脑上的目录）", withTopMargin = false), LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        val browseBtn = TextView(ctx).apply {
            text = "浏览电脑目录 ›"
            textSize = 13f
            setTypeface(typeface, android.graphics.Typeface.BOLD)
            setTextColor(ctx.colorRes(R.color.ah_accent))
            setPadding(dp(8), dp(4), 0, dp(4))
        }
        dirLabelRow.addView(browseBtn)
        container.addView(dirLabelRow)

        val workdirInput = EditText(ctx).apply {
            hint = "默认目录获取中…"
            textSize = 13.5f
            setTextColor(ctx.colorRes(R.color.ah_text))
            setHintTextColor(ctx.colorRes(R.color.ah_muted))
            background = roundBg(ctx.colorRes(R.color.ah_surface_2), dp(8).toFloat(), ctx.colorRes(R.color.ah_line), dp(1))
            setPadding(dp(10), dp(8), dp(10), dp(8))
            maxLines = 2
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
                override fun afterTextChanged(s: Editable?) {
                    if (!settingWorkdir) workdirEditedByUser = true
                }
            })
        }
        fun setWorkdirText(path: String) {
            settingWorkdir = true
            workdirInput.setText(path)
            workdirInput.setSelection(path.length)
            settingWorkdir = false
        }
        container.addView(workdirInput, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))

        val recentHint = label(ctx, "最近使用的目录（点击填入）", withTopMargin = true).apply {
            textSize = 12f
            setTextColor(ctx.colorRes(R.color.ah_muted))
            visibility = View.GONE
        }
        container.addView(recentHint)
        val recentRow = LinearLayout(ctx).apply { orientation = LinearLayout.HORIZONTAL }
        val recentScroll = HorizontalScrollView(ctx).apply {
            isHorizontalScrollBarEnabled = false
            visibility = View.GONE
            addView(recentRow)
        }
        container.addView(recentScroll)

        val dialog = AlertDialog.Builder(activity)
            .setTitle("新建智能体会话")
            .setView(container)
            .setPositiveButton("创建", null)
            .setNegativeButton("取消", null)
            .create()

        // 目录浏览弹窗（共用单实例弹窗，逐级进入或回上级）
        browseBtn.setOnClickListener {
            showDirBrowser(activity, hub, workdirInput.text?.toString()?.trim()) { chosen ->
                setWorkdirText(chosen)
            }
        }

        dialog.setOnShowListener {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE)?.setOnClickListener {
                val title = titleInput.text?.toString()?.trim() ?: ""
                val workdir = workdirInput.text?.toString()?.trim() ?: ""
                val params = JSONObject().put("agentType", selectedType).put("title", title)
                if (workdir.isNotEmpty()) params.put("workdir", workdir)
                dialog.getButton(AlertDialog.BUTTON_POSITIVE).isEnabled = false
                hub.rpc("mwAgentSessionCreate", params, timeoutMs = 20_000) { res ->
                    if (activity.isFinishing || activity.isDestroyed) return@rpc
                    dialog.getButton(AlertDialog.BUTTON_POSITIVE).isEnabled = true
                    val obj = res.getOrNull()
                    val session = obj?.optJSONObject("session") ?: obj?.optJSONObject("data")?.optJSONObject("session")
                    val sid = session?.optString("id")?.takeIf { it.isNotBlank() } ?: obj?.optString("sessionId")?.takeIf { it.isNotBlank() }
                    if (sid != null) {
                        dialog.dismiss()
                        val finalTitle = session?.optString("title")?.takeIf { it.isNotBlank() } ?: title.ifBlank { "新会话" }
                        onCreated(sid, finalTitle, session?.optString("agentType")?.ifBlank { selectedType } ?: selectedType)
                    } else {
                        Toast.makeText(activity, "创建失败：${res.exceptionOrNull()?.message ?: "未知错误"}", Toast.LENGTH_LONG).show()
                    }
                }
            }
        }
        dialog.show()

        // 预取默认电脑目录与最近目录
        hub.rpc("mwAgentBrowseWorkdir", JSONObject(), timeoutMs = 12_000) { res ->
            if (activity.isFinishing || activity.isDestroyed || !dialog.isShowing) return@rpc
            val data = res.getOrNull() ?: return@rpc
            val def = data.optString("defaultDir").trim()
            if (def.isNotEmpty() && !workdirEditedByUser && workdirInput.text.isNullOrBlank()) {
                setWorkdirText(def)
            }
            val recents = data.optJSONArray("recents") ?: return@rpc
            if (recents.length() == 0) return@rpc
            recentRow.removeAllViews()
            for (i in 0 until recents.length()) {
                val full = recents.optString(i).trim()
                if (full.isEmpty()) continue
                val shortName = full.trimEnd('/').substringAfterLast('/').ifBlank { full }
                val chip = TextView(ctx).apply {
                    text = "📁 $shortName"
                    textSize = 12f
                    setTextColor(ctx.colorRes(R.color.ah_text))
                    background = roundBg(ctx.colorRes(R.color.ah_surface_2), dp(14).toFloat(), ctx.colorRes(R.color.ah_line), dp(1))
                    setPadding(dp(10), dp(6), dp(10), dp(6))
                    setOnClickListener { setWorkdirText(full) }
                }
                recentRow.addView(chip, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginEnd = dp(6) })
            }
            recentHint.visibility = View.VISIBLE
            recentScroll.visibility = View.VISIBLE
        }
    }

    private fun showDirBrowser(
        activity: android.app.Activity,
        hub: HubClient,
        initialPath: String?,
        onPick: (String) -> Unit,
    ) {
        val ctx = activity
        val dp = { v: Int -> ctx.dp(v) }
        val rootCol = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(8), dp(16), 0)
        }
        val pathTv = TextView(ctx).apply {
            textSize = 12.5f
            setTextColor(ctx.colorRes(R.color.ah_text))
            setTypeface(android.graphics.Typeface.MONOSPACE)
            maxLines = 3
        }
        rootCol.addView(pathTv)
        val upBtn = TextView(ctx).apply {
            text = "↑ 返回上级目录"
            textSize = 13f
            setTextColor(ctx.colorRes(R.color.ah_accent))
            setPadding(0, dp(8), 0, dp(8))
        }
        val topActionRow = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        topActionRow.addView(upBtn, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        val newDirBtn = TextView(ctx).apply {
            text = "＋ 新建文件夹"
            textSize = 13f
            setTypeface(typeface, android.graphics.Typeface.BOLD)
            setTextColor(ctx.colorRes(R.color.ah_accent))
            setPadding(dp(10), dp(8), dp(2), dp(8))
        }
        topActionRow.addView(newDirBtn)
        rootCol.addView(topActionRow)
        val listCol = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }
        val scroll = ScrollView(ctx).apply { addView(listCol) }
        rootCol.addView(scroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(290)))

        val dlg = AlertDialog.Builder(activity)
            .setTitle("选择电脑上的工作目录")
            .setView(rootCol)
            .setPositiveButton("使用当前目录", null)
            .setNegativeButton("取消", null)
            .create()

        var currentPath = ""
        var parentPath: String? = null
        lateinit var loadDir: (String?) -> Unit
        loadDir = { target ->
            val p = JSONObject()
            if (!target.isNullOrBlank()) p.put("path", target)
            hub.rpc("mwAgentBrowseWorkdir", p, timeoutMs = 12_000) { res ->
                if (activity.isFinishing || activity.isDestroyed || !dlg.isShowing) return@rpc
                val data = res.getOrNull()
                if (data == null) {
                    Toast.makeText(activity, "读取目录失败：${res.exceptionOrNull()?.message ?: "未知错误"}", Toast.LENGTH_SHORT).show()
                    return@rpc
                }
                currentPath = data.optString("current")
                parentPath = data.optString("parent").takeIf { it.isNotBlank() && it != "null" }
                pathTv.text = currentPath
                upBtn.visibility = if (parentPath != null) View.VISIBLE else View.GONE
                listCol.removeAllViews()
                val dirs = data.optJSONArray("dirs")
                val count = dirs?.length() ?: 0
                if (count == 0) {
                    listCol.addView(TextView(ctx).apply {
                        text = "（此文件夹下没有子文件夹，可直接「使用当前目录」）"
                        textSize = 13f
                        setTextColor(ctx.colorRes(R.color.ah_muted))
                        setPadding(dp(4), dp(16), dp(4), dp(16))
                    })
                } else {
                    for (i in 0 until count) {
                        val item = dirs?.optJSONObject(i) ?: continue
                        val itemPath = item.optString("path")
                        val name = item.optString("name")
                        val isGit = item.optBoolean("isGit")
                        val row = LinearLayout(ctx).apply {
                            orientation = LinearLayout.HORIZONTAL
                            gravity = Gravity.CENTER_VERTICAL
                            setPadding(dp(10), dp(11), dp(10), dp(11))
                            background = roundBg(ctx.colorRes(R.color.ah_surface_2), dp(8).toFloat())
                            isClickable = true
                            isFocusable = true
                            setOnClickListener { loadDir(itemPath) }
                        }
                        row.addView(TextView(ctx).apply {
                            text = if (isGit) "📂 " else "📁 "
                            textSize = 15f
                        })
                        row.addView(TextView(ctx).apply {
                            text = name + (if (isGit) "  · Git 仓库" else "")
                            textSize = 13.5f
                            setTextColor(ctx.colorRes(R.color.ah_text))
                        }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
                        row.addView(TextView(ctx).apply {
                            text = "›"
                            textSize = 17f
                            setTextColor(ctx.colorRes(R.color.ah_muted))
                        })
                        listCol.addView(row, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = dp(6) })
                    }
                }
            }
        }
        upBtn.setOnClickListener { parentPath?.let { p -> loadDir(p) } }

        newDirBtn.setOnClickListener {
            val input = EditText(ctx).apply {
                hint = "文件夹名称，如 my-project"
                textSize = 15f
                setPadding(dp(8), dp(10), dp(8), dp(10))
                maxLines = 1
            }
            val wrap = LinearLayout(ctx).apply {
                setPadding(dp(20), dp(6), dp(20), 0)
                addView(input, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
            }
            val createDlg = AlertDialog.Builder(activity)
                .setTitle("在「${currentPath.trimEnd('/').substringAfterLast('/')}」下新建文件夹")
                .setView(wrap)
                .setPositiveButton("创建", null)
                .setNegativeButton("取消", null)
                .create()
            createDlg.setOnShowListener {
                input.requestFocus()
                createDlg.getButton(AlertDialog.BUTTON_POSITIVE)?.setOnClickListener {
                    val name = input.text.toString().trim()
                    if (name.isEmpty()) {
                        Toast.makeText(activity, "请输入文件夹名称", Toast.LENGTH_SHORT).show()
                        return@setOnClickListener
                    }
                    createDlg.getButton(AlertDialog.BUTTON_POSITIVE).isEnabled = false
                    hub.rpc("mwAgentCreateWorkdir", JSONObject().put("parent", currentPath).put("name", name), timeoutMs = 12_000) { res ->
                        if (activity.isFinishing || activity.isDestroyed || !createDlg.isShowing) return@rpc
                        createDlg.getButton(AlertDialog.BUTTON_POSITIVE).isEnabled = true
                        val data = res.getOrNull()
                        if (data != null && data.optString("path").isNotBlank()) {
                            createDlg.dismiss()
                            val createdPath = data.optString("path")
                            Toast.makeText(activity, if (data.optBoolean("existed")) "已选中同名文件夹" else "已新建文件夹", Toast.LENGTH_SHORT).show()
                            loadDir(createdPath)
                        } else {
                            Toast.makeText(activity, res.exceptionOrNull()?.message ?: "新建文件夹失败", Toast.LENGTH_LONG).show()
                        }
                    }
                }
            }
            createDlg.show()
        }
        dlg.setOnShowListener {
            dlg.getButton(AlertDialog.BUTTON_POSITIVE)?.setOnClickListener {
                if (currentPath.isNotBlank()) {
                    onPick(currentPath)
                    dlg.dismiss()
                }
            }
        }
        dlg.show()
        loadDir(initialPath?.takeIf { it.isNotBlank() })
    }

    private fun label(ctx: Context, text: String, withTopMargin: Boolean = true): TextView =
        TextView(ctx).apply {
            this.text = text
            textSize = 13f
            setTextColor(ctx.colorRes(R.color.ah_muted))
            if (withTopMargin) setPadding(0, ctx.dp(12), 0, ctx.dp(4))
        }
}
