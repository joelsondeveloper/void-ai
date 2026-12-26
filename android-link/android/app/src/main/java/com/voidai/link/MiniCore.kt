package com.voidai.link

import kotlin.math.PI
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.sin
import kotlin.random.Random

/**
 * The VOID's particle core at the size of the bubble: the flat (2D) movement of web/app/particle-core.ts with the same
 * numbers (tests/AndroidApp.test.ts compares them), fewer particles and no trails. Pure, so it is tested without a phone,
 * and it allocates nothing per frame.
 */
class MiniCore(val count: Int = 160, seed: Int = 7) {
    /** R, spread, spin, bright, breathe, audio, swirl, burst, ripple, jitter, size, pull: the web's names, in this order. */
    enum class Mode(vararg val web: Float) {
        /** At rest: the web's docked "off" ring. */
        OFF(0.33f, 0.012f, 0.06f, 0.85f, 0.02f, 0f, 0f, 0f, 0f, 0f, 1.1f, 0f),
        LISTEN(0.31f, 0.025f, 0.1f, 0.95f, 0.008f, 1f, 0f, 0f, 0f, 0f, 1.6f, 1f),
        THINK(0.27f, 0.06f, 0.85f, 0.85f, 0f, 0f, 1f, 0f, 0f, 0f, 1.5f, 0f),
        SPEAK(0.31f, 0.02f, 0.14f, 1f, 0f, 0f, 0f, 0f, 1f, 0f, 1.6f, 0f),
        ERROR(0.3f, 0.09f, 0f, 0.6f, 0f, 0f, 0f, 0f, 0f, 1f, 1.4f, 0f),
    }

    /** What to draw now: nothing out of sight, frames while something happens, and the still image of the rest. */
    enum class Next { NOTHING, MOVE, REST }
    fun next(seen: Boolean, now: Long, restAt: Long): Next =
        if (!seen) Next.NOTHING else if (mode == Mode.OFF && now > restAt) Next.REST else Next.MOVE

    private val random = Random(seed)
    private val angle = FloatArray(count) { random.nextFloat() * TURN }
    private val offset = FloatArray(count) { (random.nextFloat() + random.nextFloat() + random.nextFloat() - 1.5f) / 1.5f }
    private val phase = FloatArray(count) { random.nextFloat() }
    private val twinkle = FloatArray(count) { random.nextFloat() * 20 }
    private val rotation = FloatArray(3)
    private val now = Mode.OFF.web.copyOf()
    private var time = 0f
    private var kick = 0f
    private var level = 0f

    /** Positions from the center, as fractions of the side; brightness 0 to 1. */
    val x = FloatArray(count)
    val y = FloatArray(count)
    val alpha = FloatArray(count)
    /** The particle's size, in the web's CSS pixels. */
    val size: Float get() = now[10]

    var mode = Mode.OFF
        set(value) { if (field != value) { field = value; if (value != Mode.OFF) kick = 1f } }

    init { settle() }

    /** Straight to the state's shape, without the way there: a still image. */
    fun settle() { mode.web.copyInto(now); kick = 0f; level = 0f; place() }

    fun step(seconds: Float, heard: Float) {
        val dt = seconds.coerceIn(0f, 0.05f)
        time += dt
        val ease = 1 - exp(-dt * 4.5f)
        for (i in now.indices) now[i] += (mode.web[i] - now[i]) * ease
        kick *= exp(-dt * 3.2f)
        level += (heard.coerceIn(0f, 1f) - level) * (1 - exp(-dt * 14))
        for (layer in 0..2) rotation[layer] += dt * now[2] * (when (layer) { 0 -> 1f; 1 -> 1 - 3.2f * now[6]; else -> 1 + 0.9f * now[6] }) * (1 + layer * 0.18f)
        place()
    }

    private fun place() {
        val (radius, spread, _, bright, breathe) = now
        val audio = now[5]; val swirl = now[6]; val ripple = now[8]; val jitter = now[9]; val pull = now[11]
        val breath = breathe * wave(time * 1.6f)
        for (i in 0 until count) {
            val a = angle[i]
            val p = phase[i]
            var r = radius * (1 + spread * offset[i] + breath)
            if (swirl > 0.001f) r *= 1 - swirl * (0.22f + 0.2f * wave(a * 3 + time * 2.2f + (i % 3) * 2.1f))
            if (audio > 0.001f) r += radius * audio * level * 0.2f * (0.45f + 0.55f * wave(a * 5 + time * 6 + p * 6))
            if (pull > 0.001f) r *= 1 - pull * 0.035f * max(0f, wave(time * 1.1f - p * 3))
            if (ripple > 0.001f) r += radius * ripple * level * (0.07f + 0.13f * wave(a * 6 - time * 7))
            if (kick > 0.01f) r *= 1 + kick * 0.24f * (0.4f + 0.6f * p)
            if (jitter > 0.001f) r += radius * jitter * 0.1f * (random.nextFloat() - 0.5f) * 2
            val turned = a + rotation[i % 3]
            // Never out of the bubble.
            r = r.coerceIn(0f, 0.45f)
            x[i] = r * wave(turned + QUARTER)
            y[i] = r * wave(turned)
            alpha[i] = (bright * (0.35f + 0.65f * p) * (0.72f + 0.28f * wave(time * 2 + twinkle[i]))).coerceIn(0f, 1f)
        }
    }

    companion object {
        private const val TURN = (2 * PI).toFloat()
        private const val QUARTER = TURN / 4
        private const val STEPS = 2048
        private val table = FloatArray(STEPS) { sin(it * TURN / STEPS) }

        /** The sine from a table: five for each particle of each frame. The mask also wraps negative angles. */
        fun wave(angle: Float): Float = table[(angle * (STEPS / TURN)).toInt() and (STEPS - 1)]

        /** The recognizer's loudness (about -2 to 10 dB) as the core's level. */
        fun heard(rms: Float): Float = ((rms + 1) / 9).coerceIn(0f, 1f)

        /** The rhythm of a voice while VOID speaks: syllables inside phrases. The web's ceiling for speech is 0.45. */
        fun voice(seconds: Float): Float =
            0.45f * (0.35f + 0.65f * max(0f, sin(seconds * 11.3f) * 0.6f + sin(seconds * 7.1f) * 0.4f)) * (0.6f + 0.4f * sin(seconds * 1.7f))
    }
}
