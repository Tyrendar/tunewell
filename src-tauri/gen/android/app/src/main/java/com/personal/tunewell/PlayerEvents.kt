package com.personal.tunewell

import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject

/**
 * Player events on their way to the UI. Rust keeps one `nextEvents` request waiting here
 * and re-emits each batch as the "native-player" app event (plugin events would need
 * permissions that app-defined plugins can't declare).
 */
object PlayerEvents {
  private val pending = ArrayList<JSObject>()
  private var waiting: Invoke? = null

  @Synchronized
  fun emit(event: JSObject) {
    // Only the latest position matters: don't pile up ticks while nobody collects them.
    if (event.getString("type") == "time") pending.removeAll { it.getString("type") == "time" }
    pending.add(event)
    flush()
  }

  /** A transport button the UI's queue handles (next/previous). */
  fun action(name: String) = emit(JSObject().put("type", "action").put("action", name))

  @Synchronized
  fun next(invoke: Invoke) {
    waiting?.resolve(JSObject().put("events", JSArray())) // replaced: the old request gets nothing
    waiting = invoke
    flush()
  }

  private fun flush() {
    val request = waiting ?: return
    if (pending.isEmpty()) return
    waiting = null
    val events = JSArray()
    pending.forEach { events.put(it) }
    pending.clear()
    request.resolve(JSObject().put("events", events))
  }
}
