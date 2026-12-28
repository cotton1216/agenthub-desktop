package com.cotton1216.agenthub.net

import android.content.Context
import android.os.Handler
import android.os.Looper
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

enum class ConnState { DISCONNECTED, CONNECTING, PAIRING, ONLINE, HOST_OFFLINE, NEED_PAIR }

class RpcException(message: String, val status: Int = 0) : Exception(message)

class HubClient private constructor(private val appContext: Context) {
    private val prefs = appContext.getSharedPreferences("ah_native_prefs", Context.MODE_PRIVATE)
    private val mainHandler = Handler(Looper.getMainLooper())
    private val client = OkHttpClient.Builder()
        .connectTimeout(12, TimeUnit.SECONDS)
        .pingInterval(0, TimeUnit.SECONDS) // 使用应用层 JSON ping 以兼容中继/宿主 idle 检测
        .readTimeout(0, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .build()

    private var ws: WebSocket? = null
    private val rpcSeq = AtomicLong(1)
    private data class PendingRpc(val cb: (Result<JSONObject>) -> Unit, val timeoutRunnable: Runnable)
    private val pending = ConcurrentHashMap<String, PendingRpc>()

    private val lock = Any()
    private var wantConnected = false
    private var manualClose = false
    private var reconnectAttempt = 0
    private var lastRxAt = System.currentTimeMillis()
    private var state: ConnState = ConnState.DISCONNECTED
    private var stateDetail: String = ""

    private var pendingTarget: PairTarget? = null // 正在配对的临时目标

    interface Listener {
        fun onStateChanged(state: ConnState, detail: String)
        fun onDataChanged(reason: String) {}
        fun onPairError(message: String) {}
        fun onNeedPair(message: String) {}
    }

    private val listeners = ConcurrentHashMap.newKeySet<Listener>()

    fun addListener(l: Listener) { listeners.add(l) }
    fun removeListener(l: Listener) { listeners.remove(l) }

    fun getState(): Pair<ConnState, String> = state to stateDetail

    val isOnline: Boolean get() = state == ConnState.ONLINE

    val token: String get() = prefs.getString("token", "") ?: ""
    val savedWsUrl: String get() = prefs.getString("ws_url", "") ?: ""
    val savedUseRelay: Boolean get() = prefs.getBoolean("use_relay", true)
    val savedHostDeviceId: String get() = prefs.getString("host_device_id", "") ?: ""
    val deviceName: String
        get() {
            val raw = prefs.getString("device_name", "Compere 桌面") ?: "Compere 桌面"
            // 兼容早期配对的旧品牌名，仅影响展示文案
            return if (raw == "AgentHub 桌面") "Compere 桌面" else raw
        }

    private fun setState(s: ConnState, detail: String = "") {
        val changed = state != s || stateDetail != detail
        state = s; stateDetail = detail
        if (changed) mainHandler.post { listeners.forEach { it.onStateChanged(s, detail) } }
    }

    private fun notifyData(reason: String) {
        mainHandler.post { listeners.forEach { it.onDataChanged(reason) } }
    }

    fun dispatchData(reason: String) = notifyData(reason)

    private fun notifyPairError(msg: String) {
        mainHandler.post { listeners.forEach { it.onPairError(msg) } }
    }

    fun hasSession(): Boolean = token.isNotEmpty() && savedWsUrl.isNotEmpty()

    /** 使用已保存的会话（token）自动连接 */
    fun connectSaved() {
        if (!hasSession()) { setState(ConnState.NEED_PAIR); return }
        val target = PairTarget(savedUseRelay, savedWsUrl, savedHostDeviceId, "")
        connectTo(target, isPair = false)
    }

    /** 发起新配对 */
    fun pair(target: PairTarget) {
        pendingTarget = target
        prefs.edit()
            .putString("ws_url", target.wsUrl)
            .putBoolean("use_relay", target.useRelay)
            .putString("host_device_id", target.hostDeviceId)
            .apply()
        connectTo(target, isPair = true)
    }

    fun reconnect() {
        reconnectAttempt = 0
        connectSaved()
    }

    /** 确保存在可用连接意图：详情页独立冷启动/恢复时若未在连接则主动发起连接 */
    fun ensureConnected() {
        if (isOnline) return
        if (!hasSession()) { setState(ConnState.NEED_PAIR); return }
        if (!wantConnected || state == ConnState.DISCONNECTED) connectSaved()
    }

    private fun connectTo(target: PairTarget, isPair: Boolean) {
        synchronized(lock) {
            manualClose = false
            wantConnected = true
            // 注意：不在这里重置 reconnectAttempt，否则每次自动重试失败都会退化为固定 1s 重连；成功后由 paired/hello-ok 重置
            mainHandler.removeCallbacks(reconnectRunnable)
            mainHandler.removeCallbacks(pingRunnable)
            mainHandler.removeCallbacks(aliveCheckRunnable)
            aliveProbeStartedAt = 0L
            val oldSocket = ws
            ws = null
            try { oldSocket?.cancel() } catch (_: Exception) {}
            failAllPending("连接已重置")

            setState(if (isPair) ConnState.PAIRING else ConnState.CONNECTING, target.wsUrl)
            val req = Request.Builder().url(target.wsUrl).build()
            val socket = client.newWebSocket(req, object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    if (webSocket !== ws) return
                    lastRxAt = System.currentTimeMillis()
                    if (target.useRelay && target.hostDeviceId.isNotEmpty()) {
                        webSocket.send(JSONObject().put("type", "connect-host").put("deviceId", target.hostDeviceId).toString())
                    }
                    val frame = if (isPair) {
                        JSONObject().put("type", "pair").put("code", target.code)
                            .put("name", if (isAndroidTvLike()) "Android 原生客户端" else "Android 原生客户端")
                    } else {
                        JSONObject().put("type", "hello").put("token", token).also { obj ->
                            val seq = prefs.getLong("last_seq", 0L)
                            if (seq > 0) obj.put("afterSeq", seq)
                        }
                    }
                    webSocket.send(frame.toString())
                    startHeartbeat()
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    if (webSocket !== ws) return
                    lastRxAt = System.currentTimeMillis()
                    mainHandler.removeCallbacks(aliveCheckRunnable) // 收到任何帧都证明连接活着，撤销前台探活超时
                    handleFrame(text)
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    if (webSocket !== ws) return
                    handleDisconnect("连接失败: ${t.message ?: "网络异常"}")
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    if (webSocket !== ws) return
                    handleDisconnect(if (reason.isNotEmpty()) reason else "连接已断开")
                }
            })
            ws = socket
        }
    }

    private fun isAndroidTvLike(): Boolean = false

    private fun handleFrame(text: String) {
        val msg = try { JSONObject(text) } catch (_: Exception) { return }
        when (msg.optString("type")) {
            "paired" -> {
                val tok = msg.optString("token")
                if (tok.isNotEmpty()) {
                    prefs.edit()
                        .putString("token", tok)
                        .putString("mobile_device_id", msg.optString("mobileDeviceId"))
                        .putString("host_device_id", msg.optString("deviceId").ifEmpty { savedHostDeviceId })
                        .putString("ws_url", savedWsUrl)
                        .apply()
                    pendingTarget = null
                    reconnectAttempt = 0
                    setState(ConnState.ONLINE, msg.optString("name", "已配对"))
                    notifyData("paired")
                }
            }
            "hello-ok" -> {
                prefs.edit().putString("device_name", msg.optString("deviceName", deviceName)).apply()
                reconnectAttempt = 0
                setState(ConnState.ONLINE, msg.optString("deviceName", ""))
                notifyData("hello-ok")
            }
            "rpc-res" -> {
                val id = msg.opt("id")?.toString() ?: ""
                val p = pending.remove(id)
                if (p != null) {
                    mainHandler.removeCallbacks(p.timeoutRunnable)
                    if (msg.has("error") && !msg.isNull("error")) {
                        val err = msg.optString("error").ifEmpty { "请求失败" }
                        mainHandler.post { p.cb(Result.failure(RpcException(err, msg.optInt("status", 0)))) }
                    } else {
                        val data = msg.optJSONObject("data") ?: JSONObject()
                        mainHandler.post { p.cb(Result.success(data)) }
                    }
                }
            }
            "pong" -> { /* lastRxAt 已更新 */ }
            "event" -> {
                val seq = msg.optLong("seq", 0L)
                if (seq > 0) prefs.edit().putLong("last_seq", seq).apply()
                val ev = msg.optJSONObject("event")
                notifyData(ev?.optString("reason") ?: "event")
            }
            "resync" -> notifyData("resync")
            "host-offline" -> handleHostOffline(msg.optString("error", "桌面端离线"))
            "error", "auth-error" -> {
                val err = msg.optString("error", "连接被拒绝")
                if (pendingTarget != null) {
                    // 配对阶段失败：清理 pendingTarget 防无限重连，让用户改码重试
                    pendingTarget = null
                    wantConnected = false
                    mainHandler.removeCallbacks(reconnectRunnable)
                    setState(ConnState.NEED_PAIR, err)
                    notifyPairError(err)
                } else {
                    // token 失效
                    clearSession()
                    setState(ConnState.NEED_PAIR, err)
                    mainHandler.post { listeners.forEach { it.onNeedPair(err) } }
                }
            }
        }
    }

    private fun handleDisconnect(reason: String) {
        failAllPending(reason)
        if (manualClose || !wantConnected) return
        if (pendingTarget != null) {
            // 配对途中断线，由 onFailure/onClosed 提示一次并允许手动重试，避免输错码刷屏重连
            pendingTarget = null
            wantConnected = false
            setState(ConnState.NEED_PAIR, reason)
            notifyPairError(reason)
            return
        }
        if (hasSession() && HubReconnectLogic.isHostSwitchReason(reason)) {
            // 中继告知宿主已被切换/顶替：新宿主已在位，立即重连免去指数退避离线空窗
            reconnect()
            return
        }
        setState(HubReconnectLogic.stateOnDisconnect(state), reason)
        scheduleReconnect()
    }

    private fun handleHostOffline(reason: String) {
        failAllPending(reason)
        if (HubReconnectLogic.isHostSwitchReason(reason)) {
            reconnect()
            return
        }
        setState(ConnState.HOST_OFFLINE, reason)
        if (manualClose || !wantConnected || !hasSession()) return
        // 收到 host-offline 不能只改状态干等 onClosed（弱网/VPN 下 close 帧可能迟到或丢失），
        // 主动关闭当前隧道并立即排定重连（重连会重新发送 connect-host 建立新隧道）。
        scheduleReconnect()
        try { ws?.close(1000, "host offline reconnect") } catch (_: Exception) {}
    }

    /** 切回前台活性探测（借鉴 Alma PM-267）：离线态立即重连；ONLINE 但久未收帧时发 ping，5s 无入站帧主动 cancel 重连 */
    fun checkAliveOnForeground() {
        synchronized(lock) {
            if (!hasSession() || manualClose || !wantConnected) return
            val st = state
            if (st == ConnState.HOST_OFFLINE || st == ConnState.DISCONNECTED) {
                reconnect()
                return
            }
            val now = System.currentTimeMillis()
            if (HubReconnectLogic.shouldProbeOnResume(st, now - lastRxAt)) {
                mainHandler.removeCallbacks(aliveCheckRunnable)
                aliveProbeStartedAt = now
                sendRaw(JSONObject().put("type", "ping").put("t", now))
                mainHandler.postDelayed(aliveCheckRunnable, HubReconnectLogic.FOREGROUND_PROBE_TIMEOUT_MS)
            }
        }
    }

    private var aliveProbeStartedAt = 0L
    private val aliveCheckRunnable = Runnable {
        synchronized(lock) {
            if (!wantConnected || manualClose || state != ConnState.ONLINE) return@Runnable
            if (HubReconnectLogic.isProbeExpired(aliveProbeStartedAt, lastRxAt, System.currentTimeMillis())) {
                aliveProbeStartedAt = 0L
                // 半开黑洞连接 close 握手也可能无响应，cancel 立即触发 onFailure 走重连
                try { ws?.cancel() } catch (_: Exception) {}
            }
        }
    }

    private val reconnectRunnable = Runnable {
        if (!wantConnected || manualClose) return@Runnable
        if (hasSession()) {
            val target = PairTarget(savedUseRelay, savedWsUrl, savedHostDeviceId, "")
            connectTo(target, isPair = false)
        }
    }

    private fun scheduleReconnect() {
        val delay = HubReconnectLogic.nextReconnectDelayMs(reconnectAttempt)
        reconnectAttempt++
        mainHandler.removeCallbacks(reconnectRunnable)
        mainHandler.postDelayed(reconnectRunnable, delay)
    }

    private val pingRunnable = object : Runnable {
        override fun run() {
            // 只要还想保持连接就持续心跳（包含 HOST_OFFLINE），否则进入离线态后心跳停摆再也无法发现半开死连接
            if (HubReconnectLogic.shouldKeepHeartbeat(wantConnected, manualClose, ws != null)) {
                if (System.currentTimeMillis() - lastRxAt > HubReconnectLogic.PONG_TIMEOUT_MS) {
                    // 半开死连接 close 握手也可能无响应，用 cancel 立即触发 onFailure/onClosed 走重连
                    try { ws?.cancel() } catch (_: Exception) {}
                } else {
                    sendRaw(JSONObject().put("type", "ping").put("t", System.currentTimeMillis()))
                }
            }
            mainHandler.postDelayed(this, HubReconnectLogic.HEARTBEAT_INTERVAL_MS)
        }
    }

    private fun startHeartbeat() {
        mainHandler.removeCallbacks(pingRunnable)
        mainHandler.postDelayed(pingRunnable, 20_000L)
    }

    private fun sendRaw(obj: JSONObject): Boolean {
        val s = ws ?: return false
        return s.send(obj.toString())
    }

    fun rpc(method: String, params: JSONObject = JSONObject(), timeoutMs: Long = 20_000L, cb: (Result<JSONObject>) -> Unit) {
        val id = rpcSeq.getAndIncrement().toString()
        val req = JSONObject().put("type", "rpc").put("id", id.toLong()).put("method", method).put("params", params)
        val timeoutRunnable = Runnable {
            pending.remove(id)?.let { p ->
                val silentFor = System.currentTimeMillis() - lastRxAt
                if (HubReconnectLogic.shouldCancelSocketOnRpcTimeout(silentFor) && wantConnected && !manualClose) {
                    // 半开黑洞连接：主动 cancel 触发 onFailure 走重连，不等 35s 心跳超时
                    try { ws?.cancel() } catch (_: Exception) {}
                    p.cb(Result.failure(RpcException("连接超时，正在重连…")))
                } else {
                    p.cb(Result.failure(RpcException("请求超时，请检查网络")))
                }
            }
        }
        pending[id] = PendingRpc(cb, timeoutRunnable)
        mainHandler.postDelayed(timeoutRunnable, timeoutMs)
        if (!sendRaw(req)) {
            pending.remove(id)
            mainHandler.removeCallbacks(timeoutRunnable)
            mainHandler.post { cb(Result.failure(RpcException("连接未就绪，请稍候"))) }
        }
    }

    fun disconnect() {
        manualClose = true
        wantConnected = false
        mainHandler.removeCallbacks(reconnectRunnable)
        mainHandler.removeCallbacks(pingRunnable)
        mainHandler.removeCallbacks(aliveCheckRunnable)
        aliveProbeStartedAt = 0L
        try { ws?.close(1000, "user disconnect") } catch (_: Exception) {}
        ws = null
        failAllPending("已断开连接")
        setState(ConnState.DISCONNECTED)
    }

    fun clearSession() {
        prefs.edit().remove("token").remove("mobile_device_id").remove("last_seq").apply()
        disconnect()
        setState(ConnState.NEED_PAIR, "已解除配对")
    }

    private fun failAllPending(msg: String) {
        val all = pending.values.toList()
        pending.clear()
        for (p in all) {
            mainHandler.removeCallbacks(p.timeoutRunnable)
            mainHandler.post { p.cb(Result.failure(RpcException(msg))) }
        }
    }

    companion object {
        @Volatile private var instance: HubClient? = null
        fun get(context: Context): HubClient =
            instance ?: synchronized(this) {
                instance ?: HubClient(context.applicationContext).also { instance = it }
            }
    }
}
