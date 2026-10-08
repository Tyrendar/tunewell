package com.personal.tunewell

import android.app.Activity
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import androidx.core.view.WindowInsetsControllerCompat
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin

@InvokeArg
class SystemBarsArgs {
  /** The page's background colour ("#rrggbb"), shown behind the status and navigation bars. */
  lateinit var color: String
  /** Light theme: dark status/navigation bar icons. */
  var light: Boolean = false
}

/** Keeps the system bars in the app's theme (MainActivity keeps the page clear of them). */
@TauriPlugin
class SystemBarsPlugin(private val activity: Activity) : Plugin(activity) {
  @Command
  fun apply(invoke: Invoke) {
    val args = invoke.parseArgs(SystemBarsArgs::class.java)
    activity.runOnUiThread {
      try {
        activity.window.setBackgroundDrawable(ColorDrawable(Color.parseColor(args.color)))
        WindowInsetsControllerCompat(activity.window, activity.window.decorView).apply {
          isAppearanceLightStatusBars = args.light
          isAppearanceLightNavigationBars = args.light
        }
        invoke.resolve()
      } catch (e: IllegalArgumentException) {
        invoke.reject("Bad colour: ${args.color}")
      }
    }
  }
}
