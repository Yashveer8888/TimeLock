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
        if (prefsStore.isStrictModeLocked()) {
            TimeLockDbHelper.getInstance(context).insertTimelineEvent(
                eventType = "TAMPER_DETECTED",
                packageName = context.packageName,
                title = "Admin Deactivation Attempted",
                detail = "Blocked attempt to disable TimeLock Device Admin during Strict Mode"
            )
            return "TimeLock Strict Mode is locked! Complete the emergency unlock challenge or wait for the lock timer before deactivating."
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
