package com.voidai.link

import java.net.URI
import java.net.URLEncoder
import java.text.Normalizer

/**
 * The actions this phone runs, checked again here whatever the server sent (docs/research/desktop-agent.md, section
 * 5.1): an action or parameter outside this list is refused and nothing runs. Pure Kotlin, tested without a phone.
 */
object Catalog {
    /** What the app declares at pairing and on every open ("hello"); the server sends it nothing else. */
    val capabilities = listOf("apps", "web", "media", "system", "text")

    sealed interface Checked
    data class OpenApp(val name: String) : Checked
    data class OpenUrl(val url: String) : Checked
    data class MediaKey(val key: String) : Checked
    /** level: 0–100 for "set"; null for "up", "down" and "mute". */
    data class Volume(val change: String, val level: Int? = null) : Checked
    data class Torch(val on: Boolean) : Checked
    data class Alarm(val hour: Int, val minute: Int, val label: String) : Checked
    data class Timer(val seconds: Int, val label: String) : Checked
    data object Ring : Checked
    data object Status : Checked
    data class Clip(val text: String) : Checked
    data class Notify(val title: String, val text: String) : Checked
    data class Refused(val reason: String) : Checked

    /** The Android key of each media action: play/pause is one toggle key; 86 (stop) is never sent. */
    fun mediaKey(key: String): Int = when (key) { "next" -> 87; "previous" -> 88; else -> 85 }

    /** The media volume as the phone reports it, in its own steps. */
    data class Sound(val step: Int, val max: Int, val muted: Boolean)
    /** 30% in the phone's steps (0..15, 0..25, 0..150). */
    fun steps(level: Int, max: Int): Int = Math.round(level * max / 100f)
    /** Whether the phone really did it. At the top or the bottom there is nothing left to change. */
    fun volumeTook(change: Volume, before: Sound, after: Sound): Boolean = when (change.change) {
        "set" -> after.step == steps(change.level!!, after.max)
        "up" -> after.step > before.step || before.step >= before.max || (before.muted && !after.muted)
        "down" -> after.step < before.step || before.step <= 0
        else -> after.muted != before.muted
    }

    /** Line breaks and tabs are fine in a copied or notified text; other control characters are not. */
    private val textControl = Regex("[\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\u007f-\\u009f]")
    private fun text(value: Any?, max: Int): String? =
        (value as? String)?.takeIf { it.isNotEmpty() && it.length <= max && !textControl.containsMatchIn(it) }
    private fun label(value: Any?): String? = when (value) {
        null, "" -> ""
        else -> text(value, 60)?.replace(Regex("\\s+"), " ")?.trim()
    }
    /** A JSON number that is a whole number in range. */
    private fun whole(value: Any?, min: Int, max: Int): Int? {
        val number = value as? Number ?: return null
        val double = number.toDouble()
        return if (double % 1.0 == 0.0 && double >= min && double <= max) double.toInt() else null
    }
    private fun only(params: Map<String, Any?>, vararg keys: String, optional: Set<String> = emptySet()) =
        params.keys.all { it in keys || it in optional } && keys.all { it in params }

    private val control = Regex("[\\u0000-\\u001f\\u007f-\\u009f]")
    private val sites = mapOf(
        "google" to "https://www.google.com/search?q=",
        "youtube" to "https://www.youtube.com/results?search_query=",
        "maps" to "https://www.google.com/maps/search/?api=1&query=",
        "imagens" to "https://www.google.com/search?tbm=isch&q=",
    )

    fun check(name: String, params: Map<String, Any?>): Checked = when (name) {
        "app.open" -> {
            val app = params["name"] as? String
            if (params.keys != setOf("name") || app == null || app.isBlank() || app.length > 80 || control.containsMatchIn(app)) Refused("nome de app inválido")
            else OpenApp(app.trim())
        }
        "web.open" -> {
            val url = (params["url"] as? String)?.let(::safeUrl)
            if (params.keys != setOf("url") || url == null) Refused("endereço inválido") else OpenUrl(url)
        }
        "web.search" -> {
            val query = params["query"] as? String
            val where = (params["where"] as? String) ?: "google"
            val base = sites[where]
            if (!params.keys.all { it == "query" || it == "where" } || query == null || query.isBlank() || query.length > 300 ||
                control.containsMatchIn(query) || base == null) Refused("busca inválida")
            else OpenUrl(base + URLEncoder.encode(query.trim(), "UTF-8").replace("+", "%20"))
        }
        "media.playPause", "media.next", "media.previous" ->
            if (params.isEmpty()) MediaKey(name.removePrefix("media.")) else Refused("parâmetros a mais")
        "volume.up", "volume.down", "volume.mute" ->
            if (params.isEmpty()) Volume(name.removePrefix("volume.")) else Refused("parâmetros a mais")
        "volume.set" -> whole(params["level"], 0, 100)?.takeIf { only(params, "level") }?.let { Volume("set", it) } ?: Refused("volume de 0 a 100")
        "flashlight.on", "flashlight.off" -> if (params.isEmpty()) Torch(name == "flashlight.on") else Refused("parâmetros a mais")
        "alarm.set" -> {
            val time = Regex("^([01]\\d|2[0-3]):([0-5]\\d)$").find((params["time"] as? String) ?: "")
            val tag = label(params["label"])
            if (!only(params, "time", optional = setOf("label")) || time == null || tag == null) Refused("hora inválida")
            else Alarm(time.groupValues[1].toInt(), time.groupValues[2].toInt(), tag)
        }
        "timer.set" -> {
            val seconds = whole(params["seconds"], 1, 86_400)
            val tag = label(params["label"])
            if (!only(params, "seconds", optional = setOf("label")) || seconds == null || tag == null) Refused("duração inválida") else Timer(seconds, tag)
        }
        "phone.ring" -> if (params.isEmpty()) Ring else Refused("parâmetros a mais")
        "system.status" -> if (params.isEmpty()) Status else Refused("parâmetros a mais")
        "clipboard.write" -> text(params["text"], 5_000)?.takeIf { only(params, "text") }?.let(::Clip) ?: Refused("texto inválido")
        "notify" -> {
            val title = text(params["title"], 60)?.replace(Regex("\\s+"), " ")?.trim()
            val body = text(params["text"], 300)?.trim()
            if (!only(params, "title", "text") || title.isNullOrEmpty() || body.isNullOrEmpty()) Refused("notificação inválida") else Notify(title, body)
        }
        else -> Refused("o celular ainda não faz isso")
    }

    /** An http(s) address with a dotted host and no credentials, as the server's catalog allows; null otherwise. */
    fun safeUrl(value: String): String? {
        val text = value.trim()
        if (text.isEmpty() || text.length > 2_000 || control.containsMatchIn(text) || text.contains('\\')) return null
        val withScheme = if (Regex("^[a-zA-Z][a-zA-Z0-9+.-]*:").containsMatchIn(text)) text else "https://$text"
        val uri = try { URI(withScheme) } catch (_: Exception) { return null }
        val scheme = uri.scheme?.lowercase() ?: return null
        val host = uri.host ?: return null
        if ((scheme != "https" && scheme != "http") || uri.userInfo != null || !host.contains('.')) return null
        return uri.toString()
    }

    /** "Visual Studio Code" → "visual studio code"; "Câmera" → "camera". */
    fun fold(value: String): String = Normalizer.normalize(value, Normalizer.Form.NFD)
        .replace(Regex("\\p{M}+"), "").lowercase().replace(Regex("[^a-z0-9]+"), " ").trim()

    data class App(val label: String, val packageName: String)
    sealed interface Match
    data class Found(val app: App) : Match
    data class Many(val apps: List<App>) : Match
    data object None : Match

    /**
     * The launchable app the user named: the exact label, then a label that starts with it, then one that holds every
     * word of it. Two different apps equally good: ask, never guess.
     */
    fun findApp(query: String, apps: List<App>): Match {
        val wanted = fold(query)
        if (wanted.isEmpty()) return None
        val words = wanted.split(' ')
        fun score(app: App): Int {
            val label = fold(app.label)
            return when {
                label == wanted -> 100
                label.startsWith("$wanted ") -> 80
                words.all { word -> label.split(' ').any { it.startsWith(word) } } -> 60
                else -> 0
            }
        }
        val scored = apps.distinctBy { it.packageName }.map { it to score(it) }.filter { it.second > 0 }
        val best = scored.maxOfOrNull { it.second } ?: return None
        val top = scored.filter { it.second == best }.map { it.first }.sortedBy { it.label.length }
        return if (top.size == 1) Found(top.first()) else Many(top.take(4))
    }
}
