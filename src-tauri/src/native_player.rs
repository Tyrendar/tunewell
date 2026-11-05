//! Android playback: the app's Kotlin `PlayerPlugin` (ExoPlayer in a media service).
//!
//! The UI can't call app-defined plugins directly (plugin commands need permissions), so it
//! calls `native_player`, which forwards to the plugin; the plugin's events come back as the
//! "native-player" app event. Desktop plays in the WebView and never calls this.

use serde_json::Value;
use tauri::AppHandle;

/// Plugin commands the UI may call.
#[cfg(target_os = "android")]
const COMMANDS: &[&str] = &["load", "play", "pause", "stop", "seek", "volume", "metadata", "fx", "sound", "trim", "network", "next", "cancelNext", "adopt"];

#[tauri::command]
pub async fn native_player(app: AppHandle, command: String, args: Value) -> Result<Value, String> {
    #[cfg(target_os = "android")]
    {
        use tauri::Manager;
        if !COMMANDS.contains(&command.as_str()) {
            return Err(format!("unknown player command: {command}"));
        }
        let plugin = app.state::<NativePlayer>().0.clone();
        tauri::async_runtime::spawn_blocking(move || plugin.run_mobile_plugin::<Value>(&command, args))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, command, args);
        Err("the native player is only used on Android".into())
    }
}

#[cfg(target_os = "android")]
pub struct NativePlayer(pub std::sync::Arc<tauri::plugin::PluginHandle<tauri::Wry>>);

/// Android: the status/navigation bars follow the app's theme (`color`: the page background).
/// Elsewhere: nothing to do (Windows' title bar follows the theme by itself).
#[tauri::command]
pub async fn system_bars(app: AppHandle, color: String, light: bool) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        use tauri::Manager;
        let plugin = app.state::<SystemBars>().0.clone();
        tauri::async_runtime::spawn_blocking(move || {
            plugin.run_mobile_plugin::<Value>("apply", serde_json::json!({ "color": color, "light": light }))
        })
        .await
        .map_err(|e| e.to_string())?
        .map(|_| ())
        .map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, color, light);
        Ok(())
    }
}

#[cfg(target_os = "android")]
pub struct SystemBars(pub std::sync::Arc<tauri::plugin::PluginHandle<tauri::Wry>>);

/// Registers the Kotlin `SystemBarsPlugin` (its own plugin: native plugins are keyed by name).
#[cfg(target_os = "android")]
pub fn system_bars_plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    use tauri::Manager;
    tauri::plugin::Builder::<tauri::Wry, ()>::new("systembars")
        .setup(|app, api| {
            let handle = api.register_android_plugin("com.personal.tunewell", "SystemBarsPlugin")?;
            app.manage(SystemBars(std::sync::Arc::new(handle)));
            Ok(())
        })
        .build()
}

/// Registers the Kotlin plugin and forwards its events to the UI.
#[cfg(target_os = "android")]
pub fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    use std::sync::Arc;
    use tauri::{Emitter, Manager};

    tauri::plugin::Builder::<tauri::Wry, ()>::new("player")
        .setup(|app, api| {
            let handle = Arc::new(api.register_android_plugin("com.personal.tunewell", "PlayerPlugin")?);
            app.manage(NativePlayer(handle.clone()));
            let app = app.clone();
            std::thread::spawn(move || loop {
                // Waits in Kotlin until there are events, then hands over the whole batch.
                match handle.run_mobile_plugin::<Value>("nextEvents", serde_json::json!({})) {
                    Ok(batch) => {
                        let _ = app.emit("native-player", batch);
                    }
                    Err(e) => {
                        log::warn!("player events: {e}");
                        std::thread::sleep(std::time::Duration::from_secs(1));
                    }
                }
            });
            Ok(())
        })
        .build()
}
