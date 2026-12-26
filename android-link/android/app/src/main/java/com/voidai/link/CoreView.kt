package com.voidai.link

import android.annotation.SuppressLint
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.os.PowerManager
import android.provider.Settings
import android.view.Choreographer
import android.view.View

/**
 * The bubble: a dark disc with the small particle core. At rest it is one still image and costs nothing; it only draws
 * frames (about 30 a second) while listening, thinking or speaking, and never when it cannot be seen. With Android's
 * animations turned off each state is a still image.
 */
@SuppressLint("ViewConstructor")
class CoreView(context: Context, private val disc: Boolean = true) : View(context) {
    private val core = MiniCore()
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val points = Array(SHADES) { FloatArray(core.count * 2) }
    private val used = IntArray(SHADES)
    private var running = false
    /** On a window that shows, and with the screen on: a window over the apps still counts as visible when the screen goes off. */
    private val seen: Boolean get() = shown && lit
    private var shown = false
    private var lit = true
    private var last = 0L
    private var restAt = 0L
    /** How loud what is being heard is, 0 to 1. */
    var level = 0f

    var mode: MiniCore.Mode
        get() = core.mode
        set(value) {
            if (core.mode == value) return
            core.mode = value
            level = 0f
            restAt = System.nanoTime() + SETTLE
            wake()
        }

    private fun wake() {
        if (Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f) { core.settle(); invalidate(); return }
        if (running) return
        when (core.next(seen, System.nanoTime(), restAt)) {
            MiniCore.Next.NOTHING -> return
            // The talk may have ended out of sight, with the last drawing of the voice still there.
            MiniCore.Next.REST -> { core.settle(); invalidate(); return }
            MiniCore.Next.MOVE -> running = true
        }
        last = 0L
        Choreographer.getInstance().postFrameCallback(frame)
    }

    private val frame = object : Choreographer.FrameCallback {
        override fun doFrame(at: Long) {
            // Back at rest, or out of sight: no more frames.
            val next = core.next(seen, at, restAt)
            if (next != MiniCore.Next.MOVE) { running = false; if (next == MiniCore.Next.REST) { core.settle(); invalidate() }; return }
            // Asleep between two frames, instead of waking at each refresh of the screen.
            Choreographer.getInstance().postFrameCallbackDelayed(this, WAIT)
            core.step(if (last == 0L) 0.016f else (at - last) / 1e9f, if (core.mode == MiniCore.Mode.SPEAK) MiniCore.voice((at % 1_000_000_000_000L) / 1e9f) else level)
            last = at
            invalidate()
        }
    }

    override fun onVisibilityAggregated(isVisible: Boolean) {
        super.onVisibilityAggregated(isVisible)
        shown = isVisible
        if (isVisible) wake()
    }

    // Not onScreenStateChanged: it takes the always-on display for a screen that is on.
    private val screen = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            lit = intent.action == Intent.ACTION_SCREEN_ON
            if (lit) wake()
        }
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        lit = context.getSystemService(PowerManager::class.java).isInteractive
        context.registerReceiver(screen, IntentFilter(Intent.ACTION_SCREEN_ON).apply { addAction(Intent.ACTION_SCREEN_OFF) })
    }

    override fun onDetachedFromWindow() {
        try { context.unregisterReceiver(screen) } catch (_: IllegalArgumentException) {}
        super.onDetachedFromWindow()
    }

    override fun onDraw(canvas: Canvas) {
        val middle = width / 2f
        if (disc) {
            paint.isAntiAlias = true
            paint.color = Color.argb(232, 8, 8, 8)
            canvas.drawCircle(middle, middle, middle * 0.96f, paint)
        }
        used.fill(0)
        for (i in 0 until core.count) {
            val shade = (core.alpha[i] * SHADES).toInt().coerceAtMost(SHADES - 1)
            val at = used[shade]
            points[shade][at] = middle + core.x[i] * width
            points[shade][at + 1] = middle + core.y[i] * height
            used[shade] = at + 2
        }
        // Squares, as on the web: without smoothing they cost the drawing thread much less.
        paint.isAntiAlias = false
        paint.strokeWidth = core.size * resources.displayMetrics.density * 0.75f
        for (shade in 0 until SHADES) {
            paint.color = Color.argb((shade + 1) * 255 / SHADES, 255, 255, 255)
            canvas.drawPoints(points[shade], 0, used[shade], paint)
        }
    }

    private companion object {
        const val SHADES = 6
        /** About 30 frames a second on a 60 or 120 Hz screen: half the cost of 60 (docs/parity.md), and so small a core looks the same. */
        const val WAIT = 25L
        /** The way back to rest, then stillness. */
        const val SETTLE = 1_200_000_000L
    }
}
