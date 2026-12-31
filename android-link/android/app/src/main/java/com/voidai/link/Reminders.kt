package com.voidai.link

import android.app.Activity
import android.app.AlarmManager
import android.app.AlertDialog
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import org.json.JSONObject
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit

/**
 * The reminders of the secretary with the app closed: Android's side of Secretary.kt. An exact alarm for the next one, a
 * notification that rings and vibrates (or only vibrates at work), and a sync when the VOID signals, when the internet
 * is back, after each notice and once a day. No service stays running, and the text never goes to the log.
 */
class Reminders(context: Context) : Secretary.Device {
    private val app = context.applicationContext
    private val state = LinkState(app)
    private val manager = app.getSystemService(NotificationManager::class.java)
    private val alarms = app.getSystemService(AlarmManager::class.java)
    private val secretary = Secretary(this)

    /** Never on the main thread: all of these may use the network. */
    fun sync(opened: Boolean = false) { if (state.paired) secretary.sync(opened) }
    fun ring() { if (state.paired) secretary.ring() }
    fun answer(id: String, answer: String) { if (state.paired) secretary.answer(id, answer) else hide(id) }
    fun rearm() { if (state.paired) { secretary.rearm(); daily() } }
    fun summary() = secretary.summary()
    /** Without it (Android 12, when the user takes it away) the alarm may come late. */
    val exact: Boolean get() = Build.VERSION.SDK_INT < 31 || alarms.canScheduleExactAlarms()

    /** Whether a reminder would really appear and be felt: only then the VOID may count on this phone. */
    override fun able(): Boolean {
        channels()
        return NotificationManagerCompat.from(app).areNotificationsEnabled() &&
            listOf(LOUD, QUIET).all { manager.getNotificationChannel(it)?.importance != NotificationManager.IMPORTANCE_NONE }
    }

    /** The pairing is gone, and the reminders with it. */
    fun clear() {
        arm(null)
        app.getSystemService(JobScheduler::class.java).run { cancel(SOON); cancel(DAILY) }
        manager.activeNotifications.filter { it.id == NOTIFICATION }.forEach { manager.cancel(it.tag, NOTIFICATION) }
    }

    override var saved: String?
        get() = state.reminders
        set(value) { if (state.paired) state.reminders = value }

    override fun now() = System.currentTimeMillis()

    /** The whole request has 8 s, name lookup included: after that the phone rings by itself. */
    override fun post(payload: JSONObject): Secretary.Reply {
        val server = state.server ?: return Secretary.Reply.Gone
        val token = state.token() ?: return Secretary.Reply.Gone
        val task = FutureTask {
            try {
                val (status, body) = LinkApi(server, token).post("secretary", payload)
                when {
                    status == 200 -> Secretary.Reply.Ok(body)
                    status >= 500 || status == 429 || status == 408 -> Secretary.Reply.Silent
                    else -> Secretary.Reply.Refused
                }
            } catch (_: LinkApi.Revoked) { Secretary.Reply.Gone } catch (_: Exception) { Secretary.Reply.Silent }
        }
        Thread(task).start()
        val reply = try { task.get(8, TimeUnit.SECONDS) } catch (_: Exception) { Secretary.Reply.Silent }
        if (reply == Secretary.Reply.Gone) { state.forget(); clear() }
        return reply
    }

    /** In use, this phone goes first; in the pocket, it gives 3 s to the device that is. In front, the VOID's own page tells. */
    override fun grace() {
        val used = app.getSystemService(PowerManager::class.java).isInteractive && !locked() && !VoidActivity.inFront
        if (!used) Thread.sleep(3_000)
    }

    private fun locked() = app.getSystemService(KeyguardManager::class.java).isKeyguardLocked

    override fun show(card: Secretary.Card): Boolean {
        manager.notify(card.id, NOTIFICATION, notification(card))
        // It appears a moment after being asked for.
        repeat(20) {
            if (manager.activeNotifications.any { it.id == NOTIFICATION && it.tag == card.id }) return true
            Thread.sleep(50)
        }
        return false
    }

    /**
     * On the lock screen, only "Lembrete do VOID", whatever the phone's own setting is: one that comes with the phone
     * locked has no text in it, and one that came with it unlocked does not show there. The user can choose otherwise.
     */
    private fun notification(card: Secretary.Card): Notification {
        val open = state.remindersOpen
        val blind = !open && locked()
        val number = card.id.hashCode()
        val view = PendingIntent.getActivity(app, number, Intent(app, ReminderActivity::class.java).putExtra(CARD, card.id).putExtra(TEXT, card.text)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        fun button(label: String, answer: String, unlock: Boolean) = NotificationCompat.Action.Builder(0, label, PendingIntent.getBroadcast(app, number,
            Intent(app, ReminderReceiver::class.java).setAction("$ANSWER.$answer").putExtra(CARD, card.id), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
            .setAuthenticationRequired(unlock).build()
        return NotificationCompat.Builder(app, if (card.quiet) QUIET else LOUD).setSmallIcon(R.drawable.ic_bubble)
            .setContentTitle(if (blind) "Lembrete do VOID" else "VOID").setContentText(if (blind) "Toque para ver." else card.text)
            .apply { if (!blind) setStyle(NotificationCompat.BigTextStyle().bigText(card.text)) }
            .setVisibility(if (open || blind) NotificationCompat.VISIBILITY_PUBLIC else NotificationCompat.VISIBILITY_SECRET)
            .setCategory(NotificationCompat.CATEGORY_REMINDER).setPriority(NotificationCompat.PRIORITY_HIGH)
            .setContentIntent(view).setAutoCancel(false).setOnlyAlertOnce(true)
            // Nobody should finish, without unlocking, something that cannot be read.
            .addAction(button("Feito", Secretary.DONE, blind)).addAction(button("Adiar 10 min", Secretary.SNOOZED, false)).build()
    }

    override fun hide(id: String) = manager.cancel(id, NOTIFICATION)

    /**
     * setAlarmClock is the one alarm Android promises on time in a sleeping phone: the system leaves
     * Doze shortly before it, so there is network too (developer.android.com, "Doze"). The price is the small clock in the status bar while there is one to come.
     */
    override fun arm(at: Long?) {
        val ring = PendingIntent.getBroadcast(app, 0, Intent(app, ReminderReceiver::class.java).setAction(RING), PendingIntent.FLAG_IMMUTABLE)
        if (at == null) return alarms.cancel(ring)
        val show = PendingIntent.getActivity(app, 0, Intent(app, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        if (exact) alarms.setAlarmClock(AlarmManager.AlarmClockInfo(at, show), ring)
        else alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, ring)
    }

    override fun later(delay: Long) { job(SOON) { setMinimumLatency(delay) } }

    private fun daily() {
        if (app.getSystemService(JobScheduler::class.java).getPendingJob(DAILY) == null) job(DAILY) { setPeriodic(Secretary.DAY) }
    }

    private fun job(id: Int, whenever: JobInfo.Builder.() -> Unit) {
        app.getSystemService(JobScheduler::class.java).schedule(JobInfo.Builder(id, ComponentName(app, ReminderJob::class.java))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPersisted(true).apply(whenever).build())
    }

    private fun channels() {
        manager.createNotificationChannel(NotificationChannel(LOUD, "Lembretes", NotificationManager.IMPORTANCE_HIGH)
            .apply { enableVibration(true); vibrationPattern = PATTERN })
        manager.createNotificationChannel(NotificationChannel(QUIET, "Lembretes no trabalho (só vibra)", NotificationManager.IMPORTANCE_HIGH)
            .apply { setSound(null, null); enableVibration(true); vibrationPattern = PATTERN })
    }

    companion object {
        const val RING = "com.voidai.link.RING_REMINDER"
        const val ANSWER = "com.voidai.link.ANSWER_REMINDER"
        const val CARD = "card"
        const val TEXT = "text"
        const val NOTIFICATION = 7_005
        private const val LOUD = "void-reminder"
        private const val QUIET = "void-reminder-quiet"
        private const val SOON = 7_101
        private const val DAILY = 7_102
        private val PATTERN = longArrayOf(0, 500, 250, 500, 250, 500)
    }
}

/** The alarm, the notification's buttons, and what may have dropped the alarm or silenced the reminders. */
class ReminderReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action ?: return
        val pending = goAsync()
        Thread {
            try {
                val reminders = Reminders(context)
                when {
                    action == Reminders.RING -> reminders.ring()
                    action.startsWith(Reminders.ANSWER + ".") -> intent.getStringExtra(Reminders.CARD)?.let { reminders.answer(it, action.substringAfterLast('.')) }
                    else -> {
                        // First the alarm, which needs no network.
                        reminders.rearm()
                        Link(context).hello()
                        reminders.sync()
                    }
                }
            } finally { pending.finish() }
        }.start()
    }
}

/** The internet is back, or a day has passed. */
class ReminderJob : JobService() {
    override fun onStartJob(params: JobParameters): Boolean {
        Thread { try { Reminders(this).sync() } finally { jobFinished(params, false) } }.start()
        return true
    }

    override fun onStopJob(params: JobParameters) = true
}

/** The reminder itself, on touching the notification: Android asks to unlock before opening it. Works without internet. */
class ReminderActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val id = intent.getStringExtra(Reminders.CARD) ?: return finish()
        fun reply(answer: String) {
            val app = applicationContext
            Thread { Reminders(app).answer(id, answer) }.start()
        }
        AlertDialog.Builder(this).setTitle("VOID").setMessage(intent.getStringExtra(Reminders.TEXT))
            .setPositiveButton("Feito") { _, _ -> reply(Secretary.DONE) }
            .setNeutralButton("Adiar 10 min") { _, _ -> reply(Secretary.SNOOZED) }
            .setNegativeButton("Dispensar") { _, _ -> reply(Secretary.IGNORED) }
            .setOnDismissListener { finish() }.show()
    }
}
