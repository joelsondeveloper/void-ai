package com.voidai.link

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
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

    private fun show(intent: Intent, what: String, done: String): Outcome {
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (intent.resolveActivity(context.packageManager) == null && intent.action == Intent.ACTION_VIEW) {
            return Outcome(false, "nenhum app do celular abre esse endereço")
        }
        if (Settings.canDrawOverlays(context)) {
            return try { context.startActivity(intent); Outcome(true, done) }
            catch (_: Exception) { notifyTap(intent, what) }
        }
        return notifyTap(intent, what)
    }

    private fun notifyTap(intent: Intent, what: String): Outcome {
        val allowed = Build.VERSION.SDK_INT < 33 ||
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        if (!allowed || !NotificationManagerCompat.from(context).areNotificationsEnabled()) {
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
        const val CHANNEL = "void-requests"
        const val NOTIFICATION = 7_001
    }
}
