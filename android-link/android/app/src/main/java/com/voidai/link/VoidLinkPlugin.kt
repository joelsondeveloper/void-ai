package com.voidai.link

import android.Manifest
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import androidx.core.app.NotificationManagerCompat
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback

/**
 * The bridge between the screens (android-link/src/main.ts) and the native Link. The device token never crosses it:
 * the screens see only whether the phone is paired, where to, and what ran.
 */
@CapacitorPlugin(name = "VoidLink", permissions = [Permission(strings = [Manifest.permission.POST_NOTIFICATIONS], alias = "notifications"),
    Permission(strings = [Manifest.permission.RECORD_AUDIO], alias = "microphone"),
    Permission(strings = [Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION], alias = "location")])
class VoidLinkPlugin : Plugin() {
    private val link by lazy { Link(context) }

    private fun background(call: PluginCall, work: () -> JSObject) {
        Thread { try { call.resolve(work()) } catch (error: Exception) { call.reject("Falhou: ${error.javaClass.simpleName}") } }.start()
    }

    private fun status(): JSObject {
        val state = link.state
        val history = JSArray()
        state.history().forEach { history.put(JSObject().put("at", it.at).put("name", it.name).put("ok", it.ok).put("detail", it.detail)) }
        return JSObject().put("paired", state.paired).put("server", state.server).put("deviceName", state.deviceName)
            .put("model", Build.MODEL ?: "Celular").put("paused", state.paused).put("pushReady", state.fcmSentAt > 0)
            .put("overlay", Settings.canDrawOverlays(context)).put("bubble", state.bubble).put("captions", state.captions).put("direct", state.direct)
            .put("reminders", reminders()).put("remindersOpen", state.remindersOpen)
            .put("assistant", AssistantService.chosen(context)).put("listen", listening(state))
            .put("notifications", NotificationManagerCompat.from(context).areNotificationsEnabled()).put("history", history)
    }

    private fun reminders(): JSObject = Reminders(context).run {
        val (count, next, syncedAt) = summary()
        JSObject().put("count", count).put("next", next).put("syncedAt", syncedAt).put("exact", exact).put("able", able())
    }

    private fun listening(state: LinkState): JSObject {
        val rules = state.rules
        val battery = JSArray()
        state.meter().totals.entries.sortedByDescending { it.value.ms }.forEach { (name, total) ->
            battery.put(JSObject().put("name", name).put("hours", total.ms / 3_600_000.0).put("milliAmps", total.milliAmps))
        }
        return JSObject().put("on", state.listen).put("running", ListenService.running)
            .put("stopped", state.listenStopped?.let(rules::reason))
            .put("microphone", getPermissionState("microphone") == PermissionState.GRANTED)
            .put("unrestricted", context.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(context.packageName))
            .put("minBattery", rules.minBattery).put("idleMinutes", rules.idleMinutes)
            .put("night", rules.night).put("nightFrom", rules.nightFrom).put("nightTo", rules.nightTo)
            .put("onPower", rules.onPower).put("onHome", rules.onHome).put("both", rules.both)
            .put("screenOnly", state.listenScreenOnly).put("homeWifi", state.homeWifi).put("taught", JSArray(state.taught)).put("battery", battery)
    }

    /** After a choice: the service follows it at once. */
    private fun applied(call: PluginCall) = activity.runOnUiThread { Around.start(context); call.resolve(status()) }

    /** The continuous listening's switch. The microphone's permission is asked here, on the user's touch. */
    @PluginMethod fun setListen(call: PluginCall) {
        val on = call.getBoolean("on") ?: return call.reject("on")
        if (on && getPermissionState("microphone") != PermissionState.GRANTED) return requestPermissionForAlias("microphone", call, "microphoneAnswered")
        link.state.listen = on
        applied(call)
    }

    @PermissionCallback private fun microphoneAnswered(call: PluginCall) {
        link.state.listen = getPermissionState("microphone") == PermissionState.GRANTED
        applied(call)
    }

    @PluginMethod fun setListenRules(call: PluginCall) {
        val old = link.state.rules
        link.state.rules = ListenRules(
            (call.getInt("minBattery") ?: old.minBattery).coerceIn(5, 90), (call.getInt("idleMinutes") ?: old.idleMinutes).coerceIn(0, 720),
            call.getBoolean("night") ?: old.night, (call.getInt("nightFrom") ?: old.nightFrom).coerceIn(0, 23), (call.getInt("nightTo") ?: old.nightTo).coerceIn(0, 23),
            call.getBoolean("onPower") ?: old.onPower, (call.getBoolean("onHome") ?: old.onHome) && link.state.homeWifi != null, call.getBoolean("both") ?: old.both)
        call.getBoolean("screenOnly")?.let { link.state.listenScreenOnly = it }
        applied(call)
    }

    /** The Wi-Fi the phone is on now becomes the home one. Android asks for the location to tell its name; it stays on the phone. */
    @PluginMethod fun setHome(call: PluginCall) {
        if (Build.VERSION.SDK_INT < 31) return call.reject("O Wi-Fi de casa precisa do Android 12 ou mais novo.")
        if (!Around.canSeeWifi(context)) return requestPermissionForAlias("location", call, "locationAnswered")
        learnHome(call)
    }

    @PermissionCallback private fun locationAnswered(call: PluginCall) {
        if (Around.canSeeWifi(context)) learnHome(call) else call.reject("Sem a permissão de localização precisa, o Android não diz em qual Wi-Fi o celular está.")
    }

    private fun learnHome(call: PluginCall) = activity.runOnUiThread {
        Around.start(context)
        Around.watchWifi(true)
        main.postDelayed({
            val name = Around.wifi
            if (name == null) {
                Around.start(context)
                call.reject("Não consegui ver o nome do Wi-Fi. Conecte no Wi-Fi de casa, ligue a localização do celular e tente de novo.")
            } else {
                link.state.homeWifi = name
                link.state.rules = link.state.rules.copy(onHome = true)
                applied(call)
            }
        }, 1_500)
    }

    private var trial: Ears? = null

    /**
     * "Testar o void": with the app in front, each phrase heard goes to the screen, and nowhere else, so the user sees how
     * the phone writes their "void" and may teach it. Ends by itself in a minute.
     */
    @PluginMethod fun startTrial(call: PluginCall) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) return requestPermissionForAlias("microphone", call, "trialAnswered")
        activity.runOnUiThread {
            endTrial()
            ListenService.hold(this)
            trial = Ears(context, Microphone(), object : Ears.Events {
                override fun heard(text: String) = notifyListeners("heard", JSObject().put("text", text).put("woke", Wake.command(text) != null).put("teachable", Wake.teachable(text)))
                override fun nothing() = notifyListeners("heard", JSObject().put("text", "").put("woke", false).put("teachable", false))
                override fun broken(message: String) = endTrial()
            }).also { it.start() }
            main.postDelayed(trialOver, 60_000)
            call.resolve()
        }
    }

    @PermissionCallback private fun trialAnswered(call: PluginCall) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) startTrial(call) else call.reject("O teste precisa do microfone.")
    }

    private val main = Handler(Looper.getMainLooper())
    private val trialOver = Runnable { endTrial() }

    private fun endTrial() {
        main.removeCallbacks(trialOver)
        if (trial == null) return
        trial?.stop(); trial = null
        ListenService.free(this)
        notifyListeners("trialOver", JSObject())
    }

    @PluginMethod fun stopTrial(call: PluginCall) = activity.runOnUiThread { endTrial(); call.resolve() }

    override fun handleOnStop() { endTrial(); super.handleOnStop() }

    @PluginMethod fun teach(call: PluginCall) {
        val text = call.getString("text") ?: return call.reject("text")
        val words = Wake.words(text).joinToString(" ")
        if (call.getBoolean("forget") == true) link.state.taught -= words
        else if (Wake.teachable(text)) link.state.taught = (link.state.taught + words).distinct().take(12)
        else return call.reject("\"$text\" é comum demais para chamar o VOID.")
        call.resolve(status())
    }

    @PluginMethod fun resetBattery(call: PluginCall) { link.state.save(null); applied(call) }

    /** The app's own page in the phone's settings: Bateria → Sem restrições. */
    @PluginMethod fun openAppSettings(call: PluginCall) {
        context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${context.packageName}"))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        call.resolve()
    }

    @PluginMethod fun status(call: PluginCall) = background(call) { status() }

    @PluginMethod fun pair(call: PluginCall) {
        val server = call.getString("server") ?: return call.reject("server")
        val code = call.getString("code") ?: return call.reject("code")
        val name = call.getString("name") ?: "Celular"
        // The screens checked the QR already; checked again here, where the token will be sent.
        if (!Regex("^https://[A-Za-z0-9.-]+\\.[A-Za-z]{2,}(?::\\d{1,5})?$").matches(server) || !Regex("^[A-Za-z0-9_-]{32}$").matches(code)) {
            return call.resolve(JSObject().put("ok", false).put("message", "Esse QR não é de pareamento do VOID."))
        }
        background(call) {
            val (ok, message) = link.pair(server, code, name)
            JSObject().put("ok", ok).put("message", message)
        }
    }

    @PluginMethod fun setPaused(call: PluginCall) {
        val paused = call.getBoolean("paused") ?: return call.reject("paused")
        background(call) { link.setPaused(paused); status() }
    }

    @PluginMethod fun forget(call: PluginCall) = background(call) { link.forget(); BubbleService.sync(context); activity.runOnUiThread { ListenService.sync(context) }; status() }

    /** On opening the app: the queue once, and the Firebase token if it was never sent or is a month old. */
    @PluginMethod fun checkNow(call: PluginCall) = background(call) {
        // Opening the app silences "cadê meu celular".
        context.stopService(Intent(context, RingService::class.java))
        activity.runOnUiThread { Around.start(context) }
        link.hello()
        link.sendFirebaseToken()
        Reminders(context).run { rearm(); sync(opened = true) }
        JSObject().put("ran", link.drain())
    }

    @PluginMethod fun openVoid(call: PluginCall) {
        val intent = Intent(context, VoidActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (call.getBoolean("voiceDiagnosis") == true) intent.action = VoidActivity.VOICE_DIAGNOSIS
        context.startActivity(intent)
        call.resolve()
    }

    /** The bubble's switch in the app's screen. */
    @PluginMethod fun setBubble(call: PluginCall) {
        val on = call.getBoolean("on") ?: return call.reject("on")
        link.state.bubble = on
        BubbleService.back(context)
        call.resolve(status())
    }

    /** The other switches of the app's screen. */
    @PluginMethod fun setOption(call: PluginCall) {
        val on = call.getBoolean("on") ?: return call.reject("on")
        when (call.getString("name")) {
            "captions" -> link.state.captions = on
            "direct" -> link.state.direct = on
            "remindersOpen" -> link.state.remindersOpen = on
            else -> return call.reject("name")
        }
        call.resolve(status())
    }

    @PluginMethod fun talk(call: PluginCall) {
        context.startActivity(Intent(context, ListenActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        call.resolve()
    }

    @PluginMethod fun openOverlaySettings(call: PluginCall) {
        val intent = Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:${context.packageName}"))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
        call.resolve()
    }

    @PluginMethod fun chooseAssistant(call: PluginCall) { AssistantService.choose(context); call.resolve() }

    @PluginMethod fun requestNotifications(call: PluginCall) {
        if (Build.VERSION.SDK_INT < 33 || getPermissionState("notifications") == PermissionState.GRANTED) {
            return call.resolve(JSObject().put("granted", NotificationManagerCompat.from(context).areNotificationsEnabled()))
        }
        requestPermissionForAlias("notifications", call, "notificationsAnswered")
    }

    @PermissionCallback private fun notificationsAnswered(call: PluginCall) {
        call.resolve(JSObject().put("granted", getPermissionState("notifications") == PermissionState.GRANTED))
    }
}
