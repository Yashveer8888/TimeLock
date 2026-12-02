package com.timelock.context

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import java.util.Locale

/**
 * Detects device OEM (Xiaomi, Realme, Vivo, Samsung, OnePlus, Huawei, Asus) and provides
 * one-tap intents to Auto-Start and Unrestricted Battery settings so [BlockerForegroundService]
 * is never killed by aggressive OEM background savers.
 */
object OemBatteryHelper {

    data class OemHealthInfo(
        val manufacturer: String,
        val brandDisplayName: String,
        val isAggressiveOem: Boolean,
        val batteryOptimizationIgnored: Boolean,
        val autostartAvailable: Boolean,
        val recommendedSteps: List<String>
    )

    fun inspectHealth(context: Context): OemHealthInfo {
        val appContext = context.applicationContext
        val rawMfg = Build.MANUFACTURER.orEmpty()
        val mfg = rawMfg.lowercase(Locale.US)
        val brand = Build.BRAND.orEmpty().lowercase(Locale.US)
        val pm = appContext.getSystemService(Context.POWER_SERVICE) as? PowerManager
        val batteryIgnored = pm?.isIgnoringBatteryOptimizations(appContext.packageName) == true

        val matchedKey = when {
            mfg.contains("xiaomi") || brand.contains("redmi") || brand.contains("poco") -> "xiaomi"
            mfg.contains("realme") -> "realme"
            mfg.contains("oppo") -> "oppo"
            mfg.contains("oneplus") -> "oneplus"
            mfg.contains("vivo") || brand.contains("iqoo") -> "vivo"
            mfg.contains("samsung") -> "samsung"
            mfg.contains("huawei") || brand.contains("honor") -> "huawei"
            mfg.contains("asus") -> "asus"
            else -> "stock"
        }

        val displayBrand = when (matchedKey) {
            "xiaomi" -> "Xiaomi / Redmi / POCO (MIUI / HyperOS)"
            "realme" -> "Realme (Realme UI)"
            "oppo" -> "OPPO (ColorOS)"
            "oneplus" -> "OnePlus (OxygenOS)"
            "vivo" -> "Vivo / iQOO (Funtouch / OriginOS)"
            "samsung" -> "Samsung (One UI)"
            "huawei" -> "Huawei / Honor (EMUI)"
            "asus" -> "ASUS (ZenUI)"
            else -> "${Build.MANUFACTURER} Android"
        }

        val steps = when (matchedKey) {
            "xiaomi" -> listOf(
                "Enable Autostart for TimeLock in Security → Permissions → Autostart.",
                "Set Battery Saver to 'No restrictions' in App Info → Battery saver.",
                "Lock TimeLock in Recents (long-press card → padlock icon)."
            )
            "realme", "oppo", "oneplus" -> listOf(
                "Enable Allow Auto Launch & Allow Background Activity in App Info → Battery usage.",
                "Disable 'Pause app activity if unused' in App Info.",
                "Lock TimeLock in Recents so system cleaner preserves it."
            )
            "vivo" -> listOf(
                "Enable High Background Power Consumption for TimeLock in iManager / Battery.",
                "Allow Autostart in Settings → Permissions → Autostart."
            )
            "samsung" -> listOf(
                "Set Battery to 'Unrestricted' in App Info → Battery.",
                "Add TimeLock to 'Never auto sleeping apps' in Device Care → Battery → Background usage limits."
            )
            "huawei" -> listOf(
                "Switch App Launch from Automatic to Manual (Auto-launch, Secondary launch, Run in background)."
            )
            else -> listOf(
                "Set Battery usage to 'Unrestricted' so background monitoring stays reliable."
            )
        }

        val autostartIntent = findFirstResolvableAutostartIntent(appContext, matchedKey)
        return OemHealthInfo(
            manufacturer = rawMfg,
            brandDisplayName = displayBrand,
            isAggressiveOem = matchedKey != "stock",
            batteryOptimizationIgnored = batteryIgnored,
            autostartAvailable = autostartIntent != null,
            recommendedSteps = steps
        )
    }

    fun openAutostartSettings(context: Context): Boolean {
        val appContext = context.applicationContext
        val mfg = Build.MANUFACTURER.orEmpty().lowercase(Locale.US)
        val brand = Build.BRAND.orEmpty().lowercase(Locale.US)
        val key = when {
            mfg.contains("xiaomi") || brand.contains("redmi") || brand.contains("poco") -> "xiaomi"
            mfg.contains("realme") -> "realme"
            mfg.contains("oppo") -> "oppo"
            mfg.contains("oneplus") -> "oneplus"
            mfg.contains("vivo") || brand.contains("iqoo") -> "vivo"
            mfg.contains("samsung") -> "samsung"
            mfg.contains("huawei") || brand.contains("honor") -> "huawei"
            mfg.contains("asus") -> "asus"
            else -> "stock"
        }

        val target = findFirstResolvableAutostartIntent(appContext, key)
        if (target != null) {
            return runCatching {
                target.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                appContext.startActivity(target)
                true
            }.getOrDefault(false)
        }
        return openUnrestrictedBatterySettings(appContext)
    }

    fun openUnrestrictedBatterySettings(context: Context): Boolean {
        val appContext = context.applicationContext
        val direct = Intent(
            Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
            Uri.parse("package:${appContext.packageName}")
        ).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        if (isResolvable(appContext, direct)) {
            return runCatching {
                appContext.startActivity(direct)
                true
            }.getOrDefault(false)
        }

        val fallback = Intent(
            Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
            Uri.parse("package:${appContext.packageName}")
        ).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        return runCatching {
            appContext.startActivity(fallback)
            true
        }.getOrDefault(false)
    }

    private fun findFirstResolvableAutostartIntent(context: Context, oemKey: String): Intent? {
        val candidates = ArrayList<Intent>()

        when (oemKey) {
            "xiaomi" -> {
                candidates += componentIntent(
                    "com.miui.securitycenter",
                    "com.miui.permcenter.autostart.AutoStartManagementActivity"
                )
                candidates += componentIntent(
                    "com.miui.powerkeeper",
                    "com.miui.powerkeeper.ui.HiddenAppsConfigActivity"
                ).apply {
                    putExtra("package_name", context.packageName)
                    putExtra("package_label", "TimeLock")
                }
            }
            "realme", "oppo" -> {
                candidates += componentIntent(
                    "com.coloros.safecenter",
                    "com.coloros.safecenter.permission.startup.StartupAppListActivity"
                )
                candidates += componentIntent(
                    "com.coloros.safecenter",
                    "com.coloros.safecenter.startupapp.StartupAppListActivity"
                )
                candidates += componentIntent(
                    "com.oplus.safecenter",
                    "com.oplus.safecenter.permission.startup.StartupAppListActivity"
                )
                candidates += componentIntent(
                    "com.oppo.safe",
                    "com.oppo.safe.permission.startup.StartupAppListActivity"
                )
            }
            "oneplus" -> {
                candidates += componentIntent(
                    "com.oneplus.security",
                    "com.oneplus.security.chainlaunch.view.ChainLaunchAppListActivity"
                )
                candidates += componentIntent(
                    "com.oplus.safecenter",
                    "com.oplus.safecenter.permission.startup.StartupAppListActivity"
                )
            }
            "vivo" -> {
                candidates += componentIntent(
                    "com.iqoo.secure",
                    "com.iqoo.secure.ui.phoneoptimize.BgStartUpManagerActivity"
                )
                candidates += componentIntent(
                    "com.iqoo.secure",
                    "com.iqoo.secure.ui.phoneoptimize.AddWhiteListActivity"
                )
                candidates += componentIntent(
                    "com.vivo.permissionmanager",
                    "com.vivo.permissionmanager.activity.BgStartUpManagerActivity"
                )
                candidates += componentIntent(
                    "com.vivo.permissionmanager",
                    "com.vivo.permissionmanager.activity.PurviewTabActivity"
                )
            }
            "samsung" -> {
                candidates += componentIntent(
                    "com.samsung.android.lool",
                    "com.samsung.android.sm.battery.ui.BatteryActivity"
                )
                candidates += componentIntent(
                    "com.samsung.android.lool",
                    "com.samsung.android.sm.ui.battery.BatteryActivity"
                )
                candidates += componentIntent(
                    "com.samsung.android.sm",
                    "com.samsung.android.sm.ui.battery.BatteryActivity"
                )
            }
            "huawei" -> {
                candidates += componentIntent(
                    "com.huawei.systemmanager",
                    "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity"
                )
                candidates += componentIntent(
                    "com.huawei.systemmanager",
                    "com.huawei.systemmanager.optimize.process.ProtectActivity"
                )
            }
            "asus" -> {
                candidates += componentIntent(
                    "com.asus.mobilemanager",
                    "com.asus.mobilemanager.autostart.AutoStartActivity"
                )
            }
        }

        return candidates.firstOrNull { isResolvable(context, it) }
    }

    private fun componentIntent(pkg: String, cls: String): Intent {
        return Intent().apply {
            component = ComponentName(pkg, cls)
        }
    }

    private fun isResolvable(context: Context, intent: Intent): Boolean {
        val pm = context.packageManager
        val list = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            pm.queryIntentActivities(
                intent,
                PackageManager.ResolveInfoFlags.of(PackageManager.MATCH_DEFAULT_ONLY.toLong())
            )
        } else {
            @Suppress("DEPRECATION")
            pm.queryIntentActivities(intent, PackageManager.MATCH_DEFAULT_ONLY)
        }
        return list.isNotEmpty()
    }
}
