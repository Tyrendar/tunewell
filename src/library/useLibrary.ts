import { useSyncExternalStore } from "react";
import { player } from "../player/usePlayer";
import { libraryApi } from "./libraryApi";
import { createHistoryStore } from "../history/historyStore";
import { createLibraryStore } from "./libraryStore";
import { PlayTracker } from "./PlayTracker";

export const libraryStore = createLibraryStore(libraryApi);
export const historyStore = createHistoryStore(libraryApi);

/** Records listening into the library and history for the whole app session. */
export const playTracker = new PlayTracker(player, libraryApi, () => {
  libraryStore.invalidate();
  historyStore.invalidate();
});

export function useLibraryState() {
  return useSyncExternalStore(libraryStore.subscribe, libraryStore.getState);
}

export function useHistoryState() {
  return useSyncExternalStore(historyStore.subscribe, historyStore.getState);
}
