package com.timelock.services

import android.accessibilityservice.AccessibilityService
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import com.timelock.data.PrefsStore
import com.timelock.overlay.OverlayManager
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale

/**
 * Accessibility-powered smart distraction blocker & strict anti-bypass guard:
 * - Blocks Instagram Reels, YouTube Shorts, and Snapchat Spotlight via GLOBAL_ACTION_BACK
 * - Enforces YouTube Study-Only mode using video titles/channels vs study keywords & whitelisted channels
 * - Filters browser address bars (Chrome, Brave, Edge, Firefox, Opera, DuckDuckGo) against blocked domains/keywords
 * - Triggers floating 15-minute In-App Scroll Reality Check pill
 * - Guards Android Settings (App Info, Accessibility, Device Admin, Uninstall, Date/Time) during Strict Mode
 * - Blocks Split-Screen & Floating Window bypass attempts
 */
class SmartAccessibilityService : AccessibilityService() {

    private lateinit var prefsStore: PrefsStore
    private lateinit var overlayManager: OverlayManager

    @Volatile
    private var filterConfig = ParsedContentFilter()

    @Volatile
    private var limitedPackages: Set<String> = emptySet()

    private var lastBackActionMs = 0L
    private var lastContentBlockMs = 0L
    private var lastSettingsGuardMs = 0L

    // Continuous scroll tracking state
    private var activeScrollPkg: String? = null
    private var scrollSessionStartMs = 0L
    private var lastScrollEventMs = 0L
    private var lastScrollWarningMs = 0L

    // Timed short-video quota state (Reels / Shorts / Spotlight)
    @Volatile
    private var defaultLauncherPkg: String? = null

    private val shortVideoHandler = Handler(Looper.getMainLooper())
    @Volatile
    private var activeShortCategory: String? = null
    @Volatile
    private var activeShortPkg: String? = null
    @Volatile
    private var activeShortTitle: String = ""
    @Volatile
    private var activeShortLimitMins: Int = 0
    private var lastShortTickMs: Long = 0L
    private var lastShortOverlayMs: Long = 0L

    private val shortVideoTickRunnable = object : Runnable {
        override fun run() {
            val cat = activeShortCategory ?: return
            val expectedPkg = activeShortPkg ?: return
            val rootPkg = runCatching {
                val r = rootInActiveWindow
                val p = r?.packageName?.toString()
                @Suppress("DEPRECATION")
                runCatching { r?.recycle() }
                p
            }.getOrNull()
            if (rootPkg != null && rootPkg != expectedPkg) {
                stopShortVideoTracking()
                return
            }
            val nowMs = System.currentTimeMillis()
            if (prefsStore.isEmergencyBreakActive(nowMs)) {
                stopShortVideoTracking()
                return
            }
            advanceShortVideoUsage(cat, expectedPkg, activeShortTitle, activeShortLimitMins, nowMs)
            if (activeShortCategory != null) {
                shortVideoHandler.postDelayed(this, 1000L)
            }
        }
    }

    private val rulesReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            when (intent?.action) {
                PrefsStore.ACTION_RULES_UPDATED -> reloadConfig()
                OverlayManager.ACTION_GO_HOME -> {
                    val exitPkg = intent.getStringExtra(EXTRA_EXIT_PACKAGE).orEmpty()
                    performCleanAppExitToHome(exitPkg)
                }
            }
        }
    }

    override fun onServiceConnected() {
        super.onServiceConnected()
        isActive = true
        prefsStore = PrefsStore(this)
        overlayManager = OverlayManager(this)
        defaultLauncherPkg = resolveDefaultLauncherPackage()
        reloadConfig()

        val filter = IntentFilter().apply {
            addAction(PrefsStore.ACTION_RULES_UPDATED)
            addAction(OverlayManager.ACTION_GO_HOME)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(rulesReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            @Suppress("DEPRECATION")
            registerReceiver(rulesReceiver, filter)
        }
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event == null) return
        val pkg = event.packageName?.toString() ?: return
        if (pkg == packageName) return

        val nowMs = System.currentTimeMillis()
        val eventType = event.eventType

        // 1. Strict Mode Settings / Uninstall / Date-Time Guard (always enforced even during emergency break)
        if (prefsStore.isStrictModeLocked(nowMs) && SETTINGS_AND_INSTALLER_PACKAGES.contains(pkg)) {
            if (checkAndBlockProtectedSettings(pkg, event.className?.toString(), nowMs)) {
                return
            }
        }

        // 2. Split-Screen & Floating Multi-Window Guard
        if (prefsStore.isSplitScreenBlocked()) {
            if (checkAndBlockMultiWindowBypass(nowMs)) {
                return
            }
        }

        // 3. In-App Scroll Reality Check
        if (eventType == AccessibilityEvent.TYPE_VIEW_SCROLLED && SCROLL_TRACKED_PACKAGES.contains(pkg)) {
            handleScrollRealityCheck(pkg, nowMs)
        }

        // Pause content filtering while once-a-day 5-min emergency break is active
        if (prefsStore.isEmergencyBreakActive(nowMs)) {
            return
        }

        val root = rootInActiveWindow ?: return
        try {
            when (pkg) {
                INSTAGRAM_PKG -> {
                    if (filterConfig.blockReels && isInstagramReelsActive(root)) {
                        handleShortVideoGuard(
                            category = "reels",
                            pkg = pkg,
                            displayName = "Instagram Reels",
                            limitMinutes = filterConfig.reelsLimitMinutes,
                            nowMs = nowMs
                        )
                    } else if (activeShortCategory == "reels") {
                        stopShortVideoTracking()
                    }
                }
                YOUTUBE_PKG -> {
                    if (filterConfig.blockShorts && isYouTubeShortsActive(root)) {
                        handleShortVideoGuard(
                            category = "shorts",
                            pkg = pkg,
                            displayName = "YouTube Shorts",
                            limitMinutes = filterConfig.shortsLimitMinutes,
                            nowMs = nowMs
                        )
                    } else {
                        if (activeShortCategory == "shorts") {
                            stopShortVideoTracking()
                        }
                        if (filterConfig.youtubeStudyOnly) {
                            enforceYouTubeStudyOnly(root, nowMs)
                        }
                    }
                }
                SNAPCHAT_PKG -> {
                    if (filterConfig.blockSpotlight && isSnapchatSpotlightActive(root)) {
                        handleShortVideoGuard(
                            category = "spotlight",
                            pkg = pkg,
                            displayName = "Snapchat Spotlight",
                            limitMinutes = filterConfig.spotlightLimitMinutes,
                            nowMs = nowMs
                        )
                    } else if (activeShortCategory == "spotlight") {
                        stopShortVideoTracking()
                    }
                }
                else -> {
                    if (activeShortCategory != null) {
                        stopShortVideoTracking()
                    }
                    if (filterConfig.browserBlockerEnabled && BROWSER_URL_IDS.containsKey(pkg)) {
                        enforceBrowserUrlFilter(pkg, root, nowMs)
                    }
                }
            }
        } finally {
            @Suppress("DEPRECATION")
            runCatching { root.recycle() }
        }
    }

    override fun onInterrupt() {
        // Required AccessibilityService override
    }

    override fun onDestroy() {
        isActive = false
        stopShortVideoTracking()
        runCatching { unregisterReceiver(rulesReceiver) }
        overlayManager.dismissAll()
        super.onDestroy()
    }

    /**
     * Exits the blocked app cleanly without triggering Picture-in-Picture (PiP):
     * 1) Sends GLOBAL_ACTION_BACK first to close active video/activity (avoiding onUserLeaveHint PiP)
     * 2) Sends another BACK if still inside the blocked package
     * 3) Follows up with GLOBAL_ACTION_HOME so the distracting app leaves foreground completely
     */
    private fun performCleanAppExitToHome(targetPkg: String) {
        stopShortVideoTracking()
        shortVideoHandler.post {
            performGlobalAction(GLOBAL_ACTION_BACK)
            shortVideoHandler.postDelayed({
                val cur1 = activeRootPackageName()
                if (targetPkg.isNotEmpty() && cur1 == targetPkg) {
                    performGlobalAction(GLOBAL_ACTION_BACK)
                }
                shortVideoHandler.postDelayed({
                    val cur2 = activeRootPackageName()
                    val onHomeAlready = cur2 != null &&
                        (cur2 == defaultLauncherPkg ||
                            cur2.contains("launcher", ignoreCase = true) ||
                            cur2.contains("home", ignoreCase = true))
                    if (targetPkg.isEmpty() || cur2 == targetPkg || !onHomeAlready) {
                        // First send HOME so blocked app drops out of foreground cleanly,
                        // then open TimeLock's Home/Focus dashboard right in front.
                        performGlobalAction(GLOBAL_ACTION_HOME)
                    }
                    shortVideoHandler.postDelayed({
                        OverlayManager.launchTimeLockHome(this@SmartAccessibilityService)
                    }, 50L)
                }, 130L)
            }, 120L)
        }
    }

    private fun resolveDefaultLauncherPackage(): String? {
        val homeIntent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
        val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            packageManager.resolveActivity(
                homeIntent,
                PackageManager.ResolveInfoFlags.of(PackageManager.MATCH_DEFAULT_ONLY.toLong())
            )
        } else {
            @Suppress("DEPRECATION")
            packageManager.resolveActivity(homeIntent, PackageManager.MATCH_DEFAULT_ONLY)
        }
        return info?.activityInfo?.packageName
    }

    private fun activeRootPackageName(): String? {
        val r = rootInActiveWindow ?: return null
        val pkg = r.packageName?.toString()
        @Suppress("DEPRECATION")
        runCatching { r.recycle() }
        return pkg
    }

    // ---- Reels / Shorts / Spotlight Detection & Daily Watch Limit ----

    @Synchronized
    private fun stopShortVideoTracking() {
        activeShortCategory = null
        activeShortPkg = null
        lastShortTickMs = 0L
        shortVideoHandler.removeCallbacks(shortVideoTickRunnable)
    }

    @Synchronized
    private fun handleShortVideoGuard(
        category: String,
        pkg: String,
        displayName: String,
        limitMinutes: Int,
        nowMs: Long
    ) {
        if (limitMinutes <= 0) {
            stopShortVideoTracking()
            triggerInstantBack(nowMs)
            return
        }

        val usedSoFar = prefsStore.getShortVideoUsageMs(category, nowMs)
        val capMs = limitMinutes * 60_000L
        if (usedSoFar >= capMs) {
            stopShortVideoTracking()
            blockExhaustedShortVideo(pkg, displayName, limitMinutes, nowMs)
            return
        }

        if (activeShortCategory != category) {
            stopShortVideoTracking()
            activeShortCategory = category
            activeShortPkg = pkg
            activeShortTitle = displayName
            activeShortLimitMins = limitMinutes
            lastShortTickMs = nowMs
            shortVideoHandler.postDelayed(shortVideoTickRunnable, 1000L)
        } else {
            advanceShortVideoUsage(category, pkg, displayName, limitMinutes, nowMs)
        }
    }

    @Synchronized
    private fun advanceShortVideoUsage(
        category: String,
        pkg: String,
        displayName: String,
        limitMinutes: Int,
        nowMs: Long
    ) {
        val delta = (nowMs - lastShortTickMs).coerceIn(0L, 5_000L)
        lastShortTickMs = nowMs
        if (delta <= 0L) return
        val updatedMs = prefsStore.addShortVideoUsageMs(category, delta, nowMs)
        if (updatedMs >= limitMinutes * 60_000L) {
            stopShortVideoTracking()
            blockExhaustedShortVideo(pkg, displayName, limitMinutes, nowMs)
        }
    }

    private fun blockExhaustedShortVideo(
        pkg: String,
        displayName: String,
        limitMinutes: Int,
        nowMs: Long
    ) {
        triggerInstantBack(nowMs)
        if (nowMs - lastShortOverlayMs >= CONTENT_BLOCK_COOLDOWN_MS) {
            lastShortOverlayMs = nowMs
            overlayManager.show(
                OverlayManager.OverlayRequest(
                    mode = OverlayManager.Mode.HARD_LOCK,
                    packageName = pkg,
                    appName = displayName,
                    title = "$displayName Limit Reached",
                    subtitle = "Your ${limitMinutes}m daily quota for $displayName is complete today and locked until tomorrow.",
                    badgeText = "SHORT VIDEO LIMIT",
                    usageSummaryText = "Used today: ${limitMinutes}m / ${limitMinutes}m",
                    allowEmergencyBreak = true,
                    navigateHomeOnClose = false
                )
            )
        }
    }

    private fun isInstagramReelsActive(root: AccessibilityNodeInfo): Boolean {
        val reelIds = listOf(
            "com.instagram.android:id/clips_viewer_view_pager",
            "com.instagram.android:id/clips_video_container",
            "com.instagram.android:id/clips_swipe_refresh_container",
            "com.instagram.android:id/reel_viewer_root"
        )
        if (hasAnyVisibleViewId(root, reelIds)) {
            return true
        }
        val tabNodes = root.findAccessibilityNodeInfosByViewId("com.instagram.android:id/clips_tab")
        return tabNodes.any { it.isSelected }
    }

    private fun isYouTubeShortsActive(root: AccessibilityNodeInfo): Boolean {
        val shortsIds = listOf(
            "com.google.android.youtube:id/reel_recycler",
            "com.google.android.youtube:id/reel_player_page_container",
            "com.google.android.youtube:id/reel_watch_fragment_root",
            "com.google.android.youtube:id/shorts_player_view"
        )
        if (hasAnyVisibleViewId(root, shortsIds)) {
            return true
        }
        val pivotNodes = root.findAccessibilityNodeInfosByViewId("com.google.android.youtube:id/pivot_bar")
        for (pivot in pivotNodes) {
            if (hasSelectedNodeWithText(pivot, "shorts")) {
                return true
            }
        }
        return false
    }

    private fun isSnapchatSpotlightActive(root: AccessibilityNodeInfo): Boolean {
        val spotlightIds = listOf(
            "com.snapchat.android:id/spotlight_view_pager",
            "com.snapchat.android:id/spotlight_container",
            "com.snapchat.android:id/spotlight_feed_container"
        )
        if (hasAnyVisibleViewId(root, spotlightIds)) {
            return true
        }
        return hasSelectedNodeWithText(root, "spotlight")
    }

    // ---- YouTube Study-Only Mode ----

    private fun enforceYouTubeStudyOnly(root: AccessibilityNodeInfo, nowMs: Long) {
        if (nowMs - lastContentBlockMs < CONTENT_BLOCK_COOLDOWN_MS) return

        val keywords = filterConfig.studyKeywords
        val channels = filterConfig.whitelistedChannels
        if (keywords.isEmpty() && channels.isEmpty()) return

        // Check active search box when user is viewing results (not currently typing)
        val searchText = findFirstTextByViewIds(
            root,
            listOf("com.google.android.youtube:id/search_edit_text")
        )
        val searchNodeFocused = root
            .findAccessibilityNodeInfosByViewId("com.google.android.youtube:id/search_edit_text")
            .any { it.isFocused }

        if (!searchNodeFocused && searchText.isNotBlank() && searchText.lowercase(Locale.US) != "search youtube") {
            val combinedSearch = searchText.lowercase(Locale.US)
            if (!matchesAnyTerm(combinedSearch, keywords) && !matchesAnyTerm(combinedSearch, channels)) {
                blockYouTubeWithNotice(
                    nowMs = nowMs,
                    reason = "Search query \"$searchText\" doesn't match your study keywords."
                )
                return
            }
        }

        // Check currently open watch player video title & channel
        val isPlayerVisible = hasAnyVisibleViewId(
            root,
            listOf(
                "com.google.android.youtube:id/watch_player",
                "com.google.android.youtube:id/player_fragment_container",
                "com.google.android.youtube:id/player_view"
            )
        )
        if (!isPlayerVisible) return

        val videoTitle = findFirstTextByViewIds(
            root,
            listOf(
                "com.google.android.youtube:id/video_title",
                "com.google.android.youtube:id/watch_title",
                "com.google.android.youtube:id/title"
            )
        )
        val channelName = findFirstTextByViewIds(
            root,
            listOf(
                "com.google.android.youtube:id/channel_name",
                "com.google.android.youtube:id/owner_text",
                "com.google.android.youtube:id/channel_title"
            )
        )

        if (videoTitle.isBlank() && channelName.isBlank()) return

        val lowerTitle = videoTitle.lowercase(Locale.US)
        val lowerChannel = channelName.lowercase(Locale.US)
        val allowedByChannel = channels.any { lowerChannel.contains(it) }
        val allowedByKeyword = keywords.any { lowerTitle.contains(it) || lowerChannel.contains(it) }

        if (!allowedByChannel && !allowedByKeyword) {
            val label = videoTitle.ifBlank { channelName }
            blockYouTubeWithNotice(
                nowMs = nowMs,
                reason = "\"$label\" does not match your study keywords or whitelisted channels."
            )
        }
    }

    private fun blockYouTubeWithNotice(nowMs: Long, reason: String) {
        lastContentBlockMs = nowMs
        performGlobalAction(GLOBAL_ACTION_BACK)
        overlayManager.show(
            OverlayManager.OverlayRequest(
                mode = OverlayManager.Mode.HARD_LOCK,
                packageName = YOUTUBE_PKG,
                appName = "YouTube",
                title = "YouTube Study-Only Mode",
                subtitle = reason,
                badgeText = "STUDY FILTER",
                allowEmergencyBreak = true,
                navigateHomeOnClose = false
            )
        )
    }

    // ---- Browser URL & Keyword Blocker ----

    private fun enforceBrowserUrlFilter(pkg: String, root: AccessibilityNodeInfo, nowMs: Long) {
        if (nowMs - lastContentBlockMs < CONTENT_BLOCK_COOLDOWN_MS) return
        val urlIds = BROWSER_URL_IDS[pkg] ?: return

        var urlBarNode: AccessibilityNodeInfo? = null
        for (id in urlIds) {
            val matches = root.findAccessibilityNodeInfosByViewId(id)
            if (matches.isNotEmpty()) {
                urlBarNode = matches.firstOrNull()
                break
            }
        }

        // Wait until user submits URL (not actively editing the omnibox)
        if (urlBarNode == null || urlBarNode.isFocused) return

        val rawUrl = urlBarNode.text?.toString()?.trim().orEmpty()
        if (rawUrl.isEmpty() || rawUrl.contains(' ')) return

        val normalized = rawUrl.lowercase(Locale.US)
            .removePrefix("https://")
            .removePrefix("http://")
            .removePrefix("www.")

        val hostOnly = normalized.substringBefore('/').substringBefore('?')

        val matchedDomain = filterConfig.blockedDomains.firstOrNull { domain ->
            hostOnly == domain || hostOnly.endsWith(".$domain") || normalized.startsWith(domain) || normalized.contains(domain)
        }

        val matchedKeyword = if (matchedDomain == null) {
            filterConfig.blockedKeywords.firstOrNull { kw -> normalized.contains(kw) }
        } else {
            null
        }

        val trigger = matchedDomain ?: matchedKeyword ?: return
        lastContentBlockMs = nowMs
        performGlobalAction(GLOBAL_ACTION_BACK)
        overlayManager.show(
            OverlayManager.OverlayRequest(
                mode = OverlayManager.Mode.HARD_LOCK,
                packageName = pkg,
                appName = "Browser",
                title = "Distracting Site Blocked",
                subtitle = "Access matching \"$trigger\" is blocked by TimeLock web filter.",
                badgeText = "WEB FILTER",
                allowEmergencyBreak = true,
                navigateHomeOnClose = true
            )
        )
    }

    // ---- In-App 15-Minute Scroll Reality Check ----

    private fun handleScrollRealityCheck(pkg: String, nowMs: Long) {
        val thresholdMinutes = filterConfig.scrollRealityCheckMinutes
        if (thresholdMinutes <= 0) return

        if (activeScrollPkg != pkg || nowMs - lastScrollEventMs > SCROLL_IDLE_RESET_MS) {
            activeScrollPkg = pkg
            scrollSessionStartMs = nowMs
        }
        lastScrollEventMs = nowMs

        val elapsedMs = nowMs - scrollSessionStartMs
        val thresholdMs = thresholdMinutes * 60_000L
        if (elapsedMs >= thresholdMs && nowMs - lastScrollWarningMs >= SCROLL_WARNING_REPEAT_MS) {
            lastScrollWarningMs = nowMs
            val mins = (elapsedMs / 60_000L).toInt().coerceAtLeast(thresholdMinutes)
            val appName = SOCIAL_APP_DISPLAY_NAMES[pkg] ?: "Social App"
            overlayManager.showScrollWarningPill(appName, mins) {
                activeScrollPkg = null
                scrollSessionStartMs = 0L
            }
        }
    }

    // ---- Strict Mode Settings & Multi-Window Guards ----

    private fun checkAndBlockProtectedSettings(
        pkg: String,
        eventClassName: String?,
        nowMs: Long
    ): Boolean {
        if (nowMs - lastSettingsGuardMs < SETTINGS_GUARD_COOLDOWN_MS) return false
        val root = rootInActiveWindow ?: return false
        try {
            val collectedTexts = ArrayList<String>(96)
            collectWindowTexts(root, collectedTexts, maxNodes = 240)
            val joined = collectedTexts.joinToString(" | ").lowercase(Locale.US)
            val clsLower = eventClassName?.lowercase(Locale.US).orEmpty()

            val mentionsTimeLock = joined.contains("timelock") ||
                joined.contains("smart content & app guard") ||
                joined.contains("timelock uninstall guard") ||
                joined.contains("com.timelock")

            val sensitiveSettingsScreen =
                clsLower.contains("deviceadminadd") ||
                    joined.contains("force stop") ||
                    joined.contains("uninstall") ||
                    joined.contains("deactivate") ||
                    joined.contains("remove active admin") ||
                    joined.contains("device admin") ||
                    joined.contains("accessibility") ||
                    joined.contains("display over other apps") ||
                    joined.contains("usage access") ||
                    joined.contains("clear storage") ||
                    joined.contains("clear data")

            val dateTimeTamperScreen =
                pkg == "com.android.settings" &&
                    (joined.contains("set time automatically") ||
                        joined.contains("use network-provided time") ||
                        joined.contains("automatic date & time") ||
                        joined.contains("set date") ||
                        joined.contains("set time") ||
                        joined.contains("select time zone"))

            if ((mentionsTimeLock && sensitiveSettingsScreen) || dateTimeTamperScreen) {
                lastSettingsGuardMs = nowMs
                performGlobalAction(GLOBAL_ACTION_BACK)
                performGlobalAction(GLOBAL_ACTION_HOME)
                overlayManager.show(
                    OverlayManager.OverlayRequest(
                        mode = OverlayManager.Mode.HARD_LOCK,
                        packageName = pkg,
                        appName = "System Settings",
                        title = "Strict Mode Anti-Bypass Guard",
                        subtitle = "App Info, Uninstall, Accessibility, Device Admin, and Date/Time settings are protected while Strict Mode is locked.",
                        badgeText = "STRICT LOCK",
                        allowEmergencyBreak = false,
                        navigateHomeOnClose = true
                    )
                )
                return true
            }
            return false
        } finally {
            @Suppress("DEPRECATION")
            runCatching { root.recycle() }
        }
    }

    private fun checkAndBlockMultiWindowBypass(nowMs: Long): Boolean {
        val currentWindows = windows ?: return false
        val appWindowPkgs = HashSet<String>()
        for (win in currentWindows) {
            if (win.type == AccessibilityWindowInfo.TYPE_APPLICATION) {
                val root = win.root ?: continue
                val winPkg = root.packageName?.toString()
                @Suppress("DEPRECATION")
                runCatching { root.recycle() }
                if (!winPkg.isNullOrEmpty() && winPkg != packageName && winPkg != "com.android.systemui") {
                    appWindowPkgs.add(winPkg)
                }
            }
        }

        if (appWindowPkgs.size <= 1) return false

        val hasRestrictedAppInSplit = appWindowPkgs.any { pkg ->
            limitedPackages.contains(pkg) ||
                SCROLL_TRACKED_PACKAGES.contains(pkg) ||
                (prefsStore.isStrictModeLocked(nowMs) && SETTINGS_AND_INSTALLER_PACKAGES.contains(pkg))
        }

        if (!hasRestrictedAppInSplit) return false
        if (nowMs - lastContentBlockMs < CONTENT_BLOCK_COOLDOWN_MS) return true

        lastContentBlockMs = nowMs
        performGlobalAction(GLOBAL_ACTION_HOME)
        overlayManager.show(
            OverlayManager.OverlayRequest(
                mode = OverlayManager.Mode.HARD_LOCK,
                packageName = appWindowPkgs.first(),
                appName = "Multi-Window",
                title = "Split-Screen & Floating Mode Blocked",
                subtitle = "TimeLock restricts multi-window mode to prevent bypassing app limits and Strict Mode.",
                badgeText = "MULTI-WINDOW BLOCK",
                allowEmergencyBreak = false,
                navigateHomeOnClose = true
            )
        )
        return true
    }

    // ---- Accessibility Tree & Config Helpers ----

    private fun triggerInstantBack(nowMs: Long) {
        if (nowMs - lastBackActionMs < BACK_ACTION_DEBOUNCE_MS) return
        lastBackActionMs = nowMs
        performGlobalAction(GLOBAL_ACTION_BACK)
    }

    private fun hasAnyVisibleViewId(root: AccessibilityNodeInfo, ids: List<String>): Boolean {
        for (id in ids) {
            val nodes = root.findAccessibilityNodeInfosByViewId(id)
            if (nodes.any { it.isVisibleToUser }) {
                return true
            }
        }
        return false
    }

    private fun findFirstTextByViewIds(root: AccessibilityNodeInfo, ids: List<String>): String {
        for (id in ids) {
            val nodes = root.findAccessibilityNodeInfosByViewId(id)
            for (node in nodes) {
                val text = node.text?.toString()?.trim()
                if (!text.isNullOrEmpty()) return text
            }
        }
        return ""
    }

    private fun hasSelectedNodeWithText(node: AccessibilityNodeInfo, needleLower: String, depth: Int = 0): Boolean {
        if (depth > 8) return false
        val text = node.text?.toString()?.lowercase(Locale.US).orEmpty()
        val desc = node.contentDescription?.toString()?.lowercase(Locale.US).orEmpty()
        if (node.isSelected && (text == needleLower || desc == needleLower || desc.contains(needleLower))) {
            return true
        }
        for (i in 0 until node.childCount) {
            val child = node.getChild(i) ?: continue
            val matched = hasSelectedNodeWithText(child, needleLower, depth + 1)
            @Suppress("DEPRECATION")
            runCatching { child.recycle() }
            if (matched) return true
        }
        return false
    }

    private fun collectWindowTexts(
        node: AccessibilityNodeInfo,
        out: MutableList<String>,
        maxNodes: Int,
        depth: Int = 0
    ) {
        if (out.size >= maxNodes || depth > 18) return
        node.text?.toString()?.trim()?.takeIf { it.isNotEmpty() }?.let { out.add(it) }
        node.contentDescription?.toString()?.trim()?.takeIf { it.isNotEmpty() }?.let { out.add(it) }

        for (i in 0 until node.childCount) {
            if (out.size >= maxNodes) break
            val child = node.getChild(i) ?: continue
            collectWindowTexts(child, out, maxNodes, depth + 1)
            @Suppress("DEPRECATION")
            runCatching { child.recycle() }
        }
    }

    private fun matchesAnyTerm(haystackLower: String, terms: List<String>): Boolean {
        return terms.any { term -> term.isNotEmpty() && haystackLower.contains(term) }
    }

    private fun reloadConfig() {
        val obj = runCatching { JSONObject(prefsStore.getContentFilterJson()) }.getOrNull()
        if (obj != null) {
            filterConfig = ParsedContentFilter(
                blockReels = obj.optBoolean("blockReels", true),
                blockShorts = obj.optBoolean("blockShorts", true),
                blockSpotlight = obj.optBoolean("blockSpotlight", true),
                reelsLimitMinutes = obj.optInt("reelsLimitMinutes", 0).coerceAtLeast(0),
                shortsLimitMinutes = obj.optInt("shortsLimitMinutes", 0).coerceAtLeast(0),
                spotlightLimitMinutes = obj.optInt("spotlightLimitMinutes", 0).coerceAtLeast(0),
                youtubeStudyOnly = obj.optBoolean("youtubeStudyOnly", false),
                studyKeywords = jsonArrayLowerList(obj.optJSONArray("studyKeywords")),
                whitelistedChannels = jsonArrayLowerList(obj.optJSONArray("whitelistedChannels")),
                browserBlockerEnabled = obj.optBoolean("browserBlockerEnabled", true),
                blockedDomains = jsonArrayLowerList(obj.optJSONArray("blockedDomains")),
                blockedKeywords = jsonArrayLowerList(obj.optJSONArray("blockedKeywords")),
                scrollRealityCheckMinutes = obj.optInt("scrollRealityCheckMinutes", 15)
            )
        }

        val limitsArr = runCatching { JSONArray(prefsStore.getAppLimitsJson()) }.getOrNull()
        val pkgs = HashSet<String>()
        if (limitsArr != null) {
            for (i in 0 until limitsArr.length()) {
                val item = limitsArr.optJSONObject(i) ?: continue
                if (item.optBoolean("enabled", true)) {
                    item.optString("packageName", "").takeIf { it.isNotEmpty() }?.let { pkgs.add(it) }
                }
            }
        }
        limitedPackages = pkgs
    }

    private fun jsonArrayLowerList(arr: JSONArray?): List<String> {
        if (arr == null) return emptyList()
        return buildList(arr.length()) {
            for (i in 0 until arr.length()) {
                val v = arr.optString(i, "").trim().lowercase(Locale.US)
                if (v.isNotEmpty()) add(v)
            }
        }
    }

    private data class ParsedContentFilter(
        val blockReels: Boolean = true,
        val blockShorts: Boolean = true,
        val blockSpotlight: Boolean = true,
        val reelsLimitMinutes: Int = 0,
        val shortsLimitMinutes: Int = 0,
        val spotlightLimitMinutes: Int = 0,
        val youtubeStudyOnly: Boolean = false,
        val studyKeywords: List<String> = emptyList(),
        val whitelistedChannels: List<String> = emptyList(),
        val browserBlockerEnabled: Boolean = true,
        val blockedDomains: List<String> = emptyList(),
        val blockedKeywords: List<String> = emptyList(),
        val scrollRealityCheckMinutes: Int = 15
    )

    companion object {
        @Volatile
        var isActive: Boolean = false
            private set

        const val EXTRA_EXIT_PACKAGE = "extra_exit_package"

        private const val INSTAGRAM_PKG = "com.instagram.android"
        private const val YOUTUBE_PKG = "com.google.android.youtube"
        private const val SNAPCHAT_PKG = "com.snapchat.android"

        private const val BACK_ACTION_DEBOUNCE_MS = 650L
        private const val CONTENT_BLOCK_COOLDOWN_MS = 1800L
        private const val SETTINGS_GUARD_COOLDOWN_MS = 1000L
        private const val SCROLL_IDLE_RESET_MS = 45_000L
        private const val SCROLL_WARNING_REPEAT_MS = 5 * 60_000L

        private val BROWSER_URL_IDS = mapOf(
            "com.android.chrome" to listOf("com.android.chrome:id/url_bar"),
            "com.brave.browser" to listOf("com.brave.browser:id/url_bar"),
            "com.microsoft.emmx" to listOf("com.microsoft.emmx:id/url_bar"),
            "org.mozilla.firefox" to listOf(
                "org.mozilla.firefox:id/mozac_browser_toolbar_url_view",
                "org.mozilla.firefox:id/url_bar_title"
            ),
            "com.opera.browser" to listOf("com.opera.browser:id/url_field"),
            "com.duckduckgo.mobile.android" to listOf("com.duckduckgo.mobile.android:id/omnibarTextInput")
        )

        private val SCROLL_TRACKED_PACKAGES = setOf(
            "com.instagram.android",
            "com.zhiliaoapp.musically",
            "com.ss.android.ugc.trill",
            "com.snapchat.android",
            "com.reddit.frontpage",
            "com.twitter.android",
            "com.facebook.katana",
            "com.google.android.youtube"
        )

        private val SOCIAL_APP_DISPLAY_NAMES = mapOf(
            "com.instagram.android" to "Instagram",
            "com.zhiliaoapp.musically" to "TikTok",
            "com.ss.android.ugc.trill" to "TikTok",
            "com.snapchat.android" to "Snapchat",
            "com.reddit.frontpage" to "Reddit",
            "com.twitter.android" to "X",
            "com.facebook.katana" to "Facebook",
            "com.google.android.youtube" to "YouTube"
        )

        private val SETTINGS_AND_INSTALLER_PACKAGES = setOf(
            "com.android.settings",
            "com.samsung.android.settings",
            "com.google.android.packageinstaller",
            "com.android.packageinstaller",
            "com.samsung.android.packageinstaller",
            "com.miui.packageinstaller",
            "com.miui.securitycenter",
            "com.coloros.safecenter",
            "com.oplus.safecenter",
            "com.oplus.appdetail",
            "com.coloros.appmanager",
            "com.iqoo.secure",
            "com.vivo.permissionmanager",
            "com.miui.home",
            "com.sec.android.app.launcher",
            "com.google.android.apps.nexuslauncher",
            "com.oppo.launcher"
        )
    }
}
