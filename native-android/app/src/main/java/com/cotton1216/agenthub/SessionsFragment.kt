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
    private var filterHsv: HorizontalScrollView? = null
    private var sessionRv: RecyclerView? = null
    private var filterType = ""
    private var unreadOnly = false
    private var hideEmpty = true
    private var bodyIndexEnabled = false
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
        hideEmpty = ctx.getSharedPreferences("agenthub_ui", android.content.Context.MODE_PRIVATE).getBoolean("hideEmptySessions", true)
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
            background = roundBg(colorRes(R.color.ah_surface_2), dp(9).toFloat())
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
        filterHsv = hsv
        filterBar = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(12), dp(2), dp(12), 0)
        }
        hsv.addView(filterBar)
        val tabSwipeBar = TabSwipeFrameLayout(ctx).apply {
            addView(hsv)
            onSwipeTab = { delta -> stepFilterTab(delta) }
        }
        root.addView(tabSwipeBar)
        root.addView(View(ctx).apply { setBackgroundColor(colorRes(R.color.ah_line)) }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, maxOf(1, (ctx.resources.displayMetrics.density).toInt())))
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
        sessionRv = rv
        this.adapter = rv.adapter as SessionAdapter
        val srl = SwipeRefreshLayout(ctx).apply {
            addView(rv)
            setOnRefreshListener { loadSessions(quiet = false) }
        }
        swipeRefresh = srl
        val listSwipeWrap = TabSwipeFrameLayout(ctx).apply {
            addView(srl)
            onSwipeTab = { delta -> stepFilterTab(delta) }
        }
        root.addView(listSwipeWrap, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        return root
    }

    private val searchDelay = Runnable { loadSessions(quiet = true) }

    private fun renderFilterPills() {
        val ctx = context ?: return
        val bar = filterBar ?: return
        bar.removeAllViews()
        val activeIdx = TabSwipeLogic.selectedIndex(filterType, unreadOnly)
        TabSwipeLogic.LABELS.forEachIndexed { idx, label ->
            val selected = idx == activeIdx
            val item = LinearLayout(ctx).apply {
                orientation = LinearLayout.VERTICAL
                gravity = Gravity.CENTER_HORIZONTAL
                setOnClickListener { selectTabIndex(idx, 0) }
            }
            val tv = TextView(ctx).apply {
                text = label
                textSize = 12.5f
                if (selected) setTypeface(typeface, Typeface.BOLD) else setTypeface(typeface, Typeface.NORMAL)
                setTextColor(if (selected) colorRes(R.color.ah_accent) else colorRes(R.color.ah_muted))
                setPadding(dp(10), dp(7), dp(10), dp(7))
            }
            item.addView(tv)
            item.addView(View(ctx).apply {
                setBackgroundColor(if (selected) colorRes(R.color.ah_accent) else Color.TRANSPARENT)
            }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(2)))
            bar.addView(item, layoutParams().apply { rightMargin = dp(4) })
        }
        // 隐藏空会话开关（独立胶囊放在末尾，不进入 TabSwipeLogic 横滑索引，避免影响切 Tab 顺序）
        bar.addView(TextView(ctx).apply {
            text = if (hideEmpty) "隐藏空会话 ✓" else "含空会话"
            textSize = 12f
            setTextColor(if (hideEmpty) colorRes(R.color.ah_accent) else colorRes(R.color.ah_muted))
            background = roundBg(colorRes(R.color.ah_surface_2), dp(13).toFloat())
            setPadding(dp(11), dp(5), dp(11), dp(5))
            setOnClickListener {
                hideEmpty = !hideEmpty
                ctx.getSharedPreferences("agenthub_ui", android.content.Context.MODE_PRIVATE).edit().putBoolean("hideEmptySessions", hideEmpty).apply()
                renderFilterPills()
                loadSessions(quiet = false)
            }
        }, layoutParams().apply { rightMargin = dp(8) })
        val hsv = filterHsv
        bar.post {
            val child = bar.getChildAt(activeIdx) ?: return@post
            if (hsv == null) return@post
            val targetX = (child.left + child.width / 2 - hsv.width / 2).coerceAtLeast(0)
            hsv.smoothScrollTo(targetX, 0)
        }
    }

    private fun selectTabIndex(index: Int, direction: Int) {
        val current = TabSwipeLogic.selectedIndex(filterType, unreadOnly)
        if (index == current && direction != 0) return
        val state = TabSwipeLogic.stateForIndex(index)
        filterType = state.first
        unreadOnly = state.second
        renderFilterPills()
        loadSessions(quiet = false)
        if (direction != 0) {
            sessionRv?.let { rv ->
                rv.animate().cancel()
                rv.translationX = (-direction * dp(26)).toFloat()
                rv.alpha = 0.4f
                rv.animate().translationX(0f).alpha(1f).setDuration(180).start()
            }
        }
    }

    private fun stepFilterTab(delta: Int) {
        val current = TabSwipeLogic.selectedIndex(filterType, unreadOnly)
        val next = (current + delta).coerceIn(0, TabSwipeLogic.KEYS.lastIndex)
        if (next != current) selectTabIndex(next, delta)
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
        params.put("hideEmpty", hideEmpty)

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
            bodyIndexEnabled = data.optJSONObject("bodyIndex")?.optBoolean("enabled", false) == true
            searchInput?.let { et ->
                val wantHint = if (bodyIndexEnabled) "搜索标题、目录或聊天正文…" else "搜索会话标题、目录（正文索引默认关）…"
                if (et.hint?.toString() != wantHint) et.hint = wantHint
            }
            summaryTv?.text = if (q.isNotEmpty() && !bodyIndexEnabled && list.isEmpty())
                "未匹配标题/目录 · 聊天正文搜索需先在电脑桌面开启「正文索引」"
                else "共 ${list.size} 个会话 · ${unreadMsg} 条未读"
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
                marginStart = ctx.dp(70)
            })
        }
        return VH(outer)
    }

    private fun rowTag(ctx: android.content.Context, text: String, bgColor: Int, textColor: Int): TextView =
        TextView(ctx).apply {
            this.text = text
            textSize = 10f
            setTextColor(textColor)
            setTypeface(typeface, Typeface.NORMAL)
            setSingleLine(true)
            background = roundBg(bgColor, ctx.dp(4).toFloat())
            setPadding(ctx.dp(5), ctx.dp(2), ctx.dp(5), ctx.dp(2))
        }

    override fun getItemCount(): Int = data.size

    override fun onBindViewHolder(holder: VH, position: Int) {
        val item = data[position]
        val ctx = holder.outer.context
        val row = holder.outer.getChildAt(0) as LinearLayout
        val divider = holder.outer.getChildAt(1)
        row.removeAllViews()

        val normalBg = ctx.colorRes(R.color.ah_surface)
        val pinnedBg = normalBg
        row.setBackgroundColor(normalBg)
        divider.setBackgroundColor(ctx.colorRes(R.color.ah_line))
        row.isClickable = true
        row.isFocusable = true
        val ta = ctx.obtainStyledAttributes(intArrayOf(android.R.attr.selectableItemBackground))
        val ripple = ta.getDrawable(0)
        ta.recycle()
        row.foreground = ripple

        // 左侧：正圆官方 Logo（不叠彩色底圆，避免绿底从 Logo 边缘露出）+ 右上角未读角标
        val logoRes = agentLogoRes(item.agentType)
        val avatarWrap = FrameLayout(ctx)
        val avatarSize = ctx.dp(44)
        if (logoRes != 0) {
            avatarWrap.addView(android.widget.ImageView(ctx).apply {
                setImageResource(logoRes)
                scaleType = android.widget.ImageView.ScaleType.FIT_CENTER
            }, FrameLayout.LayoutParams(avatarSize, avatarSize, Gravity.BOTTOM or Gravity.START).apply {
                bottomMargin = ctx.dp(1); marginStart = ctx.dp(1)
            })
        } else {
            avatarWrap.addView(TextView(ctx).apply {
                text = agentAvatarChar(item.agentType)
                textSize = 18f
                setTypeface(typeface, Typeface.BOLD)
                setTextColor(Color.WHITE)
                gravity = Gravity.CENTER
                background = GradientDrawable().apply {
                    shape = GradientDrawable.OVAL
                    setColor(agentAvatarColor(item.agentType))
                }
            }, FrameLayout.LayoutParams(avatarSize, avatarSize, Gravity.BOTTOM or Gravity.START).apply {
                bottomMargin = ctx.dp(1); marginStart = ctx.dp(1)
            })
        }
        if (item.unread > 0) {
            val badge = TextView(ctx).apply {
                text = if (item.unread > 99) "99+" else item.unread.toString()
                textSize = 10.5f
                setTypeface(typeface, Typeface.BOLD)
                setTextColor(Color.WHITE)
                gravity = Gravity.CENTER
                setPadding(ctx.dp(5), ctx.dp(1), ctx.dp(5), ctx.dp(1))
                background = roundBg(ctx.colorRes(R.color.ah_accent), ctx.dp(10).toFloat(), normalBg, ctx.dp(1))
            }
            avatarWrap.addView(badge, FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP or Gravity.END))
        }
        row.addView(avatarWrap, LinearLayout.LayoutParams(ctx.dp(46), ctx.dp(46)))

        // 右侧：第一行干净标题+右端时间，第二行类型/置顶/分支胶囊+摘要与消息数
        val titleParts = SessionRowMeta.splitBranchSuffix(item.title)
        val content = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }
        val line1 = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val titleTv = TextView(ctx).apply {
            text = titleParts.title
            textSize = 15f
            setTypeface(typeface, if (item.unread > 0) Typeface.BOLD else Typeface.NORMAL)
            setSingleLine(true)
            ellipsize = TextUtils.TruncateAt.END
            setTextColor(ctx.colorRes(R.color.ah_text))
        }
        line1.addView(titleTv, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        if (item.pinned) {
            line1.addView(android.widget.ImageView(ctx).apply {
                setImageResource(R.drawable.ic_pin_small)
                imageTintList = android.content.res.ColorStateList.valueOf(ctx.colorRes(R.color.ah_muted))
                contentDescription = "已置顶"
            }, LinearLayout.LayoutParams(ctx.dp(15), ctx.dp(15)).apply { marginEnd = ctx.dp(6) })
        }
        line1.addView(TextView(ctx).apply {
            text = formatListTime(item.updatedAt)
            textSize = 12f
            setTextColor(ctx.colorRes(R.color.ah_muted))
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            marginStart = ctx.dp(8)
        })
        content.addView(line1)

        val line2 = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        if (titleParts.branchTag != null) {
            line2.addView(rowTag(ctx, titleParts.branchTag, ctx.colorRes(R.color.ah_tag_branch_bg), ctx.colorRes(R.color.ah_tag_branch_text)))
        }
        val cleanSnippet = item.snippet.replace('\n', ' ').replace(Regex("\\s+"), " ").trim()
            .ifEmpty { item.preview.replace('\n', ' ').replace(Regex("\\s+"), " ").trim() }
        if (cleanSnippet.isNotEmpty()) {
            line2.addView(TextView(ctx).apply {
                text = cleanSnippet
                textSize = 12.5f
                setSingleLine(true)
                ellipsize = TextUtils.TruncateAt.END
                setTextColor(ctx.colorRes(R.color.ah_muted))
            }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                marginStart = if (titleParts.branchTag != null) ctx.dp(6) else 0
            })
        } else {
            line2.addView(View(ctx), LinearLayout.LayoutParams(0, 1, 1f))
        }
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
