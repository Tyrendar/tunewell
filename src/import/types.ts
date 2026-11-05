/** A song as described by the service a playlist is imported from (not yet playable). */
export interface ImportedTrack {
  /** That service's id for the song (e.g. a Spotify track id); null if it has none. */
  originId: string | null;
  title: string;
  artists: string[];
  album: string | null;
  durationMs: number | null;
}

/** A playlist read from another service, before its songs are matched. */
export interface ImportedPlaylist {
  /** Which service, e.g. "spotify". */
  source: string;
  /** Identifies the playlist for repeat imports (for a file export: its normalised name). */
  originId: string;
  name: string;
  tracks: ImportedTrack[];
  /** Rows that couldn't be imported, with why (shown to the user). */
  skipped: { row: number; title: string; reason: string }[];
  /** Only the first songs could be read (a link to Spotify's public page: its first 100). */
  truncated?: boolean;
}
