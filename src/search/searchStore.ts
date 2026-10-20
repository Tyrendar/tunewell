import { SourceError, type MusicSource, type SearchResult } from "../sources";
import type { ArtistSummary, ChannelSummary, PlaylistResult, Release } from "../sources/types";

/** Which kind of result the Search page shows. */
export type SearchFilter = "all" | "songs" | "artists" | "albums" | "playlists" | "channels";

/** Results other than songs (from sources that have them). */
export interface MoreResults {
  artists: ArtistSummary[];
  albums: Release[];
  playlists: PlaylistResult[];
  /** Channels of any kind: podcasts, audiobooks, video essays, ... */
  channels: ChannelSummary[];
}

const NO_MORE: MoreResults = { artists: [], albums: [], playlists: [], channels: [] };

/**
 * Search state, kept outside React so it survives navigating away from the
 * Search view. Owns debouncing and guarantees that only the response to the
 * latest request is ever shown.
 */

export type SearchStatus = "idle" | "loading" | "success" | "error";

export interface SearchState {
  /** What's in the input box. */
  query: string;
  status: SearchStatus;
  /** Results currently shown; kept while a newer search loads, to avoid flicker. */
  results: SearchResult[];
  /** The query `results` belong to. */
  resultsQuery: string;
  /** Artists, albums and playlists for the same query. */
  more: MoreResults;
  /** Shown kind of result; kept across searches (and after leaving the page). */
  filter: SearchFilter;
  error: SourceError | null;
  selectedId: string | null;
}

export const DEBOUNCE_MS = 350;
/** Recent results are reused: retyping or backspacing to a query shows it at once. */
export const SEARCH_CACHE_SIZE = 30;
export const SEARCH_CACHE_TTL_MS = 10 * 60 * 1000;

const INITIAL: SearchState = {
  query: "",
  status: "idle",
  results: [],
  resultsQuery: "",
  more: NO_MORE,
  filter: "all",
  error: null,
  selectedId: null,
};

export function createSearchStore(source: MusicSource, debounceMs = DEBOUNCE_MS, now: () => number = Date.now) {
  let state = INITIAL;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let latestRequest = 0;
  /** Recent results by lower-cased query, oldest first (Map keeps insertion order). */
  type Found = { results: SearchState["results"]; more: MoreResults };
  const cache = new Map<string, Found & { at: number }>();

  const cached = (query: string) => {
    const hit = cache.get(query.toLowerCase());
    return hit && now() - hit.at < SEARCH_CACHE_TTL_MS ? hit : null;
  };
  const remember = (query: string, found: Found) => {
    const key = query.toLowerCase();
    cache.delete(key); // re-insert as newest
    cache.set(key, { ...found, at: now() });
    if (cache.size > SEARCH_CACHE_SIZE) cache.delete(cache.keys().next().value!);
  };
  const show = (query: string, { results, more }: Found) => {
    const selectedStillThere = results.some((r) => r.sourceId === state.selectedId);
    set({ status: "success", results, more, resultsQuery: query, error: null, selectedId: selectedStillThere ? state.selectedId : null });
  };
  /** Everything for a query: all kinds if the source has them, else just songs. */
  const searchSource = async (query: string): Promise<Found> => {
    if (source.searchAll) {
      const { songs, ...more } = await source.searchAll(query);
      return { results: songs, more: { ...NO_MORE, ...more, channels: more.channels ?? [] } };
    }
    return { results: await source.search(query), more: NO_MORE };
  };
  const listeners = new Set<() => void>();

  const set = (patch: Partial<SearchState>) => {
    state = { ...state, ...patch };
    listeners.forEach((l) => l());
  };

  const cancelPending = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };

  async function run(force: boolean) {
    cancelPending();
    const query = state.query.trim();
    if (!query) return;
    // Same query already shown (e.g. typed a trailing space): nothing to do.
    if (!force && query === state.resultsQuery && state.status === "success") return;

    const request = ++latestRequest;
    const hit = force ? null : cached(query);
    if (hit) {
      show(query, hit); // no network: searched recently
      return;
    }
    set({ status: "loading", error: null });
    try {
      const found = await searchSource(query);
      if (request !== latestRequest) return; // a newer search owns the screen
      remember(query, found);
      show(query, found);
    } catch (e) {
      if (request !== latestRequest) return;
      const error = e instanceof SourceError ? e : new SourceError("source", String(e));
      if (error.code === "superseded") return; // the newer request will report
      set({ status: "error", error });
    }
  }

  return {
    getState: () => state,

    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /** Called on every keystroke; searches once typing pauses. */
    setQuery(query: string) {
      set({ query });
      cancelPending();
      if (!query.trim()) {
        latestRequest++; // drop any in-flight response
        set({ ...INITIAL, query, filter: state.filter });
        return;
      }
      // A recently searched query needs no network, so it doesn't need the debounce either.
      if (cached(query.trim())) void run(false);
      else timer = setTimeout(() => void run(false), debounceMs);
    },

    /** Search now (Enter key), skipping the debounce. */
    submit: () => run(false),

    /** Run the current query again even if it was already shown (after an error). */
    retry: () => run(true),

    select(sourceId: string | null) {
      set({ selectedId: sourceId });
    },

    setFilter(filter: SearchFilter) {
      set({ filter });
    },
  };
}

export type SearchStore = ReturnType<typeof createSearchStore>;
