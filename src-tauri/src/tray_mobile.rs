//! Mobile stand-in for `tray.rs`: phones have no tray, window title or minimize, so these
//! are no-ops. Media controls on Android come from the native media session instead.

use tauri::{AppHandle, Runtime, Window, WindowEvent};

pub fn create<R: Runtime>(_app: &AppHandle<R>) {}

pub fn reveal_on_start<R: Runtime>(_app: &AppHandle<R>) {}

pub fn set_now_playing<R: Runtime>(_app: &AppHandle<R>, _text: Option<&str>) {}

pub fn on_window_event<R: Runtime>(_window: &Window<R>, _event: &WindowEvent) {}
