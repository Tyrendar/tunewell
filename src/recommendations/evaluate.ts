import { learnContext, momentKey, momentOf, rankForMoment, type Moment, type TagsOf } from "./context";
import { artistKey, artistsOf, buildProfile, trackKey, type TasteProfile } from "./profile";
import { signalsAt, type TasteEvents, type TimedSignals } from "./signals";

/**
 * How well the taste profile knows you, measured on your own history: for each of the last
 * few weeks, the profile is worked out from what came before that week, and checked against
 * what you actually did in it.
 *
 *  - songs: of the songs you went back to (and heard most of), how many were in its top 50;
 *  - artists: of the artists you played, how many were in its top 10;
 *  - skips: where the songs you skipped within seconds were in its ranking (1: at the very
 *    bottom, as they should be; 0.5: no better than chance).
 *
 * Both ways of scoring songs are measured, so a change to the model can be seen to help (or not):
 * all-time totals (as on the desktop app) and the time-aware model (Android, signals.ts).
 *
 * Time of day (context.ts) is measured the same way: for each part of the day (weekday or
 * weekend), the songs you went back to then, in the top 50 of your songs ranked for that moment,
 * against the same ranking without the time of day.
 */

export interface Scores {
  /** 0..1: songs you went back to that were in the top 50. */
  songs: number;
  /** 0..1: artists you played that were in the top 10. */
  artists: number;
  /** 0..1: how low the songs you skipped quickly ranked (higher is better). */
  skips: number | null;
}

export interface Evaluation {
  /** Weeks with enough listening before and in them to measure. */
  weeks: number;
  allTime: Scores;
  timeAware: Scores;
  /** Songs you went back to, in the top 50 for the moment you played them: without and with time of day. */
  context: { without: number; with: number } | null;
}

const DAY = 24 * 60 * 60 * 1000;
const TOP_SONGS = 50;
const TOP_ARTISTS = 10;
/** A play counts as "went back to it" if at least this much was heard. */
const HEARD = 0.5;
/** A skip within this long counts as "didn't want it". */
const QUICK_SKIP_MS = 15_000;
/** A week needs this many songs known before it to be measured. */
const MIN_KNOWN = 15;

export function evaluateTaste(events: TasteEvents, now: number, options: { weeks?: number; followed?: string[]; tagsOf?: TagsOf } = {}): Evaluation {
  const weeks = options.weeks ?? 8;
  const byId = new Map(events.signals.map((s) => [s.track.id, s]));
  const totals = { allTime: { songs: 0, artists: 0, skips: 0, skipWeeks: 0 }, timeAware: { songs: 0, artists: 0, skips: 0, skipWeeks: 0 } };
  let measured = 0;
  const context = { without: 0, with: 0, songs: 0 };

  for (let w = weeks; w >= 1; w--) {
    const start = now - w * 7 * DAY;
    const end = start + 7 * DAY;
    const known = signalsAt(events, start);
    if (known.length < MIN_KNOWN) continue;
    const knownIds = new Set(known.map((s) => s.track.id));
    const inWeek = <T extends { at: number; trackId: number }>(list: T[]) => list.filter((e) => e.at >= start && e.at < end && knownIds.has(e.trackId));

    const wentBack = new Set(
      inWeek(events.plays)
        .filter((p) => {
          const duration = byId.get(p.trackId)?.track.durationMs ?? 0;
          return p.flag || (duration > 0 && p.listenedMs / duration >= HEARD);
        })
        .map((p) => p.trackId),
    );
    const artistsPlayed = new Set(
      [...wentBack].map((id) => artistKey(artistsOf(byId.get(id)?.track.artistName ?? null)[0] ?? "")).filter(Boolean),
    );
    const skippedQuickly = new Set(inWeek(events.skips).filter((s) => s.listenedMs < QUICK_SKIP_MS).map((s) => s.trackId));
    if (wentBack.size === 0) continue;
    measured++;

    // Time of day: the songs gone back to at each moment, ranked for it (and without it).
    const habits = learnContext(events, start, options.tagsOf);
    if (habits.plays > 0) {
      const byMoment = new Map<string, { m: Moment; ids: Set<number> }>();
      for (const p of inWeek(events.plays)) {
        if (!wentBack.has(p.trackId)) continue;
        const m = momentOf(p.at);
        const k = momentKey(m);
        const entry = byMoment.get(k) ?? { m, ids: new Set<number>() };
        entry.ids.add(p.trackId);
        byMoment.set(k, entry);
      }
      const scored = known.map((s) => ({ s, base: Math.log1p(Math.max(0, s.taste)) }));
      for (const { m, ids } of byMoment.values()) {
        const top = (rank: (x: (typeof scored)[number]) => number) =>
          new Set(scored.map((x) => ({ id: x.s.track.id, r: rank(x) })).sort((a, b) => b.r - a.r).slice(0, TOP_SONGS).map((x) => x.id));
        const without = top((x) => x.base);
        const withIt = top((x) => rankForMoment(x.s.taste, habits.lift({ ...x.s.track, artist: x.s.track.artistName }, m)));
        context.songs += ids.size;
        context.without += [...ids].filter((id) => without.has(id)).length;
        context.with += [...ids].filter((id) => withIt.has(id)).length;
      }
    }

    const withoutTaste = known.map(({ taste: _taste, ...s }) => s);
    for (const [name, profile] of [
      ["allTime", buildProfile(withoutTaste, { followed: options.followed })],
      ["timeAware", buildProfile(known, { followed: options.followed })],
    ] as const) {
      const t = totals[name];
      const s = score(profile, known, wentBack, artistsPlayed, skippedQuickly);
      t.songs += s.songs;
      t.artists += s.artists;
      if (s.skips !== null) {
        t.skips += s.skips;
        t.skipWeeks++;
      }
    }
  }

  const average = (t: (typeof totals)["allTime"]): Scores => ({
    songs: round(t.songs / Math.max(1, measured)),
    artists: round(t.artists / Math.max(1, measured)),
    skips: t.skipWeeks > 0 ? round(t.skips / t.skipWeeks) : null,
  });
  return {
    weeks: measured,
    allTime: average(totals.allTime),
    timeAware: average(totals.timeAware),
    context: context.songs > 0 ? { without: round(context.without / context.songs), with: round(context.with / context.songs) } : null,
  };
}

function score(profile: TasteProfile, known: TimedSignals[], wentBack: Set<number>, artistsPlayed: Set<string>, skipped: Set<number>): Scores {
  const idOf = new Map(known.map((s) => [trackKey(s.track), s.track.id]));
  const ranked = profile.tracks.map((t) => idOf.get(t.key)!);
  const top = new Set(ranked.slice(0, TOP_SONGS));
  const songs = [...wentBack].filter((id) => top.has(id)).length / wentBack.size;
  const topArtists = new Set(profile.artists.slice(0, TOP_ARTISTS).map((a) => artistKey(a.name)));
  const artists = artistsPlayed.size > 0 ? [...artistsPlayed].filter((a) => topArtists.has(a)).length / Math.min(TOP_ARTISTS, artistsPlayed.size) : 0;
  const position = new Map(ranked.map((id, i) => [id, ranked.length > 1 ? i / (ranked.length - 1) : 0]));
  const lows = [...skipped].map((id) => position.get(id)).filter((p): p is number => p !== undefined);
  return { songs, artists: Math.min(1, artists), skips: lows.length > 0 ? lows.reduce((a, b) => a + b, 0) / lows.length : null };
}

const round = (n: number) => Math.round(n * 1000) / 1000;
