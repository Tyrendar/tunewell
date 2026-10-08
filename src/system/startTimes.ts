import { info } from "@tauri-apps/plugin-log";
import type { PlayerState } from "../player/types";

/**
 * Logs how long each song took from being requested to actually playing, e.g.
 *   [perf] "Karma Police" started 1840 ms after it was requested
 * For a song that follows automatically, this is the silence between songs.
 */
export function connectStartTimes(
  player: { getState(): PlayerState; subscribe(listener: () => void): () => void },
  log: (message: string) => void = (m) => void info(m).catch(() => {}),
  now: () => number = () => performance.now(),
): () => void {
  let pendingPlayId = -1;
  let requestedAt = 0;
  return player.subscribe(() => {
    const s = player.getState();
    if (s.status === "loading" && s.playId !== pendingPlayId) {
      pendingPlayId = s.playId;
      requestedAt = now();
    } else if (s.status === "playing" && s.playId === pendingPlayId) {
      pendingPlayId = -1;
      log(`[perf] "${s.track?.title ?? "?"}" started ${Math.round(now() - requestedAt)} ms after it was requested`);
    } else if (s.status === "error" && s.playId === pendingPlayId) {
      pendingPlayId = -1; // failures are logged elsewhere
    }
  });
}
