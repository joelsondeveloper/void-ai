package com.voidai.link

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs
import kotlin.math.hypot

class MiniCoreTest {
    private fun run(core: MiniCore, seconds: Float, level: Float = 0f) = repeat((seconds * 60).toInt()) { core.step(1 / 60f, level) }
    private fun reach(core: MiniCore) = (0 until core.count).maxOf { hypot(core.x[it], core.y[it]) }

    @Test fun everyStateStaysInsideTheBubble() {
        for (mode in MiniCore.Mode.entries) {
            val core = MiniCore().apply { this.mode = mode }
            repeat(300) {
                core.step(1 / 60f, 1f)
                assertTrue(mode.name, reach(core) <= 0.451f && core.alpha.all { it in 0f..1f })
            }
        }
    }

    @Test fun aLouderVoiceMovesTheRingMore() {
        fun width(level: Float) = MiniCore().run { mode = MiniCore.Mode.LISTEN; run(this, 2f, level); reach(this) }
        assertTrue(width(1f) > width(0f) + 0.02f)
    }

    @Test fun thinkingTurnsAndRestIsAlwaysTheSameImage() {
        val core = MiniCore()
        val rest = core.x.copyOf()
        core.mode = MiniCore.Mode.THINK
        run(core, 1f)
        assertTrue((0 until core.count).any { abs(core.x[it] - rest[it]) > 0.05f })
        assertTrue(MiniCore().x.contentEquals(rest))
    }

    @Test fun aTalkThatEndsWithTheScreenOffIsAtRestWhenItComesBack() {
        val core = MiniCore()
        val rest = MiniCore()
        core.mode = MiniCore.Mode.SPEAK
        run(core, 1f)
        assertEquals(MiniCore.Next.NOTHING, core.next(false, 10, 0))
        core.mode = MiniCore.Mode.OFF
        assertEquals("still off", MiniCore.Next.NOTHING, core.next(false, 20, 15))
        assertEquals("back in time to see it settle", MiniCore.Next.MOVE, core.next(true, 14, 15))
        assertEquals(MiniCore.Next.REST, core.next(true, 20, 15))
        core.settle()
        assertEquals(rest.size, core.size, 0f)
        for (i in 0 until core.count) assertEquals(hypot(rest.x[i], rest.y[i]), hypot(core.x[i], core.y[i]), 0.02f)
    }

    @Test fun loudnessAndTheRhythmOfTheVoiceStayInRange() {
        assertEquals(0f, MiniCore.heard(-5f)); assertEquals(1f, MiniCore.heard(20f))
        assertTrue((0..2000).all { MiniCore.voice(it / 100f) in 0f..0.46f })
    }

    @Test fun theCaptionStaysBesideTheBubbleAndOnTheScreen() {
        val right = BubblePlace.edge(true, 0f, 1000, 2000, 150)
        assertEquals(BubblePlace.Point(640, 0), BubblePlace.caption(right, true, 150, 200, 200, 2000, 10))
        assertEquals(BubblePlace.Point(160, 925), BubblePlace.caption(BubblePlace.Point(0, 900), false, 150, 200, 100, 2000, 10))
    }
}
