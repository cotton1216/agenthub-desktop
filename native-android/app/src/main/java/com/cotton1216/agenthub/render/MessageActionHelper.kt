package com.cotton1216.agenthub.render

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.view.View
import android.widget.Toast
import androidx.appcompat.widget.PopupMenu

/** 消息长按操作菜单：复制全文、系统分享、语音朗读/停止 */
object MessageActionHelper {
    fun showMenu(ctx: Context, anchor: View, fullText: String) {
        val text = fullText.trim()
        if (text.isEmpty()) {
            Toast.makeText(ctx, "当前消息没有可操作的文本", Toast.LENGTH_SHORT).show()
            return
        }
        val popup = PopupMenu(ctx, anchor)
        val speaking = MessageSpeaker.isSpeaking
        popup.menu.add(0, 1, 0, "复制")
        popup.menu.add(0, 2, 0, "分享")
        popup.menu.add(0, 3, 0, if (speaking) "停止朗读" else "语音朗读")
        popup.setOnMenuItemClickListener { item ->
            when (item.itemId) {
                1 -> {
                    val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                    cm.setPrimaryClip(ClipData.newPlainText("AgentHub 消息", text))
                    Toast.makeText(ctx, "已复制消息全文", Toast.LENGTH_SHORT).show()
                    true
                }
                2 -> {
                    try {
                        val send = Intent(Intent.ACTION_SEND).apply {
                            type = "text/plain"
                            putExtra(Intent.EXTRA_TEXT, text)
                        }
                        ctx.startActivity(Intent.createChooser(send, "分享消息"))
                    } catch (_: ActivityNotFoundException) {
                        Toast.makeText(ctx, "未找到可分享的应用", Toast.LENGTH_SHORT).show()
                    }
                    true
                }
                3 -> {
                    if (MessageSpeaker.isSpeaking) {
                        MessageSpeaker.stop()
                        Toast.makeText(ctx, "已停止朗读", Toast.LENGTH_SHORT).show()
                    } else {
                        MessageSpeaker.speak(ctx, text) { ok, err ->
                            if (!ok && err != null) Toast.makeText(ctx, err, Toast.LENGTH_LONG).show()
                            else if (ok) Toast.makeText(ctx, "开始朗读（长按消息可停止）", Toast.LENGTH_SHORT).show()
                        }
                    }
                    true
                }
                else -> false
            }
        }
        popup.show()
    }
}
