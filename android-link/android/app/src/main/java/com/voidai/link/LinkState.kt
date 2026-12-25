package com.voidai.link

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * What the app keeps: the VOID's address, the device token sealed with an AES key that lives in the Android Keystore
 * (it never leaves the secure hardware and is not backed up), the pause, when the Firebase token was last sent, and
 * a short history of actions. The token is never given to the JavaScript screens and never logged.
 */
class LinkState(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("voidlink", Context.MODE_PRIVATE)

    data class Item(val at: Long, val name: String, val ok: Boolean, val detail: String)

    val server: String? get() = prefs.getString("server", null)
    val deviceName: String? get() = prefs.getString("device_name", null)
    val paired: Boolean get() = server != null && prefs.contains("token")
    var paused: Boolean
        get() = prefs.getBoolean("paused", false)
        set(value) { prefs.edit().putBoolean("paused", value).apply() }
    var fcmSentAt: Long
        get() = prefs.getLong("fcm_sent_at", 0)
        set(value) { prefs.edit().putLong("fcm_sent_at", value).apply() }

    /** The floating bubble: on until the user turns it off in the app's screen; hidden = dropped on the trash, until the app is opened. */
    var bubble: Boolean
        get() = prefs.getBoolean("bubble", true)
        set(value) { prefs.edit().putBoolean("bubble", value).apply() }
    var bubbleHidden: Boolean
        get() = prefs.getBoolean("bubble_hidden", false)
        set(value) { prefs.edit().putBoolean("bubble_hidden", value).apply() }
    var bubbleRight: Boolean
        get() = prefs.getBoolean("bubble_right", true)
        set(value) { prefs.edit().putBoolean("bubble_right", value).apply() }
    var bubbleHeight: Float
        get() = prefs.getFloat("bubble_height", 0.4f)
        set(value) { prefs.edit().putFloat("bubble_height", value).apply() }
    /** The short caption beside the core while talking. */
    var captions: Boolean
        get() = prefs.getBoolean("captions", true)
        set(value) { prefs.edit().putBoolean("captions", value).apply() }
    /** The app's icon opens the whole VOID, and going back from it shows the Void Link. */
    var direct: Boolean
        get() = prefs.getBoolean("direct", false)
        set(value) { prefs.edit().putBoolean("direct", value).apply() }
    /** The conversation last open in the VOID's screen. */
    var webSession: String?
        get() = prefs.getString("web_session", null)
        set(value) { prefs.edit().putString("web_session", value).apply() }

    fun token(): String? = prefs.getString("token", null)?.let(::open)

    fun save(server: String, deviceName: String, token: String) {
        prefs.edit().putString("server", server).putString("device_name", deviceName).putString("token", seal(token))
            .putBoolean("paused", false).putLong("fcm_sent_at", 0).apply()
    }

    fun forget() {
        prefs.edit().clear().apply()
        try { KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.deleteEntry(ALIAS) } catch (_: Exception) {}
    }

    fun history(): List<Item> {
        val array = try { JSONArray(prefs.getString("history", "[]")) } catch (_: Exception) { JSONArray() }
        return (0 until array.length()).mapNotNull { index ->
            array.optJSONObject(index)?.let { Item(it.optLong("at"), it.optString("name"), it.optBoolean("ok"), it.optString("detail")) }
        }
    }

    fun remember(name: String, ok: Boolean, detail: String) {
        val items = (listOf(Item(System.currentTimeMillis(), name, ok, detail.take(120))) + history()).take(10)
        val array = JSONArray()
        items.forEach { array.put(JSONObject().put("at", it.at).put("name", it.name).put("ok", it.ok).put("detail", it.detail)) }
        prefs.edit().putString("history", array.toString()).apply()
    }

    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getEntry(ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256).build())
        return generator.generateKey()
    }

    private fun seal(plain: String): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key()) }
        val sealed = cipher.iv + cipher.doFinal(plain.toByteArray(Charsets.UTF_8))
        return Base64.encodeToString(sealed, Base64.NO_WRAP)
    }

    /** Null when the key is gone (app data restored elsewhere, Keystore reset): the phone must be paired again. */
    private fun open(sealed: String): String? = try {
        val bytes = Base64.decode(sealed, Base64.NO_WRAP)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes, 0, 12)) }
        String(cipher.doFinal(bytes, 12, bytes.size - 12), Charsets.UTF_8)
    } catch (_: Exception) { null }

    private companion object { const val ALIAS = "voidlink-device-token" }
}
