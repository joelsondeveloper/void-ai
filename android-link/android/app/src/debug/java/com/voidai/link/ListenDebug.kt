package com.voidai.link

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.util.Log
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * See the debug manifest: tries the listening with a recording instead of the room (a WAV of the repository, pushed to
 * the app's own folder), and prints numbers. Only the test recording's words are printed, never the microphone's.
 */
class ListenDebug : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.getStringExtra("do")) {
            "file" -> file(context, intent.getStringExtra("wav") ?: return)
            "count" -> Log.i(TAG, "count ${ListenService.count} running=${ListenService.running} charging=${Around.charging} wifi=${Around.wifi != null} home=${Around.home}")
        }
    }

    private fun file(context: Context, name: String) {
        val app = context.applicationContext
        val started = System.currentTimeMillis()
        lateinit var ears: Ears
        fun log(text: String) = Log.i(TAG, "${System.currentTimeMillis() - started} ms $text")
        ears = Ears(app, Recording(File(app.getExternalFilesDir(null), name)), object : Ears.Events {
            override fun partial(text: String) { log("partial: $text") }
            override fun heard(text: String) { log("heard: $text | command: ${Wake.command(text)}") }
            override fun nothing() { log("nothing") }
            override fun broken(message: String) { log("end: $message ${ears.count}"); ears.stop() }
        })
        ears.start()
        Handler(Looper.getMainLooper()).postDelayed({ ears.stop() }, 60_000)
    }

    /** A 16 kHz WAV at the speed of the room, then five seconds of silence. */
    private class Recording(private val file: File) : Sound {
        private var samples = ShortArray(0)
        private var at = 0
        override fun open(): Boolean {
            val bytes = file.readBytes()
            samples = ShortArray((bytes.size - 44) / 2)
            ByteBuffer.wrap(bytes, 44, samples.size * 2).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer().get(samples)
            return true
        }
        override fun read(batch: ShortArray): Boolean {
            Thread.sleep(200)
            for (index in batch.indices) batch[index] = samples.getOrElse(at + index) { 0 }
            at += batch.size
            return at < samples.size + RATE * 5
        }
        override fun close() {}
    }

    private companion object { const val TAG = "VoidListen" }
}
