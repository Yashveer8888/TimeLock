package com.timelock.services

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.PowerManager
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.Settings
import android.view.inputmethod.InputMethodManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import com.timelock.MainActivity
import com.timelock.R
import com.timelock.context.ContextTriggerManager
import com.timelock.data.PrefsStore
import com.timelock.data.TimeLockDbHelper
import com.timelock.overlay.OverlayManager
import org.json.JSONArray
import org.json.JSONObject
import java.util.Calendar
import java.util.Locale
import java.util.Random
import java.util.concurrent.ConcurrentHashMap
import kotlin.math.PI
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

/**
 * Persistent foreground monitoring engine executing a 1-second foreground-app polling loop
 * with partial WakeLock management, incremental UsageStatsManager.queryEvents tracking,
 * Pomodoro cycle progression with offline synthesized ambient audio, and WindowManager enforcement.
 */
class BlockerForegroundService : Service() {

    private lateinit var prefsStore: PrefsStore
    private lateinit var dbHelper: TimeLockDbHelper
    private lateinit var contextTriggerManager: ContextTriggerManager
    private lateinit var overlayManager: OverlayManager
    private lateinit var usageStatsManager: UsageStatsManager
    private lateinit var powerManager: PowerManager

    private var workerThread: HandlerThread? = null
    private var workerHandler: Handler? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private val ambientAudio = AmbientAudioEngine()

    private val usageTotalsMs = ConcurrentHashMap<String, Long>()
    private val appLabelsCache = ConcurrentHashMap<String, String>()
    private val lastBlockedLogMs = ConcurrentHashMap<String, Long>()
    private var exemptPackagesCache: Set<String> = emptySet()

    @Volatile
    private var isRunning = false

    @Volatile
    private var isScreenInteractive = true

    @Volatile
    private var currentForegroundPkg: String? = null

    @Volatile
    private var currentForegroundClass: String? = null

    @Volatile
    private var lastDismissedPkg: String? = null

    @Volatile
    private var lastDismissedAtMs: Long = 0L

    private var lastEventScanMs = 0L
    private var lastProcessedEventTs = 0L
    private var lastFullRecalibrationMs = 0L
    private var lastDateKey = ""
    private var lastStudyCreditTickMs = 0L
    private var studyTickRemainderSec = 0

    // Cached parsed rule structures reloaded on ACTION_RULES_UPDATED
    @Volatile
    private var appLimits: List<ParsedAppLimit> = emptyList()

    @Volatile
    private var appGroups: List<ParsedAppGroup> = emptyList()

    @Volatile
    private var schedules: List<ParsedSchedule> = emptyList()

    @Volatile
    private var whitelistEnabled = false

    @Volatile
    private var whitelistedPackages: Set<String> = emptySet()

    @Volatile
    private var bedtimeRule = ParsedBedtime()

    @Volatile
    private var pomodoroRule = ParsedPomodoro()

    private val pollRunnable = object : Runnable {
        override fun run() {
            if (!isRunning) return
            runCatching { onMonitorTick() }
            val delay = if (isScreenInteractive) POLL_INTERVAL_MS else IDLE_SCREEN_OFF_POLL_MS
            workerHandler?.postDelayed(this, delay)
        }
    }

    private val systemReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            when (intent?.action) {
                PrefsStore.ACTION_RULES_UPDATED -> {
                    workerHandler?.post {
                        reloadRulesFromPrefs()
                        contextTriggerManager.refreshRules()
                        onMonitorTick()
                    }
                }
                Intent.ACTION_SCREEN_ON -> {
                    isScreenInteractive = true
                    acquireWakeLockIfNeeded()
                    workerHandler?.removeCallbacks(pollRunnable)
                    workerHandler?.post {
                        recalibrateTodayUsage(System.currentTimeMillis())
                        onMonitorTick()
                        workerHandler?.postDelayed(pollRunnable, POLL_INTERVAL_MS)
                    }
                }
                Intent.ACTION_SCREEN_OFF -> {
                    isScreenInteractive = false
                    currentForegroundPkg = null
                    overlayManager.dismissAll()
                    if (!pomodoroRule.active) {
                        releaseWakeLock()
                    }
                }
                Intent.ACTION_USER_PRESENT -> {
                    val nowMs = System.currentTimeMillis()
                    prefsStore.incrementUnlockCount(nowMs)
                    dbHelper.insertTimelineEvent(
                        eventType = "UNLOCK",
                        packageName = packageName,
                        title = "Phone Unlocked",
                        detail = "Device unlocked",
                        timestampMs = nowMs
                    )
                    isScreenInteractive = true
                    acquireWakeLockIfNeeded()
                    workerHandler?.post { onMonitorTick() }
                }
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        prefsStore = PrefsStore(this)
        dbHelper = TimeLockDbHelper.getInstance(this)
        contextTriggerManager = ContextTriggerManager(this)
        overlayManager = OverlayManager(this).apply {
            listener = object : OverlayManager.Listener {
                override fun onEmergencyBreakTriggered(expiresAtMs: Long) {
                    dbHelper.insertTimelineEvent(
                        eventType = "EMERGENCY_BREAK",
                        packageName = packageName,
                        title = "5-Min Emergency Break",
                        detail = "Daily urgent break activated",
                        durationMs = 5 * 60_000L
                    )
                    workerHandler?.post { updateForegroundNotification() }
                }

                override fun onOverlayDismissedToHome(packageName: String) {
                    workerHandler?.post {
                        val dismissNow = System.currentTimeMillis()
                        currentForegroundPkg = null
                        currentForegroundClass = null
                        lastDismissedPkg = packageName
                        lastDismissedAtMs = dismissNow
                        lastEventScanMs = dismissNow
                        lastProcessedEventTs = dismissNow + 1L
                    }
                }
            }
        }
        usageStatsManager = getSystemService(Context.USAGE_STATS_SERVICE) as UsageStatsManager
        powerManager = getSystemService(Context.POWER_SERVICE) as PowerManager
        isScreenInteractive = powerManager.isInteractive

        createNotificationChannel()
        exemptPackagesCache = resolveExemptPackages()

        workerThread = HandlerThread("TimeLockMonitorThread").apply { start() }
        workerHandler = Handler(workerThread!!.looper)
        contextTriggerManager.start()

        val filter = IntentFilter().apply {
            addAction(PrefsStore.ACTION_RULES_UPDATED)
            addAction(Intent.ACTION_SCREEN_ON)
            addAction(Intent.ACTION_SCREEN_OFF)
            addAction(Intent.ACTION_USER_PRESENT)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(systemReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            @Suppress("DEPRECATION")
            registerReceiver(systemReceiver, filter)
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        prefsStore.setMonitoringEnabled(true)
        reloadRulesFromPrefs()
        promoteToForeground()

        if (!isRunning) {
            isRunning = true
            acquireWakeLockIfNeeded()
            workerHandler?.post {
                val nowMs = System.currentTimeMillis()
                lastDateKey = PrefsStore.todayDateKey(nowMs)
                lastStudyCreditTickMs = nowMs
                prefsStore.updateTimeCheckpoint(nowMs, SystemClock.elapsedRealtime())
                recalibrateTodayUsage(nowMs)
                workerHandler?.removeCallbacks(pollRunnable)
                workerHandler?.post(pollRunnable)
            }
        } else {
            workerHandler?.post {
                reloadRulesFromPrefs()
                onMonitorTick()
            }
        }
        return START_STICKY
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        super.onTaskRemoved(rootIntent)
        if (prefsStore.getMonitoringEnabled()) {
            scheduleRestartAlarm()
        }
    }

    override fun onDestroy() {
        isRunning = false
        workerHandler?.removeCallbacksAndMessages(null)
        contextTriggerManager.stop()
        ambientAudio.stop()
        overlayManager.dismissAll()
        releaseWakeLock()
        runCatching { unregisterReceiver(systemReceiver) }
        workerThread?.quitSafely()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun promoteToForeground() {
        val notification = buildNotification("Protection active • Monitoring focus rules")
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            var fgsType = ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
            if (pomodoroRule.active && !pomodoroRule.isBreak && pomodoroRule.ambientSound != "none") {
                fgsType = fgsType or ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
            }
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, fgsType)
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    private fun onMonitorTick() {
        val nowMs = System.currentTimeMillis()
        val todayKey = PrefsStore.todayDateKey(nowMs)

        // Reset daily accumulators cleanly at midnight
        if (todayKey != lastDateKey) {
            lastDateKey = todayKey
            usageTotalsMs.clear()
            recalibrateTodayUsage(nowMs)
        }

        // Check monotonic clock drift against wall clock when Strict Mode, Uninstall Guard, or configured rules are active
        if (prefsStore.isStrictModeLocked(nowMs) ||
            prefsStore.isUninstallGuardActive(nowMs) ||
            prefsStore.hasAnyConfiguredRules()
        ) {
            prefsStore.checkAndRecordTimeTampering(nowMs, SystemClock.elapsedRealtime())
        } else {
            prefsStore.updateTimeCheckpoint(nowMs, SystemClock.elapsedRealtime())
        }

        // Handle Pomodoro progression and ambient audio even if screen is off
        evaluatePomodoroTick(nowMs)

        if (!isScreenInteractive) {
            return
        }

        // Periodic full UsageEvents calibration every 60 seconds
        if (nowMs - lastFullRecalibrationMs >= USAGE_RECALIBRATION_INTERVAL_MS) {
            recalibrateTodayUsage(nowMs)
        } else {
            pollLatestForegroundEvent(nowMs)
            currentForegroundPkg?.let { pkg ->
                if (pkg != packageName && !exemptPackagesCache.contains(pkg)) {
                    usageTotalsMs[pkg] = (usageTotalsMs[pkg] ?: 0L) + POLL_INTERVAL_MS
                }
            }
        }

        // Arm Anti-Uninstall Guard automatically whenever any daily limit or group limit completes today
        checkAndArmQuotaExhaustedGuard(nowMs)

        // Track daily study minutes while inside active study schedule or Pomodoro focus block
        creditStudyTimeIfFocused(nowMs)

        val pkg = currentForegroundPkg
        if (pkg == null) {
            if (overlayManager.isShowing()) {
                overlayManager.dismiss()
            }
            return
        }
        if (pkg == lastDismissedPkg && nowMs - lastDismissedAtMs < 3500L) {
            // Wait for a genuine new resume event after dismissing to Home
            return
        }
        if (pkg == packageName || exemptPackagesCache.contains(pkg)) {
            if (overlayManager.isShowing() && overlayManager.currentPackage() != pkg) {
                overlayManager.dismiss()
            }
            return
        }

        val decision = evaluatePackagePolicy(pkg, nowMs)
        if (decision == null) {
            if (overlayManager.isShowing()) {
                overlayManager.dismiss()
            }
            return
        }

        if (decision.mode == OverlayManager.Mode.HARD_LOCK) {
            val prevLogged = lastBlockedLogMs[pkg] ?: 0L
            if (nowMs - prevLogged >= 15_000L) {
                lastBlockedLogMs[pkg] = nowMs
                dbHelper.insertTimelineEvent(
                    eventType = "BLOCKED",
                    packageName = pkg,
                    title = "Blocked ${decision.appName}",
                    detail = decision.subtitle,
                    timestampMs = nowMs
                )
            }
        }
        overlayManager.show(decision)
    }

    private fun evaluatePackagePolicy(
        pkg: String,
        nowMs: Long
    ): OverlayManager.OverlayRequest? {
        // 1. Emergency 5-minute break pauses blocks temporarily
        if (prefsStore.isEmergencyBreakActive(nowMs)) {
            return null
        }

        val appName = getAppLabel(pkg)

        // 2. Active Pomodoro Focus session (allows ONLY Phone, Contacts, Notes, Calculator, PDF Reader & WhatsApp)
        val pomo = pomodoroRule
        if (pomo.active && !pomo.isBreak && nowMs < pomo.endsAtEpochMs) {
            val isTarget = if (pomo.blockNonEssential) {
                !isPomodoroEssentialAllowed(pkg, appName)
            } else if (pomo.blockedPackages.isNotEmpty()) {
                pomo.blockedPackages.contains(pkg)
            } else {
                appLimits.any { it.packageName == pkg } ||
                    appGroups.any { it.packageNames.contains(pkg) }
            }
            if (isTarget) {
                val minsLeft = max(1, ((pomo.endsAtEpochMs - nowMs) / 60_000L).toInt())
                val taskLabel = pomo.activityLabel.ifBlank { "Deep Work" }
                return OverlayManager.OverlayRequest(
                    mode = OverlayManager.Mode.HARD_LOCK,
                    packageName = pkg,
                    appName = appName,
                    title = "$appName blocked during $taskLabel",
                    subtitle = if (pomo.blockNonEssential) {
                        "Only Phone, Contacts, Notes, Calculator, PDF Reader & WhatsApp are allowed during \"$taskLabel\" ($minsLeft min left)."
                    } else {
                        "Pomodoro focus session \"$taskLabel\" in progress ($minsLeft min left)."
                    },
                    badgeText = "DEEP WORK • ${taskLabel.uppercase()}",
                    allowEmergencyBreak = true
                )
            }
        }

        // 3. Whitelist-Only Mode (manual toggle or active schedule)
        val activeSchedules = findActiveSchedules(nowMs)
        val whitelistSchedule = activeSchedules.firstOrNull { it.mode == "whitelist_only" }
        if (whitelistEnabled || whitelistSchedule != null) {
            val allowed = HashSet(whitelistedPackages)
            whitelistSchedule?.whitelistedPackages?.let { allowed.addAll(it) }
            if (!allowed.contains(pkg)) {
                val source = whitelistSchedule?.name ?: "Study Whitelist Mode"
                val badge = if (whitelistSchedule != null) "FOCUS SCHEDULE" else "WHITELIST MODE"
                return OverlayManager.OverlayRequest(
                    mode = OverlayManager.Mode.HARD_LOCK,
                    packageName = pkg,
                    appName = appName,
                    title = "$appName blocked by $source",
                    subtitle = "Only whitelisted study and essential apps are allowed right now.",
                    badgeText = badge,
                    allowEmergencyBreak = true
                )
            }
        }

        // 4. Active Scheduled Study / Work Profile or Geofence/Wi-Fi Triggered Profile
        val contextProfileId = prefsStore.getActiveContextProfileId()
        val contextReason = prefsStore.getActiveContextReason()
        val triggeredSchedule = if (contextProfileId.isNotEmpty()) {
            schedules.firstOrNull { it.id == contextProfileId }
        } else {
            null
        }

        val matchingBlockSchedule = activeSchedules.firstOrNull {
            it.mode == "block_selected" && it.blockedPackages.contains(pkg)
        } ?: triggeredSchedule?.takeIf {
            it.mode == "block_selected" && it.blockedPackages.contains(pkg)
        } ?: triggeredSchedule?.takeIf {
            val allowed = HashSet(whitelistedPackages).apply { addAll(it.whitelistedPackages) }
            it.mode == "whitelist_only" && !allowed.contains(pkg)
        }

        if (matchingBlockSchedule != null) {
            val reasonPrefix = if (matchingBlockSchedule == triggeredSchedule && contextReason.isNotEmpty()) {
                "$contextReason • ${matchingBlockSchedule.name}"
            } else {
                matchingBlockSchedule.name
            }
            return OverlayManager.OverlayRequest(
                mode = OverlayManager.Mode.HARD_LOCK,
                packageName = pkg,
                appName = appName,
                title = "$appName is paused",
                subtitle = "Active focus profile: $reasonPrefix.",
                badgeText = "FOCUS SCHEDULE",
                allowEmergencyBreak = true
            )
        }

        // 5. Bedtime & Morning Wind-Down (blocks all non-essential apps; keeps whitelisted apps allowed)
        if (isBedtimeWindowActive(bedtimeRule, nowMs)) {
            if (!whitelistedPackages.contains(pkg)) {
                return OverlayManager.OverlayRequest(
                    mode = OverlayManager.Mode.HARD_LOCK,
                    packageName = pkg,
                    appName = appName,
                    title = "Bedtime & Wind-Down Lock",
                    subtitle = "$appName is locked during your sleep window. Only whitelisted essential apps are allowed.",
                    badgeText = "FOCUS SCHEDULE",
                    allowEmergencyBreak = true
                )
            }
        }

        // 6. Time tampering penalty (enforced while Strict Mode or Uninstall Guard is active)
        val limitRule = appLimits.firstOrNull { it.enabled && it.packageName == pkg }
        val matchingGroups = appGroups.filter {
            it.enabled && it.combinedDailyLimitMinutes > 0 && it.packageNames.contains(pkg)
        }
        if ((limitRule != null || matchingGroups.isNotEmpty()) &&
            (prefsStore.isStrictModeLocked(nowMs) || prefsStore.isUninstallGuardActive(nowMs)) &&
            prefsStore.isTimeTamperPenaltyActive(nowMs)
        ) {
            return OverlayManager.OverlayRequest(
                mode = OverlayManager.Mode.HARD_LOCK,
                packageName = pkg,
                appName = appName,
                title = "Strict Mode Time Tamper Lock",
                subtitle = "TimeLock locked restricted apps because system time was modified.",
                badgeText = "STRICT LOCK",
                allowEmergencyBreak = false
            )
        }

        // 7. Combined App Group Daily Limit (checks all overlapping enabled bundles containing this app)
        for (groupRule in matchingGroups) {
            val groupUsedMs = groupRule.packageNames.sumOf { usageTotalsMs[it] ?: 0L }
            val groupLimitMs = groupRule.combinedDailyLimitMinutes * 60_000L
            if (groupUsedMs >= groupLimitMs) {
                prefsStore.markQuotaExhaustedToday(nowMs)
                val usedMin = (groupUsedMs / 60_000L).toInt()
                return OverlayManager.OverlayRequest(
                    mode = OverlayManager.Mode.HARD_LOCK,
                    packageName = pkg,
                    appName = appName,
                    title = "${groupRule.name} limit reached",
                    subtitle = "Combined daily cap for this app bundle is exhausted.",
                    badgeText = "GROUP LIMIT",
                    usageSummaryText = "Used today: ${usedMin}m / ${groupRule.combinedDailyLimitMinutes}m",
                    allowEmergencyBreak = true
                )
            }
        }

        // 8. Individual Daily App Limit (block screen shows strictly once limit completes)
        if (limitRule != null && limitRule.dailyLimitMinutes > 0) {
            val usedMs = usageTotalsMs[pkg] ?: 0L
            val limitMs = limitRule.dailyLimitMinutes * 60_000L
            val usedMin = (usedMs / 60_000L).toInt()

            if (usedMs >= limitMs) {
                prefsStore.markQuotaExhaustedToday(nowMs)
                return OverlayManager.OverlayRequest(
                    mode = OverlayManager.Mode.HARD_LOCK,
                    packageName = pkg,
                    appName = appName,
                    title = "Daily limit reached for $appName",
                    subtitle = "You've reached your intentional daily cap for today.",
                    badgeText = "DAILY LIMIT",
                    usageSummaryText = "Used today: ${usedMin}m / ${limitRule.dailyLimitMinutes}m",
                    allowEmergencyBreak = true
                )
            }
        }

        return null
    }

    private fun evaluatePomodoroTick(nowMs: Long) {
        val pomo = pomodoroRule
        if (!pomo.active) {
            ambientAudio.stop()
            return
        }

        if (pomo.endsAtEpochMs > 0L && nowMs >= pomo.endsAtEpochMs) {
            // Transition Focus -> Break or Break -> Focus
            if (!pomo.isBreak) {
                val taskLabel = pomo.activityLabel.ifBlank { "Deep Work" }
                prefsStore.addStudyMinutesToday(pomo.focusMinutes, nowMs)
                dbHelper.insertFocusSession(
                    startedAtMs = pomo.startedAtEpochMs,
                    endedAtMs = nowMs,
                    durationMinutes = pomo.focusMinutes,
                    activityLabel = taskLabel,
                    completed = true,
                    focusMode = "pomodoro"
                )
                dbHelper.insertTimelineEvent(
                    eventType = "POMODORO_FOCUS",
                    packageName = packageName,
                    title = "Completed: $taskLabel",
                    detail = "Focused for ${pomo.focusMinutes} minutes (Pomodoro)",
                    durationMs = pomo.focusMinutes * 60_000L,
                    timestampMs = nowMs
                )
                vibrateBrief()
                val nextEndsAt = nowMs + pomo.breakMinutes * 60_000L
                updatePomodoroStateInPrefs(isBreak = true, endsAtMs = nextEndsAt, startedAtMs = nowMs)
                ambientAudio.stop()
            } else {
                vibrateBrief()
                val nextEndsAt = nowMs + pomo.focusMinutes * 60_000L
                updatePomodoroStateInPrefs(isBreak = false, endsAtMs = nextEndsAt, startedAtMs = nowMs)
                if (pomo.ambientSound != "none") {
                    ambientAudio.start(pomo.ambientSound)
                }
            }
            updateForegroundNotification()
            return
        }

        if (!pomo.isBreak && pomo.ambientSound != "none") {
            ambientAudio.start(pomo.ambientSound)
        } else {
            ambientAudio.stop()
        }
    }

    private fun updatePomodoroStateInPrefs(isBreak: Boolean, endsAtMs: Long, startedAtMs: Long) {
        val bundle = runCatching { JSONObject(prefsStore.getRulesBundleJson()) }.getOrNull() ?: return
        val pomoObj = bundle.optJSONObject("pomodoro") ?: return
        pomoObj.put("isBreak", isBreak)
        pomoObj.put("endsAtEpochMs", endsAtMs)
        pomoObj.put("startedAtEpochMs", startedAtMs)
        bundle.put("pomodoro", pomoObj)
        prefsStore.applyRulesBundleJson(bundle.toString())
        reloadRulesFromPrefs()
        sendBroadcast(Intent(PrefsStore.ACTION_RULES_UPDATED).setPackage(packageName))
    }

    private fun creditStudyTimeIfFocused(nowMs: Long) {
        if (lastStudyCreditTickMs <= 0L) {
            lastStudyCreditTickMs = nowMs
            return
        }
        val elapsedSec = ((nowMs - lastStudyCreditTickMs) / 1000L).toInt()
        if (elapsedSec <= 0) return
        lastStudyCreditTickMs = nowMs

        val inFocusSchedule = findActiveSchedules(nowMs).isNotEmpty() ||
            prefsStore.getActiveContextProfileId().isNotEmpty() ||
            (pomodoroRule.active && !pomodoroRule.isBreak)

        if (inFocusSchedule) {
            studyTickRemainderSec += elapsedSec
            if (studyTickRemainderSec >= 60) {
                val mins = studyTickRemainderSec / 60
                studyTickRemainderSec %= 60
                prefsStore.addStudyMinutesToday(mins, nowMs)
            }
        }
    }

    private fun pollLatestForegroundEvent(nowMs: Long) {
        val queryStart = max(0L, lastEventScanMs - 2000L)
        val events = runCatching { usageStatsManager.queryEvents(queryStart, nowMs) }.getOrNull() ?: return
        val event = UsageEvents.Event()
        var latestPkg = currentForegroundPkg
        var latestClass = currentForegroundClass
        var maxEventTs = lastProcessedEventTs - 1L
        val minTs = lastProcessedEventTs

        while (events.hasNextEvent()) {
            events.getNextEvent(event)
            if (event.timeStamp < minTs) continue
            if (event.timeStamp > maxEventTs) {
                maxEventTs = event.timeStamp
            }
            val pkg = event.packageName
            val cls = event.className ?: "_default"
            when (event.eventType) {
                EVENT_ACTIVITY_RESUMED -> {
                    if (!pkg.isNullOrEmpty() && !IGNORED_SYSTEM_UI_PACKAGES.contains(pkg)) {
                        latestPkg = pkg
                        latestClass = cls
                        if (event.timeStamp > lastDismissedAtMs) {
                            lastDismissedPkg = null
                        }
                    }
                }
                EVENT_ACTIVITY_PAUSED, EVENT_ACTIVITY_STOPPED -> {
                    if (!pkg.isNullOrEmpty() && pkg == latestPkg &&
                        (cls == latestClass || cls == "_default" || latestClass == "_default")
                    ) {
                        latestPkg = null
                        latestClass = null
                    }
                }
                EVENT_SCREEN_NON_INTERACTIVE, EVENT_KEYGUARD_SHOWN, EVENT_DEVICE_SHUTDOWN -> {
                    latestPkg = null
                    latestClass = null
                }
            }
        }
        if (maxEventTs >= minTs) {
            lastProcessedEventTs = maxEventTs + 1L
        }
        lastEventScanMs = nowMs
        currentForegroundPkg = latestPkg
        currentForegroundClass = latestClass
    }

    private fun recalibrateTodayUsage(nowMs: Long) {
        lastFullRecalibrationMs = nowMs
        val dayStart = Calendar.getInstance().apply {
            timeInMillis = nowMs
            set(Calendar.HOUR_OF_DAY, 0)
            set(Calendar.MINUTE, 0)
            set(Calendar.SECOND, 0)
            set(Calendar.MILLISECOND, 0)
        }.timeInMillis

        val lookbackStart = max(0L, dayStart - 4 * 3600_000L)
        val events = runCatching { usageStatsManager.queryEvents(lookbackStart, nowMs) }.getOrNull() ?: return

        val totals = HashMap<String, Long>()
        var activePkg: String? = null
        var activeClass: String? = null
        var activeStartMs = 0L
        var maxEventTs = 0L

        fun closeActive(closeAt: Long) {
            val pkg = activePkg ?: return
            val rawStart = activeStartMs
            activePkg = null
            activeClass = null
            activeStartMs = 0L
            if (pkg == packageName || exemptPackagesCache.contains(pkg)) return
            if (closeAt <= dayStart) return
            val dur = min(closeAt, nowMs) - max(rawStart, dayStart)
            if (dur > 0L) {
                totals[pkg] = (totals[pkg] ?: 0L) + dur
            }
        }

        val event = UsageEvents.Event()
        while (events.hasNextEvent()) {
            events.getNextEvent(event)
            if (event.timeStamp > maxEventTs) {
                maxEventTs = event.timeStamp
            }
            val pkg = event.packageName
            val cls = event.className ?: "_default"
            when (event.eventType) {
                EVENT_ACTIVITY_RESUMED -> {
                    if (!pkg.isNullOrEmpty() && !IGNORED_SYSTEM_UI_PACKAGES.contains(pkg)) {
                        if (activePkg != null && activePkg != pkg) {
                            closeActive(event.timeStamp)
                        }
                        if (activePkg == null) {
                            activePkg = pkg
                            activeClass = cls
                            activeStartMs = event.timeStamp
                        } else {
                            activeClass = cls
                        }
                    }
                }
                EVENT_ACTIVITY_PAUSED, EVENT_ACTIVITY_STOPPED -> {
                    if (!pkg.isNullOrEmpty() && pkg == activePkg &&
                        (cls == activeClass || cls == "_default" || activeClass == "_default")
                    ) {
                        closeActive(event.timeStamp)
                    }
                }
                EVENT_SCREEN_NON_INTERACTIVE, EVENT_KEYGUARD_SHOWN, EVENT_DEVICE_SHUTDOWN -> {
                    closeActive(event.timeStamp)
                }
            }
        }

        val liveForegroundPkg = if (powerManager.isInteractive) activePkg else null
        val liveForegroundClass = if (powerManager.isInteractive) activeClass else null
        if (powerManager.isInteractive) {
            closeActive(nowMs)
        }

        usageTotalsMs.clear()
        usageTotalsMs.putAll(totals)
        currentForegroundPkg = liveForegroundPkg
        currentForegroundClass = liveForegroundClass
        lastEventScanMs = nowMs
        lastProcessedEventTs = max(dayStart, maxEventTs + 1L)
    }

    private fun reloadRulesFromPrefs() {
        appLimits = parseAppLimits(prefsStore.getAppLimitsJson())
        appGroups = parseAppGroups(prefsStore.getAppGroupsJson())
        schedules = parseSchedules(prefsStore.getSchedulesJson())

        val wlJson = runCatching { JSONObject(prefsStore.getWhitelistJson()) }.getOrNull()
        whitelistEnabled = wlJson?.optBoolean("enabled", false) ?: false
        whitelistedPackages = jsonArrayToSet(wlJson?.optJSONArray("whitelistedPackages"))

        bedtimeRule = parseBedtime(prefsStore.getBedtimeJson())
        pomodoroRule = parsePomodoro(prefsStore.getPomodoroJson())
        updateForegroundNotification()
    }

    private fun findActiveSchedules(nowMs: Long): List<ParsedSchedule> {
        val cal = Calendar.getInstance().apply { timeInMillis = nowMs }
        val dayOfWeek = cal.get(Calendar.DAY_OF_WEEK)
        val prevDayOfWeek = if (dayOfWeek == Calendar.SUNDAY) Calendar.SATURDAY else dayOfWeek - 1
        val nowMin = cal.get(Calendar.HOUR_OF_DAY) * 60 + cal.get(Calendar.MINUTE)

        return schedules.filter { s ->
            if (!s.enabled) return@filter false
            val startMin = s.startHour * 60 + s.startMinute
            val endMin = s.endHour * 60 + s.endMinute
            if (startMin <= endMin) {
                s.daysOfWeek.contains(dayOfWeek) && nowMin in startMin until endMin
            } else {
                // Overnight window (e.g., 22:00 -> 06:00)
                (s.daysOfWeek.contains(dayOfWeek) && nowMin >= startMin) ||
                    (s.daysOfWeek.contains(prevDayOfWeek) && nowMin < endMin)
            }
        }
    }

    private fun isBedtimeWindowActive(bedtime: ParsedBedtime, nowMs: Long): Boolean {
        if (!bedtime.enabled) return false
        val cal = Calendar.getInstance().apply { timeInMillis = nowMs }
        val nowMin = cal.get(Calendar.HOUR_OF_DAY) * 60 + cal.get(Calendar.MINUTE)
        val sleepMin = (bedtime.sleepHour * 60 + bedtime.sleepMinute - bedtime.windDownBefore + 1440) % 1440
        val wakeMin = (bedtime.wakeHour * 60 + bedtime.wakeMinute + bedtime.windUpAfter) % 1440

        return if (sleepMin <= wakeMin) {
            nowMin in sleepMin until wakeMin
        } else {
            nowMin >= sleepMin || nowMin < wakeMin
        }
    }

    private fun resolveExemptPackages(): Set<String> {
        val exempt = HashSet<String>(
            listOf(
                packageName,
                "com.android.systemui",
                "android",
                "com.android.phone",
                "com.android.server.telecom",
                "com.google.android.dialer",
                "com.android.dialer",
                "com.google.android.deskclock",
                "com.android.deskclock",
                "com.sec.android.app.clockpackage",
                "com.android.settings" // Protected selectively by SmartAccessibilityService Strict Mode Guard
            )
        )

        // Default Launcher / Home app
        val homeIntent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
        val homeResolve = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            packageManager.resolveActivity(homeIntent, PackageManager.ResolveInfoFlags.of(PackageManager.MATCH_DEFAULT_ONLY.toLong()))
        } else {
            @Suppress("DEPRECATION")
            packageManager.resolveActivity(homeIntent, PackageManager.MATCH_DEFAULT_ONLY)
        }
        homeResolve?.activityInfo?.packageName?.let { exempt.add(it) }

        // Installed keyboards (IME)
        val imm = getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager
        imm?.enabledInputMethodList?.forEach { exempt.add(it.packageName) }

        return exempt
    }

    private fun getAppLabel(pkg: String): String {
        appLabelsCache[pkg]?.let { return it }
        val label = runCatching {
            val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                packageManager.getApplicationInfo(pkg, PackageManager.ApplicationInfoFlags.of(0))
            } else {
                @Suppress("DEPRECATION")
                packageManager.getApplicationInfo(pkg, 0)
            }
            packageManager.getApplicationLabel(info).toString().ifEmpty { pkg }
        }.getOrDefault(pkg)
        appLabelsCache[pkg] = label
        return label
    }

    private fun updateForegroundNotification() {
        val nowMs = System.currentTimeMillis()
        val text = when {
            prefsStore.isEmergencyBreakActive(nowMs) -> "Emergency 5-min break active"
            pomodoroRule.active && !pomodoroRule.isBreak -> {
                val mins = max(1, ((pomodoroRule.endsAtEpochMs - nowMs) / 60_000L).toInt())
                "Deep Work Pomodoro • $mins min remaining"
            }
            pomodoroRule.active && pomodoroRule.isBreak -> "Pomodoro Break • Recharge"
            prefsStore.isStrictModeLocked(nowMs) -> "Strict Mode Locked • Anti-bypass active"
            prefsStore.getActiveContextReason().isNotEmpty() ->
                "Context Guard: ${prefsStore.getActiveContextReason()}"
            else -> "Monitoring active • ${appLimits.count { it.enabled }} app limits"
        }
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(NOTIFICATION_ID, buildNotification(text))
    }

    private fun buildNotification(contentText: String): Notification {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pi = PendingIntent.getActivity(
            this,
            101,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_lock_shield)
            .setContentTitle("TimeLock Protection Active")
            .setContentText(contentText)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setContentIntent(pi)
            .build()
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "TimeLock Focus Monitor",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Keeps TimeLock real-time app blocking and Pomodoro timer active."
                setShowBadge(false)
            }
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.createNotificationChannel(channel)
        }
    }

    private fun scheduleRestartAlarm() {
        val restartIntent = Intent(this, BlockerForegroundService::class.java).apply {
            action = "com.timelock.ACTION_RESTART_MONITOR"
        }
        val pi = PendingIntent.getService(
            this,
            202,
            restartIntent,
            PendingIntent.FLAG_ONE_SHOT or PendingIntent.FLAG_IMMUTABLE
        )
        val alarm = getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
        val triggerAt = SystemClock.elapsedRealtime() + 1500L
        runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !alarm.canScheduleExactAlarms()) {
                alarm.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, triggerAt, pi)
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                alarm.setExactAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, triggerAt, pi)
            } else {
                alarm.set(AlarmManager.ELAPSED_REALTIME_WAKEUP, triggerAt, pi)
            }
        }
    }

    private fun acquireWakeLockIfNeeded() {
        if (wakeLock?.isHeld == true) return
        wakeLock = powerManager.newWakeLock(
            PowerManager.PARTIAL_WAKE_LOCK,
            "TimeLock::BlockerMonitorWakeLock"
        ).apply {
            setReferenceCounted(false)
            acquire(10 * 60_000L)
        }
    }

    private fun releaseWakeLock() {
        wakeLock?.let {
            if (it.isHeld) {
                runCatching { it.release() }
            }
        }
        wakeLock = null
    }

    private fun vibrateBrief() {
        runCatching {
            val vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val vm = getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as VibratorManager
                vm.defaultVibrator
            } else {
                @Suppress("DEPRECATION")
                getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                vibrator.vibrate(VibrationEffect.createOneShot(220L, VibrationEffect.DEFAULT_AMPLITUDE))
            } else {
                @Suppress("DEPRECATION")
                vibrator.vibrate(220L)
            }
        }
    }

    // ---- Rule JSON Parsers ----

    private fun parseAppLimits(json: String): List<ParsedAppLimit> {
        val arr = runCatching { JSONArray(json) }.getOrNull() ?: return emptyList()
        return buildList(arr.length()) {
            for (i in 0 until arr.length()) {
                val o = arr.optJSONObject(i) ?: continue
                val pkg = o.optString("packageName", "")
                if (pkg.isEmpty()) continue
                add(
                    ParsedAppLimit(
                        packageName = pkg,
                        appName = o.optString("appName", pkg),
                        dailyLimitMinutes = o.optInt("dailyLimitMinutes", 30),
                        mindfulFrictionEnabled = o.optBoolean("mindfulFrictionEnabled", true),
                        enabled = o.optBoolean("enabled", true)
                    )
                )
            }
        }
    }

    private fun parseAppGroups(json: String): List<ParsedAppGroup> {
        val arr = runCatching { JSONArray(json) }.getOrNull() ?: return emptyList()
        return buildList(arr.length()) {
            for (i in 0 until arr.length()) {
                val o = arr.optJSONObject(i) ?: continue
                add(
                    ParsedAppGroup(
                        id = o.optString("id", ""),
                        name = o.optString("name", "App Bundle"),
                        packageNames = jsonArrayToSet(o.optJSONArray("packageNames")),
                        combinedDailyLimitMinutes = o.optInt("combinedDailyLimitMinutes", 60),
                        enabled = o.optBoolean("enabled", true)
                    )
                )
            }
        }
    }

    private fun parseSchedules(json: String): List<ParsedSchedule> {
        val arr = runCatching { JSONArray(json) }.getOrNull() ?: return emptyList()
        return buildList(arr.length()) {
            for (i in 0 until arr.length()) {
                val o = arr.optJSONObject(i) ?: continue
                val days = HashSet<Int>()
                val daysArr = o.optJSONArray("daysOfWeek")
                if (daysArr != null) {
                    for (d in 0 until daysArr.length()) {
                        days.add(daysArr.optInt(d))
                    }
                }
                add(
                    ParsedSchedule(
                        id = o.optString("id", ""),
                        name = o.optString("name", "Focus"),
                        daysOfWeek = days,
                        startHour = o.optInt("startHour", 9),
                        startMinute = o.optInt("startMinute", 0),
                        endHour = o.optInt("endHour", 17),
                        endMinute = o.optInt("endMinute", 0),
                        mode = o.optString("mode", "block_selected"),
                        blockedPackages = jsonArrayToSet(o.optJSONArray("blockedPackages")),
                        whitelistedPackages = jsonArrayToSet(o.optJSONArray("whitelistedPackages")),
                        enabled = o.optBoolean("enabled", true)
                    )
                )
            }
        }
    }

    private fun parseBedtime(json: String): ParsedBedtime {
        val o = runCatching { JSONObject(json) }.getOrNull() ?: return ParsedBedtime()
        return ParsedBedtime(
            enabled = o.optBoolean("enabled", false),
            sleepHour = o.optInt("sleepHour", 23),
            sleepMinute = o.optInt("sleepMinute", 0),
            wakeHour = o.optInt("wakeHour", 7),
            wakeMinute = o.optInt("wakeMinute", 0),
            windDownBefore = o.optInt("windDownMinutesBeforeSleep", 60),
            windUpAfter = o.optInt("windUpMinutesAfterWake", 30),
            blockedPackages = jsonArrayToSet(o.optJSONArray("blockedPackages"))
        )
    }

    private fun parsePomodoro(json: String): ParsedPomodoro {
        val o = runCatching { JSONObject(json) }.getOrNull() ?: return ParsedPomodoro()
        return ParsedPomodoro(
            active = o.optBoolean("active", false),
            focusMinutes = o.optInt("focusMinutes", 25).coerceAtLeast(1),
            breakMinutes = o.optInt("breakMinutes", 5).coerceAtLeast(1),
            isBreak = o.optBoolean("isBreak", false),
            endsAtEpochMs = o.optLong("endsAtEpochMs", 0L),
            startedAtEpochMs = o.optLong("startedAtEpochMs", 0L),
            activityLabel = o.optString("activityLabel", "Deep Work"),
            blockNonEssential = o.optBoolean("blockNonEssential", true),
            ambientSound = o.optString("ambientSound", "none"),
            blockedPackages = jsonArrayToSet(o.optJSONArray("blockedPackages"))
        )
    }

    private fun jsonArrayToSet(arr: JSONArray?): Set<String> {
        if (arr == null) return emptySet()
        val set = HashSet<String>(arr.length())
        for (i in 0 until arr.length()) {
            val v = arr.optString(i, "").trim()
            if (v.isNotEmpty()) set.add(v)
        }
        return set
    }

    private data class ParsedAppLimit(
        val packageName: String,
        val appName: String,
        val dailyLimitMinutes: Int,
        val mindfulFrictionEnabled: Boolean,
        val enabled: Boolean
    )

    private data class ParsedAppGroup(
        val id: String,
        val name: String,
        val packageNames: Set<String>,
        val combinedDailyLimitMinutes: Int,
        val enabled: Boolean
    )

    private data class ParsedSchedule(
        val id: String,
        val name: String,
        val daysOfWeek: Set<Int>,
        val startHour: Int,
        val startMinute: Int,
        val endHour: Int,
        val endMinute: Int,
        val mode: String,
        val blockedPackages: Set<String>,
        val whitelistedPackages: Set<String>,
        val enabled: Boolean
    )

    private data class ParsedBedtime(
        val enabled: Boolean = false,
        val sleepHour: Int = 23,
        val sleepMinute: Int = 0,
        val wakeHour: Int = 7,
        val wakeMinute: Int = 0,
        val windDownBefore: Int = 60,
        val windUpAfter: Int = 30,
        val blockedPackages: Set<String> = emptySet()
    )

    private data class ParsedPomodoro(
        val active: Boolean = false,
        val focusMinutes: Int = 25,
        val breakMinutes: Int = 5,
        val isBreak: Boolean = false,
        val endsAtEpochMs: Long = 0L,
        val startedAtEpochMs: Long = 0L,
        val activityLabel: String = "Deep Work",
        val blockNonEssential: Boolean = true,
        val ambientSound: String = "none",
        val blockedPackages: Set<String> = emptySet()
    )

    /**
     * Pure-Kotlin offline PCM synthesizer generating soothing Brown Noise, Rain, or Lo-Fi harmonic pad
     * during active Pomodoro deep-work cycles without requiring external MP3 assets.
     */
    private class AmbientAudioEngine {
        @Volatile
        private var currentSound: String = "none"
        private var audioThread: Thread? = null

        @Volatile
        private var playing = false

        @Synchronized
        fun start(soundType: String) {
            if (soundType == "none") {
                stop()
                return
            }
            if (playing && currentSound == soundType) return
            stop()
            currentSound = soundType
            playing = true
            audioThread = Thread({ runAudioLoop(soundType) }, "TimeLockAmbientAudio").apply {
                priority = Thread.MIN_PRIORITY + 2
                start()
            }
        }

        @Synchronized
        fun stop() {
            playing = false
            currentSound = "none"
            val oldThread = audioThread
            audioThread = null
            oldThread?.interrupt()
            runCatching { oldThread?.join(150) }
        }

        private fun runAudioLoop(soundType: String) {
            val sampleRate = 22050
            val minBuf = AudioTrack.getMinBufferSize(
                sampleRate,
                AudioFormat.CHANNEL_OUT_MONO,
                AudioFormat.ENCODING_PCM_16BIT
            )
            val bufferSamples = max(2048, minBuf / 2)
            val track = AudioTrack.Builder()
                .setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                        .build()
                )
                .setAudioFormat(
                    AudioFormat.Builder()
                        .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                        .setSampleRate(sampleRate)
                        .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                        .build()
                )
                .setBufferSizeInBytes(bufferSamples * 2)
                .setTransferMode(AudioTrack.MODE_STREAM)
                .build()

            val pcm = ShortArray(bufferSamples)
            val rng = Random()
            var brown = 0.0
            var rainLp = 0.0
            var dropEnv = 0.0
            var sampleIdx = 0L

            try {
                track.play()
                while (playing && !Thread.currentThread().isInterrupted) {
                    for (i in pcm.indices) {
                        val white = rng.nextDouble() * 2.0 - 1.0
                        val sample = when (soundType) {
                            "brown_noise" -> {
                                brown = (brown + 0.025 * white) / 1.025
                                (brown * 3.2).coerceIn(-0.9, 0.9)
                            }
                            "rain" -> {
                                rainLp = rainLp * 0.85 + white * 0.15
                                if (rng.nextInt(1400) == 0) {
                                    dropEnv = 0.35
                                }
                                dropEnv *= 0.992
                                (rainLp * 0.55 + white * 0.06 + dropEnv * white * 0.4).coerceIn(-0.9, 0.9)
                            }
                            else -> {
                                // Warm Lo-Fi pad (A2-C3-E3-G3-B3 gentle chord + soft vinyl hiss)
                                val t = sampleIdx.toDouble() / sampleRate
                                val pad =
                                    0.18 * sin(2.0 * PI * 110.0 * t) +
                                        0.14 * sin(2.0 * PI * 164.81 * t) +
                                        0.12 * sin(2.0 * PI * 196.0 * t) +
                                        0.09 * sin(2.0 * PI * 246.94 * t)
                                val swell = 0.65 + 0.35 * sin(2.0 * PI * 0.12 * t)
                                brown = (brown + 0.015 * white) / 1.015
                                (pad * swell * 0.5 + brown * 0.12).coerceIn(-0.9, 0.9)
                            }
                        }
                        pcm[i] = (sample * Short.MAX_VALUE * 0.45).toInt().toShort()
                        sampleIdx++
                    }
                    track.write(pcm, 0, pcm.size)
                }
            } catch (_: Throwable) {
                // Clean exit on stop/interrupt
            } finally {
                runCatching {
                    track.pause()
                    track.flush()
                    track.release()
                }
            }
        }
    }

    companion object {
        private const val CHANNEL_ID = "timelock_monitor_channel"
        private const val NOTIFICATION_ID = 4091
        private const val POLL_INTERVAL_MS = 1000L
        private const val IDLE_SCREEN_OFF_POLL_MS = 5000L
        private const val USAGE_RECALIBRATION_INTERVAL_MS = 60_000L

        private const val EVENT_ACTIVITY_RESUMED = 1
        private const val EVENT_ACTIVITY_PAUSED = 2
        private const val EVENT_SCREEN_NON_INTERACTIVE = 16
        private const val EVENT_KEYGUARD_SHOWN = 17
        private const val EVENT_ACTIVITY_STOPPED = 23
        private const val EVENT_DEVICE_SHUTDOWN = 26

        private val IGNORED_SYSTEM_UI_PACKAGES = setOf(
            "com.android.systemui",
            "android",
            "com.android.permissioncontroller",
            "com.google.android.permissioncontroller"
        )

        private val POMODORO_ESSENTIAL_PACKAGES = setOf(
            // Phone / Dialer
            "com.google.android.dialer",
            "com.android.dialer",
            "com.samsung.android.dialer",
            "com.android.phone",
            "com.android.server.telecom",
            "com.android.incallui",
            // Contacts
            "com.google.android.contacts",
            "com.android.contacts",
            "com.miui.contacts",
            "com.samsung.android.app.contacts",
            "com.oplus.contacts",
            "com.oneplus.contacts",
            "com.asus.contacts",
            // Notes
            "com.google.android.keep",
            "com.miui.notes",
            "com.samsung.android.app.notes",
            "com.oneplus.note",
            "com.coloros.note",
            "com.vivo.notes",
            "com.asus.note",
            "com.microsoft.office.onenote",
            "com.evernote",
            "md.obsidian",
            "notion.id",
            "com.simplenote.android",
            "com.standardnotes",
            "com.automattic.simplenote",
            // Calculator
            "com.google.android.calculator",
            "com.android.calculator2",
            "com.miui.calculator",
            "com.sec.android.app.popupcalculator",
            "com.oneplus.calculator",
            "com.coloros.calculator",
            "com.vivo.calculator",
            // PDF Reader / Document Viewer
            "com.adobe.reader",
            "com.google.android.apps.pdfviewer",
            "com.google.android.apps.docs",
            "cn.wps.moffice_eng",
            "cn.wps.xiaomi.abroad.lite",
            "com.miui.document",
            "com.xodo.pdf.reader",
            "org.readera",
            "com.foxit.mobile.pdf.lite",
            "com.pdfreader.pdfviewer",
            "com.ilovepdf.www",
            "com.intsig.camscanner",
            "com.microsoft.office.officehubrow",
            // WhatsApp
            "com.whatsapp",
            "com.whatsapp.w4b"
        )
    }

    private fun isPomodoroEssentialAllowed(pkg: String, appName: String): Boolean {
        if (POMODORO_ESSENTIAL_PACKAGES.contains(pkg)) return true
        val pkgLower = pkg.lowercase(Locale.US)
        val labelLower = appName.lowercase(Locale.US)
        if (pkgLower.contains("pdf") || labelLower.contains("pdf")) return true
        return labelLower == "notes" ||
            labelLower == "note" ||
            labelLower == "calculator" ||
            labelLower == "contacts" ||
            labelLower == "phone" ||
            labelLower == "whatsapp"
    }

    private fun checkAndArmQuotaExhaustedGuard(nowMs: Long) {
        if (prefsStore.hasExhaustedQuotaToday(nowMs)) {
            return
        }
        val appExhausted = appLimits.any { rule ->
            rule.enabled &&
                rule.dailyLimitMinutes > 0 &&
                (usageTotalsMs[rule.packageName] ?: 0L) >= rule.dailyLimitMinutes * 60_000L
        }
        if (appExhausted) {
            prefsStore.markQuotaExhaustedToday(nowMs)
            return
        }
        val groupExhausted = appGroups.any { group ->
            group.enabled &&
                group.combinedDailyLimitMinutes > 0 &&
                group.packageNames.sumOf { usageTotalsMs[it] ?: 0L } >= group.combinedDailyLimitMinutes * 60_000L
        }
        if (groupExhausted) {
            prefsStore.markQuotaExhaustedToday(nowMs)
        }
    }
}
