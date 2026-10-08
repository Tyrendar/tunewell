import type { LibraryTrack } from "../library/types";

/** A playlist on the Playlists page (mirrors Rust PlaylistSummary). */
export interface PlaylistSummary {
  id: number;
  name: string;
  createdAt: number;
  updatedAt: number;
  /** Last played from its page (null: never). */
  lastPlayedAt: number | null;
  /** Where it was imported from (e.g. "spotify"); null if made here. */
  originSource?: string | null;
  originId?: string | null;
  importedAt?: number | null;
  /** Its own cover (imported playlists); otherwise a mosaic of its songs' artwork. */
  coverUrl?: string | null;
  description?: string | null;
  trackCount: number;
  coverUrls: string[];
}

export interface PlaylistEntry {
  /** Identifies the row (the same song can appear twice). */
  entryId: number;
  position: number;
  addedAt: number;
  track: LibraryTrack;
}

export interface PlaylistDetail extends PlaylistSummary {
  entries: PlaylistEntry[];
}
