package com.cotton1216.agenthub

import android.app.AlertDialog
import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import android.util.Base64
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.widget.NestedScrollView
import com.cotton1216.agenthub.model.MessageItem
import com.cotton1216.agenthub.net.HubClient
import com.cotton1216.agenthub.render.MessageCardBuilder
import com.cotton1216.agenthub.ui.*
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

private data class PendingFile(val localFile: File, val name: String, val size: Long, val mime: String)

class SessionDetailActivity : AppCompatActivity(), HubClient.Listener {

    private val handler = Handler(Looper.getMainLooper())
    private lateinit var sessionId: String
    private var agentType: String = "agent"
    private var titleText: String = ""
    private var pinned = false
    private var sending = false
    private var uploading = false
    private var openedTriggered = false

    private lateinit var titleTv: TextView
    private lateinit var pinTv: TextView
    private lateinit var messagesCol: LinearLayout
    private lateinit var scrollView: NestedScrollView
    private lateinit var inputEt: EditText
    private lateinit var sendBtn: TextView
    private lateinit var interruptBtn: TextView
    private lateinit var stateBarTv: TextView
    private lateinit var pendingBar: HorizontalScrollView
    private lateinit var pendingRow: LinearLayout
    private lateinit var headerView: LinearLayout
    private lateinit var composerWrap: LinearLayout

    private val pendingFiles = mutableListOf<PendingFile>()
    private val MAX_FILE_BYTES = 30L * 1024L * 1024L
    private val CHUNK_BYTES = 512 * 1024

    private val pickImages = registerForActivityResult(ActivityResultContracts.GetMultipleContents()) { uris ->
        if (!uris.isNullOrEmpty()) prepareAttachments(uris)
    }
    private val pickFiles = registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        if (!uris.isNullOrEmpty()) prepareAttachments(uris)
    }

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

        // 顶部单行：返回 + 类型胶囊（在前）+ 标题 + 置顶
        headerView = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(8), dp(8), dp(10), dp(8))
            setBackgroundColor(colorRes(R.color.ah_surface))
        }
        headerView.addView(TextView(this).apply {
            text = "‹"
            textSize = 28f
            gravity = Gravity.CENTER
            setTextColor(colorRes(R.color.ah_text))
            setOnClickListener { finish() }
        }, LinearLayout.LayoutParams(dp(36), ViewGroup.LayoutParams.WRAP_CONTENT))

        headerView.addView(typePillView())

        titleTv = TextView(this).apply {
            text = titleText
            textSize = 13.5f
            setTypeface(typeface, Typeface.BOLD)
            setSingleLine(true)
            ellipsize = android.text.TextUtils.TruncateAt.END
            setTextColor(colorRes(R.color.ah_text))
            gravity = Gravity.CENTER_VERTICAL
        }
        headerView.addView(titleTv, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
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
        headerView.addView(pinTv)
        root.addView(headerView)

        stateBarTv = TextView(this).apply {
            textSize = 11.5f
            minHeight = dp(26)
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
            gravity = Gravity.CENTER_VERTICAL
            setTextColor(colorRes(R.color.ah_muted))
            setPadding(dp(14), 0, dp(14), 0)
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

        // 底部：待发送附件预览条 + 输入栏（含「＋」附件按钮）
        composerWrap = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(colorRes(R.color.ah_surface))
        }
        pendingRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(dp(10), dp(8), dp(10), 0)
        }
        pendingBar = HorizontalScrollView(this).apply {
            isHorizontalScrollBarEnabled = false
            visibility = View.GONE
            addView(pendingRow)
        }
        composerWrap.addView(pendingBar, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))

        val composer = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.BOTTOM
            setPadding(dp(10), dp(8), dp(10), dp(10))
        }

        composer.addView(TextView(this).apply {
            text = "＋"
            textSize = 22f
            gravity = Gravity.CENTER
            setTextColor(colorRes(R.color.ah_text))
            background = roundBg(colorRes(R.color.ah_bg), dp(22).toFloat(), colorRes(R.color.ah_line), dp(1))
            setOnClickListener { showAttachMenu() }
        }, LinearLayout.LayoutParams(dp(40), dp(40)).apply { marginEnd = dp(8); bottomMargin = dp(1) })

        inputEt = EditText(this).apply {
            hint = "给 ${agentLabel(agentType)} 发消息或点 ＋ 发文件…"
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
        composerWrap.addView(composer)
        root.addView(composerWrap)

        setContentView(root)
        WindowCompat.getInsetsController(window, root).isAppearanceLightStatusBars = !isNight()
        ViewCompat.setOnApplyWindowInsetsListener(root) { _, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            headerView.setPadding(dp(8), dp(8) + bars.top, dp(10), dp(8))
            // adjustNothing 下窗口不缩放，直接用 translationY 将整条输入栏平移到键盘正上方（不改变布局高度，杜绝 LinearLayout 测量挤压）
            composerWrap.setPadding(0, 0, 0, if (ime.bottom > 0) 0 else bars.bottom)
            composerWrap.translationY = -ime.bottom.toFloat()
            scrollView.clipToPadding = false
            val composerH = maxOf(composerWrap.height, dp(72))
            val bottomPad = if (ime.bottom > 0) ime.bottom + composerH + dp(8) else 0
            scrollView.setPadding(0, 0, 0, bottomPad)
            if (ime.bottom > 0) {
                scrollView.post { scrollView.fullScroll(View.FOCUS_DOWN) }
            }
            insets
        }
        ViewCompat.requestApplyInsets(root)
    }

    private fun showAttachMenu() {
        AlertDialog.Builder(this)
            .setTitle("发送附件（已支持图片、PDF、表格、PPT 等）")
            .setItems(arrayOf("选择图片（可多选）", "选择文件（文档 / PDF / Excel / PPT 等）")) { _, which ->
                if (which == 0) pickImages.launch("image/*") else pickFiles.launch(arrayOf("*/*"))
            }
            .setNegativeButton("取消", null)
            .show()
    }

    private fun prepareAttachments(uris: List<Uri>) {
        if (pendingFiles.size + uris.size > 9) {
            Toast.makeText(this, "一次最多发送 9 个附件", Toast.LENGTH_SHORT).show()
        }
        val toAdd = uris.take((9 - pendingFiles.size).coerceAtLeast(0))
        if (toAdd.isEmpty()) return
        Toast.makeText(this, "正在读取附件…", Toast.LENGTH_SHORT).show()
        Thread {
            val added = mutableListOf<PendingFile>()
            val errors = mutableListOf<String>()
            val cacheDir = File(cacheDir, "picked").apply { mkdirs() }
            for (uri in toAdd) {
                try {
                    val name = queryDisplayName(uri)
                    val mime = contentResolver.getType(uri).orEmpty().ifEmpty { guessMime(name) }
                    val target = File(cacheDir, "${UUID.randomUUID().toString().take(8)}-$name")
                    var copied = 0L
                    contentResolver.openInputStream(uri)?.use { ins ->
                        FileOutputStream(target).use { out ->
                            val buf = ByteArray(64 * 1024)
                            var n = ins.read(buf)
                            while (n > 0) {
                                out.write(buf, 0, n)
                                copied += n
                                if (copied > MAX_FILE_BYTES) throw IllegalArgumentException("超过 30MB 上限")
                                n = ins.read(buf)
                            }
                        }
                    } ?: throw IllegalStateException("无法读取文件流")
                    if (copied <= 0) throw IllegalStateException("文件为空")
                    added.add(PendingFile(target, name, copied, mime))
                } catch (e: Exception) {
                    errors.add("${uri.lastPathSegment?.takeLast(16) ?: "文件"}: ${e.message ?: "读取失败"}")
                }
            }
            runOnUiThread {
                pendingFiles.addAll(added)
                renderPendingBar()
                errors.firstOrNull()?.let { Toast.makeText(this, "部分文件未添加：$it（限 30MB 内）", Toast.LENGTH_LONG).show() }
            }
        }.start()
    }

    private fun queryDisplayName(uri: Uri): String {
        var name = ""
        try {
            contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
                if (c.moveToFirst()) name = c.getString(0).orEmpty()
            }
        } catch (_: Exception) {}
        name = File(name.replace('\\', '/')).name.trim()
        if (name.isEmpty() || name.startsWith("image:")) name = "图片-${System.currentTimeMillis()}.jpg"
        return name.take(120)
    }

    private fun guessMime(name: String): String = when (name.substringAfterLast('.', "").lowercase()) {
        "pdf" -> "application/pdf"
        "doc" -> "application/msword"
        "docx" -> "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        "xls" -> "application/vnd.ms-excel"
        "xlsx" -> "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        "csv" -> "text/csv"
        "ppt" -> "application/vnd.ms-powerpoint"
        "pptx" -> "application/vnd.openxmlformats-officedocument.presentationml.presentation"
        "zip" -> "application/zip"
        "txt", "md" -> "text/plain"
        "png" -> "image/png"
        "jpg", "jpeg" -> "image/jpeg"
        "webp" -> "image/webp"
        else -> "application/octet-stream"
    }

    private fun renderPendingBar() {
        pendingRow.removeAllViews()
        pendingBar.visibility = if (pendingFiles.isEmpty()) View.GONE else View.VISIBLE
        pendingFiles.forEachIndexed { idx, pf ->
            val itemBox = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                background = roundBg(colorRes(R.color.ah_bg), dp(8).toFloat(), colorRes(R.color.ah_line), dp(1))
                setPadding(dp(8), dp(6), dp(6), dp(6))
            }
            val (tag, _, _) = fileBadgeStyle(pf.name)
            itemBox.addView(TextView(this).apply {
                text = tag; textSize = 10f; setTypeface(typeface, Typeface.BOLD)
                setTextColor(colorRes(R.color.ah_accent))
            }, layoutParams().apply { marginEnd = dp(5) })
            itemBox.addView(TextView(this).apply {
                text = pf.name
                textSize = 12f
                setTextColor(colorRes(R.color.ah_text))
                setSingleLine(true)
                ellipsize = android.text.TextUtils.TruncateAt.END
            }, LinearLayout.LayoutParams(dp(110), ViewGroup.LayoutParams.WRAP_CONTENT))
            itemBox.addView(TextView(this).apply {
                text = " ×"
                textSize = 14f
                setTextColor(colorRes(R.color.ah_muted))
                setOnClickListener {
                    if (sending) return@setOnClickListener
                    pendingFiles.removeAt(idx)
                    pf.localFile.delete()
                    renderPendingBar()
                }
            })
            pendingRow.addView(itemBox, layoutParams().apply { marginEnd = dp(8) })
        }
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

            if (agentType == "doubao" && list.isEmpty() && !openedTriggered) {
                openedTriggered = true
                hub.rpc("mwAgentSessionOpen", JSONObject().put("id", sessionId), timeoutMs = 120_000) {
                    loadDetail(scrollBottom = true, quiet = true)
                }
            }

            // 按真实发生时间 at 升序排列（增量补录的历史消息 seq 较大但 at 较早，不能按 seq 直接排）
            val sortedList = list.sortedBy { if (it.at > 0) it.at else Long.MAX_VALUE }
            val running = sortedList.any { it.isRunningProgress } || sending
            stateBarTv.text = when {
                uploading -> stateBarTv.text
                sending -> "消息发送中，回复实时同步…"
                running -> "正在执行，可在下方打断…"
                else -> if (pendingFiles.isNotEmpty()) "已选 ${pendingFiles.size} 个附件，点「发送」上传并发送" else ""
            }
            updateButtons(running)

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
                for (m in sortedList) {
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
        interruptBtn.visibility = if (running && !uploading) View.VISIBLE else View.GONE
    }

    /** 在后台线程同步等待一次 RPC 结果（回调由 HubClient 主线程派发） */
    private fun awaitRpc(hub: HubClient, method: String, params: JSONObject, timeoutMs: Long): Result<JSONObject> {
        val latch = CountDownLatch(1)
        val ref = AtomicReference<Result<JSONObject>>()
        hub.rpc(method, params, timeoutMs = timeoutMs) { r ->
            ref.set(r)
            latch.countDown()
        }
        if (!latch.await(timeoutMs + 10_000L, TimeUnit.MILLISECONDS)) {
            return Result.failure(Exception("请求超时，请检查网络后重试"))
        }
        return ref.get() ?: Result.failure(Exception("请求无响应"))
    }

    private fun uploadOneFile(hub: HubClient, pf: PendingFile, fileIndex: Int, totalFiles: Int): JSONObject {
        val uploadId = UUID.randomUUID().toString().replace("-", "")
        val raf = java.io.RandomAccessFile(pf.localFile, "r")
        try {
            var offset = 0L
            val buf = ByteArray(CHUNK_BYTES)
            while (offset < pf.size) {
                val len = minOf(CHUNK_BYTES.toLong(), pf.size - offset).toInt()
                raf.seek(offset)
                raf.readFully(buf, 0, len)
                val b64 = Base64.encodeToString(if (len == buf.size) buf else buf.copyOf(len), Base64.NO_WRAP)
                val pct = ((offset + len) * 100L / pf.size).toInt()
                runOnUiThread {
                    stateBarTv.text = "正在上传附件 ${fileIndex + 1}/$totalFiles「${pf.name}」 $pct%"
                }
                val params = JSONObject()
                    .put("uploadId", uploadId)
                    .put("name", pf.name)
                    .put("size", pf.size)
                    .put("mime", pf.mime)
                    .put("offset", offset)
                    .put("dataBase64", b64)
                var lastErr = "上传失败"
                var okRes: JSONObject? = null
                // 分片级重试 3 次：服务端按 offset 幂等，重发同一块不会写重
                for (attempt in 1..3) {
                    val res = awaitRpc(hub, "mwAgentUploadChunk", params, 90_000L)
                    if (res.isSuccess) {
                        okRes = res.getOrNull()
                        break
                    }
                    lastErr = res.exceptionOrNull()?.message ?: "网络错误"
                    Thread.sleep(600L * attempt)
                }
                val json = okRes ?: throw IllegalStateException("上传「${pf.name}」失败：$lastErr")
                offset = json.optLong("received", offset + len)
                if (offset >= pf.size) {
                    return JSONObject()
                        .put("name", json.optString("name").ifEmpty { pf.name })
                        .put("path", json.optString("path"))
                        .put("size", json.optLong("size", pf.size))
                        .put("mime", json.optString("mime").ifEmpty { pf.mime })
                }
            }
            throw IllegalStateException("上传未完成")
        } finally {
            raf.close()
        }
    }

    private fun sendMessage() {
        val body = inputEt.text.toString().trim()
        if (body.isEmpty() && pendingFiles.isEmpty()) return
        if (sending || uploading) return
        val hub = HubClient.get(this)
        if (!hub.isOnline) {
            Toast.makeText(this, "连接未就绪，请稍候重试", Toast.LENGTH_SHORT).show()
            return
        }
        val filesToSend = pendingFiles.toList()
        sending = true
        if (filesToSend.isNotEmpty()) uploading = true
        updateButtons(true)
        scheduleNextPoll()

        Thread {
            val uploadedArr = JSONArray()
            try {
                filesToSend.forEachIndexed { idx, pf ->
                    val uploaded = uploadOneFile(hub, pf, idx, filesToSend.size)
                    uploadedArr.put(uploaded)
                }
                runOnUiThread {
                    uploading = false
                    inputEt.setText("")
                    pendingFiles.removeAll(filesToSend)
                    filesToSend.forEach { it.localFile.delete() }
                    renderPendingBar()
                    stateBarTv.text = "消息发送中，回复实时同步…"
                    val clientMsgId = UUID.randomUUID().toString()
                    val params = JSONObject().put("id", sessionId).put("body", body).put("clientMsgId", clientMsgId)
                    if (uploadedArr.length() > 0) params.put("attachments", uploadedArr)
                    hub.rpc("mwAgentSessionSend", params, timeoutMs = 15 * 60_000) { res ->
                        sending = false
                        updateButtons(false)
                        scheduleNextPoll()
                        res.onFailure {
                            Toast.makeText(this, "发送失败：${it.message ?: "未知错误"}", Toast.LENGTH_LONG).show()
                        }
                        loadDetail(scrollBottom = true, quiet = true)
                    }
                }
            } catch (e: Exception) {
                runOnUiThread {
                    uploading = false
                    sending = false
                    updateButtons(false)
                    scheduleNextPoll()
                    stateBarTv.text = "附件上传失败，附件已保留可直接重试"
                    Toast.makeText(this, e.message ?: "附件上传失败", Toast.LENGTH_LONG).show()
                }
            }
        }.start()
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
