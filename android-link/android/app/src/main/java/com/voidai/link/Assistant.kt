package com.voidai.link

import android.app.Activity
import android.app.KeyguardManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.service.voice.VoiceInteractionService
import android.service.voice.VoiceInteractionSession
import android.service.voice.VoiceInteractionSessionService
import android.speech.RecognitionService
import android.speech.SpeechRecognizer

/**
 * The VOID as the phone's default assistant (docs/research/android-assistant.md, section 2.7): holding the side button
 * opens the same "Falar com o VOID" as the bubble. Android keeps this service connected while the VOID is the chosen
 * assistant; it does nothing until called, opens no microphone, and never asks for what is on the screen.
 */
class AssistantService : VoiceInteractionService() {
    override fun onReady() {
        super.onReady()
        // Android offers the assistant the text and a picture of the open app. The VOID refuses both, always.
        setDisabledShowContext(NO_SCREEN)
        // Android keeps this process, so the listening's automatic mode notices the charger and the home Wi-Fi from here.
        Around.start(this)
    }

    companion object {
        const val NO_SCREEN = VoiceInteractionSession.SHOW_WITH_ASSIST or VoiceInteractionSession.SHOW_WITH_SCREENSHOT

        fun chosen(context: Context) = isActiveService(context, ComponentName(context, AssistantService::class.java))

        /** Android lets only the user choose the assistant, on its own screen. Makers move it: the closest one that opens. */
        fun choose(context: Context) {
            for (screen in listOf(Settings.ACTION_VOICE_INPUT_SETTINGS, Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS, Settings.ACTION_SETTINGS)) {
                try { return context.startActivity(Intent(screen).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (_: Exception) {}
            }
        }
    }
}

class AssistantSessionService : VoiceInteractionSessionService() {
    override fun onNewSession(args: Bundle?): VoiceInteractionSession = AssistantSession(this)
}

/** The call itself. It has no window: it hands over to the talk screen and goes away. */
private class AssistantSession(context: Context) : VoiceInteractionSession(context) {
    override fun onPrepareShow(args: Bundle?, showFlags: Int) = setUiEnabled(false)

    override fun onShow(args: Bundle?, showFlags: Int) {
        super.onShow(args, showFlags)
        // Whoever holds a locked phone is not the owner until it is unlocked.
        val locked = context.getSystemService(KeyguardManager::class.java).isKeyguardLocked
        try {
            context.startActivity(Intent(context, if (locked) UnlockActivity::class.java else ListenActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (_: Exception) {}
        hide()
    }
}

/** Over the lock screen, only to ask for the unlocking: the VOID listens after it, never before. */
class UnlockActivity : Activity() {
    private var asked = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (Build.VERSION.SDK_INT >= 27) { setShowWhenLocked(true); setTurnScreenOn(true) }
    }

    /** Android refuses the request from a screen that is not visible yet. */
    override fun onResume() {
        super.onResume()
        if (asked) return
        asked = true
        getSystemService(KeyguardManager::class.java).requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
            override fun onDismissSucceeded() {
                val then = after
                after = null
                if (then != null) then()
                else startActivity(Intent(this@UnlockActivity, ListenActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                finish()
            }
            override fun onDismissCancelled() { after = null; finish() }
            override fun onDismissError() { after = null; finish() }
        })
    }

    companion object {
        /** What was asked by voice with the phone locked: answered only once it is unlocked. */
        var after: (() -> Unit)? = null
    }
}

/**
 * Android only accepts an assistant that names a recognizer. This one recognizes nothing and is not offered to other
 * apps (no intent filter, not exported): the phone's dictation stays with the recognizer it already had.
 */
class NoRecognition : RecognitionService() {
    override fun onStartListening(recognizerIntent: Intent?, listener: Callback?) {
        try { listener?.error(SpeechRecognizer.ERROR_CLIENT) } catch (_: Exception) {}
    }
    override fun onCancel(listener: Callback?) {}
    override fun onStopListening(listener: Callback?) {}
}
