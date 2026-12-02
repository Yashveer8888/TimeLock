package com.timelock.context

import android.Manifest
import android.annotation.SuppressLint
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.wifi.WifiInfo
import android.net.wifi.WifiManager
import android.os.Build
import androidx.core.content.ContextCompat
import com.google.android.gms.location.Geofence
import com.google.android.gms.location.GeofencingClient
import com.google.android.gms.location.GeofencingRequest
import com.google.android.gms.location.LocationServices
import com.timelock.data.PrefsStore
import com.timelock.data.TimeLockDbHelper
import org.json.JSONArray
import java.util.Locale

/**
 * Context-aware auto-block engine managing:
 * 1. Location-based Geofencing via Google Play Services [GeofencingClient]
 * 2. Wi-Fi SSID triggers via [ConnectivityManager.NetworkCallback]
 */
class ContextTriggerManager(context: Context) {

    private val appContext: Context = context.applicationContext
    private val prefsStore = PrefsStore(appContext)
    private val dbHelper = TimeLockDbHelper.getInstance(appContext)
    private val geofencingClient: GeofencingClient = LocationServices.getGeofencingClient(appContext)
    private val connectivityManager =
        appContext.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager

    @Volatile
    private var networkCallbackRegistered = false

    @Volatile
    private var latestWifiSsid: String? = null

    private val wifiNetworkCallback: ConnectivityManager.NetworkCallback =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            object : ConnectivityManager.NetworkCallback(FLAG_INCLUDE_LOCATION_INFO) {
                override fun onAvailable(network: Network) {
                    evaluateActiveWifiFromCapabilities(connectivityManager.getNetworkCapabilities(network))
                }

                override fun onCapabilitiesChanged(
                    network: Network,
                    networkCapabilities: NetworkCapabilities
                ) {
                    evaluateActiveWifiFromCapabilities(networkCapabilities)
                }

                override fun onLost(network: Network) {
                    latestWifiSsid = null
                    clearWifiTriggerIfActive()
                }
            }
        } else {
            object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    evaluateCurrentWifiSsid()
                }

                override fun onCapabilitiesChanged(
                    network: Network,
                    networkCapabilities: NetworkCapabilities
                ) {
                    evaluateActiveWifiFromCapabilities(networkCapabilities)
                }

                override fun onLost(network: Network) {
                    latestWifiSsid = null
                    clearWifiTriggerIfActive()
                }
            }
        }

    fun start() {
        registerWifiCallback()
        refreshRules()
    }

    fun stop() {
        unregisterWifiCallback()
    }

    fun refreshRules() {
        syncGeofences()
        evaluateCurrentWifiSsid()
    }

    @SuppressLint("MissingPermission")
    fun syncGeofences() {
        val triggers = parseGeofences(prefsStore.getGeofencesJson()).filter { it.enabled }
        val pendingIntent = buildGeofencePendingIntent()

        geofencingClient.removeGeofences(pendingIntent).addOnCompleteListener {
            if (triggers.isEmpty()) return@addOnCompleteListener
            if (!hasLocationPermissionsForGeofence()) return@addOnCompleteListener

            val geofences = triggers.map { item ->
                Geofence.Builder()
                    .setRequestId(item.id)
                    .setCircularRegion(
                        item.latitude,
                        item.longitude,
                        item.radiusMeters.coerceIn(75f, 5000f)
                    )
                    .setExpirationDuration(Geofence.NEVER_EXPIRE)
                    .setTransitionTypes(
                        Geofence.GEOFENCE_TRANSITION_ENTER or Geofence.GEOFENCE_TRANSITION_EXIT
                    )
                    .setLoiteringDelay(0)
                    .build()
            }

            val request = GeofencingRequest.Builder()
                .setInitialTrigger(GeofencingRequest.INITIAL_TRIGGER_ENTER)
                .addGeofences(geofences)
                .build()

            runCatching {
                geofencingClient.addGeofences(request, pendingIntent)
            }
        }
    }

    fun getCurrentWifiSsid(): String? {
        val activeNetwork = connectivityManager.activeNetwork
        val caps = activeNetwork?.let { connectivityManager.getNetworkCapabilities(it) }
        val fromCaps = extractSsidFromCapabilities(caps)
        if (!fromCaps.isNullOrEmpty()) {
            latestWifiSsid = fromCaps
            return fromCaps
        }

        val wifiManager = appContext.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
        @Suppress("DEPRECATION")
        val legacySsid = sanitizeSsid(wifiManager?.connectionInfo?.ssid)
        if (!legacySsid.isNullOrEmpty()) {
            latestWifiSsid = legacySsid
            return legacySsid
        }
        return latestWifiSsid
    }

    fun evaluateCurrentWifiSsid() {
        val activeNetwork = connectivityManager.activeNetwork
        val caps = activeNetwork?.let { connectivityManager.getNetworkCapabilities(it) }
        if (caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) {
            val ssid = extractSsidFromCapabilities(caps) ?: getCurrentWifiSsid()
            applyWifiSsidMatch(ssid)
        } else {
            latestWifiSsid = null
            clearWifiTriggerIfActive()
        }
    }

    private fun evaluateActiveWifiFromCapabilities(caps: NetworkCapabilities?) {
        val ssid = extractSsidFromCapabilities(caps) ?: getCurrentWifiSsid()
        applyWifiSsidMatch(ssid)
    }

    private fun extractSsidFromCapabilities(caps: NetworkCapabilities?): String? {
        if (caps == null || !caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) {
            return null
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val wifiInfo = caps.transportInfo as? WifiInfo
            val cleaned = sanitizeSsid(wifiInfo?.ssid)
            if (!cleaned.isNullOrEmpty()) return cleaned
        }
        return null
    }

    private fun applyWifiSsidMatch(rawSsid: String?) {
        val ssid = sanitizeSsid(rawSsid)
        latestWifiSsid = ssid
        if (ssid.isNullOrEmpty()) {
            clearWifiTriggerIfActive()
            return
        }

        val triggers = parseWifiTriggers(prefsStore.getWifiTriggersJson())
        val matched = triggers.firstOrNull {
            it.enabled && it.ssid.equals(ssid, ignoreCase = true)
        }

        if (matched != null) {
            val reason = "Wi-Fi: ${matched.label.ifBlank { ssid }}"
            val prevId = prefsStore.getActiveContextProfileId()
            val prevReason = prefsStore.getActiveContextReason()
            if (prevId != matched.scheduleProfileId || prevReason != reason) {
                prefsStore.setActiveContextTrigger(matched.scheduleProfileId, reason)
                dbHelper.insertTimelineEvent(
                    eventType = "CONTEXT_TRIGGER",
                    packageName = appContext.packageName,
                    title = "Wi-Fi Auto-Block Activated",
                    detail = "Connected to \"$ssid\" → activated profile"
                )
                broadcastRulesUpdated()
            }
        } else {
            clearWifiTriggerIfActive()
        }
    }

    private fun clearWifiTriggerIfActive() {
        val currentReason = prefsStore.getActiveContextReason()
        if (currentReason.startsWith("Wi-Fi:", ignoreCase = true)) {
            prefsStore.setActiveContextTrigger("", "")
            broadcastRulesUpdated()
        }
    }

    private fun registerWifiCallback() {
        if (networkCallbackRegistered) return
        val request = NetworkRequest.Builder()
            .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
            .build()
        runCatching {
            connectivityManager.registerNetworkCallback(request, wifiNetworkCallback)
            networkCallbackRegistered = true
        }
    }

    private fun unregisterWifiCallback() {
        if (!networkCallbackRegistered) return
        runCatching {
            connectivityManager.unregisterNetworkCallback(wifiNetworkCallback)
        }
        networkCallbackRegistered = false
    }

    private fun buildGeofencePendingIntent(): PendingIntent {
        val intent = Intent(appContext, GeofenceBroadcastReceiver::class.java).apply {
            action = ACTION_GEOFENCE_EVENT
        }
        val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
        } else {
            PendingIntent.FLAG_UPDATE_CURRENT
        }
        return PendingIntent.getBroadcast(appContext, 7701, intent, flags)
    }

    private fun hasLocationPermissionsForGeofence(): Boolean {
        val fine = ContextCompat.checkSelfPermission(
            appContext,
            Manifest.permission.ACCESS_FINE_LOCATION
        ) == PackageManager.PERMISSION_GRANTED
        if (!fine) return false
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContextCompat.checkSelfPermission(
                appContext,
                Manifest.permission.ACCESS_BACKGROUND_LOCATION
            ) == PackageManager.PERMISSION_GRANTED
        } else {
            true
        }
    }

    private fun sanitizeSsid(raw: String?): String? {
        if (raw.isNullOrBlank()) return null
        val trimmed = raw.trim().removeSurrounding("\"")
        if (trimmed.isEmpty() ||
            trimmed.equals("<unknown ssid>", ignoreCase = true) ||
            trimmed.lowercase(Locale.US) == "0x"
        ) {
            return null
        }
        return trimmed
    }

    private fun broadcastRulesUpdated() {
        appContext.sendBroadcast(
            Intent(PrefsStore.ACTION_RULES_UPDATED).setPackage(appContext.packageName)
        )
    }

    private fun parseGeofences(json: String): List<GeofenceRule> {
        val arr = runCatching { JSONArray(json) }.getOrNull() ?: return emptyList()
        return buildList(arr.length()) {
            for (i in 0 until arr.length()) {
                val o = arr.optJSONObject(i) ?: continue
                val id = o.optString("id", "")
                val profileId = o.optString("scheduleProfileId", "")
                if (id.isEmpty() || profileId.isEmpty()) continue
                add(
                    GeofenceRule(
                        id = id,
                        label = o.optString("label", "Focus Zone"),
                        latitude = o.optDouble("latitude", 0.0),
                        longitude = o.optDouble("longitude", 0.0),
                        radiusMeters = o.optDouble("radiusMeters", 150.0).toFloat(),
                        scheduleProfileId = profileId,
                        enabled = o.optBoolean("enabled", true)
                    )
                )
            }
        }
    }

    private fun parseWifiTriggers(json: String): List<WifiRule> {
        val arr = runCatching { JSONArray(json) }.getOrNull() ?: return emptyList()
        return buildList(arr.length()) {
            for (i in 0 until arr.length()) {
                val o = arr.optJSONObject(i) ?: continue
                val ssid = o.optString("ssid", "").trim()
                val profileId = o.optString("scheduleProfileId", "")
                if (ssid.isEmpty() || profileId.isEmpty()) continue
                add(
                    WifiRule(
                        id = o.optString("id", ""),
                        label = o.optString("label", ssid),
                        ssid = ssid,
                        scheduleProfileId = profileId,
                        enabled = o.optBoolean("enabled", true)
                    )
                )
            }
        }
    }

    data class GeofenceRule(
        val id: String,
        val label: String,
        val latitude: Double,
        val longitude: Double,
        val radiusMeters: Float,
        val scheduleProfileId: String,
        val enabled: Boolean
    )

    data class WifiRule(
        val id: String,
        val label: String,
        val ssid: String,
        val scheduleProfileId: String,
        val enabled: Boolean
    )

    companion object {
        const val ACTION_GEOFENCE_EVENT = "com.timelock.ACTION_GEOFENCE_EVENT"
    }
}
