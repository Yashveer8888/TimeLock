package com.timelock

import android.os.Bundle
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate
import java.lang.ref.WeakReference

class MainActivity : ReactActivity() {

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    instanceRef = WeakReference(this)
  }

  override fun onResume() {
    super.onResume()
    instanceRef = WeakReference(this)
  }

  /**
   * Returns the name of the main component registered from JavaScript. This is used to schedule
   * rendering of the component.
   */
  override fun getMainComponentName(): String = "TimeLock"

  /**
   * Returns the instance of the [ReactActivityDelegate]. We use [DefaultReactActivityDelegate]
   * which allows you to enable New Architecture with a single boolean flags [fabricEnabled]
   */
  override fun createReactActivityDelegate(): ReactActivityDelegate =
      DefaultReactActivityDelegate(this, mainComponentName, fabricEnabled)

  companion object {
    @Volatile
    private var instanceRef: WeakReference<MainActivity>? = null

    fun moveToBackgroundIfAlive() {
      val activity = instanceRef?.get() ?: return
      activity.runOnUiThread {
        runCatching {
          if (!activity.isFinishing && !activity.isDestroyed) {
            activity.moveTaskToBack(true)
          }
        }
      }
    }
  }
}
