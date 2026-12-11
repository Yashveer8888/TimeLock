package com.timelock.receivers

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.SystemClock
import com.timelock.data.PrefsStore
import com.timelock.data.TimeLockDbHelper

/**
 * Listens for system clock, date, and timezone edits (`TIME_SET`, `DATE_CHANGED`, `TIMEZONE_CHANGED`)
 * to prevent bypassing daily limits or Strict Mode lock timers by moving the device clock.
 */
class TimeChangeReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context?, intent: Intent?) {
        if (context == null || intent == null) return
        val action = intent.action ?: return

        if (action != Intent.ACTION_TIME_CHANGED &&
            action != Intent.ACTION_DATE_CHANGED &&
            action != Intent.ACTION_TIMEZONE_CHANGED
        ) {
            return
        }

        val prefsStore = PrefsStore(context)
        val nowMs = System.currentTimeMillis()
        val protectedState = prefsStore.isStrictModeLocked(nowMs) ||
            prefsStore.isUninstallGuardActive(nowMs) ||
            prefsStore.hasAnyConfiguredRules()
        if (!protectedState) {
            prefsStore.updateTimeCheckpoint(nowMs, SystemClock.elapsedRealtime())
            return
        }
        val tampered = prefsStore.checkAndRecordTimeTampering(
            wallClockMs = nowMs,
            elapsedRealtimeMs = SystemClock.elapsedRealtime()
        )

        if (tampered) {
            TimeLockDbHelper.getInstance(context).insertTimelineEvent(
                eventType = "TAMPER_DETECTED",
                packageName = context.packageName,
                title = "System Clock Change Blocked",
                detail = "Detected time/date tampering ($action); tamper guard locked limited apps for 24h",
                timestampMs = nowMs
            )
            context.sendBroadcast(
                Intent(PrefsStore.ACTION_RULES_UPDATED).setPackage(context.packageName)
            )
        }
    }
}
