//! Android: the Python music service runs inside the app (Chaquopy) instead of as a child
//! process. Requests go through the app's Kotlin plugin (`PythonPlugin`), which hands the
//! same JSON request line to `tunewell_source.bridge.handle` and returns its answer line.

use super::sidecar::parse_response;
use super::{Service, SidecarError};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;
use tauri::plugin::PluginHandle;
use tauri::Wry;

/// One logical service ("source" or "audio"). Like a desktop process, it handles one request
/// at a time, so a slow download never blocks searching on the other one.
pub struct PythonService {
    name: &'static str,
    plugin: Arc<PluginHandle<Wry>>,
    busy: Arc<Mutex<()>>,
    next_id: AtomicU64,
}

impl PythonService {
    pub fn new(name: &'static str, plugin: Arc<PluginHandle<Wry>>) -> Self {
        Self { name, plugin, busy: Arc::default(), next_id: AtomicU64::new(1) }
    }
}

#[derive(Deserialize)]
struct Reply {
    line: String,
}

impl Service for PythonService {
    fn request(&self, method: &str, params: Value, timeout: Duration) -> Result<Value, SidecarError> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let line = json!({ "id": id, "method": method, "params": params }).to_string();
        let (plugin, busy, name) = (self.plugin.clone(), self.busy.clone(), self.name);
        let (tx, rx) = mpsc::channel();
        // Python can't be interrupted like a process can be killed: on timeout the caller gets
        // an error and the call finishes in the background (holding this service until then).
        std::thread::spawn(move || {
            let _turn = busy.lock().unwrap_or_else(PoisonError::into_inner);
            let reply = plugin
                .run_mobile_plugin::<Reply>("request", json!({ "line": line }))
                // Python itself failed (not a request): reported as the source being unavailable.
                .map_err(|e| SidecarError::Spawn(std::io::Error::other(e.to_string())))
                .and_then(|reply| {
                    parse_response(name, &reply.line, id)
                        .unwrap_or_else(|| Err(SidecarError::Protocol(format!("unexpected answer: {}", reply.line))))
                });
            let _ = tx.send(reply);
        });
        rx.recv_timeout(timeout).unwrap_or(Err(SidecarError::Timeout))
    }
}
