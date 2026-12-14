package com.timelock.data

import android.content.Context
import android.content.SharedPreferences
import android.os.SystemClock
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import kotlin.math.abs
import kotlin.math.max

/**
 * Single source of truth in Android SharedPreferences so background Kotlin services
 * (BlockerForegroundService, SmartAccessibilityService, Receivers) can evaluate blocking rules,
 * schedules, strict mode state, and temporary unlocks even when the React Native JS engine is killed.
 */
class PrefsStore(context: Context) {

    private val appContext: Context = context.applicationContext
    private val prefs: SharedPreferences =
        appContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    init {
        ensureCleanDefaultsMigration()
    }

    data class SyncResult(
        val success: Boolean,
        val strictModeRejected: Boolean,
        val reason: String,
        val syncedAtMs: Long,
        val effectiveRulesJson: String
    )

    data class EmergencyBreakResult(
        val granted: Boolean,
        val expiresAtMs: Long,
        val remainingToday: Int,
        val reason: String
    )

    data class UnlockStats(
        val count: Int,
        val lastUnlockMs: Long,
        val dateKey: String
    )

    @Synchronized
    fun applyRulesBundleJson(
        rawJson: String,
        nowMs: Long = System.currentTimeMillis(),
        todayAppUsageMs: Map<String, Long> = emptyMap()
    ): SyncResult {
        val incoming = runCatching { JSONObject(rawJson) }.getOrNull()
            ?: return SyncResult(
                success = false,
                strictModeRejected = false,
                reason = "Invalid rules JSON payload",
                syncedAtMs = nowMs,
                effectiveRulesJson = getRulesBundleJson()
            )

        val currentRaw = getRulesBundleJson()
        val current = runCatching { JSONObject(currentRaw) }.getOrElse { JSONObject() }

        val runtimeViolation = detectRuntimeQuotaOrActiveScheduleViolation(
            current = current,
            incoming = incoming,
            nowMs = nowMs,
            todayAppUsageMs = todayAppUsageMs
        )
        if (runtimeViolation != null) {
            return SyncResult(
                success = false,
                strictModeRejected = true,
                reason = runtimeViolation,
                syncedAtMs = getLastRulesSyncMs(),
                effectiveRulesJson = currentRaw
            )
        }

        if (isStrictModeLocked(nowMs)) {
            val violation = detectStrictModeRelaxation(current, incoming, nowMs)
            if (violation != null) {
                return SyncResult(
                    success = false,
                    strictModeRejected = true,
                    reason = violation,
                    syncedAtMs = getLastRulesSyncMs(),
                    effectiveRulesJson = currentRaw
                )
            }
        }

        if (!isSundayUpdateWindowOpen(nowMs)) {
            val sundayViolation = detectSundayOnlyModificationViolation(current, incoming, nowMs)
            if (sundayViolation != null) {
                return SyncResult(
                    success = false,
                    strictModeRejected = true,
                    reason = sundayViolation,
                    syncedAtMs = getLastRulesSyncMs(),
                    effectiveRulesJson = currentRaw
                )
            }
        }

        val normalizedJson = incoming.toString()
        val editor = prefs.edit()
            .putString(KEY_RULES_BUNDLE_JSON, normalizedJson)
            .putLong(KEY_LAST_RULES_SYNC_MS, nowMs)

        updateConfiguredRuleFlags(current, incoming, editor, nowMs)

        // Materialize fast-access keys for 1-second polling & AccessibilityService hot paths
        incoming.optJSONObject("strictMode")?.let { strict ->
            val enabled = strict.optBoolean("enabled", false)
            val lockUntil = strict.optLong("lockUntilEpochMs", 0L)
            editor.putBoolean(KEY_STRICT_ENABLED, enabled)
            editor.putLong(KEY_STRICT_LOCK_UNTIL_MS, lockUntil)
            editor.putBoolean(KEY_STRICT_BLOCK_SPLIT_SCREEN, strict.optBoolean("blockSplitScreen", true))
            editor.putString(KEY_STRICT_CHALLENGE_TYPE, strict.optString("challengeType", "cooldown_and_phrase"))
        }

        incoming.optJSONObject("contentFilter")?.let { filter ->
            editor.putString(KEY_CONTENT_FILTER_JSON, filter.toString())
        }

        incoming.optJSONObject("whitelist")?.let { whitelist ->
            editor.putString(KEY_WHITELIST_JSON, whitelist.toString())
        }

        incoming.optJSONObject("bedtime")?.let { bedtime ->
            editor.putString(KEY_BEDTIME_JSON, bedtime.toString())
        }

        incoming.optJSONObject("examCountdown")?.let { exam ->
            editor.putString(KEY_EXAM_COUNTDOWN_JSON, exam.toString())
        }

        incoming.optJSONArray("appLimits")?.let { limits ->
            editor.putString(KEY_APP_LIMITS_JSON, limits.toString())
        }

        incoming.optJSONArray("appGroups")?.let { groups ->
            editor.putString(KEY_APP_GROUPS_JSON, groups.toString())
        }

        incoming.optJSONArray("schedules")?.let { schedules ->
            editor.putString(KEY_SCHEDULES_JSON, schedules.toString())
        }

        incoming.optJSONArray("geofences")?.let { geofences ->
            editor.putString(KEY_GEOFENCES_JSON, geofences.toString())
        }

        incoming.optJSONArray("wifiTriggers")?.let { wifi ->
            editor.putString(KEY_WIFI_TRIGGERS_JSON, wifi.toString())
        }

        incoming.optJSONObject("dailyGoal")?.let { goal ->
            editor.putInt(KEY_DAILY_GOAL_MINUTES, goal.optInt("targetMinutes", 240))
        }

        incoming.optJSONObject("pomodoro")?.let { pomo ->
            editor.putString(KEY_POMODORO_JSON, pomo.toString())
        }

        editor.apply()

        return SyncResult(
            success = true,
            strictModeRejected = false,
            reason = "Synced",
            syncedAtMs = nowMs,
            effectiveRulesJson = normalizedJson
        )
    }

    fun getRulesBundleJson(): String {
        return prefs.getString(KEY_RULES_BUNDLE_JSON, null) ?: defaultRulesJson()
    }

    fun getLastRulesSyncMs(): Long = prefs.getLong(KEY_LAST_RULES_SYNC_MS, 0L)

    fun isStrictModeLocked(nowMs: Long = System.currentTimeMillis()): Boolean {
        val enabled = prefs.getBoolean(KEY_STRICT_ENABLED, false)
        if (!enabled) return false
        val lockUntil = prefs.getLong(KEY_STRICT_LOCK_UNTIL_MS, 0L)
        if (lockUntil <= 0L) return true
        return nowMs < lockUntil
    }

    fun getStrictLockUntilMs(): Long = prefs.getLong(KEY_STRICT_LOCK_UNTIL_MS, 0L)

    fun isSplitScreenBlocked(): Boolean =
        prefs.getBoolean(KEY_STRICT_BLOCK_SPLIT_SCREEN, true)

    @Synchronized
    fun clearStrictMode(nowMs: Long = System.currentTimeMillis()) {
        val current = runCatching { JSONObject(getRulesBundleJson()) }.getOrElse { JSONObject() }
        val strict = current.optJSONObject("strictMode") ?: JSONObject()
        strict.put("enabled", false)
        strict.put("lockUntilEpochMs", 0L)
        current.put("strictMode", strict)

        prefs.edit()
            .putBoolean(KEY_STRICT_ENABLED, false)
            .putLong(KEY_STRICT_LOCK_UNTIL_MS, 0L)
            .putLong(KEY_STRICT_COOLDOWN_UNTIL_MS, 0L)
            .putLong(KEY_TAMPER_LOCK_UNTIL_MS, 0L)
            .putLong(KEY_TAMPER_OFFSET_MS, 0L)
            .putString(KEY_RULES_BUNDLE_JSON, current.toString())
            .putLong(KEY_LAST_RULES_SYNC_MS, nowMs)
            .apply()
    }

    @Synchronized
    fun startStrictModeCooldown(durationMs: Long = 15 * 60_000L, nowMs: Long = System.currentTimeMillis()): Long {
        val existing = prefs.getLong(KEY_STRICT_COOLDOWN_UNTIL_MS, 0L)
        if (existing > nowMs) {
            return existing
        }
        val target = nowMs + durationMs
        prefs.edit().putLong(KEY_STRICT_COOLDOWN_UNTIL_MS, target).apply()
        return target
    }

    fun getStrictModeCooldownUntilMs(): Long = prefs.getLong(KEY_STRICT_COOLDOWN_UNTIL_MS, 0L)

    /**
     * Grants a temporary Mindful Unlock session for [durationMinutes] (typically 5, 10, or 15 min).
     */
    @Synchronized
    fun grantTemporarySession(
        packageName: String,
        durationMinutes: Int,
        nowMs: Long = System.currentTimeMillis()
    ): Long {
        val clampedMinutes = durationMinutes.coerceIn(1, 30)
        val expiresAt = nowMs + clampedMinutes * 60_000L
        val map = getTempSessionsJsonObject()
        pruneExpiredSessions(map, nowMs)
        map.put(packageName, expiresAt)
        prefs.edit().putString(KEY_TEMP_SESSIONS_JSON, map.toString()).apply()
        return expiresAt
    }

    fun getTemporarySessionExpiryMs(packageName: String, nowMs: Long = System.currentTimeMillis()): Long {
        val map = getTempSessionsJsonObject()
        val expiresAt = map.optLong(packageName, 0L)
        return if (expiresAt > nowMs) expiresAt else 0L
    }

    @Synchronized
    fun revokeTemporarySession(packageName: String) {
        val map = getTempSessionsJsonObject()
        if (map.has(packageName)) {
            map.remove(packageName)
            prefs.edit().putString(KEY_TEMP_SESSIONS_JSON, map.toString()).apply()
        }
    }

    /**
     * One 5-minute emergency break per calendar day.
     */
    @Synchronized
    fun triggerEmergencyBreak(nowMs: Long = System.currentTimeMillis()): EmergencyBreakResult {
        val todayKey = todayDateKey(nowMs)
        val lastDate = prefs.getString(KEY_EMERGENCY_BREAK_DATE, "") ?: ""
        val activeUntil = prefs.getLong(KEY_EMERGENCY_BREAK_UNTIL_MS, 0L)

        if (activeUntil > nowMs) {
            return EmergencyBreakResult(
                granted = true,
                expiresAtMs = activeUntil,
                remainingToday = 0,
                reason = "Emergency break already active"
            )
        }

        if (lastDate == todayKey) {
            return EmergencyBreakResult(
                granted = false,
                expiresAtMs = 0L,
                remainingToday = 0,
                reason = "Daily 5-minute emergency break already used today"
            )
        }

        val expiresAt = nowMs + EMERGENCY_BREAK_DURATION_MS
        prefs.edit()
            .putString(KEY_EMERGENCY_BREAK_DATE, todayKey)
            .putLong(KEY_EMERGENCY_BREAK_UNTIL_MS, expiresAt)
            .apply()

        return EmergencyBreakResult(
            granted = true,
            expiresAtMs = expiresAt,
            remainingToday = 0,
            reason = "5-minute emergency break activated"
        )
    }

    fun isEmergencyBreakActive(nowMs: Long = System.currentTimeMillis()): Boolean {
        return prefs.getLong(KEY_EMERGENCY_BREAK_UNTIL_MS, 0L) > nowMs
    }

    fun getEmergencyBreakUntilMs(): Long = prefs.getLong(KEY_EMERGENCY_BREAK_UNTIL_MS, 0L)

    fun getRemainingEmergencyBreaksToday(nowMs: Long = System.currentTimeMillis()): Int {
        val todayKey = todayDateKey(nowMs)
        val lastDate = prefs.getString(KEY_EMERGENCY_BREAK_DATE, "") ?: ""
        return if (lastDate == todayKey) 0 else 1
    }

    @Synchronized
    fun incrementUnlockCount(nowMs: Long = System.currentTimeMillis()): UnlockStats {
        val todayKey = todayDateKey(nowMs)
        val storedKey = prefs.getString(KEY_UNLOCK_DATE_KEY, "") ?: ""
        val currentCount = if (storedKey == todayKey) prefs.getInt(KEY_UNLOCK_COUNT_TODAY, 0) else 0
        val nextCount = currentCount + 1
        prefs.edit()
            .putString(KEY_UNLOCK_DATE_KEY, todayKey)
            .putInt(KEY_UNLOCK_COUNT_TODAY, nextCount)
            .putLong(KEY_LAST_UNLOCK_MS, nowMs)
            .apply()
        return UnlockStats(nextCount, nowMs, todayKey)
    }

    fun getTodayUnlockStats(nowMs: Long = System.currentTimeMillis()): UnlockStats {
        val todayKey = todayDateKey(nowMs)
        val storedKey = prefs.getString(KEY_UNLOCK_DATE_KEY, "") ?: ""
        return if (storedKey == todayKey) {
            UnlockStats(
                count = prefs.getInt(KEY_UNLOCK_COUNT_TODAY, 0),
                lastUnlockMs = prefs.getLong(KEY_LAST_UNLOCK_MS, 0L),
                dateKey = todayKey
            )
        } else {
            UnlockStats(0, 0L, todayKey)
        }
    }

    @Synchronized
    fun updateTimeCheckpoint(
        wallClockMs: Long = System.currentTimeMillis(),
        elapsedRealtimeMs: Long = SystemClock.elapsedRealtime()
    ) {
        prefs.edit()
            .putLong(KEY_LAST_WALL_CLOCK_MS, wallClockMs)
            .putLong(KEY_LAST_ELAPSED_REALTIME_MS, elapsedRealtimeMs)
            .apply()
    }

    /**
     * Compares wall-clock advancement against monotonic elapsedRealtime to detect system clock manipulation.
     */
    @Synchronized
    fun checkAndRecordTimeTampering(
        wallClockMs: Long = System.currentTimeMillis(),
        elapsedRealtimeMs: Long = SystemClock.elapsedRealtime()
    ): Boolean {
        val prevWall = prefs.getLong(KEY_LAST_WALL_CLOCK_MS, 0L)
        val prevElapsed = prefs.getLong(KEY_LAST_ELAPSED_REALTIME_MS, 0L)
        if (prevWall <= 0L || prevElapsed <= 0L || elapsedRealtimeMs < prevElapsed) {
            updateTimeCheckpoint(wallClockMs, elapsedRealtimeMs)
            return false
        }

        val elapsedDelta = elapsedRealtimeMs - prevElapsed
        if (elapsedDelta > MAX_TAMPER_CHECKPOINT_GAP_MS) {
            updateTimeCheckpoint(wallClockMs, elapsedRealtimeMs)
            return false
        }

        val expectedWall = prevWall + elapsedDelta
        val driftMs = abs(wallClockMs - expectedWall)
        val tampered = driftMs > TIME_DRIFT_TOLERANCE_MS
        if (tampered) {
            // Flag tamper guard for 24 hours so resetting date cannot clear daily limits
            prefs.edit()
                .putLong(KEY_TAMPER_LOCK_UNTIL_MS, wallClockMs + 24 * 3600_000L)
                .putLong(KEY_TAMPER_OFFSET_MS, wallClockMs - expectedWall)
                .apply()
        }
        updateTimeCheckpoint(wallClockMs, elapsedRealtimeMs)
        return tampered
    }

    fun isTimeTamperPenaltyActive(nowMs: Long = System.currentTimeMillis()): Boolean {
        return prefs.getLong(KEY_TAMPER_LOCK_UNTIL_MS, 0L) > nowMs
    }

    fun isSundayUpdateWindowOpen(nowMs: Long = System.currentTimeMillis()): Boolean {
        return isSundayPre4AmWindow(nowMs) && !isTimeTamperPenaltyActive(nowMs)
    }

    @Synchronized
    fun markQuotaExhaustedToday(nowMs: Long = System.currentTimeMillis()) {
        val todayKey = todayDateKey(nowMs)
        val storedKey = prefs.getString(KEY_QUOTA_EXHAUSTED_DATE_KEY, "") ?: ""
        val alreadyArmed = prefs.getBoolean(KEY_UNINSTALL_GUARD_ARMED, false)
        if (storedKey == todayKey && alreadyArmed) return
        prefs.edit()
            .putString(KEY_QUOTA_EXHAUSTED_DATE_KEY, todayKey)
            .putBoolean(KEY_UNINSTALL_GUARD_ARMED, true)
            .apply()
    }

    fun hasExhaustedQuotaToday(nowMs: Long = System.currentTimeMillis()): Boolean {
        val todayKey = todayDateKey(nowMs)
        if ((prefs.getString(KEY_QUOTA_EXHAUSTED_DATE_KEY, "") ?: "") == todayKey) {
            return true
        }
        val cf = runCatching { JSONObject(getContentFilterJson()) }.getOrNull() ?: return false
        val (reelsSec, shortsSec, spotlightSec) = getShortVideoUsageTodaySeconds(nowMs)
        val reelsLimit = cf.optInt("reelsLimitMinutes", 0)
        val shortsLimit = cf.optInt("shortsLimitMinutes", 0)
        val spotlightLimit = cf.optInt("spotlightLimitMinutes", 0)
        return (cf.optBoolean("blockReels", false) && reelsLimit > 0 && reelsSec >= reelsLimit * 60) ||
            (cf.optBoolean("blockShorts", false) && shortsLimit > 0 && shortsSec >= shortsLimit * 60) ||
            (cf.optBoolean("blockSpotlight", false) && spotlightLimit > 0 && spotlightSec >= spotlightLimit * 60)
    }

    @Synchronized
    fun isUninstallGuardActive(nowMs: Long = System.currentTimeMillis()): Boolean {
        if (isStrictModeLocked(nowMs) || isTimeTamperPenaltyActive(nowMs)) {
            return true
        }
        if (isSundayPre4AmWindow(nowMs)) {
            if (prefs.getBoolean(KEY_UNINSTALL_GUARD_ARMED, false)) {
                prefs.edit().putBoolean(KEY_UNINSTALL_GUARD_ARMED, false).apply()
            }
            return false
        }
        return prefs.getBoolean(KEY_UNINSTALL_GUARD_ARMED, false) || hasExhaustedQuotaToday(nowMs)
    }

    fun hasAnyConfiguredRules(): Boolean {
        val scheduleLock = prefs.getBoolean(KEY_BEDTIME_CONFIGURED, false) ||
            prefs.getBoolean(KEY_BEDTIME_TIMES_CONFIGURED, false) ||
            prefs.getBoolean(KEY_REELS_CONFIGURED, false) ||
            prefs.getBoolean(KEY_SHORTS_CONFIGURED, false) ||
            prefs.getBoolean(KEY_SPOTLIGHT_CONFIGURED, false) ||
            prefs.getBoolean(KEY_GOAL_CONFIGURED, false)
        if (scheduleLock) {
            return true
        }
        val cf = runCatching { JSONObject(getContentFilterJson()) }.getOrNull()
        if (cf?.optBoolean("browserBlockerEnabled", false) == true) return true
        val limits = runCatching { JSONArray(getAppLimitsJson()) }.getOrNull()
        if (limits != null && limits.length() > 0) return true
        val groups = runCatching { JSONArray(getAppGroupsJson()) }.getOrNull()
        if (groups != null && groups.length() > 0) return true
        val schedules = runCatching { JSONArray(getSchedulesJson()) }.getOrNull()
        if (schedules != null && schedules.length() > 0) return true
        val bedtime = runCatching { JSONObject(getBedtimeJson()) }.getOrNull()
        return bedtime?.optBoolean("enabled", false) == true
    }

    fun isBedtimeConfigured(): Boolean {
        if (prefs.getBoolean(KEY_BEDTIME_CONFIGURED, false)) return true
        val bedtime = runCatching { JSONObject(getBedtimeJson()) }.getOrNull()
        return bedtime?.optBoolean("enabled", false) == true
    }

    fun isBedtimeTimesConfigured(): Boolean {
        if (prefs.getBoolean(KEY_BEDTIME_TIMES_CONFIGURED, false)) return true
        return isBedtimeConfigured()
    }

    fun isShortCategoryConfigured(category: String): Boolean {
        val cf = runCatching { JSONObject(getContentFilterJson()) }.getOrNull()
        return when (category) {
            "reels" -> prefs.getBoolean(KEY_REELS_CONFIGURED, false) ||
                (cf?.optInt("reelsLimitMinutes", 0) ?: 0) > 0 ||
                cf?.optBoolean("blockReels", true) == false
            "shorts" -> prefs.getBoolean(KEY_SHORTS_CONFIGURED, false) ||
                (cf?.optInt("shortsLimitMinutes", 0) ?: 0) > 0 ||
                cf?.optBoolean("blockShorts", true) == false
            "spotlight" -> prefs.getBoolean(KEY_SPOTLIGHT_CONFIGURED, false) ||
                (cf?.optInt("spotlightLimitMinutes", 0) ?: 0) > 0 ||
                cf?.optBoolean("blockSpotlight", true) == false
            else -> false
        }
    }

    fun isDailyGoalConfigured(): Boolean {
        if (prefs.getBoolean(KEY_GOAL_CONFIGURED, false)) return true
        return prefs.getInt(KEY_DAILY_GOAL_MINUTES, 240) != 240
    }

    @Synchronized
    fun setActiveContextTrigger(profileId: String?, reason: String?) {
        prefs.edit()
            .putString(KEY_ACTIVE_CONTEXT_PROFILE_ID, profileId ?: "")
            .putString(KEY_ACTIVE_CONTEXT_REASON, reason ?: "")
            .apply()
    }

    fun getActiveContextProfileId(): String =
        prefs.getString(KEY_ACTIVE_CONTEXT_PROFILE_ID, "") ?: ""

    fun getActiveContextReason(): String =
        prefs.getString(KEY_ACTIVE_CONTEXT_REASON, "") ?: ""

    fun getDailyStudySummary(nowMs: Long = System.currentTimeMillis()): Pair<Int, Int> {
        val todayKey = todayDateKey(nowMs)
        val storedDate = prefs.getString(KEY_STUDY_DATE_KEY, "") ?: ""
        val minutesToday = if (storedDate == todayKey) prefs.getInt(KEY_STUDY_MINUTES_TODAY, 0) else 0
        val streak = prefs.getInt(KEY_STUDY_STREAK_DAYS, 0)
        return minutesToday to streak
    }

    @Synchronized
    fun addStudyMinutesToday(minutes: Int, nowMs: Long = System.currentTimeMillis()) {
        if (minutes <= 0) return
        val todayKey = todayDateKey(nowMs)
        val yesterdayKey = todayDateKey(nowMs - 24 * 3600_000L)
        val storedDate = prefs.getString(KEY_STUDY_DATE_KEY, "") ?: ""
        val prevMinutes = if (storedDate == todayKey) prefs.getInt(KEY_STUDY_MINUTES_TODAY, 0) else 0
        val nextMinutes = prevMinutes + minutes

        val goalMinutes = prefs.getInt(KEY_DAILY_GOAL_MINUTES, 240)
        var streak = prefs.getInt(KEY_STUDY_STREAK_DAYS, 0)
        val lastGoalMetDate = prefs.getString(KEY_LAST_STREAK_DATE_KEY, "") ?: ""

        if (nextMinutes >= goalMinutes && lastGoalMetDate != todayKey) {
            streak = if (lastGoalMetDate == yesterdayKey) streak + 1 else 1
            prefs.edit()
                .putInt(KEY_STUDY_STREAK_DAYS, streak)
                .putString(KEY_LAST_STREAK_DATE_KEY, todayKey)
                .apply()
        }

        prefs.edit()
            .putString(KEY_STUDY_DATE_KEY, todayKey)
            .putInt(KEY_STUDY_MINUTES_TODAY, nextMinutes)
            .apply()
    }

    fun getMonitoringEnabled(): Boolean = prefs.getBoolean(KEY_MONITORING_ENABLED, false)

    fun setMonitoringEnabled(enabled: Boolean) {
        prefs.edit().putBoolean(KEY_MONITORING_ENABLED, enabled).apply()
    }

    @Synchronized
    fun addShortVideoUsageMs(
        category: String,
        deltaMs: Long,
        nowMs: Long = System.currentTimeMillis()
    ): Long {
        val todayKey = todayDateKey(nowMs)
        val storedKey = prefs.getString(KEY_SHORT_VIDEO_DATE_KEY, "") ?: ""
        val editor = prefs.edit()
        var reelsMs = if (storedKey == todayKey) prefs.getLong(KEY_REELS_USED_MS_TODAY, 0L) else 0L
        var shortsMs = if (storedKey == todayKey) prefs.getLong(KEY_SHORTS_USED_MS_TODAY, 0L) else 0L
        var spotlightMs = if (storedKey == todayKey) prefs.getLong(KEY_SPOTLIGHT_USED_MS_TODAY, 0L) else 0L

        val safeDelta = max(0L, deltaMs)
        val updated = when (category) {
            "reels" -> {
                reelsMs += safeDelta
                reelsMs
            }
            "shorts" -> {
                shortsMs += safeDelta
                shortsMs
            }
            "spotlight" -> {
                spotlightMs += safeDelta
                spotlightMs
            }
            else -> 0L
        }

        editor.putString(KEY_SHORT_VIDEO_DATE_KEY, todayKey)
            .putLong(KEY_REELS_USED_MS_TODAY, reelsMs)
            .putLong(KEY_SHORTS_USED_MS_TODAY, shortsMs)
            .putLong(KEY_SPOTLIGHT_USED_MS_TODAY, spotlightMs)
            .apply()
        return updated
    }

    fun getShortVideoUsageMs(category: String, nowMs: Long = System.currentTimeMillis()): Long {
        val todayKey = todayDateKey(nowMs)
        val storedKey = prefs.getString(KEY_SHORT_VIDEO_DATE_KEY, "") ?: ""
        if (storedKey != todayKey) return 0L
        return when (category) {
            "reels" -> prefs.getLong(KEY_REELS_USED_MS_TODAY, 0L)
            "shorts" -> prefs.getLong(KEY_SHORTS_USED_MS_TODAY, 0L)
            "spotlight" -> prefs.getLong(KEY_SPOTLIGHT_USED_MS_TODAY, 0L)
            else -> 0L
        }
    }

    fun getShortVideoUsageTodaySeconds(nowMs: Long = System.currentTimeMillis()): Triple<Int, Int, Int> {
        val todayKey = todayDateKey(nowMs)
        val storedKey = prefs.getString(KEY_SHORT_VIDEO_DATE_KEY, "") ?: ""
        if (storedKey != todayKey) return Triple(0, 0, 0)
        return Triple(
            (prefs.getLong(KEY_REELS_USED_MS_TODAY, 0L) / 1000L).toInt(),
            (prefs.getLong(KEY_SHORTS_USED_MS_TODAY, 0L) / 1000L).toInt(),
            (prefs.getLong(KEY_SPOTLIGHT_USED_MS_TODAY, 0L) / 1000L).toInt()
        )
    }

    fun getAppLimitsJson(): String = prefs.getString(KEY_APP_LIMITS_JSON, "[]") ?: "[]"
    fun getAppGroupsJson(): String = prefs.getString(KEY_APP_GROUPS_JSON, "[]") ?: "[]"
    fun getSchedulesJson(): String = prefs.getString(KEY_SCHEDULES_JSON, "[]") ?: "[]"
    fun getWhitelistJson(): String = prefs.getString(KEY_WHITELIST_JSON, "{}") ?: "{}"
    fun getBedtimeJson(): String = prefs.getString(KEY_BEDTIME_JSON, "{}") ?: "{}"
    fun getContentFilterJson(): String = prefs.getString(KEY_CONTENT_FILTER_JSON, "{}") ?: "{}"
    fun getExamCountdownJson(): String = prefs.getString(KEY_EXAM_COUNTDOWN_JSON, "{}") ?: "{}"
    fun getGeofencesJson(): String = prefs.getString(KEY_GEOFENCES_JSON, "[]") ?: "[]"
    fun getWifiTriggersJson(): String = prefs.getString(KEY_WIFI_TRIGGERS_JSON, "[]") ?: "[]"
    fun getPomodoroJson(): String = prefs.getString(KEY_POMODORO_JSON, "{}") ?: "{}"

    private fun getTempSessionsJsonObject(): JSONObject {
        val raw = prefs.getString(KEY_TEMP_SESSIONS_JSON, null) ?: return JSONObject()
        return runCatching { JSONObject(raw) }.getOrElse { JSONObject() }
    }

    private fun pruneExpiredSessions(map: JSONObject, nowMs: Long) {
        val keys = map.keys().asSequence().toList()
        for (key in keys) {
            if (map.optLong(key, 0L) <= nowMs) {
                map.remove(key)
            }
        }
    }

    /**
     * Always locks modifications when:
     * 1. An App Limit or App Group quota for today is already exhausted
     * 2. A Focus Schedule is currently running right now
     * 3. Reels / Shorts / Spotlight daily watch quota is already completed today
     */
    private fun detectRuntimeQuotaOrActiveScheduleViolation(
        current: JSONObject,
        incoming: JSONObject,
        nowMs: Long,
        todayAppUsageMs: Map<String, Long>
    ): String? {
        // 1. Exhausted daily individual app limits
        val curLimitsMap = indexLimitsByPackage(current.optJSONArray("appLimits"))
        val incLimitsMap = indexLimitsByPackage(incoming.optJSONArray("appLimits"))
        for ((pkg, curLimitObj) in curLimitsMap) {
            if (!curLimitObj.optBoolean("enabled", true)) continue
            val curLimitMin = curLimitObj.optInt("dailyLimitMinutes", 0)
            val usedMs = todayAppUsageMs[pkg] ?: 0L
            if (curLimitMin > 0 && usedMs >= curLimitMin * 60_000L) {
                markQuotaExhaustedToday(nowMs)
                val label = curLimitObj.optString("appName", pkg)
                val incLimitObj = incLimitsMap[pkg]
                    ?: return "Daily limit for $label (${curLimitMin}m) is already used up today — locked until tomorrow."
                if (!incLimitObj.optBoolean("enabled", true)) {
                    return "Daily limit for $label is already used up today — cannot disable until tomorrow."
                }
                val incLimitMin = incLimitObj.optInt("dailyLimitMinutes", 0)
                if (incLimitMin > curLimitMin) {
                    return "Daily limit for $label (${curLimitMin}m) is reached today — cannot increase until tomorrow."
                }
            }
        }

        // 2. Exhausted combined app groups
        val curGroupsMap = indexById(current.optJSONArray("appGroups"))
        val incGroupsMap = indexById(incoming.optJSONArray("appGroups"))
        for ((id, curGroupObj) in curGroupsMap) {
            if (!curGroupObj.optBoolean("enabled", true)) continue
            val curLimitMin = curGroupObj.optInt("combinedDailyLimitMinutes", 0)
            val curPkgs = jsonArrayStringSet(curGroupObj.optJSONArray("packageNames"))
            val groupUsedMs = curPkgs.sumOf { todayAppUsageMs[it] ?: 0L }
            if (curLimitMin > 0 && groupUsedMs >= curLimitMin * 60_000L) {
                markQuotaExhaustedToday(nowMs)
                val groupName = curGroupObj.optString("name", "Bundle")
                val incGroupObj = incGroupsMap[id]
                    ?: return "Bundle '$groupName' daily limit (${curLimitMin}m) is reached today — cannot delete until tomorrow."
                if (!incGroupObj.optBoolean("enabled", true)) {
                    return "Bundle '$groupName' daily limit is reached today — cannot disable until tomorrow."
                }
                if (incGroupObj.optInt("combinedDailyLimitMinutes", 0) > curLimitMin) {
                    return "Bundle '$groupName' daily limit (${curLimitMin}m) is reached today — cannot extend until tomorrow."
                }
                val incPkgs = jsonArrayStringSet(incGroupObj.optJSONArray("packageNames"))
                if (!incPkgs.containsAll(curPkgs)) {
                    return "Bundle '$groupName' daily limit is reached today — cannot remove apps until tomorrow."
                }
            }
        }

        // 3. Active focus schedules cannot be deleted, disabled, weakened, or shortened while running
        val activeContextId = getActiveContextProfileId()
        val curSchedules = indexById(current.optJSONArray("schedules"))
        val incSchedules = indexById(incoming.optJSONArray("schedules"))
        for ((id, curSched) in curSchedules) {
            if (!curSched.optBoolean("enabled", true)) continue
            val activeNow = isScheduleActiveAt(curSched, nowMs) ||
                (activeContextId.isNotEmpty() && activeContextId == id)
            if (activeNow) {
                val name = curSched.optString("name", "Schedule")
                val incSched = incSchedules[id]
                    ?: return "Schedule '$name' is currently active — cannot delete until the scheduled time ends."
                if (!incSched.optBoolean("enabled", true)) {
                    return "Schedule '$name' is currently active — cannot turn off until it ends."
                }
                if (curSched.optString("mode") == "whitelist_only" &&
                    incSched.optString("mode") != "whitelist_only"
                ) {
                    return "Schedule '$name' is currently active — cannot switch away from Block All Non-Essential mode until it ends."
                }
                if (!sameScheduleWindow(curSched, incSched)) {
                    return "Schedule '$name' is currently active — schedule hours and days cannot be changed until it ends."
                }
            }
        }

        // 4. Short-video (Reels, Shorts, Spotlight) quota completed today locks further edits until tomorrow
        val curFilter = current.optJSONObject("contentFilter")
        val incFilter = incoming.optJSONObject("contentFilter")
        if (curFilter != null) {
            val (reelsUsedSec, shortsUsedSec, spotlightUsedSec) = getShortVideoUsageTodaySeconds(nowMs)
            val targets = listOf(
                ShortVideoCheck("blockReels", "reelsLimitMinutes", reelsUsedSec, "Instagram Reels"),
                ShortVideoCheck("blockShorts", "shortsLimitMinutes", shortsUsedSec, "YouTube Shorts"),
                ShortVideoCheck("blockSpotlight", "spotlightLimitMinutes", spotlightUsedSec, "Snapchat Spotlight")
            )
            for (t in targets) {
                if (!curFilter.optBoolean(t.enabledKey, false)) continue
                val curLimitMin = curFilter.optInt(t.limitKey, 0)
                if (curLimitMin > 0 && t.usedSeconds >= curLimitMin * 60) {
                    markQuotaExhaustedToday(nowMs)
                    if (incFilter == null || !incFilter.optBoolean(t.enabledKey, false)) {
                        return "${t.label} watch limit (${curLimitMin}m) is complete today — cannot turn off until tomorrow."
                    }
                    if (incFilter.optInt(t.limitKey, 0) > curLimitMin) {
                        return "${t.label} watch limit (${curLimitMin}m) is complete today — cannot increase until tomorrow."
                    }
                }
            }
        }

        // 5. Sleep & Morning Guard (Bedtime & Wind-Down) cannot be disabled or edited while actively running
        val curBedtime = current.optJSONObject("bedtime")
        val incBedtime = incoming.optJSONObject("bedtime")
        if (curBedtime != null &&
            curBedtime.optBoolean("enabled", false) &&
            isBedtimeActiveAt(curBedtime, nowMs) &&
            !isSundayUpdateWindowOpen(nowMs)
        ) {
            if (incBedtime == null || !incBedtime.optBoolean("enabled", false)) {
                return "Sleep & Morning Guard is actively running right now — cannot turn off until it ends."
            }
            if (!sameBedtimeWindow(curBedtime, incBedtime)) {
                return "Sleep & Morning Guard is actively running right now — sleep/wake times cannot be changed until it ends."
            }
        }

        return null
    }

    /**
     * Enforces weekly rule modification window: once App Limits, App Groups, Short-Video Quotas,
     * Schedules, Sleep & Morning Guard, or Daily Study Goal are set, updates/removals are permitted
     * ONLY on Sunday mornings before 4:00 AM (00:00–03:59) without clock tampering.
     */
    private fun detectSundayOnlyModificationViolation(
        current: JSONObject,
        incoming: JSONObject,
        nowMs: Long
    ): String? {
        // 1. Existing individual app limits (adding a brand-new limit stays permitted)
        val curLimitsMap = indexLimitsByPackage(current.optJSONArray("appLimits"))
        val incLimitsMap = indexLimitsByPackage(incoming.optJSONArray("appLimits"))
        for ((pkg, curLimitObj) in curLimitsMap) {
            val label = curLimitObj.optString("appName", pkg)
            val incLimitObj = incLimitsMap[pkg]
                ?: return "Daily limit for $label can only be removed on Sunday before 4:00 AM."
            if (incLimitObj.optBoolean("enabled", true) != curLimitObj.optBoolean("enabled", true)) {
                return "Daily limit for $label can only be turned ON/OFF on Sunday before 4:00 AM."
            }
            if (incLimitObj.optInt("dailyLimitMinutes", 0) != curLimitObj.optInt("dailyLimitMinutes", 0)) {
                return "Daily limit for $label is locked — updates are only permitted on Sunday before 4:00 AM."
            }
        }

        // 2. Existing combined app groups
        val curGroupsMap = indexById(current.optJSONArray("appGroups"))
        val incGroupsMap = indexById(incoming.optJSONArray("appGroups"))
        for ((id, curGroupObj) in curGroupsMap) {
            val groupName = curGroupObj.optString("name", "Bundle")
            val incGroupObj = incGroupsMap[id]
                ?: return "App bundle '$groupName' can only be removed on Sunday before 4:00 AM."
            if (incGroupObj.optBoolean("enabled", true) != curGroupObj.optBoolean("enabled", true) ||
                incGroupObj.optInt("combinedDailyLimitMinutes", 0) != curGroupObj.optInt("combinedDailyLimitMinutes", 0) ||
                incGroupObj.optString("name", "") != curGroupObj.optString("name", "") ||
                jsonArrayStringSet(incGroupObj.optJSONArray("packageNames")) != jsonArrayStringSet(curGroupObj.optJSONArray("packageNames"))
            ) {
                return "App bundle '$groupName' is locked — updates are only permitted on Sunday before 4:00 AM."
            }
        }

        // 3. Existing focus schedules
        val curSchedules = indexById(current.optJSONArray("schedules"))
        val incSchedules = indexById(incoming.optJSONArray("schedules"))
        for ((id, curSched) in curSchedules) {
            val name = curSched.optString("name", "Schedule")
            val incSched = incSchedules[id]
                ?: return "Schedule '$name' can only be deleted on Sunday before 4:00 AM."
            if (incSched.optBoolean("enabled", true) != curSched.optBoolean("enabled", true) ||
                incSched.optString("mode", "block_selected") != curSched.optString("mode", "block_selected") ||
                !sameScheduleWindow(curSched, incSched)
            ) {
                return "Schedule '$name' is locked — updates are only permitted on Sunday before 4:00 AM."
            }
        }

        // 4. Short-video quotas (Reels / Shorts / Spotlight) once set
        val curFilter = current.optJSONObject("contentFilter")
        val incFilter = incoming.optJSONObject("contentFilter")
        if (curFilter != null && incFilter != null) {
            val shortChecks = listOf(
                Triple("reels", "blockReels" to "reelsLimitMinutes", "Instagram Reels"),
                Triple("shorts", "blockShorts" to "shortsLimitMinutes", "YouTube Shorts"),
                Triple("spotlight", "blockSpotlight" to "spotlightLimitMinutes", "Snapchat Spotlight")
            )
            for ((cat, keys, label) in shortChecks) {
                if (!isShortCategoryConfigured(cat)) continue
                val (enabledKey, limitKey) = keys
                if (incFilter.optBoolean(enabledKey, true) != curFilter.optBoolean(enabledKey, true) ||
                    incFilter.optInt(limitKey, 0) != curFilter.optInt(limitKey, 0)
                ) {
                    return "$label limit is locked — updates are only permitted on Sunday before 4:00 AM."
                }
            }
        }

        // 5. Sleep & Morning Guard once configured/enabled
        val curBedtime = current.optJSONObject("bedtime")
        val incBedtime = incoming.optJSONObject("bedtime")
        if (curBedtime != null && incBedtime != null) {
            if (isBedtimeConfigured() &&
                incBedtime.optBoolean("enabled", false) != curBedtime.optBoolean("enabled", false)
            ) {
                return "Sleep & Morning Guard ON/OFF can only be changed on Sunday before 4:00 AM."
            }
            if (isBedtimeTimesConfigured() && !sameBedtimeWindow(curBedtime, incBedtime)) {
                return "Sleep & Morning Guard times are locked — updates are only permitted on Sunday before 4:00 AM."
            }
        }

        // 6. Daily Study Goal once set
        val curGoal = current.optJSONObject("dailyGoal")?.optInt("targetMinutes", 240) ?: 240
        val incGoal = incoming.optJSONObject("dailyGoal")?.optInt("targetMinutes", 240) ?: 240
        if (isDailyGoalConfigured() && incGoal != curGoal) {
            return "Daily Study Goal is locked — updates are only permitted on Sunday before 4:00 AM."
        }

        // 7. Whitelist additions (adding any app to whitelist is permitted ONLY on Sunday before 4:00 AM)
        if (prefs.contains(KEY_RULES_BUNDLE_JSON)) {
            val curWhitelistPkgs = jsonArrayStringSet(
                current.optJSONObject("whitelist")?.optJSONArray("whitelistedPackages")
            )
            val incWhitelistPkgs = jsonArrayStringSet(
                incoming.optJSONObject("whitelist")?.optJSONArray("whitelistedPackages")
            )
            if ((incWhitelistPkgs - curWhitelistPkgs).isNotEmpty()) {
                return "Adding apps to Whitelist is permitted only on Sunday before 4:00 AM."
            }
        }

        // 8. Website & URL blocking: adding domains/keywords is allowed anytime; removing or disabling is ONLY Sunday before 4:00 AM
        if (curFilter != null && incFilter != null && prefs.contains(KEY_RULES_BUNDLE_JSON)) {
            if (curFilter.optBoolean("browserBlockerEnabled", false) &&
                !incFilter.optBoolean("browserBlockerEnabled", false)
            ) {
                return "Turning off Website Blocking is permitted only on Sunday before 4:00 AM."
            }
            val curDomains = jsonArrayStringSet(curFilter.optJSONArray("blockedDomains"))
            val incDomains = jsonArrayStringSet(incFilter.optJSONArray("blockedDomains"))
            if ((curDomains - incDomains).isNotEmpty()) {
                return "Removing blocked websites is permitted only on Sunday before 4:00 AM."
            }
            val curBlockedKw = jsonArrayStringSet(curFilter.optJSONArray("blockedKeywords"))
            val incBlockedKw = jsonArrayStringSet(incFilter.optJSONArray("blockedKeywords"))
            if ((curBlockedKw - incBlockedKw).isNotEmpty()) {
                return "Removing blocked URL keywords is permitted only on Sunday before 4:00 AM."
            }
        }

        return null
    }

    private fun updateConfiguredRuleFlags(
        current: JSONObject,
        incoming: JSONObject,
        editor: SharedPreferences.Editor,
        nowMs: Long
    ) {
        val sundayOpen = isSundayUpdateWindowOpen(nowMs)

        val curFilter = current.optJSONObject("contentFilter")
        val incFilter = incoming.optJSONObject("contentFilter")
        if (incFilter != null) {
            val shortMap = listOf(
                ShortConfigKeys(KEY_REELS_CONFIGURED, "blockReels", "reelsLimitMinutes", "reelsRuleCommitted"),
                ShortConfigKeys(KEY_SHORTS_CONFIGURED, "blockShorts", "shortsLimitMinutes", "shortsRuleCommitted"),
                ShortConfigKeys(KEY_SPOTLIGHT_CONFIGURED, "blockSpotlight", "spotlightLimitMinutes", "spotlightRuleCommitted")
            )
            for (cfg in shortMap) {
                val incEnabled = incFilter.optBoolean(cfg.enabledKey, true)
                val incLimit = incFilter.optInt(cfg.limitKey, 0)
                val incCommitted = incFilter.optBoolean(cfg.committedKey, false)
                val curEnabled = curFilter?.optBoolean(cfg.enabledKey, true) ?: true
                val curLimit = curFilter?.optInt(cfg.limitKey, 0) ?: 0
                if (sundayOpen && incEnabled && incLimit == 0 && !incCommitted) {
                    editor.putBoolean(cfg.prefKey, false)
                } else if (incCommitted || incLimit > 0 || !incEnabled || incLimit != curLimit || incEnabled != curEnabled) {
                    editor.putBoolean(cfg.prefKey, true)
                }
            }
        }

        val curBedtime = current.optJSONObject("bedtime")
        val incBedtime = incoming.optJSONObject("bedtime")
        if (incBedtime != null) {
            val incEnabled = incBedtime.optBoolean("enabled", false)
            if (sundayOpen && !incEnabled) {
                editor.putBoolean(KEY_BEDTIME_CONFIGURED, false)
                if (curBedtime == null || sameBedtimeWindow(curBedtime, incBedtime)) {
                    editor.putBoolean(KEY_BEDTIME_TIMES_CONFIGURED, false)
                }
            } else {
                if (incEnabled) {
                    editor.putBoolean(KEY_BEDTIME_CONFIGURED, true)
                    editor.putBoolean(KEY_BEDTIME_TIMES_CONFIGURED, true)
                } else if (curBedtime != null && !sameBedtimeWindow(curBedtime, incBedtime)) {
                    editor.putBoolean(KEY_BEDTIME_TIMES_CONFIGURED, true)
                }
            }
        }

        val curGoal = current.optJSONObject("dailyGoal")?.optInt("targetMinutes", 240) ?: 240
        val incGoal = incoming.optJSONObject("dailyGoal")?.optInt("targetMinutes", 240) ?: 240
        if (incGoal != curGoal || incGoal != 240) {
            editor.putBoolean(KEY_GOAL_CONFIGURED, !sundayOpen || incGoal != 240)
        }
    }

    /**
     * Prevents relaxing or deleting active limits, schedules, filters, or Strict Mode while locked.
     * Stricter edits (adding limits, lowering daily cap minutes, adding blocked domains) remain allowed.
     */
    private fun detectStrictModeRelaxation(
        current: JSONObject,
        incoming: JSONObject,
        nowMs: Long
    ): String? {
        val curStrict = current.optJSONObject("strictMode")
        val incStrict = incoming.optJSONObject("strictMode")
        if (curStrict != null && curStrict.optBoolean("enabled", false)) {
            val curLockUntil = curStrict.optLong("lockUntilEpochMs", 0L)
            if (incStrict == null || !incStrict.optBoolean("enabled", false)) {
                return "Strict Mode cannot be disabled while active"
            }
            val incLockUntil = incStrict.optLong("lockUntilEpochMs", 0L)
            if (curLockUntil > nowMs && incLockUntil < curLockUntil) {
                return "Strict Mode lock timer cannot be shortened"
            }
        }

        // Prevent increasing daily limit minutes or deleting active app limits
        val curLimitsMap = indexLimitsByPackage(current.optJSONArray("appLimits"))
        val incLimitsMap = indexLimitsByPackage(incoming.optJSONArray("appLimits"))
        for ((pkg, curLimitObj) in curLimitsMap) {
            if (!curLimitObj.optBoolean("enabled", true)) continue
            val incLimitObj = incLimitsMap[pkg]
                ?: return "Cannot remove limit for $pkg while Strict Mode is active"
            if (!incLimitObj.optBoolean("enabled", true)) {
                return "Cannot disable limit for $pkg while Strict Mode is active"
            }
            val curMinutes = curLimitObj.optInt("dailyLimitMinutes", 0)
            val incMinutes = incLimitObj.optInt("dailyLimitMinutes", 0)
            if (incMinutes > curMinutes) {
                return "Cannot increase daily limit for $pkg while Strict Mode is active"
            }
        }

        // Prevent disabling active schedules
        val curSchedules = indexById(current.optJSONArray("schedules"))
        val incSchedules = indexById(incoming.optJSONArray("schedules"))
        for ((id, curSchedule) in curSchedules) {
            if (!curSchedule.optBoolean("enabled", true)) continue
            val incSchedule = incSchedules[id]
                ?: return "Cannot delete active focus schedule while Strict Mode is active"
            if (!incSchedule.optBoolean("enabled", true)) {
                return "Cannot disable active focus schedule while Strict Mode is active"
            }
        }

        // Prevent turning off active content blockers
        val curFilter = current.optJSONObject("contentFilter")
        val incFilter = incoming.optJSONObject("contentFilter")
        if (curFilter != null && incFilter != null) {
            val protectedFlags = listOf(
                "blockReels",
                "blockShorts",
                "blockSpotlight",
                "youtubeStudyOnly",
                "browserBlockerEnabled"
            )
            for (flag in protectedFlags) {
                if (curFilter.optBoolean(flag, false) && !incFilter.optBoolean(flag, false)) {
                    return "Cannot disable $flag while Strict Mode is active"
                }
            }
            val curDomains = jsonArrayStringSet(curFilter.optJSONArray("blockedDomains"))
            val incDomains = jsonArrayStringSet(incFilter.optJSONArray("blockedDomains"))
            if ((curDomains - incDomains).isNotEmpty()) {
                return "Cannot remove blocked websites while Strict Mode is active"
            }
            val curBlockedKw = jsonArrayStringSet(curFilter.optJSONArray("blockedKeywords"))
            val incBlockedKw = jsonArrayStringSet(incFilter.optJSONArray("blockedKeywords"))
            if ((curBlockedKw - incBlockedKw).isNotEmpty()) {
                return "Cannot remove blocked URL keywords while Strict Mode is active"
            }
        }

        if (prefs.contains(KEY_RULES_BUNDLE_JSON)) {
            val curWhitelistPkgs = jsonArrayStringSet(
                current.optJSONObject("whitelist")?.optJSONArray("whitelistedPackages")
            )
            val incWhitelistPkgs = jsonArrayStringSet(
                incoming.optJSONObject("whitelist")?.optJSONArray("whitelistedPackages")
            )
            if ((incWhitelistPkgs - curWhitelistPkgs).isNotEmpty()) {
                return "Cannot add apps to Whitelist while Strict Mode is active"
            }
        }

        // Prevent disabling bedtime mode if active
        val curBedtime = current.optJSONObject("bedtime")
        val incBedtime = incoming.optJSONObject("bedtime")
        if (curBedtime != null && curBedtime.optBoolean("enabled", false)) {
            if (incBedtime == null || !incBedtime.optBoolean("enabled", false)) {
                return "Cannot disable Bedtime wind-down while Strict Mode is active"
            }
        }

        return null
    }

    private fun indexLimitsByPackage(array: JSONArray?): Map<String, JSONObject> {
        if (array == null) return emptyMap()
        val result = HashMap<String, JSONObject>(array.length())
        for (i in 0 until array.length()) {
            val obj = array.optJSONObject(i) ?: continue
            val pkg = obj.optString("packageName", "")
            if (pkg.isNotEmpty()) {
                result[pkg] = obj
            }
        }
        return result
    }

    private fun indexById(array: JSONArray?): Map<String, JSONObject> {
        if (array == null) return emptyMap()
        val result = HashMap<String, JSONObject>(array.length())
        for (i in 0 until array.length()) {
            val obj = array.optJSONObject(i) ?: continue
            val id = obj.optString("id", "")
            if (id.isNotEmpty()) {
                result[id] = obj
            }
        }
        return result
    }

    private fun jsonArrayStringSet(arr: JSONArray?): Set<String> {
        if (arr == null) return emptySet()
        val set = HashSet<String>(arr.length())
        for (i in 0 until arr.length()) {
            val s = arr.optString(i, "")
            if (s.isNotEmpty()) set.add(s)
        }
        return set
    }

    private fun sameScheduleWindow(a: JSONObject, b: JSONObject): Boolean {
        if (a.optInt("startHour", 9) != b.optInt("startHour", 9)) return false
        if (a.optInt("startMinute", 0) != b.optInt("startMinute", 0)) return false
        if (a.optInt("endHour", 17) != b.optInt("endHour", 17)) return false
        if (a.optInt("endMinute", 0) != b.optInt("endMinute", 0)) return false
        val daysA = HashSet<Int>()
        val daysB = HashSet<Int>()
        a.optJSONArray("daysOfWeek")?.let { arr -> for (i in 0 until arr.length()) daysA.add(arr.optInt(i)) }
        b.optJSONArray("daysOfWeek")?.let { arr -> for (i in 0 until arr.length()) daysB.add(arr.optInt(i)) }
        return daysA == daysB
    }

    private fun sameBedtimeWindow(a: JSONObject, b: JSONObject): Boolean {
        return a.optInt("sleepHour", 23) == b.optInt("sleepHour", 23) &&
            a.optInt("sleepMinute", 0) == b.optInt("sleepMinute", 0) &&
            a.optInt("wakeHour", 7) == b.optInt("wakeHour", 7) &&
            a.optInt("wakeMinute", 0) == b.optInt("wakeMinute", 0) &&
            a.optInt("windDownMinutesBeforeSleep", 60) == b.optInt("windDownMinutesBeforeSleep", 60) &&
            a.optInt("windUpMinutesAfterWake", 30) == b.optInt("windUpMinutesAfterWake", 30)
    }

    private fun isBedtimeActiveAt(bedtime: JSONObject, nowMs: Long): Boolean {
        if (!bedtime.optBoolean("enabled", false)) return false
        val cal = Calendar.getInstance().apply { timeInMillis = nowMs }
        val nowMin = cal.get(Calendar.HOUR_OF_DAY) * 60 + cal.get(Calendar.MINUTE)
        val sleepMin = (
            bedtime.optInt("sleepHour", 23) * 60 +
                bedtime.optInt("sleepMinute", 0) -
                bedtime.optInt("windDownMinutesBeforeSleep", 60) +
                1440
            ) % 1440
        val wakeMin = (
            bedtime.optInt("wakeHour", 7) * 60 +
                bedtime.optInt("wakeMinute", 0) +
                bedtime.optInt("windUpMinutesAfterWake", 30)
            ) % 1440
        return if (sleepMin <= wakeMin) {
            nowMin in sleepMin until wakeMin
        } else {
            nowMin >= sleepMin || nowMin < wakeMin
        }
    }

    private fun isScheduleActiveAt(s: JSONObject, nowMs: Long): Boolean {
        val cal = Calendar.getInstance().apply { timeInMillis = nowMs }
        val dayOfWeek = cal.get(Calendar.DAY_OF_WEEK)
        val prevDayOfWeek = if (dayOfWeek == Calendar.SUNDAY) Calendar.SATURDAY else dayOfWeek - 1
        val nowMin = cal.get(Calendar.HOUR_OF_DAY) * 60 + cal.get(Calendar.MINUTE)
        val startMin = s.optInt("startHour", 9) * 60 + s.optInt("startMinute", 0)
        val endMin = s.optInt("endHour", 17) * 60 + s.optInt("endMinute", 0)
        val daysArr = s.optJSONArray("daysOfWeek") ?: return false
        val days = HashSet<Int>(daysArr.length())
        for (i in 0 until daysArr.length()) {
            days.add(daysArr.optInt(i))
        }
        if (days.isEmpty()) return false
        if (startMin == endMin) return false
        return if (startMin < endMin) {
            days.contains(dayOfWeek) && nowMin in startMin until endMin
        } else {
            (days.contains(dayOfWeek) && nowMin >= startMin) ||
                (days.contains(prevDayOfWeek) && nowMin < endMin)
        }
    }

    private data class ShortVideoCheck(
        val enabledKey: String,
        val limitKey: String,
        val usedSeconds: Int,
        val label: String
    )

    private data class ShortConfigKeys(
        val prefKey: String,
        val enabledKey: String,
        val limitKey: String,
        val committedKey: String
    )

    private fun defaultRulesJson(): String {
        return JSONObject().apply {
            put("appLimits", JSONArray())
            put("appGroups", JSONArray())
            put("schedules", JSONArray())
            put("whitelist", JSONObject().put("enabled", false).put("whitelistedPackages", JSONArray()))
            put(
                "bedtime",
                JSONObject()
                    .put("enabled", false)
                    .put("sleepHour", 23)
                    .put("sleepMinute", 0)
                    .put("wakeHour", 7)
                    .put("wakeMinute", 0)
                    .put("windDownMinutesBeforeSleep", 60)
                    .put("windUpMinutesAfterWake", 30)
                    .put("blockedPackages", JSONArray())
            )
            put(
                "contentFilter",
                JSONObject()
                    .put("blockReels", true)
                    .put("blockShorts", true)
                    .put("blockSpotlight", true)
                    .put("reelsLimitMinutes", 0)
                    .put("shortsLimitMinutes", 0)
                    .put("spotlightLimitMinutes", 0)
                    .put("youtubeStudyOnly", false)
                    .put("studyKeywords", JSONArray())
                    .put("whitelistedChannels", JSONArray())
                    .put("browserBlockerEnabled", false)
                    .put("blockedDomains", JSONArray())
                    .put("blockedKeywords", JSONArray())
                    .put("scrollRealityCheckMinutes", 0)
            )
            put(
                "strictMode",
                JSONObject()
                    .put("enabled", false)
                    .put("lockUntilEpochMs", 0L)
                    .put("challengeType", "cooldown_and_phrase")
                    .put("blockSplitScreen", true)
            )
            put("geofences", JSONArray())
            put("wifiTriggers", JSONArray())
            put("examCountdown", JSONObject().put("title", "").put("targetEpochMs", 0L))
            put("dailyGoal", JSONObject().put("targetMinutes", 240))
            put("pomodoro", JSONObject().put("active", false))
        }.toString()
    }

    @Synchronized
    private fun ensureCleanDefaultsMigration() {
        if (prefs.getBoolean(KEY_CLEAN_TRIGGERS_MIGRATED_V1, false)) return
        val editor = prefs.edit()
        val rawBundle = prefs.getString(KEY_RULES_BUNDLE_JSON, null)
        var migratedContent = false
        if (rawBundle != null) {
            val root = runCatching { JSONObject(rawBundle) }.getOrNull()
            val cf = root?.optJSONObject("contentFilter")
            if (cf != null) {
                cf.put("browserBlockerEnabled", false)
                cf.put("scrollRealityCheckMinutes", 0)
                root.put("contentFilter", cf)
                editor.putString(KEY_RULES_BUNDLE_JSON, root.toString())
                editor.putString(KEY_CONTENT_FILTER_JSON, cf.toString())
                migratedContent = true
            }
        }
        if (!migratedContent) {
            prefs.getString(KEY_CONTENT_FILTER_JSON, null)?.let { cfRaw ->
                val cf = runCatching { JSONObject(cfRaw) }.getOrNull()
                if (cf != null) {
                    cf.put("browserBlockerEnabled", false)
                    cf.put("scrollRealityCheckMinutes", 0)
                    editor.putString(KEY_CONTENT_FILTER_JSON, cf.toString())
                }
            }
        }
        editor
            .putLong(KEY_TAMPER_LOCK_UNTIL_MS, 0L)
            .putLong(KEY_TAMPER_OFFSET_MS, 0L)
            .putBoolean(KEY_CLEAN_TRIGGERS_MIGRATED_V1, true)
            .apply()
    }

    companion object {
        const val PREFS_NAME = "timelock_prefs"
        const val ACTION_RULES_UPDATED = "com.timelock.ACTION_RULES_UPDATED"

        private const val EMERGENCY_BREAK_DURATION_MS = 5 * 60_000L
        private const val TIME_DRIFT_TOLERANCE_MS = 5 * 60_000L
        private const val MAX_TAMPER_CHECKPOINT_GAP_MS = 6 * 3600_000L
        private const val KEY_CLEAN_TRIGGERS_MIGRATED_V1 = "clean_triggers_migrated_v1"

        private const val KEY_RULES_BUNDLE_JSON = "rules_bundle_json"
        private const val KEY_LAST_RULES_SYNC_MS = "last_rules_sync_ms"
        private const val KEY_APP_LIMITS_JSON = "app_limits_json"
        private const val KEY_APP_GROUPS_JSON = "app_groups_json"
        private const val KEY_SCHEDULES_JSON = "schedules_json"
        private const val KEY_WHITELIST_JSON = "whitelist_json"
        private const val KEY_BEDTIME_JSON = "bedtime_json"
        private const val KEY_CONTENT_FILTER_JSON = "content_filter_json"
        private const val KEY_STRICT_ENABLED = "strict_enabled"
        private const val KEY_STRICT_LOCK_UNTIL_MS = "strict_lock_until_ms"
        private const val KEY_STRICT_BLOCK_SPLIT_SCREEN = "strict_block_split_screen"
        private const val KEY_STRICT_CHALLENGE_TYPE = "strict_challenge_type"
        private const val KEY_STRICT_COOLDOWN_UNTIL_MS = "strict_cooldown_until_ms"
        private const val KEY_GEOFENCES_JSON = "geofences_json"
        private const val KEY_WIFI_TRIGGERS_JSON = "wifi_triggers_json"
        private const val KEY_EXAM_COUNTDOWN_JSON = "exam_countdown_json"
        private const val KEY_POMODORO_JSON = "pomodoro_json"
        private const val KEY_TEMP_SESSIONS_JSON = "temp_sessions_json"
        private const val KEY_EMERGENCY_BREAK_DATE = "emergency_break_date"
        private const val KEY_EMERGENCY_BREAK_UNTIL_MS = "emergency_break_until_ms"
        private const val KEY_UNLOCK_DATE_KEY = "unlock_date_key"
        private const val KEY_UNLOCK_COUNT_TODAY = "unlock_count_today"
        private const val KEY_LAST_UNLOCK_MS = "last_unlock_ms"
        private const val KEY_LAST_WALL_CLOCK_MS = "last_wall_clock_ms"
        private const val KEY_LAST_ELAPSED_REALTIME_MS = "last_elapsed_realtime_ms"
        private const val KEY_TAMPER_LOCK_UNTIL_MS = "tamper_lock_until_ms"
        private const val KEY_TAMPER_OFFSET_MS = "tamper_offset_ms"
        private const val KEY_DAILY_GOAL_MINUTES = "daily_goal_minutes"
        private const val KEY_STUDY_DATE_KEY = "study_date_key"
        private const val KEY_STUDY_MINUTES_TODAY = "study_minutes_today"
        private const val KEY_STUDY_STREAK_DAYS = "study_streak_days"
        private const val KEY_LAST_STREAK_DATE_KEY = "last_streak_date_key"
        private const val KEY_ACTIVE_CONTEXT_PROFILE_ID = "active_context_profile_id"
        private const val KEY_ACTIVE_CONTEXT_REASON = "active_context_reason"
        private const val KEY_MONITORING_ENABLED = "monitoring_enabled"
        private const val KEY_SHORT_VIDEO_DATE_KEY = "short_video_date_key"
        private const val KEY_REELS_USED_MS_TODAY = "reels_used_ms_today"
        private const val KEY_SHORTS_USED_MS_TODAY = "shorts_used_ms_today"
        private const val KEY_SPOTLIGHT_USED_MS_TODAY = "spotlight_used_ms_today"
        private const val KEY_QUOTA_EXHAUSTED_DATE_KEY = "quota_exhausted_date_key"
        private const val KEY_UNINSTALL_GUARD_ARMED = "uninstall_guard_armed"
        private const val KEY_BEDTIME_CONFIGURED = "bedtime_configured"
        private const val KEY_BEDTIME_TIMES_CONFIGURED = "bedtime_times_configured"
        private const val KEY_REELS_CONFIGURED = "reels_configured"
        private const val KEY_SHORTS_CONFIGURED = "shorts_configured"
        private const val KEY_SPOTLIGHT_CONFIGURED = "spotlight_configured"
        private const val KEY_GOAL_CONFIGURED = "goal_configured"

        fun isSundayPre4AmWindow(nowMs: Long = System.currentTimeMillis()): Boolean {
            val cal = Calendar.getInstance().apply { timeInMillis = nowMs }
            return cal.get(Calendar.DAY_OF_WEEK) == Calendar.SUNDAY &&
                cal.get(Calendar.HOUR_OF_DAY) < 4
        }

        fun todayDateKey(nowMs: Long = System.currentTimeMillis()): String {
            val sdf = SimpleDateFormat("yyyy-MM-dd", Locale.US)
            return sdf.format(Date(nowMs))
        }
    }
}
