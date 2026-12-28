package com.cotton1216.agenthub.model

import org.json.JSONArray
import org.json.JSONObject

data class SessionItem(
    val id: String,
    val agentType: String,
    val title: String,
    val cwd: String,
    val updatedAt: Long,
    val messageCount: Long,
    val pinned: Boolean,
    val unread: Int,
    val snippet: String,
    val preview: String = ""
) {
    companion object {
        fun fromJson(o: JSONObject) = SessionItem(
            id = o.optString("id"),
            agentType = o.optString("agent_type"),
            title = o.optString("title").ifEmpty { "未命名会话" },
            cwd = o.optString("cwd"),
            updatedAt = o.optLong("updated_at", 0L),
            messageCount = o.optLong("message_count", 0L),
            pinned = o.optBoolean("pinned", o.optInt("pinned", 0) == 1),
            unread = o.optInt("unread", 0),
            snippet = o.optString("snippet"),
            preview = o.optString("preview")
        )
    }
}

data class MessageFile(
    val name: String,
    val path: String,
    val size: Long,
    val mime: String
)

data class ProgressStep(
    val name: String,
    val title: String,
    val status: String
)

data class MessageItem(
    val id: String,
    val seq: Long,
    val role: String,
    val kind: String,
    val body: String,
    val at: Long,
    val status: String,         // meta.status: running / completed / interrupted / failed / ''
    val stepCount: Int,
    val forked: Boolean,
    val images: List<String>,   // data:image/... base64、http(s) 或本机图片路径
    val files: List<MessageFile> = emptyList(),
    val currentText: String = "",
    val runningTool: String = "",
    val steps: List<ProgressStep> = emptyList(),
    val reasoning: String = "",
    val timeApprox: Boolean = false,
    val fromLabel: String = "",
    val fromAgentType: String = "",
    val targetLabel: String = ""
) {
    val isUser: Boolean get() = role == "user"
    val isRunningProgress: Boolean get() = kind == "progress" && status == "running"
    val isProgress: Boolean get() = kind == "progress"

    companion object {
        fun fromJson(o: JSONObject): MessageItem {
            val meta = o.optJSONObject("meta")
            val imgs = mutableListOf<String>()
            val arr: JSONArray? = meta?.optJSONArray("images")
            if (arr != null) {
                for (i in 0 until arr.length()) {
                    val item = arr.opt(i)
                    val src = when (item) {
                        is JSONObject -> item.optString("src")
                        is String -> item
                        else -> ""
                    }
                    if (src.isNotEmpty()) imgs.add(src)
                }
            }
            val files = mutableListOf<MessageFile>()
            val farr = meta?.optJSONArray("files")
            if (farr != null) {
                for (i in 0 until farr.length()) {
                    val fo = farr.optJSONObject(i) ?: continue
                    val fname = fo.optString("name")
                    val fpath = fo.optString("path")
                    if (fname.isNotEmpty() && fpath.isNotEmpty()) files.add(MessageFile(fname, fpath, fo.optLong("size", 0), fo.optString("mime")))
                }
            }
            val reasoningText = run {
                val b = StringBuilder()
                val barr = meta?.optJSONArray("blocks")
                if (barr != null) {
                    for (i in 0 until barr.length()) {
                        val bo = barr.optJSONObject(i) ?: continue
                        if (bo.optString("type") == "reasoning") {
                            val t = bo.optString("text").trim()
                            if (t.isNotEmpty()) { if (b.isNotEmpty()) b.append("\n\n"); b.append(t) }
                        }
                    }
                }
                b.toString()
            }
            return MessageItem(
                id = o.optString("id"),
                seq = o.optLong("seq", 0L),
                role = o.optString("role"),
                kind = o.optString("kind", "chat"),
                body = o.optString("body"),
                at = o.optLong("at", 0L),
                status = meta?.optString("status").orEmpty(),
                stepCount = meta?.optJSONArray("steps")?.length() ?: 0,
                forked = meta?.optBoolean("forked", false) == true,
                images = imgs,
                files = files,
                currentText = meta?.optString("currentText").orEmpty(),
                runningTool = meta?.optString("runningTool").orEmpty(),
                steps = run {
                    val out = mutableListOf<ProgressStep>()
                    val sarr = meta?.optJSONArray("steps")
                    if (sarr != null) {
                        for (i in 0 until sarr.length()) {
                            when (val it = sarr.opt(i)) {
                                is JSONObject -> out.add(ProgressStep(it.optString("name"), it.optString("title").ifEmpty { it.optString("detail") }, it.optString("status")))
                                is String -> if (it.isNotBlank()) out.add(ProgressStep("工具", it, ""))
                            }
                        }
                    }
                    out
                },
                reasoning = reasoningText,
                timeApprox = meta?.optBoolean("timeApprox", false) == true,
                fromLabel = meta?.optString("fromLabel").orEmpty(),
                fromAgentType = meta?.optString("fromAgentType").orEmpty(),
                targetLabel = meta?.optString("targetLabel").orEmpty()
            )
        }
    }
}

data class NoticeItem(
    val id: String,
    val title: String,
    val body: String,
    val createdAt: Long,
    val read: Boolean
) {
    companion object {
        fun fromJson(o: JSONObject) = NoticeItem(
            id = o.optString("id"),
            title = o.optString("title"),
            body = o.optString("body"),
            createdAt = o.optLong("created_at", 0L),
            read = !o.isNull("read_at") && !o.optString("read_at").isNullOrEmpty() && o.optString("read_at") != "0"
        )
    }
}
