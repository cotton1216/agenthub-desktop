package com.cotton1216.agenthub.render

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import com.cotton1216.agenthub.ui.SpeechTextLogic
import java.util.ArrayDeque
import java.util.Locale
import java.util.concurrent.CopyOnWriteArrayList

/** 消息语音播报：懒加载系统 TTS，长文分片逐片顺序朗读，支持停止、activeTag 追踪与状态监听 */
object MessageSpeaker {
    @Volatile
    var isSpeaking: Boolean = false
        private set

    @Volatile
    var activeTag: String? = null
        private set

    private val main = Handler(Looper.getMainLooper())
    private val stateListeners = CopyOnWriteArrayList<() -> Unit>()
    private var tts: TextToSpeech? = null
    private var ready = false
    private var initializing = false
    private val chunks = ArrayDeque<String>()
    private var gen = 0L
    private var onErrorOnce: ((String) -> Unit)? = null

    private val listener = object : UtteranceProgressListener() {
        override fun onStart(utteranceId: String?) {}

        override fun onDone(utteranceId: String?) {
            if (utteranceId != "tts_seq_$gen") return
            main.post { onChunkDone() }
        }

        @Deprecated("deprecated")
        override fun onError(utteranceId: String?) {
            if (utteranceId != null && utteranceId != "tts_seq_$gen") return
            main.post { onChunkError() }
        }

        override fun onError(utteranceId: String?, errorCode: Int) {
            if (utteranceId != null && utteranceId != "tts_seq_$gen") return
            main.post { onChunkError() }
        }
    }

    fun addListener(l: () -> Unit) { stateListeners.add(l) }
    fun removeListener(l: () -> Unit) { stateListeners.remove(l) }

    private fun notifyStateChanged() {
        val dispatch = Runnable { stateListeners.forEach { l -> runCatching { l() } } }
        if (Looper.myLooper() == Looper.getMainLooper()) dispatch.run() else main.post(dispatch)
    }

    private fun clearSpeaking() {
        isSpeaking = false
        activeTag = null
        notifyStateChanged()
    }

    private fun onChunkDone() {
        if (chunks.isEmpty()) {
            onErrorOnce = null
            clearSpeaking()
        } else {
            speakNextChunk()
        }
    }

    private fun onChunkError() {
        chunks.clear()
        val cb = onErrorOnce
        onErrorOnce = null
        clearSpeaking()
        cb?.invoke("语音播报中断（可能是中文语音数据未下载）")
    }

    private fun speakNextChunk() {
        val engine = tts ?: run { onChunkError(); return }
        val next = chunks.pollFirst() ?: run { onChunkDone(); return }
        val r = engine.speak(next, TextToSpeech.QUEUE_FLUSH, null, "tts_seq_$gen")
        if (r == TextToSpeech.ERROR) {
            onChunkError()
        } else {
            isSpeaking = true
            notifyStateChanged()
        }
    }

    private fun ensureInit(ctx: Context, onReady: (Boolean, String?) -> Unit) {
        val appCtx = ctx.applicationContext
        val existing = tts
        if (existing != null && ready) { onReady(true, null); return }
        if (existing != null) { try { existing.shutdown() } catch (_: Exception) {} }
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

    fun speak(ctx: Context, rawText: String, tag: String? = null, onResult: (Boolean, String?) -> Unit) {
        val list = SpeechTextLogic.chunkForSpeech(SpeechTextLogic.cleanForSpeech(rawText))
        if (list.isEmpty()) { onResult(false, "没有可朗读的文字内容"); return }
        val myGen = ++gen
        try { tts?.stop() } catch (_: Exception) {}
        chunks.clear()
        chunks.addAll(list)
        isSpeaking = false
        activeTag = tag
        notifyStateChanged()

        ensureInit(ctx) { ok, err ->
            if (myGen != gen) return@ensureInit
            if (!ok) {
                chunks.clear()
                onErrorOnce = null
                clearSpeaking()
                onResult(false, err)
                return@ensureInit
            }
            onResult(true, null)
            onErrorOnce = { e -> onResult(false, e) }
            speakNextChunk()
        }
    }

    fun stop() {
        gen++
        chunks.clear()
        onErrorOnce = null
        try { tts?.stop() } catch (_: Exception) {}
        clearSpeaking()
    }
}
