package com.voidai.link

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.view.Gravity
import android.view.View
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
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature

/**
 * The whole VOID inside the app: the paired VOID's own page in a WebView, the same one the browser shows. What a WebView
 * lacks comes from PageBridge, a message port only that origin's main frame gets; never the Capacitor bridge or a
 * JavaScript interface. The sign-in is the page's own, and its cookie stays in this app. Links to other sites open
 * outside. The page may use the microphone, as in a browser, after Android's permission; the location is refused.
 */
class VoidActivity : ComponentActivity() {
    private var web: WebView? = null
    private lateinit var frame: FrameLayout
    private lateinit var notice: TextView
    private var origin = ""
    private var lastDeath: Long? = null
    private var fullscreen: Pair<View, WebChromeClient.CustomViewCallback>? = null
    private var afterMicrophone: ((Boolean) -> Unit)? = null
    private val microphone = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        afterMicrophone.also { afterMicrophone = null }?.invoke(granted)
    }
    private val bridge by lazy { PageBridge(this, ::askMicrophone) }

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
                if (fullscreen != null) return leaveFullscreen()
                val page = web ?: return finish()
                // The page closes its own panel first (web/app/app-shell.ts).
                page.evaluateJavascript("!!window.voidBack?.()") { closed ->
                    if (closed != "true") { if (page.canGoBack()) page.goBack() else finish() }
                }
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
            // The spoken reply starts by itself, as in a browser the person already touched.
            mediaPlaybackRequiresUserGesture = false
            userAgentString = VoidPage.userAgent(userAgentString, version(), passkeys(this))
        }
        CookieManager.getInstance().apply { setAcceptCookie(true); setAcceptThirdPartyCookies(page, false) }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(page, "voidNative", setOf(origin)) { _, message, _, mainFrame, reply ->
                message.data?.takeIf { mainFrame }?.let { bridge.receive(it, reply) }
            }
        }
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
            override fun onPermissionRequest(request: PermissionRequest) {
                // The microphone only, and only for the VOID itself (the voice tests in ?debug=voz).
                val sound = arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE)
                if (!VoidPage.inside(request.origin.toString(), this@VoidActivity.origin) || !request.resources.contentEquals(sound)) return request.deny()
                askMicrophone { granted -> if (granted) request.grant(sound) else request.deny() }
            }
            override fun onShowCustomView(view: View, callback: CustomViewCallback) {
                leaveFullscreen()
                fullscreen = view to callback
                frame.addView(view, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
                WindowCompat.getInsetsController(window, frame).apply {
                    systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                    hide(WindowInsetsCompat.Type.systemBars())
                }
            }
            override fun onHideCustomView() = leaveFullscreen()
            override fun onGeolocationPermissionsShowPrompt(origin: String, callback: GeolocationPermissions.Callback) =
                callback.invoke(origin, false, false)
            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean = false
        }
        page.setDownloadListener { url, _, _, _, _ -> if (VoidPage.external(url)) try { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) } catch (_: Exception) {} }
        if (saved == null || page.restoreState(saved) == null) page.loadUrl(address(intent))
    }

    /**
     * The page's own passkey request goes to the phone's Credential Manager, which shows Android's fingerprint screen
     * (docs/research/passkeys.md, section 5). Only if this WebView says it can, and it took it.
     */
    private fun passkeys(settings: WebSettings): Boolean {
        if (Build.VERSION.SDK_INT < 28 || !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_AUTHENTICATION)) return false
        return try {
            WebSettingsCompat.setWebAuthenticationSupport(settings, WebSettingsCompat.WEB_AUTHENTICATION_SUPPORT_FOR_APP)
            WebSettingsCompat.getWebAuthenticationSupport(settings) == WebSettingsCompat.WEB_AUTHENTICATION_SUPPORT_FOR_APP
        } catch (_: Exception) { false }
    }

    /** The VOID, or its voice diagnosis: a browser opens that by the address, and this screen has no address bar. */
    private fun address(intent: Intent?) = if (intent?.action == VOICE_DIAGNOSIS) "$origin/?debug=voz" else origin

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (intent.action == VOICE_DIAGNOSIS) web?.loadUrl(address(intent))
    }

    private fun askMicrophone(answer: (Boolean) -> Unit) {
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) return answer(true)
        afterMicrophone?.invoke(false)
        afterMicrophone = answer
        microphone.launch(Manifest.permission.RECORD_AUDIO)
    }

    private fun leaveFullscreen() {
        val (view, callback) = fullscreen ?: return
        fullscreen = null
        frame.removeView(view)
        WindowCompat.getInsetsController(window, frame).show(WindowInsetsCompat.Type.systemBars())
        callback.onCustomViewHidden()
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

    override fun onStart() { super.onStart(); BubbleService.cover(1); ListenService.hold(this) }

    /** Out of sight the microphone is always closed, whatever the page does. */
    override fun onStop() { super.onStop(); BubbleService.cover(-1); bridge.hush("aborted"); ListenService.free(this) }

    companion object {
        const val VOICE_DIAGNOSIS = "com.voidai.link.VOICE_DIAGNOSIS"
        private var live: VoidActivity? = null

        /** Another screen of the app needs the microphone: "audio-capture" stops the page, "aborted" would make it try again. */
        fun hush() { live?.bridge?.hush("audio-capture") }

        /** Tells the page, when it is open, that the app itself reads this turn aloud. The id is a UUID made here. */
        fun appSpeaks(turn: String) {
            live?.web?.evaluateJavascript("window.dispatchEvent(new CustomEvent('void:app-speaks', { detail: '$turn' }))", null)
        }
    }

    override fun onDestroy() {
        if (live === this) live = null
        bridge.close()
        web?.destroy()
        web = null
        super.onDestroy()
    }
}
