package com.voidai.link

import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * The VOID's API for the Void Link (the routes under /api/desktop/link), over HTTPS only, with the device token. The same routes
 * the PC Link uses (docs/desktop-link.md); nothing else is called.
 */
class LinkApi(private val server: String, private val token: String?) {
    data class Reply(val status: Int, val body: JSONObject)

    class Revoked : Exception("dispositivo revogado")

    fun post(operation: String, payload: JSONObject): Reply {
        require(server.startsWith("https://")) { "só https" }
        val connection = URL("$server/api/desktop/link/$operation").openConnection() as HttpURLConnection
        try {
            connection.requestMethod = "POST"
            connection.connectTimeout = 8_000
            connection.readTimeout = 8_000
            connection.instanceFollowRedirects = false
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", "application/json")
            if (token != null) connection.setRequestProperty("Authorization", "Bearer $token")
            connection.outputStream.use { it.write(payload.toString().toByteArray(Charsets.UTF_8)) }
            val status = connection.responseCode
            val text = (if (status < 400) connection.inputStream else connection.errorStream)?.bufferedReader()?.use { it.readText() } ?: ""
            val body = try { JSONObject(text) } catch (_: Exception) { JSONObject() }
            if (status == 401 && token != null) throw Revoked()
            return Reply(status, body)
        } finally {
            connection.disconnect()
        }
    }

    /** The server's message for a refusal ("Código inválido ou vencido…"), or a fallback. */
    fun message(reply: Reply, fallback: String): String = reply.body.optJSONObject("error")?.optString("message")?.ifBlank { null } ?: fallback
}
