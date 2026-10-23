import { invoke } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";
import type { LibraryTrack } from "../library/types";
import type { SourceTrack } from "../sources/types";
import { trackKey } from "./profile";
import { recommendationsStore } from "./store";

/**
 * Songs and playlists left out of the taste profile: their listening doesn't shape
 * recommendations, and nothing like them is recommended (a lullaby playlist for the kids,
 * a song played for someone else). Changing them rebuilds the recommendations.
 */

/** Mirrors Rust recommendations::Exclusions. */
interface Saved {
  playlistIds: number[];
  tracks: LibraryTrack[];
}

export interface ExclusionsState {
  loaded: boolean;
  playlists: Set<number>;
  /** Songs left out one by one, by source and id ("youtube:abc"). */
  tracks: Set<string>;
  /** The same songs, most recently excluded first (for listing them). */
  list: LibraryTrack[];
}

export interface ExclusionsDeps {
  load(): Promise<Saved>;
  setTrack(track: SourceTrack, excluded: boolean): Promise<void>;
  setPlaylist(playlistId: number, excluded: boolean): Promise<void>;
  /** The profile changed: recommendations are made again. */
  changed(): void;
}

export function createExclusions(deps: ExclusionsDeps) {
  let state: ExclusionsState = { loaded: false, playlists: new Set(), tracks: new Set(), list: [] };
  const listeners = new Set<() => void>();
  const set = (next: ExclusionsState) => {
    state = next;
    listeners.forEach((l) => l());
  };
  const fromSaved = (saved: Saved): ExclusionsState => ({
    loaded: true,
    playlists: new Set(saved.playlistIds),
    tracks: new Set(saved.tracks.map(trackKey)),
    list: saved.tracks,
  });

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async load() {
      set(fromSaved(await deps.load()));
    },
    isTrackExcluded: (track: Pick<SourceTrack, "source" | "sourceId">) => state.tracks.has(trackKey(track)),
    isPlaylistExcluded: (id: number) => state.playlists.has(id),

    /** Throws so the caller can say it didn't work. */
    async setTrack(track: SourceTrack, excluded: boolean) {
      await deps.setTrack(track, excluded);
      set(fromSaved(await deps.load()));
      deps.changed();
    },

    async setPlaylist(id: number, excluded: boolean) {
      await deps.setPlaylist(id, excluded);
      const playlists = new Set(state.playlists);
      if (excluded) playlists.add(id);
      else playlists.delete(id);
      set({ ...state, playlists });
      deps.changed();
    },
  };
}

export type Exclusions = ReturnType<typeof createExclusions>;

const call = async <T,>(command: string, args: Record<string, unknown> = {}): Promise<T> => {
  try {
    return await invoke<T>(command, args);
  } catch (e) {
    const { message } = (e ?? {}) as { message?: unknown };
    throw new Error(String(message ?? e));
  }
};

export const exclusions = createExclusions({
  load: () => call<Saved>("taste_exclusions"),
  setTrack: (track, excluded) => call("taste_exclude_track", { track, excluded }),
  setPlaylist: (playlistId, excluded) => call("taste_exclude_playlist", { playlistId, excluded }),
  changed: () => void recommendationsStore.changed(),
});

export function useExclusions() {
  return useSyncExternalStore(exclusions.subscribe, exclusions.getState);
}
