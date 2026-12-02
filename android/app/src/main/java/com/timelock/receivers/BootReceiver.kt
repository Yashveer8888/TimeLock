package com.timelock.receivers

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.UserManager
import com.timelock.context.ContextTriggerManager
import com.timelock.data.PrefsStore
import com.timelock.data.TimeLockDbHelper
import com.timelock.services.BlockerForegroundService

/**
 * Restarts [BlockerForegroundService] and re-registers location geofences after device reboot
 * or app update whenever monitoring or Strict Mode is enabled.
 */
class BootReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context?, intent: Intent?) {
        if (context == null || intent == null) return
        val action = intent.action ?: return

        val validActions = setOf(
            Intent.ACTION_BOOT_COMPLETED,
            Intent.ACTION_LOCKED_BOOT_COMPLETED,
            "android.intent.action.QUICKBOOT_POWERON",
            "com.htc.intent.action.QUICKBOOT_POWERON",
            Intent.ACTION_MY_PACKAGE_REPLACED
        )
        if (!validActions.contains(action)) return

        // Credential-encrypted SharedPreferences/SQLite are only readable after user unlock
        val userManager = context.getSystemService(Context.USER_SERVICE) as? UserManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && userManager?.isUserUnlocked == false) {
            return
        }

        val prefsStore = PrefsStore(context)
        val shouldRun = prefsStore.getMonitoringEnabled() || prefsStore.isStrictModeLocked()
        if (!shouldRun) return

        runCatching {
            prefsStore.updateTimeCheckpoint()
            TimeLockDbHelper.getInstance(context).insertTimelineEvent(
                eventType = "BOOT_RESTART",
                packageName = context.packageName,
                title = "Protection Restored on Boot",
                detail = "Background blocker service & geofences restarted ($action)"
            )
        }

        runCatching {
            val serviceIntent = Intent(context, BlockerForegroundService::class.java).apply {
                this.action = "com.timelock.ACTION_BOOT_RESTART"
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(serviceIntent)
            } else {
                context.startService(serviceIntent)
            }
        }

        runCatching {
            ContextTriggerManager(context).syncGeofences()
        }
    }
}
