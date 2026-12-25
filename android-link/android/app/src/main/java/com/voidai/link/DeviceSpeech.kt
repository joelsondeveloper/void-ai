package com.voidai.link

import android.content.Context
import android.content.Intent
import android.media.AudioFormat
import android.os.Build
import android.os.Bundle
import android.os.ParcelFileDescriptor
import android.speech.ModelDownloadListener
import android.speech.RecognitionListener
import android.speech.RecognitionSupport
import android.speech.RecognitionSupportCallback
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import androidx.annotation.RequiresApi

/**
 * Speech to text on the phone itself. Only Android's on-device recognizer: the common one may send the audio to a
 * server, so without the on-device one there is no recognition at all, and the user is told why. Main thread only.
 */
class DeviceSpeech(private val context: Context, private val on: Events) {
    interface Events {
        fun ready()
        /** The person began, or stopped, talking. */
        fun speaking() {}
        fun silent() {}
        /** How loud it is, 0 to 1. */
        fun level(level: Float) {}
        fun partial(text: String)
        fun heard(text: String)
        /** The pt-BR pack is being installed by Android; null percent = waiting for it. */
        fun downloading(percent: Int?)
        /** `code`: the same words a browser uses ("no-speech", "not-allowed"…). */
        fun failed(message: String, code: String)
    }

    private var recognizer: SpeechRecognizer? = null

    private fun here() = Build.VERSION.SDK_INT >= 33 && SpeechRecognizer.isOnDeviceRecognitionAvailable(context)

    /** Whether pt-BR is on the phone. Does not open the microphone. */
    fun pack(answer: (SpeechPack) -> Unit) {
        if (Build.VERSION.SDK_INT < 33 || !here()) return answer(SpeechPack.MISSING)
        val speech = SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
        speech.checkRecognitionSupport(request(), context.mainExecutor, object : RecognitionSupportCallback {
            override fun onSupportResult(support: RecognitionSupport) {
                answer(SpeechPack.of(support.installedOnDeviceLanguages, support.pendingOnDeviceLanguages, support.supportedOnDeviceLanguages))
                speech.destroy()
            }
            // The recognizer does not answer this question: trying it is the only way to know.
            override fun onError(error: Int) { answer(SpeechPack.INSTALLED); speech.destroy() }
        })
    }

    /** Asks Android for the pt-BR pack, and answers with where it is when that ends. */
    fun install(answer: (SpeechPack) -> Unit) {
        if (Build.VERSION.SDK_INT < 33 || !here()) return answer(SpeechPack.MISSING)
        val speech = SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
        fun end(pack: SpeechPack) { answer(pack); speech.destroy() }
        if (Build.VERSION.SDK_INT < 34) { speech.triggerModelDownload(request()); return end(SpeechPack.PENDING) }
        speech.triggerModelDownload(request(), context.mainExecutor, object : ModelDownloadListener {
            override fun onProgress(completedPercent: Int) {}
            override fun onSuccess() = end(SpeechPack.INSTALLED)
            override fun onScheduled() = end(SpeechPack.PENDING)
            override fun onError(error: Int) = end(SpeechPack.AVAILABLE)
        })
    }

    /** `sound`: the audio to recognize (16 kHz, one channel, 16 bits) instead of the microphone. */
    fun start(sound: ParcelFileDescriptor? = null) {
        cancel()
        if (Build.VERSION.SDK_INT < 33 || !here()) {
            return on.failed("Este celular não tem o reconhecimento de fala no aparelho. O VOID não usa o da nuvem.", "service-not-allowed")
        }
        val speech = SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
        recognizer = speech
        speech.setRecognitionListener(Listener(speech))
        // The continuous listening checked the pack when it was turned on.
        if (sound != null) return speech.startListening(request().putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, sound)
            .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_CHANNEL_COUNT, 1)
            .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_ENCODING, AudioFormat.ENCODING_PCM_16BIT)
            .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_SAMPLING_RATE, RATE)
            .putStringArrayListExtra(RecognizerIntent.EXTRA_BIASING_STRINGS, arrayListOf("Void")))
        speech.checkRecognitionSupport(request(), context.mainExecutor, object : RecognitionSupportCallback {
            override fun onSupportResult(support: RecognitionSupport) {
                if (recognizer !== speech) return
                when (SpeechPack.of(support.installedOnDeviceLanguages, support.pendingOnDeviceLanguages, support.supportedOnDeviceLanguages)) {
                    SpeechPack.INSTALLED -> speech.startListening(request())
                    SpeechPack.PENDING -> on.downloading(null)
                    SpeechPack.AVAILABLE -> download(speech)
                    SpeechPack.MISSING -> on.failed("O reconhecimento do aparelho não tem o português do Brasil.", "language-not-supported")
                }
            }

            // Some makers do not answer this question: the recognizer itself then says what is missing.
            override fun onError(error: Int) { if (recognizer === speech) speech.startListening(request()) }
        })
    }

    @RequiresApi(33)
    private fun download(speech: SpeechRecognizer) {
        on.downloading(null)
        if (Build.VERSION.SDK_INT < 34) return speech.triggerModelDownload(request())
        speech.triggerModelDownload(request(), context.mainExecutor, object : ModelDownloadListener {
            override fun onProgress(completedPercent: Int) { if (recognizer === speech) on.downloading(completedPercent) }
            override fun onSuccess() { if (recognizer === speech) speech.startListening(request()) }
            override fun onScheduled() { if (recognizer === speech) on.downloading(null) }
            override fun onError(error: Int) { if (recognizer === speech) on.failed("O Android não baixou o pacote de fala em português ($error).", "language-not-supported") }
        })
    }

    private fun request() = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
        .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
        .putExtra(RecognizerIntent.EXTRA_LANGUAGE, "pt-BR")
        .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)

    /** What was said so far is enough. */
    fun finish() { recognizer?.stopListening() }

    /** Closes the microphone and forgets what was heard. */
    fun cancel() {
        val old = recognizer ?: return
        recognizer = null
        old.cancel()
        old.destroy()
    }

    private inner class Listener(private val speech: SpeechRecognizer) : RecognitionListener {
        private fun best(results: Bundle?) = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.trim() ?: ""
        override fun onReadyForSpeech(params: Bundle?) { if (recognizer === speech) on.ready() }
        override fun onPartialResults(results: Bundle?) { if (recognizer === speech) best(results).takeIf { it.isNotEmpty() }?.let(on::partial) }
        override fun onResults(results: Bundle?) {
            if (recognizer !== speech) return
            cancel()
            val text = best(results)
            if (text.isEmpty()) on.failed(SpeechPack.NOTHING, "no-speech") else on.heard(text)
        }
        override fun onError(error: Int) {
            if (recognizer !== speech) return
            cancel()
            on.failed(SpeechPack.message(error), SpeechPack.code(error))
        }
        override fun onBeginningOfSpeech() { if (recognizer === speech) on.speaking() }
        override fun onRmsChanged(rmsdB: Float) { if (recognizer === speech) on.level(MiniCore.heard(rmsdB)) }
        override fun onBufferReceived(buffer: ByteArray?) {}
        override fun onEndOfSpeech() { if (recognizer === speech) on.silent() }
        override fun onEvent(eventType: Int, params: Bundle?) {}
    }
}

/** Where the pt-BR pack is, and what each refusal means to the user. Pure. */
enum class SpeechPack {
    INSTALLED, PENDING, AVAILABLE, MISSING;

    /** The word SpeechRecognition.available() uses for it. */
    val web: String get() = when (this) { INSTALLED -> "available"; PENDING -> "downloading"; AVAILABLE -> "downloadable"; MISSING -> "unavailable" }

    companion object {
        const val NOTHING = "Não ouvi nada. Toque em Falar para tentar de novo."

        fun of(installed: List<String>, pending: List<String>, supported: List<String>): SpeechPack {
            fun has(list: List<String>) = list.any { it.replace('_', '-').equals("pt-BR", true) }
            return if (has(installed)) INSTALLED else if (has(pending)) PENDING else if (has(supported)) AVAILABLE else MISSING
        }

        /** The same refusal in the words of a browser's SpeechRecognition. */
        fun code(error: Int): String = when (error) {
            6, 7 -> "no-speech"
            3 -> "audio-capture"
            9 -> "not-allowed"
            12, 13 -> "language-not-supported"
            else -> "aborted"
        }

        /** SpeechRecognizer.ERROR_*; the numbers are part of Android's public API. */
        fun message(error: Int): String = when (error) {
            6, 7 -> NOTHING
            3 -> "O microfone não abriu. Outro app pode estar usando."
            8, 10 -> "O reconhecimento está ocupado. Tente de novo em instantes."
            9 -> "O VOID está sem a permissão do microfone."
            12, 13 -> "O português do Brasil ainda não está instalado no reconhecimento do aparelho."
            else -> "O reconhecimento do aparelho falhou ($error)."
        }
    }
}
