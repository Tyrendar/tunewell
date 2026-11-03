import { toSourceTrack } from "../library/types";
import { artistKey, artistsOf, trackKey, type ScoredTrack, type TasteProfile } from "../recommendations/profile";
import type { SourceTrack } from "../sources/types";

/**
 * Playlists made for you (Android), as Spotify makes them:
 *  - Daily Mixes: your music by genre (or, without genres, by artist), with new songs that fit; every day.
 *  - Discover Weekly: artists new to you; every Monday.
 *  - Release Radar: new releases from the artists you follow and play; every Friday.
 *  - On Repeat: what you've played most lately; every day.
 *  - a mix for each genre you said you like: its popular songs and yours; every Monday.
 * Each stays the same until it's due again, like a playlist (not reshuffled every visit).
 * These functions only choose and order songs; the store fetches what they need.
 */

export type MixKind = "daily" | "discover-weekly" | "release-radar" | "on-repeat" | "genre";

export interface Mix {
  /** "daily-1", "discover-weekly", "release-radar", "on-repeat", "genre-jazz". */
  id: string;
  kind: MixKind;
  title: string;
  description: string;
  tracks: SourceTrack[];
  generatedAt: number;
  /** Made again after this. */
  validUntil: number;
}

export const MIX = {
  size: 30,
  dailyMixes: 4,
  /** A Daily Mix needs this many of your songs in its genre (or by its artist). */
  dailyMinOwn: 6,
  /** Of a Daily Mix: your songs, the rest new. */
  dailyOwn: 20,
  /** At most this many songs by one artist in Discover Weekly and Release Radar. */
  perArtist: 2,
  /** Songs on repeat: played at least this often in the last 30 days. */
  onRepeatMinPlays: 2,
  onRepeatMin: 8,
  /** Your songs considered for mixes. */
  considered: 300,
};

const DAY = 24 * 60 * 60 * 1000;

/** The next `hour` o'clock (local time) after `now`. */
export function nextDayAt(now: number, hour = 4): number {
  const d = new Date(now);
  d.setHours(hour, 0, 0, 0);
  if (d.getTime() <= now) d.setDate(d.getDate() + 1);
  return d.getTime();
}

/** The next `weekday` (0 Sunday … 6 Saturday) at `hour` o'clock after `now`. */
export function nextWeekdayAt(now: number, weekday: number, hour = 4): number {
  const d = new Date(now);
  d.setHours(hour, 0, 0, 0);
  d.setDate(d.getDate() + ((weekday - d.getDay() + 7) % 7));
  if (d.getTime() <= now) d.setDate(d.getDate() + 7);
  return d.getTime();
}

/** A seeded shuffle (the same seed, the same order: a mix doesn't change while it's valid). */
export function seededShuffle<T>(items: readonly T[], seed: number): T[] {
  let s = seed >>> 0 || 1;
  const random = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const mainArtist = (t: { artist: string | null }) => artistKey(artistsOf(t.artist)[0] ?? "");

/** Your songs worth putting in a mix: liked (score above 0), not left out or mostly skipped. */
export function yourSongs(profile: TasteProfile): ScoredTrack[] {
  return profile.tracks
    .filter((t) => t.score > 0 && !profile.dislikedTracks.has(t.key) && !profile.excludedTracks.has(t.key))
    .sort((a, b) => b.score - a.score)
    .slice(0, MIX.considered);
}

/** Artists you know (played, or followed). */
export function knownArtists(profile: TasteProfile): Set<string> {
  const known = new Set(profile.artists.map((a) => artistKey(a.name)));
  for (const t of profile.tracks) known.add(mainArtist({ artist: t.signals.track.artistName }));
  return known;
}

/** Songs without repeats (by song, and by title and artist: the same song as a video). */
export function unique(tracks: SourceTrack[]): SourceTrack[] {
  const seen = new Set<string>();
  return tracks.filter((t) => {
    const keys = [trackKey(t), `${mainArtist(t)}|${t.title.trim().toLowerCase()}`];
    if (keys.some((k) => seen.has(k))) return false;
    keys.forEach((k) => seen.add(k));
    return true;
  });
}

/** At most `n` songs per artist, in order. */
export function perArtist(tracks: SourceTrack[], n: number): SourceTrack[] {
  const count = new Map<string, number>();
  return tracks.filter((t) => {
    const a = mainArtist(t);
    const c = count.get(a) ?? 0;
    count.set(a, c + 1);
    return c < n;
  });
}

/** Songs ordered so one artist's don't come one after another (where it can be helped). */
export function spreadArtists(tracks: SourceTrack[]): SourceTrack[] {
  const rest = [...tracks];
  const out: SourceTrack[] = [];
  while (rest.length > 0) {
    const last = out.length > 0 ? mainArtist(out[out.length - 1]) : null;
    const i = rest.findIndex((t) => mainArtist(t) !== last);
    out.push(...rest.splice(i === -1 ? 0 : i, 1));
  }
  return out;
}

/** Your songs and new ones mixed: two of yours, then a new one, and so on. */
export function blend(own: SourceTrack[], fresh: SourceTrack[], size: number): SourceTrack[] {
  const out: SourceTrack[] = [];
  let o = 0;
  let f = 0;
  while (out.length < size && (o < own.length || f < fresh.length)) {
    const takeFresh = f < fresh.length && (o >= own.length || out.length % 3 === 2);
    out.push(takeFresh ? fresh[f++] : own[o++]);
  }
  return unique(out).slice(0, size);
}

/** What a Daily Mix is made around: a genre (with music info), or else an artist. */
export interface DailyPlan {
  /** The genre's tag, or the artist's name. */
  around: string;
  by: "genre" | "artist";
  /** Your songs in it, most liked first. */
  own: ScoredTrack[];
  /** Its artists, most played first (named in the description). */
  artists: string[];
}

/**
 * Your music in groups for Daily Mixes: by each artist's main genre (`genreOf`) when enough of
 * it is known, the groups with the most of your listening first; else by your top artists.
 */
export function planDailyMixes(profile: TasteProfile, genreOf: ((artist: string) => string | null) | null): DailyPlan[] {
  const songs = yourSongs(profile);
  const nameOf = (t: ScoredTrack) => artistsOf(t.signals.track.artistName)[0] ?? "";
  const groups = new Map<string, { by: DailyPlan["by"]; own: ScoredTrack[]; total: number }>();
  const add = (key: string, by: DailyPlan["by"], t: ScoredTrack) => {
    const g = groups.get(key) ?? { by, own: [], total: 0 };
    g.own.push(t);
    g.total += t.score;
    groups.set(key, g);
  };
  const genres = genreOf ? songs.map((t) => genreOf(nameOf(t))) : [];
  const knownShare = songs.length ? genres.filter(Boolean).length / songs.length : 0;
  if (genreOf && knownShare >= 0.3) songs.forEach((t, i) => genres[i] && add(genres[i]!, "genre", t));
  else songs.forEach((t) => nameOf(t) && add(nameOf(t), "artist", t));

  return [...groups]
    .filter(([, g]) => g.own.length >= MIX.dailyMinOwn || (g.by === "artist" && g.own.length >= 3))
    .sort((a, b) => b[1].total - a[1].total)
    .slice(0, MIX.dailyMixes)
    .map(([around, g]) => {
      const plays = new Map<string, number>();
      for (const t of g.own) plays.set(nameOf(t), (plays.get(nameOf(t)) ?? 0) + t.score);
      return { around, by: g.by, own: g.own, artists: [...plays].sort((a, b) => b[1] - a[1]).map(([n]) => n) };
    });
}

/** "Portishead, Massive Attack and Tricky", or "… and more". */
export function namesLine(names: string[]): string {
  const shown = names.slice(0, 3);
  if (names.length > 3) return `${shown.join(", ")} and more`;
  if (shown.length <= 1) return shown[0] ?? "";
  return `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}`;
}

/**
 * A Daily Mix: your songs in it (most liked, in a day's order) and new songs that fit
 * (`fresh`: of its genre, or like its artist), by `day` (the same all day).
 */
export function dailyMix(n: number, plan: DailyPlan, fresh: SourceTrack[], known: ReadonlySet<string>, label: (tag: string) => string, now: number): Mix {
  const day = Math.floor(now / DAY);
  const own = seededShuffle(plan.own.slice(0, MIX.dailyOwn * 2).map((t) => toSourceTrack(t.signals.track)), day + n).slice(0, MIX.dailyOwn);
  const ownKeys = new Set(own.map(trackKey));
  const newOnes = perArtist(unique(fresh).filter((t) => !ownKeys.has(trackKey(t)) && !known.has(mainArtist(t))), MIX.perArtist);
  const tracks = spreadArtists(blend(own, newOnes, MIX.size));
  const what = plan.by === "genre" ? `${label(plan.around)} · ` : "";
  return {
    id: `daily-${n}`, kind: "daily", title: plan.by === "genre" ? `Daily Mix ${n}` : `${plan.around} Mix`,
    description: `${what}${namesLine(plan.artists)}`, tracks, generatedAt: now, validUntil: nextDayAt(now),
  };
}

/**
 * Discover Weekly: songs by artists new to you, at most two each, none from last week's.
 * `candidates`: what recommendations found new to you, then songs like your favourites.
 */
export function discoverWeekly(candidates: SourceTrack[], known: ReadonlySet<string>, lastWeek: ReadonlySet<string>, now: number): Mix | null {
  const fresh = perArtist(unique(candidates).filter((t) => !known.has(mainArtist(t)) && !lastWeek.has(trackKey(t))), MIX.perArtist);
  if (fresh.length < 10) return null;
  return {
    id: "discover-weekly", kind: "discover-weekly", title: "Discover Weekly",
    description: "Your weekly mix of music new to you. Enjoy new discoveries and deep cuts chosen just for you, every Monday.",
    tracks: spreadArtists(fresh.slice(0, MIX.size)), generatedAt: now, validUntil: nextWeekdayAt(now, 1),
  };
}

/** A new release with its songs (as fetched): `followed`, by an artist you follow. */
export interface NewRelease {
  artist: string;
  kind: string | null;
  tracks: SourceTrack[];
  followed: boolean;
}

/**
 * Release Radar: new music from the artists you follow and play, newest releases first:
 * a single's songs, an album's first two, at most two songs an artist.
 */
export function releaseRadar(releases: NewRelease[], now: number): Mix | null {
  const tracks = perArtist(unique(releases.flatMap((r) => r.tracks.slice(0, 2))), MIX.perArtist).slice(0, MIX.size);
  if (tracks.length < 3) return null;
  return {
    id: "release-radar", kind: "release-radar", title: "Release Radar",
    description: "New music from the artists you follow and listen to. Updated every Friday.",
    tracks, generatedAt: now, validUntil: nextWeekdayAt(now, 5),
  };
}

/** On Repeat: the songs you've played most in the last 30 days. */
export function onRepeat(profile: TasteProfile, now: number): Mix | null {
  const songs = profile.tracks
    .filter((t) => t.signals.recentPlays >= MIX.onRepeatMinPlays && !profile.excludedTracks.has(t.key) && !profile.dislikedTracks.has(t.key))
    .sort((a, b) => b.signals.recentPlays - a.signals.recentPlays || b.score - a.score)
    .slice(0, MIX.size)
    .map((t) => toSourceTrack(t.signals.track));
  if (songs.length < MIX.onRepeatMin) return null;
  return {
    id: "on-repeat", kind: "on-repeat", title: "On Repeat", description: "Songs you can't stop playing lately.",
    tracks: songs, generatedAt: now, validUntil: nextDayAt(now),
  };
}

/** A genre you like: its popular songs (`popular`) with yours in it (`own`), two of theirs to one of yours. */
export function genreMix(tag: string, label: string, popular: SourceTrack[], own: SourceTrack[], now: number): Mix | null {
  const theirs = perArtist(unique(popular), 3);
  const tracks = spreadArtists(blend(theirs, own.slice(0, 10), MIX.size));
  if (tracks.length < 8) return null;
  return {
    id: `genre-${tag.replace(/[^a-z0-9]+/gi, "-")}`, kind: "genre", title: `${label} Mix`,
    description: `Popular ${label.toLowerCase()} and the ${label.toLowerCase()} you play.`,
    tracks, generatedAt: now, validUntil: nextWeekdayAt(now, 1),
  };
}
