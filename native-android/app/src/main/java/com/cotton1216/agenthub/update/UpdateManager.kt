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
import java.util.concurrent.TimeUnit

data class UpdateInfo(
    val versionName: String,
    val versionCode: Int,
    val apkUrl: String,
    val sha256: String,
    val notes: String,
    val force: Boolean
)

object UpdateManager {
    const val DEFAULT_MANIFEST_URL = "https://ah-relay.kfxh.work/dl/native-android-version.json"

    private val client = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .callTimeout(5, TimeUnit.MINUTES)
        .build()

    private var lastDownloadedFile: File? = null

    fun checkUpdate(
        manifestUrl: String = DEFAULT_MANIFEST_URL,
        manual: Boolean = true,
        cb: (hasUpdate: Boolean, info: UpdateInfo?, error: String?) -> Unit
    ) {
        val url = manifestUrl + (if (manifestUrl.contains("?")) "&" else "?") + "t=" + System.currentTimeMillis()
        val req = Request.Builder().url(url).build()
        client.newCall(req).enqueue(object : okhttp3.Callback {
            override fun onFailure(call: okhttp3.Call, e: java.io.IOException) {
                cb(false, null, e.message ?: "检查更新失败")
            }

            override fun onResponse(call: okhttp3.Call, response: okhttp3.Response) {
                response.use { resp ->
                    if (!resp.isSuccessful) {
                        cb(false, null, "检查更新失败 (HTTP ${resp.code})")
                        return
                    }
                    try {
                        val o = JSONObject(resp.body?.string() ?: "{}")
                        val notesRaw = o.opt("notes")
                        val notesStr = when (notesRaw) {
                            is org.json.JSONArray -> (0 until notesRaw.length()).joinToString("\n") { notesRaw.optString(it) }
                            null -> ""
                            else -> notesRaw.toString()
                        }
                        val info = UpdateInfo(
                            versionName = o.optString("versionName"),
                            versionCode = o.optInt("versionCode", 0),
                            // 正确字段为 apkUrl；兼容历史误写为 url 的清单
                            apkUrl = o.optString("apkUrl").ifEmpty { o.optString("url") },
                            sha256 = o.optString("sha256"),
                            notes = notesStr,
                            force = o.optBoolean("force", false)
                        )
                        if (info.versionCode > BuildConfig.VERSION_CODE && info.apkUrl.isNotEmpty()) {
                            cb(true, info, null)
                        } else if (info.versionCode > BuildConfig.VERSION_CODE && info.apkUrl.isEmpty()) {
                            // 服务端明明有更高版本，却因清单缺下载地址解析不到：必须报错，不能谎报「已是最新版本」
                            cb(false, null, "服务器有新版 v${info.versionName}，但更新清单缺少有效的 apkUrl 下载地址")
                        } else {
                            cb(false, info, null)
                        }
                    } catch (e: Exception) {
                        cb(false, null, "更新清单解析失败: ${e.message}")
                    }
                }
            }
        })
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
