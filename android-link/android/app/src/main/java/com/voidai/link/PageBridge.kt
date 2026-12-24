package com.voidai.link

import android.Manifest
import android.content.ClipData
import android.content.ClipboardManager
import android.content.pm.PackageManager
import android.os.Bundle
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import androidx.activity.ComponentActivity
import androidx.webkit.JavaScriptReplyProxy
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale

/**
 * What the VOID's page asks of the app, because a WebView has none of it (web/app/app-shell.ts): recognition on the
 * phone, the system voice, copying, and the microphone's permission. Nothing else: no file, no app, no token. Only the
 * paired VOID's main frame has the port (VoidActivity), and only text crosses it. Main thread only.
 */
class PageBridge(private val screen: ComponentActivity, private val askMicrophone: ((Boolean) -> Unit) -> Unit) {
    private var reply: JavaScriptReplyProxy? = null
    private var session = 0
    private var tts: TextToSpeech? = null
    private var ttsReady = false
    private val beforeReady = mutableListOf<() -> Unit>()

    private val speech = DeviceSpeech(screen, object : DeviceSpeech.Events {
        override fun ready() = say("ready")
        override fun speaking() = say("speech")
        override fun silent() = say("silence")
        override fun partial(text: String) = say("partial", "text" to text)
        override fun heard(text: String) { say("final", "text" to text); session = 0 }
        override fun downloading(percent: Int?) {}
        override fun failed(message: String, code: String) { say("error", "error" to code); session = 0 }
    })

    fun receive(data: String, to: JavaScriptReplyProxy) {
        reply = to
        val message = try { JSONObject(data) } catch (_: Exception) { return }
        val id = message.optInt("id")
        when (message.optString("t")) {
            "speech.pack" -> speech.pack { answer(id, it.web) }
            "speech.install" -> speech.install { answer(id, it.web) }
            "speech.start" -> start(id)
            "speech.stop" -> if (id == session) speech.finish()
            "speech.abort" -> if (id == session) hush()
            "tts.voices" -> withVoice { answer(id, voices()) }
            "tts.speak" -> withVoice { speak(id, message) }
            "tts.cancel" -> tts?.stop()
            "copy" -> answer(id, copy(message.optString("text")))
            "microphone" -> answer(id, if (granted()) "granted" else "prompt")
        }
    }

    private fun granted() = screen.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    private fun start(id: Int) {
        speech.cancel()
        session = id
        if (granted()) return speech.start()
        askMicrophone { yes ->
            if (session != id) return@askMicrophone
            if (yes) speech.start() else { say("error", "error" to "not-allowed"); session = 0 }
        }
    }

    /** Closes the microphone; the page already knows, or is told the session was cut. */
    fun hush(tell: String? = null) {
        speech.cancel()
        if (tell != null && session != 0) say("error", "error" to tell)
        session = 0
    }

    private fun say(event: String, vararg more: Pair<String, String>) {
        if (session != 0) post(JSONObject().put("t", "speech").put("id", session).put("e", event).apply { more.forEach { put(it.first, it.second) } })
    }

    private fun answer(id: Int, value: Any) = post(JSONObject().put("t", "reply").put("id", id).put("value", value))

    private fun post(message: JSONObject) { try { reply?.postMessage(message.toString()) } catch (_: Exception) {} }

    private fun copy(text: String): Boolean = try {
        screen.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("VOID", text))
        true
    } catch (_: Exception) { false }

    // ---------- the system voice ----------

    private fun withVoice(work: () -> Unit) {
        if (ttsReady) return work()
        beforeReady += work
        if (tts != null) return
        tts = TextToSpeech(screen) { status -> screen.runOnUiThread {
            ttsReady = true
            if (status == TextToSpeech.SUCCESS) {
                tts?.language = Locale.forLanguageTag("pt-BR")
                tts?.setOnUtteranceProgressListener(progress)
            }
            beforeReady.toList().also { beforeReady.clear() }.forEach { it() }
        } }
    }

    /** Portuguese voices that need no network. */
    private fun voices() = JSONArray().apply {
        val all = try { tts?.voices } catch (_: Exception) { null } ?: emptySet()
        all.filter { it.locale.language == "pt" && !it.isNetworkConnectionRequired }.sortedBy { it.name }.forEach {
            put(JSONObject().put("voiceURI", it.name).put("name", it.name).put("lang", it.locale.toLanguageTag()).put("localService", true).put("default", false))
        }
    }

    private fun speak(id: Int, message: JSONObject) {
        val engine = tts ?: return
        val name = message.optString("voice")
        try { engine.voices?.firstOrNull { it.name == name && !it.isNetworkConnectionRequired }?.let { engine.voice = it } } catch (_: Exception) {}
        engine.setSpeechRate(message.optDouble("rate", 1.0).toFloat())
        val options = Bundle().apply { putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, message.optDouble("volume", 1.0).toFloat()) }
        if (engine.speak(message.optString("text"), TextToSpeech.QUEUE_ADD, options, id.toString()) != TextToSpeech.SUCCESS) spoken(id.toString(), "error", "synthesis-failed")
    }

    private val progress = object : UtteranceProgressListener() {
        override fun onStart(id: String) = spoken(id, "start")
        override fun onRangeStart(id: String, start: Int, end: Int, frame: Int) = spoken(id, "boundary")
        override fun onDone(id: String) = spoken(id, "end")
        @Deprecated("Deprecated in Java") override fun onError(id: String) = spoken(id, "error", "synthesis-failed")
        override fun onError(id: String, code: Int) = spoken(id, "error", "synthesis-failed")
    }

    private fun spoken(id: String, event: String, error: String = "") {
        val number = id.toIntOrNull() ?: return
        screen.runOnUiThread { post(JSONObject().put("t", "tts").put("id", number).put("e", event).put("error", error)) }
    }

    fun close() {
        hush()
        reply = null
        tts?.shutdown()
        tts = null
    }
}
