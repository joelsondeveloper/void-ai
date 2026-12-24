package com.voidai.link

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaDataSource
import android.media.MediaPlayer
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** Plays the spoken reply from memory (nothing is written to disk), lowering other audio meanwhile. */
class Speaker(context: Context) {
    private val audio = context.getSystemService(AudioManager::class.java)
    private val attributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()
    private val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK).setAudioAttributes(attributes)
        .setOnAudioFocusChangeListener { if (it == AudioManager.AUDIOFOCUS_LOSS || it == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) stop() }.build()
    private var player: MediaPlayer? = null
    private var ended: CountDownLatch? = null
    @Volatile private var stopped = false

    /** Plays one part and waits for its end. False when it was stopped or could not play. Not on the main thread. */
    fun play(mp3: ByteArray): Boolean {
        val latch = CountDownLatch(1)
        synchronized(this) {
            if (stopped) return false
            audio.requestAudioFocus(focus)
            ended = latch
            player = MediaPlayer().apply {
                setAudioAttributes(attributes)
                setDataSource(Memory(mp3))
                setOnCompletionListener { latch.countDown() }
                setOnErrorListener { _, _, _ -> latch.countDown(); true }
                prepare()
                start()
            }
        }
        latch.await(3, TimeUnit.MINUTES)
        synchronized(this) { player?.release(); player = null }
        return !stopped
    }

    fun done() { audio.abandonAudioFocusRequest(focus) }

    fun stop() {
        synchronized(this) {
            stopped = true
            try { player?.stop() } catch (_: IllegalStateException) {}
            ended?.countDown()
        }
        done()
    }

    private class Memory(private val bytes: ByteArray) : MediaDataSource() {
        override fun getSize(): Long = bytes.size.toLong()
        override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int {
            if (position >= bytes.size) return -1
            val count = minOf(size, bytes.size - position.toInt())
            System.arraycopy(bytes, position.toInt(), buffer, offset, count)
            return count
        }
        override fun close() {}
    }
}
