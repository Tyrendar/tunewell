import { invoke } from "@tauri-apps/api/core";
import { LibraryError } from "../library/libraryApi";
import type { SourceTrack } from "../sources";
import type { PlaylistDetail, PlaylistSummary } from "./types";

export interface PlaylistsApi {
  list(): Promise<PlaylistSummary[]>;
  get(playlistId: number): Promise<PlaylistDetail>;
  create(name: string): Promise<PlaylistSummary>;
  rename(playlistId: number, name: string): Promise<void>;
  delete(playlistId: number): Promise<void>;
  /** Played from its page: counts as in use, which keeps its songs cached. */
  markPlayed(playlistId: number): Promise<void>;
  addTrack(playlistId: number, track: SourceTrack): Promise<PlaylistSummary>;
  removeEntry(entryId: number): Promise<void>;
  moveEntry(entryId: number, position: number): Promise<void>;
}

async function call<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (e) {
    const { code, message } = (e ?? {}) as { code?: unknown; message?: unknown };
    throw new LibraryError(String(code ?? "database"), String(message ?? e));
  }
}

export const playlistsApi: PlaylistsApi = {
  list: () => call("playlists_list"),
  get: (playlistId) => call("playlists_get", { playlistId }),
  create: (name) => call("playlists_create", { name }),
  rename: (playlistId, name) => call("playlists_rename", { playlistId, name }),
  delete: (playlistId) => call("playlists_delete", { playlistId }),
  markPlayed: (playlistId) => call("playlists_mark_played", { playlistId }),
  addTrack: (playlistId, track) => call("playlists_add_track", { playlistId, track }),
  removeEntry: (entryId) => call("playlists_remove_entry", { entryId }),
  moveEntry: (entryId, position) => call("playlists_move_entry", { entryId, position }),
};
