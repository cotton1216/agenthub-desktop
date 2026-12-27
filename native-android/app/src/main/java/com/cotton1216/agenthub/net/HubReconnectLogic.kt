package com.cotton1216.agenthub.net

/** 纯逻辑：重连退避与离线状态恢复判定，便于 JVM 单元测试 */
object HubReconnectLogic {
    const val HEARTBEAT_INTERVAL_MS: Long = 20_000L
    const val PONG_TIMEOUT_MS: Long = 60_000L

    fun shouldKeepHeartbeat(wantConnected: Boolean, manualClose: Boolean, hasSocket: Boolean): Boolean =
        wantConnected && !manualClose && hasSocket

    fun nextReconnectDelayMs(attempt: Int, baseMs: Long = 1000L, maxMs: Long = 15_000L): Long =
        minOf(maxMs, baseMs shl minOf(attempt.coerceAtLeast(0), 4))

    fun stateOnDisconnect(previous: ConnState): ConnState =
        if (previous == ConnState.HOST_OFFLINE) ConnState.HOST_OFFLINE else ConnState.CONNECTING

    /** 宿主离线是非用户主动断开，App 切回前台时应主动重连恢复 */
    fun shouldKickReconnectOnResume(state: ConnState, hasSession: Boolean): Boolean =
        hasSession && state == ConnState.HOST_OFFLINE
}
