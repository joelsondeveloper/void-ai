package com.voidai.link

import kotlin.math.hypot

/** Where the bubble goes, in pixels of the usable screen. Pure, so it is tested without a phone. */
object BubblePlace {
    data class Point(val x: Int, val y: Int)

    /** Stuck to one side; the height is a fraction, so it survives turning the screen. */
    fun edge(right: Boolean, height: Float, width: Int, tall: Int, size: Int): Point =
        Point(if (right) (width - size).coerceAtLeast(0) else 0, (height.coerceIn(0f, 1f) * (tall - size).coerceAtLeast(0)).toInt())

    /** Let go here: the nearer side. */
    fun right(x: Int, width: Int, size: Int): Boolean = x + size / 2 > width / 2

    fun height(y: Int, tall: Int, size: Int): Float = if (tall <= size) 0f else (y.toFloat() / (tall - size)).coerceIn(0f, 1f)

    fun inside(x: Int, y: Int, width: Int, tall: Int, size: Int): Point =
        Point(x.coerceIn(0, (width - size).coerceAtLeast(0)), y.coerceIn(0, (tall - size).coerceAtLeast(0)))

    /** The caption's corner: beside the bubble, towards the middle of the screen, and never out of it. */
    fun caption(bubble: Point, right: Boolean, size: Int, width: Int, height: Int, tall: Int, gap: Int): Point =
        Point((if (right) bubble.x - gap - width else bubble.x + size + gap).coerceAtLeast(0),
            (bubble.y + (size - height) / 2).coerceIn(0, (tall - height).coerceAtLeast(0)))

    /** Whether the bubble's center is over the trash, with some slack: fingers cover it. */
    fun overTrash(x: Int, y: Int, size: Int, trashX: Int, trashY: Int, trashSize: Int): Boolean =
        hypot((x + size / 2f) - (trashX + trashSize / 2f), (y + size / 2f) - (trashY + trashSize / 2f)) < trashSize * 0.9f
}
