package com.voidai.link

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat

/**
 * "Cadê meu celular?" (phone.ring): the alarm sound at full alarm volume, which rings even on silent, plus vibration,
 * for at most 30 s, with "Parar" in its notification. A short foreground service, started from the high-priority
 * Firebase message (an official exemption to the background start limits) and gone when it stops. The alarm volume
 * the user had is put back.
 */
class RingService : Service() {
    private var player: MediaPlayer? = null
    private var savedVolume = -1
    private val handler = Handler(Looper.getMainLooper())
    private val stop = Runnable { stopSelf() }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) { stopSelf(); return START_NOT_STICKY }
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel(CHANNEL, "Achar o celular", NotificationManager.IMPORTANCE_HIGH))
        val stopIntent = PendingIntent.getService(this, 1, Intent(this, RingService::class.java).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE)
        val notification = NotificationCompat.Builder(this, CHANNEL).setSmallIcon(android.R.drawable.ic_lock_silent_mode_off)
            .setContentTitle("VOID: achando o celular").setContentText("Toque em Parar para silenciar.").setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_HIGH).addAction(0, "Parar", stopIntent).setContentIntent(stopIntent).build()
        ServiceCompat.startForeground(this, NOTIFICATION, notification,
            if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK else 0)
        if (player == null) play()
        handler.removeCallbacks(stop)
        handler.postDelayed(stop, SECONDS * 1_000L)
        return START_NOT_STICKY
    }

    private fun play() {
        val audio = getSystemService(AudioManager::class.java)
        savedVolume = audio.getStreamVolume(AudioManager.STREAM_ALARM)
        try { audio.setStreamVolume(AudioManager.STREAM_ALARM, audio.getStreamMaxVolume(AudioManager.STREAM_ALARM), 0) } catch (_: SecurityException) {}
        val sound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM) ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
        player = try {
            MediaPlayer().apply {
                setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
                setDataSource(this@RingService, sound)
                isLooping = true
                prepare()
                start()
            }
        } catch (_: Exception) { null }
        getSystemService(Vibrator::class.java)?.takeIf { it.hasVibrator() }?.vibrate(VibrationEffect.createWaveform(longArrayOf(0, 800, 400), 0))
    }

    override fun onDestroy() {
        handler.removeCallbacks(stop)
        player?.run { try { stop() } catch (_: Exception) {}; release() }
        player = null
        getSystemService(Vibrator::class.java)?.cancel()
        if (savedVolume >= 0) try { getSystemService(AudioManager::class.java).setStreamVolume(AudioManager.STREAM_ALARM, savedVolume, 0) } catch (_: SecurityException) {}
        super.onDestroy()
    }

    companion object {
        const val SECONDS = 30
        const val CHANNEL = "void-ring"
        const val NOTIFICATION = 7_002
        const val ACTION_STOP = "com.voidai.link.STOP_RING"
    }
}
