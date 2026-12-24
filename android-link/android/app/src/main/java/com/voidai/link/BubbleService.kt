package com.voidai.link

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.content.res.Configuration
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PixelFormat
import android.os.Build
import android.os.IBinder
import android.provider.Settings
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowInsets
import android.view.WindowManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import kotlin.math.hypot

/**
 * The floating bubble over any app: tap = talk, hold = the whole VOID, drag = it sticks to a side, dropped on the
 * trash = gone from the screen (the app and the Void Link go on). It has no microphone: the tap opens ListenActivity,
 * which does. The service only keeps the window alive; standing still it does no work. While a talk goes on with that
 * screen gone (the VOID just opened an app), its core moves as the panel's would.
 */
class BubbleService : Service() {
    private lateinit var windows: WindowManager
    private lateinit var state: LinkState
    private var bubble: CoreView? = null
    private var trash: Trash? = null
    private val size by lazy { dp(SIZE) }
    private val trashSize by lazy { dp(76) }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        windows = getSystemService(WindowManager::class.java)
        state = LinkState(this)
        live = this
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // Taken off by the notification or the trash, or the permission is gone.
        if (intent?.action == ACTION_HIDE) state.bubbleHidden = true
        try {
            // The window first: since Android 15 a visible one is what allows this service from the background.
            if (wanted(this) && bubble == null) add()
            ServiceCompat.startForeground(this, NOTIFICATION, notification(),
                if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0)
        } catch (_: Exception) { stopSelf(); return START_NOT_STICKY }
        if (!wanted(this)) { stopSelf(); return START_NOT_STICKY }
        return START_STICKY
    }

    private fun notification() = NotificationCompat.Builder(this, CHANNEL.also {
        getSystemService(NotificationManager::class.java)
            .createNotificationChannel(NotificationChannel(it, "Bolinha do VOID", NotificationManager.IMPORTANCE_MIN))
    }).setSmallIcon(android.R.drawable.ic_btn_speak_now).setContentTitle("Bolinha do VOID")
        .setContentText("Toque nela para falar, segure para abrir o VOID. O microfone está desligado.")
        .setPriority(NotificationCompat.PRIORITY_MIN).setOngoing(true).setShowWhen(false)
        .addAction(0, "Tirar da tela", PendingIntent.getService(this, 2,
            Intent(this, BubbleService::class.java).setAction(ACTION_HIDE), PendingIntent.FLAG_IMMUTABLE)).build()

    private fun add() {
        val dot = CoreView(this).apply { mode = mood; contentDescription = "VOID: toque para falar, segure para abrir" }
        val place = params(size, true)
        val (wide, tall) = usable()
        BubblePlace.edge(state.bubbleRight, state.bubbleHeight, wide, tall, size).let { place.x = it.x; place.y = it.y }
        dot.setOnTouchListener(Drag(dot, place))
        dot.setOnClickListener { talk() }
        dot.setOnLongClickListener { whole(); true }
        dot.visibility = if (covers > 0) View.GONE else View.VISIBLE
        windows.addView(dot, place)
        bubble = dot
    }

    private fun talk() = go(ListenActivity::class.java)
    private fun whole() = go(VoidActivity::class.java)
    private fun go(screen: Class<*>) = try { startActivity(Intent(this, screen).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (_: Exception) {}

    /** The screen without the system bars and the camera cutout: the window's coordinates start there. */
    private fun usable(): Pair<Int, Int> {
        if (Build.VERSION.SDK_INT < 30) return resources.displayMetrics.let { it.widthPixels to it.heightPixels }
        val metrics = windows.currentWindowMetrics
        val bars = metrics.windowInsets.getInsetsIgnoringVisibility(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
        return (metrics.bounds.width() - bars.left - bars.right) to (metrics.bounds.height() - bars.top - bars.bottom)
    }

    private fun params(side: Int, touchable: Boolean) = WindowManager.LayoutParams(side, side,
        WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
        WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or (if (touchable) 0 else WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE),
        PixelFormat.TRANSLUCENT).apply { gravity = Gravity.TOP or Gravity.START }

    private inner class Drag(private val dot: View, private val place: WindowManager.LayoutParams) : View.OnTouchListener {
        private val slop = ViewConfiguration.get(this@BubbleService).scaledTouchSlop
        private var downX = 0f
        private var downY = 0f
        private var startX = 0
        private var startY = 0
        private var dragging = false
        private var held = false
        private var target: WindowManager.LayoutParams? = null
        private val hold = Runnable { held = true; dot.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS); dot.performLongClick() }

        @SuppressLint("ClickableViewAccessibility") // The click and the long click are the view's own (performClick).
        override fun onTouch(view: View, event: MotionEvent): Boolean {
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downX = event.rawX; downY = event.rawY; startX = place.x; startY = place.y
                    dragging = false; held = false
                    dot.postDelayed(hold, ViewConfiguration.getLongPressTimeout().toLong())
                }
                MotionEvent.ACTION_MOVE -> if (!held) {
                    if (!dragging && hypot(event.rawX - downX, event.rawY - downY) > slop) { dragging = true; dot.removeCallbacks(hold); openTrash() }
                    if (dragging) move((startX + event.rawX - downX).toInt(), (startY + event.rawY - downY).toInt())
                }
                MotionEvent.ACTION_UP -> {
                    dot.removeCallbacks(hold)
                    if (dragging) drop() else if (!held) dot.performClick()
                }
                MotionEvent.ACTION_CANCEL -> { dot.removeCallbacks(hold); if (dragging) { closeTrash(); settle() } }
            }
            return true
        }

        private fun move(x: Int, y: Int) {
            val (wide, tall) = usable()
            BubblePlace.inside(x, y, wide, tall, size).let { place.x = it.x; place.y = it.y }
            update()
            val over = overTrash()
            if (trash?.hot != over) { trash?.hot = over; if (over) dot.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK) }
        }

        private fun overTrash() = target?.let { BubblePlace.overTrash(place.x, place.y, size, it.x, it.y, trashSize) } ?: false

        private fun drop() {
            val gone = overTrash()
            closeTrash()
            if (!gone) return settle()
            state.bubbleHidden = true
            stopSelf()
        }

        private fun settle() {
            val (wide, tall) = usable()
            state.bubbleRight = BubblePlace.right(place.x, wide, size)
            state.bubbleHeight = BubblePlace.height(place.y, tall, size)
            val end = BubblePlace.edge(state.bubbleRight, state.bubbleHeight, wide, tall, size)
            ValueAnimator.ofInt(place.x, end.x).apply { duration = 160; addUpdateListener { place.x = it.animatedValue as Int; update() } }.start()
        }

        private fun update() { if (dot.isAttachedToWindow) windows.updateViewLayout(dot, place) }

        private fun openTrash() {
            val (wide, tall) = usable()
            val where = params(trashSize, false).apply { x = (wide - trashSize) / 2; y = tall - trashSize - dp(32) }
            target = where
            trash = Trash(this@BubbleService).also { windows.addView(it, where) }
        }

        private fun closeTrash() { trash?.let(windows::removeView); trash = null; target = null }
    }

    /** Where the bubble is dropped to leave the screen. */
    private class Trash(context: Context) : View(context) {
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        var hot = false
            set(value) { field = value; invalidate() }

        override fun onDraw(canvas: Canvas) {
            val middle = width / 2f
            val radius = middle * (if (hot) 0.94f else 0.78f)
            paint.style = Paint.Style.FILL
            paint.color = if (hot) Color.rgb(176, 32, 32) else Color.argb(232, 12, 12, 12)
            canvas.drawCircle(middle, middle, radius, paint)
            paint.style = Paint.Style.STROKE
            paint.color = Color.rgb(230, 230, 230)
            paint.strokeWidth = width * 0.035f
            val unit = radius * 0.4f
            canvas.drawLine(middle - unit, middle - unit * 0.7f, middle + unit, middle - unit * 0.7f, paint)
            canvas.drawLine(middle - unit * 0.35f, middle - unit * 1.05f, middle + unit * 0.35f, middle - unit * 1.05f, paint)
            canvas.drawRect(middle - unit * 0.75f, middle - unit * 0.7f, middle + unit * 0.75f, middle + unit, paint)
        }
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        bubble?.let(windows::removeView)
        bubble = null
        if (wanted(this)) add()
    }

    override fun onDestroy() {
        bubble?.let(windows::removeView)
        trash?.let(windows::removeView)
        bubble = null; trash = null
        if (live === this) live = null
        super.onDestroy()
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()

    /** After a restart of the phone or an update of the app. No microphone is involved. */
    class Return : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (intent.action == Intent.ACTION_BOOT_COMPLETED || intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) sync(context)
        }
    }

    companion object {
        const val CHANNEL = "void-bubble"
        const val NOTIFICATION = 7_003
        const val ACTION_HIDE = "com.voidai.link.HIDE_BUBBLE"
        private var live: BubbleService? = null
        private var covers = 0
        /** What the VOID is doing, kept for a bubble that appears in the middle of a talk. Main thread only. */
        var mood = MiniCore.Mode.OFF
            set(value) { field = value; live?.bubble?.mode = value }
        const val SIZE = 58

        fun wanted(context: Context): Boolean = LinkState(context).run { paired && bubble && !bubbleHidden } && Settings.canDrawOverlays(context)

        /** Puts the bubble on the screen or takes it off, as the user's choice says. */
        fun sync(context: Context) {
            val intent = Intent(context, BubbleService::class.java)
            if (!wanted(context)) { context.stopService(intent); return }
            try { context.startForegroundService(intent) } catch (_: Exception) {}
        }

        /** Opening the app brings back a bubble that went to the trash; one turned off in the settings stays off. */
        fun back(context: Context) { LinkState(context).bubbleHidden = false; sync(context) }

        /** The VOID's own screens hide it while they are in front. Main thread only. */
        fun cover(change: Int) {
            covers = (covers + change).coerceAtLeast(0)
            live?.bubble?.visibility = if (covers > 0) View.GONE else View.VISIBLE
        }
    }
}
