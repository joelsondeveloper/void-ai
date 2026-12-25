package com.voidai.link

import android.content.Context
import android.os.Handler
import android.os.Looper
import java.util.UUID
import java.util.concurrent.CompletableFuture
import kotlin.concurrent.thread

/**
 * One question to the VOID and its spoken answer, for whoever shows it: the talk screen (ListenActivity) or the core
 * that appears on "void" (ListenService). Only text goes out. The face is called on the main thread, and an older
 * question that was stopped or replaced says nothing more.
 */
class Dialogue(private val context: Context, private val face: Face) {
    interface Face {
        fun draft(text: String)
        fun reply(text: String)
        /** The voice is on its way; `sounding`, it is playing. */
        fun voice(sounding: Boolean)
        fun voiceless() {}
        /** It is over. `spoken`: the reply was heard to the end. */
        fun over(message: String?, wrong: Boolean, spoken: Boolean)
        fun signedOut()
    }

    private val main = Handler(Looper.getMainLooper())
    private var speaker: Speaker? = null
    @Volatile private var round = 0

    /** `handsFree`: heard without a touch; the server then takes no "sim" from it. */
    fun ask(text: String, handsFree: Boolean) {
        stop()
        val mine = round
        val state = LinkState(context)
        val api = VoidApi(state.server ?: return)
        thread(name = "void-turn") {
            try {
                val session = api.session(state.webSession)
                val turn = UUID.randomUUID().toString()
                // The page open behind shows the turn, and must not read it aloud too.
                main.post { VoidActivity.appSpeaks(turn) }
                api.send(session, turn, text, handsFree)
                when (val end = api.follow(session, turn, { mine != round }) { draft -> ui(mine) { face.draft(draft) } }) {
                    is Talk.State.Done -> {
                        ui(mine) { face.reply(end.text) }
                        val spoken = !end.silent && speak(api, session, turn, mine)
                        ui(mine) { face.over(null, false, spoken) }
                    }
                    is Talk.State.Ignored -> ui(mine) { face.over("Não entendi como um pedido. Toque em Falar para repetir.", false, false) }
                    is Talk.State.Failed -> ui(mine) { face.over(end.text, true, false) }
                    is Talk.State.Waiting -> {}
                }
            } catch (_: VoidApi.SignedOut) {
                ui(mine) { face.signedOut() }
            } catch (refused: VoidApi.Refused) {
                ui(mine) { face.over(refused.message, true, false) }
            } catch (_: Exception) {
                ui(mine) { face.over("Sem conexão com o VOID. Tente de novo.", true, false) }
            }
        }
    }

    /** Reads the reply part by part, fetching the next while one plays. Without a voice, the text is the reply. */
    private fun speak(api: VoidApi, session: String, turn: String, mine: Int): Boolean {
        val voice = Speaker(context)
        main.post { if (mine == round) { speaker = voice; face.voice(false) } else voice.stop() }
        try {
            var part = 0
            var next: CompletableFuture<VoidApi.Voice>? = null
            while (mine == round) {
                val current = next?.get() ?: api.voice(session, turn, part)
                part++
                val following = part
                next = if (following < current.parts) CompletableFuture.supplyAsync { api.voice(session, turn, following) } else null
                ui(mine) { face.voice(true) }
                if (!voice.play(current.audio)) return false
                if (next == null) return true
            }
        } catch (_: Exception) {
            ui(mine) { face.voiceless() }
        } finally { voice.done() }
        return false
    }

    private fun ui(mine: Int, work: () -> Unit) { main.post { if (mine == round) work() } }

    /** Silence now, and nothing more from this question. The turn goes on in the VOID. Main thread. */
    fun stop() { round++; speaker?.stop(); speaker = null }
}
