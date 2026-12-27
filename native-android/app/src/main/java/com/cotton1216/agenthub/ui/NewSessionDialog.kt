package com.cotton1216.agenthub.ui

import android.app.Activity
import android.app.AlertDialog
import android.text.InputType
import android.view.Gravity
import android.view.ViewGroup
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import com.cotton1216.agenthub.R
import com.cotton1216.agenthub.net.HubClient
import org.json.JSONObject

/** 手机端新建智能体直聊会话弹窗：支持 Codex、豆包、如意；WorkBuddy 仅同步只读，明确提示不可新建直聊。 */
object NewSessionDialog {
    private val TYPE_OPTIONS = listOf(
        Triple("codex", "Codex", "支持新建"),
        Triple("doubao", "豆包", "支持新建"),
        Triple("ruyi", "如意", "支持新建"),
    )

    fun show(activity: Activity, onCreated: (sessionId: String, title: String, agentType: String) -> Unit) {
        val ctx = activity
        var selectedType = "codex"

        val container = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(ctx.dp(18), ctx.dp(6), ctx.dp(18), ctx.dp(4))
        }

        container.addView(TextView(ctx).apply {
            text = "选择智能体类型"
            textSize = 13f
            setTextColor(ctx.colorRes(R.color.ah_muted))
        })

        val typeRow = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, ctx.dp(8), 0, ctx.dp(12))
        }
        val typeViews = LinkedHashMap<String, TextView>()
        for ((key, label, _) in TYPE_OPTIONS) {
            val tv = TextView(ctx).apply {
                text = label
                textSize = 13.5f
                gravity = Gravity.CENTER
                setPadding(ctx.dp(6), ctx.dp(9), ctx.dp(6), ctx.dp(9))
                tag = key
                setOnClickListener {
                    selectedType = key
                    typeViews.values.forEach { v ->
                        val isSel = v.tag == selectedType
                        v.setTextColor(if (isSel) android.graphics.Color.WHITE else ctx.colorRes(R.color.ah_accent))
                        v.background = roundBg(
                            if (isSel) ctx.colorRes(R.color.ah_accent) else ctx.colorRes(R.color.ah_surface_2),
                            ctx.dp(10).toFloat(),
                        )
                    }
                }
            }
            typeViews[key] = tv
            typeRow.addView(tv, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                marginEnd = ctx.dp(8)
            })
        }
        container.addView(typeRow)
        // 初始高亮 Codex
        typeViews.values.forEach { v ->
            val isSel = v.tag == selectedType
            v.setTextColor(if (isSel) android.graphics.Color.WHITE else ctx.colorRes(R.color.ah_accent))
            v.background = roundBg(
                if (isSel) ctx.colorRes(R.color.ah_accent) else ctx.colorRes(R.color.ah_surface_2),
                ctx.dp(10).toFloat(),
            )
        }

        val titleInput = EditText(ctx).apply {
            hint = "会话名称（可选，留空则用智能体默认名）"
            textSize = 13.5f
            inputType = InputType.TYPE_CLASS_TEXT
            setSingleLine(true)
            setPadding(ctx.dp(12), ctx.dp(8), ctx.dp(12), ctx.dp(8))
            setTextColor(ctx.colorRes(R.color.ah_text))
            setHintTextColor(ctx.colorRes(R.color.ah_muted))
            background = roundBg(ctx.colorRes(R.color.ah_surface_2), ctx.dp(10).toFloat(), ctx.colorRes(R.color.ah_line), ctx.dp(1))
        }
        container.addView(titleInput, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            bottomMargin = ctx.dp(10)
        })

        val workdirInput = EditText(ctx).apply {
            hint = "工作目录（可选，默认用电脑桌面当前项目目录）"
            textSize = 13f
            inputType = InputType.TYPE_CLASS_TEXT
            setSingleLine(true)
            setPadding(ctx.dp(12), ctx.dp(8), ctx.dp(12), ctx.dp(8))
            setTextColor(ctx.colorRes(R.color.ah_text))
            setHintTextColor(ctx.colorRes(R.color.ah_muted))
            background = roundBg(ctx.colorRes(R.color.ah_surface_2), ctx.dp(10).toFloat(), ctx.colorRes(R.color.ah_line), ctx.dp(1))
        }
        container.addView(workdirInput, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            bottomMargin = ctx.dp(8)
        })

        container.addView(TextView(ctx).apply {
            text = "提示：WorkBuddy 仅支持同步查看历史，暂不支持新建直聊会话。创建后直接进入会话，发送第一条消息时自动建立上游会话。"
            textSize = 11.5f
            setTextColor(ctx.colorRes(R.color.ah_muted))
            setPadding(0, 0, 0, ctx.dp(4))
        })

        var busy = false
        val dialog = AlertDialog.Builder(ctx)
            .setTitle("新建智能体会话")
            .setView(container)
            .setNegativeButton("取消", null)
            .setPositiveButton("创建并进入", null)
            .create()

        dialog.setOnShowListener {
            val createBtn = dialog.getButton(AlertDialog.BUTTON_POSITIVE)
            createBtn.setOnClickListener {
                if (busy) return@setOnClickListener
                val hub = HubClient.get(ctx)
                if (!hub.isOnline) {
                    Toast.makeText(ctx, "电脑桌面未在线，请连接后重试", Toast.LENGTH_SHORT).show()
                    return@setOnClickListener
                }
                busy = true
                createBtn.isEnabled = false
                createBtn.text = "创建中…"
                val params = JSONObject()
                    .put("agentType", selectedType)
                    .put("title", titleInput.text.toString().trim())
                    .put("workdir", workdirInput.text.toString().trim())
                hub.rpc("mwAgentSessionCreate", params, timeoutMs = 25_000L) { res ->
                    activity.runOnUiThread {
                        if (activity.isFinishing || activity.isDestroyed) return@runOnUiThread
                        val data = res.getOrNull()
                        val sessionObj = data?.optJSONObject("session") ?: data
                        val sid = sessionObj?.optString("id", "")?.trim().orEmpty()
                        if (sid.isEmpty()) {
                            busy = false
                            createBtn.isEnabled = true
                            createBtn.text = "创建并进入"
                            val errMsg = res.exceptionOrNull()?.message ?: "创建失败，请稍后重试"
                            Toast.makeText(ctx, errMsg.take(120), Toast.LENGTH_LONG).show()
                            return@runOnUiThread
                        }
                        val title = sessionObj?.optString("title", "")?.ifBlank { "新会话" } ?: "新会话"
                        val agentType = sessionObj?.optString("agent_type", selectedType)?.ifBlank { selectedType } ?: selectedType
                        dialog.dismiss()
                        Toast.makeText(ctx, "会话已创建，发送第一条消息开始对话", Toast.LENGTH_SHORT).show()
                        onCreated(sid, title, agentType)
                    }
                }
            }
        }
        dialog.show()
    }
}
