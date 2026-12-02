package com.timelock.bridge

import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider

/**
 * Registers TimeLock native modules using BaseReactPackage for React Native New Architecture interop.
 */
class TimeLockPackage : BaseReactPackage() {

    override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? {
        return when (name) {
            UsageAndStatsModule.NAME -> UsageAndStatsModule(reactContext)
            else -> null
        }
    }

    override fun getReactModuleInfoProvider(): ReactModuleInfoProvider {
        return ReactModuleInfoProvider {
            mapOf(
                UsageAndStatsModule.NAME to ReactModuleInfo(
                    name = UsageAndStatsModule.NAME,
                    className = UsageAndStatsModule::class.java.name,
                    canOverrideExistingModule = false,
                    needsEagerInit = false,
                    isCxxModule = false,
                    isTurboModule = false
                )
            )
        }
    }
}
