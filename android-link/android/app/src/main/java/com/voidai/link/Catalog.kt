package com.voidai.link

import java.net.URI
import java.net.URLEncoder
import java.text.Normalizer

/**
 * The actions this phone runs, checked again here whatever the server sent (docs/research/desktop-agent.md, section
 * 5.1): an action or parameter outside this list is refused and nothing runs. Pure Kotlin, tested without a phone.
 */
object Catalog {
    /** What the app declares at pairing; the server sends it nothing else. */
    val capabilities = listOf("apps", "web")

    sealed interface Checked
    data class OpenApp(val name: String) : Checked
    data class OpenUrl(val url: String) : Checked
    data class Refused(val reason: String) : Checked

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
