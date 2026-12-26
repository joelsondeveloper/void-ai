package com.voidai.link

import android.Manifest
import android.annotation.SuppressLint
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.wifi.WifiInfo
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import org.json.JSONObject
import java.util.Calendar

/**
 * What surrounds the phone, for the continuous listening's protections and automatic mode: the charger, the screen and
 * the home Wi-Fi. It lives with the process, which Android keeps while the VOID is the default assistant; without that,
 * only while the listening is on. It polls nothing: Android tells it. Main thread.
 */
@SuppressLint("StaticFieldLeak") // The application's context.
object Around {
    private lateinit var context: Context
    private var ready = false
    private var watching: ConnectivityManager.NetworkCallback? = null
    private var network: Network? = null
    /** The Wi-Fi's name, only while the home Wi-Fi is in use, and only with the location permission. Never leaves the phone. */
    var wifi: String? = null; private set

    fun start(any: Context) {
        if (!ready) {
            ready = true
            context = any.applicationContext
            Wake.taught = LinkState(context).taught.map(Wake::words)
            context.registerReceiver(object : BroadcastReceiver() {
                override fun onReceive(context: Context, intent: Intent) = changed()
            }, IntentFilter().apply {
                addAction(Intent.ACTION_POWER_CONNECTED); addAction(Intent.ACTION_POWER_DISCONNECTED)
                addAction(Intent.ACTION_SCREEN_ON); addAction(Intent.ACTION_SCREEN_OFF)
            })
        }
        watchWifi(LinkState(context).rules.onHome)
        changed()
    }

    private fun changed() { measure(); ListenService.sync(context) }

    val screenOn: Boolean get() = context.getSystemService(PowerManager::class.java).isInteractive
    val charging: Boolean get() = (sticky()?.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) ?: 0) != 0
    val battery: Int
        get() = sticky()?.let { it.getIntExtra(BatteryManager.EXTRA_LEVEL, 100) * 100 / it.getIntExtra(BatteryManager.EXTRA_SCALE, 100).coerceAtLeast(1) } ?: 100
    /** What the full battery holds now, in mAh, by the phone's own count; null when it does not say. */
    fun capacity(any: Context): Double? = any.getSystemService(BatteryManager::class.java).run {
        val charge = getLongProperty(BatteryManager.BATTERY_PROPERTY_CHARGE_COUNTER)
        val level = getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
        if (charge > 0 && level in 1..100) charge / 1000.0 / level * 100 else null
    }
    val hour: Int get() = Calendar.getInstance().get(Calendar.HOUR_OF_DAY)
    val home: Boolean get() = wifi != null && wifi == LinkState(context).homeWifi

    private fun sticky(): Intent? = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))

    fun canSeeWifi(any: Context) = Build.VERSION.SDK_INT >= 31 &&
        any.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED

    /** `on`: also to learn the home's name, before the choice is saved. */
    fun watchWifi(on: Boolean) {
        val manager = context.getSystemService(ConnectivityManager::class.java)
        val want = on && canSeeWifi(context)
        if (want == (watching != null)) return
        watching?.let { try { manager.unregisterNetworkCallback(it) } catch (_: Exception) {} }
        watching = null; wifi = null; network = null
        if (!want || Build.VERSION.SDK_INT < 31) return
        val callback = object : ConnectivityManager.NetworkCallback(FLAG_INCLUDE_LOCATION_INFO) {
            override fun onCapabilitiesChanged(which: Network, now: NetworkCapabilities) {
                // The signal's strength changes all the time; the name is read once per connection.
                if (which == network && wifi != null) return
                val name = (now.transportInfo as? WifiInfo)?.ssid?.takeIf { it.startsWith("\"") }?.trim('"')
                network = which
                if (name != wifi) { wifi = name; changed() }
            }
            override fun onLost(which: Network) { if (which == network) { network = null; wifi = null; changed() } }
        }
        try {
            manager.registerNetworkCallback(NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI).build(),
                callback, Handler(Looper.getMainLooper()))
            watching = callback
        } catch (_: Exception) {}
    }

    /** The battery of each way of being (BatteryMeter), noted whenever something changes. */
    fun measure() {
        val state = LinkState(context)
        val meter = state.meter()
        val charge = context.getSystemService(BatteryManager::class.java).getLongProperty(BatteryManager.BATTERY_PROPERTY_CHARGE_COUNTER)
        val key = if (charging || charge <= 0) null else listOf(
            if (ListenService.running) "ouvindo" else "sem ouvir",
            if (BubbleService.wanted(context)) "com bolinha" else "sem bolinha",
            if (screenOn) "tela ligada" else "tela apagada").joinToString(" · ")
        if (meter.mark(key, System.currentTimeMillis(), charge)) state.save(meter)
    }
}

fun BatteryMeter.toJson(): String {
    val (key, since, charge) = open
    val sums = JSONObject()
    totals.forEach { (name, total) -> sums.put(name, JSONObject().put("ms", total.ms).put("uah", total.microAmpHours)) }
    return JSONObject().put("key", key ?: JSONObject.NULL).put("since", since).put("charge", charge).put("totals", sums).toString()
}

fun batteryMeter(json: String?): BatteryMeter = try {
    val saved = JSONObject(json!!)
    val sums = saved.getJSONObject("totals")
    BatteryMeter(if (saved.isNull("key")) null else saved.getString("key"), saved.getLong("since"), saved.getLong("charge"),
        sums.keys().asSequence().associateWith { name -> sums.getJSONObject(name).let { BatteryMeter.Total(it.getLong("ms"), it.getLong("uah")) } }.toMutableMap())
} catch (_: Exception) { BatteryMeter() }
