package com.voidai.link

import android.Manifest
import android.content.Intent
import android.net.Uri
import android.os.Build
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
@CapacitorPlugin(name = "VoidLink", permissions = [Permission(strings = [Manifest.permission.POST_NOTIFICATIONS], alias = "notifications")])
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
            .put("assistant", AssistantService.chosen(context))
            .put("notifications", NotificationManagerCompat.from(context).areNotificationsEnabled()).put("history", history)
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

    @PluginMethod fun forget(call: PluginCall) = background(call) { link.forget(); BubbleService.sync(context); status() }

    /** On opening the app: the queue once, and the Firebase token if it was never sent or is a month old. */
    @PluginMethod fun checkNow(call: PluginCall) = background(call) {
        // Opening the app silences "cadê meu celular".
        context.stopService(Intent(context, RingService::class.java))
        link.hello()
        link.sendFirebaseToken()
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
