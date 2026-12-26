package com.cotton1216.agenthub

import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.Editable
import android.text.TextWatcher
import android.view.Gravity
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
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
        val root = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }

        // 搜索框
        searchInput = EditText(ctx).apply {
            hint = "搜索会话标题、目录…"
            textSize = 14f
            setTextColor(colorRes(R.color.ah_text))
            setHintTextColor(colorRes(R.color.ah_muted))
            setPadding(dp(14), dp(10), dp(14), dp(10))
            background = roundBg(colorRes(R.color.ah_surface), dp(10).toFloat(), colorRes(R.color.ah_line), dp(1))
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
            setPadding(dp(12), dp(10), dp(12), dp(4))
            addView(searchInput, LinearLayout.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
        }
        root.addView(searchWrap)

        // 类型筛选胶囊 + 未读筛选
        val hsv = HorizontalScrollView(ctx).apply { isHorizontalScrollBarEnabled = false }
        filterBar = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(12), dp(4), dp(12), dp(6))
        }
        hsv.addView(filterBar)
        root.addView(hsv)
        renderFilterPills()

        summaryTv = TextView(ctx).apply {
            textSize = 12f
            setTextColor(colorRes(R.color.ah_muted))
            setPadding(dp(14), 0, dp(14), dp(4))
        }
        root.addView(summaryTv)

        val rv = RecyclerView(ctx).apply {
            layoutManager = LinearLayoutManager(ctx)
            adapter = SessionAdapter(sessions, timeFmt) { item -> openDetail(item) }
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
                textSize = 12.5f
                if (selected) setTypeface(typeface, Typeface.BOLD)
                setTextColor(if (selected) Color.WHITE else colorRes(R.color.ah_text))
                background = roundBg(if (selected) colorRes(R.color.ah_accent) else colorRes(R.color.ah_surface), dp(14).toFloat(), if (selected) null else colorRes(R.color.ah_line), dp(1))
                setPadding(dp(12), dp(6), dp(12), dp(6))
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
            summaryTv?.text = "共 ${list.size} 个会话 · 未读消息 $unreadMsg"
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

class SessionAdapter(
    private val data: List<SessionItem>,
    private val timeFmt: SimpleDateFormat,
    private val onClick: (SessionItem) -> Unit
) : RecyclerView.Adapter<SessionAdapter.VH>() {

    class VH(val root: LinearLayout) : RecyclerView.ViewHolder(root)

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): VH {
        val ctx = parent.context
        val root = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(ctx.dp(14), ctx.dp(10), ctx.dp(14), ctx.dp(10))
        }
        root.tag = root
        return VH(root)
    }

    override fun getItemCount(): Int = data.size

    override fun onBindViewHolder(holder: VH, position: Int) {
        val item = data[position]
        val ctx = holder.root.context
        val box = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(ctx.dp(12), ctx.dp(10), ctx.dp(12), ctx.dp(10))
            background = roundBg(ctx.colorRes(R.color.ah_surface), ctx.dp(12).toFloat(), ctx.colorRes(R.color.ah_line), ctx.dp(1))
        }

        // 第一行：类型胶囊 + 标题 + 置顶 + 未读角标
        val row1 = LinearLayout(ctx).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
        val (dot, txt) = agentPillColors(item.agentType)
        row1.addView(ctx.makePill(agentLabel(item.agentType), ctx.withAlpha(dot, 34), txt), layoutParams().apply { marginEnd = ctx.dp(6) })

        val titleTv = TextView(ctx).apply {
            text = item.title
            textSize = 14.5f
            setSingleLine(true)
            ellipsize = android.text.TextUtils.TruncateAt.END
            setTextColor(ctx.colorRes(R.color.ah_text))
            if (item.unread > 0) setTypeface(typeface, Typeface.BOLD)
        }
        row1.addView(titleTv, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))

        if (item.pinned) {
            row1.addView(TextView(ctx).apply { text = "📌"; textSize = 12f; setPadding(ctx.dp(3), 0, 0, 0) })
        }
        if (item.unread > 0) {
            row1.addView(ctx.makePill(if (item.unread > 99) "99+" else item.unread.toString(), Color.parseColor("#EF4444"), Color.WHITE).apply {
                background = roundBg(Color.parseColor("#EF4444"), ctx.dp(10).toFloat())
            }, layoutParams().apply { marginStart = ctx.dp(4) })
        }
        box.addView(row1)

        if (item.snippet.isNotEmpty()) {
            box.addView(TextView(ctx).apply {
                text = item.snippet.replace('\n', ' ').take(80)
                textSize = 12.5f
                setSingleLine(true)
                ellipsize = android.text.TextUtils.TruncateAt.END
                setTextColor(ctx.colorRes(R.color.ah_muted))
            }, vmatchWrap(top = ctx.dp(5)))
        }

        box.addView(TextView(ctx).apply {
            text = "${item.messageCount} 条消息 · ${if (item.updatedAt > 0) timeFmt.format(Date(item.updatedAt)) else ""}"
            textSize = 11.5f
            setTextColor(ctx.colorRes(R.color.ah_muted))
        }, vmatchWrap(top = ctx.dp(4)))

        holder.root.removeAllViews()
        val outerLp = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            setMargins(ctx.dp(12), ctx.dp(4), ctx.dp(12), ctx.dp(4))
        }
        holder.root.addView(box, outerLp)
        holder.root.setOnClickListener { onClick(item) }
    }
}
