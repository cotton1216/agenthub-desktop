package com.cotton1216.agenthub

import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.Editable
import android.text.TextUtils
import android.text.TextWatcher
import android.view.Gravity
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.fragment.app.Fragment
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout
import com.cotton1216.agenthub.model.SessionItem
import com.cotton1216.agenthub.net.HubClient
import com.cotton1216.agenthub.ui.*
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class SessionsFragment : Fragment(), HubClient.Listener {

    private val handler = Handler(Looper.getMainLooper())
    private val sessions = mutableListOf<SessionItem>()
    private var adapter: SessionAdapter? = null
    private var swipeRefresh: SwipeRefreshLayout? = null
    private var summaryTv: TextView? = null
    private var searchInput: EditText? = null
    private var filterBar: LinearLayout? = null
    private var filterType = ""
    private var unreadOnly = false
    private var loading = false
    private var lastLoadAt = 0L
    private val timeFmt = SimpleDateFormat("MM-dd HH:mm", Locale.CHINA)

    private val pollRunnable = object : Runnable {
        override fun run() {
            loadSessions(quiet = true)
            handler.postDelayed(this, 4000)
        }
    }

    private val eventReload = Runnable { loadSessions(quiet = true) }

    override fun onCreateView(inflater: LayoutInflater, container: ViewGroup?, savedInstanceState: Bundle?): View {
        val ctx = requireContext()
        val root = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(colorRes(R.color.ah_surface))
        }

        // 搜索框（QQ 风格圆角灰底胶囊）
        searchInput = EditText(ctx).apply {
            hint = "搜索会话标题、目录…"
            textSize = 13.5f
            setTextColor(colorRes(R.color.ah_text))
            setHintTextColor(colorRes(R.color.ah_muted))
            setPadding(dp(14), 0, dp(14), 0)
            gravity = Gravity.CENTER_VERTICAL
            background = roundBg(colorRes(R.color.ah_surface_2), dp(18).toFloat())
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
                override fun afterTextChanged(s: Editable?) {
                    handler.removeCallbacks(searchDelay)
                    handler.postDelayed(searchDelay, 300)
                }
            })
        }
        val searchWrap = LinearLayout(ctx).apply {
            setPadding(dp(12), dp(8), dp(12), dp(2))
            addView(searchInput, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(36)))
        }
        root.addView(searchWrap)

        // 类型筛选胶囊 + 未读筛选
        val hsv = HorizontalScrollView(ctx).apply { isHorizontalScrollBarEnabled = false }
        filterBar = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(12), dp(6), dp(12), dp(4))
        }
        hsv.addView(filterBar)
        root.addView(hsv)
        renderFilterPills()

        summaryTv = TextView(ctx).apply {
            textSize = 11.5f
            setTextColor(colorRes(R.color.ah_muted))
            setPadding(dp(14), dp(2), dp(14), dp(6))
        }
        root.addView(summaryTv)

        val rv = RecyclerView(ctx).apply {
            layoutManager = LinearLayoutManager(ctx)
            setBackgroundColor(colorRes(R.color.ah_surface))
            adapter = SessionAdapter(sessions) { item -> openDetail(item) }
        }
        this.adapter = rv.adapter as SessionAdapter
        val srl = SwipeRefreshLayout(ctx).apply {
            addView(rv)
            setOnRefreshListener { loadSessions(quiet = false) }
        }
        swipeRefresh = srl
        root.addView(srl, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        return root
    }

    private val searchDelay = Runnable { loadSessions(quiet = true) }

    private fun renderFilterPills() {
        val ctx = context ?: return
        val bar = filterBar ?: return
        bar.removeAllViews()
        val items = listOf(
            Triple("", "全部", false),
            Triple("codex", "Codex", false),
            Triple("doubao", "豆包", false),
            Triple("workbuddy", "WorkBuddy", false),
            Triple("__unread__", "只看未读", true)
        )
        for ((key, label, isUnreadBtn) in items) {
            val selected = if (isUnreadBtn) unreadOnly else filterType == key
            val tv = TextView(ctx).apply {
                text = label
                textSize = 12f
                if (selected) setTypeface(typeface, Typeface.BOLD)
                setTextColor(if (selected) Color.WHITE else colorRes(R.color.ah_muted))
                background = roundBg(if (selected) colorRes(R.color.ah_accent) else colorRes(R.color.ah_surface_2), dp(13).toFloat())
                setPadding(dp(11), dp(5), dp(11), dp(5))
                setOnClickListener {
                    if (isUnreadBtn) unreadOnly = !unreadOnly else filterType = key
                    renderFilterPills()
                    loadSessions(quiet = false)
                }
            }
            bar.addView(tv, layoutParams().apply { rightMargin = dp(8) })
        }
    }

    override fun onResume() {
        super.onResume()
        HubClient.get(requireContext()).addListener(this)
        loadSessions(quiet = false)
        handler.removeCallbacks(pollRunnable)
        handler.postDelayed(pollRunnable, 4000)
    }

    override fun onPause() {
        HubClient.get(requireContext()).removeListener(this)
        handler.removeCallbacks(pollRunnable)
        handler.removeCallbacks(eventReload)
        super.onPause()
    }

    private fun openDetail(item: SessionItem) {
        com.cotton1216.agenthub.render.MessageCardBuilder.setAgentType(item.id, item.agentType)
        val intent = Intent(requireContext(), SessionDetailActivity::class.java)
        intent.putExtra("sessionId", item.id)
        intent.putExtra("title", item.title)
        intent.putExtra("agentType", item.agentType)
        startActivity(intent)
    }

    private fun loadSessions(quiet: Boolean) {
        val hub = HubClient.get(requireContext())
        if (!hub.isOnline) {
            if (!quiet) swipeRefresh?.isRefreshing = false
            return
        }
        if (loading && quiet) return
        loading = true
        val params = JSONObject()
        val q = searchInput?.text?.toString()?.trim().orEmpty()
        if (q.isNotEmpty()) params.put("query", q)
        if (filterType.isNotEmpty()) params.put("agentType", filterType)
        if (unreadOnly) params.put("unreadOnly", true)

        hub.rpc("mwAgentSessions", params, timeoutMs = 25_000) { res ->
            loading = false
            swipeRefresh?.isRefreshing = false
            val data = res.getOrNull() ?: return@rpc
            val arr = data.optJSONArray("sessions") ?: return@rpc
            val list = mutableListOf<SessionItem>()
            for (i in 0 until arr.length()) list.add(SessionItem.fromJson(arr.optJSONObject(i)))
            sessions.clear()
            sessions.addAll(list)
            adapter?.notifyDataSetChanged()
            val unreadSummary = data.optJSONObject("unreadSummary")
            val unreadMsg = unreadSummary?.optInt("unreadMessages", 0) ?: 0
            summaryTv?.text = "共 ${list.size} 个会话 · ${unreadMsg} 条未读"
            lastLoadAt = System.currentTimeMillis()
        }
    }

    override fun onStateChanged(state: com.cotton1216.agenthub.net.ConnState, detail: String) {
        if (state == com.cotton1216.agenthub.net.ConnState.ONLINE) loadSessions(quiet = true)
    }

    override fun onDataChanged(reason: String) {
        handler.removeCallbacks(eventReload)
        handler.postDelayed(eventReload, 600)
    }
}

/** QQ 风格通栏会话行：左圆头像 + 右上角未读角标，标题+右时间，摘要+消息数 */
class SessionAdapter(
    private val data: List<SessionItem>,
    private val onClick: (SessionItem) -> Unit
) : RecyclerView.Adapter<SessionAdapter.VH>() {

    class VH(val outer: LinearLayout) : RecyclerView.ViewHolder(outer)

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): VH {
        val ctx = parent.context
        val outer = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = RecyclerView.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
            addView(LinearLayout(ctx).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(ctx.dp(14), ctx.dp(11), ctx.dp(14), ctx.dp(11))
            }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
            addView(View(ctx), LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, maxOf(1, (ctx.resources.displayMetrics.density * 0.5f).toInt())).apply {
                marginStart = ctx.dp(78)
            })
        }
        return VH(outer)
    }

    override fun getItemCount(): Int = data.size

    override fun onBindViewHolder(holder: VH, position: Int) {
        val item = data[position]
        val ctx = holder.outer.context
        val row = holder.outer.getChildAt(0) as LinearLayout
        val divider = holder.outer.getChildAt(1)
        row.removeAllViews()

        val normalBg = if (ctx.isNight()) ctx.colorRes(R.color.ah_bg) else ctx.colorRes(R.color.ah_surface)
        val pinnedBg = ctx.colorRes(R.color.ah_surface_2)
        row.setBackgroundColor(if (item.pinned) pinnedBg else normalBg)
        divider.setBackgroundColor(ctx.colorRes(R.color.ah_line))
        row.isClickable = true
        row.isFocusable = true
        val ta = ctx.obtainStyledAttributes(intArrayOf(android.R.attr.selectableItemBackground))
        val ripple = ta.getDrawable(0)
        ta.recycle()
        row.foreground = ripple

        // 左侧：正圆头像 + 右上角未读角标（FrameLayout 叠放）
        val avatarWrap = FrameLayout(ctx)
        val avatarSize = ctx.dp(48)
        val avatar = TextView(ctx).apply {
            text = agentAvatarChar(item.agentType)
            textSize = 18f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(Color.WHITE)
            gravity = Gravity.CENTER
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(agentAvatarColor(item.agentType))
            }
        }
        avatarWrap.addView(avatar, FrameLayout.LayoutParams(avatarSize, avatarSize, Gravity.BOTTOM or Gravity.START).apply {
            bottomMargin = ctx.dp(1); marginStart = ctx.dp(1)
        })
        if (item.unread > 0) {
            val badge = TextView(ctx).apply {
                text = if (item.unread > 99) "99+" else item.unread.toString()
                textSize = 10.5f
                setTypeface(typeface, Typeface.BOLD)
                setTextColor(Color.WHITE)
                gravity = Gravity.CENTER
                setPadding(ctx.dp(5), ctx.dp(1), ctx.dp(5), ctx.dp(1))
                background = roundBg(Color.parseColor("#FA5151"), ctx.dp(10).toFloat(), if (item.pinned) pinnedBg else normalBg, ctx.dp(1))
            }
            avatarWrap.addView(badge, FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP or Gravity.END))
        }
        val logoRes = agentLogoRes(item.agentType)
        if (logoRes != 0) {
            avatarWrap.addView(android.widget.ImageView(ctx).apply {
                setImageResource(logoRes)
                scaleType = android.widget.ImageView.ScaleType.FIT_CENTER
            }, FrameLayout.LayoutParams(avatarSize, avatarSize, Gravity.BOTTOM or Gravity.START))
        }
        row.addView(avatarWrap, LinearLayout.LayoutParams(ctx.dp(52), ctx.dp(52)))

        // 右侧：标题+时间 / 摘要+消息数
        val content = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }
        val line1 = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val titleTv = TextView(ctx).apply {
            text = item.title
            textSize = 16f
            setTypeface(typeface, if (item.unread > 0) Typeface.BOLD else Typeface.NORMAL)
            setSingleLine(true)
            ellipsize = TextUtils.TruncateAt.END
            setTextColor(ctx.colorRes(R.color.ah_text))
        }
        line1.addView(titleTv, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        if (item.pinned) {
            line1.addView(TextView(ctx).apply {
                text = "置顶"
                textSize = 10f
                setTextColor(ctx.colorRes(R.color.ah_muted))
                background = roundBg(ctx.colorRes(R.color.ah_line), ctx.dp(4).toFloat())
                setPadding(ctx.dp(4), ctx.dp(1), ctx.dp(4), ctx.dp(1))
            }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                marginStart = ctx.dp(4); marginEnd = ctx.dp(6)
            })
        }
        line1.addView(TextView(ctx).apply {
            text = formatListTime(item.updatedAt)
            textSize = 12f
            setTextColor(ctx.colorRes(R.color.ah_muted))
        })
        content.addView(line1)

        val line2 = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val cleanSnippet = item.snippet.replace('\n', ' ').replace(Regex("\\s+"), " ").trim()
        line2.addView(TextView(ctx).apply {
            text = cleanSnippet.ifEmpty { "${agentLabel(item.agentType)} 会话" }
            textSize = 13.5f
            setSingleLine(true)
            ellipsize = TextUtils.TruncateAt.END
            setTextColor(ctx.colorRes(R.color.ah_muted))
        }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        line2.addView(TextView(ctx).apply {
            text = "${item.messageCount}条"
            textSize = 11.5f
            setTextColor(ctx.colorRes(R.color.ah_muted))
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            marginStart = ctx.dp(8)
        })
        content.addView(line2, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            topMargin = ctx.dp(6)
        })
        row.addView(content, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
            marginStart = ctx.dp(12)
        })
        row.setOnClickListener { onClick(item) }
    }
}
