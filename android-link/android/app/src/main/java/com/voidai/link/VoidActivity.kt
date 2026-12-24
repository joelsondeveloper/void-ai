package com.voidai.link

import android.annotation.SuppressLint
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.SystemClock
import android.view.Gravity
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.GeolocationPermissions
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

/**
 * The whole VOID inside the app: the paired VOID's own page in a WebView. Not the Capacitor bridge: the page is the
 * same one the browser shows and calls nothing native (no JavaScript interface). The sign-in is the page's own, and
 * its cookie stays in this app. Links to other sites open outside. The microphone and the location are refused here:
 * the voice comes from the app itself in the next phases (docs/research/android-assistant.md).
 */
class VoidActivity : ComponentActivity() {
    private var web: WebView? = null
    private lateinit var frame: FrameLayout
    private lateinit var notice: TextView
    private var origin = ""
    private var lastDeath: Long? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        live = this
        origin = LinkState(this).server ?: run {
            Toast.makeText(this, "Pareie o celular com o VOID primeiro.", Toast.LENGTH_LONG).show()
            finish()
            return
        }
        frame = FrameLayout(this)
        notice = TextView(this).apply {
            gravity = Gravity.CENTER
            textSize = 16f
            setPadding(48, 48, 48, 48)
            visibility = android.view.View.GONE
            setOnClickListener {
                visibility = android.view.View.GONE
                val page = web
                if (page != null) page.reload() else open(null)
            }
        }
        setContentView(frame)
        // The page draws under the system bars only where they are not: the insets become padding.
        ViewCompat.setOnApplyWindowInsetsListener(frame) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
        open(savedInstanceState)
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val page = web
                if (page != null && page.canGoBack()) page.goBack() else finish()
            }
        })
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun open(saved: Bundle?) {
        frame.removeAllViews()
        val page = WebView(this)
        web = page
        frame.addView(page, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        frame.addView(notice, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        page.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            setSupportMultipleWindows(false)
            javaScriptCanOpenWindowsAutomatically = false
            safeBrowsingEnabled = true
            setGeolocationEnabled(false)
            userAgentString = VoidPage.userAgent(userAgentString, version())
        }
        CookieManager.getInstance().apply { setAcceptCookie(true); setAcceptThirdPartyCookies(page, false) }
        page.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url.toString()
                if (VoidPage.inside(url, origin)) return false
                if (VoidPage.external(url)) {
                    try { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) } catch (_: Exception) {}
                }
                return true
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) tell("Sem conexão com o VOID. Toque para tentar de novo.")
            }

            override fun onLoadResource(view: WebView, url: String) {
                if (VoidPage.session(url, origin)) CookieManager.getInstance().flush()
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                // The page's process died: a new WebView, never the app down with it. Not in a loop: the second time in
                // a minute the user is told instead.
                CookieManager.getInstance().flush()
                frame.removeView(view)
                view.destroy()
                web = null
                val now = SystemClock.elapsedRealtime()
                if (VoidPage.reopens(lastDeath, now)) open(null) else tell("A tela do VOID parou de responder. Toque para abrir de novo.")
                lastDeath = now
                return true
            }
        }
        page.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) = request.deny()
            override fun onGeolocationPermissionsShowPrompt(origin: String, callback: GeolocationPermissions.Callback) =
                callback.invoke(origin, false, false)
            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean = false
        }
        page.setDownloadListener { url, _, _, _, _ -> if (VoidPage.external(url)) try { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) } catch (_: Exception) {} }
        if (saved == null || page.restoreState(saved) == null) page.loadUrl(origin)
    }

    private fun tell(text: String) {
        notice.text = text
        notice.visibility = android.view.View.VISIBLE
    }

    private fun version(): String = try { packageManager.getPackageInfo(packageName, 0).versionName ?: "?" } catch (_: Exception) { "?" }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web?.saveState(outState)
    }

    override fun onPause() {
        super.onPause()
        CookieManager.getInstance().flush()
        // The conversation open here is the one the bubble talks in.
        web?.takeIf { VoidPage.inside(it.url ?: "", origin) }?.evaluateJavascript("localStorage.getItem('void:session')") { answer ->
            Talk.sessionId(answer)?.let { LinkState(this).webSession = it }
        }
    }

    override fun onStart() { super.onStart(); BubbleService.cover(1) }

    override fun onStop() { super.onStop(); BubbleService.cover(-1) }

    companion object {
        private var live: VoidActivity? = null

        /** Tells the page, when it is open, that the app itself reads this turn aloud. The id is a UUID made here. */
        fun appSpeaks(turn: String) {
            live?.web?.evaluateJavascript("window.dispatchEvent(new CustomEvent('void:app-speaks', { detail: '$turn' }))", null)
        }
    }

    override fun onDestroy() {
        if (live === this) live = null
        web?.destroy()
        web = null
        super.onDestroy()
    }
}
