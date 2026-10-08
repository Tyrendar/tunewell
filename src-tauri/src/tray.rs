//! System tray icon and window behaviour (show, minimize to tray).
//!
//! Everything here is best-effort: if the system has no tray (or it fails), the
//! app works as before. Tray menu choices are sent to the UI as `tray-action`
//! events ("toggle", "next", "previous"), where the player handles them.

use crate::db::Db;
use crate::settings;
use std::sync::PoisonError;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, Runtime, Window, WindowEvent};

const TRAY_ID: &str = "main";
pub const MAIN_WINDOW: &str = "main";

/// Creates the tray icon. Returns None (after logging) if the system can't show one.
pub fn create<R: Runtime>(app: &AppHandle<R>) -> Option<TrayIcon<R>> {
    match build(app) {
        Ok(tray) => Some(tray),
        Err(e) => {
            log::warn!("tray icon unavailable: {e}");
            None
        }
    }
}

fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<TrayIcon<R>> {
    let menu = Menu::with_items(
        app,
        &[
            &MenuItem::with_id(app, "toggle", "Play / Pause", true, None::<&str>)?,
            &MenuItem::with_id(app, "next", "Next", true, None::<&str>)?,
            &MenuItem::with_id(app, "previous", "Previous", true, None::<&str>)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "show", "Show Tunewell", true, None::<&str>)?,
            &MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?,
        ],
    )?;
    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("Tunewell")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => show_main_window(app),
            "quit" => app.exit(0),
            action @ ("toggle" | "next" | "previous") => {
                let _ = app.emit("tray-action", action);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_main_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)
}

/// Brings the main window back (from the tray, minimized, or behind other windows).
pub fn show_main_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// How the window should appear when the app starts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartupWindow {
    Show,
    /// "Start minimized" without a tray to come back from: minimize to the taskbar.
    Minimize,
    /// "Start minimized" with a tray: stay hidden until the tray icon is clicked.
    StayHidden,
}

pub fn startup_window(start_minimized: bool, tray_available: bool) -> StartupWindow {
    match (start_minimized, tray_available) {
        (false, _) => StartupWindow::Show,
        (true, true) => StartupWindow::StayHidden,
        (true, false) => StartupWindow::Minimize,
    }
}

/// The page background of each theme (must match --color-ink in index.css), used as the
/// window's own background so nothing flashes in the wrong colour before the page paints.
const DARK_BACKGROUND: tauri::window::Color = tauri::window::Color(0x15, 0x12, 0x1c, 255);
const LIGHT_BACKGROUND: tauri::window::Color = tauri::window::Color(0xf7, 0xf4, 0xee, 255);

/// Window background for a theme setting ("dark", "light", "system").
pub fn background_for(theme: Option<&str>, system_is_light: bool) -> tauri::window::Color {
    let light = match theme {
        Some("light") => true,
        Some("system") => system_is_light,
        _ => false,
    };
    if light {
        LIGHT_BACKGROUND
    } else {
        DARK_BACKGROUND
    }
}

static REVEALED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Shows the window at startup (it starts hidden so the UI can paint first), or keeps it
/// in the tray / minimized per "start minimized". Only the first call does anything.
pub fn reveal_on_start<R: Runtime>(app: &AppHandle<R>) {
    if REVEALED.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return;
    }
    let (start_minimized, theme) = app
        .try_state::<Db>()
        .map(|db| {
            let conn = db.0.lock().unwrap_or_else(PoisonError::into_inner);
            (
                settings::get_bool(&conn, settings::START_MINIMIZED).unwrap_or(false),
                settings::get(&conn, "app.theme").ok().flatten(),
            )
        })
        .unwrap_or((false, None));
    let Some(window) = app.get_webview_window(MAIN_WINDOW) else { return };
    let system_is_light = matches!(window.theme(), Ok(tauri::Theme::Light));
    let _ = window.set_background_color(Some(background_for(theme.as_deref(), system_is_light)));
    match startup_window(start_minimized, app.tray_by_id(TRAY_ID).is_some()) {
        StartupWindow::Show => {
            let _ = window.show();
            let _ = window.set_focus();
        }
        StartupWindow::Minimize => {
            let _ = window.show();
            let _ = window.minimize();
        }
        StartupWindow::StayHidden => {}
    }
}

/// Shows the current song in the window title and the tray tooltip (None: nothing playing).
pub fn set_now_playing<R: Runtime>(app: &AppHandle<R>, text: Option<&str>) {
    let title = match text {
        Some(song) => format!("{song} - Tunewell"),
        None => "Tunewell".to_string(),
    };
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let _ = window.set_title(&title);
    }
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_tooltip(Some(&title));
    }
}

/// Window events: with "minimize to tray" on, minimizing hides the window to the tray.
pub fn on_window_event<R: Runtime>(window: &Window<R>, event: &WindowEvent) {
    if !matches!(event, WindowEvent::Resized(_)) || window.label() != MAIN_WINDOW {
        return;
    }
    if !window.is_minimized().unwrap_or(false) {
        return;
    }
    let app = window.app_handle();
    // Only if there is a tray to come back from.
    if app.tray_by_id(TRAY_ID).is_none() {
        return;
    }
    let enabled = app
        .try_state::<Db>()
        .map(|db| {
            let conn = db.0.lock().unwrap_or_else(PoisonError::into_inner);
            settings::get_bool(&conn, settings::MINIMIZE_TO_TRAY).unwrap_or(false)
        })
        .unwrap_or(false);
    if enabled {
        let _ = window.hide();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn window_background_matches_the_theme() {
        assert_eq!(background_for(Some("light"), false), LIGHT_BACKGROUND);
        assert_eq!(background_for(Some("dark"), true), DARK_BACKGROUND);
        assert_eq!(background_for(Some("system"), true), LIGHT_BACKGROUND);
        assert_eq!(background_for(Some("system"), false), DARK_BACKGROUND);
        assert_eq!(background_for(None, true), DARK_BACKGROUND, "never chosen: the default dark theme");
        // Same colours as the page (index.css --color-ink for each theme).
        let css = include_str!("../../src/index.css");
        assert!(css.contains("--color-ink: #15121c;") && css.contains("--color-ink: #f7f4ee;"));
    }

    #[test]
    fn startup_window_follows_the_setting_and_never_strands_the_user() {
        assert_eq!(startup_window(false, true), StartupWindow::Show);
        assert_eq!(startup_window(false, false), StartupWindow::Show);
        assert_eq!(startup_window(true, true), StartupWindow::StayHidden);
        // No tray to come back from: minimize to the taskbar instead of hiding.
        assert_eq!(startup_window(true, false), StartupWindow::Minimize);
    }
}
