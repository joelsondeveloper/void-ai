package com.voidai.link

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.os.Process
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import java.nio.LongBuffer
import java.util.concurrent.LinkedBlockingQueue
import kotlin.concurrent.thread

const val RATE = 16_000
/** 200 ms: the processor handles the sound a few times a second instead of fifty. */
const val BATCH = RATE / 5
private const val FRAME = 512

/** Where the sound comes from. The microphone; a file in the debug build; one day the phone's own low-power chip. */
interface Sound {
    fun open(): Boolean
    /** Fills one batch, waiting for it. False when there is no more. */
    fun read(batch: ShortArray): Boolean
    /** Another app has the microphone: what arrives is silence. */
    val silenced: Boolean get() = false
    fun close()
}

/** The only recording of the app, and only in memory: a batch is overwritten by the next ones. */
class Microphone : Sound {
    private var record: AudioRecord? = null

    @SuppressLint("MissingPermission") // The service that uses it checks the permission before starting.
    override fun open(): Boolean {
        val made = try {
            AudioRecord.Builder().setAudioSource(MediaRecorder.AudioSource.VOICE_RECOGNITION)
                .setAudioFormat(AudioFormat.Builder().setSampleRate(RATE).setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setChannelMask(AudioFormat.CHANNEL_IN_MONO).build())
                .setBufferSizeInBytes(RATE * 2 * 2).build()
        } catch (_: Exception) { return false }
        record = made
        if (made.state != AudioRecord.STATE_INITIALIZED) { close(); return false }
        made.startRecording()
        return made.recordingState == AudioRecord.RECORDSTATE_RECORDING
    }

    override fun read(batch: ShortArray): Boolean {
        var filled = 0
        while (filled < batch.size) {
            val got = record?.read(batch, filled, batch.size - filled, AudioRecord.READ_BLOCKING) ?: return false
            if (got <= 0) return false
            filled += got
        }
        return true
    }

    override val silenced: Boolean
        get() = android.os.Build.VERSION.SDK_INT >= 29 && record?.activeRecordingConfiguration?.isClientSilenced == true

    override fun close() { record?.release(); record = null }
}

/** How likely a frame of 512 samples is speech. */
interface Scorer { fun score(frame: FloatArray): Float; fun reset(); fun close() }

/** Silero, the web's own file, as src/web/voice-vad.ts runs it: 64 samples of context before each frame, and the state carried. */
class Silero(model: ByteArray) : Scorer {
    private val runtime = OrtEnvironment.getEnvironment()
    private val session: OrtSession = OrtSession.SessionOptions().use { options ->
        options.setIntraOpNumThreads(1)
        options.setInterOpNumThreads(1)
        // Waiting by spinning would burn the battery between two frames.
        options.addConfigEntry("session.intra_op.allow_spinning", "0")
        runtime.createSession(model, options)
    }
    private val input = FloatArray(CONTEXT + FRAME)
    private var state = FloatArray(256)
    private val rate = OnnxTensor.createTensor(runtime, LongBuffer.wrap(longArrayOf(RATE.toLong())), longArrayOf())

    override fun score(frame: FloatArray): Float {
        frame.copyInto(input, CONTEXT)
        OnnxTensor.createTensor(runtime, FloatBuffer.wrap(input), longArrayOf(1, input.size.toLong())).use { sound ->
            OnnxTensor.createTensor(runtime, FloatBuffer.wrap(state), longArrayOf(2, 1, 128)).use { memory ->
                session.run(mapOf("input" to sound, "state" to memory, "sr" to rate)).use { result ->
                    val next = FloatArray(256)
                    (result.get("stateN").get() as OnnxTensor).floatBuffer.get(next)
                    state = next
                    input.copyInto(input, 0, FRAME)
                    return (result.get("output").get() as OnnxTensor).floatBuffer.get(0)
                }
            }
        }
    }

    override fun reset() { state = FloatArray(256); input.fill(0f) }
    override fun close() { rate.close(); session.close() }

    companion object {
        private const val CONTEXT = 64
        fun load(context: Context) = Silero(context.assets.open("silero_vad_16k_op15.onnx").use { it.readBytes() })
    }
}

/**
 * Stages 1 and 2 over a sound, one batch at a time: the volume always, Silero only with some sound. Gives the audio of
 * each stretch of real speech, from a little before it began. No Android here: tested on the PC.
 */
class Stages(private val scorer: Scorer, private val on: Out) {
    interface Out { fun begin(before: ShortArray); fun more(batch: ShortArray); fun end() }

    val gate = VolumeGate()
    private val turns = SpeechTurns()
    private val before = ArrayDeque<ShortArray>()
    private val frame = FloatArray(FRAME)
    private var filled = 0
    private var warm = 0
    private var talking = false
    private var length = 0
    private val levels = FloatArray(BATCH / FRAME)
    /** Batches heard, and batches that woke Silero: the numbers behind the battery. */
    var batches = 0L; private set
    var scored = 0L; private set

    fun feed(batch: ShortArray): Float {
        batches++
        for (index in levels.indices) levels[index] = VolumeGate.level(batch, index * FRAME, FRAME)
        val cold = warm == 0
        if (gate.loud(levels)) warm = WARM else if (warm > 0) warm--
        before.addLast(batch.copyOf())
        if (before.size > KEPT) before.removeFirst()
        var opened = false
        var ended = false
        if (warm > 0 || turns.speaking) {
            // The word may have begun quietly, in the batch before the sound that woke this.
            if (cold) { scorer.reset(); turns.reset(); filled = 0; before.elementAtOrNull(before.size - 2)?.let { score(it) } }
            when (score(batch)) {
                SpeechTurns.Event.REAL -> opened = !talking
                SpeechTurns.Event.END -> ended = true
                null -> {}
            }
        } else if (talking) ended = true
        if (opened) {
            talking = true
            length = 0
            on.begin(before.flatMap { it.asIterable() }.toShortArray())
        } else if (talking && length < LONGEST) {
            on.more(batch)
            if (++length == LONGEST) on.end()
        }
        if (ended && talking) { talking = false; if (length < LONGEST) on.end() }
        return levels.max()
    }

    private fun score(batch: ShortArray): SpeechTurns.Event? {
        scored++
        var event: SpeechTurns.Event? = null
        for (sample in batch) {
            frame[filled++] = sample / 32768f
            if (filled == FRAME) { filled = 0; turns.push(scorer.score(frame))?.let { event = it } }
        }
        return event
    }

    /** What came before (the VOID's own voice) is forgotten; what the room sounds like is not. */
    fun reset() {
        if (talking && length < LONGEST) on.end()
        talking = false; warm = 0; before.clear(); turns.reset(); scorer.reset(); filled = 0
    }

    private companion object {
        /** Silero stays on for 1 s after the last sound. */
        const val WARM = 5
        /** 1.2 s kept before the speech is certain. */
        const val KEPT = 6
        /** 20 s: longer than any request. */
        const val LONGEST = 100
    }
}

/**
 * Listens to the room and gives the text of what was said, one stretch of speech at a time, all on the phone. It does
 * not decide what is for the VOID: ListenService does, and `skip` drops a stretch that is not. Events on the main thread.
 */
class Ears(private val context: Context, private val sound: Sound, private val on: Events) {
    interface Events {
        /** Five times a second, only while someone draws it. */
        val wantsLevel: Boolean get() = false
        fun level(level: Float) {}
        fun partial(text: String) {}
        fun heard(text: String)
        /** The stretch ended with no words, or was skipped. */
        fun nothing() {}
        fun silenced(yes: Boolean) {}
        fun broken(message: String)
    }

    data class Count(val batches: Long, val scored: Long, val recognized: Long)

    private val main = Handler(Looper.getMainLooper())
    @Volatile private var open = true
    @Volatile private var deaf = false
    @Volatile private var recognized = 0L
    @Volatile private var stages: Stages? = null
    private var current: Stretch? = null
    private var said = Transcript()
    private var waiting: Stretch? = null
    private val tooLong = Runnable { if (current != null) { speech.cancel(); done(); on.nothing() } }

    val count: Count get() = Count(stages?.batches ?: 0, stages?.scored ?: 0, recognized)

    private val speech = DeviceSpeech(context, object : DeviceSpeech.Events {
        override fun ready() {}
        override fun partial(text: String) { if (open) on.partial(said.add(text)) }
        override fun heard(text: String) { val all = said.add(text); done(); if (open) on.heard(all) }
        override fun downloading(percent: Int?) {}
        override fun failed(message: String, code: String) {
            val all = said.text
            done()
            if (!open) return
            if (code == "no-speech" && all.isNotEmpty()) on.heard(all)
            else if (code == "no-speech" || code == "aborted") on.nothing() else on.broken(message)
        }
    })

    /** The VOID is talking, or answering: what the microphone hears now is dropped before any stage. */
    fun deaf(yes: Boolean) { deaf = yes; if (yes) skip() }

    fun start() {
        thread(name = "void-ears") {
            // The small cores: there is time, the buffer holds two seconds.
            Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND)
            var broken: String? = null
            var scorer: Scorer? = null
            try {
                scorer = Silero.load(context)
                val steps = Stages(scorer, Feed()).also { stages = it }
                if (!sound.open()) broken = "O microfone não abriu. Outro app pode estar usando."
                else listen(steps)
            } catch (error: Throwable) {
                broken = "A escuta falhou (${error.javaClass.simpleName})."
            } finally {
                sound.close()
                scorer?.close()
            }
            if (open) main.post { if (open) on.broken(broken ?: "O microfone parou.") }
        }
    }

    private fun listen(steps: Stages) {
        val batch = ShortArray(BATCH)
        var was = false
        var quiet = false
        var turn = 0
        while (open && sound.read(batch)) {
            if (deaf) { if (!was) steps.reset(); was = true; continue }
            was = false
            val level = steps.feed(batch)
            if (on.wantsLevel) main.post { if (open) on.level(level) }
            // A question to the system's audio service: every 2 s is enough to tell the notification.
            if (turn++ % 10 != 0) continue
            val now = sound.silenced
            if (now != quiet) { quiet = now; main.post { if (open) on.silenced(now) } }
        }
        steps.reset()
    }

    /** This stretch is not for the VOID. Main thread. */
    fun skip() {
        waiting?.close(); waiting = null
        if (current == null) return
        speech.cancel()
        done()
    }

    fun stop() {
        open = false
        skip()
    }

    private fun recognize(stretch: Stretch) {
        if (!open || deaf) return stretch.close()
        // One recognizer at a time: the last words of the stretch before are still being written.
        if (current != null) { waiting?.close(); waiting = stretch; return }
        current = stretch
        said = Transcript()
        recognized++
        main.postDelayed(tooLong, 30_000)
        speech.start(stretch.reader)
    }

    private fun done() {
        main.removeCallbacks(tooLong)
        current?.close()
        current = null
        waiting?.let { waiting = null; recognize(it) }
    }

    private inner class Feed : Stages.Out {
        private var stretch: Stretch? = null
        override fun begin(before: ShortArray) {
            val made = Stretch().also { stretch = it }
            made.write(before)
            main.post { recognize(made) }
        }
        override fun more(batch: ShortArray) { stretch?.write(batch) }
        override fun end() { stretch?.finish(); stretch = null }
    }

    /** The sound of one stretch on its way to the recognizer, through a pipe and a thread of its own: neither waits for the other. */
    private class Stretch {
        private val ends = ParcelFileDescriptor.createPipe()
        val reader: ParcelFileDescriptor = ends[0]
        private val queue = LinkedBlockingQueue<ByteArray>()
        @Volatile private var closed = false

        init {
            thread(name = "void-stretch") {
                try {
                    ParcelFileDescriptor.AutoCloseOutputStream(ends[1]).use { out ->
                        while (!closed) { val next = queue.take(); if (next.isEmpty()) break; out.write(next) }
                    }
                } catch (_: Exception) {} // The recognizer had enough.
            }
        }

        fun write(samples: ShortArray) {
            if (closed) return
            val bytes = ByteBuffer.allocate(samples.size * 2).order(ByteOrder.LITTLE_ENDIAN)
            bytes.asShortBuffer().put(samples)
            queue.put(bytes.array())
        }
        fun finish() { queue.put(ByteArray(0)) }
        fun close() { closed = true; queue.clear(); finish(); try { reader.close() } catch (_: Exception) {} }
    }
}
