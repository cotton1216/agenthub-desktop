package com.cotton1216.agenthub

import android.app.AlertDialog
import android.graphics.Color
import android.graphics.Typeface
import android.os.Bundle
import android.view.Gravity
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.fragment.app.Fragment
import com.cotton1216.agenthub.net.HubClient
import com.cotton1216.agenthub.ui.*
import org.json.JSONObject

class ProfileFragment : Fragment() {
    override fun onCreateView(inflater: LayoutInflater, container: ViewGroup?, savedInstanceState: Bundle?): View {
        val ctx = requireContext()
        val hub = HubClient.get(ctx)
        val root = ScrollView(ctx)
        val col = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(14), dp(14), dp(14), dp(28))
        }

        val infoCard = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(14), dp(16), dp(14))
            background = roundBg(colorRes(R.color.ah_surface), dp(12).toFloat(), colorRes(R.color.ah_line), dp(1))
        }
        infoCard.addView(TextView(ctx).apply {
            text = "AgentHub 原生客户端"
            textSize = 19f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(colorRes(R.color.ah_text))
        })
        infoCard.addView(TextView(ctx).apply {
            text = "当前版本：v${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})"
            textSize = 13f
            setTextColor(colorRes(R.color.ah_muted))
        }, vmatchWrap(top = dp(6)))
        infoCard.addView(TextView(ctx).apply {
            text = "连接状态：${if (hub.isOnline) "在线" else hub.getState().first.name}\n连接地址：${hub.savedWsUrl}\n宿主设备：${hub.deviceName}"
            textSize = 13f
            setTextColor(colorRes(R.color.ah_muted))
        }, vmatchWrap(top = dp(6)))
        col.addView(infoCard, vmatchWrap(bottom = dp(14)))

        fun actionItem(title: String, subtitle: String, danger: Boolean = false, onClick: () -> Unit) {
            val row = LinearLayout(ctx).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(dp(16), dp(12), dp(16), dp(12))
                background = roundBg(colorRes(R.color.ah_surface), dp(12).toFloat(), colorRes(R.color.ah_line), dp(1))
                setOnClickListener { onClick() }
            }
            row.addView(TextView(ctx).apply {
                text = title
                textSize = 15f
                setTextColor(if (danger) Color.parseColor("#EF4444") else colorRes(R.color.ah_text))
            })
            row.addView(TextView(ctx).apply {
                text = subtitle
                textSize = 12f
                setTextColor(colorRes(R.color.ah_muted))
            }, vmatchWrap(top = dp(2)))
            col.addView(row, vmatchWrap(bottom = dp(8)))
        }

        actionItem("立即同步会话", "触发桌面端全量增量同步 Codex / 豆包会话") {
            hub.rpc("mwAgentSessionsSync", JSONObject(), timeoutMs = 120_000) { res ->
                activity?.runOnUiThread {
                    Toast.makeText(ctx, if (res.isSuccess) "同步完成" else (res.exceptionOrNull()?.message ?: "同步失败"), Toast.LENGTH_SHORT).show()
                }
            }
        }
        actionItem("定时任务", "开启/关闭 Codex 原生定时任务；自建 Hub 定时任务定时向 Codex / 豆包 / 如意会话发送指令") {
            startActivity(android.content.Intent(ctx, AutomationsActivity::class.java))
        }
        actionItem("模型探测与可用性校验", "内置模型探测工具：拉取模型列表、并发实测推理首包、结果本地缓存；可用模型可直接填入会话") {
            startActivity(android.content.Intent(ctx, ModelProbeActivity::class.java))
        }
        actionItem("检查更新", "检查新版本并支持 App 内下载安装") {
            (activity as? MainActivity)?.manualCheckUpdate()
        }
        actionItem("重新连接", "断开当前连接并立即重连桌面网关/中继") {
            hub.disconnect()
            hub.connectSaved()
            Toast.makeText(ctx, "正在重新连接…", Toast.LENGTH_SHORT).show()
        }
        actionItem("解除配对", "清除本机配对凭据并返回扫码/链接配对页", danger = true) {
            AlertDialog.Builder(ctx).setTitle("解除配对？").setMessage("解除后需重新扫码或粘贴配对链接才能查看会话。")
                .setPositiveButton("解除") { _, _ ->
                    hub.clearSession()
                    (activity as? MainActivity)?.recreate()
                }
                .setNegativeButton("取消", null).show()
        }

        root.addView(col)
        return root
    }
}
