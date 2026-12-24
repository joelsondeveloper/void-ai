package com.voidai.link

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** See the debug manifest: the bubble's animation, without a talk and without the microphone. */
class MoodReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        MiniCore.Mode.entries.firstOrNull { it.name == intent.getStringExtra("mode") }?.let { BubbleService.mood = it }
    }
}
