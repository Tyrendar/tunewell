import { invoke } from "@tauri-apps/api/core";
import type { SourceTrack } from "../sources";
import type { HistoryEntry, LibraryTrack, LibraryViewId, PlayRecorded } from "./types";
import { errorMessage } from "../lib/errors";

export class LibraryError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "LibraryError";
  }
}

export interface LibraryApi {
  trackStarted(track: SourceTrack): Promise<LibraryTrack>;
  /** A play counted: stats + a new history entry. */
  playCounted(trackId: number, startedAt: number, listenedMs: number): Promise<PlayRecorded>;
  /** Listening continued (or ended) for a counted play. */
  historyUpdate(historyId: number, listenedMs: number, completed: boolean): Promise<void>;
  /** A song was started and abandoned before it counted (a negative signal). */
  recordSkip(trackId: number, listenedMs: number): Promise<void>;
  /** History, newest first; `before` = the last entry's startedAt for the next page. */
  history(before: number | null, limit?: number): Promise<HistoryEntry[]>;
  list(view: LibraryViewId, limit?: number): Promise<LibraryTrack[]>;
  remove(trackId: number): Promise<void>;
}

async function call<T>(command: string, args: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (e) {
    if (e && typeof e === "object" && "message" in e) {
      const { code, message } = e as { code?: unknown; message: unknown };
      throw new LibraryError(String(code ?? "database"), String(message));
    }
    throw new LibraryError("database", errorMessage(e));
  }
}

/** The Rust library commands. */
export const libraryApi: LibraryApi = {
  trackStarted: (track) => call("library_track_started", { track }),
  playCounted: (trackId, startedAt, listenedMs) =>
    call("library_play_counted", { trackId, startedAt, listenedMs: Math.round(listenedMs) }),
  historyUpdate: (historyId, listenedMs, completed) =>
    call("history_update", { historyId, listenedMs: Math.round(listenedMs), completed }),
  history: (before, limit) => call("history_list", { before, limit }),
  recordSkip: (trackId, listenedMs) => call("library_record_skip", { trackId, listenedMs: Math.round(listenedMs) }),
  list: (view, limit) => call("library_list", { view, limit }),
  remove: (trackId) => call("library_remove", { trackId }),
};
