package com.voidai.link

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.text.TextUtils
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import java.util.UUID
import java.util.concurrent.CompletableFuture
import kotlin.concurrent.thread
import kotlin.math.hypot

/**
 * "Falar com o VOID", over whatever is on the screen, opened by a tap (the bubble, the icon, the Edge panel). It looks
 * like the bubble itself: the small core that listens, thinks and speaks, with a short caption by its side. The panel
 * with the whole text and the buttons only opens when asked: a tap on the core or a swipe. A tap elsewhere ends it.
 * Android only gives the microphone to a visible screen, so this one listens, and leaving it closes the microphone.
 * The audio stays on the phone (DeviceSpeech); the text goes as a turn of the user, and the reply is read aloud.
 * Another app may open it, since it has an icon of its own: it takes nothing from who opened it and returns nothing.
 */
class ListenActivity : ComponentActivity(), DeviceSpeech.Events {
    private enum class Step { LISTENING, WORKING, SPEAKING, RESTING }

    private lateinit var title: TextView
    private lateinit var heard: TextView
    private lateinit var reply: TextView
    private lateinit var main: Button
    private lateinit var root: FrameLayout
    private lateinit var core: CoreView
    private lateinit var caption: TextView
    private lateinit var card: View
    private lateinit var small: CoreView
    private var open = false
    private var captions = true
    /** The last reply was heard to the end: nobody needs its text. */
    private var spoken = false
    private lateinit var speech: DeviceSpeech
    private val handler = Handler(Looper.getMainLooper())
    private val leave = Runnable { finish() }
    private var speaker: Speaker? = null
    private var step = Step.RESTING
    private var shown = false
    /** Grows with each question: what an older one still brings is dropped. */
    @Volatile private var round = 0
    private val microphone = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) listen() else {
            rest("O VOID precisa do microfone para ouvir você. O áudio não sai do celular.")
            main.text = "Permitir"
            expand()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        speech = DeviceSpeech(this, this)
        captions = LinkState(this).captions
        val server = LinkState(this).server
        if (server == null) return away("Pareie o celular com o VOID primeiro.", MainActivity::class.java)
        if (!VoidApi(server).signedIn) return away("Entre no VOID uma vez para falar com ele.", VoidActivity::class.java)
        // One owner of the microphone: the page behind lets it go.
        VoidActivity.hush()
        build()
        begin()
    }

    private fun away(message: String, screen: Class<*>) {
        Toast.makeText(this, message, Toast.LENGTH_LONG).show()
        startActivity(Intent(this, screen).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        finish()
    }

    /** Tapped again with the panel open: a new question, also over a reply being read. */
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (::main.isInitialized && step != Step.WORKING && step != Step.LISTENING) begin()
    }

    private fun begin() {
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) listen()
        else microphone.launch(Manifest.permission.RECORD_AUDIO)
    }

    private fun listen() {
        round++
        quiet()
        handler.removeCallbacks(leave)
        heard.text = ""
        show(reply, "")
        step = Step.LISTENING
        spoken = false
        mood(MiniCore.Mode.LISTEN)
        tell("Preparando…")
        main.text = "Pronto"
        speech.start()
    }

    override fun ready() = tell("Ouvindo")
    override fun level(level: Float) { core.level = level; small.level = level }
    override fun partial(text: String) { heard.text = text; caption(text) }
    override fun downloading(percent: Int?) {
        tell("Instalando o português no aparelho" + (percent?.let { " · $it%" } ?: "…"), true)
        show(reply, "É só na primeira vez. O Android pode pedir a sua confirmação.")
    }
    override fun failed(message: String, code: String) = rest(message, true)

    override fun heard(text: String) {
        heard.text = text
        step = Step.WORKING
        mood(MiniCore.Mode.THINK)
        tell("Pensando…")
        main.text = "Fechar"
        val mine = ++round
        val state = LinkState(this)
        val api = VoidApi(state.server ?: return)
        thread(name = "void-turn") {
            try {
                val session = api.session(state.webSession)
                val turn = UUID.randomUUID().toString()
                // The page open behind this panel shows the turn, and must not read it aloud too.
                runOnUiThread { VoidActivity.appSpeaks(turn) }
                api.send(session, turn, text)
                when (val end = api.follow(session, turn, { mine != round }) { draft -> ui(mine) { show(reply, draft) } }) {
                    is Talk.State.Done -> {
                        ui(mine) { show(reply, end.text); caption(end.text) }
                        if (!end.silent) speak(api, session, turn, mine)
                        ui(mine) { rest(null) }
                    }
                    is Talk.State.Ignored -> ui(mine) { rest("Não entendi como um pedido. Toque em Falar para repetir.") }
                    is Talk.State.Failed -> ui(mine) { rest(end.text, true) }
                    is Talk.State.Waiting -> {}
                }
            } catch (_: VoidApi.SignedOut) {
                ui(mine) { away("Entre no VOID uma vez para falar com ele.", VoidActivity::class.java) }
            } catch (refused: VoidApi.Refused) {
                ui(mine) { rest(refused.message, true) }
            } catch (_: Exception) {
                ui(mine) { rest("Sem conexão com o VOID. Tente de novo.", true) }
            }
        }
    }

    /** Reads the reply part by part, fetching the next while one plays. Without a voice, the text on the panel is the reply. */
    private fun speak(api: VoidApi, session: String, turn: String, mine: Int) {
        val voice = Speaker(this)
        runOnUiThread { if (mine == round) { speaker = voice; step = Step.SPEAKING; title.text = "VOID"; main.text = "Parar" } else voice.stop() }
        try {
            var part = 0
            var next: CompletableFuture<VoidApi.Voice>? = null
            while (mine == round) {
                val current = next?.get() ?: api.voice(session, turn, part)
                part++
                val following = part
                next = if (following < current.parts) CompletableFuture.supplyAsync { api.voice(session, turn, following) } else null
                ui(mine) { mood(MiniCore.Mode.SPEAK) }
                if (!voice.play(current.audio)) break
                if (next == null) { ui(mine) { spoken = true }; break }
            }
        } catch (_: Exception) {
            ui(mine) { title.text = "VOID (sem voz agora)" }
        } finally { voice.done() }
    }

    private fun ui(mine: Int, work: () -> Unit) = runOnUiThread { if (mine == round && !isDestroyed) work() }

    /** Nothing going on: it stays a little, longer when there is something to read, or leaves at once if the user already left. */
    private fun rest(message: String?, wrong: Boolean = false) {
        step = Step.RESTING
        mood(if (wrong) MiniCore.Mode.ERROR else MiniCore.Mode.OFF)
        if (message != null) { title.text = "VOID"; show(reply, message); caption(message, true) }
        main.text = "Falar"
        handler.removeCallbacks(leave)
        if (!shown) finish() else handler.postDelayed(leave, if (spoken && !open) BRIEF else STAY)
    }

    private fun mood(mode: MiniCore.Mode) { core.mode = mode; small.mode = mode; BubbleService.mood = mode }

    /** What is going on, in the panel's title and by the core. */
    private fun tell(text: String, always: Boolean = false) { title.text = text; caption(text, always) }

    /** `always`: also with the caption turned off, because it is the only way to know. */
    private fun caption(text: String, always: Boolean = false) {
        caption.text = text
        caption.visibility = if (!open && text.isNotBlank() && (captions || always)) View.VISIBLE else View.GONE
    }

    /** The whole panel, only when asked for (or when a button is needed). */
    private fun expand() {
        if (open) return
        open = true
        core.visibility = View.GONE
        caption.visibility = View.GONE
        root.setBackgroundColor(Color.argb(110, 0, 0, 0))
        card.visibility = View.VISIBLE
        card.alpha = 0f
        card.translationY = 40 * resources.displayMetrics.density
        card.animate().alpha(1f).translationY(0f).setDuration(180).start()
        if (step == Step.RESTING) { handler.removeCallbacks(leave); handler.postDelayed(leave, STAY * 3) }
    }

    private fun whole() { startActivity(Intent(this, VoidActivity::class.java)); finish() }

    private fun quiet() { speaker?.stop(); speaker = null }

    private fun press() {
        when (step) {
            Step.LISTENING -> speech.finish()
            Step.WORKING -> finish()
            Step.SPEAKING -> { round++; quiet(); rest(null) }
            Step.RESTING -> if (main.text == "Permitir" && !shouldShowRequestPermissionRationale(Manifest.permission.RECORD_AUDIO)) {
                startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")))
                finish()
            } else begin()
        }
    }

    private fun show(view: TextView, text: String) {
        view.text = text
        view.visibility = if (text.isEmpty()) View.GONE else View.VISIBLE
    }

    private fun build() {
        val unit = resources.displayMetrics.density
        fun dp(value: Int) = (value * unit).toInt()
        fun line(size: Float, color: Int) = TextView(this).apply { textSize = size; setTextColor(color); setPadding(0, dp(4), 0, dp(4)) }
        title = line(14f, Color.rgb(170, 170, 170)).apply { accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }
        heard = line(20f, Color.WHITE)
        reply = line(16f, Color.rgb(224, 224, 224)).apply { visibility = View.GONE; setTextIsSelectable(true) }
        main = Button(this).apply { isAllCaps = false; setOnClickListener { press() } }
        val whole = Button(this).apply {
            isAllCaps = false
            text = "Abrir o VOID"
            setOnClickListener { whole() }
        }
        val buttons = LinearLayout(this).apply {
            val each = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            addView(main, each)
            addView(whole, each)
        }
        small = CoreView(this, false)
        val head = LinearLayout(this).apply {
            gravity = Gravity.CENTER_VERTICAL
            addView(small, LinearLayout.LayoutParams(dp(44), dp(44)).apply { marginEnd = dp(8) })
            addView(title)
        }
        val texts = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; addView(head); addView(heard); addView(reply) }
        card = LinearLayout(this).apply {
            visibility = View.GONE
            orientation = LinearLayout.VERTICAL
            isClickable = true
            setPadding(dp(20), dp(16), dp(20), dp(12))
            background = GradientDrawable().apply { setColor(Color.rgb(14, 14, 14)); cornerRadius = 24 * unit; setStroke(dp(1), Color.rgb(64, 64, 64)) }
            // A long reply scrolls and never pushes the buttons out.
            addView(object : ScrollView(this@ListenActivity) {
                override fun onMeasure(width: Int, height: Int) =
                    super.onMeasure(width, View.MeasureSpec.makeMeasureSpec(resources.displayMetrics.heightPixels / 2, View.MeasureSpec.AT_MOST))
            }.apply { addView(texts) })
            addView(buttons)
        }
        val side = dp(BubbleService.SIZE)
        core = CoreView(this).apply {
            contentDescription = "VOID: toque para abrir o painel, segure para abrir o VOID"
            setOnClickListener { expand() }
            setOnLongClickListener { whole(); true }
            setOnTouchListener(Swipe(ViewConfiguration.get(context).scaledTouchSlop * 2) { expand() })
        }
        caption = TextView(this).apply {
            textSize = 14f
            setTextColor(Color.WHITE)
            maxLines = 2
            maxWidth = dp(230)
            ellipsize = TextUtils.TruncateAt.END
            setPadding(dp(12), dp(7), dp(12), dp(7))
            background = GradientDrawable().apply { setColor(Color.argb(232, 8, 8, 8)); cornerRadius = 16 * unit }
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
            visibility = View.GONE
            setOnClickListener { expand() }
        }
        root = FrameLayout(this).apply {
            contentDescription = "Fechar"
            setOnClickListener { finish() }
            addView(core, FrameLayout.LayoutParams(side, side))
            addView(caption, FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
            addView(card, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM)
                .apply { setMargins(dp(12), dp(12), dp(12), dp(12)) })
        }
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
        // Exactly where the bubble is, which hides meanwhile: the bubble itself seems to answer.
        val state = LinkState(this)
        root.viewTreeObserver.addOnGlobalLayoutListener {
            val wide = root.width - root.paddingLeft - root.paddingRight
            val tall = root.height - root.paddingTop - root.paddingBottom
            val at = BubblePlace.edge(state.bubbleRight, state.bubbleHeight, wide, tall, side)
            core.translationX = at.x.toFloat(); core.translationY = at.y.toFloat()
            BubblePlace.caption(at, state.bubbleRight, side, caption.width, caption.height, tall, dp(6)).let {
                caption.translationX = it.x.toFloat(); caption.translationY = it.y.toFloat()
            }
        }
        setContentView(root)
    }

    /** Someone is reading: the panel waits. */
    override fun onUserInteraction() {
        if (step == Step.RESTING) { handler.removeCallbacks(leave); handler.postDelayed(leave, STAY * 3) }
    }

    override fun onStart() { super.onStart(); shown = true; BubbleService.cover(1) }

    /** Out of sight the microphone is always closed. A reply on its way (the VOID just opened an app) is still read. */
    override fun onStop() {
        super.onStop()
        shown = false
        BubbleService.cover(-1)
        speech.cancel()
        if (step == Step.LISTENING || step == Step.RESTING) finish()
    }

    override fun onDestroy() {
        round++
        handler.removeCallbacks(leave)
        speech.cancel()
        quiet()
        BubbleService.mood = MiniCore.Mode.OFF
        super.onDestroy()
    }

    /** A swipe on the core, in any direction; the taps stay the view's own. */
    private class Swipe(private val far: Int, private val done: () -> Unit) : View.OnTouchListener {
        private var x = 0f
        private var y = 0f
        private var swiped = false

        @SuppressLint("ClickableViewAccessibility") // The click and the long click are the view's own.
        override fun onTouch(view: View, event: MotionEvent): Boolean {
            if (event.actionMasked == MotionEvent.ACTION_DOWN) { x = event.rawX; y = event.rawY; swiped = false }
            if (!swiped && event.actionMasked == MotionEvent.ACTION_MOVE && hypot(event.rawX - x, event.rawY - y) > far) {
                swiped = true
                view.cancelLongPress()
                done()
            }
            return swiped
        }
    }

    private companion object { const val STAY = 8_000L; const val BRIEF = 1_500L }
}
