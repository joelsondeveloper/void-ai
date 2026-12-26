package com.voidai.link

import android.Manifest
import android.app.KeyguardManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat

/**
 * The continuous listening, on only by the user's own switch: says "void" to nobody but the phone, which recognizes it
 * by itself (Ears), and then the core appears over the open app, answers and goes away. What does not begin with "void"
 * is dropped here, never sent, kept or logged. The notification shows how long it has been on and turns it off.
 * The protections (ListenRules) turn it off by themselves and say why.
 */
class ListenService : Service(), Ears.Events, Dialogue.Face {
    private val handler = Handler(Looper.getMainLooper())
    private lateinit var state: LinkState
    private lateinit var panel: WakePanel
    private lateinit var dialogue: Dialogue
    private var ears: Ears? = null
    private var on = false
    private var startedAt = 0L
    private var lastVoid = 0L
    private var silenced = false
    private var retries = 0
    /** "void" alone, or a question from the VOID: what is said next is for it, until this time. */
    private var openUntil = 0L
    private var answering = false
    private var replied = ""

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        state = LinkState(this)
        panel = WakePanel(this, { go(ListenActivity::class.java) }, { go(VoidActivity::class.java) })
        dialogue = Dialogue(this, this)
        live = this
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_OFF -> { state.turnOff(); quit(null); return START_NOT_STICKY }
            ACTION_ON -> { state.listenStopped = null; lastVoid = SystemClock.elapsedRealtime() }
        }
        if (!on) {
            startedAt = System.currentTimeMillis()
            lastVoid = SystemClock.elapsedRealtime()
        }
        try {
            ServiceCompat.startForeground(this, NOTIFICATION, notification(),
                if (Build.VERSION.SDK_INT >= 30) ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE else 0)
        } catch (_: Exception) {
            // Android only gives the microphone from behind to the default assistant, or after a touch.
            said(this, "Toque para ligar a escuta", "O Android não deixou ligar sozinha agora.")
            stopSelf()
            return START_NOT_STICKY
        }
        getSystemService(NotificationManager::class.java).cancel(STOPPED)
        on = true
        running = true
        Around.start(this)
        handler.removeCallbacks(minute)
        handler.postDelayed(minute, 60_000)
        open()
        return START_STICKY
    }

    private val minute = object : Runnable {
        override fun run() { sync(this@ListenService); if (on) handler.postDelayed(this, 60_000) }
    }

    /** The microphone is open only if nothing else of the VOID has it, and the screen is as the user chose. */
    private fun open() {
        val want = on && holds.isEmpty() && (!state.listenScreenOnly || Around.screenOn)
        if (want == (ears != null)) return
        if (want) ears = Ears(this, source(this), this).also { it.start() }
        else {
            ears?.stop(); ears = null
            if (!answering) hide()
        }
    }

    override val wantsLevel: Boolean get() = panel.shown
    override fun level(level: Float) = panel.level((level * 6).coerceAtMost(1f))

    private val expecting: Boolean get() = SystemClock.elapsedRealtime() < openUntil

    override fun partial(text: String) {
        val command = Wake.command(text)
        when {
            expecting -> { handler.removeCallbacks(hide); caption(MiniCore.Mode.LISTEN, command?.ifEmpty { text } ?: text) }
            command != null -> { handler.removeCallbacks(hide); caption(MiniCore.Mode.LISTEN, command.ifEmpty { "Ouvindo" }) }
            Wake.hopeless(text) -> ears?.skip()
        }
    }

    override fun heard(text: String) {
        val command = Wake.command(text) ?: if (expecting) text.trim() else return hideSoon(0)
        lastVoid = SystemClock.elapsedRealtime()
        if (command.isEmpty()) return expect("Ouvindo")
        openUntil = 0
        handler.removeCallbacks(hide)
        // Whoever speaks to a locked phone is not the owner until it is unlocked.
        if (getSystemService(KeyguardManager::class.java).isKeyguardLocked) {
            UnlockActivity.after = { live?.answer(command) }
            return go(UnlockActivity::class.java)
        }
        answer(command)
    }

    override fun nothing() { if (!answering && !expecting) hideSoon(0) }

    private fun expect(text: String) {
        openUntil = SystemClock.elapsedRealtime() + FOLLOW
        caption(MiniCore.Mode.LISTEN, text)
        hideSoon(FOLLOW)
    }

    private fun answer(command: String) {
        val server = state.server ?: return
        if (!VoidApi(server).signedIn) return signedOut()
        answering = true
        replied = ""
        ears?.deaf(true)
        caption(MiniCore.Mode.THINK, command)
        dialogue.ask(command, true)
    }

    // Dialogue.Face
    override fun draft(text: String) {}
    override fun reply(text: String) { replied = text; caption(MiniCore.Mode.THINK, text) }
    override fun voice(sounding: Boolean) { if (sounding) caption(MiniCore.Mode.SPEAK, replied) }
    override fun signedOut() = over("Abra o VOID e entre uma vez para falar com ele.", true, false)
    override fun over(message: String?, wrong: Boolean, spoken: Boolean) {
        answering = false
        lastVoid = SystemClock.elapsedRealtime()
        // The room still rings with the VOID's own voice for an instant.
        handler.postDelayed({ if (!answering) ears?.deaf(false) }, 400)
        if (message != null) caption(if (wrong) MiniCore.Mode.ERROR else MiniCore.Mode.OFF, message)
        else if (replied.trimEnd().endsWith("?")) return expect(replied)
        else caption(MiniCore.Mode.OFF, replied)
        hideSoon(if (spoken) BRIEF else STAY)
    }

    private fun caption(mode: MiniCore.Mode, text: String) =
        panel.show(mode, if (state.captions || mode == MiniCore.Mode.ERROR) text else null)

    private val hide = Runnable { hide() }
    private fun hideSoon(after: Long) { handler.removeCallbacks(hide); handler.postDelayed(hide, after) }
    private fun hide() { openUntil = 0; panel.close() }

    private fun go(screen: Class<*>) {
        dialogue.stop()
        answering = false
        ears?.deaf(false)
        hide()
        try { startActivity(Intent(this, screen).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (_: Exception) {}
    }

    override fun silenced(yes: Boolean) { silenced = yes; notifyAgain() }

    private var lastBroken = 0L
    override fun broken(message: String) {
        ears?.stop(); ears = null
        // It heard for a while without trouble: this failure is the first again.
        if (SystemClock.elapsedRealtime() - lastBroken > 60_000) retries = 0
        lastBroken = SystemClock.elapsedRealtime()
        // The microphone may be lost for a moment (another app, a headset). Three tries, further and further apart.
        if (++retries <= 3) { handler.postDelayed({ open() }, retries * 5_000L); return }
        state.listenStopped = ListenRules.Stop.BROKEN
        quit(message)
    }

    private fun quit(why: String?) {
        on = false
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        if (why != null) said(this, "A escuta do VOID desligou", why)
        stopSelf()
    }

    override fun onDestroy() {
        on = false
        running = false
        handler.removeCallbacksAndMessages(null)
        dialogue.stop()
        ears?.stop(); ears = null
        hide()
        if (live === this) live = null
        Around.measure()
        super.onDestroy()
    }

    private fun notifyAgain() { if (on) getSystemService(NotificationManager::class.java).notify(NOTIFICATION, notification()) }

    private fun notification() = NotificationCompat.Builder(this, channel(this, CHANNEL, "Escuta do VOID", NotificationManager.IMPORTANCE_LOW))
        .setSmallIcon(R.drawable.ic_bubble)
        .setContentTitle(if (silenced) "Escuta em pausa" else "Ouvindo \"void\"")
        .setContentText(if (silenced) "Uma chamada ou outro app está com o microfone." else "O áudio não sai do celular.")
        .setOngoing(true).setOnlyAlertOnce(true).setWhen(startedAt).setShowWhen(true).setUsesChronometer(true)
        .setContentIntent(PendingIntent.getActivity(this, 4, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE))
        .addAction(0, "Desligar", PendingIntent.getService(this, 3,
            Intent(this, ListenService::class.java).setAction(ACTION_OFF), PendingIntent.FLAG_IMMUTABLE)).build()

    companion object {
        const val CHANNEL = "void-listen"
        private const val CHANNEL_OFF = "void-listen-off"
        const val NOTIFICATION = 7_004
        private const val STOPPED = 7_005
        const val ACTION_ON = "com.voidai.link.LISTEN_ON"
        const val ACTION_OFF = "com.voidai.link.LISTEN_OFF"
        private const val FOLLOW = 8_000L
        private const val STAY = 8_000L
        private const val BRIEF = 1_500L
        private var live: ListenService? = null
        private val holds = mutableSetOf<Any>()
        var running = false; private set
        /** The microphone; the debug build may put a recording in its place to measure (ListenDebug). */
        var source: (Context) -> Sound = { Microphone() }
        /** The numbers behind the battery: batches heard, batches that reached Silero, stretches recognized. */
        val count: Ears.Count? get() = live?.ears?.count

        /** A screen of the VOID takes the microphone, and gives it back. Main thread. */
        fun hold(owner: Any) { holds += owner; live?.open() }
        fun free(owner: Any) { holds -= owner; live?.open() }

        /** Turns it on or off as the user's choices and the surroundings say. Main thread. */
        fun sync(context: Context) {
            val state = LinkState(context)
            val rules = state.rules
            val now = live?.takeIf { it.on }
            val wants = state.paired && state.listen && rules.wants(Around.charging, Around.home)
            // Turned on by hand, it does not come back by itself after the phone restarts; the automatic mode does.
            val boot = Settings.Global.getInt(context.contentResolver, Settings.Global.BOOT_COUNT, 0)
            if (boot != state.listenBoot) {
                state.listenBoot = boot
                if (wants && !rules.automatic && state.listenStopped == null) {
                    state.listenStopped = ListenRules.Stop.BOOT
                    said(context, "A escuta do VOID desligou", rules.reason(ListenRules.Stop.BOOT))
                }
            }
            var stopped = rules.still(state.listenStopped, wants, Around.battery, Around.charging, Around.hour)
            if (wants && stopped == null) {
                stopped = rules.stop(Around.battery, Around.charging, Around.hour, now?.let { SystemClock.elapsedRealtime() - it.lastVoid } ?: 0)
                if (stopped != null && now != null) said(context, "A escuta do VOID desligou", rules.reason(stopped))
            }
            if (stopped != state.listenStopped) state.listenStopped = stopped
            if (!wants || stopped != null) { now?.quit(null); return }
            if (now != null) return now.open()
            if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) return
            try { context.startForegroundService(Intent(context, ListenService::class.java)) } catch (_: Exception) {
                said(context, "Toque para ligar a escuta", "O Android não deixou ligar sozinha agora.")
            }
        }

        private fun channel(context: Context, id: String, name: String, importance: Int): String {
            context.getSystemService(NotificationManager::class.java).createNotificationChannel(NotificationChannel(id, name, importance))
            return id
        }

        /** Why it went off, with the way back. */
        private fun said(context: Context, title: String, why: String) {
            val again = PendingIntent.getForegroundService(context, 5, Intent(context, ListenService::class.java).setAction(ACTION_ON), PendingIntent.FLAG_IMMUTABLE)
            context.getSystemService(NotificationManager::class.java).notify(STOPPED,
                NotificationCompat.Builder(context, channel(context, CHANNEL_OFF, "Escuta do VOID desligada", NotificationManager.IMPORTANCE_LOW))
                    .setSmallIcon(R.drawable.ic_bubble).setContentTitle(title).setContentText(why).setAutoCancel(true)
                    .setContentIntent(again).addAction(0, "Ligar de novo", again).build())
        }
    }
}
