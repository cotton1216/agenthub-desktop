package com.cotton1216.agenthub

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.fragment.app.Fragment
import com.cotton1216.agenthub.net.ConnState
import com.cotton1216.agenthub.net.HubClient
import com.cotton1216.agenthub.ui.colorRes
import com.cotton1216.agenthub.ui.dp
import com.cotton1216.agenthub.ui.makePill
import com.cotton1216.agenthub.ui.roundBg
import com.cotton1216.agenthub.ui.withAlpha
import org.json.JSONObject
import java.util.Locale

/**
 * 项目进展：把 ~/worktrees 里的工作树翻译成「需求/缺陷做到哪一步」的人话看板。
 * 只读，单一矩阵：一行一个项目，每个进度状态（在做·待合并·已完成·停滞）各一条可独立横滑的行。
 */
class BoardFragment : Fragment(), HubClient.Listener {
    private val handler = Handler(Looper.getMainLooper())
    private var board: JSONObject? = null
    private val expanded = mutableSetOf<String>()
    private val collapsedProjects = mutableSetOf<String>()
    private var selectedRepo = ""
    private var loading = false
    private var errorMsg: String? = null

    private lateinit var subLine: TextView
    private lateinit var statRow: LinearLayout
    private lateinit var contentCol: LinearLayout
    private lateinit var scrollView: ScrollView
    private val reloadRunnable = Runnable { load() }

    private val stages = listOf("doing", "review", "done", "stuck")
    private val stageTitles = mapOf("doing" to "在做", "review" to "待合并", "done" to "已完成", "stuck" to "停滞")
    private val stageHints = mapOf(
        "doing" to "手上还在改，没提交",
        "review" to "改完了，等合并进主干",
        "done" to "已并入 main/dev",
        "stuck" to "久未推进，可收尾",
    )
    private val kindTitles = mapOf("feat" to "需求", "fix" to "缺陷")
    private val ROW_PREVIEW = 24
    private val COL_HEIGHT = 430

    private fun stageColor(stage: String): Int = when (stage) {
        "doing" -> Color.parseColor("#4C8DFF")
        "review" -> Color.parseColor("#E2A33A")
        "done" -> Color.parseColor("#34B985")
        else -> Color.parseColor("#9AA3AD")
    }

    override fun onCreateView(inflater: LayoutInflater, container: ViewGroup?, savedInstanceState: Bundle?): View {
        val ctx = requireContext()
        val root = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(colorRes(R.color.ah_bg))
        }

        val bar = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(14), dp(12), dp(12), dp(6))
        }
        bar.addView(TextView(ctx).apply {
            text = "项目进展"
            textSize = 17f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(colorRes(R.color.ah_text))
        }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        bar.addView(TextView(ctx).apply {
            text = "刷新"
            textSize = 12.5f
            gravity = Gravity.CENTER
            setTextColor(colorRes(R.color.ah_accent))
            background = roundBg(colorRes(R.color.ah_surface_2), dp(8).toFloat(), colorRes(R.color.ah_line), dp(1))
            setPadding(dp(11), dp(6), dp(11), dp(6))
            setOnClickListener { if (!loading) load() }
        })
        root.addView(bar)

        subLine = TextView(ctx).apply {
            textSize = 12f
            setTextColor(colorRes(R.color.ah_muted))
            setPadding(dp(14), dp(6), dp(14), 0)
        }
        root.addView(subLine)

        statRow = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(dp(14), dp(6), dp(14), dp(6))
        }
        root.addView(statRow)

        contentCol = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(10), dp(4), dp(10), dp(28))
        }
        scrollView = ScrollView(ctx).apply { addView(contentCol) }
        root.addView(scrollView, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))

        return root
    }

    override fun onResume() {
        super.onResume()
        HubClient.get(requireContext()).addListener(this)
        if (board == null) load() else render()
    }

    override fun onPause() {
        super.onPause()
        HubClient.get(requireContext()).removeListener(this)
        handler.removeCallbacks(reloadRunnable)
    }

    private fun load() {
        val hub = HubClient.get(requireContext())
        if (!hub.isOnline) {
            board = null
            errorMsg = "桌面端离线，请在桌面端运行 Compere 后重试"
            render()
            return
        }
        loading = true
        errorMsg = null
        render()
        hub.rpc("mwWorktreeBoard", JSONObject(), timeoutMs = 40_000) { res ->
            handler.post {
                loading = false
                val data = res.getOrNull()
                if (data == null) {
                    errorMsg = res.exceptionOrNull()?.message ?: "读取失败"
                } else {
                    board = data
                    errorMsg = null
                }
                render()
            }
        }
    }

    private fun items(): List<JSONObject> {
        val b = board ?: return emptyList()
        val stagesObj = b.optJSONObject("stages") ?: return emptyList()
        val out = mutableListOf<JSONObject>()
        for (s in stages) {
            val arr = stagesObj.optJSONArray(s) ?: continue
            for (i in 0 until arr.length()) {
                val it = arr.optJSONObject(i) ?: continue
                if (hasWork(it)) out.add(it)
            }
        }
        return out
    }

    private fun hasWork(item: JSONObject): Boolean {
        if (item.optInt("dirty", 0) > 0 || item.optInt("own", 0) > 0) return true
        val arr = item.optJSONArray("subjects") ?: return false
        for (i in 0 until arr.length()) {
            val text = arr.optString(i).trim()
            if (text.isEmpty()) continue
            if (!Regex("^(initial commit|orphan|root commit)$", RegexOption.IGNORE_CASE).matches(text)) return true
        }
        return false
    }

    private fun render() {
        val ctx = context ?: return
        val b = board
        val list = items()
        subLine.text = when {
            loading && b == null -> "读取中…"
            b == null -> "—"
            else -> {
                val week = b.optJSONObject("stats")?.optInt("weekCommits", 0) ?: 0
                "${list.size} 项在办 · 共 ${b.optInt("total", 0)} 个工作树 · 本周 $week 次提交"
            }
        }

        statRow.removeAllViews()
        if (b != null) {
            for (s in stages) {
                val n = list.count { it.optString("stage") == s }
                val pill = TextView(ctx).apply {
                    text = "${stageTitles[s]} $n"
                    textSize = 11.5f
                    setTypeface(typeface, Typeface.BOLD)
                    setTextColor(stageColor(s))
                    background = roundBg(withAlpha(stageColor(s), 26), dp(10).toFloat(), withAlpha(stageColor(s), 110), dp(1))
                    setPadding(dp(9), dp(3), dp(9), dp(3))
                }
                statRow.addView(pill, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    rightMargin = dp(6)
                })
            }
        }

        contentCol.removeAllViews()
        if (errorMsg != null) {
            contentCol.addView(TextView(ctx).apply {
                text = errorMsg
                textSize = 13f
                gravity = Gravity.CENTER
                setTextColor(colorRes(R.color.ah_muted))
                setPadding(0, dp(50), 0, 0)
            })
            return
        }
        if (b == null) {
            if (loading) contentCol.addView(TextView(ctx).apply {
                text = "正在读取工作树进展…"
                textSize = 13f
                gravity = Gravity.CENTER
                setTextColor(colorRes(R.color.ah_muted))
                setPadding(0, dp(50), 0, 0)
            })
            return
        }
        renderMatrixView(ctx, list)
    }

    // ---- 项目×状态矩阵：一行一个项目，每个进度状态一条独立横滑行 ----
    private fun renderMatrixView(ctx: Context, list: List<JSONObject>) {
        val groups = LinkedHashMap<String, MutableList<JSONObject>>()
        for (item in list) {
            val repo = item.optString("repo").ifEmpty { "其它" }
            groups.getOrPut(repo) { mutableListOf() }.add(item)
        }
        val ordered = groups.entries
            .onEach { (_, items) ->
                items.sortWith(compareByDescending<JSONObject> { it.optInt("weekCommits", 0) }.thenByDescending { it.optLong("lastCommit", 0) })
            }
            .map { it.key to it.value }
            .sortedWith(
                compareByDescending<Pair<String, MutableList<JSONObject>>> { (_, items) -> items.sumOf { it.optInt("weekCommits", 0) } }
                    .thenByDescending { (_, items) -> items.maxOfOrNull { it.optLong("lastCommit", 0) } ?: 0L }
            )

        if (ordered.isEmpty()) {
            contentCol.addView(TextView(ctx).apply {
                text = "暂无在办事项"
                textSize = 13f
                gravity = Gravity.CENTER
                setTextColor(colorRes(R.color.ah_muted))
                setPadding(0, dp(50), 0, 0)
            })
            return
        }
        if (ordered.none { it.first == selectedRepo }) selectedRepo = ordered.first().first

        // 顶部项目 Tab：一个项目一个页签，下方只展示选中项目的四条状态行
        val tabTrack = LinearLayout(ctx).apply { orientation = LinearLayout.HORIZONTAL }
        for ((repo, items) in ordered) {
            val on = repo == selectedRepo
            tabTrack.addView(TextView(ctx).apply {
                text = "$repo ${items.size}"
                textSize = 12f
                setTypeface(typeface, if (on) Typeface.BOLD else Typeface.NORMAL)
                setTextColor(if (on) colorRes(R.color.ah_text) else colorRes(R.color.ah_muted))
                background = roundBg(
                    if (on) withAlpha(colorRes(R.color.ah_accent), 34) else colorRes(R.color.ah_surface),
                    dp(14).toFloat(),
                    if (on) withAlpha(colorRes(R.color.ah_accent), 150) else colorRes(R.color.ah_line),
                    dp(1),
                )
                setPadding(dp(11), dp(6), dp(11), dp(6))
                isClickable = true
                setOnClickListener {
                    if (selectedRepo == repo) return@setOnClickListener
                    selectedRepo = repo
                    render()
                }
            }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { rightMargin = dp(6) })
        }
        val tabsScroll = HorizontalScrollView(ctx).apply {
            isHorizontalScrollBarEnabled = false
            clipToPadding = false
            addView(tabTrack)
        }
        contentCol.addView(tabsScroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = dp(9) })

        for ((repo, items) in ordered.filter { it.first == selectedRepo }) {
            val week = items.sumOf { it.optInt("weekCommits", 0) }
            val box = LinearLayout(ctx).apply {
                orientation = LinearLayout.VERTICAL
                background = roundBg(withAlpha(colorRes(R.color.ah_surface), 0xE6), dp(14).toFloat(), colorRes(R.color.ah_line), dp(1))
                clipToOutline = true
            }
            val isCollapsed = collapsedProjects.contains(repo)
            val head = LinearLayout(ctx).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(dp(11), dp(9), dp(11), dp(8))
                isClickable = true
                setOnClickListener {
                    if (collapsedProjects.contains(repo)) collapsedProjects.remove(repo) else collapsedProjects.add(repo)
                    render()
                }
            }
            val titleRow = LinearLayout(ctx).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
            }
            titleRow.addView(TextView(ctx).apply {
                text = if (isCollapsed) "▸ " else "▾ "
                textSize = 11f
                setTextColor(colorRes(R.color.ah_muted))
            })
            titleRow.addView(TextView(ctx).apply {
                text = repo
                textSize = 13.5f
                setTypeface(typeface, Typeface.BOLD)
                setTextColor(colorRes(R.color.ah_text))
            })
            titleRow.addView(TextView(ctx).apply {
                text = "  本周 $week 次提交 · 共 ${items.size} 项"
                textSize = 11f
                setTextColor(colorRes(R.color.ah_muted))
            }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            head.addView(titleRow)

            val badges = LinearLayout(ctx).apply { orientation = LinearLayout.HORIZONTAL }
            for (st in stages) {
                val n = items.count { it.optString("stage") == st }
                val c = stageColor(st)
                badges.addView(TextView(ctx).apply {
                    text = "${stageTitles[st]} $n"
                    textSize = 10.5f
                    setTextColor(if (n == 0) withAlpha(c, 0x66) else c)
                    background = roundBg(withAlpha(c, if (n == 0) 10 else 26), dp(9).toFloat(), withAlpha(c, if (n == 0) 44 else 110), dp(1))
                    setPadding(dp(7), dp(2), dp(7), dp(2))
                }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    rightMargin = dp(5)
                    topMargin = dp(6)
                })
            }
            head.addView(badges)
            box.addView(head, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))

            if (isCollapsed) {
                contentCol.addView(box, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = dp(10) })
                continue
            }
            val colRow = LinearLayout(ctx).apply {
                orientation = LinearLayout.HORIZONTAL
                setPadding(dp(10), dp(2), dp(10), dp(10))
            }
            for (st in stages) {
                val col = items
                    .filter { it.optString("stage") == st }
                    .sortedWith(compareByDescending<JSONObject> { it.optInt("weekCommits", 0) }.thenByDescending { it.optLong("lastCommit", 0) })
                colRow.addView(stageColumn(ctx, repo, st, col), LinearLayout.LayoutParams(dp(252), ViewGroup.LayoutParams.WRAP_CONTENT).apply { rightMargin = dp(8) })
            }
            val colScroll = HorizontalScrollView(ctx).apply {
                isHorizontalScrollBarEnabled = false
                clipToPadding = false
                addView(colRow)
            }
            box.addView(colScroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
            contentCol.addView(box, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = dp(10) })
        }
    }

    /** 一个状态列：列内卡片纵向独立滚动，四列横向并排 */
    private fun stageColumn(ctx: Context, repo: String, stage: String, list: List<JSONObject>): View {
        val color = stageColor(stage)
        val col = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            background = roundBg(withAlpha(color, 12), dp(12).toFloat(), withAlpha(color, 64), dp(1))
            clipToOutline = true
        }
        val head = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(10), dp(8), dp(10), dp(6))
        }
        head.addView(View(ctx).apply {
            background = roundBg(color, dp(4).toFloat())
        }, LinearLayout.LayoutParams(dp(7), dp(7)).apply { rightMargin = dp(5) })
        head.addView(TextView(ctx).apply {
            text = stageTitles[stage] ?: "事项"
            textSize = 12.5f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(if (list.isEmpty()) colorRes(R.color.ah_muted) else colorRes(R.color.ah_text))
        })
        head.addView(TextView(ctx).apply {
            text = "  ${list.size}"
            textSize = 11f
            setTextColor(colorRes(R.color.ah_muted))
        })
        col.addView(head)

        if (list.isEmpty()) {
            col.addView(TextView(ctx).apply {
                text = "暂无"
                textSize = 11f
                setTextColor(colorRes(R.color.ah_muted))
                setPadding(dp(11), dp(2), dp(10), dp(12))
            })
            // 空列也占满列高，四列底部对齐
            col.addView(View(ctx), LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(COL_HEIGHT)))
            return col
        }

        val inner = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(7), 0, dp(7), dp(8))
        }
        val key = "col:$repo:$stage"
        val visible = if (expanded.contains(key)) list else list.take(ROW_PREVIEW)
        for (item in visible) {
            inner.addView(card(ctx, item, hideStage = true), LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = dp(7) })
        }
        if (list.size > visible.size) {
            inner.addView(moreBtn(ctx, "＋ 还有 ${list.size - visible.size} 项") { expanded.add(key); render() })
        } else if (expanded.contains(key) && list.size > ROW_PREVIEW) {
            inner.addView(moreBtn(ctx, "收起") { expanded.remove(key); render() })
        }
        val scroll = ScrollView(ctx).apply {
            isVerticalScrollBarEnabled = false
            addView(inner)
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(COL_HEIGHT))
        }
        col.addView(scroll)
        return col
    }

    private fun moreBtn(ctx: Context, label: String, onClick: () -> Unit): View = TextView(ctx).apply {
        text = label
        textSize = 12f
        gravity = Gravity.CENTER
        setTextColor(colorRes(R.color.ah_accent))
        background = roundBg(colorRes(R.color.ah_surface_2), dp(9).toFloat())
        setPadding(dp(8), dp(7), dp(8), dp(7))
        setOnClickListener { onClick() }
        layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(7) }
    }

    private fun cleanSubject(text: String): String =
        text.replace(
            Regex(
                "^(feat|fix|hotfix|bugfix|feature|docs|chore|refactor|test|ci|build|style|perf|release)(\\([^)]*\\))?[:：]\\s*",
                RegexOption.IGNORE_CASE,
            ),
            "",
        ).trim()

    /** 卡片标题：优先取最新一条 feat/fix 提交（中文人话），退化到任意提交，再退化到 feature 名 */
    private fun headline(item: JSONObject): String {
        val arr = item.optJSONArray("subjects")
        if (arr != null && arr.length() > 0) {
            val raw = (0 until arr.length()).map { arr.optString(it) }
            val cleaned = raw.map { cleanSubject(it) }
            val preferredIdx = raw.indexOfFirst { Regex("^(feat|fix)", RegexOption.IGNORE_CASE).containsMatchIn(it.trim()) }
            val preferred = if (preferredIdx >= 0) cleaned.getOrNull(preferredIdx).orEmpty() else ""
            val text = preferred.ifEmpty { cleaned.firstOrNull { it.isNotEmpty() }.orEmpty() }
            if (text.isNotEmpty()) return if (text.length > 64) text.take(64) + "…" else text
        }
        val fallback = item.optString("title").ifEmpty { item.optString("latestSubject") }
        return fallback.ifEmpty { "未命名事项" }
    }

    private fun card(ctx: Context, item: JSONObject, hideStage: Boolean = false): View {
        val stage = item.optString("stage").ifEmpty { "doing" }
        val color = stageColor(stage)
        val title = headline(item)
        val kind = kindTitles[item.optString("kind")] ?: ""
        val repoShort = if (hideStage) {
            val f = item.optString("feature").ifEmpty { item.optString("repoShort") }
            if (f.length > 16) f.take(16) + "…" else f
        } else item.optString("repoShort")
        val reason = if (item.optString("stage") == "review") {
            if (item.optInt("ahead", 0) > 0) "还没推到远端" else "等合并进主干"
        } else if (item.optString("stage") == "doing") "有改动没提交" else ""

        val card = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            background = roundBg(withAlpha(colorRes(R.color.ah_surface_2), 0xF2), dp(11).toFloat(), withAlpha(color, 80), dp(1))
            setPadding(dp(10), dp(8), dp(10), dp(9))
            isClickable = true
            setOnClickListener {
                val path = item.optString("path")
                if (path.isEmpty()) {
                    Toast.makeText(ctx, "没有路径", Toast.LENGTH_SHORT).show()
                } else {
                    val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                    cm.setPrimaryClip(ClipData.newPlainText("path", path))
                    Toast.makeText(ctx, "已复制路径：$path", Toast.LENGTH_SHORT).show()
                }
            }
        }

        val top = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        if (!hideStage) {
            top.addView(ctx.makePill(stageTitles[stage] ?: "事项", withAlpha(color, 34), color), LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { rightMargin = dp(5) })
        }
        if (kind.isNotEmpty()) {
            val kColor = if (item.optString("kind") == "fix") Color.parseColor("#E5484D") else Color.parseColor("#8B5CF6")
            top.addView(ctx.makePill(kind, withAlpha(kColor, 30), kColor), LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { rightMargin = dp(5) })
        }
        if (repoShort.isNotEmpty()) {
            top.addView(TextView(ctx).apply {
                text = repoShort
                textSize = 10.5f
                setTextColor(colorRes(R.color.ah_muted))
                gravity = Gravity.END
            }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { gravity = Gravity.END })
        }
        card.addView(top)

        card.addView(TextView(ctx).apply {
            text = title
            textSize = 13.5f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(colorRes(R.color.ah_text))
            maxLines = 2
            ellipsize = android.text.TextUtils.TruncateAt.END
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(6) })

        val meta = buildList {
            val rel = relative(item.optLong("lastCommit", 0))
            if (rel.isNotEmpty()) add(rel)
            val week = item.optInt("weekCommits", 0)
            if (week > 0) add("本周 $week 次提交")
            if (reason.isNotEmpty()) add(reason)
        }.joinToString("  ·  ")
        if (meta.isNotEmpty()) card.addView(TextView(ctx).apply {
            text = meta
            textSize = 11.5f
            setTextColor(colorRes(R.color.ah_muted))
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(5) })

        return card
    }

    private fun relative(ts: Long): String {
        var n = ts
        if (n <= 0) return ""
        if (n < 1_000_000_000_000L) n *= 1000
        val diff = (System.currentTimeMillis() - n).coerceAtLeast(0)
        val mins = diff / 60_000
        return when {
            diff < 60_000 -> "刚刚"
            mins < 60 -> "$mins 分钟前"
            mins < 60 * 24 -> "${mins / 60} 小时前"
            mins < 60 * 24 * 45 -> "${mins / (60 * 24)} 天前"
            else -> "${mins / (60 * 24 * 30)} 个月前"
        }
    }

    override fun onStateChanged(state: ConnState, detail: String) {
        if (state == ConnState.ONLINE && board == null) handler.post { load() }
    }

    override fun onDataChanged(reason: String) {
        // 工作树看板不跟随会话消息刷新，避免无谓的整盘扫描
    }
}
