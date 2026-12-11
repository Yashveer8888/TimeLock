package com.timelock.bridge

import android.Manifest
import android.app.Activity
import android.app.ActivityManager
import android.app.AppOpsManager
import android.app.admin.DevicePolicyManager
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.content.pm.ResolveInfo
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.Drawable
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.os.Process
import android.provider.Settings
import android.text.TextUtils
import android.util.Base64
import android.util.LruCache
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.ActivityEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableMap
import com.facebook.react.module.annotations.ReactModule
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.timelock.context.ContextTriggerManager
import com.timelock.context.OemBatteryHelper
import com.timelock.data.PrefsStore
import com.timelock.data.TimeLockDbHelper
import com.timelock.receivers.TimeLockDeviceAdmin
import java.io.ByteArrayOutputStream
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import kotlin.math.max
import kotlin.math.min

/**
 * React Native bridge exposing:
 * 1. Installed launchable app inventory + cached Base64 icons
 * 2. Exact foreground usage duration and sessions via UsageStatsManager.queryEvents
 * 3. Daily unlock count tracking (KEYGUARD_HIDDEN + receiver logs)
 * 4. Atomic rule sync to SharedPreferences with native Strict Mode tampering protection
 * 5. Permission inspection and direct Android Settings launchers
 */
@ReactModule(name = UsageAndStatsModule.NAME)
class UsageAndStatsModule(
    private val reactContext: ReactApplicationContext
) : ReactContextBaseJavaModule(reactContext), ActivityEventListener {

    private val prefsStore = PrefsStore(reactContext)
    private val dbHelper = TimeLockDbHelper.getInstance(reactContext)
    private val contextTriggerManager = ContextTriggerManager(reactContext)
    private val workerExecutor: ExecutorService = Executors.newFixedThreadPool(4)
    private val iconCache = LruCache<String, String>(ICON_CACHE_MAX_ENTRIES)
    private val labelCache = LruCache<String, String>(500)
    private val launchableCache = LruCache<String, Boolean>(500)

    @Volatile
    private var pendingDeviceAdminPromise: Promise? = null

    init {
        reactContext.addActivityEventListener(this)
    }

    override fun getName(): String = NAME

    override fun getConstants(): MutableMap<String, Any> {
        return hashMapOf(
            "manufacturer" to Build.MANUFACTURER,
            "model" to Build.MODEL,
            "sdkInt" to Build.VERSION.SDK_INT,
            "packageName" to reactContext.packageName,
            "rulesUpdatedAction" to PrefsStore.ACTION_RULES_UPDATED
        )
    }

    override fun invalidate() {
        super.invalidate()
        reactContext.removeActivityEventListener(this)
        workerExecutor.shutdownNow()
    }

    override fun onActivityResult(
        activity: Activity,
        requestCode: Int,
        resultCode: Int,
        data: Intent?
    ) {
        if (requestCode == REQUEST_CODE_DEVICE_ADMIN) {
            val active = isDeviceAdminActive()
            pendingDeviceAdminPromise?.resolve(active)
            pendingDeviceAdminPromise = null
            emitEvent("onPermissionsUpdated", Arguments.createMap().apply {
                putBoolean("deviceAdmin", active)
            })
        }
    }

    override fun onNewIntent(intent: Intent) {
        // Not required
    }

    @ReactMethod
    fun addListener(@Suppress("UNUSED_PARAMETER") eventName: String) {
        // Required by React Native NativeEventEmitter
    }

    @ReactMethod
    fun removeListeners(@Suppress("UNUSED_PARAMETER") count: Int) {
        // Required by React Native NativeEventEmitter
    }

    /**
     * Fetches launchable apps installed on the device with optional Base64 PNG icons.
     */
    @ReactMethod
    fun getInstalledApps(includeSystemApps: Boolean, includeIcons: Boolean, promise: Promise) {
        workerExecutor.execute {
            try {
                val pm = reactContext.packageManager
                val launcherIntent = Intent(Intent.ACTION_MAIN).apply {
                    addCategory(Intent.CATEGORY_LAUNCHER)
                }

                val resolveInfos: List<ResolveInfo> =
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                        pm.queryIntentActivities(
                            launcherIntent,
                            PackageManager.ResolveInfoFlags.of(PackageManager.MATCH_ALL.toLong())
                        )
                    } else {
                        @Suppress("DEPRECATION")
                        pm.queryIntentActivities(launcherIntent, PackageManager.MATCH_ALL)
                    }

                val seenPackages = HashSet<String>()
                val appList = ArrayList<AppEntry>()

                for (info in resolveInfos) {
                    val activityInfo = info.activityInfo ?: continue
                    val pkg = activityInfo.packageName ?: continue
                    if (pkg == reactContext.packageName || !seenPackages.add(pkg)) {
                        continue
                    }

                    val appInfo = activityInfo.applicationInfo ?: continue
                    val isPureSystemApp =
                        (appInfo.flags and ApplicationInfo.FLAG_SYSTEM) != 0 &&
                            (appInfo.flags and ApplicationInfo.FLAG_UPDATED_SYSTEM_APP) == 0

                    if (!includeSystemApps && isPureSystemApp && !ESSENTIAL_SYSTEM_LAUNCHABLES.contains(pkg)) {
                        continue
                    }

                    val label = runCatching {
                        info.loadLabel(pm)?.toString()?.trim()
                    }.getOrNull().orEmpty().ifEmpty { pkg }

                    val category = resolveAppCategory(pkg, appInfo)
                    val iconUri = if (includeIcons) getOrEncodeIcon(pm, pkg, appInfo) else ""

                    appList.add(
                        AppEntry(
                            packageName = pkg,
                            appName = label,
                            isSystemApp = isPureSystemApp,
                            category = category,
                            iconBase64 = iconUri
                        )
                    )
                }

                appList.sortBy { it.appName.lowercase(Locale.US) }

                val resultArray = Arguments.createArray()
                for (entry in appList) {
                    resultArray.pushMap(
                        Arguments.createMap().apply {
                            putString("packageName", entry.packageName)
                            putString("appName", entry.appName)
                            putBoolean("isSystemApp", entry.isSystemApp)
                            putString("category", entry.category)
                            putString("iconBase64", entry.iconBase64)
                        }
                    )
                }

                promise.resolve(resultArray)
            } catch (t: Throwable) {
                promise.reject("INSTALLED_APPS_ERROR", t.message ?: "Failed to load installed apps", t)
            }
        }
    }

    /**
     * Computes exact foreground usage durations, session counts, unlock events, and chronological
     * app sessions between [startTimeMs] and [endTimeMs] using UsageStatsManager.queryEvents.
     */
    @ReactMethod
    fun getDailyUsageStats(startTimeMs: Double, endTimeMs: Double, promise: Promise) {
        workerExecutor.execute {
            try {
                if (!hasUsageStatsPermission()) {
                    promise.reject("PERMISSION_DENIED", "PACKAGE_USAGE_STATS permission not granted")
                    return@execute
                }

                val startMs = startTimeMs.toLong()
                val nowMs = System.currentTimeMillis()
                val endMs = min(endTimeMs.toLong(), nowMs)
                if (endMs <= startMs) {
                    promise.resolve(emptyUsagePayload(startMs, endMs))
                    return@execute
                }

                val computed = computeUsageData(startMs, endMs, nowMs)
                promise.resolve(usageDataToWritableMap(computed))
            } catch (t: Throwable) {
                promise.reject("USAGE_STATS_ERROR", t.message ?: "Failed to compute usage stats", t)
            }
        }
    }

    /**
     * Computes midnight-aligned daily usage totals and unlock counts for the trailing [days] days.
     */
    @ReactMethod
    fun getWeeklyUsageStats(days: Int, promise: Promise) {
        workerExecutor.execute {
            try {
                if (!hasUsageStatsPermission()) {
                    promise.reject("PERMISSION_DENIED", "PACKAGE_USAGE_STATS permission not granted")
                    return@execute
                }

                val safeDays = days.coerceIn(1, 14)
                val nowMs = System.currentTimeMillis()
                val startCal = Calendar.getInstance().apply {
                    timeInMillis = nowMs
                    set(Calendar.HOUR_OF_DAY, 0)
                    set(Calendar.MINUTE, 0)
                    set(Calendar.SECOND, 0)
                    set(Calendar.MILLISECOND, 0)
                    add(Calendar.DAY_OF_YEAR, -(safeDays - 1))
                }
                promise.resolve(computeDayRangeFast(startCal.timeInMillis, safeDays, nowMs))
            } catch (t: Throwable) {
                promise.reject("WEEKLY_STATS_ERROR", t.message ?: "Failed to compute weekly usage", t)
            }
        }
    }

    /**
     * Returns today's device unlock count by reconciling UsageEvents KEYGUARD_HIDDEN
     * with live broadcast unlock tracking stored in PrefsStore.
     */
    @ReactMethod
    fun getUnlockCountToday(promise: Promise) {
        workerExecutor.execute {
            try {
                val nowMs = System.currentTimeMillis()
                val startOfDayMs = startOfDayEpochMs(nowMs)
                val prefsStats = prefsStore.getTodayUnlockStats(nowMs)

                var queryEventsCount = 0
                var lastEventUnlockMs = 0L

                if (hasUsageStatsPermission()) {
                    val usageStatsManager =
                        reactContext.getSystemService(Context.USAGE_STATS_SERVICE) as? UsageStatsManager
                    val events = usageStatsManager?.queryEvents(startOfDayMs, nowMs)
                    if (events != null) {
                        val event = UsageEvents.Event()
                        while (events.hasNextEvent()) {
                            events.getNextEvent(event)
                            if (event.eventType == EVENT_KEYGUARD_HIDDEN) {
                                queryEventsCount++
                                if (event.timeStamp > lastEventUnlockMs) {
                                    lastEventUnlockMs = event.timeStamp
                                }
                            }
                        }
                    }
                }

                val mergedCount = max(queryEventsCount, prefsStats.count)
                val mergedLastMs = max(lastEventUnlockMs, prefsStats.lastUnlockMs)

                promise.resolve(
                    Arguments.createMap().apply {
                        putInt("count", mergedCount)
                        putInt("queryEventsCount", queryEventsCount)
                        putInt("receiverCount", prefsStats.count)
                        putDouble("lastUnlockMs", mergedLastMs.toDouble())
                        putString("dateKey", prefsStats.dateKey)
                    }
                )
            } catch (t: Throwable) {
                promise.reject("UNLOCK_COUNT_ERROR", t.message ?: "Failed to read unlock count", t)
            }
        }
    }

    /**
     * Syncs JS MMKV rules JSON into native SharedPreferences so background services can enforce
     * rules when JS is dead. Rejects rule relaxations if Strict Mode is actively locked.
     */
    @ReactMethod
    fun syncRulesToNative(rulesJson: String, promise: Promise) {
        workerExecutor.execute {
            try {
                val nowMs = System.currentTimeMillis()
                val todayTotals = computeTodayUsageTotalsFast(nowMs)
                val result = prefsStore.applyRulesBundleJson(
                    rawJson = rulesJson,
                    nowMs = nowMs,
                    todayAppUsageMs = todayTotals
                )
                if (result.success) {
                    contextTriggerManager.refreshRules()
                    broadcastRulesUpdated()
                }
                promise.resolve(
                    Arguments.createMap().apply {
                        putBoolean("success", result.success)
                        putBoolean("strictModeRejected", result.strictModeRejected)
                        putString("reason", result.reason)
                        putDouble("syncedAtMs", result.syncedAtMs.toDouble())
                        putString("effectiveRulesJson", result.effectiveRulesJson)
                    }
                )
            } catch (t: Throwable) {
                promise.reject("SYNC_RULES_ERROR", t.message ?: "Failed to sync rules to native", t)
            }
        }
    }

    @ReactMethod
    fun getSyncedRules(promise: Promise) {
        workerExecutor.execute {
            try {
                val nowMs = System.currentTimeMillis()
                val (studyMinutesToday, streakDays) = prefsStore.getDailyStudySummary(nowMs)
                val (reelsSec, shortsSec, spotlightSec) = prefsStore.getShortVideoUsageTodaySeconds(nowMs)
                promise.resolve(
                    Arguments.createMap().apply {
                        putString("rulesJson", prefsStore.getRulesBundleJson())
                        putDouble("lastSyncedAtMs", prefsStore.getLastRulesSyncMs().toDouble())
                        putBoolean("strictModeLocked", prefsStore.isStrictModeLocked(nowMs))
                        putDouble("strictLockUntilMs", prefsStore.getStrictLockUntilMs().toDouble())
                        putBoolean("emergencyBreakActive", prefsStore.isEmergencyBreakActive(nowMs))
                        putDouble("emergencyBreakUntilMs", prefsStore.getEmergencyBreakUntilMs().toDouble())
                        putInt("remainingEmergencyBreaksToday", prefsStore.getRemainingEmergencyBreaksToday(nowMs))
                        putString("activeContextProfileId", prefsStore.getActiveContextProfileId())
                        putString("activeContextReason", prefsStore.getActiveContextReason())
                        putInt("studyMinutesToday", studyMinutesToday)
                        putInt("studyStreakDays", streakDays)
                        putBoolean("timeTamperActive", prefsStore.isTimeTamperPenaltyActive(nowMs))
                        putInt("reelsUsedSeconds", reelsSec)
                        putInt("shortsUsedSeconds", shortsSec)
                        putInt("spotlightUsedSeconds", spotlightSec)
                        putBoolean("sundayEditWindowOpen", prefsStore.isSundayUpdateWindowOpen(nowMs))
                        putBoolean("uninstallGuardArmed", prefsStore.isUninstallGuardActive(nowMs))
                        putBoolean("bedtimeConfigured", prefsStore.isBedtimeConfigured())
                        putBoolean("bedtimeTimesConfigured", prefsStore.isBedtimeTimesConfigured())
                        putBoolean("reelsConfigured", prefsStore.isShortCategoryConfigured("reels"))
                        putBoolean("shortsConfigured", prefsStore.isShortCategoryConfigured("shorts"))
                        putBoolean("spotlightConfigured", prefsStore.isShortCategoryConfigured("spotlight"))
                        putBoolean("goalConfigured", prefsStore.isDailyGoalConfigured())
                    }
                )
            } catch (t: Throwable) {
                promise.reject("READ_RULES_ERROR", t.message ?: "Failed to read native rules", t)
            }
        }
    }

    /**
     * Grants a temporary Mindful Unlock session (5/10/15 min) for a limited app.
     */
    @ReactMethod
    fun grantTemporaryAppSession(packageName: String, durationMinutes: Int, promise: Promise) {
        workerExecutor.execute {
            try {
                val nowMs = System.currentTimeMillis()
                val expiresAt = prefsStore.grantTemporarySession(packageName, durationMinutes, nowMs)
                broadcastRulesUpdated()
                promise.resolve(
                    Arguments.createMap().apply {
                        putBoolean("granted", true)
                        putString("packageName", packageName)
                        putDouble("expiresAtMs", expiresAt.toDouble())
                    }
                )
            } catch (t: Throwable) {
                promise.reject("TEMP_SESSION_ERROR", t.message ?: "Failed to grant temporary session", t)
            }
        }
    }

    /**
     * Triggers the once-per-day 5-minute Emergency Break for urgent OTPs/payments.
     */
    @ReactMethod
    fun triggerEmergencyBreak(promise: Promise) {
        workerExecutor.execute {
            try {
                val res = prefsStore.triggerEmergencyBreak()
                if (res.granted) {
                    broadcastRulesUpdated()
                }
                promise.resolve(
                    Arguments.createMap().apply {
                        putBoolean("granted", res.granted)
                        putDouble("expiresAtMs", res.expiresAtMs.toDouble())
                        putInt("remainingToday", res.remainingToday)
                        putString("reason", res.reason)
                    }
                )
            } catch (t: Throwable) {
                promise.reject("EMERGENCY_BREAK_ERROR", t.message ?: "Failed to trigger emergency break", t)
            }
        }
    }

    /**
     * Handles the 15-minute cooldown or random phrase emergency unlock challenge for Strict Mode.
     */
    @ReactMethod
    fun requestStrictModeEmergencyUnlock(challengePassed: Boolean, promise: Promise) {
        workerExecutor.execute {
            try {
                val nowMs = System.currentTimeMillis()
                if (!prefsStore.isStrictModeLocked(nowMs)) {
                    prefsStore.clearStrictMode(nowMs)
                    broadcastRulesUpdated()
                    promise.resolve(
                        Arguments.createMap().apply {
                            putBoolean("unlocked", true)
                            putDouble("cooldownUntilMs", 0.0)
                            putString("reason", "Strict Mode was not locked")
                        }
                    )
                    return@execute
                }

                if (challengePassed) {
                    prefsStore.clearStrictMode(nowMs)
                    broadcastRulesUpdated()
                    promise.resolve(
                        Arguments.createMap().apply {
                            putBoolean("unlocked", true)
                            putDouble("cooldownUntilMs", 0.0)
                            putString("reason", "Strict Mode unlocked after emergency challenge")
                        }
                    )
                    return@execute
                }

                val existingCooldown = prefsStore.getStrictModeCooldownUntilMs()
                if (existingCooldown in 1..nowMs) {
                    prefsStore.clearStrictMode(nowMs)
                    broadcastRulesUpdated()
                    promise.resolve(
                        Arguments.createMap().apply {
                            putBoolean("unlocked", true)
                            putDouble("cooldownUntilMs", 0.0)
                            putString("reason", "15-minute cooldown elapsed; Strict Mode unlocked")
                        }
                    )
                    return@execute
                }

                val cooldownUntil = prefsStore.startStrictModeCooldown(15 * 60_000L, nowMs)
                promise.resolve(
                    Arguments.createMap().apply {
                        putBoolean("unlocked", false)
                        putDouble("cooldownUntilMs", cooldownUntil.toDouble())
                        putString("reason", "15-minute cooldown started")
                    }
                )
            } catch (t: Throwable) {
                promise.reject("STRICT_UNLOCK_ERROR", t.message ?: "Failed strict mode unlock flow", t)
            }
        }
    }

    @ReactMethod
    fun getPermissionStatus(promise: Promise) {
        try {
            val dpm = reactContext.getSystemService(Context.DEVICE_POLICY_SERVICE) as? DevicePolicyManager
            val adminComponent = ComponentName(reactContext, DEVICE_ADMIN_CLASS_NAME)
            val powerManager = reactContext.getSystemService(Context.POWER_SERVICE) as? PowerManager

            val postNotificationsGranted =
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    ContextCompat.checkSelfPermission(
                        reactContext,
                        Manifest.permission.POST_NOTIFICATIONS
                    ) == PackageManager.PERMISSION_GRANTED
                } else {
                    true
                }

            val fineLocationGranted =
                ContextCompat.checkSelfPermission(
                    reactContext,
                    Manifest.permission.ACCESS_FINE_LOCATION
                ) == PackageManager.PERMISSION_GRANTED

            val backgroundLocationGranted =
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContextCompat.checkSelfPermission(
                        reactContext,
                        Manifest.permission.ACCESS_BACKGROUND_LOCATION
                    ) == PackageManager.PERMISSION_GRANTED
                } else {
                    fineLocationGranted
                }

            promise.resolve(
                Arguments.createMap().apply {
                    putBoolean("usageStats", hasUsageStatsPermission())
                    putBoolean("overlay", Settings.canDrawOverlays(reactContext))
                    putBoolean("accessibility", isAccessibilityServiceEnabled())
                    putBoolean("notificationListener", isNotificationListenerEnabled())
                    putBoolean("deviceAdmin", dpm?.isAdminActive(adminComponent) == true)
                    putBoolean(
                        "batteryOptimizationIgnored",
                        powerManager?.isIgnoringBatteryOptimizations(reactContext.packageName) == true
                    )
                    putBoolean("postNotifications", postNotificationsGranted)
                    putBoolean("fineLocation", fineLocationGranted)
                    putBoolean("backgroundLocation", backgroundLocationGranted)
                    putBoolean("monitoringServiceRunning", isBlockerServiceRunning())
                    putString("manufacturer", Build.MANUFACTURER)
                }
            )
        } catch (t: Throwable) {
            promise.reject("PERMISSION_STATUS_ERROR", t.message ?: "Failed to inspect permissions", t)
        }
    }

    @ReactMethod
    fun openPermissionSettings(permissionType: String, promise: Promise) {
        try {
            if (permissionType == "device_admin") {
                val adminComponent = ComponentName(reactContext, TimeLockDeviceAdmin::class.java)
                val adminIntent = Intent(DevicePolicyManager.ACTION_ADD_DEVICE_ADMIN).apply {
                    putExtra(DevicePolicyManager.EXTRA_DEVICE_ADMIN, adminComponent)
                    putExtra(
                        DevicePolicyManager.EXTRA_ADD_EXPLANATION,
                        "Prevents impulsive uninstallation while TimeLock Strict Mode is active."
                    )
                }
                val activity = reactContext.currentActivity
                if (activity != null) {
                    try {
                        pendingDeviceAdminPromise?.resolve(isDeviceAdminActive())
                        pendingDeviceAdminPromise = promise
                        // Must use startActivityForResult without FLAG_ACTIVITY_NEW_TASK so callingPackage is preserved
                        activity.startActivityForResult(adminIntent, REQUEST_CODE_DEVICE_ADMIN)
                        return
                    } catch (_: Throwable) {
                        pendingDeviceAdminPromise = null
                    }
                }
                // Fallback if currentActivity is null or OEM blocked direct prompt
                val fallbackAdmin = Intent(Settings.ACTION_SECURITY_SETTINGS).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                reactContext.startActivity(fallbackAdmin)
                promise.resolve(isDeviceAdminActive())
                return
            }

            val intent: Intent = when (permissionType) {
                "usage_stats" -> Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS).apply {
                    data = Uri.parse("package:${reactContext.packageName}")
                }
                "overlay" -> Intent(
                    Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                    Uri.parse("package:${reactContext.packageName}")
                )
                "accessibility" -> Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
                "notification_listener" -> Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)
                "battery_optimization" -> Intent(
                    Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                    Uri.parse("package:${reactContext.packageName}")
                )
                else -> Intent(
                    Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.parse("package:${reactContext.packageName}")
                )
            }

            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            try {
                reactContext.startActivity(intent)
            } catch (_: Throwable) {
                // Some OEMs fail on package-scoped Usage Access / Battery intents; fall back to generic action
                val fallback = Intent(
                    when (permissionType) {
                        "usage_stats" -> Settings.ACTION_USAGE_ACCESS_SETTINGS
                        "battery_optimization" -> Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS
                        else -> Settings.ACTION_APPLICATION_DETAILS_SETTINGS
                    }
                ).apply {
                    if (permissionType != "usage_stats" && permissionType != "battery_optimization") {
                        data = Uri.parse("package:${reactContext.packageName}")
                    }
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                reactContext.startActivity(fallback)
            }
            promise.resolve(true)
        } catch (t: Throwable) {
            promise.reject("OPEN_SETTINGS_ERROR", t.message ?: "Unable to open settings", t)
        }
    }

    @ReactMethod
    fun startMonitoringService(promise: Promise) {
        try {
            prefsStore.setMonitoringEnabled(true)
            val serviceIntent = Intent().apply {
                component = ComponentName(reactContext, BLOCKER_SERVICE_CLASS_NAME)
                action = ACTION_START_MONITORING
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                reactContext.startForegroundService(serviceIntent)
            } else {
                reactContext.startService(serviceIntent)
            }
            promise.resolve(true)
        } catch (t: Throwable) {
            promise.reject("START_SERVICE_ERROR", t.message ?: "BlockerForegroundService unavailable yet", t)
        }
    }

    @ReactMethod
    fun stopMonitoringService(promise: Promise) {
        try {
            if (prefsStore.isStrictModeLocked()) {
                promise.reject("STRICT_MODE_ACTIVE", "Cannot stop protection while Strict Mode is locked")
                return
            }
            prefsStore.setMonitoringEnabled(false)
            val serviceIntent = Intent().apply {
                component = ComponentName(reactContext, BLOCKER_SERVICE_CLASS_NAME)
            }
            reactContext.stopService(serviceIntent)
            promise.resolve(true)
        } catch (t: Throwable) {
            promise.reject("STOP_SERVICE_ERROR", t.message ?: "Failed to stop monitoring service", t)
        }
    }

    @ReactMethod
    fun getNoisyAppsToday(promise: Promise) {
        workerExecutor.execute {
            try {
                val pm = reactContext.packageManager
                val entries = dbHelper.getDailyNotificationCounts()
                val arr = Arguments.createArray()
                for (entry in entries) {
                    val icon = iconCache.get(entry.packageName) ?: getOrEncodeIconByPkg(pm, entry.packageName)
                    arr.pushMap(
                        Arguments.createMap().apply {
                            putString("packageName", entry.packageName)
                            putString("appName", entry.appName)
                            putInt("count", entry.count)
                            putDouble("lastPostedMs", entry.lastPostedMs.toDouble())
                            putString("iconBase64", icon)
                        }
                    )
                }
                promise.resolve(arr)
            } catch (t: Throwable) {
                promise.reject("NOISY_APPS_ERROR", t.message ?: "Failed to query noisy apps", t)
            }
        }
    }

    @ReactMethod
    fun getActivityTimelineToday(limit: Int, promise: Promise) {
        workerExecutor.execute {
            try {
                val items = dbHelper.getDailyTimeline(limit = limit)
                val arr = Arguments.createArray()
                for (item in items) {
                    arr.pushMap(
                        Arguments.createMap().apply {
                            putDouble("id", item.id.toDouble())
                            putString("dateKey", item.dateKey)
                            putDouble("timestampMs", item.timestampMs.toDouble())
                            putString("eventType", item.eventType)
                            putString("packageName", item.packageName)
                            putString("title", item.title)
                            putString("detail", item.detail)
                            putDouble("durationMs", item.durationMs.toDouble())
                        }
                    )
                }
                promise.resolve(arr)
            } catch (t: Throwable) {
                promise.reject("TIMELINE_ERROR", t.message ?: "Failed to read activity timeline", t)
            }
        }
    }

    @ReactMethod
    fun getOemBatteryHealth(promise: Promise) {
        try {
            val info = OemBatteryHelper.inspectHealth(reactContext)
            val stepsArr = Arguments.createArray()
            for (step in info.recommendedSteps) {
                stepsArr.pushString(step)
            }
            promise.resolve(
                Arguments.createMap().apply {
                    putString("manufacturer", info.manufacturer)
                    putString("brandDisplayName", info.brandDisplayName)
                    putBoolean("isAggressiveOem", info.isAggressiveOem)
                    putBoolean("batteryOptimizationIgnored", info.batteryOptimizationIgnored)
                    putBoolean("autostartAvailable", info.autostartAvailable)
                    putArray("recommendedSteps", stepsArr)
                }
            )
        } catch (t: Throwable) {
            promise.reject("OEM_HEALTH_ERROR", t.message ?: "Failed to check OEM battery health", t)
        }
    }

    @ReactMethod
    fun openOemAutostartSettings(promise: Promise) {
        try {
            promise.resolve(OemBatteryHelper.openAutostartSettings(reactContext))
        } catch (t: Throwable) {
            promise.reject("OEM_AUTOSTART_ERROR", t.message ?: "Failed to open OEM autostart settings", t)
        }
    }

    @ReactMethod
    fun openUnrestrictedBatterySettings(promise: Promise) {
        try {
            promise.resolve(OemBatteryHelper.openUnrestrictedBatterySettings(reactContext))
        } catch (t: Throwable) {
            promise.reject("OEM_BATTERY_ERROR", t.message ?: "Failed to open battery settings", t)
        }
    }

    @ReactMethod
    fun getCurrentWifiSsid(promise: Promise) {
        try {
            promise.resolve(contextTriggerManager.getCurrentWifiSsid() ?: "")
        } catch (t: Throwable) {
            promise.reject("WIFI_SSID_ERROR", t.message ?: "Failed to read current Wi-Fi SSID", t)
        }
    }

    @ReactMethod
    fun syncContextTriggers(promise: Promise) {
        workerExecutor.execute {
            try {
                contextTriggerManager.refreshRules()
                promise.resolve(true)
            } catch (t: Throwable) {
                promise.reject("CONTEXT_SYNC_ERROR", t.message ?: "Failed to sync context triggers", t)
            }
        }
    }

    /**
     * Queries day-by-day usage totals starting from [startDateMs] for [daysCount] consecutive days
     * (used for Day, Week, and Month analytics views).
     */
    @ReactMethod
    fun getUsageDayRange(startDateMs: Double, daysCount: Int, promise: Promise) {
        workerExecutor.execute {
            try {
                if (!hasUsageStatsPermission()) {
                    promise.reject("PERMISSION_DENIED", "PACKAGE_USAGE_STATS permission not granted")
                    return@execute
                }

                val safeCount = daysCount.coerceIn(1, 31)
                val nowMs = System.currentTimeMillis()
                promise.resolve(computeDayRangeFast(startDateMs.toLong(), safeCount, nowMs))
            } catch (t: Throwable) {
                promise.reject("RANGE_USAGE_ERROR", t.message ?: "Failed to query usage range", t)
            }
        }
    }

    @ReactMethod
    fun getNoisyAppsForDate(dateKey: String, promise: Promise) {
        workerExecutor.execute {
            try {
                val pm = reactContext.packageManager
                val entries = dbHelper.getDailyNotificationCounts(dateKey)
                val arr = Arguments.createArray()
                for (entry in entries) {
                    val icon = iconCache.get(entry.packageName) ?: getOrEncodeIconByPkg(pm, entry.packageName)
                    arr.pushMap(
                        Arguments.createMap().apply {
                            putString("packageName", entry.packageName)
                            putString("appName", entry.appName)
                            putInt("count", entry.count)
                            putDouble("lastPostedMs", entry.lastPostedMs.toDouble())
                            putString("iconBase64", icon)
                        }
                    )
                }
                promise.resolve(arr)
            } catch (t: Throwable) {
                promise.reject("NOISY_DATE_ERROR", t.message ?: "Failed to query noisy apps for date", t)
            }
        }
    }

    @ReactMethod
    fun getActivityTimelineForDate(dateKey: String, limit: Int, promise: Promise) {
        workerExecutor.execute {
            try {
                val items = dbHelper.getDailyTimeline(dateKey = dateKey, limit = limit)
                val arr = Arguments.createArray()
                for (item in items) {
                    arr.pushMap(
                        Arguments.createMap().apply {
                            putDouble("id", item.id.toDouble())
                            putString("dateKey", item.dateKey)
                            putDouble("timestampMs", item.timestampMs.toDouble())
                            putString("eventType", item.eventType)
                            putString("packageName", item.packageName)
                            putString("title", item.title)
                            putString("detail", item.detail)
                            putDouble("durationMs", item.durationMs.toDouble())
                        }
                    )
                }
                promise.resolve(arr)
            } catch (t: Throwable) {
                promise.reject("TIMELINE_DATE_ERROR", t.message ?: "Failed to read timeline for date", t)
            }
        }
    }

    @ReactMethod
    fun logFocusSession(
        startedAtMs: Double,
        endedAtMs: Double,
        durationMinutes: Int,
        activityLabel: String,
        completed: Boolean,
        focusMode: String,
        promise: Promise
    ) {
        workerExecutor.execute {
            try {
                val dur = durationMinutes.coerceAtLeast(0)
                if (dur > 0) {
                    prefsStore.addStudyMinutesToday(dur, endedAtMs.toLong())
                }
                dbHelper.insertFocusSession(
                    startedAtMs = startedAtMs.toLong(),
                    endedAtMs = endedAtMs.toLong(),
                    durationMinutes = dur,
                    activityLabel = activityLabel,
                    completed = completed,
                    focusMode = focusMode
                )
                dbHelper.insertTimelineEvent(
                    eventType = "POMODORO_FOCUS",
                    packageName = reactContext.packageName,
                    title = "${if (completed) "Completed" else "Ended"}: ${activityLabel.ifBlank { "Deep Work" }}",
                    detail = "${dur}m ${focusMode} session",
                    durationMs = dur * 60_000L,
                    timestampMs = endedAtMs.toLong()
                )
                promise.resolve(true)
            } catch (t: Throwable) {
                promise.reject("LOG_FOCUS_ERROR", t.message ?: "Failed to log focus session", t)
            }
        }
    }

    @ReactMethod
    fun getFocusSessionHistory(days: Int, promise: Promise) {
        workerExecutor.execute {
            try {
                val items = dbHelper.getFocusSessions(days = days)
                val arr = Arguments.createArray()
                for (item in items) {
                    arr.pushMap(
                        Arguments.createMap().apply {
                            putDouble("id", item.id.toDouble())
                            putString("dateKey", item.dateKey)
                            putDouble("startedAtMs", item.startedAtMs.toDouble())
                            putDouble("endedAtMs", item.endedAtMs.toDouble())
                            putInt("durationMinutes", item.durationMinutes)
                            putString("activityLabel", item.activityLabel)
                            putBoolean("completed", item.completed)
                            putString("focusMode", item.focusMode)
                        }
                    )
                }
                promise.resolve(arr)
            } catch (t: Throwable) {
                promise.reject("FOCUS_HISTORY_ERROR", t.message ?: "Failed to load focus session history", t)
            }
        }
    }

    private fun computeTodayUsageTotalsFast(nowMs: Long): Map<String, Long> {
        if (!hasUsageStatsPermission()) return emptyMap()
        val dayStart = startOfDayEpochMs(nowMs)
        return computeUsageData(dayStart, nowMs, nowMs, collectSessions = false)
            .apps
            .associate { it.packageName to it.totalTimeMs }
    }

    /**
     * Single-pass day range analyzer: queries UsageEvents ONCE for the whole range instead of
     * opening 7–31 separate system queries, slices sessions across local midnight boundaries,
     * and falls back once to INTERVAL_DAILY for older days outside the OS raw-event retention window.
     */
    private fun computeDayRangeFast(
        firstDayStartMs: Long,
        daysCount: Int,
        nowMs: Long
    ): com.facebook.react.bridge.WritableArray {
        val dateFmt = SimpleDateFormat("yyyy-MM-dd", Locale.US)
        val dayLabelFmt = SimpleDateFormat("EEE", Locale.US)
        val dayNumFmt = SimpleDateFormat("d", Locale.US)

        val cal = Calendar.getInstance().apply {
            timeInMillis = firstDayStartMs
            set(Calendar.HOUR_OF_DAY, 0)
            set(Calendar.MINUTE, 0)
            set(Calendar.SECOND, 0)
            set(Calendar.MILLISECOND, 0)
        }

        val dayStarts = LongArray(daysCount)
        val dayEnds = LongArray(daysCount)
        val dayKeys = Array(daysCount) { "" }
        val dayLabels = Array(daysCount) { "" }
        val dayNums = Array(daysCount) { "" }
        val keyToIndex = HashMap<String, Int>(daysCount * 2)
        val dayPkgTotals = Array(daysCount) { HashMap<String, Long>() }
        val dayUnlockCounts = IntArray(daysCount)

        for (i in 0 until daysCount) {
            val s = cal.timeInMillis
            cal.add(Calendar.DAY_OF_YEAR, 1)
            val e = min(cal.timeInMillis, nowMs)
            dayStarts[i] = s
            dayEnds[i] = e
            val key = dateFmt.format(Date(s))
            dayKeys[i] = key
            dayLabels[i] = dayLabelFmt.format(Date(s))
            dayNums[i] = dayNumFmt.format(Date(s))
            keyToIndex[key] = i
        }

        val pm = reactContext.packageManager
        val usageStatsManager =
            reactContext.getSystemService(Context.USAGE_STATS_SERVICE) as? UsageStatsManager

        if (usageStatsManager != null && dayStarts[0] < nowMs) {
            val rangeStart = dayStarts[0]
            val rangeEnd = min(dayEnds[daysCount - 1], nowMs)
            val lookbackStart = max(0L, max(rangeStart, nowMs - 8 * 86_400_000L) - LOOKBACK_MS)
            val lookaheadEnd = min(nowMs, rangeEnd + LOOKBACK_MS)
            val events = runCatching { usageStatsManager.queryEvents(lookbackStart, lookaheadEnd) }.getOrNull()

            var activePkg: String? = null
            var activeClass: String? = null
            var activeStartMs = 0L

            fun recordIntervalAcrossDays(pkg: String, rawStart: Long, rawEnd: Long) {
                if (rawEnd <= rangeStart || rawStart >= rangeEnd) return
                if (pkg == reactContext.packageName || IGNORED_SYSTEM_UI_PACKAGES.contains(pkg)) return
                for (i in 0 until daysCount) {
                    val dStart = dayStarts[i]
                    val dEnd = dayEnds[i]
                    if (dEnd <= dStart) continue
                    val cs = max(rawStart, dStart)
                    val ce = min(rawEnd, dEnd)
                    val dur = ce - cs
                    if (dur > 0L) {
                        dayPkgTotals[i][pkg] = (dayPkgTotals[i][pkg] ?: 0L) + dur
                    }
                }
            }

            fun closeActive(closeAtMs: Long) {
                val pkg = activePkg ?: return
                val start = activeStartMs
                activePkg = null
                activeClass = null
                activeStartMs = 0L
                recordIntervalAcrossDays(pkg, start, closeAtMs)
            }

            if (events != null) {
                val event = UsageEvents.Event()
                while (events.hasNextEvent()) {
                    events.getNextEvent(event)
                    val pkg = event.packageName
                    val eventTime = event.timeStamp
                    val cls = event.className ?: "_default"

                    when (event.eventType) {
                        EVENT_ACTIVITY_RESUMED -> {
                            if (!pkg.isNullOrEmpty() && !IGNORED_SYSTEM_UI_PACKAGES.contains(pkg)) {
                                if (activePkg != null && activePkg != pkg) {
                                    closeActive(eventTime)
                                }
                                if (activePkg == null) {
                                    activePkg = pkg
                                    activeClass = cls
                                    activeStartMs = eventTime
                                } else {
                                    activeClass = cls
                                }
                            }
                        }
                        EVENT_ACTIVITY_PAUSED, EVENT_ACTIVITY_STOPPED -> {
                            if (!pkg.isNullOrEmpty() && pkg == activePkg &&
                                (cls == activeClass || cls == "_default" || activeClass == "_default")
                            ) {
                                closeActive(eventTime)
                            }
                        }
                        EVENT_SCREEN_NON_INTERACTIVE, EVENT_KEYGUARD_SHOWN, EVENT_DEVICE_SHUTDOWN -> {
                            closeActive(eventTime)
                        }
                        EVENT_KEYGUARD_HIDDEN -> {
                            if (eventTime in rangeStart..rangeEnd) {
                                val key = dateFmt.format(Date(eventTime))
                                keyToIndex[key]?.let { idx -> dayUnlockCounts[idx]++ }
                            }
                        }
                    }
                }
            }

            val powerManager = reactContext.getSystemService(Context.POWER_SERVICE) as? PowerManager
            val isInteractiveNow = powerManager?.isInteractive ?: true
            if (rangeEnd >= nowMs - 10_000L && isInteractiveNow) {
                closeActive(rangeEnd)
            }

            // Single INTERVAL_DAILY fallback for days in range with empty raw events (older than ~7 days)
            val needsDailyFallback = (0 until daysCount).any { i ->
                dayStarts[i] < nowMs && dayEnds[i] > dayStarts[i] && dayPkgTotals[i].isEmpty()
            }
            if (needsDailyFallback) {
                val dailyStats = runCatching {
                    usageStatsManager.queryUsageStats(
                        UsageStatsManager.INTERVAL_DAILY,
                        max(0L, rangeStart - 12 * 3600_000L),
                        min(nowMs, rangeEnd + 12 * 3600_000L)
                    )
                }.getOrNull().orEmpty()

                for (stat in dailyStats) {
                    val pkg = stat.packageName ?: continue
                    if (pkg == reactContext.packageName || IGNORED_SYSTEM_UI_PACKAGES.contains(pkg)) continue
                    val fgMs = stat.totalTimeInForeground
                    if (fgMs < 1000L || stat.lastTimeUsed < rangeStart || stat.firstTimeStamp > rangeEnd) continue
                    if (!isUserRelevantApp(pm, pkg)) continue

                    val bucketKey = dateFmt.format(Date(stat.lastTimeUsed))
                    val idx = keyToIndex[bucketKey] ?: continue
                    if (fgMs > (dayPkgTotals[idx][pkg] ?: 0L)) {
                        dayPkgTotals[idx][pkg] = fgMs
                    }
                }
            }
        }

        val todayKey = dateFmt.format(Date(nowMs))
        keyToIndex[todayKey]?.let { todayIdx ->
            dayUnlockCounts[todayIdx] = max(
                dayUnlockCounts[todayIdx],
                prefsStore.getTodayUnlockStats(nowMs).count
            )
        }

        val output = Arguments.createArray()
        for (i in 0 until daysCount) {
            val pkgMap = dayPkgTotals[i]
            var totalMs = 0L
            val appStats = ArrayList<AppUsageStat>(pkgMap.size)
            for ((pkg, dur) in pkgMap) {
                if (dur < 1000L) continue
                totalMs += dur
                appStats.add(
                    AppUsageStat(
                        packageName = pkg,
                        appName = resolvePackageLabel(pm, pkg),
                        totalTimeMs = dur,
                        sessionCount = 1
                    )
                )
            }
            appStats.sortByDescending { it.totalTimeMs }

            val topAppsArray = Arguments.createArray()
            for (appStat in appStats.take(5)) {
                topAppsArray.pushMap(
                    Arguments.createMap().apply {
                        putString("packageName", appStat.packageName)
                        putString("appName", appStat.appName)
                        putDouble("totalTimeMs", appStat.totalTimeMs.toDouble())
                    }
                )
            }

            output.pushMap(
                Arguments.createMap().apply {
                    putString("dateKey", dayKeys[i])
                    putString("dayLabel", dayLabels[i])
                    putString("dayOfMonth", dayNums[i])
                    putDouble("dateStartMs", dayStarts[i].toDouble())
                    putDouble("totalTimeMs", totalMs.toDouble())
                    putInt("unlockCount", dayUnlockCounts[i])
                    putArray("topApps", topAppsArray)
                }
            )
        }
        return output
    }

    private fun computeUsageData(
        startMs: Long,
        endMs: Long,
        nowMs: Long,
        collectSessions: Boolean = true
    ): UsageWindowResult {
        val usageStatsManager =
            reactContext.getSystemService(Context.USAGE_STATS_SERVICE) as? UsageStatsManager
                ?: return UsageWindowResult(startMs, endMs, 0L, 0, emptyList(), emptyList(), emptyList())

        val pm = reactContext.packageManager
        // Look back & ahead slightly so apps active across midnight/window boundaries are closed cleanly
        val lookbackStart = max(0L, startMs - LOOKBACK_MS)
        val lookaheadEnd = min(nowMs, endMs + LOOKBACK_MS)
        val events = runCatching { usageStatsManager.queryEvents(lookbackStart, lookaheadEnd) }.getOrNull()

        val pkgTotalMs = HashMap<String, Long>()
        val pkgSessionCount = HashMap<String, Int>()
        val sessions = ArrayList<SessionRecord>()
        val unlockTimestamps = ArrayList<Long>()

        var activePkg: String? = null
        var activeClass: String? = null
        var activeStartMs = 0L

        fun closeActiveSession(closeAtMs: Long) {
            val pkg = activePkg ?: return
            val rawStart = activeStartMs
            activePkg = null
            activeClass = null
            activeStartMs = 0L

            if (pkg == reactContext.packageName || IGNORED_SYSTEM_UI_PACKAGES.contains(pkg)) return
            if (closeAtMs <= startMs || rawStart >= endMs) return

            val clampedStart = max(rawStart, startMs)
            val clampedEnd = min(closeAtMs, endMs)
            val duration = clampedEnd - clampedStart
            if (duration <= 0L) return

            pkgTotalMs[pkg] = (pkgTotalMs[pkg] ?: 0L) + duration
            val lastSession = sessions.lastOrNull()
            if (collectSessions && lastSession != null && lastSession.packageName == pkg &&
                clampedStart - lastSession.endTimeMs <= 2500L
            ) {
                val mergedDur = clampedEnd - lastSession.startTimeMs
                sessions[sessions.lastIndex] = SessionRecord(pkg, lastSession.startTimeMs, clampedEnd, mergedDur)
            } else {
                pkgSessionCount[pkg] = (pkgSessionCount[pkg] ?: 0) + 1
                if (collectSessions && duration >= 1000L) {
                    sessions.add(SessionRecord(pkg, clampedStart, clampedEnd, duration))
                }
            }
        }

        if (events != null) {
            val event = UsageEvents.Event()
            while (events.hasNextEvent()) {
                events.getNextEvent(event)
                val pkg = event.packageName
                val eventTime = event.timeStamp
                val cls = event.className ?: "_default"

                when (event.eventType) {
                    EVENT_ACTIVITY_RESUMED -> {
                        if (!pkg.isNullOrEmpty() && !IGNORED_SYSTEM_UI_PACKAGES.contains(pkg)) {
                            if (activePkg != null && activePkg != pkg) {
                                closeActiveSession(eventTime)
                            }
                            if (activePkg == null) {
                                activePkg = pkg
                                activeClass = cls
                                activeStartMs = eventTime
                            } else {
                                activeClass = cls
                            }
                        }
                    }
                    EVENT_ACTIVITY_PAUSED, EVENT_ACTIVITY_STOPPED -> {
                        if (!pkg.isNullOrEmpty() && pkg == activePkg &&
                            (cls == activeClass || cls == "_default" || activeClass == "_default")
                        ) {
                            closeActiveSession(eventTime)
                        }
                    }
                    EVENT_SCREEN_NON_INTERACTIVE, EVENT_KEYGUARD_SHOWN, EVENT_DEVICE_SHUTDOWN -> {
                        closeActiveSession(eventTime)
                    }
                    EVENT_KEYGUARD_HIDDEN -> {
                        if (eventTime in startMs..endMs) {
                            unlockTimestamps.add(eventTime)
                        }
                    }
                }
            }
        }

        // Only project a currently open session to endMs if querying right now and screen is interactive
        val powerManager = reactContext.getSystemService(Context.POWER_SERVICE) as? PowerManager
        val isInteractiveNow = powerManager?.isInteractive ?: true
        if (endMs >= nowMs - 10_000L && isInteractiveNow) {
            closeActiveSession(endMs)
        }

        // Fallback to INTERVAL_DAILY aggregate stats when raw events are empty/expired for this window
        if (pkgTotalMs.isEmpty()) {
            val dailyStats = runCatching {
                usageStatsManager.queryUsageStats(
                    UsageStatsManager.INTERVAL_DAILY,
                    max(0L, startMs - 12 * 3600_000L),
                    min(nowMs, endMs + 12 * 3600_000L)
                )
            }.getOrNull().orEmpty()
            for (stat in dailyStats) {
                val pkg = stat.packageName ?: continue
                if (pkg == reactContext.packageName || IGNORED_SYSTEM_UI_PACKAGES.contains(pkg)) continue
                val fgMs = stat.totalTimeInForeground
                if (fgMs >= 1000L && stat.lastTimeUsed in startMs..endMs && isUserRelevantApp(pm, pkg)) {
                    pkgTotalMs[pkg] = max(pkgTotalMs[pkg] ?: 0L, fgMs)
                }
            }
        }

        val appStats = ArrayList<AppUsageStat>(pkgTotalMs.size)
        var totalScreenTimeMs = 0L

        for ((pkg, totalMs) in pkgTotalMs) {
            if (totalMs < 1000L) continue
            totalScreenTimeMs += totalMs
            val appName = resolvePackageLabel(pm, pkg)
            appStats.add(
                AppUsageStat(
                    packageName = pkg,
                    appName = appName,
                    totalTimeMs = totalMs,
                    sessionCount = pkgSessionCount[pkg] ?: 1
                )
            )
        }

        appStats.sortByDescending { it.totalTimeMs }

        val todayUnlocks = if (startMs >= startOfDayEpochMs(nowMs) - 60_000L) {
            max(unlockTimestamps.size, prefsStore.getTodayUnlockStats(nowMs).count)
        } else {
            unlockTimestamps.size
        }

        return UsageWindowResult(
            startMs = startMs,
            endMs = endMs,
            totalScreenTimeMs = totalScreenTimeMs,
            unlockCount = todayUnlocks,
            apps = appStats,
            sessions = sessions,
            unlockTimestamps = unlockTimestamps
        )
    }

    private fun usageDataToWritableMap(data: UsageWindowResult): WritableMap {
        val pm = reactContext.packageManager
        val appsArray = Arguments.createArray()
        for ((index, item) in data.apps.withIndex()) {
            val icon = if (index < 20) {
                iconCache.get(item.packageName) ?: getOrEncodeIconByPkg(pm, item.packageName)
            } else {
                iconCache.get(item.packageName) ?: ""
            }
            appsArray.pushMap(
                Arguments.createMap().apply {
                    putString("packageName", item.packageName)
                    putString("appName", item.appName)
                    putDouble("totalTimeMs", item.totalTimeMs.toDouble())
                    putInt("sessionCount", item.sessionCount)
                    putString("iconBase64", icon)
                }
            )
        }

        val sessionsArray = Arguments.createArray()
        for (session in data.sessions.takeLast(250)) {
            sessionsArray.pushMap(
                Arguments.createMap().apply {
                    putString("packageName", session.packageName)
                    putString("appName", resolvePackageLabel(pm, session.packageName))
                    putDouble("startTimeMs", session.startTimeMs.toDouble())
                    putDouble("endTimeMs", session.endTimeMs.toDouble())
                    putDouble("durationMs", session.durationMs.toDouble())
                }
            )
        }

        val unlocksArray = Arguments.createArray()
        for (ts in data.unlockTimestamps) {
            unlocksArray.pushDouble(ts.toDouble())
        }

        return Arguments.createMap().apply {
            putDouble("startTimeMs", data.startMs.toDouble())
            putDouble("endTimeMs", data.endMs.toDouble())
            putDouble("totalScreenTimeMs", data.totalScreenTimeMs.toDouble())
            putInt("unlockCount", data.unlockCount)
            putArray("apps", appsArray)
            putArray("sessions", sessionsArray)
            putArray("unlockTimestamps", unlocksArray)
        }
    }

    private fun emptyUsagePayload(startMs: Long, endMs: Long): WritableMap {
        return Arguments.createMap().apply {
            putDouble("startTimeMs", startMs.toDouble())
            putDouble("endTimeMs", endMs.toDouble())
            putDouble("totalScreenTimeMs", 0.0)
            putInt("unlockCount", 0)
            putArray("apps", Arguments.createArray())
            putArray("sessions", Arguments.createArray())
            putArray("unlockTimestamps", Arguments.createArray())
        }
    }

    private fun hasUsageStatsPermission(): Boolean {
        val appOps = reactContext.getSystemService(Context.APP_OPS_SERVICE) as? AppOpsManager ?: return false
        val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            appOps.unsafeCheckOpNoThrow(
                AppOpsManager.OPSTR_GET_USAGE_STATS,
                Process.myUid(),
                reactContext.packageName
            )
        } else {
            @Suppress("DEPRECATION")
            appOps.checkOpNoThrow(
                AppOpsManager.OPSTR_GET_USAGE_STATS,
                Process.myUid(),
                reactContext.packageName
            )
        }
        return mode == AppOpsManager.MODE_ALLOWED
    }

    private fun isDeviceAdminActive(): Boolean {
        val dpm = reactContext.getSystemService(Context.DEVICE_POLICY_SERVICE) as? DevicePolicyManager
            ?: return false
        val adminComponent = ComponentName(reactContext, TimeLockDeviceAdmin::class.java)
        return dpm.isAdminActive(adminComponent)
    }

    private fun isAccessibilityServiceEnabled(): Boolean {
        val expected = ComponentName(reactContext, ACCESSIBILITY_SERVICE_CLASS_NAME).flattenToString()
        val enabledServices = Settings.Secure.getString(
            reactContext.contentResolver,
            Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES
        ) ?: return false
        val splitter = TextUtils.SimpleStringSplitter(':')
        splitter.setString(enabledServices)
        while (splitter.hasNext()) {
            if (splitter.next().equals(expected, ignoreCase = true)) {
                return true
            }
        }
        return false
    }

    private fun isNotificationListenerEnabled(): Boolean {
        return NotificationManagerCompat
            .getEnabledListenerPackages(reactContext)
            .contains(reactContext.packageName)
    }

    private fun isBlockerServiceRunning(): Boolean {
        val am = reactContext.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager ?: return false
        @Suppress("DEPRECATION")
        val services = am.getRunningServices(100)
        return services.any { it.service.className == BLOCKER_SERVICE_CLASS_NAME }
    }

    private fun resolvePackageLabel(pm: PackageManager, packageName: String): String {
        labelCache.get(packageName)?.let { return it }
        val resolved = runCatching {
            val appInfo = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.getApplicationInfo(packageName, PackageManager.ApplicationInfoFlags.of(0))
            } else {
                @Suppress("DEPRECATION")
                pm.getApplicationInfo(packageName, 0)
            }
            pm.getApplicationLabel(appInfo).toString().ifEmpty { packageName }
        }.getOrDefault(packageName)
        labelCache.put(packageName, resolved)
        return resolved
    }

    private fun isUserRelevantApp(pm: PackageManager, packageName: String): Boolean {
        launchableCache.get(packageName)?.let { return it }
        val relevant = ESSENTIAL_SYSTEM_LAUNCHABLES.contains(packageName) ||
            runCatching { pm.getLaunchIntentForPackage(packageName) != null }.getOrDefault(false)
        launchableCache.put(packageName, relevant)
        return relevant
    }

    private fun getOrEncodeIconByPkg(pm: PackageManager, packageName: String): String {
        iconCache.get(packageName)?.let { return it }
        return runCatching {
            val appInfo = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.getApplicationInfo(packageName, PackageManager.ApplicationInfoFlags.of(0))
            } else {
                @Suppress("DEPRECATION")
                pm.getApplicationInfo(packageName, 0)
            }
            getOrEncodeIcon(pm, packageName, appInfo)
        }.getOrDefault("")
    }

    private fun getOrEncodeIcon(
        pm: PackageManager,
        packageName: String,
        appInfo: ApplicationInfo
    ): String {
        iconCache.get(packageName)?.let { return it }
        return try {
            val drawable = pm.getApplicationIcon(appInfo)
            val bitmap = drawableToBitmap(drawable, ICON_SIZE_PX)
            val stream = ByteArrayOutputStream()
            bitmap.compress(Bitmap.CompressFormat.PNG, 90, stream)
            val encoded = "data:image/png;base64," + Base64.encodeToString(stream.toByteArray(), Base64.NO_WRAP)
            iconCache.put(packageName, encoded)
            encoded
        } catch (_: Throwable) {
            ""
        }
    }

    private fun drawableToBitmap(drawable: Drawable, sizePx: Int): Bitmap {
        if (drawable is BitmapDrawable && drawable.bitmap != null) {
            return Bitmap.createScaledBitmap(drawable.bitmap, sizePx, sizePx, true)
        }
        val bitmap = Bitmap.createBitmap(sizePx, sizePx, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        drawable.setBounds(0, 0, canvas.width, canvas.height)
        drawable.draw(canvas)
        return bitmap
    }

    private fun resolveAppCategory(packageName: String, appInfo: ApplicationInfo): String {
        if (KNOWN_BROWSER_PACKAGES.contains(packageName)) return "browser"
        if (KNOWN_SOCIAL_PACKAGES.contains(packageName)) return "social"
        if (KNOWN_VIDEO_PACKAGES.contains(packageName)) return "video"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            return when (appInfo.category) {
                ApplicationInfo.CATEGORY_SOCIAL -> "social"
                ApplicationInfo.CATEGORY_VIDEO -> "video"
                ApplicationInfo.CATEGORY_GAME -> "game"
                ApplicationInfo.CATEGORY_PRODUCTIVITY -> "productivity"
                ApplicationInfo.CATEGORY_NEWS -> "news"
                ApplicationInfo.CATEGORY_AUDIO -> "audio"
                else -> "other"
            }
        }
        return "other"
    }

    private fun broadcastRulesUpdated() {
        val intent = Intent(PrefsStore.ACTION_RULES_UPDATED).apply {
            setPackage(reactContext.packageName)
        }
        reactContext.sendBroadcast(intent)
        emitEvent("onRulesSynced", Arguments.createMap().apply {
            putDouble("syncedAtMs", System.currentTimeMillis().toDouble())
        })
    }

    private fun emitEvent(eventName: String, params: WritableMap) {
        if (reactContext.hasActiveReactInstance()) {
            reactContext
                .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                .emit(eventName, params)
        }
    }

    private fun startOfDayEpochMs(nowMs: Long): Long {
        return Calendar.getInstance().apply {
            timeInMillis = nowMs
            set(Calendar.HOUR_OF_DAY, 0)
            set(Calendar.MINUTE, 0)
            set(Calendar.SECOND, 0)
            set(Calendar.MILLISECOND, 0)
        }.timeInMillis
    }

    private data class AppEntry(
        val packageName: String,
        val appName: String,
        val isSystemApp: Boolean,
        val category: String,
        val iconBase64: String
    )

    private data class AppUsageStat(
        val packageName: String,
        val appName: String,
        val totalTimeMs: Long,
        val sessionCount: Int
    )

    private data class SessionRecord(
        val packageName: String,
        val startTimeMs: Long,
        val endTimeMs: Long,
        val durationMs: Long
    )

    private data class DayTotalSummary(
        val totalTimeMs: Long,
        val unlockCount: Int,
        val topApps: List<AppUsageStat>
    )

    private data class UsageWindowResult(
        val startMs: Long,
        val endMs: Long,
        val totalScreenTimeMs: Long,
        val unlockCount: Int,
        val apps: List<AppUsageStat>,
        val sessions: List<SessionRecord>,
        val unlockTimestamps: List<Long>
    )

    companion object {
        const val NAME = "UsageAndStatsModule"
        const val ACTION_START_MONITORING = "com.timelock.ACTION_START_MONITORING"

        private const val ICON_SIZE_PX = 72
        private const val ICON_CACHE_MAX_ENTRIES = 250
        private const val LOOKBACK_MS = 4 * 3600_000L
        private const val REQUEST_CODE_DEVICE_ADMIN = 9402

        private const val BLOCKER_SERVICE_CLASS_NAME = "com.timelock.services.BlockerForegroundService"
        private const val ACCESSIBILITY_SERVICE_CLASS_NAME = "com.timelock.services.SmartAccessibilityService"
        private const val DEVICE_ADMIN_CLASS_NAME = "com.timelock.receivers.TimeLockDeviceAdmin"

        // UsageEvents.Event integer constants consistent across API 24-37
        private const val EVENT_ACTIVITY_RESUMED = 1
        private const val EVENT_ACTIVITY_PAUSED = 2
        private const val EVENT_SCREEN_NON_INTERACTIVE = 16
        private const val EVENT_KEYGUARD_SHOWN = 17
        private const val EVENT_KEYGUARD_HIDDEN = 18
        private const val EVENT_ACTIVITY_STOPPED = 23
        private const val EVENT_DEVICE_SHUTDOWN = 26

        private val KNOWN_SOCIAL_PACKAGES = setOf(
            "com.instagram.android",
            "com.snapchat.android",
            "com.zhiliaoapp.musically",
            "com.ss.android.ugc.trill",
            "com.twitter.android",
            "com.facebook.katana",
            "com.reddit.frontpage",
            "com.pinterest"
        )

        private val KNOWN_VIDEO_PACKAGES = setOf(
            "com.google.android.youtube",
            "com.netflix.mediaclient",
            "com.amazon.avod.thirdpartyclient",
            "in.startv.hotstar"
        )

        private val KNOWN_BROWSER_PACKAGES = setOf(
            "com.android.chrome",
            "com.brave.browser",
            "com.microsoft.emmx",
            "org.mozilla.firefox",
            "com.opera.browser",
            "com.duckduckgo.mobile.android"
        )

        private val IGNORED_SYSTEM_UI_PACKAGES = setOf(
            "com.android.systemui",
            "android",
            "com.android.permissioncontroller",
            "com.google.android.permissioncontroller"
        )

        private val ESSENTIAL_SYSTEM_LAUNCHABLES = setOf(
            "com.google.android.youtube",
            "com.android.chrome",
            "com.google.android.apps.docs",
            "com.google.android.keep",
            "com.google.android.calculator",
            "com.android.calculator2",
            "com.google.android.dialer",
            "com.google.android.apps.messaging"
        )
    }
}
