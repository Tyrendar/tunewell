import { useSyncExternalStore } from "react";
import type { SourceTrack } from "../sources";
import { playlistsApi } from "./playlistsApi";
import { createPlaylistsStore } from "./playlistsStore";

export const playlistsStore = createPlaylistsStore(playlistsApi);

export function usePlaylistsState() {
  return useSyncExternalStore(playlistsStore.subscribe, playlistsStore.getState);
}

/** Which song the "Add to playlist" dialog is open for (any list can open it). */
let pickerTrack: SourceTrack | null = null;
const pickerListeners = new Set<() => void>();

export const addToPlaylist = {
  open(track: SourceTrack) {
    pickerTrack = track;
    pickerListeners.forEach((l) => l());
    if (playlistsStore.getState().list.status === "idle") void playlistsStore.loadList();
  },
  close() {
    pickerTrack = null;
    pickerListeners.forEach((l) => l());
  },
};

function subscribePicker(listener: () => void) {
  pickerListeners.add(listener);
  return () => {
    pickerListeners.delete(listener);
  };
}

export function useAddToPlaylistTrack() {
  return useSyncExternalStore(subscribePicker, () => pickerTrack);
}
