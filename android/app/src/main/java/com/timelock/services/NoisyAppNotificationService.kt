package com.timelock.services

import android.app.Notification
import android.content.pm.PackageManager
import android.os.Build
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import com.timelock.data.TimeLockDbHelper
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * Counts daily incoming notifications per app (excluding ongoing/foreground/group-summary system noise)
 * and persists counts in local SQLite via [TimeLockDbHelper] to pinpoint the top distraction culprits.
 */
class NoisyAppNotificationService : NotificationListenerService() {

    private lateinit var dbHelper: TimeLockDbHelper
    private val executor: ExecutorService = Executors.newSingleThreadExecutor()
    private val labelCache = ConcurrentHashMap<String, String>()
    private val recentKeyTimestamps = ConcurrentHashMap<String, Long>()

    override fun onCreate() {
        super.onCreate()
        dbHelper = TimeLockDbHelper.getInstance(this)
    }

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        if (sbn == null) return
        val pkg = sbn.packageName ?: return
        if (pkg == packageName || IGNORED_SYSTEM_PACKAGES.contains(pkg)) return

        val notification = sbn.notification ?: return
        if (sbn.isOngoing) return
        val flags = notification.flags
        if ((flags and Notification.FLAG_ONGOING_EVENT) != 0 ||
            (flags and Notification.FLAG_FOREGROUND_SERVICE) != 0 ||
            (flags and Notification.FLAG_GROUP_SUMMARY) != 0
        ) {
            return
        }

        if (notification.category == Notification.CATEGORY_SERVICE ||
            notification.category == Notification.CATEGORY_PROGRESS
        ) {
            return
        }

        val nowMs = System.currentTimeMillis()
        val lastSeen = recentKeyTimestamps[sbn.key] ?: 0L
        if (nowMs - lastSeen < DUPLICATE_WINDOW_MS && lastSeen > 0L) {
            return
        }
        recentKeyTimestamps[sbn.key] = nowMs
        if (recentKeyTimestamps.size > 400) {
            recentKeyTimestamps.entries.removeIf { nowMs - it.value > 60_000L }
        }

        val postedAt = if (sbn.postTime > 0L) sbn.postTime else nowMs
        executor.execute {
            runCatching {
                val appName = resolveAppLabel(pkg)
                dbHelper.incrementNotificationCount(
                    packageName = pkg,
                    appName = appName,
                    postedAtMs = postedAt
                )
            }
        }
    }

    override fun onDestroy() {
        executor.shutdownNow()
        super.onDestroy()
    }

    private fun resolveAppLabel(pkg: String): String {
        labelCache[pkg]?.let { return it }
        val label = runCatching {
            val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                packageManager.getApplicationInfo(pkg, PackageManager.ApplicationInfoFlags.of(0))
            } else {
                @Suppress("DEPRECATION")
                packageManager.getApplicationInfo(pkg, 0)
            }
            packageManager.getApplicationLabel(info).toString().ifEmpty { pkg }
        }.getOrDefault(pkg)
        labelCache[pkg] = label
        return label
    }

    companion object {
        private const val DUPLICATE_WINDOW_MS = 2000L

        private val IGNORED_SYSTEM_PACKAGES = setOf(
            "android",
            "com.android.systemui",
            "com.android.providers.downloads"
        )
    }
}
