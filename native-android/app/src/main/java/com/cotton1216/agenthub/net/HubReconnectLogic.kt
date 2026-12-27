package com.cotton1216.agenthub.net

/** 纯逻辑：重连退避与离线状态恢复判定，便于 JVM 单元测试 */
object HubReconnectLogic {
    const val HEARTBEAT_INTERVAL_MS: Long = 20_000L
    const val PONG_TIMEOUT_MS: Long = 35_000L
    const val RPC_TIMEOUT_STALE_RX_MS: Long = 20_000L

    fun shouldKeepHeartbeat(wantConnected: Boolean, manualClose: Boolean, hasSocket: Boolean): Boolean =
        wantConnected && !manualClose && hasSocket

    fun nextReconnectDelayMs(attempt: Int, baseMs: Long = 1000L, maxMs: Long = 15_000L): Long =
        minOf(maxMs, baseMs shl minOf(attempt.coerceAtLeast(0), 4))

    fun stateOnDisconnect(previous: ConnState): ConnState =
        if (previous == ConnState.HOST_OFFLINE) ConnState.HOST_OFFLINE else ConnState.CONNECTING

    /** RPC 超时且近期完全无入站帧时，说明连接可能半开黑洞，应主动 cancel 死 socket 加速重连 */
    fun shouldCancelSocketOnRpcTimeout(silentForMs: Long): Boolean =
        silentForMs >= RPC_TIMEOUT_STALE_RX_MS

    /** 详情页空数据加载失败后的退避重试间隔：1.5s、3s、6s、10s 封顶 */
    fun detailRetryDelayMs(failCount: Int): Long {
        val step = (failCount - 1).coerceIn(0, 3)
        return minOf(10_000L, 1_500L shl step)
    }

    /** 宿主离线是非用户主动断开，App 切回前台时应主动重连恢复；DISCONNECTED 且未手动断开同样兜底 */
    fun shouldKickReconnectOnResume(state: ConnState, hasSession: Boolean): Boolean =
        hasSession && (state == ConnState.HOST_OFFLINE || state == ConnState.DISCONNECTED)

    const val FOREGROUND_PROBE_TIMEOUT_MS: Long = 5_000L
    const val FOREGROUND_STALE_RX_MS: Long = 12_000L

    /** 中继切换/顶号提示（如「桌面端连接已切换，正在重连」、close reason "host replaced"）：新宿主已上线，应立即重连而非走指数退避 */
    fun isHostSwitchReason(text: String): Boolean =
        text.contains("已切换") || text.contains("replaced", ignoreCase = true)

    /** 切回前台是否需发 ping 探活：仅当当前处于 ONLINE 且最近超过 staleRxMs 没收到任何入站帧 */
    fun shouldProbeOnResume(state: ConnState, lastRxAgeMs: Long): Boolean =
        state == ConnState.ONLINE && lastRxAgeMs >= FOREGROUND_STALE_RX_MS

    /** 探活窗口到期时是否仍未收到探活之后的任何入站帧：lastRxAt >= probeStartedAt 视为已收到（同毫秒也算） */
    fun isProbeExpired(probeStartedAtMs: Long, lastRxAtMs: Long, nowMs: Long, timeoutMs: Long = FOREGROUND_PROBE_TIMEOUT_MS): Boolean =
        probeStartedAtMs > 0L && (nowMs - probeStartedAtMs) >= timeoutMs && lastRxAtMs < probeStartedAtMs
}
