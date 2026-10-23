/**
 * The UI's view of a music source. Components depend on these types only;
 * how results are produced (Tauri, Python, YouTube) is invisible here.
 */

/** Track metadata from a source, before it is saved to the library. Mirrors Rust `SourceTrack`. */
export interface SourceTrack {
  source: string;
  sourceId: string;
  title: string;
  artist: string | null;
  album: string | null;
  durationMs: number | null;
  /** Large artwork (tiles, covers). */
  artworkUrl: string | null;
  /** Small artwork (list rows); missing on data from before it existed. */
  thumbnailUrl?: string | null;
  /** Credited artists with the source's ids (absent on songs saved before artist pages). */
  artistRefs?: ArtistRef[];
  sourceUrl: string | null;
}

export type SearchResult = SourceTrack;

export type SourceErrorCode =
  | "unavailable" // source can't run (setup missing)
  | "network" // provider unreachable
  | "blocked" // provider refused (bot check, sign-in, rate limit); not about the track
  | "timeout" // provider too slow
  | "not_found" // track removed / unplayable
  | "invalid_request"
  | "source" // anything else
  | "superseded"; // replaced by a newer search; not a failure

export class SourceError extends Error {
  constructor(
    readonly code: SourceErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "SourceError";
  }
}

export interface MusicSource {
  search(query: string): Promise<SearchResult[]>;
  getTrack(sourceId: string): Promise<SourceTrack>;
  /** Songs plus artists, albums and playlists (sources without them: just search). */
  searchAll?(query: string): Promise<SearchAll>;
}

/** An artist as credited on a song, with the source's id when known. */
export interface ArtistRef {
  name: string;
  id: string | null;
}

export interface ArtistSummary {
  id: string;
  name: string;
  artworkUrl: string | null;
}

/** An album, single or EP as listed on an artist page. */
export interface Release {
  id: string;
  title: string;
  kind: string | null;
  year: string | null;
  artworkUrl: string | null;
  /** Its artists (on discovery feeds; absent/empty on an artist's own page). */
  artistRefs?: ArtistRef[];
}

/** What's new and popular on the source (mirrors Rust DiscoverFeed). */
export interface DiscoverFeed {
  newReleases: Release[];
  trending: SourceTrack[];
  topSongs: SourceTrack[];
}

export interface ArtistPage {
  id: string;
  name: string;
  description: string | null;
  artworkUrl: string | null;
  popular: SourceTrack[];
  albums: Release[];
  singles: Release[];
  /** Songs the artist is credited on without being the main artist. */
  appearsOn: SourceTrack[];
  related: ArtistSummary[];
}

export interface Album {
  id: string;
  title: string;
  kind: string | null;
  year: string | null;
  artistRefs: ArtistRef[];
  artworkUrl: string | null;
  tracks: SourceTrack[];
}

/** A public playlist found by search. */
export interface PlaylistResult {
  id: string;
  title: string;
  author: string | null;
  trackCount: number | null;
  artworkUrl: string | null;
}

/** Everything a search found, by kind. */
export interface SearchAll {
  songs: SourceTrack[];
  artists: ArtistSummary[];
  albums: Release[];
  playlists: PlaylistResult[];
  /** YouTube channels of any kind (absent from sources without channels). */
  channels?: ChannelSummary[];
}

/** A channel: podcasts, audiobooks, video essays, ... (mirrors Rust ChannelSummary). */
export interface ChannelSummary {
  id: string;
  name: string;
  artworkUrl: string | null;
  subscribers: number | null;
  description: string | null;
}

/** One upload of a channel: playable, with when it was published (approximate, if known). */
export type ChannelUpload = SourceTrack & { publishedAt: number | null };

/** In which order a channel's uploads are listed. */
export type ChannelSort = "newest" | "oldest" | "popular";

/** A channel with the first page of its uploads (newest first unless `sort` says otherwise). */
export interface ChannelPage extends ChannelSummary {
  uploads: ChannelUpload[];
  sort?: ChannelSort | null;
  /** Token for the next page of uploads; null at the end. */
  more?: string | null;
}

/** The next page of a channel's uploads. */
export interface ChannelUploads {
  uploads: ChannelUpload[];
  more: string | null;
}

/** A public playlist with (some of) its songs, for browsing without importing. */
export interface PlaylistPreview {
  id: string;
  title: string;
  author: string | null;
  description: string | null;
  artworkUrl: string | null;
  trackCount: number | null;
  tracks: SourceTrack[];
  /** It has more songs than the preview holds (importing reads them all). */
  truncated: boolean;
}
