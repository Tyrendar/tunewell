package com.personal.tunewell

import android.graphics.Color
import android.os.Bundle
import android.view.View
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    // The app is dark by default: light status/navigation bar icons over its background.
    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
      navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
    )
    super.onCreate(savedInstanceState)
    // Keep the page clear of the status bar, navigation bar, notch and keyboard;
    // the window background (the app's colour) shows behind them.
    val content = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val bars = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime()
      )
      view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
      WindowInsetsCompat.CONSUMED
    }
  }

  /**
   * Back with nothing left to go back to (Tauri's handler disables itself and calls this):
   * move to the background like a music app, instead of finishing, which would end playback.
   */
  @Deprecated("Called by Tauri's back handling")
  override fun onBackPressed() {
    if (onBackPressedDispatcher.hasEnabledCallbacks()) {
      // Older Android versions route every back press here: let the handlers (the WebView history) run.
      @Suppress("DEPRECATION")
      super.onBackPressed()
    } else {
      moveTaskToBack(true)
    }
  }
}
