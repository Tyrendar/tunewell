import { invoke } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";
import { toSourceError } from "../sources/tauriSource";
import type { PlaylistPreview, SourceTrack } from "../sources/types";

/**
 * Your shows (Android): podcasts you save from their page. They're checked for new episodes
 * (at startup and every few hours), which are listed on Shows until you've played them.
 */

/** Shows are checked for new episodes when the last check is older than this. */
export const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
/** Each show's latest episodes kept for the list. */
const EPISODES_KEPT = 30;
/** Episode ids remembered per show (what's new is anything not among them). */
const KNOWN_KEPT = 500;

export interface SavedShow {
  /** The show's id ("MPSP…"): it opens as a collection. */
  id: string;
  title: string;
  author: string | null;
  artworkUrl: string | null;
  savedAt: number;
  /** Its latest episodes, newest first. */
  episodes: SourceTrack[];
  /** Episodes seen so far (anything else on its page is new). */
  known: string[];
  /** Episodes found by a check since it was saved. */
  newIds: string[];
}

interface Saved {
  shows: SavedShow[];
  checkedAt: number;
}

export interface ShowsState extends Saved {
  loaded: boolean;
  checking: boolean;
}

export interface ShowsDeps {
  loadSaved(): Promise<unknown>;
  save(saved: Saved): Promise<unknown>;
  fetch(id: string): Promise<PlaylistPreview>;
  now?: () => number;
}

function parse(value: unknown): Saved {
  const v = value as Partial<Saved> | null;
  const shows = Array.isArray(v?.shows)
    ? v.shows.filter((s): s is SavedShow => !!s && typeof s.id === "string" && Array.isArray(s.episodes) && Array.isArray(s.known))
    : [];
  return { shows: shows.map((s) => ({ ...s, newIds: Array.isArray(s.newIds) ? s.newIds : [] })), checkedAt: typeof v?.checkedAt === "number" ? v.checkedAt : 0 };
}

export function createShows(deps: ShowsDeps) {
  const now = deps.now ?? Date.now;
  let state: ShowsState = { shows: [], checkedAt: 0, loaded: false, checking: false };
  let loading: Promise<void> | null = null;
  const listeners = new Set<() => void>();
  const set = (patch: Partial<ShowsState>) => {
    state = { ...state, ...patch };
    listeners.forEach((l) => l());
  };
  const persist = () =>
    void deps.save({ shows: state.shows, checkedAt: state.checkedAt }).catch((e) => console.warn("Couldn't save your shows:", e));

  const store = {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    load() {
      loading ??= deps.loadSaved().then(
        (v) => set({ ...parse(v), loaded: true }),
        () => set({ loaded: true }),
      );
      return loading;
    },
    isSaved: (id: string) => state.shows.some((s) => s.id === id),
    /** Saves a show from its page; what's on it now counts as already out. */
    async save(page: PlaylistPreview & { id: string }) {
      await store.load();
      if (store.isSaved(page.id)) return;
      const show: SavedShow = {
        id: page.id, title: page.title, author: page.author, artworkUrl: page.artworkUrl, savedAt: now(),
        episodes: page.tracks.slice(0, EPISODES_KEPT), known: page.tracks.map((t) => t.sourceId).slice(0, KNOWN_KEPT), newIds: [],
      };
      set({ shows: [show, ...state.shows] });
      persist();
    },
    async remove(id: string) {
      await store.load();
      set({ shows: state.shows.filter((s) => s.id !== id) });
      persist();
    },
    /** Looks at every saved show for new episodes; returns how many were found. */
    async check(): Promise<number> {
      await store.load();
      if (state.checking || state.shows.length === 0) return 0;
      set({ checking: true });
      let found = 0;
      for (const show of state.shows) {
        let page: PlaylistPreview;
        try {
          page = await deps.fetch(show.id);
        } catch {
          continue; // tried again next time
        }
        const known = new Set(show.known);
        const fresh = page.tracks.filter((t) => !known.has(t.sourceId)).map((t) => t.sourceId);
        found += fresh.length;
        const updated: SavedShow = {
          ...show,
          title: page.title || show.title,
          artworkUrl: page.artworkUrl ?? show.artworkUrl,
          episodes: page.tracks.slice(0, EPISODES_KEPT),
          known: [...fresh, ...show.known].slice(0, KNOWN_KEPT),
          newIds: [...fresh, ...show.newIds].filter((id, i, all) => all.indexOf(id) === i).slice(0, EPISODES_KEPT),
        };
        set({ shows: state.shows.map((s) => (s.id === show.id ? updated : s)) });
      }
      set({ checking: false, checkedAt: now() });
      persist();
      return found;
    },
    async checkIfDue() {
      await store.load();
      if (now() - state.checkedAt >= CHECK_EVERY_MS) return store.check();
      return 0;
    },
  };
  return store;
}

export const shows = createShows({
  loadSaved: () => invoke("state_get", { key: "shows" }),
  save: (saved) => invoke("state_set", { key: "shows", value: saved }),
  // Fresh from the source (the browse pages are kept a while; a check needs what's there now).
  fetch: (id) => invoke<PlaylistPreview>("source_browse", { kind: "podcast", params: { show_id: id } }).catch((e) => {
    throw toSourceError(e);
  }),
});

export function useShows() {
  return useSyncExternalStore(shows.subscribe, shows.getState);
}

/** New episodes across your shows, newest first per show, leaving out those you've played. */
export function newEpisodes(state: Pick<ShowsState, "shows">, played: (t: SourceTrack) => boolean): SourceTrack[] {
  return state.shows.flatMap((s) => s.episodes.filter((e) => s.newIds.includes(e.sourceId) && !played(e)));
}
