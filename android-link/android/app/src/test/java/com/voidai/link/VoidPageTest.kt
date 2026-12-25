package com.voidai.link

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The VOID's screen in the app stays on the paired VOID; everything else goes outside or nowhere. */
class VoidPageTest {
    private val home = "https://void-ai-roan.vercel.app"

    @Test fun onlyThePairedOriginStaysInside() {
        assertTrue(VoidPage.inside("https://void-ai-roan.vercel.app/", home))
        assertTrue(VoidPage.inside("https://VOID-AI-ROAN.vercel.app/api/auth/session?x=1#y", home))
        assertTrue(VoidPage.inside("https://void-ai-roan.vercel.app:443/", home))
        assertFalse(VoidPage.inside("http://void-ai-roan.vercel.app/", home))
        assertFalse(VoidPage.inside("https://void-ai-roan.vercel.app.evil.example/", home))
        assertFalse(VoidPage.inside("https://evil.example/?u=https://void-ai-roan.vercel.app", home))
        assertFalse(VoidPage.inside("https://void-ai-roan.vercel.app:8443/", home))
        assertFalse(VoidPage.inside("javascript:alert(1)", home))
        assertFalse(VoidPage.inside("not a url", home))
    }

    @Test fun outsideOnlyWebMailAndPhone() {
        assertTrue(VoidPage.external("https://www.youtube.com/watch?v=1"))
        assertTrue(VoidPage.external("mailto:alguem@example.com"))
        assertTrue(VoidPage.external("tel:+5511999999999"))
        assertFalse(VoidPage.external("intent://scan/#Intent;scheme=zxing;end"))
        assertFalse(VoidPage.external("file:///sdcard/a.txt"))
        assertFalse(VoidPage.external("content://com.voidai.link.fileprovider/x"))
        assertFalse(VoidPage.external("javascript:alert(1)"))
    }

    @Test fun theSessionCookieIsSavedRightAfterSigningIn() {
        assertTrue(VoidPage.session("$home/api/auth/session", home))
        assertFalse(VoidPage.session("$home/api/system?effort=auto", home))
        assertFalse(VoidPage.session("https://evil.example/api/auth/session", home))
    }

    @Test fun aPageThatKeepsDyingIsNotReopenedForever() {
        assertTrue(VoidPage.reopens(null, 5_000))
        assertFalse(VoidPage.reopens(5_000, 6_000))
        assertTrue(VoidPage.reopens(5_000, 65_001))
    }

    @Test fun thePageKnowsItIsTheApp() {
        assertEquals("Mozilla/5.0 (Linux; Android 17; wv) Chrome/140 Mobile VoidApp/0.4.24",
            VoidPage.userAgent("Mozilla/5.0 (Linux; Android 17; wv) Chrome/140 Mobile", "0.4.24"))
        assertEquals("Chrome/140 Mobile VoidApp/0.4.50 passkeys", VoidPage.userAgent("Chrome/140 Mobile", "0.4.50", true))
    }
}
