package com.voidai.link

import java.text.Normalizer
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/**
 * What the continuous listening decides, without Android: the word, the volume, the speech, and when it must not be on
 * (docs/research/android-assistant.md, sections 5.1 and 5.2). Tested on the PC with the web's own fixtures.
 */
object Wake {
    /** The web's lists (src/web/voice-listening.ts); a test compares them. */
    val words = listOf("void", "voide", "vóide", "voy", "voyd", "boid", "boide", "boi", "voi")
    val greetings = listOf("ei", "oi", "olá", "fala", "e aí", "eaí", "ok", "okay", "hey", "alô", "opa")
    private val token = Regex("[\\p{L}\\p{N}]+")

    fun fold(text: String): String = Normalizer.normalize(text, Normalizer.Form.NFD).replace(Regex("\\p{M}+"), "").lowercase()

    private val wakes = words.map(::fold).toSet()
    private val hellos = greetings.map { fold(it).split(" ") }.sortedByDescending { it.size }

    /**
     * How the phone's recognizer writes this user's "void" ("voz de"), as the user taught it in the app: whole words, at
     * the start of the phrase only.
     */
    @Volatile var taught: List<List<String>> = emptyList()

    fun words(text: String): List<String> = token.findAll(text).map { fold(it.value) }.toList()

    /** Could be a "sim" to an open question (the server's list in src/desktop/intents.ts, and anything short around it). */
    fun confirms(text: String): Boolean = words(text).let { said -> said.size <= 4 && said.any { it in yes } }
    private val yes = setOf("sim", "s", "pode", "confirmo", "confirma", "confirmado", "isso", "ok", "manda", "faz", "claro")

    /** Whether it may be taught: short, and not a phrase people begin with all the time. */
    fun teachable(text: String): Boolean = words(text).let { it.size in 1..3 && it.joinToString("").length >= 2 && it.joinToString(" ") !in common }

    private val common = setOf("vou", "vo", "voce", "eu", "e", "o", "a", "de", "do", "que", "oi", "ola", "nao", "sim", "foi", "vai", "vem", "bom", "ta", "ah", "e ai")

    /**
     * What came after "void", empty for "void" alone, null when the phrase does not begin with it (a greeting may come
     * before). The web also accepts it in the middle of a phrase; here the microphone is open to the whole room.
     */
    fun command(text: String): String? {
        val found = token.findAll(text).toList()
        val said = found.map { fold(it.value) }
        val hello = hellos.firstOrNull { said.take(it.size) == it }?.size ?: 0
        for (at in setOf(hello, 0)) {
            val size = if (said.getOrNull(at) in wakes) 1
                else taught.filter { it.isNotEmpty() && said.drop(at).take(it.size) == it }.maxOfOrNull { it.size } ?: continue
            return text.substring(found[at + size - 1].range.last + 1).replace(Regex("^[\\s\\p{P}\\p{S}]+"), "").trim()
        }
        return null
    }

    /** Enough was heard to know that it is not for the VOID: no need to recognize the rest. */
    fun hopeless(partial: String): Boolean = command(partial) == null && token.findAll(partial).count() >= 4
}

/**
 * One stretch as the recognizer tells it. It splits at a short pause and starts over, so "void, que horas são" ends as
 * "que horas são": what it let go of is kept in front. And its end may come empty after a whole sentence.
 */
class Transcript {
    private var kept = ""
    private var last = ""
    val text: String get() = "$kept $last".trim()

    fun add(partial: String): String {
        val now = Wake.words(partial)
        if (now.isEmpty()) return text
        val old = Wake.words(last)
        if (kept.isNotEmpty() && now.size >= Wake.words(kept).size && now.take(Wake.words(kept).size) == Wake.words(kept)) kept = ""
        else if (old.size > now.size && old.first() != now.first()) {
            // Either only the front went ("void que horas" to "que horas"), or all of it did.
            val gone = if (old.takeLast(now.size) == now) old.size - now.size else old.size
            kept = (kept + " " + last.trim().split(Regex("\\s+")).take(gone).joinToString(" ")).trim()
        }
        last = partial.trim()
        return text
    }
}

/** Stage 1, always on and nearly free: is there any sound above the room's? It learns the room, so a fan is silence. */
class VolumeGate {
    private val first = ArrayList<Float>()
    private var floor = -1f
    val room: Float get() = floor

    val threshold: Float get() = if (floor < 0) START else min(0.08f, max(MIN, max(floor * 2.2f, floor + MIN / 2)))

    /** One batch (~200 ms): the level of each of its 32 ms pieces. */
    fun loud(levels: FloatArray): Boolean {
        val loud = levels.max() >= threshold
        val level = levels.sorted()[levels.size / 2]
        if (floor < 0) {
            first += level
            if (first.size >= 7) floor = first.sorted()[2]
        } else floor += (level - floor) * (if (loud) 0.02f else if (level < floor) 0.8f else 0.25f)
        return loud
    }

    companion object {
        const val MIN = 0.003f
        private const val START = 0.008f

        fun level(samples: ShortArray, from: Int, count: Int): Float {
            var sum = 0.0
            for (index in from until from + count) { val value = samples[index] / 32768.0; sum += value * value }
            return sqrt(sum / count).toFloat()
        }
    }
}

/** Stage 2: the web's VadMachine (src/web/voice-vad.ts) over Silero's probabilities, one frame of 512 samples (32 ms) each. */
class SpeechTurns(private val redemptionMs: Int = 900) {
    enum class Event { REAL, END }

    private var spoken = 0
    private var quiet = 0
    var speaking = false; private set
    private var real = false

    fun push(probability: Float): Event? {
        if (probability >= 0.55f) {
            quiet = 0
            if (!speaking) { speaking = true; real = false; spoken = 0 }
            spoken++
            if (!real && spoken * FRAME_MS >= 300) { real = true; return Event.REAL }
        } else if (speaking && probability < 0.4f && ++quiet * FRAME_MS >= redemptionMs) {
            val was = real
            reset()
            return if (was) Event.END else null
        }
        return null
    }

    fun reset() { speaking = false; real = false; spoken = 0; quiet = 0 }

    companion object { const val FRAME_MS = 32 }
}

/** The user's choices for the continuous listening. */
data class ListenRules(
    val minBattery: Int = 25,
    /** Minutes without "void"; 0 = never. */
    val idleMinutes: Int = 30,
    val night: Boolean = false,
    val nightFrom: Int = 0,
    val nightTo: Int = 6,
    val onPower: Boolean = false,
    val onHome: Boolean = false,
    /** With both on: only when both are true. */
    val both: Boolean = false,
) {
    /** USER: "Desligar" in the notification, with the automatic mode: off until the charger or the Wi-Fi comes back. */
    enum class Stop { BATTERY, NIGHT, IDLE, USER, BROKEN, BOOT }

    /** Why it must be off now, or null. `quietMs`: since the last "void", or since it was turned on. */
    fun stop(battery: Int, charging: Boolean, hour: Int, quietMs: Long): Stop? = when {
        !charging && battery < minBattery -> Stop.BATTERY
        night && inside(hour) -> Stop.NIGHT
        idleMinutes > 0 && quietMs >= idleMinutes * 60_000L -> Stop.IDLE
        else -> null
    }

    /**
     * Whether what turned it off still holds. The automatic mode starts afresh when its reason goes and comes back; the
     * battery and the hour end by themselves; the rest waits for the user.
     */
    fun still(stopped: Stop?, wants: Boolean, battery: Int, charging: Boolean, hour: Int): Stop? = when {
        stopped == null || !wants -> null
        stopped == Stop.BATTERY -> if (charging || battery >= minBattery + 5) null else stopped
        stopped == Stop.NIGHT -> if (night && inside(hour)) stopped else null
        else -> stopped
    }

    fun reason(stop: Stop): String = when (stop) {
        Stop.BATTERY -> "A bateria ficou abaixo de $minBattery%."
        Stop.NIGHT -> "É o seu horário sem escuta ($nightFrom h às $nightTo h)."
        Stop.IDLE -> "Passaram $idleMinutes min sem você dizer \"void\"."
        Stop.USER -> "Você desligou."
        Stop.BROKEN -> "O microfone falhou."
        Stop.BOOT -> "O celular reiniciou."
    }

    private fun inside(hour: Int) = if (nightFrom <= nightTo) hour in nightFrom until nightTo else hour >= nightFrom || hour < nightTo

    val automatic: Boolean get() = onPower || onHome

    /** Whether it should be on here and now: always, or as the automatic mode says. */
    fun wants(charging: Boolean, home: Boolean): Boolean = when {
        onPower && onHome -> if (both) charging && home else charging || home
        onPower -> charging
        onHome -> home
        else -> true
    }
}

/**
 * How much battery each way of being takes, on the phone itself: the charge at each change, only unplugged. A stretch
 * goes to the way it was in; `key` null = not measuring (charging).
 */
class BatteryMeter(private var key: String? = null, private var since: Long = 0, private var charge: Long = 0,
    val totals: MutableMap<String, Total> = mutableMapOf()) {
    data class Total(val ms: Long, val microAmpHours: Long) { val milliAmps: Double get() = if (ms == 0L) 0.0 else microAmpHours / 1000.0 / (ms / 3_600_000.0) }

    val open: Triple<String?, Long, Long> get() = Triple(key, since, charge)

    fun mark(next: String?, now: Long, chargeNow: Long): Boolean {
        if (next == key) return false
        val old = key
        // A restart of the phone puts the clock back; a charge that grew was plugged in unseen.
        if (old != null && now > since && chargeNow in 1..charge) {
            val before = totals[old] ?: Total(0, 0)
            totals[old] = Total(before.ms + now - since, before.microAmpHours + charge - chargeNow)
        }
        key = next; since = now; charge = chargeNow
        return true
    }
}
