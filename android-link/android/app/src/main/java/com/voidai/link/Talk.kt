package com.voidai.link

import org.json.JSONObject

/** What the VOID's session says about one turn. Pure, so it is tested without a phone. */
object Talk {
    sealed interface State {
        /** Still answering; the draft is what was written so far. */
        data class Waiting(val draft: String) : State
        /** The server decides what is spoken; a layout command (silent) has only the text. */
        data class Done(val text: String, val silent: Boolean) : State
        /** The VOID took it for background noise. */
        data object Ignored : State
        data class Failed(val text: String) : State
    }

    /** The turn in a snapshot of /api/sessions/{id}/events. */
    fun state(snapshot: JSONObject, turnId: String): State {
        val active = snapshot.optJSONObject("active")
        if (active != null && active.optString("turnId") == turnId) return State.Waiting(plain(text(active, "draft") ?: ""))
        val turns = snapshot.optJSONArray("turns")
        val turn = (0 until (turns?.length() ?: 0)).mapNotNull { turns?.optJSONObject(it) }.firstOrNull { it.optString("id") == turnId }
            ?: return State.Waiting("")
        val response = text(turn, "response")
        if (text(turn, "failure") != null) return State.Failed(plain(response ?: "").ifBlank { "Não consegui responder agora. Tente de novo." })
        if (response == null) return State.Waiting("")
        if (response.isBlank()) return State.Ignored
        return State.Done(plain(response.removePrefix("Execução concluída.\n\n")), turn.optBoolean("ui"))
    }

    /** The error message the server sent, or the fallback. */
    fun error(body: String, fallback: String): String =
        try { text(JSONObject(body).getJSONObject("error"), "message") } catch (_: Exception) { null } ?: fallback

    /** The session to talk in: the one open in the VOID's screen, while it exists, else the newest. */
    fun session(ids: List<String>, open: String?): String? = open?.takeIf { it in ids } ?: ids.firstOrNull()

    /** A session id read from the page (evaluateJavascript answers in JSON); anything else is refused. */
    fun sessionId(json: String?): String? = json?.trim('"')?.takeIf { Regex("^[A-Za-z0-9_-]{1,64}$").matches(it) && it != "null" }

    /** Markdown marks out, for a small panel. The page keeps the full rendering. */
    fun plain(text: String): String = text.replace(Regex("(?m)^\\s{0,3}#{1,6}\\s+"), "").replace(Regex("\\*\\*|__|`+"), "")
        .replace(Regex("!?\\[([^\\]\\n]*)]\\([^)\\n]*\\)"), "$1").replace(Regex("(?m)^\\s*[-*]\\s+"), "• ").trim()

    /** org.json reads a null as the word "null". */
    private fun text(from: JSONObject, key: String): String? = if (from.isNull(key)) null else from.optString(key)
}
