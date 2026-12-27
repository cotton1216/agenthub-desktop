package com.cotton1216.agenthub.render

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.view.Gravity
import android.view.View
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.Toast
import com.cotton1216.agenthub.R
import com.cotton1216.agenthub.ui.dp
import com.cotton1216.agenthub.ui.roundBg
import com.cotton1216.agenthub.ui.colorRes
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

    private fun copyText(ctx: Context, text: String) {
        val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        cm.setPrimaryClip(ClipData.newPlainText("AgentHub 消息", text))
        Toast.makeText(ctx, "已复制", Toast.LENGTH_SHORT).show()
    }

    private fun shareText(ctx: Context, text: String) {
        try {
            val send = Intent(Intent.ACTION_SEND).apply {
                type = "text/plain"
                putExtra(Intent.EXTRA_TEXT, text)
            }
            ctx.startActivity(Intent.createChooser(send, "分享消息"))
        } catch (_: ActivityNotFoundException) {
            Toast.makeText(ctx, "未找到可分享的应用", Toast.LENGTH_SHORT).show()
        }
    }

    /** 参考主流聊天客户端：直接挂在每条消息气泡下方的图标操作行（复制 / 语音播报 / 分享） */
    fun buildInlineActionBar(ctx: Context, rawText: String, ttsTag: String): View? {
        val text = rawText.trim()
        if (text.isEmpty()) return null
        val bar = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(ctx.dp(2), 0, ctx.dp(2), 0)
        }
        val normalColor = ctx.colorRes(R.color.ah_muted)
        val accentColor = ctx.colorRes(R.color.ah_accent)
        val rippleBg = android.util.TypedValue()
        ctx.theme.resolveAttribute(android.R.attr.selectableItemBackgroundBorderless, rippleBg, true)
        val rippleRes = rippleBg.resourceId

        fun iconSlot(iconRes: Int, desc: String, onClick: (View) -> Unit): Pair<FrameLayout, ImageView> {
            val slot = FrameLayout(ctx).apply {
                contentDescription = desc
                isClickable = true
                isFocusable = false
                setBackgroundResource(rippleRes)
                setOnClickListener { onClick(it) }
            }
            val iv = ImageView(ctx).apply {
                contentDescription = desc
                setImageResource(iconRes)
                imageTintList = android.content.res.ColorStateList.valueOf(normalColor)
            }
            slot.addView(iv, FrameLayout.LayoutParams(ctx.dp(21), ctx.dp(21), Gravity.CENTER))
            return slot to iv
        }

        val (copySlot, _) = iconSlot(R.drawable.ic_action_copy, "复制") { copyText(ctx, text) }
        val (ttsSlot, ttsIv) = iconSlot(R.drawable.ic_action_volume, "语音播报") {
            if (MessageSpeaker.isSpeaking && MessageSpeaker.activeTag == ttsTag) {
                MessageSpeaker.stop()
            } else {
                MessageSpeaker.speak(ctx, text, ttsTag) { ok, err ->
                    if (!ok && !err.isNullOrBlank()) Toast.makeText(ctx, err, Toast.LENGTH_LONG).show()
                }
            }
        }
        ttsIv.tag = ttsTag
        val (shareSlot, _) = iconSlot(R.drawable.ic_action_share, "分享") { shareText(ctx, text) }

        bar.addView(copySlot, LinearLayout.LayoutParams(ctx.dp(38), ctx.dp(32)))
        bar.addView(ttsSlot, LinearLayout.LayoutParams(ctx.dp(38), ctx.dp(32)).apply { marginStart = ctx.dp(8) })
        bar.addView(shareSlot, LinearLayout.LayoutParams(ctx.dp(38), ctx.dp(32)).apply { marginStart = ctx.dp(8) })
        return bar
    }

    /** 遍历消息容器同步所有「语音播报」图标的高亮与 contentDescription 状态 */
    fun refreshSpeakerIcons(root: View) {
        if (root is ImageView) {
            val cd = root.contentDescription?.toString()
            if ((cd == "语音播报" || cd == "停止播报") && root.tag != null) {
                val active = MessageSpeaker.isSpeaking && root.tag == MessageSpeaker.activeTag
                val ctx = root.context
                root.imageTintList = android.content.res.ColorStateList.valueOf(
                    if (active) ctx.colorRes(R.color.ah_accent) else ctx.colorRes(R.color.ah_muted)
                )
                root.contentDescription = if (active) "停止播报" else "语音播报"
                (root.parent as? View)?.contentDescription = root.contentDescription
            }
        }
        if (root is android.view.ViewGroup) {
            for (i in 0 until root.childCount) refreshSpeakerIcons(root.getChildAt(i))
        }
    }
}
