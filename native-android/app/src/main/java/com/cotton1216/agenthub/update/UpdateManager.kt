package com.cotton1216.agenthub.update

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import com.cotton1216.agenthub.BuildConfig
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.security.MessageDigest
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit

data class UpdateInfo(
    val versionName: String,
    val versionCode: Int,
    val apkUrl: String,
    val sha256: String,
    val notes: String,
    val force: Boolean
)

typealias UpdateCallback = (hasUpdate: Boolean, info: UpdateInfo?, error: String?) -> Unit

object UpdateManager {
    const val DEFAULT_MANIFEST_URL = "https://ah-relay.kfxh.work/dl/native-android-version.json"

    private const val PREFS_NAME = "update_check"
    private const val KEY_LAST_SUCCESS_AT = "last_silent_success_at"
    private const val KEY_LAST_ATTEMPT_AT = "last_silent_attempt_at"
    private const val KEY_LAST_ATTEMPT_OK = "last_silent_attempt_ok"
    private const val KEY_DISMISSED_CODE = "dismissed_update_code"

    private val client = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .callTimeout(5, TimeUnit.MINUTES)
        .build()

    private val gate = UpdateCheckGate()
    private val pendingCallbacks = CopyOnWriteArrayList<UpdateCallback>()

    private var appContext: Context? = null
    private var prefs: android.content.SharedPreferences? = null

    @Volatile
    private var lastInfo: UpdateInfo? = null
    private var lastDownloadedFile: File? = null

    /** Application / Activity 初始化时调用一次，恢复跨进程的节流状态。 */
    @Synchronized
    fun init(context: Context) {
        if (appContext != null) return
        val ac = context.applicationContext
        appContext = ac
        val sp = ac.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        prefs = sp
        gate.seed(
            sp.getLong(KEY_LAST_SUCCESS_AT, 0L),
            sp.getLong(KEY_LAST_ATTEMPT_AT, 0L),
            sp.getBoolean(KEY_LAST_ATTEMPT_OK, true)
        )
    }

    /** 该版本的静默更新提示是否已被用户点「稍后再说」关闭（手动检查不受影响）。 */
    fun isDismissed(versionCode: Int): Boolean =
        prefs?.getInt(KEY_DISMISSED_CODE, 0) == versionCode

    fun markDismissed(versionCode: Int) {
        prefs?.edit()?.putInt(KEY_DISMISSED_CODE, versionCode)?.apply()
    }

    /**
     * 运行时真实安装版本号。
     *
     * 不能只依赖 [BuildConfig.VERSION_CODE]：它是编译期常量，会被内联进调用方，
     * 一旦发版复用了陈旧的增量构建产物（例如 versionCode 已从 245 升到 248，
     * 但 UpdateManager 内部类仍按旧值内联 245），就会在最新包上反复误报「发现新版本」。
     * PackageManager 读到的是已安装 APK 的 manifest versionCode，始终与用户实际安装一致。
     */
    private fun currentVersionCode(): Int {
        val ctx = appContext ?: return BuildConfig.VERSION_CODE
        return try {
            val pm = ctx.packageManager
            val pkg = ctx.packageName
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                pm.getPackageInfo(pkg, 0).longVersionCode.toInt()
            } else {
                @Suppress("DEPRECATION")
                pm.getPackageInfo(pkg, 0).versionCode
            }
        } catch (e: Exception) {
            BuildConfig.VERSION_CODE
        }
    }

    /**
     * 检查更新。
     *
     * 去重 / 节流规则见 [UpdateCheckGate]：
     * - 并发调用合并到同一个在途请求；
     * - [manual]=false 的静默检查在成功后 24h 内、失败后退避 5min 内不再发请求；
     * - [manual]=true 的手动检查绕过节流（仍与在途请求合并），并在 URL 上带 manual=1 便于服务端区分。
     */
    fun checkUpdate(
        context: Context? = null,
        manifestUrl: String = DEFAULT_MANIFEST_URL,
        manual: Boolean = true,
        cb: UpdateCallback
    ) {
        context?.let { init(it) }
        val now = System.currentTimeMillis()

        synchronized(gate) {
            // 已有在途请求：所有回调挂到同一次请求，绝不重复打清单。
            if (gate.isInflight()) {
                pendingCallbacks.add(cb)
                return
            }
            val allowed = if (manual) gate.allowManual() else gate.allowSilent(now)
            if (!allowed) {
                // 静默节流命中：有内存缓存就回缓存结果，否则静默结束（不打扰、不发请求）。
                val cached = lastInfo
                if (cached != null) {
                    val has = cached.versionCode > currentVersionCode() && cached.apkUrl.isNotEmpty()
                    cb(has, cached, null)
                } else {
                    cb(false, null, null)
                }
                return
            }
            gate.onStart(now)
            pendingCallbacks.add(cb)
        }

        val url = manifestUrl +
            (if (manifestUrl.contains("?")) "&" else "?") +
            "t=" + now +
            "&manual=" + (if (manual) "1" else "0") +
            "&vc=" + currentVersionCode()
        val req = Request.Builder().url(url).build()
        client.newCall(req).enqueue(object : okhttp3.Callback {
            override fun onFailure(call: okhttp3.Call, e: java.io.IOException) {
                finish(ok = false, info = null, error = e.message ?: "检查更新失败")
            }

            override fun onResponse(call: okhttp3.Call, response: okhttp3.Response) {
                response.use { resp ->
                    if (!resp.isSuccessful) {
                        finish(false, null, "检查更新失败 (HTTP ${resp.code})")
                        return
                    }
                    try {
                        val info = parseManifest(resp.body?.string() ?: "{}")
                        when {
                            info.versionCode > currentVersionCode() && info.apkUrl.isNotEmpty() ->
                                finish(true, info, null)
                            info.versionCode > currentVersionCode() && info.apkUrl.isEmpty() ->
                                // 服务端明明有更高版本，却因清单缺下载地址解析不到：按失败退避且必须报错，不能谎报「已是最新版本」
                                finish(false, null, "服务器有新版 v${info.versionName}，但更新清单缺少有效的 apkUrl 下载地址")
                            else ->
                                finish(true, info, null)
                        }
                    } catch (e: Exception) {
                        finish(false, null, "更新清单解析失败: ${e.message}")
                    }
                }
            }
        })
    }

    private fun parseManifest(body: String): UpdateInfo {
        val o = JSONObject(body)
        val notesRaw = o.opt("notes")
        val notesStr = when (notesRaw) {
            is org.json.JSONArray -> (0 until notesRaw.length()).joinToString("\n") { notesRaw.optString(it) }
            null -> ""
            else -> notesRaw.toString()
        }
        return UpdateInfo(
            versionName = o.optString("versionName"),
            versionCode = o.optInt("versionCode", 0),
            // 正确字段为 apkUrl；兼容历史误写为 url 的清单
            apkUrl = o.optString("apkUrl").ifEmpty { o.optString("url") },
            sha256 = o.optString("sha256"),
            notes = notesStr,
            force = o.optBoolean("force", false)
        )
    }

    private fun finish(ok: Boolean, info: UpdateInfo?, error: String?) {
        val now = System.currentTimeMillis()
        gate.onFinish(now, ok)
        if (ok && info != null) {
            lastInfo = info
            prefs?.edit()
                ?.putLong(KEY_LAST_SUCCESS_AT, now)
                ?.putLong(KEY_LAST_ATTEMPT_AT, now)
                ?.putBoolean(KEY_LAST_ATTEMPT_OK, true)
                ?.apply()
        } else {
            prefs?.edit()
                ?.putLong(KEY_LAST_ATTEMPT_AT, now)
                ?.putBoolean(KEY_LAST_ATTEMPT_OK, false)
                ?.apply()
        }
        val callbacks = pendingCallbacks.toList()
        pendingCallbacks.clear()
        val hasUpdate = ok && info != null &&
            info.versionCode > currentVersionCode() && info.apkUrl.isNotEmpty()
        callbacks.forEach { it(hasUpdate, info, error) }
    }

    /** 在后台线程执行，下载 APK 并校验 SHA-256 */
    fun downloadApk(context: Context, info: UpdateInfo, onProgress: (Int) -> Unit): File {
        val dir = File(context.filesDir, "updates").apply { mkdirs() }
        val target = File(dir, "AgentHub-Native-${info.versionCode}.apk")
        val tmp = File(dir, "AgentHub-Native-${info.versionCode}.apk.tmp")
        val req = Request.Builder().url(info.apkUrl).build()
        val resp = client.newCall(req).execute()
        resp.use { r ->
            if (!r.isSuccessful) throw Exception("下载失败 (HTTP ${r.code})")
            val body = r.body ?: throw Exception("下载内容为空")
            val total = body.contentLength()
            body.byteStream().use { input ->
                FileOutputStream(tmp).use { out ->
                    val buf = ByteArray(32 * 1024)
                    var read: Int
                    var done = 0L
                    var lastPct = -1
                    while (input.read(buf).also { read = it } != -1) {
                        out.write(buf, 0, read)
                        done += read
                        if (total > 0) {
                            val pct = ((done * 100) / total).toInt()
                            if (pct != lastPct) { lastPct = pct; onProgress(pct) }
                        }
                    }
                    out.fd.sync()
                }
            }
        }
        if (info.sha256.isNotBlank()) {
            val digest = MessageDigest.getInstance("SHA-256")
            tmp.inputStream().use { input ->
                val buf = ByteArray(32 * 1024)
                var read: Int
                while (input.read(buf).also { read = it } != -1) digest.update(buf, 0, read)
            }
            val actual = digest.digest().joinToString("") { "%02x".format(it) }
            if (!actual.equals(info.sha256, ignoreCase = true)) {
                tmp.delete()
                throw Exception("APK 校验失败，文件可能被损坏")
            }
        }
        if (target.exists()) target.delete()
        if (!tmp.renameTo(target)) throw Exception("保存安装包失败")
        lastDownloadedFile = target
        return target
    }

    /** 触发安装；若未授权「安装未知来源应用」则跳系统设置并返回 false（返回后用户重试即可） */
    fun installApk(context: Context, file: File): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !context.packageManager.canRequestPackageInstalls()) {
            val intent = Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:${context.packageName}")
            ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(intent)
            return false
        }
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
        return true
    }

    fun findDownloaded(context: Context, versionCode: Int): File? {
        val f = File(context.filesDir, "updates/AgentHub-Native-${versionCode}.apk")
        return if (f.exists() && f.length() > 0) f else null
    }
}
