package com.cotton1216.agenthub.cache

import android.content.Context
import android.os.Handler
import android.os.Looper
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.Executors

/**
 * 移动端会话列表与消息详情的本地磁盘缓存（仅存应用私有目录，不落外部存储、不写日志）。
 * - 所有磁盘 IO 在单线程后台执行器完成，读结果切回主线程回调；
 * - 原子写入（临时文件 rename），防止中途杀进程导致半截 JSON；
 * - 按文件修改时间做 LRU 清理，限制占用体积。
 */
class SessionLocalCache(context: Context) {
    private val dir = File(context.filesDir, "session-cache").apply { mkdirs() }
    private val io = Executors.newSingleThreadExecutor { r ->
        Thread(r, "ah-session-cache").apply { isDaemon = true }
    }
    private val main = Handler(Looper.getMainLooper())

    data class CachedDetail(
        val session: JSONObject?,
        val messages: List<JSONObject>,
        val savedAt: Long,
    )

    private fun keyHash(key: String): String {
        val bytes = MessageDigest.getInstance("SHA-256").digest(key.toByteArray(Charsets.UTF_8))
        return bytes.take(12).joinToString("") { "%02x".format(it) }
    }

    private fun detailFile(sessionId: String) = File(dir, "detail_${keyHash(sessionId)}.json")
    private fun listFile(listKey: String) = File(dir, "list_${keyHash(listKey)}.json")

    private fun atomicWrite(file: File, content: String) {
        val tmp = File(dir, file.name + ".tmp")
        tmp.writeText(content, Charsets.UTF_8)
        if (!tmp.renameTo(file)) {
            tmp.copyTo(file, overwrite = true)
            tmp.delete()
        }
    }

    private fun trim(prefix: String, maxFiles: Int) {
        val files = dir.listFiles { f -> f.isFile && f.name.startsWith(prefix) && f.name.endsWith(".json") }
            ?.sortedByDescending { it.lastModified() } ?: return
        for (i in maxFiles until files.size) {
            try { files[i].delete() } catch (_: Exception) {}
        }
    }

    fun loadDetail(sessionId: String, onResult: (CachedDetail?) -> Unit) {
        io.execute {
            val result: CachedDetail? = try {
                val f = detailFile(sessionId)
                if (!f.exists()) null else {
                    val root = JSONObject(f.readText(Charsets.UTF_8))
                    val arr = root.optJSONArray("messages") ?: JSONArray()
                    val list = ArrayList<JSONObject>(arr.length())
                    for (i in 0 until arr.length()) {
                        arr.optJSONObject(i)?.let { list.add(it) }
                    }
                    if (list.isEmpty()) null else CachedDetail(root.optJSONObject("session"), list, root.optLong("savedAt", 0L))
                }
            } catch (_: Exception) { null }
            main.post { onResult(result) }
        }
    }

    fun saveDetail(sessionId: String, session: JSONObject?, messages: List<JSONObject>) {
        if (messages.isEmpty()) return
        // 先拷贝一层引用数组，避免后台写盘时外部列表被并发修改
        val snapshot = ArrayList(messages)
        io.execute {
            try {
                val root = JSONObject().apply {
                    put("savedAt", System.currentTimeMillis())
                    if (session != null) put("session", session)
                    put("messages", SessionCacheMerger.toJsonArray(snapshot))
                }
                atomicWrite(detailFile(sessionId), root.toString())
                trim("detail_", 200)
            } catch (_: Exception) {}
        }
    }

    fun updateSessionMeta(sessionId: String, session: JSONObject?) {
        if (session == null) return
        io.execute {
            try {
                val f = detailFile(sessionId)
                if (!f.exists()) return@execute
                val root = JSONObject(f.readText(Charsets.UTF_8))
                root.put("session", session)
                atomicWrite(f, root.toString())
            } catch (_: Exception) {}
        }
    }

    fun loadList(listKey: String, onResult: (JSONObject?) -> Unit) {
        io.execute {
            val result: JSONObject? = try {
                val f = listFile(listKey)
                if (f.exists()) JSONObject(f.readText(Charsets.UTF_8)) else null
            } catch (_: Exception) { null }
            main.post { onResult(result) }
        }
    }

    fun saveList(listKey: String, responseJson: JSONObject) {
        val snapshot = try { JSONObject(responseJson.toString()) } catch (_: Exception) { return }
        io.execute {
            try {
                atomicWrite(listFile(listKey), snapshot.toString())
                trim("list_", 24)
            } catch (_: Exception) {}
        }
    }
}
