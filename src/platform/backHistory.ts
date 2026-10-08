import { useEffect } from "react";
import { platform } from ".";

/**
 * Android's back button, through the WebView's history: every page change and every
 * open overlay is a history entry, so back closes the overlay or returns to the previous
 * page, and with nothing left Android's default applies (the app goes to the background
 * and keeps playing). On desktop these do nothing.
 */

let overlaySeq = 0;

/** Records a page change; `state` must be serializable. */
export function pushPage(state: object) {
  if (!platform.isAndroid) return;
  // Navigating from an overlay replaces its entry: the overlay closes as the page changes.
  if (history.state?.overlay) history.replaceState(state, "");
  else history.pushState(state, "");
}

/** Sets the first page and calls `onBack` with each earlier page's state as back returns to it. */
export function connectPageHistory<T>(initial: object, onBack: (state: T) => void): () => void {
  if (!platform.isAndroid) return () => {};
  history.replaceState(initial, "");
  const onPop = (e: PopStateEvent) => {
    if (e.state) onBack(e.state as T);
  };
  window.addEventListener("popstate", onPop);
  return () => window.removeEventListener("popstate", onPop);
}

/** While `open`, the back button calls `close` (instead of leaving the page). */
export function useBackToClose(open: boolean, close: () => void) {
  useEffect(() => {
    if (!open || !platform.isAndroid) return;
    const id = ++overlaySeq;
    history.pushState({ ...history.state, overlay: id }, "");
    const onPop = () => {
      if (history.state?.overlay !== id) close();
    };
    window.addEventListener("popstate", onPop);
    return () => {
      window.removeEventListener("popstate", onPop);
      // Closed by the UI rather than by back: drop its history entry too.
      if (history.state?.overlay === id) history.back();
    };
    // `close` may be a new function each render; the entry belongs to this open period.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
}
