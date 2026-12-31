package com.voidai.link

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

/**
 * Wakes the Void Link with the app closed. The message from the VOID holds only "wake": the action itself is fetched
 * from the VOID's API with the device token (docs/research/android-link.md, section 1). No service stays running.
 */
class VoidMessagingService : FirebaseMessagingService() {
    override fun onMessageReceived(message: RemoteMessage) {
        if (message.data["wake"] == "1") Link(this).drain()
        // The reminders to come changed. The Link's pause is for actions, not for these.
        if (message.data["wake"] == "secretary") Reminders(this).sync()
    }

    @Deprecated("Firebase moves to onRegistered and installation IDs; both are supported during the transition.")
    override fun onNewToken(token: String) {
        Link(this).sendFirebaseToken(token)
    }
}
