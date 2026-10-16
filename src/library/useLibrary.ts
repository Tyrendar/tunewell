import { useSyncExternalStore } from "react";
import { player } from "../player/usePlayer";
import { libraryApi } from "./libraryApi";
import { createHistoryStore } from "../history/historyStore";
import { createLibraryStore } from "./libraryStore";
import { PlayTracker } from "./PlayTracker";
import { recentPlays } from "../queue/recentPlays";

export const libraryStore = createLibraryStore(libraryApi);
export const historyStore = createHistoryStore(libraryApi);

/** Records listening into the library and history for the whole app session. */
export const playTracker = new PlayTracker(player, {
  ...libraryApi,
  // Shuffle plays songs you haven't heard recently first.
  async playCounted(trackId, startedAt, playedMs) {
    const recorded = await libraryApi.playCounted(trackId, startedAt, playedMs);
    recentPlays.heard(recorded.track, startedAt);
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
