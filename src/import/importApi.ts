import { invoke } from "@tauri-apps/api/core";
import { errorMessage } from "../lib/errors";
import type { LibraryTrack } from "../library/types";
import type { PlaylistSummary } from "../playlists/types";
import type { SourceTrack } from "../sources";
import type { ImportedPlaylist } from "./types";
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
  /** A playlist by link, not yet matched (Android: Spotify playlists and albums). */
  readLink?(link: string): Promise<ImportedPlaylist>;
}

/** A Spotify playlist or album as the music service reads it from its public page. */
interface SpotifyRead {
  kind: "playlist" | "album";
  id: string;
  name: string;
  owner: string | null;
  tracks: { id: string | null; title: string; artists: string[]; album: string | null; durationMs: number | null }[];
  truncated: boolean;
}

/** Spotify's public page lists this many songs at most. */
export const SPOTIFY_LINK_LIMIT = 100;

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
  async readLink(link) {
    let read: SpotifyRead;
    try {
      read = await invoke<SpotifyRead>("source_browse", { kind: "spotify", params: { link } });
    } catch (e) {
      throw new Error(errorMessage(toSourceError(e)));
    }
    return {
      source: "spotify",
      originId: read.id,
      name: read.name,
      tracks: read.tracks.map((t) => ({ originId: t.id, title: t.title, artists: t.artists, album: t.album, durationMs: t.durationMs })),
      skipped: [],
      truncated: read.truncated,
    };
  },
};
