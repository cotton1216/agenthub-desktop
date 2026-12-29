package com.cotton1216.agenthub.update

/**
 * 静默「检查更新」的去重 / 节流策略（纯 JVM，不依赖 Android，便于单测）。
 *
 * 背景：MainActivity 每次冷启动 / 重建都会在 onCreate 延迟触发一次静默检查；
 * HyperOS 等系统在后台回收后用户反复回到 App，会在短时间内产生多次清单请求
 * （服务端日志可见同一设备十几分钟内十几次 `native-android-version.json`）。
 *
 * 策略：
 * - [inflight] 合并并发调用，同一时刻只允许一个在途请求；
 * - 成功后 [silentIntervalMs]（默认 24h）内不再发起静默检查；
 * - 失败后用更短的 [failureBackoffMs]（默认 5min）退避，避免离线时反复打；
 * - 手动检查不受节流限制（但仍与在途请求合并，避免重复并发）。
 *
 * 时间戳由调用方注入（测试可传虚拟时钟），持久化由 UpdateManager 负责。
 */
class UpdateCheckGate(
    private val silentIntervalMs: Long = DEFAULT_SILENT_INTERVAL_MS,
    private val failureBackoffMs: Long = DEFAULT_FAILURE_BACKOFF_MS
) {
    @Volatile
    private var inflight = false

    private var lastSuccessAt = 0L
    private var lastAttemptAt = 0L
    private var lastAttemptOk = true

    /** 从 SharedPreferences 恢复上次状态（进程重启后仍能节流）。 */
    @Synchronized
    fun seed(lastSuccessAt: Long, lastAttemptAt: Long, lastAttemptOk: Boolean) {
        this.lastSuccessAt = lastSuccessAt
        this.lastAttemptAt = lastAttemptAt
        this.lastAttemptOk = lastAttemptOk
    }

    @Synchronized
    fun isInflight(): Boolean = inflight

    /**
     * 是否允许发起一次**静默**网络检查。
     * @param now 当前时间戳（ms）
     */
    @Synchronized
    fun allowSilent(now: Long): Boolean {
        if (inflight) return false
        if (lastSuccessAt > 0L && now - lastSuccessAt < silentIntervalMs) return false
        if (!lastAttemptOk && lastAttemptAt > 0L && now - lastAttemptAt < failureBackoffMs) return false
        return true
    }

    /** 手动检查：仅在没有在途请求时发起（节流不拦截手动）。 */
    @Synchronized
    fun allowManual(): Boolean = !inflight

    @Synchronized
    fun onStart(now: Long) {
        inflight = true
        lastAttemptAt = now
    }

    @Synchronized
    fun onFinish(now: Long, ok: Boolean) {
        inflight = false
        lastAttemptOk = ok
        if (ok) lastSuccessAt = now
    }

    @Synchronized
    fun lastSuccessAt(): Long = lastSuccessAt

    companion object {
        const val DEFAULT_SILENT_INTERVAL_MS = 24L * 60 * 60 * 1000
        const val DEFAULT_FAILURE_BACKOFF_MS = 5L * 60 * 1000
    }
}
