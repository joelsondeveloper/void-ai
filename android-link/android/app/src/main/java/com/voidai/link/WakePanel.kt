package com.voidai.link

import android.content.Context
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.provider.Settings
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.TextView

/**
 * What appears over any app when "void" is heard: the bubble's own core, where the bubble is or would be, and a short
 * caption. Two small windows, so the rest of the screen goes on working. A tap opens the talk screen, holding opens the
 * whole VOID. Android draws it above no lock screen and no protected screen (passwords, permissions).
 */
class WakePanel(private val context: Context, private val tapped: () -> Unit, private val held: () -> Unit) {
    private val windows = context.getSystemService(WindowManager::class.java)
    private val unit = context.resources.displayMetrics.density
    private val side = (BubbleService.SIZE * unit).toInt()
    private var core: CoreView? = null
    private var caption: TextView? = null

    /** Read by the listening's own thread too. */
    @Volatile var shown = false; private set

    fun show(mode: MiniCore.Mode, text: String?) {
        if (core == null && !open()) return
        core?.mode = mode
        // The mood also belongs to a bubble that comes back while the VOID speaks.
        BubbleService.mood = mode
        caption?.let { it.text = text.orEmpty(); it.visibility = if (text.isNullOrBlank()) View.INVISIBLE else View.VISIBLE }
    }

    fun level(level: Float) { core?.level = level }

    private fun open(): Boolean {
        if (!Settings.canDrawOverlays(context)) return false
        val state = LinkState(context)
        val (wide, tall) = usableScreen(windows, context.resources)
        val at = BubblePlace.edge(state.bubbleRight, state.bubbleHeight, wide, tall, side)
        val dot = CoreView(context).apply {
            contentDescription = "VOID: toque para falar, segure para abrir"
            setOnClickListener { tapped() }
            setOnLongClickListener { held(); true }
        }
        val words = TextView(context).apply {
            textSize = 14f
            setTextColor(Color.WHITE)
            maxLines = 2
            maxWidth = (230 * unit).toInt()
            ellipsize = TextUtils.TruncateAt.END
            setPadding((12 * unit).toInt(), (7 * unit).toInt(), (12 * unit).toInt(), (7 * unit).toInt())
            background = GradientDrawable().apply { setColor(Color.argb(232, 8, 8, 8)); cornerRadius = 16 * unit }
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
            visibility = View.INVISIBLE
        }
        // The window grows with the text away from the bubble's side; a left one is anchored to the left.
        val beside = overlay(WindowManager.LayoutParams.WRAP_CONTENT, false).apply {
            gravity = Gravity.TOP or (if (state.bubbleRight) Gravity.END else Gravity.START)
            x = side + (6 * unit).toInt()
            y = at.y + (8 * unit).toInt()
        }
        return try {
            windows.addView(dot, overlay(side, true).apply { x = at.x; y = at.y })
            core = dot
            shown = true
            windows.addView(words, beside)
            caption = words
            BubbleService.under(true)
            true
        } catch (_: Exception) { close(); false }
    }

    fun close() {
        core?.let { try { windows.removeView(it) } catch (_: Exception) {} }
        caption?.let { try { windows.removeView(it) } catch (_: Exception) {} }
        if (core != null) { BubbleService.mood = MiniCore.Mode.OFF; BubbleService.under(false) }
        core = null; caption = null; shown = false
    }
}

/** A small window over the other apps, from the top left corner. */
fun overlay(side: Int, touchable: Boolean) = WindowManager.LayoutParams(side, side,
    WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or (if (touchable) 0 else WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE),
    PixelFormat.TRANSLUCENT).apply { gravity = Gravity.TOP or Gravity.START }
