package com.voidai.link

import java.net.URI

/**
 * Where the VOID's own screen may go: the paired VOID's origin only. Pure, so it is tested without a phone.
 * Anything else opens outside the app (the browser, the mail app), and a scheme that is not web, mail or phone is refused.
 */
object VoidPage {
    /** The same scheme (https), host and port as the paired VOID. */
    fun inside(url: String, origin: String): Boolean {
        val target = parse(url) ?: return false
        val home = parse(origin) ?: return false
        return target.scheme.equals("https", true) && home.scheme.equals("https", true) &&
            target.host.equals(home.host, true) && port(target) == port(home)
    }

    /** A link out of the VOID that may be handed to another app. */
    fun external(url: String): Boolean = parse(url)?.scheme?.lowercase() in setOf("https", "http", "mailto", "tel")

    /** Asked by the page right after signing in and out: by then the session cookie changed, and must reach the disk. */
    fun session(url: String, origin: String): Boolean = inside(url, origin) && parse(url)?.path == "/api/auth/session"

    /** Whether to open the page again after its process died: once, not in a loop when it dies again within a minute. */
    fun reopens(lastDeath: Long?, now: Long): Boolean = lastDeath == null || now - lastDeath > 60_000

    /** What the page sees: the WebView's own agent plus the app, so the VOID knows it is not another app's browser. */
    /** `passkeys`: the app turned them on in this WebView; without that word the page never asks for one (web/app/passkey.ts). */
    fun userAgent(base: String, version: String, passkeys: Boolean = false): String = "$base VoidApp/$version" + if (passkeys) " passkeys" else ""

    private fun parse(url: String): URI? = try { URI(url).takeIf { it.scheme != null } } catch (_: Exception) { null }
    private fun port(uri: URI): Int = if (uri.port == -1) 443 else uri.port
}
