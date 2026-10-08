package com.personal.tunewell

import android.app.Activity
import android.system.Os
import android.util.Log
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import com.chaquo.python.Python
import com.chaquo.python.android.AndroidPlatform
import java.io.File
import java.util.concurrent.Executors

@InvokeArg
class RequestArgs {
  lateinit var line: String
}

/**
 * The music service (services/tunewell_source) running in the app's embedded Python.
 * Rust sends it the same JSON request lines the desktop app writes to the service
 * process (see src-tauri/src/source/android.rs).
 */
@TauriPlugin
class PythonPlugin(private val activity: Activity) : Plugin(activity) {
  // Calls block until Python answers (a search, or resolving a stream); the Rust side
  // keeps each service to one call at a time.
  private val workers = Executors.newCachedThreadPool()

  @Command
  fun request(invoke: Invoke) {
    val args = invoke.parseArgs(RequestArgs::class.java)
    workers.execute {
      try {
        val line = bridge().callAttr("handle", args.line).toString()
        invoke.resolve(JSObject().put("line", line))
      } catch (e: Throwable) {
        Log.e("tunewell", "music service failed", e)
        invoke.reject("The music service failed: ${e.message}")
      }
    }
  }

  private fun bridge() = synchronized(this) {
    if (!Python.isStarted()) {
      // yt-dlp's JavaScript runtime (QuickJS, built into the APK as libqjs.so).
      val qjs = File(activity.applicationInfo.nativeLibraryDir, "libqjs.so")
      if (qjs.canExecute()) Os.setenv("TUNEWELL_QJS", qjs.path, true)
      else Log.w("tunewell", "QuickJS missing at $qjs: some songs may not play")
      // Where newer yt-dlp releases are downloaded to (services/tunewell_source/updates.py).
      Os.setenv("TUNEWELL_UPDATES_DIR", File(activity.filesDir, "ytdlp-updates").path, true)
      Python.start(AndroidPlatform(activity.applicationContext))
    }
    Python.getInstance().getModule("tunewell_source.bridge")
  }
}
