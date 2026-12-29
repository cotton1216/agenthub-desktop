package com.cotton1216.agenthub

import android.graphics.Color
import android.graphics.Typeface
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.fragment.app.Fragment
import com.cotton1216.agenthub.model.NoticeItem
import com.cotton1216.agenthub.net.HubClient
import com.cotton1216.agenthub.ui.*
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class NoticesFragment : Fragment(), HubClient.Listener {
    private val handler = Handler(Looper.getMainLooper())
    private val timeFmt = SimpleDateFormat("MM-dd HH:mm", Locale.CHINA)
    private lateinit var listCol: LinearLayout
    private var markAllBtn: TextView? = null
    private val reloadRunnable = Runnable { loadNotices() }
    private val showBack: Boolean get() = arguments?.getBoolean("showBack") == true

    override fun onCreateView(inflater: LayoutInflater, container: ViewGroup?, savedInstanceState: Bundle?): View {
        val ctx = requireContext()
        val root = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }
        val bar = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(14), dp(10), dp(10), dp(6))
        }
        if (showBack) {
            bar.addView(TextView(ctx).apply {
                text = "‹ 返回"
                textSize = 13f
                setTextColor(colorRes(R.color.ah_accent))
                setPadding(0, dp(4), dp(12), dp(4))
                setOnClickListener { activity?.finish() }
            })
        }
        bar.addView(TextView(ctx).apply {
            text = "通知与同步记录"
            textSize = 17f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(colorRes(R.color.ah_text))
        }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))

        markAllBtn = TextView(ctx).apply {
            text = "全部已读"
            textSize = 12.5f
            setTextColor(colorRes(R.color.ah_accent))
            background = roundBg(colorRes(R.color.ah_surface_2), dp(8).toFloat())
            setPadding(dp(10), dp(5), dp(10), dp(5))
            setOnClickListener {
                HubClient.get(requireContext()).rpc("mwNoticeRead", JSONObject().put("all", true)) { res ->
                    if (res.isSuccess) loadNotices() else Toast.makeText(context, res.exceptionOrNull()?.message ?: "操作失败", Toast.LENGTH_SHORT).show()
                }
            }
        }
        bar.addView(markAllBtn)
        root.addView(bar)

        listCol = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL; setPadding(0, 0, 0, dp(24)) }
        val scroll = ScrollView(ctx).apply { addView(listCol) }
        root.addView(scroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        return root
    }

    override fun onResume() {
        super.onResume()
        HubClient.get(requireContext()).addListener(this)
        loadNotices()
    }

    override fun onPause() {
        HubClient.get(requireContext()).removeListener(this)
        handler.removeCallbacks(reloadRunnable)
        super.onPause()
    }

    private fun loadNotices() {
        val hub = HubClient.get(requireContext())
        if (!hub.isOnline) return
        hub.rpc("mwNotices", JSONObject().put("limit", 80)) { res ->
            val data = res.getOrNull() ?: return@rpc
            val arr = data.optJSONArray("rows") ?: return@rpc
            val list = mutableListOf<NoticeItem>()
            for (i in 0 until arr.length()) list.add(NoticeItem.fromJson(arr.optJSONObject(i)))
            val unread = data.optInt("unread", 0)
            markAllBtn?.visibility = if (unread > 0) View.VISIBLE else View.GONE
            val ctx = context ?: return@rpc
            listCol.removeAllViews()
            if (list.isEmpty()) {
                listCol.addView(TextView(ctx).apply {
                    text = "暂无通知"
                    textSize = 14f
                    gravity = Gravity.CENTER
                    setTextColor(colorRes(R.color.ah_muted))
                    setPadding(0, dp(60), 0, 0)
                })
                return@rpc
            }
            for (n in list) {
                val card = LinearLayout(ctx).apply {
                    orientation = LinearLayout.VERTICAL
                    setPadding(dp(12), dp(10), dp(12), dp(10))
                    background = roundBg(colorRes(R.color.ah_surface), dp(12).toFloat(), if (!n.read) colorRes(R.color.ah_accent) else colorRes(R.color.ah_line), dp(1))
                }
                val top = LinearLayout(ctx).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
                top.addView(TextView(ctx).apply {
                    text = (if (!n.read) "● " else "") + n.title
                    textSize = 13.5f
                    setTypeface(typeface, if (!n.read) Typeface.BOLD else Typeface.NORMAL)
                    setTextColor(if (!n.read) colorRes(R.color.ah_accent) else colorRes(R.color.ah_text))
                }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
                top.addView(TextView(ctx).apply {
                    text = if (n.createdAt > 0) timeFmt.format(Date(n.createdAt)) else ""
                    textSize = 11f
                    setTextColor(colorRes(R.color.ah_muted))
                })
                card.addView(top)
                card.addView(TextView(ctx).apply {
                    text = n.body
                    textSize = 13f
                    setTextColor(colorRes(R.color.ah_muted))
                }, vmatchWrap(top = dp(4)))
                if (!n.read) {
                    card.setOnClickListener {
                        hub.rpc("mwNoticeRead", JSONObject().put("ids", org.json.JSONArray().put(n.id))) {
                            card.post { loadNotices() }
                        }
                    }
                }
                listCol.addView(card, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    setMargins(dp(12), dp(4), dp(12), dp(4))
                })
            }
        }
    }

    override fun onStateChanged(state: com.cotton1216.agenthub.net.ConnState, detail: String) {
        if (state == com.cotton1216.agenthub.net.ConnState.ONLINE) loadNotices()
    }

    override fun onDataChanged(reason: String) {
        handler.removeCallbacks(reloadRunnable)
        handler.postDelayed(reloadRunnable, 800)
    }
}
