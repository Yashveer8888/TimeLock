package com.timelock.context

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.google.android.gms.location.Geofence
import com.google.android.gms.location.GeofencingEvent
import com.timelock.data.PrefsStore
import com.timelock.data.TimeLockDbHelper
import org.json.JSONArray

/**
 * Receives location geofence ENTER/EXIT transitions from Google Play Services [GeofencingClient]
 * and automatically activates or clears the associated focus profile in [PrefsStore].
 */
class GeofenceBroadcastReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context?, intent: Intent?) {
        if (context == null || intent == null) return
        val event = GeofencingEvent.fromIntent(intent) ?: return
        if (event.hasError()) return

        val transition = event.geofenceTransition
        val triggering = event.triggeringGeofences ?: return
        if (triggering.isEmpty()) return

        val prefsStore = PrefsStore(context)
        val dbHelper = TimeLockDbHelper.getInstance(context)
        val geofencesArr = runCatching { JSONArray(prefsStore.getGeofencesJson()) }.getOrNull() ?: return

        val firstGeofenceId = triggering.first().requestId
        var matchedProfileId = ""
        var matchedLabel = "Focus Zone"

        for (i in 0 until geofencesArr.length()) {
            val o = geofencesArr.optJSONObject(i) ?: continue
            if (o.optString("id", "") == firstGeofenceId) {
                matchedProfileId = o.optString("scheduleProfileId", "")
                matchedLabel = o.optString("label", "Focus Zone")
                break
            }
        }
        if (matchedProfileId.isEmpty()) return

        when (transition) {
            Geofence.GEOFENCE_TRANSITION_ENTER -> {
                val reason = "Location: $matchedLabel"
                prefsStore.setActiveContextTrigger(matchedProfileId, reason)
                dbHelper.insertTimelineEvent(
                    eventType = "CONTEXT_TRIGGER",
                    packageName = context.packageName,
                    title = "Geofence Auto-Block Entered",
                    detail = "Entered \"$matchedLabel\" → focus profile active"
                )
                context.sendBroadcast(
                    Intent(PrefsStore.ACTION_RULES_UPDATED).setPackage(context.packageName)
                )
            }
            Geofence.GEOFENCE_TRANSITION_EXIT -> {
                val activeReason = prefsStore.getActiveContextReason()
                if (activeReason == "Location: $matchedLabel") {
                    prefsStore.setActiveContextTrigger("", "")
                    dbHelper.insertTimelineEvent(
                        eventType = "CONTEXT_TRIGGER",
                        packageName = context.packageName,
                        title = "Geofence Exited",
                        detail = "Left \"$matchedLabel\" → auto-block cleared"
                    )
                    context.sendBroadcast(
                        Intent(PrefsStore.ACTION_RULES_UPDATED).setPackage(context.packageName)
                    )
                }
            }
        }
    }
}
