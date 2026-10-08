import type { SourceTrack } from "../sources";

/** A track as stored in the library (mirrors Rust `db::models::Track`). */
export interface LibraryTrack {
  id: number;
  source: string;
  sourceId: string;
  title: string;
  artistId: number | null;
  artistName: string | null;
  albumId: number | null;
  albumTitle: string | null;
  durationMs: number | null;
  artworkUrl: string | null;
  thumbnailUrl: string | null;
  sourceUrl: string | null;
  createdAt: number;
  lastPlayedAt: number | null;
  playCount: number;
  libraryAddedAt: number | null;
}

export type LibraryViewId = "recently_played" | "recently_added" | "most_played" | "most_played_4w";

/** One listen in the history (mirrors Rust HistoryEntry). */
export interface HistoryEntry {
  id: number;
  startedAt: number;
  /** Set when the song played to its end. */
  completedAt: number | null;
  durationPlayedMs: number;
  track: LibraryTrack;
}

/** Returned when a play is counted. */
export interface PlayRecorded {
  track: LibraryTrack;
  historyId: number;
}

/** The shape the player and queue use. */
export function toSourceTrack(t: LibraryTrack): SourceTrack {
  return {
    source: t.source,
    sourceId: t.sourceId,
    title: t.title,
    artist: t.artistName,
    album: t.albumTitle,
    durationMs: t.durationMs,
    artworkUrl: t.artworkUrl,
    thumbnailUrl: t.thumbnailUrl,
    sourceUrl: t.sourceUrl,
  };
}
