import type { LibraryTrack } from "../library/types";

/**
 * Taste profile: what someone actually listens to, from their listening signals.
 * Source-independent and local: no network, no machine learning, just documented weights.
 */

/** One song's listening signals (mirrors Rust recommendations::TrackSignals). */
export interface TrackSignals {
  track: LibraryTrack;
  plays: number;
  totalPlays: number;
  completedPlays: number;
  avgCompletion: number | null;
  recentPlays: number;
  skips: number;
  lastSkippedAt: number | null;
  favorite: boolean;
  playlistAdds: number;
  importedAdds: number;
  /** Left out of the taste profile (itself, or a playlist it's in). */
  excluded?: boolean;
  /** Android: the song's time-aware score (signals.ts), used instead of `trackScore`. */
  taste?: number;
}

export const WEIGHTS = {
  /** Plays count with diminishing returns (log), so one song on repeat doesn't dominate. */
  play: 1,
  /** Plays from before history was kept: we know they happened, not how much was heard. */
  olderPlay: 0.5,
  /** Hearing songs through: an average completion of 1 keeps the full play weight, 0 halves it. */
  completionShare: 0.5,
  /** Coming back to a song (3+ plays) means more than three plays of different songs. */
  replayBonus: 0.5,
  replayAt: 3,
  /** Recent listening (last 30 days) on top of all-time. */
  recent: 0.4,
  favorite: 2.5,
  /**
   * Every song in your playlists says something about your taste (left-out playlists aren't
   * counted): added by hand a little more than imported, but an imported playlist is still
   * music you chose to keep.
   */
  playlistAdd: 1.5,
  importedAdd: 1,
  maxCountedAdds: 3,
  /** Following an artist: as much as a few loved songs of theirs. */
  followArtist: 5,
  /** Each skip (started, abandoned before it counted) counts against the song. */
  skip: 1.2,
  maxCountedSkips: 5,
  /** Featured artists get part of a song's score. */
  featuredShare: 0.5,
};

export interface ScoredTrack {
  key: string;
  signals: TrackSignals;
  score: number;
}

export interface ArtistTaste {
  name: string;
  /** Followed (New releases). */
  followed?: boolean;
  /** Sum of positive song scores (featured artists partly). */
  score: number;
  /** How much the artist's songs were skipped. */
  skipped: number;
}

export interface TasteProfile {
  tracks: ScoredTrack[];
  /** Artists liked overall, most liked first. */
  artists: ArtistTaste[];
  /** Artists mostly skipped: kept out of recommendations. */
  dislikedArtists: Set<string>;
  /** Songs skipped more than played: never recommended. */
  dislikedTracks: Set<string>;
  /** Songs left out of the taste profile: not counted, never recommended. */
  excludedTracks: Set<string>;
  /** Artists known only from excluded songs: nothing of theirs is recommended. */
  excludedArtists: Set<string>;
  byKey: Map<string, ScoredTrack>;
}

export const trackKey = (t: { source: string; sourceId: string }) => `${t.source}:${t.sourceId}`;
/** Artist names are compared case- and space-insensitively. */
export const artistKey = (name: string) => name.trim().toLowerCase().replace(/\s+/g, " ");

export function trackScore(s: TrackSignals): number {
  const older = Math.max(0, s.totalPlays - s.plays);
  const plays = s.plays + WEIGHTS.olderPlay * older;
  const completion = s.avgCompletion ?? 0.8; // unknown: assume mostly heard
  const listen = WEIGHTS.play * Math.log1p(plays) * (1 - WEIGHTS.completionShare + WEIGHTS.completionShare * completion);
  const replay = s.totalPlays >= WEIGHTS.replayAt ? WEIGHTS.replayBonus : 0;
  const recent = WEIGHTS.recent * Math.log1p(s.recentPlays);
  const favorite = s.favorite ? WEIGHTS.favorite : 0;
  const adds =
    WEIGHTS.playlistAdd * Math.min(s.playlistAdds, WEIGHTS.maxCountedAdds) +
    WEIGHTS.importedAdd * Math.min(s.importedAdds, WEIGHTS.maxCountedAdds);
  const skips = WEIGHTS.skip * Math.min(s.skips, WEIGHTS.maxCountedSkips);
  return listen + replay + recent + favorite + adds - skips;
}

/** A song's artists from its artist line ("A, B"): the first is the main artist. */
export function artistsOf(artistLine: string | null): string[] {
  return (artistLine ?? "").split(", ").map((a) => a.trim()).filter(Boolean);
}

/** `followed`: the names of the artists you follow (they count toward your taste too). */
export function buildProfile(all: TrackSignals[], options: { followed?: string[] } = {}): TasteProfile {
  // Excluded songs shape nothing: they're left out before anything is counted.
  const signals = all.filter((s) => !s.excluded);
  const excluded = all.filter((s) => s.excluded);
  const tracks = signals.map((s) => ({ key: trackKey(s.track), signals: s, score: s.taste ?? trackScore(s) }));
  const artists = new Map<string, ArtistTaste>();
  for (const t of tracks) {
    artistsOf(t.signals.track.artistName).forEach((name, i) => {
      const share = i === 0 ? 1 : WEIGHTS.featuredShare;
      const a = artists.get(artistKey(name)) ?? { name, score: 0, skipped: 0 };
      a.score += share * Math.max(0, t.score);
      a.skipped += share * WEIGHTS.skip * Math.min(t.signals.skips, WEIGHTS.maxCountedSkips);
      artists.set(artistKey(name), a);
    });
  }
  for (const name of options.followed ?? []) {
    const a = artists.get(artistKey(name)) ?? { name, score: 0, skipped: 0 };
    a.score += WEIGHTS.followArtist;
    a.followed = true;
    artists.set(artistKey(name), a);
  }
  const known = [...artists.values()];
  const liked = known.filter((a) => a.score > a.skipped);
  const likedKeys = new Set(liked.map((a) => artistKey(a.name)));
  return {
    tracks: tracks.sort((a, b) => b.score - a.score),
    artists: liked.sort((a, b) => b.score - a.score),
    dislikedArtists: new Set(known.filter((a) => !a.followed && a.skipped > 0 && a.skipped >= a.score).map((a) => artistKey(a.name))),
    dislikedTracks: new Set(tracks.filter((t) => t.signals.skips > t.signals.totalPlays).map((t) => t.key)),
    excludedTracks: new Set(excluded.map((s) => trackKey(s.track))),
    // An artist the person also likes elsewhere stays: only the excluded songs themselves go.
    excludedArtists: new Set(
      excluded.flatMap((s) => artistsOf(s.track.artistName).map(artistKey)).filter((a) => !likedKeys.has(a)),
    ),
    byKey: new Map(tracks.map((t) => [t.key, t])),
  };
}
