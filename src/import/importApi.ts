import { invoke } from "@tauri-apps/api/core";
import { errorMessage } from "../lib/errors";
import type { LibraryTrack } from "../library/types";
import type { PlaylistSummary } from "../playlists/types";
import type { SourceTrack } from "../sources";
import { toSourceError } from "../sources/tauriSource";

/** A playlist imported earlier from the same origin, with what its songs were matched to. */
export interface PreviousImport extends PlaylistSummary {
  matches: { originId: string; track: LibraryTrack }[];
}

export interface ImportRequest {
  name: string;
  originSource: string;
  originId: string;
  entries: { track: SourceTrack; originId: string | null }[];
  replacePlaylistId: number | null;
  /** The playlist's own cover and description, if the source has them. */
  coverUrl?: string | null;
  description?: string | null;
}

export interface ImportApi {
  search(query: string): Promise<SourceTrack[]>;
  previousImport(source: string, originId: string): Promise<PreviousImport | null>;
  importPlaylist(request: ImportRequest): Promise<PlaylistSummary>;
}

export const importApi: ImportApi = {
  async search(query) {
    try {
      return await invoke<SourceTrack[]>("import_search", { query });
    } catch (e) {
      throw toSourceError(e);
    }
  },
  async previousImport(source, originId) {
    try {
      return await invoke<PreviousImport | null>("playlists_previous_import", { source, originId });
    } catch (e) {
      throw new Error(errorMessage(e));
    }
  },
  async importPlaylist(request) {
    try {
      return await invoke<PlaylistSummary>("playlists_import", { import: request });
    } catch (e) {
      throw new Error(errorMessage(e));
    }
  },
};
