import type { SourceTrack } from "../sources";
import type { FavoriteTrack, FavoritesApi } from "./favoritesApi";
import { errorMessage } from "../lib/errors";

export const favoriteKey = (t: { source: string; sourceId: string }) => `${t.source}:${t.sourceId}`;

export interface FavoritesState {
  status: "idle" | "loading" | "ready" | "error";
  tracks: FavoriteTrack[];
  /** Which songs are favorites (shown as hearts everywhere), updated optimistically. */
  keys: ReadonlySet<string>;
  error: string | null;
  /** Last failed change, shown once. */
  notice: string | null;
}

/**
 * Favorites, backed by the database. Hearts change instantly and are stored in
 * the background; a failed change is undone with a notice. Changes to the same
 * song run one after another, so quick double-clicks end in a consistent state.
 */
export function createFavoritesStore(api: FavoritesApi) {
  let state: FavoritesState = { status: "idle", tracks: [], keys: new Set(), error: null, notice: null };
  const listeners = new Set<() => void>();
  const pending = new Map<string, Promise<void>>();

  const set = (patch: Partial<FavoritesState>) => {
    state = { ...state, ...patch };
    listeners.forEach((l) => l());
  };
  const withKey = (key: string, on: boolean) => {
    const keys = new Set(state.keys);
    if (on) keys.add(key);
    else keys.delete(key);
    return keys;
  };

  /** Runs changes to one song strictly in order. */
  function serial(key: string, work: () => Promise<void>) {
    const next = (pending.get(key) ?? Promise.resolve()).then(work);
    pending.set(key, next);
    void next.finally(() => {
      if (pending.get(key) === next) pending.delete(key);
    });
    return next;
  }

  function add(track: SourceTrack) {
    const key = favoriteKey(track);
    set({ keys: withKey(key, true) });
    return serial(key, async () => {
      try {
        const saved = await api.add(track);
        if (!state.keys.has(key)) return; // undone while saving; the queued remove will run next
        set({ tracks: [saved, ...state.tracks.filter((t) => favoriteKey(t) !== key)] });
      } catch (e) {
        set({ keys: withKey(key, false), notice: `Couldn't add to favorites: ${message(e)}` });
      }
    });
  }

  function remove(track: SourceTrack) {
    const key = favoriteKey(track);
    const previous = state.tracks;
    set({ keys: withKey(key, false), tracks: state.tracks.filter((t) => favoriteKey(t) !== key) });
    return serial(key, async () => {
      try {
        await api.remove(track);
      } catch (e) {
        set({ keys: withKey(key, true), tracks: previous, notice: `Couldn't remove from favorites: ${message(e)}` });
      }
    });
  }

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async load() {
      set({ status: "loading", error: null });
      try {
        const tracks = await api.list();
        set({ status: "ready", tracks, keys: new Set(tracks.map(favoriteKey)) });
      } catch (e) {
        set({ status: "error", error: message(e) });
      }
    },
    isFavorite: (track: SourceTrack) => state.keys.has(favoriteKey(track)),
    toggle(track: SourceTrack) {
      return state.keys.has(favoriteKey(track)) ? remove(track) : add(track);
    },
    dismissNotice() {
      set({ notice: null });
    },
  };
}

const message = errorMessage;

export type FavoritesStore = ReturnType<typeof createFavoritesStore>;
