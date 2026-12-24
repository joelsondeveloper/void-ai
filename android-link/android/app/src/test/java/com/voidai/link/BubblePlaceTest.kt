package com.voidai.link

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BubblePlaceTest {
    @Test fun itSticksToTheNearerSide() {
        assertFalse(BubblePlace.right(100, 1080, 150))
        assertTrue(BubblePlace.right(700, 1080, 150))
        assertEquals(BubblePlace.Point(930, 1000), BubblePlace.edge(true, 0.5f, 1080, 2150, 150))
        assertEquals(0, BubblePlace.edge(false, 0.5f, 1080, 2150, 150).x)
    }

    @Test fun turningTheScreenKeepsItInside() {
        val height = BubblePlace.height(2000, 2150, 150)
        assertEquals(1f, height, 0.001f)
        assertEquals(BubblePlace.Point(2000, 900), BubblePlace.edge(true, height, 2150, 1050, 150))
        assertEquals(BubblePlace.Point(0, 900), BubblePlace.inside(-40, 5000, 2150, 1050, 150))
        assertEquals(0f, BubblePlace.height(10, 100, 150), 0f)
    }

    @Test fun onlyOverTheTrashItLeaves() {
        assertTrue(BubblePlace.overTrash(465, 1800, 150, 440, 1780, 200))
        assertFalse(BubblePlace.overTrash(465, 1400, 150, 440, 1780, 200))
        assertFalse(BubblePlace.overTrash(0, 1800, 150, 440, 1780, 200))
    }
}
