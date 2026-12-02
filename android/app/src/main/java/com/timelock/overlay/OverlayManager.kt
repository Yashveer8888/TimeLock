package com.timelock.overlay

import android.animation.ObjectAnimator
import android.animation.PropertyValuesHolder
import android.animation.ValueAnimator
import android.app.ActivityManager
import android.app.ActivityOptions
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.PixelFormat
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.CountDownTimer
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.Gravity
import android.view.KeyEvent
import android.view.LayoutInflater
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.view.animation.AccelerateDecelerateInterpolator
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.content.ContextCompat
import com.timelock.MainActivity
import com.timelock.R
import com.timelock.data.PrefsStore
import com.timelock.services.SmartAccessibilityService
import org.json.JSONObject
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min

/**
 * Manages WindowManager (TYPE_APPLICATION_OVERLAY) dark-mode blocking screens:
 * - Hard Lock screen (daily limit, schedule, bedtime, whitelist, strict guard, URL/YT block)
 * - 5-second Mindful Breathing Friction prompt + 5/10/15-min Session Selector
 * - Exam Countdown display inside the overlay
 * - Floating 15-minute Scroll Reality Check pill
 */
class OverlayManager(context: Context) {

    enum class Mode {
        HARD_LOCK,
        MINDFUL_BREATHING
    }

    data class OverlayRequest(
        val mode: Mode,
        val packageName: String,
        val appName: String,
        val title: String,
        val subtitle: String,
        val badgeText: String = "TIMELOCK GUARD",
        val usageSummaryText: String = "",
        val remainingDailyMinutes: Int = 15,
        val allowEmergencyBreak: Boolean = true,
        val navigateHomeOnClose: Boolean = true
    )

    interface Listener {
        fun onSessionGranted(packageName: String, minutes: Int, expiresAtMs: Long)
        fun onEmergencyBreakTriggered(expiresAtMs: Long)
        fun onOverlayDismissedToHome(packageName: String)
    }

    private val appContext: Context = context.applicationContext
    private val prefsStore = PrefsStore(appContext)
    private val windowManager =
        appContext.getSystemService(Context.WINDOW_SERVICE) as WindowManager
    private val mainHandler = Handler(Looper.getMainLooper())

    private var blockerView: View? = null
    private var currentParams: WindowManager.LayoutParams? = null
    private var activePackage: String? = null
    private var activeMode: Mode? = null
    private var breathTimer: CountDownTimer? = null
    private var breathAnimator: ObjectAnimator? = null
    private var pendingDismissToHomeRunnable: Runnable? = null

    private var scrollPillView: View? = null
    private var scrollPillAutoHideRunnable: Runnable? = null

    @Volatile
    var listener: Listener? = null

    fun isShowing(): Boolean = blockerView != null

    fun currentPackage(): String? = activePackage

    fun show(request: OverlayRequest) {
        mainHandler.post {
            if (!Settings.canDrawOverlays(appContext)) {
                if (request.navigateHomeOnClose) {
                    navigateToHomeScreen()
                }
                return@post
            }

            if (blockerView != null &&
                pendingDismissToHomeRunnable == null &&
                activePackage == request.packageName &&
                activeMode == request.mode
            ) {
                // Already displaying the exact same overlay state; update exam/usage text if needed
                bindExamCountdown(blockerView!!)
                val tvUsage = blockerView!!.findViewById<TextView>(R.id.tvUsageProgress)
                if (request.usageSummaryText.isNotEmpty()) {
                    tvUsage.visibility = View.VISIBLE
                    tvUsage.text = request.usageSummaryText
                }
                return@post
            }

            dismissBlockerInternal()

            val view = LayoutInflater.from(appContext).inflate(R.layout.overlay_blocker, null)
            view.setBackgroundColor(Color.parseColor("#FF0D0F12"))
            val params = buildFullScreenLayoutParams()
            applyImmersiveOverlayFlags(view)

            bindOverlayContent(view, request)

            view.isFocusableInTouchMode = true
            view.setOnKeyListener { _, keyCode, event ->
                if (keyCode == KeyEvent.KEYCODE_BACK && event.action == KeyEvent.ACTION_UP) {
                    handleBackToFocus(request.packageName, request.navigateHomeOnClose)
                    true
                } else {
                    false
                }
            }

            runCatching {
                windowManager.addView(view, params)
                blockerView = view
                currentParams = params
                activePackage = request.packageName
                activeMode = request.mode
                view.requestFocus()
            }.onFailure {
                blockerView = null
                currentParams = null
                activePackage = null
                activeMode = null
            }
        }
    }

    fun showScrollWarningPill(
        appName: String,
        continuousMinutes: Int,
        onExitApp: (() -> Unit)? = null
    ) {
        mainHandler.post {
            if (!Settings.canDrawOverlays(appContext)) return@post
            dismissScrollPillInternal()

            val pillView = LayoutInflater.from(appContext).inflate(R.layout.overlay_scroll_pill, null)
            val tvMsg = pillView.findViewById<TextView>(R.id.tvScrollPillMessage)
            val btnExit = pillView.findViewById<Button>(R.id.btnScrollTakeBreak)
            val btnDismiss = pillView.findViewById<Button>(R.id.btnScrollDismiss)

            tvMsg.text = "Reality Check: ${continuousMinutes}m non-stop on $appName"
            btnExit.setOnClickListener {
                dismissScrollPillInternal()
                navigateToHomeScreen()
                onExitApp?.invoke()
            }
            btnDismiss.setOnClickListener {
                dismissScrollPillInternal()
            }

            val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
            } else {
                @Suppress("DEPRECATION")
                WindowManager.LayoutParams.TYPE_PHONE
            }

            val params = WindowManager.LayoutParams(
                WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.WRAP_CONTENT,
                type,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                    WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                PixelFormat.TRANSLUCENT
            ).apply {
                gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
                y = dpToPx(56)
            }

            runCatching {
                windowManager.addView(pillView, params)
                scrollPillView = pillView
                val hideTask = Runnable { dismissScrollPillInternal() }
                scrollPillAutoHideRunnable = hideTask
                mainHandler.postDelayed(hideTask, 8500L)
            }
        }
    }

    fun dismiss() {
        mainHandler.post {
            if (pendingDismissToHomeRunnable != null) {
                return@post
            }
            dismissBlockerInternal()
        }
    }

    fun dismissAll() {
        mainHandler.post {
            dismissBlockerInternal()
            dismissScrollPillInternal()
        }
    }

    private fun bindOverlayContent(view: View, request: OverlayRequest) {
        val tvBadge = view.findViewById<TextView>(R.id.tvModeBadge)
        val tvTitle = view.findViewById<TextView>(R.id.tvOverlayTitle)
        val tvSubtitle = view.findViewById<TextView>(R.id.tvOverlaySubtitle)
        val tvUsage = view.findViewById<TextView>(R.id.tvUsageProgress)
        val layoutBreathing = view.findViewById<LinearLayout>(R.id.layoutBreathing)
        val viewOrb = view.findViewById<View>(R.id.viewBreathingOrb)
        val tvBreathCountdown = view.findViewById<TextView>(R.id.tvBreathCountdown)
        val tvBreathPrompt = view.findViewById<TextView>(R.id.tvBreathPrompt)
        val layoutSelector = view.findViewById<LinearLayout>(R.id.layoutSessionSelector)
        val btn5 = view.findViewById<Button>(R.id.btnSession5)
        val btn10 = view.findViewById<Button>(R.id.btnSession10)
        val btn15 = view.findViewById<Button>(R.id.btnSession15)
        val btnReturn = view.findViewById<Button>(R.id.btnReturnFocus)
        val btnEmergency = view.findViewById<Button>(R.id.btnEmergencyBreak)

        tvBadge.text = request.badgeText
        tvTitle.text = request.title
        tvSubtitle.text = request.subtitle

        if (request.usageSummaryText.isNotEmpty()) {
            tvUsage.visibility = View.VISIBLE
            tvUsage.text = request.usageSummaryText
        } else {
            tvUsage.visibility = View.GONE
        }

        bindExamCountdown(view)

        btnReturn.setOnClickListener {
            handleBackToFocus(request.packageName, goHome = true)
        }

        val remainingBreaks = prefsStore.getRemainingEmergencyBreaksToday()
        if (request.mode == Mode.HARD_LOCK && request.allowEmergencyBreak && remainingBreaks > 0) {
            btnEmergency.visibility = View.VISIBLE
            btnEmergency.text = "5-Min Emergency Break ($remainingBreaks left today)"
            btnEmergency.setOnClickListener {
                val res = prefsStore.triggerEmergencyBreak()
                if (res.granted) {
                    appContext.sendBroadcast(
                        Intent(PrefsStore.ACTION_RULES_UPDATED).setPackage(appContext.packageName)
                    )
                    listener?.onEmergencyBreakTriggered(res.expiresAtMs)
                    dismissBlockerInternal()
                } else {
                    btnEmergency.visibility = View.GONE
                }
            }
        } else {
            btnEmergency.visibility = View.GONE
        }

        if (request.mode == Mode.HARD_LOCK) {
            tvBadge.setTextColor(ContextCompat.getColor(appContext, R.color.timelock_danger))
            layoutBreathing.visibility = View.GONE
            layoutSelector.visibility = View.GONE
        } else {
            tvBadge.setTextColor(ContextCompat.getColor(appContext, R.color.timelock_primary))
            layoutBreathing.visibility = View.VISIBLE
            layoutSelector.visibility = View.GONE
            startBreathingSequence(
                viewOrb = viewOrb,
                tvCountdown = tvBreathCountdown,
                tvPrompt = tvBreathPrompt,
                layoutBreathing = layoutBreathing,
                layoutSelector = layoutSelector,
                request = request,
                btn5 = btn5,
                btn10 = btn10,
                btn15 = btn15
            )
        }
    }

    private fun startBreathingSequence(
        viewOrb: View,
        tvCountdown: TextView,
        tvPrompt: TextView,
        layoutBreathing: LinearLayout,
        layoutSelector: LinearLayout,
        request: OverlayRequest,
        btn5: Button,
        btn10: Button,
        btn15: Button
    ) {
        breathAnimator?.cancel()
        breathTimer?.cancel()

        val scaleX = PropertyValuesHolder.ofFloat(View.SCALE_X, 0.88f, 1.16f)
        val scaleY = PropertyValuesHolder.ofFloat(View.SCALE_Y, 0.88f, 1.16f)
        val alpha = PropertyValuesHolder.ofFloat(View.ALPHA, 0.65f, 1.0f)
        breathAnimator = ObjectAnimator.ofPropertyValuesHolder(viewOrb, scaleX, scaleY, alpha).apply {
            duration = 2500L
            repeatCount = ValueAnimator.INFINITE
            repeatMode = ValueAnimator.REVERSE
            interpolator = AccelerateDecelerateInterpolator()
            start()
        }

        tvCountdown.text = "5"
        tvPrompt.text = "Breathe in slowly..."

        breathTimer = object : CountDownTimer(5000L, 250L) {
            override fun onTick(millisUntilFinished: Long) {
                val secs = ceil(millisUntilFinished / 1000.0).toInt().coerceIn(1, 5)
                tvCountdown.text = secs.toString()
                tvPrompt.text = if (secs >= 3) "Breathe in slowly..." else "Exhale and reflect..."
            }

            override fun onFinish() {
                breathAnimator?.cancel()
                layoutBreathing.visibility = View.GONE
                layoutSelector.visibility = View.VISIBLE
                configureSessionButtons(request, btn5, btn10, btn15)
            }
        }.start()
    }

    private fun configureSessionButtons(
        request: OverlayRequest,
        btn5: Button,
        btn10: Button,
        btn15: Button
    ) {
        val capRemaining = max(1, request.remainingDailyMinutes)
        val options = listOf(
            btn5 to min(5, capRemaining),
            btn10 to min(10, capRemaining),
            btn15 to min(15, capRemaining)
        )

        val seenDurations = HashSet<Int>()
        for ((button, duration) in options) {
            if (!seenDurations.add(duration)) {
                button.visibility = View.GONE
                continue
            }
            button.visibility = View.VISIBLE
            button.text = "$duration min"
            button.setOnClickListener {
                val expiresAt = prefsStore.grantTemporarySession(request.packageName, duration)
                appContext.sendBroadcast(
                    Intent(PrefsStore.ACTION_RULES_UPDATED).setPackage(appContext.packageName)
                )
                listener?.onSessionGranted(request.packageName, duration, expiresAt)
                dismissBlockerInternal()
            }
        }
    }

    private fun bindExamCountdown(rootView: View) {
        val banner = rootView.findViewById<LinearLayout>(R.id.layoutExamBanner)
        val tvTitle = rootView.findViewById<TextView>(R.id.tvExamTitle)
        val tvCountdown = rootView.findViewById<TextView>(R.id.tvExamCountdown)

        val examJson = runCatching { JSONObject(prefsStore.getExamCountdownJson()) }.getOrNull()
        val title = examJson?.optString("title", "")?.trim().orEmpty()
        val targetMs = examJson?.optLong("targetEpochMs", 0L) ?: 0L
        val nowMs = System.currentTimeMillis()

        if (title.isEmpty() || targetMs <= 0L) {
            banner.visibility = View.GONE
            return
        }

        val diffMs = targetMs - nowMs
        banner.visibility = View.VISIBLE
        tvTitle.text = title
        tvCountdown.text = when {
            diffMs <= 0L -> "Goal Day Reached!"
            diffMs < 24 * 3600_000L -> {
                val hours = max(1L, diffMs / 3600_000L)
                "$hours hours remaining — stay locked in"
            }
            else -> {
                val days = ceil(diffMs / 86_400_000.0).toInt()
                "$days days remaining — stay focused"
            }
        }
    }

    private fun handleBackToFocus(packageName: String, goHome: Boolean) {
        if (pendingDismissToHomeRunnable != null) return

        // 1) Release key focus on the overlay (keep 100% opaque #FF0D0F12 + dimAmount=1.0 covering screen)
        //    so Accessibility BACK exits YouTube/distracting app cleanly without hitting our own key listener
        //    and without triggering Picture-in-Picture (PiP) before the video closes.
        if (goHome && blockerView != null && currentParams != null) {
            currentParams?.let { p ->
                p.flags = p.flags or WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                runCatching { windowManager.updateViewLayout(blockerView, p) }
            }
            pauseExternalMediaPlayback()
            if (SmartAccessibilityService.isActive) {
                appContext.sendBroadcast(
                    Intent(ACTION_GO_HOME)
                        .setPackage(appContext.packageName)
                        .putExtra(SmartAccessibilityService.EXTRA_EXIT_PACKAGE, packageName)
                )
                mainHandler.postDelayed({ navigateToHomeScreen() }, 300L)
            } else {
                navigateToHomeScreen()
            }
        } else if (goHome) {
            pauseExternalMediaPlayback()
            if (SmartAccessibilityService.isActive) {
                appContext.sendBroadcast(
                    Intent(ACTION_GO_HOME)
                        .setPackage(appContext.packageName)
                        .putExtra(SmartAccessibilityService.EXTRA_EXIT_PACKAGE, packageName)
                )
            }
            navigateToHomeScreen()
        }

        listener?.onOverlayDismissedToHome(packageName)

        if (goHome && blockerView != null) {
            val targetPkg = packageName
            mainHandler.postDelayed({ terminateBlockedBackgroundApp(targetPkg) }, 340L)
            mainHandler.postDelayed({ terminateBlockedBackgroundApp(targetPkg) }, 800L)

            val task = Runnable {
                pendingDismissToHomeRunnable = null
                dismissBlockerInternal()
            }
            pendingDismissToHomeRunnable = task
            mainHandler.postDelayed(task, 520L)
        } else {
            dismissBlockerInternal()
        }
    }

    private fun pauseExternalMediaPlayback() {
        val am = appContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
        runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val focusReq = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                    .setAudioAttributes(
                        AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                            .build()
                    )
                    .build()
                am.requestAudioFocus(focusReq)
                mainHandler.postDelayed({ runCatching { am.abandonAudioFocusRequest(focusReq) } }, 450L)
            } else {
                @Suppress("DEPRECATION")
                am.requestAudioFocus(null, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                @Suppress("DEPRECATION")
                mainHandler.postDelayed({ runCatching { am.abandonAudioFocus(null) } }, 450L)
            }
        }
    }

    private fun terminateBlockedBackgroundApp(targetPkg: String) {
        if (targetPkg.isEmpty() || targetPkg == appContext.packageName) return
        val am = appContext.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager ?: return
        runCatching { am.killBackgroundProcesses(targetPkg) }
    }

    fun navigateToHomeScreen() {
        launchTimeLockHome(appContext)
    }

    private fun dismissBlockerInternal() {
        pendingDismissToHomeRunnable?.let { mainHandler.removeCallbacks(it) }
        pendingDismissToHomeRunnable = null
        breathTimer?.cancel()
        breathTimer = null
        breathAnimator?.cancel()
        breathAnimator = null
        blockerView?.let { view ->
            runCatching { windowManager.removeViewImmediate(view) }
        }
        blockerView = null
        currentParams = null
        activePackage = null
        activeMode = null
    }

    private fun dismissScrollPillInternal() {
        scrollPillAutoHideRunnable?.let { mainHandler.removeCallbacks(it) }
        scrollPillAutoHideRunnable = null
        scrollPillView?.let { view ->
            runCatching { windowManager.removeViewImmediate(view) }
        }
        scrollPillView = null
    }

    private fun applyImmersiveOverlayFlags(view: View) {
        view.addOnAttachStateChangeListener(object : View.OnAttachStateChangeListener {
            override fun onViewAttachedToWindow(v: View) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    v.windowInsetsController?.let { controller ->
                        controller.hide(
                            WindowInsets.Type.statusBars() or WindowInsets.Type.navigationBars()
                        )
                        controller.systemBarsBehavior =
                            WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                    }
                } else {
                    @Suppress("DEPRECATION")
                    v.systemUiVisibility =
                        View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or
                            View.SYSTEM_UI_FLAG_FULLSCREEN or
                            View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or
                            View.SYSTEM_UI_FLAG_LAYOUT_STABLE or
                            View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or
                            View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                }
            }

            override fun onViewDetachedFromWindow(v: View) = Unit
        })
    }

    private fun buildFullScreenLayoutParams(): WindowManager.LayoutParams {
        val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        } else {
            @Suppress("DEPRECATION")
            WindowManager.LayoutParams.TYPE_PHONE
        }

        @Suppress("DEPRECATION")
        val flags = WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
            WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS or
            WindowManager.LayoutParams.FLAG_FULLSCREEN or
            WindowManager.LayoutParams.FLAG_DIM_BEHIND or
            WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON

        return WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.MATCH_PARENT,
            type,
            flags,
            PixelFormat.OPAQUE
        ).apply {
            gravity = Gravity.FILL
            x = 0
            y = 0
            dimAmount = 1.0f
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                layoutInDisplayCutoutMode =
                    WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                fitInsetsTypes = 0
            }
        }
    }

    private fun dpToPx(dp: Int): Int {
        return (dp * appContext.resources.displayMetrics.density).toInt()
    }

    companion object {
        const val ACTION_GO_HOME = "com.timelock.ACTION_GLOBAL_HOME"
        const val ACTION_OPEN_TIMELOCK_HOME = "com.timelock.ACTION_OPEN_TIMELOCK_HOME"
        const val EXTRA_OPEN_HOME_TAB = "extra_open_home_tab"

        fun launchTimeLockHome(context: Context) {
            val appCtx = context.applicationContext
            val timeLockIntent = Intent(appCtx, MainActivity::class.java).apply {
                action = ACTION_OPEN_TIMELOCK_HOME
                putExtra(EXTRA_OPEN_HOME_TAB, true)
                flags =
                    Intent.FLAG_ACTIVITY_NEW_TASK or
                        Intent.FLAG_ACTIVITY_SINGLE_TOP or
                        Intent.FLAG_ACTIVITY_CLEAR_TOP or
                        Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
            }
            val directOk = if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                runCatching { context.startActivity(timeLockIntent) }.isSuccess
            } else {
                false
            }
            if (!directOk) {
                val piResult = runCatching {
                    val pi = PendingIntent.getActivity(
                        appCtx,
                        9102,
                        timeLockIntent,
                        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                    )
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                        @Suppress("DEPRECATION")
                        val mode = if (Build.VERSION.SDK_INT >= 35) {
                            ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOW_ALWAYS
                        } else {
                            ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOWED
                        }
                        val opts = ActivityOptions.makeBasic()
                            .setPendingIntentBackgroundActivityStartMode(mode)
                        pi.send(appCtx, 0, null, null, null, null, opts.toBundle())
                    } else {
                        pi.send()
                    }
                }
                if (piResult.isFailure) {
                    runCatching { context.startActivity(timeLockIntent) }
                }
            }
        }
    }
}
