import type { RepeatMode } from "../queue/queue";
import type { Settings } from "./settingsStore";

interface Startable {
  player: { setVolume(volume: number): Promise<void> };
  queue: {
    getState(): { shuffle: boolean; repeat: RepeatMode };
    subscribe(listener: () => void): () => void;
    setShuffle(on: boolean): void;
    setRepeat(mode: RepeatMode): void;
  };
}

/**
 * Applies the startup settings: volume, and shuffle/repeat either off or as last left.
 * Runs after the saved queue is restored, so "off" also switches off a restored shuffle.
 */
export function applyStartupSettings(settings: Settings, { player, queue }: Startable) {
  void player.setVolume(settings.defaultVolume / 100);
  queue.setShuffle(settings.shuffleOnStart === "remember" ? settings.lastShuffle : false);
  queue.setRepeat(settings.repeatOnStart === "remember" ? settings.lastRepeat : "off");
}

/** Saves shuffle/repeat whenever they change, so "remember" can restore them next time. */
export function rememberQueueModes(
  queue: Startable["queue"],
  save: (name: "lastShuffle" | "lastRepeat", value: boolean | RepeatMode) => void,
): () => void {
  let { shuffle, repeat } = queue.getState();
  return queue.subscribe(() => {
    const s = queue.getState();
    if (s.shuffle !== shuffle) save("lastShuffle", (shuffle = s.shuffle));
    if (s.repeat !== repeat) save("lastRepeat", (repeat = s.repeat));
  });
}
