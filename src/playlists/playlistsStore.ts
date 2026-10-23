import type { SourceTrack } from "../sources";
import type { PlaylistsApi } from "./playlistsApi";
import { toSourceTrack } from "../library/types";
import { duplicateEntries, type PlaylistDetail, type PlaylistEntry, type PlaylistSummary } from "./types";
import { errorMessage } from "../lib/errors";

type Status = "idle" | "loading" | "ready" | "error";

export interface PlaylistsState {
  list: { status: Status; playlists: PlaylistSummary[]; error: string | null };
  /** The playlist open on its own page. */
  detail: { status: Status; id: number | null; playlist: PlaylistDetail | null; error: string | null };
  /** Last failed edit, shown once. */
  notice: string | null;
}

const message = errorMessage;

/**
 * Playlists, backed by the database. Edits (rename, delete, remove, reorder) show
 * instantly and are undone with a notice if saving fails. Creating and adding
 * wait for the database, since the caller reports success ("Added to …").
 */
export function createPlaylistsStore(api: PlaylistsApi) {
  let state: PlaylistsState = {
    list: { status: "idle", playlists: [], error: null },
    detail: { status: "idle", id: null, playlist: null, error: null },
    notice: null,
  };
  let detailRequest = 0;
  const listeners = new Set<() => void>();

  const set = (patch: Partial<PlaylistsState>) => {
    state = { ...state, ...patch };
    listeners.forEach((l) => l());
  };
  const setList = (patch: Partial<PlaylistsState["list"]>) => set({ list: { ...state.list, ...patch } });
  const setDetail = (patch: Partial<PlaylistsState["detail"]>) => set({ detail: { ...state.detail, ...patch } });
  const replaceSummary = (summary: PlaylistSummary) =>
    setList({ playlists: state.list.playlists.map((p) => (p.id === summary.id ? summary : p)) });

  /**
   * Applies an optimistic change; if `save` fails, restores the previous state and explains why.
   * Resolves to whether it was saved.
   */
  async function optimistic(apply: () => void, save: () => Promise<void>, failure: string) {
    const before = state;
    apply();
    try {
      await save();
      return true;
    } catch (e) {
      state = before;
      set({ notice: `${failure}: ${message(e)}` });
      return false;
    }
  }

  const detailOf = (id: number) => (state.detail.id === id ? state.detail.playlist : null);

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    async loadList() {
      setList({ status: "loading", error: null });
      try {
        setList({ status: "ready", playlists: await api.list() });
      } catch (e) {
        setList({ status: "error", error: message(e) });
      }
    },

    async loadDetail(id: number) {
      const request = ++detailRequest;
      const keep = state.detail.id === id ? state.detail.playlist : null;
      setDetail({ status: "loading", id, playlist: keep, error: null });
      try {
        const playlist = await api.get(id);
        if (request === detailRequest) setDetail({ status: "ready", playlist });
      } catch (e) {
        if (request === detailRequest) setDetail({ status: "error", error: message(e) });
      }
    },

    /** Creates a playlist; throws so the dialog can show what went wrong. */
    async create(name: string): Promise<PlaylistSummary> {
      const created = await api.create(name);
      setList({ playlists: [...state.list.playlists, created] });
      return created;
    },

    rename(id: number, name: string) {
      const trimmed = name.trim();
      return optimistic(
        () => {
          setList({ playlists: state.list.playlists.map((p) => (p.id === id ? { ...p, name: trimmed } : p)) });
          const open = detailOf(id);
          if (open) setDetail({ playlist: { ...open, name: trimmed } });
        },
        () => api.rename(id, trimmed),
        "Couldn't rename the playlist",
      );
    },

    delete(id: number) {
      return optimistic(
        () => {
          setList({ playlists: state.list.playlists.filter((p) => p.id !== id) });
          if (state.detail.id === id) setDetail({ id: null, playlist: null, status: "idle" });
        },
        () => api.delete(id),
        "Couldn't delete the playlist",
      );
    },

    /** Adds a song; throws so the caller can report failure. Refreshes the open playlist. */
    async addTrack(playlistId: number, track: SourceTrack): Promise<PlaylistSummary> {
      const summary = await api.addTrack(playlistId, track);
      if (state.list.playlists.some((p) => p.id === playlistId)) replaceSummary(summary);
      else setList({ playlists: [...state.list.playlists, summary] });
      if (state.detail.id === playlistId) void this.loadDetail(playlistId);
      return summary;
    },

    removeEntry(entryId: number) {
      const open = state.detail.playlist;
      if (!open) return Promise.resolve(false);
      return optimistic(
        () => {
          const entries = open.entries.filter((e) => e.entryId !== entryId).map((e, i) => ({ ...e, position: i }));
          setDetail({ playlist: { ...open, entries, trackCount: entries.length } });
          const duplicates = duplicateEntries(entries).size;
          setList({
            playlists: state.list.playlists.map((p) => (p.id === open.id ? { ...p, trackCount: entries.length, duplicates } : p)),
          });
        },
        () => api.removeEntry(entryId),
        "Couldn't remove the song",
      );
    },

    /** Puts a removed song back where it was (Undo); throws so the caller can report failure. */
    async restoreEntry(playlistId: number, entry: PlaylistEntry) {
      await api.addTrack(playlistId, toSourceTrack(entry.track));
      await this.loadDetail(playlistId);
      const added = detailOf(playlistId)?.entries.at(-1);
      if (added && added.position !== entry.position) await this.moveEntry(added.entryId, entry.position);
      const open = detailOf(playlistId);
      if (open) {
        const { entries, ...summary } = open;
        replaceSummary({ ...summary, duplicates: duplicateEntries(entries).size });
      }
    },

    /** Moves an entry to `to` (0-based), like the database does: clamped, others shift. */
    moveEntry(entryId: number, to: number) {
      const open = state.detail.playlist;
      if (!open) return Promise.resolve();
      const from = open.entries.findIndex((e) => e.entryId === entryId);
      const target = Math.max(0, Math.min(to, open.entries.length - 1));
      if (from < 0 || from === target) return Promise.resolve();
      return optimistic(
        () => {
          const entries = [...open.entries];
          const [moved] = entries.splice(from, 1);
          entries.splice(target, 0, moved);
          setDetail({ playlist: { ...open, entries: entries.map((e, i) => ({ ...e, position: i })) } });
        },
        () => api.moveEntry(entryId, target),
        "Couldn't move the song",
      );
    },

    /** Removes repeated songs (the first of each stays); throws so the caller can report failure. */
    async removeDuplicates(playlistId: number): Promise<number> {
      const removed = await api.removeDuplicates(playlistId);
      if (state.detail.id === playlistId) await this.loadDetail(playlistId);
      const open = detailOf(playlistId);
      if (open) {
        const { entries: _, ...summary } = open;
        replaceSummary(summary);
      }
      return removed;
    },

    /** Records that the playlist was played (keeps its songs cached). Not worth bothering the user if it fails. */
    async markPlayed(id: number, now: number = Date.now()) {
      setList({ playlists: state.list.playlists.map((p) => (p.id === id ? { ...p, lastPlayedAt: now } : p)) });
      try {
        await api.markPlayed(id);
      } catch (e) {
        console.error("Couldn't record that the playlist was played:", e);
      }
    },

    dismissNotice() {
      set({ notice: null });
    },
  };
}

export type PlaylistsStore = ReturnType<typeof createPlaylistsStore>;
