import type { AudioOptions } from "./audioOptions";

/** Android's audio switches to the new device first: play a moment after it connects. */
export const RESUME_DELAY_MS = 1500;

/**
 * Auto-resume (Android, Settings > Playback): when headphones or a Bluetooth device (a car,
 * a speaker, earbuds) connect, what was playing carries on, if you've turned that on.
 */
export function connectAutoResume(
  watch: (listener: (kind: "wired" | "bluetooth") => void) => void,
  options: () => AudioOptions,
  player: { getState(): { track: unknown; status: string }; play(): Promise<void> },
  delay: (fn: () => void) => void = (fn) => void setTimeout(fn, RESUME_DELAY_MS),
) {
  watch((kind) => {
    const o = options();
    if (!(kind === "wired" ? o.resumeOnWired : o.resumeOnBluetooth)) return;
    delay(() => {
      const s = player.getState();
      // Something to carry on with, and not playing already (nor stuck in an error).
      if (!s.track || s.status === "playing" || s.status === "loading" || s.status === "error") return;
      void player.play();
    });
  });
}
