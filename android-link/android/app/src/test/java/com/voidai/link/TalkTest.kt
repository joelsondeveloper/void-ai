package com.voidai.link

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TalkTest {
    private fun snapshot(turn: String, active: String = "null") = JSONObject("""{"sessionId":"s","turns":[{"id":"old","response":"antiga"}$turn],"active":$active}""")

    @Test fun waitsWhileTheTurnIsBeingAnswered() {
        assertEquals(Talk.State.Waiting("São dez"), Talk.state(snapshot("", """{"turnId":"t","executionId":null,"draft":"São **dez**"}"""), "t"))
        assertEquals(Talk.State.Waiting(""), Talk.state(snapshot(""), "t"))
        assertEquals(Talk.State.Waiting(""), Talk.state(snapshot(""",{"id":"t","response":null,"failure":null}"""), "t"))
    }

    @Test fun readsTheEndOfTheTurn() {
        assertEquals(Talk.State.Done("São dez horas.", false), Talk.state(snapshot(""",{"id":"t","response":"São dez horas.","failure":null}"""), "t"))
        assertEquals(Talk.State.Done("Pronto.", true), Talk.state(snapshot(""",{"id":"t","response":"Pronto.","ui":true}"""), "t"))
        assertEquals(Talk.State.Ignored, Talk.state(snapshot(""",{"id":"t","response":""}"""), "t"))
        assertTrue(Talk.state(snapshot(""",{"id":"t","response":null,"failure":"interrupted"}"""), "t") is Talk.State.Failed)
    }

    @Test fun talksInTheSessionOpenOnTheScreenWhileItExists() {
        assertEquals("b", Talk.session(listOf("a", "b"), "b"))
        assertEquals("a", Talk.session(listOf("a", "b"), "apagada"))
        assertNull(Talk.session(emptyList(), "b"))
        assertEquals("6f1c-2", Talk.sessionId("\"6f1c-2\""))
        assertNull(Talk.sessionId("null"))
        assertNull(Talk.sessionId("\"../../x\""))
    }

    @Test fun theServerSaysWhy() {
        assertEquals("Ocupado.", Talk.error("""{"error":{"code":"c","message":"Ocupado."}}""", "x"))
        assertEquals("x", Talk.error("<html>", "x"))
    }

    @Test fun aSmallPanelShowsNoMarkdown() = assertEquals("Título\n• um\nveja aqui", Talk.plain("## Título\n- **um**\nveja [aqui](https://a.b)"))

    @Test fun thePageHearsTheWordsOfABrowser() {
        assertEquals(listOf("available", "downloading", "downloadable", "unavailable"), SpeechPack.entries.map { it.web })
        assertEquals(listOf("no-speech", "audio-capture", "not-allowed", "language-not-supported", "aborted"), listOf(7, 3, 9, 12, 8).map(SpeechPack::code))
    }

    @Test fun thePackIsUsedOnlyWhenInstalled() {
        assertEquals(SpeechPack.INSTALLED, SpeechPack.of(listOf("en-US", "pt-BR"), emptyList(), listOf("pt-BR")))
        assertEquals(SpeechPack.PENDING, SpeechPack.of(listOf("pt-PT"), listOf("pt_BR"), emptyList()))
        assertEquals(SpeechPack.AVAILABLE, SpeechPack.of(emptyList(), emptyList(), listOf("pt-BR")))
        assertEquals(SpeechPack.MISSING, SpeechPack.of(listOf("pt-PT"), emptyList(), listOf("en-US")))
    }
}
