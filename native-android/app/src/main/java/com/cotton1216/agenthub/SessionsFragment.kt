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
    private var indicatorView: View? = null
    private var indicatorAnimator: android.animation.ValueAnimator? = null
    private var currentIndicatorPos = 0f
    private var tabDragging = false
    private var switchingAnimRunning = false
    private var localCache: com.cotton1216.agenthub.cache.SessionLocalCache? = null
    private val memoryListCache = LinkedHashMap<String, JSONObject>()
    private val activeFetchKeys = HashSet<String>()
    private var appliedListKey: String? = null
    private var lastFreshKey: String? = null
    private var lastListSignature: String? = null
    private var hideEmptyTv: TextView? = null
    private var switchAnimGen = 0
    private var listReqSeq = 0L
    private var latestAppliedReqSeq = 0L
    private val pinInFlight = HashSet<String>()
    private val pinOverrides = HashMap<String, Pair<Boolean, Long>>()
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
        localCache = com.cotton1216.agenthub.cache.SessionLocalCache(ctx)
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

        // 类型筛选胶囊（固定宽度子项，选中加粗不挤动相邻标签，指示器位移不抖动）
        val hsv = HorizontalScrollView(ctx).apply { isHorizontalScrollBarEnabled = false; overScrollMode = View.OVER_SCROLL_NEVER }
        filterHsv = hsv
        filterBar = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(12), dp(2), dp(12), 0)
        }
        hsv.addView(filterBar)
        // 标签条本身只负责点击与横向滚动，切 Tab 手势统一交给下方列表区，避免横滚标签和切页手势双重响应
        val tabBarWrap = FrameLayout(ctx).apply {
            addView(hsv)
            val ind = View(ctx).apply {
                setBackgroundColor(colorRes(R.color.ah_accent))
                visibility = View.INVISIBLE
            }
            indicatorView = ind
            addView(ind, FrameLayout.LayoutParams(0, dp(2), Gravity.BOTTOM))
        }
        hsv.setOnScrollChangeListener { _, _, _, _, _ ->
            positionIndicatorAt(currentIndicatorPos)
        }
        root.addView(tabBarWrap)
        root.addView(View(ctx).apply { setBackgroundColor(colorRes(R.color.ah_line)) }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, maxOf(1, (ctx.resources.displayMetrics.density).toInt())))
        ensureFilterPillsBuilt()

        val summaryRow = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(14), dp(1), dp(12), dp(5))
        }
        summaryTv = TextView(ctx).apply {
            textSize = 11.5f
            setTextColor(colorRes(R.color.ah_muted))
        }
        summaryRow.addView(summaryTv, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
            marginEnd = dp(8)
        })
        hideEmptyTv = TextView(ctx).apply {
            textSize = 11f
            setPadding(dp(9), dp(3), dp(9), dp(3))
            setOnClickListener {
                val c = context ?: return@setOnClickListener
                hideEmpty = !hideEmpty
                c.getSharedPreferences("agenthub_ui", android.content.Context.MODE_PRIVATE).edit().putBoolean("hideEmptySessions", hideEmpty).apply()
                updateHideEmptyToggle()
                lastListSignature = null
                loadSessions(quiet = false)
            }
        }
        summaryRow.addView(hideEmptyTv)
        updateHideEmptyToggle()
        root.addView(summaryRow)

        val rv = RecyclerView(ctx).apply {
            layoutManager = LinearLayoutManager(ctx)
            setBackgroundColor(colorRes(R.color.ah_surface))
            adapter = SessionAdapter(sessions, onClick = { item -> openDetail(item) }, onTogglePin = { item -> toggleItemPin(item) })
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
            useSmoothDrag = true
            dragListener = object : TabSwipeFrameLayout.DragListener {
                override fun onSwipeDragStart() {
                    tabDragging = true
                    switchingAnimRunning = false
                    switchAnimGen++
                    indicatorAnimator?.cancel()
                    srl.animate().cancel()
                }
                override fun onSwipeDrag(deltaX: Float) {
                    val w = srl.width.coerceAtLeast(1)
                    val cur = TabSwipeLogic.selectedIndex(filterType, unreadOnly)
                    val damped = TabSwipeLogic.rubberBandDx(deltaX, w, atStart = cur == 0, atEnd = cur == TabSwipeLogic.KEYS.lastIndex)
                    srl.translationX = damped
                    srl.alpha = 1f
                    positionIndicatorAt(TabSwipeLogic.indicatorProgress(cur, TabSwipeLogic.KEYS.size, deltaX, w))
                }
                override fun onSwipeDragEnd(deltaX: Float, velocityX: Float, isCancel: Boolean) {
                    tabDragging = false
                    val w = srl.width.coerceAtLeast(1)
                    val cur = TabSwipeLogic.selectedIndex(filterType, unreadOnly)
                    val target = if (isCancel) cur else TabSwipeLogic.targetIndexForDrag(cur, TabSwipeLogic.KEYS.size, deltaX, velocityX, w)
                    val startOffset = srl.translationX
                    if (target != cur) {
                        commitTabSwitch(target, if (target > cur) 1 else -1, startOffset)
                    } else {
                        srl.animate().translationX(0f).alpha(1f).setDuration(200)
                            .setInterpolator(android.view.animation.PathInterpolator(0.22f, 0f, 0f, 1f)).start()
                        animateIndicatorTo(cur)
                    }
                }
            }
        }
        root.addView(listSwipeWrap, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        return root
    }

    private val searchDelay = Runnable { loadSessions(quiet = true) }

    private fun ensureFilterPillsBuilt() {
        val ctx = context ?: return
        val bar = filterBar ?: return
        if (bar.childCount == TabSwipeLogic.LABELS.size) {
            updateFilterPillStyles()
            return
        }
        bar.removeAllViews()
        // 用正常与粗体两种字宽的最大值固定槽位宽度，切换选中态只改颜色/字重不改宽度，标签永不横跳
        val density = ctx.resources.displayMetrics.density
        TabSwipeLogic.LABELS.forEachIndexed { idx, label ->
            val probe = TextView(ctx).apply {
                textSize = 12.5f
                setPadding(dp(10), dp(7), dp(10), dp(9))
            }
            probe.paint.isFakeBoldText = false
            val normalW = probe.paint.measureText(label)
            probe.paint.isFakeBoldText = true
            val boldW = probe.paint.measureText(label)
            val itemW = maxOf(normalW, boldW).toInt() + dp(22)
            val item = LinearLayout(ctx).apply {
                orientation = LinearLayout.VERTICAL
                gravity = Gravity.CENTER_HORIZONTAL
                setOnClickListener { selectTabIndex(idx, 0) }
            }
            val tv = TextView(ctx).apply {
                text = label
                textSize = 12.5f
                gravity = Gravity.CENTER
                setPadding(dp(6), dp(7), dp(6), dp(9))
            }
            item.addView(tv)
            bar.addView(item, LinearLayout.LayoutParams(itemW, ViewGroup.LayoutParams.WRAP_CONTENT).apply { rightMargin = dp(4) })
        }
        updateFilterPillStyles(resetIndicator = true)
    }

    private fun updateFilterPillStyles(resetIndicator: Boolean = false) {
        val ctx = context ?: return
        val bar = filterBar ?: return
        if (bar.childCount < TabSwipeLogic.LABELS.size) return
        val activeIdx = TabSwipeLogic.selectedIndex(filterType, unreadOnly)
        TabSwipeLogic.LABELS.indices.forEach { idx ->
            val selected = idx == activeIdx
            val item = bar.getChildAt(idx) as? LinearLayout ?: return@forEach
            val tv = item.getChildAt(0) as? TextView ?: return@forEach
            tv.setTypeface(tv.typeface, if (selected) Typeface.BOLD else Typeface.NORMAL)
            tv.setTextColor(if (selected) colorRes(R.color.ah_accent) else colorRes(R.color.ah_muted))
        }
        if (!tabDragging) {
            if (resetIndicator) positionIndicatorAt(activeIdx.toFloat())
            val hsv = filterHsv ?: return
            val child = bar.getChildAt(activeIdx) ?: return
            bar.post {
                if (tabDragging) return@post
                val targetX = (child.left + child.width / 2 - hsv.width / 2).coerceAtLeast(0)
                hsv.smoothScrollTo(targetX, 0)
            }
        }
    }

    private fun updateHideEmptyToggle() {
        val ctx = context ?: return
        val tv = hideEmptyTv ?: return
        tv.text = if (hideEmpty) "隐藏空会话 ✓" else "含空会话"
        tv.setTextColor(if (hideEmpty) colorRes(R.color.ah_accent) else colorRes(R.color.ah_muted))
        tv.background = roundBg(colorRes(R.color.ah_surface_2), dp(11).toFloat())
    }

    private fun positionIndicatorAt(progress: Float) {
        val bar = filterBar ?: return
        val ind = indicatorView ?: return
        val hsv = filterHsv ?: return
        val lastTab = TabSwipeLogic.KEYS.lastIndex
        if (bar.childCount <= lastTab) return
        val p = progress.coerceIn(0f, lastTab.toFloat())
        val i0 = kotlin.math.floor(p).toInt().coerceIn(0, lastTab)
        val i1 = kotlin.math.ceil(p).toInt().coerceIn(0, lastTab)
        val frac = (p - i0).coerceIn(0f, 1f)
        val c0 = bar.getChildAt(i0)
        val c1 = bar.getChildAt(i1)
        val left = c0.left * (1f - frac) + c1.left * frac
        val width = c0.width * (1f - frac) + c1.width * frac
        currentIndicatorPos = p
        val lp = ind.layoutParams as android.widget.FrameLayout.LayoutParams
        val newW = width.toInt().coerceAtLeast(dp(8))
        if (lp.width != newW) { lp.width = newW; ind.layoutParams = lp }
        ind.translationX = left - hsv.scrollX.toFloat()
        ind.visibility = View.VISIBLE
    }

    private fun animateIndicatorTo(targetIdx: Int) {
        indicatorAnimator?.cancel()
        val start = currentIndicatorPos
        indicatorAnimator = android.animation.ValueAnimator.ofFloat(start, targetIdx.toFloat()).apply {
            duration = 230
            interpolator = android.view.animation.PathInterpolator(0.2f, 0f, 0f, 1f)
            addUpdateListener { positionIndicatorAt(it.animatedValue as Float) }
            start()
        }
    }

    private fun currentListKey(): String {
        val q = searchInput?.text?.toString()?.trim().orEmpty()
        return "$q|$filterType|$unreadOnly|$hideEmpty"
    }

    private fun applyListData(data: JSONObject) {
        val arr = data.optJSONArray("sessions") ?: return
        val parsed = mutableListOf<SessionItem>()
        for (i in 0 until arr.length()) {
            arr.optJSONObject(i)?.let { parsed.add(SessionItem.fromJson(it)) }
        }
        // 置顶乐观覆盖：点击置顶后立即生效，轮询旧响应若尚未反映新状态，在覆盖有效期内不回退
        val nowMs = System.currentTimeMillis()
        val merged = parsed.map { item ->
            val ov = pinOverrides[item.id]
            when {
                ov == null -> item
                ov.first == item.pinned -> { pinOverrides.remove(item.id); item }
                nowMs - ov.second < 15_000L -> item.copy(pinned = ov.first)
                else -> { pinOverrides.remove(item.id); item }
            }
        }
        // 客户端按当前 Tab 类型兜底过滤，防止缓存/旧响应里混入其它类型会话
        val list = SessionListAndChatLogic.filterByType(merged, filterType)
        val sig = buildString {
            append(currentListKey()).append('#').append(list.size)
            for (s in list) append(s.id).append(':').append(s.title).append(':').append(s.unread).append(':').append(s.pinned).append(':').append(s.snippet.hashCode()).append(':').append(s.updatedAt).append(';')
        }
        if (sig != lastListSignature) {
            lastListSignature = sig
            sessions.clear()
            sessions.addAll(list)
            adapter?.notifyDataSetChanged()
        }
        val unreadSummary = data.optJSONObject("unreadSummary")
        val unreadMsg = SessionListAndChatLogic.unreadMessagesFor(unreadSummary, filterType, list)
        bodyIndexEnabled = data.optJSONObject("bodyIndex")?.optBoolean("enabled", false) == true
        searchInput?.let { et ->
            val wantHint = if (bodyIndexEnabled) "搜索标题、目录或聊天正文…" else "搜索会话标题、目录（正文索引默认关）…"
            if (et.hint?.toString() != wantHint) et.hint = wantHint
        }
        val qNow = searchInput?.text?.toString()?.trim().orEmpty()
        summaryTv?.text = if (qNow.isNotEmpty() && !bodyIndexEnabled && list.isEmpty())
            "未匹配标题/目录 · 聊天正文搜索需先在电脑桌面开启「正文索引」"
            else "共 ${list.size} 个会话 · ${unreadMsg} 条未读"
        lastLoadAt = System.currentTimeMillis()
    }

    private fun tryApplyCachedList(key: String, force: Boolean): Boolean {
        memoryListCache[key]?.let { cached ->
            applyListData(cached)
            appliedListKey = key
            return true
        }
        val cache = localCache ?: return false
        cache.loadList(key) { cached ->
            if (cached != null && currentListKey() == key && (force || appliedListKey != key) && lastFreshKey != key) {
                applyListData(cached)
                appliedListKey = key
            }
        }
        return false
    }

    private fun selectTabIndex(index: Int, direction: Int) {
        val current = TabSwipeLogic.selectedIndex(filterType, unreadOnly)
        val dir = if (direction != 0) direction else if (index > current) 1 else -1
        if (index == current) return
        commitTabSwitch(index.coerceIn(0, TabSwipeLogic.KEYS.lastIndex), dir, 0f)
    }

    private fun commitTabSwitch(targetIndex: Int, direction: Int, fromOffset: Float) {
        val current = TabSwipeLogic.selectedIndex(filterType, unreadOnly)
        if (targetIndex == current) return
        val state = TabSwipeLogic.stateForIndex(targetIndex)
        filterType = state.first
        unreadOnly = state.second
        appliedListKey = null
        lastListSignature = null
        updateFilterPillStyles()
        animateIndicatorTo(targetIndex)

        val srl = swipeRefresh
        if (srl != null) {
            srl.animate().cancel()
            // 列表只在此处切换一次内容：有目标缓存立即展示缓存，无缓存再显示加载占位；
            // 松手后列表从当前手指偏移处平滑滑回 0，不再往目标方向拉走再反向瞬移。
            val cachedApplied = tryApplyCachedList(currentListKey(), force = false)
            if (!cachedApplied && appliedListKey != currentListKey()) {
                sessions.clear()
                adapter?.notifyDataSetChanged()
                summaryTv?.text = "正在加载…"
            }
            loadSessions(quiet = true)
            switchingAnimRunning = true
            val gen = ++switchAnimGen
            val startX = fromOffset.coerceIn(-srl.width.toFloat(), srl.width.toFloat())
            srl.translationX = startX
            srl.alpha = 1f
            srl.animate().translationX(0f).alpha(1f).setDuration(210)
                .setInterpolator(android.view.animation.PathInterpolator(0.22f, 0f, 0f, 1f))
                .withEndAction {
                    if (gen == switchAnimGen) {
                        srl.translationX = 0f
                        srl.alpha = 1f
                        switchingAnimRunning = false
                    }
                }.start()
        } else {
            tryApplyCachedList(currentListKey(), force = false)
            loadSessions(quiet = true)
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

    private fun sortSessionsInPlace() {
        val sorted = sessions.sortedWith(
            compareByDescending<SessionItem> { it.pinned }.thenByDescending { it.updatedAt }.thenByDescending { it.id }
        )
        sessions.clear()
        sessions.addAll(sorted)
        adapter?.notifyDataSetChanged()
    }

    private fun rollbackPin(sessionId: String, oldPinned: Boolean) {
        val idx = sessions.indexOfFirst { it.id == sessionId }
        if (idx >= 0) {
            sessions[idx] = sessions[idx].copy(pinned = oldPinned)
            sortSessionsInPlace()
        }
    }

    private fun toggleItemPin(item: SessionItem) {
        if (item.id in pinInFlight) return
        val hub = HubClient.get(requireContext())
        if (!hub.isOnline) {
            android.widget.Toast.makeText(requireContext(), "离线中，联网后再设置置顶", android.widget.Toast.LENGTH_SHORT).show()
            return
        }
        val target = !item.pinned
        pinInFlight.add(item.id)
        pinOverrides[item.id] = Pair(target, System.currentTimeMillis())

        // 1) 立即乐观更新列表并排到对应位置
        val idx = sessions.indexOfFirst { it.id == item.id }
        if (idx >= 0) {
            sessions[idx] = sessions[idx].copy(pinned = target)
            sortSessionsInPlace()
        }
        // 2) 同步内存与磁盘列表缓存，切 Tab 再切回不闪回旧状态
        for ((k, json) in memoryListCache.toList()) {
            val arr = json.optJSONArray("sessions") ?: continue
            var touched = false
            for (i in 0 until arr.length()) {
                val o = arr.optJSONObject(i) ?: continue
                if (o.optString("id") == item.id) { o.put("pinned", if (target) 1 else 0); touched = true }
            }
            if (touched) localCache?.saveList(k, json)
        }

        hub.rpc("mwAgentSessionPin", JSONObject().put("id", item.id).put("pinned", target), timeoutMs = 15_000) { res ->
            pinInFlight.remove(item.id)
            if (res.isSuccess) {
                // 保留 override 直到某次服务端列表返回已包含新状态（applyListData 自动清除），防止并发旧响应覆盖
                if (isAdded) loadSessions(quiet = true)
            } else {
                pinOverrides.remove(item.id)
                rollbackPin(item.id, !target)
                if (isAdded) android.widget.Toast.makeText(
                    requireContext(),
                    res.exceptionOrNull()?.message?.takeIf { it.isNotBlank() } ?: "置顶设置失败，请重试",
                    android.widget.Toast.LENGTH_SHORT
                ).show()
            }
        }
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
        val key = currentListKey()
        if (!hub.isOnline) {
            if (sessions.isNotEmpty() || appliedListKey == key) summaryTv?.text = "离线中 · 显示本地缓存会话"
            else {
                tryApplyCachedList(key, force = true)
                if (sessions.isEmpty()) summaryTv?.text = "离线中 · 暂无该分类缓存（连接恢复后自动刷新）"
            }
            if (!quiet) swipeRefresh?.isRefreshing = false
            return
        }
        if (key in activeFetchKeys) {
            if (!quiet) swipeRefresh?.isRefreshing = false
            return
        }
        if (appliedListKey != key) tryApplyCachedList(key, force = false)
        activeFetchKeys.add(key)
        val reqId = ++listReqSeq
        val params = JSONObject()
        val q = searchInput?.text?.toString()?.trim().orEmpty()
        if (q.isNotEmpty()) params.put("query", q)
        if (filterType.isNotEmpty()) params.put("agentType", filterType)
        if (unreadOnly) params.put("unreadOnly", true)
        params.put("hideEmpty", hideEmpty)

        hub.rpc("mwAgentSessions", params, timeoutMs = 25_000) { res ->
            activeFetchKeys.remove(key)
            swipeRefresh?.isRefreshing = false
            val data = res.getOrNull() ?: run {
                if (currentListKey() == key && sessions.isEmpty()) summaryTv?.text = "加载失败，下拉刷新重试"
                return@rpc
            }
            lastFreshKey = key
            localCache?.saveList(key, data)
            if (memoryListCache.size > 24) memoryListCache.clear()
            memoryListCache[key] = data
            // 若网络返回期间用户又切到了别的 tab，只更新缓存不覆盖当前列表；旧序号响应也不覆盖新响应
            if (currentListKey() != key) return@rpc
            if (reqId < latestAppliedReqSeq) return@rpc
            latestAppliedReqSeq = reqId
            applyListData(data)
            appliedListKey = key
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
    private val onClick: (SessionItem) -> Unit,
    private val onTogglePin: (SessionItem) -> Unit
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
        line1.addView(TextView(ctx).apply {
            text = formatListTime(item.updatedAt)
            textSize = 12f
            setTextColor(ctx.colorRes(R.color.ah_muted))
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            marginStart = ctx.dp(8)
        })
        // 右侧图钉按钮：既是置顶状态标识（已置顶为紫底紫色图钉），也可直接点击切换，不触发整行进详情
        val pinBtn = FrameLayout(ctx).apply {
            background = roundBg(
                if (item.pinned) 0xFFEFEDFF.toInt() else Color.TRANSPARENT,
                ctx.dp(8).toFloat()
            )
            isClickable = true
            isFocusable = false
            contentDescription = if (item.pinned) "取消置顶" else "置顶"
            addView(android.widget.ImageView(ctx).apply {
                setImageResource(R.drawable.ic_pin_small)
                imageTintList = android.content.res.ColorStateList.valueOf(
                    if (item.pinned) ctx.colorRes(R.color.ah_accent) else ctx.colorRes(R.color.ah_muted)
                )
                alpha = if (item.pinned) 1f else 0.6f
            }, FrameLayout.LayoutParams(ctx.dp(17), ctx.dp(17), Gravity.CENTER))
        }
        pinBtn.setOnClickListener { onTogglePin(item) }
        line1.addView(pinBtn, LinearLayout.LayoutParams(ctx.dp(32), ctx.dp(32)).apply {
            marginStart = ctx.dp(2)
            marginEnd = ctx.dp(-2)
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
