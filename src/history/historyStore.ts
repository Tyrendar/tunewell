import type { LibraryApi } from "../library/libraryApi";
import type { HistoryEntry } from "../library/types";
import { errorMessage } from "../lib/errors";

export const HISTORY_PAGE = 100;

export interface HistoryState {
  status: "idle" | "loading" | "ready" | "error";
  entries: HistoryEntry[];
  /** More older entries can be loaded. */
  hasMore: boolean;
  loadingMore: boolean;
  error: string | null;
}

/** Listening history, newest first, loaded a page at a time. */
export function createHistoryStore(api: Pick<LibraryApi, "history">, pageSize = HISTORY_PAGE) {
  let state: HistoryState = { status: "idle", entries: [], hasMore: false, loadingMore: false, error: null };
  let generation = 0;
  const listeners = new Set<() => void>();
  const set = (patch: Partial<HistoryState>) => {
    state = { ...state, ...patch };
    listeners.forEach((l) => l());
  };
  const message = errorMessage;

  async function load() {
    const mine = ++generation;
    set({ status: "loading", error: null });
    try {
      const entries = await api.history(null, pageSize);
      if (mine === generation) set({ status: "ready", entries, hasMore: entries.length === pageSize });
    } catch (e) {
      if (mine === generation) set({ status: "error", error: message(e) });
    }
  }

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    load,
    async loadMore() {
      if (!state.hasMore || state.loadingMore || state.status !== "ready") return;
      const mine = generation;
      const last = state.entries[state.entries.length - 1];
      set({ loadingMore: true });
      try {
        const older = await api.history(last.startedAt, pageSize);
        if (mine !== generation) return; // a reload replaced the list meanwhile
        const seen = new Set(state.entries.map((e) => e.id));
        set({ entries: [...state.entries, ...older.filter((e) => !seen.has(e.id))], hasMore: older.length === pageSize });
      } catch (e) {
        if (mine === generation) set({ error: message(e) });
      } finally {
        if (mine === generation) set({ loadingMore: false });
      }
    },
    /** New listening happened: refresh if the history has been shown. */
    invalidate() {
      if (state.status !== "idle") void load();
    },
  };
}

export type HistoryStore = ReturnType<typeof createHistoryStore>;
