//! Android: the Python music service runs inside the app (Chaquopy) instead of as a child
//! process. Requests go through the app's Kotlin plugin (`PythonPlugin`), which hands the
//! same JSON request line to `tunewell_source.bridge.handle` and returns its answer line.

use super::sidecar::parse_response;
use super::{Service, SidecarError};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::time::Duration;
use tauri::plugin::PluginHandle;
use tauri::Wry;

/// One logical service ("source", "audio", "metadata"), with its own requests in flight, so a
/// slow download or lookup never blocks searching on another. Like a desktop process it
/// handles one request at a time, unless given more (`with_slots`): embedded Python serves
/// requests from several threads, and searching shouldn't wait behind a queue of artist pages
/// (recommendations being made).
pub struct PythonService {
    name: &'static str,
    plugin: Arc<PluginHandle<Wry>>,
    slots: Arc<Slots>,
    next_id: AtomicU64,
}

impl PythonService {
    pub fn new(name: &'static str, plugin: Arc<PluginHandle<Wry>>) -> Self {
        Self::with_slots(name, plugin, 1)
    }

    /// At most `slots` requests at once (at least one).
    pub fn with_slots(name: &'static str, plugin: Arc<PluginHandle<Wry>>, slots: usize) -> Self {
        Self { name, plugin, slots: Arc::new(Slots::new(slots)), next_id: AtomicU64::new(1) }
    }
}

/// A counting semaphore: how many requests may run at once.
struct Slots {
    free: Mutex<usize>,
    freed: Condvar,
}

impl Slots {
    fn new(count: usize) -> Self {
        Self { free: Mutex::new(count.max(1)), freed: Condvar::new() }
    }

    /// Waits for a free slot; it's given back when the returned guard is dropped.
    fn take(self: &Arc<Self>) -> SlotGuard {
        let mut free = self.free.lock().unwrap_or_else(PoisonError::into_inner);
        while *free == 0 {
            free = self.freed.wait(free).unwrap_or_else(PoisonError::into_inner);
        }
        *free -= 1;
        SlotGuard(self.clone())
    }
}

struct SlotGuard(Arc<Slots>);

impl Drop for SlotGuard {
    fn drop(&mut self) {
        *self.0.free.lock().unwrap_or_else(PoisonError::into_inner) += 1;
        self.0.freed.notify_one();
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
        let (plugin, slots, name) = (self.plugin.clone(), self.slots.clone(), self.name);
        let (tx, rx) = mpsc::channel();
        // Python can't be interrupted like a process can be killed: on timeout the caller gets
        // an error and the call finishes in the background (holding this service until then).
        std::thread::spawn(move || {
            let _turn = slots.take();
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
