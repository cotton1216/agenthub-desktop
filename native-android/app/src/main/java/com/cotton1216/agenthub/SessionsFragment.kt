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
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.fragment.app.Fragment
import androidx.recyclerview.widget.ItemTouchHelper
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout
import androidx.viewpager2.widget.ViewPager2
import com.cotton1216.agenthub.model.SessionItem
import com.cotton1216.agenthub.net.HubClient
import com.cotton1216.agenthub.ui.*
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class SessionsFragment : Fragment(), HubClient.Listener {

    private class PageState(val index: Int) {
        val filterType: String = TabSwipeLogic.stateForIndex(index).first
        val unreadOnly: Boolean = TabSwipeLogic.stateForIndex(index).second
        val items = mutableListOf<SessionItem>()
        var adapter: SessionAdapter? = null
        var srl: SwipeRefreshLayout? = null
        var emptyTv: TextView? = null
        var appliedKey: String? = null
        var lastSig: String? = null
        var lastReqId = 0L
        var lastFetchAt = 0L
        var summaryText: String = "正在加载…"
        var summaryReady = false
        var rv: RecyclerView? = null
        var sortMode = false
        var sortDirty = false
        var itemTouchHelper: ItemTouchHelper? = null
        var fullItems: List<SessionItem> = emptyList()
        var displayLimit: Int = SessionListWindowLogic.DEFAULT_PAGE_SIZE
        var lastData: JSONObject? = null
        var footerTv: TextView? = null
        fun scopeKey(): String = SessionOrderLogic.scopeKey(filterType, unreadOnly)
    }

    private class PageVH(
        val frame: FrameLayout,
        val srl: SwipeRefreshLayout,
        val rv: RecyclerView,
        val emptyTv: TextView,
        val footerTv: TextView
    ) : RecyclerView.ViewHolder(frame)

    private val handler = Handler(Looper.getMainLooper())
    private val pageStates = List(TabSwipeLogic.KEYS.size) { PageState(it) }
    private var currentPageIdx = 0
    // 顶部 Tab 手动排序：tabOrder 保存当前显示槽位对应的逻辑 tab 索引（0..5）
    private val tabOrder = mutableListOf<Int>(0, 1, 2, 3, 4, 5)
    private var tabDragView: View? = null
    private var pillLastTouchRawX = 0f
    private var selectedLogicalBeforeDrag = 0
    private val tabPillByLogical = mutableMapOf<Int, View>()
    private val tabOrigLeft = mutableMapOf<Int, Int>()
    private val tabOrigWidth = mutableMapOf<Int, Int>()
    private var tabRightMarginPx = 0
    private var tabDragBarLeftScreenX = 0f
    private var tabDragHsvInitialScroll = 0
    private fun uiPrefs() = requireContext().getSharedPreferences("agenthub_ui", android.content.Context.MODE_PRIVATE)
    private fun displayPages(): List<PageState> = tabOrder.map { pageStates[it] }
    private fun currentPs(): PageState = displayPages().getOrNull(currentPageIdx) ?: pageStates[0]
    private fun isCurrentPage(ps: PageState): Boolean = displayPages().getOrNull(currentPageIdx) === ps
    private var viewPager: ViewPager2? = null
    private var summaryTv: TextView? = null
    private var searchInput: EditText? = null
    private var filterBar: LinearLayout? = null
    private var filterHsv: HorizontalScrollView? = null
    private var hideEmpty = true
    private var bodyIndexEnabled = false
    private var indicatorView: View? = null
    private var currentIndicatorPos = 0f
    private var pagerDragging = false
    private var localCache: com.cotton1216.agenthub.cache.SessionLocalCache? = null
    private val memoryListCache = LinkedHashMap<String, JSONObject>()
    private val activeFetchKeys = HashSet<String>()
    private var hideEmptyTv: TextView? = null
    private var sortModeBtn: TextView? = null
    private var resetOrderBtn: TextView? = null
    private val manualOrders = HashMap<String, List<String>>()
    private var lastOrderFetchAt = 0L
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
    private var detailPrefetcher: com.cotton1216.agenthub.cache.SessionDetailPrefetcher? = null

    override fun onCreateView(inflater: LayoutInflater, container: ViewGroup?, savedInstanceState: Bundle?): View {
        val ctx = requireContext()
        localCache = com.cotton1216.agenthub.cache.SessionLocalCache(ctx)
        detailPrefetcher = com.cotton1216.agenthub.cache.SessionDetailPrefetcher(HubClient.get(ctx), localCache!!)
        hideEmpty = ctx.getSharedPreferences("agenthub_ui", android.content.Context.MODE_PRIVATE).getBoolean("hideEmptySessions", true)
        loadManualOrdersFromPrefs(ctx)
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

        // 类型筛选胶囊（固定宽度子项，选中加粗不挤动相邻标签；下划线随 ViewPager2 真实页偏移连续移动）
        val hsv = HorizontalScrollView(ctx).apply { isHorizontalScrollBarEnabled = false; overScrollMode = View.OVER_SCROLL_NEVER }
        filterHsv = hsv
        filterBar = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(12), dp(2), dp(12), 0)
        }
        hsv.addView(filterBar)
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
        tabOrder.clear()
        tabOrder.addAll(TabSwipeLogic.sanitizeTabOrder(uiPrefs().getString("tab_order_v1", null)))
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
                invalidateAllPages()
                loadSessions(quiet = false)
            }
        }
        resetOrderBtn = TextView(ctx).apply {
            text = "恢复默认"
            textSize = 11f
            setTextColor(ctx.colorRes(R.color.ah_muted))
            background = roundBg(ctx.colorRes(R.color.ah_surface_2), ctx.dp(11).toFloat())
            setPadding(ctx.dp(9), ctx.dp(3), ctx.dp(9), ctx.dp(3))
            visibility = View.GONE
            setOnClickListener { resetManualOrderForCurrentPage() }
        }
        sortModeBtn = TextView(ctx).apply {
            text = "手动排序"
            textSize = 11f
            setTextColor(ctx.colorRes(R.color.ah_accent))
            background = roundBg(ctx.colorRes(R.color.ah_surface_2), ctx.dp(11).toFloat())
            setPadding(ctx.dp(10), ctx.dp(3), ctx.dp(10), ctx.dp(3))
            setOnClickListener {
                val ps = currentPs()
                setSortMode(ps, !ps.sortMode)
            }
        }
        summaryRow.addView(resetOrderBtn, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            marginEnd = ctx.dp(6)
        })
        summaryRow.addView(sortModeBtn, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            marginEnd = ctx.dp(6)
        })
        val newSessionBtn = TextView(ctx).apply {
            text = "＋ 新建"
            textSize = 11.5f
            setTextColor(ctx.colorRes(R.color.ah_accent))
            background = roundBg(ctx.colorRes(R.color.ah_surface_2), ctx.dp(11).toFloat())
            setPadding(ctx.dp(10), ctx.dp(3), ctx.dp(10), ctx.dp(3))
            setOnClickListener { showNewSessionDialog() }
        }
        summaryRow.addView(newSessionBtn, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            marginEnd = ctx.dp(6)
        })
        summaryRow.addView(hideEmptyTv)
        updateHideEmptyToggle()
        root.addView(summaryRow)

        // 真分页容器 ViewPager2：6 个标签各自一个独立列表页，左右两侧真实相邻页，手势与落位由框架接管
        val vp = ViewPager2(ctx).apply {
            offscreenPageLimit = 2
            adapter = object : RecyclerView.Adapter<PageVH>() {
                override fun getItemCount(): Int = pageStates.size

                override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): PageVH {
                    val f = FrameLayout(ctx).apply {
                        setBackgroundColor(colorRes(R.color.ah_surface))
                        layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
                    }
                    val srl = SwipeRefreshLayout(ctx)
                    val rv = RecyclerView(ctx).apply {
                        layoutManager = LinearLayoutManager(ctx)
                        setBackgroundColor(colorRes(R.color.ah_surface))
                    }
                    srl.addView(rv)
                    val emptyTv = TextView(ctx).apply {
                        textSize = 13f
                        setTextColor(colorRes(R.color.ah_muted))
                        gravity = Gravity.CENTER
                        setBackgroundColor(Color.TRANSPARENT)
                    }
                    val footerTv = TextView(ctx).apply {
                        textSize = 12.5f
                        gravity = Gravity.CENTER
                        setTextColor(colorRes(R.color.ah_accent))
                        background = roundBg(colorRes(R.color.ah_surface_2), ctx.dp(8).toFloat(), colorRes(R.color.ah_line), ctx.dp(1))
                        visibility = View.GONE
                        isClickable = true
                    }
                    f.addView(srl, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
                    f.addView(emptyTv, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
                    val fpad = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(40), Gravity.BOTTOM).apply {
                        leftMargin = dp(14); rightMargin = dp(14); bottomMargin = dp(6)
                    }
                    f.addView(footerTv, fpad)
                    rv.addOnScrollListener(object : RecyclerView.OnScrollListener() {
                        override fun onScrolled(rvScroll: RecyclerView, dx: Int, dy: Int) {
                            if (dy <= 0) return
                            val psCur = pageStates.firstOrNull { it.rv === rvScroll } ?: return
                            if (psCur.sortMode || psCur.displayLimit >= psCur.fullItems.size) return
                            if (!rvScroll.canScrollVertically(1)) {
                                psCur.displayLimit += SessionListWindowLogic.DEFAULT_PAGE_SIZE
                                psCur.lastData?.let { applyListData(psCur, it) }
                            }
                        }
                    })
                    return PageVH(f, srl, rv, emptyTv, footerTv)
                }

                override fun onBindViewHolder(holder: PageVH, position: Int) {
                    val ps = displayPages()[position]
                    ps.srl = holder.srl
                    ps.emptyTv = holder.emptyTv
                    ps.rv = holder.rv
                    ps.footerTv = holder.footerTv
                    val ad = SessionAdapter(
                        ps.items,
                        onClick = { item -> if (!ps.sortMode) openDetail(item) },
                        onTogglePin = { item -> if (!ps.sortMode) toggleItemPin(item) },
                        sortModeProvider = { ps.sortMode },
                        onStartDrag = { vh -> if (ps.sortMode) ps.itemTouchHelper?.startDrag(vh) }
                    )
                    ps.adapter = ad
                    holder.rv.adapter = ad
                    ps.itemTouchHelper?.attachToRecyclerView(null)
                    val touchCb = object : ItemTouchHelper.SimpleCallback(ItemTouchHelper.UP or ItemTouchHelper.DOWN, 0) {
                        override fun isLongPressDragEnabled(): Boolean = ps.sortMode
                        override fun onMove(rv: RecyclerView, viewHolder: RecyclerView.ViewHolder, target: RecyclerView.ViewHolder): Boolean {
                            val from = viewHolder.bindingAdapterPosition
                            val to = target.bindingAdapterPosition
                            if (!SessionOrderLogic.move(ps.items, from, to)) return false
                            ad.notifyItemMoved(from, to)
                            ps.sortDirty = true
                            return true
                        }
                        override fun onSwiped(viewHolder: RecyclerView.ViewHolder, direction: Int) {}
                        override fun clearView(rv: RecyclerView, viewHolder: RecyclerView.ViewHolder) {
                            super.clearView(rv, viewHolder)
                            viewHolder.itemView.alpha = 1f
                        }
                    }
                    val helper = ItemTouchHelper(touchCb)
                    ps.itemTouchHelper = helper
                    helper.attachToRecyclerView(holder.rv)
                    holder.srl.setOnRefreshListener { loadPage(ps.index, quiet = false) }
                    updateEmptyView(ps)
                    ps.summaryText.takeIf { it.isNotEmpty() }?.let {
                        if (isCurrentPage(ps)) summaryTv?.text = it
                    }
                    // 预加载相邻页时顺带预热数据，滑过去立即有内容
                    if (ps.items.isEmpty() && System.currentTimeMillis() - ps.lastFetchAt > 15_000L) {
                        holder.rv.post { loadPage(ps.index, quiet = true) }
                    }
                }

                override fun onViewRecycled(holder: PageVH) {
                    for (ps in pageStates) {
                        if (ps.srl === holder.srl) {
                            ps.itemTouchHelper?.attachToRecyclerView(null)
                            ps.itemTouchHelper = null
                            ps.srl = null; ps.adapter = null; ps.emptyTv = null; ps.rv = null; ps.footerTv = null
                        }
                    }
                    holder.rv.adapter = null
                    super.onViewRecycled(holder)
                }
            }
            registerOnPageChangeCallback(object : ViewPager2.OnPageChangeCallback() {
                override fun onPageScrolled(position: Int, positionOffset: Float, positionOffsetPixels: Int) {
                    positionIndicatorAt(position + positionOffset)
                }

                override fun onPageSelected(position: Int) {
                    val oldPage = currentPs()
                    if (position != oldPage.index && oldPage.sortMode) setSortMode(oldPage, false)
                    val changed = currentPageIdx != position
                    currentPageIdx = position
                    updateFilterPillStyles()
                    if (changed || !pageStates[position].summaryReady) loadSessions(quiet = true)
                    updateSortModeUi()
                    loadNeighborPages(position)
                }

                override fun onPageScrollStateChanged(state: Int) {
                    pagerDragging = (state == ViewPager2.SCROLL_STATE_DRAGGING)
                    if (state == ViewPager2.SCROLL_STATE_IDLE) {
                        positionIndicatorAt(currentPageIdx.toFloat())
                    }
                }
            })
        }
        viewPager = vp
        root.addView(vp, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        updateFilterPillStyles(resetIndicator = true)
        summaryTv?.text = pageStates[0].summaryText
        return root
    }

    private fun loadNeighborPages(center: Int) {
        val pages = displayPages()
        for (i in (center - 1)..(center + 1)) {
            if (i !in pages.indices) continue
            loadPage(pages[i].index, quiet = true)
        }
    }


    private val searchDelay = Runnable {
        invalidateAllPages()
        loadSessions(quiet = false)
        loadNeighborPages(currentPageIdx)
        fetchOrdersFromHub(force = false)
    }

    private fun invalidateAllPages() {
        for (ps in pageStates) { ps.appliedKey = null; ps.lastSig = null }
    }

        private fun ensureFilterPillsBuilt() {
        val ctx = context ?: return
        val bar = filterBar ?: return
        val currentTags = (0 until bar.childCount).map { bar.getChildAt(it).tag as? Int }
        if (bar.childCount == TabSwipeLogic.LABELS.size && currentTags == tabOrder.toList()) {
            updateFilterPillStyles()
            return
        }
        bar.removeAllViews()
        val probe = TextView(ctx).apply {
            textSize = 12.5f
            setPadding(dp(6), dp(7), dp(6), dp(9))
        }
        tabOrder.forEach { logicalIdx ->
            val label = TabSwipeLogic.LABELS[logicalIdx]
            probe.paint.isFakeBoldText = false
            val normalW = probe.paint.measureText(label)
            probe.paint.isFakeBoldText = true
            val boldW = probe.paint.measureText(label)
            val itemW = maxOf(normalW, boldW).toInt() + dp(18)
            val item = LinearLayout(ctx).apply {
                orientation = LinearLayout.VERTICAL
                gravity = Gravity.CENTER_HORIZONTAL
                tag = logicalIdx
                setOnClickListener {
                    val mySlot = bar.indexOfChild(this)
                    if (mySlot >= 0) selectTabIndex(mySlot)
                }
            }
            val tv = TextView(ctx).apply {
                text = label
                textSize = 12.5f
                gravity = Gravity.CENTER
                setPadding(dp(6), dp(7), dp(6), dp(9))
            }
            item.addView(tv)
            tabPillByLogical[logicalIdx] = item
            attachTabReorderHandlers(item, bar)
            bar.addView(item, LinearLayout.LayoutParams(itemW, ViewGroup.LayoutParams.WRAP_CONTENT).apply { rightMargin = dp(4) })
        }
        updateFilterPillStyles(resetIndicator = true)
    }

    /** 顶部 Tab 长按 0.4s 后左右拖动换位，松手保存顺序并同步分页与选中态 */
    private fun attachTabReorderHandlers(pill: View, bar: LinearLayout) {
        pill.isLongClickable = true
        pill.setOnTouchListener { v, ev ->
            when (ev.actionMasked) {
                android.view.MotionEvent.ACTION_DOWN -> pillLastTouchRawX = ev.rawX
                android.view.MotionEvent.ACTION_MOVE -> {
                    if (tabDragView === v) {
                        v.parent?.requestDisallowInterceptTouchEvent(true)
                        pillLastTouchRawX = ev.rawX
                        performTabDragMove(v, bar, ev.rawX)
                        return@setOnTouchListener true
                    }
                }
                android.view.MotionEvent.ACTION_UP, android.view.MotionEvent.ACTION_CANCEL -> {
                    if (tabDragView === v) {
                        finishTabDrag(bar)
                        return@setOnTouchListener true
                    }
                }
            }
            false
        }
        pill.setOnLongClickListener { v ->
            startTabDrag(v)
            true
        }
    }

    private fun screenCenterXOf(v: View): Float {
        val loc = IntArray(2)
        v.getLocationOnScreen(loc)
        return loc[0] + v.width / 2f
    }

    private fun startTabDrag(v: View) {
        if (tabDragView != null) return
        val bar = filterBar ?: return
        val hsv = filterHsv
        tabDragView = v
        selectedLogicalBeforeDrag = currentPs().index
        tabOrigLeft.clear()
        tabOrigWidth.clear()
        tabPillByLogical.forEach { (logical, pill) ->
            if (bar.indexOfChild(pill) >= 0) {
                tabOrigLeft[logical] = pill.left
                tabOrigWidth[logical] = pill.width
            }
        }
        val firstPill = tabPillByLogical[tabOrder[0]] ?: v
        tabRightMarginPx = ((firstPill.layoutParams as? LinearLayout.LayoutParams)?.rightMargin) ?: dp(4)
        val loc = IntArray(2)
        hsv?.getLocationOnScreen(loc)
        tabDragBarLeftScreenX = (loc[0] - (hsv?.scrollX ?: 0)).toFloat()
        tabDragHsvInitialScroll = hsv?.scrollX ?: 0
        v.parent?.requestDisallowInterceptTouchEvent(true)
        v.alpha = 0.85f
        v.translationZ = dp(12).toFloat()
        v.performHapticFeedback(android.view.HapticFeedbackConstants.LONG_PRESS)
    }

    private fun performTabDragMove(v: View, bar: LinearLayout, rawX: Float) {
        v.parent?.requestDisallowInterceptTouchEvent(true)
        val vLogical = (v.tag as? Int) ?: return
        val vOrigLeft = tabOrigLeft[vLogical] ?: return
        val vW = tabOrigWidth[vLogical] ?: v.width
        val totalContentW = tabOrigWidth.values.sum() + tabRightMarginPx * tabOrigWidth.size

        // 靠近左右屏幕边缘时自动滚动标签横向容器，让屏幕外标签也能被拖到
        val hsv = filterHsv
        if (hsv != null) {
            val loc = IntArray(2)
            hsv.getLocationOnScreen(loc)
            val screenLeft = loc[0].toFloat()
            val screenRight = (loc[0] + hsv.width).toFloat()
            if (rawX < screenLeft + dp(36)) hsv.scrollBy(-dp(8), 0)
            else if (rawX > screenRight - dp(36)) hsv.scrollBy(dp(8), 0)
        }
        val fingerBarX = (rawX - tabDragBarLeftScreenX).coerceIn(0f, totalContentW.toFloat())

        // 计算当前 tabOrder 排列下每个逻辑标签的新 left 坐标
        val desiredLeft = mutableMapOf<Int, Int>()
        var cursor = 0
        for (logical in tabOrder) {
            desiredLeft[logical] = cursor
            cursor += (tabOrigWidth[logical] ?: vW) + tabRightMarginPx
        }
        // 拖动标签中心靠近哪个槽位中心，就移动到哪个槽位（用槽位中点比较，稳定不抖动）
        val slotCenters = tabOrder.map { logical -> desiredLeft[logical]!! + (tabOrigWidth[logical] ?: vW) / 2f }
        var targetLogicalPos = slotCenters.indices.minByOrNull { kotlin.math.abs(slotCenters[it] - fingerBarX) } ?: tabOrder.indexOf(vLogical)
        targetLogicalPos = targetLogicalPos.coerceIn(0, tabOrder.lastIndex)
        val curPos = tabOrder.indexOf(vLogical)
        if (curPos >= 0 && curPos != targetLogicalPos) {
            TabSwipeLogic.moveInOrder(tabOrder, curPos, targetLogicalPos)
        }
        // 重算目标位置后的其他标签位移（仅平移，不 remove/add，避免打断当前触摸流）
        cursor = 0
        val targetLefts = mutableMapOf<Int, Int>()
        for (logical in tabOrder) {
            targetLefts[logical] = cursor
            cursor += (tabOrigWidth[logical] ?: vW) + tabRightMarginPx
        }
        tabPillByLogical.forEach { (logical, pill) ->
            val orig = tabOrigLeft[logical] ?: return@forEach
            if (logical == vLogical) {
                pill.translationX = (fingerBarX - vW / 2f - orig).coerceIn(-orig.toFloat(), (totalContentW - vW - orig).toFloat())
            } else {
                pill.translationX = ((targetLefts[logical] ?: orig) - orig).toFloat()
            }
        }
        positionIndicatorAt(bar.indexOfChild(v).toFloat())
    }

    private fun finishTabDrag(bar: LinearLayout) {
        val dragged = tabDragView ?: return
        tabDragView = null
        uiPrefs().edit().putString("tab_order_v1", tabOrder.joinToString(",")).apply()
        // 拖动结束后再一次性重排真实子 View，保证后续布局与点击下标一致
        val orderedPills = tabOrder.mapNotNull { tabPillByLogical[it] }
        bar.removeAllViews()
        for (p in orderedPills) {
            p.alpha = 1f
            p.translationZ = 0f
            p.translationX = 0f
            bar.addView(p)
        }
        val newSlot = tabOrder.indexOf(selectedLogicalBeforeDrag).coerceAtLeast(0)
        currentPageIdx = newSlot
        viewPager?.let { vp ->
            vp.adapter?.notifyDataSetChanged()
            vp.setCurrentItem(newSlot, false)
        }
        summaryTv?.text = currentPs().summaryText
        bar.post {
            updateFilterPillStyles(resetIndicator = true)
            filterHsv?.let { hsv ->
                hsv.post { hsv.scrollTo((tabPillByLogical[selectedLogicalBeforeDrag]?.left ?: 0) - hsv.width / 3, 0) }
            }
        }
    }

    private fun updateFilterPillStyles(resetIndicator: Boolean = false) {
        val ctx = context ?: return
        val bar = filterBar ?: return
        if (bar.childCount < TabSwipeLogic.LABELS.size) return
        val activeIdx = currentPageIdx
        TabSwipeLogic.LABELS.indices.forEach { idx ->
            val selected = idx == activeIdx
            val item = bar.getChildAt(idx) as? LinearLayout ?: return@forEach
            val tv = item.getChildAt(0) as? TextView ?: return@forEach
            tv.setTypeface(tv.typeface, if (selected) Typeface.BOLD else Typeface.NORMAL)
            tv.setTextColor(if (selected) colorRes(R.color.ah_accent) else colorRes(R.color.ah_muted))
        }
        if (resetIndicator) positionIndicatorAt(activeIdx.toFloat())
        if (!pagerDragging) {
            val hsv = filterHsv ?: return
            val child = bar.getChildAt(activeIdx) ?: return
            bar.post {
                if (pagerDragging) return@post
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

    private fun currentListKey(filterType: String, unreadOnly: Boolean): String {
        val q = searchInput?.text?.toString()?.trim().orEmpty()
        return "$q|$filterType|$unreadOnly|$hideEmpty"
    }

    private fun pageListKey(ps: PageState) = currentListKey(ps.filterType, ps.unreadOnly)

    private fun updateEmptyView(ps: PageState) {
        val tv = ps.emptyTv ?: return
        if (ps.items.isNotEmpty()) { tv.visibility = View.GONE; return }
        val hub = HubClient.get(requireContext())
        tv.visibility = View.VISIBLE
        tv.text = when {
            !hub.isOnline -> "离线中 · 暂无该分类缓存会话"
            ps.summaryReady || ps.appliedKey == pageListKey(ps) -> if (searchInput?.text?.toString()?.trim().isNullOrEmpty()) "暂无会话" else "未找到匹配会话"
            else -> "正在加载…"
        }
    }

    private fun applyListData(ps: PageState, data: JSONObject) {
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
        val qNow = searchInput?.text?.toString()?.trim().orEmpty()
        val manual = manualOrders[ps.scopeKey()].orEmpty()
        val list = SessionOrderLogic.applyOrder(SessionListAndChatLogic.filterByType(merged, ps.filterType), manual) { it.id }
        ps.fullItems = list
        ps.lastData = data
        // 默认首屏只显示最近 30 条（其余已在本地缓存）；手动排序、搜索、只看未读时展示全量匹配结果
        val expandAll = ps.sortMode || qNow.isNotEmpty() || ps.unreadOnly
        val visible = SessionListWindowLogic.window(list, ps.displayLimit, expandAll)
        if (ps.sortMode) {
            if (ps.items.map { it.id } != visible.map { it.id }) {
                ps.items.clear(); ps.items.addAll(visible); ps.adapter?.notifyDataSetChanged()
            }
            updateListFooter(ps, 0)
            ps.summaryReady = true
            return
        }
        val sig = buildString {
            append(pageListKey(ps)).append('#').append(list.size).append('#').append(visible.size)
            for (s in visible) append(s.id).append(':').append(s.title).append(':').append(s.unread).append(':').append(s.pinned).append(':').append(s.snippet.hashCode()).append(':').append(s.preview.hashCode()).append(':').append(s.updatedAt).append(';')
        }
        if (sig != ps.lastSig) {
            ps.lastSig = sig
            ps.items.clear()
            ps.items.addAll(visible)
            ps.adapter?.notifyDataSetChanged()
        }
        val unreadSummary = data.optJSONObject("unreadSummary")
        val unreadMsg = SessionListAndChatLogic.unreadMessagesFor(unreadSummary, ps.filterType, list)
        bodyIndexEnabled = data.optJSONObject("bodyIndex")?.optBoolean("enabled", false) == true
        searchInput?.let { et ->
            val wantHint = if (bodyIndexEnabled) "搜索标题、目录或聊天正文…" else "搜索会话标题、目录（正文索引默认关）…"
            if (et.hint?.toString() != wantHint) et.hint = wantHint
        }
        val remaining = SessionListWindowLogic.remainingCount(list.size, visible.size)
        updateListFooter(ps, remaining)
        ps.summaryReady = true
        ps.summaryText = if (qNow.isNotEmpty() && !bodyIndexEnabled && list.isEmpty())
            "未匹配标题/目录 · 聊天正文搜索需先在电脑桌面开启「正文索引」"
            else if (remaining > 0) "显示近 ${visible.size} 个 · 共 ${list.size} 个会话 · ${unreadMsg} 条未读（其余已缓存本地）"
            else "共 ${list.size} 个会话 · ${unreadMsg} 条未读" + if (manual.isNotEmpty()) " · 已自定义排序" else ""
        if (isCurrentPage(ps)) summaryTv?.text = ps.summaryText
        updateEmptyView(ps)
    }

    private fun updateListFooter(ps: PageState, remaining: Int) {
        val srl = ps.srl ?: return
        val ftv = ps.footerTv ?: return
        val params = srl.layoutParams as? FrameLayout.LayoutParams ?: return
        val targetMargin = if (remaining > 0) dp(48) else 0
        if (params.bottomMargin != targetMargin) {
            params.bottomMargin = targetMargin
            srl.layoutParams = params
        }
        if (remaining > 0) {
            ftv.text = "加载更早会话（还有 $remaining 个已缓存本地，再显示 30 个）"
            ftv.visibility = View.VISIBLE
            ftv.setOnClickListener {
                ps.displayLimit += SessionListWindowLogic.DEFAULT_PAGE_SIZE
                ps.lastData?.let { applyListData(ps, it) }
            }
        } else {
            ftv.visibility = View.GONE
            ftv.setOnClickListener(null)
        }
    }

    private fun tryApplyCachedList(ps: PageState, key: String, force: Boolean): Boolean {
        memoryListCache[key]?.let { cached ->
            applyListData(ps, cached)
            ps.appliedKey = key
            return true
        }
        val cache = localCache ?: return false
        cache.loadList(key) { cached ->
            if (cached != null && pageListKey(ps) == key && (force || ps.appliedKey != key)) {
                applyListData(ps, cached)
                ps.appliedKey = key
            }
        }
        return false
    }

    private fun selectTabIndex(index: Int) {
        val safe = index.coerceIn(0, TabSwipeLogic.KEYS.lastIndex)
        val vp = viewPager ?: return
        if (vp.currentItem != safe) vp.setCurrentItem(safe, true)
    }

    override fun onResume() {
        super.onResume()
        HubClient.get(requireContext()).addListener(this)
        currentPageIdx = viewPager?.currentItem ?: currentPageIdx
        updateFilterPillStyles(resetIndicator = true)
        loadSessions(quiet = false)
        loadNeighborPages(currentPageIdx)
        handler.removeCallbacks(pollRunnable)
        handler.postDelayed(pollRunnable, 4000)
    }

    override fun onPause() {
        HubClient.get(requireContext()).removeListener(this)
        handler.removeCallbacks(pollRunnable)
        handler.removeCallbacks(eventReload)
        detailPrefetcher?.cancel()
        super.onPause()
    }

    private fun defaultOrder(items: List<SessionItem>): List<SessionItem> =
        items.sortedWith(compareByDescending<SessionItem> { it.pinned }.thenByDescending { it.updatedAt }.thenByDescending { it.id })

    private fun sortPageInPlace(ps: PageState) {
        val base = defaultOrder(ps.items.toList())
        val sorted = SessionOrderLogic.applyOrder(base, manualOrders[ps.scopeKey()].orEmpty()) { it.id }
        ps.items.clear()
        ps.items.addAll(sorted)
        ps.adapter?.notifyDataSetChanged()
    }

    private fun manualPrefKey(scope: String) = "sessionManualOrder_" + scope

    private fun loadManualOrdersFromPrefs(ctx: android.content.Context) {
        val prefs = ctx.getSharedPreferences("agenthub_ui", android.content.Context.MODE_PRIVATE)
        for (ps in pageStates) {
            val scope = ps.scopeKey()
            val raw = prefs.getString(manualPrefKey(scope), null) ?: continue
            try {
                val arr = JSONArray(raw)
                val ids = ArrayList<String>()
                for (i in 0 until arr.length()) arr.optString(i).takeIf { it.isNotBlank() }?.let { ids.add(it) }
                if (ids.isNotEmpty()) manualOrders[scope] = ids
            } catch (_: Exception) {}
        }
    }

    private fun persistManualOrderLocal(scope: String, ids: List<String>) {
        val ctx = context ?: return
        val ed = ctx.getSharedPreferences("agenthub_ui", android.content.Context.MODE_PRIVATE).edit()
        if (ids.isEmpty()) { manualOrders.remove(scope); ed.remove(manualPrefKey(scope)) }
        else { manualOrders[scope] = ids; ed.putString(manualPrefKey(scope), JSONArray(ids).toString()) }
        ed.apply()
    }

    private fun pushManualOrderToHub(scope: String, ids: List<String>) {
        val hub = HubClient.get(requireContext())
        if (!hub.isOnline) {
            android.widget.Toast.makeText(requireContext(), "已保存在本机（离线状态，联网后可重试同步）", android.widget.Toast.LENGTH_SHORT).show()
            return
        }
        val arr = JSONArray()
        ids.forEach { arr.put(it) }
        hub.rpc("mwAgentSessionOrderSave", JSONObject().put("scope", scope).put("ids", arr), timeoutMs = 15_000) { res ->
            if (!isAdded) return@rpc
            if (res.isSuccess) {
                android.widget.Toast.makeText(requireContext(), if (ids.isEmpty()) "已恢复默认排序" else "排序已保存并同步", android.widget.Toast.LENGTH_SHORT).show()
            } else {
                android.widget.Toast.makeText(requireContext(), "已保存在本机，多端同步未成功：" + (res.exceptionOrNull()?.message ?: "").take(40), android.widget.Toast.LENGTH_LONG).show()
            }
        }
    }

    private fun setSortMode(ps: PageState, enable: Boolean) {
        if (enable) {
            if (ps.items.isEmpty()) {
                android.widget.Toast.makeText(requireContext(), "当前列表为空，暂无可排序会话", android.widget.Toast.LENGTH_SHORT).show()
                return
            }
            ps.sortMode = true
            ps.sortDirty = false
            ps.srl?.isRefreshing = false
            ps.lastData?.let { applyListData(ps, it) }
            updateSortModeUi()
        } else {
            ps.sortMode = false
            val scope = ps.scopeKey()
            if (ps.sortDirty) {
                val ids = ps.items.map { it.id }
                persistManualOrderLocal(scope, ids)
                pushManualOrderToHub(scope, ids)
            } else {
                sortPageInPlace(ps)
            }
            ps.sortDirty = false
            // 完成后立即刷新一次最新列表（applyListData 会按 manualOrders 应用顺序）
            ps.appliedKey = null
            loadPage(ps.index, quiet = true)
            updateSortModeUi()
        }
    }

    private fun resetManualOrderForCurrentPage() {
        val ps = currentPs()
        val scope = ps.scopeKey()
        persistManualOrderLocal(scope, emptyList())
        if (ps.sortMode) {
            val base = defaultOrder(ps.items.toList())
            ps.items.clear()
            ps.items.addAll(base)
            ps.adapter?.notifyDataSetChanged()
            ps.sortDirty = false
        } else {
            ps.appliedKey = null
            loadPage(ps.index, quiet = true)
        }
        pushManualOrderToHub(scope, emptyList())
        updateSortModeUi()
    }

    private fun updateSortModeUi() {
        val ctx = context ?: return
        val ps = currentPs()
        sortModeBtn?.let { btn ->
            btn.text = if (ps.sortMode) "完成排序" else "手动排序"
            btn.setTextColor(if (ps.sortMode) Color.WHITE else ctx.colorRes(R.color.ah_accent))
            btn.background = roundBg(if (ps.sortMode) ctx.colorRes(R.color.ah_accent) else ctx.colorRes(R.color.ah_surface_2), ctx.dp(11).toFloat())
        }
        resetOrderBtn?.visibility = if (ps.sortMode) View.VISIBLE else View.GONE
        hideEmptyTv?.visibility = if (ps.sortMode) View.GONE else View.VISIBLE
        if (ps.sortMode) {
            summaryTv?.text = "排序模式 · 拖右侧 ≡ 或长按行调整"
        } else {
            val suffix = if (manualOrders[ps.scopeKey()].orEmpty().isNotEmpty()) " · 已自定义排序" else ""
            summaryTv?.text = ps.summaryText.removeSuffix(" · 已自定义排序") + suffix
        }
        ps.adapter?.notifyDataSetChanged()
        updateEmptyView(ps)
    }

    private fun fetchOrdersFromHub(force: Boolean) {
        val ctx = context ?: return
        val hub = HubClient.get(ctx)
        if (!hub.isOnline) return
        val now = System.currentTimeMillis()
        if (!force && now - lastOrderFetchAt < 20_000L) return
        lastOrderFetchAt = now
        hub.rpc("mwAgentSessionOrderGet", JSONObject(), timeoutMs = 10_000) { res ->
            if (!isAdded || !res.isSuccess) return@rpc
            val root = res.getOrNull() ?: return@rpc
            val obj = if (root.has("orders")) root else root.optJSONObject("data") ?: root
            val orders = obj.optJSONObject("orders") ?: return@rpc
            var changed = false
            val it = orders.keys()
            while (it.hasNext()) {
                val scope = it.next()
                val arr = orders.optJSONArray(scope) ?: continue
                val ids = ArrayList<String>()
                for (i in 0 until arr.length()) arr.optString(i).takeIf { s -> s.isNotBlank() }?.let { ids.add(it) }
                persistManualOrderLocal(scope, ids)
                changed = true
            }
            if (changed) {
                for (ps in pageStates) if (!ps.sortMode) sortPageInPlace(ps)
                updateSortModeUi()
            }
        }
    }

    private fun setPinAcrossPages(sessionId: String, pinned: Boolean) {
        for (ps in pageStates) {
            val idx = ps.items.indexOfFirst { it.id == sessionId }
            if (idx >= 0) {
                ps.items[idx] = ps.items[idx].copy(pinned = pinned)
                sortPageInPlace(ps)
            }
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

        setPinAcrossPages(item.id, target)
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
                if (isAdded) loadSessions(quiet = true)
            } else {
                pinOverrides.remove(item.id)
                setPinAcrossPages(item.id, !target)
                if (isAdded) android.widget.Toast.makeText(
                    requireContext(),
                    res.exceptionOrNull()?.message?.takeIf { it.isNotBlank() } ?: "置顶设置失败，请重试",
                    android.widget.Toast.LENGTH_SHORT
                ).show()
            }
        }
    }

    private fun showNewSessionDialog() {
        val act = activity as? android.app.Activity ?: return
        com.cotton1216.agenthub.ui.NewSessionDialog.show(act) { sid, title, agentType ->
            if (!isAdded) return@show
            com.cotton1216.agenthub.render.MessageCardBuilder.setAgentType(sid, agentType)
            val intent = Intent(requireContext(), SessionDetailActivity::class.java)
            intent.putExtra("sessionId", sid)
            intent.putExtra("title", title)
            intent.putExtra("agentType", agentType)
            startActivity(intent)
            loadSessions(quiet = true)
        }
    }

    private fun openDetail(item: SessionItem) {
        com.cotton1216.agenthub.render.MessageCardBuilder.setAgentType(item.id, item.agentType)
        val intent = Intent(requireContext(), SessionDetailActivity::class.java)
        intent.putExtra("sessionId", item.id)
        intent.putExtra("title", item.title)
        intent.putExtra("agentType", item.agentType)
        intent.putExtra("cwd", item.cwd)
        startActivity(intent)
    }

    private fun loadSessions(quiet: Boolean) {
        loadPage(currentPs().index, quiet)
    }

    private fun loadPage(pageIdx: Int, quiet: Boolean) {
        if (pageIdx !in pageStates.indices) return
        val ps = pageStates[pageIdx]
        if (ps.sortMode) { ps.srl?.isRefreshing = false; return }
        ps.lastFetchAt = System.currentTimeMillis()
        val hub = HubClient.get(requireContext())
        val key = pageListKey(ps)
        if (!hub.isOnline) {
            if (ps.items.isNotEmpty() || ps.appliedKey == key) ps.summaryText = "离线中 · 显示本地缓存会话"
            else {
                tryApplyCachedList(ps, key, force = true)
                if (ps.items.isEmpty()) ps.summaryText = "离线中 · 暂无该分类缓存（连接恢复后自动刷新）"
            }
            ps.summaryReady = true
            if (isCurrentPage(ps)) summaryTv?.text = ps.summaryText
            ps.srl?.isRefreshing = false
            updateEmptyView(ps)
            return
        }
        if (key in activeFetchKeys) {
            if (!quiet) ps.srl?.isRefreshing = false
            return
        }
        if (ps.appliedKey != key) {
            val hasCache = tryApplyCachedList(ps, key, force = false)
            if (!hasCache && ps.items.isEmpty()) {
                ps.summaryText = "正在加载…"
                if (isCurrentPage(ps)) summaryTv?.text = ps.summaryText
            }
        }
        activeFetchKeys.add(key)
        val reqId = ps.lastReqId + 1
        ps.lastReqId = reqId
        val params = JSONObject()
        val q = searchInput?.text?.toString()?.trim().orEmpty()
        if (q.isNotEmpty()) params.put("query", q)
        if (ps.filterType.isNotEmpty()) params.put("agentType", ps.filterType)
        if (ps.unreadOnly) params.put("unreadOnly", true)
        params.put("hideEmpty", hideEmpty)

        hub.rpc("mwAgentSessions", params, timeoutMs = 25_000) { res ->
            activeFetchKeys.remove(key)
            ps.srl?.isRefreshing = false
            if (!isAdded) return@rpc
            val data = res.getOrNull() ?: run {
                if (pageListKey(ps) == key && ps.items.isEmpty()) {
                    ps.summaryText = "加载失败，下拉刷新或点击重试"
                    ps.summaryReady = true
                    if (isCurrentPage(ps)) summaryTv?.text = ps.summaryText
                    updateEmptyView(ps)
                }
                return@rpc
            }
            localCache?.saveList(key, data)
            if (memoryListCache.size > 24) memoryListCache.clear()
            memoryListCache[key] = data
            // 只应用到该页自己的列表：切走别的 tab 不会污染其它页；同页旧响应不覆盖新响应
            if (pageListKey(ps) != key || reqId < ps.lastReqId) return@rpc
            applyListData(ps, data)
            ps.appliedKey = key
            if (isCurrentPage(ps)) detailPrefetcher?.prefetchTop(ps.items, maxCount = 8)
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
    private val onTogglePin: (SessionItem) -> Unit,
    private val sortModeProvider: () -> Boolean = { false },
    private val onStartDrag: (RecyclerView.ViewHolder) -> Unit = {}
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
        val pinnedBg = ctx.colorRes(R.color.ah_pinned_row_bg)
        row.setBackgroundColor(if (item.pinned) pinnedBg else normalBg)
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
        // 置顶标识：仅在置顶会话的时间左侧显示一枚细线小图钉（无底色方块），普通行保持干净；置顶切换改为长按会话行
        if (item.pinned) {
            line1.addView(android.widget.ImageView(ctx).apply {
                setImageResource(R.drawable.ic_pin_small)
                imageTintList = android.content.res.ColorStateList.valueOf(ctx.colorRes(R.color.ah_muted))
                contentDescription = "已置顶"
            }, LinearLayout.LayoutParams(ctx.dp(13), ctx.dp(13)).apply {
                marginStart = ctx.dp(6)
                marginEnd = ctx.dp(2)
            })
        }
        line1.addView(TextView(ctx).apply {
            text = formatListTime(item.updatedAt)
            maxLines = 1
            textSize = 12f
            setTextColor(ctx.colorRes(R.color.ah_muted))
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            marginStart = if (item.pinned) ctx.dp(2) else ctx.dp(8)
        })
        if (sortModeProvider()) {
            val handle = TextView(ctx).apply {
                text = "≡"
                textSize = 20f
                setTypeface(typeface, Typeface.BOLD)
                setTextColor(ctx.colorRes(R.color.ah_accent))
                gravity = Gravity.CENTER
                contentDescription = "拖动排序"
                background = roundBg(ctx.colorRes(R.color.ah_surface_2), ctx.dp(8).toFloat())
                setOnTouchListener { _, ev ->
                    if (ev.actionMasked == MotionEvent.ACTION_DOWN) onStartDrag(holder)
                    true
                }
            }
            line1.addView(handle, LinearLayout.LayoutParams(ctx.dp(32), ctx.dp(32)).apply {
                marginStart = ctx.dp(2)
                marginEnd = ctx.dp(-2)
            })
        }
        content.addView(line1)

        val line2 = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        if (titleParts.branchTag != null) {
            line2.addView(rowTag(ctx, titleParts.branchTag, ctx.colorRes(R.color.ah_tag_branch_bg), ctx.colorRes(R.color.ah_tag_branch_text)))
        }
        val wsShort = WorkspaceLabel.shortName(item.cwd)
        if (wsShort.isNotEmpty()) {
            line2.addView(rowTag(ctx, wsShort, ctx.colorRes(R.color.ah_surface_2), ctx.colorRes(R.color.ah_muted)).apply {
                maxWidth = ctx.dp(136)
                ellipsize = TextUtils.TruncateAt.END
                contentDescription = "工作空间：${WorkspaceLabel.normalize(item.cwd)}"
            }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                marginStart = ctx.dp(6)
            })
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
                marginStart = if (titleParts.branchTag != null || wsShort.isNotEmpty()) ctx.dp(6) else 0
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
        row.setOnClickListener { if (!sortModeProvider()) onClick(item) }
        row.setOnLongClickListener {
            if (sortModeProvider()) return@setOnLongClickListener true
            val label = if (item.pinned) "取消置顶" else "置顶"
            android.app.AlertDialog.Builder(ctx)
                .setItems(arrayOf(label)) { _, _ -> onTogglePin(item) }
                .setNegativeButton("取消", null)
                .show()
            true
        }
    }
}
