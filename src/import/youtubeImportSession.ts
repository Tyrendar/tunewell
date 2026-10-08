import { invoke } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";
import { errorMessage } from "../lib/errors";
import type { PlaylistSummary } from "../playlists/types";
import { toSourceError } from "../sources/tauriSource";
import type { SourceTrack } from "../sources/types";
import { importApi, type ImportRequest, type PreviousImport } from "./importApi";

/** How a playlist read is going (mirrors Rust PlaylistRead). */
export interface PlaylistRead {
  state: "running" | "done" | "failed" | "cancelled";
  playlistId: string;
  title: string | null;
  description: string | null;
  artworkUrl: string | null;
  total: number | null;
  fetched: number;
  tracks: SourceTrack[];
  skipped: { position: number; title: string; reason: string }[];
  truncated: boolean;
  error: { code: string; message: string } | null;
}

export interface YouTubeImportApi {
  start(link: string): Promise<{ jobId: string; playlistId: string }>;
  status(jobId: string): Promise<PlaylistRead>;
  cancel(jobId: string): Promise<void>;
  previousImport(source: string, originId: string): Promise<PreviousImport | null>;
  importPlaylist(request: ImportRequest): Promise<PlaylistSummary>;
}

const call = async <T,>(command: string, args: Record<string, unknown>) => {
  try {
    return await invoke<T>(command, args);
  } catch (e) {
    throw toSourceError(e);
  }
};

export const youtubeImportApi: YouTubeImportApi = {
  start: (link) => call("source_playlist_read_start", { link }),
  status: (jobId) => call("source_playlist_read_status", { jobId }),
  cancel: (jobId) => call("source_playlist_read_cancel", { jobId }),
  previousImport: importApi.previousImport,
  importPlaylist: importApi.importPlaylist,
};

export const POLL_MS = 500;
const ORIGIN = "youtube";

export interface YouTubeImportState {
  phase: "idle" | "reading" | "review" | "saving" | "done";
  read: PlaylistRead | null;
  error: string | null;
  /** Keep videos that appear more than once (otherwise only the first is kept). */
  keepRepeats: boolean;
  previous: PreviousImport | null;
  mode: "update" | "new";
  name: string;
  result: PlaylistSummary | null;
}

const INITIAL: YouTubeImportState = {
  phase: "idle", read: null, error: null, keepRepeats: false, previous: null, mode: "new", name: "", result: null,
};

/** The playlist's songs as they'll be imported (repeats left out unless kept). */
export function songsToImport(state: Pick<YouTubeImportState, "read" | "keepRepeats">): SourceTrack[] {
  const tracks = state.read?.tracks ?? [];
  if (state.keepRepeats) return tracks;
  const seen = new Set<string>();
  return tracks.filter((t) => !seen.has(t.sourceId) && seen.add(t.sourceId) !== undefined);
}

export function repeatCount(read: PlaylistRead | null): number {
  const tracks = read?.tracks ?? [];
  return tracks.length - new Set(tracks.map((t) => t.sourceId)).size;
}

export function createYouTubeImportSession(
  api: YouTubeImportApi,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
) {
  let state = INITIAL;
  let run = 0;
  let jobId: string | null = null;
  const listeners = new Set<() => void>();
  const set = (patch: Partial<YouTubeImportState>) => {
    state = { ...state, ...patch };
    listeners.forEach((l) => l());
  };

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    /** Reads the playlist at `link`, reporting progress, then shows the review. */
    async start(link: string) {
      const mine = ++run;
      set({ ...INITIAL, phase: "reading" });
      try {
        const started = await api.start(link);
        jobId = started.jobId;
        let read: PlaylistRead;
        for (;;) {
          read = await api.status(started.jobId);
          if (mine !== run) return;
          set({ read });
          if (read.state !== "running") break;
          await wait(POLL_MS);
          if (mine !== run) return;
        }
        if (read.state === "failed") {
          set({ ...INITIAL, error: read.error?.message ?? "Couldn't read the playlist." });
          return;
        }
        if (read.state === "cancelled") return set(INITIAL);
        let previous: PreviousImport | null = null;
        try {
          previous = await api.previousImport(ORIGIN, read.playlistId);
        } catch {
          // Not knowing about an earlier import only means it isn't offered for updating.
        }
        if (mine !== run) return;
        set({
          phase: "review",
          previous,
          mode: previous ? "update" : "new",
          name: previous ? previous.name : read.title ?? "YouTube playlist",
        });
      } catch (e) {
        if (mine === run) set({ ...INITIAL, error: errorMessage(e) });
      }
    },

    /** Stops reading (or abandons the review); nothing is saved. */
    cancel() {
      run++;
      if (jobId && state.phase === "reading") void api.cancel(jobId).catch(() => {});
      jobId = null;
      set(INITIAL);
    },

    setKeepRepeats: (keepRepeats: boolean) => set({ keepRepeats }),
    setName: (name: string) => set({ name }),
    setMode: (mode: YouTubeImportState["mode"]) =>
      set({ mode, name: mode === "update" && state.previous ? state.previous.name : state.read?.title ?? state.name }),

    async confirm() {
      const read = state.read;
      if (!read || state.phase !== "review") return;
      const tracks = songsToImport(state);
      set({ phase: "saving", error: null });
      try {
        const result = await api.importPlaylist({
          name: state.name.trim() || read.title || "YouTube playlist",
          originSource: ORIGIN,
          originId: read.playlistId,
          entries: tracks.map((track) => ({ track, originId: track.sourceId })),
          replacePlaylistId: state.mode === "update" && state.previous ? state.previous.id : null,
          coverUrl: read.artworkUrl,
          description: read.description,
        });
        set({ phase: "done", result });
      } catch (e) {
        set({ phase: "review", error: errorMessage(e) });
      }
    },
  };
}

export type YouTubeImportSession = ReturnType<typeof createYouTubeImportSession>;

export const youtubeImportSession = createYouTubeImportSession(youtubeImportApi);

export function useYouTubeImportState() {
  return useSyncExternalStore(youtubeImportSession.subscribe, youtubeImportSession.getState);
}
