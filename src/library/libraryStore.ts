import type { LibraryApi } from "./libraryApi";
import type { LibraryTrack, LibraryViewId } from "./types";
import { errorMessage } from "../lib/errors";

export interface LibraryViewState {
  status: "idle" | "loading" | "ready" | "error";
  /** Kept while refreshing, so lists don't flash empty. */
  tracks: LibraryTrack[];
  error: string | null;
}

export type LibraryState = Record<LibraryViewId, LibraryViewState> & {
  /** Last failed action (e.g. remove), shown once. */
  notice: string | null;
};

const VIEWS: LibraryViewId[] = ["recently_played", "recently_added", "most_played", "most_played_4w"];
const EMPTY_VIEW: LibraryViewState = { status: "idle", tracks: [], error: null };

/** Library lists, kept outside React; views that have been opened refresh when the library changes. */
export function createLibraryStore(api: LibraryApi, limit = 200) {
  let state: LibraryState = {
    recently_played: EMPTY_VIEW,
    recently_added: EMPTY_VIEW,
    most_played: EMPTY_VIEW,
    most_played_4w: EMPTY_VIEW,
    notice: null,
  };
  const latest: Record<LibraryViewId, number> = { recently_played: 0, recently_added: 0, most_played: 0, most_played_4w: 0 };
  const listeners = new Set<() => void>();

  const set = (patch: Partial<LibraryState>) => {
    state = { ...state, ...patch };
    listeners.forEach((l) => l());
  };
  const setView = (view: LibraryViewId, patch: Partial<LibraryViewState>) =>
    set({ [view]: { ...state[view], ...patch } } as Partial<LibraryState>);

  async function load(view: LibraryViewId) {
    const request = ++latest[view];
    setView(view, { status: "loading", error: null });
    try {
      const tracks = await api.list(view, limit);
      if (request === latest[view]) setView(view, { status: "ready", tracks });
    } catch (e) {
      if (request === latest[view]) setView(view, { status: "error", error: errorMessage(e) });
    }
  }

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    load,
    /** The library changed: refresh every view that has been shown. */
    invalidate() {
      for (const view of VIEWS) if (state[view].status !== "idle") void load(view);
    },
    /** Removes from the library; the row disappears at once and comes back if that fails. */
    async remove(trackId: number) {
      const before = state;
      for (const view of VIEWS) setView(view, { tracks: state[view].tracks.filter((t) => t.id !== trackId) });
      try {
        await api.remove(trackId);
      } catch (e) {
        state = before;
        set({ notice: `Couldn't remove from library: ${errorMessage(e)}` });
      }
    },
    dismissNotice() {
      set({ notice: null });
    },
  };
}

export type LibraryStore = ReturnType<typeof createLibraryStore>;
