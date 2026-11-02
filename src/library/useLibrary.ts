import { useSyncExternalStore } from "react";
import { player } from "../player/usePlayer";
import { libraryApi } from "./libraryApi";
import { createHistoryStore } from "../history/historyStore";
import { createLibraryStore } from "./libraryStore";
import { PlayTracker } from "./PlayTracker";
import { recentPlays } from "../queue/recentPlays";
import type { LibraryTrack } from "./types";

export const libraryStore = createLibraryStore(libraryApi);

/**
 * Listeners to listening as it's recorded (Android: learning from recommendations). Set from
 * outside; each is called after the library has recorded the event.
 */
export const listeningHooks: {
  started?: (track: LibraryTrack) => void;
  counted?: (trackId: number) => void;
  skipped?: (trackId: number, listenedMs: number) => void;
} = {};
export const historyStore = createHistoryStore(libraryApi);

/** Records listening into the library and history for the whole app session. */
export const playTracker = new PlayTracker(player, {
  ...libraryApi,
  async trackStarted(track) {
    const saved = await libraryApi.trackStarted(track);
    listeningHooks.started?.(saved);
    return saved;
  },
  async recordSkip(trackId, listenedMs) {
    await libraryApi.recordSkip(trackId, listenedMs);
    listeningHooks.skipped?.(trackId, listenedMs);
  },
  // Shuffle plays songs you haven't heard recently first.
  async playCounted(trackId, startedAt, playedMs) {
    const recorded = await libraryApi.playCounted(trackId, startedAt, playedMs);
    recentPlays.heard(recorded.track, startedAt);
    listeningHooks.counted?.(trackId);
    return recorded;
  },
}, () => {
  libraryStore.invalidate();
  historyStore.invalidate();
});

export function useLibraryState() {
  return useSyncExternalStore(libraryStore.subscribe, libraryStore.getState);
}

export function useHistoryState() {
  return useSyncExternalStore(historyStore.subscribe, historyStore.getState);
}
