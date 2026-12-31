package com.voidai.link

import android.content.Context
import com.google.android.gms.tasks.Tasks
import com.google.firebase.messaging.FirebaseMessaging
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/**
 * The Void Link on the phone: pairing, the Firebase token, the pause, and fetching the queue. The wake from Firebase
 * carries nothing; on it, the queue is fetched from the VOID with the device token, each action is checked by the
 * catalog, run and reported. One fetch at a time; at most a few actions per wake.
 */
class Link(context: Context) {
    private val app = context.applicationContext
    val state = LinkState(app)

    /** Trades the QR's single-use code for the device token, which goes straight into the Keystore-sealed state. */
    fun pair(server: String, code: String, name: String): Pair<Boolean, String> {
        val fcm = firebaseToken()
        val payload = JSONObject().put("code", code).put("name", name).put("platform", "android")
            .put("capabilities", org.json.JSONArray(Catalog.capabilities))
        if (fcm != null) payload.put("fcmToken", fcm)
        val api = LinkApi(server, null)
        val reply = try { api.post("pair", payload) } catch (_: Exception) { return false to "Não consegui falar com o VOID. Confira a internet." }
        if (reply.status != 200) return false to api.message(reply, "O VOID recusou o pareamento.")
        val token = reply.body.optString("token")
        if (!token.startsWith("vdl_")) return false to "O VOID respondeu sem o token do aparelho."
        state.save(server, reply.body.optString("name", name), token)
        if (fcm != null) state.fcmSentAt = System.currentTimeMillis()
        hello()
        Reminders(app).run { rearm(); sync() }
        return true to if (fcm != null) "Pareado. O VOID já pode abrir coisas neste celular." else
            "Pareado, mas o Firebase não deu o token de aviso ainda. Abra o app de novo com internet."
    }

    /**
     * The Firebase token, or null when Firebase is not set up in this build or has no network. getToken() is deprecated
     * in favour of register()/onRegistered() and installation IDs, but both are supported during the transition and the
     * server's "token" field takes either (docs/research/android-link.md, section 9). Moving to "fid" is a later step.
     */
    @Suppress("DEPRECATION")
    private fun firebaseToken(): String? = try { Tasks.await(FirebaseMessaging.getInstance().token, 15, TimeUnit.SECONDS) } catch (_: Exception) { null }

    /** Sends the Firebase token: when it changes, and at most once a month otherwise (FCM's advice). */
    fun sendFirebaseToken(token: String? = null, force: Boolean = false): Boolean {
        if (!state.paired) return false
        if (!force && token == null && System.currentTimeMillis() - state.fcmSentAt < MONTH) return true
        val value = token ?: firebaseToken() ?: return false
        return guarded { api -> api.post("fcm", JSONObject().put("token", value)).status == 200 }?.also {
            if (it) state.fcmSentAt = System.currentTimeMillis()
        } ?: false
    }

    /**
     * Tells the server what this app can do now: an app updated with new actions declares them on its next open.
     * "secretary" says that a reminder really appears here (docs/secretary-devices.md); without it, the PC keeps its turn.
     */
    fun hello() {
        if (!state.paired) return
        val able = Reminders(app).able()
        guarded { api -> api.post("hello", JSONObject().put("mode", "push").put("paused", state.paused)
            .put("capabilities", org.json.JSONArray(Catalog.capabilities)).apply { if (able) put("secretary", 1) }) }
    }

    /** Forgets the pairing here and at the VOID. Without internet only here: pairing again replaces the old record there. */
    fun forget() {
        if (state.paired) guarded { api -> api.post("forget", JSONObject()) }
        drop()
    }

    fun setPaused(paused: Boolean) {
        state.paused = paused
        // "hello" tells the server about the pause and takes nothing from the queue; while paused, the VOID answers
        // "o Link está pausado" instead of queueing.
        hello()
        if (!paused) drain()
    }

    /** Fetches and runs what is queued for this phone. Returns how many actions ran. */
    @Synchronized
    fun drain(): Int {
        if (!state.paired || state.paused) return 0
        val executor = Executor(app)
        var ran = 0
        repeat(5) {
            val next = guarded { api -> api.post("next", JSONObject().put("mode", "push").put("paused", false)) } ?: return ran
            val action = next.body.optJSONObject("action") ?: return ran
            val name = action.optString("name")
            val params = action.optJSONObject("params")?.let { json -> json.keys().asSequence().associateWith { json.opt(it) } } ?: emptyMap()
            val outcome = if (action.optLong("expiresInMs", 0) <= 0) Executor.Outcome(false, "o pedido venceu")
            else executor.run(Catalog.check(name, params))
            state.remember(name, outcome.ok, outcome.detail)
            guarded { api -> api.post("result", JSONObject().put("actionId", action.optString("id")).put("ok", outcome.ok).put("detail", outcome.detail)) }
            ran++
        }
        return ran
    }

    private fun drop() { state.forget(); Reminders(app).clear() }

    /** Runs a request with the device token. A revoked device forgets its pairing and the app shows the QR again. */
    private fun <T> guarded(block: (LinkApi) -> T): T? {
        val server = state.server ?: return null
        val token = state.token() ?: run { drop(); return null }
        return try { block(LinkApi(server, token)) }
        catch (_: LinkApi.Revoked) { drop(); null }
        catch (_: Exception) { null }
    }

    private companion object { const val MONTH = 30L * 24 * 3_600_000 }
}
