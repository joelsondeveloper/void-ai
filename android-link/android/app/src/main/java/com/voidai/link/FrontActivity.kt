package com.voidai.link

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/**
 * A transparent screen that lives for an instant, for what Android only lets a visible app do: since Android 17 a
 * volume change from the background is ignored without an error, and some makers block copying too. Opening it from
 * the background needs "Exibir sobre outros apps", like opening any app (docs/research/android-link.md, section 11).
 */
class FrontActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (Build.VERSION.SDK_INT >= 27) { setShowWhenLocked(true); setTurnScreenOn(true) }
    }

    override fun onResume() {
        super.onResume()
        // After the window is really in front, not during the transition.
        window.decorView.postDelayed({
            pending.getAndSet(null)?.let { (work, done) -> try { work() } catch (_: Exception) {}; done.countDown() }
            finish()
        }, 150)
    }

    companion object {
        private val pending = AtomicReference<Pair<() -> Unit, CountDownLatch>?>(null)

        /** Runs the work with this app in front, and waits for it. False when Android did not let the screen open. */
        fun run(context: Context, work: () -> Unit): Boolean {
            if (!Settings.canDrawOverlays(context)) return false
            val done = CountDownLatch(1)
            pending.set(work to done)
            try {
                context.startActivity(Intent(context, FrontActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_ANIMATION or Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS))
            } catch (_: Exception) { pending.set(null); return false }
            val ran = done.await(4, TimeUnit.SECONDS)
            // Too late to matter: it must not run by surprise when the screen opens later.
            if (!ran) pending.set(null)
            return ran
        }
    }
}
