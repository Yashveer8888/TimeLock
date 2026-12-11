package com.timelock.receivers

import android.app.admin.DeviceAdminReceiver
import android.content.Context
import android.content.Intent
import com.timelock.data.PrefsStore
import com.timelock.data.TimeLockDbHelper

/**
 * Device Administrator receiver blocking impulsive uninstallation of TimeLock while Strict Mode is active.
 */
class TimeLockDeviceAdmin : DeviceAdminReceiver() {

    override fun onEnabled(context: Context, intent: Intent) {
        super.onEnabled(context, intent)
        TimeLockDbHelper.getInstance(context).insertTimelineEvent(
            eventType = "STRICT_GUARD",
            packageName = context.packageName,
            title = "Uninstall Guard Enabled",
            detail = "Device Administrator anti-uninstall protection activated"
        )
    }

    override fun onDisableRequested(context: Context, intent: Intent): CharSequence {
        val prefsStore = PrefsStore(context)
        val nowMs = System.currentTimeMillis()
        if (prefsStore.isStrictModeLocked(nowMs) || prefsStore.isUninstallGuardActive(nowMs)) {
            TimeLockDbHelper.getInstance(context).insertTimelineEvent(
                eventType = "TAMPER_DETECTED",
                packageName = context.packageName,
                title = "Admin Deactivation Attempted",
                detail = "Blocked attempt to disable TimeLock Device Admin until Sunday before 4:00 AM",
                timestampMs = nowMs
            )
            return "TimeLock Uninstall Guard is locked! Changes or uninstalls are allowed ONLY on Sunday morning before 4:00 AM."
        }
        return "Disabling Device Admin will allow TimeLock to be uninstalled."
    }

    override fun onDisabled(context: Context, intent: Intent) {
        super.onDisabled(context, intent)
        TimeLockDbHelper.getInstance(context).insertTimelineEvent(
            eventType = "STRICT_GUARD",
            packageName = context.packageName,
            title = "Uninstall Guard Disabled",
            detail = "Device Administrator was deactivated"
        )
    }
}
