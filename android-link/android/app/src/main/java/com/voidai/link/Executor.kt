package com.voidai.link

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.ClipData
import android.content.ClipboardManager
import android.content.pm.PackageManager
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.media.AudioManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.AlarmClock
import android.provider.Settings
import android.util.Log
import android.view.KeyEvent
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat

/**
 * Runs one checked action. Opening a screen from the background is allowed by Android only with "Exibir sobre
 * outros apps" (SYSTEM_ALERT_WINDOW), one of its official exceptions; without it, the action becomes a notification
 * "Toque para abrir…", which the system lets the user's tap open.
 */
class Executor(private val context: Context) {
    data class Outcome(val ok: Boolean, val detail: String)

    fun run(checked: Catalog.Checked): Outcome = when (checked) {
        is Catalog.Refused -> Outcome(false, checked.reason)
        is Catalog.OpenUrl -> show(Intent(Intent.ACTION_VIEW, Uri.parse(checked.url)), "a página", "Abri a página no celular.")
        is Catalog.OpenApp -> when (val match = Catalog.findApp(checked.name, launchable())) {
            is Catalog.Found -> context.packageManager.getLaunchIntentForPackage(match.app.packageName)
                ?.let { show(it, match.app.label, "Abri o ${match.app.label} no celular.") }
                ?: Outcome(false, "o ${match.app.label} não abre por fora")
            is Catalog.Many -> Outcome(false, "mais de um app combina: ${match.apps.joinToString(", ") { it.label }}. Diga o nome completo")
            Catalog.None -> Outcome(false, "não achei o app \"${checked.name}\" no celular")
        }
        is Catalog.MediaKey -> media(checked.key)
        is Catalog.Volume -> volume(checked)
        is Catalog.Torch -> torch(checked.on)
        is Catalog.Alarm -> show(Intent(AlarmClock.ACTION_SET_ALARM).putExtra(AlarmClock.EXTRA_HOUR, checked.hour)
            .putExtra(AlarmClock.EXTRA_MINUTES, checked.minute).putExtra(AlarmClock.EXTRA_SKIP_UI, true)
            .apply { if (checked.label.isNotEmpty()) putExtra(AlarmClock.EXTRA_MESSAGE, checked.label) },
            "o alarme", "Alarme criado no celular para as ${"%02d:%02d".format(checked.hour, checked.minute)}.",
            "o relógio do celular não aceita criar alarmes por fora")
        is Catalog.Timer -> show(Intent(AlarmClock.ACTION_SET_TIMER).putExtra(AlarmClock.EXTRA_LENGTH, checked.seconds)
            .putExtra(AlarmClock.EXTRA_SKIP_UI, true).apply { if (checked.label.isNotEmpty()) putExtra(AlarmClock.EXTRA_MESSAGE, checked.label) },
            "o timer", "Timer de ${duration(checked.seconds)} começou no celular.", "o relógio do celular não aceita timers por fora")
        Catalog.Ring -> ring()
        Catalog.Status -> status()
        is Catalog.Clip -> clip(checked.text)
        is Catalog.Notify -> notifyText(checked.title, checked.text)
    }

    private val audio get() = context.getSystemService(AudioManager::class.java)

    private fun media(key: String): Outcome {
        val code = Catalog.mediaKey(key)
        val now = SystemClock.uptimeMillis()
        audio.dispatchMediaKeyEvent(KeyEvent(now, now, KeyEvent.ACTION_DOWN, code, 0))
        audio.dispatchMediaKeyEvent(KeyEvent(now, now, KeyEvent.ACTION_UP, code, 0))
        return Outcome(true, when (key) { "next" -> "Próxima faixa no celular."; "previous" -> "Faixa anterior no celular."; else -> "Tocar/pausar no celular." })
    }

    /**
     * Changes the volume and reads it back: Android 17 ignores a change from the background without any error, so what
     * did not take is done again with the app in front for an instant, and a volume that did not change is a failure.
     */
    private fun volume(change: Catalog.Volume): Outcome {
        val stream = AudioManager.STREAM_MUSIC
        val max = audio.getStreamMaxVolume(stream)
        val before = Catalog.Sound(audio.getStreamVolume(stream), max, audio.isStreamMute(stream))
        val apply = {
            try {
                when (change.change) {
                    "set" -> audio.setStreamVolume(stream, Catalog.steps(change.level!!, max), 0)
                    "up" -> audio.adjustStreamVolume(stream, AudioManager.ADJUST_RAISE, 0)
                    "down" -> audio.adjustStreamVolume(stream, AudioManager.ADJUST_LOWER, 0)
                    else -> audio.adjustStreamVolume(stream, if (before.muted) AudioManager.ADJUST_UNMUTE else AudioManager.ADJUST_MUTE, 0)
                }
            } catch (_: SecurityException) {}
        }
        // The change is asynchronous: the new value may take an instant to be read.
        val took = { (1..5).any { if (it > 1) Thread.sleep(80); Catalog.volumeTook(change, before, Catalog.Sound(audio.getStreamVolume(stream), max, audio.isStreamMute(stream))) } }
        apply()
        if (!took()) { FrontActivity.run(context) { apply() }; if (!took()) return Outcome(false, blocked("mudar o volume")) }
        val level = Math.round(audio.getStreamVolume(stream) * 100f / max)
        return Outcome(true, if (change.change == "mute") if (audio.isStreamMute(stream)) "Celular no mudo." else "Som do celular de volta, em $level." else "Volume do celular em $level.")
    }

    private fun blocked(what: String) = "o Android não deixou $what " +
        if (Settings.canDrawOverlays(context)) "agora" else "com o app fechado. Ligue \"Exibir sobre outros apps\" no app Void Link"

    private fun torch(on: Boolean): Outcome = try {
        val cameras = context.getSystemService(CameraManager::class.java)
        val id = cameras.cameraIdList.firstOrNull { cameras.getCameraCharacteristics(it).get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true }
        if (id == null) Outcome(false, "este celular não tem lanterna")
        else { cameras.setTorchMode(id, on); Outcome(true, if (on) "Lanterna ligada." else "Lanterna desligada.") }
    } catch (_: Exception) { Outcome(false, "a câmera está em uso, então a lanterna não respondeu") }

    private fun ring(): Outcome = try {
        ContextCompat.startForegroundService(context, Intent(context, RingService::class.java))
        Outcome(true, "O celular está tocando por até ${RingService.SECONDS} s. Para parar, toque em Parar na notificação ou abra o Void Link.")
    } catch (_: Exception) { Outcome(false, "o Android não deixou o celular tocar agora") }

    private fun status(): Outcome {
        val battery = context.getSystemService(BatteryManager::class.java)
        val level = battery.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
        val charging = battery.isCharging
        val network = context.getSystemService(ConnectivityManager::class.java)
        val caps = network.activeNetwork?.let(network::getNetworkCapabilities)
        val net = when {
            caps == null -> "sem internet"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "no Wi-Fi"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "nos dados móveis"
            else -> "com internet"
        }
        val power = if (level in 0..100) "Bateria do celular em $level%" + (if (charging) ", carregando" else "") else "Bateria do celular desconhecida"
        return Outcome(true, "$power, $net.")
    }

    /**
     * Straight from the background, as Android allows for writing; where the phone refuses it, with the app in front for
     * an instant. The VOID never asks the phone to read the clipboard.
     */
    private fun clip(text: String): Outcome {
        val copy = { context.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("VOID", text)) }
        val done = CountDownLatch(1)
        var ok = false
        Handler(Looper.getMainLooper()).post {
            try { copy(); ok = true } catch (error: Exception) { Log.w("VoidLink", "copy refused: ${error.javaClass.simpleName}") }
            done.countDown()
        }
        done.await(3, TimeUnit.SECONDS)
        if (!ok) FrontActivity.run(context) { copy(); ok = true }
        return if (ok) Outcome(true, "Copiei no celular.") else Outcome(false, blocked("copiar"))
    }

    private fun notificationsAllowed() = (Build.VERSION.SDK_INT < 33 ||
        ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) &&
        NotificationManagerCompat.from(context).areNotificationsEnabled()

    private fun notifyText(title: String, text: String): Outcome {
        if (!notificationsAllowed()) return Outcome(false, "as notificações do Void Link estão desligadas. Ligue no app")
        val manager = context.getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel(MESSAGES, "Mensagens do VOID", NotificationManager.IMPORTANCE_HIGH))
        val open = context.packageManager.getLaunchIntentForPackage(context.packageName)?.let {
            PendingIntent.getActivity(context, 0, it, PendingIntent.FLAG_IMMUTABLE)
        }
        val notification = NotificationCompat.Builder(context, MESSAGES).setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle(title).setContentText(text).setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setAutoCancel(true).setPriority(NotificationCompat.PRIORITY_HIGH).apply { open?.let(::setContentIntent) }.build()
        @Suppress("MissingPermission")
        NotificationManagerCompat.from(context).notify((System.currentTimeMillis() % 100_000).toInt() + 10_000, notification)
        return Outcome(true, "Notificação enviada ao celular.")
    }

    /** The apps with an icon on the home screen, by label (visible through <queries> in the manifest). */
    private fun launchable(): List<Catalog.App> {
        val intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        val manager = context.packageManager
        val found = if (Build.VERSION.SDK_INT >= 33) manager.queryIntentActivities(intent, PackageManager.ResolveInfoFlags.of(0))
        else @Suppress("DEPRECATION") manager.queryIntentActivities(intent, 0)
        return found.filter { it.activityInfo.packageName != context.packageName }
            .map { Catalog.App(it.loadLabel(manager).toString(), it.activityInfo.packageName) }
    }

    private fun show(intent: Intent, what: String, done: String, missing: String = "nenhum app do celular abre esse endereço"): Outcome {
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (intent.`package` == null && intent.component == null && intent.resolveActivity(context.packageManager) == null) {
            return Outcome(false, missing)
        }
        if (Settings.canDrawOverlays(context)) {
            return try { context.startActivity(intent); Outcome(true, done) }
            catch (_: Exception) { notifyTap(intent, what) }
        }
        return notifyTap(intent, what)
    }

    private fun notifyTap(intent: Intent, what: String): Outcome {
        if (!notificationsAllowed()) {
            return Outcome(false, "o Android não deixou abrir com o app fechado. No app Void Link, ligue \"Exibir sobre outros apps\"")
        }
        val manager = context.getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel(CHANNEL, "Pedidos do VOID", NotificationManager.IMPORTANCE_HIGH))
        val tap = PendingIntent.getActivity(context, (System.currentTimeMillis() % Int.MAX_VALUE).toInt(), intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val notification = NotificationCompat.Builder(context, CHANNEL).setSmallIcon(android.R.drawable.ic_menu_view)
            .setContentTitle("VOID").setContentText("Toque para abrir $what").setContentIntent(tap).setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_HIGH).build()
        @Suppress("MissingPermission")
        NotificationManagerCompat.from(context).notify(NOTIFICATION, notification)
        return Outcome(true, "Toque na notificação do celular para abrir $what. Para abrir direto, ligue \"Exibir sobre outros apps\" no app Void Link.")
    }

    companion object {
        const val MESSAGES = "void-messages"
        /** 90 → "1 min e 30 s", as the server says it. */
        fun duration(seconds: Int): String {
            val h = seconds / 3600; val m = seconds % 3600 / 60; val s = seconds % 60
            return listOfNotNull(h.takeIf { it > 0 }?.let { "$it h" }, m.takeIf { it > 0 }?.let { "$it min" }, s.takeIf { it > 0 }?.let { "$it s" })
                .joinToString(" e ").ifEmpty { "0 s" }
        }
        const val CHANNEL = "void-requests"
        const val NOTIFICATION = 7_001
    }
}
