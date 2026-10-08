import type { PlayerState } from "../player/types";

interface Deps {
  getState(): PlayerState;
  subscribe(listener: () => void): () => void;
  /** The user's setting. */
  isEnabled(): boolean;
  /** True when the app isn't the window the user is looking at. */
  isInBackground(): boolean;
  notify(title: string, body: string): void;
}

/** A notification when a new song starts while the app is in the background. */
export function connectSongNotifications(deps: Deps): () => void {
  let notifiedPlayId = -1;
  return deps.subscribe(() => {
    const s = deps.getState();
    if (!s.track || s.status !== "playing" || s.playId === notifiedPlayId) return;
    notifiedPlayId = s.playId; // once per song start, never again for pause/resume
    if (deps.isEnabled() && deps.isInBackground()) {
      deps.notify(s.track.title, [s.track.artist, s.track.album].filter(Boolean).join(" - "));
    }
  });
}
