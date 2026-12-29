package com.cotton1216.agenthub.update

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class UpdateCheckGateTest {

    private val day = 24L * 60 * 60 * 1000
    private val fiveMin = 5L * 60 * 1000

    @Test
    fun firstSilentCheckAllowedThenInflightBlocksConcurrent() {
        val gate = UpdateCheckGate(silentIntervalMs = day, failureBackoffMs = fiveMin)
        val t0 = 1_000_000L
        assertTrue(gate.allowSilent(t0))
        gate.onStart(t0)
        assertTrue(gate.isInflight())
        // 在途时，无论静默还是手动都应合并到同一请求（由 UpdateManager 挂回调）
        assertFalse(gate.allowSilent(t0 + 100))
        assertFalse(gate.allowManual())
        gate.onFinish(t0 + 200, ok = true)
        assertFalse(gate.isInflight())
    }

    @Test
    fun successfulSilentCheckThrottledForOneDay() {
        val gate = UpdateCheckGate(silentIntervalMs = day, failureBackoffMs = fiveMin)
        val t0 = 2_000_000L
        val successAt = t0 + 100
        gate.onStart(t0)
        gate.onFinish(successAt, ok = true)

        // 一天内的反复重建 / 冷启动都不再发静默请求（以成功时刻为基准）
        assertFalse(gate.allowSilent(successAt + 1_000))
        assertFalse(gate.allowSilent(successAt + day - 1))
        // 超过 24h 允许再次静默检查
        assertTrue(gate.allowSilent(successAt + day + 1))
    }

    @Test
    fun manualCheckBypassesSilentThrottleButNotInflight() {
        val gate = UpdateCheckGate(silentIntervalMs = day, failureBackoffMs = fiveMin)
        val t0 = 3_000_000L
        gate.onStart(t0)
        gate.onFinish(t0 + 50, ok = true)

        // 静默被节流，但手动检查应放行（用户显式触发）
        assertFalse(gate.allowSilent(t0 + 1_000))
        assertTrue(gate.allowManual())
    }

    @Test
    fun failedCheckUsesShortBackoffThenRetries() {
        val gate = UpdateCheckGate(silentIntervalMs = day, failureBackoffMs = fiveMin)
        val t0 = 4_000_000L
        gate.onStart(t0)
        gate.onFinish(t0 + 50, ok = false)

        // 失败后 5 分钟内不重试，避免离线/服务异常时反复打
        assertFalse(gate.allowSilent(t0 + fiveMin - 1))
        // 超过退避窗口允许重试（即使远未到 24h 成功间隔）
        assertTrue(gate.allowSilent(t0 + fiveMin + 1))
    }

    @Test
    fun seedRestoresThrottleAcrossProcessRestart() {
        val gate = UpdateCheckGate(silentIntervalMs = day, failureBackoffMs = fiveMin)
        val lastSuccess = 5_000_000L
        gate.seed(lastSuccessAt = lastSuccess, lastAttemptAt = lastSuccess, lastAttemptOk = true)

        // 进程重启后从 SharedPreferences 恢复：1h 内仍节流
        assertFalse(gate.allowSilent(lastSuccess + 60 * 60 * 1000))
        assertTrue(gate.allowSilent(lastSuccess + day + 1))
    }

    @Test
    fun seedFailureBackoffRestored() {
        val gate = UpdateCheckGate(silentIntervalMs = day, failureBackoffMs = fiveMin)
        val lastAttempt = 6_000_000L
        gate.seed(lastSuccessAt = 0L, lastAttemptAt = lastAttempt, lastAttemptOk = false)

        assertFalse(gate.allowSilent(lastAttempt + fiveMin - 1))
        assertTrue(gate.allowSilent(lastAttempt + fiveMin + 1))
    }
}
