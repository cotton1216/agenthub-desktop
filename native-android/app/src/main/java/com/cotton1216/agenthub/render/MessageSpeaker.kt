package com.cotton1216.agenthub.render

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import com.cotton1216.agenthub.ui.SpeechTextLogic
import java.util.ArrayDeque
import java.util.Locale

/** 消息语音朗读：懒加载系统 TTS，长文分片逐片顺序朗读，支持停止与防旧回调串扰 */
object MessageSpeaker {
    @Volatile
    var isSpeaking: Boolean = false
        private set

    private val main = Handler(Looper.getMainLooper())
    private var tts: TextToSpeech? = null
    private var ready = false
    private var initializing = false
    private val chunks = ArrayDeque<String>()
    private var gen = 0L
    private var onDoneOnce: ((Boolean, String?) -> Unit)? = null

    private val listener = object : UtteranceProgressListener() {
        override fun onStart(utteranceId: String?) {}

        override fun onDone(utteranceId: String?) {
            main.post { onChunkDone() }
        }

        @Deprecated("deprecated")
        override fun onError(utteranceId: String?) {
            main.post { onChunkError() }
        }

        override fun onError(utteranceId: String?, errorCode: Int) {
            main.post { onChunkError() }
        }
    }

    private fun onChunkDone() {
        if (chunks.isEmpty()) {
            isSpeaking = false
            val cb = onDoneOnce
            onDoneOnce = null
            cb?.invoke(true, null)
        } else {
            speakNextChunk()
        }
    }

    private fun onChunkError() {
        chunks.clear()
        isSpeaking = false
        val cb = onDoneOnce
        onDoneOnce = null
        cb?.invoke(false, "语音朗读中断（可能是中文语音数据未下载）")
    }

    private fun speakNextChunk() {
        val engine = tts ?: run { onChunkError(); return }
        val next = chunks.pollFirst() ?: run { onChunkDone(); return }
        val r = engine.speak(next, TextToSpeech.QUEUE_FLUSH, null, "tts_seq_$gen")
        if (r == TextToSpeech.ERROR) onChunkError() else isSpeaking = true
    }

    private fun ensureInit(ctx: Context, onReady: (Boolean, String?) -> Unit) {
        val appCtx = ctx.applicationContext
        val existing = tts
        if (existing != null && ready) { onReady(true, null); return }
        if (existing != null) { try { existing.shutdown() } catch (_: Exception) {} }
        if (initializing) {
            // 正在初始化则稍后重试由调用方触发，这里直接合并一次
        }
        initializing = true
        ready = false
        tts = TextToSpeech(appCtx) { status ->
            main.post {
                initializing = false
                val engine = tts
                if (status != TextToSpeech.SUCCESS || engine == null) {
                    ready = false
                    onReady(false, "未找到可用的语音朗读引擎，请在系统设置启用「文字转语音(TTS)」或安装语音引擎")
                    return@post
                }
                val r = engine.setLanguage(Locale.CHINESE)
                if (r == TextToSpeech.LANG_MISSING_DATA || r == TextToSpeech.LANG_NOT_SUPPORTED) {
                    val r2 = engine.setLanguage(Locale.getDefault())
                    if (r2 == TextToSpeech.LANG_MISSING_DATA || r2 == TextToSpeech.LANG_NOT_SUPPORTED) {
                        ready = false
                        onReady(false, "设备缺少中文语音数据，请在系统「文字转语音输出」设置中下载中文语音包")
                        return@post
                    }
                }
                // 优先使用已下载的本地中文音色，避免网络音色语音包未下载导致朗读失败
                try {
                    val offlineZh = engine.voices?.firstOrNull { v ->
                        v.locale?.language == "zh" && !v.isNetworkConnectionRequired
                    }
                    if (offlineZh != null) engine.voice = offlineZh
                } catch (_: Exception) {}
                engine.setSpeechRate(1.0f)
                engine.setOnUtteranceProgressListener(listener)
                ready = true
                onReady(true, null)
            }
        }
    }

    fun speak(ctx: Context, rawText: String, onResult: (Boolean, String?) -> Unit) {
        val list = SpeechTextLogic.chunkForSpeech(SpeechTextLogic.cleanForSpeech(rawText))
        if (list.isEmpty()) { onResult(false, "没有可朗读的文字内容"); return }
        val myGen = ++gen
        // 先同步停掉旧任务，再重置队列
        try { tts?.stop() } catch (_: Exception) {}
        chunks.clear()
        chunks.addAll(list)
        isSpeaking = false
        onDoneOnce = onResult

        ensureInit(ctx) { ok, err ->
            if (myGen != gen) return@ensureInit
            if (!ok) {
                isSpeaking = false
                chunks.clear()
                val cb = onDoneOnce
                onDoneOnce = null
                cb?.invoke(false, err)
                return@ensureInit
            }
            onResult(true, null) // 启动成功，提示开始朗读；后续仅异常中断时再回调
            onDoneOnce = { success, e -> if (!success) onResult(false, e) }
            speakNextChunk()
        }
    }

    fun stop() {
        gen++
        chunks.clear()
        isSpeaking = false
        onDoneOnce = null
        try { tts?.stop() } catch (_: Exception) {}
    }
}
