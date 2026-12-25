package com.voidai.link

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder

class ListeningTest {
    private val root = generateSequence(File("").absoluteFile) { it.parentFile }.first { File(it, "web/public/models").isDirectory }

    private fun wav(name: String): ShortArray {
        val bytes = File(root, "tests/fixtures/voice/$name").readBytes()
        return ShortArray((bytes.size - 44) / 2).also { ByteBuffer.wrap(bytes, 44, it.size * 2).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer().get(it) }
    }

    private class Heard : Stages.Out {
        val stretches = mutableListOf<Int>()
        var open = 0
        override fun begin(before: ShortArray) { open++; stretches += before.size }
        override fun more(batch: ShortArray) { stretches[stretches.lastIndex] += batch.size }
        override fun end() { open-- }
    }

    /** Two seconds of a quiet room, the sound, two more seconds. */
    private fun run(sound: ShortArray, scorer: Scorer): Pair<Heard, Stages> {
        val heard = Heard()
        val stages = Stages(scorer, heard)
        val all = ShortArray(RATE * 2) { ((it * 7919) % 5 - 2).toShort() } + sound + ShortArray(RATE * 2)
        for (at in 0..all.size - BATCH step BATCH) stages.feed(all.copyOfRange(at, at + BATCH))
        return heard to stages
    }

    private fun silero() = Silero(File(root, "web/public/models/silero_vad_16k_op15.onnx").readBytes())

    @Test fun onlyWhatBeginsWithTheWordIsForTheVoid() {
        assertEquals("abre o YouTube", Wake.command("Void, abre o YouTube"))
        assertEquals("que horas são?", Wake.command("ei void que horas são?"))
        assertEquals("", Wake.command("Voide."))
        assertEquals("toca música", Wake.command("E aí, vóide, toca música"))
        assertNull(Wake.command("eu acho que o void é legal"))
        assertNull(Wake.command("avoid isso"))
        assertNull(Wake.command(""))
        assertFalse(Wake.hopeless("eu acho que"))
        assertTrue(Wake.hopeless("eu acho que o void"))
        assertFalse(Wake.hopeless("void abre o meu calendário de amanhã"))
    }

    @Test fun theUserTeachesHowThePhoneWritesIt() {
        assertNull(Wake.command("voz de abre o YouTube"))
        Wake.taught = listOf(Wake.words("Voz de"))
        try {
            assertEquals("abre o YouTube", Wake.command("voz de abre o YouTube"))
            assertEquals("", Wake.command("ei voz de"))
            assertNull(Wake.command("a voz de alguém"))
        } finally { Wake.taught = emptyList() }
        assertTrue(Wake.teachable("voz de"))
        assertFalse("everybody begins with it", Wake.teachable("Vou"))
        assertFalse(Wake.teachable("isso é uma frase inteira"))
    }

    @Test fun aYesHeardWithoutATouchIsKeptBack() {
        for (yes in listOf("sim", "Pode ir.", "isso mesmo", "manda ver", "OK", "sim, por favor")) assertTrue(yes, Wake.confirms(yes))
        for (no in listOf("que horas são", "abre o YouTube", "não", "cancela")) assertFalse(no, Wake.confirms(no))
    }

    /** As the owner's phone wrote them. */
    @Test fun whatTheRecognizerLetsGoOfIsKept() {
        fun all(vararg partials: String) = Transcript().run { partials.forEach(::add); text }
        assertEquals("void Que horas são agora", all("vo", "que", "void que horas", "que horas", "Que horas são", "Que horas são agora"))
        assertEquals("Ei vó abre o YouTube", all("e", "Ei", "Ei vo", "Ei vó", "abre", "abre o", "abre o YouTube"))
        assertEquals("amanhã eu vou ao mercado", all("amanhã", "amanhã eu", "amanhã eu vou", "amanhã eu vou ao mercado"))
        assertEquals("the whole again, once", "void que horas são", all("void", "void que horas", "que horas", "void que horas são"))
        assertEquals("", all(""))
    }

    @Test fun aQuietRoomNeverWakesTheSpeechDetector() {
        var asked = 0
        val (heard, stages) = run(ShortArray(RATE * 10) { ((it * 31) % 7 - 3).toShort() },
            object : Scorer { override fun score(frame: FloatArray): Float { asked++; return 1f }; override fun reset() {}; override fun close() {} })
        assertEquals(0, asked)
        assertEquals(0L, stages.scored)
        assertTrue(heard.stretches.isEmpty())
    }

    @Test fun aFanBecomesSilence() {
        val gate = VolumeGate()
        val fan = FloatArray(6) { 0.02f }
        repeat(20) { gate.loud(fan) }
        assertFalse(gate.loud(fan))
        assertTrue(gate.loud(FloatArray(6) { 0.06f }))
    }

    @Test fun speechIsOneStretchFromBeforeItBegan() {
        val speech = wav("fala.wav")
        val (heard, stages) = run(speech, silero())
        assertEquals("every stretch ends", 0, heard.open)
        assertTrue("some speech", heard.stretches.isNotEmpty())
        assertTrue("most of it is kept: ${heard.stretches} of ${speech.size}", heard.stretches.sum() > speech.size * 0.8)
        assertTrue("silence costs nothing", stages.scored < stages.batches)
    }

    @Test fun noiseIsNotSpeech() {
        for (name in listOf("ruido.wav", "silencio.wav")) assertTrue(name, run(wav(name), silero()).first.stretches.isEmpty())
    }

    @Test fun theProtectionsTurnItOff() {
        val rules = ListenRules()
        assertNull(rules.stop(25, false, 3, 0))
        assertEquals(ListenRules.Stop.BATTERY, rules.stop(24, false, 3, 0))
        assertNull("charging", rules.stop(5, true, 3, 0))
        assertEquals(ListenRules.Stop.IDLE, rules.stop(90, false, 3, 30 * 60_000L))
        assertNull(rules.copy(idleMinutes = 0).stop(90, false, 3, 900 * 60_000L))
        val night = rules.copy(night = true, nightFrom = 23, nightTo = 6)
        assertEquals(ListenRules.Stop.NIGHT, night.stop(90, false, 23, 0))
        assertEquals(ListenRules.Stop.NIGHT, night.stop(90, false, 5, 0))
        assertNull(night.stop(90, false, 6, 0))
    }

    @Test fun whatTurnedItOffEndsByItselfOnlyWhenItShould() {
        val rules = ListenRules(night = true, onPower = true)
        fun still(stop: ListenRules.Stop, wants: Boolean = true, battery: Int = 50, hour: Int = 12) = rules.still(stop, wants, battery, false, hour)
        assertEquals(ListenRules.Stop.BATTERY, still(ListenRules.Stop.BATTERY, battery = 26))
        assertNull(still(ListenRules.Stop.BATTERY, battery = 30))
        assertEquals(ListenRules.Stop.NIGHT, still(ListenRules.Stop.NIGHT, hour = 2))
        assertNull(still(ListenRules.Stop.NIGHT))
        assertEquals(ListenRules.Stop.IDLE, still(ListenRules.Stop.IDLE))
        assertEquals(ListenRules.Stop.USER, still(ListenRules.Stop.USER))
        assertNull("the charger went away: the next time starts afresh", still(ListenRules.Stop.USER, wants = false))
    }

    @Test fun theAutomaticModeFollowsTheChargerAndTheHome() {
        assertTrue(ListenRules().wants(false, false))
        assertFalse(ListenRules(onPower = true).wants(false, true))
        assertTrue(ListenRules(onHome = true).wants(false, true))
        val two = ListenRules(onPower = true, onHome = true)
        assertTrue(two.wants(true, false))
        assertFalse(two.copy(both = true).wants(true, false))
        assertTrue(two.copy(both = true).wants(true, true))
    }

    @Test fun theBatteryGoesToTheWayItWasIn() {
        val hour = 3_600_000L
        val meter = BatteryMeter()
        assertTrue(meter.mark("a", 0, 4_000_000))
        assertFalse(meter.mark("a", hour, 3_990_000))
        meter.mark("b", 2 * hour, 3_980_000)
        assertEquals(10.0, meter.totals["a"]!!.milliAmps, 0.01)
        val back = batteryMeter(meter.toJson())
        back.mark(null, 3 * hour, 3_930_000)
        assertEquals(50.0, back.totals["b"]!!.milliAmps, 0.01)
        back.mark("a", 4 * hour, 4_100_000)
        assertEquals("charging counts for nobody", 2, back.totals.size)
        back.mark("b", 5 * hour, 4_200_000)
        assertEquals("a charge that grew was plugged in unseen", 2 * hour, back.totals["a"]!!.ms)
    }
}
