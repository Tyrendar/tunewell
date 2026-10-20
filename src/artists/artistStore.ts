import { invoke } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";
import { errorMessage } from "../lib/errors";
import { toSourceError } from "../sources/tauriSource";
import { SourceError, type Album, type ArtistPage, type ArtistRef, type ArtistSummary } from "../sources/types";

export interface ArtistApi {
  find(name: string): Promise<ArtistSummary>;
  get(id: string): Promise<ArtistPage>;
  album(id: string): Promise<Album>;
}

const call = async <T,>(command: string, args: Record<string, unknown>) => {
  try {
    return await invoke<T>(command, args);
  } catch (e) {
    throw toSourceError(e);
  }
};

export const artistApi: ArtistApi = {
  find: (name) => call("source_find_artist", { name }),
  get: (artistId) => call("source_get_artist", { artistId }),
  album: (albumId) => call("source_get_album", { albumId }),
};

/** Pages and albums are kept this long (going back is instant; they're fetched live otherwise). */
export const ARTIST_CACHE_MS = 10 * 60 * 1000;

type Load<T> = { status: "loading" | "ready" | "error"; value: T | null; error: string | null; /** The source's error code. */ code?: string };

export interface ArtistState {
  /** The artist being shown. */
  ref: ArtistRef | null;
  page: Load<ArtistPage>;
  /** Albums opened on the page, by album id. */
  albums: Record<string, Load<Album>>;
}

const IDLE: Load<never> = { status: "loading", value: null, error: null };

/**
 * Artist pages, fetched from the music source and kept in memory for a while. Songs saved
 * before artist ids existed only have a name: the artist is then found by name (remembered).
 */
export function createArtistStore(api: ArtistApi, now: () => number = Date.now) {
  let state: ArtistState = { ref: null, page: IDLE, albums: {} };
  const pages = new Map<string, { page: ArtistPage; at: number }>();
  const albumCache = new Map<string, { album: Album; at: number }>();
  const idsByName = new Map<string, string>();
  let request = 0;
  const listeners = new Set<() => void>();
  const set = (patch: Partial<ArtistState>) => {
    state = { ...state, ...patch };
    listeners.forEach((l) => l());
  };
  const fresh = (at: number) => now() - at < ARTIST_CACHE_MS;
  const nameKey = (name: string) => name.trim().toLowerCase();

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    /** Shows an artist (by id, or found by name). A newer open wins over a slower older one. */
    async open(ref: ArtistRef) {
      const mine = ++request;
      set({ ref, page: IDLE, albums: {} });
      try {
        let id = ref.id ?? idsByName.get(nameKey(ref.name)) ?? null;
        if (!id) {
          const found = await api.find(ref.name);
          id = found.id;
          idsByName.set(nameKey(ref.name), id);
        }
        const cached = pages.get(id);
        const page = cached && fresh(cached.at) ? cached.page : await api.get(id);
        pages.set(id, { page, at: cached && fresh(cached.at) ? cached.at : now() });
        idsByName.set(nameKey(page.name), page.id);
        if (mine === request) set({ page: { status: "ready", value: page, error: null } });
      } catch (e) {
        if (mine === request) set({ page: { status: "error", value: null, error: errorMessage(e), code: e instanceof SourceError ? e.code : undefined } });
      }
    },

    /** Opens an album (or single) on the page, loading its tracks. */
    async openAlbum(id: string): Promise<Album | null> {
      const cached = albumCache.get(id);
      if (cached && fresh(cached.at)) {
        set({ albums: { ...state.albums, [id]: { status: "ready", value: cached.album, error: null } } });
        return cached.album;
      }
      set({ albums: { ...state.albums, [id]: IDLE } });
      try {
        const album = await api.album(id);
        albumCache.set(id, { album, at: now() });
        set({ albums: { ...state.albums, [id]: { status: "ready", value: album, error: null } } });
        return album;
      } catch (e) {
        set({ albums: { ...state.albums, [id]: { status: "error", value: null, error: errorMessage(e) } } });
        return null;
      }
    },
  };
}

export type ArtistStore = ReturnType<typeof createArtistStore>;

export const artistStore = createArtistStore(artistApi);

export function useArtistState() {
  return useSyncExternalStore(artistStore.subscribe, artistStore.getState);
}

/** A song's artists: its references, or (for songs saved without them) its names split apart. */
export function artistRefsOf(track: { artist: string | null; artistRefs?: ArtistRef[] }): ArtistRef[] {
  if (track.artistRefs && track.artistRefs.length > 0) return track.artistRefs;
  return (track.artist ?? "")
    .split(", ")
    .map((name) => name.trim())
    .filter(Boolean)
    .map((name) => ({ name, id: null }));
}
