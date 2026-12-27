package com.cotton1216.agenthub

import com.cotton1216.agenthub.net.ConnState
import com.cotton1216.agenthub.net.HubReconnectLogic
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HubReconnectLogicTest {

    @Test
    fun heartbeatKeepsRunningDuringHostOfflineAndStopsOnlyOnManualClose() {
        // 进入 HOST_OFFLINE 时心跳不能停，否则半开连接永远发现不了
        assertTrue(HubReconnectLogic.shouldKeepHeartbeat(wantConnected = true, manualClose = false, hasSocket = true))
        assertFalse(HubReconnectLogic.shouldKeepHeartbeat(wantConnected = false, manualClose = false, hasSocket = true))
        assertFalse(HubReconnectLogic.shouldKeepHeartbeat(wantConnected = true, manualClose = true, hasSocket = true))
        assertFalse(HubReconnectLogic.shouldKeepHeartbeat(wantConnected = true, manualClose = false, hasSocket = false))
    }

    @Test
    fun reconnectBackoffGrowsAndCapsAt15Seconds() {
        assertEquals(1000L, HubReconnectLogic.nextReconnectDelayMs(0))
        assertEquals(2000L, HubReconnectLogic.nextReconnectDelayMs(1))
        assertEquals(4000L, HubReconnectLogic.nextReconnectDelayMs(2))
        assertEquals(8000L, HubReconnectLogic.nextReconnectDelayMs(3))
        assertEquals(15000L, HubReconnectLogic.nextReconnectDelayMs(4))
        assertEquals(15000L, HubReconnectLogic.nextReconnectDelayMs(20))
    }

    @Test
    fun disconnectKeepsOfflineUiStateAndResumeAutoReconnects() {
        assertEquals(ConnState.HOST_OFFLINE, HubReconnectLogic.stateOnDisconnect(ConnState.HOST_OFFLINE))
        assertEquals(ConnState.CONNECTING, HubReconnectLogic.stateOnDisconnect(ConnState.ONLINE))
        assertTrue(HubReconnectLogic.shouldKickReconnectOnResume(ConnState.HOST_OFFLINE, true))
        assertFalse(HubReconnectLogic.shouldKickReconnectOnResume(ConnState.ONLINE, true))
        assertFalse(HubReconnectLogic.shouldKickReconnectOnResume(ConnState.HOST_OFFLINE, false))
        assertTrue(HubReconnectLogic.shouldKickReconnectOnResume(ConnState.DISCONNECTED, true))
        assertFalse(HubReconnectLogic.shouldKickReconnectOnResume(ConnState.DISCONNECTED, false))
        assertFalse(HubReconnectLogic.shouldKickReconnectOnResume(ConnState.CONNECTING, true))
    }

    @Test
    fun foregroundProbeOnlyForStaleOnlineAndSwitchReconnectsImmediately() {
        // 切换提示识别：中继替换帧与英文 close reason 都命中，普通网络断开不误判
        assertTrue(HubReconnectLogic.isHostSwitchReason("桌面端连接已切换，正在重连"))
        assertTrue(HubReconnectLogic.isHostSwitchReason("host replaced"))
        assertFalse(HubReconnectLogic.isHostSwitchReason("桌面端已离线或网络断开"))
        assertFalse(HubReconnectLogic.isHostSwitchReason("连接失败: timeout"))

        // 仅 ONLINE 且超过 12s 未收帧才在前台发 ping 探活
        assertFalse(HubReconnectLogic.shouldProbeOnResume(ConnState.ONLINE, 11_999L))
        assertTrue(HubReconnectLogic.shouldProbeOnResume(ConnState.ONLINE, 12_000L))
        assertFalse(HubReconnectLogic.shouldProbeOnResume(ConnState.HOST_OFFLINE, 60_000L))
        assertFalse(HubReconnectLogic.shouldProbeOnResume(ConnState.CONNECTING, 60_000L))

        // 探活发起后收到过帧（含同毫秒）不超时；满 5s 且仍无入站帧才判死链
        assertFalse(HubReconnectLogic.isProbeExpired(probeStartedAtMs = 10_000L, lastRxAtMs = 10_000L, nowMs = 16_000L))
        assertFalse(HubReconnectLogic.isProbeExpired(probeStartedAtMs = 10_000L, lastRxAtMs = 10_001L, nowMs = 20_000L))
        assertFalse(HubReconnectLogic.isProbeExpired(probeStartedAtMs = 10_000L, lastRxAtMs = 9_000L, nowMs = 14_999L))
        assertTrue(HubReconnectLogic.isProbeExpired(probeStartedAtMs = 10_000L, lastRxAtMs = 9_000L, nowMs = 15_000L))
    }

    @Test
    fun rpcTimeoutCancelsStaleSocketAndRetryBackoffIsBounded() {
        assertEquals(35_000L, HubReconnectLogic.PONG_TIMEOUT_MS)
        assertFalse(HubReconnectLogic.shouldCancelSocketOnRpcTimeout(19_999L))
        assertTrue(HubReconnectLogic.shouldCancelSocketOnRpcTimeout(20_000L))
        assertEquals(1_500L, HubReconnectLogic.detailRetryDelayMs(1))
        assertEquals(3_000L, HubReconnectLogic.detailRetryDelayMs(2))
        assertEquals(6_000L, HubReconnectLogic.detailRetryDelayMs(3))
        assertEquals(10_000L, HubReconnectLogic.detailRetryDelayMs(10))
    }
}
