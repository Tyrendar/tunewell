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
  /** Entries repeating a song already earlier in the playlist. */
  duplicates?: number;
  coverUrls: string[];
}

/** A playlist that already has a song (mirrors Rust Holding). */
export interface Holding {
  playlistId: number;
  name: string;
  /** How many times the song is in it. */
  times: number;
}

/** Entries that repeat a song already earlier in the list (the first of each isn't one). */
export function duplicateEntries(entries: PlaylistEntry[]): Set<number> {
  const seen = new Set<number>();
  const repeats = new Set<number>();
  for (const e of entries) {
    if (seen.has(e.track.id)) repeats.add(e.entryId);
    else seen.add(e.track.id);
  }
  return repeats;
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
