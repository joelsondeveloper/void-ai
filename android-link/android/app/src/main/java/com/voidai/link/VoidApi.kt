package com.voidai.link

import android.webkit.CookieManager
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * A turn of the user, sent as the VOID's page sends it: same routes, same sign-in (the cookie of the VOID's screen in
 * this app, never copied elsewhere). Only text goes out, never audio. The Void Link's device token is not used here:
 * it can fetch actions, not speak for the user.
 */
class VoidApi(private val origin: String) {
    class SignedOut : Exception("sem login")
    class Refused(message: String, val status: Int = 0) : Exception(message)
    data class Voice(val audio: ByteArray, val parts: Int)

    val signedIn: Boolean get() = cookie() != null

    private fun cookie(): String? = CookieManager.getInstance().getCookie(origin)?.takeIf { it.contains("void_session=") }

    private fun open(path: String, body: JSONObject?, readTimeout: Int): HttpURLConnection {
        require(origin.startsWith("https://")) { "só https" }
        val connection = URL(origin + path).openConnection() as HttpURLConnection
        connection.connectTimeout = 8_000
        connection.readTimeout = readTimeout
        connection.instanceFollowRedirects = false
        connection.setRequestProperty("Cookie", cookie() ?: throw SignedOut())
        connection.setRequestProperty("Origin", origin)
        // "Android" here is how the VOID knows that "este aparelho" is the phone.
        connection.setRequestProperty("User-Agent", "VoidApp (Android; Mobile)")
        connection.setRequestProperty("Accept-Encoding", "identity")
        if (body != null) {
            connection.requestMethod = "POST"
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", "application/json")
            connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
        }
        val status = connection.responseCode
        if (status == 401) { connection.disconnect(); throw SignedOut() }
        if (status >= 300) {
            val text = connection.errorStream?.bufferedReader()?.use { it.readText() } ?: ""
            connection.disconnect()
            throw Refused(Talk.error(text, "O VOID recusou o pedido ($status)."), status)
        }
        return connection
    }

    private fun text(path: String, body: JSONObject? = null): String {
        val connection = open(path, body, 20_000)
        try { return connection.inputStream.bufferedReader().use { it.readText() } } finally { connection.disconnect() }
    }

    fun session(open: String?): String {
        val list = JSONArray(text("/api/sessions"))
        return Talk.session((0 until list.length()).map { list.getJSONObject(it).getString("id") }, open)
            ?: JSONObject(text("/api/sessions", JSONObject())).getString("id")
    }

    /** Sends what was heard, as the turn with this id (a UUID). */
    fun send(session: String, id: String, message: String, handsFree: Boolean) {
        val body = JSONObject().put("id", id).put("message", message).put("effort", "auto").put("source", "voice")
        val path = "/api/sessions/$session/messages"
        if (!handsFree) { text(path, body); return }
        body.put("handsFree", true)
        try { text(path, body) } catch (refused: Refused) {
            // A server from before 0.4.49 does not know the mark. Then the app itself keeps back whatever could confirm.
            if (refused.status != 400) throw refused
            if (Wake.confirms(message)) throw Refused("Pela escuta contínua eu não confirmo. Toque na bolinha e diga \"sim\".")
            body.remove("handsFree")
            text(path, body)
        }
    }

    /** Follows the session's events until the turn ends. The server closes the stream now and then: it is opened again. */
    fun follow(session: String, turn: String, stopped: () -> Boolean, draft: (String) -> Unit): Talk.State {
        val until = System.currentTimeMillis() + 5 * 60_000
        var failures = 0
        while (!stopped() && System.currentTimeMillis() < until) {
            try {
                val connection = open("/api/sessions/$session/events", null, 40_000)
                try {
                    connection.inputStream.bufferedReader().use { reader ->
                        while (!stopped()) {
                            val line = reader.readLine() ?: break
                            if (!line.startsWith("data: {\"sessionId\"")) continue
                            failures = 0
                            when (val state = Talk.state(JSONObject(line.substring(6)), turn)) {
                                is Talk.State.Waiting -> if (state.draft.isNotBlank()) draft(state.draft)
                                else -> return state
                            }
                        }
                    }
                } finally { connection.disconnect() }
            } catch (error: java.io.IOException) {
                if (++failures > 3) throw error
            }
            if (!stopped()) Thread.sleep(700)
        }
        return Talk.State.Failed("A resposta demorou demais. Ela vai aparecer no VOID.")
    }

    /** One part of the spoken reply (MP3). The text is the server's: only the part number goes out. */
    fun voice(session: String, turn: String, part: Int): Voice {
        val connection = open("/api/sessions/$session/messages/$turn/voice", JSONObject().put("part", part), 45_000)
        try {
            val parts = connection.getHeaderField("X-Voice-Parts")?.toIntOrNull() ?: 1
            return Voice(connection.inputStream.use { it.readBytes() }, parts)
        } finally { connection.disconnect() }
    }
}
