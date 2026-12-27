package com.cotton1216.agenthub.ui

import android.app.Activity
import android.graphics.Color
import android.graphics.Typeface
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import com.cotton1216.agenthub.R

/**
 * 微信式按住说话悬浮层（参考松手发送 / 左下取消 / 右下编辑样式）：
 * - 按住时只更新悬浮层内绿色气泡预览，不抢占或改写底部输入框内容；
 * - 松手后给识别器短暂收尾窗口拿最终 onResults，再回调发送、转编辑或丢弃。
 */
class VoiceHoldPanel(
    private val activity: Activity,
    private val callbacks: Callbacks
) {
    interface Callbacks {
        fun onVoiceSend(text: String)
        fun onVoiceEdit(text: String)
        fun onVoiceActiveChanged(active: Boolean)
    }

    var isActive: Boolean = false
        private set

    private val handler = Handler(Looper.getMainLooper())
    private var overlayRoot: FrameLayout? = null
    private var bubbleTv: TextView? = null
    private var hintTv: TextView? = null
    private var cancelTv: TextView? = null
    private var editTv: TextView? = null

    private var recognizer: SpeechRecognizer? = null
    private var committed = ""
    private var partial = ""
    private var releasing = false
    private var pendingAction = VoiceHoldLogic.HoldAction.SEND
    private var restartAttempts = 0

    private val restartRunnable = Runnable {
        val rec = recognizer
        if (isActive && !releasing && rec != null) {
            try { rec.startListening(buildIntent()) } catch (_: Exception) {}
        }
    }

    private val finalizeRunnable = Runnable { finalizeRelease() }

    fun beginHold(): Boolean {
        if (isActive) return true
        if (!SpeechRecognizer.isRecognitionAvailable(activity)) return false
        committed = ""
        partial = ""
        releasing = false
        pendingAction = VoiceHoldLogic.HoldAction.SEND
        restartAttempts = 0
        return try {
            val rec = SpeechRecognizer.createSpeechRecognizer(activity)
            recognizer = rec
            rec.setRecognitionListener(listener)
            attachOverlay()
            isActive = true
            callbacks.onVoiceActiveChanged(true)
            rec.startListening(buildIntent())
            true
        } catch (_: Exception) {
            cleanupOverlayAndRecognizer(cancelOnly = true)
            false
        }
    }

    fun updateTouch(rawX: Float, rawY: Float) {
        if (!isActive || releasing) return
        val action = currentActionAt(rawX, rawY)
        pendingAction = action
        renderActionState(action)
    }

    fun endHold(eventCancelled: Boolean) {
        if (!isActive || releasing) return
        val action = currentActionAtLastKnown()
        if (eventCancelled || action == VoiceHoldLogic.HoldAction.CANCEL) {
            cleanupOverlayAndRecognizer(cancelOnly = true)
            return
        }
        releasing = true
        handler.removeCallbacks(restartRunnable)
        pendingAction = action
        hintTv?.text = "正在识别…"
        hintTv?.setTextColor(Color.WHITE)
        try { recognizer?.stopListening() } catch (_: Exception) {}
        handler.postDelayed(finalizeRunnable, 650L)
    }

    fun cancelAndDismiss() {
        cleanupOverlayAndRecognizer(cancelOnly = true)
    }

    private var lastTouchX = -1f
    private var lastTouchY = -1f

    private fun currentActionAt(rawX: Float, rawY: Float): VoiceHoldLogic.HoldAction {
        lastTouchX = rawX
        lastTouchY = rawY
        val cancelB = viewScreenBounds(cancelTv) ?: return VoiceHoldLogic.HoldAction.SEND
        val editB = viewScreenBounds(editTv) ?: return VoiceHoldLogic.HoldAction.SEND
        return VoiceHoldLogic.actionAt(rawX, rawY, cancelB, editB)
    }

    private fun currentActionAtLastKnown(): VoiceHoldLogic.HoldAction {
        if (lastTouchX < 0f) return pendingAction
        val cancelB = viewScreenBounds(cancelTv) ?: return pendingAction
        val editB = viewScreenBounds(editTv) ?: return pendingAction
        return VoiceHoldLogic.actionAt(lastTouchX, lastTouchY, cancelB, editB)
    }

    private fun viewScreenBounds(v: View?): VoiceHoldLogic.Bounds? {
        if (v == null || v.width == 0 || v.height == 0) return null
        val loc = IntArray(2)
        v.getLocationOnScreen(loc)
        return VoiceHoldLogic.Bounds(loc[0].toFloat(), loc[1].toFloat(), (loc[0] + v.width).toFloat(), (loc[1] + v.height).toFloat())
    }

    private fun renderActionState(action: VoiceHoldLogic.HoldAction) {
        val ctx = activity
        val greenBg = roundBg(Color.parseColor("#95EC69"), ctx.dp(28).toFloat())
        val cancelActiveBg = roundBg(Color.parseColor("#FFD7D5"), ctx.dp(28).toFloat())
        val normalBg = roundBg(Color.argb(232, 236, 239, 245), ctx.dp(28).toFloat())

        cancelTv?.background = if (action == VoiceHoldLogic.HoldAction.CANCEL) cancelActiveBg else normalBg
        cancelTv?.setTextColor(if (action == VoiceHoldLogic.HoldAction.CANCEL) Color.parseColor("#C72C31") else Color.parseColor("#1F2937"))
        editTv?.background = if (action == VoiceHoldLogic.HoldAction.EDIT) greenBg else normalBg
        editTv?.setTextColor(if (action == VoiceHoldLogic.HoldAction.EDIT) Color.parseColor("#166534") else Color.parseColor("#1F2937"))

        when (action) {
            VoiceHoldLogic.HoldAction.CANCEL -> {
                hintTv?.text = "松手 取消"
                hintTv?.setTextColor(Color.parseColor("#FF8580"))
            }
            VoiceHoldLogic.HoldAction.EDIT -> {
                hintTv?.text = "松手 编辑"
                hintTv?.setTextColor(Color.parseColor("#B9F59B"))
            }
            VoiceHoldLogic.HoldAction.SEND -> {
                hintTv?.text = "松手 发送"
                hintTv?.setTextColor(Color.WHITE)
            }
        }
    }

    private fun updateBubblePreview() {
        val text = VoiceHoldLogic.mergeVoiceText(committed, partial)
        bubbleTv?.text = if (text.isBlank()) "请开始说话…" else text
    }

    private fun buildIntent(): android.content.Intent =
        android.content.Intent(android.speech.RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(android.speech.RecognizerIntent.EXTRA_LANGUAGE_MODEL, android.speech.RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(android.speech.RecognizerIntent.EXTRA_LANGUAGE, "zh-CN")
            putExtra(android.speech.RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            putExtra(android.speech.RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 1800L)
            putExtra(android.speech.RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 1400L)
        }

    private val listener = object : RecognitionListener {
        override fun onReadyForSpeech(params: Bundle?) { restartAttempts = 0 }
        override fun onBeginningOfSpeech() { restartAttempts = 0 }
        override fun onRmsChanged(rmsdB: Float) {}
        override fun onBufferReceived(buffer: ByteArray?) {}
        override fun onEndOfSpeech() {
            if (isActive && !releasing) scheduleRestart(300L)
        }
        override fun onError(error: Int) {
            if (!isActive) return
            if (releasing) {
                handler.removeCallbacks(finalizeRunnable)
                handler.postDelayed(finalizeRunnable, 80L)
                return
            }
            when (error) {
                SpeechRecognizer.ERROR_NO_MATCH,
                SpeechRecognizer.ERROR_SPEECH_TIMEOUT,
                SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> scheduleRestart(450L)
                SpeechRecognizer.ERROR_RECOGNIZER_BUSY,
                SpeechRecognizer.ERROR_NETWORK,
                SpeechRecognizer.ERROR_SERVER,
                SpeechRecognizer.ERROR_AUDIO -> {
                    if (restartAttempts < 3) scheduleRestart(650L) else dismissWithVoiceError()
                }
                SpeechRecognizer.ERROR_CLIENT,
                SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> dismissWithVoiceError()
                else -> {
                    if (restartAttempts < 2) scheduleRestart(700L) else dismissWithVoiceError()
                }
            }
        }
        override fun onResults(results: Bundle?) {
            val best = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
            if (best.isNotBlank()) committed = VoiceHoldLogic.mergeVoiceText(committed, best)
            partial = ""
            if (!isActive) return
            updateBubblePreview()
            if (releasing) {
                handler.removeCallbacks(finalizeRunnable)
                handler.postDelayed(finalizeRunnable, 90L)
            } else {
                scheduleRestart(160L)
            }
        }
        override fun onPartialResults(partialResults: Bundle?) {
            if (!isActive || releasing) return
            val best = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
            if (best.isNotBlank()) {
                partial = best
                updateBubblePreview()
            }
        }
        override fun onEvent(eventType: Int, params: Bundle?) {}
    }

    private fun dismissWithVoiceError() {
        cleanupOverlayAndRecognizer(cancelOnly = true)
        Toast.makeText(activity, "语音识别服务暂不可用，请重试或用键盘语音输入", Toast.LENGTH_SHORT).show()
    }

    private fun scheduleRestart(delayMs: Long) {
        if (!isActive || releasing) return
        if (restartAttempts++ > 24) {
            cleanupOverlayAndRecognizer(cancelOnly = true)
            return
        }
        handler.removeCallbacks(restartRunnable)
        handler.postDelayed(restartRunnable, delayMs)
    }

    private fun finalizeRelease() {
        if (!isActive) return
        val text = VoiceHoldLogic.mergeVoiceText(committed, partial)
        val action = pendingAction
        cleanupOverlayAndRecognizer(cancelOnly = false)
        when (action) {
            VoiceHoldLogic.HoldAction.SEND -> {
                if (text.isNotBlank()) callbacks.onVoiceSend(text)
                else Toast.makeText(activity, "未识别到语音内容，请按住说话后重试", Toast.LENGTH_SHORT).show()
            }
            VoiceHoldLogic.HoldAction.EDIT -> {
                if (text.isNotBlank()) callbacks.onVoiceEdit(text)
                else Toast.makeText(activity, "未识别到语音内容", Toast.LENGTH_SHORT).show()
            }
            VoiceHoldLogic.HoldAction.CANCEL -> Unit
        }
    }

    private fun attachOverlay() {
        val ctx = activity
        val root = FrameLayout(ctx).apply {
            isClickable = true
            isFocusable = true
            setBackgroundColor(Color.argb(186, 16, 22, 30))
        }

        val centerCol = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
        }
        val bubble = TextView(ctx).apply {
            text = "请开始说话…"
            textSize = 17f
            setTextColor(Color.parseColor("#10200A"))
            setTypeface(typeface, Typeface.NORMAL)
            gravity = Gravity.CENTER
            setPadding(ctx.dp(22), ctx.dp(14), ctx.dp(22), ctx.dp(14))
            minWidth = ctx.dp(96)
            minHeight = ctx.dp(52)
            maxLines = 8
            ellipsize = android.text.TextUtils.TruncateAt.END
            setMaxWidth((ctx.resources.displayMetrics.widthPixels * 0.72f).toInt())
            background = roundBg(Color.parseColor("#95EC69"), ctx.dp(14).toFloat())
        }
        bubbleTv = bubble
        centerCol.addView(bubble)

        val hint = TextView(ctx).apply {
            text = "松手 发送"
            textSize = 15f
            gravity = Gravity.CENTER
            setPadding(ctx.dp(14), ctx.dp(4), ctx.dp(14), ctx.dp(4))
            background = roundBg(Color.argb(110, 0, 0, 0), ctx.dp(16).toFloat())
            setTextColor(Color.WHITE)
        }
        hintTv = hint
        centerCol.addView(hint, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            topMargin = ctx.dp(20)
        })

        root.addView(centerCol, FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER).apply {
            bottomMargin = ctx.dp(90)
        })

        val bottomBar = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
        }
        val normalBg = roundBg(Color.argb(232, 236, 239, 245), ctx.dp(28).toFloat())
        val cancelBtn = TextView(ctx).apply {
            text = "取消"
            textSize = 17f
            gravity = Gravity.CENTER
            setTextColor(Color.parseColor("#1F2937"))
            background = normalBg
        }
        cancelTv = cancelBtn
        bottomBar.addView(cancelBtn, LinearLayout.LayoutParams(0, ctx.dp(56), 1f))

        val editBtn = TextView(ctx).apply {
            text = "编辑"
            textSize = 17f
            gravity = Gravity.CENTER
            setTextColor(Color.parseColor("#1F2937"))
            background = roundBg(Color.argb(232, 236, 239, 245), ctx.dp(28).toFloat())
        }
        editTv = editBtn
        bottomBar.addView(editBtn, LinearLayout.LayoutParams(0, ctx.dp(56), 1f).apply {
            marginStart = ctx.dp(18)
        })

        root.addView(bottomBar, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL).apply {
            leftMargin = ctx.dp(20)
            rightMargin = ctx.dp(20)
            bottomMargin = ctx.dp(44)
        })

        val host = activity.findViewById<ViewGroup>(android.R.id.content)
        host.addView(root, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        overlayRoot = root
        root.post { renderActionState(VoiceHoldLogic.HoldAction.SEND) }
        renderActionState(VoiceHoldLogic.HoldAction.SEND)
    }

    private fun cleanupOverlayAndRecognizer(cancelOnly: Boolean) {
        val wasActive = isActive
        isActive = false
        releasing = false
        handler.removeCallbacks(restartRunnable)
        handler.removeCallbacks(finalizeRunnable)
        val rec = recognizer
        recognizer = null
        try { rec?.cancel() } catch (_: Exception) {}
        try { rec?.destroy() } catch (_: Exception) {}
        val root = overlayRoot
        overlayRoot = null
        try { (root?.parent as? ViewGroup)?.removeView(root) } catch (_: Exception) {}
        bubbleTv = null
        hintTv = null
        cancelTv = null
        editTv = null
        lastTouchX = -1f
        lastTouchY = -1f
        if (wasActive) callbacks.onVoiceActiveChanged(false)
    }
}
