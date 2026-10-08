import { useSyncExternalStore } from "react";
import type { SourceTrack } from "../sources";

/** Which song the "Song info" dialog shows (any list or the player bar can open it). */
let current: SourceTrack | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const songInfo = {
  open(track: SourceTrack) {
    current = track;
    emit();
  },
  close() {
    current = null;
    emit();
  },
};

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useSongInfoTrack() {
  return useSyncExternalStore(subscribe, () => current);
}
