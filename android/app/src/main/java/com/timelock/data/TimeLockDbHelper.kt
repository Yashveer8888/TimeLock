package com.timelock.data

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper

/**
 * Local SQLite database storing:
 * 1. Daily incoming notification counts per app (for Pinpoint Noisy Apps)
 * 2. Chronological daily activity timeline (unlocks, blocks, mindful sessions, study blocks, context triggers, tamper events)
 * 3. Deep Work / Pomodoro focus session history with activity labels ("Study", "Work", "Coding", etc.)
 */
class TimeLockDbHelper private constructor(context: Context) :
    SQLiteOpenHelper(context.applicationContext, DATABASE_NAME, null, DATABASE_VERSION) {

    data class NoisyAppEntry(
        val packageName: String,
        val appName: String,
        val count: Int,
        val lastPostedMs: Long
    )

    data class TimelineEntry(
        val id: Long,
        val dateKey: String,
        val timestampMs: Long,
        val eventType: String,
        val packageName: String,
        val title: String,
        val detail: String,
        val durationMs: Long
    )

    data class FocusSessionEntry(
        val id: Long,
        val dateKey: String,
        val startedAtMs: Long,
        val endedAtMs: Long,
        val durationMinutes: Int,
        val activityLabel: String,
        val completed: Boolean,
        val focusMode: String
    )

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS $TABLE_NOTIFICATIONS (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                date_key TEXT NOT NULL,
                package_name TEXT NOT NULL,
                app_name TEXT NOT NULL,
                count INTEGER NOT NULL DEFAULT 0,
                last_posted_ms INTEGER NOT NULL,
                UNIQUE(date_key, package_name)
            )
            """.trimIndent()
        )
        db.execSQL(
            "CREATE INDEX IF NOT EXISTS idx_notif_date ON $TABLE_NOTIFICATIONS(date_key, count DESC)"
        )

        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS $TABLE_TIMELINE (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                date_key TEXT NOT NULL,
                timestamp_ms INTEGER NOT NULL,
                event_type TEXT NOT NULL,
                package_name TEXT NOT NULL,
                title TEXT NOT NULL,
                detail TEXT NOT NULL,
                duration_ms INTEGER NOT NULL DEFAULT 0
            )
            """.trimIndent()
        )
        db.execSQL(
            "CREATE INDEX IF NOT EXISTS idx_timeline_date ON $TABLE_TIMELINE(date_key, timestamp_ms DESC)"
        )

        createFocusSessionsTable(db)
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        if (oldVersion < 2) {
            createFocusSessionsTable(db)
        }
    }

    private fun createFocusSessionsTable(db: SQLiteDatabase) {
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS $TABLE_FOCUS_SESSIONS (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                date_key TEXT NOT NULL,
                started_at_ms INTEGER NOT NULL,
                ended_at_ms INTEGER NOT NULL,
                duration_minutes INTEGER NOT NULL,
                activity_label TEXT NOT NULL,
                completed INTEGER NOT NULL DEFAULT 1,
                focus_mode TEXT NOT NULL DEFAULT 'pomodoro'
            )
            """.trimIndent()
        )
        db.execSQL(
            "CREATE INDEX IF NOT EXISTS idx_focus_date ON $TABLE_FOCUS_SESSIONS(date_key, ended_at_ms DESC)"
        )
    }

    @Synchronized
    fun incrementNotificationCount(
        packageName: String,
        appName: String,
        postedAtMs: Long = System.currentTimeMillis()
    ) {
        val dateKey = PrefsStore.todayDateKey(postedAtMs)
        val db = writableDatabase
        db.beginTransaction()
        try {
            var currentCount = -1
            db.rawQuery(
                "SELECT count FROM $TABLE_NOTIFICATIONS WHERE date_key = ? AND package_name = ?",
                arrayOf(dateKey, packageName)
            ).use { cursor ->
                if (cursor.moveToFirst()) {
                    currentCount = cursor.getInt(0)
                }
            }

            if (currentCount >= 0) {
                val values = ContentValues().apply {
                    put("app_name", appName)
                    put("count", currentCount + 1)
                    put("last_posted_ms", postedAtMs)
                }
                db.update(
                    TABLE_NOTIFICATIONS,
                    values,
                    "date_key = ? AND package_name = ?",
                    arrayOf(dateKey, packageName)
                )
            } else {
                val values = ContentValues().apply {
                    put("date_key", dateKey)
                    put("package_name", packageName)
                    put("app_name", appName)
                    put("count", 1)
                    put("last_posted_ms", postedAtMs)
                }
                db.insert(TABLE_NOTIFICATIONS, null, values)
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    @Synchronized
    fun getDailyNotificationCounts(
        dateKey: String = PrefsStore.todayDateKey()
    ): List<NoisyAppEntry> {
        val list = ArrayList<NoisyAppEntry>()
        val db = readableDatabase
        db.rawQuery(
            """
            SELECT package_name, app_name, count, last_posted_ms
            FROM $TABLE_NOTIFICATIONS
            WHERE date_key = ?
            ORDER BY count DESC, last_posted_ms DESC
            """.trimIndent(),
            arrayOf(dateKey)
        ).use { cursor ->
            while (cursor.moveToNext()) {
                list.add(
                    NoisyAppEntry(
                        packageName = cursor.getString(0),
                        appName = cursor.getString(1),
                        count = cursor.getInt(2),
                        lastPostedMs = cursor.getLong(3)
                    )
                )
            }
        }
        return list
    }

    @Synchronized
    fun insertTimelineEvent(
        eventType: String,
        packageName: String,
        title: String,
        detail: String,
        durationMs: Long = 0L,
        timestampMs: Long = System.currentTimeMillis()
    ) {
        val dateKey = PrefsStore.todayDateKey(timestampMs)
        val db = writableDatabase
        val values = ContentValues().apply {
            put("date_key", dateKey)
            put("timestamp_ms", timestampMs)
            put("event_type", eventType)
            put("package_name", packageName)
            put("title", title)
            put("detail", detail)
            put("duration_ms", durationMs)
        }
        db.insert(TABLE_TIMELINE, null, values)

        // Prune timeline older than 90 days
        val cutoffMs = timestampMs - 90L * 86_400_000L
        db.delete(TABLE_TIMELINE, "timestamp_ms < ?", arrayOf(cutoffMs.toString()))
    }

    @Synchronized
    fun getDailyTimeline(
        dateKey: String = PrefsStore.todayDateKey(),
        limit: Int = 200
    ): List<TimelineEntry> {
        val list = ArrayList<TimelineEntry>()
        val db = readableDatabase
        db.rawQuery(
            """
            SELECT id, date_key, timestamp_ms, event_type, package_name, title, detail, duration_ms
            FROM $TABLE_TIMELINE
            WHERE date_key = ?
            ORDER BY timestamp_ms DESC
            LIMIT ?
            """.trimIndent(),
            arrayOf(dateKey, limit.coerceIn(1, 500).toString())
        ).use { cursor ->
            while (cursor.moveToNext()) {
                list.add(
                    TimelineEntry(
                        id = cursor.getLong(0),
                        dateKey = cursor.getString(1),
                        timestampMs = cursor.getLong(2),
                        eventType = cursor.getString(3),
                        packageName = cursor.getString(4),
                        title = cursor.getString(5),
                        detail = cursor.getString(6),
                        durationMs = cursor.getLong(7)
                    )
                )
            }
        }
        return list
    }

    @Synchronized
    fun insertFocusSession(
        startedAtMs: Long,
        endedAtMs: Long,
        durationMinutes: Int,
        activityLabel: String,
        completed: Boolean,
        focusMode: String = "pomodoro"
    ) {
        val safeEnd = if (endedAtMs > 0L) endedAtMs else System.currentTimeMillis()
        val safeStart = if (startedAtMs in 1L..safeEnd) startedAtMs else safeEnd - durationMinutes * 60_000L
        val dateKey = PrefsStore.todayDateKey(safeEnd)
        val db = writableDatabase
        val values = ContentValues().apply {
            put("date_key", dateKey)
            put("started_at_ms", safeStart)
            put("ended_at_ms", safeEnd)
            put("duration_minutes", durationMinutes.coerceAtLeast(0))
            put("activity_label", activityLabel.ifBlank { "Focus Session" })
            put("completed", if (completed) 1 else 0)
            put("focus_mode", focusMode)
        }
        db.insert(TABLE_FOCUS_SESSIONS, null, values)

        val cutoffMs = safeEnd - 180L * 86_400_000L
        db.delete(TABLE_FOCUS_SESSIONS, "ended_at_ms < ?", arrayOf(cutoffMs.toString()))
    }

    @Synchronized
    fun getFocusSessions(
        days: Int = 30,
        limit: Int = 150
    ): List<FocusSessionEntry> {
        val list = ArrayList<FocusSessionEntry>()
        val cutoffMs = System.currentTimeMillis() - days.coerceIn(1, 365) * 86_400_000L
        val db = readableDatabase
        db.rawQuery(
            """
            SELECT id, date_key, started_at_ms, ended_at_ms, duration_minutes, activity_label, completed, focus_mode
            FROM $TABLE_FOCUS_SESSIONS
            WHERE ended_at_ms >= ?
            ORDER BY ended_at_ms DESC
            LIMIT ?
            """.trimIndent(),
            arrayOf(cutoffMs.toString(), limit.coerceIn(1, 500).toString())
        ).use { cursor ->
            while (cursor.moveToNext()) {
                list.add(
                    FocusSessionEntry(
                        id = cursor.getLong(0),
                        dateKey = cursor.getString(1),
                        startedAtMs = cursor.getLong(2),
                        endedAtMs = cursor.getLong(3),
                        durationMinutes = cursor.getInt(4),
                        activityLabel = cursor.getString(5),
                        completed = cursor.getInt(6) == 1,
                        focusMode = cursor.getString(7)
                    )
                )
            }
        }
        return list
    }

    companion object {
        private const val DATABASE_NAME = "timelock_analytics.db"
        private const val DATABASE_VERSION = 2

        private const val TABLE_NOTIFICATIONS = "notification_counts"
        private const val TABLE_TIMELINE = "activity_timeline"
        private const val TABLE_FOCUS_SESSIONS = "focus_sessions"

        @Volatile
        private var instance: TimeLockDbHelper? = null

        fun getInstance(context: Context): TimeLockDbHelper {
            return instance ?: synchronized(this) {
                instance ?: TimeLockDbHelper(context.applicationContext).also { instance = it }
            }
        }
    }
}
