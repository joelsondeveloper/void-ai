package com.voidai.link

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The phone's own check of what the server sends, and how it finds an app by name. No phone needed. */
class CatalogTest {
    @Test fun onlyTheCatalogRuns() {
        assertEquals(Catalog.OpenApp("YouTube"), Catalog.check("app.open", mapOf("name" to " YouTube ")))
        assertEquals(Catalog.OpenUrl("https://www.youtube.com/"), Catalog.check("web.open", mapOf("url" to "https://www.youtube.com/")))
        assertEquals(Catalog.OpenUrl("https://github.com/joelsondeveloper"), Catalog.check("web.open", mapOf("url" to "github.com/joelsondeveloper")))
        for ((name, params) in listOf(
            "shell.run" to mapOf("command" to "rm -rf /"),
            "keyboard.type" to mapOf("text" to "oi"),
            "app.open" to mapOf("name" to "x", "extra" to 1),
            "app.open" to mapOf("name" to "a\u0007b"),
            "app.open" to mapOf("name" to "x".repeat(81)),
            "web.open" to mapOf("url" to "javascript:alert(1)"),
            "web.open" to mapOf("url" to "file:///sdcard/x"),
            "web.open" to mapOf("url" to "intent://scan/#Intent;scheme=zxing;end"),
            "web.open" to mapOf("url" to "https://user:senha@site.com"),
            "web.open" to mapOf("url" to "https://intranet"),
            "web.search" to mapOf("query" to "lofi", "where" to "bing"),
        )) assertTrue("$name $params", Catalog.check(name, params) is Catalog.Refused)
    }

    @Test fun mediaKeysAreNextPreviousAndToggleNeverStop() {
        assertEquals(android.view.KeyEvent.KEYCODE_MEDIA_NEXT, Catalog.mediaKey("next"))
        assertEquals(android.view.KeyEvent.KEYCODE_MEDIA_PREVIOUS, Catalog.mediaKey("previous"))
        assertEquals(android.view.KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, Catalog.mediaKey("playPause"))
        assertEquals(Catalog.MediaKey("next"), Catalog.check("media.next", emptyMap()))
    }

    /** Android 17 ignores a volume change from the background in silence: the old volume must not count as done. */
    @Test fun aVolumeThatDidNotChangeIsNotDone() {
        val before = Catalog.Sound(10, 15, false)
        assertEquals(5, Catalog.steps(30, 15))
        assertTrue(!Catalog.volumeTook(Catalog.Volume("set", 30), before, before))
        assertTrue(Catalog.volumeTook(Catalog.Volume("set", 30), before, before.copy(step = 5)))
        assertTrue(!Catalog.volumeTook(Catalog.Volume("up"), before, before))
        assertTrue(Catalog.volumeTook(Catalog.Volume("up"), before.copy(step = 15), before.copy(step = 15)))
        assertTrue(!Catalog.volumeTook(Catalog.Volume("down"), before, before))
        assertTrue(!Catalog.volumeTook(Catalog.Volume("mute"), before, before))
        assertTrue(Catalog.volumeTook(Catalog.Volume("mute"), before, before.copy(muted = true)))
    }

    @Test fun searchesAreTheSameUrlsAsOnThePc() {
        assertEquals(Catalog.OpenUrl("https://www.youtube.com/results?search_query=lofi%20hip%20hop"),
            Catalog.check("web.search", mapOf("query" to "lofi hip hop", "where" to "youtube")))
        assertEquals(Catalog.OpenUrl("https://www.google.com/maps/search/?api=1&query=padaria%20perto"),
            Catalog.check("web.search", mapOf("query" to "padaria perto", "where" to "maps")))
        assertEquals(Catalog.OpenUrl("https://www.google.com/search?q=caf%C3%A9%20%26%20p%C3%A3o"),
            Catalog.check("web.search", mapOf("query" to "café & pão", "where" to "google")))
    }

    @Test fun safeUrl() {
        assertEquals("http://exemplo.com.br/a?b=1", Catalog.safeUrl("http://exemplo.com.br/a?b=1"))
        assertNull(Catalog.safeUrl("\\\\servidor\\c$"))
        assertNull(Catalog.safeUrl(""))
    }

    private val apps = listOf(
        Catalog.App("YouTube", "com.google.android.youtube"), Catalog.App("YouTube Music", "com.google.android.apps.youtube.music"),
        Catalog.App("Câmera", "com.android.camera"), Catalog.App("WhatsApp", "com.whatsapp"), Catalog.App("WhatsApp Business", "com.whatsapp.w4b"),
        Catalog.App("Google Maps", "com.google.android.apps.maps"), Catalog.App("Spotify", "com.spotify.music"),
    )

    @Test fun findsTheAppTheUserNamed() {
        assertEquals(Catalog.Found(apps[0]), Catalog.findApp("youtube", apps), "the exact name wins over YouTube Music")
        assertEquals(Catalog.Found(apps[2]), Catalog.findApp("camera", apps), "accents do not matter")
        assertEquals(Catalog.Found(apps[5]), Catalog.findApp("maps", apps))
        assertEquals(Catalog.Found(apps[1]), Catalog.findApp("youtube music", apps))
        assertEquals(Catalog.None, Catalog.findApp("telegram", apps))
        assertEquals(Catalog.None, Catalog.findApp("  ", apps))
        val two = listOf(Catalog.App("Notas", "a.notes"), Catalog.App("Notas", "b.notes"))
        assertTrue("two apps with the same name: ask", Catalog.findApp("notas", two) is Catalog.Many)
    }

    @Test fun theRestOfCatalogV1() {
        assertEquals(Catalog.MediaKey("playPause"), Catalog.check("media.playPause", emptyMap()))
        assertEquals(Catalog.Volume("set", 30), Catalog.check("volume.set", mapOf("level" to 30)))
        assertEquals(Catalog.Volume("set", 30), Catalog.check("volume.set", mapOf("level" to 30.0)), "a JSON number")
        assertEquals(Catalog.Volume("mute"), Catalog.check("volume.mute", emptyMap()))
        assertEquals(Catalog.Torch(true), Catalog.check("flashlight.on", emptyMap()))
        assertEquals(Catalog.Alarm(7, 30, ""), Catalog.check("alarm.set", mapOf("time" to "07:30", "label" to "")))
        assertEquals(Catalog.Alarm(6, 0, "academia"), Catalog.check("alarm.set", mapOf("time" to "06:00", "label" to " academia ")))
        assertEquals(Catalog.Timer(300, ""), Catalog.check("timer.set", mapOf("seconds" to 300)))
        assertEquals(Catalog.Ring, Catalog.check("phone.ring", emptyMap()))
        assertEquals(Catalog.Status, Catalog.check("system.status", emptyMap()))
        assertEquals(Catalog.Clip("linha 1\nlinha 2"), Catalog.check("clipboard.write", mapOf("text" to "linha 1\nlinha 2")))
        assertEquals(Catalog.Notify("VOID", "comprar pão"), Catalog.check("notify", mapOf("title" to "VOID", "text" to "comprar pão")))
        for ((name, params) in listOf(
            "volume.set" to mapOf("level" to 101), "volume.set" to mapOf("level" to 30.5), "volume.set" to mapOf("level" to "30"),
            "media.next" to mapOf("x" to 1), "flashlight.on" to mapOf("on" to true),
            "alarm.set" to mapOf("time" to "7:30"), "alarm.set" to mapOf("time" to "24:00"), "alarm.set" to mapOf("time" to "07:30", "extra" to 1),
            "timer.set" to mapOf("seconds" to 0), "timer.set" to mapOf("seconds" to 86_401),
            "clipboard.write" to mapOf("text" to ""), "clipboard.write" to mapOf("text" to "a\u0007b"), "clipboard.read" to emptyMap<String, Any?>(),
            "notify" to mapOf("title" to "", "text" to "x"), "notify" to mapOf("title" to "t", "text" to "x".repeat(301)),
            "sms.send" to mapOf("to" to "123", "text" to "oi"),
        )) assertTrue("$name $params", Catalog.check(name, params) is Catalog.Refused)
        assertEquals("1 min e 30 s", Executor.duration(90), "the same words as the server")
        assertEquals("1 h", Executor.duration(3_600), "an hour")
    }

    private fun assertEquals(expected: Any, actual: Any, message: String) = org.junit.Assert.assertEquals(message, expected, actual)
}
