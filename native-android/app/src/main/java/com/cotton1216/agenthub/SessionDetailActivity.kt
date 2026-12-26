package com.cotton1216.agenthub

import android.graphics.Color
import android.graphics.Typeface
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.widget.NestedScrollView
import com.cotton1216.agenthub.model.MessageItem
import com.cotton1216.agenthub.net.HubClient
import com.cotton1216.agenthub.render.MessageCardBuilder
import com.cotton1216.agenthub.ui.*
import org.json.JSONObject
import java.util.UUID

class SessionDetailActivity : AppCompatActivity(), HubClient.Listener {

    private val handler = Handler(Looper.getMainLooper())
    private lateinit var sessionId: String
    private var agentType: String = "agent"
    private var titleText: String = ""
    private var pinned = false
    private var sending = false
    private var openedTriggered = false

    private lateinit var titleTv: TextView
    private lateinit var pinTv: TextView
    private lateinit var messagesCol: LinearLayout
    private lateinit var scrollView: NestedScrollView
    private lateinit var inputEt: EditText
    private lateinit var sendBtn: TextView
    private lateinit var interruptBtn: TextView
    private lateinit var stateBarTv: TextView

    private val pollRunnable = object : Runnable {
        override fun run() {
            loadDetail(scrollBottom = false, quiet = true)
            scheduleNextPoll()
        }
    }

    private val eventReload = Runnable { loadDetail(scrollBottom = true, quiet = true) }
    private val firstScrollRunnable = Runnable {
        scrollView.post { scrollView.fullScroll(View.FOCUS_DOWN) }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        sessionId = intent.getStringExtra("sessionId").orEmpty()
        titleText = intent.getStringExtra("title") ?: "会话详情"
        agentType = intent.getStringExtra("agentType") ?: "agent"
        MessageCardBuilder.setAgentType(sessionId, agentType)

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(colorRes(R.color.ah_bg))
        }

        // 顶部单行：返回 + 类型胶囊（在前）+ 标题 + 置顶（不放消息数）
        val header = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(8), dp(8), dp(10), dp(8))
            setBackgroundColor(colorRes(R.color.ah_surface))
        }
        header.addView(TextView(this).apply {
            text = "‹"
            textSize = 28f
            gravity = Gravity.CENTER
            setTextColor(colorRes(R.color.ah_text))
            setOnClickListener { finish() }
        }, LinearLayout.LayoutParams(dp(36), ViewGroup.LayoutParams.WRAP_CONTENT))

        header.addView(typePillView())

        titleTv = TextView(this).apply {
            text = titleText
            textSize = 13.5f
            setTypeface(typeface, Typeface.BOLD)
            setSingleLine(true)
            ellipsize = android.text.TextUtils.TruncateAt.END
            setTextColor(colorRes(R.color.ah_text))
            gravity = Gravity.CENTER_VERTICAL
        }
        header.addView(titleTv, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
            marginStart = dp(4); marginEnd = dp(4)
        })

        pinTv = TextView(this).apply {
            textSize = 12f
            setTextColor(colorRes(R.color.ah_accent))
            setPadding(dp(8), dp(5), dp(8), dp(5))
            setBackground(roundBg(colorRes(R.color.ah_surface_2), dp(8).toFloat()))
            setOnClickListener { togglePin() }
        }
        updatePinText()
        header.addView(pinTv)
        root.addView(header)

        stateBarTv = TextView(this).apply {
            textSize = 11.5f
            setTextColor(colorRes(R.color.ah_muted))
            setPadding(dp(14), dp(4), dp(14), dp(4))
            text = "正在加载会话…"
        }
        root.addView(stateBarTv)

        // 消息滚动区
        scrollView = NestedScrollView(this)
        messagesCol = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(8), dp(4), dp(8), dp(14))
        }
        scrollView.addView(messagesCol)
        root.addView(scrollView, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))

        // 底部输入栏
        val composer = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.BOTTOM
            setPadding(dp(10), dp(8), dp(10), dp(10))
            setBackgroundColor(colorRes(R.color.ah_surface))
        }
        inputEt = EditText(this).apply {
            hint = "给这个 ${agentLabel(agentType)} 会话发消息…"
            textSize = 14f
            minLines = 1
            maxLines = 4
            setTextColor(colorRes(R.color.ah_text))
            setHintTextColor(colorRes(R.color.ah_muted))
            setPadding(dp(12), dp(10), dp(12), dp(10))
            background = roundBg(colorRes(R.color.ah_bg), dp(10).toFloat(), colorRes(R.color.ah_line), dp(1))
        }
        composer.addView(inputEt, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginEnd = dp(8) })

        interruptBtn = TextView(this).apply {
            text = "打断"
            textSize = 14f
            gravity = Gravity.CENTER
            setTextColor(Color.WHITE)
            background = roundBg(Color.parseColor("#EF4444"), dp(10).toFloat())
            setPadding(dp(12), dp(11), dp(12), dp(11))
            visibility = View.GONE
            setOnClickListener { interruptTurn() }
        }
        composer.addView(interruptBtn, layoutParams().apply { marginEnd = dp(6) })

        sendBtn = TextView(this).apply {
            text = "发送"
            textSize = 14f
            setTypeface(typeface, Typeface.BOLD)
            gravity = Gravity.CENTER
            setTextColor(Color.WHITE)
            background = roundBg(colorRes(R.color.ah_accent), dp(10).toFloat())
            setPadding(dp(16), dp(11), dp(16), dp(11))
            setOnClickListener { sendMessage() }
        }
        composer.addView(sendBtn)
        root.addView(composer)

        setContentView(root)
    }

    private fun typePillView(): View {
        val (dot, txt) = agentPillColors(agentType)
        return makePill(agentLabel(agentType), withAlpha(dot, 34), txt).also {
            it.layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                marginEnd = dp(4)
            }
        }
    }

    private fun updatePinText() {
        pinTv.text = if (pinned) "已置顶" else "置顶"
    }

    private fun togglePin() {
        val hub = HubClient.get(this)
        hub.rpc("mwAgentSessionPin", JSONObject().put("id", sessionId).put("pinned", !pinned)) { res ->
            if (res.isSuccess) { pinned = !pinned; updatePinText() }
            else Toast.makeText(this, res.exceptionOrNull()?.message ?: "操作失败", Toast.LENGTH_SHORT).show()
        }
    }

    override fun onResume() {
        super.onResume()
        HubClient.get(this).addListener(this)
        loadDetail(scrollBottom = true, quiet = false)
        scheduleNextPoll()
    }

    override fun onPause() {
        HubClient.get(this).removeListener(this)
        handler.removeCallbacks(pollRunnable)
        handler.removeCallbacks(eventReload)
        super.onPause()
    }

    private fun scheduleNextPoll() {
        handler.removeCallbacks(pollRunnable)
        handler.postDelayed(pollRunnable, if (sending) 1200 else 4000)
    }

    private fun loadDetail(scrollBottom: Boolean, quiet: Boolean) {
        val hub = HubClient.get(this)
        if (!hub.isOnline) {
            stateBarTv.text = "连接未就绪，等待重连…"
            return
        }
        hub.rpc("mwAgentSession", JSONObject().put("id", sessionId), timeoutMs = 25_000) { res ->
            val data = res.getOrNull() ?: run {
                if (!quiet) stateBarTv.text = res.exceptionOrNull()?.message ?: "加载失败"
                return@rpc
            }
            val session = data.optJSONObject("session")
            if (session != null) {
                titleTv.text = session.optString("title").ifEmpty { titleText }
                val newType = session.optString("agent_type", agentType)
                if (newType != agentType) {
                    agentType = newType
                    MessageCardBuilder.setAgentType(sessionId, agentType)
                }
                pinned = session.optInt("pinned", 0) == 1 || session.optBoolean("pinned", false)
                updatePinText()
            }

            val arr = data.optJSONArray("messages")
            val list = mutableListOf<MessageItem>()
            if (arr != null) {
                for (i in 0 until arr.length()) list.add(MessageItem.fromJson(arr.optJSONObject(i)))
            }

            // 豆包首次本地无缓存自动导出一次
            if (agentType == "doubao" && list.isEmpty() && !openedTriggered) {
                openedTriggered = true
                hub.rpc("mwAgentSessionOpen", JSONObject().put("id", sessionId), timeoutMs = 120_000) {
                    loadDetail(scrollBottom = true, quiet = true)
                }
            }

            val running = list.any { it.isRunningProgress } || sending
            stateBarTv.text = when {
                sending -> "消息发送中，回复实时同步…"
                running -> "正在执行，可在下方打断…"
                else -> ""
            }
            updateButtons(running)

            // 记录滚动位置：若之前接近底部且自动刷新则保持贴底
            val atBottom = !scrollView.canScrollVertically(1) || scrollBottom
            messagesCol.removeAllViews()
            if (list.isEmpty()) {
                messagesCol.addView(TextView(this).apply {
                    text = "暂无消息"
                    textSize = 14f
                    gravity = Gravity.CENTER
                    setTextColor(colorRes(R.color.ah_muted))
                    setPadding(0, dp(50), 0, 0)
                })
            } else {
                for (m in list) {
                    messagesCol.addView(MessageCardBuilder.build(this, sessionId, m) {})
                }
            }
            if (atBottom) handler.post(firstScrollRunnable)

            hub.rpc("mwAgentSessionMarkRead", JSONObject().put("id", sessionId), timeoutMs = 10_000) {}
        }
    }

    private fun updateButtons(running: Boolean) {
        sendBtn.isEnabled = !running
        sendBtn.alpha = if (running) 0.55f else 1f
        interruptBtn.visibility = if (running) View.VISIBLE else View.GONE
    }

    private fun sendMessage() {
        val body = inputEt.text.toString().trim()
        if (body.isEmpty()) return
        if (sending) return
        val hub = HubClient.get(this)
        if (!hub.isOnline) {
            Toast.makeText(this, "连接未就绪，请稍候重试", Toast.LENGTH_SHORT).show()
            return
        }
        sending = true
        inputEt.setText("")
        updateButtons(true)
        stateBarTv.text = "消息发送中，回复实时同步…"
        scheduleNextPoll()

        val clientMsgId = UUID.randomUUID().toString()
        hub.rpc("mwAgentSessionSend", JSONObject().put("id", sessionId).put("body", body).put("clientMsgId", clientMsgId), timeoutMs = 15 * 60_000) { res ->
            sending = false
            updateButtons(false)
            scheduleNextPoll()
            res.onFailure {
                Toast.makeText(this, "发送失败：${it.message ?: "未知错误"}", Toast.LENGTH_LONG).show()
            }
            loadDetail(scrollBottom = true, quiet = true)
        }
    }

    private fun interruptTurn() {
        HubClient.get(this).rpc("mwAgentSessionInterrupt", JSONObject().put("id", sessionId), timeoutMs = 15_000) { res ->
            Toast.makeText(this, if (res.isSuccess) "已发送打断指令" else (res.exceptionOrNull()?.message ?: "打断失败"), Toast.LENGTH_SHORT).show()
            handler.postDelayed({ loadDetail(scrollBottom = false, quiet = true) }, 500)
        }
    }

    override fun onStateChanged(state: com.cotton1216.agenthub.net.ConnState, detail: String) {
        if (state == com.cotton1216.agenthub.net.ConnState.ONLINE) loadDetail(scrollBottom = true, quiet = true)
    }

    override fun onDataChanged(reason: String) {
        handler.removeCallbacks(eventReload)
        handler.postDelayed(eventReload, 600)
    }
}
